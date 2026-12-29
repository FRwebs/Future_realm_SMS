import { describe, expect, it } from "vitest";

import { stageOf } from "@/components/modules/lesson-notes/add-subject";

/**
 * `Subject.applicableClassLevels` is a nullable JSON column, so a subject whose levels the office
 * has never set arrives as null. "Add a subject" read `.length` on it inside a map, which threw
 * while the page was being rendered and took the whole page down — the teacher got "Something
 * went wrong" and could add no subject at all (ST-038).
 *
 * The server normalises the column now; this covers the page being served by one that does not.
 */
describe("a subject whose levels the school never set", () => {
  it("does not throw on a null, and falls back to the section", () => {
    expect(() => stageOf(null, "PRIMARY")).not.toThrow();
    expect(stageOf(null, "PRIMARY")).toBe("primary");
    expect(stageOf(undefined, "JUNIOR_SECONDARY")).toBe("junior secondary");
  });

  it("does not throw on a column holding something that is not a list", () => {
    expect(stageOf("PRIMARY_4", "PRIMARY")).toBe("primary");
    expect(stageOf({ levels: ["PRIMARY_4"] }, "PRIMARY")).toBe("primary");
    expect(stageOf(7, "PRIMARY")).toBe("primary");
  });

  it("ignores entries in the list that are not names", () => {
    expect(stageOf([null, "PRIMARY_4", 3], "PRIMARY")).toBe("Primary 4");
  });

  it("still reads a proper list as a range", () => {
    expect(stageOf(["PRIMARY_1", "PRIMARY_2", "PRIMARY_3"], "PRIMARY")).toBe("Primary 1–3");
    expect(stageOf(["SSS_1"], "SENIOR_SECONDARY")).toBe("SSS 1");
  });

  it("copes with a section that is missing too", () => {
    expect(stageOf(null, "")).toBe("");
  });
});
