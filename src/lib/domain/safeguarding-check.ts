/**
 * Whether a member of staff's safeguarding check is on file. What is on file is kept with the staff record as a list; somebody who works
 * with children and has no check on it is flagged until it is.
 */
export const SAFEGUARDING_DOCUMENT = "Police clearance / safeguarding check";
export const WORKS_WITH_CHILDREN = "Works with children";

const listed = (notes: string | null | undefined) => (notes ?? "").replace(/^On file:\s*/, "").split(",").map((item) => item.trim()).filter(Boolean);

export const safeguardingOf = (notes: string | null | undefined, teaches: boolean) => ({
  onFile: listed(notes).includes(SAFEGUARDING_DOCUMENT),
  needed: teaches || listed(notes).includes(WORKS_WITH_CHILDREN),
});

/** Owed and not there: the one case that is flagged. */
export const missingCheck = (check: { onFile: boolean; needed: boolean }) => check.needed && !check.onFile;

/** The record's list with the safeguarding check added or taken off. */
export const withSafeguarding = (notes: string | null | undefined, onFile: boolean): string | null => {
  const rest = listed(notes).filter((item) => item !== SAFEGUARDING_DOCUMENT);
  const next = onFile ? [...rest, SAFEGUARDING_DOCUMENT] : rest;
  return next.length ? `On file: ${next.join(", ")}` : null;
};
