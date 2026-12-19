import { markSetupStepsFromRealData } from "../../common/setup-steps";
import { BadRequestException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { AuditAction, Prisma } from "@prisma/client";
import { z } from "zod";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { lowChannelLabel, lowChannels, WALLET_CHANNELS } from "../../../../src/lib/domain/wallet-floor";
import { daysUntil } from "../../../../src/lib/school-clock";
import { sendNotification } from "../../../../src/lib/integrations/notifications";
import { inSchoolCurrency } from "../platform-policy/pricing-snapshot";
import { PaymentsService } from "../subscription-billing/payments.service";
import { platformPolicy } from "../platform-policy/policy.service";
import { tellSchoolOwners } from "../platform-policy/school-notice";
import { renderTrigger, type TriggerKey } from "../platform-policy/triggers";
import { CHANNEL_RATES, TIERS, gatewayMode, json, nextInvoiceNo, quote, round2, schoolOf, taxRate, tierOf } from "../subscription-billing/billing.shared";
import { flag } from "../../../../src/lib/domain/flag";
import { safeCell } from "../../../../src/lib/domain/spreadsheet-safe";

const DAY = 86_400_000;
const OWNER_ROLES = ["SCHOOL_OWNER", "PROPRIETOR", "PRINCIPAL"] as const;
const OPEN_STATUSES = ["SENT", "PARTIALLY_PAID", "OVERDUE"];

/**
 * The trial's communication schedule. A step with `own` is sent by this engine; one with `lifecycle` is sent by the
 * lifecycle engine at the moment the trial changes state, and is only counted here. Days after day 14 count back from the
 * end of the trial, so a policy that shortens or lengthens the trial moves them with it.
 */
type Step = { key: string; day: (trial: number, readOnly: number) => number; message: string; channel: string; source: string; own?: { trigger: TriggerKey; subject: string; body: (s: Ctx) => string; skip?: (s: Ctx) => string | null }; lifecycle?: string };
type Ctx = { school: string; students: number; teachers: number; reportCards: number; setup: string; days: number };

export const TRIAL_STEPS: Step[] = [
  { key: "day0", day: () => 0, message: "Welcome — school web address, identifier, what to do first", channel: "Email + in-app", source: "Signup provisioning", lifecycle: "WELCOME" },
  { key: "day1", day: () => 1, message: "Download your first report card — guided prompt against sample data", channel: "Email + in-app", source: "Trial engine", own: { trigger: "trial.day1", subject: "Download your first report card", body: (c) => `${c.school} already has a sample class with scores entered. Open Report Cards and download one to see what parents will receive — it takes a minute.`, skip: (c) => (c.reportCards > 0 ? "The school has already produced a report card" : null) } },
  { key: "day3", day: () => 3, message: "Import your students — migration guide", channel: "Email + in-app", source: "Trial engine → Migration", own: { trigger: "trial.day3", subject: "Bring your students across", body: (c) => `The fastest way to make ${c.school} real is to import your students. Our migration guide walks through it — or ask your Account Manager to do it with you.`, skip: (c) => (c.students >= 50 ? `The school has already imported ${c.students} students` : null) } },
  { key: "day7", day: () => 7, message: "Invite your teachers", channel: "Email + in-app", source: "Trial engine", own: { trigger: "trial.day7", subject: "Invite your teachers", body: (c) => `A school runs on its teachers. Invite them to ${c.school} from Staff & Access so attendance and scores start flowing.`, skip: (c) => (c.teachers >= 3 ? `The school already has ${c.teachers} teachers` : null) } },
  { key: "day14", day: () => 14, message: "Progress summary — what the school has achieved so far", channel: "Email", source: "Trial engine", own: { trigger: "trial.day14", subject: "Your first two weeks on Future Realm", body: (c) => `${c.school} so far: ${c.students} students, ${c.teachers} teachers, setup ${c.setup}. Keep going — your trial has ${c.days} days left.` } },
  { key: "pricing", day: (t) => Math.max(15, t - 9), message: "Nine days left, plus pricing for their student count", channel: "Email + in-app", source: "Trial engine", own: { trigger: "trial.pricing", subject: "Your trial: pricing for your size", body: (c) => `Your trial has ${c.days} days left. For ${c.students.toLocaleString("en-NG")} students, open Subscription & Billing to see exactly what a plan costs and choose one.` } },
  { key: "payment", day: (t) => t - 3, message: "Three days left, plus payment instructions", channel: "Email + in-app", source: "Lifecycle engine", lifecycle: "TRIAL_ENDING" },
  { key: "ended", day: (t) => t, message: "Trial ended — read-only, seven days to reactivate", channel: "Email + in-app", source: "Lifecycle engine", lifecycle: "TRIAL_READ_ONLY" },
  { key: "locked", day: (t, r) => t + r, message: "Account locked, data safely retained", channel: "Email + in-app", source: "Lifecycle engine", lifecycle: "TRIAL_LOCK" }
];

const correctSchema = z.object({ amount: z.coerce.number().min(0), reason: z.string().trim().min(5, "Say what is being corrected and why.") });
const byHandSchema = z.object({
  schoolId: z.string().min(1, "Choose a school."),
  channel: z.enum(["SMS", "WHATSAPP"]),
  credits: z.coerce.number().int().min(1, "Add at least one credit.").max(500_000),
  reason: z.string().trim().min(5, "Say why the credit is being added by hand."),
  tellSchool: z.preprocess((v) => v === true || v === "true", z.boolean()).default(false)
});
const dismissSchema = z.object({ schoolId: z.string().min(1), plan: z.string().min(1), reason: z.string().trim().min(5, "Say why the recommendation is being dismissed.") });
const idsSchema = z.object({ invoiceIds: z.array(z.string()).min(1, "Choose at least one invoice.") });

/** The naira value of one unit of each currency, as the rate card reads. */
type Rates = { ngnPerUsd: number; ngnPerGhs: number; ngnPerKes: number; ngnPerGbp: number };
const RATE_KEYS = ["ngnPerUsd", "ngnPerGhs", "ngnPerKes", "ngnPerGbp"] as const;
const ratesSchema = z.object({
  ratesFor: z.string().trim().max(60).optional(),
  ngnPerUsd: z.coerce.number().min(0).max(100000),
  ngnPerGhs: z.coerce.number().min(0).max(100000).default(0),
  ngnPerKes: z.coerce.number().min(0).max(100000).default(0),
  ngnPerGbp: z.coerce.number().min(0).max(100000).default(0)
});
const usdSchema = z.object({
  anchor: z.enum(["NGN", "USD"]),
  STANDARD: z.coerce.number().min(0).max(10000).default(0),
  PREMIUM: z.coerce.number().min(0).max(10000).default(0),
  ELITE: z.coerce.number().min(0).max(10000).default(0),
  reason: z.string().trim().min(5, "Say why the price is changing — it goes in the audit log.")
});

@Injectable()
export class BillingExtrasService implements OnModuleInit, OnModuleDestroy, OnApplicationBootstrap {
  private readonly log = new Logger("TrialJourney");
  private timer: NodeJS.Timeout | null = null;

  onModuleInit() {
    if (process.env.TRIAL_JOURNEY === "off") return;
    this.timer = setInterval(() => void this.runJourney().catch((error) => this.log.error(error)), 3_600_000);
    this.timer.unref();
  }

  private topupTimer: NodeJS.Timeout | null = null;
  onApplicationBootstrap() {
    if (process.env.AUTO_TOPUP_SCANNER === "off") return;
    this.topupTimer = setInterval(() => {
      void this.scanWallets().catch((error) => this.log.error(error));
      void this.autoRefreshRates().catch((error) => this.log.error(error));
    }, 1_800_000);
    this.topupTimer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    if (this.topupTimer) clearInterval(this.topupTimer);
  }

  private async audit(session: SessionPayload | null, action: AuditAction, entityType: string, entityId: string, metadata: Prisma.InputJsonValue, schoolId?: string | null) {
    const actor = session ? await prisma.user.findFirst({ where: { OR: [{ id: session.userId }, { email: session.email }] }, select: { id: true } }) : null;
    await prisma.auditLog.create({ data: { schoolId: schoolId ?? null, actorId: actor?.id ?? null, action, entityType, entityId, metadata } });
  }

  /* ───────────────────────── payments: the reconciliation picture ───────────────────────── */

  async reconciliationStats() {
    const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const [awaiting, reconciled, corrections, accruals] = await Promise.all([
      prisma.platformBillingTransaction.findMany({ where: { status: { in: ["SUCCESS", "PAID", "COMPLETED"] }, reconciledAt: null }, select: { processedAt: true } }),
      prisma.platformBillingTransaction.aggregate({ where: { reconciledAt: { gte: monthStart } }, _count: { _all: true }, _sum: { amount: true } }),
      prisma.platformBillingTransaction.count({ where: { status: "CORRECTION" } }),
      prisma.partnerAccrual.aggregate({ where: { createdAt: { gte: monthStart } }, _sum: { commission: true } })
    ]);
    return {
      awaiting: awaiting.length,
      overSevenDays: awaiting.filter((t) => Date.now() - t.processedAt.getTime() > 7 * DAY).length,
      reconciledThisMonth: reconciled._count._all,
      reconciledAmount: Number(reconciled._sum.amount ?? 0),
      corrections,
      commissionUnlocked: Number(accruals._sum.commission ?? 0)
    };
  }

  /** An amendment never edits the original: it adds a correcting entry, and both stay visible. */
  async correctPayment(session: SessionPayload, transactionId: string, body: unknown) {
    const input = correctSchema.parse(body);
    const original = await prisma.platformBillingTransaction.findUnique({ where: { id: transactionId }, include: { invoice: { include: { transactions: true } } } });
    if (!original) throw new NotFoundException("Transaction not found.");
    if (original.status === "CORRECTION") throw new BadRequestException("A correcting entry cannot itself be corrected — correct the original again.");
    const previousCorrections = await prisma.platformBillingTransaction.findMany({ where: { status: "CORRECTION", metadata: { path: ["corrects"], equals: original.id } } });
    const current = Number(original.amount) + previousCorrections.reduce((sum, row) => sum + Number(row.amount), 0);
    const delta = Math.round((input.amount - current) * 100) / 100;
    if (delta === 0) throw new BadRequestException("That is the amount already on record.");
    const entry = await prisma.platformBillingTransaction.create({
      data: { schoolId: original.schoolId, invoiceId: original.invoiceId, amount: delta, method: original.method, status: "CORRECTION", reference: `${original.reference}-C${previousCorrections.length + 1}`, recordedById: session.userId, metadata: { corrects: original.id, was: current, now: input.amount, reason: input.reason } as Prisma.InputJsonValue }
    });
    if (original.invoice) {
      const settled = [...original.invoice.transactions.filter((t) => t.status === "SUCCESS"), ...previousCorrections].reduce((sum, t) => sum + Number(t.amount), 0) + delta;
      const due = Number(original.invoice.amount) + Number(original.invoice.taxAmount);
      await prisma.platformInvoice.update({ where: { id: original.invoice.id }, data: { status: settled >= due ? "PAID" : settled > 0 ? "PARTIALLY_PAID" : "SENT", paidAt: settled >= due ? original.invoice.paidAt ?? new Date() : null } });
    }
    await this.audit(session, AuditAction.BILLING_UPDATE, "PlatformBillingTransaction", entry.id, { corrects: original.reference, from: current, to: input.amount, reason: input.reason }, original.schoolId);
    return { id: entry.id, reference: entry.reference, delta };
  }

  /* ───────────────────────── invoices in bulk ───────────────────────── */

  async remind(session: SessionPayload, body: unknown) {
    const { invoiceIds } = idsSchema.parse(body);
    const invoices = await prisma.platformInvoice.findMany({ where: { id: { in: invoiceIds }, status: { in: OPEN_STATUSES } }, include: { school: { select: { id: true, name: true, ownerEmail: true } } } });
    if (!invoices.length) throw new BadRequestException("None of the ticked invoices is waiting on payment.");
    for (const invoice of invoices) {
      const owing = Number(invoice.amount) + Number(invoice.taxAmount);
      if (invoice.school.ownerEmail) await sendNotification({ channel: "EMAIL", recipient: invoice.school.ownerEmail, title: `Reminder: invoice ${invoice.invoiceNo}`, body: `Invoice ${invoice.invoiceNo} for ${owing.toLocaleString("en-NG")} ${invoice.currency} was due ${invoice.dueAt.toDateString()}. Please arrange payment, or reply if something is in the way.` }).catch(() => undefined);
      const owners = await prisma.user.findMany({ where: { schoolId: invoice.schoolId, isActive: true, deletedAt: null, role: { in: [...OWNER_ROLES, "BURSAR"] as never } }, select: { id: true } });
      if (owners.length) await prisma.notificationLog.createMany({ data: owners.map((owner) => ({ schoolId: invoice.schoolId, userId: owner.id, channel: "IN_APP" as const, title: `Reminder: invoice ${invoice.invoiceNo}`, body: `A payment is outstanding on ${invoice.invoiceNo}.`, status: "QUEUED", sentAt: new Date() })) });
      // The automatic sequence cannot say who decided to chase; this does.
      await this.audit(session, AuditAction.UPDATE, "PlatformInvoice", invoice.id, { reminder: "sent by hand", decidedBy: session.email }, invoice.schoolId);
    }
    return { reminded: invoices.length };
  }

  async sendDrafts(session: SessionPayload, body: unknown) {
    const { invoiceIds } = idsSchema.parse(body);
    const drafts = await prisma.platformInvoice.findMany({ where: { id: { in: invoiceIds }, status: "DRAFT" }, include: { school: { select: { ownerEmail: true, name: true } } } });
    if (!drafts.length) throw new BadRequestException("None of the ticked invoices is a draft — only drafts can be sent.");
    for (const invoice of drafts) {
      await prisma.platformInvoice.update({ where: { id: invoice.id }, data: { status: "SENT" } });
      const total = `${Number(invoice.amount) + Number(invoice.taxAmount)} ${invoice.currency}`;
      await tellSchoolOwners({ id: invoice.schoolId, ownerEmail: invoice.school.ownerEmail }, `Invoice ${invoice.invoiceNo} from FutureRealm SMS`, `An invoice for ${total} is due ${invoice.dueAt.toDateString()}.`, { key: "billing.invoice_issued", vars: { school: invoice.school.name, invoiceNo: invoice.invoiceNo, amount: total, dueDate: invoice.dueAt.toDateString() } }).catch(() => undefined);
      await this.audit(session, AuditAction.UPDATE, "PlatformInvoice", invoice.id, { status: "SENT", bulk: true }, invoice.schoolId);
    }
    return { sent: drafts.length };
  }

  async exportInvoices(session: SessionPayload, ids: string[]) {
    const rows = await prisma.platformInvoice.findMany({ where: { id: { in: ids } }, include: { school: { select: { name: true } } }, orderBy: { issuedAt: "desc" } });
    const esc = (v: unknown) => `"${safeCell(v).replaceAll('"', '""')}"`;
    await this.audit(session, AuditAction.EXPORT, "PlatformInvoice", "selection", { rowCount: rows.length });
    return ["Invoice,School,Amount,Tax,Currency,Status,Due", ...rows.map((r) => [r.invoiceNo, r.school.name, Number(r.amount), Number(r.taxAmount), r.currency, r.status, r.dueAt.toISOString().slice(0, 10)].map(esc).join(","))].join("\n");
  }

  /* ───────────────────────── the trial communication schedule ───────────────────────── */

  private async context(school: { id: string; name: string; trialEndsAt: Date | null }, trialDays: number): Promise<Ctx> {
    await markSetupStepsFromRealData([school.id]);
    const [students, teachers, cards, checklist] = await Promise.all([
      prisma.student.count({ where: { schoolId: school.id, NOT: { admissionNumber: { startsWith: "SMP-" } } } }),
      prisma.user.count({ where: { schoolId: school.id, isActive: true, deletedAt: null, role: { in: ["SUBJECT_TEACHER", "CLASS_TEACHER", "HEAD_OF_DEPARTMENT"] } } }),
      prisma.reportCard.count({ where: { schoolId: school.id, student: { NOT: { admissionNumber: { startsWith: "SMP-" } } } } }),
      prisma.onboardingChecklistItem.findMany({ where: { schoolId: school.id }, select: { completedAt: true } })
    ]);
    const left = school.trialEndsAt ? Math.max(0, daysUntil(school.trialEndsAt) ?? 0) : trialDays;
    return { school: school.name, students, teachers, reportCards: cards, setup: `${checklist.filter((c) => c.completedAt).length} of ${checklist.length || 6} steps done`, days: left };
  }

  /** Sends the next due message to every school on a trial, or records why it was held back. */
  async runJourney() {
    const policy = await platformPolicy.get();
    const schools = await prisma.school.findMany({ where: { deletedAt: null, status: "TRIAL", trialStartedAt: { not: null }, isPersonalWorkspace: false }, select: { id: true, name: true, ownerEmail: true, trialStartedAt: true, trialEndsAt: true } });
    let sent = 0;
    let suppressed = 0;
    for (const school of schools) {
      const day = Math.floor((Date.now() - (school.trialStartedAt as Date).getTime()) / DAY);
      const done = new Set((await prisma.trialMessage.findMany({ where: { schoolId: school.id }, select: { step: true } })).map((row) => row.step));
      const ctx = await this.context(school, policy.trial.days);
      for (const step of TRIAL_STEPS) {
        if (!step.own || done.has(step.key)) continue;
        const due = step.day(policy.trial.days, policy.trial.readOnlyDays);
        if (due > day) continue;
        // A step that came due long before the engine could run is not sent late — it would read as nonsense.
        const reason = policy.messaging.disabledTriggers.includes(step.own.trigger) ? "This notice is switched off in Communications → Triggers" : due < day - 2 ? "Came due before this school was reached" : step.own.skip?.(ctx) ?? null;
        if (reason) {
          await prisma.trialMessage.create({ data: { schoolId: school.id, step: step.key, status: "SUPPRESSED", reason } });
          suppressed += 1;
          continue;
        }
        const vars = { school: school.name, students: ctx.students, teachers: ctx.teachers, setup: ctx.setup, days: ctx.days };
        const wording = await renderTrigger(step.own.trigger, vars, { subject: step.own.subject, body: step.own.body(ctx) });
        const owners = await prisma.user.findMany({ where: { schoolId: school.id, isActive: true, deletedAt: null, role: { in: [...OWNER_ROLES] } }, select: { id: true } });
        const log = school.ownerEmail
          ? await prisma.notificationLog.create({ data: { schoolId: school.id, userId: owners[0]?.id, channel: "EMAIL", title: wording.subject, body: wording.body, status: "QUEUED", sentAt: new Date(), metadata: { kind: "TRIAL_JOURNEY", step: step.key, email: school.ownerEmail, billing: "PLATFORM" } as Prisma.InputJsonValue } })
          : null;
        if (owners.length) await prisma.notificationLog.createMany({ data: owners.map((owner) => ({ schoolId: school.id, userId: owner.id, channel: "IN_APP" as const, title: wording.subject, body: wording.body, status: "QUEUED", sentAt: new Date(), metadata: { kind: "TRIAL_JOURNEY", step: step.key } as Prisma.InputJsonValue })) });
        await prisma.trialMessage.create({ data: { schoolId: school.id, step: step.key, status: "SENT", logId: log?.id } });
        sent += 1;
      }
    }
    return { sent, suppressed, schools: schools.length };
  }

  /* ───────────────────────── wallets: the floor, the automatic top-up, the register ───────────────────────── */

  /**
   * One pass over every school's wallet. A school below its floor is told once, and again only after it has topped up and dropped below again. A school that has switched automatic
   * top-up on is given an invoice for the quantity it chose; the card cannot be charged from here (the gateway adapter has no
   * saved-card charge), so the "charge" is an invoice and a message, retried daily. Three unpaid in a row and it stops, tells
   * the school and the account manager, and waits for a person — it never keeps trying.
   */
  async scanWallets() {
    const subs = await prisma.schoolSubscription.findMany({ where: { autoTopup: { not: Prisma.DbNull } } });
    const wallets = await prisma.notificationWallet.findMany({ where: { school: { deletedAt: null, isPersonalWorkspace: false } }, include: { school: { select: { id: true, name: true, ownerEmail: true, currency: true, country: true, accountManagerId: true } } } });
    let alerted = 0, issued = 0, stopped = 0;
    for (const wallet of wallets) {
      const sub = subs.find((row) => row.schoolId === wallet.schoolId);
      const floor = wallet.lowBalanceThreshold;
      const auto = (sub?.autoTopup ?? null) as { on?: boolean; channel?: string; quantity?: number } | null;
      const channels = [["SMS", wallet.smsBalance], ["WHATSAPP", wallet.whatsappBalance]] as const;
      // A channel the school has never held credit on is not one it can run low on; an empty WhatsApp wallet is not an alert for a school that only uses SMS.
      const held = new Set((await prisma.creditLedger.findMany({ where: { schoolId: wallet.schoolId }, distinct: ["channel"], select: { channel: true } })).map((row) => String(row.channel)));
      const below = channels.filter(([channel, balance]) => balance < floor && (balance > 0 || held.has(channel)));
      if (!below.length) continue;
      // Told once per drop: not again until credit has been added since the last notice, however many days pass or sends are made.
      const lastTold = await prisma.auditLog.findFirst({ where: { schoolId: wallet.schoolId, entityType: "WalletLowAlert" }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
      const toppedUp = lastTold ? await prisma.creditLedger.findFirst({ where: { schoolId: wallet.schoolId, kind: "TOPUP", createdAt: { gt: lastTold.createdAt } }, select: { id: true } }) : null;
      const told = lastTold && !toppedUp;
      if (!told) {
        // The record of having told them is written first, so a second pass running at the same moment finds it and stays quiet.
        await this.audit(null, AuditAction.UPDATE, "WalletLowAlert", wallet.id, { channels: below.map(([channel]) => channel), floor }, wallet.schoolId);
        const names = below.map(([channel, balance]) => `${channel === "SMS" ? "SMS" : "WhatsApp"} (${balance.toLocaleString("en-NG")} left)`).join(" and ");
        const owners = await prisma.user.findMany({ where: { schoolId: wallet.schoolId, role: { in: [...OWNER_ROLES] }, isActive: true }, select: { id: true } });
        if (owners.length) await prisma.notificationLog.createMany({ data: owners.map((owner) => ({ schoolId: wallet.schoolId, userId: owner.id, channel: "IN_APP" as const, title: "Message credit is running low", body: `${wallet.school.name}'s ${names} balance is under its floor of ${floor.toLocaleString("en-NG")}. Top up in Subscription & Billing so messages keep going out.`, status: "SENT" as const, metadata: json({ kind: "WALLET_LOW" }) })) });
        if (wallet.school.ownerEmail) await sendNotification({ channel: "EMAIL", recipient: wallet.school.ownerEmail, title: "Your message credit is running low", body: `${names} is under your floor of ${floor.toLocaleString("en-NG")} credits. Top up in Subscription & Billing so messages keep going out.` }).catch(() => undefined);
        alerted += 1;
      }
      if (!auto?.on) continue;
      const channel = auto.channel === "WHATSAPP" ? "WHATSAPP" : "SMS";
      if (!below.some(([c]) => c === channel)) continue;
      const lastCredit = await prisma.creditLedger.findFirst({ where: { schoolId: wallet.schoolId, channel, kind: "TOPUP" }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
      const chain = await prisma.autoTopupAttempt.findMany({ where: { schoolId: wallet.schoolId, channel, ...(lastCredit ? { createdAt: { gt: lastCredit.createdAt } } : {}) }, orderBy: { createdAt: "desc" } });
      if (chain.some((row) => row.outcome === "STOPPED")) continue;
      if (chain[0] && Date.now() - chain[0].createdAt.getTime() < DAY) continue;
      if (chain.length >= 3) {
        await prisma.autoTopupAttempt.create({ data: { schoolId: wallet.schoolId, channel, credits: auto.quantity ?? 10_000, trigger: `Balance under ${floor.toLocaleString("en-NG")}`, outcome: "STOPPED", attempt: chain.length } });
        if (wallet.school.ownerEmail) await sendNotification({ channel: "EMAIL", recipient: wallet.school.ownerEmail, title: "Automatic top-up has stopped", body: `Three top-up invoices for ${wallet.school.name} went unpaid, so we have stopped issuing them. Pay the open invoice or add credit yourself, and messages will keep going out.` }).catch(() => undefined);
        await this.audit(null, AuditAction.UPDATE, "WalletAutoTopupStopped", wallet.id, { channel, attempts: chain.length, accountManagerId: wallet.school.accountManagerId }, wallet.schoolId);
        stopped += 1;
        continue;
      }
      const credits = Math.max(100, auto.quantity ?? 10_000);
      const school = await schoolOf(wallet.schoolId);
      const quoted = quote(channel, credits);
      const { rate, discount } = quoted;
      const subtotal = inSchoolCurrency(quoted.subtotal, school.currency);
      const tax = round2(subtotal * (await taxRate(school.country)));
      const terms = await platformPolicy.invoiceTerms(Number(subtotal));
      const invoice = await prisma.platformInvoice.create({
        data: { schoolId: wallet.schoolId, invoiceNo: await nextInvoiceNo(), amount: terms.amount, taxAmount: tax, currency: school.currency, status: "PENDING", dueAt: (await platformPolicy.invoiceTerms(0)).dueAt, metadata: json({ kind: "TOPUP", description: `Automatic credit top-up · ${credits.toLocaleString("en-NG")} ${channel === "SMS" ? "SMS" : "WhatsApp"}`, channel, credits, rate, discount, automatic: true }) }
      });
      const attempt = await prisma.autoTopupAttempt.create({ data: { schoolId: wallet.schoolId, channel, credits, amount: round2(Number(terms.amount) + tax), trigger: `Balance under ${floor.toLocaleString("en-NG")}`, invoiceId: invoice.id, outcome: "ISSUED", attempt: chain.length + 1 } });
      // A school that has agreed to be charged automatically has its saved card charged; otherwise (or if the card is refused) the invoice stands and the owner is told.
      const charge = await new PaymentsService().chargeSavedCard(wallet.schoolId, invoice.id, null).catch((error) => ({ charged: false, reference: null as string | null, failure: error instanceof Error ? error.message : "The charge failed." }));
      const hasCard = (await prisma.savedCard.count({ where: { schoolId: wallet.schoolId, removedAt: null } })) > 0;
      await prisma.autoTopupAttempt.update({ where: { id: attempt.id }, data: { charged: charge.charged, reference: charge.reference, failure: hasCard ? charge.failure : null, outcome: charge.charged ? "CHARGED" : "ISSUED" } });
      const what = `${credits.toLocaleString("en-NG")} ${channel === "SMS" ? "SMS" : "WhatsApp"} credits`;
      if (school.ownerEmail) {
        await sendNotification({
          channel: "EMAIL", recipient: school.ownerEmail,
          title: charge.charged ? `Credits added: ${what}` : `Automatic top-up: invoice ${invoice.invoiceNo}`,
          body: charge.charged
            ? `${school.name}'s ${channel === "SMS" ? "SMS" : "WhatsApp"} balance fell under ${floor.toLocaleString("en-NG")}, so we charged the card on file and added ${what}. Invoice ${invoice.invoiceNo} is paid.`
            : `${school.name}'s ${channel === "SMS" ? "SMS" : "WhatsApp"} balance fell under ${floor.toLocaleString("en-NG")}. We have invoiced ${what} (attempt ${chain.length + 1} of 3).${hasCard ? ` The card on file was not charged: ${charge.failure}.` : ""} Pay it in Subscription & Billing and the credits land at once.`
        }).catch(() => undefined);
      }
      issued += 1;
    }
    return { schools: wallets.length, alerted, issued, stopped };
  }

  /** Recommendations someone has already declined, newest per school. A dismissal keeps the school where it is and says why. */
  async tierDismissals() {
    const rows = await prisma.auditLog.findMany({ where: { entityType: "TierRecommendation" }, include: { actor: { select: { firstName: true, lastName: true } } }, orderBy: { createdAt: "desc" }, take: 500 });
    const out: Record<string, { plan: string; reason: string; at: string; by: string }> = {};
    for (const row of rows) {
      const meta = (row.metadata ?? {}) as { plan?: string; reason?: string };
      if (!row.entityId || out[row.entityId] || !meta.plan) continue;
      out[row.entityId] = { plan: meta.plan, reason: meta.reason ?? "", at: row.createdAt.toISOString(), by: row.actor ? `${row.actor.firstName} ${row.actor.lastName}` : "System" };
    }
    return out;
  }

  async dismissTier(session: SessionPayload, body: unknown) {
    const input = dismissSchema.parse(body);
    const school = await prisma.school.findFirst({ where: { id: input.schoolId, deletedAt: null }, select: { id: true } });
    if (!school) throw new NotFoundException("That school does not exist.");
    await this.audit(session, AuditAction.UPDATE, "TierRecommendation", school.id, { plan: input.plan, reason: input.reason, decision: "DISMISSED" }, school.id);
    return { schoolId: school.id, dismissed: true };
  }

  /** Credit added by a person, with the reason that goes in the register. A stopgap — it does not touch the school's payment method. */
  async addByHand(session: SessionPayload, body: unknown) {
    const input = byHandSchema.parse(body);
    const school = await prisma.school.findFirst({ where: { id: input.schoolId, deletedAt: null }, select: { id: true, name: true, ownerEmail: true } });
    if (!school) throw new NotFoundException("That school does not exist.");
    const field = input.channel === "SMS" ? "smsBalance" : "whatsappBalance";
    const wallet = await prisma.notificationWallet.upsert({
      where: { schoolId: school.id },
      create: { schoolId: school.id, [field]: input.credits, lastToppedUpAt: new Date() },
      update: { [field]: { increment: input.credits }, lastToppedUpAt: new Date() }
    });
    const actor = await prisma.user.findFirst({ where: { OR: [{ id: session.userId }, { email: session.email }] }, select: { id: true } });
    await prisma.creditLedger.create({ data: { schoolId: school.id, channel: input.channel, kind: "TOPUP", credits: input.credits, amount: 0, method: "BY_HAND", note: `Added by hand · ${input.reason}`, createdById: actor?.id ?? null } });
    await this.audit(session, AuditAction.UPDATE, "NotificationWallet", wallet.id, { smsCredits: input.channel === "SMS" ? input.credits : 0, whatsappCredits: input.channel === "WHATSAPP" ? input.credits : 0, reason: input.reason }, school.id);
    if (input.tellSchool) {
      const what = `${input.credits.toLocaleString("en-NG")} ${input.channel === "SMS" ? "SMS" : "WhatsApp"} credits`;
      const owners = await prisma.user.findMany({ where: { schoolId: school.id, role: { in: [...OWNER_ROLES] }, isActive: true }, select: { id: true } });
      if (owners.length) await prisma.notificationLog.createMany({ data: owners.map((owner) => ({ schoolId: school.id, userId: owner.id, channel: "IN_APP" as const, title: "Message credit added", body: `${what} were added to your wallet. ${input.reason}`, status: "QUEUED", sentAt: new Date() })) });
      if (school.ownerEmail) await sendNotification({ channel: "EMAIL", recipient: school.ownerEmail, title: "Message credit added", body: `${what} were added to ${school.name}'s wallet. Reason: ${input.reason}` }).catch(() => undefined);
    }
    return { schoolId: school.id, smsBalance: wallet.smsBalance, whatsappBalance: wallet.whatsappBalance };
  }

  private async termName(): Promise<string | null> {
    const current = await prisma.term.findFirst({ where: { isCurrent: true, school: { deletedAt: null } }, orderBy: { startDate: "desc" }, select: { name: true, academicSession: { select: { name: true } } } });
    return current ? `${current.name} · ${current.academicSession?.name ?? ""}`.replace(/ · $/, "") : null;
  }

  /** The per-student termly price of each tier, in naira as invoiced, and what it comes to in the other currencies at the term's rates. */
  async currencies() {
    const policy = await platformPolicy.get();
    const p = policy.pricing;
    const money = (naira: number, per: number) => (per > 0 ? Math.round((naira / per) * 100) / 100 : null);
    return {
      term: await this.termName(),
      anchor: p.anchor,
      source: p.source,
      ratesFor: p.ratesFor,
      shockPercent: p.shockPercent,
      rates: { usd: p.ngnPerUsd, ghs: p.ngnPerGhs, kes: p.ngnPerKes, gbp: p.ngnPerGbp },
      pending: p.pending,
      refreshConfigured: Boolean(process.env.FX_RATES_URL),
      usdPrices: p.usd,
      tiers: (Object.keys(TIERS) as Array<keyof typeof TIERS>).map((key) => {
        const tier = TIERS[key];
        return { key, name: tier.name, ngn: tier.rate, usd: p.anchor === "USD" && p.usd[key] > 0 ? p.usd[key] : money(tier.rate, p.ngnPerUsd), ghs: money(tier.rate, p.ngnPerGhs), kes: money(tier.rate, p.ngnPerKes), gbp: money(tier.rate, p.ngnPerGbp) };
      })
    };
  }

  /**
   * Fix the term's rates. Rates are set when a term opens and never moved inside it. A rate that moves by more than the
   * shock guard allows is held for Finance instead of being applied.
   */
  private async applyRates(session: SessionPayload | null, rates: Rates, ratesFor: string, source: string) {
    const policy = await platformPolicy.get();
    const p = policy.pricing;
    if (p.pending) throw new BadRequestException("Finance already has rates waiting for a decision. Decide those first.");
    const had = RATE_KEYS.some((key) => p[key] > 0);
    if (had && p.ratesFor === ratesFor) throw new BadRequestException(`Rates for ${ratesFor} are already fixed. They are never moved inside a term.`);
    const labels: Record<(typeof RATE_KEYS)[number], string> = { ngnPerUsd: "USD", ngnPerGhs: "GHS", ngnPerKes: "KES", ngnPerGbp: "GBP" };
    const moves = RATE_KEYS.flatMap((key) => (p[key] > 0 && rates[key] > 0 ? [{ label: labels[key], pct: Math.abs(rates[key] - p[key]) / p[key] * 100 }] : [])).filter((m) => m.pct > p.shockPercent);
    const stamp = { ngnPerUsd: rates.ngnPerUsd, ngnPerGhs: rates.ngnPerGhs, ngnPerKes: rates.ngnPerKes, ngnPerGbp: rates.ngnPerGbp };
    if (moves.length) {
      const who = session ? (await prisma.user.findFirst({ where: { OR: [{ id: session.userId }, { email: session.email }] }, select: { firstName: true, lastName: true } })) : null;
      const moved = moves.map((m) => `${m.label} ${m.pct.toFixed(1)}%`).join(", ");
      await platformPolicy.setPricing(session, { pending: { ratesFor, ...stamp, moved, source, proposedBy: who ? `${who.firstName} ${who.lastName}` : "The platform", at: new Date().toISOString() } }, `New term rates held for Finance — ${moved} over the ${p.shockPercent}% guard`, { ratesFor });
      return { applied: false, held: moved };
    }
    await platformPolicy.setPricing(session, { ratesFor, ...stamp, source }, `Rates fixed for ${ratesFor}`, { ...stamp, source });
    return { applied: true, held: null };
  }

  async setRates(session: SessionPayload, body: unknown) {
    const input = ratesSchema.parse(body);
    const ratesFor = input.ratesFor || (await this.termName());
    if (!ratesFor) throw new BadRequestException("Say which term these rates are fixed for.");
    return this.applyRates(session, { ngnPerUsd: input.ngnPerUsd, ngnPerGhs: input.ngnPerGhs, ngnPerKes: input.ngnPerKes, ngnPerGbp: input.ngnPerGbp }, ratesFor, "Entered by hand");
  }

  /** Fetch the rates from the provider named in FX_RATES_URL: JSON with `rates` holding units of each currency per US dollar. */
  async fetchRates(): Promise<Rates> {
    const url = process.env.FX_RATES_URL;
    if (!url) throw new BadRequestException("No rate provider is set up. Set FX_RATES_URL to a service that returns {\"rates\": {\"NGN\": …, \"GHS\": …}} against the US dollar.");
    const response = await fetch(url, { headers: process.env.FX_RATES_AUTH ? { Authorization: process.env.FX_RATES_AUTH } : undefined, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new BadRequestException(`The rate provider answered ${response.status}.`);
    const body = (await response.json()) as { rates?: Record<string, number> };
    const r = body.rates ?? {};
    if (!r.NGN) throw new BadRequestException("The rate provider did not return a naira rate.");
    const per = (code: string) => (r[code] ? Math.round((r.NGN / r[code]) * 100) / 100 : 0);
    return { ngnPerUsd: Math.round(r.NGN * 100) / 100, ngnPerGhs: per("GHS"), ngnPerKes: per("KES"), ngnPerGbp: per("GBP") };
  }

  async refreshRates(session: SessionPayload | null) {
    const ratesFor = await this.termName();
    if (!ratesFor) throw new BadRequestException("No school has a current term yet, so there is nothing to fix rates for.");
    return this.applyRates(session, await this.fetchRates(), ratesFor, "Rate provider");
  }

  /** On the first day of a new term, fetch the rates by itself — only when a provider is set up and the term's rates are not yet fixed. */
  async autoRefreshRates() {
    if (!process.env.FX_RATES_URL) return { skipped: "No rate provider set up" };
    const term = await this.termName();
    const p = (await platformPolicy.get()).pricing;
    if (!term || p.ratesFor === term || p.pending) return { skipped: "Nothing to do" };
    return this.refreshRates(null);
  }

  async decideRates(session: SessionPayload, body: unknown) {
    const input = z.object({ approve: flag(), reason: z.string().trim().min(5, "Say why — it goes in the audit log.") }).parse(body);
    const p = (await platformPolicy.get()).pricing;
    if (!p.pending) throw new BadRequestException("Nothing is waiting for a decision.");
    const me = await prisma.user.findFirst({ where: { OR: [{ id: session.userId }, { email: session.email }] }, select: { firstName: true, lastName: true } });
    if (me && p.pending.proposedBy === `${me.firstName} ${me.lastName}`) throw new BadRequestException("The person who proposed these rates cannot decide them.");
    const pending = p.pending;
    if (input.approve) await platformPolicy.setPricing(session, { ratesFor: pending.ratesFor, ngnPerUsd: pending.ngnPerUsd, ngnPerGhs: pending.ngnPerGhs, ngnPerKes: pending.ngnPerKes, ngnPerGbp: pending.ngnPerGbp, source: pending.source, pending: null }, `Finance approved rates for ${pending.ratesFor}`, { reason: input.reason, moved: pending.moved });
    else await platformPolicy.setPricing(session, { pending: null }, `Finance rejected the proposed rates for ${pending.ratesFor}`, { reason: input.reason, moved: pending.moved });
    return { approved: input.approve };
  }

  /** Author the tiers once in US dollars (or go back to naira). The naira price follows at the term's rate. */
  async setUsdPrices(session: SessionPayload, body: unknown) {
    const input = usdSchema.parse(body);
    const p = (await platformPolicy.get()).pricing;
    if (input.anchor === "USD" && !p.ngnPerUsd) throw new BadRequestException("Fix the term's dollar rate first — without it there is no naira price to charge.");
    if (input.anchor === "USD" && !(input.STANDARD && input.PREMIUM && input.ELITE)) throw new BadRequestException("Give every tier a dollar price, or keep pricing in naira.");
    await platformPolicy.setPricing(session, { anchor: input.anchor, usd: { STANDARD: input.STANDARD, PREMIUM: input.PREMIUM, ELITE: input.ELITE } }, input.anchor === "USD" ? "Plans now authored in US dollars" : "Plans priced in naira", { reason: input.reason, usd: { STANDARD: input.STANDARD, PREMIUM: input.PREMIUM, ELITE: input.ELITE } });
    return { anchor: input.anchor };
  }

  /** Everything the Wallets tab shows: the five numbers, a row per school, the register, and the rate card with its margin. */
  async wallets() {
    const policy = await platformPolicy.get();
    const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const termRow = await prisma.term.findFirst({ where: { startDate: { lte: new Date() }, endDate: { gte: new Date() } }, orderBy: { startDate: "asc" }, select: { startDate: true } }).catch(() => null);
    const termStart = termRow?.startDate ?? new Date(Date.now() - 120 * DAY);
    const [schools, attempts, ledger, legacy, alerts] = await Promise.all([
      prisma.school.findMany({ where: { deletedAt: null, isPersonalWorkspace: false }, include: { schoolSubscription: true, notificationWallet: true }, orderBy: { name: "asc" } }),
      prisma.autoTopupAttempt.findMany({ orderBy: { createdAt: "desc" }, take: 300 }),
      prisma.creditLedger.findMany({ where: { kind: { in: ["TOPUP", "USED"] } }, orderBy: { createdAt: "desc" }, take: 2000 }),
      prisma.auditLog.findMany({ where: { entityType: "NotificationWallet", action: "UPDATE" }, include: { actor: { select: { firstName: true, lastName: true } } }, orderBy: { createdAt: "desc" }, take: 200 }),
      prisma.auditLog.findMany({ where: { entityType: "WalletLowAlert", createdAt: { gte: new Date(Date.now() - 7 * DAY) } }, select: { schoolId: true } })
    ]);
    const invoices = await prisma.platformInvoice.findMany({ where: { id: { in: attempts.map((a) => a.invoiceId).filter((id): id is string => Boolean(id)) } }, select: { id: true, invoiceNo: true, status: true } });
    const invoice = new Map(invoices.map((row) => [row.id, row]));
    const name = new Map(schools.map((school) => [school.id, school.name]));
    const label = (channel: string) => (channel === "SMS" ? "SMS" : "WhatsApp");
    const naira = (value: number) => `₦${Math.round(value).toLocaleString("en-NG")}`;
    const stoppedNow = new Set<string>();
    const rows = schools.map((school) => {
      const wallet = school.notificationWallet;
      const sub = school.schoolSubscription;
      const floor = wallet?.lowBalanceThreshold ?? sub?.warnAt ?? 2000;
      const auto = (sub?.autoTopup ?? null) as { on?: boolean; channel?: string; quantity?: number } | null;
      const mine = attempts.filter((a) => a.schoolId === school.id);
      const lastCredit = ledger.find((row) => row.schoolId === school.id && row.kind === "TOPUP");
      const stopped = mine.find((a) => a.outcome === "STOPPED" && (!lastCredit || a.createdAt > lastCredit.createdAt));
      if (stopped) stoppedNow.add(school.id);
      const sms = wallet?.smsBalance ?? 0;
      const wa = wallet?.whatsappBalance ?? 0;
      const sent = new Set(ledger.filter((row) => row.schoolId === school.id).map((row) => String(row.channel)));
      // The one rule every other screen now reads too, so this count and a school's own page agree (BA-027).
      const low = lowChannels(wallet ? { smsBalance: sms, whatsappBalance: wa, lowBalanceThreshold: floor } : null, WALLET_CHANNELS.filter((channel) => sent.has(channel)));
      const burn30 = ledger.filter((row) => row.schoolId === school.id && row.kind === "USED" && row.createdAt >= new Date(Date.now() - 30 * DAY)).reduce((sum, row) => sum + Math.abs(row.credits), 0);
      const lastAuto = lastCredit?.invoiceId ? attempts.find((a) => a.invoiceId === lastCredit.invoiceId) : null;
      return {
        schoolId: school.id, school: school.name, tier: TIERS[tierOf(school)].name, sms, whatsapp: wa, floor,
        smsTone: sms < floor / 2 ? "bad" : sms < floor ? "warn" : "good", below: low.length > 0, lowOn: lowChannelLabel(low),
        auto: stopped ? `Failed · ${stopped.attempt} unpaid` : auto?.on ? `On · ${(auto.quantity ?? 10_000).toLocaleString("en-NG")} ${label(auto.channel ?? "SMS")}` : "Off",
        autoTone: stopped ? "bad" : auto?.on ? "good" : "warn",
        lastTopUp: lastCredit?.createdAt.toISOString() ?? wallet?.lastToppedUpAt?.toISOString() ?? null,
        lastKind: lastCredit ? (lastCredit.method === "BY_HAND" ? "by hand" : lastAuto ? "automatic" : "paid") : null,
        burn30, accountManagerId: school.accountManagerId
      };
    });
    const heldValue = rows.reduce((sum, row) => sum + row.sms * CHANNEL_RATES.SMS + row.whatsapp * CHANNEL_RATES.WHATSAPP, 0);
    const monthAttempts = attempts.filter((a) => (a.outcome === "ISSUED" || a.outcome === "CHARGED") && a.createdAt >= monthStart);
    const monthPaid = monthAttempts.filter((a) => a.invoiceId && invoice.get(a.invoiceId)?.status === "PAID");
    const monthStopped = attempts.filter((a) => a.outcome === "STOPPED" && a.createdAt >= monthStart);
    const byHand = ledger.filter((row) => row.kind === "TOPUP" && row.method === "BY_HAND" && row.createdAt >= termStart);
    const history = [
      ...attempts.map((a) => {
        const inv = a.invoiceId ? invoice.get(a.invoiceId) : null;
        const paid = a.charged || inv?.status === "PAID";
        const outcome = a.outcome === "STOPPED" ? "Stopped after 3 unpaid" : a.charged ? "Charged · credits landed" : inv?.status === "PAID" ? "Paid · credits landed" : a.failure ? `Card refused — ${a.failure}` : "Invoice issued · awaiting payment";
        const gateway = a.outcome === "STOPPED" ? "None — stopped" : a.reference ? `Card on file · ${gatewayMode() === "live" ? "Paystack" : "test mode"}` : `Invoice · ${gatewayMode() === "live" ? "Paystack" : "test mode"}`;
        return { id: a.id, at: a.createdAt.toISOString(), school: name.get(a.schoolId) ?? "Unknown school", channel: label(a.channel), amount: a.outcome === "STOPPED" ? "—" : naira(Number(a.amount)), trigger: a.trigger, gateway, reference: a.reference ?? inv?.invoiceNo ?? "—", outcome, tone: a.outcome === "STOPPED" ? "bad" : paid ? "good" : "warn" };
      }),
      ...ledger.filter((row) => row.kind === "TOPUP" && row.method === "BY_HAND").map((row) => ({ id: row.id, at: row.createdAt.toISOString(), school: name.get(row.schoolId) ?? "Unknown school", channel: label(row.channel), amount: `${row.credits.toLocaleString("en-NG")} credits`, trigger: row.note ?? "Added by hand", gateway: "None — credited directly", reference: "—", outcome: "Added by hand", tone: "info" })),
      ...legacy.filter((row) => !((row.metadata ?? {}) as { reason?: unknown }).reason && !ledger.some((l) => l.method === "BY_HAND" && Math.abs(l.createdAt.getTime() - row.createdAt.getTime()) < 2000)).map((row) => {
        const meta = (row.metadata ?? {}) as { smsCredits?: number; whatsappCredits?: number };
        return { id: row.id, at: row.createdAt.toISOString(), school: row.schoolId ? name.get(row.schoolId) ?? "Unknown school" : "Unknown school", channel: (meta.smsCredits ?? 0) >= (meta.whatsappCredits ?? 0) ? "SMS" : "WhatsApp", amount: `${((meta.smsCredits ?? 0) + (meta.whatsappCredits ?? 0)).toLocaleString("en-NG")} credits`, trigger: `By hand · ${row.actor ? `${row.actor.firstName} ${row.actor.lastName}` : "System"} · no reason recorded`, gateway: "None — credited directly", reference: "—", outcome: "Added by hand", tone: "info" };
      })
    ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 200);
    const m = policy.messaging;
    const margin = (price: number, cost: number) => (cost > 0 && price > 0 ? { text: `${Math.round(((price - cost) / price) * 100)}%`, tone: price > cost ? "good" : "bad" } : { text: "Enter the cost", tone: "warn" });
    const money = (value: number) => `₦${value.toFixed(2)}`;
    const rate = [
      { channel: "SMS · Nigeria", cost: m.providerCostSms > 0 ? money(m.providerCostSms) : "Not entered", price: money(CHANNEL_RATES.SMS), margin: margin(CHANNEL_RATES.SMS, m.providerCostSms) },
      { channel: "SMS · international", cost: m.providerCostSmsInternational > 0 ? money(m.providerCostSmsInternational) : "Not entered", price: money(CHANNEL_RATES.SMS_INTERNATIONAL), margin: margin(CHANNEL_RATES.SMS_INTERNATIONAL, m.providerCostSmsInternational) },
      { channel: "WhatsApp · template", cost: m.providerCostWhatsapp > 0 ? money(m.providerCostWhatsapp) : "Not entered", price: money(CHANNEL_RATES.WHATSAPP), margin: margin(CHANNEL_RATES.WHATSAPP, m.providerCostWhatsapp) },
      { channel: "WhatsApp · session", cost: money(0), price: money(0), margin: { text: "Free window", tone: "mute" } },
      { channel: "Email", cost: m.providerCostEmail > 0 ? money(m.providerCostEmail) : "Not entered", price: money(0), margin: { text: "Included in tier", tone: "mute" } }
    ];
    return {
      kpis: {
        heldValue, belowFloor: rows.filter((r) => r.below).length, alerted: new Set(alerts.map((a) => a.schoolId)).size,
        autoCount: monthAttempts.length, autoValue: monthAttempts.reduce((sum, a) => sum + Number(a.amount), 0), autoPaid: monthPaid.length,
        failed: monthStopped.length, failedSchools: new Set(monthStopped.map((a) => a.schoolId)).size, failing: stoppedNow.size,
        byHand: byHand.length, byHandCredits: byHand.reduce((sum, row) => sum + row.credits, 0), withReason: byHand.filter((row) => row.note && row.note !== "Added by hand").length
      },
      rows, history, rate, providerCost: { sms: m.providerCostSms, smsInternational: m.providerCostSmsInternational, whatsapp: m.providerCostWhatsapp, email: m.providerCostEmail }
    };
  }

  /** The schedule as the Trials tab shows it, with how many were sent or held back at each step, and every trial against it. */
  async journey() {
    const policy = await platformPolicy.get();
    const schools = await prisma.school.findMany({ where: { deletedAt: null, status: "TRIAL", isPersonalWorkspace: false }, select: { id: true, name: true, trialStartedAt: true, trialEndsAt: true, createdAt: true } });
    const [messages, lifecycle, provisioned] = await Promise.all([
      prisma.trialMessage.findMany(),
      prisma.auditLog.findMany({ where: { entityType: "Lifecycle" }, select: { metadata: true } }),
      prisma.school.count({ where: { deletedAt: null, trialStartedAt: { not: null }, isPersonalWorkspace: false } })
    ]);
    const logs = await prisma.notificationLog.findMany({ where: { metadata: { path: ["kind"], equals: "TRIAL_JOURNEY" }, channel: "EMAIL" }, select: { schoolId: true, status: true, metadata: true } });
    const lifecycleCount = (kind: string) => lifecycle.filter((row) => ((row.metadata ?? {}) as { kind?: string }).kind === kind).length;
    await markSetupStepsFromRealData(schools.map((s) => s.id));
    const checklist = await prisma.onboardingChecklistItem.findMany({ where: { schoolId: { in: schools.map((s) => s.id) } }, select: { schoolId: true, completedAt: true } });
    const schedule = TRIAL_STEPS.map((step) => ({
      key: step.key, day: step.day(policy.trial.days, policy.trial.readOnlyDays), message: step.message, channel: step.channel, source: step.source,
      sent: step.own ? messages.filter((m) => m.step === step.key && m.status === "SENT").length : step.lifecycle === "WELCOME" ? provisioned : lifecycleCount(step.lifecycle as string),
      suppressed: step.own ? messages.filter((m) => m.step === step.key && m.status === "SUPPRESSED").length : 0
    })).sort((a, b) => a.day - b.day);
    const pipeline = schools.map((school) => {
      const day = school.trialStartedAt ? Math.floor((Date.now() - school.trialStartedAt.getTime()) / DAY) : null;
      const mine = messages.filter((m) => m.schoolId === school.id && m.status === "SENT");
      const lastKey = mine.map((m) => m.step).sort((a, b) => (schedule.find((s) => s.key === b)?.day ?? 0) - (schedule.find((s) => s.key === a)?.day ?? 0))[0];
      const next = day === null ? null : schedule.find((s) => s.day > day);
      const items = checklist.filter((c) => c.schoolId === school.id);
      const failed = logs.filter((l) => l.schoolId === school.id && l.status === "FAILED").length;
      return { schoolId: school.id, school: school.name, day, last: lastKey ? schedule.find((s) => s.key === lastKey)?.message ?? null : null, next: next ? `Day ${next.day} — ${next.message}` : null, failed, wizardDone: items.filter((c) => c.completedAt).length, wizardTotal: items.length || 6, started: Boolean(school.trialStartedAt) };
    }).sort((a, b) => (a.day ?? 999) - (b.day ?? 999));
    return { trialDays: policy.trial.days, running: schools.filter((s) => s.trialStartedAt).length, trials: schools.length, schedule, pipeline };
  }
}

export const billingExtras = new BillingExtrasService();
