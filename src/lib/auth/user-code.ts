import { randomInt } from "crypto";

import { prisma } from "@/lib/db/prisma";

/**
 * The permanent sign-in ID printed on the "you're done" screen and in the welcome email.
 * A school administrator gets six digits; a teacher who signed up alone gets TC- and four digits (five if the
 * four-digit space ever fills). The ID is never reissued, and never reused after an account is removed.
 */
export type UserCodeKind = "ADMIN" | "TEACHER";

// Six digits (a school's first administrator), TC- and digits (a teacher who signed up alone), or a school's own initials and digits (LA-0001)
// for everyone inside a school.
const LOOKS_LIKE_ID = /^(\d{6}|[A-Z]{2,6}-\d{4,6})$/i;

export const looksLikeUserCode = (value: string) => LOOKS_LIKE_ID.test(value.trim());

export const normaliseUserCode = (value: string) => value.trim().toUpperCase();

/**
 * A person's sign-in ID, issued the first time they ask for it if they were never given one. The profile page shows a "User ID", so it
 * has to be one that signs in: everyone has one, it is short, it never changes and it is never reused. Somebody inside a school gets that
 * school's own initials and four digits (Living Academy: LA-0001), counted up per school.
 */
export async function ensureUserCode(userId: string): Promise<string | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { userCode: true, schoolId: true } });
  if (!user) return null;
  if (user.userCode) return user.userCode;
  const code = user.schoolId ? await issueSchoolUserCode(user.schoolId) : await issueUserCode("ADMIN");
  // Another request may have issued one in the meantime; the one that won is the one kept.
  await prisma.user.updateMany({ where: { id: userId, userCode: null }, data: { userCode: code } });
  return (await prisma.user.findUnique({ where: { id: userId }, select: { userCode: true } }))?.userCode ?? null;
}

export async function issueUserCode(kind: UserCodeKind): Promise<string> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const code = kind === "ADMIN" ? String(randomInt(100_000, 1_000_000)) : `TC-${randomInt(attempt < 20 ? 1_000 : 10_000, attempt < 20 ? 10_000 : 100_000)}`;
    const taken = await prisma.user.findUnique({ where: { userCode: code }, select: { id: true } });
    if (!taken) return code;
  }
  throw new Error("Could not issue a unique User ID. Try again.");
}

/** A school's initials, from the words of its name: "Living Academy" is LA, "Greenfield College B" is GCB. */
export function schoolInitials(name: string): string {
  const words = name.replace(/[^A-Za-z0-9\s]+/g, " ").split(/\s+/).filter((word) => word && !/^(the|of|and|&)$/i.test(word));
  const letters = words.map((word) => word[0]!.toUpperCase()).join("").replace(/[^A-Z]/g, "");
  return (letters.length >= 2 ? letters : (words[0] ?? "SC").replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase().padEnd(2, "X")).slice(0, 5);
}

/**
 * The next ID inside a school: its initials and four digits, one more than the highest it has given out, never reused. The school keeps
 * the prefix it first used; if another school already holds those initials, a letter of the name or a number is added to tell them apart.
 */
export async function issueSchoolUserCode(schoolId: string): Promise<string> {
  const school = await prisma.school.findUnique({ where: { id: schoolId }, select: { name: true } });
  const ownCodes = (await prisma.user.findMany({ where: { schoolId, userCode: { not: null } }, select: { userCode: true } })).map((row) => row.userCode!);
  const used = ownCodes.map((code) => /^([A-Z]{2,6})-(\d{4,6})$/.exec(code)).filter((match): match is RegExpExecArray => Boolean(match) && match![1] !== "TC");
  let prefix = used[0]?.[1];
  if (!prefix) {
    const base = schoolInitials(school?.name ?? "School");
    for (let attempt = 0; attempt < 30 && !prefix; attempt += 1) {
      const candidate = attempt === 0 ? base : `${base.slice(0, 4)}${String.fromCharCode(65 + ((attempt - 1) % 26))}`;
      const elsewhere = await prisma.user.findFirst({ where: { userCode: { startsWith: `${candidate}-` }, NOT: { schoolId } }, select: { id: true } });
      if (!elsewhere) prefix = candidate;
    }
    prefix ??= `${base.slice(0, 3)}${Date.now() % 100}`;
  }
  const highest = used.filter((match) => match[1] === prefix).reduce((max, match) => Math.max(max, Number.parseInt(match[2]!, 10)), 0);
  for (let next = highest + 1; next < highest + 50; next += 1) {
    const code = `${prefix}-${String(next).padStart(4, "0")}`;
    if (!(await prisma.user.findUnique({ where: { userCode: code }, select: { id: true } }))) return code;
  }
  throw new Error("Could not issue a unique User ID. Try again.");
}
