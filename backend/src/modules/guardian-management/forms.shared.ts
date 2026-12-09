/**
 * Forms a school sends its families to answer: a trip, a leave, an agreement.
 *
 * A form is the school's own words and two answers (yes and no, each in the school's phrasing) with an optional question for words. It
 * goes to every family, or to the families of chosen classes, and each family answers once for all its children. Forms and answers are
 * kept as the school's own configuration — low-volume, per-school, and never read across schools — rather than as a table of their own.
 */
export const FORMS = "family-forms";
export const ANSWERS = "family-form-answers";

export const FORM_KINDS = ["Trip", "Leave", "Agreement", "Other"] as const;

export type FormData = {
  title: string;
  kind: (typeof FORM_KINDS)[number];
  /** Class ids the form goes to; empty means every family at the school. */
  classIds: string[];
  audience: string;
  due: string | null;
  /** What the school needs to say, as label / value / note lines. */
  facts: Array<[string, string, string?]>;
  /** A question the family answers in words, when the yes or no is not enough ("Who is collecting?"). */
  ask: string | null;
  yes: string;
  no: string;
  status: "OPEN" | "CLOSED";
  createdAt: string;
  createdBy: string;
};

/** `childId` is the child an answer is for. An answer with none was given before answers were kept per child, and stands for every child the form concerns. */
export type Answer = { decision: "YES" | "NO"; text: string; at: string; by: string; childId?: string };

/** The code an answer is filed under: one per child per form (the code without a child is an older answer for the whole family). */
export const answerCode = (formId: string, guardianId: string, childId?: string) => (childId ? `${formId}:${guardianId}:${childId}` : `${formId}:${guardianId}`);

/** What a child's answer is, out of what one family has filed on a form: their own, else an older one given for the whole family. */
export const answerForChild = <T extends { childId?: string }>(filed: T[], childId: string): T | null => filed.find((entry) => entry.childId === childId) ?? filed.find((entry) => !entry.childId) ?? null;

/** Whether a form reaches a family: every family, or one with a child in a chosen class. */
export const reaches = (form: Pick<FormData, "classIds">, childClassIds: Array<string | null>) =>
  form.classIds.length === 0 || childClassIds.some((id) => id !== null && form.classIds.includes(id));

/**
 * "Date: Friday 6 November\nWhere: Zuma Rock" → [["Date","Friday 6 November"],["Where","Zuma Rock"]]. Every line the school typed stays a
 * line: one without a label is shown under "Details" (numbered where there are several, since a family's form keys each line by its label).
 */
export function factsFrom(text: string): Array<[string, string, string?]> {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const used = new Set<string>();
  const unique = (label: string) => {
    let next = label;
    for (let n = 2; used.has(next); n += 1) next = `${label} ${n}`;
    used.add(next);
    return next;
  };
  return lines.map((line): [string, string] => {
    const match = /^([^:]{1,40}):\s*(\S.*)$/.exec(line);
    return match ? [unique(match[1]!.trim()), match[2]!] : [unique("Details"), line];
  });
}
