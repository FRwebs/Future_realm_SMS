import { prisma } from "../../../src/lib/db/prisma";

/** The consent a guardian gives for a child to have their own sign-in. */
export const STUDENT_ACCOUNT_CONSENT = "student-account";

const ADULT_AGE = 18;

export const STUDENT_ACCOUNT_REFUSAL =
  "A parent or guardian has not yet agreed to your student account, so you cannot sign in. Ask them to open Forms and consents in the parent portal, or ask your school to record it.";

export function isUnderage(dateOfBirth: Date, now = new Date()): boolean {
  const birthday = new Date(Date.UTC(dateOfBirth.getUTCFullYear() + ADULT_AGE, dateOfBirth.getUTCMonth(), dateOfBirth.getUTCDate()));
  return birthday.getTime() > now.getTime();
}

/**
 * Whether a student's own account may be used. A student under 18 needs a guardian's consent for it, given for that
 * child; one guardian saying no ends it, whoever else said yes. A student who is 18 or over answers for themselves.
 */
export async function studentAccountAllowed(student: { id: string; dateOfBirth: Date }, now = new Date()): Promise<boolean> {
  return (await studentAccountBlock(student, now)) === null;
}

/**
 * Why a student cannot sign in, in words for the school's staff — or null when nothing stops them. The same rule as above, so what the
 * office reads about a child's sign-in is what the sign-in itself does.
 */
export async function studentAccountBlock(student: { id: string; dateOfBirth: Date }, now = new Date()): Promise<string | null> {
  if (!isUnderage(student.dateOfBirth, now)) return null;
  const links = await prisma.studentGuardian.findMany({ where: { studentId: student.id }, select: { guardianId: true } });
  if (!links.length) return "No guardian is on record to agree to the student account.";
  const rows = await prisma.familyConsent.findMany({
    where: { studentId: student.id, typeCode: STUDENT_ACCOUNT_CONSENT, guardianId: { in: links.map((link) => link.guardianId) } },
    select: { status: true, guardianId: true, recordedAt: true },
    orderBy: { recordedAt: "desc" },
  });
  const withdrawn = rows.find((row) => row.status === "WITHDRAWN");
  if (withdrawn) {
    const guardian = await prisma.guardian.findUnique({ where: { id: withdrawn.guardianId }, select: { firstName: true, lastName: true } });
    const on = withdrawn.recordedAt.toISOString().slice(0, 10);
    return `The student account was withdrawn${guardian ? ` by ${guardian.firstName} ${guardian.lastName}` : ""} on ${on}.`;
  }
  if (!rows.some((row) => row.status === "GIVEN")) return "No parent or guardian has agreed to the student account yet.";
  return null;
}
