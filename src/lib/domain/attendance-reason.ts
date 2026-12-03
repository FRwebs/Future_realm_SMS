/** The reason code that says nobody gave one. It is on the list so a school that does not insist can record that, but it is not a reason. */
export const NO_REASON_CODE = "No reason given";

/** The reasons a register offers. */
export const REASONS = ["Illness", "Medical appointment", "Family bereavement", "Travel", "Transport failure", "Suspended", "Religious observance", NO_REASON_CODE, "Other — described below"];

/**
 * What was typed "in their own words" — and nothing else. A box holding one of the listed reasons holds a copy of an earlier
 * choice, not anybody's words, so it never outlives the reason chosen now.
 */
export const ownWords = (entry: { reason?: string | null; reasonCode?: string | null }): string => {
  const words = (entry.reason ?? "").trim();
  return words && words !== (entry.reasonCode ?? "").trim() && !REASONS.includes(words) ? words : "";
};

/** Whether a mark carries a real reason: a typed explanation, or a reason chosen from the list that is not "No reason given". */
export const hasReason = (entry: { reason?: string | null; reasonCode?: string | null }): boolean =>
  Boolean((entry.reason ?? "").trim()) || (Boolean((entry.reasonCode ?? "").trim()) && (entry.reasonCode ?? "").trim() !== NO_REASON_CODE);
