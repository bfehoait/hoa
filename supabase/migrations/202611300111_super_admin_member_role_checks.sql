-- Owner-run AFTER 110. Found 30 November 2026: assigning Super Admin failed
-- because the live members table has two CHECK constraints that were created
-- outside these migrations and list the allowed role names:
--   members_role_check        (role = ANY (ARRAY[...]))
--   members_extra_roles_check (extra_roles <@ ARRAY[...])
-- Neither allowed 'super_admin', so the database refused the change (and
-- would also refuse a new Super Admin account from Create account).
--  * Adds 'super_admin' to each constraint's own role list, keeping every role
--    the live constraint already allows (it is read, not retyped).
--  * Stops without changing anything unless each constraint exists, checks
--    the expected column and has exactly one role list. Rerunning is safe.
--  * Existing rows are re-validated when the constraint is re-added.
-- No members, roles or permissions are changed.
BEGIN;
SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';
DO $fix$
DECLARE c record; def text; changed text;
BEGIN
 FOR c IN SELECT * FROM (VALUES ('members_role_check','role'),('members_extra_roles_check','extra_roles')) AS x(name,col) LOOP
  SELECT pg_get_constraintdef(k.oid) INTO def FROM pg_constraint k
  WHERE k.conrelid='public.members'::regclass AND k.conname=c.name AND k.contype='c';
  IF def IS NULL THEN
   RAISE EXCEPTION 'Constraint % not found on members. No changes applied.', c.name;
  END IF;
  CONTINUE WHEN position('''super_admin''' IN def)>0;
  IF position(c.col IN def)=0 OR (SELECT count(*) FROM regexp_matches(def,'ARRAY\[','g'))<>1 THEN
   RAISE EXCEPTION 'Constraint % is not the expected role list. No changes applied; inspect it first.', c.name;
  END IF;
  changed:=regexp_replace(def,'ARRAY\[','ARRAY[''super_admin''::text, ');
  EXECUTE format('ALTER TABLE public.members DROP CONSTRAINT %I',c.name);
  EXECUTE format('ALTER TABLE public.members ADD CONSTRAINT %I %s',c.name,changed);
 END LOOP;
END;
$fix$;
COMMIT;
