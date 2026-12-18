import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ON_THE_ROLL, SERVED_STUDENTS } from "../../backend/src/common/on-the-roll";

/**
 * A student row outlives the child's time at the school, so counting a class's `students` relation with
 * no filter counts children who have left. Two screens doing it differently is what QA reported as the
 * number of students differing from screen to screen — and the same count decides whether an arm has
 * space, so an arm that had lost children refused an enrolment it had room for.
 *
 * None of that shows on seed data, where nobody has ever left. A source check is the only guard that
 * holds: it fails the moment somebody writes the unfiltered count again.
 */
const UNFILTERED = /_count:\s*\{\s*select:\s*\{[^}]*\bstudents:\s*true/;

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return tsFiles(path);
    return path.endsWith(".ts") && !path.endsWith(".spec.ts") ? [path] : [];
  });
}

describe("every screen counts a roll the same way", () => {
  it("counts only children who are at the school now", () => {
    expect(ON_THE_ROLL).toEqual({ status: "ACTIVE" });
  });

  it("leaves the sample class out of what the platform is served for, but not out of the school's own roll", () => {
    expect(SERVED_STUDENTS).toMatchObject({ status: "ACTIVE" });
    expect(SERVED_STUDENTS).not.toEqual(ON_THE_ROLL);
    expect(ON_THE_ROLL).not.toHaveProperty("NOT");
  });

  it("has no class roll left that counts children who have gone", () => {
    const offenders = tsFiles("backend/src").filter((path) => UNFILTERED.test(readFileSync(path, "utf8")));

    expect(offenders, `These count a class roll without filtering it. Use ON_THE_ROLL from backend/src/common/on-the-roll.ts:\n${offenders.join("\n")}`).toEqual([]);
  });

  it("would catch the unfiltered count if it came back", () => {
    expect(UNFILTERED.test("_count: { select: { students: true } }")).toBe(true);
    expect(UNFILTERED.test("_count: { select: { users: true, students: true } }")).toBe(true);
    expect(UNFILTERED.test('_count: { select: { students: { where: { status: "ACTIVE" } } } }')).toBe(false);
    expect(UNFILTERED.test("_count: { select: { students: { where: ON_THE_ROLL } } }")).toBe(false);
  });
});
