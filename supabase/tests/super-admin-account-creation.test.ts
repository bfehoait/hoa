import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

// Migration 110: Create account can make a Super Admin, but only for a
// Developer. Setup follows manual-account-integrity.test.ts (real 025/077).
const db = new PGlite();
const actor = "91000000-0000-4000-8000-000000000001";
const target = "91000000-0000-4000-8000-000000000002";
const email = "synthetic-member@example.invalid";
const migration = (name: string) =>
  readFile(new URL(`../migrations/${name}`, import.meta.url), "utf8");

async function transaction(action: () => Promise<unknown>) {
  await db.exec("BEGIN");
  try {
    const result = await action();
    await db.exec("COMMIT");
    return result;
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}
// An Office admin delegated to manage access and create accounts.
const officeAdmin = "91000000-0000-4000-8000-000000000003";
async function create(
  role: string,
  options: { actor?: string; id?: string; email?: string; unit?: string } = {},
) {
  return transaction(async () => {
    const id = options.id ?? target;
    await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [
      id,
      options.email ?? email,
    ]);
    await db.query(
      "UPDATE auth.users SET email_confirmed_at=now(),raw_app_meta_data=$2::jsonb WHERE id=$1",
      [
        id,
        JSON.stringify({
          bfe_manual_account: {
            actor_id: options.actor ?? actor,
            request_id: crypto.randomUUID(),
            name: "Synthetic member",
            unit: options.unit ?? "",
            role,
            reason: "Synthetic local account verification",
          },
        }),
      ],
    );
  });
}
const memberRole = async (id: string) =>
  (
    await db.query<{ role: string }>(
      "SELECT role FROM public.members WHERE user_id=$1",
      [id],
    )
  ).rows[0]?.role;
const linkingSource = async () =>
  (
    await db.query<{ src: string }>(
      "SELECT prosrc AS src FROM pg_proc WHERE oid=to_regprocedure('public.bfe_link_manual_auth_account()')",
    )
  ).rows[0].src;

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,
      raw_app_meta_data jsonb DEFAULT '{}',email_confirmed_at timestamptz);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
      SELECT current_setting('request.jwt.claim.role',true) $$;
    CREATE TABLE public.members(id text PRIMARY KEY,user_id uuid,name text,email text,
      unit text,role text,extra_roles text[] DEFAULT '{}',status text);
    CREATE TABLE public.bfe_access_managers(user_id uuid,active boolean);
    CREATE TABLE public.bfe_account_audit(id bigint GENERATED ALWAYS AS IDENTITY,
      actor_id uuid,target_id uuid,action text,details jsonb);
    -- Narrow synthetic policy: the delegated Office admin may view and create
    -- people; nobody else holds a permission (Developers bypass these checks).
    CREATE FUNCTION public.bfe_can_for(uuid,text,text,text) RETURNS boolean
      LANGUAGE sql STABLE AS $$
      SELECT $1='${officeAdmin}'::uuid AND $2='people' AND $3 IN ('view','create') $$;
    -- 110 requires 109; only its presence is checked here.
    CREATE FUNCTION public.bfe_guard_super_admin_members() RETURNS trigger
      LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
  `);
  const accounts = await migration(
    "202611050004_accounts_notifications_developer.sql",
  );
  await db.exec(
    accounts.slice(
      accounts.indexOf("CREATE FUNCTION public.bfe_roles_for"),
      accounts.indexOf("CREATE FUNCTION public.bfe_can_for"),
    ),
  );
  // As on live after 109: super_admin is a recognised role (and includes the
  // office admin role), so a new Super Admin account has effective roles.
  await db.exec(`CREATE OR REPLACE FUNCTION public.bfe_roles_for(p_user_id uuid) RETURNS text[]
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
    SELECT CASE WHEN 'super_admin'=ANY(r) AND NOT ('admin'=ANY(r)) THEN array_append(r,'admin') ELSE r END
    FROM (SELECT coalesce(array_agg(DISTINCT assigned.role),ARRAY[]::text[]) AS r
     FROM public.members m CROSS JOIN LATERAL unnest(array_prepend(m.role,coalesce(m.extra_roles,ARRAY[]::text[]))) assigned(role)
     WHERE m.user_id=p_user_id AND m.status='Active'
     AND assigned.role=ANY(ARRAY['admin','developer','homeowner','renter','board','security','driver','super_admin']::text[])
     AND (SELECT count(*) FROM public.members d WHERE d.user_id=p_user_id)=1) x;
    $$;`);
  await db.exec(await migration("202611090025_manual_account_creation.sql"));
  await db.exec(
    await migration("202611140077_manual_account_connection_integrity.sql"),
  );
  await db.exec(
    await migration("202611300110_super_admin_account_creation.sql"),
  );
}, 30000);

beforeEach(async () => {
  await db.exec(`DELETE FROM auth.users; DELETE FROM public.members;
    DELETE FROM public.bfe_account_audit; DELETE FROM public.bfe_access_managers;
    SELECT set_config('request.jwt.claim.role','service_role',false);`);
  for (const [id, name, role, extra] of [
    [actor, "synthetic-staff", "admin", ["developer"]],
    [officeAdmin, "synthetic-office", "admin", []],
  ] as const) {
    await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [
      id,
      name + "@example.invalid",
    ]);
    await db.query(
      "INSERT INTO public.members(id,user_id,name,email,role,extra_roles,status) VALUES($1,$2,'Synthetic staff',$3,$4,$5,'Active')",
      [name, id, name + "@example.invalid", role, extra],
    );
  }
  await db.query("INSERT INTO public.bfe_access_managers VALUES($1,true)", [
    officeAdmin,
  ]);
});
afterAll(() => db.close());

it("lets a Developer create a Super Admin account, linked and confirmed", async () => {
  await create("super_admin");
  expect(await memberRole(target)).toBe("super_admin");
  const result = (
    await db.query<{ result: { created: boolean; member_linked?: boolean } }>(
      "SELECT public.bfe_manual_account_preflight($1,$2,$3) AS result",
      [
        actor,
        (
          await db.query<{ request_id: string }>(
            "SELECT request_id FROM public.bfe_manual_account_receipts WHERE target_id=$1",
            [target],
          )
        ).rows[0].request_id,
        email,
      ],
    )
  ).rows[0].result;
  expect(result).toMatchObject({ created: true, member_linked: true });
});
it("refuses a Super Admin account from a delegated Office admin, creating nothing", async () => {
  await expect(create("super_admin", { actor: officeAdmin })).rejects.toThrow(
    "Only a developer may create a Super Admin account.",
  );
  expect(
    (
      await db.query<{ n: number }>(
        "SELECT (SELECT count(*) FROM auth.users WHERE id=$1)+(SELECT count(*) FROM public.members WHERE user_id=$1) AS n",
        [target],
      )
    ).rows[0].n,
  ).toBe(0);
});
it("still lets the delegated Office admin create ordinary accounts", async () => {
  await create("homeowner", { actor: officeAdmin, unit: "1-01-005" });
  expect(await memberRole(target)).toBe("homeowner");
});
it("still refuses unknown roles", async () => {
  await expect(create("developer")).rejects.toThrow(
    "Invalid manual account details.",
  );
});
it("can be run again without changing the linking function", async () => {
  const before = await linkingSource();
  expect(before).toContain("'super_admin'");
  await db.exec(
    await migration("202611300110_super_admin_account_creation.sql"),
  );
  expect(await linkingSource()).toBe(before);
});
