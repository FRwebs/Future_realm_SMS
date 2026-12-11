import { describe, expect, it } from "vitest";

import { checkChoiceGroups, formatChoiceGroups, parseChoiceGroups } from "@/lib/domain/choice-groups";

const subjects = ["English", "Mathematics", "French", "Arabic", "Hausa", "Music"];

describe("curriculum choice groups", () => {
  it("reads one group to a line and writes it back", () => {
    const { groups, problems } = parseChoiceGroups("Languages: 1 of French, Arabic, Hausa\n\n");
    expect(problems).toEqual([]);
    expect(groups).toEqual([{ name: "Languages", pick: 1, subjects: ["French", "Arabic", "Hausa"] }]);
    expect(formatChoiceGroups(groups)).toBe("Languages: 1 of French, Arabic, Hausa");
    expect(parseChoiceGroups("French or Arabic").problems).toHaveLength(1);
  });

  it("passes a group that can be chosen from", () => {
    expect(checkChoiceGroups([{ name: "Languages", pick: 2, subjects: ["French", "Arabic", "Hausa"] }], subjects)).toEqual([]);
  });

  it("names what is wrong with a group", () => {
    const problems = checkChoiceGroups(
      [
        { name: "Languages", pick: 2, subjects: ["French", "Arabic"] },
        { name: "Arts", pick: 1, subjects: ["Music", "Drama", "French"] }
      ],
      subjects
    );
    expect(problems).toEqual([
      "Languages asks for 2 of 2; it must be at least 1 and fewer than 2.",
      "Arts lists Drama, which is not one of the template's subjects.",
      "French is in both Languages and Arts."
    ]);
  });
});
