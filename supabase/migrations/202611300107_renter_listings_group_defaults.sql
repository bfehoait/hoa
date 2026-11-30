-- Owner-run AFTER 106. Owner decision, 30 November 2026: renters may post
-- their own Livelihood listings, the same as homeowners (view and create
-- their own listings). Finance statements stay homeowner-only; renters with
-- an approved household lot link keep the access 061 already gives them.
--  * bfe_legacy_can_for: only the homeowner Livelihood clause changes, to
--    homeowners and renters. The installed function is edited in place, like
--    045 and 061, so their changes are kept. It stops without changing
--    anything unless it finds exactly one such clause; rerunning is safe.
--  * bfe_group_base_can (106) is corrected to mirror the live base access:
--    it now includes 045's resident own Property view/create, which 106
--    missed (Group defaults showed Property as no access for residents), and
--    the renter Livelihood change above. 061's household-lot Finance access
--    depends on a person's lot link, not a role, so it is not a role default.
-- No roles, rules, assignments, grants, listings or lot links are changed.
BEGIN;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';
DO $patch$
DECLARE body text; definition text; changed text;
 old_clause text := $p$'homeowner'[[:space:]]*=[[:space:]]*ANY[[:space:]]*\([[:space:]]*v_roles[[:space:]]*\)[[:space:]]*AND[[:space:]]*p_module[[:space:]]*=[[:space:]]*'livelihood'$p$;
 new_clause text := $n$v_roles && ARRAY['homeowner','renter']::text[] AND p_module='livelihood'$n$;
BEGIN
 IF to_regprocedure('public.bfe_group_base_can(text,text,text,text,text)') IS NULL THEN
  RAISE EXCEPTION 'Install migration 106 before applying renter listings.';
 END IF;
 SELECT p.prosrc,pg_get_functiondef(p.oid) INTO body,definition
 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
 WHERE p.oid=to_regprocedure('public.bfe_legacy_can_for(uuid,text,text,text)')
  AND p.prosecdef AND p.provolatile='s' AND l.lanname='plpgsql';
 IF body IS NULL OR position(body IN definition)=0 THEN
  RAISE EXCEPTION 'Base access function not found as expected. No changes applied.';
 END IF;
 -- Already applied: nothing to do.
 IF position(regexp_replace(new_clause,'[[:space:]]','','g') IN regexp_replace(body,'[[:space:]]','','g'))>0 THEN
  RETURN;
 END IF;
 IF (SELECT count(*) FROM regexp_matches(body,old_clause,'g'))<>1 THEN
  RAISE EXCEPTION 'Expected exactly one homeowner Livelihood clause in base access. No changes applied; inspect it first.';
 END IF;
 changed:=regexp_replace(body,old_clause,new_clause);
 EXECUTE replace(definition,body,changed);
END;
$patch$;

-- Copied from 106 with two changes: residents' own Property (045) and
-- renters' own Livelihood listings (above). Keep in step with
-- bfe_legacy_can_for; supabase/tests/group-default-access.test.ts compares.
CREATE OR REPLACE FUNCTION public.bfe_group_base_can(p_kind text,p_subject text,p_module text,p_action text,p_scope text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE chosen text; v_roles text[];
BEGIN
 SELECT mode INTO chosen FROM public.bfe_tab_rules
 WHERE subject_kind=p_kind AND subject_id=p_subject AND module=p_module AND scope=p_scope;
 IF chosen='hidden' THEN RETURN false; END IF;
 IF chosen='view' THEN RETURN p_action IN ('view','summary'); END IF;
 IF chosen='edit' AND p_action IN ('view','summary','create','reply','status') THEN RETURN true; END IF;
 IF p_kind<>'role' OR p_module='technical' THEN RETURN false; END IF;
 -- Office area roles include the office admin role (095).
 v_roles:=CASE WHEN p_subject IN ('finance','grievance','maintenance') THEN ARRAY[p_subject,'admin'] ELSE ARRAY[p_subject] END;
 RETURN (p_module IN ('profile','support') AND p_action IN ('view','create') AND p_scope='own')
  OR (p_module IN ('community','hotlines') AND p_action='view' AND p_scope='approved')
  OR (v_roles && ARRAY['homeowner','renter']::text[] AND p_module='requests'
      AND p_action IN ('view','create','reply') AND p_scope='own')
  OR (v_roles && ARRAY['homeowner','renter']::text[] AND p_module IN ('calendar','property')
      AND p_action IN ('view','create') AND p_scope='own')
  OR (v_roles && ARRAY['homeowner','renter']::text[] AND p_module IN ('security','transport')
      AND p_action IN ('view','create') AND p_scope='own')
  OR ('homeowner'=ANY(v_roles) AND p_module='finance' AND p_action='view' AND p_scope='own')
  OR (v_roles && ARRAY['homeowner','renter']::text[] AND p_module='livelihood' AND p_action IN ('view','create') AND p_scope='own')
  OR ('board'=ANY(v_roles) AND p_action='view' AND p_scope='approved'
      AND p_module IN ('calendar','requests','finance','livelihood','documents'));
END;$$;
REVOKE ALL ON FUNCTION public.bfe_group_base_can(text,text,text,text,text) FROM PUBLIC,anon,authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;
