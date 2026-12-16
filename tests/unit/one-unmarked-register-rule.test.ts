import { describe, expect, it } from "vitest";

import { isTaken } from "../../backend/src/modules/attendance-management/ledger";

/**
 * SA-249: Compliance said Primary 1 A was missing 9 days while the arm page said 10 registers were
 * never marked — the same registers, two figures. Compliance tested for MISSING alone; the arm page
 * counted a register left as a DRAFT as unmarked too, which is right: a draft is not on record, so
 * the marks are not there. Both now ask one rule.
 */

describe("one rule for whether a register is on record", () => {
  it("counts a submitted register as taken", () => {
    expect(isTaken("ON_TIME")).toBe(true);
    expect(isTaken("LATE")).toBe(true);
    expect(isTaken("BACKDATED")).toBe(true);
    expect(isTaken("UNTIMED")).toBe(true);
  });

  it("counts a register nobody opened, and one left as a draft, as not taken", () => {
    expect(isTaken("MISSING")).toBe(false);
    // The half of the pair Compliance used to miss: started, never submitted, so the marks are not on record.
    expect(isTaken("DRAFT")).toBe(false);
  });

  it("agrees with the arm page's own test, which is the same expression", () => {
    const armPageSays = (state: Parameters<typeof isTaken>[0]) => state !== "MISSING" && state !== "DRAFT";
    for (const state of ["ON_TIME", "LATE", "BACKDATED", "UNTIMED", "MISSING", "DRAFT"] as const) {
      expect(isTaken(state)).toBe(armPageSays(state));
    }
  });
});
