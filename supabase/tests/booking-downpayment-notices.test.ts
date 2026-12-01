import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { beforeAll, afterAll, beforeEach, it, expect } from "vitest";
// Migration 113: Office is notified of amenity bookings and payment proofs;
// the payment (from the proof) and the bond cannot be changed at approval.
// Setup follows excel-workflows.test.ts (through 105) plus 113.
const db = new PGlite();
const resident = "81000000-0000-4000-8000-000000000001",
  other = "81000000-0000-4000-8000-000000000002",
  developer = "81000000-0000-4000-8000-000000000003",
  guard = "81000000-0000-4000-8000-000000000004",
  office = "81000000-0000-4000-8000-000000000005";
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
  for (const [i, id] of [resident, other, developer, guard, office].entries()) {
    await db.query("INSERT INTO auth.users VALUES($1)", [id]);
    await db.query(
      "INSERT INTO members(id,user_id,name,role) VALUES($1,$2,'Synthetic member',$3)",
      [
        String(i),
        id,
        i === 2
          ? "developer"
          : i === 3
            ? "security"
            : i === 4
              ? "admin"
              : "homeowner",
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
    "202612010113_booking_downpayment_notices.sql",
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
    "TRUNCATE bfe_tab_rules,bfe_action_rules,bfe_access_managers,storage.objects",
  );
  await db.exec("TRUNCATE bfe_notifications CASCADE;");
  await db.exec(
    "TRUNCATE bfe_booking_audit,bfe_bookings,bfe_facilities CASCADE;DELETE FROM bfe_access_grants;DELETE FROM bfe_access_assignments;UPDATE members SET status='Active';",
  );
});
afterAll(() => db.close());

const pool = "83000000-0000-4000-8000-000000000001";
const nextTuesday = new Date(Date.now() + 14 * 86400000);
while (nextTuesday.getUTCDay() !== 2)
  nextTuesday.setUTCDate(nextTuesday.getUTCDate() + 1);
const bookingDay = nextTuesday.toISOString().slice(0, 10);
async function setupPool() {
  await grant(resident, "calendar", "create", "own");
  await grant(resident, "calendar", "view", "own");
  for (const user of [office, developer]) {
    await grant(user, "calendar", "view");
    await grant(user, "calendar", "approve");
    await grant(user, "finance", "approve");
  }
  await db.query(
    "INSERT INTO bfe_facilities(id,name,opens,closes,slot_minutes,max_minutes,capacity,renters,active,policy_reference) VALUES($1,'Swimming pool','07:00','21:00',30,240,40,true,true,'Synthetic test policy')",
    [pool],
  );
  await db.exec(
    "TRUNCATE bfe_booking_payment_settings; INSERT INTO bfe_booking_payment_settings(instructions,reservation_basis,policy_reference) VALUES('Synthetic instructions only','rental_and_bond','Synthetic policy, never production defaults')",
  );
}
async function booking() {
  return (await as<string>(
    resident,
    "bfe_create_excel_booking($1,$2,$3,$4,'Synthetic pool reservation',2,'pool-exclusive',2,0,null,'')",
    [
      crypto.randomUUID(),
      pool,
      bookingDay + "T09:00:00+08:00",
      bookingDay + "T11:00:00+08:00",
    ],
  ))!;
}
async function proof(id: string, amount: number) {
  const path = `${resident}/${id}/${crypto.randomUUID()}.pdf`;
  await db.query(
    "INSERT INTO storage.objects(bucket_id,name) VALUES('bfe-booking-proofs',$1)",
    [path],
  );
  await as(resident, `bfe_submit_booking_proof($1,$2,${amount})`, [id, path]);
}
const notices = async (title: string) =>
  (
    await db.query<{ recipient_id: string; body: string; path: string }>(
      "SELECT recipient_id,body,path FROM bfe_notifications WHERE title=$1",
      [title],
    )
  ).rows;
// Proof submission raises the booking version.
const version = async (id: string) =>
  (
    await db.query<{ version: number }>(
      "SELECT version FROM bfe_bookings WHERE id=$1",
      [id],
    )
  ).rows[0].version;

it("notifies office admins who approve bookings, not developers or the resident", async () => {
  await setupPool();
  const id = await booking();
  const rows = await notices("New amenity booking");
  expect(rows.map((r) => r.recipient_id)).toEqual([office]);
  expect(rows[0].path).toBe("/office/bookings");
  expect(rows[0].body).toMatch(/Synthetic member · Swimming pool · /);
  expect(rows[0].body).toMatch(/\(Ref SP-\d{8}-\d{3,}\)/);
  expect(rows[0].body).toMatch(/20% downpayment/);
  // Each booking is announced once.
  await db.exec(
    "UPDATE bfe_booking_checkout SET reference=reference WHERE booking_id='" +
      id +
      "'",
  );
  expect(await notices("New amenity booking")).toHaveLength(1);
});
it("notifies office admins of a payment proof with its downpayment amount", async () => {
  await setupPool();
  const id = await booking();
  await proof(id, 150000);
  const rows = await notices("Booking payment proof");
  expect(rows.map((r) => r.recipient_id)).toEqual([office]);
  expect(rows[0].body).toMatch(/Downpayment on the proof: PHP 1,500.00/);
});
it("keeps the payment from the proof and the bond from the rates at verification", async () => {
  await setupPool();
  const id = await booking();
  await proof(id, 150000);
  const v = await version(id);
  const run = (bond: number, paid: number, receipt: string) =>
    as(
      office,
      `bfe_approve_excel_booking($1,${v},500000,${bond},${paid},$2,'Synthetic payment matched')`,
      [id, receipt],
    );
  await expect(run(250000, 200000, "SYNTHETIC-PAID")).rejects.toThrow(
    /payment proof/,
  );
  await expect(run(100000, 150000, "SYNTHETIC-BOND")).rejects.toThrow(
    /refundable bond/,
  );
  expect(
    (await db.query("SELECT * FROM bfe_amenity_payments")).rows,
  ).toHaveLength(0);
  await run(250000, 150000, "SYNTHETIC-OK");
  const balance = await db.query<{ amount: string }>(
    "SELECT (c.amount_centavos-bfe_amenity_paid(c.entry_id))::text amount FROM bfe_amenity_charges c WHERE booking_id=$1",
    [id],
  );
  // Total 7,500.00 less the 1,500.00 downpayment.
  expect(balance.rows[0].amount).toBe("600000");
});
it("still lets Office enter a payment received at the office without proof", async () => {
  await setupPool();
  const id = await booking();
  await as(
    office,
    "bfe_approve_excel_booking($1,1,500000,250000,200000,'SYNTHETIC-CASH','Synthetic cash received')",
    [id],
  );
  expect(
    (await db.query("SELECT * FROM bfe_amenity_payments")).rows,
  ).toHaveLength(1);
});
it("refuses accounts without approval permission before checking amounts", async () => {
  await setupPool();
  const id = await booking();
  await proof(id, 150000);
  await expect(
    as(
      other,
      "bfe_approve_excel_booking($1,2,500000,250000,1,'SYNTHETIC-X','Synthetic probe note')",
      [id],
    ),
  ).rejects.toThrow(/permissions are required/);
});
it("can be applied again safely", async () => {
  const sql = await readFile(
    new URL(
      "../migrations/202612010113_booking_downpayment_notices.sql",
      import.meta.url,
    ),
    "utf8",
  );
  await expect(db.exec(sql)).resolves.toBeDefined();
  await setupPool();
  const id = await booking();
  await proof(id, 150000);
  await expect(
    as(
      office,
      "bfe_approve_excel_booking($1,2,500000,250000,200000,'SYNTHETIC-AGAIN','Synthetic payment matched')",
      [id],
    ),
  ).rejects.toThrow(/payment proof/);
});
