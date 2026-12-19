import { NOT_SENDABLE, whyNotSentTo } from "../../common/staff-recipient";
import { BadRequestException, ForbiddenException, Injectable, NotFoundException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import {
  AuditAction,
  AutomationTrigger,
  MessageCampaignStatus,
  MessageDeliveryStatus,
  NotificationChannel,
  Prisma,
  TemplateOwner,
} from "@prisma/client";
import { z } from "zod";

import { sendTime, watMoment } from "../../common/send-time";
import { policyDefinition } from "../../../../src/lib/modules/school-policies";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { walletIsLow } from "../../../../src/lib/domain/wallet-floor";
import { mergeBody, type Channel } from "../../../../src/lib/messaging/merge";
import { FamilyDispatchService } from "./family-dispatch.service";
import { WITHDRAWN_NOTE } from "../approvals/hub.shared";

/**
 * M12 Communication Center.
 *
 * The rule the whole module is built around: the number you approve is the
 * number that gets delivered. Everything here counts who can actually be
 * reached *before* quoting a cost, so a send never promises more than it does.
 */

/** What one SMS costs a school, in naira. Credits are one per recipient. One figure, shared with every screen that quotes it. */
import { SMS_NAIRA } from "../../../../src/lib/domain/message-rates";
/**
 * What one WhatsApp message costs a school, in naira.
 *
 * NOTE: this does not agree with the price list in billing.shared (CHANNEL_RATES.WHATSAPP, 4.4), so the
 * office is quoted one figure here and charged another at top-up. Left as it stands rather than changed
 * to the other: which of the two is the real price is the school's commercial decision, not a guess.
 */
const WHATSAPP_NAIRA = 2.1;

/** What the registry writes into a required phone column when none is known. */
const UNREACHABLE_PHONE = "\u2014";

const composeSchema = z.object({
  name: z.string().trim().min(3, "Give the send a name somebody will recognise later."),
  audience: z.enum(["One person", "Selected people", "Guardians", "Staff", "Everyone"]).optional(),
  // Only families who have agreed to notifications are written to, unless the school switches that off — which is for an emergency.
  // "false" is false: a form that sends the switch as text must not turn consent back on (z.coerce.boolean() reads any non-empty text as true).
  requireConsent: z.preprocess((value) => (typeof value === "string" ? !["false", "0", "off", "no", ""].includes(value.trim().toLowerCase()) : value), z.boolean()).default(true),
  // A send to named members of staff alone (the "Message them" on a form master's card), instead of every member of staff.
  staffIds: z.array(z.string().min(1)).max(50).optional(),
  // People picked by name: "g:<guardian id>" or "s:<staff user id>". When given, they are the whole audience.
  people: z.preprocess((value) => (value === undefined || value === "" ? undefined : Array.isArray(value) ? value : [value]), z.array(z.string().regex(/^[gs]:.+/)).max(200).optional()),
  channel: z.nativeEnum(NotificationChannel).default(NotificationChannel.SMS),
  body: z.string().trim().min(8, "A message needs something in it."),
  scheduledAt: z.string().datetime().optional(),
  // What Compose offers under "Send": inside the contact window, at once, or the date and time typed beside it.
  sendWhen: z.string().optional(),
  sendOn: z.string().optional(),
  sendAt: z.string().optional(),
});

const draftSchema = z.object({
  name: z.string().trim().min(1, "Give the draft a name so it can be found again.").max(120),
  body: z.string().trim().max(4000).optional(),
  channel: z.nativeEnum(NotificationChannel).default(NotificationChannel.SMS),
  audience: z.enum(["One person", "Selected people", "Guardians", "Staff", "Everyone"]).optional(),
  requireConsent: z.preprocess((value) => (typeof value === "string" ? !["false", "0", "off", "no", ""].includes(value.trim().toLowerCase()) : value), z.boolean()).default(true),
  people: z.preprocess((value) => (value === undefined || value === "" ? undefined : Array.isArray(value) ? value : [value]), z.array(z.string().regex(/^[gs]:.+/)).max(200).optional()),
  staffIds: z.array(z.string().min(1)).max(50).optional(),
  draftId: z.string().optional(),
}).passthrough();

const decisionSchema = z.object({
  action: z.enum(["APPROVE", "RETURN", "CANCEL"]),
  note: z.string().trim().optional(),
});

const ruleSchema = z.object({
  isActive: z.boolean().optional(),
  channel: z.string().trim().optional(),
  timing: z.string().trim().optional(),
  audience: z.string().trim().optional(),
});

/**
 * The nine rules the mockup names, four of them locked.
 *
 * A mandatory rule carries its reason in one sentence, because "you cannot turn
 * this off" without a reason is how a setting page loses an argument with a
 * principal.
 */
const DEFAULT_RULES: Array<{
  name: string;
  trigger: AutomationTrigger;
  channel: string;
  timing: string;
  audience: string;
  template: string;
  isMandatory: boolean;
  lockedReason?: string;
}> = [
  {
    name: "Result published",
    trigger: AutomationTrigger.RESULT_PUBLISHED,
    channel: "SMS + in-app",
    timing: "Immediately",
    audience: "Guardians of the arm",
    template: "Result published",
    isMandatory: true,
    lockedReason: "A parent must know their child's result is out.",
  },
  {
    name: "Result revised",
    trigger: AutomationTrigger.RESULT_REVISED,
    channel: "SMS + in-app",
    timing: "Immediately",
    audience: "Guardian of the student",
    template: "Result revised",
    isMandatory: true,
    lockedReason: "A changed result must never arrive silently.",
  },
  {
    name: "Payment reversal",
    trigger: AutomationTrigger.PAYMENT_REVERSAL,
    channel: "SMS + in-app",
    timing: "Immediately",
    audience: "Guardian and Bursar",
    template: "Payment reversed",
    isMandatory: true,
    lockedReason: "Money leaving a ledger is always announced.",
  },
  {
    name: "Emergency broadcast",
    trigger: AutomationTrigger.EMERGENCY_BROADCAST,
    channel: "All channels",
    timing: "Immediately",
    audience: "Every family",
    template: "Emergency broadcast",
    isMandatory: true,
    lockedReason: "Bypasses scheduling, rate limits and opt-outs.",
  },
  {
    name: "Approval decision",
    trigger: AutomationTrigger.APPROVAL_DECISION,
    channel: "In-app",
    timing: "Immediately",
    audience: "The requester",
    template: "Approval decision",
    isMandatory: false,
  },
  {
    name: "Absence recorded",
    trigger: AutomationTrigger.ABSENCE_RECORDED,
    channel: "SMS",
    timing: "When the register is submitted",
    audience: "Guardian of the student",
    template: "Absence recorded",
    isMandatory: false,
  },
  {
    name: "Chronic absence threshold crossed",
    trigger: AutomationTrigger.CONSECUTIVE_ABSENCE,
    channel: "SMS + in-app",
    timing: "Immediately",
    audience: "Guardian and form master",
    template: "Chronic absence",
    isMandatory: false,
  },
  {
    name: "Invoice published",
    trigger: AutomationTrigger.INVOICE_PUBLISHED,
    channel: "SMS + email",
    timing: "On publication",
    audience: "Guardians billed",
    template: "Invoice published",
    isMandatory: false,
  },
  {
    name: "Fee reminder · first",
    trigger: AutomationTrigger.FEE_OVERDUE,
    channel: "SMS",
    timing: "Day 14",
    audience: "Families overdue",
    template: "Fee reminder · first",
    isMandatory: false,
  },
];

const DEFAULT_TEMPLATES: Array<{
  name: string;
  channel: NotificationChannel;
  body: string;
  variables: string[];
  owner: TemplateOwner;
}> = [
  {
    name: "Fee reminder · second",
    channel: NotificationChannel.SMS,
    body: "Dear {Guardian}, {Child}'s fee balance is now overdue. Kindly settle at the bursary.",
    variables: ["Guardian", "Child"],
    owner: TemplateOwner.SCHOOL,
  },
  {
    name: "Result published",
    channel: NotificationChannel.SMS,
    body: "Dear {Guardian}, {Child}'s result for this term has been published.",
    variables: ["Guardian", "Child"],
    owner: TemplateOwner.SCHOOL,
  },
  {
    name: "Consent request",
    channel: NotificationChannel.SMS,
    body: "Dear {Guardian}, please confirm consent for {Child}.",
    variables: ["Guardian", "Child"],
    owner: TemplateOwner.SCHOOL,
  },
  {
    name: "Absence recorded",
    channel: NotificationChannel.SMS,
    body: "{Child} was marked absent today.",
    variables: ["Child"],
    owner: TemplateOwner.SYSTEM,
  },
];

export type AudienceSnapshot = {
  key: string;
  matched: number;
  unreachable: number;
  /** Families left out because the guardian has not agreed to notifications (counted before the cost). */
  noConsent: number;
  reach: number;
  credits: number;
  naira: number;
  description: string;
  /** Staff left out of the count, each by name and why. */
  leftOut?: string[];
};

/** The message as one real recipient would read it: the first family it reaches, or a member of staff by description. */
function phoneSample(rows: Array<{ name: string; text: string; reachable: boolean }> | undefined, body: string): { to: string; text: string } {
  const first = rows?.find((row) => row.reachable) ?? rows?.[0];
  return first ? { to: first.name, text: first.text } : { to: "A member of staff", text: mergeBody(body, { Guardian: "(their name)", Child: "", Class: "" }) };
}

@Injectable()
export class CommunicationCenterService implements OnModuleInit, OnModuleDestroy {
  constructor(private readonly dispatcher: FamilyDispatchService) {}

  private timer?: ReturnType<typeof setInterval>;

  onModuleInit() {
    this.timer = setInterval(() => void this.releaseDue().catch(() => undefined), 30_000);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Send what has come due. Each one is claimed first (its time is taken off it), so two servers, or two ticks, never send it twice.
   * One that cannot go — no credits left, nobody reachable any more — comes back as returned, with the reason, rather than being retried
   * for ever or quietly dropped.
   */
  async releaseDue(now = new Date()) {
    const due = await prisma.messageCampaign.findMany({ where: { status: MessageCampaignStatus.SCHEDULED, scheduledAt: { lte: now } }, orderBy: { scheduledAt: "asc" }, take: 25 });
    for (const campaign of due) {
      const claimed = await prisma.messageCampaign.updateMany({ where: { id: campaign.id, status: MessageCampaignStatus.SCHEDULED, scheduledAt: campaign.scheduledAt }, data: { scheduledAt: null } });
      if (!claimed.count) continue;
      try {
        await this.release(campaign, campaign.approvedById ?? undefined);
        await prisma.messageCampaign.update({ where: { id: campaign.id }, data: { scheduledAt: campaign.scheduledAt } });
      } catch (error) {
        await prisma.messageCampaign.updateMany({
          where: { id: campaign.id, status: MessageCampaignStatus.SCHEDULED },
          data: { status: MessageCampaignStatus.RETURNED, scheduledAt: campaign.scheduledAt, decisionNote: `Not sent at its time: ${error instanceof Error ? error.message : "it could not go."}`.slice(0, 400) },
        });
      }
    }
    return due.length;
  }

  /** Hand one send to the dispatcher, for exactly the people it was written to. Returns the credits it took. */
  private async release(campaign: { id: string; audience: Prisma.JsonValue }, approvedById?: string) {
    const audience = (campaign.audience ?? {}) as { key?: string; guardianIds?: string[]; staffIds?: string[] };
    if (audience.key === "Staff") return (await this.dispatcher.dispatchStaff(campaign.id, approvedById)).credits;
    const named = audience.key === "Selected people";
    let credits = 0;
    if (!named || audience.guardianIds?.length) credits += (await this.dispatcher.dispatch(campaign.id, approvedById)).credits;
    if (audience.key === "Everyone" || (named && audience.staffIds?.length)) credits += (await this.dispatcher.dispatchStaff(campaign.id, approvedById)).credits;
    return credits;
  }

  /** When this send goes: null for now. A time typed on the form, or the next opening of the school's contact window. */
  private async dueAt(schoolId: string, parsed: z.infer<typeof composeSchema>): Promise<Date | null> {
    if (parsed.scheduledAt) return new Date(parsed.scheduledAt);
    const fallback = policyDefinition("default_channel_window")!.defaults as { opens: string; closes: string };
    const row = await prisma.configurationItem.findFirst({ where: { schoolId, resource: "school-policies", code: "default_channel_window", deletedAt: null }, select: { data: true } });
    const values = (row?.data as { values?: { opens?: string; closes?: string } } | null)?.values;
    try {
      return sendTime(parsed, { opens: values?.opens || fallback.opens, closes: values?.closes || fallback.closes });
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : "Choose when it goes.");
    }
  }

  ok<T>(data: Promise<T> | T, message = "Request completed") {
    return Promise.resolve(data).then((resolved) => ({
      ok: true,
      success: true,
      message,
      data: resolved,
    }));
  }

  /**
   * The mass-communication threshold, read from the same ConfigurationItem row
   * Module 2 · Policies writes. The mockup is explicit that this is one record
   * shown in two places; reading a second copy here is how the two drift.
   */
  private async threshold(schoolId: string): Promise<number> {
    const row = await prisma.configurationItem.findFirst({
      where: { schoolId, resource: "school-policies", code: "mass_communication_threshold", deletedAt: null },
      select: { data: true },
    });
    const mode = (row?.data as { values?: { mode?: string } } | null)?.values?.mode;
    if (mode === "Never needs approval") return Number.POSITIVE_INFINITY;
    const parsed = mode ? Number(mode.replace(/\D+/g, "")) : NaN;
    // The product default, and what Policies shows until a school changes it.
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 150;
  }

  /**
   * Who a send would reach, and who it would miss.
   *
   * Unreachable people are excluded *before* the count, never after: a guardian
   * with no phone number cannot receive an SMS, so counting them would quote a
   * cost for a message that was never going to arrive.
   */
  async audience(session: SessionPayload, key = "Guardians"): Promise<AudienceSnapshot[]> {
    const schoolId = session.schoolId;

    const [guardians, guardiansNoPhone, staff, staffInactive, agreed] = await Promise.all([
      prisma.guardian.count({ where: { schoolId } }),
      // Guardian.phone is a non-null column, so "no number" shows up as an empty
      // string or the em dash the registry writes when there is nothing on file.
      prisma.guardian.count({ where: { schoolId, OR: [{ phone: "" }, { phone: UNREACHABLE_PHONE }] } }),
      prisma.staffProfile.count({ where: { schoolId } }),
      prisma.staffProfile.count({ where: { schoolId, user: NOT_SENDABLE } }),
      // A guardian has one answer on notification channels, whatever the number of children.
      prisma.familyConsent.count({ where: { schoolId, typeCode: "channels", status: "GIVEN", studentId: "" } }),
    ]);
    const noConsent = Math.max(0, guardians - Math.min(guardians, agreed));

    const make = (
      name: string,
      matched: number,
      unreachable: number,
      description: string,
      excluded = 0,
    ): AudienceSnapshot => {
      const reach = Math.max(0, matched - unreachable - excluded);
      return {
        key: name,
        matched,
        unreachable,
        noConsent: excluded,
        reach,
        credits: reach,
        naira: Math.round(reach * SMS_NAIRA * 100) / 100,
        description,
      };
    };

    const staffLeft = staffInactive
      ? (await prisma.staffProfile.findMany({ where: { schoolId, user: NOT_SENDABLE }, take: 12, select: { user: { select: { firstName: true, lastName: true, accountStatus: true } } } }))
          .map((row) => `${row.user.firstName} ${row.user.lastName} (${whyNotSentTo({ accountStatus: String(row.user.accountStatus) })})`)
      : [];

    const all: AudienceSnapshot[] = [
      make("One person", 1, 0, "A single guardian or staff member, by name."),
      make("Selected people", 0, 0, "A handful you pick by hand."),
      make("Guardians", guardians, guardiansNoPhone, "Every family, or a filtered group of them.", noConsent),
      { ...make("Staff", staff, staffInactive, "Teaching and non-teaching staff."), leftOut: staffLeft },
      make(
        "Everyone",
        guardians + staff,
        guardiansNoPhone + staffInactive,
        "Every guardian and every staff member at once.",
        noConsent,
      ),
    ];

    // The caller asked about one, but the picker shows all five with their own
    // counts, so return the set and let it choose.
    void key;
    return all;
  }

  /** Everything the Sent tab paints, in one call. */
  async campaigns(session: SessionPayload) {
    const schoolId = session.schoolId;
    const [rows, threshold, wallet] = await Promise.all([
      prisma.messageCampaign.findMany({
        // Asked of drafts only: "not flagged" on its own is null, not true, for a send with no flag at all, which hid every send.
        where: { schoolId, NOT: { status: MessageCampaignStatus.DRAFT, audience: { path: ["savedDraft"], equals: true } } },
        orderBy: [{ createdAt: "desc" }],
        take: 60,
        include: {
          createdBy: { select: { firstName: true, lastName: true, role: true } },
          approvedBy: { select: { firstName: true, lastName: true } },
        },
      }),
      this.threshold(schoolId),
      prisma.notificationWallet.findUnique({ where: { schoolId } }),
    ]);

    const failures = await prisma.messageDelivery.findMany({
      where: { schoolId, status: MessageDeliveryStatus.FAILED },
      orderBy: { createdAt: "desc" },
      take: 25,
      include: { campaign: { select: { name: true } } },
    });

    const creditsUsed = rows.reduce((sum, row) => sum + row.creditsUsed, 0);
    const drafts = await prisma.messageCampaign.findMany({
      where: { schoolId, status: MessageCampaignStatus.DRAFT, audience: { path: ["savedDraft"], equals: true } },
      orderBy: { updatedAt: "desc" }, take: 40, select: { id: true, name: true, channel: true, audience: true, updatedAt: true, createdById: true }
    });

    return {
      drafts: drafts.map((row) => ({ id: row.id, name: row.name, channel: row.channel, to: String((row.audience as { key?: unknown } | null)?.key ?? "Guardians"), savedAt: row.updatedAt.toISOString(), mine: row.createdById === session.userId })),
      threshold: Number.isFinite(threshold) ? threshold : null,
      wallet: wallet ? { sms: wallet.smsBalance, low: walletIsLow(wallet) } : null,
      stats: {
        campaigns: rows.length,
        creditsUsed,
        naira: Math.round(creditsUsed * SMS_NAIRA * 100) / 100,
        awaiting: rows.filter((row) => row.status === MessageCampaignStatus.AWAITING_APPROVAL).length,
        failed: rows.reduce((sum, row) => sum + row.failedCount, 0),
        scheduled: rows.filter((row) => row.status === MessageCampaignStatus.SCHEDULED).length,
      },
      campaigns: rows.map((row) => ({
        id: row.id,
        name: row.name,
        channel: row.channel,
        audienceLabel: row.audienceLabel,
        status: row.status,
        recipientCount: row.recipientCount,
        deliveredCount: row.deliveredCount,
        failedCount: row.failedCount,
        creditsUsed: row.creditsUsed,
        thresholdAt: row.thresholdAt,
        decisionNote: row.decisionNote,
        scheduledAt: row.scheduledAt?.toISOString() ?? null,
        sentAt: row.sentAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        senderName: row.createdBy
          ? `${row.createdBy.firstName} ${row.createdBy.lastName}`.trim()
          : "Automation",
        senderRole: row.createdBy?.role ?? null,
        approvedBy: row.approvedBy
          ? `${row.approvedBy.firstName} ${row.approvedBy.lastName}`.trim()
          : null,
      })),
      failures: failures.map((row) => ({
        id: row.id,
        recipientName: row.recipientName,
        destination: row.destination,
        campaignName: row.campaign.name,
        reason: row.failureReason,
        at: row.createdAt.toISOString(),
      })),
    };
  }

  /**
   * Compose a send.
   *
   * Above the school's threshold it does not go out — it becomes a decision,
   * which is the whole point of the threshold. Below it, the deliveries are
   * written straight away so the Sent tab shows real per-recipient outcomes
   * rather than a count nobody can audit.
   */
  /** Everybody a message can be addressed to by name: guardians (with their children) and staff, in one list. */
  async recipients(session: SessionPayload) {
    const [families, staff] = await Promise.all([
      this.dispatcher.families(session.schoolId),
      prisma.user.findMany({ where: { schoolId: session.schoolId, deletedAt: null, accountStatus: "ACTIVE", staffProfile: { isNot: null } }, select: { id: true, firstName: true, lastName: true, jobTitle: true }, orderBy: [{ firstName: "asc" }, { lastName: "asc" }] })
    ]);
    return {
      people: [
        ...families.map((family) => ({ value: `g:${family.id}`, label: family.name, sub: family.children.length ? `Guardian of ${family.children.join(", ")}` : "Guardian", group: "Guardians" })),
        ...staff.map((person) => ({ value: `s:${person.id}`, label: `${person.firstName} ${person.lastName}`.trim(), sub: person.jobTitle ?? "Staff", group: "Staff" }))
      ]
    };
  }

  /** The send to people picked by name: who they are, who can be reached, and what it costs. */
  private async planNamed(session: SessionPayload, parsed: z.infer<typeof composeSchema>) {
    const guardianIds = parsed.people!.filter((entry) => entry.startsWith("g:")).map((entry) => entry.slice(2));
    const staffIds = parsed.people!.filter((entry) => entry.startsWith("s:")).map((entry) => entry.slice(2));
    if (parsed.audience === "One person" && parsed.people!.length !== 1) throw new BadRequestException("Choose one person, or use Selected people.");
    if (parsed.channel === NotificationChannel.PUSH) throw new BadRequestException("A send goes by SMS, email, WhatsApp or in-app.");
    const channel = parsed.channel as Channel;
    const families = guardianIds.length ? await this.dispatcher.families(session.schoolId, guardianIds) : [];
    if (families.length !== new Set(guardianIds).size) throw new BadRequestException("One of those families can no longer be written to. Choose again.");
    // One guardian alone is being written to about their own child, which the agreement to notifications does not govern (see duty-to-tell).
    const requireConsent = parsed.requireConsent && !(guardianIds.length === 1 && !staffIds.length);
    const family = families.length ? this.dispatcher.plan(channel, parsed.body, families, parsed.name, { requireConsent }) : null;
    const staff = staffIds.length ? await this.dispatcher.planStaff(session.schoolId, channel, parsed.body, staffIds) : null;
    return {
      guardianIds, staffIds, requireConsent,
      reach: (family?.reach ?? 0) + (staff?.reach ?? 0),
      credits: (family?.credits ?? 0) + (staff?.credits ?? 0),
      left: (family?.rows.filter((row) => !row.reachable).map((row) => `${row.name} (${row.reason})`) ?? []),
      leftStaff: staff?.left ?? 0,
      names: family?.rows.filter((row) => row.reachable).map((row) => row.name) ?? [],
      staffCount: staff?.reach ?? 0,
      sample: phoneSample(family?.rows, parsed.body)
    };
  }

  private async composeNamed(session: SessionPayload, parsed: z.infer<typeof composeSchema>) {
    const plan = await this.planNamed(session, parsed);
    if (!plan.reach) throw new BadRequestException(plan.left.length ? `Nobody chosen can be reached: ${plan.left.slice(0, 3).join("; ")}.` : "Nobody chosen can be reached on this channel.");
    const at = await this.dueAt(session.schoolId, parsed);
    const threshold = await this.threshold(session.schoolId);
    const needsApproval = plan.reach > threshold;
    const campaign = await prisma.messageCampaign.create({
      data: {
        schoolId: session.schoolId, name: parsed.name, channel: parsed.channel,
        audienceLabel: plan.names.length === 1 && !plan.staffCount ? plan.names[0]! : `${plan.reach} chosen people`,
        audience: { key: "Selected people", consent: plan.requireConsent, guardianIds: plan.guardianIds, staffIds: plan.staffIds } as Prisma.InputJsonObject,
        body: parsed.body, status: needsApproval ? MessageCampaignStatus.AWAITING_APPROVAL : at ? MessageCampaignStatus.SCHEDULED : MessageCampaignStatus.DRAFT,
        scheduledAt: at,
        thresholdAt: Number.isFinite(threshold) ? threshold : null, recipientCount: plan.reach, createdById: session.userId
      }
    });
    // A send writes its own entry when it goes out. A message put on a clock, or held for a leader to
    // approve, goes out later or not at all, so without this nothing records that it was set up at all.
    if (campaign.status !== MessageCampaignStatus.DRAFT) {
      await prisma.auditLog.create({
        data: {
          schoolId: session.schoolId, actorId: session.userId, action: AuditAction.CREATE, entityType: "MessageCampaign", entityId: campaign.id,
          metadata: {
            name: campaign.name,
            summary: at ? `Message scheduled · ${campaign.name} · ${at.toISOString()}` : `Message held for approval · ${campaign.name}`,
            channel: campaign.channel, recipients: plan.reach, ...(at ? { scheduledFor: at.toISOString() } : {})
          }
        }
      });
    }
    let credits = 0;
    if (campaign.status === MessageCampaignStatus.DRAFT) {
      try {
        credits = await this.release(campaign);
      } catch (error) {
        await prisma.messageCampaign.delete({ where: { id: campaign.id } });
        throw error;
      }
    }
    return { id: campaign.id, status: campaign.status === MessageCampaignStatus.DRAFT ? MessageCampaignStatus.SENT : campaign.status, scheduledAt: at?.toISOString() ?? null, reach: plan.reach, unreachable: plan.left.length + plan.leftStaff, noConsent: 0, credits, threshold: Number.isFinite(threshold) ? threshold : null, needsApproval };
  }

  private async previewNamed(session: SessionPayload, parsed: z.infer<typeof composeSchema>) {
    const plan = await this.planNamed(session, parsed);
    const whatsapp = parsed.channel === NotificationChannel.WHATSAPP;
    const wallet = await prisma.notificationWallet.findUnique({ where: { schoolId: session.schoolId } });
    const balance = (whatsapp ? wallet?.whatsappBalance : wallet?.smsBalance) ?? 0;
    const naira = Math.round(plan.credits * (parsed.channel === NotificationChannel.SMS ? SMS_NAIRA : whatsapp ? WHATSAPP_NAIRA : 0) * 100) / 100;
    const enough = !plan.credits || balance >= plan.credits;
    const who = [...plan.names, ...(plan.staffCount ? [`${plan.staffCount} staff`] : [])];
    const facts: Array<[string, string, string]> = [
      ["Goes to", who.slice(0, 8).join(", ") + (who.length > 8 ? ` and ${who.length - 8} more` : "") || "Nobody", `${plan.reach} ${plan.reach === 1 ? "person" : "people"}`],
      ...(plan.left.length ? ([["Left out", plan.left.slice(0, 4).join("; "), ""]] as Array<[string, string, string]>) : []),
      ["Credits", plan.credits ? String(plan.credits) : "None", ""],
      ["Cost", `₦${naira.toLocaleString("en-NG", { minimumFractionDigits: 2 })}`, ""],
    ];
    const at = await this.dueAt(session.schoolId, parsed);
    if (at) facts.push(["Goes", watMoment(at), "It waits until then, and can be cancelled in Sent"]);
    return { facts, sample: plan.sample, canSend: enough && plan.reach > 0, channel: parsed.channel, reach: plan.reach, credits: plan.credits, naira, balanceBefore: balance, balanceAfter: enough ? balance - plan.credits : balance, needsApproval: plan.reach > (await this.threshold(session.schoolId)), note: enough ? "Nothing has been sent or charged yet." : `This needs ${plan.credits} credits and the school has ${balance}.` };
  }

  /**
   * A message put aside to finish or hand over: its words, its channel and who it was meant for, kept as criteria. Nothing is counted,
   * charged or sent, so it needs only a name. Saving again over the same draft replaces it.
   */
  /** One line in the log for something done to a message that never leaves: scheduled, drafted, deleted. */
  private async wrote(session: SessionPayload, id: string, action: AuditAction, summary: string, name: string) {
    await prisma.auditLog.create({
      data: { schoolId: session.schoolId, actorId: session.userId, action, entityType: "MessageCampaign", entityId: id, metadata: { name, summary } }
    });
  }

  private async saveDraft(session: SessionPayload, payload: unknown, to?: string) {
    const input = draftSchema.parse(payload);
    const audience = { key: input.audience ?? to ?? "Guardians", savedDraft: true, consent: input.requireConsent, people: input.people ?? [], staffIds: input.staffIds ?? [] } as Prisma.InputJsonObject;
    const data = { name: input.name, channel: input.channel, body: input.body ?? "", audience, audienceLabel: String(audience.key) };
    if (input.draftId) {
      const row = await prisma.messageCampaign.findFirst({ where: { id: input.draftId, schoolId: session.schoolId, status: MessageCampaignStatus.DRAFT, audience: { path: ["savedDraft"], equals: true } }, select: { id: true } });
      if (row) {
        await prisma.messageCampaign.update({ where: { id: row.id }, data });
        await this.wrote(session, row.id, AuditAction.UPDATE, `Message draft saved · ${data.name}`, data.name);
        return { id: row.id, status: "DRAFT" as const, draft: true };
      }
    }
    const made = await prisma.messageCampaign.create({ data: { ...data, schoolId: session.schoolId, status: MessageCampaignStatus.DRAFT, createdById: session.userId } });
    await this.wrote(session, made.id, AuditAction.CREATE, `Message draft started · ${data.name}`, data.name);
    return { id: made.id, status: "DRAFT" as const, draft: true };
  }

  /** A saved draft, for the Compose page to open on. */
  async draft(session: SessionPayload, id: string) {
    const row = await prisma.messageCampaign.findFirst({ where: { id, schoolId: session.schoolId, status: MessageCampaignStatus.DRAFT, audience: { path: ["savedDraft"], equals: true } } });
    if (!row) throw new NotFoundException("That draft is gone. It was sent or deleted.");
    const audience = (row.audience ?? {}) as { key?: string; consent?: boolean; people?: string[]; staffIds?: string[] };
    return { id: row.id, name: row.name, channel: row.channel, body: row.body, to: audience.key ?? "Guardians", requireConsent: audience.consent !== false, people: audience.people ?? [], staffIds: audience.staffIds ?? [] };
  }

  async deleteDraft(session: SessionPayload, id: string) {
    const row = await prisma.messageCampaign.findFirst({ where: { id, schoolId: session.schoolId, status: MessageCampaignStatus.DRAFT, audience: { path: ["savedDraft"], equals: true } }, select: { id: true } });
    if (!row) throw new NotFoundException("That draft is already gone.");
    const gone = await prisma.messageCampaign.findUnique({ where: { id: row.id }, select: { name: true } });
    await prisma.messageCampaign.delete({ where: { id: row.id } });
    await this.wrote(session, row.id, AuditAction.DELETE, `Message draft deleted · ${gone?.name ?? "untitled"}`, gone?.name ?? "untitled");
    return { id: row.id };
  }

  async compose(session: SessionPayload, payload: unknown, to?: string) {
    const draftFlag = (payload as { draft?: unknown } | null)?.draft;
    if (draftFlag === true || draftFlag === "true") return this.saveDraft(session, payload, to);
    const result = await this.sendNow(session, payload, to);
    // A draft that has now gone out is no longer a draft.
    const drafted = (payload as { draftId?: unknown } | null)?.draftId;
    if (typeof drafted === "string" && drafted) await prisma.messageCampaign.deleteMany({ where: { id: drafted, schoolId: session.schoolId, status: MessageCampaignStatus.DRAFT, audience: { path: ["savedDraft"], equals: true } } });
    return result;
  }

  private async sendNow(session: SessionPayload, payload: unknown, to?: string) {
    const parsed = composeSchema.parse(payload);
    if (parsed.people?.length) return this.composeNamed(session, parsed);
    // The picker lives above the form and travels in the URL, so the audience
    // arrives on the query rather than as a field somebody retypes.
    const audienceKey = parsed.audience ?? to ?? "Guardians";
    const snapshots = await this.audience(session, audienceKey);
    const snapshot = snapshots.find((item) => item.key === audienceKey);
    if (!snapshot) throw new BadRequestException("That audience is not one this school can send to.");
    // Named staff are not an audience of the school's staff list: it is those people, and only them.
    const direct = audienceKey === "Staff" && parsed.staffIds?.length ? parsed.staffIds : null;
    const directPlan = direct ? await this.dispatcher.planStaff(session.schoolId, parsed.channel as Channel, parsed.body, direct) : null;
    // With the consent rule off (an emergency) the families who have not agreed are in the audience again.
    const audienceReach = directPlan ? directPlan.reach : parsed.requireConsent ? snapshot.reach : snapshot.reach + snapshot.noConsent;
    if (audienceReach === 0) {
      throw new BadRequestException(
        parsed.requireConsent && snapshot.noConsent > 0
          ? "No family in that audience has agreed to notifications, so there is nothing to send. Ask them for consent first (Parents & Guardians > Consent), or switch the consent rule off for an emergency."
          : "Nobody in that audience can be reached, so there is nothing to send. Fix the contact details first.",
      );
    }

    if (audienceKey === "One person" || audienceKey === "Selected people") {
      throw new BadRequestException("Choose who this goes to under “Who it goes to”.");
    }
    const toStaff = audienceKey === "Staff";
    // WhatsApp is opt-in, so who it reaches is not who has a phone: it is the families that chose it, for this kind of message. That number —
    // not the size of the audience — is what the approval threshold and the Sent tab have to be told.
    let reach = audienceReach;
    if (parsed.channel === NotificationChannel.WHATSAPP) {
      if (toStaff) throw new BadRequestException("Staff are not written to on WhatsApp. Choose SMS, email or in-app.");
      reach = this.dispatcher.plan("WHATSAPP", parsed.body, await this.dispatcher.families(session.schoolId), parsed.name, { requireConsent: parsed.requireConsent }).reach;
      if (reach === 0) throw new BadRequestException("No family has chosen WhatsApp for this kind of message, so there is nothing to send. Families switch it on under Notifications in their portal.");
    }
    const at = await this.dueAt(session.schoolId, parsed);
    const threshold = await this.threshold(session.schoolId);
    const needsApproval = reach > threshold;

    // Written as a draft first: it is only "sent" once the dispatcher has taken the credits and written a row for each family.
    const campaign = await prisma.messageCampaign.create({
      data: {
        schoolId: session.schoolId,
        name: parsed.name,
        channel: parsed.channel,
        audienceLabel: audienceKey,
        audience: { key: audienceKey, consent: parsed.requireConsent, ...(direct ? { staffIds: direct } : {}) } as Prisma.InputJsonObject,
        body: parsed.body,
        status: needsApproval
          ? MessageCampaignStatus.AWAITING_APPROVAL
          : at
            ? MessageCampaignStatus.SCHEDULED
            : MessageCampaignStatus.DRAFT,
        thresholdAt: Number.isFinite(threshold) ? threshold : null,
        scheduledAt: at,
        recipientCount: reach,
        createdById: session.userId,
      },
    });

    // A message put on a clock, or held for a leader to approve, goes out later or not at all, so nothing else records that it was set up.
    if (campaign.status !== MessageCampaignStatus.DRAFT) {
      await this.wrote(session, campaign.id, AuditAction.CREATE, at ? `Message scheduled · ${campaign.name} · ${at.toISOString()}` : `Message held for approval · ${campaign.name}`, campaign.name);
    }
    let credits = 0;
    let status: MessageCampaignStatus = campaign.status;
    if (campaign.status === MessageCampaignStatus.DRAFT) {
      try {
        credits = await this.release(campaign);
        status = MessageCampaignStatus.SENT;
      } catch (error) {
        await prisma.messageCampaign.delete({ where: { id: campaign.id } });
        throw error;
      }
    }

    return {
      id: campaign.id,
      status,
      reach,
      unreachable: snapshot.unreachable,
      noConsent: parsed.requireConsent ? snapshot.noConsent : 0,
      credits,
      threshold: Number.isFinite(threshold) ? threshold : null,
      needsApproval,
    };
  }

  /**
   * What a send would do, worked out exactly as `compose` will do it and written nowhere: who it reaches, who is left out and why, the
   * credits it takes, what that costs in naira, and the wallet before and after. The page shows this before anything is sent or charged.
   */
  async preview(session: SessionPayload, payload: unknown, to?: string) {
    const parsed = composeSchema.parse(payload);
    if (parsed.people?.length) return this.previewNamed(session, parsed);
    const audienceKey = parsed.audience ?? to ?? "Guardians";
    const snapshots = await this.audience(session, audienceKey);
    const snapshot = snapshots.find((item) => item.key === audienceKey);
    if (!snapshot) throw new BadRequestException("That audience is not one this school can send to.");
    if (audienceKey === "One person" || audienceKey === "Selected people") {
      throw new BadRequestException("Choose who this goes to under “Who it goes to”.");
    }
    if (parsed.channel === NotificationChannel.PUSH) throw new BadRequestException("A send goes by SMS, email, WhatsApp or in-app.");
    const channel = parsed.channel as Channel;
    const toStaff = audienceKey === "Staff";
    const everyone = audienceKey === "Everyone";
    if (toStaff && parsed.channel === NotificationChannel.WHATSAPP) throw new BadRequestException("Staff are not written to on WhatsApp. Choose SMS, email or in-app.");

    let reach = 0;
    let credits = 0;
    let left = 0;
    let noConsent = 0;
    let sample = phoneSample(undefined, parsed.body);
    if (!toStaff) {
      const plan = this.dispatcher.plan(channel, parsed.body, await this.dispatcher.families(session.schoolId), parsed.name, { requireConsent: parsed.requireConsent });
      reach += plan.reach;
      credits += plan.credits;
      left += plan.rows.length - plan.reach;
      noConsent += plan.noConsent;
      sample = phoneSample(plan.rows, parsed.body);
    }
    if (toStaff || everyone) {
      const staff = await this.dispatcher.planStaff(session.schoolId, channel, parsed.body, toStaff && parsed.staffIds?.length ? parsed.staffIds : undefined);
      reach += staff.reach;
      credits += staff.credits;
      left += staff.left;
    }
    if (reach === 0) {
      throw new BadRequestException(
        parsed.requireConsent && noConsent > 0
          ? "No family in that audience has agreed to notifications, so there is nothing to send. Ask them for consent first (Parents & Guardians > Consent), or switch the consent rule off for an emergency."
          : "Nobody in that audience can be reached on this channel, so there is nothing to send. Fix the contact details first, or choose another channel.",
      );
    }

    const whatsapp = parsed.channel === NotificationChannel.WHATSAPP;
    const wallet = await prisma.notificationWallet.findUnique({ where: { schoolId: session.schoolId } });
    const balance = (whatsapp ? wallet?.whatsappBalance : wallet?.smsBalance) ?? 0;
    const pricePer = parsed.channel === NotificationChannel.SMS ? SMS_NAIRA : whatsapp ? WHATSAPP_NAIRA : 0;
    const naira = Math.round(credits * pricePer * 100) / 100;
    const threshold = await this.threshold(session.schoolId);
    const needsApproval = reach > threshold;
    const enough = credits === 0 || balance >= credits;
    const channelName: Record<string, string> = { IN_APP: "In-app (free)", SMS: "SMS", EMAIL: "Email", WHATSAPP: "WhatsApp", PUSH: "Push" };
    const money = (value: number) => `₦${value.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const unit = whatsapp ? "WhatsApp credits" : "SMS credits";

    const facts: Array<[string, string, string]> = [
      ["Channel", channelName[parsed.channel] ?? parsed.channel, parsed.channel === NotificationChannel.IN_APP ? "Free — it reaches the portal and the app" : ""],
      ["Reaches", `${reach} ${reach === 1 ? "person" : "people"}`, left ? `${left} left out — ${noConsent ? `${noConsent} ${noConsent === 1 ? "has" : "have"} not agreed to notifications; ` : ""}${left - noConsent > 0 ? "no contact on this channel, or they chose not to receive it" : ""}`.replace(/; $/, "") : "Everyone in the audience"],
      ...(parsed.requireConsent ? [] : ([["Consent", "Not required for this send", "Only for an emergency — families who never agreed to notifications are written to"]] as Array<[string, string, string]>)),
      ["Credits", credits ? String(credits) : "None", credits ? `One per ${whatsapp ? "message" : "SMS segment"}` : "This channel uses no credits"],
      ["Cost", credits ? money(naira) : "₦0.00", credits ? `At ${money(pricePer)} a credit` : "Nothing is charged"],
      ...(credits ? ([["Balance now", `${balance} ${unit}`, ""], ["Balance after", `${enough ? balance - credits : balance} ${unit}`, enough ? "" : "Not enough — see below"]] as Array<[string, string, string]>) : []),
    ];
    const at = await this.dueAt(session.schoolId, parsed);
    if (at) facts.push(["Goes", watMoment(at), parsed.sendWhen?.startsWith("Inside") ? "The school's contact window is closed now" : "It waits until then, and can be cancelled in Sent"]);
    return {
      facts,
      sample,
      canSend: enough,
      channel: parsed.channel,
      reach,
      credits,
      naira,
      balanceBefore: balance,
      balanceAfter: enough ? balance - credits : balance,
      needsApproval,
      note: !enough
        ? `This needs ${credits} ${unit} and the school has ${balance}. Send it in-app, or ask the office to top up.`
        : needsApproval
          ? `Above ${Number.isFinite(threshold) ? threshold : "the school's"} recipients, so this waits for a decision first. Nothing is sent or charged until it is approved.`
          : at
            ? "Nothing is sent or charged until its time."
            : "Nothing has been sent or charged yet.",
    };
  }

  /** Approve, return or cancel a send that is waiting on a decision. */
  /** `decider` is false for someone who may not approve sends; the approvals queue does its own gating and leaves it true. */
  async decide(session: SessionPayload, id: string, payload: unknown, decider = true) {
    const parsed = decisionSchema.parse(payload);
    const campaign = await prisma.messageCampaign.findFirst({
      where: { id, schoolId: session.schoolId },
    });
    if (!campaign) throw new NotFoundException("That send is not in this school's list.");
    // A send waiting for its time can still be stopped; once claimed for sending it has no time on it, and it is too late.
    if (campaign.status === MessageCampaignStatus.SCHEDULED && parsed.action === "CANCEL") {
      if (!decider && campaign.createdById !== session.userId) throw new ForbiddenException("Only whoever wrote it, or a Principal or Proprietor, can cancel this send.");
      const stopped = await prisma.messageCampaign.updateMany({
        where: { id, status: MessageCampaignStatus.SCHEDULED, scheduledAt: { not: null } },
        data: { status: MessageCampaignStatus.CANCELLED, decisionNote: parsed.note || "Cancelled before its time." },
      });
      if (!stopped.count) throw new BadRequestException("This send is already on its way, so it cannot be cancelled.");
      await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action: AuditAction.UPDATE, entityType: "MessageCampaign", entityId: id, metadata: { name: campaign.name, summary: `Scheduled message cancelled · ${campaign.name}`, ...(parsed.note ? { reason: parsed.note } : {}) } } });
      return { id, status: MessageCampaignStatus.CANCELLED };
    }
    // Whoever wrote it may always take it back while it is still waiting: that is not a decision, so it needs no approver.
    if (!decider && parsed.action === "CANCEL" && campaign.status === MessageCampaignStatus.AWAITING_APPROVAL) {
      if (campaign.createdById !== session.userId) throw new ForbiddenException("Only whoever wrote it can take this send back.");
      await prisma.messageCampaign.update({ where: { id }, data: { status: MessageCampaignStatus.CANCELLED, decisionNote: parsed.note?.trim() || WITHDRAWN_NOTE } });
      await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action: AuditAction.UPDATE, entityType: "MessageCampaign", entityId: id, metadata: { name: campaign.name, summary: `Send withdrawn before a decision · ${campaign.name}`, ...(parsed.note ? { reason: parsed.note } : {}) } } });
      return { id, status: MessageCampaignStatus.CANCELLED };
    }
    if (!decider) throw new ForbiddenException("A send waiting for approval is decided by a Principal or Proprietor.");
    if (campaign.status !== MessageCampaignStatus.AWAITING_APPROVAL) {
      throw new BadRequestException(`This send is already ${campaign.status.toLowerCase().replace("_", " ")}.`);
    }
    // Segregation of duties: approving your own send defeats the threshold.
    if (parsed.action === "APPROVE" && campaign.createdById === session.userId) {
      throw new BadRequestException("You cannot approve a send you composed yourself.");
    }
    if (parsed.action !== "APPROVE" && !parsed.note) {
      throw new BadRequestException("Say why. A send returned without a reason cannot be corrected.");
    }

    if (parsed.action === "APPROVE") {
      // Approving sends it — to the families it was written for (a form master's class, not the whole school), at their own cost.
      // One approved ahead of its time waits for it.
      if (campaign.scheduledAt && campaign.scheduledAt.getTime() > Date.now()) {
        await prisma.messageCampaign.update({ where: { id }, data: { status: MessageCampaignStatus.SCHEDULED, approvedById: session.userId, ...(parsed.note ? { decisionNote: parsed.note } : {}) } });
        return { id, status: MessageCampaignStatus.SCHEDULED };
      }
      await this.release(campaign, session.userId);
      if (parsed.note) await prisma.messageCampaign.update({ where: { id }, data: { decisionNote: parsed.note } });
      const updated = await prisma.messageCampaign.findUniqueOrThrow({ where: { id } });
      return { id: updated.id, status: updated.status };
    }

    const updated = await prisma.messageCampaign.update({
      where: { id },
      data: {
        status:
          parsed.action === "RETURN" ? MessageCampaignStatus.RETURNED : MessageCampaignStatus.CANCELLED,
        approvedById: session.userId,
        decisionNote: parsed.note,
      },
    });
    return { id: updated.id, status: updated.status };
  }

  /**
   * The notification rules, seeding the ones the product defines the first time
   * a school opens this tab. A school that has never touched them still has
   * them — that is what makes the four mandatory ones meaningful.
   */
  async rules(session: SessionPayload) {
    const schoolId = session.schoolId;
    const existing = await prisma.automationRule.findMany({ where: { schoolId }, select: { name: true } });
    const have = new Set(existing.map((row) => row.name));
    const missing = DEFAULT_RULES.filter((rule) => !have.has(rule.name));

    if (missing.length) {
      await prisma.automationRule.createMany({
        data: missing.map((rule) => ({
          schoolId,
          name: rule.name,
          trigger: rule.trigger,
          channel: rule.channel,
          audience: rule.audience,
          template: rule.template,
          // The register sends this one itself, the moment it is submitted: no stored timing changes that.
          timing: rule.trigger === AutomationTrigger.ABSENCE_RECORDED ? "When the register is submitted" : rule.timing,
          isMandatory: rule.isMandatory,
          lockedReason: rule.lockedReason ?? null,
          isActive: true,
        })),
        skipDuplicates: true,
      });
    }

    const rows = await prisma.automationRule.findMany({
      where: { schoolId },
      orderBy: [{ isMandatory: "desc" }, { name: "asc" }],
    });

    return {
      stats: {
        total: rows.length,
        enabled: rows.filter((row) => row.isActive && !row.isMandatory).length,
        mandatory: rows.filter((row) => row.isMandatory).length,
      },
      rules: rows.map((row) => ({
        id: row.id,
        name: row.name,
        channel: row.channel,
        timing: row.timing,
        audience: row.audience,
        isActive: row.isActive,
        isMandatory: row.isMandatory,
        lockedReason: row.lockedReason,
        lastRunAt: row.lastRunAt?.toISOString() ?? null,
        sendCount: row.sendCount,
      })),
    };
  }

  /** Turn a rule on or off. A mandatory rule refuses, and says why. */
  async updateRule(session: SessionPayload, id: string, payload: unknown) {
    const parsed = ruleSchema.parse(payload);
    const rule = await prisma.automationRule.findFirst({ where: { id, schoolId: session.schoolId } });
    if (!rule) throw new NotFoundException("There is no such rule for this school.");
    if (rule.isMandatory && parsed.isActive === false) {
      throw new BadRequestException(
        rule.lockedReason
          ? `This rule cannot be switched off. ${rule.lockedReason}`
          : "This rule cannot be switched off.",
      );
    }

    const updated = await prisma.automationRule.update({
      where: { id },
      data: {
        isActive: parsed.isActive ?? rule.isActive,
        channel: parsed.channel ?? rule.channel,
        timing: parsed.timing ?? rule.timing,
        audience: parsed.audience ?? rule.audience,
      },
    });
    return { id: updated.id, isActive: updated.isActive };
  }

  /** The school's templates, seeded the same way the rules are. */
  async templates(session: SessionPayload) {
    const schoolId = session.schoolId;
    const existing = await prisma.schoolMessageTemplate.count({ where: { schoolId } });
    if (existing === 0) {
      await prisma.schoolMessageTemplate.createMany({
        data: DEFAULT_TEMPLATES.map((template) => ({ schoolId, ...template })),
        skipDuplicates: true,
      });
    }

    // Schools seeded with the old two-brace codes, which no message ever filled, are moved to the three that are.
    const dated = await prisma.schoolMessageTemplate.findMany({ where: { schoolId, body: { contains: "{{" } }, select: { id: true, name: true } });
    for (const row of dated) {
      const current = DEFAULT_TEMPLATES.find((template) => template.name === row.name);
      if (current) await prisma.schoolMessageTemplate.update({ where: { id: row.id }, data: { body: current.body, variables: current.variables, version: { increment: 1 } } });
    }
    const rows = await prisma.schoolMessageTemplate.findMany({
      where: { schoolId },
      orderBy: [{ owner: "asc" }, { name: "asc" }],
    });

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      channel: row.channel,
      owner: row.owner,
      version: row.version,
      variables: row.variables,
      body: row.body,
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    }));
  }
}
