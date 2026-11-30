import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { beforeAll, afterAll, it, expect } from "vitest";
// Migrations 106-107: Group defaults report what a role or committee alone gives,
// matching the real permission check (bfe_can_for, 105) for single-role
// members. Database setup follows excel-workflows.test.ts (through 105).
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
];
const scopes = ["own", "approved", "assigned", "association"];
const actions = [
  "view",
  "create",
  "reply",
  "status",
  "assign",
  "publish",
  "approve",
  "export",
  "manage",
];
const groupRoles = [
  "homeowner",
  "renter",
  "admin",
  "board",
  "security",
  "driver",
  "finance",
  "grievance",
  "maintenance",
];
type Editor = {
  snapshot: { rules: unknown[]; actions: unknown[] };
  effective: Record<string, Record<string, boolean>> | null;
};
const editor = (kind: string, subject: string) =>
  as<Editor>(developer, "bfe_access_editor($1,$2)", [kind, subject]);
beforeAll(async () => {
  // A mix of page and action rules so every layer of the check is used.
  await db.query(
    `INSERT INTO bfe_tab_rules(subject_kind,subject_id,module,scope,mode) VALUES
     ('role','homeowner','transport','own','edit'),
     ('role','homeowner','calendar','own','hidden'),
     ('role','renter','requests','own','view'),
     ('role','admin','calendar','association','edit'),
     ('role','admin','people','association','view'),
     ('role','security','security','association','view'),
     ('committee','livelihood','livelihood','association','edit')
     ON CONFLICT DO NOTHING`,
  );
  await db.query(
    `INSERT INTO bfe_action_rules(subject_kind,subject_id,module,scope,action,effect) VALUES
     ('role','admin','calendar','association','approve','allow'),
     ('role','admin','calendar','association','create','deny'),
     ('role','admin','people','association','manage','allow'),
     ('role','homeowner','requests','own','reply','deny'),
     ('role','board','documents','association','publish','allow'),
     ('committee','livelihood','livelihood','association','publish','allow')
     ON CONFLICT DO NOTHING`,
  );
});
it("matches the real permission check for a member holding only that role", async () => {
  const mismatches: string[] = [];
  for (const [i, role] of groupRoles.entries()) {
    const user = `83000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    await db.query("INSERT INTO auth.users VALUES($1)", [user]);
    await db.query(
      "INSERT INTO members(id,user_id,name,role) VALUES($1,$2,'Synthetic member',$3)",
      ["group-" + i, user, role],
    );
    const group = (await editor("role", role))!.effective!;
    const real = (
      await db.query<{ k: string; v: Record<string, boolean> }>(
        `SELECT m||':'||s AS k,(SELECT jsonb_object_agg(a,bfe_can_for($1,m,a,s)) FROM unnest($4::text[]) a) AS v
         FROM unnest($2::text[]) m CROSS JOIN unnest($3::text[]) s`,
        [user, modules, scopes, actions],
      )
    ).rows;
    expect(real.length).toBe(modules.length * scopes.length);
    for (const { k, v } of real)
      if (JSON.stringify(group[k]) !== JSON.stringify(v))
        mismatches.push(
          `${role} ${k}: group ${JSON.stringify(group[k])} real ${JSON.stringify(v)}`,
        );
  }
  expect(mismatches).toEqual([]);
}, 120000);
it("reports built-in, page-rule and action-rule access instead of blanks", async () => {
  const home = (await editor("role", "homeowner"))!.effective!;
  // Built-in: homeowners view and create their own requests; reply is blocked
  // by the seeded action rule.
  expect(home["requests:own"]).toMatchObject({
    view: true,
    create: true,
    reply: false,
    status: false,
  });
  expect(home["transport:own"]).toMatchObject({ view: true, status: true });
  expect(home["calendar:own"]).toMatchObject({ view: false, create: false });
  const office = (await editor("role", "admin"))!.effective!;
  // Approval allowed by an action rule; create blocked by another.
  expect(office["calendar:association"]).toMatchObject({
    view: true,
    approve: true,
    create: false,
    reply: true,
  });
  // A view-only page cannot be widened by an action rule.
  expect(office["people:association"]).toMatchObject({
    view: true,
    manage: false,
  });
  // No rule and no built-in access: reported as no access, not unknown.
  expect(office["finance:association"].view).toBe(false);
});
it("reports only the pages a committee sets", async () => {
  const c = (await editor("committee", "livelihood"))!.effective!;
  // Migration 103 also gives this committee the Helpdesk.
  expect(Object.keys(c).sort()).toEqual([
    "livelihood:association",
    "requests:association",
  ]);
  expect(c["livelihood:association"]).toMatchObject({
    view: true,
    status: true,
    publish: true,
    approve: false,
  });
});
it("still reports people as before and requires an access manager", async () => {
  const person = (await editor("user", resident))!;
  expect(person.effective!["requests:own"]).toMatchObject({ view: true });
  await expect(
    as(resident, "bfe_access_editor('role','homeowner')"),
  ).rejects.toThrow("Access manager permission required.");
});
it("lets renters post their own listings like homeowners, but not see Finance (107)", async () => {
  const renter = (await editor("role", "renter"))!.effective!;
  const home = (await editor("role", "homeowner"))!.effective!;
  for (const level of [renter, home]) {
    expect(level["livelihood:own"]).toMatchObject({
      view: true,
      create: true,
      status: false,
      publish: false,
    });
    // 045: residents can request Property changes for their household.
    expect(level["property:own"]).toMatchObject({ view: true, create: true });
  }
  expect(home["finance:own"].view).toBe(true);
  expect(renter["finance:own"].view).toBe(false);
  // The real check agrees for an actual renter account.
  const user = "84000000-0000-4000-8000-000000000001";
  await db.query("INSERT INTO auth.users VALUES($1)", [user]);
  await db.query(
    "INSERT INTO members(id,user_id,name,role) VALUES('renter-107',$1,'Synthetic renter','renter')",
    [user],
  );
  const can = async (module: string, action: string) =>
    (
      await db.query<{ ok: boolean }>(
        "SELECT bfe_can_for($1,$2,$3,'own') AS ok",
        [user, module, action],
      )
    ).rows[0].ok;
  expect(await can("livelihood", "create")).toBe(true);
  expect(await can("finance", "view")).toBe(false);
});
it("can run 107 again without changing anything", async () => {
  const source = async () =>
    (
      await db.query<{ src: string }>(
        "SELECT prosrc AS src FROM pg_proc WHERE oid=to_regprocedure('public.bfe_legacy_can_for(uuid,text,text,text)')",
      )
    ).rows[0].src;
  const before = await source();
  expect(before).toContain(
    "ARRAY['homeowner','renter']::text[] AND p_module='livelihood'",
  );
  await db.exec(
    await readFile(
      new URL(
        "../migrations/202611300107_renter_listings_group_defaults.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  expect(await source()).toBe(before);
});
