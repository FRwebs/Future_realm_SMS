import { BadRequestException, Injectable } from "@nestjs/common";
import { AuditAction, MessageCampaignStatus, Prisma } from "@prisma/client";
import { z } from "zod";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { flag } from "../../../../src/lib/domain/flag";
import type { Channel } from "../../../../src/lib/messaging/merge";
import { CARRIERS } from "../notification-delivery/providers";
import { plansFeatures } from "../plans-features/plans-features.service";
import { FamilyDispatchService, SMS_NAIRA } from "./family-dispatch.service";

const schema = z.object({ body: z.string().trim().min(8, "Say what has happened and what families should do."), confirm: flag().default(false) });

const NAME: Record<string, string> = { IN_APP: "In-app", SMS: "SMS", EMAIL: "Email", WHATSAPP: "WhatsApp" };

/**
 * Whether a message on this channel actually leaves the building.
 *
 * In-app always does — it is this system writing to its own people. The rest need delivery switched
 * on and a provider with keys behind them. Counting a family as "reached" on a channel that cannot
 * send is the one answer that must never be given here, because the whole page is read on the day it
 * matters (MO-011).
 */
const leaves = (channel: Channel) =>
  channel === "IN_APP" || (process.env.DELIVERY_ENABLED === "true" && Boolean(CARRIERS[channel]?.configured()));

/**
 * An emergency broadcast: every family, on every channel that can reach them, at once. Consent and families' own notification choices
 * do not apply — this is the one message nobody can switch off — and it waits for no approval, which is why only the Proprietor or
 * the Principal may send it.
 */
@Injectable()
export class EmergencyBroadcastService {
  constructor(private readonly dispatcher: FamilyDispatchService) {}

  async broadcast(session: SessionPayload, payload: unknown) {
    const input = schema.parse(payload);
    const { schoolId } = session;
    const [families, wallet, whatsapp] = await Promise.all([
      this.dispatcher.families(schoolId),
      prisma.notificationWallet.findUnique({ where: { schoolId } }),
      plansFeatures.entitled(schoolId, "communications.whatsapp")
    ]);
    if (!families.length) throw new BadRequestException("No family is on record, so there is nobody to reach.");
    const channels: Channel[] = ["IN_APP", "SMS", "EMAIL", ...(whatsapp.allowed ? (["WHATSAPP"] as Channel[]) : [])];
    const reached = new Set<string>();
    const plans = channels.map((channel) => {
      const plan = this.dispatcher.plan(channel, input.body, families, "Emergency", { emergency: true });
      const balance = channel === "SMS" ? wallet?.smsBalance ?? 0 : channel === "WHATSAPP" ? wallet?.whatsappBalance ?? 0 : null;
      const short = balance !== null && plan.credits > balance;
      const paused = !leaves(channel);
      if (!short && !paused) for (const row of plan.rows) if (row.reachable) reached.add(row.id);
      return { channel, label: NAME[channel] ?? channel, reach: plan.reach, left: plan.rows.length - plan.reach, credits: plan.credits, balance, short, paused };
    });
    const unreached = families.filter((family) => !reached.has(family.id)).map((family) => family.name);
    const summary = { families: families.length, reached: reached.size, unreached: unreached.slice(0, 20), channels: plans, smsNaira: SMS_NAIRA };
    if (!input.confirm) return { ...summary, sent: false as const };
    if (!reached.size) {
      throw new BadRequestException(
        plans.every((plan) => plan.paused || plan.channel === "IN_APP")
          ? "No channel can deliver right now: SMS, email and WhatsApp are paused, and nobody is reachable in the app. Reach families another way."
          : "No family can be reached on any channel. Fix the contact details, or top up credits.",
      );
    }

    const results: Array<{ label: string; reach: number; failed: string | null }> = [];
    for (const plan of plans) {
      if (!plan.reach || plan.short || plan.paused) {
        results.push({
          label: plan.label,
          reach: 0,
          failed: plan.paused ? "Paused — no provider is connected, so nothing would leave" : plan.short ? "Not enough credits" : "Nobody reachable on this channel",
        });
        continue;
      }
      const campaign = await prisma.messageCampaign.create({
        data: {
          schoolId, name: `Emergency · ${input.body.slice(0, 40)}`, channel: plan.channel as never, audienceLabel: "Every family · emergency",
          audience: { key: "Guardians", consent: false, emergency: true } as Prisma.InputJsonObject, body: input.body,
          status: MessageCampaignStatus.DRAFT, recipientCount: plan.reach, createdById: session.userId
        }
      });
      try {
        const out = await this.dispatcher.dispatch(campaign.id);
        results.push({ label: plan.label, reach: out.reach, failed: null });
      } catch (error) {
        // One channel failing never stops the others.
        await prisma.messageCampaign.delete({ where: { id: campaign.id } });
        results.push({ label: plan.label, reach: 0, failed: error instanceof Error ? error.message : "Could not be sent" });
      }
    }
    await prisma.auditLog.create({ data: { schoolId, actorId: session.userId, action: AuditAction.CREATE, entityType: "EmergencyBroadcast", entityId: schoolId, metadata: { summary: `Emergency broadcast · ${reached.size} of ${families.length} families · ${results.filter((row) => !row.failed).map((row) => row.label).join(", ")}`, body: input.body.slice(0, 300) } } });
    return { ...summary, sent: true as const, results };
  }
}
