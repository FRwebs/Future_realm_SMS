import { describe, expect, it } from "vitest";
import { z } from "zod";

import { flag } from "@/lib/domain/flag";

/** A form's "No" arrives as the word "false". Read as yes, it saved paid admission fees as waived and marked every concern urgent. */
describe("a yes-or-no field that arrives as text", () => {
  const schema = z.object({ plain: flag(), yes: flag().default(true), maybe: flag().optional() });

  it("reads the words for no as no", () => {
    for (const word of ["false", "False", "No", "off", "0", ""]) expect(schema.parse({ plain: word }).plain).toBe(false);
  });

  it("reads yes, and real booleans, as they are", () => {
    for (const value of ["true", "Yes", "on", "1", true]) expect(schema.parse({ plain: value }).plain).toBe(true);
    expect(schema.parse({ plain: false }).plain).toBe(false);
  });

  it("keeps defaults and absence as before", () => {
    expect(schema.parse({})).toEqual({ plain: false, yes: true });
    expect(schema.parse({ yes: "false", maybe: "false" })).toEqual({ plain: false, yes: false, maybe: false });
  });
});
