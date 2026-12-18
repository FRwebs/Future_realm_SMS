import { describe, expect, it } from "vitest";

import { registrationProblem } from "../../src/lib/domain/country-regions";

/**
 * SA-032: a school's country changed the region list and the regulators, but its registration
 * number was still any text at all — so a Ghanaian school could be saved with something that only
 * means anything in Nigeria.
 *
 * The format is configuration, recorded per country in Country Settings beside the phone pattern,
 * rather than a constant in the code. A format guessed from memory would refuse real certificates,
 * which is worse than asking no question: so where nobody has recorded one, nothing is refused.
 */

const NIGERIA = { pattern: "^RC\\s?\\d{6,8}$", example: "RC 1234567", authority: "Corporate Affairs Commission", country: "Nigeria" };

describe("a registration number is checked against its own country's format", () => {
  it("keeps a number written the way that country writes it", () => {
    expect(registrationProblem("RC 1234567", NIGERIA)).toBeNull();
    expect(registrationProblem("RC1234567", NIGERIA)).toBeNull();
  });

  it("refuses one that is not, and says who writes it and how", () => {
    const problem = registrationProblem("just some text", NIGERIA);
    expect(problem).toContain("Corporate Affairs Commission");
    expect(problem).toContain("RC 1234567");
  });

  it("refuses nothing where no format has been recorded for the country", () => {
    expect(registrationProblem("anything at all", { country: "Ghana", authority: "Registrar General's Department" })).toBeNull();
    expect(registrationProblem("anything at all", {})).toBeNull();
  });

  it("leaves an empty value to whatever decides the field is required", () => {
    expect(registrationProblem("", NIGERIA)).toBeNull();
    expect(registrationProblem(null, NIGERIA)).toBeNull();
  });

  it("does not stop a school saving when the recorded pattern is itself broken", () => {
    expect(registrationProblem("RC 1234567", { ...NIGERIA, pattern: "([unclosed" })).toBeNull();
  });
});
