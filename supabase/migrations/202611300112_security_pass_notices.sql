-- Owner-run AFTER 111. Owner request, 30 November 2026: visitor and delivery
-- passes need no Office or Super Admin approval; they go straight to Security,
-- and Security is notified that a homeowner has a visitor or a delivery.
--  * Routing is unchanged: since 099 (main), only gate passes need Office
--    approval; visitor and small-delivery passes wait for Security only.
--  * New: when a resident creates a visitor or small-delivery pass, every
--    active Security account that can accept passes (security status
--    permission on association records) gets a bell notification naming
--    the resident, lot, visitor and time window, linking to the gate desk.
--  * Not notified: gate passes (Office approves first) and Security's own
--    walk-in passes. Office admins and Super Admins are not notified.
--  * A deferred trigger reads the final row at commit, because pass creation
--    fills in the pass type after the first insert.
--  * Adds /security/gate to the allowed notification links (only adds).
-- No passes, roles or permissions are changed.
BEGIN;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';

DO $$
DECLARE rule text;
BEGIN
 SELECT pg_get_expr(conbin,conrelid) INTO rule FROM pg_constraint
 WHERE conrelid='public.bfe_notifications'::regclass AND conname='bfe_notifications_path_check';
 IF rule IS NULL THEN RAISE EXCEPTION 'Review the notification path policy before installing Security pass notices.'; END IF;
 IF position('''/security/gate''' IN rule)=0 THEN
  ALTER TABLE public.bfe_notifications DROP CONSTRAINT bfe_notifications_path_check;
  EXECUTE 'ALTER TABLE public.bfe_notifications ADD CONSTRAINT bfe_notifications_path_check CHECK (path = ''/security/gate'' OR ('||rule||'))';
 END IF;
END;$$;

CREATE OR REPLACE FUNCTION public.bfe_notify_security_of_pass() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE p public.bfe_visitor_passes; v_lot text; v_resident text; v_when text; v_delivery boolean;
BEGIN
 SELECT * INTO p FROM public.bfe_visitor_passes WHERE id=NEW.id;
 IF NOT FOUND OR p.walk_in OR p.status<>'Pending' OR p.pass_kind NOT IN ('visitor','small_delivery') THEN
  RETURN NULL;
 END IF;
 v_delivery:=p.pass_kind='small_delivery';
 SELECT l.physical_id INTO v_lot FROM public.bfe_lots l WHERE l.id=p.lot_id;
 SELECT coalesce(nullif(btrim(m.name),''),'A resident') INTO v_resident
 FROM public.members m WHERE m.user_id=p.owner_id ORDER BY m.id LIMIT 1;
 v_when:=to_char(p.valid_from AT TIME ZONE 'Asia/Manila','FMDD Mon FMHH12:MI AM')||' to '||
  CASE WHEN (p.valid_from AT TIME ZONE 'Asia/Manila')::date=(p.valid_until AT TIME ZONE 'Asia/Manila')::date
   THEN to_char(p.valid_until AT TIME ZONE 'Asia/Manila','FMHH12:MI AM')
   ELSE to_char(p.valid_until AT TIME ZONE 'Asia/Manila','FMDD Mon FMHH12:MI AM') END;
 INSERT INTO public.bfe_notifications(recipient_id,kind,title,body,path,event_key)
 SELECT DISTINCT m.user_id,'access',
  CASE WHEN v_delivery THEN 'New delivery pass' ELSE 'New visitor pass' END,
  left(coalesce(v_resident,'A resident')||coalesce(' ('||v_lot||')','')
   ||CASE WHEN v_delivery THEN ' has a delivery: ' ELSE ' has a visitor: ' END
   ||p.visitor||' · '||v_when||'. Open the gate desk to check and accept it.',1000),
  '/security/gate','pass-security:'||p.id::text
 FROM public.members m
 WHERE m.user_id IS NOT NULL AND m.user_id<>p.owner_id AND m.status='Active'
  AND 'security'=ANY(public.bfe_roles_for(m.user_id))
  AND public.bfe_can_for(m.user_id,'security','status','association')
 ON CONFLICT(recipient_id,event_key) DO NOTHING;
 RETURN NULL;
END;$$;
REVOKE ALL ON FUNCTION public.bfe_notify_security_of_pass() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS bfe_notify_security_of_pass ON public.bfe_visitor_passes;
CREATE CONSTRAINT TRIGGER bfe_notify_security_of_pass
 AFTER INSERT ON public.bfe_visitor_passes DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW EXECUTE FUNCTION public.bfe_notify_security_of_pass();

NOTIFY pgrst,'reload schema';
COMMIT;
