-- Owner-run AFTER 112. Owner request, 1 December 2026 (amenity bookings):
--  * Office is notified when someone books an amenity: every active office
--    admin account (including Super Admin and the office area roles) that can
--    approve bookings gets a bell notice naming the resident, amenity, time
--    and booking reference, linking to Amenity bookings.
--  * Office is notified again when the resident submits payment proof for
--    the 20% downpayment, with the amount on the proof.
--  * Not notified: bookings Office records for a resident (Office made them),
--    developers without the admin role, and the resident themself.
--  * Payment verification: the payment amount comes from the resident's
--    payment proof and the refundable bond comes from the amenity rates;
--    Office cannot change either when approving. The 20% minimum and every
--    other check in 102 are unchanged (the original approval runs after
--    these two checks). Office can still enter the amount for payments
--    received at the office without online proof.
--  * Adds /office/bookings to the allowed notification links (only adds).
-- No bookings, payments, charges, roles or permissions are changed.
BEGIN;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';

DO $$
DECLARE rule text;
BEGIN
 SELECT pg_get_expr(conbin,conrelid) INTO rule FROM pg_constraint
 WHERE conrelid='public.bfe_notifications'::regclass AND conname='bfe_notifications_path_check';
 IF rule IS NULL THEN RAISE EXCEPTION 'Review the notification path policy before installing booking notices.'; END IF;
 IF position('''/office/bookings''' IN rule)=0 THEN
  ALTER TABLE public.bfe_notifications DROP CONSTRAINT bfe_notifications_path_check;
  EXECUTE 'ALTER TABLE public.bfe_notifications ADD CONSTRAINT bfe_notifications_path_check CHECK (path = ''/office/bookings'' OR ('||rule||'))';
 END IF;
 IF to_regprocedure('public.bfe_approve_excel_booking(uuid,integer,bigint,bigint,bigint,text,text)') IS NULL THEN
  RAISE EXCEPTION 'Apply 102 (booking payments) before 113.';
 END IF;
END;$$;

-- Office accounts that approve bookings: admin role (Super Admin and the
-- office area roles include it) with booking approval permission.
CREATE OR REPLACE FUNCTION public.bfe_notify_booking_office(p_booking uuid,p_title text,p_body text,p_event text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 INSERT INTO public.bfe_notifications(recipient_id,kind,title,body,path,event_key)
 SELECT DISTINCT m.user_id,'community',p_title,left(p_body,1000),'/office/bookings',p_event
 FROM public.members m JOIN public.bfe_bookings b ON b.id=p_booking
 WHERE m.user_id IS NOT NULL AND m.user_id<>b.owner_id AND m.status='Active'
  AND 'admin'=ANY(public.bfe_roles_for(m.user_id))
  AND public.bfe_can_for(m.user_id,'calendar','approve','association')
 ON CONFLICT(recipient_id,event_key) DO NOTHING;
$$;
REVOKE ALL ON FUNCTION public.bfe_notify_booking_office(uuid,text,text,text) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.bfe_booking_notice_who(p_booking uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT coalesce((SELECT nullif(btrim(m.name),'') FROM public.members m WHERE m.user_id=b.owner_id ORDER BY m.id LIMIT 1),'A resident')
  ||' · '||f.name||' · '
  ||to_char(b.starts_at AT TIME ZONE 'Asia/Manila','FMDD Mon FMHH12:MI AM')||' to '
  ||CASE WHEN (b.starts_at AT TIME ZONE 'Asia/Manila')::date=(b.ends_at AT TIME ZONE 'Asia/Manila')::date
    THEN to_char(b.ends_at AT TIME ZONE 'Asia/Manila','FMHH12:MI AM')
    ELSE to_char(b.ends_at AT TIME ZONE 'Asia/Manila','FMDD Mon FMHH12:MI AM') END
 FROM public.bfe_bookings b JOIN public.bfe_facilities f ON f.id=b.facility_id WHERE b.id=p_booking;
$$;
REVOKE ALL ON FUNCTION public.bfe_booking_notice_who(uuid) FROM PUBLIC,anon,authenticated;

-- New booking. Deferred: reads the final booking at commit.
CREATE OR REPLACE FUNCTION public.bfe_notify_office_of_booking() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.bfe_bookings; c public.bfe_booking_checkout;
BEGIN
 SELECT * INTO b FROM public.bfe_bookings WHERE id=NEW.booking_id;
 SELECT * INTO c FROM public.bfe_booking_checkout WHERE booking_id=NEW.booking_id;
 -- Bookings Office records for a resident are already known to Office.
 IF b.id IS NULL OR c.booking_id IS NULL OR b.status<>'Pending'
  OR (auth.uid() IS NOT NULL AND auth.uid()<>b.owner_id) THEN RETURN NULL; END IF;
 PERFORM public.bfe_notify_booking_office(b.id,'New amenity booking',
  public.bfe_booking_notice_who(b.id)||' (Ref '||c.reference||'). Pencil booked until the 20% downpayment is verified. Open Amenity bookings to review it.',
  'booking-office:'||b.id::text);
 RETURN NULL;
END;$$;
REVOKE ALL ON FUNCTION public.bfe_notify_office_of_booking() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS bfe_notify_office_of_booking ON public.bfe_booking_checkout;
CREATE CONSTRAINT TRIGGER bfe_notify_office_of_booking
 AFTER INSERT ON public.bfe_booking_checkout DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION public.bfe_notify_office_of_booking();

-- Payment proof submitted (one notice per proof file).
CREATE OR REPLACE FUNCTION public.bfe_notify_office_of_booking_proof() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.proof_path IS NULL OR NEW.proof_path IS NOT DISTINCT FROM OLD.proof_path
  OR NEW.verified_at IS NOT NULL OR NEW.offered_centavos IS NULL THEN RETURN NULL; END IF;
 PERFORM public.bfe_notify_booking_office(NEW.booking_id,'Booking payment proof',
  public.bfe_booking_notice_who(NEW.booking_id)||' (Ref '||NEW.reference||'). Downpayment on the proof: PHP '
  ||to_char(NEW.offered_centavos/100.0,'FM999,999,999,990.00')||'. Open Amenity bookings to verify it.',
  'booking-proof:'||NEW.booking_id::text||':'||md5(NEW.proof_path));
 RETURN NULL;
END;$$;
REVOKE ALL ON FUNCTION public.bfe_notify_office_of_booking_proof() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS bfe_notify_office_of_booking_proof ON public.bfe_booking_checkout;
CREATE TRIGGER bfe_notify_office_of_booking_proof
 AFTER UPDATE OF proof_path,offered_centavos ON public.bfe_booking_checkout
 FOR EACH ROW EXECUTE FUNCTION public.bfe_notify_office_of_booking_proof();

-- Payment and bond cannot be changed at verification. Keep 102's approval
-- (all of its checks and postings) and run these two checks first.
DO $$
BEGIN
 IF to_regprocedure('public.bfe_approve_excel_booking_before_113(uuid,integer,bigint,bigint,bigint,text,text)') IS NULL THEN
  ALTER FUNCTION public.bfe_approve_excel_booking(uuid,integer,bigint,bigint,bigint,text,text) RENAME TO bfe_approve_excel_booking_before_113;
 END IF;
END;$$;
REVOKE ALL ON FUNCTION public.bfe_approve_excel_booking_before_113(uuid,integer,bigint,bigint,bigint,text,text) FROM PUBLIC,anon,authenticated;
CREATE OR REPLACE FUNCTION public.bfe_approve_excel_booking(p_id uuid,p_version integer,p_rental bigint,p_bond bigint,p_paid bigint,p_receipt text,p_note text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.bfe_bookings; c public.bfe_booking_checkout; q jsonb;
BEGIN
 -- Same permission check as 102, before reading anything.
 IF auth.uid() IS NULL OR NOT coalesce(public.bfe_can('calendar','view','association') AND public.bfe_can('calendar','approve','association') AND public.bfe_can('finance','approve','association'),false) THEN
  RAISE EXCEPTION 'Office booking approval and Finance payment approval permissions are required.' USING ERRCODE='42501';
 END IF;
 SELECT * INTO b FROM public.bfe_bookings WHERE id=p_id;
 SELECT * INTO c FROM public.bfe_booking_checkout WHERE booking_id=p_id;
 IF b.id IS NOT NULL AND c.booking_id IS NOT NULL AND c.payment_entry_id IS NULL THEN
  IF c.offered_centavos IS NOT NULL AND p_paid IS DISTINCT FROM c.offered_centavos THEN
   RAISE EXCEPTION 'The payment must match the amount on the resident''s payment proof.' USING ERRCODE='22023';
  END IF;
  SELECT public.bfe_pdf_booking_price(f.name,b.starts_at,b.ends_at,p.use_type,p.adults,p.children) INTO q
  FROM public.bfe_booking_prices p JOIN public.bfe_facilities f ON f.id=b.facility_id WHERE p.booking_id=b.id;
  IF q->>'bond_centavos' IS NOT NULL AND p_bond IS DISTINCT FROM (q->>'bond_centavos')::bigint THEN
   RAISE EXCEPTION 'The refundable bond is set by the amenity rates and cannot be changed.' USING ERRCODE='22023';
  END IF;
 END IF;
 RETURN public.bfe_approve_excel_booking_before_113(p_id,p_version,p_rental,p_bond,p_paid,p_receipt,p_note);
END;$$;
REVOKE ALL ON FUNCTION public.bfe_approve_excel_booking(uuid,integer,bigint,bigint,bigint,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bfe_approve_excel_booking(uuid,integer,bigint,bigint,bigint,text,text) TO authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;
