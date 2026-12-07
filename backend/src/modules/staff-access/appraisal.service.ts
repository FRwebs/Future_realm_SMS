import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditAction, Prisma } from "@prisma/client";
import { z } from "zod";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { KPI_SET_DEFAULTS, isAutomaticSource, kpiSetFor, type KpiDefinition, type KpiSetName } from "../../../../src/lib/modules/staff-policy";
import { FlowsService } from "./flows.service";
import { StaffAccessService } from "./staff-access.service";
import { fullName, store, templateName } from "./staff-access.shared";
import { flag } from "../../../../src/lib/domain/flag";
import { notifyStaff } from "../attendance-management/attendance.shared";
import { currentTerm, loadArms, loadPolicy, termCalendar, today } from "../attendance-management/attendance.shared";
import { buildLedger, teacherRecord } from "../attendance-management/ledger";

/**
 * Appraisal: a KPI set per kind of role, published to the people on it, completed by them,
 * reviewed by their manager, then moderated so one generous manager cannot inflate a
 * department. A KPI is either read from a figure the product already holds or rated by a
 * named person against stated evidence — never a number somebody simply types.
 */

const SETS: KpiSetName[] = ["teaching", "leadership", "support"];
const isSet = (value: string): value is KpiSetName => (SETS as string[]).includes(value);

/** A weight is a whole number of percent from 0 to 100 — refused otherwise, never quietly read as something else. */
const weightOf = (raw: unknown) => {
  const text = String(raw ?? "").trim().replace(/%$/, "").trim();
  const value = Number(text);
  if (!text || !Number.isInteger(value) || value < 0 || value > 100) throw new BadRequestException(`"${String(raw)}" is not a weight. Give a whole number from 0 to 100.`);
  return value;
};

/** A deadline is a day still to come (or today). */
const stillToCome = (day: string) => {
  const when = new Date(`${day.slice(0, 10)}T23:59:59.999+01:00`);
  if (Number.isNaN(when.getTime())) throw new BadRequestException("That is not a date.");
  if (when.getTime() < Date.now()) throw new BadRequestException("The deadline has already passed. Choose a day still to come.");
};

const kpiSchema = z.object({
  name: z.string().trim().min(2, "Say what is being measured."),
  measure: z.string().trim().min(5, "Say how it is measured in a sentence."),
  source: z.string().min(1),
  weight: z.coerce.number().int("A weight is a whole number of percent.").min(0, "A weight cannot be negative.").max(100, "A weight cannot be over 100."),
  target: z.string().trim().min(1, "Give it a target."),
  scale: z.string().optional(),
  runningFigure: flag().optional(),
  countsToPay: flag().optional(),
  ifMissing: z.string().optional()
});

type AppraisalRecords = {
  registers: Map<string, { onTime: number; timed: number; missing: number }>;
  sheets: Map<string, { total: number; submitted: number; returned: number; clean: number }>;
  performance: Map<string, { average: number; children: number }>;
};

/** What this term's registers, score sheets and published results say about each teacher. */
async function appraisalRecords(schoolId: string, termId: string | null): Promise<AppraisalRecords> {
  const out: AppraisalRecords = { registers: new Map(), sheets: new Map(), performance: new Map() };
  const term = termId ? await currentTerm(schoolId) : null;
  if (!term) return out;
  const policy = await loadPolicy(schoolId);
  const [arms, calendar, ledger, assigned, sheets, results] = await Promise.all([
    loadArms(schoolId),
    termCalendar(schoolId, term, today(), policy.markCutoff),
    buildLedger(schoolId, term, policy),
    prisma.classSubject.findMany({ where: { schoolId, isActive: true, teacherId: { not: null } }, select: { classId: true, subjectId: true, teacherId: true } }),
    prisma.scoreSheet.findMany({ where: { schoolId, termId: term.id }, select: { classId: true, subjectId: true, status: true, returnedAt: true, submittedAt: true } }),
    prisma.resultSheet.findMany({ where: { schoolId, termId: term.id, status: "PUBLISHED" }, select: { classId: true, averageScore: true } })
  ]);
  for (const master of new Set(arms.map((arm) => arm.masterId).filter((id): id is string => Boolean(id)))) {
    const record = teacherRecord(arms.filter((arm) => arm.masterId === master), ledger, calendar.days);
    const onTime = record.timed && record.punctuality !== null ? Math.round((record.punctuality / 100) * record.timed) : 0;
    out.registers.set(master, { onTime, timed: record.timed, missing: record.missing });
  }
  const sheetOf = new Map(sheets.map((sheet) => [`${sheet.classId}:${sheet.subjectId}`, sheet]));
  for (const entry of assigned) {
    const sheet = sheetOf.get(`${entry.classId}:${entry.subjectId}`);
    const held = out.sheets.get(entry.teacherId!) ?? { total: 0, submitted: 0, returned: 0, clean: 0 };
    const handedIn = Boolean(sheet && (sheet.status === "SUBMITTED" || sheet.status === "APPROVED"));
    held.total += 1;
    if (handedIn) held.submitted += 1;
    if (sheet?.returnedAt) held.returned += 1;
    if (handedIn && !sheet?.returnedAt) held.clean += 1;
    out.sheets.set(entry.teacherId!, held);
  }
  const taught = new Map<string, Set<string>>();
  for (const entry of assigned) taught.set(entry.teacherId!, (taught.get(entry.teacherId!) ?? new Set()).add(entry.classId));
  for (const arm of arms) if (arm.masterId) taught.set(arm.masterId, (taught.get(arm.masterId) ?? new Set()).add(arm.id));
  for (const [teacher, rooms] of taught) {
    const scored = results.filter((row) => rooms.has(row.classId) && row.averageScore !== null);
    if (scored.length) out.performance.set(teacher, { average: scored.reduce((sum, row) => sum + Number(row.averageScore), 0) / scored.length, children: scored.length });
  }
  return out;
}

@Injectable()
export class AppraisalService {
  constructor(
    private readonly access: StaffAccessService,
    private readonly flows: FlowsService
  ) {}

  async ok<T>(dataPromise: Promise<T>, message?: string) {
    return { ok: true, success: true, ...(message ? { message } : {}), data: await dataPromise };
  }

  private async audit(session: SessionPayload, action: AuditAction, entityType: string, entityId: string, metadata?: Prisma.InputJsonValue) {
    await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action, entityType, entityId, metadata } });
  }

  /* ───────────────────────── KPI sets ───────────────────────── */

  async set(schoolId: string, name: KpiSetName): Promise<{ kpis: KpiDefinition[]; changedAt: string | null; changedBy: string | null }> {
    const saved = await store(schoolId, "kpi-sets").get<{ kpis?: KpiDefinition[]; changedAt?: string; changedBy?: string }>(name);
    return { kpis: saved?.data.kpis ?? KPI_SET_DEFAULTS[name].map((item) => ({ ...item })), changedAt: saved?.data.changedAt ?? null, changedBy: saved?.data.changedBy ?? null };
  }

  private async writeSet(session: SessionPayload, name: KpiSetName, kpis: KpiDefinition[], summary: string) {
    const actor = await prisma.user.findUnique({ where: { id: session.userId } });
    await store(session.schoolId, "kpi-sets").put(name, `${name} set`, { kpis, changedAt: new Date().toISOString(), changedBy: actor ? fullName(actor) : "Someone" });
    await this.audit(session, AuditAction.UPDATE, "KpiSet", name, { summary });
  }

  async saveSet(session: SessionPayload, name: string, body: unknown) {
    if (!isSet(name)) throw new NotFoundException("That KPI set does not exist.");
    const input = z.object({ rows: z.array(z.object({ id: z.string().optional(), values: z.record(z.string(), z.string()) })) }).parse(body);
    const current = (await this.set(session.schoolId, name)).kpis;
    const next = current.map((item, index) => {
      const row = input.rows[index];
      if (!row) return item;
      const weight = weightOf(row.values.weight ?? item.weight);
      return { ...item, name: (row.values.name ?? item.name).trim() || item.name, measure: (row.values.measure ?? item.measure).trim() || item.measure, weight, target: (row.values.target ?? item.target).trim() || item.target };
    });
    await this.writeSet(session, name, next, `KPI set changed · ${name}`);
    return { name, total: next.reduce((sum, item) => sum + item.weight, 0) };
  }

  async saveKpi(session: SessionPayload, name: string, index: number | null, body: unknown) {
    if (!isSet(name)) throw new NotFoundException("That KPI set does not exist.");
    const input = kpiSchema.parse(body);
    const kpis = (await this.set(session.schoolId, name)).kpis;
    if (index === null) kpis.push(input);
    else if (kpis[index]) kpis[index] = { ...kpis[index], ...input };
    else throw new NotFoundException("That KPI does not exist.");
    await this.writeSet(session, name, kpis, `KPI ${index === null ? "added to" : "changed in"} ${name} · ${input.name}`);
    return { name, total: kpis.reduce((sum, item) => sum + item.weight, 0) };
  }

  /** Defining a KPI from outside any one set: the form says which set it goes on. */
  async defineKpi(session: SessionPayload, body: unknown) {
    const input = z.object({ set: z.string() }).passthrough().parse(body);
    return this.saveKpi(session, input.set, null, body);
  }

  async removeKpi(session: SessionPayload, name: string, index: number) {
    if (!isSet(name)) throw new NotFoundException("That KPI set does not exist.");
    const kpis = (await this.set(session.schoolId, name)).kpis;
    if (!kpis[index]) throw new NotFoundException("That KPI does not exist.");
    const [removed] = kpis.splice(index, 1);
    await this.writeSet(session, name, kpis, `KPI removed from ${name} · ${removed.name}`);
    return { name, total: kpis.reduce((sum, item) => sum + item.weight, 0) };
  }

  async copySet(session: SessionPayload, name: string, body: unknown) {
    if (!isSet(name)) throw new NotFoundException("That KPI set does not exist.");
    const input = z.object({ to: z.string() }).parse(body);
    if (!isSet(input.to)) throw new NotFoundException("That KPI set does not exist.");
    const kpis = (await this.set(session.schoolId, name)).kpis.map((item) => ({ ...item }));
    await this.writeSet(session, input.to, kpis, `KPI set copied · ${name} → ${input.to}`);
    return { name: input.to };
  }

  async resetSet(session: SessionPayload, name: string) {
    if (!isSet(name)) throw new NotFoundException("That KPI set does not exist.");
    await this.writeSet(session, name, KPI_SET_DEFAULTS[name].map((item) => ({ ...item })), `KPI set reset to the standard · ${name}`);
    return { name };
  }

  /* ───────────────────────── the cycle ───────────────────────── */

  private async cycleName(schoolId: string) {
    const term = await prisma.term.findFirst({ where: { schoolId, isCurrent: true }, include: { academicSession: true } });
    return term ? { name: `${term.name} ${term.academicSession?.name ?? ""}`.trim(), term } : { name: "The current cycle", term: null };
  }

  /**
   * While an appraisal is still a draft, the product's own figures are the records as they stand now, worked out by the current rule,
   * each with the sum behind it. A completed appraisal is a signed record and keeps the figures it was completed with.
   */
  private async refreshFigures(session: SessionPayload, appraisal: { id: string; status: string; termId: string | null; staff: { userId: string }; ratings: Array<{ id: string; criterion: string; autoScore: number | null }> }, kpis: KpiDefinition[]) {
    if (appraisal.status !== "DRAFT") return;
    const [records, activity, cpd] = await Promise.all([
      appraisalRecords(session.schoolId, appraisal.termId),
      this.access.activity(session),
      kpis.some((item) => /Training/.test(item.source)) ? this.cpd(session.schoolId, appraisal.staff.userId) : Promise.resolve(undefined)
    ]);
    const row = activity.rows.find((entry) => entry.userId === appraisal.staff.userId);
    const workings: Record<string, string> = {};
    for (const kpi of kpis) {
      const rating = appraisal.ratings.find((entry) => entry.criterion === kpi.name);
      if (!rating) continue;
      const figure = this.autoScore(kpi, appraisal.staff.userId, records, row, cpd);
      if (figure.how) workings[kpi.name] = figure.how;
      else if (isAutomaticSource(kpi.source)) workings[kpi.name] = "Nothing on record to work it out from, so it is left out and its weight is shared across the rest";
      if (figure.score !== rating.autoScore) {
        await prisma.staffAppraisalRating.update({ where: { id: rating.id }, data: { autoScore: figure.score } });
        rating.autoScore = figure.score;
      }
    }
    await store(session.schoolId, "appraisal-workings").put(appraisal.id, appraisal.id, workings);
  }

  private weightedScore(ratings: Array<{ score: number; autoScore: number | null; weight: number | null }>): number | null {
    let total = 0;
    let weights = 0;
    for (const rating of ratings) {
      // A figure of nought is a figure; only a KPI with no rating and nothing to work from is left out.
      const value = rating.score > 0 ? rating.score : rating.autoScore;
      if (value === null) continue;
      const weight = rating.weight ?? 1;
      total += value * weight;
      weights += weight;
    }
    return weights ? Math.round((total / weights) * 10) / 10 : null;
  }

  async overview(session: SessionPayload) {
    const schoolId = session.schoolId;
    const cycle = await this.cycleName(schoolId);
    const [directory, published, appraisals, flow, sets] = await Promise.all([
      this.access.directory(session),
      store(schoolId, "appraisal-cycles").get<{ publishedAt: string; publishedBy: string; deadline: string | null; sets: string[] }>(cycle.name),
      prisma.staffAppraisal.findMany({ where: { schoolId, cycle: cycle.name }, include: { ratings: true, reviewer: { select: { firstName: true, lastName: true } } } }),
      this.flows.stages(schoolId, "appraisal"),
      Promise.all(SETS.map(async (name) => [name, await this.set(schoolId, name)] as const))
    ]);
    const byStaff = new Map(appraisals.map((item) => [item.staffId, item]));
    const roleNames = Array.from(new Set(directory.rows.map((row) => row.role))).sort();
    const people = directory.rows.map((row) => {
      const appraisal = byStaff.get(row.id);
      const setName = kpiSetFor(row.role);
      const rated = appraisal?.ratings.filter((rating) => rating.score > 0) ?? [];
      const selfRated = appraisal?.ratings.filter((rating) => rating.selfScore) ?? [];
      const stage = !appraisal ? "Not started" : appraisal.status === "ACKNOWLEDGED" ? "Complete" : appraisal.status === "SHARED" ? "Complete" : selfRated.length < (appraisal.ratings.length || 1) && !rated.length ? "Self-assessment" : "With you";
      const avg = (values: number[]) => (values.length ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10 : null);
      return {
        id: row.id,
        userId: row.userId,
        appraisalId: appraisal?.id ?? null,
        name: row.name,
        role: row.role,
        department: row.department,
        set: setName,
        stage,
        selfScore: avg(selfRated.map((rating) => rating.selfScore as number)),
        mine: appraisal?.overallScore ?? avg(rated.map((rating) => rating.score)),
        evidence: appraisal?.ratings.filter((rating) => rating.evidence).length ?? 0,
        reviewer: appraisal ? fullName(appraisal.reviewer) : null,
        isReviewer: appraisal?.reviewerId === session.userId
      };
    });
    const rolesTable = roleNames.map((role) => {
      const setName = kpiSetFor(role);
      const set = sets.find(([name]) => name === setName)![1];
      const total = set.kpis.reduce((sum, item) => sum + item.weight, 0);
      return { role, set: setName, kpis: set.kpis.length, weight: total, automatic: set.kpis.filter((item) => isAutomaticSource(item.source)).length, people: directory.rows.filter((row) => row.role === role).length, publishable: Math.round(total) === 100 };
    });
    const rated = people.filter((person) => person.mine).map((person) => person.mine as number);
    return {
      cycle: { name: cycle.name, termId: cycle.term?.id ?? null, publishedAt: published?.data.publishedAt ?? null, publishedBy: published?.data.publishedBy ?? null, deadline: published?.data.deadline ?? null, published: Boolean(published) || appraisals.length > 0 },
      flow,
      sets: Object.fromEntries(sets.map(([name, value]) => [name, value])),
      roles: rolesTable,
      people,
      kpis: {
        published: appraisals.length,
        completed: people.filter((person) => person.stage === "Complete" || person.stage === "With you").length,
        writing: people.filter((person) => person.stage === "Self-assessment").length,
        withMe: people.filter((person) => person.stage === "With you" && person.isReviewer).length,
        average: rated.length ? Math.round((rated.reduce((sum, value) => sum + value, 0) / rated.length) * 10) / 10 : null
      }
    };
  }

  async publish(session: SessionPayload, body: unknown) {
    const input = z
      .object({
        sets: z.array(z.string()).min(1, "Choose who the cycle goes to."),
        deadline: z.string().min(1, "Give the staff a deadline."),
        note: z.string().optional(),
        tell: flag().default(true)
      })
      .parse(body);
    const schoolId = session.schoolId;
    stillToCome(input.deadline);
    const chosen = input.sets.filter(isSet);
    if (!chosen.length) throw new BadRequestException("Choose which KPI sets to publish.");
    for (const name of chosen) {
      const total = (await this.set(schoolId, name)).kpis.reduce((sum, item) => sum + item.weight, 0);
      if (Math.round(total) !== 100) throw new BadRequestException(`The ${name} set cannot publish: its weights total ${Math.round(total)}, not 100.`);
    }
    const cycle = await this.cycleName(schoolId);
    const directory = await this.access.directory(session);
    const activity = await this.access.activity(session);
    const metric = new Map(activity.rows.map((row) => [row.userId, row]));
    const records = await appraisalRecords(schoolId, cycle.term?.id ?? null);
    const principal = (await prisma.user.findFirst({ where: { schoolId, role: "PRINCIPAL", isActive: true } })) ?? (await prisma.user.findUnique({ where: { id: session.userId } }));
    let created = 0;
    const onCycle: string[] = [];
    for (const row of directory.rows) {
      const setName = kpiSetFor(row.role);
      if (!chosen.includes(setName)) continue;
      const profile = await prisma.staffProfile.findUnique({ where: { id: row.id } });
      if (!profile || (await prisma.staffAppraisal.findUnique({ where: { staffId_cycle: { staffId: row.id, cycle: cycle.name } } }))) continue;
      const reviewerId = profile.supervisorId && profile.supervisorId !== row.userId ? profile.supervisorId : principal?.id !== row.userId ? principal?.id ?? session.userId : session.userId;
      const kpis = (await this.set(schoolId, setName)).kpis;
      const activityRow = metric.get(row.userId);
      const cpd = kpis.some((item) => /Training/.test(item.source)) ? await this.cpd(schoolId, row.userId) : undefined;
      const figures = kpis.map((kpi) => ({ kpi, ...this.autoScore(kpi, row.userId, records, activityRow, cpd) }));
      const made = await prisma.staffAppraisal.create({
        data: {
          schoolId,
          staffId: row.id,
          reviewerId,
          termId: cycle.term?.id ?? null,
          cycle: cycle.name,
          ratings: { create: figures.map((figure) => ({ criterion: figure.kpi.name, score: 0, weight: figure.kpi.weight, autoScore: figure.score })) }
        }
      });
      // How each figure was worked out, kept with the appraisal as it stood on the day.
      await store(schoolId, "appraisal-workings").put(made.id, made.id, Object.fromEntries(figures.filter((figure) => figure.how).map((figure) => [figure.kpi.name, figure.how])));
      created += 1;
      onCycle.push(row.userId);
    }
    await store(schoolId, "appraisal-cycles").put(cycle.name, cycle.name, { publishedAt: new Date().toISOString(), publishedBy: fullName((await prisma.user.findUnique({ where: { id: session.userId } })) ?? { firstName: "Someone", lastName: "" }), deadline: input.deadline, sets: chosen, note: input.note ?? null });
    if (input.tell && created) {
      await notifyStaff(schoolId, session.userId, onCycle, { title: `${cycle.name} appraisal is open`, body: `Complete your self-assessment by ${new Date(input.deadline).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}.${input.note ? ` ${input.note}` : ""}`, channels: ["In-app inbox"], link: "/my-employment/appraisal" });
    }
    await this.audit(session, AuditAction.CREATE, "AppraisalCycle", cycle.name, { summary: `Appraisal cycle published · ${created} people`, sets: chosen });
    return { created, cycle: cycle.name };
  }

  /** What the product itself says about a KPI, on the scale of five, where it holds the figure. */
  /** The hours of professional development a person has earned this session, with the yearly expectation the school has set — what a "Training · automatic" KPI reads. */
  private async cpd(schoolId: string, userId: string) {
    const sessionRow = await prisma.academicSession.findFirst({ where: { schoolId, isCurrent: true }, select: { startDate: true, endDate: true } });
    const from = sessionRow?.startDate ?? new Date(Date.now() - 365 * 86_400_000);
    const certs = await prisma.trainingCertificate.findMany({ where: { schoolId, userId, state: "VALID", issuedAt: { gte: from } }, select: { hours: true } });
    const policy = await store(schoolId, "learning-policy").get<{ cpdTarget?: number | null }>("policy");
    return { hours: certs.reduce((sum, cert) => sum + cert.hours, 0), target: policy?.data.cpdTarget ?? null };
  }

  /**
   * The product's own figure for a KPI, out of five, with the sum it came from. Each is read from the same records the module screens
   * read: a missing or late register lowers punctuality, a sheet sent back counts against "none returned", and class performance is
   * what has actually been published.
   */
  private autoScore(kpi: KpiDefinition, userId: string, records: AppraisalRecords, row: Awaited<ReturnType<StaffAccessService["activity"]>>["rows"][number] | undefined, cpd?: { hours: number; target: number | null }): { score: number | null; how: string | null } {
    const none = { score: null, how: null };
    const five = (done: number, of: number, how: string) => (of > 0 ? { score: Math.round(Math.min(1, done / of) * 5 * 10) / 10, how } : none);
    if (/Training/.test(kpi.source)) return cpd && cpd.target ? five(cpd.hours, cpd.target, `${cpd.hours} of ${cpd.target} hours this session`) : none;
    if (!isAutomaticSource(kpi.source)) return none;
    if (/Class performance|Results/i.test(`${kpi.name} ${kpi.source}`) && !/Scores/.test(kpi.source)) {
      const held = records.performance.get(userId);
      return held ? five(held.average, 100, `Published results of ${held.children} children: average ${held.average.toFixed(1)}%`) : none;
    }
    if (/Attendance/.test(kpi.source)) {
      const register = records.registers.get(userId);
      return register?.timed ? five(register.onTime, register.timed, `${register.onTime} of ${register.timed} registers taken on time; ${register.missing} never taken`) : none;
    }
    if (/Scores/.test(kpi.source)) {
      const sheets = records.sheets.get(userId);
      return sheets ? five(sheets.clean, sheets.total, `${sheets.submitted} of ${sheets.total} sheets handed in, ${sheets.returned} sent back at least once`) : none;
    }
    if (/Report Cards/.test(kpi.source)) return row?.remarks ? five(row.remarks.written, row.remarks.of, `${Math.min(row.remarks.written, row.remarks.of)} of ${row.remarks.of} remarks written`) : none;
    return none;
  }

  async extendDeadline(session: SessionPayload, body: unknown) {
    const input = z.object({ deadline: z.string().min(1, "Give the new deadline.") }).parse(body);
    stillToCome(input.deadline);
    const cycle = await this.cycleName(session.schoolId);
    const existing = await store(session.schoolId, "appraisal-cycles").get<Record<string, unknown>>(cycle.name);
    if (!existing) throw new BadRequestException("The cycle has not been published yet.");
    await store(session.schoolId, "appraisal-cycles").put(cycle.name, cycle.name, { ...existing.data, deadline: input.deadline });
    await this.audit(session, AuditAction.UPDATE, "AppraisalCycle", cycle.name, { summary: "Appraisal deadline extended", deadline: input.deadline });
    return { deadline: input.deadline };
  }

  async remind(session: SessionPayload, body: unknown) {
    const input = z.object({ people: z.array(z.string()).default([]), note: z.string().optional() }).parse(body);
    const cycle = await this.cycleName(session.schoolId);
    const appraisals = await prisma.staffAppraisal.findMany({ where: { schoolId: session.schoolId, cycle: cycle.name, ...(input.people.length ? { staffId: { in: input.people } } : {}), status: "DRAFT" }, include: { staff: { include: { user: true } } } });
    if (!appraisals.length) throw new BadRequestException("Nobody in the cycle is waiting.");
    // To each person who is still open, and only to them: who is behind on an appraisal is not the staff room's business.
    await notifyStaff(session.schoolId, session.userId, appraisals.map((item) => item.staff.userId), { title: `Reminder · ${cycle.name} appraisal`, body: input.note?.trim() || "Your appraisal is still open.", channels: ["In-app inbox"] });
    await this.audit(session, AuditAction.CREATE, "AppraisalReminder", cycle.name, { summary: `Appraisal reminder sent · ${appraisals.length} people` });
    return { reminded: appraisals.length };
  }

  /* ───────────────────────── one appraisal ───────────────────────── */

  /* ───────────────────────── a person's own appraisal ───────────────────────── */

  /** The signed-in person's own appraisal for the current cycle: what they are measured on, where it stands, and what they have said. */
  async mine(session: SessionPayload) {
    const schoolId = session.schoolId;
    const profile = await prisma.staffProfile.findUnique({ where: { userId: session.userId }, include: { user: true } });
    if (!profile) throw new NotFoundException("This account has no staff record, so there is no appraisal.");
    const cycle = await this.cycleName(schoolId);
    const setName = kpiSetFor(templateName(profile.user.role));
    const [appraisal, published, previous, set] = await Promise.all([
      prisma.staffAppraisal.findUnique({ where: { staffId_cycle: { staffId: profile.id, cycle: cycle.name } }, include: { ratings: true, reviewer: { select: { firstName: true, lastName: true, jobTitle: true } } } }),
      store(schoolId, "appraisal-cycles").get<{ publishedAt: string; publishedBy: string; deadline: string | null }>(cycle.name),
      prisma.staffAppraisal.findFirst({ where: { staffId: profile.id, cycle: { not: cycle.name }, status: { in: ["SHARED", "ACKNOWLEDGED"] } }, orderBy: { sharedAt: "desc" }, select: { cycle: true, overallScore: true } }),
      this.set(schoolId, setName)
    ]);
    if (appraisal) await this.refreshFigures(session, { ...appraisal, staff: { userId: session.userId } }, set.kpis);
    const byName = new Map((appraisal?.ratings ?? []).map((rating) => [rating.criterion, rating]));
    const kpis = set.kpis.map((kpi) => {
      const rating = byName.get(kpi.name);
      const automatic = isAutomaticSource(kpi.source);
      return { name: kpi.name, measure: kpi.measure, source: kpi.source, weight: kpi.weight, target: kpi.target, automatic, auto: rating?.autoScore ?? null, self: rating?.selfScore ?? null, evidence: rating?.evidence ?? null, reviewer: appraisal?.status === "DRAFT" ? null : rating && rating.score > 0 ? rating.score : null, comment: appraisal?.status === "DRAFT" ? null : rating?.comment ?? null };
    });
    const shared = appraisal?.status === "SHARED" || appraisal?.status === "ACKNOWLEDGED";
    return {
      cycle: cycle.name, published: Boolean(appraisal), publishedAt: published?.data.publishedAt ?? null, publishedBy: published?.data.publishedBy ?? null, deadline: published?.data.deadline ?? null,
      set: setName, id: appraisal?.id ?? null, status: appraisal?.status ?? null, selfSubmittedAt: appraisal?.selfSubmittedAt?.toISOString() ?? null,
      reviewer: appraisal ? { name: fullName(appraisal.reviewer), title: appraisal.reviewer.jobTitle ?? null } : null,
      shared, overall: shared ? appraisal?.overallScore ?? null : null, strengths: shared ? appraisal?.strengths ?? null : null, improvements: shared ? appraisal?.improvements ?? null : null,
      reviewerComment: shared ? appraisal?.reviewerComment ?? null : null, staffComment: appraisal?.staffComment ?? null, sharedAt: appraisal?.sharedAt?.toISOString() ?? null, acknowledgedAt: appraisal?.acknowledgedAt?.toISOString() ?? null,
      previous: previous ? { cycle: previous.cycle, score: previous.overallScore } : null, kpis
    };
  }

  /** Save the self-assessment as a draft, or submit it. A draft is the appraisee's alone. */
  async saveSelf(session: SessionPayload, body: unknown, submit: boolean) {
    const input = z.object({ scores: z.record(z.string(), z.coerce.number().min(1).max(5)).default({}), evidence: z.record(z.string(), z.string()).default({}) }).parse(body);
    const profile = await prisma.staffProfile.findUnique({ where: { userId: session.userId }, include: { user: true } });
    if (!profile) throw new ForbiddenException("Only staff have an appraisal.");
    const cycle = await this.cycleName(session.schoolId);
    const appraisal = await prisma.staffAppraisal.findUnique({ where: { staffId_cycle: { staffId: profile.id, cycle: cycle.name } }, include: { ratings: true } });
    if (!appraisal) throw new BadRequestException("No appraisal has been published to you for this cycle yet.");
    if (appraisal.status !== "DRAFT" || appraisal.selfSubmittedAt) throw new BadRequestException("Your self-assessment has been submitted, so it can no longer change.");
    for (const rating of appraisal.ratings) {
      const score = input.scores[rating.criterion];
      const evidence = input.evidence[rating.criterion];
      if (score === undefined && evidence === undefined) continue;
      await prisma.staffAppraisalRating.update({ where: { id: rating.id }, data: { ...(score !== undefined ? { selfScore: Math.round(score) } : {}), ...(evidence !== undefined ? { evidence: evidence.trim() || null } : {}) } });
    }
    if (submit) {
      const fresh = await prisma.staffAppraisalRating.findMany({ where: { appraisalId: appraisal.id } });
      const manual = fresh.filter((rating) => rating.autoScore === null);
      const missing = manual.filter((rating) => !rating.selfScore);
      if (missing.length) throw new BadRequestException(`Rate yourself on ${missing.length} more: ${missing.slice(0, 3).map((item) => item.criterion).join(", ")}${missing.length > 3 ? "…" : ""}.`);
      await prisma.staffAppraisal.update({ where: { id: appraisal.id }, data: { selfSubmittedAt: new Date() } });
      await prisma.notificationLog.create({ data: { schoolId: session.schoolId, userId: appraisal.reviewerId, channel: "IN_APP", title: "A self-assessment is ready to review", body: `${fullName(profile.user)} · ${cycle.name}`, status: "QUEUED", sentAt: new Date() } });
      await this.audit(session, AuditAction.UPDATE, "StaffAppraisal", appraisal.id, { summary: `Self-assessment submitted · ${fullName(profile.user)}` });
    }
    return { id: appraisal.id, submitted: submit };
  }

  /** The appraisee's written response, once the review has been shared with them. */
  async respond(session: SessionPayload, body: unknown) {
    const input = z.object({ comment: z.string().trim().min(3, "Write your response — or say you have none to add.") }).parse(body);
    const profile = await prisma.staffProfile.findUnique({ where: { userId: session.userId } });
    if (!profile) throw new ForbiddenException("Only staff have an appraisal.");
    const cycle = await this.cycleName(session.schoolId);
    const appraisal = await prisma.staffAppraisal.findUnique({ where: { staffId_cycle: { staffId: profile.id, cycle: cycle.name } } });
    if (!appraisal || appraisal.status === "DRAFT") throw new BadRequestException("The review has not been shared with you yet.");
    await prisma.staffAppraisal.update({ where: { id: appraisal.id }, data: { staffComment: input.comment, status: "ACKNOWLEDGED", acknowledgedAt: new Date() } });
    await this.audit(session, AuditAction.UPDATE, "StaffAppraisal", appraisal.id, { summary: "Appraisal acknowledged with a response" });
    return { id: appraisal.id };
  }

  async one(session: SessionPayload, id: string) {
    const appraisal = await prisma.staffAppraisal.findFirst({ where: { id, schoolId: session.schoolId }, include: { ratings: true, staff: { include: { user: true, department: { select: { name: true } } } }, reviewer: true } });
    if (!appraisal) throw new NotFoundException("That appraisal does not exist.");
    const setName = kpiSetFor(templateName(appraisal.staff.user.role));
    const kpis = (await this.set(session.schoolId, setName)).kpis;
    await this.refreshFigures(session, appraisal, kpis);
    const byName = new Map(appraisal.ratings.map((rating) => [rating.criterion, rating]));
    const workings = (await store(session.schoolId, "appraisal-workings").get<Record<string, string>>(appraisal.id))?.data ?? {};
    return {
      id: appraisal.id,
      staffId: appraisal.staffId,
      name: fullName(appraisal.staff.user),
      role: templateName(appraisal.staff.user.role),
      department: appraisal.staff.department?.name ?? "No department",
      set: setName,
      cycle: appraisal.cycle,
      status: appraisal.status,
      reviewer: fullName(appraisal.reviewer),
      isReviewer: appraisal.reviewerId === session.userId,
      isSelf: appraisal.staff.userId === session.userId,
      overall: appraisal.overallScore,
      strengths: appraisal.strengths,
      improvements: appraisal.improvements,
      reviewerComment: appraisal.reviewerComment,
      staffComment: appraisal.staffComment,
      sharedAt: appraisal.sharedAt?.toISOString() ?? null,
      kpis: kpis.map((kpi) => {
        const rating = byName.get(kpi.name);
        // A draft self-assessment is the appraisee's alone: the reviewer reads it only once it has been submitted.
        const hidden = !appraisal.selfSubmittedAt && appraisal.reviewerId === session.userId && appraisal.staff.userId !== session.userId;
        return { ...kpi, ratingId: rating?.id ?? null, self: hidden ? null : rating?.selfScore ?? null, auto: rating?.autoScore ?? null, how: workings[kpi.name] ?? null, mine: rating && rating.score > 0 ? rating.score : null, comment: rating?.comment ?? null, evidence: hidden ? null : rating?.evidence ?? null };
      })
    };
  }

  async rate(session: SessionPayload, id: string, body: unknown) {
    const input = z
      .object({
        ratings: z.array(z.object({ criterion: z.string(), score: z.coerce.number().min(0).max(5), comment: z.string().optional() })).default([]),
        scores: z.record(z.string(), z.coerce.number().min(0).max(5)).default({}),
        strengths: z.string().optional(),
        improvements: z.string().optional(),
        reviewerComment: z.string().optional()
      })
      .parse(body);
    const appraisal = await prisma.staffAppraisal.findFirst({ where: { id, schoolId: session.schoolId }, include: { ratings: true, staff: true } });
    if (!appraisal) throw new NotFoundException("That appraisal does not exist.");
    if (appraisal.reviewerId !== session.userId) throw new ForbiddenException("Only the reviewer writes the review.");
    if (appraisal.staff.userId === session.userId) throw new ForbiddenException("Nobody reviews their own appraisal.");
    if (appraisal.status !== "DRAFT") throw new BadRequestException("This review has already been shared.");
    const entries = [...input.ratings, ...Object.entries(input.scores).map(([criterion, score]) => ({ criterion, score, comment: undefined as string | undefined }))];
    for (const entry of entries) {
      const target = appraisal.ratings.find((rating) => rating.criterion === entry.criterion);
      if (!target) continue;
      await prisma.staffAppraisalRating.update({ where: { id: target.id }, data: { score: Math.round(entry.score), comment: entry.comment ?? target.comment } });
    }
    const fresh = await prisma.staffAppraisalRating.findMany({ where: { appraisalId: id } });
    await prisma.staffAppraisal.update({
      where: { id },
      data: { overallScore: this.weightedScore(fresh), strengths: input.strengths ?? appraisal.strengths, improvements: input.improvements ?? appraisal.improvements, reviewerComment: input.reviewerComment ?? appraisal.reviewerComment }
    });
    return { id };
  }

  async complete(session: SessionPayload, id: string) {
    const appraisal = await prisma.staffAppraisal.findFirst({ where: { id, schoolId: session.schoolId }, include: { ratings: true, staff: { include: { user: true } } } });
    if (!appraisal) throw new NotFoundException("That appraisal does not exist.");
    if (appraisal.reviewerId !== session.userId) throw new ForbiddenException("Only the reviewer completes the review.");
    if (appraisal.status !== "DRAFT") throw new BadRequestException("This review has already been shared.");
    const unrated = appraisal.ratings.filter((rating) => rating.score === 0 && rating.autoScore === null);
    if (unrated.length) throw new BadRequestException(`${unrated.length} ${unrated.length === 1 ? "KPI has" : "KPIs have"} no rating and no figure behind ${unrated.length === 1 ? "it" : "them"}: ${unrated.slice(0, 3).map((item) => item.criterion).join(", ")}.`);
    if (!appraisal.reviewerComment?.trim()) throw new BadRequestException("Write your review before you complete it.");
    await prisma.staffAppraisal.update({ where: { id }, data: { status: "SHARED", sharedAt: new Date(), overallScore: this.weightedScore(appraisal.ratings) } });
    await this.audit(session, AuditAction.APPROVE, "StaffAppraisal", id, { summary: `Appraisal completed · ${fullName(appraisal.staff.user)}` });
    return { id };
  }

  async returnForEvidence(session: SessionPayload, id: string, body: unknown) {
    const input = z.object({ note: z.string().trim().min(5, "Say what evidence is missing.") }).parse(body);
    const appraisal = await prisma.staffAppraisal.findFirst({ where: { id, schoolId: session.schoolId }, include: { staff: { include: { user: true } } } });
    if (!appraisal) throw new NotFoundException("That appraisal does not exist.");
    if (appraisal.reviewerId !== session.userId) throw new ForbiddenException("Only the reviewer can return it.");
    await prisma.staffAppraisal.update({ where: { id }, data: { improvements: `Returned for evidence: ${input.note}` } });
    await this.audit(session, AuditAction.UPDATE, "StaffAppraisal", id, { summary: `Appraisal returned for evidence · ${fullName(appraisal.staff.user)}`, note: input.note });
    return { id };
  }

  /**
   * Every appraisal that was shared with its person, in every cycle, newest first — the record of how people were rated over time. Each
   * carries the change from that person's own previous cycle, so a rise or fall is read from the ratings and never typed.
   */
  async history(session: SessionPayload) {
    const rows = await prisma.staffAppraisal.findMany({
      where: { schoolId: session.schoolId, status: { in: ["SHARED", "ACKNOWLEDGED"] } },
      include: {
        reviewer: { select: { firstName: true, lastName: true } },
        staff: { include: { user: { select: { firstName: true, lastName: true, role: true } }, department: { select: { name: true } } } }
      },
      orderBy: [{ sharedAt: "desc" }, { createdAt: "desc" }]
    });
    const byStaff = new Map<string, typeof rows>();
    for (const row of rows) byStaff.set(row.staffId, [...(byStaff.get(row.staffId) ?? []), row]);
    const records = rows.map((row) => {
      const own = byStaff.get(row.staffId) ?? [];
      const earlier = own[own.indexOf(row) + 1];
      const change = row.overallScore !== null && earlier?.overallScore !== null && earlier?.overallScore !== undefined ? Math.round((row.overallScore - earlier.overallScore) * 10) / 10 : null;
      return {
        id: row.id,
        staffId: row.staffId,
        cycle: row.cycle,
        name: fullName(row.staff.user),
        role: templateName(row.staff.user.role),
        department: row.staff.department?.name ?? "No department",
        rating: row.overallScore,
        change,
        reviewer: fullName(row.reviewer),
        sharedAt: row.sharedAt?.toISOString() ?? null,
        acknowledged: Boolean(row.acknowledgedAt)
      };
    });
    const cycles = Array.from(new Set(records.map((record) => record.cycle))).map((cycle) => {
      const own = records.filter((record) => record.cycle === cycle && record.rating !== null);
      return { cycle, count: records.filter((record) => record.cycle === cycle).length, average: own.length ? Math.round((own.reduce((sum, record) => sum + (record.rating as number), 0) / own.length) * 10) / 10 : null };
    });
    return { cycles, records };
  }

  /** Managers side by side, so one generous reviewer cannot inflate a department. */
  async moderation(session: SessionPayload) {
    const cycle = await this.cycleName(session.schoolId);
    const appraisals = await prisma.staffAppraisal.findMany({ where: { schoolId: session.schoolId, cycle: cycle.name }, include: { staff: { include: { department: { select: { name: true } } } }, reviewer: true } });
    const groups = new Map<string, number[]>();
    const managers = new Map<string, number[]>();
    for (const item of appraisals.filter((entry) => entry.overallScore)) {
      const department = item.staff.department?.name ?? "No department";
      groups.set(department, [...(groups.get(department) ?? []), item.overallScore as number]);
      const manager = fullName(item.reviewer);
      managers.set(manager, [...(managers.get(manager) ?? []), item.overallScore as number]);
    }
    const mean = (values: number[]) => Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10;
    return {
      cycle: cycle.name,
      reviewed: appraisals.filter((entry) => entry.overallScore).length,
      of: appraisals.length,
      departments: Array.from(groups.entries()).map(([name, values]) => ({ name, average: mean(values), count: values.length })).sort((a, b) => b.average - a.average),
      managers: Array.from(managers.entries()).map(([name, values]) => ({ name, average: mean(values), count: values.length })).sort((a, b) => b.average - a.average)
    };
  }
}
