import { describe, expect, it } from "vitest";

import { schoolDayProblem } from "../../backend/src/common/school-day";
import { matrixChange } from "../../src/components/modules/module-drawer";
import { policyDefinition, summarisePolicy } from "../../src/lib/modules/school-policies";

const day = { starts: "07:00", ends: "18:00" };

describe("the school's own day", () => {
  it("is a policy with a default, read back as its hours", () => {
    expect(policyDefinition("school_day")?.defaults).toEqual({ starts: "07:00", ends: "18:00" });
    expect(summarisePolicy("school_day", { starts: "07:30", ends: "15:00" })).toBe("07:30–15:00");
  });

  it("accepts a timetable that sits inside it", () => {
    expect(schoolDayProblem(day, { periodsPerDay: 8, periodMinutes: 40, firstStarts: "08:00" }, "13:20")).toBeNull();
  });

  it("refuses a last period that ends after the day closes, and says where to change the day", () => {
    const why = schoolDayProblem(day, { periodsPerDay: 12, periodMinutes: 60, firstStarts: "08:00" }, "20:00");
    expect(why).toContain("ends at 20:00");
    expect(why).toContain("18:00");
    expect(why).toContain("School Configuration");
  });

  it("refuses a first period before the day opens", () => {
    expect(schoolDayProblem(day, { periodsPerDay: 6, periodMinutes: 40, firstStarts: "05:30" }, "10:00")).toContain("before the school day opens at 07:00");
  });

  it("follows a school that shortens its day", () => {
    expect(schoolDayProblem({ starts: "07:00", ends: "13:00" }, { periodsPerDay: 8, periodMinutes: 40, firstStarts: "08:00" }, "13:20")).toContain("13:00");
  });
});

describe("an access grid read back before it is saved", () => {
  const field = { kind: "matrix", label: "Grid", cols: ["View", "Edit"], rows: [{ key: "report-cards", label: "Report Cards" }, { key: "attendance", label: "Attendance" }] } as Parameters<typeof matrixChange>[0];

  it("says nothing changes when nothing moved", () => {
    expect(matrixChange(field, ["report-cards|View"], ["report-cards|View"])).toBe("Nothing changes");
  });

  it("names what is gained and lost in the row's own words, never the stored keys", () => {
    const text = matrixChange(field, ["report-cards|View", "attendance|View"], ["report-cards|View", "report-cards|Edit"]);
    expect(text).toBe("Gains Report Cards · Edit · Loses Attendance · View");
    expect(text).not.toContain("|");
  });
});
