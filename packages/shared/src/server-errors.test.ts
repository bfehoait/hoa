import { expect, it } from "vitest";
import {
  constraintErrorMessage,
  permissionErrorMessage,
} from "./server-errors";

const generic =
  "This action is not available for your account. Contact the HOA office for help.";

it("explains common refusals in plain words", () => {
  expect(
    permissionErrorMessage("This pass cannot receive that action."),
  ).toMatch(/may have expired/);
  expect(permissionErrorMessage("Office approval is needed first.")).toMatch(
    /office must approve this gate pass/,
  );
  expect(permissionErrorMessage("Review access required.")).toMatch(
    /can't open this review list/,
  );
});
it("shows other plain server reasons with a next step", () => {
  expect(permissionErrorMessage("Visitor pass access required.")).toBe(
    "Visitor pass access required. Contact the HOA office if you need this access.",
  );
  expect(
    permissionErrorMessage(
      "Only a developer may give, remove or change the Super Admin role.",
    ),
  ).toBe(
    "Only a developer may give, remove or change the Super Admin role. Contact the HOA office if you need this access.",
  );
});
it("never shows raw database errors", () => {
  for (const raw of [
    "permission denied for function bfe_secret_thing",
    "permission denied for table members",
    'new row violates row-level security policy for table "members"',
    "Something\nwith two lines.",
    "lowercase start is not a server sentence.",
    "No closing punctuation",
    "x".repeat(250) + ".",
    "",
    undefined,
  ])
    expect(permissionErrorMessage(raw)).toBe(generic);
});
it("names the database rule that refused a value", () => {
  expect(
    constraintErrorMessage(
      'new row for relation "members" violates check constraint "members_role_check"',
    ),
  ).toBe(
    "The database refused this value (rule: members_role_check). Ask the system administrator to check the setup.",
  );
  expect(constraintErrorMessage("something else")).toBe(
    "The database refused this value. Ask the system administrator to check the setup.",
  );
});
