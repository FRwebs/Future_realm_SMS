import { describe, expect, it } from "vitest";

import { billableCount } from "../../backend/src/modules/subscription-billing/plan.service";

/**
 * BA-006. A term is billed before it starts, so the school is asked to estimate — but the estimate used to
 * go straight onto the invoice untouched, and one school was invoiced for 2,000 children while nobody at all
 * was on its roll. The ceiling is now what the school's own records support: children enrolled today plus
 * those already accepted for the coming term.
 */
describe("how many children a term may be billed for", () => {
  it("refuses to bill a school with nobody enrolled and nobody accepted", () => {
    expect(() => billableCount(2000, { roll: 0, accepted: 0 })).toThrow(/no enrolled children/i);
    expect(() => billableCount(1, { roll: 0, accepted: 0 })).toThrow(/no enrolled children/i);
  });

  it("refuses an estimate above the children the records support, and says what they are", () => {
    expect(() => billableCount(2000, { roll: 37, accepted: 0 })).toThrow(/37 children enrolled/);
    expect(() => billableCount(60, { roll: 37, accepted: 12 })).toThrow(/37 children enrolled and 12 children accepted/);
  });

  it("allows an estimate that counts a new intake the school has already accepted", () => {
    expect(billableCount(49, { roll: 37, accepted: 12 })).toBe(49);
    expect(billableCount(38, { roll: 37, accepted: 12 })).toBe(38);
  });

  it("allows a school to bill for fewer than it holds, since children leave", () => {
    expect(billableCount(30, { roll: 37, accepted: 0 })).toBe(30);
  });

  it("counts one child in words", () => {
    expect(() => billableCount(5, { roll: 1, accepted: 0 })).toThrow(/1 child enrolled/);
  });

  it("bills exactly the roll where nobody is accepted yet", () => {
    expect(billableCount(37, { roll: 37, accepted: 0 })).toBe(37);
  });
});
