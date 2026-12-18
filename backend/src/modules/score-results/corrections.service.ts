import { peopleHolding, sayWhoDecides } from "../../common/who-decides";
import { assertSubmission, WITHDRAWN_NOTE } from "../approvals/hub.shared";
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditAction, Prisma } from "@prisma/client";
import { z } from "zod";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { LEADER_ROLES, currentTerm, iso, notifyStaff } from "../attendance-management/attendance.shared";
import { type ArmData, entryRefusal, loadArm, loadStaffNames, placesOf, studentResults, withMark } from "./arm";
import { CardService } from "../report-cards/card.service";
import { ABSENT, LATE_REASON, asOne, fullName, ordinal, readFramework } from "./scores.shared";
import { syncResultSheets } from "./sync";
import { assertMayDecideOwn } from "../../common/self-approval";

/**
 * A score that has been approved changes only through here. The old mark, the new one, the reason and
 * the consequence are stated before anyone decides; one that has already reached a parent is decided
 * in two steps and issues a revision rather than quietly replacing what the family holds.
 */

const REASONS = ["Marking error", "Mark entered in the wrong column", "Mark entered against the wrong child", "Script re-marked after a query", "Absence entered in error", "Other — described below"];

const requestSchema = z.object({
  student: z.union([z.string(), z.array(z.string())]).transform((value) => (Array.isArray(value) ? value[0] : value)),
  subject: z.union([z.string(), z.array(z.string())]).transform((value) => (Array.isArray(value) ? value[0] : value)),
  component: z.string().min(1, "Choose the component."),
  to: z.string().trim().min(1, "Give the corrected mark, or A for absent."),
  reason: z.string().min(1, "Choose the reason."),
  explanation: z.string().trim().min(8, "Say what happened — it stays beside both marks."),
  evidence: z.string().trim().optional()
});
const lateSchema = z.object({
  student: z.union([z.string(), z.array(z.string())]).transform((value) => (Array.isArray(value) ? value[0] : value)),
  classId: z.string().min(1),
  subject: z.string().min(1),
  /** One mark, or A for absent, for each component the child has nothing in, keyed by the sheet's column. */
  marks: z.record(z.string(), z.string()).default({}),
  exempt: z.union([z.boolean(), z.string(), z.array(z.string())]).optional(),
  explanation: z.string().trim().min(8, "Say when the child joined, or why they have no mark — it stays on the record.")
});
const movedLine = (moved: Moved[]) => (moved.length ? `${moved.slice(0, 4).map((entry) => `${entry.name} (${entry.changes[0]})`).join(", ")}${moved.length > 4 ? ` and ${moved.length - 4} more` : ""}` : "None — no other child’s place moves");
const decideSchema = z.object({ decision: z.string().min(1), note: z.string().trim().optional() });

export type Moved = { student: string; name: string; changes: string[] };

/**
 * Whose places a change would move, among the children who already hold a card. `except` is the child whose mark is corrected: their card
 * is revised whatever happens.
 */
export function movedBy(before: ArmData, after: ArmData, published: Set<string>, except: string): Moved[] {
  const out: Moved[] = [];
  for (const student of before.students) {
    if (student.id === except || !published.has(student.id)) continue;
    const was = placesOf(before, student.id);
    const now = placesOf(after, student.id);
    const changes: string[] = [];
    if (was.outOf !== now.outOf && now.position !== null) changes.push(`class size ${was.outOf} → ${now.outOf}`);
    if (was.average !== now.average && was.average !== null && now.average !== null) changes.push(`average ${was.average} → ${now.average}`);
    if (was.position !== now.position) changes.push(`overall ${was.position ? ordinal(was.position) : "—"} → ${now.position ? ordinal(now.position) : "—"}`);
    for (const [subject, place] of now.subjects) {
      const earlier = was.subjects.get(subject)?.pos ?? null;
      if (earlier !== place.pos) changes.push(`${subject} ${earlier ? ordinal(earlier) : "—"} → ${place.pos ? ordinal(place.pos) : "—"}`);
    }
    if (changes.length) out.push({ student: student.id, name: student.name, changes });
  }
  return out;
}

const personAverage = (arm: ArmData, studentId: string) => {
  const results = studentResults(arm);
  const mine = results.find((entry) => entry.id === studentId);
  return { average: mine?.average ?? null, pos: mine?.pos ?? null };
};

@Injectable()
export class ScoreCorrectionsService {
  constructor(private readonly cards: CardService) {}

  private async audit(session: SessionPayload, action: AuditAction, entityId: string, metadata: Prisma.InputJsonValue) {
    await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action, entityType: "ScoreCorrection", entityId, metadata } });
  }

  private async term(schoolId: string) {
    const term = await currentTerm(schoolId);
    if (!term) throw new NotFoundException("No term is current.");
    return { id: term.id, name: term.name };
  }

  /** The children of an arm whose card for the term has been issued. */
  private async holdingCards(schoolId: string, termId: string, arm: ArmData) {
    const ids = arm.students.map((student) => student.id);
    const cards = await prisma.reportCard.findMany({ where: { schoolId, termId, studentId: { in: ids }, publishedAt: { not: null } }, select: { studentId: true } });
    return new Set(cards.map((card) => card.studentId));
  }

  private async otherApprover(schoolId: string, excluded: string[]) {
    return (await prisma.user.count({ where: { schoolId, isActive: true, deletedAt: null, id: { notIn: excluded }, role: { in: Array.from(LEADER_ROLES).concat(["EXAM_OFFICER", "EXAMINATION_OFFICER"]) as never[] } } })) > 0;
  }

  /** Who can decide a correction this person raises, said before it is sent. Changes nothing. */
  async preview(session: SessionPayload) {
    const people = await peopleHolding(session.schoolId, [...LEADER_ROLES, "EXAM_OFFICER", "EXAMINATION_OFFICER"], session.userId);
    return sayWhoDecides(session.schoolId, people, { twoSteps: true });
  }

  async options(session: SessionPayload) {
    const term = await this.term(session.schoolId);
    const subjects = await prisma.classSubject.findMany({ where: { schoolId: session.schoolId, isActive: true, classRoom: { students: { some: { status: "ACTIVE" } } } }, select: { subject: { select: { name: true } } }, distinct: ["subjectId"] });
    const live = await prisma.sectionAssessmentComponent.findMany({ where: { schoolId: session.schoolId, isActive: true, OR: [{ termId: term.id }, { termId: null }] }, select: { name: true }, orderBy: { order: "asc" } });
    /* a sheet keeps the components it was begun under, so those count too — they may not be today's */
    const pinned = await prisma.scoreSheet.findMany({ where: { schoolId: session.schoolId, termId: term.id }, select: { framework: true } });
    const components = [...live.map((entry) => entry.name), ...pinned.flatMap((sheet) => readFramework(sheet.framework).map((column) => column.name))];
    // A child who joined after approval has no result sheet yet, and is exactly who may need a mark added.
    const students = await prisma.student.findMany({ where: { schoolId: session.schoolId, status: "ACTIVE", currentClassId: { not: null } }, select: { id: true, firstName: true, lastName: true, admissionNumber: true, currentClass: { select: { name: true, arm: true } } }, orderBy: [{ lastName: "asc" }], take: 800 });
    return {
      reasons: REASONS, subjects: Array.from(new Set(subjects.map((entry) => entry.subject.name))).sort(), components: Array.from(new Set(components)),
      students: students.map((student) => ({ id: student.id, name: fullName(student), adm: student.admissionNumber, arm: student.currentClass ? `${student.currentClass.name}${student.currentClass.arm && !student.currentClass.name.endsWith(student.currentClass.arm) ? ` ${student.currentClass.arm}` : ""}` : "No arm yet" })),
      routing: (await this.preview(session)).line,
      routingNote: (await this.preview(session)).note
    };
  }

  async list(session: SessionPayload, filter: { classId?: string }) {
    const term = await this.term(session.schoolId);
    const rows = await prisma.scoreCorrection.findMany({ where: { schoolId: session.schoolId, ...(filter.classId ? { classId: filter.classId } : {}) }, orderBy: { createdAt: "desc" }, take: 60 });
    const [students, subjects, rooms, people] = await Promise.all([
      prisma.student.findMany({ where: { id: { in: rows.map((row) => row.studentId) } }, select: { id: true, firstName: true, lastName: true, admissionNumber: true } }),
      prisma.subject.findMany({ where: { id: { in: rows.map((row) => row.subjectId) } }, select: { id: true, name: true } }),
      prisma.classRoom.findMany({ where: { id: { in: rows.map((row) => row.classId) } }, select: { id: true, name: true, arm: true } }),
      loadStaffNames(session.schoolId, rows.flatMap((row) => [row.requestedById, row.stepOneById ?? "", row.decidedById ?? ""]))
    ]);
    const studentOf = new Map(students.map((student) => [student.id, student]));
    const subjectOf = new Map(subjects.map((subject) => [subject.id, subject.name]));
    const roomOf = new Map(rooms.map((room) => [room.id, `${room.name}${room.arm && !room.name.endsWith(room.arm) ? ` ${room.arm}` : ""}`]));
    return {
      term,
      rows: asOne(rows).map((row) => {
        const student = studentOf.get(row.studentId);
        const open = row.status === "AWAITING" || row.status === "IN_REVIEW";
        return {
          id: row.id, classId: row.classId, subjectId: row.subjectId, studentId: row.studentId, arm: roomOf.get(row.classId) ?? "—", subject: subjectOf.get(row.subjectId) ?? "—", student: student ? fullName(student) : "—", adm: student?.admissionNumber ?? "",
          component: row.componentName, from: row.fromScore, to: row.toScore, marks: row.marks ?? null, reason: row.reasonCode, explanation: row.explanation, evidence: row.evidence, status: row.status, open, reachedParent: row.reachedParent,
          requestedBy: people.get(row.requestedById) ?? "—", requestedById: row.requestedById, requestedAt: iso(row.createdAt), stepOneBy: row.stepOneById ? people.get(row.stepOneById) ?? null : null, decidedBy: row.decidedById ? people.get(row.decidedById) ?? null : null, decidedAt: row.decidedAt ? iso(row.decidedAt) : null,
          note: row.decisionNote, effect: row.effect as null | { avgBefore: number | null; avgAfter: number | null; posBefore: number | null; posAfter: number | null; moved?: Moved[] }, revision: row.revision, steps: row.reachedParent ? 2 : 1,
          nextStep: row.status === "AWAITING" ? 1 : row.status === "IN_REVIEW" ? 2 : null
        };
      })
    };
  }

  /**
   * Marks for a child who was not on the arm when its sheet was approved. Only blank components are filled — a mark already there is
   * changed by an ordinary correction — and every blank one must be answered, with a mark or an absence, so the child ends complete.
   */
  async requestLate(session: SessionPayload, body: unknown) {
    const input = lateSchema.parse(body);
    const term = await this.term(session.schoolId);
    const arm = await loadArm(session.schoolId, term, input.classId);
    const subject = arm?.subjects.find((entry) => entry.subjectId === input.subject);
    if (!arm || !subject) throw new NotFoundException("That sheet is not in this school.");
    const refusal = entryRefusal(session, subject);
    if (refusal) throw new ForbiddenException(refusal);
    if (subject.state !== "Approved") throw new BadRequestException(`${subject.name} is not approved yet, so enter the marks on the sheet itself.`);
    const row = subject.rows.find((entry) => entry.id === input.student);
    if (!row) throw new BadRequestException("Choose a child on this arm's roll.");
    const blank = subject.columns.filter((column) => row.cells[column.key] === null);
    if (!blank.length) throw new BadRequestException(`${row.name} already has a mark or an absence in every component. Change one with a score correction.`);
    if (blank.some((column) => !column.id)) throw new BadRequestException("This sheet's components were never saved, so there is nothing to add a mark to.");
    const exempt = Array.isArray(input.exempt) ? input.exempt.length > 0 : Boolean(input.exempt) && input.exempt !== "false";
    const asked = blank.map((column) => {
      const typed = exempt ? "A" : (input.marks[column.key] ?? "").trim().toUpperCase();
      if (!typed) throw new BadRequestException(`Give ${column.name} for ${row.name}, or A for absent.`);
      if (typed === "A" || typed === "ABS") return { column, to: -1 };
      if (!/^\d+(\.\d+)?$/.test(typed) || Number(typed) > column.max) throw new BadRequestException(`${typed} is not a mark from 0 to ${column.max} for ${column.name}, and not an A for absent.`);
      return { column, to: Number(typed) };
    });
    const pending = await prisma.scoreCorrection.findFirst({ where: { schoolId: session.schoolId, studentId: row.id, subjectId: subject.subjectId, termId: term.id, status: { in: ["AWAITING", "IN_REVIEW"] } } });
    if (pending) throw new BadRequestException(`A correction for ${row.name} in ${subject.name} is already waiting for a decision.`);
    const published = await prisma.resultSheet.count({ where: { schoolId: session.schoolId, studentId: row.id, termId: term.id, OR: [{ status: "PUBLISHED" }, { publishedAt: { not: null } }] } });
    // One moment for all of them: it is what marks them as one request.
    const createdAt = new Date();
    const created = await prisma.$transaction(asked.map(({ column, to }) => prisma.scoreCorrection.create({
      data: { schoolId: session.schoolId, termId: term.id, classId: input.classId, subjectId: subject.subjectId, studentId: row.id, sheetId: subject.sheet?.id ?? null, componentId: column.id as string, componentName: column.name, fromScore: null, toScore: to, reasonCode: LATE_REASON, explanation: input.explanation, status: "AWAITING", reachedParent: published > 0, requestedById: session.userId, createdAt }
    })));
    const line = exempt ? "exempt from every assessment" : asked.map(({ column, to }) => `${column.name} ${to < 0 ? "absent" : to}`).join(", ");
    await this.audit(session, AuditAction.CREATE, created[0]!.id, { summary: `Marks added after approval requested · ${subject.name} · ${row.name}: ${line}` });
    const approvers = await peopleHolding(session.schoolId, ["EXAM_OFFICER", "EXAMINATION_OFFICER", ...LEADER_ROLES], session.userId);
    if (approvers.length) await notifyStaff(session.schoolId, session.userId, approvers.map((entry) => entry.id), { title: "Score review · late marks are waiting", body: `${subject.name} · ${arm.room.name}: ${row.name}, ${line}.`, channels: ["In-app inbox"], link: "/score-entry-results/results" });
    return { id: created[0]!.id, steps: published ? 2 : 1, reachedParent: published > 0, fields: [["Child", row.name], ["Subject", `${subject.name} · ${arm.room.name}`], ["Asked for", line], ["Until it is approved", "The sheet and the report card keep waiting for this child"]] };
  }

  async request(session: SessionPayload, body: unknown) {
    const input = requestSchema.parse(body);
    await assertSubmission(session, "SCORE_CORRECTION", { evidence: Boolean(input.evidence) });
    const term = await this.term(session.schoolId);
    const student = await prisma.student.findFirst({ where: { id: input.student, schoolId: session.schoolId }, select: { id: true, currentClassId: true } });
    if (!student?.currentClassId) throw new BadRequestException("That child is not on an arm's roll.");
    const classId = student.currentClassId;
    const arm = await loadArm(session.schoolId, term, classId);
    const subject = arm?.subjects.find((entry) => entry.name === input.subject || entry.subjectId === input.subject);
    if (!arm || !subject) throw new BadRequestException(`${input.subject} is not offered to this child's arm.`);
    if (subject.state !== "Approved") throw new BadRequestException(`${subject.name} is ${subject.state.toLowerCase()} — it is not approved yet, so correct it on the sheet itself rather than through a correction.`);
    const column = subject.columns.find((entry) => entry.name === input.component);
    if (!column?.id) throw new BadRequestException(`${input.component} is not a component of ${subject.name} here.`);
    const row = subject.rows.find((entry) => entry.id === student.id);
    const text = input.to.trim().toUpperCase();
    const to = text === "A" || text === "ABS" ? null : Number(text);
    if (to !== null && (!/^\d+(\.\d+)?$/.test(text) || to > column.max)) throw new BadRequestException(`${input.to} is not a mark from 0 to ${column.max}, and not an A for absent.`);
    const current = row?.cells[column.key];
    const from = typeof current === "number" ? current : null;
    if (to === from) throw new BadRequestException("That is the mark already on the sheet.");
    const pending = await prisma.scoreCorrection.findFirst({ where: { schoolId: session.schoolId, studentId: student.id, subjectId: subject.subjectId, componentId: column.id, termId: term.id, status: { in: ["AWAITING", "IN_REVIEW"] } } });
    if (pending) throw new BadRequestException("A correction to that same mark is already waiting for a decision.");
    const published = await prisma.resultSheet.count({ where: { schoolId: session.schoolId, studentId: student.id, termId: term.id, OR: [{ status: "PUBLISHED" }, { publishedAt: { not: null } }] } });

    /* what it would do — worked out against the sheet as it stands, by the sheet's own rules, never guessed */
    const before = personAverage(arm, student.id);
    const changed = withMark(arm, subject.subjectId, student.id, column.key, to === null ? ABSENT : to);
    const after = personAverage(changed, student.id);
    const avgAfter = after.average;
    const moved = published > 0 ? movedBy(arm, changed, await this.holdingCards(session.schoolId, term.id, arm), student.id) : [];
    const effect = { avgBefore: before.average, avgAfter, posBefore: before.pos, posAfter: after.pos, moved };

    const created = await prisma.scoreCorrection.create({
      data: { schoolId: session.schoolId, termId: term.id, classId, subjectId: subject.subjectId, studentId: student.id, sheetId: subject.sheet?.id ?? null, componentId: column.id, componentName: column.name, fromScore: from, toScore: to ?? -1, reasonCode: input.reason, explanation: input.explanation, evidence: input.evidence || null, status: "AWAITING", reachedParent: published > 0, requestedById: session.userId, effect: effect as unknown as Prisma.InputJsonValue }
    });
    await this.audit(session, AuditAction.CREATE, created.id, { summary: `Score correction requested · ${subject.name} · ${from ?? "blank"} → ${to ?? "absent"}`, reachedParent: published > 0 });
    const approvers = await prisma.user.findMany({ where: { schoolId: session.schoolId, isActive: true, deletedAt: null, id: { not: session.userId }, role: { in: ["EXAM_OFFICER", "EXAMINATION_OFFICER"] as never[] } }, select: { id: true } });
    if (approvers.length) await notifyStaff(session.schoolId, session.userId, approvers.map((entry) => entry.id), { title: "Score review · a correction is waiting", body: `${subject.name}: ${from ?? "blank"} → ${to ?? "absent"} (${input.reason}). ${published ? "The result has already reached the family." : "It has not reached the family."}`, channels: ["In-app inbox"], link: "/score-entry-results/results" });
    return { id: created.id, steps: published ? 2 : 1, reachedParent: published > 0, fields: [["Subject", subject.name], ["Change", `${from ?? "blank"} → ${to ?? "absent"}`], ["Reached a family?", published ? "Yes — decided in two steps, and a revision is issued" : "No — one approval"], ["Effect on the average", `${before.average ?? "—"} → ${avgAfter ?? "—"}`], ...(published ? [["Other cards that would be revised", movedLine(moved)]] : [])] };
  }

  /**
   * The person who asked takes it back. Not a decision: it is refused by nobody,
   * so it needs no approver and no reason — the mark is simply left as it was.
   */
  async withdraw(session: SessionPayload, id: string, note?: string) {
    const row = await prisma.scoreCorrection.findFirst({ where: { id, schoolId: session.schoolId } });
    if (!row) throw new NotFoundException("That correction is not in this school.");
    if (row.requestedById !== session.userId) throw new ForbiddenException("Only the person who asked can take a correction back. Decline it instead.");
    if (row.status !== "AWAITING" && row.status !== "IN_REVIEW") throw new BadRequestException("That correction has already been decided.");
    // Late marks were asked for together, so they are taken back together.
    const ids = row.reasonCode === LATE_REASON
      ? (await prisma.scoreCorrection.findMany({ where: { schoolId: session.schoolId, termId: row.termId, studentId: row.studentId, subjectId: row.subjectId, reasonCode: LATE_REASON, createdAt: row.createdAt, status: row.status }, select: { id: true } })).map((entry) => entry.id)
      : [id];
    await prisma.scoreCorrection.updateMany({ where: { id: { in: ids } }, data: { status: "WITHDRAWN", decidedById: session.userId, decidedAt: new Date(), decisionNote: note?.trim() || WITHDRAWN_NOTE } });
    await this.audit(session, AuditAction.UPDATE, id, { summary: `Score correction withdrawn · ${row.componentName}`, reason: note ?? "" });
    return { state: "Withdrawn", fields: [["Decision", "Withdrawn"], ["The mark", "Unchanged"]] as Array<[string, string]> };
  }

  async decide(session: SessionPayload, id: string, body: unknown) {
    const input = decideSchema.parse(body);
    const row = await prisma.scoreCorrection.findFirst({ where: { id, schoolId: session.schoolId } });
    if (!row) throw new NotFoundException("That correction is not in this school.");
    if (row.status !== "AWAITING" && row.status !== "IN_REVIEW") throw new BadRequestException("That correction has already been decided.");
    const approve = /approve|accept|agree/i.test(input.decision);
    if (!approve && (input.note ?? "").length < 4) throw new BadRequestException("Say why it is declined — the person who asked is told.");
    const second = row.status === "IN_REVIEW";
    // A child's late marks were asked for together and are decided together.
    const group = row.reasonCode === LATE_REASON
      ? await prisma.scoreCorrection.findMany({ where: { schoolId: session.schoolId, termId: row.termId, studentId: row.studentId, subjectId: row.subjectId, reasonCode: LATE_REASON, createdAt: row.createdAt, status: row.status }, orderBy: { id: "asc" } })
      : [row];
    const ids = group.map((entry) => entry.id);
    const asked = asOne(group)[0]?.marks ?? `${row.fromScore ?? "blank"} → ${row.toScore < 0 ? "absent" : row.toScore}`;
    let selfPass = false;
    if (row.requestedById === session.userId) {
      await assertMayDecideOwn(session.schoolId, await this.otherApprover(session.schoolId, [session.userId]), "You asked for this correction");
      selfPass = true;
    }
    if (second && row.stepOneById === session.userId) {
      await assertMayDecideOwn(session.schoolId, await this.otherApprover(session.schoolId, [session.userId, row.requestedById]), "You took the first of the two steps");
      selfPass = true;
    }
    const stamp = new Date();
    if (!approve) {
      await prisma.scoreCorrection.updateMany({ where: { id: { in: ids } }, data: { status: "DECLINED", decidedById: session.userId, decidedAt: stamp, decisionNote: input.note } });
      await this.audit(session, AuditAction.REJECT, id, { summary: "Score correction declined", reason: input.note ?? "" });
      await notifyStaff(session.schoolId, session.userId, [row.requestedById], { title: "Score review · correction declined", body: `${row.reasonCode === LATE_REASON ? "The marks you asked to add were declined" : `Your correction to ${row.componentName} was declined`}: ${input.note}`, channels: ["In-app inbox"] });
      return { state: "Declined", fields: [["Decision", "Declined"], ["The mark", "Unchanged"]] };
    }
    if (row.reachedParent && !second) {
      await prisma.scoreCorrection.updateMany({ where: { id: { in: ids } }, data: { status: "IN_REVIEW", stepOneById: session.userId, stepOneAt: stamp, stepOneNote: input.note ?? null } });
      await this.audit(session, AuditAction.APPROVE, id, { summary: `Score correction · first step agreed${selfPass ? " · self-approved under exception" : ""}`, selfPass, ...(input.note ? { reason: input.note } : {}) });
      return { state: "In review", fields: [["First step", "Agreed"], ["Next", "The Principal decides — the result has already reached a family"]] };
    }
    const term = await this.term(session.schoolId);
    const arm = await loadArm(session.schoolId, term, row.classId);
    const subject = arm?.subjects.find((entry) => entry.subjectId === row.subjectId);
    if (!arm || !subject) throw new BadRequestException("The sheet this correction was about no longer exists.");
    const before = personAverage(arm, row.studentId);
    // A child who joined late may have no result sheet yet; the marks need one to belong to.
    const resultSheet = await prisma.resultSheet.upsert({ where: { studentId_termId: { studentId: row.studentId, termId: row.termId } }, create: { schoolId: session.schoolId, studentId: row.studentId, termId: row.termId, classId: row.classId, createdById: session.userId, status: "DRAFT" }, update: {} });
    const absences = { ...((subject.sheet?.absences ?? {}) as Record<string, string[]>) };
    let gone = new Set(absences[row.studentId] ?? []);
    const writes: Prisma.PrismaPromise<unknown>[] = [];
    for (const entry of group) {
      const column = subject.columns.find((candidate) => candidate.id === entry.componentId);
      const existing = await prisma.scoreEntry.findFirst({ where: { schoolId: session.schoolId, studentId: entry.studentId, subjectId: entry.subjectId, assessmentComponentId: entry.componentId, resultSheetId: resultSheet.id } });
      if (entry.toScore < 0) {
        if (existing) writes.push(prisma.scoreEntry.delete({ where: { id: existing.id } }));
        gone.add(column?.key ?? "");
        continue;
      }
      writes.push(existing
        ? prisma.scoreEntry.update({ where: { id: existing.id }, data: { score: entry.toScore, recordedAt: stamp } })
        : prisma.scoreEntry.create({ data: { schoolId: session.schoolId, studentId: entry.studentId, resultSheetId: resultSheet.id, subjectId: entry.subjectId, assessmentComponentId: entry.componentId, enteredById: entry.requestedById, score: entry.toScore, maxScore: column?.max ?? 100, isDraft: false, submittedAt: stamp } }));
      if (column) gone = new Set([...gone].filter((key) => key !== column.key));
    }
    const nowAbsent = [...gone];
    if (nowAbsent.join("|") !== (absences[row.studentId] ?? []).join("|")) writes.push(prisma.scoreSheet.update({ where: { id: subject.sheet?.id as string }, data: { absences: { ...absences, [row.studentId]: nowAbsent } as Prisma.InputJsonValue } }));
    writes.push(prisma.scoreCorrection.updateMany({ where: { id: { in: ids } }, data: { status: "APPROVED", decidedById: session.userId, decidedAt: stamp, decisionNote: input.note ?? null } }));
    await prisma.$transaction(writes);
    await syncResultSheets(session.schoolId, term, row.classId, session.userId);
    const after = await loadArm(session.schoolId, term, row.classId);
    const now = after ? personAverage(after, row.studentId) : before;
    let told = 0;
    let issued: number | null = null;
    if (row.reachedParent) {
      /* the card the family holds is revised beside the original, never replaced, and they are told why */
      const reissued = await this.cards.reissue(session.schoolId, session.userId, row.studentId, row.termId, `${subject.name} · ${row.reasonCode === LATE_REASON ? "marks added" : `${row.componentName} corrected`} — ${row.explanation}`);
      told = reissued?.told ?? 0;
      issued = reissued?.revision ?? null;
      if (issued) await prisma.scoreCorrection.updateMany({ where: { id: { in: ids } }, data: { revision: issued } });
    }
    /* every other card whose places this moved is revised too, so no two cards of the class contradict each other */
    const revised: Moved[] = [];
    if (after) {
      const published = await this.holdingCards(session.schoolId, row.termId, after);
      const movedNow = new Set(movedBy(arm, after, published, row.studentId).map((entry) => entry.student));
      for (const studentId of published) {
        if (studentId === row.studentId) continue;
        const result = await this.cards.reposition(session.schoolId, session.userId, studentId, row.termId, placesOf(after, studentId), movedNow.has(studentId), "Positions in the class changed after another pupil's mark was corrected.");
        if (!result) continue;
        revised.push({ student: studentId, name: result.name, changes: result.changes });
        told += result.told;
      }
    }
    await prisma.scoreCorrection.updateMany({ where: { id: { in: ids } }, data: { effect: { avgBefore: before.average, avgAfter: now.average, posBefore: before.pos, posAfter: now.pos, moved: revised } as unknown as Prisma.InputJsonValue } });
    await this.audit(session, AuditAction.APPROVE, id, { summary: `Score correction approved · ${subject.name} · ${asked}`, revision: issued, selfPass, ...(input.note ? { reason: input.note } : {}) });
    return { state: "Approved", fields: [["The mark", asked], ["Average", `${before.average ?? "—"} → ${now.average ?? "—"}`], ["Position", `${before.pos ? ordinal(before.pos) : "—"} → ${now.pos ? ordinal(now.pos) : "—"}`], ...(row.reachedParent ? [["Revision", `Revision ${issued ?? "—"} issued · ${told} ${told === 1 ? "family" : "families"} told · the earlier version is kept`]] : []), ...(revised.length ? [["Other cards revised", `${revised.length} · places moved: ${movedLine(revised)}`]] : [])] };
  }
}
