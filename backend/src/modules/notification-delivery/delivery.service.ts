import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import { plansFeatures } from "../plans-features/plans-features.service";
import { prisma } from "../../../../src/lib/db/prisma";
import { platformPolicy } from "../platform-policy/policy.service";
import { inQuietHours } from "../platform-policy/policy.shared";
import { reflectCarrierAnswer } from "../communications/delivery-sync";
import { CARRIERS } from "./providers";
import { decideNotice } from "../../../../src/lib/staff-notices";
import type { Preferences } from "../../../../src/lib/preferences";

/**
 * Takes what the school queued and hands it to a carrier.
 *
 * Every module that "sends" writes a NotificationLog row with status QUEUED; this is what finally sends it. Four rules
 * keep it honest:
 *  - a row is only SENT after the carrier accepted it, and FAILED (with the carrier's words) when it refused;
 *  - only rows queued since delivery was switched on (DELIVERY_SINCE, default: when this process started) are sent, so
 *    switching it on never replays old demo traffic to real phones;
 *  - an SMS is paid for from the school's wallet, one credit each, with a ledger row — no credits, no send;
 *  - in-app rows are left alone: being in the table is how they are delivered.
 */

const BATCH = 50;

type Meta = Record<string, unknown>;

export type DeliveryStatus = {
  enabled: boolean;
  since: string;
  carriers: Array<{ channel: string; provider: string; configured: boolean }>;
  queued: { SMS: number; EMAIL: number };
  sent: number;
  failed: number;
  held: number;
  lastRunAt: string | null;
  lastRun: { sent: number; failed: number; held: number } | null;
};

@Injectable()
export class DeliveryService implements OnModuleInit, OnModuleDestroy {
  private readonly zones = new Map<string, string>();

  /** The school's own time zone, which quiet hours are read on. */
  private async zoneOf(schoolId: string) {
    let zone = this.zones.get(schoolId);
    if (zone === undefined) {
      zone = (await prisma.school.findUnique({ where: { id: schoolId }, select: { timezone: true } }))?.timezone || "Africa/Lagos";
      this.zones.set(schoolId, zone);
    }
    return zone;
  }

  private readonly log = new Logger("Delivery");
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private readonly startedAt = new Date();
  private lastRunAt: Date | null = null;
  private lastRun: DeliveryStatus["lastRun"] = null;

  private get since() {
    const raw = process.env.DELIVERY_SINCE?.trim();
    const parsed = raw ? new Date(raw) : null;
    return parsed && !Number.isNaN(parsed.getTime()) ? parsed : this.startedAt;
  }

  private get enabled() {
    return process.env.DELIVERY_ENABLED === "true";
  }

  onModuleInit() {
    if (!this.enabled) return;
    const configured = Object.values(CARRIERS).filter((carrier) => carrier.configured());
    if (!configured.length) {
      this.log.warn("DELIVERY_ENABLED is on but no carrier has keys; queued messages stay queued.");
      return;
    }
    this.timer = setInterval(() => void this.run().catch((error) => this.log.error(error)), Number(process.env.DELIVERY_INTERVAL_SECONDS || 60) * 1000);
    this.timer.unref();
    this.log.log(`Delivering ${configured.map((carrier) => carrier.provider).join(" + ")} messages queued since ${this.since.toISOString()}`);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async status(schoolId: string): Promise<DeliveryStatus> {
    const since = this.since;
    const where = { schoolId, sentAt: { gte: since }, channel: { in: ["SMS", "EMAIL"] as Array<"SMS" | "EMAIL"> } };
    const [queued, sent, failed, held] = await Promise.all([
      prisma.notificationLog.groupBy({ by: ["channel"], where: { ...where, status: "QUEUED" }, _count: { _all: true } }),
      prisma.notificationLog.count({ where: { ...where, status: "SENT" } }),
      prisma.notificationLog.count({ where: { ...where, status: "FAILED" } }),
      prisma.notificationLog.count({ where: { ...where, status: "HELD" } }),
    ]);
    const queuedOf = (channel: string) => queued.find((row) => row.channel === channel)?._count._all ?? 0;
    return {
      enabled: this.enabled && Object.values(CARRIERS).some((carrier) => carrier.configured()),
      since: since.toISOString(),
      carriers: Object.values(CARRIERS).map((carrier) => ({ channel: carrier.channel, provider: carrier.provider, configured: carrier.configured() })),
      queued: { SMS: queuedOf("SMS"), EMAIL: queuedOf("EMAIL") },
      sent, failed, held,
      lastRunAt: this.lastRunAt?.toISOString() ?? null,
      lastRun: this.lastRun,
    };
  }

  /** One pass over the queue. Safe to call while a pass is running — it returns what the running pass has done. */
  async run(schoolId?: string) {
    if (this.running) return this.lastRun ?? { sent: 0, failed: 0, held: 0 };
    this.running = true;
    const result = { sent: 0, failed: 0, held: 0 };
    try {
      const policy = (await platformPolicy.get()).messaging;
      // Quiet hours hold everything: the messages stay queued and go out when the hours end.
      if (inQuietHours(policy)) return result;
      const rows = await prisma.notificationLog.findMany({
        where: { status: { in: ["QUEUED", "HELD"] }, channel: { in: ["SMS", "EMAIL", "WHATSAPP"] }, sentAt: { gte: this.since }, ...(schoolId ? { schoolId } : {}) },
        orderBy: { sentAt: "asc" },
        take: BATCH,
      });
      const personalChoices = new Map<string, Preferences | null>();
      for (const row of rows) {
        const carrier = CARRIERS[row.channel];
        if (!carrier?.configured()) continue;
        const meta = (row.metadata ?? {}) as Meta;
        // What this person asked to hear about, and when (Preferences → What reaches me). Anything they chose against is not sent;
        // anything that would land in their quiet hours waits for them to end. Emergencies are never held back.
        if (row.userId) {
          let chosen = personalChoices.get(row.userId);
          if (chosen === undefined) {
            chosen = ((await prisma.user.findUnique({ where: { id: row.userId }, select: { preferences: true } }))?.preferences as Preferences | null) ?? null;
            personalChoices.set(row.userId, chosen);
          }
          const decision = decideNotice(chosen, { channel: row.channel, title: row.title, urgency: typeof meta.urgency === "string" ? meta.urgency : null }, new Date(), chosen?.quietHours && chosen.quietHours !== "None" ? await this.zoneOf(row.schoolId) : undefined);
          if (decision === "defer") continue;
          if (decision === "suppress") {
            await this.mark(row.id, meta, "SUPPRESSED", { suppressed: "The recipient chose not to receive this (Preferences)" });
            // A message the school already paid for is given back, and the campaign it belongs to is told it did not arrive.
            if (meta.prepaid === true) {
              if (row.channel === "SMS" || row.channel === "WHATSAPP") await this.refund(row.schoolId, row.channel, row.title, Number(meta.credits ?? 1));
              await reflectCarrierAnswer(row.id, "FAILED", "The recipient chose not to receive this");
            }
            continue;
          }
        }
        const user = row.userId ? await prisma.user.findUnique({ where: { id: row.userId }, select: { email: true, phone: true } }) : null;
        const to = row.channel === "EMAIL" ? String(meta.email ?? user?.email ?? "") : String(meta.phone ?? user?.phone ?? "");
        if (!to) {
          await this.mark(row.id, meta, "FAILED", { error: "No address to send to" });
          if (meta.prepaid === true) {
            await this.refund(row.schoolId, row.channel === "WHATSAPP" ? "WHATSAPP" : "SMS", row.title, Number(meta.credits ?? 1));
            await reflectCarrierAnswer(row.id, "FAILED", "No address to send to");
          }
          result.failed++;
          continue;
        }
        if (policy.dailyCapPerRecipient > 0 && (await this.sentToday(to, row.channel)) >= policy.dailyCapPerRecipient) {
          await this.mark(row.id, meta, "HELD", { held: `Daily cap of ${policy.dailyCapPerRecipient} reached for this recipient` });
          result.held++;
          continue;
        }
        // A plan without WhatsApp does not get it sent — the entitlement is read at the moment of sending, so a downgrade stops it at once.
        if (row.channel === "WHATSAPP") {
          const allowed = await plansFeatures.entitled(row.schoolId, "communications.whatsapp");
          if (!allowed.allowed) {
            await this.mark(row.id, meta, "FAILED", { error: `WhatsApp is not part of this school's plan. ${allowed.why}` });
            result.failed++;
            continue;
          }
        }
        const platformBilled = meta.billing === "PLATFORM";
        // A school message already took its credits when it was sent (one per part of a long SMS); the carrier is not asked to take them again.
        const prepaid = meta.prepaid === true;
        const credited = row.channel === "SMS" || row.channel === "WHATSAPP";
        if (credited && !platformBilled && !prepaid && !(await this.spend(row.schoolId, row.channel as "SMS" | "WHATSAPP", row.title))) {
          await this.mark(row.id, meta, "HELD", { held: `The school has no ${row.channel === "SMS" ? "SMS" : "WhatsApp"} credits left` });
          result.held++;
          continue;
        }
        const publicApi = (process.env.PUBLIC_API_URL ?? "").trim().replace(/\/$/, "");
        const outcome = await carrier.send(to, row.title, row.body, row.channel === "EMAIL" && publicApi ? { openPixelUrl: `${publicApi}/api/v1/track/open/${row.id}.gif` } : row.channel === "WHATSAPP" ? { template: meta.template as { name: string; language?: string; params: string[] } | undefined } : undefined);
        if (outcome.ok) {
          await this.mark(row.id, meta, "SENT", { to, provider: carrier.provider, ref: outcome.ref, deliveredAt: new Date().toISOString(), held: undefined });
          if (prepaid) await reflectCarrierAnswer(row.id, "SENT");
          result.sent++;
          continue;
        }
        // The credit was taken before the attempt; a refused message gives it back.
        if (credited && !platformBilled && !prepaid) await this.refund(row.schoolId, row.channel as "SMS" | "WHATSAPP", row.title);
        const attempts = Number(meta.attempts ?? 0) + 1;
        const final = !outcome.retry || attempts >= policy.maxAttempts;
        await this.mark(row.id, meta, final ? "FAILED" : "QUEUED", { attempts, error: outcome.error, provider: carrier.provider });
        if (final) {
          result.failed++;
          // A prepaid message that was never delivered gives its credits back, and its recipient's row says it failed.
          if (prepaid) {
            await this.refund(row.schoolId, row.channel === "WHATSAPP" ? "WHATSAPP" : "SMS", row.title, Number(meta.credits ?? 1));
            await reflectCarrierAnswer(row.id, "FAILED", outcome.error);
          }
        }
      }
    } finally {
      this.running = false;
      this.lastRunAt = new Date();
      this.lastRun = result;
    }
    return result;
  }

  /** Messages already delivered to this address in the last 24 hours. */
  private async sentToday(to: string, channel: string) {
    const since = new Date(Date.now() - 86_400_000);
    return prisma.notificationLog.count({ where: { channel: channel as "SMS" | "EMAIL", status: "SENT", sentAt: { gte: since }, metadata: { path: ["to"], equals: to } } });
  }

  private async mark(id: string, meta: Meta, status: string, patch: Meta) {
    const next: Meta = { ...meta, ...patch };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    await prisma.notificationLog.update({ where: { id }, data: { status, metadata: next as Prisma.InputJsonValue } });
  }

  /** One credit on the channel, taken atomically: the update only matches while a credit remains. */
  private async spend(schoolId: string, channel: "SMS" | "WHATSAPP", title: string) {
    const field = channel === "SMS" ? "smsBalance" : "whatsappBalance";
    const taken = await prisma.notificationWallet.updateMany({ where: { schoolId, [field]: { gt: 0 } }, data: { [field]: { decrement: 1 } } });
    if (!taken.count) return false;
    await prisma.creditLedger.create({ data: { schoolId, channel, kind: "USED", credits: -1, note: title.slice(0, 120) } });
    return true;
  }

  private async refund(schoolId: string, channel: "SMS" | "WHATSAPP", title: string, credits = 1) {
    const field = channel === "SMS" ? "smsBalance" : "whatsappBalance";
    await prisma.notificationWallet.updateMany({ where: { schoolId }, data: { [field]: { increment: credits } } });
    await prisma.creditLedger.create({ data: { schoolId, channel, kind: "REFUND", credits, note: `Not accepted by the carrier · ${title.slice(0, 90)}` } });
  }
}
