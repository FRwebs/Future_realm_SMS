import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * The staff Activity figure said it counted registers "the way the Attendance screens count them" and
 * did not. It read attendance rows rather than the register, so a register saved as a draft counted as
 * taken; it owed one from the term's first day rather than from the day the school started keeping them;
 * it always counted today, whose register is not late until the cutoff; and it owed one for arms that
 * are closed or have nobody on the roll. Four ways to differ from the figure beside it — QA saw
 * 6 of 74 against 16 of 76.
 */
const service = readFileSync("backend/src/modules/staff-access/staff-access.service.ts", "utf8");
const start = service.indexOf("async activity(session: SessionPayload)");
const after = service.indexOf("\n  /* ", start);
const activity = service.slice(start, after > start ? after : undefined);

describe("a staff member's registers are counted by the one register rule", () => {
  it("reads the register ledger the Attendance screens read", () => {
    expect(activity).toContain("buildLedger(");
    expect(activity).toContain("teacherRecord(");
  });

  it("takes its school days from the attendance calendar, with the school's own cutoff", () => {
    expect(activity).toContain("termCalendar(");
    expect(activity).toContain("markCutoff");
  });

  it("owes a register only for arms that are open and have children on the roll", () => {
    // loadArms() is the shared list: active arms with at least one active child.
    expect(activity).toContain("loadArms(");
  });

  it("no longer counts a register from attendance rows, which cannot tell a draft from a taken one", () => {
    expect(activity).not.toContain("studentAttendance.groupBy");
    expect(activity).not.toContain("registerDays");
  });
});
