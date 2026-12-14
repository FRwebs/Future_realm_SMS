import type { SessionPayload } from "../../../src/lib/auth/session-core";
import { prisma } from "../../../src/lib/db/prisma";
import { studentScope } from "./teaching-scope";

/**
 * The shell's search for a person: a child by name, admission number or guardian; a member of staff by name or staff number. Each is
 * served by its own module's route, under that module's permission, and a teacher finds only the children they teach.
 */
const words = (query: string) => query.trim().split(/\s+/).filter(Boolean).slice(0, 3);
const has = (value: string) => ({ contains: value, mode: "insensitive" as const });

export async function findStudents(session: SessionPayload, query: string) {
  if (query.trim().length < 2) return [];
  const only = await studentScope(session);
  const rows = await prisma.student.findMany({
    where: {
      schoolId: session.schoolId,
      ...(only ? { currentClassId: { in: only } } : {}),
      AND: words(query).map((word) => ({ OR: [{ firstName: has(word) }, { middleName: has(word) }, { lastName: has(word) }, { admissionNumber: has(word) }, { guardians: { some: { guardian: { OR: [{ firstName: has(word) }, { lastName: has(word) }, { phone: has(word) }] } } } }] })),
    },
    select: { id: true, firstName: true, middleName: true, lastName: true, admissionNumber: true, status: true, currentClass: { select: { name: true, arm: true } } },
    orderBy: [{ status: "asc" }, { lastName: "asc" }],
    take: 8,
  });
  return rows.map((row) => ({ id: row.id, name: [row.firstName, row.middleName, row.lastName].filter(Boolean).join(" "), detail: [row.admissionNumber, row.currentClass ? `${row.currentClass.name} ${row.currentClass.arm ?? ""}`.trim() : "", row.status === "ACTIVE" ? "" : row.status.toLowerCase()].filter(Boolean).join(" · ") }));
}

export async function findStaff(session: SessionPayload, query: string) {
  if (query.trim().length < 2) return [];
  const rows = await prisma.staffProfile.findMany({
    where: { schoolId: session.schoolId, user: { deletedAt: null }, AND: words(query).map((word) => ({ OR: [{ employeeNo: has(word) }, { user: { OR: [{ firstName: has(word) }, { lastName: has(word) }] } }] })) },
    select: { id: true, employeeNo: true, designation: true, user: { select: { firstName: true, lastName: true } } },
    take: 8,
  });
  return rows.map((row) => ({ id: row.id, name: `${row.user.firstName} ${row.user.lastName}`, detail: [row.employeeNo, row.designation].filter(Boolean).join(" · ") }));
}
