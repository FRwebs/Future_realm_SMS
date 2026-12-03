import { describe, expect, it } from "vitest";

import { readOnlyView, writes } from "@/components/layout/read-only";
import { readOnlyKind, writableWhileReadOnly } from "@/lib/domain/read-only";
import type { DrawerSpec } from "@/lib/modules/panels";

const edit: DrawerSpec = { mode: "edit", title: "Edit identity", fields: [{ kind: "text", label: "Name" }], submit: { endpoint: "/api/v1/configuration/school-information", method: "PATCH" } } as DrawerSpec;
const plan: DrawerSpec = { mode: "commit", title: "Pay", submit: { endpoint: "/api/v1/subscription-billing/pay", method: "POST" } } as DrawerSpec;

describe("a read-only school", () => {
  it("is read-only in Grace Period whether a trial ended or a payment lapsed, and in maintenance", () => {
    expect(readOnlyKind({ status: "GRACE_PERIOD", billingStatus: "TRIAL" }, false)).toBe("trial");
    expect(readOnlyKind({ status: "GRACE_PERIOD", billingStatus: "OVERDUE" }, false)).toBe("lapsed");
    expect(readOnlyKind({ status: "ACTIVE", billingStatus: "ACTIVE" }, true)).toBe("maintenance");
    expect(readOnlyKind({ status: "ACTIVE", billingStatus: "OVERDUE" }, false)).toBeNull();
  });

  it("can still pay, sign in, preview and take its data away, but not change a record", () => {
    for (const path of ["/api/v1/subscription-billing/pay", "/api/v1/auth/logout", "/api/v1/report-cards/print", "/api/v1/subscription-billing/account/export", "/api/v1/communication-center/campaigns/preview"]) expect(writableWhileReadOnly(path)).toBe(true);
    for (const path of ["/api/v1/configuration/school-information", "/api/v1/student-records/enrol", "/api/v1/sync/replay"]) expect(writableWhileReadOnly(path)).toBe(false);
  });

  it("is not handed a form to fill in, and is told why", () => {
    const shown = readOnlyView(edit, "The school is read-only.");
    expect(shown).toMatchObject({ mode: "view", readOnly: true, readOnlyNote: "The school is read-only." });
    expect(shown.submit).toBeUndefined();
    expect(shown.fields).toBeUndefined();
    expect(writes({ href: "/student-records/registry/new" })).toBe(true);
    expect(writes({ href: "/student-records/registry/export" })).toBe(false);
  });

  it("keeps the way out open, and changes nothing for a school that can write", () => {
    expect(readOnlyView(plan, "read-only").submit).toBeDefined();
    expect(readOnlyView(edit, null)).toBe(edit);
  });
});
