/**
 * How much of the fees a person may see. One reading, used by the server that sends the figures and by every screen that
 * states it: a record that says "Status only" is a record of somebody the server sends no amounts to.
 */

export type FeeSight = "none" | "status" | "amounts";

const ORDER: FeeSight[] = ["none", "status", "amounts"];

/** What each role template sees before anything is changed for a person or added on top. */
export const TEMPLATE_FEES: Record<string, string> = {
  Proprietor: "Full amounts",
  Principal: "Full amounts",
  Bursar: "Full amounts",
  Registrar: "Status only",
  "Head of Department": "Status only",
  "Form Master": "Status only",
};

/** The choices a school picks from, for each level. */
export const FEE_CHOICE: Record<FeeSight, string> = {
  none: "Cannot see fee information",
  status: "Can see paid or unpaid, never amounts",
  amounts: "Can see full amounts",
};

export function feeSightOf(words: string | null | undefined): FeeSight {
  const said = (words ?? "").toLowerCase();
  if (/never amounts|paid or unpaid|status/.test(said)) return "status";
  return /amount/.test(said) ? "amounts" : "none";
}

export const widestSight = (...sights: FeeSight[]): FeeSight => sights.reduce<FeeSight>((widest, sight) => (ORDER.indexOf(sight) > ORDER.indexOf(widest) ? sight : widest), "none");

export const sightLabel = (sight: FeeSight): string => (sight === "amounts" ? "Full amounts" : sight === "status" ? "Status only" : "None");

/**
 * A person's own level, before added roles. What was chosen for them on purpose (`deliberate`) is what applies, narrower or wider.
 * Anything else stored on the account never takes away what their role gives: an untouched default on a new-account form is not a decision.
 */
export function ownSight(template: string | null, stored: { fees?: string; feesSet?: boolean } | null | undefined): FeeSight {
  const standard = feeSightOf(template ? TEMPLATE_FEES[template] : undefined);
  if (stored?.fees && stored.feesSet) return feeSightOf(stored.fees);
  return widestSight(standard, feeSightOf(stored?.fees));
}
