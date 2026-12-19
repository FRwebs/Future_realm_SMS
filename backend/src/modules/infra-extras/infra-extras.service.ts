import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { AuditAction } from "@prisma/client";
import { z } from "zod";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";

import { prisma } from "../../../../src/lib/db/prisma";
import { howToldPlatform, tellPlatformLeads } from "../../common/platform-alert";
import { sendEmail } from "../../../../src/lib/integrations/mailer";
import { runGolden } from "./golden";
import type { SuperAdminComputationMonitoring } from "../../../../src/lib/domain/types";
import { HEALTH_THRESHOLDS, responseLevel, uptimeLevel } from "../../../../src/lib/domain/health-thresholds";

/**
 * Thresholds for flagging a stuck computation-pipeline stage. There is no formal
 * job-queue table backing broadsheet compilation / report card generation (they are
 * synchronous, human-triggered workflow steps — see AcademicAssessment, Broadsheet,
 * and ReportCard in prisma/schema.prisma), so "pending computation" is derived from
 * records currently sitting in a not-yet-finalized status. Because these are termly
 * academic workflows (not real-time jobs), the healthy/warning/critical windows are
 * measured in days rather than the minutes/hours used for the sync-draft queue.
 */
const WARNING_AGE_HOURS = 14 * 24; // 14 days
const CRITICAL_AGE_HOURS = 30 * 24; // 30 days

function ageStatus(oldestAgeHours: number | null): string {
  if (oldestAgeHours === null) return "HEALTHY";
  if (oldestAgeHours > CRITICAL_AGE_HOURS) return "CRITICAL";
  if (oldestAgeHours > WARNING_AGE_HOURS) return "WARNING";
  return "HEALTHY";
}

function hoursBetween(from: Date, to: Date): number {
  return Math.round(((to.getTime() - from.getTime()) / (60 * 60 * 1000)) * 10) / 10;
}

/** Too few requests say nothing about the service: one failure out of three would read as an outage. */
const MIN_SAMPLES = 20;

export interface ApiBreach { metric: "uptime" | "response"; level: "WARNING" | "CRITICAL"; text: string }

/** The two thresholds Infrastructure → Health prints, applied to the last day of requests. */
export function apiBreaches(requests: Array<{ status: number; durationMs: number | null }>): ApiBreach[] {
  if (requests.length < MIN_SAMPLES) return [];
  const out: ApiBreach[] = [];
  const uptime = Math.round((requests.filter((item) => item.status < 500).length / requests.length) * 1000) / 10;
  if (uptimeLevel(uptime) === "WARNING" || uptimeLevel(uptime) === "CRITICAL") out.push({ metric: "uptime", level: uptimeLevel(uptime) === "CRITICAL" ? "CRITICAL" : "WARNING", text: `${uptime}% of requests succeeded in the last 24 hours (target ${HEALTH_THRESHOLDS.apiUptime.warnBelow}%).` });
  const timed = requests.filter((item) => typeof item.durationMs === "number");
  const average = timed.length ? Math.round(timed.reduce((sum, item) => sum + (item.durationMs ?? 0), 0) / timed.length) : 0;
  if (responseLevel(average) === "WARNING" || responseLevel(average) === "CRITICAL") out.push({ metric: "response", level: responseLevel(average) === "CRITICAL" ? "CRITICAL" : "WARNING", text: `Requests took ${average}ms on average in the last 24 hours (warning above ${HEALTH_THRESHOLDS.responseMs.warnAbove.toLocaleString("en")}ms).` });
  return out;
}

@Injectable()
export class InfraExtrasService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("Regression");
  private timer: NodeJS.Timeout | null = null;
  private watch: NodeJS.Timeout | null = null;

  onModuleInit() {
    if (process.env.MONITOR_ALERTS !== "off") {
      this.watch = setInterval(() => {
        void this.alertOnBreach().catch((error) => this.log.error(error));
        if (process.env.NODE_ENV === "production") void this.flagMissingAgreements().catch((error) => this.log.error(error));
      }, 15 * 60_000);
      this.watch.unref();
    }
    if (process.env.REGRESSION_SCHEDULER === "off") return;
    setTimeout(() => void this.runRegression("STARTUP", null).catch((error) => this.log.error(error)), 20_000).unref();
    this.timer = setInterval(() => void this.runRegression("DAILY", null).catch((error) => this.log.error(error)), 24 * 3_600_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    if (this.watch) clearInterval(this.watch);
  }

  /**
   * A school holding families' records without an accepted data processing agreement is raised with its account manager — or, with
   * none assigned, the platform leads — once a week until it accepts.
   */
  async flagMissingAgreements(now = new Date()): Promise<number> {
    const schools = await prisma.school.findMany({
      where: { deletedAt: null, status: { not: "DELETED" }, isPersonalWorkspace: false, dpaStatus: { not: "SIGNED" }, guardians: { some: {} } },
      select: { id: true, name: true, accountManager: { select: { id: true, schoolId: true, email: true, isActive: true } } }
    });
    let flagged = 0;
    for (const school of schools) {
      if (await prisma.auditLog.findFirst({ where: { entityType: "DpaFlag", entityId: school.id, createdAt: { gte: new Date(now.getTime() - 7 * 24 * 3_600_000) } }, select: { id: true } })) continue;
      const title = `No data processing agreement: ${school.name}`;
      const body = `${school.name} holds family records and has not accepted the agreement. It cannot upload more until its Proprietor accepts it.`;
      const manager = school.accountManager?.isActive ? school.accountManager : null;
      if (manager) {
        await prisma.notificationLog.create({ data: { schoolId: manager.schoolId, userId: manager.id, channel: "IN_APP", title, body, status: "SENT", metadata: { kind: "DPA_MISSING", schoolId: school.id } } });
        if (manager.email) await sendEmail({ to: manager.email, subject: title, text: body }).catch(() => undefined);
      } else {
        await tellPlatformLeads(title, body, { kind: "DPA_MISSING", schoolId: school.id });
      }
      await prisma.auditLog.create({ data: { schoolId: school.id, action: AuditAction.UPDATE, entityType: "DpaFlag", entityId: school.id, metadata: { summary: title, toManager: Boolean(manager) } } });
      flagged += 1;
    }
    return flagged;
  }

  /** Tells the Platform Owner and Super Admins about a breached threshold, once a day for each metric and level. */
  async alertOnBreach(now = new Date()): Promise<number> {
    const since = new Date(now.getTime() - 24 * 3_600_000);
    const breaches: Array<{ metric: string; level: string; text: string }> = apiBreaches(await prisma.apiUsageLog.findMany({ where: { createdAt: { gte: since } }, select: { status: true, durationMs: true } }));
    // A missed backup is as urgent as a failed one. Only the live server is expected to be taking them.
    if (process.env.NODE_ENV === "production" && !(await prisma.backupRecord.findFirst({ where: { status: "SUCCESS", startedAt: { gte: new Date(now.getTime() - 26 * 3_600_000) } }, select: { id: true } }))) {
      breaches.push({ metric: "backup", level: "CRITICAL", text: "No good database backup has finished in the last 26 hours." });
    }
    if (!breaches.length) return 0;
    let sent = 0;
    for (const breach of breaches) {
      const key = `${breach.metric}:${breach.level}`;
      if (await prisma.auditLog.findFirst({ where: { entityType: "InfraAlert", entityId: key, createdAt: { gte: since } }, select: { id: true } })) continue;
      const title = `${breach.level === "CRITICAL" ? "Critical" : "Warning"}: ${breach.metric === "uptime" ? "API uptime" : breach.metric === "backup" ? "database backup missed" : "API response time"}`;
      const told = await tellPlatformLeads(title, `${breach.text}\n\nSee Infrastructure in the Back Office.`, { kind: "INFRA_ALERT", metric: breach.metric });
      await prisma.auditLog.create({ data: { action: AuditAction.UPDATE, entityType: "InfraAlert", entityId: key, metadata: { summary: breach.text, told, how: howToldPlatform() } } });
      sent += 1;
    }
    return sent;
  }

  /** The golden-dataset checks, run through the real calculation code and kept so the page can say when they last passed. */
  async runRegression(trigger: "MANUAL" | "STARTUP" | "DAILY", userId: string | null) {
    const result = runGolden();
    const row = await prisma.regressionRun.create({ data: { passed: result.passed, total: result.total, failures: result.failures as never, trigger, ranById: userId } });
    if (result.failures.length) await prisma.securityIncident.create({ data: { type: "Calculation regression", severity: "HIGH", description: `${result.failures.length} golden case${result.failures.length === 1 ? "" : "s"} no longer give the known answer: ${result.failures.map((failure) => failure.name).join("; ")}` } }).catch(() => undefined);
    return { id: row.id, ...result };
  }

  async runRegressionAs(session: SessionPayload) {
    const actor = await prisma.user.findFirst({ where: { OR: [{ id: session.userId }, { email: session.email }] }, select: { id: true } });
    const result = await this.runRegression("MANUAL", actor?.id ?? null);
    await prisma.auditLog.create({ data: { actorId: actor?.id ?? null, action: AuditAction.UPDATE, entityType: "RegressionRun", entityId: result.id, metadata: { passed: result.passed, total: result.total } } });
    return result;
  }

  /** Who answers for an outside service the platform depends on. */
  async setIntegrationOwner(session: SessionPayload, body: unknown) {
    const input = z.object({ name: z.string().trim().min(2), ownerId: z.string().trim().optional().transform((v) => v || undefined) }).parse(body);
    if (!input.ownerId) {
      await prisma.integrationOwner.deleteMany({ where: { name: input.name } });
      return { name: input.name, ownerId: null };
    }
    const person = await prisma.user.findFirst({ where: { id: input.ownerId, deletedAt: null, isActive: true } });
    if (!person) throw new BadRequestException("That person is not on the team.");
    await prisma.integrationOwner.upsert({ where: { name: input.name }, create: { name: input.name, ownerId: input.ownerId }, update: { ownerId: input.ownerId } });
    await prisma.auditLog.create({ data: { actorId: person.id === session.userId ? person.id : (await prisma.user.findFirst({ where: { OR: [{ id: session.userId }, { email: session.email }] }, select: { id: true } }))?.id ?? null, action: AuditAction.SETTINGS_UPDATE, entityType: "IntegrationOwner", entityId: input.name, metadata: { ownerId: input.ownerId } } });
    return { name: input.name, ownerId: input.ownerId };
  }

  async computationMonitoring(): Promise<{ data: SuperAdminComputationMonitoring }> {
    const now = new Date();
    const ninetyDaysAgo = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);

    const [
      pendingApprovalCount,
      oldestPendingAssessment,
      pendingBroadsheetCount,
      oldestPendingBroadsheet,
      recentApprovedBroadsheets,
      pendingReportCardCount,
      oldestPendingReportCard
    ] = await Promise.all([
      prisma.academicAssessment.count({ where: { status: "MARKED", school: { deletedAt: null } } }),
      prisma.academicAssessment.findFirst({
        where: { status: "MARKED", school: { deletedAt: null } },
        orderBy: { updatedAt: "asc" },
        include: { school: { select: { name: true } }, classRoom: { select: { name: true } }, subject: { select: { name: true } } }
      }),
      prisma.broadsheet.count({ where: { status: { in: ["DRAFT", "IN_REVIEW", "CORRECTION_REQUESTED"] }, school: { deletedAt: null } } }),
      prisma.broadsheet.findFirst({
        where: { status: { in: ["DRAFT", "IN_REVIEW", "CORRECTION_REQUESTED"] }, school: { deletedAt: null } },
        orderBy: { createdAt: "asc" },
        include: { school: { select: { name: true } }, classRoom: { select: { name: true } } }
      }),
      prisma.broadsheet.findMany({
        where: { approvedAt: { not: null, gte: ninetyDaysAgo }, school: { deletedAt: null } },
        select: { createdAt: true, approvedAt: true }
      }),
      prisma.reportCard.count({ where: { status: "DRAFT", school: { deletedAt: null } } }),
      prisma.reportCard.findFirst({
        where: { status: "DRAFT", school: { deletedAt: null } },
        orderBy: { createdAt: "asc" },
        include: { school: { select: { name: true } }, student: { select: { firstName: true, lastName: true } } }
      })
    ]);

    const assessmentOldestAgeHours = oldestPendingAssessment ? hoursBetween(oldestPendingAssessment.updatedAt, now) : null;
    const broadsheetOldestAgeHours = oldestPendingBroadsheet ? hoursBetween(oldestPendingBroadsheet.createdAt, now) : null;
    const reportCardOldestAgeHours = oldestPendingReportCard ? hoursBetween(oldestPendingReportCard.createdAt, now) : null;

    const compileDurations = recentApprovedBroadsheets
      .filter((b): b is { createdAt: Date; approvedAt: Date } => b.approvedAt !== null)
      .map((b) => hoursBetween(b.createdAt, b.approvedAt));
    const avgCompileHours = compileDurations.length
      ? Math.round((compileDurations.reduce((sum, h) => sum + h, 0) / compileDurations.length) * 10) / 10
      : null;

    /* what the computation has actually done: runs, how long they took, who keeps re-running them, and frameworks that cannot compute */
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const [runs, components] = await Promise.all([
      prisma.computationRun.findMany({ where: { createdAt: { gte: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000) } }, select: { schoolId: true, durationMs: true, records: true, recompute: true, reason: true, traceChecked: true, traceMatched: true, createdAt: true } }),
      prisma.sectionAssessmentComponent.findMany({ where: { isActive: true, school: { deletedAt: null } }, select: { schoolId: true, section: true, weight: true, school: { select: { name: true } } } })
    ]);
    const percentile = (values: number[], q: number) => (values.length ? values.slice().sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * q))] : null);
    const today = runs.filter((run) => run.createdAt >= startOfDay);
    const schoolNames = new Map((await prisma.school.findMany({ where: { id: { in: Array.from(new Set(runs.map((run) => run.schoolId))) } }, select: { id: true, name: true } })).map((school) => [school.id, school.name]));
    const bySchool = new Map<string, { records: number; durations: number[]; recomputes: number; untraced: number }>();
    for (const run of runs) {
      const row = bySchool.get(run.schoolId) ?? { records: 0, durations: [], recomputes: 0, untraced: 0 };
      row.records += run.records;
      // Results a run checked but could not tie back to the recorded scores, kept per school so the page can say whose they are.
      if (run.traceChecked !== null) row.untraced += Math.max(0, run.traceChecked - (run.traceMatched ?? 0));
      row.durations.push(run.durationMs);
      if (run.recompute) row.recomputes += 1;
      bySchool.set(run.schoolId, row);
    }
    const frameworkTotals = new Map<string, { school: string; section: string; total: number }>();
    for (const component of components) {
      const key = `${component.schoolId}:${component.section}`;
      const row = frameworkTotals.get(key) ?? { school: component.school.name, section: component.section, total: 0 };
      row.total += component.weight;
      frameworkTotals.set(key, row);
    }
    const failingFrameworks = Array.from(frameworkTotals.values()).filter((row) => Math.abs(row.total - 100) > 0.01);
    const traced = runs.filter((run) => run.traceChecked !== null);
    const traceChecked = traced.reduce((sum, run) => sum + (run.traceChecked ?? 0), 0);
    const traceMatched = traced.reduce((sum, run) => sum + (run.traceMatched ?? 0), 0);
    const latestRegression = await prisma.regressionRun.findFirst({ orderBy: { ranAt: "desc" } });
    const computation = {
      trace: { checked: traceChecked, matched: traceMatched, pct: traceChecked ? Math.round((traceMatched / traceChecked) * 1000) / 10 : null },
      regression: latestRegression ? { ranAt: latestRegression.ranAt.toISOString(), passed: latestRegression.passed, total: latestRegression.total, trigger: latestRegression.trigger, failures: latestRegression.failures as Array<{ name: string }> } : null,
      recomputes: runs.filter((run) => run.recompute).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, 10).map((run) => ({ school: schoolNames.get(run.schoolId) ?? "A school", reason: run.reason ?? "No reason recorded", at: run.createdAt.toISOString() })),
      runsToday: today.length,
      schoolsToday: new Set(today.map((run) => run.schoolId)).size,
      medianMs: percentile(runs.map((run) => run.durationMs), 0.5),
      p95Ms: percentile(runs.map((run) => run.durationMs), 0.95),
      failingFrameworks,
      bySchool: Array.from(bySchool.entries()).map(([schoolId, row]) => ({ school: schoolNames.get(schoolId) ?? "A school", runs: row.durations.length, records: row.records, medianMs: percentile(row.durations, 0.5), recomputes: row.recomputes, untraced: row.untraced, state: row.untraced > 0 ? "NEEDS ATTENTION" : row.recomputes >= 4 ? "INVESTIGATE" : percentile(row.durations, 0.95)! > 15_000 ? "SLOW" : "HEALTHY" })).sort((a, b) => b.untraced - a.untraced || b.recomputes - a.recomputes || b.records - a.records).slice(0, 12)
    };

    return {
      data: {
        computation,
        assessments: {
          pendingApproval: pendingApprovalCount,
          oldestAgeHours: assessmentOldestAgeHours,
          oldestLabel: oldestPendingAssessment
            ? `${oldestPendingAssessment.school.name} · ${oldestPendingAssessment.classRoom.name} · ${oldestPendingAssessment.subject.name}`
            : null,
          status: ageStatus(assessmentOldestAgeHours)
        },
        broadsheets: {
          pending: pendingBroadsheetCount,
          oldestAgeHours: broadsheetOldestAgeHours,
          oldestLabel: oldestPendingBroadsheet ? `${oldestPendingBroadsheet.school.name} · ${oldestPendingBroadsheet.classRoom.name}` : null,
          status: ageStatus(broadsheetOldestAgeHours),
          avgCompileHours
        },
        reportCards: {
          pending: pendingReportCardCount,
          oldestAgeHours: reportCardOldestAgeHours,
          oldestLabel: oldestPendingReportCard
            ? `${oldestPendingReportCard.school.name} · ${oldestPendingReportCard.student.firstName} ${oldestPendingReportCard.student.lastName}`
            : null,
          status: ageStatus(reportCardOldestAgeHours)
        },
        generatedAt: now.toISOString()
      }
    };
  }
}
