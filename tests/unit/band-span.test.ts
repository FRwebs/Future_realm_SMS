import { describe, expect, it } from "vitest";
import { bandSpan } from "@/lib/domain/band-span";

const bands = [
  { min: 75, max: 100 },
  { min: 70, max: 74.99 },
  { min: 65, max: 69.99 },
  { min: 0, max: 64.99 },
];

describe("how a grading band is written", () => {
  it("runs every band to just under the next one, so a total with decimals has a band", () => {
    expect(bandSpan(bands[1], bands, 74.99)).toBe("70 to under 75");
    expect(bandSpan(bands[3], bands, 64.99)).toBe("0 to under 65");
  });

  it("gives the top band its own upper figure", () => {
    expect(bandSpan(bands[0], bands, 100)).toBe("75 to 100");
  });

  it("does not depend on the order the bands come in", () => {
    expect(bandSpan(bands[1], [...bands].reverse(), 74.99)).toBe("70 to under 75");
  });
});
