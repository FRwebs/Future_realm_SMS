import { isNamesake, namesakesOf } from "@/lib/domain/namesakes";

describe("namesakes on a roll", () => {
  it("flags every child whose name another child shares, however it is spaced or cased", () => {
    const twins = namesakesOf(["Ada Okafor", "Musa Bello", "ada  okafor", "Tobi Eze"]);
    expect(isNamesake(twins, "Ada Okafor")).toBe(true);
    expect(isNamesake(twins, "ADA OKAFOR ")).toBe(true);
    expect(isNamesake(twins, "Musa Bello")).toBe(false);
  });
  it("flags nobody on a roll of different names", () => {
    expect(namesakesOf(["A B", "C D"]).size).toBe(0);
  });
});

import { birthDateProblem } from "@/lib/domain/birth-date";

describe("a date of birth", () => {
  const now = new Date("2026-11-30T10:00:00Z");
  it("cannot be in the future or give an age the form does not accept", () => {
    expect(birthDateProblem("2030-01-01", { min: 1, max: 25 }, now)).toMatch(/future/);
    expect(birthDateProblem("2026-06-01", { min: 1, max: 25 }, now)).toMatch(/under 1/);
    expect(birthDateProblem("1990-01-01", { min: 1, max: 25 }, now)).toMatch(/over 25/);
    expect(birthDateProblem("not a date", { min: 1, max: 25 }, now)).toMatch(/real date/);
  });
  it("accepts a plausible one, and says nothing for an empty field", () => {
    expect(birthDateProblem("2018-03-04", { min: 1, max: 25 }, now)).toBeNull();
    expect(birthDateProblem("", { min: 1, max: 25 }, now)).toBeNull();
  });
});
