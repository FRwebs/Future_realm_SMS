import { describe, expect, it } from "vitest";

import { OWED_STATUSES, RAISED_STATUSES } from "../../backend/src/modules/subscription-billing/platform-ledger";

const source = await import("node:fs").then((fs) =>
  fs.readFileSync(new URL("../../backend/src/modules/subscription-billing/platform-ledger.ts", import.meta.url), "utf8")
);
const superAdmin = await import("node:fs").then((fs) =>
  fs.readFileSync(new URL("../../backend/src/modules/super-admin/super-admin.service.ts", import.meta.url), "utf8")
);

/**
 * BA-005. The Command Center summed invoices issued this month and set the total beside overdue of all time, so
 * it read "0 of ₦27,000 invoiced" next to "Overdue ₦36,900" — more owed than had ever been billed. Analytics
 * summed the same owed invoices with tax added and showed a third figure again.
 */
describe("the platform's own money figures", () => {
  it("counts a draft as not raised and a cancelled invoice as no longer owed", () => {
    expect([...OWED_STATUSES]).not.toContain("DRAFT");
    expect([...OWED_STATUSES]).not.toContain("CANCELLED");
    expect([...OWED_STATUSES]).not.toContain("PAID");
    expect([...RAISED_STATUSES]).toContain("PAID");
    expect([...RAISED_STATUSES]).not.toContain("DRAFT");
    expect([...RAISED_STATUSES]).not.toContain("CANCELLED");
  });

  it("makes every owed figure a subset of the same rows, so overdue can never exceed receivables", () => {
    // Built from one query and split in memory: `late` is filtered out of `owed`, and `owed` out of the rows.
    expect(source).toMatch(/const owed = rows\.filter/);
    expect(source).toMatch(/const late = owed\.filter\(\(row\) => row\.dueAt < now && !onTrial\(row\)\)/);
    expect(source).toMatch(/overdue: sum\(late\)/);
    expect(source).toMatch(/receivables: sum\(owed\)/);
    expect(source).toMatch(/overdueRows: late\.map/);
  });

  it("counts only a reconciled payment as money collected", () => {
    expect(source).toMatch(/platformBillingTransaction\.aggregate\(\{\s*where: \{ reconciledAt:/);
  });

  it("leaves the Command Center and Analytics no invoice sums of their own", () => {
    const ownSums = superAdmin.match(/prisma\.platformInvoice\.aggregate\(/g) ?? [];
    expect(ownSums).toHaveLength(0);
    expect(superAdmin).toMatch(/platformLedger\(monthStart\)/);
    expect(superAdmin).toMatch(/const outstandingReceivables = ledger\.receivables\.total/);
    expect(superAdmin).toMatch(/const overdueInvoices = ledger\.overdueRows/);
  });

  it("does not call a bill overdue while the school still has free trial left", () => {
    // Invoices raised under the old model carry due dates inside the trial, so two schools on Trial Active
    // showed Overdue invoices and carried overdue figures (BA-006).
    expect(source).toMatch(/const onTrial = \(row: Row\) => row\.school\.billingStatus === "TRIAL"/);
    expect(source).toMatch(/row\.school\.trialEndsAt\.getTime\(\) > now\.getTime\(\)/);
    expect(superAdmin).toMatch(/if \(trialEndsAt && trialEndsAt\.getTime\(\) > now\.getTime\(\)\) return status;/);
  });

  it("keeps a school that has never paid out of revenue", () => {
    expect(superAdmin).toMatch(/const hasPaid = new Set\(schools\.filter\(\(row\) => row\.lastPaymentAt !== null\)/);
    expect(superAdmin).toMatch(/!hasPaid\.has\(school\.id\)/);
  });
});
