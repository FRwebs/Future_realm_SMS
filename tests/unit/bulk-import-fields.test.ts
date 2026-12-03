import { describe, expect, it } from "vitest";

import { guessMapping, readDate, readPhone } from "../../backend/src/modules/school-import/import.fields";
import { returnApplies } from "../../backend/src/modules/audit/return-scope";
import { readXlsx, writeWorkbook } from "../../backend/src/common/xlsx";

describe("bringing records in from a file", () => {
  it("reads a date day first and refuses a day that does not exist", () => {
    expect(readDate("04/05/2015")?.toISOString().slice(0, 10)).toBe("2015-05-04");
    expect(readDate("2015-05-04")?.toISOString().slice(0, 10)).toBe("2015-05-04");
    expect(readDate("31/02/2015")).toBeNull();
    expect(readDate("4/5/15")).toBeNull();
  });

  it("puts back the leading zero Excel drops from a mobile number", () => {
    expect(readPhone("8031234567")).toBe("08031234567");
    expect(readPhone("08031234567")).toBe("08031234567");
  });

  it("guesses columns from an old system's headings, each once", () => {
    const mapping = guessMapping("students", ["Surname", "First Name", "Sex", "DOB", "Class", "Parent Phone"]);
    expect(mapping).toMatchObject({ lastName: "Surname", firstName: "First Name", gender: "Sex", dob: "DOB", arm: "Class", guardianPhone: "Parent Phone" });
  });
});

describe("which returns a school owes", () => {
  it("lists no WAEC entry for a school with no senior secondary", () => {
    const primary = { senior: false, basic: true, finalRoomIds: [] };
    expect(returnApplies("Examination entry file", primary)).toBe(false);
    expect(returnApplies("Termly enrolment return", primary)).toBe(true);
    expect(returnApplies("A return the school added", primary)).toBe(true);
  });
});

describe("the export workbook", () => {
  it("carries a tab per dataset and reads back", () => {
    const book = writeWorkbook([{ name: "Students", rows: [["Admission number"], ["GFC/26/0001"]] }, { name: "Payroll and payslips", rows: [["Month"]] }]);
    expect(readXlsx(book)).toEqual([["Admission number"], ["GFC/26/0001"]]);
    expect(book.length).toBeGreaterThan(0);
  });
});
