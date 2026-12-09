import { prisma } from "../../../src/lib/db/prisma";
import { REAL_STUDENTS } from "../modules/super-admin/sample";

/**
 * A setup step is done when the school's own data says so, not when a box was ticked: a profile with an address, a session, classes,
 * staff, real students, fee structures. Every open step is read against that data and closed when it is true, so the progress a school
 * shows here, its engagement and the outreach that follows it all agree with what it has actually set up.
 */
export async function markSetupStepsFromRealData(only?: string[]) {
  const open = await prisma.onboardingChecklistItem.findMany({ where: { completedAt: null, ...(only ? { schoolId: { in: only } } : {}) }, select: { id: true, key: true, schoolId: true } });
  if (!open.length) return;
  const schoolIds = Array.from(new Set(open.map((item) => item.schoolId)));
  const [schools, sessions, classes, staff, students, fees] = await Promise.all([
    prisma.school.findMany({ where: { id: { in: schoolIds } }, select: { id: true, address: true, city: true, state: true, ownerPhone: true } }),
    prisma.academicSession.groupBy({ by: ["schoolId"], where: { schoolId: { in: schoolIds } }, _count: true }),
    prisma.classRoom.groupBy({ by: ["schoolId"], where: { schoolId: { in: schoolIds } }, _count: true }),
    prisma.staffProfile.groupBy({ by: ["schoolId"], where: { schoolId: { in: schoolIds } }, _count: true }),
    prisma.student.groupBy({ by: ["schoolId"], where: { schoolId: { in: schoolIds }, ...REAL_STUDENTS }, _count: true }),
    prisma.feeStructure.groupBy({ by: ["schoolId"], where: { schoolId: { in: schoolIds } }, _count: true })
  ]);
  const has = (rows: Array<{ schoolId: string }>) => new Set(rows.map((row) => row.schoolId));
  const done: Record<string, Set<string>> = {
    SCHOOL_PROFILE: new Set(schools.filter((school) => (school.address || school.city || school.state) && school.ownerPhone).map((school) => school.id)),
    ACADEMIC_SESSION: has(sessions), CLASSES: has(classes), STAFF: has(staff), STUDENTS: has(students), FEES: has(fees)
  };
  const ready = open.filter((item) => done[item.key]?.has(item.schoolId)).map((item) => item.id);
  if (ready.length) await prisma.onboardingChecklistItem.updateMany({ where: { id: { in: ready } }, data: { completedAt: new Date() } });
}

