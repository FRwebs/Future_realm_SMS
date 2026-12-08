/** What sort of register correction a request is, in the words a person reads. */
export const CORRECTION_KIND: Record<string, string> = {
  SAME_DAY: "Same day correction",
  PRIOR_DAY: "Earlier day correction",
  GUARDIAN: "Guardian explanation",
};
