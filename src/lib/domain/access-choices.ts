/**
 * What a staff member's data scope and approval rights can be set to, and the wording that means "leave it to the new role's template".
 * One list for the forms that offer them and the server that refuses anything else.
 */
/**
 * The data scopes any person or role can be given. Each is applied by the server: a teacher is narrowed to their own subject-arms or to
 * their form class and subject-arms, and anyone else sees the whole school. A department or a campus can be given only to a person who
 * has one on record (see lib/domain/data-scope), so it is offered on that person's own form, not in this list.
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

/** The role templates word some of these their own way; a role copied from one carries the same choice under the name the forms use. */
const SAME_AS: Record<string, string> = {
  "Their own subject-arms only": "Only their own subject-arms",
  "Their form class and subject-arms": "Their form class and their subject-arms",
  Everything: "Everything routed to this role",
  "Score sheets": "Score sheets only",
  "Score sheets and cards": "Score sheets and report cards",
};
export const asChoice = (words: string): string => SAME_AS[words] ?? words;

/** The built-in templates whose holders teach. Teaching staff are never sent fee amounts. */
export const TEACHING_TEMPLATES: ReadonlySet<string> = new Set(["Head of Department", "Form Master", "Subject Teacher", "Teaching Assistant", "Cover / Substitute"]);

/** The default on Change role: nothing is set for the person, so the new role's own template applies. */
export const KEEP = "As the new template has it";

/** Scope wordings older records and custom roles already carry; they are read, and may be saved back unchanged. */
export const LEGACY_SCOPES = ["Only what they are assigned", "Only what they have been assigned", "Their whole department", "A single campus", "The whole school, money only", "The whole school, every campus", "Every arm, results only", "Health records only", "Guidance records only"] as const;

/** Wordings that named a limit on whose records are read which nothing applies: what such a person can open is decided by their role's areas. */
const NEVER_A_LIMIT = new Set<string>(["The whole school, money only", "The whole school, every campus", "Every arm, results only", "Health records only", "Guidance records only"]);

/** A scope as a screen should say it. "Money only" was never a limit on whose records are read: what a bursar sees of money is their role's. */
export const scopeShown = (scope: string): string => (NEVER_A_LIMIT.has(scope) ? "The whole school" : scope);
