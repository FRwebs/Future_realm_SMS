import { describe, expect, it } from "vitest";

import { COUNTRY_WORDS, reservedEntries, usesReservedWord } from "@/lib/domain/reserved-addresses";
import { COUNTRIES } from "@/lib/domain/country-regions";

describe("reserved web address words", () => {
  it("has words for every country the platform serves, each listed once", () => {
    for (const country of COUNTRIES) expect(COUNTRY_WORDS[country]?.length).toBeGreaterThan(0);
    const words = reservedEntries().map((entry) => entry.address);
    expect(new Set(words).size).toBe(words.length);
  });

  it("refuses a regulator's initials only as a whole part of the address", () => {
    expect(usesReservedWord("tsc-nairobi", "Kenya")).toBe(true);
    expect(usesReservedWord("kitsch-academy", "Kenya")).toBe(false);
    expect(usesReservedWord("colleges-of-hope")).toBe(false);
    expect(usesReservedWord("waec-centre", "Kenya")).toBe(true);
  });

  it("applies a country's words to that country only, and all of them when the country is unknown", () => {
    expect(usesReservedWord("ges-school", "Nigeria")).toBe(false);
    expect(usesReservedWord("ges-school", "Ghana")).toBe(true);
    expect(usesReservedWord("ges-school")).toBe(true);
  });

  it("refuses competitor names anywhere in an address and offensive words as whole parts", () => {
    expect(usesReservedWord("flexisaf")).toBe(true);
    expect(usesReservedWord("my-edves-school")).toBe(true);
    expect(usesReservedWord("sabischool-lagos")).toBe(true);
    expect(usesReservedWord("idiot")).toBe(true);
    expect(usesReservedWord("idiot-academy")).toBe(true);
    expect(usesReservedWord("idiotproof-academy")).toBe(false);
    expect(usesReservedWord("greenfield-college")).toBe(false);
  });
});
