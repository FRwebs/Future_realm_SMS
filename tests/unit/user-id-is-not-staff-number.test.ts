import { describe, expect, it, vi } from "vitest";

/**
 * SA-096: a school's IDs read as one broken sequence.
 *
 * They were two things wearing one label. The six digits are the person's User ID — what they sign
 * in with, theirs rather than the school's, unchanged if they move school. LA-0001 is the school's
 * own staff number, which it may set however it likes and which signs nobody in. The record printed
 * `userCode ?? staffNo` under a single "Staff ID", so whichever one existed looked like the school's
 * sequence, and a school holding both looked as though it had numbered its people inconsistently.
 */

vi.mock("../../src/lib/api/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/api/server")>()),
  apiGet: vi.fn(),
  observe: (schema: unknown) => schema,
}));
vi.mock("../../src/lib/api/local-contracts.zod", () => ({ localContracts: new Proxy({}, { get: () => ({}) }) }));

// The record page also draws the directory and the access overview; neither says anything about an ID.
vi.mock("../../src/lib/modules/live/m7-staff-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/modules/live/m7-staff-access")>()),
  loadDirectory: async () => ({ rows: [], supervisors: [], departmentOptions: [] }),
  loadDirectoryContext: async () => ({ roles: [], subjects: [], arms: [], groups: [] }),
  loadOverview: async () => null,
  loadActivity: async () => ({ rows: [] }),
}));

import { apiGet } from "../../src/lib/api/server";
import { staffRecordPage } from "../../src/lib/modules/live/m7-pages";

const RECORD = {
  id: "s1", userId: "u1", name: "Amaka Eze", userCode: "155198", staffNo: "LA-0001",
  role: "Form master", designation: "Form master", department: "Lower school", employment: "Full time",
  since: "2024-09-01T00:00:00Z", email: "amaka@living.ng", phone: "08030000000",
  account: "Active", accountDays: 0, lastLoginAt: "2026-12-15T08:00:00Z", mfa: false,
  reportsTo: null, periods: 0, campus: "Main", safeguarding: null, cover: null,
  assignments: [], payments: [], sensitiveHeld: [], phoneProblem: null, emailProblem: null,
  personal: { dateOfBirth: null, gender: null, nationality: null, stateOfOrigin: null, address: null, qualification: null, years: null },
};

function serve(over: Partial<typeof RECORD> = {}) {
  (apiGet as unknown as ReturnType<typeof vi.fn>).mockImplementation((url: string) =>
    url.includes("/staff/") ? Promise.resolve({ ...RECORD, ...over }) : Promise.reject(new Error("not part of this test")),
  );
}

const page = async (over: Partial<typeof RECORD> = {}) => {
  serve(over);
  return JSON.stringify(await staffRecordPage("s1", "personal"));
};

describe("a User ID and a staff number are not the same thing", () => {
  it("prints each under its own label, never one standing in for the other", async () => {
    const text = await page();
    expect(text).toContain("User ID");
    expect(text).toContain("Staff number");
    expect(text).not.toContain("Staff ID");
  });

  it("says the User ID belongs to the person and the staff number to the school", async () => {
    const text = await page();
    expect(text).toContain("belongs to the person, not to the school");
    expect(text).toContain("Not used to sign in");
  });

  it("names which of the two it is showing when only one of them exists", async () => {
    expect(await page({ userCode: null as unknown as string })).toContain("Staff number LA-0001");
    expect(await page()).toContain("User ID 155198");
  });
});
