import { describe, expect, it } from "vitest";
import { safeCell } from "@/lib/domain/spreadsheet-safe";
import { toCsv } from "@/lib/modules/csv";

describe("a cell that would run as a formula", () => {
  it("is written as text", () => {
    for (const typed of ["=1+2", "=HYPERLINK(\"http://x\")", "+cmd|' /C calc'!A0", "-2+3", "@SUM(A1)", "\t=1"]) expect(safeCell(typed)).toBe(`'${typed}`);
    expect(toCsv(["Previous school"], [["=1+2 test"]])).toContain("'=1+2 test");
  });

  it("leaves plain numbers and ordinary words alone", () => {
    for (const plain of ["-500", "-1,250.50", "+2348031234567", "-", "—", "Ade", "12 Marina Road", ""]) expect(safeCell(plain)).toBe(plain);
    expect(safeCell(-3)).toBe("-3");
    expect(safeCell(null)).toBe("");
  });
});
