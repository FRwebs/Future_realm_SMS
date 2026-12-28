import { describe, expect, it } from "vitest";

import { isMoney, naira, nairaShort, toKobo } from "../../src/lib/domain/money";
import { isToTheKobo, lineAmountProblem, typedAmount } from "../../src/lib/domain/typed-amount";

/**
 * SA-283. A fee of ₦10,000.50 was stored as entered and shown as ₦10,001 on every screen, so the school and the
 * family read a figure 50 kobo from the one being billed — and paying the figure on screen was refused as "₦0
 * more than is owed". An item of ₦1,000.505 was accepted too, which is not an amount of money at all.
 */
describe("money written the way it is stored", () => {
  it("keeps the kobo where there are kobo", () => {
    expect(naira(10_000.5)).toBe("₦10,000.50");
    expect(naira(1_000.505)).toBe("₦1,000.51");
    expect(naira(0.05)).toBe("₦0.05");
  });

  it("does not write whole amounts with needless decimals", () => {
    expect(naira(5000)).toBe("₦5,000");
    expect(naira(0)).toBe("₦0");
    expect(naira(1_000_000)).toBe("₦1,000,000");
  });

  it("says nothing recorded is nothing recorded, not zero", () => {
    expect(naira(null)).toBe("—");
    expect(naira(undefined)).toBe("—");
    expect(naira(null, "Held back")).toBe("Held back");
    expect(naira(0)).not.toBe("—");
  });

  it("shortens only from a million, where the full figure stops being readable", () => {
    expect(nairaShort(999_999.5)).toBe("₦999,999.50");
    expect(nairaShort(1_500_000)).toBe("₦1.5m");
    expect(nairaShort(null, "Held back")).toBe("Held back");
  });

  it("rounds to the kobo and no finer", () => {
    expect(toKobo(1_000.505)).toBe(1_000.51);
    expect(toKobo(1_000.504)).toBe(1_000.5);
    expect(isMoney(10_000.5)).toBe(true);
    expect(isMoney(1_000.505)).toBe(false);
  });
});

describe("what a fee line accepts", () => {
  it("refuses an amount finer than the kobo", () => {
    expect(lineAmountProblem("Tuition", "1000.505")).toMatch(/at most two decimal places/);
    expect(lineAmountProblem("Tuition", "1000.5")).toBeNull();
    expect(lineAmountProblem("Tuition", "10000.50")).toBeNull();
    expect(isToTheKobo(10_000.5)).toBe(true);
    expect(isToTheKobo(1_000.505)).toBe(false);
  });

  it("still refuses a negative amount and an empty one, and still reads a minus as a minus", () => {
    expect(typedAmount("-5,000")).toBe(-5000);
    expect(lineAmountProblem("Tuition", "-5000")).toMatch(/cannot be less than ₦0/);
    expect(lineAmountProblem("Tuition", "")).toMatch(/has no amount/);
    expect(lineAmountProblem("Tuition", "8,5")).toMatch(/write the amount as a number/);
  });

  it("takes zero, because a free item is a real item", () => {
    expect(lineAmountProblem("Uniform", "0")).toBeNull();
  });
});
