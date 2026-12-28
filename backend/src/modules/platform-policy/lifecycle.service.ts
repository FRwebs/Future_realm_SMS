import { ensureTriggerTemplates } from "./trigger-defaults";
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { AuditAction, type Prisma } from "@prisma/client";

import { prisma } from "../../../../src/lib/db/prisma";
import { REAL_STUDENTS } from "../super-admin/sample";
import { type TriggerKey } from "./triggers";
import { howTold, tellSchoolOwners } from "./school-notice";
import { PolicyService } from "./policy.service";
import type { Policy } from "./policy.shared";
import { schoolStage } from "../../../../src/lib/domain/school-stage";

/**
 * What the platform does about a school's trial and its silence, by the day counts in the platform policy.
 *
 *  Trial ends → read-only for `readOnlyDays` (the school can read and export, not change) → locked.
 *  Nobody signs in → watch → dormant, and the owner is told → the web address is released after `noticeDays`, unless
 *  somebody signs in first. A school that pays is never released automatically — it is flagged for a person to decide.
 *
 * Every transition is written to the audit log, tells the people it affects, and can be previewed before it runs.
 */

const DAY = 86_400_000;

export type LifecycleKind = "SUSPENSION_COMING" | "REACTIVATION_ENDED" | "CONCESSION_DUE" | "CONCESSION_EXPIRED" | "TRIAL_ENDING" | "TRIAL_READ_ONLY" | "TRIAL_LOCK_DUE" | "TRIAL_LOCK" | "DORMANT_WATCH" | "DORMANT" | "RECOVERED" | "ADDRESS_RELEASE" | "OVERDUE_GRACE" | "INVOICE_DUE_SOON";

export type SchoolFacts = {
  status: string; billingStatus: string; isPersonalWorkspace: boolean;
  trialEndsAt: Date | null; createdAt: Date;
  dormantAt: Date | null; dormancyNoticeAt: Date | null; addressReleaseDueAt: Date | null;
  /** The due date of the oldest platform invoice still unpaid, if any. */
  overdueSince?: Date | null;
  /** The due date of the soonest platform invoice that is unpaid and not yet due, if any. */
  nextDueAt?: Date | null;
};

export type Done = { kind: LifecycleKind; at: Date };

/** What should happen to one school now. Pure: the same facts and policy always give the same answer. */
export function decide(school: SchoolFacts, lastLoginAt: Date | null, policy: Policy, now: Date, done: Done[] = []): LifecycleKind[] {
  if (school.isPersonalWorkspace || school.status === "ARCHIVED" || school.status === "DELETED") return [];
  const out: LifecycleKind[] = [];
  const sent = (kind: LifecycleKind, since: Date | null) => done.some((entry) => entry.kind === kind && (!since || entry.at >= since));

  /* the trial */
  if (school.billingStatus === "TRIAL" && school.trialEndsAt) {
    const ended = school.trialEndsAt.getTime();
    const lockAt = ended + policy.trial.readOnlyDays * DAY;
    if (school.status === "TRIAL") {
      if (now.getTime() >= ended) out.push(policy.trial.readOnlyDays > 0 ? "TRIAL_READ_ONLY" : "TRIAL_LOCK");
      else if (policy.trial.lockReminderDays > 0 && now.getTime() >= ended - policy.trial.lockReminderDays * DAY && !sent("TRIAL_ENDING", school.createdAt)) out.push("TRIAL_ENDING");
    } else if (school.status === "GRACE_PERIOD") {
      if (now.getTime() >= lockAt) out.push("TRIAL_LOCK");
      else if (policy.trial.lockReminderDays > 0 && now.getTime() >= lockAt - policy.trial.lockReminderDays * DAY && !sent("TRIAL_LOCK_DUE", school.trialEndsAt)) out.push("TRIAL_LOCK_DUE");
    }
  }

  /* a subscription that lapsed: an Active school with one of our invoices unpaid past its due date moves to Grace Period (read-only) */
  if (school.status === "ACTIVE" && school.billingStatus !== "TRIAL" && school.overdueSince && now.getTime() >= school.overdueSince.getTime() + policy.invoice.graceAfterDueDays * DAY) out.push("OVERDUE_GRACE");

  /* an invoice of ours is about to fall due: remind the owner once per invoice */
  if (school.status === "ACTIVE" && school.billingStatus !== "TRIAL" && school.nextDueAt && policy.invoice.dueSoonDays > 0) {
    const windowStart = new Date(school.nextDueAt.getTime() - policy.invoice.dueSoonDays * DAY);
    if (now >= windowStart && now < school.nextDueAt && !sent("INVOICE_DUE_SOON", windowStart)) out.push("INVOICE_DUE_SOON");
  }

  /* silence */
  /*
   * Dormancy is about an account nobody is using. A school that was switched off on purpose is not dormant: it
   * was suspended or locked, and its web address is not the dormancy engine's to release. A suspended school
   * used to be swept here all the same, and sat in the Dormancy register with a release date (BA-021).
   */
  if (school.status === "SUSPENDED") return out;
  const reference = lastLoginAt ?? school.createdAt;
  const inactiveDays = (now.getTime() - reference.getTime()) / DAY;
  /*
   * The short trial timings apply to a school that is on a trial — one the engine has not yet moved on.
   * `billingStatus` stays "TRIAL" after the trial ends and until a plan is paid for, so reading it alone gave
   * schools whose trial was over the trial's 21-day dormancy and 7-day notice instead of the ordinary 120 and
   * 30: that is how two schools on no trial at all were given a week's notice and marked dormant 38 days after
   * their last sign-in (BA-021). A trial with no end date on record is read as still running, not as over.
   */
  const onTrial = school.status === "TRIAL" && (school.trialEndsAt === null || school.trialEndsAt.getTime() > now.getTime());
  const watchAfter = onTrial ? policy.dormancy.trialWatchDays : policy.dormancy.watchDays;
  const dormantAfter = onTrial ? policy.dormancy.trialDormantDays : policy.dormancy.dormantDays;
  if (school.dormantAt && lastLoginAt && lastLoginAt > school.dormantAt) {
    out.push("RECOVERED");
  } else if (!school.dormantAt && inactiveDays >= dormantAfter) {
    out.push("DORMANT");
  } else if (school.dormantAt && school.addressReleaseDueAt && now >= school.addressReleaseDueAt) {
    out.push("ADDRESS_RELEASE");
  } else if (!school.dormantAt && inactiveDays >= watchAfter && !sent("DORMANT_WATCH", reference)) {
    out.push("DORMANT_WATCH");
  }
  return out;
}

@Injectable()
export class LifecycleService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("Lifecycle");
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly policy: PolicyService) {}

  onModuleInit() {
    void ensureTriggerTemplates().catch((error) => this.log.error(error));
    if (process.env.LIFECYCLE_SCHEDULER === "off") return;
    this.timer = setInterval(() => void this.run().catch((error) => this.log.error(error)), 30 * 60_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async load(now: Date) {
    const policy = await this.policy.get();
    const schools = await prisma.school.findMany({ where: { deletedAt: null, isPersonalWorkspace: false, status: { notIn: ["ARCHIVED", "DELETED"] } }, select: { id: true, name: true, slug: true, subdomain: true, status: true, billingStatus: true, lifecycleNote: true, isPersonalWorkspace: true, trialEndsAt: true, createdAt: true, dormantAt: true, dormancyNoticeAt: true, addressReleaseDueAt: true, ownerEmail: true, accountManagerId: true } });
    const ids = schools.map((school) => school.id);
    const [logins, history, owing, upcoming] = await Promise.all([
      prisma.loginAttempt.groupBy({ by: ["schoolId"], where: { schoolId: { in: ids }, success: true }, _max: { createdAt: true } }),
      prisma.auditLog.findMany({ where: { schoolId: { in: ids }, entityType: "Lifecycle" }, select: { schoolId: true, metadata: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 5000 }),
      prisma.platformInvoice.groupBy({ by: ["schoolId"], where: { schoolId: { in: ids }, status: { in: ["PENDING", "SENT", "OVERDUE", "PARTIALLY_PAID"] }, dueAt: { lt: now } }, _min: { dueAt: true } }),
      prisma.platformInvoice.groupBy({ by: ["schoolId"], where: { schoolId: { in: ids }, status: { in: ["PENDING", "SENT", "PARTIALLY_PAID"] }, dueAt: { gte: now } }, _min: { dueAt: true } }),
    ]);
    const nextDueOf = new Map(upcoming.map((row) => [row.schoolId, row._min.dueAt]));
    const overdueOf = new Map(owing.map((row) => [row.schoolId, row._min.dueAt]));
    const lastLogin = new Map(logins.filter((row) => row.schoolId).map((row) => [row.schoolId as string, row._max.createdAt]));
    const doneOf = new Map<string, Done[]>();
    for (const row of history) {
      const kind = (row.metadata as { kind?: LifecycleKind } | null)?.kind;
      if (kind && row.schoolId) doneOf.set(row.schoolId, [...(doneOf.get(row.schoolId) ?? []), { kind, at: row.createdAt }]);
    }
    return schools.map((school) => ({ school, lastLoginAt: lastLogin.get(school.id) ?? null, actions: decide({ ...school, overdueSince: overdueOf.get(school.id) ?? null, nextDueAt: nextDueOf.get(school.id) ?? null }, lastLogin.get(school.id) ?? null, policy, now, doneOf.get(school.id) ?? []) })).filter((entry) => entry.actions.length);
  }

  /** Concessions that need a reminder (30 days out) or have run out. */
  private async concessionsDue(now: Date) {
    const rows = await prisma.schoolConcession.findMany({ where: { status: "VERIFIED", expiresAt: { not: null, lte: new Date(now.getTime() + 30 * DAY) } }, include: { school: { select: { id: true, name: true, ownerEmail: true, status: true } } } });
    const sent = await prisma.auditLog.findMany({ where: { entityType: "Lifecycle", entityId: { in: rows.map((row) => row.id) } }, select: { entityId: true, metadata: true } });
    const done = new Set(sent.map((row) => `${row.entityId}:${(row.metadata as { kind?: string } | null)?.kind}`));
    return rows.flatMap((row) => {
      const expired = (row.expiresAt as Date) <= now;
      const kind: LifecycleKind = expired ? "CONCESSION_EXPIRED" : "CONCESSION_DUE";
      return done.has(`${row.id}:${kind}`) ? [] : [{ row, kind }];
    });
  }

  /**
   * Schools reactivated for a period that is nearly over, and whose owner has not been warned about this one yet.
   *
   * A school could be suspended with no warning at all: every other ending on the platform is announced in
   * advance, but this one simply arrived (BA-096). The window is the same `lockReminderDays` used before a trial
   * locks, because it is the same thing from the school's side — the day it stops being able to work.
   */
  private async reactivationsEnding(now: Date, withinDays: number) {
    if (withinDays <= 0) return [];
    const schools = await prisma.school.findMany({
      where: { deletedAt: null, status: "ACTIVE", activeUntil: { gt: now, lte: new Date(now.getTime() + withinDays * DAY) } },
      select: { id: true, name: true, ownerEmail: true, status: true, activeUntil: true }
    });
    if (!schools.length) return [];
    // One warning per reactivation: the audit entry for this school carries the date it was warned about.
    const told = await prisma.auditLog.findMany({
      where: { entityType: "Lifecycle", schoolId: { in: schools.map((school) => school.id) }, metadata: { path: ["kind"], equals: "SUSPENSION_COMING" } },
      select: { schoolId: true, metadata: true }
    });
    const warnedFor = new Set(told.map((row) => `${row.schoolId}:${((row.metadata ?? {}) as { endsAt?: unknown }).endsAt ?? ""}`));
    return schools.filter((school) => !warnedFor.has(`${school.id}:${school.activeUntil?.toISOString() ?? ""}`));
  }

  /** The warning itself. Nothing on the school changes: it is still open, and still open after this is sent. */
  private async warnOfSuspension(school: { id: string; name: string; ownerEmail: string | null; activeUntil: Date | null }, now: Date) {
    const endsAt = school.activeUntil;
    if (!endsAt) return;
    const days = Math.max(1, Math.ceil((endsAt.getTime() - now.getTime()) / DAY));
    const endDate = endsAt.toISOString().slice(0, 10);
    await this.tell(
      school,
      "Your school will be suspended soon",
      `${school.name} was reopened for a period, and that period ends on ${endDate} — ${days} ${days === 1 ? "day" : "days"} from now. Unless it is extended, everyone at the school will be signed out and unable to sign in. Nothing is deleted. Contact your account manager or support to keep it open.`,
      { key: "billing.suspension_coming", vars: { school: school.name, days, endDate } }
    );
    await this.note(school.id, "SUSPENSION_COMING", `Reactivation ends in ${days} ${days === 1 ? "day" : "days"} — owner warned`, { endsAt: endsAt.toISOString() });
  }

  /** Schools reactivated for a period whose period is over. */
  private async reactivationsEnded(now: Date) {
    return prisma.school.findMany({ where: { deletedAt: null, status: "ACTIVE", activeUntil: { not: null, lte: now } }, select: { id: true, name: true, ownerEmail: true, status: true } });
  }

  /** The end of a reactivation: the school is suspended again, its people are switched off and signed out, and its owner is told. */
  private async endReactivation(school: { id: string; name: string; ownerEmail: string | null }, now: Date) {
    await prisma.$transaction([
      prisma.school.update({ where: { id: school.id }, data: { status: "SUSPENDED", billingStatus: "SUSPENDED", activeUntil: null, suspendedAt: now, suspendedReason: "Reactivation period ended", statusReason: "Reactivation period ended", statusChangedAt: now, lifecycleNote: "Reactivation ended: suspended", lifecycleAt: now } }),
      prisma.user.updateMany({ where: { schoolId: school.id, role: { notIn: ["SUPER_ADMIN", "PLATFORM_OWNER"] }, isActive: true }, data: { isActive: false, suspendedAt: now } }),
      prisma.platformSession.updateMany({ where: { schoolId: school.id, revokedAt: null }, data: { revokedAt: now } }),
    ]);
    await this.tell(school, "Your school has been suspended", `${school.name}'s reactivation period has ended, so the school is suspended again. Nothing has been deleted. Contact your account manager or support to have it reopened.`, { key: "billing.suspended", vars: { school: school.name, reason: "its reactivation period ended" } });
    await this.note(school.id, "REACTIVATION_ENDED", "Reactivation period ended — school suspended");
  }

  /** What would happen if the engine ran now — nothing is changed. */
  async preview(now = new Date()) {
    const entries = await this.load(now);
    const due = await this.concessionsDue(now);
    const ended = await this.reactivationsEnded(now);
    const policy = await this.policy.get();
    const ending = await this.reactivationsEnding(now, policy.trial.lockReminderDays);
    return [
      ...ending.map((school) => ({ schoolId: school.id, school: school.name, kind: "SUSPENSION_COMING" as LifecycleKind, status: schoolStage({ status: school.status }), lastLoginAt: null })),
      ...ended.map((school) => ({ schoolId: school.id, school: school.name, kind: "REACTIVATION_ENDED" as LifecycleKind, status: schoolStage({ status: school.status }), lastLoginAt: null })),
      ...entries.flatMap((entry) => entry.actions.map((kind) => ({ schoolId: entry.school.id, school: entry.school.name, kind, status: schoolStage({ status: entry.school.status, billingStatus: entry.school.billingStatus, dormantAt: entry.school.dormantAt, lifecycleNote: entry.school.lifecycleNote, signedInEver: entry.lastLoginAt !== null }), lastLoginAt: entry.lastLoginAt?.toISOString() ?? null }))),
      ...due.map(({ row, kind }) => ({ schoolId: row.school.id, school: row.school.name, kind, status: schoolStage({ status: row.school.status }), lastLoginAt: null })),
    ];
  }

  async run(now = new Date()): Promise<Array<{ school: string; kind: LifecycleKind }>> {
    if (this.running) return [];
    this.running = true;
    const applied: Array<{ school: string; kind: LifecycleKind }> = [];
    try {
      const policy = await this.policy.get();
      for (const entry of await this.load(now)) {
        for (const kind of entry.actions) {
          try {
            await this.apply(entry.school, kind, policy, now);
            applied.push({ school: entry.school.name, kind });
          } catch (error) {
            this.log.warn(`${entry.school.name} · ${kind}: ${error instanceof Error ? error.message : "failed"}`);
          }
        }
      }
      for (const school of await this.reactivationsEnding(now, policy.trial.lockReminderDays)) {
        try {
          await this.warnOfSuspension(school, now);
          applied.push({ school: school.name, kind: "SUSPENSION_COMING" });
        } catch (error) {
          this.log.warn(`${school.name} · SUSPENSION_COMING: ${error instanceof Error ? error.message : "failed"}`);
        }
      }
      for (const school of await this.reactivationsEnded(now)) {
        try {
          await this.endReactivation(school, now);
          applied.push({ school: school.name, kind: "REACTIVATION_ENDED" });
        } catch (error) {
          this.log.warn(`${school.name} · REACTIVATION_ENDED: ${error instanceof Error ? error.message : "failed"}`);
        }
      }
      for (const { row, kind } of await this.concessionsDue(now)) {
        try {
          const school = { id: row.school.id, ownerEmail: row.school.ownerEmail };
          if (kind === "CONCESSION_DUE") {
            await this.tell(school, "Your discount needs verifying again", `${row.school.name}'s ${row.kind === "NGO" ? "NGO" : "mission"} discount ends on ${(row.expiresAt as Date).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}. Send your current registration evidence to your account manager before then, or the school returns to the plan it was on before the discount.`, { key: "discount.reverify", vars: { school: row.school.name, kind: row.kind === "NGO" ? "NGO" : "mission", endDate: (row.expiresAt as Date).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) } });
            await this.note(row.school.id, kind, "Concession ending — owner told", { concessionId: row.id });
          } else {
            await prisma.$transaction([
              prisma.schoolConcession.update({ where: { id: row.id }, data: { status: "EXPIRED" } }),
              prisma.school.update({ where: { id: row.school.id }, data: { plan: row.priorPlan && row.priorPlan !== "CUSTOM" ? (row.priorPlan as never) : "STANDARD", lifecycleNote: "Concession expired", lifecycleAt: now } }),
            ]);
            await this.tell(school, "Your discount has ended", `${row.school.name}'s ${row.kind === "NGO" ? "NGO" : "mission"} discount was not re-verified and has ended, so the school is back on the plan it was on before. Send your evidence to your account manager to be considered again.`, { key: "discount.ended", vars: { school: row.school.name, kind: row.kind === "NGO" ? "NGO" : "mission" } });
            await this.note(row.school.id, kind, "Concession expired — school moved off the discounted plan", { concessionId: row.id });
          }
          await prisma.auditLog.create({ data: { schoolId: row.school.id, action: AuditAction.UPDATE, entityType: "Lifecycle", entityId: row.id, metadata: { kind, concessionId: row.id } as Prisma.InputJsonValue } });
          applied.push({ school: row.school.name, kind });
        } catch (error) {
          this.log.warn(`${row.school.name} · ${kind}: ${error instanceof Error ? error.message : "failed"}`);
        }
      }
    } finally {
      this.running = false;
    }
    return applied;
  }

  /** How the last notice went out, kept until the entry that records it is written, so the record says what really happened. */
  private lastTold: string | null = null;

  private async tell(school: { id: string; ownerEmail: string | null }, subjectIn: string, bodyIn: string, trigger?: { key: TriggerKey; vars: Record<string, string | number> }) {
    this.lastTold = howTold(Boolean(school.ownerEmail));
    return tellSchoolOwners(school, subjectIn, bodyIn, trigger); // switched off by hand in Communications → Triggers, or worded from an attached template
  }

  private async note(schoolId: string, kind: LifecycleKind, summary: string, extra: Record<string, unknown> = {}) {
    const told = this.lastTold;
    this.lastTold = null;
    await prisma.auditLog.create({ data: { schoolId, action: AuditAction.UPDATE, entityType: "Lifecycle", entityId: schoolId, metadata: { kind, summary, ...(told ? { told } : {}), automatic: true, ...extra } as Prisma.InputJsonValue } });
  }

  private async apply(school: { id: string; name: string; slug: string; subdomain: string | null; ownerEmail: string | null; accountManagerId: string | null; trialEndsAt: Date | null }, kind: LifecycleKind, policy: Policy, now: Date) {
    const stamp = { lifecycleAt: now };
    const day = (date: Date) => date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
    switch (kind) {
      case "TRIAL_ENDING": {
        await this.tell(school, "Your free trial ends soon", `${school.name}'s trial ends on ${school.trialEndsAt ? day(school.trialEndsAt) : "its end date"}. Choose a plan in Subscription & Billing to carry on without a break.`, { key: "trial.ending", vars: { school: school.name, endDate: school.trialEndsAt ? day(school.trialEndsAt) : "its end date" } });
        await this.note(school.id, kind, "Trial ending — owner reminded");
        break;
      }
      case "TRIAL_READ_ONLY": {
        const lockOn = new Date(now.getTime() + policy.trial.readOnlyDays * DAY);
        await prisma.school.update({ where: { id: school.id }, data: { status: "GRACE_PERIOD", statusReason: "Trial ended — read-only until a plan is chosen", statusChangedAt: now, lifecycleNote: "Trial ended: read-only", ...stamp } });
        await this.tell(school, "Your free trial has ended", `${school.name} is now read-only: everything can be read and exported, but nothing can be changed. Choose a plan before ${day(lockOn)} to switch editing back on; after that the school is locked and only support can reopen it.`, { key: "trial.ended", vars: { school: school.name, lockDate: day(lockOn) } });
        await this.note(school.id, kind, "Trial ended — school made read-only", { lockOn: lockOn.toISOString() });
        break;
      }
      case "OVERDUE_GRACE": {
        await prisma.school.update({ where: { id: school.id }, data: { status: "GRACE_PERIOD", billingStatus: "OVERDUE", statusReason: "Subscription invoice unpaid past its due date — read-only until it is paid", statusChangedAt: now, lifecycleNote: "Payment overdue: read-only", ...stamp } });
        await this.tell(school, "Your subscription payment is overdue", `${school.name} is now read-only: everything can be read and exported, but nothing can be changed until the overdue invoice is paid. Pay in Subscription & Billing and editing switches back on at once.`, { key: "billing.overdue", vars: { school: school.name } });
        await this.note(school.id, kind, "Invoice unpaid past its due date — school moved to Grace Period");
        break;
      }
      case "INVOICE_DUE_SOON": {
        const invoice = await prisma.platformInvoice.findFirst({ where: { schoolId: school.id, status: { in: ["PENDING", "SENT", "PARTIALLY_PAID"] }, dueAt: { gte: now } }, orderBy: { dueAt: "asc" } });
        if (!invoice) break;
        const total = `${Number(invoice.amount) + Number(invoice.taxAmount)} ${invoice.currency}`;
        await this.tell(school, "An invoice is due soon", `Invoice ${invoice.invoiceNo} of ${total} for ${school.name} falls due on ${day(invoice.dueAt)}. Pay it in Subscription & Billing to keep editing switched on.`, { key: "billing.due_soon", vars: { school: school.name, invoiceNo: invoice.invoiceNo, amount: total, dueDate: day(invoice.dueAt) } });
        await this.note(school.id, kind, `Invoice ${invoice.invoiceNo} falls due soon — owner reminded`, { invoiceNo: invoice.invoiceNo });
        break;
      }
      case "TRIAL_LOCK_DUE": {
        await this.tell(school, "Your school will be locked soon", `${school.name} is read-only and will be locked in ${policy.trial.lockReminderDays} days unless a plan is chosen.`, { key: "trial.lock_reminder", vars: { school: school.name, days: policy.trial.lockReminderDays } });
        await this.note(school.id, kind, "Lock reminder sent");
        break;
      }
      case "TRIAL_LOCK": {
        await prisma.$transaction([
          prisma.school.update({ where: { id: school.id }, data: { status: "SUSPENDED", activeUntil: null, suspendedAt: now, suspendedReason: "Trial ended and no plan chosen", statusReason: "Trial ended and no plan chosen", statusChangedAt: now, lifecycleNote: "Trial ended: locked", ...stamp } }),
          prisma.platformSession.updateMany({ where: { schoolId: school.id, revokedAt: null }, data: { revokedAt: now } }),
        ]);
        await this.tell(school, "Your school has been locked", `${school.name} was locked because the trial ended without a plan. Nothing has been deleted. Contact your account manager or support and they can reopen it once a plan is agreed.`, { key: "trial.locked", vars: { school: school.name } });
        await this.note(school.id, kind, "School locked after the trial");
        break;
      }
      case "DORMANT_WATCH": {
        const onTrial = (await prisma.school.findUnique({ where: { id: school.id }, select: { billingStatus: true } }))?.billingStatus === "TRIAL";
        const watchDays = onTrial ? policy.dormancy.trialWatchDays : policy.dormancy.watchDays;
        if (school.accountManagerId) await prisma.notificationLog.create({ data: { schoolId: school.id, userId: school.accountManagerId, channel: "IN_APP", title: `${school.name} has gone quiet`, body: `Nobody at ${school.name} has signed in for ${watchDays} days. A call now is cheaper than a lost school.`, status: "QUEUED", sentAt: now } });
        await prisma.school.update({ where: { id: school.id }, data: { lifecycleNote: "Inactivity watch", ...stamp } });
        await this.note(school.id, kind, `Inactivity watch · ${watchDays} days without a sign-in`);
        break;
      }
      case "DORMANT": {
        const onTrial = (await prisma.school.findUnique({ where: { id: school.id }, select: { billingStatus: true } }))?.billingStatus === "TRIAL";
        const dormantDays = onTrial ? policy.dormancy.trialDormantDays : policy.dormancy.dormantDays;
        const due = new Date(now.getTime() + (onTrial ? policy.dormancy.trialNoticeDays : policy.dormancy.noticeDays) * DAY);
        await prisma.school.update({ where: { id: school.id }, data: { dormantAt: now, dormancyNoticeAt: now, addressReleaseDueAt: due, lifecycleNote: "Dormant — owner told", ...stamp } });
        await this.tell(school, "Your school has been inactive", `Nobody has signed in to ${school.name} for ${dormantDays} days. Its web address (${school.subdomain ?? school.slug}) will be released on ${day(due)} unless someone signs in before then. Nothing else is deleted.`, { key: "dormant.notice", vars: { school: school.name, days: dormantDays, address: school.subdomain ?? school.slug, releaseDate: day(due) } });
        await this.note(school.id, kind, "School judged dormant — owner told", { releaseDue: due.toISOString() });
        break;
      }
      case "RECOVERED": {
        await prisma.school.update({ where: { id: school.id }, data: { dormantAt: null, dormancyNoticeAt: null, addressReleaseDueAt: null, lifecycleNote: "Back in use", ...stamp } });
        await this.note(school.id, kind, "Somebody signed in — dormancy cleared");
        break;
      }
      case "ADDRESS_RELEASE": {
        // The release check: an address is never returned to the pool while real children's records sit behind it. It is held
        // for as long as that is true, and a person is told once.
        const real = await prisma.student.count({ where: { schoolId: school.id, ...REAL_STUDENTS } });
        if (real > 0) {
          const held = `Release held — ${real} real student${real === 1 ? "" : "s"} on the roll`;
          const current = await prisma.school.findUnique({ where: { id: school.id }, select: { lifecycleNote: true } });
          if (current?.lifecycleNote !== held) {
            await prisma.school.update({ where: { id: school.id }, data: { lifecycleNote: held, ...stamp } });
            const people = await prisma.user.findMany({ where: { OR: [{ id: school.accountManagerId ?? "" }, { role: { in: ["SUPER_ADMIN", "PLATFORM_OWNER"] } }], isActive: true }, select: { id: true, schoolId: true } });
            for (const person of people) await prisma.notificationLog.create({ data: { schoolId: person.schoolId, userId: person.id, channel: "IN_APP", title: `${school.name}'s address is held`, body: `${school.name} has been dormant past its release date but holds ${real} real student record${real === 1 ? "" : "s"}, so its web address stays held until a person decides.`, status: "SENT", metadata: { kind: "RELEASE_HELD", schoolId: school.id } } });
            await this.note(school.id, kind, held, { students: real });
          }
          break;
        }
        const address = school.subdomain ?? school.slug;
        const clock = await prisma.school.findUnique({ where: { id: school.id }, select: { dormantAt: true, addressReleaseDueAt: true } });
        const onTrialThen =
          clock?.dormantAt != null &&
          clock.addressReleaseDueAt != null &&
          clock.addressReleaseDueAt.getTime() - clock.dormantAt.getTime() <= policy.dormancy.trialNoticeDays * DAY;
        const silentDays = onTrialThen ? policy.dormancy.trialDormantDays + policy.dormancy.trialNoticeDays : policy.dormancy.dormantDays + policy.dormancy.noticeDays;
        await prisma.$transaction([
          prisma.webAddressRecord.updateMany({ where: { OR: [{ schoolId: school.id }, { address }] }, data: { state: "RETIRED", schoolId: null, retiredAt: now, releaseEligibleAt: now, changeReason: "Released after dormancy" } }),
          // Only the address goes back. The school is not archived (dormancy never does that); clearing the due date stops a second release.
          prisma.school.update({ where: { id: school.id }, data: { subdomain: null, addressReleaseDueAt: null, lifecycleNote: "Address released", ...stamp } }),
        ]);
        await this.tell(school, "Your web address has been released", `${address} was released after ${silentDays} days of inactivity. Your school and its records are kept; contact support for a new address.`, { key: "address.released", vars: { address, days: silentDays } });
        await this.note(school.id, kind, "Web address released after dormancy", { address });
        break;
      }
    }
  }
}
