-- Owner-run AFTER 105. Owner request, 30 November 2026: Office > Roles &
-- permissions > Group defaults must show accurate access.
-- Before this, bfe_access_editor reported current access only for a person.
-- For a role or committee, pages without a saved rule showed their switch as
-- off / "Not reported", and turning a page on showed every action as unknown.
--  * bfe_access_editor now also reports, for a role or committee, what a
--    member holding only that group would get from it, per page and action,
--    using the same layers as bfe_can_for (105): page rule (hidden / view
--    only), action rule (allow / deny), then the pre-105 check (page rule,
--    then a role's built-in access from 023).
--  * A committee has no built-in access, so only pages it sets are reported.
--  * Individual overrides, committee assignment grants and explicit denials
--    still apply to people on top of these defaults (shown per person).
--  * bfe_access_editor is copied from 105; only the group branch is added.
--    No rules, roles, assignments or grants are changed.
BEGIN;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';
DO $$
BEGIN
 IF to_regprocedure('public.bfe_can_before_action_rules(uuid,text,text,text)') IS NULL
    OR to_regclass('public.bfe_action_rules') IS NULL THEN
  RAISE EXCEPTION 'Install migration 105 before applying group default access.';
 END IF;
END;
$$;

-- The pre-105 check (014 bfe_can_for with 023 built-in access) for a member
-- holding only this role or committee, with no assignment grants.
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
  OR (v_roles && ARRAY['homeowner','renter']::text[] AND p_module='calendar'
      AND p_action IN ('view','create') AND p_scope='own')
  OR (v_roles && ARRAY['homeowner','renter']::text[] AND p_module IN ('security','transport')
      AND p_action IN ('view','create') AND p_scope='own')
  OR ('homeowner'=ANY(v_roles) AND p_module='finance' AND p_action='view' AND p_scope='own')
  OR ('homeowner'=ANY(v_roles) AND p_module='livelihood' AND p_action IN ('view','create') AND p_scope='own')
  OR ('board'=ANY(v_roles) AND p_action='view' AND p_scope='approved'
      AND p_module IN ('calendar','requests','finance','livelihood','documents'));
END;$$;

-- What a member holding only this role or committee gets from it. Mirrors
-- bfe_can_for (105). Keep in step with it: supabase/tests/
-- group-default-access.test.ts compares the two for single-role members.
CREATE OR REPLACE FUNCTION public.bfe_group_can(p_kind text,p_subject text,p_module text,p_action text,p_scope text) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE chosen text; v_effect text;
BEGIN
 IF p_kind IS NULL OR p_kind NOT IN ('role','committee') OR p_subject IS NULL OR p_module IS NULL OR p_action IS NULL OR p_scope IS NULL THEN RETURN false; END IF;
 SELECT mode INTO chosen FROM public.bfe_tab_rules
 WHERE subject_kind=p_kind AND subject_id=p_subject AND module=p_module AND scope=p_scope;
 IF chosen='hidden' OR (chosen='view' AND p_action NOT IN ('view','summary')) THEN RETURN false; END IF;
 SELECT effect INTO v_effect FROM public.bfe_action_rules
 WHERE subject_kind=p_kind AND subject_id=p_subject AND module=p_module AND action=p_action AND scope=p_scope;
 IF v_effect='deny' THEN RETURN false; END IF;
 IF v_effect='allow' THEN RETURN public.bfe_group_base_can(p_kind,p_subject,p_module,'view',p_scope); END IF;
 RETURN public.bfe_group_base_can(p_kind,p_subject,p_module,p_action,p_scope);
END;$$;
REVOKE ALL ON FUNCTION public.bfe_group_base_can(text,text,text,text,text),public.bfe_group_can(text,text,text,text,text) FROM PUBLIC,anon,authenticated;

-- Copied from 105; only the ELSE branch (group defaults) is added.
CREATE OR REPLACE FUNCTION public.bfe_access_editor(p_kind text,p_subject text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE target uuid;held text[];snapshot jsonb;effective jsonb;sources jsonb;
BEGIN
 IF NOT public.bfe_is_access_manager() THEN RAISE EXCEPTION 'Access manager permission required.' USING ERRCODE='42501'; END IF;
 IF p_kind IS NULL OR p_kind NOT IN ('user','role','committee') OR p_subject IS NULL OR length(p_subject)>100 THEN RAISE EXCEPTION 'Choose an account or group.' USING ERRCODE='22023'; END IF;
 IF p_kind='user' THEN
 target:=p_subject::uuid;held:=public.bfe_assigned_roles_for(target);
 IF (SELECT count(*) FROM public.members WHERE user_id=target)<>1 THEN RAISE EXCEPTION 'Exactly one linked account is required.' USING ERRCODE='22023'; END IF;
 ELSIF p_kind='role' AND p_subject NOT IN ('admin','homeowner','renter','board','security','driver','finance','grievance','maintenance') THEN RAISE EXCEPTION 'Choose a known role.' USING ERRCODE='22023';
 ELSIF p_kind='committee' AND NOT EXISTS(SELECT 1 FROM public.bfe_access_committees WHERE id=p_subject) THEN RAISE EXCEPTION 'Choose a known committee.' USING ERRCODE='22023'; END IF;
 snapshot:=jsonb_build_object('rules',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.scope,x.module) FROM (SELECT module,scope,mode FROM public.bfe_tab_rules WHERE subject_kind=p_kind AND subject_id=p_subject) x),'[]'::jsonb),
 'actions',coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.scope,x.module,x.action) FROM (SELECT module,scope,action,effect FROM public.bfe_action_rules WHERE subject_kind=p_kind AND subject_id=p_subject) x),'[]'::jsonb));
 IF target IS NOT NULL THEN
 SELECT jsonb_object_agg(m||':'||s,vals) INTO effective FROM (
 SELECT m,s,(SELECT jsonb_object_agg(a,public.bfe_can_for(target,m,a,s)) FROM unnest(ARRAY['view','create','reply','status','assign','publish','approve','export','manage']) a) vals
 FROM unnest(ARRAY['overview','people','registrations','profiles','property','requests','messages','operations','finance','calendar','security','community','hotlines','livelihood','transport','documents','elections','reports','audit']) m CROSS JOIN unnest(ARRAY['own','approved','assigned','association']) s
 WHERE (s='association' AND (held && ARRAY['admin','finance','grievance','maintenance','board','security','driver','developer']::text[] OR EXISTS(SELECT 1 FROM public.bfe_access_assignments a WHERE a.user_id=target AND a.revoked_at IS NULL AND a.starts_at<=now() AND (a.expires_at IS NULL OR a.expires_at>now()))))
 OR (s='own' AND held && ARRAY['homeowner','renter']::text[] AND m IN ('property','requests','finance','calendar','security','livelihood','transport','documents'))
 OR (s='approved' AND m IN ('community','hotlines','livelihood','transport','documents','elections','reports'))
 OR EXISTS(SELECT 1 FROM public.bfe_tab_rules t WHERE t.subject_kind='user' AND t.subject_id=p_subject AND t.module=m AND t.scope=s)
 OR EXISTS(SELECT 1 FROM public.bfe_action_rules t WHERE t.subject_kind='user' AND t.subject_id=p_subject AND t.module=m AND t.scope=s)) q;
 SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) INTO sources FROM (
 SELECT 'module' AS type,t.subject_kind,t.subject_id,t.module,t.scope,NULL::text AS action,t.mode AS value FROM public.bfe_tab_rules t WHERE (t.subject_kind='user' AND t.subject_id=p_subject) OR (t.subject_kind='role' AND t.subject_id=ANY(held)) OR (t.subject_kind='committee' AND EXISTS(SELECT 1 FROM public.bfe_access_assignments a WHERE a.user_id=target AND a.committee_id=t.subject_id AND a.revoked_at IS NULL AND a.starts_at<=now() AND (a.expires_at IS NULL OR a.expires_at>now())))
 UNION ALL SELECT 'action',t.subject_kind,t.subject_id,t.module,t.scope,t.action,t.effect FROM public.bfe_action_rules t WHERE (t.subject_kind='user' AND t.subject_id=p_subject) OR (t.subject_kind='role' AND t.subject_id=ANY(held)) OR (t.subject_kind='committee' AND EXISTS(SELECT 1 FROM public.bfe_access_assignments a WHERE a.user_id=target AND a.committee_id=t.subject_id AND a.revoked_at IS NULL AND a.starts_at<=now() AND (a.expires_at IS NULL OR a.expires_at>now())))
 UNION ALL SELECT 'grant','committee',a.committee_id,g.module,g.scope,g.action,g.effect FROM public.bfe_access_assignments a JOIN public.bfe_access_grants g ON g.assignment_id=a.id WHERE a.user_id=target AND a.revoked_at IS NULL AND a.starts_at<=now() AND (a.expires_at IS NULL OR a.expires_at>now())) x;
 ELSE
 -- Group defaults (106): what this role or committee alone gives. Roles are
 -- reported on every page; a committee only on pages it sets.
 SELECT jsonb_object_agg(m||':'||s,vals) INTO effective FROM (
 SELECT m,s,(SELECT jsonb_object_agg(a,public.bfe_group_can(p_kind,p_subject,m,a,s)) FROM unnest(ARRAY['view','create','reply','status','assign','publish','approve','export','manage']) a) vals
 FROM unnest(ARRAY['overview','people','registrations','profiles','property','requests','messages','operations','finance','calendar','security','community','hotlines','livelihood','transport','documents','elections','reports','audit']) m CROSS JOIN unnest(ARRAY['own','approved','assigned','association']) s
 WHERE p_kind='role'
 OR EXISTS(SELECT 1 FROM public.bfe_tab_rules t WHERE t.subject_kind=p_kind AND t.subject_id=p_subject AND t.module=m AND t.scope=s)
 OR EXISTS(SELECT 1 FROM public.bfe_action_rules t WHERE t.subject_kind=p_kind AND t.subject_id=p_subject AND t.module=m AND t.scope=s)) q;
 END IF;
 RETURN jsonb_build_object('snapshot',snapshot,'effective',effective,'sources',coalesce(sources,'[]'::jsonb),'roles',coalesce(to_jsonb(held),'[]'::jsonb),'manager',EXISTS(SELECT 1 FROM public.bfe_access_managers WHERE user_id=target AND active));
END;$$;
REVOKE ALL ON FUNCTION public.bfe_access_editor(text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bfe_access_editor(text,text) TO authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;
