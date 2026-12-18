import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { INSTALMENT_TONE, instalmentStanding, instalmentsOwed } from "@/lib/domain/instalments";

/**
 * A family's screen judged a late instalment by its due date and said "Overdue". The school's own
 * collections screen asked for an OVERDUE *status* — which `instalmentsOwed` never returns and nothing
 * in the system ever writes — so it read "Due", in a calm grey, on an instalment months late. The two
 * screens showed the same money in two different states, and the bursar was the one kept in the dark.
 */
describe("a family and their bursar read an instalment the same way", () => {
  it("calls a missed instalment overdue", () => {
    expect(instalmentStanding("PENDING", "2026-11-30", "2026-12-17")).toBe("Overdue");
    expect(instalmentStanding("PARTIALLY_PAID", "2026-11-30", "2026-12-17")).toBe("Overdue");
  });

  it("calls one still to come due, and one met paid", () => {
    expect(instalmentStanding("PENDING", "2027-01-15", "2026-12-17")).toBe("Due");
    expect(instalmentStanding("PAID", "2026-11-30", "2026-12-17")).toBe("Paid");
  });

  it("does not call an instalment due today late", () => {
    expect(instalmentStanding("PENDING", "2026-12-17", "2026-12-17")).toBe("Due");
  });

  it("never calls a cancelled instalment due, however old it is", () => {
    expect(instalmentStanding("CANCELLED", "2026-01-01", "2026-12-17")).toBe("Cancelled");
  });

  it("compares full timestamps by their day, since the two screens hold different shapes", () => {
    expect(instalmentStanding("PENDING", "2026-11-30T00:00:00.000Z", "2026-12-17")).toBe("Overdue");
  });

  it("gives every standing one colour, so the same instalment is never calmer on one screen", () => {
    expect(INSTALMENT_TONE).toEqual({ Paid: "positive", Cancelled: "neutral", Overdue: "negative", Due: "attention" });
  });

  it("is the only way either screen decides it: the arithmetic never produces an OVERDUE status", () => {
    const owed = instalmentsOwed([9500, 9500, 9500], 19000);

    expect(owed.map((item) => item.status)).toEqual(["PAID", "PENDING", "PENDING"]);
    expect(owed.map((item) => item.status)).not.toContain("OVERDUE");

    for (const path of ["src/lib/modules/live/parent/fees.ts", "src/lib/modules/live/m10-collections.ts"]) {
      expect(readFileSync(path, "utf8"), `${path} must not judge lateness itself`).not.toContain('"OVERDUE"');
    }
  });
});
