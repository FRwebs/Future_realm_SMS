import { guardianOnPhone } from "../../common/guardian-phone";
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { assertStudentArmReadable, teachingScope } from "../../common/teaching-scope";
import { AuditAction, Prisma } from "@prisma/client";
import { z } from "zod";
import { checkContacts, emailText, phoneText } from "../../common/contact-check";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { randomInt } from "node:crypto";
import { hashPassword } from "../../../../src/lib/auth/password";
import { prisma } from "../../../../src/lib/db/prisma";
import { PAYMENT_MODE } from "../fee-management/fees.shared";
import { attendanceRate, countedDays, daysHere, emptyAttendanceTally, tallyCounts, type AttendanceTally } from "../../../../src/lib/domain/attendance-rate";
import { lagosClock, loadPolicy } from "../attendance-management/attendance.shared";
import { NEEDS_PHOTO } from "../../common/collectors";
import { studentAccountBlock } from "../../common/student-account";
import { admissionCredit } from "../../common/admission-money";
import { childFigures } from "../score-results/child-results";
import { round2 } from "../score-results/scores.shared";
import { loadConsentTypes } from "./consent.shared";
import { SupportPlansService } from "./support-plans.service";
import {
  STANDING,
  ageOf,
  armName,
  currentTerm,
  daysSince,
  feeStateOf,
  fullName,
  LEADERS,
  WELFARE,
  genderLabel,
  gradeBands,
  gradeOf,
  initials,
  normalPhone,
  num,
  portalOf,
  relevantInvoice,
  stateOf,
  validMobile
} from "./records.shared";
import { formatDay } from "../../common/date-format";
import { flag } from "../../../../src/lib/domain/flag";

/**
 * One child, in full: who they are, how they are scoring, what has reached their family, what
 * they owe and what has been recorded about their wellbeing. Everything is read once here, so the
 * arm list, the registry, this page and a printed card can never disagree.
 */

export const REQUIRED_DOCUMENTS = ["Birth certificate", "Previous school report", "Immunisation record", "Photograph", "Transfer certificate"];
import { sentToFamily } from "../../common/family-sent";

const noteSchema = z.object({
  kind: z.string().default("Guidance"),
  date: z.string().optional(),
  entry: z.string().trim().min(8, "Say what happened, in plain language — the next person to open this record reads exactly this."),
  action: z.string().optional(),
  outcome: z.string().default("Closed"),
  visible: z.string().default("Form master, counsellor and leadership"),
  tell: flag().default(false)
});

const collectorSchema = z.object({
  name: z.string().trim().min(3, "Give the collector's full name."),
  relation: z.string().min(1),
  phone: phoneText().min(1, "Give a mobile number."),
  photo: z.string().trim().min(3, "A collector with no photograph on file cannot collect."),
  applies: z.string().default("This child only"),
  until: z.string().optional(),
  notify: flag().default(true)
});

const documentSchema = z.object({
  type: z.string().min(1, "Choose what it is."),
  file: z.string().trim().min(3, "Give the file name."),
  date: z.string().optional(),
  verifiedBy: z.string().default("Not verified yet"),
  note: z.string().optional()
});

const mapSchema = z.object({
  guardian: z.union([z.string(), z.array(z.string())]).optional(),
  name: z.string().optional(),
  relation: z.string().default("Mother"),
  order: z.string().default("Primary contact"),
  phone: phoneText().optional(),
  email: emailText().optional(),
  address: z.string().optional(),
  occupation: z.string().optional(),
  language: z.string().optional(),
  see: z.array(z.string()).default(["Results and report cards", "Attendance", "Fee amounts", "Announcements"]),
  collect: flag().default(true),
  invite: flag().default(true)
});

function isoDate(date: Date | null | undefined) {
  return date ? date.toISOString() : null;
}

@Injectable()
export class RecordService {
  constructor(private readonly plans: SupportPlansService) {}

  private async audit(session: SessionPayload, action: AuditAction, entityType: string, entityId: string, metadata?: Prisma.InputJsonValue) {
    await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action, entityType, entityId, metadata } });
  }

  private async studentOrThrow(schoolId: string, id: string) {
    const student = await prisma.student.findFirst({ where: { id, schoolId }, select: { id: true, firstName: true, lastName: true, admissionNumber: true, currentClassId: true } });
    if (!student) throw new NotFoundException("That student is not on this school's roll.");
    return student;
  }

  /**
   * One child, in full — and, for a teaching person, only what a teacher holds: the class they answer for or the children they teach,
   * with wellbeing reduced to a flag, family to a number to call, and a fee to paid or unpaid. Never an amount, never a file.
   */
  async dossier(session: SessionPayload, id: string) {
    const full = await this.dossierFull(session, id);
    if (!(await teachingScope(session))) return { ...full, support: await this.plans.forStudent(session, id, "manager") };
    await assertStudentArmReadable(session, full.arm?.id);
    return {
      ...full,
      // A teacher reads what they must do for the child — never why.
      support: await this.plans.forStudent(session, id, "teacher"),
      // A teacher is told whether the child has a sign-in and whether it works — never the address, the history or the controls.
      account: { hasLogin: full.account.hasLogin, active: full.account.active, email: null, lastSignIn: null, passwordChangedAt: null, mustChangePassword: false, twoStep: false, blockedBy: full.account.blockedBy, limited: true },
      address: null, previousSchool: null,
      wellbeing: { log: [], counselling: 0, visits: 0, health: full.wellbeing.health && (full.wellbeing.health.conditions || full.wellbeing.health.allergies) ? { conditions: null, allergies: null, bloodGroup: null, genotype: null, notes: null, alert: true } : null },
      fees: { billed: 0, paid: 0, owing: 0, credit: 0, state: full.fees.state, days: 0, structures: [], items: [], invoices: [], receipts: [], familyId: "" },
      records: { ...full.records, audit: [], documents: [], missing: [], changes: [] },
      family: { ...full.family, consent: [], sent: full.family.sent.filter((entry) => !entry.office) }
    };
  }

  private async dossierFull(session: SessionPayload, id: string) {
    const schoolId = session.schoolId;
    const [student, term, bands] = await Promise.all([
      prisma.student.findFirst({
        where: { id, schoolId },
        include: {
          currentClass: { include: { classLevel: true, classTeacher: { select: { id: true, firstName: true, lastName: true, role: true, phone: true, email: true, createdAt: true, lastLoginAt: true } } } },
          user: { select: { lastLoginAt: true, isActive: true, email: true, passwordChangedAt: true, passwordResetRequired: true, mfaEnabled: true } },
          guardians: { include: { guardian: { include: { user: { select: { lastLoginAt: true } } } } } },
          medicalRecord: true,
          documents: { orderBy: { createdAt: "desc" } },
          // Only people who may still collect: a one-day person drops off after the day, and one a parent removed has ended.
          collectors: { where: { OR: [{ until: null }, { until: { gte: new Date() } }] }, orderBy: { createdAt: "desc" } },
          hostelAllocation: { where: { OR: [{ endDate: null }, { endDate: { gt: new Date() } }] }, include: { room: { include: { building: { select: { name: true } } } } }, take: 1 },
          changeRequests: { orderBy: { createdAt: "desc" }, take: 20 }
        }
      }),
      currentTerm(schoolId),
      gradeBands(schoolId)
    ]);
    if (!student) throw new NotFoundException("That student is not on this school's roll.");
    const classId = student.currentClassId;

    const [attendanceRows, sheets, cards, behaviour, counselling, visits, invoices, payments, subjectLinks, combination, classmates, audits, guardianContacts, feeContacts, consents, siblings] = await Promise.all([
      prisma.studentAttendance.findMany({ where: { schoolId, studentId: id, subjectId: null }, include: { term: { include: { academicSession: { select: { name: true } } } } }, orderBy: { date: "desc" } }),
      prisma.resultSheet.findMany({ where: { schoolId, studentId: id }, include: { term: { include: { academicSession: { select: { name: true } } } }, scoreEntries: { include: { subject: { include: { subjectCategory: { select: { name: true } }, department: { select: { name: true } } } }, assessmentComponent: { select: { name: true, code: true, order: true, maxScore: true } } } } }, orderBy: { term: { startDate: "asc" } } }),
      prisma.reportCard.findMany({ where: { schoolId, studentId: id }, include: { term: { include: { academicSession: { select: { name: true } } } } }, orderBy: { term: { startDate: "desc" } } }),
      prisma.behaviorLog.findMany({ where: { studentId: id }, orderBy: { loggedAt: "desc" }, take: 30 }),
      prisma.counselingRecord.count({ where: { schoolId, studentId: id, deletedAt: null } }),
      prisma.healthVisit.count({ where: { schoolId, studentId: id, deletedAt: null } }),
      prisma.invoice.findMany({ where: { schoolId, studentId: id, status: { not: "VOID" } }, include: { items: true, feeStructure: { select: { name: true, ref: true, kind: true } }, term: { include: { academicSession: { select: { name: true } } } } }, orderBy: { issuedOn: "desc" } }),
      prisma.payment.findMany({ where: { schoolId, studentId: id, status: "SUCCESS", isReversed: false }, include: { recordedBy: { select: { firstName: true, lastName: true } }, invoice: { select: { invoiceNumber: true, term: { include: { academicSession: { select: { name: true } } } } } } }, orderBy: { paidAt: "desc" } }),
      classId ? prisma.classSubject.findMany({ where: { schoolId, classId, isActive: true }, include: { subject: { include: { subjectCategory: { select: { name: true } }, department: { select: { name: true } } } } } }) : Promise.resolve([]),
      prisma.subjectCombination.findFirst({ where: { schoolId, studentId: id }, orderBy: { id: "desc" } }),
      classId ? prisma.student.count({ where: { schoolId, currentClassId: classId, status: "ACTIVE" } }) : Promise.resolve(0),
      prisma.auditLog.findMany({ where: { schoolId, entityType: "Student", entityId: id }, include: { actor: { select: { firstName: true, lastName: true } } }, orderBy: { createdAt: "desc" }, take: 12 }),
      prisma.guardianContact.findMany({ where: { schoolId, guardianId: { in: (await prisma.studentGuardian.findMany({ where: { studentId: id }, select: { guardianId: true } })).map((row) => row.guardianId) } }, orderBy: { createdAt: "desc" }, take: 10 }),
      prisma.feeContact.findMany({ where: { schoolId, studentId: id }, orderBy: { createdAt: "desc" }, take: 10 }),
      prisma.familyConsent.findMany({ where: { schoolId, guardianId: { in: (await prisma.studentGuardian.findMany({ where: { studentId: id }, select: { guardianId: true } })).map((row) => row.guardianId) } } }),
      prisma.studentGuardian.count({ where: { guardianId: { in: (await prisma.studentGuardian.findMany({ where: { studentId: id }, select: { guardianId: true } })).map((row) => row.guardianId) }, studentId: { not: id } } })
    ]);

    /* attendance, by session and term */
    const sessions = new Map<string, { session: string; start: number; terms: Map<string, { term: string; start: number; present: number; absent: number; late: number; excused: number; current: boolean }> }>();
    const entries: Array<{ date: string; mark: string; reason: string | null; accepted: string; source: string }> = [];
    for (const row of attendanceRows) {
      const sessionName = row.term.academicSession?.name ?? "";
      const session0 = sessions.get(sessionName) ?? { session: sessionName, start: row.term.startDate.getTime(), terms: new Map() };
      const entry = session0.terms.get(row.term.id) ?? { term: row.term.name, start: row.term.startDate.getTime(), present: 0, absent: 0, late: 0, excused: 0, current: term?.id === row.term.id };
      // The raw marks; what they add up to is worked out once, below, by the one attendance rule.
      if (row.status === "PRESENT") entry.present += 1;
      else if (row.status === "LATE") entry.late += 1;
      else if (row.status === "ABSENT") entry.absent += 1;
      else if (row.status === "EXCUSED") entry.excused += 1;
      session0.terms.set(row.term.id, entry);
      session0.start = Math.min(session0.start, row.term.startDate.getTime());
      sessions.set(sessionName, session0);
      if (term?.id === row.term.id && row.status !== "PRESENT" && entries.length < 40) {
        entries.push({ date: row.date.toISOString(), mark: row.status === "ABSENT" ? "Absent" : row.status === "LATE" ? "Late" : "Excused", reason: row.reason, accepted: row.status === "EXCUSED" ? "Accepted" : "—", source: row.reason ? "Form master" : "—" });
      }
    }
    // One rule: an excused day is not counted, a late day counts as present under the school's own policy, and with nothing to count there is no percentage.
    const attendanceRule = await loadPolicy(schoolId);
    const shape = (tally: AttendanceTally) => ({ days: countedDays(tally, attendanceRule), present: daysHere(tally, attendanceRule), absent: tally.absent, late: tally.late, excused: tally.excused, pct: attendanceRate(tally, attendanceRule) });
    const sessionList = Array.from(sessions.values())
      .sort((a, b) => b.start - a.start)
      .map((entry) => {
        const termsList = Array.from(entry.terms.values()).sort((a, b) => a.start - b.start);
        const total = termsList.reduce((sum, item) => ({ present: sum.present + item.present, late: sum.late + item.late, absent: sum.absent + item.absent, excused: sum.excused + item.excused }), emptyAttendanceTally());
        return { session: entry.session, terms: termsList.map((item) => ({ term: item.term, ...shape(item), state: item.current ? "In progress" : "Complete" })), ...shape(total), marked: termsList.length };
      });
    const nowTerm = term ? Array.from(sessions.values()).flatMap((entry) => Array.from(entry.terms.entries())).find(([termId]) => termId === term.id)?.[1] : undefined;
    const attendance = {
      ...(nowTerm ? shape(nowTerm) : { days: 0, present: 0, absent: 0, late: 0, excused: 0, pct: null }),
      sessions: sessionList,
      entries
    };

    /* this term, subject by subject, ranked against the class — worked out by the one engine, from approved sheets only */
    const sheet = term ? sheets.find((row) => row.termId === term.id) ?? null : null;
    const figures = classId && term ? await childFigures(schoolId, { id: term.id, name: term.name }, classId, id) : null;
    const figureOf = new Map((figures?.subjects ?? []).map((entry) => [entry.subjectId, entry]));
    const teachers = await prisma.user.findMany({ where: { id: { in: subjectLinks.map((link) => link.teacherId).filter((value): value is string => Boolean(value)) } }, select: { id: true, firstName: true, lastName: true } });
    const teacherName = new Map(teachers.map((user) => [user.id, fullName(user)]));
    const subjects = subjectLinks
      .map((link) => {
        const found = figureOf.get(link.subjectId);
        const total = found?.total ?? null;
        return {
          id: link.subjectId,
          name: link.subject.name,
          category: link.subject.subjectCategory?.name ?? (link.subject.isCore ? "Core" : "Elective"),
          teacher: link.teacherId ? teacherName.get(link.teacherId) ?? null : null,
          dept: link.subject.department?.name ?? "—",
          total,
          grade: gradeOf(bands, total),
          pos: found?.pos ?? null,
          outOf: found?.outOf ?? 0,
          classAvg: found?.classAvg === null || found?.classAvg === undefined ? null : Math.round(found.classAvg * 10) / 10,
          standing: total === null ? "Waiting on the sheet" : found?.classAvg === null || found?.classAvg === undefined ? "Around the class" : STANDING(total, found.classAvg),
          state: !found || found.state === "Not started" || found.state === "Unassigned" ? "Not started" : found.approved ? (sheet?.status === "PUBLISHED" ? "Published" : "Approved") : found.state === "Returned" ? "Returned" : found.state === "Submitted" ? "Submitted" : "In progress",
          components: (found?.components ?? []).filter((component) => component.score !== null || component.absent).map((component) => ({ name: component.name, score: component.score, max: component.max, absent: component.absent }))
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    const scoredSubjects = subjects.filter((row) => row.total !== null);
    const passMark = 40;
    const strongest = scoredSubjects.slice().sort((a, b) => (b.total ?? 0) - (a.total ?? 0))[0] ?? null;
    const weakest = scoredSubjects.slice().sort((a, b) => (a.total ?? 0) - (b.total ?? 0))[0] ?? null;
    const registered = Array.isArray(combination?.subjectIds) ? (combination?.subjectIds as unknown[]).length : subjects.length;

    // Results brought in from before the platform, by term. Kept on the record; they feed no average, position or card.
    const brought = await prisma.seniorSecondaryResultArchive.findMany({ where: { schoolId, studentId: id }, include: { term: { select: { startDate: true, name: true } } }, orderBy: [{ term: { startDate: "desc" } }, { subject: "asc" }] });
    const broughtTerms = new Map<string, { termId: string; term: string; session: string; className: string; subjects: Array<{ subject: string; total: number; grade: string }> }>();
    for (const row of brought) {
      const key = `${row.termId}|${row.className}`;
      const entry = broughtTerms.get(key) ?? { termId: row.termId, term: row.term.name, session: row.sessionLabel, className: row.className, subjects: [] };
      entry.subjects.push({ subject: row.subject ?? "—", total: row.total, grade: row.grade });
      broughtTerms.set(key, entry);
    }
    const pastResults = [...broughtTerms.values()].map((entry) => ({ ...entry, average: round2(entry.subjects.reduce((sum, row) => sum + row.total, 0) / entry.subjects.length) }));

    const history = sheets
      .slice()
      .sort((a, b) => a.term.startDate.getTime() - b.term.startDate.getTime())
      .map((row) => {
        const card = cards.find((entry) => entry.termId === row.termId);
        return {
          termId: row.termId,
          term: row.term.name,
          session: row.term.academicSession?.name ?? "",
          // The current term is read from the engine; a term already closed is read as it was issued.
          avg: term?.id === row.termId && figures ? (figures.average === null ? 0 : round2(figures.average)) : round2(row.averageScore),
          pos: term?.id === row.termId && figures ? figures.position : row.position,
          grade: term?.id === row.termId && figures ? (figures.grade ?? "—") : row.grade ?? gradeOf(bands, row.averageScore),
          state: card?.status === "PUBLISHED" || row.status === "PUBLISHED" ? "Published" : row.status === "REJECTED" || row.status === "RETURNED" ? "Blocked" : card ? "Generated" : "Not generated",
          published: isoDate(card?.publishedAt ?? row.publishedAt),
          current: term?.id === row.termId
        };
      });

    const cardRows = cards.map((card) => {
      const row = sheets.find((entry) => entry.termId === card.termId);
      return {
        id: card.id,
        termId: card.termId,
        term: card.term.name,
        session: card.term.academicSession?.name ?? "",
        avg: row ? round2(row.averageScore) : null,
        pos: row?.position ?? null,
        grade: row?.grade ?? "—",
        state: card.status === "PUBLISHED" || card.status === "LOCKED" ? "Published" : card.status === "GENERATED" ? "Generated" : "Draft",
        published: isoDate(card.publishedAt)
      };
    });

    /* wellbeing */
    const log = behaviour.map((entry) => ({
      id: entry.id,
      date: entry.loggedAt.toISOString(),
      kind: entry.category,
      entry: entry.description,
      by: entry.recordedById ?? null,
      outcome: entry.outcome ?? "Closed",
      visibleTo: entry.visibleTo ?? "Form master, counsellor and leadership"
    }));
    // Incidents a teacher reports are discipline records; they belong in the same conduct log the form master and leadership read.
    const incidents = await prisma.disciplineRecord.findMany({ where: { schoolId, studentId: id, deletedAt: null }, orderBy: { occurredAt: "desc" }, take: 30 });
    for (const incident of incidents) log.push({ id: incident.id, date: incident.occurredAt.toISOString(), kind: "Conduct", entry: `${incident.category} · ${incident.severity}: ${incident.description}`, by: incident.reporterId ?? null, outcome: incident.status === "OPEN" ? "Open" : incident.status.charAt(0) + incident.status.slice(1).toLowerCase(), visibleTo: "Leadership and the form master" });
    log.sort((a, b) => b.date.localeCompare(a.date));
    const recorders = await prisma.user.findMany({ where: { id: { in: Array.from(new Set(log.map((entry) => entry.by).filter((value): value is string => Boolean(value)))) } }, select: { id: true, firstName: true, lastName: true, role: true } });
    const recorderName = new Map(recorders.map((user) => [user.id, `${fullName(user)} · ${String(user.role).replace(/_/g, " ").toLowerCase()}`]));
    const medical = student.medicalRecord;

    /* family */
    const consentTypes = await loadConsentTypes(schoolId);
    const guardianIds = student.guardians.map((link) => link.guardianId);
    const primaryLink = student.guardians.find((link) => link.isPrimary) ?? student.guardians[0];
    // The child's own answer; only a guardian's notification channels are held for the guardian rather than the child.
    const consentOf = (guardianId: string, code: string, scope: "child" | "family") => consents.find((row) => row.guardianId === guardianId && row.typeCode === code && row.studentId === (scope === "family" ? "" : id));
    // What the school has actually said to this child's family — alerts, outcomes, class notices, teachers' messages — and what the family has asked of it.
    const familyUsers = student.guardians.map((link) => link.guardian.userId).filter((value): value is string => Boolean(value));
    const familyPhones = student.guardians.map((link) => link.guardian.phone).filter((value): value is string => Boolean(value));
    const [notices, alerts, requests] = await Promise.all([
      familyUsers.length ? prisma.notificationLog.findMany({ where: { schoolId, userId: { in: familyUsers }, channel: "IN_APP", sentAt: { not: null } }, orderBy: { sentAt: "desc" }, take: 25, select: { title: true, body: true, sentAt: true, channel: true, userId: true } }) : Promise.resolve([]),
      // An absence alert goes by text or email as well, often to a family with no portal account: what happened to that copy is said too.
      familyUsers.length || familyPhones.length ? prisma.notificationLog.findMany({ where: { schoolId, title: "Attendance alert", channel: { in: ["SMS", "EMAIL", "WHATSAPP"] }, sentAt: { not: null }, OR: [{ userId: { in: familyUsers } }, ...familyPhones.map((phone) => ({ metadata: { path: ["phone"], equals: phone } }))] }, orderBy: { sentAt: "desc" }, take: 25, select: { title: true, body: true, sentAt: true, channel: true, status: true } }) : Promise.resolve([]),
      prisma.guardianSubmission.findMany({ where: { schoolId, studentId: id }, orderBy: { createdAt: "desc" }, take: 25, select: { type: true, state: true, outcome: true, detail: true, createdAt: true } }),
    ]);
    const signedIn = new Set((familyUsers.length ? await prisma.user.findMany({ where: { id: { in: familyUsers }, lastLoginAt: { not: null } }, select: { id: true } }) : []).map((user) => user.id));
    const open = (state: string) => state !== "RESOLVED" && state !== "DECLINED";
    const sent = [
      ...sentToFamily(notices, alerts, signedIn).map((entry) => ({ office: true, at: entry.at, label: entry.title, sub: `${entry.body.slice(0, 140)} · ${entry.how} · ${formatDay(entry.at, { day: "numeric", month: "long" })}`, pill: entry.pill })),
      ...requests.map((entry) => ({ office: true, at: entry.createdAt, label: `Request from the family · ${entry.type}`, sub: `${entry.outcome ?? entry.detail.slice(0, 120)} · ${formatDay(entry.createdAt, { day: "numeric", month: "long" })}`, pill: open(entry.state) ? "Waiting" : entry.state === "DECLINED" ? "Declined" : "Answered" })),
      ...guardianContacts
        // A call is about one child: it is on that child's record, and not on a sibling's.
        .filter((entry) => entry.kind !== "CALL" || !(entry.detail as { studentId?: string } | null)?.studentId || (entry.detail as { studentId?: string }).studentId === student.id)
        .map((entry) => {
          const call = entry.kind === "CALL" ? ((entry.detail ?? {}) as { outcome?: string; note?: string; by?: string }) : null;
          const day = formatDay(entry.createdAt, { day: "numeric", month: "long" });
          return call
            ? { at: entry.createdAt, label: `Call · ${call.outcome ?? "logged"}${call.note ? ` — ${call.note}` : ""}`, sub: `Phone · ${day} · ${call.by ?? "A teacher"}`, pill: call.outcome === "Spoke to them" ? "Reached" : "Not reached" }
            : { at: entry.createdAt, label: entry.summary, sub: `${entry.channel ?? "In-app"} · ${day}`, pill: "Delivered" };
        }),
      ...feeContacts.map((entry) => ({ at: entry.createdAt, label: entry.summary, sub: `${entry.channel ?? "In-app"} · ${formatDay(entry.createdAt, { day: "numeric", month: "long" })}`, pill: "Delivered" }))
    ]
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .slice(0, 20)
      // `office` marks what only the school's office reads: a teacher is shown a call or a contact, never the messages' words or a family's requests.
      .map((entry) => ({ label: entry.label, sub: entry.sub, pill: entry.pill, office: "office" in entry ? Boolean(entry.office) : false }));
    const familyAsks = requests.filter((entry) => open(entry.state) && /correction|contact update/i.test(entry.type)).length;

    /* fees */
    const termInvoices = invoices.filter((invoice) => relevantInvoice(invoice, term?.id));
    const billed = termInvoices.reduce((sum, invoice) => sum + num(invoice.total), 0);
    const owing = termInvoices.reduce((sum, invoice) => sum + num(invoice.balance), 0);
    const paid = billed - owing;
    // Each item's own standing: what has been paid on its invoice fills the items in the order listed, as on a receipt.
    const feeItems = termInvoices.flatMap((invoice) => {
      let left = num(invoice.total) - num(invoice.balance);
      return invoice.items.map((item) => {
        const amount = num(item.amount) * (item.quantity ?? 1);
        const covered = Math.min(Math.max(left, 0), amount);
        left -= covered;
        const state = num(invoice.balance) <= 0 || covered >= amount ? "Paid" : covered > 0 ? "Part paid" : "Unpaid";
        return { name: item.description, amount, structure: invoice.feeStructure?.name ?? "Fees", invoice: invoice.invoiceNumber, state };
      });
    });
    const oldest = termInvoices.filter((invoice) => num(invoice.balance) > 0).sort((a, b) => a.issuedOn.getTime() - b.issuedOn.getTime())[0];

    /* records */
    // A family's upload that nobody has accepted yet is not "on file": it waits for the registrar, who accepts it or declines it with a reason.
    const stateOfDoc = (document: (typeof student.documents)[number]) => (document.verifiedAt ? "Verified" : document.declinedAt ? "Declined" : document.source === "Uploaded by the family" ? "With the school" : "Recorded");
    // A family may call a document what its own list calls it; the checklist counts it under the school's name for the same thing.
    const SAME_DOCUMENT: Record<string, string> = { "immunisation card": "Immunisation record", "passport photograph": "Photograph", passport: "Photograph", "passport photo": "Photograph" };
    const have = new Set(student.documents.filter((document) => document.declinedAt === null).map((document) => SAME_DOCUMENT[document.label.trim().toLowerCase()] ?? document.label));
    if (student.photoUrl) have.add("Photograph");
    const documents = [
      ...student.documents.map((document) => ({ id: document.id, label: document.label, source: document.source ?? "School upload", on: isoDate(document.createdAt), state: stateOfDoc(document), reason: document.declinedReason ?? null, file: document.fileName, hasFile: document.fileUrl.startsWith("data:") })),
      ...REQUIRED_DOCUMENTS.filter((label) => !have.has(label)).map((label) => ({ id: `missing-${label}`, label, source: "—", on: null, state: "Missing", file: "" }))
    ];
    const portal = portalOf(student.user);
    const house = student.houseName ?? null;
    const boarding = student.hostelAllocation[0];
    const fm = student.currentClass?.classTeacher;

    return {
      id: student.id,
      /** The child's own sign-in to the student portal — never the family's. */
      account: {
        hasLogin: Boolean(student.userId),
        active: student.user?.isActive ?? false,
        email: student.user?.email ?? null,
        lastSignIn: isoDate(student.user?.lastLoginAt),
        passwordChangedAt: isoDate(student.user?.passwordChangedAt),
        mustChangePassword: student.user?.passwordResetRequired ?? false,
        twoStep: student.user?.mfaEnabled ?? false,
        // Whether the sign-in works, and if not why — the same rule the sign-in itself obeys.
        blockedBy: student.userId ? await studentAccountBlock(student) : null
      },
      name: fullName(student),
      fullName: [student.firstName, student.middleName, student.lastName].filter(Boolean).join(" "),
      initials: initials(fullName(student)),
      adm: student.admissionNumber,
      status: student.status,
      state: stateOf(student.status),
      gender: genderLabel(student.gender),
      dob: isoDate(student.dateOfBirth),
      age: ageOf(student.dateOfBirth),
      nationality: student.nationality,
      stateOfOrigin: student.stateOfOrigin,
      language: student.languageAtHome ?? "",
      address: student.address ?? null,
      house,
      admitted: isoDate(student.admissionDate),
      previousSchool: student.previousSchool ?? null,
      boarding: boarding ? { is: true, where: `${boarding.room.building?.name ?? "Hostel"} · ${boarding.room.name ?? ""}`.trim() } : { is: false, where: null },
      hasPhoto: Boolean(student.photoUrl),
      portal,
      arm: student.currentClass ? { id: student.currentClass.id, name: armName(student.currentClass), level: student.currentClass.classLevel?.name ?? "", capacity: student.currentClass.capacity } : null,
      roll: classmates,
      formMaster: fm ? { id: fm.id, name: fullName(fm), role: String(fm.role).replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase()), phone: fm.phone ?? "—", email: fm.email, since: fm.createdAt.getFullYear(), portal: portalOf(fm) } : null,
      term: term ? { id: term.id, name: term.name, session: term.academicSession?.name ?? "", label: `${term.name} ${term.academicSession?.name ?? ""}`.trim() } : null,
      attendance,
      academic: {
        sheet: sheet || figures
          ? figures
            ? { avg: figures.average === null ? null : round2(figures.average), total: figures.average === null ? null : round2(figures.subjects.reduce((sum, row) => sum + (row.total ?? 0), 0)), grade: figures.grade, position: figures.position, outOf: figures.outOf, status: sheet?.status ?? "DRAFT", passed: scoredSubjects.filter((row) => (row.total ?? 0) >= passMark + 10).length }
            : { avg: round2(sheet?.averageScore ?? 0), total: round2(sheet?.totalScore ?? 0), grade: sheet?.grade ?? gradeOf(bands, sheet?.averageScore ?? 0), position: sheet?.position ?? null, outOf: classmates, status: sheet?.status ?? "DRAFT", passed: scoredSubjects.filter((row) => (row.total ?? 0) >= passMark + 10).length }
          : null,
        subjects,
        scored: scoredSubjects.length,
        strongest: strongest ? { name: strongest.name, total: strongest.total } : null,
        weakest: weakest ? { name: weakest.name, total: weakest.total } : null,
        history,
        pastResults,
        registration: { count: registered, track: combination?.track ?? "Registered with the arm's offering", fixed: Boolean(combination) },
        passMark
      },
      cards: cardRows,
      wellbeing: {
        log: log.map((entry) => ({ ...entry, by: entry.by ? recorderName.get(entry.by) ?? "A member of staff" : "—" })),
        counselling,
        visits,
        health: medical
          ? { conditions: medical.conditions ?? null, allergies: medical.allergies ?? null, bloodGroup: medical.bloodGroup ?? null, genotype: medical.genotype ?? null, notes: medical.notes ?? null }
          : null
      },
      family: {
        guardians: student.guardians.map((link) => ({
          id: link.guardianId,
          name: fullName(link.guardian),
          initials: initials(fullName(link.guardian)),
          relation: link.relation ?? link.guardian.relationship,
          phone: link.guardian.phone,
          email: link.guardian.email,
          occupation: link.guardian.occupation,
          primary: link.isPrimary,
          portal: portalOf(link.guardian.user),
          delivery: !link.guardian.phone ? "No number" : !validMobile(link.guardian.phone) ? "Failing" : "Reachable",
          visibility: Array.isArray(link.visibility) ? (link.visibility as string[]) : ["Results and report cards", "Attendance", "Fee amounts", "Announcements"],
          canCollect: link.canCollect
        })),
        primaryId: primaryLink?.guardianId ?? null,
        consent: consentTypes.map((type) => {
          const record = primaryLink ? consentOf(primaryLink.guardianId, type.code, type.scope) : undefined;
          return { code: type.code, name: type.name, required: type.required, status: record?.status ?? "NOT_GIVEN", means: record?.means ?? null, on: isoDate(record?.recordedAt), at: record?.recordedAt ? lagosClock(record.recordedAt) : null, by: record && primaryLink ? fullName(primaryLink.guardian) : null };
        }),
        collectors: [
          ...student.guardians.filter((link) => link.canCollect).map((link) => ({ id: `g-${link.guardianId}`, name: fullName(link.guardian), relation: String(link.relation ?? link.guardian.relationship).toLowerCase(), note: link.isPrimary ? "Primary contact · guardian on record" : "Guardian on record", own: false, authorised: true })),
          ...student.collectors.map((collector) => ({ id: collector.id, name: collector.name, relation: collector.relation.toLowerCase(), note: collector.photoFile ? `Photograph on file${collector.until ? ` · until ${formatDay(collector.until, { day: "numeric", month: "short", year: "numeric" })}` : ""}` : NEEDS_PHOTO, authorised: Boolean(collector.photoFile), own: true }))
        ],
        sent,
        siblings,
        guardianIds
      },
      fees: {
        billed,
        paid,
        owing,
        credit: (await admissionCredit(schoolId, [id])).get(id) ?? 0,
        state: feeStateOf(termInvoices),
        days: oldest ? daysSince(oldest.issuedOn) : 0,
        structures: Array.from(new Set(termInvoices.map((invoice) => invoice.feeStructure?.name).filter((name): name is string => Boolean(name)))),
        items: feeItems,
        invoices: invoices.map((invoice) => ({ id: invoice.id, number: invoice.invoiceNumber, term: invoice.term ? `${invoice.term.name} ${invoice.term.academicSession?.name ?? ""}`.trim() : "—", total: num(invoice.total), balance: num(invoice.balance), status: invoice.status })),
        receipts: payments.map((payment) => ({
          id: payment.id,
          ref: payment.receiptNumber ?? payment.paymentNumber ?? payment.reference,
          amount: num(payment.amount),
          mode: PAYMENT_MODE[String(payment.method)] ?? String(payment.method),
          reference: payment.schoolBankReference ?? payment.reference,
          at: isoDate(payment.paidAt),
          term: payment.invoice?.term ? `${payment.invoice.term.name} ${payment.invoice.term.academicSession?.name ?? ""}`.trim() : "—",
          by: payment.recordedBy ? fullName(payment.recordedBy) : "—"
        })),
        familyId: primaryLink?.guardianId ?? `s_${student.id}`
      },
      records: {
        documents,
        missing: documents.filter((document) => document.state === "Missing").map((document) => document.label),
        required: REQUIRED_DOCUMENTS.length,
        changes: student.changeRequests.map((request) => ({ id: request.id, field: request.field, before: request.before, after: request.after, status: request.status, at: request.createdAt.toISOString() })),
        // A record correction a parent has asked for is a change request too, whichever way it was raised.
        pending: student.changeRequests.filter((request) => request.status === "PENDING").length + familyAsks,
        audit: audits.map((entry) => ({ label: String((entry.metadata as { summary?: string } | null)?.summary ?? `${entry.action.toLowerCase()} · ${entry.entityType}`), by: entry.actor ? fullName(entry.actor) : "System", at: entry.createdAt.toISOString() }))
      }
    };
  }

  /**
   * One term's whole result — every subject, every component.
   *
   * Read from the same engine as the score sheet and the report card: an absent assessment is left out of the total rather than counted as
   * zero, and a subject whose sheet has not been approved shows its state and no figure. The term average and position are the engine's, so
   * this page, the record's overview and the card can never give a child three different results.
   */
  async termResult(session: SessionPayload, id: string, termId: string) {
    const schoolId = session.schoolId;
    await this.studentOrThrow(schoolId, id);
    const bands = await gradeBands(schoolId);
    const sheet = await prisma.resultSheet.findFirst({
      where: { schoolId, studentId: id, termId },
      include: { term: { include: { academicSession: true } }, classRoom: true }
    });
    if (!sheet) throw new NotFoundException("There is no result for that term.");
    const figures = await childFigures(schoolId, { id: termId, name: sheet.term.name }, sheet.classId, id);
    const peerCount = await prisma.resultSheet.count({ where: { schoolId, classId: sheet.classId, termId } });
    const card = await prisma.reportCard.findFirst({ where: { schoolId, studentId: id, termId } });
    const [school, learner, attendance] = await Promise.all([
      prisma.school.findUnique({ where: { id: schoolId }, select: { name: true, address: true, city: true, mainPhone: true, ownerEmail: true } }),
      prisma.student.findUniqueOrThrow({ where: { id }, select: { firstName: true, middleName: true, lastName: true, admissionNumber: true, gender: true } }),
      prisma.studentAttendance.groupBy({ by: ["status"], where: { schoolId, studentId: id, termId, subjectId: null }, _count: { _all: true } })
    ]);
    const attendanceRule = await loadPolicy(schoolId);
    const tally = tallyCounts(attendance.map((row) => ({ status: row.status, count: row._count._all })));
    // A subject with nothing entered for this child and no approved figure has no line on the result.
    const shown = (figures?.subjects ?? []).filter((subject) => subject.approved || subject.components.some((component) => component.score !== null || component.absent));
    const columns = Array.from(new Map(shown.flatMap((subject) => subject.components).sort((a, b) => a.order - b.order).map((component) => [component.name, component.name])).values());
    const average = figures ? figures.average : round2(sheet.averageScore);
    return {
      school: { name: school?.name ?? "", address: [school?.address, school?.city].filter(Boolean).join(", "), phone: school?.mainPhone ?? "", email: school?.ownerEmail ?? "" },
      student: { name: [learner.firstName, learner.middleName, learner.lastName].filter(Boolean).join(" "), adm: learner.admissionNumber, gender: genderLabel(learner.gender) },
      attendance: { days: countedDays(tally, attendanceRule), present: daysHere(tally, attendanceRule), pct: attendanceRate(tally, attendanceRule) },
      term: { id: termId, name: sheet.term.name, session: sheet.term.academicSession?.name ?? "" },
      arm: armName(sheet.classRoom),
      avg: average === null ? null : round2(average),
      total: figures ? round2(shown.reduce((sum, subject) => sum + (subject.total ?? 0), 0)) : round2(sheet.totalScore),
      grade: figures ? figures.grade : sheet.grade ?? gradeOf(bands, sheet.averageScore),
      position: figures ? figures.position : sheet.position,
      outOf: figures ? figures.outOf : peerCount,
      status: sheet.status,
      state: card?.status === "PUBLISHED" || sheet.status === "PUBLISHED" ? "Published" : sheet.status === "REJECTED" || sheet.status === "RETURNED" ? "Blocked" : "Not published",
      published: isoDate(card?.publishedAt ?? sheet.publishedAt),
      teacherComment: sheet.teacherComment,
      principalComment: sheet.principalComment,
      components: columns,
      subjects: shown
        .map((subject) => ({
          id: subject.subjectId,
          name: subject.name,
          category: subject.category,
          components: subject.components,
          total: subject.total,
          grade: subject.grade ?? "—",
          classAvg: subject.classAvg === null ? null : Math.round(subject.classAvg * 10) / 10,
          standing: subject.total === null || subject.classAvg === null ? "Waiting on the sheet" : STANDING(subject.total, subject.classAvg),
          state: subject.approved ? "Approved" : subject.state
        }))
        .sort((a, b) => a.name.localeCompare(b.name))
    };
  }

  /* ───────────────────────── writing to a record ───────────────────────── */

  async addNote(session: SessionPayload, id: string, body: unknown) {
    const input = noteSchema.parse(body);
    const student = await this.studentOrThrow(session.schoolId, id);
    const created = await prisma.behaviorLog.create({
      data: {
        studentId: id,
        category: input.kind,
        description: input.entry,
        severity: input.kind === "Safeguarding concern" ? "HIGH" : input.kind === "Conduct" ? "MEDIUM" : "LOW",
        loggedAt: input.date ? new Date(input.date) : new Date(),
        actionTaken: input.action || null,
        outcome: input.outcome,
        visibleTo: input.visible,
        recordedById: session.userId
      }
    });
    if (input.tell) {
      const link = await prisma.studentGuardian.findFirst({ where: { studentId: id, isPrimary: true } });
      if (link) await prisma.guardianContact.create({ data: { schoolId: session.schoolId, guardianId: link.guardianId, kind: "MESSAGE", channel: "In-app", summary: `A ${input.kind.toLowerCase()} note about ${student.firstName}`, createdById: session.userId } });
    }
    await this.audit(session, AuditAction.CREATE, "Student", id, { summary: `Guidance note recorded · ${input.kind}` });
    return { id: created.id };
  }

  async addCollector(session: SessionPayload, id: string, body: unknown) {
    const input = collectorSchema.parse(body);
    const schoolId = session.schoolId;
    await checkContacts(schoolId, [{ field: "Collector", phone: input.phone }]);
    await this.studentOrThrow(schoolId, id);
    const everyChild = input.applies.startsWith("Every");
    const links = everyChild ? await prisma.studentGuardian.findMany({ where: { guardianId: { in: (await prisma.studentGuardian.findMany({ where: { studentId: id }, select: { guardianId: true } })).map((row) => row.guardianId) } }, select: { studentId: true } }) : [{ studentId: id }];
    const studentIds = Array.from(new Set(links.map((row) => row.studentId).concat(id)));
    for (const studentId of studentIds) {
      await prisma.authorisedCollector.create({ data: { schoolId, studentId, name: input.name, relation: input.relation, phone: input.phone, photoFile: input.photo, until: input.until ? new Date(input.until) : null, addedById: session.userId } });
    }
    await this.audit(session, AuditAction.CREATE, "Student", id, { summary: `Authorised collector added · ${input.name}` });
    return { children: studentIds.length };
  }

  /** The registrar's decision on a document a family uploaded: accept it onto the record, or decline it with the reason the family reads. */
  /** The file a family attached, for whoever decides on it. Opening it is written down, as any other look at a child's papers is. */
  async documentFile(session: SessionPayload, id: string, documentId: string) {
    const student = await this.studentOrThrow(session.schoolId, id);
    const doc = await prisma.studentDocument.findFirst({ where: { id: documentId, studentId: id } });
    const match = /^data:([^;]+);base64,(.+)$/s.exec(doc?.fileUrl ?? "");
    if (!doc || !match) throw new NotFoundException("There is no file on that document.");
    await this.audit(session, AuditAction.EXPORT, "StudentDocument", documentId, { summary: `Document opened · ${doc.label} · ${fullName(student)}` });
    return { mime: match[1]!, bytes: Buffer.from(match[2]!, "base64"), name: doc.fileName };
  }

  async decideDocument(session: SessionPayload, id: string, documentId: string, body: unknown) {
    const input = z.object({ decision: z.string().min(1), reason: z.string().trim().optional() }).parse(body);
    await this.studentOrThrow(session.schoolId, id);
    const doc = await prisma.studentDocument.findFirst({ where: { id: documentId, studentId: id } });
    if (!doc) throw new NotFoundException("That document is not on this child's record.");
    const accept = /accept/i.test(input.decision);
    if (!accept && (input.reason ?? "").length < 4) throw new BadRequestException("Say why it is declined — the family reads it.");
    await prisma.studentDocument.update({
      where: { id: documentId },
      data: accept ? { verifiedAt: new Date(), verifiedById: session.userId, declinedAt: null, declinedReason: null } : { declinedAt: new Date(), declinedReason: input.reason, verifiedAt: null, verifiedById: null },
    });
    await this.audit(session, AuditAction.UPDATE, "Student", id, { summary: `Document ${accept ? "accepted" : "declined"} · ${doc.label}`, ...(accept ? {} : { reason: input.reason }) });
    return { id: documentId, state: accept ? "Verified" : "Declined" };
  }

  async addDocument(session: SessionPayload, id: string, body: unknown) {
    const input = documentSchema.parse(body);
    await this.studentOrThrow(session.schoolId, id);
    const verified = !input.verifiedBy.startsWith("Not verified");
    const doc = await prisma.studentDocument.create({
      data: { studentId: id, label: input.type, fileName: input.file, fileUrl: "", mimeType: "application/octet-stream", sizeBytes: 0, source: "School upload", documentOn: input.date ? new Date(input.date) : null, note: input.note || null, verifiedAt: verified ? new Date() : null, verifiedById: verified ? session.userId : null }
    });
    await this.audit(session, AuditAction.CREATE, "Student", id, { summary: `Document recorded · ${input.type}` });
    return { id: doc.id };
  }

  async mapGuardian(session: SessionPayload, id: string, body: unknown) {
    const input = mapSchema.parse(body);
    const schoolId = session.schoolId;
    await checkContacts(schoolId, [{ field: "Guardian", phone: input.phone, email: input.email }]);
    const student = await this.studentOrThrow(schoolId, id);
    const existing = Array.isArray(input.guardian) ? input.guardian[0] : input.guardian;
    const primary = input.order.startsWith("Primary");
    let guardianId = existing;
    if (existing) {
      if (!(await prisma.guardian.findFirst({ where: { id: existing, schoolId } }))) throw new BadRequestException("That guardian is not in this school.");
    } else {
      if (!input.name?.trim()) throw new BadRequestException("Give the guardian's full name.");
      if (!input.phone?.trim()) throw new BadRequestException("A guardian needs a mobile number — it is their login.");
      guardianId = (await guardianOnPhone(schoolId, input.phone, input.name, "If this is the same person, choose them under the existing guardians. If not, give their own number."))?.id;
    }
    const added = !guardianId;
    if (!guardianId) {
      const [first, ...rest] = input.name!.trim().split(/\s+/);
      const created = await prisma.guardian.create({ data: { schoolId, firstName: first, lastName: rest.join(" ") || "Guardian", phone: input.phone!.trim(), email: input.email?.trim() || null, relationship: input.relation, occupation: input.occupation || null, address: input.address || null, language: input.language || "English" } });
      guardianId = created.id;
    }
    if (await prisma.studentGuardian.findUnique({ where: { studentId_guardianId: { studentId: id, guardianId: guardianId as string } } })) throw new BadRequestException("That guardian is already on this child's record.");
    if (primary) await prisma.studentGuardian.updateMany({ where: { studentId: id }, data: { isPrimary: false } });
    await prisma.studentGuardian.create({ data: { studentId: id, guardianId: guardianId as string, isPrimary: primary, relation: input.relation, visibility: input.see, canCollect: input.collect } });
    if (input.invite && added) await prisma.guardianContact.create({ data: { schoolId, guardianId: guardianId as string, kind: "INVITE", channel: "SMS and email", summary: "Portal invitation sent", createdById: session.userId } });
    await this.audit(session, AuditAction.UPDATE, "Student", id, { summary: `Guardian mapped · ${student.firstName}` });
    return { guardianId };
  }

  /** The full health and welfare record — opened on purpose, and logged at the moment it is opened. */
  /**
   * Looking after a child's own sign-in: give them a new temporary password (shown once, and they must change it), or turn their sign-in
   * off or back on. Turning it off keeps everything the child recorded; it only closes the door.
   */
  async account(session: SessionPayload, id: string, body: unknown) {
    const input = z.object({ action: z.enum(["reset", "disable", "enable"]), reason: z.string().trim().max(300).optional() }).parse(body);
    if (!LEADERS.has(session.role) && session.role !== "ADMIN_OFFICER" && session.role !== "ADMINISTRATOR") throw new ForbiddenException("A child’s sign-in is looked after by the school’s leadership and office.");
    const student = await prisma.student.findFirst({ where: { id, schoolId: session.schoolId }, select: { id: true, firstName: true, lastName: true, userId: true } });
    if (!student) throw new NotFoundException("That student is not on this school's roll.");
    if (!student.userId) throw new BadRequestException("This child has no sign-in yet.");
    const name = `${student.firstName} ${student.lastName}`;
    if (input.action === "reset") {
      // Eight characters a child can read aloud: no 0/O or 1/l, and never reused from the old one.
      const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
      const temporary = Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join("");
      await prisma.user.update({ where: { id: student.userId }, data: { passwordHash: hashPassword(temporary), passwordChangedAt: new Date(), passwordResetRequired: true, isActive: true } });
      await this.audit(session, AuditAction.RESET_PASSWORD, "Student", id, { summary: `Student password reset · ${name}`, reason: input.reason ?? null });
      return { fields: [["Temporary password", temporary], ["What happens next", `${student.firstName} must choose their own the first time they sign in.`], ["Shown", "Only now — write it down and give it to them in person."]] };
    }
    const on = input.action === "enable";
    await prisma.user.update({ where: { id: student.userId }, data: { isActive: on } });
    await this.audit(session, AuditAction.UPDATE, "Student", id, { summary: `Student sign-in turned ${on ? "on" : "off"} · ${name}`, reason: input.reason ?? null });
    return { fields: [["Sign-in", on ? "On" : "Off"], ["Their work", "Nothing they recorded was removed."]] };
  }

  async reveal(session: SessionPayload, id: string, body: unknown) {
    const input = z.object({ reason: z.string().trim().min(5, "Say why you need it — it is written to the audit log.") }).parse(body);
    if (!LEADERS.has(session.role) && !WELFARE.has(session.role)) throw new ForbiddenException("Only the leadership, the nurse and the counsellor may open this record.");
    const student = await this.studentOrThrow(session.schoolId, id);
    const [record, counselling, discipline] = await Promise.all([
      prisma.medicalRecord.findUnique({ where: { studentId: id } }),
      prisma.counselingRecord.count({ where: { schoolId: session.schoolId, studentId: id, deletedAt: null } }),
      prisma.disciplineRecord.count({ where: { schoolId: session.schoolId, studentId: id, deletedAt: null } })
    ]);
    await this.audit(session, AuditAction.EXPORT, "Student", id, { summary: `Sensitive record revealed · ${student.firstName} ${student.lastName}`, reason: input.reason });
    const fields: Array<[string, string]> = [
      ["Blood group", record?.bloodGroup ?? "Not recorded"],
      ["Genotype", record?.genotype ?? "Not recorded"],
      ["Known conditions", record?.conditions ?? "None recorded"],
      ["Allergies", record?.allergies ?? "None recorded"],
      ["Notes", record?.notes ?? "None"],
      ["Counselling sessions", String(counselling)],
      ["Disciplinary records", String(discipline)]
    ];
    return { fields };
  }

  /** Normalise a phone so a duplicate can be told from a different family. */
  samePhone(a: string, b: string) {
    return normalPhone(a) === normalPhone(b);
  }
}
