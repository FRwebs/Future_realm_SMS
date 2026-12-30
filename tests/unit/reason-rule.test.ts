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

/**
 * Correcting a register writes the reason for the correction into the box the absence reason lives in, so a family
 * reading the mark was told "Marked in error" — the staff room's account of why a record changed, not why their
 * child was away (ST-041).
 */
describe("what a family is told about a mark", () => {
  it("never reads back why the record was corrected", async () => {
    const { familyReason } = await import("@/lib/domain/attendance-reason");
    expect(familyReason({ reasonCode: "Marked in error" })).toBe("");
    expect(familyReason({ reasonCode: "Register taken by the wrong teacher" })).toBe("");
  });

  it("keeps the corrections that are about the child, not the record", async () => {
    const { familyReason } = await import("@/lib/domain/attendance-reason");
    expect(familyReason({ reasonCode: "Child arrived after the register was taken" })).toBe("Child arrived after the register was taken");
    expect(familyReason({ reasonCode: "Guardian explanation accepted" })).toBe("Guardian explanation accepted");
    expect(familyReason({ reasonCode: "School closed that day" })).toBe("School closed that day");
  });

  it("does not point a family at a note written for colleagues", async () => {
    const { familyReason } = await import("@/lib/domain/attendance-reason");
    expect(familyReason({ reasonCode: "Other — described below", reason: "spoke to the Head, see the file" })).toBe("");
    expect(familyReason({ reasonCode: "No reason given", reason: "yes" })).toBe("");
  });

  it("still gives the school's own word for an ordinary absence", async () => {
    const { familyReason } = await import("@/lib/domain/attendance-reason");
    expect(familyReason({ reasonCode: "Illness", reason: "vomiting in class, sent home" })).toBe("Illness");
  });
});
