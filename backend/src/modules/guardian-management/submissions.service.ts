import { roleWords } from "../../../../src/lib/auth/roles";
import { smsSegments } from "../../../../src/lib/messaging/merge";
import { REVIEWER_ROLES } from "./submission-intake";
import { acceptedWords, admitCollector, type CollectorRequest } from "../../common/collectors";
import { proofBytes } from "../../common/family-proof";
import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { TEACHING_ROLES, refuseTeaching } from "../../common/teaching-scope";
import { AuditAction, Prisma } from "@prisma/client";
import { z } from "zod";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { ConfigStore } from "../staff-access/staff-access.shared";
import { currentTerm, daysSince, fullName } from "../student-records/records.shared";
import { notifyGuardian } from "./guardians.shared";
import { bookMeeting, remindMeetings } from "./meetings";
import { openSubmission, submissionTypes } from "./submission-intake";

/**
 * Everything families have sent in, with an owner, a state and an age. Which submissions a
 * school accepts, how fast it promises to answer and who reviews each is the school's own list.
 */

const channelsFor = (tell: boolean | string) => (tell === false || tell === "none" || tell === "false" ? [] : tell === "app" ? ["In-app"] : ["In-app", "SMS"]);
const outcomeMessage = (type: string, declined: boolean, outcome: string) => `The school has ${declined ? "declined" : "resolved"} your ${type.toLowerCase()}: ${outcome}`;

export type SubmissionType = { name: string; target: number; reviewer: string; accepted: boolean };

export const SUBMISSION_DEFAULTS: SubmissionType[] = [
  { name: "Absence explanation", target: 2, reviewer: "Form master", accepted: true },
  { name: "Collection change", target: 1, reviewer: "Form master", accepted: true },
  { name: "Contact update", target: 3, reviewer: "Registrar", accepted: true },
  { name: "Record correction", target: 5, reviewer: "Registrar", accepted: true },
  { name: "Result query", target: 3, reviewer: "Exam Officer", accepted: true },
  { name: "Fee query", target: 5, reviewer: "Bursar", accepted: true },
  { name: "Meeting request", target: 5, reviewer: "Form master", accepted: true },
  { name: "General question", target: 3, reviewer: "Registrar", accepted: true },
  { name: "Data copy request", target: 10, reviewer: "Registrar", accepted: true },
  { name: "Consent action", target: 0, reviewer: "Handled in person", accepted: false },
  { name: "Withdrawal notice", target: 0, reviewer: "Handled in person", accepted: false }
];

const logSchema = z.object({
  guardian: z.union([z.string(), z.array(z.string())]).transform((value) => (Array.isArray(value) ? value[0] : value)),
  child: z.union([z.string(), z.array(z.string())]).optional().transform((value) => (Array.isArray(value) ? value[0] : value)),
  type: z.string().min(1, "Choose the type."),
  detail: z.string().trim().min(8, "Say what the family wrote."),
  channel: z.string().default("In person"),
  owner: z.string().optional()
});

const resolveSchema = z.object({ decision: z.string().default("Resolved"), outcome: z.string().trim().min(4, "Record the outcome — an item cannot be closed without one."), /* "none", "app" or "sms"; an older true or false still means told by both, or not told. */
  tell: z.union([z.boolean(), z.string()]).default("app"), meetingDate: z.string().optional(), meetingTime: z.string().optional(), meetingPlace: z.string().trim().optional(), attendee: z.string().optional() });

const stateLabel = (state: string) => (state === "IN_PROGRESS" ? "In progress" : state.charAt(0) + state.slice(1).toLowerCase());

@Injectable()
export class SubmissionsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SubmissionsService.name);
  private timer?: NodeJS.Timeout;

  onModuleInit() {
    this.timer = setInterval(() => void remindMeetings().catch((error) => this.logger.error(error)), Number(process.env.MEETING_REMINDER_SECONDS || 900) * 1000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private types(schoolId: string) {
    return new ConfigStore(schoolId, "submission-types");
  }

  private typeList(schoolId: string): Promise<SubmissionType[]> {
    return submissionTypes(schoolId);
  }

  private async audit(session: SessionPayload, action: AuditAction, entityId: string, metadata?: Prisma.InputJsonValue) {
    await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action, entityType: "GuardianSubmission", entityId, metadata } });
  }

  async overview(session: SessionPayload) {
    await refuseTeaching(session, "Guardians → Submissions");
    const schoolId = session.schoolId;
    const [rows, types, term] = await Promise.all([
      prisma.guardianSubmission.findMany({ where: { schoolId }, include: { guardian: { select: { firstName: true, lastName: true } }, student: { select: { firstName: true, lastName: true, admissionNumber: true } }, proof: { select: { name: true, sizeBytes: true } } }, orderBy: { createdAt: "desc" } }),
      this.typeList(schoolId),
      currentTerm(schoolId)
    ]);
    const target = (type: string) => types.find((entry) => entry.name === type)?.target ?? 3;
    const items = rows.map((row) => {
      const days = daysSince(row.createdAt);
      const open = row.state !== "RESOLVED" && row.state !== "DECLINED";
      const sla = target(row.type);
      return {
        id: row.id,
        type: row.type,
        family: fullName(row.guardian),
        child: row.student ? fullName(row.student) : null,
        detail: row.detail,
        owner: row.ownerName ?? "Nobody yet",
        ownerRole: row.ownerRole ?? "",
        state: open && sla && days > sla ? "Overdue" : stateLabel(row.state),
        open,
        overdue: open && Boolean(sla) && days > sla,
        age: open ? `${days} ${days === 1 ? "day" : "days"} · SLA ${sla}` : "—",
        days,
        sla,
        outcome: row.outcome,
        channel: row.channel,
        /** What the family photographed to back it up: its name and size, never the bytes. */
        proof: row.proof ? { name: row.proof.name, size: row.proof.sizeBytes } : null,
        at: row.createdAt.toISOString(),
        resolvedAt: row.resolvedAt?.toISOString() ?? null
      };
    });
    const attendees = await prisma.user.findMany({
      where: { schoolId, deletedAt: null, isActive: true, staffProfile: { isNot: null } },
      select: { id: true, firstName: true, lastName: true },
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }],
    });
    // A reviewing role nobody holds is not where anything goes: the table says who takes it instead.
    const unfilled = new Set<string>();
    for (const [reviewer, roles] of Object.entries(REVIEWER_ROLES)) {
      if (reviewer !== "Form master" && !(await prisma.user.count({ where: { schoolId, isActive: true, deletedAt: null, role: { in: roles as never[] } } }))) unfilled.add(reviewer);
    }
    const open = items.filter((item) => item.open);
    const resolved = rows.filter((row) => row.resolvedAt && (!term || row.resolvedAt >= term.startDate));
    const spans = resolved.map((row) => ((row.resolvedAt as Date).getTime() - row.createdAt.getTime()) / 86_400_000).sort((a, b) => a - b);
    const median = spans.length ? spans[Math.floor(spans.length / 2)] : null;
    return {
      items,
      attendees: attendees.map((person) => ({ userId: person.id, name: fullName(person) })),
      totals: { open: open.length, overdue: open.filter((item) => item.overdue).length, resolved: resolved.length, median: median === null ? null : Math.round(median * 10) / 10, all: items.length },
      levels: types.map((type) => ({ ...type, reviewer: unfilled.has(type.reviewer) ? `School Owner · no ${type.reviewer} yet` : type.reviewer, open: open.filter((item) => item.type === type.name).length, overdue: open.filter((item) => item.type === type.name && item.overdue).length })),
      types: types.filter((type) => type.accepted).map((type) => type.name)
    };
  }

  async options(session: SessionPayload) {
    const schoolId = session.schoolId;
    const [guardians, types] = await Promise.all([
      prisma.guardian.findMany({ where: { schoolId, mergedIntoId: null, students: { some: {} } }, include: { students: { include: { student: { select: { id: true, firstName: true, lastName: true } } } } }, orderBy: [{ lastName: "asc" }, { firstName: "asc" }], take: 400 }),
      this.typeList(schoolId)
    ]);
    return { guardians: guardians.map((guardian) => ({ id: guardian.id, name: fullName(guardian), phone: guardian.phone, children: guardian.students.map((link) => ({ id: link.studentId, name: fullName(link.student) })) })), types: types.filter((type) => type.accepted).map((type) => type.name) };
  }

  /** The paper a family attached, read by the office that has the submission and nobody else's. */
  async proof(session: SessionPayload, id: string) {
    const row = await prisma.submissionProof.findFirst({ where: { submissionId: id, submission: { schoolId: session.schoolId } } });
    const file = row ? proofBytes(row) : null;
    if (!file) throw new NotFoundException("Nothing is attached to that submission.");
    return file;
  }

  /** Staff log what a family told them in person or on the phone, so it has an owner and a clock like any other. */
  async log(session: SessionPayload, body: unknown) {
    const input = logSchema.parse(body);
    const made = await openSubmission(session.schoolId, { guardianId: input.guardian, childId: input.child, type: input.type, detail: input.detail, channel: input.channel, owner: input.owner });
    await this.audit(session, AuditAction.CREATE, made.id, { summary: `Submission logged · ${made.type}` });
    return { id: made.id, owner: made.owner };
  }

  /** What telling the family will do, asked for before the outcome is recorded: the channel, whether it can reach them, and the credit. */
  async outlook(session: SessionPayload, id: string, body: unknown) {
    const input = z.object({ decision: z.string().default("Resolved"), outcome: z.string().default(""), tell: z.union([z.boolean(), z.string()]).default("app") }).parse(body);
    const row = await prisma.guardianSubmission.findFirst({ where: { id, schoolId: session.schoolId }, include: { guardian: true } });
    if (!row) throw new NotFoundException("That submission does not exist.");
    const channels = input.decision.startsWith("In progress") ? [] : channelsFor(input.tell);
    const sms = channels.includes("SMS");
    const reaches = sms && row.guardian.canReceiveSms && Boolean(row.guardian.phone);
    const parts = smsSegments(outcomeMessage(row.type, input.decision.startsWith("Declin"), input.outcome.trim()));
    return {
      facts: [
        ["The family is told", !channels.length ? "Not told" : sms ? "In-app and SMS" : "In-app only", !channels.length ? undefined : row.guardian.userId ? "In-app reaches their portal" : "They have no portal account, so in-app cannot reach them"],
        ["SMS cost", !sms ? "No credit used" : !reaches ? "No credit used" : `${parts} message credit${parts === 1 ? "" : "s"}`, !sms ? undefined : !reaches ? "No SMS can go: there is no number, or they do not take SMS" : "A meeting time added on saving can make the message longer"],
      ],
      canSend: true,
      note: "",
    };
  }

  async resolve(session: SessionPayload, id: string, body: unknown) {
    // The office's queue is decided by the office. A teacher decides what is routed to them from their own screen, which checks which is which.
    if (TEACHING_ROLES.has(session.role)) throw new ForbiddenException("The office decides this submission. You can decide the ones sent to a form master, under your own Submissions.");
    const input = resolveSchema.parse(body);
    const schoolId = session.schoolId;
    const row = await prisma.guardianSubmission.findFirst({ where: { id, schoolId } });
    if (!row) throw new NotFoundException("That submission does not exist.");
    if (row.state === "RESOLVED" || row.state === "DECLINED") throw new BadRequestException("That submission is already closed.");
    const state = input.decision.startsWith("Declin") ? "DECLINED" : input.decision.startsWith("In progress") ? "IN_PROGRESS" : "RESOLVED";
    // Resolving a request to add someone who may collect is what adds them: closing it without that would tell the family yes and leave the gate unchanged.
    let outcome = input.outcome;
    if (state === "RESOLVED" && row.type === "Collection change") {
      const who = (row.payload ?? {}) as CollectorRequest;
      if (!row.studentId || !who.name || !who.phone) throw new BadRequestException("This request does not say who will collect, so there is nobody to add. Decline it, or ask the family to send it again with a name and a number.");
      const admitted = await admitCollector({ schoolId, studentId: row.studentId, guardianId: row.guardianId, request: who, addedById: session.userId });
      // The family is told whether the person may collect yet: a named adult with no photograph on file is on the list but not authorised.
      outcome = `${input.outcome} · ${acceptedWords(who, admitted.added && admitted.photographOnFile)}`;
    }
    // A meeting that is agreed is booked, not only written down: it shows to the family under their meetings.
    if (state === "RESOLVED" && row.type === "Meeting request" && (input.meetingDate || input.decision.startsWith("Book"))) {
      outcome = `${input.outcome} · ${await bookMeeting(session, row, { date: input.meetingDate, time: input.meetingTime, place: input.meetingPlace, attendee: input.attendee })}`;
    }
    // Whoever closes it is who had it, so the family reads a name and never "not yet with anyone" beside a closed request.
    const closer = row.ownerUserId ? null : await prisma.user.findUnique({ where: { id: session.userId }, select: { firstName: true, lastName: true, role: true } });
    await prisma.guardianSubmission.update({ where: { id }, data: { state, outcome, resolvedAt: state === "IN_PROGRESS" ? null : new Date(), ownerUserId: row.ownerUserId ?? session.userId, ...(closer ? { ownerName: fullName(closer), ownerRole: roleWords(closer.role) } : {}) } });
    const channels = channelsFor(input.tell);
    if (channels.length && state !== "IN_PROGRESS") await notifyGuardian(schoolId, row.guardianId, `About your ${row.type.toLowerCase()}`, outcomeMessage(row.type, state === "DECLINED", outcome), channels);
    await this.audit(session, AuditAction.UPDATE, id, { summary: `Submission ${state.toLowerCase()} · ${row.type}`, outcome });
    return { id, state };
  }

  async assign(session: SessionPayload, id: string, body: unknown) {
    await refuseTeaching(session, "Assigning a submission");
    const input = z.object({ owner: z.string().min(1, "Choose who owns it.") }).parse(body);
    const row = await prisma.guardianSubmission.findFirst({ where: { id, schoolId: session.schoolId } });
    if (!row) throw new NotFoundException("That submission does not exist.");
    const owner = await prisma.user.findFirst({ where: { id: input.owner, schoolId: session.schoolId }, select: { id: true, firstName: true, lastName: true, role: true } });
    if (!owner) throw new BadRequestException("That person is not on the staff.");
    await prisma.guardianSubmission.update({ where: { id }, data: { ownerUserId: owner.id, ownerName: fullName(owner), state: row.state === "NEW" ? "ASSIGNED" : row.state } });
    await this.audit(session, AuditAction.UPDATE, id, { summary: `Submission assigned · ${fullName(owner)}` });
    return { id };
  }
}
