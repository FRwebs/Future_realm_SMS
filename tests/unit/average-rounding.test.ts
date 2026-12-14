import { describe, expect, it } from "vitest";

import { studentResults, type ArmData } from "../../backend/src/modules/score-results/arm";
import { round2, scoreTotal } from "@/lib/domain/score-total";

// Eight subjects; one total comes out of a prorated absence and is longer than two decimals.
const totals = [89.55544444, 50, 79, 67, 85, 70, 72, 77];

const arm = {
  students: [{ id: "tobi", name: "Tobi", adm: "1" }],
  bands: [],
  subjects: totals.map((exact, index) => ({ subjectId: String(index), name: `S${index}`, counts: true, state: "Approved", rows: [{ id: "tobi", total: round2(exact), exact }] })),
} as unknown as ArmData;

describe("averages are rounded once", () => {
  it("keeps the unrounded total beside the one shown", () => {
    const sum = scoreTotal([{ key: "a", max: 20 }, { key: "b", max: 70 }, { key: "c", max: 10 }], { a: 17, b: 61, c: "ABS" });
    expect(sum.total).toBe(86.67);
    expect(sum.exact).toBeCloseTo(86.6667, 4);
  });

  it("works the average out from the unrounded totals", () => {
    const [result] = studentResults(arm);
    expect(result!.average).toBe(73.69);
    // The printed total is still the sum of the printed subject totals.
    expect(result!.total).toBe(589.56);
  });

  it("ranks on the unrounded average, so two children are tied only when really equal", () => {
    // 70.004 and 69.996 both print as 70, but one is ahead.
    const pair = {
      students: [{ id: "a", name: "A", adm: "1" }, { id: "b", name: "B", adm: "2" }],
      bands: [],
      subjects: [{ subjectId: "x", name: "X", counts: true, state: "Approved", rows: [{ id: "a", total: 70, exact: 70.004 }, { id: "b", total: 70, exact: 69.996 }] }],
    } as unknown as ArmData;
    const [first, second] = studentResults(pair);
    expect(first!.average).toBe(second!.average);
    expect([first!.pos, second!.pos]).toEqual([1, 2]);
  });
});
