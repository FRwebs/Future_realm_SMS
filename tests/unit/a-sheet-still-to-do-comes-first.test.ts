import { describe, expect, it } from "vitest";

import { whatIsOwedFirst } from "@/lib/modules/live/t5-scores";

/**
 * A teacher's own sheets came back in the school's order, which puts the approved ones at the top.
 * On a phone the list pages after eight, so the one sheet still to enter sat behind "Show 4 more"
 * — the only row on the screen that asked anything of the teacher, and the one they could not see
 * (MO-032).
 */
const sheets = (states: string[]) => states.map((state, at) => ({ state, subject: `Subject ${at}` }));

describe("the order a teacher's sheets are read in", () => {
  it("puts a sheet sent back for correction above everything else", () => {
    const out = whatIsOwedFirst(sheets(["Approved", "Approved", "Returned", "Not started"]));
    expect(out.map((sheet) => sheet.state)).toEqual(["Returned", "Not started", "Approved", "Approved"]);
  });

  it("puts what is still owed above what is only a record", () => {
    const out = whatIsOwedFirst(sheets(["Approved", "Submitted", "In progress", "Not started", "Returned"]));
    expect(out.map((sheet) => sheet.state)).toEqual(["Returned", "Not started", "In progress", "Submitted", "Approved"]);
  });

  it("keeps the school's own order within a state, so a list does not reshuffle itself", () => {
    const out = whatIsOwedFirst(sheets(["Approved", "Approved", "Approved"]).map((sheet, at) => ({ ...sheet, subject: `S${at}` })));
    expect(out.map((sheet) => sheet.subject)).toEqual(["S0", "S1", "S2"]);
  });

  it("leaves a state it has never heard of in the middle, never last", () => {
    const out = whatIsOwedFirst(sheets(["Approved", "Something new", "Returned"]));
    expect(out.map((sheet) => sheet.state)).toEqual(["Returned", "Something new", "Approved"]);
  });

  it("does not change the list it was given", () => {
    const given = sheets(["Approved", "Returned"]);
    whatIsOwedFirst(given);
    expect(given.map((sheet) => sheet.state)).toEqual(["Approved", "Returned"]);
  });
});
