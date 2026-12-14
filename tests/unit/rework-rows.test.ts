import { describe, expect, it } from "vitest";

import { moneyWords, paymentWords, returnWords, studentWords } from "@/lib/domain/activity-words";
import { instalmentsOwed } from "@/lib/domain/instalments";
import { writableWhileReadOnly } from "@/lib/domain/read-only";
import { standingOf } from "@/lib/domain/standing";

const left = (rows: ReturnType<typeof instalmentsOwed>) => rows.map((row) => row.amount - row.paid);

describe("payment-plan instalments", () => {
  it("takes what has been paid off the earliest instalment, so what is left adds up to the balance", () => {
    const rows = instalmentsOwed([6250, 6250, 6250, 6250, 6250, 6250], 36900);
    expect(left(rows)).toEqual([5650, 6250, 6250, 6250, 6250, 6250]);
    expect(rows[0]).toMatchObject({ amount: 6250, paid: 600, status: "PARTIALLY_PAID" });
  });

  it("marks an instalment paid once the money covers it, and puts anything the plan misses on the last", () => {
    expect(instalmentsOwed([100, 100, 100], 150).map((row) => row.status)).toEqual(["PAID", "PARTIALLY_PAID", "PENDING"]);
    expect(left(instalmentsOwed([9583, 9583], 19168))).toEqual([9583, 9585]);
    expect(left(instalmentsOwed([100, 100], 0))).toEqual([0, 0]);
  });
});

describe("money in the activity feed", () => {
  it("names the child and the amount, and says a request is a request", () => {
    expect(paymentWords(100, "Chidinma Eze")).toBe("recorded ₦100 from Chidinma Eze’s family");
    expect(moneyWords("Payment recorded · Chidinma Eze · ₦100")).toBe("recorded ₦100 from Chidinma Eze’s family");
    expect(moneyWords("Reversal requested · ₦100", "Chidinma Eze")).toBe("asked for a reversal of ₦100 on Chidinma Eze’s payment");
    expect(moneyWords("Payment reversed · REV-1 · ₦100 · under the standing exception")).toBe("approved the reversal of ₦100");
    expect(moneyWords("Unapplied payments allocated · 2")).toBeNull();
  });
});

describe("what a read-only school may still do", () => {
  it("lets it take a report away, and not send a message", () => {
    expect(writableWhileReadOnly("/api/v1/analytics-reports/reports/run")).toBe(true);
    expect(writableWhileReadOnly("/api/v1/analytics-reports/compliance/abc/run")).toBe(true);
    expect(writableWhileReadOnly("/api/v1/communication-center/campaigns")).toBe(false);
    expect(writableWhileReadOnly("/api/v1/analytics-reports/reports/definitions")).toBe(false);
  });
});

describe("how a subject total reads against the class", () => {
  it("is the same distance either side", () => {
    expect([67, 69, 71].map((score) => standingOf(score, 69))).toEqual(["Around the class", "Around the class", "Around the class"]);
    expect([66, 72].map((score) => standingOf(score, 69))).toEqual(["Below the class", "Above the class"]);
    expect([61, 77].map((score) => standingOf(score, 69))).toEqual(["Well below the class", "Well above the class"]);
  });
});

describe("a sheet sent back", () => {
  it("is not read out as declined", () => {
    expect(returnWords("Score sheet sent back · Mathematics · JSS 1A")).toBe("sent the Mathematics, JSS 1A score sheet back for rework");
    expect(returnWords("Returned for rework · Purchase of lab glass")).toBe("sent Purchase of lab glass back for rework");
    expect(returnWords("Score sheet voided · Mathematics · JSS 1A")).toBeNull();
  });
});

describe("a new record in the activity feed", () => {
  it("names the pupil", () => {
    expect(studentWords("Student enrolled · GFC/26/0001 · JSS 1A", "Ada Obi")).toBe("enrolled Ada Obi");
    expect(studentWords("Record change requested · Date of birth", "Ada Obi")).toBe("asked for a change to Ada Obi’s date of birth");
  });
});
