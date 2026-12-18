import { describe, expect, it } from "vitest";

import { decide, type SchoolFacts } from "../../backend/src/modules/platform-policy/lifecycle.service";
import { DEFAULT_POLICY } from "../../backend/src/modules/platform-policy/policy.shared";
import { schoolStage, SCHOOL_STAGES, STAGE_KEYS, STAGE_TENANT } from "../../src/lib/domain/school-stage";

const day = 86_400_000;
const now = new Date("2026-12-09T12:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * day);
const facts = (over: Partial<SchoolFacts> = {}): SchoolFacts => ({ status: "ACTIVE", billingStatus: "ACTIVE", isPersonalWorkspace: false, trialEndsAt: null, createdAt: ago(400), dormantAt: null, dormancyNoticeAt: null, addressReleaseDueAt: null, ...over });

describe("the ten stages of a school's life", () => {
  it("names all ten and gives each a stored status to sit on", () => {
    expect(STAGE_KEYS).toHaveLength(10);
    for (const key of STAGE_KEYS) {
      expect(SCHOOL_STAGES[key].label).toBeTruthy();
      expect(STAGE_TENANT[key].status).toBeTruthy();
    }
  });

  it("tells Trial Ended, Locked, Dormant and Provisioned apart from the six stored statuses", () => {
    expect(schoolStage({ status: "TRIAL", billingStatus: "TRIAL", signedInEver: false })).toBe("PROVISIONED");
    expect(schoolStage({ status: "TRIAL", billingStatus: "TRIAL", signedInEver: true })).toBe("TRIAL");
    expect(schoolStage({ status: "GRACE_PERIOD", billingStatus: "TRIAL" })).toBe("TRIAL_ENDED");
    expect(schoolStage({ status: "GRACE_PERIOD", billingStatus: "OVERDUE" })).toBe("GRACE_PERIOD");
    expect(schoolStage({ status: "SUSPENDED", billingStatus: "TRIAL", lifecycleNote: "Trial ended: locked" })).toBe("LOCKED");
    expect(schoolStage({ status: "SUSPENDED", billingStatus: "SUSPENDED", lifecycleNote: null })).toBe("SUSPENDED");
    expect(schoolStage({ status: "ACTIVE", billingStatus: "ACTIVE", dormantAt: ago(3) })).toBe("DORMANT");
    expect(schoolStage({ status: "ARCHIVED" })).toBe("ARCHIVED");
    expect(schoolStage({ status: "DELETED", dormantAt: ago(3) })).toBe("DELETED");
  });

  it("reads a school as Trial Active when nobody has said whether it was ever signed in to", () => {
    expect(schoolStage({ status: "TRIAL", billingStatus: "TRIAL" })).toBe("TRIAL");
  });
});

describe("a subscription that lapsed", () => {
  it("moves an Active school to Grace Period the day one of our invoices falls due unpaid", () => {
    expect(decide(facts({ overdueSince: ago(1) }), now, DEFAULT_POLICY, now)).toEqual(["OVERDUE_GRACE"]);
  });

  it("waits for the days the policy allows after the due date", () => {
    const policy = { ...DEFAULT_POLICY, invoice: { ...DEFAULT_POLICY.invoice, graceAfterDueDays: 5 } };
    expect(decide(facts({ overdueSince: ago(3) }), now, policy, now)).toEqual([]);
    expect(decide(facts({ overdueSince: ago(6) }), now, policy, now)).toEqual(["OVERDUE_GRACE"]);
  });

  it("leaves a school that owes nothing, a trial, and one already in Grace Period alone", () => {
    expect(decide(facts(), now, DEFAULT_POLICY, now)).toEqual([]);
    expect(decide(facts({ status: "TRIAL", billingStatus: "TRIAL", overdueSince: ago(5), createdAt: ago(5) }), now, DEFAULT_POLICY, now)).toEqual([]);
    expect(decide(facts({ status: "GRACE_PERIOD", billingStatus: "OVERDUE", overdueSince: ago(5) }), now, DEFAULT_POLICY, now)).toEqual([]);
  });
});

describe("an invoice about to fall due", () => {
  const soon = (days: number) => new Date(now.getTime() + days * day);

  it("reminds the owner once, inside the days before the due date the policy sets", () => {
    expect(decide(facts({ nextDueAt: soon(2) }), now, DEFAULT_POLICY, now)).toEqual(["INVOICE_DUE_SOON"]);
    expect(decide(facts({ nextDueAt: soon(5) }), now, DEFAULT_POLICY, now)).toEqual([]);
    const reminded = [{ kind: "INVOICE_DUE_SOON" as const, at: ago(0.5) }];
    expect(decide(facts({ nextDueAt: soon(2) }), now, DEFAULT_POLICY, now, reminded)).toEqual([]);
  });

  it("reminds again for the next invoice, not for the one already reminded", () => {
    const earlier = [{ kind: "INVOICE_DUE_SOON" as const, at: ago(40) }];
    expect(decide(facts({ nextDueAt: soon(2) }), now, DEFAULT_POLICY, now, earlier)).toEqual(["INVOICE_DUE_SOON"]);
  });

  it("sends nothing when the setting is 0, to a trial, or to a school already read-only", () => {
    const off = { ...DEFAULT_POLICY, invoice: { ...DEFAULT_POLICY.invoice, dueSoonDays: 0 } };
    expect(decide(facts({ nextDueAt: soon(1) }), now, off, now)).toEqual([]);
    expect(decide(facts({ status: "TRIAL", billingStatus: "TRIAL", nextDueAt: soon(1), createdAt: ago(5) }), now, DEFAULT_POLICY, now)).toEqual([]);
    expect(decide(facts({ status: "GRACE_PERIOD", billingStatus: "OVERDUE", nextDueAt: soon(1) }), now, DEFAULT_POLICY, now)).toEqual([]);
  });
});
