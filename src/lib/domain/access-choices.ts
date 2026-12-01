/**
 * What a staff member's data scope and approval rights can be set to, and the wording that means "leave it to the new role's template".
 * One list for the forms that offer them and the server that refuses anything else.
 */
/**
 * The data scopes a school can choose. Only these are applied by the server: a teacher is narrowed to their own subject-arms or to their
 * form class and subject-arms, and anyone else sees the whole school. A scope no module reads yet is not offered.
 */
export const SCOPES = [
  "Only their own subject-arms",
  "Their form class and their subject-arms",
  "The whole school",
] as const;

export const APPROVES = [
  "Nothing",
  "Score sheets only",
  "Score sheets and report cards",
  "Fee adjustments only",
  "Payments and waivers",
  "Everything routed to this role",
] as const;

/** The default on Change role: nothing is set for the person, so the new role's own template applies. */
export const KEEP = "As the new template has it";

/** Scope wordings older records and custom roles already carry; they are read, and may be saved back unchanged. */
export const LEGACY_SCOPES = ["Only what they are assigned", "Only what they have been assigned", "Their whole department", "A single campus"] as const;
