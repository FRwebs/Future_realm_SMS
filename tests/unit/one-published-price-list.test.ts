import { describe, expect, it } from "vitest";

import { TIERS } from "../../backend/src/modules/subscription-billing/billing.shared";
import { isPublishedPlan, priceList, publishedPlan, publishedRate, PUBLISHED_PLANS, RETIRED_PLANS } from "../../backend/src/modules/subscription-billing/plan-catalogue";

/**
 * BA-003 and BA-004. Two price models ran at once: the live one bills per student per term, while the plan
 * table carried an old per-school monthly price, joined through an enum too small to tell the plans apart.
 * Starter and Standard both landed on the Standard tier, so Billing quoted ₦600 for each; the row named Trial
 * sat in Premium's slot, so a free trial was priced at the Premium rate and Premium never appeared at all; and
 * NGO landed on Elite while Add school quoted ₦150. Four screens, four price lists.
 */
describe("the published price list", () => {
  it("sells three plans, each on its own tier", () => {
    expect(PUBLISHED_PLANS.map((entry) => entry.name)).toEqual(["Standard", "Premium", "Elite"]);
    const tiers = PUBLISHED_PLANS.map((entry) => entry.tier);
    expect(new Set(tiers).size, "no two published plans may share a tier").toBe(tiers.length);
  });

  it("quotes the rate every invoice is worked out at", () => {
    expect(publishedRate("STANDARD")).toBe(TIERS.STANDARD.rate);
    expect(publishedRate("PROFESSIONAL")).toBe(TIERS.PREMIUM.rate);
    expect(publishedRate("ENTERPRISE")).toBe(TIERS.ELITE.rate);
  });

  it("does not quote a rate for a retired plan — its schools keep what they were given", () => {
    for (const retired of RETIRED_PLANS) {
      expect(isPublishedPlan(retired.plan), retired.name).toBe(false);
      expect(publishedRate(retired.plan), retired.name).toBeNull();
      expect(publishedPlan(retired.plan), retired.name).toBeNull();
    }
  });

  it("no longer prices a free trial at the Premium rate", () => {
    // There is no Trial plan at all now: a free trial is a state a school is in, not a plan it buys.
    expect(PUBLISHED_PLANS.some((entry) => /trial/i.test(entry.name))).toBe(false);
    expect(publishedPlan("PROFESSIONAL")?.name).toBe("Premium");
  });

  it("gives one name and one price to each plan, cheapest first", () => {
    const list = priceList();
    expect(list.map((row) => row.name)).toEqual(["Standard", "Premium", "Elite"]);
    expect(list.map((row) => row.ratePerStudentTerm)).toEqual([...list.map((row) => row.ratePerStudentTerm)].sort((a, b) => a - b));
    expect(new Set(list.map((row) => row.ratePerStudentTerm)).size, "no two plans at the same price").toBe(list.length);
  });

  it("names the plan and the tier the same thing, so a filter can find it", () => {
    for (const row of priceList()) expect(row.tier).toBe(row.name);
  });
});
