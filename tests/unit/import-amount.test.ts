import { describe, expect, it } from "vitest";

import { readAmount } from "../../backend/src/modules/school-import/import.fields";

describe("an amount owed as a school writes it", () => {
  it("reads commas, the naira sign and kobo", () => {
    expect(readAmount("45,000")).toBe(45000);
    expect(readAmount("₦45,000.50")).toBe(45000.5);
    expect(readAmount("N 12000")).toBe(12000);
    expect(readAmount("NGN 9,500")).toBe(9500);
  });

  it("refuses what is not a sum above zero", () => {
    expect(readAmount("abc")).toBeNull();
    expect(readAmount("0")).toBeNull();
    expect(readAmount("-500")).toBeNull();
    expect(readAmount("12.345")).toBeNull();
    expect(readAmount("")).toBeNull();
  });
});
