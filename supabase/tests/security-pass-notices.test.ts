import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { beforeAll, afterAll, beforeEach, it, expect } from "vitest";
// Migration 112: Security is notified of new visitor and delivery passes.
// Setup follows excel-workflows.test.ts (through 105) plus 112.
const db = new PGlite();
const resident = "81000000-0000-4000-8000-000000000001",
  other = "81000000-0000-4000-8000-000000000002",
  developer = "81000000-0000-4000-8000-000000000003",
  guard = "81000000-0000-4000-8000-000000000004";
const batch = "82000000-0000-4000-8000-000000000001",
  lot = "82000000-0000-4000-8000-000000000002";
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
async function grant(
  user: string,
  module: string,
  action: string,
  scope = "association",
  effect = "allow",
) {
  const a = await db.query<{ id: string }>(
    "INSERT INTO bfe_access_assignments(user_id,committee_id,approval_reference) VALUES($1,'maintenance','Synthetic test grant') ON CONFLICT(user_id,committee_id) DO UPDATE SET revoked_at=NULL RETURNING id",
    [user],
  );
  await db.query(
    "INSERT INTO bfe_access_grants(assignment_id,module,action,scope,effect,approval_reference) VALUES($1,$2,$3,$4,$5,'Synthetic test grant')",
    [a.rows[0].id, module, action, scope, effect],
  );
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
    "202611270105_workspace_access_editor.sql",
    "202611300112_security_pass_notices.sql",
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
beforeEach(async () => {
  await db.exec(
    "DROP POLICY IF EXISTS synthetic_broad_storage_read ON storage.objects",
  );
  await db.exec(
    "TRUNCATE bfe_tab_rules,bfe_action_rules,bfe_access_managers,storage.objects",
  );
  await db.exec(
    "TRUNCATE bfe_request_messages,bfe_request_audit,bfe_requests,bfe_notifications CASCADE;",
  );
  await db.exec("TRUNCATE bfe_member_inspection_audit,bfe_member_inspections;");
  await db.exec(
    "UPDATE members SET extra_roles='{}';DELETE FROM members WHERE id='duplicate-synthetic';",
  );
  await db.exec(
    "TRUNCATE bfe_feature_audit,bfe_feature_records,bfe_booking_audit,bfe_bookings,bfe_facilities,bfe_visitor_audit,bfe_visitor_passes,bfe_lot_memberships,bfe_lots,bfe_import_batches CASCADE;DELETE FROM bfe_access_grants;DELETE FROM bfe_access_assignments;UPDATE members SET status='Active';",
  );
  await db.query(
    "INSERT INTO bfe_import_batches(id,checksum,source_name,lot_count,receipt_count,total_centavos) VALUES($1,repeat('8',64),'Synthetic fixture',1,0,0)",
    [batch],
  );
  await db.query(
    "INSERT INTO bfe_lots(id,physical_id,phase,block,lot,admin_unit,registry_status,review_priority,batch_id) VALUES($1,'1-01-001',1,1,1,'Synthetic unit','Synthetic','LOW',$2)",
    [lot, batch],
  );
  await db.query(
    "INSERT INTO bfe_lot_memberships(lot_id,user_id,relationship,state) VALUES($1,$2,'owner','approved')",
    [lot, resident],
  );
});
afterAll(() => db.close());
async function pass(kind: "visitor" | "small_delivery" | "gate") {
  const from = new Date(Date.now() - 1000).toISOString(),
    until = new Date(Date.now() + 3 * 24 * 3600000).toISOString();
  return as<string>(
    resident,
    "bfe_create_community_pass($1,$2,'Synthetic visitor','Synthetic visit purpose','',$3,$4,$5,'commute','inbound',1,$6)",
    [
      crypto.randomUUID(),
      lot,
      from,
      until,
      kind,
      kind === "gate" ? "Synthetic boxes" : "",
    ],
  );
}
const statusOf = async (id: string) =>
  (
    await db.query<{ status: string }>(
      "SELECT status FROM bfe_visitor_passes WHERE id=$1",
      [id],
    )
  ).rows[0].status;
const guardNoAccess = "84000000-0000-4000-8000-000000000001",
  office = "84000000-0000-4000-8000-000000000002";
const notices = async (passId: string) =>
  (
    await db.query<{
      recipient_id: string;
      title: string;
      body: string;
      path: string;
    }>(
      "SELECT recipient_id,title,body,path FROM bfe_notifications WHERE event_key=$1 ORDER BY recipient_id",
      ["pass-security:" + passId],
    )
  ).rows;
async function setupStaff() {
  for (const [id, role] of [
    [guardNoAccess, "security"],
    [office, "admin"],
  ] as const) {
    await db.query("INSERT INTO auth.users VALUES($1) ON CONFLICT DO NOTHING", [
      id,
    ]);
    await db.query(
      "INSERT INTO members(id,user_id,name,role) VALUES($1,$2,'Synthetic staff',$3) ON CONFLICT DO NOTHING",
      ["staff-" + id.slice(-1), id, role],
    );
  }
  await grant(resident, "security", "create", "own");
  // The guard can accept passes; the second Security account cannot.
  await grant(guard, "security", "view");
  await grant(guard, "security", "status");
  // The office admin can approve gate passes but is not Security.
  await grant(office, "security", "view");
  await grant(office, "security", "approve");
}
it("notifies Security that can accept passes about a new visitor pass", async () => {
  await setupStaff();
  const id = (await pass("visitor"))!;
  const rows = await notices(id);
  expect(rows.map((r) => r.recipient_id)).toEqual([guard]);
  expect(rows[0]).toMatchObject({
    title: "New visitor pass",
    path: "/security/gate",
  });
  expect(rows[0].body).toContain(
    "Synthetic member (1-01-001) has a visitor: Synthetic visitor",
  );
  expect(rows[0].body).toContain("Open the gate desk to check and accept it.");
  // No Office or Super Admin approval is needed: the pass waits for Security.
  expect(await statusOf(id)).toBe("Pending");
  await as(
    guard,
    "bfe_decide_checked_pass($1,1,'Approved','Checked at the gate',true,true)",
    [id],
  );
  expect(await statusOf(id)).toBe("Approved");
});
it("words delivery passes as a delivery", async () => {
  await setupStaff();
  const id = (await pass("small_delivery"))!;
  const rows = await notices(id);
  expect(rows.map((r) => r.recipient_id)).toEqual([guard]);
  expect(rows[0].title).toBe("New delivery pass");
  expect(rows[0].body).toContain("has a delivery: Synthetic visitor");
});
it("does not notify Security about gate passes before the Office approves", async () => {
  await setupStaff();
  const id = (await pass("gate"))!;
  expect(await notices(id)).toEqual([]);
});
it("does not notify about walk-in passes Security records itself", async () => {
  await setupStaff();
  const from = new Date(Date.now() - 1000).toISOString(),
    until = new Date(Date.now() + 3600000).toISOString();
  const id = (await as<string>(
    guard,
    "bfe_create_walk_in_pass($1,$2,'Synthetic walk-in','Synthetic walk-in purpose','',$3,$4,'visitor','commute',1)",
    [crypto.randomUUID(), lot, from, until],
  ))!;
  expect(await notices(id)).toEqual([]);
});
it("accepts the gate desk link and still refuses unknown links", async () => {
  await db.query(
    "INSERT INTO bfe_notifications(recipient_id,kind,title,body,path,event_key) VALUES($1,'access','Synthetic','Synthetic notice','/security/gate',$2)",
    [guard, "synthetic:" + crypto.randomUUID()],
  );
  await expect(
    db.query(
      "INSERT INTO bfe_notifications(recipient_id,kind,title,body,path,event_key) VALUES($1,'access','Synthetic','Synthetic notice','/not-a-page',$2)",
      [guard, "synthetic:" + crypto.randomUUID()],
    ),
  ).rejects.toThrow("bfe_notifications_path_check");
});
