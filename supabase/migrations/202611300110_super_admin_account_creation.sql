-- Owner-run AFTER 109. Owner request, 30 November 2026: Office > Create account
-- can create a Super Admin account. Only a Developer may do so (109's rule).
--  * The deferred Auth linking trigger function (bfe_link_manual_auth_account,
--    025) accepts role super_admin and refuses it unless the creating account
--    is a Developer. This check is needed because the trigger runs without a
--    signed-in user, so 109's members guard does not apply to it.
--  * The installed function is edited in place (like 045/061/107), changing
--    only the accepted role list and adding the Developer check. It stops
--    without changing anything unless each edit point is found exactly once;
--    rerunning is safe.
--  * Atomic Auth/member linking, receipts, retries, member_linked confirmation
--    and the existing delegation ceiling are unchanged.
-- Requires redeploying bfe-create-account (its role list is shared with the
-- frontend; regenerate docs/setup/bfe-create-account.editor.txt).
BEGIN;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';
DO $patch$
DECLARE body text; definition text; changed text;
 roles_old text := $p$v_role[[:space:]]+NOT[[:space:]]+IN[[:space:]]*\([[:space:]]*'admin'[[:space:]]*,[[:space:]]*'homeowner'[[:space:]]*,[[:space:]]*'renter'[[:space:]]*,[[:space:]]*'board'[[:space:]]*,[[:space:]]*'security'[[:space:]]*,[[:space:]]*'driver'[[:space:]]*\)$p$;
 roles_new text := $n$v_role NOT IN ('admin','homeowner','renter','board','security','driver','super_admin')$n$;
 anchor text := $a$PERFORM[[:space:]]+pg_advisory_xact_lock\(hashtextextended\('bfe-manual-account:'\|\|v_actor::text,0\)\);$a$;
 guard text := $g$PERFORM pg_advisory_xact_lock(hashtextextended('bfe-manual-account:'||v_actor::text,0));
 -- 110: only a Developer may create a Super Admin account (109's rule).
 IF v_role='super_admin' AND NOT ('developer'=ANY(public.bfe_roles_for(v_actor))) THEN
  RAISE EXCEPTION 'Only a developer may create a Super Admin account.' USING ERRCODE='42501';
 END IF;$g$;
BEGIN
 IF to_regprocedure('public.bfe_guard_super_admin_members()') IS NULL THEN
  RAISE EXCEPTION 'Install migration 109 before allowing Super Admin account creation.';
 END IF;
 SELECT p.prosrc,pg_get_functiondef(p.oid) INTO body,definition
 FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
 WHERE p.oid=to_regprocedure('public.bfe_link_manual_auth_account()')
  AND p.prosecdef AND l.lanname='plpgsql';
 IF body IS NULL OR position(body IN definition)=0 THEN
  RAISE EXCEPTION 'Account linking function not found as expected. No changes applied.';
 END IF;
 -- Already applied: nothing to do.
 IF position('Only a developer may create a Super Admin account.' IN body)>0 THEN RETURN; END IF;
 IF (SELECT count(*) FROM regexp_matches(body,roles_old,'g'))<>1
  OR (SELECT count(*) FROM regexp_matches(body,anchor,'g'))<>1 THEN
  RAISE EXCEPTION 'Account linking function differs from the reviewed version. No changes applied; inspect it first.';
 END IF;
 changed:=regexp_replace(regexp_replace(body,roles_old,roles_new),anchor,replace(guard,'\','\\'));
 EXECUTE replace(definition,body,changed);
END;
$patch$;

NOTIFY pgrst,'reload schema';
COMMIT;
