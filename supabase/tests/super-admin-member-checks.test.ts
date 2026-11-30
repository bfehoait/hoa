import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, expect, it } from "vitest";

// Migration 111: the live members table has role CHECK constraints created
// outside the migrations. This mirrors their shape with synthetic rows.
const db = new PGlite();
const run111 = async () =>
  db.exec(
    await readFile(
      new URL(
        "../migrations/202611300111_super_admin_member_role_checks.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
const roles = [
  "admin",
  "homeowner",
  "renter",
  "security",
  "board",
  "driver",
  "developer",
  "finance",
  "grievance",
  "maintenance",
];
const definitions = async () =>
  (
    await db.query<{ conname: string; def: string }>(
      "SELECT conname,pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='public.members'::regclass AND contype='c' ORDER BY conname",
    )
  ).rows;
const insert = (id: string, role: string, extra: string[] = []) =>
  db.query(
    "INSERT INTO public.members(id,role,extra_roles,status) VALUES($1,$2,$3,'Active')",
    [id, role, extra],
  );

beforeAll(async () => {
  const list = roles.map((r) => `'${r}'`).join(",");
  await db.exec(`CREATE TABLE public.members(id text PRIMARY KEY,role text,
    extra_roles text[] DEFAULT '{}',status text,
    CONSTRAINT members_role_check CHECK (role = ANY (ARRAY[${list}])),
    CONSTRAINT members_extra_roles_check CHECK (extra_roles <@ ARRAY[${list}]),
    CONSTRAINT members_status_check CHECK (status = ANY (ARRAY['Invited','Active','Suspended'])));`);
  await insert("existing", "finance", ["homeowner"]);
});
afterAll(() => db.close());

it("refuses Super Admin before 111, as live did", async () => {
  await expect(insert("before", "super_admin")).rejects.toThrow(
    "members_role_check",
  );
  await expect(insert("before", "admin", ["super_admin"])).rejects.toThrow(
    "members_extra_roles_check",
  );
});
it("accepts Super Admin after 111 and keeps every existing role", async () => {
  await run111();
  await insert("main-role", "super_admin");
  await insert("extra-role", "admin", ["super_admin", "renter"]);
  for (const role of roles) await insert("kept-" + role, role, [role]);
  await expect(insert("unknown", "owner")).rejects.toThrow(
    "members_role_check",
  );
  await expect(insert("unknown", "admin", ["owner"])).rejects.toThrow(
    "members_extra_roles_check",
  );
  // Other constraints are untouched.
  await expect(
    db.query(
      "INSERT INTO public.members(id,role,status) VALUES('bad-status','admin','Other')",
    ),
  ).rejects.toThrow("members_status_check");
});
it("can be run again without changing anything", async () => {
  const before = await definitions();
  await run111();
  expect(await definitions()).toEqual(before);
});
it("stops without changes if a role constraint is missing", async () => {
  const fresh = new PGlite();
  await fresh.exec(
    "CREATE TABLE public.members(id text PRIMARY KEY,role text,extra_roles text[]);",
  );
  await expect(
    fresh.exec(
      await readFile(
        new URL(
          "../migrations/202611300111_super_admin_member_role_checks.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    ),
  ).rejects.toThrow("Constraint members_role_check not found on members.");
  await fresh.close();
}, 30000);
