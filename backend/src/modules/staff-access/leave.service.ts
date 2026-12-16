import { sayWhoDecides } from "../../common/who-decides";
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditAction, Prisma, UserRole } from "@prisma/client";
import { z } from "zod";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { LEAVE_TYPE_DEFAULTS, type LeaveTypePolicy } from "../../../../src/lib/modules/staff-policy";
import type { FlowStageData } from "../../../../src/lib/modules/staff-flows";
import { notifyStaff, today } from "../attendance-management/attendance.shared";
import { FlowsService } from "./flows.service";
import { fullName, store, templateName } from "./staff-access.shared";
import { formatDay } from "../../common/date-format";
import { flag } from "../../../../src/lib/domain/flag";

/**
 * Leave is a sequence, not a form: a request, the people who decide it in order, the cover that
 * has to exist before it is granted, and what it does to pay. The sequence is the school's own
 * (Flows); the terms of each type are the school's own (leave types).
 */

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const typeSchema = z.object({
  name: z.string().trim().min(2, "Name the leave type."),
  entitlement: z.preprocess((value) => (value === "" || value === null || value === undefined ? null : value), z.coerce.number().min(0).nullable()),
  unit: z.string().default("Working days"),
  accrual: z.string().default("Accrues monthly"),
  carry: z.string().default("None"),
  pay: z.string().default("Paid in full"),
  evidence: z.string().default("Not required"),
  decides: z.string().default("The school default · cover, Principal, Proprietor"),
  threshold: z.preprocess((value) => (value === "" || value === null || value === undefined ? null : value), z.coerce.number().min(0).nullable()),
  notice: z.string().default("14 days"),
  restricted: z.array(z.string()).default([]),
  coverRequired: flag().default(true),
  halfDays: flag().default(false),
  statutory: flag().default(true),
  visible: flag().default(true),
  who: z.string().default("All staff"),
  from: z.string().default("From day one")
});

const OWNERS = new Set<string>(["SCHOOL_OWNER", "PROPRIETOR"]);

type RequestRow = Awaited<ReturnType<LeaveService["loadRequests"]>>[number];

/** A request still waiting once its days have begun needs a decision now, not another escalation. */
export function overtaken(request: { startDate: Date; endDate: Date }, now = new Date()): { short: string; line: string } | null {
  const day = (value: Date) => value.toISOString().slice(0, 10);
  if (day(request.endDate) < day(now)) return { short: "dates passed", line: "Its dates have passed — approve or decline it" };
  return day(request.startDate) <= day(now) ? { short: "already started", line: "The leave has started — approve or decline it now" } : null;
}

/**
 * Who could really cover a person's classes while they are away.
 *
 * The page has always said cover is read from the timetable, and it was not: it was a name typed
 * into a box, so a school could "arrange" cover with somebody who is teaching elsewhere that period.
 * This reads the requester's own published periods on the weekdays the leave spans and offers the
 * teaching staff who are free in every one of them — with whoever already teaches the same subjects
 * listed first, because they are the people who can actually take the lesson.
 */
export async function coverCandidates(schoolId: string, request: { staffId: string; startDate: Date; endDate: Date }): Promise<string[]> {
  const staff = await prisma.staffProfile.findUnique({ where: { id: request.staffId }, select: { userId: true } });
  if (!staff) return [];

  // The weekdays the leave actually falls on, ISO 1–7, so a Monday-to-Wednesday absence does not free up a Friday.
  const days = new Set<number>();
  for (let at = new Date(request.startDate); at <= request.endDate && days.size < 7; at.setUTCDate(at.getUTCDate() + 1)) {
    days.add(at.getUTCDay() === 0 ? 7 : at.getUTCDay());
  }
  if (!days.size) return [];

  const theirs = await prisma.timetableEntry.findMany({
    where: { schoolId, teacherId: staff.userId, dayOfWeek: { in: [...days] }, slotType: "lesson" },
    select: { dayOfWeek: true, periodNumber: true, subjectId: true },
  });
  if (!theirs.length) return [];

  const slots = theirs.map((entry) => `${entry.dayOfWeek}:${entry.periodNumber}`);
  const subjects = new Set(theirs.map((entry) => entry.subjectId).filter((id): id is string => Boolean(id)));

  const others = await prisma.user.findMany({
    where: { schoolId, isActive: true, deletedAt: null, id: { not: staff.userId }, staffProfile: { isNot: null } },
    select: { id: true, firstName: true, lastName: true, preferredName: true },
    orderBy: { firstName: "asc" },
  });
  if (!others.length) return [];

  const busy = await prisma.timetableEntry.findMany({
    where: { schoolId, teacherId: { in: others.map((person) => person.id) }, dayOfWeek: { in: [...days] }, slotType: "lesson" },
    select: { teacherId: true, dayOfWeek: true, periodNumber: true, subjectId: true },
  });
  const taken = new Map<string, Set<string>>();
  const teaches = new Map<string, Set<string>>();
  for (const entry of busy) {
    if (!entry.teacherId) continue;
    if (!taken.has(entry.teacherId)) taken.set(entry.teacherId, new Set());
    taken.get(entry.teacherId)!.add(`${entry.dayOfWeek}:${entry.periodNumber}`);
    if (entry.subjectId) {
      if (!teaches.has(entry.teacherId)) teaches.set(entry.teacherId, new Set());
      teaches.get(entry.teacherId)!.add(entry.subjectId);
    }
  }

  const free = others.filter((person) => {
    const mine = taken.get(person.id);
    return !mine || slots.every((slot) => !mine.has(slot));
  });
  const knows = (id: string) => Array.from(teaches.get(id) ?? []).some((subjectId) => subjects.has(subjectId));
  return free
    .sort((a, b) => Number(knows(b.id)) - Number(knows(a.id)))
    .map((person) => {
      const name = person.preferredName?.trim() || [person.firstName, person.lastName].filter(Boolean).join(" ");
      return knows(person.id) ? `${name} · teaches the same subject` : name;
    });
}

@Injectable()
export class LeaveService {
  constructor(private readonly flows: FlowsService) {}

  async ok<T>(dataPromise: Promise<T>, message?: string) {
    return { ok: true, success: true, ...(message ? { message } : {}), data: await dataPromise };
  }

  private async audit(session: SessionPayload, action: AuditAction, entityType: string, entityId: string, metadata?: Prisma.InputJsonValue) {
    await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action, entityType, entityId, metadata } });
  }

  /* ───────────────────────── leave types ───────────────────────── */

  async types(schoolId: string): Promise<Array<LeaveTypePolicy & { code: string }>> {
    const leaveStore = store(schoolId, "leave-types");
    let rows = await leaveStore.list<LeaveTypePolicy>();
    if (!rows.length) {
      // A new school starts from the usual types; from here on they are its own to change.
      for (const [index, item] of LEAVE_TYPE_DEFAULTS.entries()) await leaveStore.put(slug(item.name), item.name, item, index);
      rows = await leaveStore.list<LeaveTypePolicy>();
    }
    return rows.map((row) => ({ ...row.data, code: row.code ?? slug(row.name) }));
  }

  async saveType(session: SessionPayload, code: string | null, body: unknown) {
    const input = typeSchema.parse(body);
    const leaveStore = store(session.schoolId, "leave-types");
    const existing = await this.types(session.schoolId);
    const key = code ?? slug(input.name);
    if (!code && existing.some((item) => item.code === key)) throw new BadRequestException(`${input.name} already exists.`);
    const per = input.unit === "No ceiling" ? "" : existing.find((item) => item.code === key)?.per ?? "a session";
    const data: LeaveTypePolicy = { ...input, unit: input.unit as LeaveTypePolicy["unit"], pay: input.pay as LeaveTypePolicy["pay"], per };
    await leaveStore.put(key, input.name, data, existing.findIndex((item) => item.code === key) >= 0 ? existing.findIndex((item) => item.code === key) : existing.length);
    await this.audit(session, code ? AuditAction.UPDATE : AuditAction.CREATE, "LeaveType", key, { summary: `Leave type ${code ? "changed" : "created"} · ${input.name}` });
    return { code: key };
  }

  async deleteType(session: SessionPayload, code: string) {
    const existing = (await this.types(session.schoolId)).find((item) => item.code === code);
    if (!existing) throw new NotFoundException("That leave type does not exist.");
    const used = await prisma.leaveRequest.count({ where: { schoolId: session.schoolId, type: existing.name } });
    if (used) throw new BadRequestException(`${used} ${used === 1 ? "request has" : "requests have"} been made under ${existing.name}. Hide it from staff instead, so the register keeps its history.`);
    await store(session.schoolId, "leave-types").remove(code);
    await this.audit(session, AuditAction.DELETE, "LeaveType", code, { summary: `Leave type deleted · ${existing.name}` });
    return { code };
  }

  /* ───────────────────────── who decides what ───────────────────────── */

  private applicable(stages: FlowStageData[], request: { days: number | null; type: string }, types: LeaveTypePolicy[]): FlowStageData[] {
    const days = request.days ?? 0;
    const unpaid = /Unpaid/.test(types.find((item) => item.name === request.type)?.pay ?? "");
    return stages.filter((stage) => {
      if (stage.scope === "Above 10 days") return days > 10;
      if (stage.scope === "Up to 10 days, in term time") return days <= 10;
      if (stage.scope === "Unpaid leave") return unpaid;
      if (stage.scope === "Maternity and paternity") return /Maternity|Paternity/.test(request.type);
      return true;
    });
  }

  private holds(stage: FlowStageData, session: SessionPayload, staffSupervisor: string | null): boolean {
    const role = session.role as string;
    if (OWNERS.has(role)) return true;
    switch (stage.who) {
      case "The head of department":
        return role === "HEAD_OF_DEPARTMENT" || role === "PRINCIPAL";
      case "The Principal":
        return role === "PRINCIPAL";
      case "The Proprietor":
        return false;
      case "Their line manager":
        return staffSupervisor === session.userId || role === "PRINCIPAL";
      case "The Bursar":
        return role === "BURSAR";
      case "The Exam Officer":
        return role === "EXAM_OFFICER";
      case "The school administrator":
        return role === "ADMIN_OFFICER" || role === "SCHOOL_ADMIN";
      default:
        return false;
    }
  }

  /* ───────────────────────── the register ───────────────────────── */

  async loadRequests(schoolId: string) {
    return prisma.leaveRequest.findMany({ where: { schoolId }, include: { staff: { include: { user: true, department: { select: { name: true } } } } }, orderBy: [{ startDate: "desc" }] });
  }

  private label(date: Date, end: Date) {
    const f = (value: Date, year: boolean) => formatDay(value, { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}) });
    const sameDay = date.toDateString() === end.toDateString();
    return sameDay ? f(date, true) : `${f(date, false)} – ${f(end, true)}`;
  }

  private workingDays(from: Date, to: Date) {
    let count = 0;
    for (let cursor = new Date(from); cursor <= to; cursor = new Date(cursor.getTime() + 86_400_000)) if (cursor.getDay() !== 0 && cursor.getDay() !== 6) count += 1;
    return count;
  }

  async overview(session: SessionPayload) {
    const schoolId = session.schoolId;
    const [types, stages, requests, sessionRow] = await Promise.all([
      this.types(schoolId),
      this.flows.stages(schoolId, "leave"),
      this.loadRequests(schoolId),
      prisma.academicSession.findFirst({ where: { schoolId, isCurrent: true } })
    ]);
    const now = new Date();
    // A teacher who reported herself absent this morning is away today whether or not a leave request exists for it.
    const reportedRows = await prisma.staffAbsence.findMany({ where: { schoolId, day: today() }, select: { userId: true }, take: 200 });
    const reportedIds = new Set(reportedRows.map((row) => row.userId));
    const reported = (await prisma.user.findMany({ where: { id: { in: [...reportedIds] } }, select: { firstName: true, lastName: true } })).map((user) => ({ user }));
    const policy = new Map(types.map((item) => [item.name, item]));
    const inSession = requests.filter((request) => !sessionRow || (request.startDate >= sessionRow.startDate && request.startDate <= sessionRow.endDate));

    const rows = requests.map((request) => {
      const flow = this.applicable(stages, request, types);
      const current = flow.find((item) => item.name === request.stage) ?? flow[0] ?? null;
      const position = current ? flow.indexOf(current) : 0;
      const supervisor = request.staff.supervisorId;
      const mine = request.status === "PENDING" && request.staff.userId !== session.userId && Boolean(current) && this.holds(current as FlowStageData, session, supervisor);
      const taken = request.status === "APPROVED" && request.endDate < now;
      const status = request.status === "REJECTED" ? "Declined" : request.status === "APPROVED" ? (taken ? "Taken" : "Approved") : position === 0 ? "Waiting" : "In sequence";
      const holder = mine ? "With you" : current ? `With ${current.who.replace(/^The /, "the ")}` : "No stage";
      const sequence = request.status === "PENDING" ? `${holder}${overtaken(request) ? ` · ${overtaken(request)!.short}` : ""}` : "Complete";
      const type = policy.get(request.type);
      return {
        id: request.id,
        staffId: request.staffId,
        userId: request.staff.userId,
        name: fullName(request.staff.user),
        role: templateName(request.staff.user.role),
        department: request.staff.department?.name ?? "No department",
        type: request.type,
        pay: type?.pay ?? "Paid in full",
        startDate: request.startDate.toISOString(),
        endDate: request.endDate.toISOString(),
        dates: this.label(request.startDate, request.endDate),
        days: request.days ?? this.workingDays(request.startDate, request.endDate),
        cover: request.cover ?? (request.coverState === "Not needed" ? "No cover needed" : "Not arranged"),
        // A name against the cover is cover arranged, whatever state an older request was stored with.
        coverState: request.cover && request.coverState === "Not arranged" ? "Arranged" : request.coverState,
        stage: current?.name ?? null,
        stageWho: current?.who ?? null,
        stageDoes: current?.does ?? null,
        sequence,
        status,
        mine,
        source: request.source,
        reason: request.reason,
        decisionNote: request.decisionNote,
        createdAt: request.createdAt.toISOString(),
        coverRequired: type?.coverRequired ?? true
      };
    });

    const used = new Map<string, Map<string, number>>();
    for (const request of inSession.filter((item) => item.status === "APPROVED")) {
      const map = used.get(request.staffId) ?? new Map<string, number>();
      map.set(request.type, (map.get(request.type) ?? 0) + (request.days ?? this.workingDays(request.startDate, request.endDate)));
      used.set(request.staffId, map);
    }
    const staff = await prisma.staffProfile.findMany({ where: { schoolId, user: { deletedAt: null, accountStatus: { not: "INACTIVE" } } }, include: { user: true, department: { select: { name: true } } }, orderBy: { user: { firstName: "asc" } } });
    const entitlementFor = (name: string) => policy.get(name)?.entitlement ?? null;
    const balances = staff
      .filter((profile) => !/PARENT|STUDENT/.test(profile.user.role))
      .map((profile) => {
        const map = used.get(profile.id) ?? new Map<string, number>();
        const away = reportedIds.has(profile.userId) || rows.some((row) => row.staffId === profile.id && row.status !== "Declined" && row.status !== "Waiting" && row.status !== "In sequence" && new Date(row.startDate) <= now && new Date(row.endDate) >= now);
        return {
          id: profile.id,
          name: fullName(profile.user),
          role: templateName(profile.user.role),
          department: profile.department?.name ?? "No department",
          annual: { used: map.get("Annual leave") ?? 0, of: entitlementFor("Annual leave") },
          sick: { used: map.get("Sick leave") ?? 0, of: entitlementFor("Sick leave") },
          other: Array.from(map.entries()).filter(([name]) => name !== "Annual leave" && name !== "Sick leave").reduce((sum, [, value]) => sum + value, 0),
          total: Array.from(map.values()).reduce((sum, value) => sum + value, 0),
          away
        };
      });

    const waiting = rows.filter((row) => row.mine);
    const awayToday = rows.filter((row) => row.status !== "Declined" && row.status !== "Waiting" && row.status !== "In sequence" && new Date(row.startDate) <= now && new Date(row.endDate) >= now);
    const noCover = rows.filter((row) => (row.status === "Waiting" || row.status === "In sequence") && row.coverState === "Not arranged" && row.coverRequired);
    const decided = inSession.filter((item) => item.status === "APPROVED");
    const lost = decided.reduce((sum, item) => sum + Math.min(item.days ?? this.workingDays(item.startDate, item.endDate), this.workingDays(item.startDate, item.endDate)), 0);
    const annualCap = entitlementFor("Annual leave");
    const annualUsed = balances.reduce((sum, row) => sum + row.annual.used, 0);
    const oldest = waiting.reduce<Date | null>((min, row) => (!min || new Date(row.createdAt) < min ? new Date(row.createdAt) : min), null);
    return {
      session: sessionRow ? sessionRow.name : null,
      types: types.map((type) => ({ ...type, requests: requests.filter((request) => request.type === type.name).length })),
      stages,
      rows,
      balances,
      kpis: {
        awayToday: new Set([...awayToday.map((row) => row.name), ...reported.map((row) => fullName(row.user))]).size,
        awayNames: [...new Set([...awayToday.map((row) => row.name), ...reported.map((row) => fullName(row.user))])],
        waiting: waiting.length,
        oldestDays: oldest ? Math.floor((now.getTime() - oldest.getTime()) / 86_400_000) : 0,
        noCover: noCover.length,
        lost,
        annualUsedPct: annualCap && staff.length ? Math.round((annualUsed / (annualCap * staff.length)) * 100) : null,
        staff: staff.length
      }
    };
  }

  /* ───────────────────────── deciding ───────────────────────── */

  async decide(session: SessionPayload, id: string, body: unknown) {
    const input = z.object({ decision: z.enum(["approve", "decline", "return"]), note: z.string().trim().optional(), cover: z.string().trim().optional() }).parse(body);
    const [stages, types, request] = await Promise.all([
      this.flows.stages(session.schoolId, "leave"),
      this.types(session.schoolId),
      prisma.leaveRequest.findFirst({ where: { id, schoolId: session.schoolId }, include: { staff: { include: { user: true } } } })
    ]);
    if (!request) throw new NotFoundException("That request does not exist.");
    if (request.status !== "PENDING") throw new BadRequestException("That request has already been decided.");
    if (request.staff.userId === session.userId) throw new ForbiddenException("Nobody approves their own leave.");
    const flow = this.applicable(stages, request, types);
    if (!flow.length) throw new BadRequestException("No stage in the approval sequence applies to this request.");
    const current = flow.find((item) => item.name === request.stage) ?? flow[0];
    if (!this.holds(current, session, request.staff.supervisorId)) throw new ForbiddenException(`${current.name} sits with ${current.who.toLowerCase()}.`);
    if (input.decision !== "approve" && !input.note) throw new BadRequestException("A refusal or a return carries a reason the requester can read.");
    const policy = types.find((item) => item.name === request.type);

    const notifiedOnly = (does: string | undefined) => /Notified only|Comments only/.test(does ?? "");
    const confirmsCover = (stage: FlowStageData | undefined) => /Confirms cover only/.test(stage?.does ?? "");
    // Cover named here, or by the person asking, is cover arranged.
    const cover = input.cover || (confirmsCover(current) ? input.note : "") || request.cover || "";
    const arranged = cover ? { cover, coverState: "Arranged" } : {};
    const coverSettled = Boolean(cover) || request.coverState !== "Not arranged" || !policy?.coverRequired;

    // Nobody is asked twice for the same request: later stages that the same person holds are decided along with this one. A cover check
    // is passed that way only once its fact is settled, so it is asked for here rather than at a second visit.
    let position = flow.indexOf(current);
    const mineNext = () => position + 1 < flow.length && !notifiedOnly(flow[position + 1].does) && this.holds(flow[position + 1], session, request.staff.supervisorId);
    if (input.decision === "approve") {
      if (!coverSettled && confirmsCover(current) && mineNext()) throw new BadRequestException("Name who covers the classes, then approve: you hold the next stage too, so it is decided along with this one.");
      while (mineNext() && (coverSettled || !confirmsCover(flow[position + 1]))) position += 1;
    }
    const last = position === flow.length - 1 || notifiedOnly(flow[position + 1]?.does);
    const coverOnly = confirmsCover(flow[position]);

    if (input.decision === "decline") {
      await prisma.leaveRequest.update({ where: { id }, data: { status: "REJECTED", reviewedAt: new Date(), decisionNote: input.note, decidedById: session.userId, stage: current.name } });
    } else if (input.decision === "return") {
      await prisma.leaveRequest.update({ where: { id }, data: { stage: flow[0].name, decisionNote: `Returned: ${input.note}`, decidedById: session.userId } });
    } else {
      if (coverOnly && last) throw new BadRequestException("A cover check cannot grant the request; the sequence needs a stage that decides.");
      if (coverOnly) {
        await prisma.leaveRequest.update({ where: { id }, data: { ...arranged, stage: flow[position + 1].name, decisionNote: input.note ?? request.decisionNote, decidedById: session.userId } });
      } else if (last) {
        if (policy?.coverRequired && request.coverState === "Not arranged" && !cover) throw new BadRequestException("This kind of leave is granted only with cover. Name who covers, then approve.");
        await prisma.leaveRequest.update({ where: { id }, data: { ...arranged, status: "APPROVED", reviewedAt: new Date(), decisionNote: input.note ?? null, decidedById: session.userId, stage: flow[position].name } });
      } else {
        await prisma.leaveRequest.update({ where: { id }, data: { ...arranged, stage: flow[position + 1].name, decisionNote: input.note ?? null, decidedById: session.userId } });
      }
    }
    const advancedTo = input.decision === "approve" && (coverOnly || !last) ? flow[position + 1]?.name ?? null : null;
    // The person who asked hears the outcome — approved, declined or returned — with the reason, and it opens their assignments.
    if (!advancedTo) {
      const word = input.decision === "approve" ? "approved" : input.decision === "decline" ? "declined" : "returned to you";
      await notifyStaff(session.schoolId, session.userId, [request.staff.userId], { title: `Your leave was ${word}`, body: `${request.type} · ${request.startDate.toISOString().slice(0, 10)} to ${request.endDate.toISOString().slice(0, 10)}${input.note ? ` — ${input.note}` : ""}`, channels: ["In-app"], link: "/my-employment/leave" });
    }
    await this.audit(session, input.decision === "approve" ? AuditAction.APPROVE : AuditAction.UPDATE, "LeaveRequest", id, { summary: `Leave ${input.decision} · ${fullName(request.staff.user)} · ${request.type}`, note: input.note ?? null, stage: current.name });
    return { id, decision: input.decision, ...(advancedTo ? { state: `Sent on to ${advancedTo}`, done: { title: "Sent on", body: `Sent on to ${advancedTo}. It is not approved yet.` } } : {}) };
  }

  async decideMany(session: SessionPayload, body: unknown) {
    const input = z.object({ ids: z.array(z.string()).min(1, "Choose the requests."), decision: z.enum(["approve", "decline", "return"]), note: z.string().optional() }).parse(body);
    const done: string[] = [];
    const failed: string[] = [];
    for (const id of input.ids) {
      try {
        await this.decide(session, id, { decision: input.decision, note: input.note ?? (input.decision === "return" ? "Cover has to be arranged first." : undefined) });
        done.push(id);
      } catch (cause) {
        failed.push(cause instanceof Error ? cause.message : "A request could not be decided.");
      }
    }
    return { done: done.length, failed };
  }

  async record(session: SessionPayload, body: unknown) {
    const input = z
      .object({
        staff: z.string().min(1, "Choose whose leave it was."),
        type: z.string().min(1),
        first: z.string().min(1, "Give the first day."),
        last: z.string().min(1, "Give the last day."),
        days: z.coerce.number().positive("Give the working days."),
        why: z.string().trim().min(5, "Say why it was not requested first — an auditor reads this."),
        cover: z.string().default("Covered internally"),
        deduct: flag().default(true)
      })
      .parse(body);
    const profile = await prisma.staffProfile.findFirst({ where: { id: input.staff, schoolId: session.schoolId }, include: { user: true } });
    if (!profile) throw new NotFoundException("That person is not on the staff.");
    const from = new Date(input.first);
    const to = new Date(input.last);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to < from) throw new BadRequestException("The last day cannot come before the first.");
    const created = await prisma.leaveRequest.create({
      data: {
        schoolId: session.schoolId,
        staffId: profile.id,
        type: input.type,
        startDate: from,
        endDate: to,
        reason: input.why,
        status: "APPROVED",
        reviewedAt: new Date(),
        days: input.deduct ? input.days : 0,
        cover: /No cover was needed|uncovered/.test(input.cover) ? null : input.cover,
        coverState: /No cover was needed/.test(input.cover) ? "Not needed" : /uncovered/.test(input.cover) ? "Not arranged" : "Arranged",
        source: "RECORDED",
        decidedById: session.userId,
        decisionNote: input.deduct ? "Recorded after the fact" : "Recorded after the fact · not deducted from the balance"
      }
    });
    await this.audit(session, AuditAction.CREATE, "LeaveRequest", created.id, { summary: `Leave recorded off-system · ${fullName(profile.user)} · ${input.type}`, days: input.days });
    return { id: created.id };
  }

  /* ───────────────────────── a person's own leave ───────────────────────── */

  /** The leave types a person may ask for, their balance on each this session, their requests, and where each one is. */
  async mine(session: SessionPayload) {
    const schoolId = session.schoolId;
    const profile = await prisma.staffProfile.findUnique({ where: { userId: session.userId }, include: { user: true, department: { select: { id: true, name: true } } } });
    if (!profile) throw new NotFoundException("This account has no staff record, so there is no leave to ask for.");
    const [types, stages, requests, sessionRow] = await Promise.all([
      this.types(schoolId),
      this.flows.stages(schoolId, "leave"),
      prisma.leaveRequest.findMany({ where: { schoolId, staffId: profile.id }, orderBy: [{ startDate: "desc" }], take: 60 }),
      prisma.academicSession.findFirst({ where: { schoolId, isCurrent: true } })
    ]);
    const now = new Date();
    const inSession = (date: Date) => !sessionRow || (date >= sessionRow.startDate && date <= sessionRow.endDate);
    const usedOf = (name: string) => requests.filter((item) => item.type === name && item.status === "APPROVED" && inSession(item.startDate)).reduce((sum, item) => sum + (item.days ?? this.workingDays(item.startDate, item.endDate)), 0);
    const rows = requests.map((request) => {
      const flow = this.applicable(stages, request, types);
      const current = flow.find((item) => item.name === request.stage) ?? flow[0] ?? null;
      const status = request.status === "REJECTED" ? "Declined" : request.status === "APPROVED" ? (request.endDate < now ? "Taken" : "Approved") : "Waiting";
      return {
        id: request.id, type: request.type, startDate: request.startDate.toISOString(), endDate: request.endDate.toISOString(), dates: this.label(request.startDate, request.endDate),
        days: request.days ?? this.workingDays(request.startDate, request.endDate), status, with: request.status === "PENDING" ? current?.who ?? null : null,
        stage: current?.name ?? null, cover: request.cover ?? (request.coverState === "Not needed" ? "Not needed" : "Not arranged"), coverState: request.cover && request.coverState === "Not arranged" ? "Arranged" : request.coverState,
        reason: request.reason, note: request.decisionNote, createdAt: request.createdAt.toISOString(), source: request.source, position: current ? flow.indexOf(current) : 0,
        flow: flow.map((stage) => ({ name: stage.name, who: stage.who }))
      };
    });
    const visible = types.filter((item) => item.visible);
    const reportsTo = profile.supervisorId ? await prisma.user.findUnique({ where: { id: profile.supervisorId }, select: { firstName: true, lastName: true } }) : null;
    return {
      session: sessionRow?.name ?? null, department: profile.department?.name ?? null, reportsTo: reportsTo ? fullName(reportsTo) : null,
      types: visible.map((item) => ({ name: item.name, entitlement: item.entitlement, unit: item.unit, per: item.per, used: usedOf(item.name), pay: item.pay, evidence: item.evidence, notice: item.notice, coverRequired: item.coverRequired, halfDays: item.halfDays, carry: item.carry })),
      rows
    };
  }

  private noticeDays(text: string): number {
    const match = /(\d+)\s*day/i.exec(text);
    return match ? Number(match[1]) : /week/i.test(text) ? 7 : 0;
  }

  /** Who can decide leave this person asks for: whoever holds the first stage that applies to it. Changes nothing. */
  async preview(session: SessionPayload, body: unknown) {
    const input = z.object({ type: z.string().optional(), from: z.string().optional(), to: z.string().optional() }).parse(body ?? {});
    const [types, stages, profile] = await Promise.all([this.types(session.schoolId), this.flows.stages(session.schoolId, "leave"), prisma.staffProfile.findUnique({ where: { userId: session.userId }, select: { supervisorId: true } })]);
    const from = new Date(`${input.from}T00:00:00.000Z`);
    const to = new Date(`${input.to}T00:00:00.000Z`);
    const days = Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to < from ? 1 : this.workingDays(from, to);
    const first = this.applicable(stages, { days, type: input.type ?? "" }, types)[0] ?? stages[0];
    const everyone = await prisma.user.findMany({ where: { schoolId: session.schoolId, isActive: true, deletedAt: null, id: { not: session.userId } }, select: { id: true, firstName: true, lastName: true, role: true }, orderBy: { firstName: "asc" } });
    const people = first ? everyone.filter((user) => this.holds(first, { ...session, userId: user.id, role: user.role as SessionPayload["role"] }, profile?.supervisorId ?? null)).map((user) => ({ ...user, role: String(user.role) })) : [];
    return sayWhoDecides(session.schoolId, people, { exception: false });
  }

  async request(session: SessionPayload, body: unknown) {
    const input = z
      .object({
        type: z.string().min(1, "Choose the kind of leave."),
        from: z.string().min(1, "Give the first day."),
        to: z.string().min(1, "Give the last day."),
        reason: z.string().trim().min(5, "Say why, in a sentence — the person deciding reads it."),
        cover: z.string().trim().optional()
      })
      .parse(body);
    const profile = await prisma.staffProfile.findUnique({ where: { userId: session.userId }, include: { user: true, department: { select: { id: true } } } });
    if (!profile) throw new ForbiddenException("Only staff can ask for leave.");
    const [types, stages, sessionRow] = await Promise.all([this.types(session.schoolId), this.flows.stages(session.schoolId, "leave"), prisma.academicSession.findFirst({ where: { schoolId: session.schoolId, isCurrent: true } })]);
    const policy = types.find((item) => item.name === input.type && item.visible);
    if (!policy) throw new BadRequestException("That kind of leave is not offered here.");
    const from = new Date(`${input.from}T00:00:00.000Z`);
    const to = new Date(`${input.to}T00:00:00.000Z`);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new BadRequestException("Give real dates.");
    if (to < from) throw new BadRequestException("The last day cannot come before the first.");
    const days = this.workingDays(from, to);
    if (!days) throw new BadRequestException("Those dates are all weekend — there is nothing to take leave for.");
    const lead = Math.ceil((from.getTime() - Date.now()) / 86_400_000);
    const need = this.noticeDays(policy.notice);
    // A kind of leave that asks for no notice can be written down after the days themselves, as sick leave usually is.
    if (need > 0 && lead < need) throw new BadRequestException(lead <= 0 ? `${policy.name} has to be asked for ${policy.notice} ahead, and your first day is today or already past.` : `${policy.name} needs ${policy.notice} of notice. Your first day is ${lead} day${lead === 1 ? "" : "s"} away.`);
    const mine = await prisma.leaveRequest.findMany({ where: { schoolId: session.schoolId, staffId: profile.id, status: { not: "REJECTED" } } });
    if (mine.some((item) => item.startDate <= to && item.endDate >= from)) throw new BadRequestException("You already have leave asked for or approved across some of those days.");
    if (policy.entitlement !== null && policy.unit === "Working days") {
      const used = mine.filter((item) => item.type === policy.name && item.status === "APPROVED" && (!sessionRow || (item.startDate >= sessionRow.startDate && item.startDate <= sessionRow.endDate))).reduce((sum, item) => sum + (item.days ?? this.workingDays(item.startDate, item.endDate)), 0);
      if (used + days > policy.entitlement) throw new BadRequestException(`That is ${days} day${days === 1 ? "" : "s"}, and you have ${Math.max(0, policy.entitlement - used)} of ${policy.entitlement} left on ${policy.name}.`);
    }
    const flow = this.applicable(stages, { days, type: policy.name }, types);
    const created = await prisma.leaveRequest.create({
      data: {
        schoolId: session.schoolId, staffId: profile.id, type: policy.name, startDate: from, endDate: to, reason: input.reason, days,
        cover: input.cover || null, coverState: !policy.coverRequired ? "Not needed" : input.cover ? "Arranged" : "Not arranged", stage: flow[0]?.name ?? null, source: "REQUEST"
      }
    });
    const deciders = await prisma.user.findMany({
      where: { schoolId: session.schoolId, isActive: true, deletedAt: null, id: { not: session.userId }, OR: [{ role: "PRINCIPAL" }, ...(profile.department ? [{ role: "HEAD_OF_DEPARTMENT" as UserRole, staffProfile: { departmentId: profile.department.id } }] : [])] },
      select: { id: true }
    });
    const who = fullName(profile.user);
    for (const person of deciders) await prisma.notificationLog.create({ data: { schoolId: session.schoolId, userId: person.id, channel: "IN_APP", title: "Leave is waiting for a decision", body: `${who} · ${policy.name} · ${this.label(from, to)} · ${days} day${days === 1 ? "" : "s"}`, status: "QUEUED", sentAt: new Date() } });
    await this.audit(session, AuditAction.CREATE, "LeaveRequest", created.id, { summary: `Leave requested · ${who} · ${policy.name}`, days });
    return { id: created.id, days, with: flow[0]?.who ?? null };
  }

  async withdraw(session: SessionPayload, id: string) {
    const request = await prisma.leaveRequest.findFirst({ where: { id, schoolId: session.schoolId, staff: { userId: session.userId } } });
    if (!request) throw new NotFoundException("That request is not yours.");
    if (request.status !== "PENDING") throw new BadRequestException("Only a request that has not been decided can be withdrawn.");
    await prisma.leaveRequest.delete({ where: { id } });
    await this.audit(session, AuditAction.DELETE, "LeaveRequest", id, { summary: `Leave request withdrawn · ${request.type}` });
    return { id };
  }

  /** A person's own balance on a type, for the decision drawer. */
  balanceFor(rows: RequestRow[], staffId: string, type: string) {
    return rows.filter((row) => row.staffId === staffId && row.type === type && row.status === "APPROVED").reduce((sum, row) => sum + (row.days ?? 0), 0);
  }
}

export type { UserRole };
