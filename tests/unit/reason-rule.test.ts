import { reasonRuleOfText } from "../../backend/src/common/attendance-mode";

describe("the school's absence reason requirement", () => {
  it("reads each of the three choices, and the default asks for a reason on an absence", () => {
    expect(reasonRuleOfText("Required for absent, optional for late")).toBe("absent");
    expect(reasonRuleOfText("Required for absent and late")).toBe("absentLate");
    expect(reasonRuleOfText("Always optional")).toBe("optional");
    expect(reasonRuleOfText(undefined)).toBe("absent");
  });
});

describe("what counts as a reason", () => {
  it("does not count 'No reason given' as one", async () => {
    const { hasReason } = await import("@/lib/domain/attendance-reason");
    expect(hasReason({ reasonCode: "No reason given" })).toBe(false);
    expect(hasReason({ reasonCode: "No reason given", reason: "  " })).toBe(false);
    expect(hasReason({ reasonCode: "Illness" })).toBe(true);
    expect(hasReason({ reasonCode: "No reason given", reason: "Mother phoned the office" })).toBe(true);
    expect(hasReason({})).toBe(false);
  });
});
