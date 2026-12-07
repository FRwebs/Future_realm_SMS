import { prisma } from "../../../src/lib/db/prisma";

const COUNSELLORS = ["GUIDANCE_COUNSELOR", "GUIDANCE_COUNSELLOR"] as const;
const PRINCIPALS = ["PRINCIPAL", "HEAD_TEACHER"] as const;
/** A proprietor-run school may have neither of the above; the person who owns it then holds the concern, so it never lands on nobody. */
const OWNERS = ["SCHOOL_OWNER", "PROPRIETOR"] as const;

export type SafeguardingHolders = {
  ids: string[];
  /** Who has it, in words a parent can read mid-sentence: "the safeguarding lead and the Principal", "the Principal", "the safeguarding lead" or "the Proprietor". */
  who: string;
  /** True when the school has no counsellor and no Principal, and the Proprietor holds it instead. */
  fallback: boolean;
};

/**
 * Who holds a safeguarding concern: the school's counsellor — the safeguarding lead — and the Principal. Nobody else reads one. A school
 * with neither (a proprietor-run school is often exactly that) falls back to its Proprietor, so a concern never lands on nobody, and the
 * family is told who actually has it, never a role the school does not have. One list, so the staff who are told, the staff who may read
 * and the words a parent is shown can never disagree.
 */
export async function safeguardingHolders(schoolId: string): Promise<SafeguardingHolders> {
  const people = await prisma.user.findMany({
    where: { schoolId, role: { in: [...COUNSELLORS, ...PRINCIPALS, ...OWNERS] }, isActive: true, deletedAt: null },
    select: { id: true, role: true },
  });
  const counsellors = people.filter((person) => (COUNSELLORS as readonly string[]).includes(person.role));
  const principals = people.filter((person) => (PRINCIPALS as readonly string[]).includes(person.role));
  if (counsellors.length || principals.length) {
    return {
      ids: [...counsellors, ...principals].map((person) => person.id),
      who: counsellors.length && principals.length ? "the safeguarding lead and the Principal" : principals.length ? "the Principal" : "the safeguarding lead",
      fallback: false,
    };
  }
  const owners = people.filter((person) => (OWNERS as readonly string[]).includes(person.role));
  return { ids: owners.map((person) => person.id), who: "the Proprietor", fallback: true };
}

/** One holder, in words: the role of the person who actually acted. */
export const holderCalled = (role: string): string =>
  (PRINCIPALS as readonly string[]).includes(role) ? "the Principal" : (OWNERS as readonly string[]).includes(role) ? "the Proprietor" : "the safeguarding lead";

export async function safeguardingLeads(schoolId: string): Promise<string[]> {
  return (await safeguardingHolders(schoolId)).ids;
}
