import { describe, expect, it } from "vitest";

import { studentResults, type ArmData } from "../../backend/src/modules/score-results/arm";
import { scoreTotal } from "@/lib/domain/score-total";

const columns = [{ key: "ca", max: 60 }, { key: "exam", max: 40 }];
const missedExam = { ca: 30, exam: "ABS" as const };

describe("what an absent mark does is the school's choice", () => {
  it("works it out over what was sat, unless told otherwise", () => {
    expect(scoreTotal(columns, missedExam)).toMatchObject({ total: 50, held: null });
  });

  it("counts only the marks obtained", () => {
    expect(scoreTotal(columns, missedExam, { rule: "marks-only", limit: 100 })).toMatchObject({ total: 30, held: null });
  });

  it("withholds the total until a make-up", () => {
    expect(scoreTotal(columns, missedExam, { rule: "withhold", limit: 100 })).toMatchObject({ total: null, held: "Withheld" });
  });

  it("does not lift a grade when more than the cap was missed", () => {
    expect(scoreTotal(columns, missedExam, { rule: "prorate", limit: 30 })).toMatchObject({ total: null, held: "Withheld" });
    expect(scoreTotal(columns, missedExam, { rule: "prorate", limit: 40 })).toMatchObject({ total: 50, held: null });
  });

  it("reads a subject the child sat none of as not assessed", () => {
    expect(scoreTotal(columns, { ca: "ABS", exam: "ABS" })).toMatchObject({ total: null, held: "Not assessed" });
  });
});

describe("a subject not assessed does not block the card", () => {
  const arm = (held: "Not assessed" | "Withheld") =>
    ({
      students: [{ id: "a", name: "A", adm: "1" }],
      bands: [],
      subjects: [
        { subjectId: "1", name: "English", counts: true, state: "Approved", rows: [{ id: "a", total: 70, exact: 70 }] },
        { subjectId: "2", name: "History", counts: true, state: "Approved", rows: [{ id: "a", total: null, held }] },
      ],
    }) as unknown as ArmData;

  it("leaves it out of the average and ranks the child", () => {
    expect(studentResults(arm("Not assessed"))[0]).toMatchObject({ ready: true, average: 70, pos: 1 });
  });

  it("waits for a withheld one", () => {
    expect(studentResults(arm("Withheld"))[0]).toMatchObject({ ready: false, blockedBy: ["History · withheld until a make-up"] });
  });
});
