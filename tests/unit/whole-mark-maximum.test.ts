import { describe, expect, it } from "vitest";

import { MAX_SCORE_WHOLE, maxScoreField } from "../../backend/src/modules/academics/academics.service";

/**
 * SA-244: a published card showed six components of 6.67, an exam of 26.65 and a total of 66.67.
 *
 * The card was honest — it printed the marks as entered, and its header said "/6.67". The fault was
 * that the school could set a fractional maximum at all: a total is the plain sum of the marks
 * entered (a component's `weight` is what 100 is divided by, and is rightly fractional), so a school
 * wanting six class-work components inside 40 marks divided 40 by 6 and every mark went fractional.
 */

describe("what a component may be marked out of", () => {
  const field = maxScoreField();

  it("refuses a fractional maximum, and says what to use instead", () => {
    const refused = field.safeParse(6.67);
    expect(refused.success).toBe(false);
    expect(refused.error?.issues[0]?.message).toBe(MAX_SCORE_WHOLE);
    expect(MAX_SCORE_WHOLE).toContain("7, 7, 7, 7, 6 and 6");
  });

  it("takes the whole maxima that say the same thing", () => {
    for (const whole of [7, 6, 10, 40, 60, 100]) expect(field.parse(whole)).toBe(whole);
    // Still read from a form, which sends everything as text.
    expect(field.parse("7")).toBe(7);
  });

  it("keeps the limits that were already there", () => {
    expect(field.safeParse(0).success).toBe(false);
    expect(field.safeParse(101).success).toBe(false);
  });
});
