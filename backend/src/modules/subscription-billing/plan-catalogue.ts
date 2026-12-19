import { TIERS, type TierKey } from "./billing.shared";

/**
 * The plans Future Realm publishes, and what each one costs.
 *
 * There were two price models at once. The live one bills per student per term at the tier's rate; the plan
 * table also carried an old per-school *monthly* price, and the two were joined through an enum too small to
 * tell them apart — Starter and Standard both landed on the Standard tier, so Billing quoted ₦600 for each;
 * the row named Trial sat in Premium's slot, so a free trial was priced at the Premium rate and Premium never
 * appeared at all; and NGO landed on Elite. Plans, Billing › Overview and Add school each read a different one
 * of these and so quoted four different price lists (BA-003, BA-004).
 *
 * There is now one list. Three plans are sold — Standard, Premium, Elite — each at its tier's rate per student
 * per term, and the free trial is shown for what it is: a state a school is in, not a plan anybody buys. Starter
 * and NGO / Mission are retired: closed to new schools, kept for any school already on one, which keeps the rate
 * it was given.
 *
 * Every screen that quotes a price reads this, so they cannot drift apart again. The `monthlyPrice` column is
 * left where it is as the historical record it has become, and is no longer shown anywhere as a price.
 */

export type PublishedPlan = {
  /** The `SubscriptionPlan` value a school on this plan stores. */
  plan: "STANDARD" | "PROFESSIONAL" | "ENTERPRISE";
  name: string;
  slug: string;
  tier: TierKey;
};

export const PUBLISHED_PLANS: readonly PublishedPlan[] = [
  { plan: "STANDARD", name: "Standard", slug: "standard", tier: "STANDARD" },
  { plan: "PROFESSIONAL", name: "Premium", slug: "premium", tier: "PREMIUM" },
  { plan: "ENTERPRISE", name: "Elite", slug: "elite", tier: "ELITE" },
] as const;

/** Closed to new schools and kept for whoever is on them. Their rate is whatever that school was given. */
export const RETIRED_PLANS: readonly { plan: string; name: string }[] = [
  { plan: "BASIC", name: "Starter" },
  { plan: "CUSTOM", name: "NGO / Mission" },
] as const;

const BY_PLAN = new Map(PUBLISHED_PLANS.map((entry) => [entry.plan as string, entry]));

export const isPublishedPlan = (plan: string): boolean => BY_PLAN.has(plan);

export const publishedPlan = (plan: string): PublishedPlan | null => BY_PLAN.get(plan) ?? null;

/**
 * What a school on this plan pays per student per term, as a figure to show. It reads the tier's live rate, so
 * it follows a price change or a currency anchor exactly as an invoice does.
 *
 * A retired plan has no published rate — the schools on it keep what they were given, which lives on the
 * school's own subscription row, so there is nothing to quote here and this says so with null.
 */
export function publishedRate(plan: string): number | null {
  const entry = BY_PLAN.get(plan);
  return entry ? TIERS[entry.tier].rate : null;
}

/** The price list itself, in the order it is shown: cheapest first, which is also least to most capable. */
export const priceList = (): Array<{ plan: string; name: string; tier: string; ratePerStudentTerm: number }> =>
  PUBLISHED_PLANS.map((entry) => ({ plan: entry.plan, name: entry.name, tier: TIERS[entry.tier].name, ratePerStudentTerm: TIERS[entry.tier].rate })).sort(
    (a, b) => a.ratePerStudentTerm - b.ratePerStudentTerm,
  );
