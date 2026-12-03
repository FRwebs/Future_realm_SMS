import { isOwnerRole, isPlatformRole } from "../../../src/lib/auth/role-architecture";
import type { SessionPayload } from "../../../src/lib/auth/session-core";
import type { ScopeIds } from "../../../src/lib/db/scope-filter";
import { prisma } from "../../../src/lib/db/prisma";
import { CAMPUS_SCOPE, DEPARTMENT_SCOPE, ENFORCED_SCOPES, type ScopeKind } from "../../../src/lib/domain/data-scope";
import { TEACHING_ROLES } from "./teaching-scope";

/**
 * Who is limited to a department or a campus, and which records that is. The one place both are worked out: the session guard,
 * the permission list and the screens that offer the scopes all ask here.
 */

type Person = Pick<SessionPayload, "userId" | "schoolId" | "role">;

const TTL_MS = 10_000;
const cache = new Map<string, { at: number; scope: (ScopeIds & { place: string }) | null }>();
export const forgetDataScopes = () => cache.clear();

/** The scope recorded on the person, if it is one that limits them. Owners and the platform are never limited; teachers are held to what they teach. */
export async function limitedKind(person: Person): Promise<ScopeKind | null> {
  const role = String(person.role);
  if (isOwnerRole(role) || isPlatformRole(role as never) || TEACHING_ROLES.has(role) || role === "STUDENT" || role === "PARENT") return null;
  const row = await prisma.configurationItem.findFirst({ where: { schoolId: person.schoolId, resource: "access-profiles", code: person.userId, deletedAt: null }, select: { data: true } });
  const scope = (row?.data as { scope?: string } | null)?.scope;
  const kind = scope ? ENFORCED_SCOPES[scope] ?? null : null;
  // A school with one campus, or none set up, has nothing to cut off: the single campus is the school.
  if (kind === "campus" && (await prisma.campus.count({ where: { schoolId: person.schoolId } })) < 2) return null;
  return kind;
}

/** The ids a limited person reads, or null for anyone who is not limited. A person with no department or campus on record reads nothing. */
export async function dataScopeFor(person: Person): Promise<(ScopeIds & { place: string }) | null> {
  const key = `${person.schoolId}:${person.userId}:${person.role}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.scope;
  const kind = await limitedKind(person);
  const scope = kind ? await idsFor(person, kind) : null;
  cache.set(key, { at: Date.now(), scope });
  return scope;
}

async function idsFor(person: Person, kind: ScopeKind): Promise<ScopeIds & { place: string }> {
  const { schoolId, userId } = person;
  const own = await prisma.staffProfile.findUnique({ where: { userId }, select: { id: true, departmentId: true, campusId: true, department: { select: { name: true } }, campus: { select: { name: true } } } });
  const departmentId = kind === "department" ? own?.departmentId ?? null : null;
  const campusId = kind === "campus" ? own?.campusId ?? null : null;
  const place = (kind === "campus" ? own?.campus?.name : own?.department?.name) ?? (kind === "campus" ? "no campus on your record" : "no department on your record");

  const subjects = departmentId ? (await prisma.subject.findMany({ where: { schoolId, departmentId }, select: { id: true } })).map((row) => row.id) : [];
  const arms = campusId
    ? (await prisma.classRoom.findMany({ where: { schoolId, campusId }, select: { id: true } })).map((row) => row.id)
    : departmentId
      ? [...new Set([
          ...(await prisma.classRoom.findMany({ where: { schoolId, departmentId }, select: { id: true } })).map((row) => row.id),
          ...(await prisma.classSubject.findMany({ where: { schoolId, isActive: true, subjectId: { in: subjects } }, select: { classId: true } })).map((row) => row.classId),
        ])]
      : [];
  const students = campusId || departmentId
    ? await prisma.student.findMany({ where: { schoolId, OR: [{ currentClassId: { in: arms } }, ...(campusId ? [{ currentClassId: null, campusId }] : [])] }, select: { id: true, userId: true } })
    : [];
  const staff = campusId || departmentId
    ? await prisma.staffProfile.findMany({ where: { schoolId, ...(campusId ? { campusId } : { departmentId }) }, select: { id: true, userId: true } })
    : [];
  const studentIds = students.map((row) => row.id);
  const guardians = studentIds.length
    ? await prisma.guardian.findMany({ where: { schoolId, students: { some: { studentId: { in: studentIds } } } }, select: { id: true, userId: true } })
    : [];
  const users = [userId, ...staff.map((row) => row.userId), ...students.map((row) => row.userId), ...guardians.map((row) => row.userId)].filter((id): id is string => Boolean(id));
  return {
    kind, place, campusId,
    arms,
    students: studentIds,
    // A person always reads their own record.
    staff: [...new Set([...staff.map((row) => row.id), ...(own ? [own.id] : [])])],
    users: [...new Set(users)],
    guardians: guardians.map((row) => row.id),
    subjects: kind === "department" ? subjects : null,
  };
}

export const refusal = (scope: { kind: ScopeKind; place: string }) =>
  `Your access is limited to ${scope.kind === "campus" ? "one campus" : "your department"} (${scope.place}), view only. That is not open to a limited account.`;

/** Which of the two limiting scopes may be given to this person: a department needs one on their record, a campus needs two to choose between. */
export async function scopesOpenTo(schoolId: string, userId: string, role: string): Promise<string[]> {
  if (isOwnerRole(role) || isPlatformRole(role as never)) return [];
  const [profile, campuses] = await Promise.all([
    prisma.staffProfile.findFirst({ where: { schoolId, userId }, select: { departmentId: true, campusId: true } }),
    prisma.campus.count({ where: { schoolId } }),
  ]);
  return [
    ...(profile?.departmentId ? [DEPARTMENT_SCOPE] : []),
    ...(!TEACHING_ROLES.has(role) && profile?.campusId && campuses > 1 ? [CAMPUS_SCOPE] : []),
  ];
}
