import { describe, expect, it } from "vitest";

import { formatCompactCurrency, formatCurrency, formatDate } from "../../src/lib/utils/formatters";

describe("money and dates in the Back Office", () => {
  it("writes naira with two decimals, zero included", () => {
    expect(formatCurrency(0)).toBe("₦0.00");
    expect(formatCurrency(1500)).toBe("₦1,500.00");
  });

  it("keeps the short form for big figures and the full amount below a thousand", () => {
    expect(formatCompactCurrency(1_500_000)).toBe("₦1.5M");
    expect(formatCompactCurrency(0)).toBe("₦0.00");
    expect(formatCompactCurrency(950)).toBe("₦950.00");
  });

  it("writes a day with the month in words", () => {
    expect(formatDate("2026-12-11T10:00:00Z")).toMatch(/11 Dec 2026/);
  });
});
