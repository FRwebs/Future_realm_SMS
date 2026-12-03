import { describe, expect, it } from "vitest";

import { closureOn, isSchoolDay, schoolDaysBetween, type TermLike } from "../../backend/src/modules/attendance-management/attendance.shared";
import { ownWords } from "@/lib/domain/attendance-reason";

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const term: TermLike = {
  id: "t", name: "First Term", startDate: day("2026-11-02"), endDate: day("2026-12-18"), breakStart: null, breakEnd: null,
  schoolDays: ["MON", "TUE", "WED", "THU", "FRI"], closed: { "2026-11-04": "Public holiday" },
};

describe("a day the calendar closes", () => {
  it("is not a school day, and says what closed it", () => {
    expect(isSchoolDay(term, day("2026-11-04"))).toBe(false);
    expect(closureOn(term, day("2026-11-04"))).toBe("Public holiday");
    expect(schoolDaysBetween(term, day("2026-11-02"), day("2026-11-06"))).toHaveLength(4);
  });
});

describe("the reason kept on a mark", () => {
  it("drops a copy of an earlier listed reason, and keeps what was typed", () => {
    expect(ownWords({ reason: "Illness", reasonCode: "Travel" })).toBe("");
    expect(ownWords({ reason: "Travel", reasonCode: "Travel" })).toBe("");
    expect(ownWords({ reason: "Went to see a grandparent", reasonCode: "Travel" })).toBe("Went to see a grandparent");
  });
});
