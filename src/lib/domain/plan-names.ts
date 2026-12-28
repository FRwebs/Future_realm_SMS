/**
 * What each stored plan value is called, in one place.
 *
 * Two screens wrote their own list and disagreed: the Directory's was keyed on tiers (Standard, Premium,
 * Elite) while Billing's was keyed on the stored enum and called `PROFESSIONAL` "Trial" and `BASIC` "Starter".
 * So the same four schools read as "Premium 2 / Standard 1 / Elite 1" on one page and "Starter 3 / Standard 2"
 * on the next, and a school's own card said "BASIC · trial" (BA-004).
 *
 * A leaf: no imports, so a client component, a server page and the API can all read it.
 */

/** The three plans on sale. */
export const PLAN_NAME: Record<string, string> = {
  STANDARD: "Standard",
  PROFESSIONAL: "Premium",
  ENTERPRISE: "Elite",
  /* Retired — closed to new schools, kept for whoever is on one, and still needs a name to show. */
  BASIC: "Starter",
  CUSTOM: "NGO / Mission",
};

/** Retired plans, by stored value. Nothing new goes on one and they carry no published price. */
export const RETIRED_PLAN_VALUES = ["BASIC", "CUSTOM"] as const;

export const isRetiredPlan = (plan: string): boolean => (RETIRED_PLAN_VALUES as readonly string[]).includes(plan);

/** The plan's name, or the stored value itself if it is one nothing here knows — never a bare enum where a name exists. */
export const planNameOf = (plan: string): string => PLAN_NAME[plan] ?? plan;

/** The options a filter offers: the plans on sale, named as every other screen names them. */
export const PLAN_FILTER_OPTIONS = ["STANDARD", "PROFESSIONAL", "ENTERPRISE"].map((plan) => ({ label: planNameOf(plan), value: plan }));
