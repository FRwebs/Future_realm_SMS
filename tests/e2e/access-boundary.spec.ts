import { expect, test } from "@playwright/test";
import { apiSignIn } from "./sign-in";

/**
 * Who may call what, asked of the running application rather than read off the code.
 *
 * Staff screens each carry their own permission, but several controllers serve more than one kind of person, and a controller that
 * forgets its permission answers anybody who is signed in. A family's session reached the scheme of work (drafts included), the
 * result-entry windows with the names of who made them, the timetable builder and the school's plan; a librarian read the staff
 * directory with emergency contacts, every leave reason and the payroll run. These are asked here, as those people, so it cannot
 * quietly open again. Accounts are the seeded demo school's (SEEDED_ACCOUNTS.md).
 */
const password = "FutureRealm123!";
test.describe.configure({ timeout: 120_000 });

const STAFF_ONLY = [
  "/api/v1/operations/result-entry-windows",
  "/api/v1/nigeria-operations/curriculum",
  "/api/v1/class-structure/timetables",
  "/api/v1/communications/announcements",
  "/api/v1/entitlements",
  "/api/v1/configuration",
  "/api/v1/configuration/data-processing-agreement",
  "/api/v1/curriculum-catalogue",
  "/api/v1/student-records/safeguarding",
  "/api/v1/teacher-workspace/learning/catalogue",
  "/api/v1/staff",
  "/api/v1/staff/payroll",
];

for (const [name, email] of [["a parent", "parent@greenfieldcollege.ng"], ["a student", "student@greenfieldcollege.ng"]] as const) {
  test(`${name} is refused every staff route and keeps their own portal`, async ({ page }) => {
    expect((await apiSignIn(page, email, password)).ok()).toBeTruthy();
    for (const path of STAFF_ONLY) expect((await page.request.get(path)).status(), `${name}: ${path}`).toBe(403);
    // What the shell and the portal need still answers.
    for (const path of ["/api/v1/profile/me", "/api/v1/notifications/mine", "/api/v1/dashboard/context", "/api/v1/platform-sync"]) {
      expect((await page.request.get(path)).status(), `${name}: ${path}`).toBe(200);
    }
    const own = name === "a parent" ? "/api/v1/parent-portal/dashboard" : "/api/v1/student-portal/dashboard";
    expect((await page.request.get(own)).status(), `${name}: ${own}`).toBe(200);
  });
}

test("a librarian looks a colleague up but does not read the HR records", async ({ page }) => {
  expect((await apiSignIn(page, "librarian@greenfieldcollege.ng", password)).ok()).toBeTruthy();
  for (const path of ["/api/v1/staff", "/api/v1/staff/payroll", "/api/v1/staff/leave", "/api/v1/staff/appraisals"]) {
    expect((await page.request.get(path)).status(), path).toBe(403);
  }
  // Their own appraisals are theirs to read.
  expect((await page.request.get("/api/v1/staff/appraisals/mine")).status()).toBe(200);
});
