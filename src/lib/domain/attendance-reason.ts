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

/**
 * What a family is told about a mark.
 *
 * The reason chosen from the list is the school's own word for the absence and is safe to show. What a teacher
 * typed in the box beside it is written for colleagues: it is often a scrap ("yes"), and it can name a test, a
 * correction, or another child. It is an internal note, so a family never sees it here — the school shares it
 * deliberately, in a message, or not at all.
 */
export const familyReason = (entry: { reason?: string | null; reasonCode?: string | null }): string => {
  const code = (entry.reasonCode ?? "").trim();
  return code && code !== NO_REASON_CODE ? code : "";
};

/** What a mark carries when the family told the school beforehand and the school accepted it. Offered only on that child's row. */
export const NOTICE_CODE = "Guardian notice accepted";

/** The reasons one child's row offers. */
export const reasonsFor = (reasons: string[], child: { noticed?: boolean }, chosen: string): string[] => (child.noticed || chosen === NOTICE_CODE ? [NOTICE_CODE, ...reasons.filter((reason) => reason !== NOTICE_CODE)] : reasons);
