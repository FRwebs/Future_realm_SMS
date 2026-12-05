import type { Cell } from "../../common/xlsx";
import { keepingClosedDays } from "../../../../src/lib/db/closure-filter";
import { prisma } from "../../../../src/lib/db/prisma";
import { isFeeStructureRecord } from "../../../../src/lib/domain/allocation";

/**
 * Every record a school holds, one dataset each. The school owns its data: what is not in this list, it cannot take with
 * it — so a new kind of record belongs here when it is built. Dates are written plainly (2015-05-04), times as the clock
 * in Lagos read them, and nothing that only signs a person in (passwords, codes, tokens) is ever written out.
 */

export type Data = { head: string[]; rows: Cell[][] };
export type ExportDataset = { name: string; count: (schoolId: string) => Promise<number>; rows: (schoolId: string) => Promise<Data> };

export const day = (value: Date | null | undefined) => (value ? value.toISOString().slice(0, 10) : "");
export const at = (value: Date | null | undefined) => (value ? value.toLocaleString("sv-SE", { timeZone: "Africa/Lagos" }).slice(0, 16) : "");
const money = (value: unknown) => (value === null || value === undefined ? "" : Number(value));
const yes = (value: unknown) => (value ? "Yes" : "No");
const words = (value: unknown) => (value === null || value === undefined ? "" : String(value).replace(/_/g, " ").toLowerCase().replace(/^./, (letter) => letter.toUpperCase()));
const full = (person: { firstName: string; lastName: string } | null | undefined) => (person ? `${person.firstName} ${person.lastName}`.trim() : "");
const arm = (room: { name: string; arm: string | null } | null | undefined) => (!room ? "" : room.arm && !room.name.toLowerCase().endsWith(room.arm.toLowerCase()) ? `${room.name} ${room.arm}` : room.name);

const SECRET = /secret|token|password|passcode|apikey|api_key|privatekey|\bpin\b/i;
/** Structured values as text, with anything that is a credential left out. */
export function plain(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value !== "object") return String(value);
  return JSON.stringify(value, (key, entry) => (key && SECRET.test(key) ? "(not exported)" : typeof entry === "string" && entry.startsWith("data:") ? "(file held in the system)" : entry));
}
/** A stored file is either a link or the file itself; a spreadsheet cell can only say which. */
const fileAt = (url: string | null | undefined) => (!url ? "No file" : url.startsWith("data:") ? "In the files download" : url);

async function peopleOf(schoolId: string) {
  return new Map((await prisma.user.findMany({ where: { schoolId }, select: { id: true, firstName: true, lastName: true } })).map((user) => [user.id, full(user)]));
}
async function childrenOf(schoolId: string) {
  return new Map((await prisma.student.findMany({ where: { schoolId }, select: { id: true, admissionNumber: true, firstName: true, lastName: true } })).map((child) => [child.id, { adm: child.admissionNumber, name: full(child) }]));
}
async function roomsOf(schoolId: string) {
  return new Map((await prisma.classRoom.findMany({ where: { schoolId }, select: { id: true, name: true, arm: true } })).map((room) => [room.id, arm(room)]));
}
async function termsOf(schoolId: string) {
  return new Map((await prisma.term.findMany({ where: { schoolId }, include: { academicSession: { select: { name: true } } } })).map((term) => [term.id, `${term.name} ${term.academicSession?.name ?? ""}`.trim()]));
}
const STAFF = { role: { notIn: ["PARENT", "STUDENT"] as never[] } };
const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

async function feeStructures(schoolId: string) {
  const rows = await prisma.feeStructure.findMany({ where: { schoolId }, include: { items: true, levels: { include: { classLevel: { select: { name: true } } } }, classRoom: { select: { name: true, arm: true } }, _count: { select: { invoices: true } } }, orderBy: { name: "asc" } });
  return rows.filter((row) => isFeeStructureRecord({ ref: row.ref, levels: row.levels.length, invoices: row._count.invoices, items: row.items }));
}

export const EXPORTS: ExportDataset[] = [
  {
    name: "Students",
    count: (schoolId) => prisma.student.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const rows = await prisma.student.findMany({ where: { schoolId }, include: { currentClass: true }, orderBy: { admissionNumber: "asc" } });
      return { head: ["Admission number", "First name", "Middle name", "Last name", "Gender", "Date of birth", "Admitted", "Status", "Class", "Nationality", "State of origin", "Religion", "Language at home", "House", "Address", "Previous school", "Photograph on file"], rows: rows.map((r) => [r.admissionNumber, r.firstName, r.middleName, r.lastName, words(r.gender), day(r.dateOfBirth), day(r.admissionDate), words(r.status), arm(r.currentClass), r.nationality, r.stateOfOrigin, r.religion, r.languageAtHome, r.houseName, r.address, r.previousSchool, yes(r.photoUrl)]) };
    },
  },
  {
    name: "Staff",
    count: (schoolId) => prisma.user.count({ where: { schoolId, ...STAFF } }),
    rows: async (schoolId) => {
      const rows = await prisma.user.findMany({ where: { schoolId, ...STAFF }, include: { staffProfile: { include: { department: { select: { name: true } } } } }, orderBy: { lastName: "asc" } });
      return { head: ["Staff number", "First name", "Middle name", "Last name", "Email", "Phone", "Role", "Active", "Department", "Designation", "Employment", "Qualification", "Employed on", "Gender", "Date of birth", "Home address", "Next of kin", "Next of kin phone", "Last sign-in"], rows: rows.map((r) => [r.staffProfile?.employeeNo ?? "", r.firstName, r.middleName, r.lastName, r.email, r.phone, words(r.role), yes(r.isActive), r.staffProfile?.department?.name ?? "", r.staffProfile?.designation ?? "", r.staffProfile?.employmentType ?? r.staffProfile?.staffType ?? "", r.staffProfile?.qualification ?? "", day(r.staffProfile?.employmentDate), words(r.gender), day(r.dateOfBirth), r.homeAddress ?? r.residentialAddress, [r.nextOfKinFirstName, r.nextOfKinLastName].filter(Boolean).join(" "), r.nextOfKinPhone, at(r.lastLoginAt)]) };
    },
  },
  {
    name: "Guardians",
    count: (schoolId) => prisma.guardian.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const rows = await prisma.guardian.findMany({ where: { schoolId }, include: { students: { include: { student: { select: { admissionNumber: true } } } } }, orderBy: { lastName: "asc" } });
      return { head: ["First name", "Last name", "Relationship", "Phone", "Email", "Occupation", "Address", "Language", "Second contact", "Second contact phone", "Children"], rows: rows.map((r) => [r.firstName, r.lastName, r.relationship, r.phone, r.email, r.occupation, r.address, r.language, r.secondContactName, r.secondContactPhone, r.students.map((s) => `${s.student.admissionNumber}${s.isPrimary ? " (primary)" : ""}`).join("; ")]) };
    },
  },
  {
    name: "Classes and arms",
    count: (schoolId) => prisma.classRoom.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const [rows, people] = await Promise.all([prisma.classRoom.findMany({ where: { schoolId }, include: { classLevel: true, department: { select: { name: true } }, _count: { select: { students: { where: { status: "ACTIVE" } } } } }, orderBy: [{ classLevel: { order: "asc" } }, { name: "asc" }, { arm: "asc" }] }), peopleOf(schoolId)]);
      return { head: ["Level", "Arm", "Room", "Capacity", "On roll", "Form master", "Assistant", "Stream", "Department", "Active"], rows: rows.map((r) => [r.classLevel.name, arm(r), r.room, r.capacity, r._count.students, r.classTeacherId ? people.get(r.classTeacherId) ?? "" : "", r.assistantClassTeacherId ? people.get(r.assistantClassTeacherId) ?? "" : "", r.stream, r.department?.name ?? "", yes(r.isActive && !r.deletedAt)]) };
    },
  },
  {
    name: "Subjects",
    count: (schoolId) => prisma.subject.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const rows = await prisma.subject.findMany({ where: { schoolId }, include: { department: { select: { name: true } } }, orderBy: { name: "asc" } });
      return { head: ["Code", "Subject", "Section", "Department", "Core", "Periods a week", "WAEC code", "NECO code", "Active"], rows: rows.map((r) => [r.code, r.name, words(r.section), r.department?.name ?? "", yes(r.isCore), r.periodsPerWeek, r.waecCode, r.necoCode, yes(r.isActive && !r.deletedAt)]) };
    },
  },
  {
    name: "Teaching allocations",
    count: (schoolId) => prisma.classSubject.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const [rows, people] = await Promise.all([prisma.classSubject.findMany({ where: { schoolId }, include: { classRoom: true, subject: { select: { name: true } } } }), peopleOf(schoolId)]);
      return { head: ["Arm", "Subject", "Teacher", "Assistant", "Periods a week", "Pass mark", "Counts to average", "Active"], rows: rows.map((r) => [arm(r.classRoom), r.subject.name, r.teacherId ? people.get(r.teacherId) ?? "" : "No teacher", r.assistantTeacherId ? people.get(r.assistantTeacherId) ?? "" : "", r.periodsPerWeek, r.passMark, yes(r.countsToAverage), yes(r.isActive)]) };
    },
  },
  {
    name: "Timetable",
    count: (schoolId) => prisma.timetableEntry.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const [rows, people, terms] = await Promise.all([prisma.timetableEntry.findMany({ where: { schoolId }, include: { classRoom: true, subject: { select: { name: true } } }, orderBy: [{ classId: "asc" }, { dayOfWeek: "asc" }, { periodNumber: "asc" }] }), peopleOf(schoolId), termsOf(schoolId)]);
      return { head: ["Term", "Arm", "Day", "Period", "Starts", "Ends", "Subject", "Kind", "Teacher", "Venue", "Published"], rows: rows.map((r) => [r.termId ? terms.get(r.termId) ?? "" : "", arm(r.classRoom), DOW[r.dayOfWeek % 7] ?? r.dayOfWeek, r.periodNumber, r.startsAt, r.endsAt, r.subject?.name ?? "", words(r.slotType), r.teacherId ? people.get(r.teacherId) ?? "" : "", r.venue, yes(r.isPublished)]) };
    },
  },
  {
    name: "Scores",
    count: (schoolId) => prisma.scoreEntry.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const rows = await prisma.scoreEntry.findMany({ where: { schoolId }, include: { student: { select: { admissionNumber: true } }, subject: { select: { name: true } }, assessmentComponent: { select: { name: true } }, resultSheet: { select: { term: { select: { name: true } } } } } });
      return { head: ["Admission number", "Term", "Subject", "Component", "Score", "Maximum", "Final", "Recorded"], rows: rows.map((r) => [r.student.admissionNumber, r.resultSheet.term.name, r.subject.name, r.assessmentComponent.name, r.score, r.maxScore, yes(!r.isDraft), at(r.recordedAt)]) };
    },
  },
  {
    name: "Report cards",
    count: async (schoolId) => (await prisma.reportCard.count({ where: { schoolId } })) + (await prisma.reportCardRevision.count({ where: { schoolId } })),
    rows: async (schoolId) => {
      const [cards, revisions, children, terms, rooms] = await Promise.all([prisma.reportCard.findMany({ where: { schoolId } }), prisma.reportCardRevision.findMany({ where: { schoolId }, orderBy: [{ studentId: "asc" }, { revision: "asc" }] }), childrenOf(schoolId), termsOf(schoolId), roomsOf(schoolId)]);
      return {
        head: ["Entry", "Admission number", "Student", "Term", "Arm", "Reference", "Revision", "State or reason", "Date"],
        rows: [
          ...cards.map((r): Cell[] => ["Card as it stands", children.get(r.studentId)?.adm ?? "", children.get(r.studentId)?.name ?? "", terms.get(r.termId) ?? "", rooms.get(r.classId) ?? "", r.reference, r.revision, r.withheldAt ? "Withheld" : words(r.status), at(r.publishedAt)]),
          ...revisions.map((r): Cell[] => [r.kind === "ISSUE" ? "Issued" : words(r.kind), children.get(r.studentId)?.adm ?? "", children.get(r.studentId)?.name ?? "", terms.get(r.termId) ?? "", "", "", r.revision, r.reason, at(r.createdAt)]),
        ],
      };
    },
  },
  {
    name: "Attendance",
    // The school's own raw record: every mark it holds, including those on days later declared closed.
    count: (schoolId) => keepingClosedDays(() => prisma.studentAttendance.count({ where: { schoolId } })),
    rows: async (schoolId) => {
      const [rows, rooms] = await Promise.all([keepingClosedDays(() => prisma.studentAttendance.findMany({ where: { schoolId }, include: { student: { select: { admissionNumber: true } } }, orderBy: { date: "asc" } })), roomsOf(schoolId)]);
      return { head: ["Admission number", "Date", "Arm", "Mark", "Reason"], rows: rows.map((r) => [r.student.admissionNumber, day(r.date), rooms.get(r.classId) ?? "", words(r.status), r.reason]) };
    },
  },
  {
    name: "Admissions",
    count: (schoolId) => prisma.admissionApplication.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const rows = await prisma.admissionApplication.findMany({ where: { schoolId }, include: { desiredClass: true, registeredStudent: { select: { admissionNumber: true } } }, orderBy: { submittedAt: "asc" } });
      return { head: ["Application number", "First name", "Middle name", "Last name", "Gender", "Date of birth", "Class applied for", "Guardian", "Guardian phone", "Guardian email", "Address", "Previous school", "Medical notes", "State", "Submitted", "Decided", "Enrolled", "Admission number", "Notes"], rows: rows.map((r) => [r.applicationNo, r.firstName, r.middleName, r.lastName, words(r.gender), day(r.dateOfBirth), arm(r.desiredClass), r.guardianName, r.guardianPhone, r.guardianEmail, r.address, r.previousSchool, r.medicalNotes, words(r.status), at(r.submittedAt), at(r.decidedAt), at(r.enrolledAt), r.registeredStudent?.admissionNumber ?? "", r.notes]) };
    },
  },
  {
    name: "Fee structures",
    count: async (schoolId) => (await feeStructures(schoolId)).reduce((sum, row) => sum + Math.max(1, row.items.length), 0),
    rows: async (schoolId) => {
      const [structures, terms] = await Promise.all([feeStructures(schoolId), termsOf(schoolId)]);
      return {
        head: ["Structure", "Reference", "Term", "Applies to", "State", "Line", "Kind", "Amount", "Optional", "Due"],
        rows: structures.flatMap((r) => {
          const applies = r.allClasses ? "All classes" : r.levels.map((level) => level.classLevel.name).join("; ") || arm(r.classRoom);
          const start: Cell[] = [r.name, r.ref, r.termId ? terms.get(r.termId) ?? "" : "", applies, words(r.listState)];
          return r.items.length ? r.items.map((item): Cell[] => [...start, item.label, words(item.componentType), money(item.amount), yes(item.isOptional), day(item.dueDate ?? r.dueDate)]) : [[...start, "", "", "", "", day(r.dueDate)] as Cell[]];
        }),
      };
    },
  },
  {
    name: "Invoices and balances",
    count: (schoolId) => prisma.invoice.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const [rows, terms] = await Promise.all([prisma.invoice.findMany({ where: { schoolId }, include: { student: { select: { admissionNumber: true, firstName: true, lastName: true } } }, orderBy: { issuedOn: "asc" } }), termsOf(schoolId)]);
      return { head: ["Invoice", "Admission number", "Student", "Term", "Issued", "Due", "Subtotal", "Discount", "Fine", "Total", "Balance", "State"], rows: rows.map((r) => [r.invoiceNumber, r.student.admissionNumber, full(r.student), r.termId ? terms.get(r.termId) ?? "" : "", day(r.issuedOn), day(r.dueOn), money(r.subtotal), money(r.discount), money(r.fine), money(r.total), money(r.balance), words(r.status)]) };
    },
  },
  {
    name: "Invoice lines and adjustments",
    count: async (schoolId) => (await prisma.invoiceItem.count({ where: { invoice: { schoolId } } })) + (await prisma.invoiceAdjustment.count({ where: { schoolId } })),
    rows: async (schoolId) => {
      const [items, adjustments] = await Promise.all([prisma.invoiceItem.findMany({ where: { invoice: { schoolId } }, include: { invoice: { select: { invoiceNumber: true } } } }), prisma.invoiceAdjustment.findMany({ where: { schoolId }, include: { invoice: { select: { invoiceNumber: true } } } })]);
      return { head: ["Invoice", "Entry", "Description or reason", "Quantity", "Amount", "Waived", "Date"], rows: [...items.map((r): Cell[] => [r.invoice.invoiceNumber, "Line", r.description, r.quantity, money(r.amount), r.isWaived ? r.waiverReason ?? "Yes" : "No", day(r.createdAt)]), ...adjustments.map((r): Cell[] => [r.invoice.invoiceNumber, words(r.type), r.reason, 1, money(r.amount), "", day(r.createdAt)])] };
    },
  },
  {
    name: "Payments",
    count: (schoolId) => prisma.payment.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const rows = await prisma.payment.findMany({ where: { schoolId }, include: { student: { select: { admissionNumber: true } }, invoice: { select: { invoiceNumber: true } } }, orderBy: { paidAt: "asc" } });
      return { head: ["Admission number", "Invoice", "Reference", "Amount", "Method", "Status", "Paid", "Receipt", "Reversed", "Reversal reason"], rows: rows.map((r) => [r.student?.admissionNumber ?? "Applicant", r.invoice?.invoiceNumber ?? "", r.reference, money(r.amount), words(r.method), words(r.status), at(r.paidAt), r.receiptNumber, yes(r.isReversed), r.reversalReason]) };
    },
  },
  {
    name: "Medical records",
    count: (schoolId) => prisma.medicalRecord.count({ where: { student: { schoolId } } }),
    rows: async (schoolId) => {
      const rows = await prisma.medicalRecord.findMany({ where: { student: { schoolId } }, include: { student: { select: { admissionNumber: true, firstName: true, lastName: true } } } });
      return { head: ["Admission number", "Student", "Blood group", "Genotype", "Allergies", "Conditions", "Notes"], rows: rows.map((r) => [r.student.admissionNumber, full(r.student), r.bloodGroup, r.genotype, r.allergies, r.conditions, r.notes]) };
    },
  },
  {
    name: "Health visits",
    count: (schoolId) => prisma.healthVisit.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const [rows, people] = await Promise.all([prisma.healthVisit.findMany({ where: { schoolId }, include: { student: { select: { admissionNumber: true, firstName: true, lastName: true } } }, orderBy: { visitedAt: "asc" } }), peopleOf(schoolId)]);
      return { head: ["Admission number", "Student", "Visited", "Complaint", "Treatment", "Medication", "Referral", "Seen by", "Parent told"], rows: rows.map((r) => [r.student.admissionNumber, full(r.student), at(r.visitedAt), r.complaint, r.treatment, r.medication, r.referral, r.nurseId ? people.get(r.nurseId) ?? "" : "", at(r.parentNotifiedAt)]) };
    },
  },
  {
    name: "Safeguarding",
    count: (schoolId) => prisma.safeguardingConcern.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const [rows, children, people] = await Promise.all([prisma.safeguardingConcern.findMany({ where: { schoolId }, orderBy: { createdAt: "asc" } }), childrenOf(schoolId), peopleOf(schoolId)]);
      return { head: ["Raised", "Admission number", "Student", "Raised by", "Concern", "Urgent", "State", "Lead", "Decision", "Decided"], rows: rows.map((r) => [at(r.createdAt), children.get(r.studentId)?.adm ?? "", children.get(r.studentId)?.name ?? "", people.get(r.raisedById) ?? "", r.summary, yes(r.urgent), words(r.status), r.leadId ? people.get(r.leadId) ?? "" : "", r.decisionNote, at(r.decidedAt)]) };
    },
  },
  {
    name: "Behaviour and discipline",
    count: async (schoolId) => (await prisma.behaviorLog.count({ where: { student: { schoolId } } })) + (await prisma.disciplineRecord.count({ where: { schoolId } })),
    rows: async (schoolId) => {
      const [logs, cases, children] = await Promise.all([prisma.behaviorLog.findMany({ where: { student: { schoolId } } }), prisma.disciplineRecord.findMany({ where: { schoolId } }), childrenOf(schoolId)]);
      return { head: ["Entry", "Admission number", "Student", "Date", "Category", "Severity", "What happened", "Action or sanction", "Outcome"], rows: [...logs.map((r): Cell[] => ["Behaviour note", children.get(r.studentId)?.adm ?? "", children.get(r.studentId)?.name ?? "", at(r.loggedAt), r.category, words(r.severity), r.description, r.actionTaken, r.outcome]), ...cases.map((r): Cell[] => ["Discipline record", children.get(r.studentId)?.adm ?? "", children.get(r.studentId)?.name ?? "", at(r.occurredAt), words(r.category), words(r.severity), r.description, r.sanction, r.outcome])] };
    },
  },
  {
    name: "Documents on file",
    count: async (schoolId) => (await prisma.studentDocument.count({ where: { student: { schoolId } } })) + (await prisma.profileDocument.count({ where: { schoolId, deletedAt: null } })) + (await prisma.admissionDocument.count({ where: { application: { schoolId } } })),
    rows: async (schoolId) => {
      const [students, staff, applicants] = await Promise.all([
        prisma.studentDocument.findMany({ where: { student: { schoolId } }, include: { student: { select: { admissionNumber: true, firstName: true, lastName: true } } } }),
        prisma.profileDocument.findMany({ where: { schoolId, deletedAt: null }, include: { user: { select: { firstName: true, lastName: true } } } }),
        prisma.admissionDocument.findMany({ where: { application: { schoolId } }, include: { application: { select: { applicationNo: true, firstName: true, lastName: true } } } }),
      ]);
      return { head: ["Belongs to", "Number", "Name", "Document", "File name", "File", "Filed"], rows: [...students.map((r): Cell[] => ["Student", r.student.admissionNumber, full(r.student), r.label, r.fileName, fileAt(r.fileUrl), at(r.createdAt)]), ...staff.map((r): Cell[] => ["Staff", "", full(r.user), `${r.type} · ${r.title}`, r.fileName, fileAt(r.fileUrl), at(r.createdAt)]), ...applicants.map((r): Cell[] => ["Applicant", r.application.applicationNo, full(r.application), r.label, "", fileAt(r.fileUrl), at(r.uploadedAt)])] };
    },
  },
  {
    name: "Lesson notes",
    count: (schoolId) => prisma.lessonPlan.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const rows = await prisma.lessonPlan.findMany({ where: { schoolId }, include: { classRoom: true, subject: { select: { name: true } }, teacher: { select: { firstName: true, lastName: true } }, term: { select: { name: true } } }, orderBy: { createdAt: "asc" } });
      return { head: ["Term", "Week", "Arm", "Subject", "Teacher", "Topic", "Objectives", "Resources", "Note", "State", "Submitted", "Approved", "Review"], rows: rows.map((r) => [r.term?.name ?? "", r.weekNumber, arm(r.classRoom), r.subject.name, full(r.teacher), r.topic, r.objectives, r.resources, plain(r.sections), words(r.status), at(r.submittedAt), at(r.approvedAt), r.reviewNote]) };
    },
  },
  {
    name: "Assignments",
    count: async (schoolId) => (await prisma.assignment.count({ where: { schoolId } })) + (await prisma.assignmentSubmission.count({ where: { schoolId } })),
    rows: async (schoolId) => {
      const [set, handed, children] = await Promise.all([prisma.assignment.findMany({ where: { schoolId }, include: { classRoom: true, subject: { select: { name: true } }, teacher: { select: { firstName: true, lastName: true } } } }), prisma.assignmentSubmission.findMany({ where: { schoolId }, include: { assignment: { select: { title: true } } } }), childrenOf(schoolId)]);
      return { head: ["Entry", "Title", "Arm", "Subject", "Teacher or student", "Due or submitted", "Score", "Out of", "Notes"], rows: [...set.map((r): Cell[] => ["Set", r.title, arm(r.classRoom), r.subject.name, full(r.teacher), at(r.dueAt), "", r.maxScore, r.description]), ...handed.map((r): Cell[] => ["Handed in", r.assignment.title, "", "", `${children.get(r.studentId)?.adm ?? ""} ${children.get(r.studentId)?.name ?? ""}`.trim(), at(r.submittedAt), r.score, "", r.feedback ?? r.comment])] };
    },
  },
  {
    name: "Payroll and payslips",
    count: (schoolId) => prisma.payrollItem.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const rows = await prisma.payrollItem.findMany({ where: { schoolId }, include: { payrollRun: { select: { month: true, year: true, status: true } }, staff: { select: { employeeNo: true, user: { select: { firstName: true, lastName: true } } } } }, orderBy: { createdAt: "asc" } });
      return { head: ["Month", "Staff number", "Name", "Basic salary", "Allowances", "Deductions", "Net pay", "Band", "Step", "Method", "Reference", "Run state", "Payslip sent", "Paid"], rows: rows.map((r) => [`${r.payrollRun.year}-${String(r.payrollRun.month).padStart(2, "0")}`, r.staff.employeeNo, full(r.staff.user), money(r.basicSalary), plain(r.allowances), plain(r.deductions), money(r.netSalary), r.bandCode, r.step, r.method, r.reference, words(r.payrollRun.status), yes(r.payslipSent), at(r.paidAt)]) };
    },
  },
  {
    name: "Leave",
    count: (schoolId) => prisma.leaveRequest.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const [rows, people] = await Promise.all([prisma.leaveRequest.findMany({ where: { schoolId }, include: { staff: { select: { employeeNo: true, user: { select: { firstName: true, lastName: true } } } } }, orderBy: { startDate: "asc" } }), peopleOf(schoolId)]);
      return { head: ["Staff number", "Name", "Type", "From", "To", "Days", "Reason", "Cover", "State", "Decided by", "Decision note"], rows: rows.map((r) => [r.staff.employeeNo, full(r.staff.user), r.type, day(r.startDate), day(r.endDate), r.days, r.reason, r.cover ? people.get(r.cover) ?? r.cover : "", words(r.status), r.decidedById ? people.get(r.decidedById) ?? "" : "", r.decisionNote]) };
    },
  },
  {
    name: "Appraisals",
    count: async (schoolId) => (await prisma.staffAppraisal.findMany({ where: { schoolId }, select: { _count: { select: { ratings: true } } } })).reduce((sum, row) => sum + Math.max(1, row._count.ratings), 0),
    rows: async (schoolId) => {
      const rows = await prisma.staffAppraisal.findMany({ where: { schoolId }, include: { ratings: true, staff: { select: { employeeNo: true, user: { select: { firstName: true, lastName: true } } } }, reviewer: { select: { firstName: true, lastName: true } }, term: { select: { name: true } } } });
      return {
        head: ["Staff number", "Name", "Cycle", "Term", "Reviewer", "State", "Overall", "Criterion", "Rating", "Own rating", "Product figure", "Weight", "Comment", "Review", "Staff comment"],
        rows: rows.flatMap((r) => {
          const start: Cell[] = [r.staff.employeeNo, full(r.staff.user), r.cycle, r.term?.name ?? "", full(r.reviewer), words(r.status), r.overallScore];
          const review = [r.strengths, r.improvements, r.reviewerComment].filter(Boolean).join(" · ");
          const lines = r.ratings.length ? r.ratings : [null];
          return lines.map((rating): Cell[] => [...start, rating?.criterion ?? "", rating?.score ?? "", rating?.selfScore ?? "", rating?.autoScore ?? "", rating?.weight ?? "", rating?.comment ?? "", review, r.staffComment]);
        }),
      };
    },
  },
  {
    name: "Training",
    count: async (schoolId) => (await prisma.trainingCertificate.count({ where: { schoolId } })) + (await prisma.trainingParticipant.count({ where: { schoolId } })),
    rows: async (schoolId) => {
      const [certificates, sessions, people] = await Promise.all([prisma.trainingCertificate.findMany({ where: { schoolId } }), prisma.trainingParticipant.findMany({ where: { schoolId }, include: { trainingProgram: { select: { title: true, startsAt: true } } } }), peopleOf(schoolId)]);
      return { head: ["Entry", "Name", "Training", "Date", "Expires", "Hours", "State"], rows: [...certificates.map((r): Cell[] => ["Certificate", people.get(r.userId) ?? "", r.name, day(r.issuedAt), day(r.expiresAt), r.hours, words(r.state)]), ...sessions.map((r): Cell[] => ["Session", people.get(r.userId) ?? "", r.trainingProgram.title, day(r.trainingProgram.startsAt), "", r.cpdPoints, words(r.status)])] };
    },
  },
  {
    name: "Calendar",
    count: async (schoolId) => (await prisma.term.count({ where: { schoolId } })) + (await prisma.calendarEvent.count({ where: { schoolId } })),
    rows: async (schoolId) => {
      const [terms, events] = await Promise.all([prisma.term.findMany({ where: { schoolId }, include: { academicSession: { select: { name: true } } }, orderBy: { startDate: "asc" } }), prisma.calendarEvent.findMany({ where: { schoolId }, orderBy: { startsAt: "asc" } })]);
      return { head: ["Entry", "Title", "Starts", "Ends", "Audience", "School closed", "Place", "Details"], rows: [...terms.map((r): Cell[] => ["Term", `${r.name} ${r.academicSession?.name ?? ""}`.trim(), day(r.startDate), day(r.endDate), "", "", "", r.breakStart ? `Mid-term break ${day(r.breakStart)} to ${day(r.breakEnd)}` : ""]), ...events.map((r): Cell[] => [words(r.type), r.title, r.allDay ? day(r.startsAt) : at(r.startsAt), r.allDay ? day(r.endsAt) : at(r.endsAt), r.audience, yes(r.schoolClosed), r.location, r.description])] };
    },
  },
  {
    name: "Policies and settings",
    count: (schoolId) => prisma.configurationItem.count({ where: { schoolId, deletedAt: null } }),
    rows: async (schoolId) => {
      const rows = await prisma.configurationItem.findMany({ where: { schoolId, deletedAt: null }, orderBy: [{ resource: "asc" }, { name: "asc" }] });
      return { head: ["Area", "Name", "Code", "State", "Settings", "Changed"], rows: rows.map((r) => [r.resource, r.name, r.code, words(r.status), SECRET.test(`${r.resource} ${r.code ?? ""} ${r.name}`) || /feed/i.test(r.resource) ? "(not exported)" : plain(r.data), at(r.updatedAt)]) };
    },
  },
  {
    name: "Family requests",
    count: (schoolId) => prisma.guardianSubmission.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const rows = await prisma.guardianSubmission.findMany({ where: { schoolId }, include: { guardian: { select: { firstName: true, lastName: true } }, student: { select: { admissionNumber: true } } }, orderBy: { createdAt: "asc" } });
      return { head: ["Sent", "Guardian", "Admission number", "Kind", "What was asked", "State", "Handled by", "Outcome", "Closed"], rows: rows.map((r) => [at(r.createdAt), full(r.guardian), r.student?.admissionNumber ?? "", r.type, r.detail, words(r.state), r.ownerName, r.outcome, at(r.resolvedAt)]) };
    },
  },
  {
    name: "Messages",
    count: (schoolId) => prisma.notificationLog.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const [rows, people] = await Promise.all([prisma.notificationLog.findMany({ where: { schoolId }, orderBy: { sentAt: "asc" } }), peopleOf(schoolId)]);
      return { head: ["Sent", "To", "Channel", "Title", "Message", "Status"], rows: rows.map((r) => [at(r.sentAt), r.userId ? people.get(r.userId) ?? "" : "", words(r.channel), r.title, r.body, words(r.status)]) };
    },
  },
  {
    name: "Consents",
    count: (schoolId) => prisma.familyConsent.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const [rows, children] = await Promise.all([prisma.familyConsent.findMany({ where: { schoolId }, include: { guardian: { select: { firstName: true, lastName: true, phone: true } } } }), childrenOf(schoolId)]);
      return { head: ["Guardian", "Phone", "Child", "Consent", "Status", "Means", "Wording", "Recorded"], rows: rows.map((r) => [full(r.guardian), r.guardian.phone, r.studentId ? `${children.get(r.studentId)?.name ?? ""} (${children.get(r.studentId)?.adm ?? ""})` : "The guardian", r.typeCode, words(r.status), words(r.means), r.noticeVersion, at(r.recordedAt)]) };
    },
  },
  {
    name: "Audit log",
    count: (schoolId) => prisma.auditLog.count({ where: { schoolId } }),
    rows: async (schoolId) => {
      const [rows, people] = await Promise.all([prisma.auditLog.findMany({ where: { schoolId }, orderBy: { createdAt: "asc" } }), peopleOf(schoolId)]);
      return { head: ["When", "Who", "Action", "Record type", "Record", "What"], rows: rows.map((r) => [at(r.createdAt), r.actorId ? people.get(r.actorId) ?? r.actorId : "The system", words(r.action), r.entityType, r.entityId, String((r.metadata as { summary?: string } | null)?.summary ?? "")]) };
    },
  },
];

export const DATASET_NAMES = EXPORTS.map((dataset) => dataset.name);
export const datasetOf = (name: string) => EXPORTS.find((dataset) => dataset.name === name);
