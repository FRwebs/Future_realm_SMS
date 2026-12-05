import { describe, expect, it } from "vitest";

import { closureOf, outsideClosures, withoutClosedMarks } from "@/lib/db/closure-filter";

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const closure = closureOf({ schoolId: "s1", startsAt: new Date("2026-11-02T09:00:00Z"), endsAt: new Date("2026-11-03T15:00:00Z") });

describe("closed days and attendance", () => {
  it("covers every whole day of the event", () => {
    expect(closure).toEqual({ schoolId: "s1", from: day("2026-11-02"), until: day("2026-11-04") });
  });

  it("leaves out only the school that closed", () => {
    expect(outsideClosures([closure], "s2")).toBeNull();
    expect(outsideClosures([closure], "s1")).toEqual({ NOT: { OR: [{ schoolId: "s1", date: { gte: closure.from, lt: closure.until } }] } });
  });

  it("narrows marks brought along with a pupil, and their count", () => {
    const rule = outsideClosures([closure])!;
    const args = withoutClosedMarks("Student", { include: { attendance: true, _count: { select: { attendance: true, scoreEntries: true } } } }, rule);
    const include = args.include as { attendance: { where: unknown }; _count: { select: Record<string, unknown> } };
    expect(include.attendance.where).toEqual(rule);
    expect(include._count.select.attendance).toEqual({ where: rule });
    expect(include._count.select.scoreEntries).toBe(true);
  });
});
