/** The reason code that says nobody gave one. It is on the list so a school that does not insist can record that, but it is not a reason. */
export const NO_REASON_CODE = "No reason given";

/** Whether a mark carries a real reason: a typed explanation, or a reason chosen from the list that is not "No reason given". */
export const hasReason = (entry: { reason?: string | null; reasonCode?: string | null }): boolean =>
  Boolean((entry.reason ?? "").trim()) || (Boolean((entry.reasonCode ?? "").trim()) && (entry.reasonCode ?? "").trim() !== NO_REASON_CODE);
