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
