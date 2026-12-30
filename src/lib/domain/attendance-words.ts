/** What sort of register correction a request is, in the words a person reads. */
export const CORRECTION_KIND: Record<string, string> = {
  SAME_DAY: "Same day correction",
  PRIOR_DAY: "Earlier day correction",
  GUARDIAN: "Guardian explanation",
};

/**
 * Whether a corrected mark is the family's business.
 *
 * The register's own absence alert fires only when a register is first sent, so a child moved onto absent
 * afterwards — by a same-day edit or by an approved correction — was never reported to anyone (ST-056). The
 * other direction matters just as much: a family told their child was away is owed the correction, not an
 * alert left standing. A change between two marks that are neither of them absent is the school's own record
 * keeping and says nothing new to a family.
 */
export const familyIsTold = (from: string, to: string): boolean => from !== to && (to === "ABSENT" || from === "ABSENT");
