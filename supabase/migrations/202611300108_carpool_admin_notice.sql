-- Owner-run after 107 (needs 098; 096 and 097 are not required; see the
-- trigger and pending-carpool steps at the end). Renumbered from 099 on
-- 30 November 2026 to avoid main's 099_excel_pass_workflows; the owner
-- already applied the earlier 099 text live, and rerunning this is safe.
-- The notification path step now only ADDS its links to the current list,
-- like 102-104; the earlier text replaced the whole list and could drop links
-- that 102-104 added. Owner request, 26 November 2026: carpools never need
-- admin approval. A carpool appears for other homeowners (and renters) as soon
-- as it is posted. Admins are notified of every carpool so the office keeps a
-- history of who offered or asked for a ride; the notice is informational
-- only and asks for no decision.
--  * Every active admin (other than the poster) gets a bell notification
--    naming the poster, whether they are offering or looking for a ride, the
--    title and departure date. It opens the office carpool history.
--  * Admins get this notice instead of the resident notice, so an admin who
--    is also a homeowner is not notified twice.
--  * Other homeowners (and renters) are told plainly whether a neighbour is
--    offering or needs a carpool, with the title and departure date.
--  * A carpool can no longer wait for office approval: posting one without
--    publication consent, or with a departure date outside today up to one
--    year ahead, is refused with a message the poster can act on. (Before,
--    such carpools were left Submitted for office review.)
--  * The audit history keeps the 098 "Published automatically ..." entry.
--  * Works with or without 073, like 098.
--  * Creates the two carpool triggers if missing and publishes carpools still
--    waiting for review that have consent and a date from today to +1 year.
BEGIN;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';

-- Admin carpool notices open the office carpool history; residents' open
-- Carpool. Only ADD the links that are missing, keeping every link already
-- allowed (as 102-104 do), so no other notification is blocked.
DO $$
DECLARE rule text; missing text[];
BEGIN
 SELECT pg_get_expr(conbin,conrelid) INTO rule FROM pg_constraint
 WHERE conrelid='public.bfe_notifications'::regclass AND conname='bfe_notifications_path_check';
 IF rule IS NULL THEN RAISE EXCEPTION 'Review the notification path policy before installing carpool notices.'; END IF;
 SELECT array_agg(p) INTO missing FROM unnest(ARRAY['/directory/transport','/office/review/carpools']) p
 WHERE position(''''||p||'''' IN rule)=0;
 IF missing IS NOT NULL THEN
  ALTER TABLE public.bfe_notifications DROP CONSTRAINT bfe_notifications_path_check;
  EXECUTE format('ALTER TABLE public.bfe_notifications ADD CONSTRAINT bfe_notifications_path_check CHECK (path = ANY (%L::text[]) OR (%s))',missing,rule);
 END IF;
END;$$;

CREATE OR REPLACE FUNCTION public.bfe_carpool_auto_publish() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE v_until timestamptz;
BEGIN
 IF NEW.module='carpools' AND NEW.status='Submitted' THEN
  IF NOT coalesce(NEW.publication_consent,false) THEN
   RAISE EXCEPTION 'Carpools are shown to your neighbours as soon as you post them. Tick the consent box to post.'
    USING ERRCODE='22023';
  END IF;
  IF coalesce(NEW.fields->>'date','') ~ '^\d{4}-\d{2}-\d{2}$' THEN
   v_until:=((NEW.fields->>'date')::date+1)::timestamp AT TIME ZONE 'Asia/Manila';
  END IF;
  IF v_until IS NULL OR v_until<=now() OR v_until>now()+interval '366 days' THEN
   RAISE EXCEPTION 'Choose a departure date from today up to one year ahead.'
    USING ERRCODE='22023';
  END IF;
  NEW.status:='Published';
  NEW.public_title:=NEW.title;
  NEW.public_body:=NEW.detail;
  NEW.audience:='homeowner';
  NEW.expires_at:=v_until;
  -- Keys that are not columns are ignored, so this is safe without 073.
  NEW:=jsonb_populate_record(NEW,jsonb_build_object('audiences',ARRAY['homeowner','renter']));
 END IF;
 RETURN NEW;
END;$$;
REVOKE ALL ON FUNCTION public.bfe_carpool_auto_publish() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.bfe_carpool_notify_homeowners() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE v_roles text[]; v_poster text; v_looking boolean; v_when text;
BEGIN
 -- Renters are notified only where they can see the carpool (073 applied).
 v_roles:=CASE WHEN to_jsonb(NEW) ? 'audiences' THEN ARRAY['homeowner','renter'] ELSE ARRAY['homeowner'] END;
 v_looking:=coalesce(NEW.fields->>'kind','')='Looking for a ride';
 INSERT INTO public.bfe_feature_audit(record_id,actor_id,action,note)
 VALUES(NEW.id,NEW.owner_id,'Published',CASE WHEN cardinality(v_roles)=2
  THEN 'Published automatically to homeowners and renters on submission'
  ELSE 'Published automatically to homeowners on submission' END);

 -- Admins: informational notice for the office history. No decision needed.
 SELECT coalesce(nullif(btrim(m.name),''),'A member')||coalesce(' ('||nullif(btrim(m.unit),'')||')','')
 INTO v_poster FROM public.members m WHERE m.user_id=NEW.owner_id ORDER BY m.id LIMIT 1;
 v_when:=CASE WHEN coalesce(NEW.fields->>'date','') ~ '^\d{4}-\d{2}-\d{2}$'
  THEN ' Departs '||to_char((NEW.fields->>'date')::date,'FMDD Mon YYYY')
   ||coalesce(' at '||nullif(btrim(NEW.fields->>'time'),''),'')||'.' ELSE '' END;
 INSERT INTO public.bfe_notifications(recipient_id,kind,title,body,path,event_key)
 SELECT DISTINCT a.user_id,'community',
  CASE WHEN v_looking THEN 'Carpool posted: looking for a ride' ELSE 'Carpool posted: offering a ride' END,
  left(coalesce(v_poster,'A member')||CASE WHEN v_looking THEN ' is looking for a ride: ' ELSE ' is offering a ride: ' END
   ||NEW.title||'.'||v_when||' It is already visible to residents; no approval is needed.',1000),
  '/office/review/carpools','carpool-admin:'||NEW.id::text
 FROM public.members a
 WHERE a.user_id IS NOT NULL AND a.user_id<>NEW.owner_id AND a.status='Active'
  AND 'admin'=ANY(public.bfe_roles_for(a.user_id))
 ON CONFLICT(recipient_id,event_key) DO NOTHING;

 -- Residents (homeowners, and renters where 073 is applied), excluding admins
 -- who already received the office notice above.
 INSERT INTO public.bfe_notifications(recipient_id,kind,title,body,path,event_key)
 SELECT DISTINCT m.user_id,'community',
  CASE WHEN v_looking THEN 'A neighbour needs a carpool' ELSE 'A neighbour is offering a carpool' END,
  left(NEW.title||'.'||v_when||' Open Carpool to see the details.',1000),
  '/directory/transport','carpool:'||NEW.id::text
 FROM public.members m
 WHERE m.user_id IS NOT NULL AND m.user_id<>NEW.owner_id AND m.status='Active'
  AND public.bfe_roles_for(m.user_id) && v_roles
  AND NOT ('admin'=ANY(public.bfe_roles_for(m.user_id)))
 ON CONFLICT(recipient_id,event_key) DO NOTHING;
 RETURN NULL;
END;$$;
REVOKE ALL ON FUNCTION public.bfe_carpool_notify_homeowners() FROM PUBLIC,anon,authenticated;

-- The live readiness check (26 November 2026) found the 096 triggers missing:
-- 098 had replaced the functions, but nothing called them. (Re)create both
-- triggers here so carpools are posted and notified whether or not 096 ran.
DROP TRIGGER IF EXISTS bfe_carpool_auto_publish ON public.bfe_feature_records;
CREATE TRIGGER bfe_carpool_auto_publish BEFORE INSERT ON public.bfe_feature_records
 FOR EACH ROW WHEN (NEW.module='carpools') EXECUTE FUNCTION public.bfe_carpool_auto_publish();
DROP TRIGGER IF EXISTS bfe_carpool_notify_homeowners ON public.bfe_feature_records;
CREATE TRIGGER bfe_carpool_notify_homeowners AFTER INSERT ON public.bfe_feature_records
 FOR EACH ROW WHEN (NEW.module='carpools' AND NEW.status='Published')
 EXECUTE FUNCTION public.bfe_carpool_notify_homeowners();

-- Carpools still waiting for office review (because 096/097 never ran live)
-- are published with the same rule as 097: publication consent and a
-- departure date from today up to one year ahead. Homeowners and renters see
-- them (renters only where 073's audiences column exists). No notifications
-- are sent for these older carpools. Others (no consent, past date) are left
-- as they are; they stay in the office carpool history.
WITH eligible AS (
 SELECT r.id,((r.fields->>'date')::date+1)::timestamp AT TIME ZONE 'Asia/Manila' AS until
 FROM public.bfe_feature_records r
 WHERE r.module='carpools' AND r.status IN ('Submitted','In review','Reviewed')
  AND r.publication_consent AND coalesce(r.fields->>'date','') ~ '^\d{4}-\d{2}-\d{2}$'
 FOR UPDATE
), published AS (
 UPDATE public.bfe_feature_records r
 SET status='Published',public_title=r.title,public_body=r.detail,
  audience='homeowner',expires_at=e.until,version=r.version+1,updated_at=now()
 FROM eligible e WHERE r.id=e.id AND e.until>now() AND e.until<=now()+interval '366 days'
 RETURNING r.id,r.owner_id
)
INSERT INTO public.bfe_feature_audit(record_id,actor_id,action,note)
SELECT id,owner_id,'Published','Published to residents by the carpool no-approval update (owner request)'
FROM published;
-- Renters too, where 073 is applied. Set separately because 073's trigger
-- clears audiences whenever the legacy audience column is updated.
DO $do$
BEGIN
 IF EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='public'
  AND table_name='bfe_feature_records' AND column_name='audiences') THEN
  EXECUTE $q$
   UPDATE public.bfe_feature_records r SET audiences=ARRAY['homeowner','renter']
   WHERE r.module='carpools' AND r.status='Published' AND r.audiences IS NULL
    AND EXISTS(SELECT 1 FROM public.bfe_feature_audit a WHERE a.record_id=r.id AND a.action='Published'
     AND a.note='Published to residents by the carpool no-approval update (owner request)')
  $q$;
 END IF;
END$do$;

NOTIFY pgrst,'reload schema';
COMMIT;
