import { prisma } from "../../../src/lib/db/prisma";

/**
 * Is this child already here? A record with the same name and either the same date of birth or the same guardian number is the
 * same child until somebody says otherwise: a second record splits their marks, attendance and fees, and can bill a family twice.
 */

const key = (phone: string | null | undefined) => (phone ?? "").replace(/\D/g, "").slice(-10);
const iso = (date: Date | null | undefined) => date?.toISOString().slice(0, 10) ?? "";

export async function likelyDuplicates(schoolId: string, child: { firstName: string; lastName: string; dob: string; phone: string }): Promise<string[]> {
  const name = { firstName: { equals: child.firstName.trim(), mode: "insensitive" as const }, lastName: { equals: child.lastName.trim(), mode: "insensitive" as const } };
  const dob = child.dob.slice(0, 10);
  const phone = key(child.phone);
  const [students, applications] = await Promise.all([
    prisma.student.findMany({ where: { schoolId, ...name }, include: { currentClass: { select: { name: true, arm: true } }, guardians: { include: { guardian: { select: { phone: true } } } } }, take: 10 }),
    prisma.admissionApplication.findMany({ where: { schoolId, ...name, status: { notIn: ["REJECTED", "DECLINED", "ENROLLED", "ACTIVE"] } }, take: 10 })
  ]);
  const why = (sameDob: boolean, samePhone: boolean) => [sameDob ? "same date of birth" : "", samePhone ? "same guardian phone" : ""].filter(Boolean).join(" and ");
  const found: string[] = [];
  for (const student of students) {
    const sameDob = iso(student.dateOfBirth) === dob;
    const samePhone = Boolean(phone) && student.guardians.some((link) => key(link.guardian.phone) === phone);
    const room = student.currentClass ? [student.currentClass.name, student.currentClass.arm].filter(Boolean).join(" ") : "no class";
    if (sameDob || samePhone) found.push(`${student.firstName} ${student.lastName} (${student.admissionNumber}, ${room}, ${student.status.toLowerCase()}) — ${why(sameDob, samePhone)}`);
  }
  for (const application of applications) {
    const sameDob = iso(application.dateOfBirth) === dob;
    const samePhone = Boolean(phone) && key(application.guardianPhone) === phone;
    if (sameDob || samePhone) found.push(`application ${application.applicationNo} for ${application.firstName} ${application.lastName} — ${why(sameDob, samePhone)}`);
  }
  return found;
}
