import { reasonRuleOfText } from "../../backend/src/common/attendance-mode";

describe("the school's absence reason requirement", () => {
  it("reads each of the three choices, and the default asks for a reason on an absence", () => {
    expect(reasonRuleOfText("Required for absent, optional for late")).toBe("absent");
    expect(reasonRuleOfText("Required for absent and late")).toBe("absentLate");
    expect(reasonRuleOfText("Always optional")).toBe("optional");
    expect(reasonRuleOfText(undefined)).toBe("absent");
  });
});
