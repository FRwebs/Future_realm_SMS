import { describe, expect, it } from "vitest";

import { decideDrawer } from "@/lib/modules/live/m13-forms";

/**
 * SA-022: the leave page said cover was read from the timetable, and it was not — cover was a name
 * typed into a box, so a school could "arrange" cover with somebody who is teaching elsewhere that
 * period. The approver now picks from the staff the timetable says are free in every period the
 * person away teaches on those days.
 *
 * Where no timetable is published for those days there is nothing honest to offer, so the field
 * stays a box and says why rather than presenting an empty list as though nobody were free.
 */

const leave = (coverOptions?: string[]) => ({
  key: "LEAVE:l1",
  title: "Amaka Eze · annual leave",
  typeName: "Staff leave",
  approver: "Principal",
  second: "",
  step: 1 as const,
  requester: { name: "Amaka Eze" },
  blocking: "Cover has not been arranged",
  coverOptions,
});

const coverField = (options?: string[]) =>
  decideDrawer(leave(options), "approve", null).fields?.find((field) => field.label === "Who covers the classes");

describe("cover is chosen from the timetable", () => {
  it("offers the staff who are free, and nobody who is not", () => {
    const field = coverField(["Boma Briggs · teaches the same subject", "Chidi Okafor"]);
    expect(field?.kind).toBe("select");
    const options = field && field.kind === "select" ? field.options : [];
    expect(options).toContain("Boma Briggs · teaches the same subject");
    expect(options).toContain("Chidi Okafor");
  });

  it("will not let a decision through without naming one", () => {
    expect(coverField(["Boma Briggs"])?.required).toBe(true);
    expect(coverField()?.required).toBe(true);
  });

  it("falls back to a typed name, and says why, where no timetable is published", () => {
    const field = coverField();
    expect(field?.kind).toBe("text");
    expect(field?.hint).toContain("No timetable is published");
  });

  it("asks for cover only where cover is what is blocking the request", () => {
    const settled = { ...leave(["Boma Briggs"]), blocking: null };
    expect(decideDrawer(settled, "approve", null).fields?.some((field) => field.label === "Who covers the classes")).toBe(false);
  });

  it("does not ask a decline or a return for cover", () => {
    expect(decideDrawer(leave(["Boma Briggs"]), "decline", null).fields?.some((field) => field.label === "Who covers the classes")).toBe(false);
    expect(decideDrawer(leave(["Boma Briggs"]), "return", null).fields?.some((field) => field.label === "Who covers the classes")).toBe(false);
  });
});
