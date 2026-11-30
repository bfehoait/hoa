import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { beforeAll, afterAll, it, expect } from "vitest";
// Migration 109: Super Admin role. Setup follows group-default-access.test.ts.
const db = new PGlite();
const resident = "81000000-0000-4000-8000-000000000001",
  other = "81000000-0000-4000-8000-000000000002",
  developer = "81000000-0000-4000-8000-000000000003",
  guard = "81000000-0000-4000-8000-000000000004";
async function as<T = unknown>(
  user: string | null,
  expression: string,
  args: unknown[] = [],
) {
  await db.exec(`BEGIN; SET LOCAL ROLE ${user ? "authenticated" : "anon"}`);
  try {
    await db.query("SELECT set_config('request.jwt.claim.sub',$1,true)", [
      user ?? "",
    ]);
    const r = await db.query<{ result: T }>(
      `SELECT ${expression} AS result`,
      args,
    );
    await db.exec("COMMIT");
    return r.rows[0]?.result;
  } catch (e) {
    await db.exec("ROLLBACK");
    throw e;
  }
}
beforeAll(async () => {
  await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE SCHEMA auth;CREATE TABLE auth.users(id uuid PRIMARY KEY);
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 GRANT USAGE ON SCHEMA auth,public TO anon,authenticated;GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated;
 CREATE TABLE members(id text PRIMARY KEY,user_id uuid,name text,email text,phone text,unit text,title text,role text,extra_roles text[] DEFAULT '{}',status text DEFAULT 'Active',last_seen timestamptz);
 CREATE TABLE portal_data(key text PRIMARY KEY,value jsonb);CREATE TABLE registrations(id text PRIMARY KEY,name text,email text,phone text,unit text,role text,status text,created_at timestamptz,review_note text,proof text);
 CREATE TABLE audit_log(id bigint PRIMARY KEY,at timestamptz,actor_role text,action text,source text,ref_no text);`);
  await db.exec(
    "CREATE SCHEMA storage;CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);CREATE TABLE storage.objects(id uuid DEFAULT gen_random_uuid(),bucket_id text,name text UNIQUE);ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;GRANT USAGE ON SCHEMA storage TO authenticated,anon;GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects TO authenticated,anon;CREATE FUNCTION public.synthetic_upload(p_path text) RETURNS text LANGUAGE sql AS $$INSERT INTO storage.objects(bucket_id,name) VALUES('bfe-listing-covers',p_path) RETURNING name$$;",
  );
  for (const [i, id] of [resident, other, developer, guard].entries()) {
    await db.query("INSERT INTO auth.users VALUES($1)", [id]);
    await db.query(
      "INSERT INTO members(id,user_id,name,role) VALUES($1,$2,'Synthetic member',$3)",
      [
        String(i),
        id,
        i === 2 ? "developer" : i === 3 ? "security" : "homeowner",
      ],
    );
  }
  for (const file of [
    "202611050001_request_workflow.sql",
    "202611050002_module_monitoring.sql",
    "202611050003_access_permissions.sql",
    "202611050004_accounts_notifications_developer.sql",
    "202611060005_lot_register.sql",
    "202611060006_customer_workflows.sql",
    "202611060007_feature_records.sql",
    "202611060008_facility_bookings.sql",
    "202611060009_visitor_passes.sql",
    "202611060010_workflow_history.sql",
    "202611060011_activity_participation.sql",
    "202611060012_member_inspection.sql",
    "202611060013_account_interface_preview.sql",
    "202611060014_configurable_access.sql",
    "202611060015_listing_media.sql",
    "202611070016_access_permission_summary.sql",
    "202611070017_conditional_feature_fields.sql",
    "202611070018_vehicle_and_permit_requests.sql",
    "202611070019_published_event_dates.sql",
    "202611070020_incidents_and_board_reports.sql",
    "202611070021_retire_duplicate_modules.sql",
    "202611070022_board_summary_access.sql",
    "202611100049_business_submission_questions.sql",
    "202611190086_document_inspection_categories.sql",
    "202611190087_buy_sell_categories.sql",
    "202611200088_job_listing_rules.sql",
    "202611200089_garage_sale_form.sql",
    "202611210090_visitor_pass_multi_day.sql",
    "202611090027_resident_passes_amenities.sql",
    "202611210091_pass_approval_rules.sql",
    "202611100042_request_issuance.sql",
    "202611100048_helpdesk_business_forms.sql",
    "202611130073_publication_audiences.sql",
    "202611230092_mandatory_document_downloads.sql",
    "202611240093_document_download_requests.sql",
    "202611240094_committee_area_access.sql",
    "202611240095_office_area_roles.sql",
    "202611250096_carpool_auto_publish.sql",
    "202611250098_carpool_renters.sql",
    "202611260099_excel_pass_workflows.sql",
    "202611100054_accounting_business_forms.sql",
    "202611100057_office_booking_creation.sql",
    "202611110069_amenity_account_charges.sql",
    "202611150082_booking_price_estimates.sql",
    "202611150083_booking_approval_charge.sql",
    "202611150084_booking_fee_notification_path.sql",
    "202611150085_amenity_package_rate_clarification.sql",
    "202611260100_excel_amenity_booking.sql",
    "202611260101_excel_carpool_permits.sql",
    "202611260102_excel_booking_payments.sql",
    "202611260103_excel_helpdesk_routes.sql",
    "202611260104_excel_property_clearances.sql",
    "202611090023_resident_service_access.sql",
    // Live base access also includes 045 (residents: own Property view/create).
    "202611100045_resident_property_requests.sql",
    "202611270105_workspace_access_editor.sql",
    "202611300106_group_default_effective_access.sql",
    "202611300107_renter_listings_group_defaults.sql",
    "202611300109_super_admin_role.sql",
  ].sort((a, b) => Number(a.slice(8, 12)) - Number(b.slice(8, 12)))) {
    const sql = await readFile(
      new URL("../migrations/" + file, import.meta.url),
      "utf8",
    );
    // Preview dispatcher migrations are outside this isolated booking fixture.
    // Install the historical accounting definitions, then test new migrations in full.
    try {
      await db.exec(
        file.includes("069_") ? sql.split("DO $preview$")[0] + "COMMIT;" : sql,
      );
    } catch (e) {
      throw new Error(file + ": " + String(e), { cause: e });
    }
  }
}, 30000);
afterAll(() => db.close());
const superA = "85000000-0000-4000-8000-000000000001",
  superB = "85000000-0000-4000-8000-000000000002",
  officeAdmin = "85000000-0000-4000-8000-000000000003",
  managerAdmin = "85000000-0000-4000-8000-000000000004";
const modules = [
  "overview",
  "people",
  "registrations",
  "profiles",
  "property",
  "requests",
  "messages",
  "operations",
  "finance",
  "calendar",
  "security",
  "community",
  "hotlines",
  "livelihood",
  "transport",
  "documents",
  "elections",
  "reports",
  "audit",
  "access",
  "profile",
  "support",
];
const actions = [
  "view",
  "summary",
  "create",
  "reply",
  "status",
  "assign",
  "publish",
  "approve",
  "export",
  "manage",
];
const scopes = ["own", "approved", "assigned", "association"];
const member = async (user: string) =>
  (
    await db.query<{ role: string; extra_roles: string[]; status: string }>(
      "SELECT role,extra_roles,status FROM members WHERE user_id=$1",
      [user],
    )
  ).rows[0];
// Changes roles through the real Roles & permissions function.
const setRoles = async (
  actor: string,
  user: string,
  role: string,
  extra: string[] = [],
  status = "Active",
) =>
  as(
    actor,
    "bfe_update_member_access($1,$2,$3::text[],$4,'Synthetic test',$5::jsonb)",
    [user, role, extra, status, JSON.stringify(await member(user))],
  );
const canFor = async (user: string, m: string, a: string, s: string) =>
  (
    await db.query<{ ok: boolean }>("SELECT bfe_can_for($1,$2,$3,$4) AS ok", [
      user,
      m,
      a,
      s,
    ])
  ).rows[0].ok;
beforeAll(async () => {
  // Seeded directly (no signed-in user), as a developer would provision them.
  for (const [id, role] of [
    [superA, "super_admin"],
    [superB, "super_admin"],
    [officeAdmin, "admin"],
    [managerAdmin, "admin"],
  ]) {
    await db.query("INSERT INTO auth.users VALUES($1)", [id]);
    await db.query(
      "INSERT INTO members(id,user_id,name,role) VALUES($1,$2,'Synthetic member',$3)",
      ["super-" + id.slice(-2), id, role],
    );
  }
  await db.query("INSERT INTO bfe_access_managers VALUES($1,true)", [
    managerAdmin,
  ]);
  // Restrictions that would block an ordinary admin.
  await db.query(
    "INSERT INTO bfe_tab_rules(subject_kind,subject_id,module,scope,mode) VALUES('user',$1,'finance','association','hidden'),('role','admin','people','association','view')",
    [superA],
  );
  await db.query(
    "INSERT INTO bfe_action_rules(subject_kind,subject_id,module,scope,action,effect) VALUES('user',$1,'calendar','association','approve','deny')",
    [superA],
  );
  const a = await db.query<{ id: string }>(
    "INSERT INTO bfe_access_assignments(user_id,committee_id,approval_reference) VALUES($1,'maintenance','Synthetic test grant') RETURNING id",
    [superA],
  );
  await db.query(
    "INSERT INTO bfe_access_grants(assignment_id,module,action,scope,effect,approval_reference) VALUES($1,'documents','publish','association','deny','Synthetic test grant')",
    [a.rows[0].id],
  );
});
it("gives a Super Admin every feature, whatever restrictions exist", async () => {
  const denied: string[] = [];
  for (const m of modules)
    for (const a of actions)
      for (const s of scopes)
        if (!(await canFor(superA, m, a, s))) denied.push(`${m}/${a}/${s}`);
  expect(denied).toEqual([]);
  // An ordinary office admin is still limited by the same kind of rule.
  expect(await canFor(officeAdmin, "people", "manage", "association")).toBe(
    false,
  );
}, 60000);
it("keeps Developer technical tools protected", async () => {
  expect(await canFor(superA, "technical", "monitor", "association")).toBe(
    false,
  );
  expect(await canFor(superA, "technical", "view", "association")).toBe(false);
  await expect(
    as(superA, "bfe_set_access_manager($1,true,'Synthetic test')", [
      officeAdmin,
    ]),
  ).rejects.toThrow("Developer required");
});
it("reports full office access and access management to the app", async () => {
  const access = (await as<{
    developer_control: boolean;
    access_manager: boolean;
    tab_modes: unknown[];
    capabilities: { module: string; action: string; scope: string }[];
  }>(superA, "bfe_my_access()"))!;
  expect(access.developer_control).toBe(false);
  expect(access.access_manager).toBe(true);
  // Page rules never hide a page from a Super Admin.
  expect(access.tab_modes).toEqual([]);
  expect(access.capabilities).toContainEqual({
    module: "finance",
    action: "approve",
    scope: "association",
  });
  expect(access.capabilities.some((c) => c.module === "technical")).toBe(false);
});
it("lets a Super Admin manage other members, but not Developers", async () => {
  await as(superA, "bfe_access_editor('user',$1)", [resident]);
  await setRoles(superA, resident, "homeowner", ["renter"]);
  expect((await member(resident)).extra_roles).toEqual(["renter"]);
  await setRoles(superA, resident, "homeowner");
  await expect(setRoles(superA, developer, "admin")).rejects.toThrow(
    "Only a developer may change this protected account.",
  );
  await expect(
    setRoles(superA, officeAdmin, "admin", ["developer"]),
  ).rejects.toThrow("Only a developer may change this protected account.");
}, 120000);
it("lets only a Developer give, remove or change Super Admin", async () => {
  const onlyDeveloper =
    "Only a developer may give, remove or change the Super Admin role.";
  // A Super Admin cannot create another Super Admin,
  await expect(
    setRoles(superA, officeAdmin, "admin", ["super_admin"]),
  ).rejects.toThrow(onlyDeveloper);
  // or remove, suspend or change one.
  await expect(setRoles(superA, superB, "admin")).rejects.toThrow(
    onlyDeveloper,
  );
  await expect(
    setRoles(superA, superB, "super_admin", [], "Suspended"),
  ).rejects.toThrow(onlyDeveloper);
  // A delegated office access manager cannot either.
  await expect(
    setRoles(managerAdmin, officeAdmin, "super_admin"),
  ).rejects.toThrow(onlyDeveloper);
  expect((await member(officeAdmin)).role).toBe("admin");
  expect((await member(superB)).role).toBe("super_admin");
  // A Developer can.
  await setRoles(developer, officeAdmin, "admin", ["super_admin"]);
  expect(await canFor(officeAdmin, "people", "manage", "association")).toBe(
    true,
  );
  await setRoles(developer, officeAdmin, "admin");
  expect(await canFor(officeAdmin, "people", "manage", "association")).toBe(
    false,
  );
}, 120000);
it("does not block profile edits by a Super Admin", async () => {
  await db.exec("BEGIN");
  await db.query("SELECT set_config('request.jwt.claim.sub',$1,true)", [
    superA,
  ]);
  await db.query(
    "UPDATE members SET name='Synthetic renamed',last_seen=now() WHERE user_id=$1",
    [superA],
  );
  await db.exec("COMMIT");
  expect(
    (
      await db.query<{ name: string }>(
        "SELECT name FROM members WHERE user_id=$1",
        [superA],
      )
    ).rows[0].name,
  ).toBe("Synthetic renamed");
});
it("includes Super Admins in office-admin document work and notices", async () => {
  await as(superA, "bfe_document_download_requests_queue(0)");
  await as(superA, "bfe_document_download_history(0)");
  await db.query(
    "SELECT bfe_notify_admins('Synthetic notice','Synthetic body','synthetic:super-admin')",
  );
  const got = await db.query<{ recipient_id: string }>(
    "SELECT recipient_id FROM bfe_notifications WHERE event_key='synthetic:super-admin'",
  );
  expect(got.rows.map((r) => r.recipient_id)).toEqual(
    expect.arrayContaining([superA, superB, managerAdmin]),
  );
});
it("is not offered as a group default", async () => {
  await expect(
    as(developer, "bfe_access_editor('role','super_admin')"),
  ).rejects.toThrow("Choose a known role.");
});
