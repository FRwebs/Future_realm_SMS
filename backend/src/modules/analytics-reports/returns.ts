import { roleWords } from "../../../../src/lib/auth/roles";
import { enoughDays } from "../attendance-management/attendance.shared";
import { prisma } from "../../../../src/lib/db/prisma";
import { add, armName, currentTerm, emptyTally, loadArms, loadPolicy, rate, termCalendar, today, type Tally } from "../attendance-management/attendance.shared";
import { CasesService } from "../attendance-management/cases.service";
import { buildLedger, entryFor } from "../attendance-management/ledger";
import { loadFamilies } from "../fee-management/fees.shared";
import { schoolShape } from "../audit/return-scope";
import { STANDARD, type Sheet } from "./catalogue";

/**
 * The returns a school files. Each file opens with who the school is and what period it covers, then carries one section
 * for everything the return says it holds. A section with nothing to show says so; one the system does not keep says that,
 * rather than being left out or filled in. Figures are worked out the way the screens they come from work them out.
 */

type Row = Array<string | number | null>;
type Section = { title: string; head: string[]; rows: Row[]; empty?: string; note?: string };
export type ReturnExtras = {
  producedBy: string;
  retention: Array<{ dataClass: string; retention: string; basis: string; hostedIn?: string | null }>;
  requests: Array<{ reference: string; kind: string; status: string; receivedOn: string; closedOn: string | null }>;
  breaches: number;
  /** What each active member of staff can open, resolved from their role and any extra grants. */
  access: Array<{ role: string; name: string; areas: string[] }>;
};

const day = (date: Date | null | undefined) => (date ? date.toISOString().slice(0, 10) : "");
const full = (user: { firstName: string; lastName: string } | null | undefined) => (user ? `${user.firstName} ${user.lastName}`.trim() : "");
const num = (value: unknown) => Number(value ?? 0);
const genderOf = (value: string) => (value === "MALE" ? "Male" : value === "FEMALE" ? "Female" : "Other");
const roleName = roleWords;
const NOT_RECORDED = "Not recorded";

async function termOf(schoolId: string) {
  return currentTerm(schoolId);
}

type Term = NonNullable<Awaited<ReturnType<typeof termOf>>>;

async function header(schoolId: string, name: string, body: string, period: string, term: Term | null, by: string): Promise<Row[]> {
  const school = await prisma.school.findUnique({ where: { id: schoolId }, select: { name: true, address: true, city: true, lga: true, state: true, ministryApprovalNumber: true, regulatingAuthority: true, cacNumber: true, schoolCode: true } });
  const now = new Date().toLocaleString("en-GB", { timeZone: "Africa/Lagos", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return [
    ["Return", name],
    ["Submitted to", body],
    ["School", school?.name ?? ""],
    ["Address", [school?.address, school?.city].filter(Boolean).join(", ") || NOT_RECORDED],
    ["Local government area", school?.lga || NOT_RECORDED],
    ["State", school?.state || NOT_RECORDED],
    ["Ministry approval number", school?.ministryApprovalNumber || NOT_RECORDED],
    ["Regulating authority", school?.regulatingAuthority || NOT_RECORDED],
    ["CAC registration number", school?.cacNumber || NOT_RECORDED],
    ["School code", school?.schoolCode || NOT_RECORDED],
    ["Term", term ? `${term.name} ${term.academicSession?.name ?? ""}`.trim() : period],
    ["Term dates", term ? `${day(term.startDate)} to ${day(term.endDate)}` : NOT_RECORDED],
    ["Produced", now],
    ["Produced by", by],
  ];
}

/* ───────────────────────── enrolment ───────────────────────── */

async function enrolmentByClass(schoolId: string): Promise<Section> {
  const sheet = await (STANDARD.find((entry) => entry.code === "enrolment-return") as (typeof STANDARD)[number]).run(schoolId);
  const sum = (index: number) => sheet.rows.reduce((total, row) => total + num(row[index]), 0);
  return { title: "Enrolment by level, arm and gender", head: sheet.head, rows: sheet.rows.length ? [...sheet.rows, ["All", "Total on roll", sum(2), sum(3), sum(4), sum(5)]] : [], empty: "No child is on roll." };
}

async function movements(schoolId: string, term: Term) {
  const [admitted, left] = await Promise.all([
    prisma.student.findMany({ where: { schoolId, admissionDate: { gte: term.startDate, lte: term.endDate } }, orderBy: { admissionDate: "asc" }, select: { admissionNumber: true, firstName: true, lastName: true, gender: true, dateOfBirth: true, admissionDate: true, previousSchool: true, status: true, currentClass: { select: { name: true, arm: true } } } }),
    prisma.studentChangeRequest.findMany({ where: { schoolId, status: "APPROVED", field: "Status", decidedAt: { gte: term.startDate, lte: term.endDate }, after: { in: ["Withdrawn", "Alumni"] } }, orderBy: { decidedAt: "asc" }, include: { student: { select: { admissionNumber: true, firstName: true, lastName: true, gender: true, currentClass: { select: { name: true, arm: true } } } } } }),
  ]);
  const arm = (room: { name: string; arm: string | null } | null) => (room ? armName(room) : "No arm");
  const movedAway = left.filter((row) => /transfer|moved|another school|relocat/i.test(`${row.reason ?? ""} ${row.decisionNote ?? ""}`));
  const movedIn = admitted.filter((row) => row.previousSchool?.trim());
  const sections: Section[] = [
    { title: "Admissions this term", head: ["Admission no", "Surname", "Given name", "Gender", "Date of birth", "Arm", "Admitted", "Previous school", "State now"], rows: admitted.map((row) => [row.admissionNumber, row.lastName, row.firstName, genderOf(row.gender), day(row.dateOfBirth), arm(row.currentClass), day(row.admissionDate), row.previousSchool ?? "", row.status === "ACTIVE" ? "On roll" : roleName(row.status)]), empty: "No child was admitted this term." },
    { title: "Withdrawals this term", head: ["Admission no", "Surname", "Given name", "Gender", "Arm", "Left as", "Approved on", "Reason"], rows: left.map((row) => [row.student.admissionNumber, row.student.lastName, row.student.firstName, genderOf(row.student.gender), arm(row.student.currentClass), row.after, day(row.decidedAt), row.reason ?? ""]), empty: "No child was withdrawn this term." },
    {
      title: "Transfers this term",
      head: ["Direction", "Admission no", "Name", "Date", "Previous school or reason"],
      rows: [
        ...movedIn.map((row): Row => ["In", row.admissionNumber, full(row), day(row.admissionDate), row.previousSchool ?? ""]),
        ...movedAway.map((row): Row => ["Out", row.student.admissionNumber, full(row.student), day(row.decidedAt), row.reason ?? ""]),
      ],
      empty: "No transfer in or out this term.",
      note: "In: admitted this term from a named previous school. Out: a withdrawal whose reason says the child moved to another school.",
    },
  ];
  return { admitted: admitted.length, left: left.length, sections };
}

async function termlyEnrolment(schoolId: string, term: Term | null): Promise<Section[]> {
  const roll = await enrolmentByClass(schoolId);
  if (!term) return [roll, { title: "Admissions, withdrawals and transfers", head: ["Note"], rows: [["There is no current term, so there is no period to count movements in."]] }];
  const moved = await movements(schoolId, term);
  const onRoll = await prisma.student.count({ where: { schoolId, status: "ACTIVE" } });
  return [{ title: "Summary", head: ["On roll today", "Admitted this term", "Withdrawn this term"], rows: [[onRoll, moved.admitted, moved.left]] }, roll, ...moved.sections];
}

async function annualCensus(schoolId: string, term: Term | null): Promise<Section[]> {
  const [students, staff, rooms, openRepairs] = await Promise.all([
    prisma.student.findMany({ where: { schoolId, status: "ACTIVE" }, select: { gender: true, dateOfBirth: true } }),
    prisma.staffProfile.findMany({ where: { schoolId, user: { isActive: true, deletedAt: null } }, select: { qualification: true, staffType: true, userId: true } }),
    prisma.classRoom.findMany({ where: { schoolId, deletedAt: null, isActive: true }, select: { name: true, arm: true, room: true, capacity: true, _count: { select: { students: { where: { status: "ACTIVE" } } } } }, orderBy: [{ name: "asc" }, { arm: "asc" }] }),
    prisma.facilityMaintenanceLog.findMany({ where: { schoolId, deletedAt: null, resolvedAt: null }, select: { facilityName: true, issue: true, status: true } }),
  ]);
  const asAt = new Date();
  const ages = new Map<number, [number, number, number]>();
  for (const student of students) {
    const age = Math.floor((asAt.getTime() - student.dateOfBirth.getTime()) / (365.25 * 86_400_000));
    const entry = ages.get(age) ?? [0, 0, 0];
    entry[student.gender === "MALE" ? 0 : student.gender === "FEMALE" ? 1 : 2] += 1;
    ages.set(age, entry);
  }
  const qualifications = new Map<string, number>();
  for (const person of staff) qualifications.set(person.qualification?.trim() || NOT_RECORDED, (qualifications.get(person.qualification?.trim() || NOT_RECORDED) ?? 0) + 1);
  void term;
  return [
    await enrolmentByClass(schoolId),
    { title: `Enrolment by age and gender (age on ${day(asAt)})`, head: ["Age", "Male", "Female", "Other", "Total"], rows: [...ages.entries()].sort((a, b) => a[0] - b[0]).map(([age, [male, female, other]]) => [age, male, female, other, male + female + other]), empty: "No child is on roll." },
    { title: "Staff numbers by qualification", head: ["Qualification", "Staff"], rows: [...qualifications.entries()].sort((a, b) => b[1] - a[1]), empty: "No staff record is on file." },
    { title: "Facilities · classrooms", head: ["Arm", "Room", "Capacity", "On roll"], rows: rooms.map((room) => [armName(room), room.room || NOT_RECORDED, room.capacity, room._count.students]), empty: "No classroom is set up.", note: "Only classrooms are kept here. Laboratories, toilets, water and power are not recorded in this system." },
    { title: "Facilities · repairs still open", head: ["Facility", "Problem", "State"], rows: openRepairs.map((row) => [row.facilityName, row.issue, row.status]), empty: "No repair is open." },
  ];
}

/* ───────────────────────── attendance ───────────────────────── */

async function attendance(schoolId: string, term: Term | null): Promise<Section[]> {
  if (!term) return [{ title: "Attendance", head: ["Note"], rows: [["There is no current term."]] }];
  const policy = await loadPolicy(schoolId);
  // The same step the Log takes first, so a child who has just fallen below the line has their case here too.
  await new CasesService().syncCases(schoolId, term, policy);
  const now = today();
  const calendar = await termCalendar(schoolId, term, now, policy.markCutoff);
  const [arms, rooms, marks, ledger, cases, students] = await Promise.all([
    loadArms(schoolId),
    prisma.classRoom.findMany({ where: { schoolId }, select: { id: true, name: true, arm: true } }),
    prisma.studentAttendance.findMany({ where: { schoolId, termId: term.id, subjectId: null }, select: { classId: true, studentId: true, status: true } }),
    buildLedger(schoolId, term, policy),
    prisma.attendanceCase.findMany({ where: { schoolId, termId: term.id } }),
    prisma.student.findMany({ where: { schoolId }, select: { id: true, admissionNumber: true, firstName: true, lastName: true, status: true, currentClassId: true, guardians: { select: { guardianId: true } } } }),
  ]);
  const roomName = new Map(rooms.map((room) => [room.id, armName(room)]));
  const school = emptyTally();
  const byArm = new Map<string, Tally>();
  const byStudent = new Map<string, Tally>();
  for (const mark of marks) {
    add(school, mark.status);
    const arm = byArm.get(mark.classId) ?? emptyTally();
    add(arm, mark.status);
    byArm.set(mark.classId, arm);
    const child = byStudent.get(mark.studentId) ?? emptyTally();
    add(child, mark.status);
    byStudent.set(mark.studentId, child);
  }
  const missing: Row[] = [];
  const missedByArm = new Map<string, number>();
  for (const arm of arms) {
    for (const date of calendar.days) {
      const state = entryFor(ledger, arm.id, date).state;
      if (state !== "MISSING" && state !== "DRAFT") continue;
      missing.push([day(date), arm.name, state === "DRAFT" ? "Started, never submitted" : "No register taken", arm.master ?? "No form master"]);
      missedByArm.set(arm.id, (missedByArm.get(arm.id) ?? 0) + 1);
    }
  }
  missing.sort((a, b) => String(a[0]).localeCompare(String(b[0])) || String(a[1]).localeCompare(String(b[1])));
  const armIds = [...new Set([...arms.map((arm) => arm.id), ...byArm.keys()])];
  const line = (label: string, roll: number | string, tally: Tally, owed: number | string, missed: number): Row => [label, roll, tally.present, tally.late, tally.absent, tally.excused, rate(tally, policy) ?? "", owed, missed];
  const roll = arms.reduce((total, arm) => total + arm.roll, 0);
  const byClass: Row[] = armIds.map((id) => { const arm = arms.find((entry) => entry.id === id); return line(arm?.name ?? roomName.get(id) ?? id, arm?.roll ?? 0, byArm.get(id) ?? emptyTally(), arm ? calendar.days.length : "", missedByArm.get(id) ?? 0); });

  const caseOf = new Map(cases.map((entry) => [entry.studentId, entry]));
  const flagged = students.filter((student) => {
    const tally = byStudent.get(student.id);
    const value = tally ? rate(tally, policy) : null;
    return (student.status === "ACTIVE" && value !== null && Boolean(tally && enoughDays(tally, policy)) && value < policy.chronic) || caseOf.has(student.id);
  });
  const flaggedIds = new Set(flagged.map((student) => student.id));
  const guardianIds = [...new Set(flagged.flatMap((student) => student.guardians.map((link) => link.guardianId)))];
  const [contacts, explanations] = await Promise.all([
    guardianIds.length ? prisma.guardianContact.findMany({ where: { schoolId, guardianId: { in: guardianIds }, kind: { startsWith: "Attendance" }, createdAt: { gte: term.startDate } }, orderBy: { createdAt: "asc" } }) : Promise.resolve([]),
    flaggedIds.size ? prisma.guardianSubmission.findMany({ where: { schoolId, type: "Absence explanation", studentId: { in: [...flaggedIds] }, createdAt: { gte: term.startDate } }, orderBy: { createdAt: "asc" } }) : Promise.resolve([]),
  ]);
  const actions: Row[] = [];
  for (const student of flagged) {
    const who = [student.admissionNumber, full(student)] as const;
    const kept = caseOf.get(student.id);
    const mine: Row[] = [];
    if (kept) mine.push([day(kept.openedAt), ...who, "Case opened", kept.automatic ? `Opened by the system at ${kept.openedAtRate}%` : `Opened by staff at ${kept.openedAtRate}%`]);
    const links = new Set(student.guardians.map((link) => link.guardianId));
    for (const contact of contacts) {
      const about = (contact.detail as { studentId?: string } | null)?.studentId;
      if (links.has(contact.guardianId) && (!about || about === student.id)) mine.push([day(contact.createdAt), ...who, contact.channel ? `Guardian contacted · ${contact.channel}` : "Guardian contacted", contact.summary]);
    }
    for (const sent of explanations) if (sent.studentId === student.id) mine.push([day(sent.createdAt), ...who, "Guardian explanation received", sent.outcome ?? sent.state]);
    if (kept?.closedAt) mine.push([day(kept.closedAt), ...who, "Case closed", [kept.outcome, kept.outcomeNote].filter(Boolean).join(" · ")]);
    const done = mine.some((row) => row[3] !== "Case opened");
    if (!done) mine.push(["", ...who, "No action recorded", ""]);
    actions.push(...mine);
  }

  return [
    {
      title: "Attendance by class, this term",
      head: ["Arm", "On roll", "Present", "Late", "Absent", "Excused", "Attendance %", "School days", "Days without a register"],
      rows: marks.length || missing.length ? [...byClass, line("Whole school", roll, school, calendar.days.length, missing.length)] : [],
      empty: "No register has been taken this term.",
      note: `Attendance % is worked out as on Attendance · Log: excused days are ${policy.excused === "present" ? "counted as present" : policy.excused === "absent" ? "counted as absent" : "left out"}, and a late day ${policy.lateCounts ? "counts" : "does not count"} as present.${calendar.since ? ` Counted from ${day(calendar.since)}, the first register of the term.` : ""}`,
    },
    {
      title: `Chronic absence cases (below ${policy.chronic}%)`,
      head: ["Admission no", "Name", "Arm", "Attendance %", "Days absent", "Case", "Opened"],
      rows: flagged.map((student) => { const tally = byStudent.get(student.id) ?? emptyTally(); const kept = caseOf.get(student.id); return [student.admissionNumber, full(student), student.currentClassId ? roomName.get(student.currentClassId) ?? "" : "No arm", rate(tally, policy) ?? "", tally.absent, kept ? (kept.status === "OPEN" ? "Open" : "Closed") : "No case yet", day(kept?.openedAt)]; }),
      empty: "No child is below the line and no case has been opened.",
    },
    { title: "Actions taken", head: ["Date", "Admission no", "Name", "Action", "Detail"], rows: actions, empty: "There is no case to act on." },
    { title: "Days without a register", head: ["Date", "Arm", "What happened", "Form master"], rows: missing, empty: "Every school day has its register." },
  ];
}

/* ───────────────────────── the rest ───────────────────────── */

async function examinationEntry(schoolId: string): Promise<Section[]> {
  const shape = await schoolShape(schoolId);
  const students = shape.finalRoomIds.length
    ? await prisma.student.findMany({ where: { schoolId, status: "ACTIVE", currentClassId: { in: shape.finalRoomIds } }, orderBy: [{ lastName: "asc" }, { firstName: "asc" }], select: { admissionNumber: true, firstName: true, middleName: true, lastName: true, gender: true, dateOfBirth: true, photoUrl: true, currentClassId: true, currentClass: { select: { name: true, arm: true } } } })
    : [];
  const offered = await prisma.classSubject.findMany({ where: { schoolId, classId: { in: shape.finalRoomIds }, isActive: true }, select: { classId: true, subject: { select: { name: true, waecCode: true } } } });
  const subjectsOf = (classId: string | null) => offered.filter((entry) => entry.classId === classId).map((entry) => (entry.subject.waecCode ? `${entry.subject.name} (${entry.subject.waecCode})` : entry.subject.name)).sort().join("; ");
  return [{
    title: "Candidates",
    head: ["Admission no", "Surname", "Given names", "Gender", "Date of birth", "Arm", "Subjects offered in the arm", "Photograph on file"],
    rows: students.map((row) => [row.admissionNumber, row.lastName, [row.firstName, row.middleName].filter(Boolean).join(" "), genderOf(row.gender), day(row.dateOfBirth), row.currentClass ? armName(row.currentClass) : "", subjectsOf(row.currentClassId), row.photoUrl ? "Yes" : "No"]),
    empty: "No child is in the final senior secondary year.",
    note: "This is a list to key into the council's own entry system; it is not the council's fixed-width file.",
  }];
}

async function qualifications(schoolId: string): Promise<Section[]> {
  const [staff, teaching, masters, documents] = await Promise.all([
    prisma.staffProfile.findMany({ where: { schoolId, user: { isActive: true, deletedAt: null } }, orderBy: { employeeNo: "asc" }, include: { user: { select: { id: true, firstName: true, lastName: true, role: true } } } }),
    prisma.classSubject.findMany({ where: { schoolId, isActive: true, teacherId: { not: null } }, select: { teacherId: true }, distinct: ["teacherId"] }),
    prisma.classRoom.findMany({ where: { schoolId, deletedAt: null, classTeacherId: { not: null } }, select: { classTeacherId: true } }),
    prisma.profileDocument.findMany({ where: { schoolId, deletedAt: null, type: "TRCN certificate" }, select: { userId: true, title: true, verificationStatus: true, expiresOn: true } }),
  ]);
  const inClass = new Set([...teaching.map((row) => row.teacherId), ...masters.map((row) => row.classTeacherId)]);
  const teachers = staff.filter((row) => /TEACHER|HEAD_OF_DEPARTMENT/.test(String(row.user.role)) || inClass.has(row.user.id));
  return [{
    title: "Teachers",
    head: ["Staff no", "Name", "Role", "Qualification", "Years of experience", "Employed on", "TRCN certificate on file", "Verified", "Expires", "TRC registration number"],
    rows: teachers.map((row) => { const certificate = documents.find((entry) => entry.userId === row.user.id); return [row.employeeNo, full(row.user), roleName(String(row.user.role)), row.qualification || NOT_RECORDED, row.yearsOfExperience ?? "", day(row.employmentDate), certificate ? certificate.title : "None", certificate ? roleName(certificate.verificationStatus) : "", day(certificate?.expiresOn), NOT_RECORDED]; }),
    empty: "No teacher is on the staff record.",
    note: "This system has no field for the TRC registration number: take it from each certificate before filing.",
  }];
}

async function safeguarding(schoolId: string): Promise<Section[]> {
  const [staff, documents, concerns, certificates, sessions] = await Promise.all([
    prisma.staffProfile.findMany({ where: { schoolId, user: { isActive: true, deletedAt: null } }, orderBy: { employeeNo: "asc" }, include: { user: { select: { id: true, firstName: true, lastName: true, role: true } } } }),
    prisma.profileDocument.findMany({ where: { schoolId, deletedAt: null, type: "Safeguarding clearance" }, orderBy: { createdAt: "desc" } }),
    prisma.safeguardingConcern.findMany({ where: { schoolId }, orderBy: { createdAt: "asc" } }),
    prisma.trainingCertificate.findMany({ where: { schoolId }, orderBy: { issuedAt: "asc" } }),
    prisma.trainingParticipant.findMany({ where: { schoolId }, include: { trainingProgram: { select: { title: true, startsAt: true } }, user: { select: { firstName: true, lastName: true } } } }),
  ]);
  const ids = [...new Set(concerns.map((row) => row.studentId))];
  const children = new Map((await prisma.student.findMany({ where: { schoolId, id: { in: ids } }, select: { id: true, admissionNumber: true, currentClass: { select: { name: true, arm: true } } } })).map((row) => [row.id, row]));
  const people = new Map((await prisma.user.findMany({ where: { schoolId }, select: { id: true, firstName: true, lastName: true } })).map((row) => [row.id, full(row)]));
  return [
    { title: "Safeguarding checks on staff", head: ["Staff no", "Name", "Role", "Clearance on file", "Issued by", "Verified", "Expires"], rows: staff.map((row) => { const clearance = documents.find((entry) => entry.userId === row.user.id); return [row.employeeNo, full(row.user), roleName(String(row.user.role)), clearance ? clearance.title : "None on file", clearance?.issuedBy ?? "", clearance ? roleName(clearance.verificationStatus) : "", day(clearance?.expiresOn)]; }), empty: "No staff record is on file." },
    { title: "Incident log", head: ["Raised", "Admission no", "Arm", "Urgent", "State", "Decided", "Lead"], rows: concerns.map((row) => { const child = children.get(row.studentId); return [day(row.createdAt), child?.admissionNumber ?? "", child?.currentClass ? armName(child.currentClass) : "", row.urgent ? "Yes" : "No", roleName(row.status), day(row.decidedAt), row.leadId ? people.get(row.leadId) ?? "" : "Not assigned"]; }), empty: "No safeguarding concern has been raised.", note: "The account of each concern stays with the safeguarding lead and is not copied into this file." },
    { title: "Safeguarding policy version", head: ["Note"], rows: [["No safeguarding policy document or version is kept in this system. Attach the school's signed copy."]] },
    {
      title: "Training records",
      head: ["Name", "Training", "Date", "Expires", "State"],
      rows: [
        ...certificates.map((row): Row => [people.get(row.userId) ?? "", row.name, day(row.issuedAt), day(row.expiresAt), roleName(row.state)]),
        ...sessions.map((row): Row => [full(row.user), row.trainingProgram.title, day(row.trainingProgram.startsAt), "", roleName(String(row.status))]),
      ],
      empty: "No staff training is recorded.",
    },
  ];
}

async function dataProtection(schoolId: string, extras: ReturnExtras): Promise<Section[]> {
  const [students, guardians, staff, scores, marks, payments, health, concerns, studentDocs, staffDocs, messages, audit] = await Promise.all([
    prisma.student.count({ where: { schoolId } }),
    prisma.guardian.count({ where: { schoolId, mergedIntoId: null } }),
    prisma.staffProfile.count({ where: { schoolId } }),
    prisma.scoreEntry.count({ where: { schoolId } }),
    prisma.studentAttendance.count({ where: { schoolId } }),
    prisma.payment.count({ where: { schoolId } }),
    prisma.medicalRecord.count({ where: { student: { schoolId } } }),
    prisma.safeguardingConcern.count({ where: { schoolId } }),
    prisma.studentDocument.count({ where: { student: { schoolId } } }),
    prisma.profileDocument.count({ where: { schoolId, deletedAt: null } }),
    prisma.notificationLog.count({ where: { schoolId } }),
    prisma.auditLog.count({ where: { schoolId } }),
  ]);
  const consent = await (STANDARD.find((entry) => entry.code === "consent-coverage") as (typeof STANDARD)[number]).run(schoolId);
  const areas = [...new Set(extras.access.flatMap((entry) => entry.areas))].sort();
  return [
    { title: "What personal data is held", head: ["Data", "Records"], rows: [["Children · identity, address, admission", students], ["Parents and guardians · contacts", guardians], ["Staff · employment", staff], ["Scores", scores], ["Attendance marks", marks], ["Payments", payments], ["Health records", health], ["Safeguarding concerns", concerns], ["Children's documents", studentDocs], ["Staff documents", staffDocs], ["Messages sent", messages], ["Audit log entries", audit]] },
    { title: "On what basis, and for how long", head: ["Data class", "Kept for", "Lawful basis", "Hosted in"], rows: extras.retention.map((row) => [row.dataClass, row.retention, row.basis, row.hostedIn ?? NOT_RECORDED]), empty: "No retention rule is set.", note: "Retention rules are on record. The system does not yet delete anything by itself when a period ends." },
    { title: "Who can reach it", head: ["Name", "Role", ...areas], rows: extras.access.map((row) => [row.name, roleName(row.role), ...areas.map((area) => (row.areas.includes(area) ? "Yes" : "No"))]), empty: "No staff account is active.", note: "Parents see their own children and children see their own record. A teacher's access is further limited to the classes they teach." },
    { title: "Consent on file", head: consent.head, rows: consent.rows, empty: "No guardian is on record." },
    { title: "Requests from data subjects", head: ["Reference", "Kind", "State", "Received", "Closed"], rows: extras.requests.map((row) => [row.reference, row.kind, row.status, row.receivedOn.slice(0, 10), row.closedOn?.slice(0, 10) ?? ""]), empty: "No request has been received." },
    { title: "Data breaches recorded", head: ["Number"], rows: [[extras.breaches]] },
  ];
}

async function financial(schoolId: string): Promise<Section[]> {
  // The same ledgers Fee Management totals, so the board reads the figures the bursar does.
  const [all, open, adjustments, discounts, waived, platform] = await Promise.all([
    loadFamilies(schoolId, { includeSettled: true }),
    loadFamilies(schoolId),
    prisma.invoiceAdjustment.findMany({ where: { schoolId }, orderBy: { createdAt: "asc" }, include: { invoice: { select: { invoiceNumber: true } } } }),
    prisma.invoice.aggregate({ where: { schoolId, status: { not: "VOID" } }, _sum: { discount: true } }),
    prisma.invoiceItem.findMany({ where: { isWaived: true, invoice: { schoolId, status: { not: "VOID" } } }, include: { invoice: { select: { invoiceNumber: true } } } }),
    prisma.platformInvoice.findMany({ where: { schoolId }, orderBy: { issuedAt: "asc" } }),
  ]);
  return [
    { title: "Fees billed, collected and outstanding", head: ["Line", "Amount (NGN)"], rows: [["Billed", all.reduce((sum, family) => sum + family.billed, 0)], ["Collected", all.reduce((sum, family) => sum + family.paid, 0)], ["Outstanding", open.reduce((sum, family) => sum + family.owing, 0)], ["Discounts on invoices", num(discounts._sum.discount)]] },
    {
      title: "Waivers and write-offs",
      head: ["Date", "Invoice", "Kind", "Amount (NGN)", "Reason"],
      rows: [
        ...adjustments.filter((row) => row.type !== "FINE").map((row): Row => [day(row.createdAt), row.invoice.invoiceNumber, roleName(row.type), num(row.amount), row.reason]),
        ...waived.map((row): Row => [day(row.createdAt), row.invoice.invoiceNumber, "Waived fee item", num(row.amount), row.waiverReason ?? row.description]),
      ],
      empty: "No waiver, discount or write-off has been recorded.",
    },
    { title: "Subscription costs", head: ["Invoice", "Issued", "Amount (NGN)", "Tax (NGN)", "State", "Paid"], rows: platform.map((row) => [row.invoiceNo, day(row.issuedAt), num(row.amount), num(row.taxAmount), roleName(row.status), day(row.paidAt)]), empty: "No subscription invoice has been raised." },
  ];
}

export async function buildReturn(schoolId: string, o: { name: string; body: string; period: string }, extras: ReturnExtras): Promise<Sheet> {
  const term = await termOf(schoolId);
  const sections = /termly enrolment/i.test(o.name) ? await termlyEnrolment(schoolId, term)
    : /census/i.test(o.name) ? await annualCensus(schoolId, term)
    : /attendance/i.test(o.name) ? await attendance(schoolId, term)
    : /examination/i.test(o.name) ? await examinationEntry(schoolId)
    : /qualification/i.test(o.name) ? await qualifications(schoolId)
    : /safeguarding/i.test(o.name) ? await safeguarding(schoolId)
    : /data protection/i.test(o.name) ? await dataProtection(schoolId, extras)
    : /financial/i.test(o.name) ? await financial(schoolId)
    // A return the school added itself: the system does not know its layout, so it gives the roll and says so.
    : [await enrolmentByClass(schoolId), { title: "About this file", head: ["Note"], rows: [["The school added this return itself, so only the roll is filled in. Add the rest by hand."]] }];

  const [first, ...top] = await header(schoolId, o.name, o.body, o.period, term, extras.producedBy);
  const rows: Row[] = [...top];
  let count = 0;
  for (const section of sections) {
    rows.push([""], [section.title]);
    if (section.note) rows.push([section.note]);
    rows.push(section.head);
    if (section.rows.length) { rows.push(...section.rows); count += section.rows.length; }
    else rows.push([section.empty ?? "Nothing to show."]);
  }
  return { head: (first as Row).map(String), rows, count };
}
