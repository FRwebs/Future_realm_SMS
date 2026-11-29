import { componentsOfSection } from "../../backend/src/modules/score-results/scores.shared";

const rows = [
  { code: "PRIMARY:TEST_1:10" }, { code: "JUNIOR_SECONDARY:TEST_1:10" }, { code: "PRIMARY:EXAM:60" }, { code: "CA" },
];

describe("the assessments a family or a student is shown", () => {
  it("are only those of the child's own section, each once", () => {
    expect(componentsOfSection(rows, "PRIMARY").map((row) => row.code)).toEqual(["PRIMARY:TEST_1:10", "PRIMARY:EXAM:60", "CA"]);
    expect(componentsOfSection(rows, "JUNIOR_SECONDARY").map((row) => row.code)).toEqual(["JUNIOR_SECONDARY:TEST_1:10", "CA"]);
  });
  it("keep a school-wide component for everyone, and show everything when the section is unknown", () => {
    expect(componentsOfSection(rows, "SENIOR_SECONDARY").map((row) => row.code)).toEqual(["CA"]);
    expect(componentsOfSection(rows, null)).toHaveLength(4);
  });
});
