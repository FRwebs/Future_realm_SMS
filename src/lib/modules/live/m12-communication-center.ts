import { roleLabels } from "@/lib/auth/roles";
import type { Role } from "@/lib/domain/types";
import { apiGet, observe } from "@/lib/api/server";
import { localContracts } from "@/lib/api/local-contracts.zod";
import { deliveryRow, type DeliveryStatus } from "@/lib/modules/live/m12-delivery";
import {
  name as nameCell,
  pill,
  text,
  type DrawerSpec,
  type KpiCard,
  type PanelTone,
  type TabContent,
  type TableRow,
  type TileItem,
  type PickerOption,
} from "@/lib/modules/panels";
import { formatDay } from "@/lib/date-format";

/**
 * M12 Communication Center, read from `/v1/communication-center`.
 *
 * The rule the mockup repeats and this module keeps: the number you approve is
 * the number that gets delivered. Every count here is reach — people who can
 * actually be contacted — never the size of the audience before the ones with
 * no phone number are taken out.
 */

const BASE = "/api/v1/communication-center";

type Audience = {
  key: string;
  matched: number;
  unreachable: number;
  /** Families left out because the guardian has not agreed to notifications. */
  noConsent?: number;
  reach: number;
  credits: number;
  naira: number;
  description: string;
  leftOut?: string[];
};

type Campaign = {
  id: string;
  name: string;
  channel: string;
  audienceLabel: string;
  status: string;
  recipientCount: number;
  deliveredCount: number;
  failedCount: number;
  creditsUsed: number;
  thresholdAt: number | null;
  decisionNote: string | null;
  scheduledAt: string | null;
  sentAt: string | null;
  createdAt: string;
  senderName: string;
  senderRole: string | null;
  approvedBy: string | null;
};

type Failure = {
  id: string;
  recipientName: string;
  destination: string | null;
  campaignName: string;
  reason: string | null;
  at: string;
};

type SavedDraft = { id: string; name: string; channel: string; body: string; to: string; requireConsent: boolean; people: string[]; staffIds: string[] };
type DraftRow = { id: string; name: string; channel: string; to: string; savedAt: string; mine: boolean };

const CHANNEL_WORDS: Record<string, string> = { IN_APP: "In-app · free", SMS: "SMS · ₦3.80 each", EMAIL: "Email", WHATSAPP: "Rich messaging" };

/**
 * Which channels a message can actually leave on.
 *
 * In-app always works — it is this system writing to its own people. The three that leave the
 * building need delivery switched on and a provider with keys behind them, and until then a message
 * sent on one is queued, not delivered. SMS was offered, ticked from the start, and priced at ₦3.80
 * while it was paused, so an owner could send and believe a family had been reached (MO-011).
 */
function pausedChannels(delivery: DeliveryStatus | null): Record<string, string> {
  // Nothing to go on — the status could not be read — is not the same as "paused":
  // say nothing rather than stop an owner sending.
  if (!delivery?.carriers) return {};
  const out: Record<string, string> = {};
  for (const [channel, words] of Object.entries(CHANNEL_WORDS)) {
    if (channel === "IN_APP") continue;
    const carrier = delivery.carriers.find((entry) => entry.channel === channel);
    if (delivery.enabled && carrier?.configured) continue;
    out[words] = !carrier || !carrier.configured ? "paused · no provider" : "paused";
  }
  return out;
}

type CampaignsPayload = {
  drafts?: DraftRow[];
  threshold: number | null;
  wallet: { sms: number; low: boolean } | null;
  stats: {
    campaigns: number;
    creditsUsed: number;
    naira: number;
    awaiting: number;
    failed: number;
    scheduled: number;
  };
  campaigns: Campaign[];
  failures: Failure[];
};

type Rule = {
  id: string;
  name: string;
  channel: string;
  timing: string | null;
  audience: string;
  isActive: boolean;
  isMandatory: boolean;
  lockedReason: string | null;
  lastRunAt: string | null;
  sendCount: number;
};

type RulesPayload = {
  stats: { total: number; enabled: number; mandatory: number };
  rules: Rule[];
};

type Template = {
  id: string;
  name: string;
  channel: string;
  owner: string;
  version: number;
  variables: string[];
  body: string;
  lastUsedAt: string | null;
};

/* The mockup's own glyphs, kept so the tiles read as the same control. */
const ICON = {
  person: "M9.5 11.3a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M3 20v-1.2A4.6 4.6 0 0 1 7.6 14h3.8a4.6 4.6 0 0 1 4.6 4.8V20",
  tick: "M5 12.5l4.5 4.5 9-10",
  envelope: "M4 5.5h16v13H4zM4 6l8 6 8-6",
  staff: "M6.5 20v-1.2A4.6 4.6 0 0 1 11 14h2a4.6 4.6 0 0 1 4.5 4.8V20M12 11.3a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7",
  globe: "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17M3.5 12h17M12 3.5a13 13 0 0 1 0 17a13 13 0 0 1 0-17",
  coins: "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17M9.5 9.6h5M9.5 14.4h5M12 6.8v10.4",
  warn: "M12 8.2v4.6M12 16h.02M12 3.6 21 19.4H3z",
  bell: "M12 3.5A5.5 5.5 0 0 0 6.5 9v3.2L5 15.5h14l-1.5-3.3V9A5.5 5.5 0 0 0 12 3.5z",
  mail: "M2.5 6h19v12h-19zM2.5 6l9.5 7 9.5-7",
  sms: "M4 5.5h16v10.5H9l-5 4z",
  rich: "M4 5.5h16v13H4zM8 10h8M8 14h5",
  gear: "M12 8.8a3.2 3.2 0 1 0 0 6.4 3.2 3.2 0 0 0 0-6.4M12 3.6v2M12 19v2M5.4 7.4l1.7 1M16.9 15.6l1.7 1",
};

const AUDIENCE_ICON: Record<string, string> = {
  "One person": ICON.person,
  "Selected people": ICON.tick,
  Guardians: ICON.envelope,
  Staff: ICON.staff,
  Everyone: ICON.globe,
};

const STATUS_TONE: Record<string, PanelTone> = {
  DRAFT: "neutral",
  AWAITING_APPROVAL: "submitted",
  SCHEDULED: "progress",
  SENT: "positive",
  CANCELLED: "withheld",
  RETURNED: "attention",
};

function statusLabel(status: string): string {
  if (status === "AWAITING_APPROVAL") return "Awaiting";
  return status.charAt(0) + status.slice(1).toLowerCase();
}

function naira(value: number): string {
  return `₦${value.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function whenLabel(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return formatDay(date, { day: "numeric", month: "short" }, "en-NG");
}

/** "11 Dec, 07:00 WAT": a send waiting for its time has to say which time. */
function watLabel(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const local = new Date(date.getTime() + 60 * 60 * 1000).toISOString();
  return `${whenLabel(local)}, ${local.slice(11, 16)} WAT`;
}

function channelLabel(channel: string): string {
  if (channel === "IN_APP") return "In-app";
  if (channel === "SMS") return "SMS";
  if (channel === "EMAIL") return "Email";
  if (channel === "PUSH") return "Rich messaging";
  return channel;
}

/* ───────────────────────── Compose ───────────────────────── */

/** A send to named members of staff alone, rather than to everyone in the audience it belongs to. */
type DirectTo = { staffIds: string[]; who: string };

type Named = { options: PickerOption[]; picked: string[] };

function composeTab(audiences: Audience[], to: string, direct: DirectTo | null = null, named: Named = { options: [], picked: [] }, draft: SavedDraft | null = null, delivery: DeliveryStatus | null = null): TabContent {
  const paused = pausedChannels(delivery);
  /** What the form opens on: never a channel that cannot send, whatever was drafted or defaulted. */
  const opensOn = (wanted: string) => (paused[wanted] ? "In-app · free" : wanted);
  const base = audiences.find((item) => item.key === to) ?? audiences[2] ?? audiences[0];
  // "Message them": the audience is that one person, not the staff list they belong to.
  const chosen: Audience = direct && base.key === "Staff"
    ? { ...base, matched: direct.staffIds.length, unreachable: 0, reach: direct.staffIds.length, credits: 0, naira: 0, description: `${direct.who} alone — nobody else is written to.` }
    : base;
  const staffTo = chosen.key === "Staff";
  const alone = Boolean(direct) && staffTo;
  const oneTo = chosen.key === "One person" || chosen.key === "Selected people";
  // Who is already ticked when the page opens ("Message the guardian" on a child). A list picked by hand has no count of its own, so
  // nothing on the page claims one: who of them receives it, and the cost, are worked out in the check before it goes.
  const already = named.options.filter((entry) => named.picked.includes(entry.value)).map((entry) => entry.label);
  // What the same send would use if the consent rule were switched off: the families who have not agreed are added, at the same
  // credits each as the families already counted (one each where none is yet counted).
  const everyone = chosen.reach + (chosen.noConsent ?? 0);
  const perFamily = chosen.reach > 0 ? chosen.credits / chosen.reach : 1;
  const everyoneCredits = Math.ceil(perFamily * everyone);
  const everyoneNaira = chosen.reach > 0 ? (chosen.naira / chosen.reach) * everyone : everyoneCredits * 3.8;

  const tiles: TileItem[] = audiences.map((item) => ({
    label: item.key,
    sub:
      item.key === chosen.key
        ? item.description
        : `${item.matched}${item.key === "One person" ? " at a time" : " people"}`,
    tone: item.key === chosen.key ? "progress" : "neutral",
    icon: AUDIENCE_ICON[item.key],
    // The picker is a link rather than a callback: the content is written on
    // the server, so the chosen audience travels in the URL and everything
    // below recomputes against it.
    href: `/communication-center/compose?to=${encodeURIComponent(item.key)}`,
  }));

  return {
    title: "Compose",
    desc: "Write it once, see what it costs, send.",
    launchers: [
      { label: "Use a template", href: "/communication-center/automation" },
      { label: "Everything sent so far", href: "/communication-center/sent" },
    ],
    rows: [
      {
        cols: "1fr",
        panels: [
          {
            type: "tiles",
            title: "Who is this going to",
            tag: chosen.key,
            tagTone: "progress",
            per: 5,
            tiles,
          },
        ],
      },
      {
        cols: "1fr",
        panels: [
          {
            type: "note",
            tone: chosen.reach > 500 ? "attention" : "progress",
            icon: ICON.coins,
            title: oneTo ? (already.length ? `${already.slice(0, 3).join(", ")}${already.length > 3 ? ` and ${already.length - 3} more` : ""} chosen` : "Only the people you choose") : `${chosen.reach} ${chosen.reach === 1 ? "person" : "people"} will receive this`,
            body: oneTo ? "Only the people ticked under “Who it goes to” are written to. “Check before it goes” names who receives it, anyone left out and why, and what it costs." : `${chosen.matched} match, ${chosen.unreachable} cannot be reached${chosen.noConsent ? ` and ${chosen.noConsent} have not agreed to notifications` : ""} and are excluded before this count, so ${chosen.reach} will actually receive it.${staffTo && chosen.leftOut?.length ? ` Left out: ${chosen.leftOut.slice(0, 4).join(", ")}${chosen.leftOut.length > 4 ? " and others" : ""}.` : ""}${chosen.noConsent ? ` Switched to "Ignore consent" in the message below, for an emergency, it would reach ${chosen.reach + chosen.noConsent}.` : ""} What it costs depends on the channel you choose below — shown there, and again in "Check before it goes". The number you approve is the number that gets delivered — never an optimistic one.`,
            acts: chosen.unreachable ? [{ label: `See the ${chosen.unreachable} who cannot be reached`, href: staffTo ? "/staff-access/directory" : "/parents-guardians/guardians" }] : [],
          },
        ],
      },
      {
        cols: "1.1fr 1fr",
        panels: [
          oneTo
            ? {
                type: "note",
                tone: "progress",
                title: chosen.key === "One person" ? "One person" : "People you pick",
                body: "Search by name under “Who it goes to” in the message. Only the people you choose are written to, and the check before it goes names them.",
              }
            : {
                type: "form",
                title: "Audience",
                tag: chosen.noConsent ? `${chosen.reach} have agreed · ${chosen.reach + chosen.noConsent} in all` : `${chosen.reach} will receive`,
                tagTone: "positive",
                sub: staffTo
                  ? "Filter the staff list by role, department or account state."
                  : "Filters with a live count — saved as criteria, never as a frozen list.",
                meta: `${chosen.matched} matched · ${chosen.unreachable} cannot be reached${chosen.noConsent ? ` · ${chosen.noConsent} not agreed to notifications` : ""} · ${chosen.reach} will receive`,
                fields: alone
                  ? [{ label: "Recipient", kind: "static", value: direct!.who, hint: "Only this person is written to — not the staff list, and not any family." }]
                  : staffTo
                  ? [
                      { label: "Teaching or not", kind: "select", value: "Everyone", options: ["Everyone", "Teaching staff only", "Non-teaching staff only"] },
                      { label: "Account state", kind: "select", value: "Any", options: ["Any", "Active", "Never activated", "Dormant"] },
                      {
                        label: "Cannot be reached",
                        kind: "static",
                        value: `${chosen.unreachable} excluded before the count`,
                        hint: "An account that is switched off, suspended or still waiting to be activated is never sent to.",
                      },
                    ]
                  : [
                      { label: "Fee status", kind: "select", value: "Any", options: ["Any", "Outstanding", "Part paid", "Paid"] },
                      { label: "Portal state", kind: "select", value: "Any", options: ["Any", "Activated", "Never activated"] },
                      { label: "Delivery health", kind: "select", value: "Reachable", options: ["Reachable", "Failing", "No number on file"] },
                      {
                        label: "Have not agreed to notifications",
                        kind: "static",
                        value: `${chosen.noConsent ?? 0} left out before the count`,
                        hint: "Only an emergency goes to a family that has not agreed. Switch the rule off in the message below for one.",
                      },
                      {
                        label: "Cannot be reached",
                        kind: "static",
                        value: `${chosen.unreachable} excluded before the count`,
                        hint: "Listed by name so you can print for them instead. The number you approve is the number delivered.",
                      },
                    ],
                formNote: staffTo
                  ? "Staff are messaged in-app first — they all have an account, so SMS is rarely needed."
                  : "A saved segment re-runs its criteria every time, so a family who clears their fees drops out on its own.",
                actions: [
                  { label: `Preview the ${chosen.reach} recipients` },
                  { label: "Save this segment", primary: true },
                ],
              },
          {
            type: "form",
            title: "Message",
            tag: "Cost shown before it sends",
            sub: "Merge fields resolve against a real record before you can send.",
            meta: oneTo ? `Sent as ${chosen.key} · the check before it goes says who receives it` : chosen.noConsent ? `Sent as ${chosen.key} · ${chosen.reach} have agreed, ${chosen.reach + chosen.noConsent} if consent is ignored` : `Sent as ${chosen.key} · ${chosen.reach} will receive`,
            per: 1,
            fields: [
              // Named people: chosen by search, shown as chosen, and sent as the whole audience.
              ...(oneTo
                ? [{ label: "Who it goes to", kind: "picker" as const, required: true, options: named.options, checked: named.picked, placeholder: "Search guardians and staff by name", noun: "person", nounPlural: "people", groupAll: "Everyone" }]
                : []),
              { label: "Name this send", kind: "text", value: draft?.name ?? "", placeholder: "Fee reminder · second", required: true, hint: "What it is called in Sent, so it can be found again" },
              {
                label: "Channel",
                kind: "choice",
                // Staff are written to in-app first; the cost line is for the paid channels.
                value: opensOn(draft ? (CHANNEL_WORDS[draft.channel] ?? "SMS · ₦3.80 each") : staffTo ? "In-app · free" : "SMS · ₦3.80 each"),
                options: ["In-app · free", "SMS · ₦3.80 each", "Email", "Rich messaging"],
                // A paused channel stays on the page, so the owner sees it exists and why it will not
                // go, but it cannot be ticked and nothing can be sent on it (MO-011).
                unavailable: Object.keys(paused).length ? paused : undefined,
              },
              // What the channel costs, worked out for the channel chosen above: nothing for in-app, the SMS price for SMS.
              {
                label: "What it costs",
                kind: "static",
                value: staffTo ? "Free — nothing is charged" : oneTo ? "Worked out in the check before it goes" : `${chosen.credits} SMS credit${chosen.credits === 1 ? "" : "s"} · ${naira(chosen.naira)}`,
                by: oneTo ? undefined : {
                  field: "Channel",
                  and: "Only families who consented to notifications",
                  cases: {
                    "In-app · free": { value: "Free — nothing is charged" },
                    "SMS · ₦3.80 each": { value: `${chosen.credits} SMS credit${chosen.credits === 1 ? "" : "s"} · ${naira(chosen.naira)}`, hint: `For the ${chosen.reach} who have agreed to notifications.`, perPart: { field: "Message", credits: chosen.credits, naira: chosen.naira } },
                    // With the consent rule switched off (an emergency) the families who have not agreed are reached too, so the cost is theirs added.
                    "SMS · ₦3.80 each|off": {
                      value: `About ${everyoneCredits} SMS credits · ${naira(everyoneNaira)}`,
                      hint: `For all ${everyone} families. The check before it goes gives the exact figure.`,
                      perPart: { field: "Message", credits: everyoneCredits, naira: everyoneNaira, about: true },
                    },
                    Email: { value: "No SMS credits used", hint: "Only families with an email on file are reached." },
                    "Rich messaging": { value: "No SMS credits used", hint: "The exact cost is shown in the check before it goes." },
                  },
                },
              },
              ...(staffTo || oneTo || alone
                ? []
                : [{
                    label: "Only families who consented to notifications",
                    kind: "toggle" as const,
                    on: true,
                    onLabel: "Consent required",
                    offLabel: "Ignore consent · emergencies only",
                    hint: "Switch off only for an emergency. The check before it goes shows how many that adds.",
                  }]),
              {
                label: "Sender",
                kind: "static",
                value: "This school's own name",
                hint: "Always the school's own name — never Future Realm, never a staff member.",
              },
              {
                label: "Message",
                kind: "area",
                value: draft?.body ?? "",
                placeholder: "Dear {Guardian}, {Child}'s balance is now overdue. Kindly settle at the bursary.",
                hint: "{Guardian}, {Child} and {Class} are filled in with each family's own words.",
              },
              {
                label: "Send",
                kind: "select",
                value: staffTo ? "Immediately" : "Inside the contact window · 07:00–19:00 WAT",
                options: [
                  "Inside the contact window · 07:00–19:00 WAT",
                  "Immediately, ignoring the window",
                  "Schedule a date and time",
                ],
                // The contact window is a rule about texting people; a notice in the app waits for nobody's phone.
                optionsBy: { field: "Channel", options: { "In-app · free": ["Immediately", "Schedule a date and time"], Email: ["Immediately", "Schedule a date and time"] } },
              },
              { label: "Send on", kind: "text", type: "date", value: "", required: true, when: { field: "Send", equals: "Schedule a date and time" } },
              { label: "At", kind: "text", type: "time", value: "08:00", required: true, hint: "West Africa Time", when: { field: "Send", equals: "Schedule a date and time" } },
            ],
            // The cost is shown above and approved here — the send is created
            // against the audience chosen in the picker.
            submit: {
              endpoint: `${BASE}/campaigns?to=${encodeURIComponent(chosen.key)}`,
              method: "POST",
              // The channel the person picked is the channel that is used — it travels with the send, never assumed to be SMS.
              ...(alone || draft ? { body: { ...(alone ? { staffIds: direct!.staffIds } : {}), ...(draft ? { draftId: draft.id } : {}) } } : {}),
              map: { ...(oneTo ? { "Who it goes to": "people" } : {}), "Name this send": "name", Channel: "channel", Message: "body", "Only families who consented to notifications": "requireConsent", Send: "sendWhen", "Send on": "sendOn", At: "sendAt" },
              encode: { Channel: { "In-app · free": "IN_APP", "SMS · ₦3.80 each": "SMS", Email: "EMAIL", "Rich messaging": "WHATSAPP" } },
              // The first press asks what it would reach and cost; only the second sends.
              preview: { endpoint: `${BASE}/campaigns/preview?to=${encodeURIComponent(chosen.key)}`, confirmLabel: "Send it" },
              done: "Done. It is in Sent, which shows whether it has gone or is waiting for its time.",
              clearOnSuccess: ["Name this send", "Message"],
            },
            formNote: "The cost is shown and approved before anything sends — without exception.",
            actions: [
              { label: "Preview on a phone", phonePreview: true },
              { label: draft ? "Save the draft again" : "Save as a draft", submitBody: { draft: true, ...(draft ? { draftId: draft.id } : {}) }, submitDone: "Saved as a draft. Find it in Sent, under Drafts, to finish or hand over." },
              { label: "See the cost and send", primary: true },
            ],
          },
        ],
      },
      {
        cols: "1fr",
        panels: [
          {
            type: "tiles",
            title: "Channels",
            per: 4,
            tiles: [
              { label: "In-app · free", sub: "Pinning and acknowledgement tracking", icon: ICON.bell },
              { label: "Email · free on Elite", sub: "Full formatting, for families with an email on file", icon: ICON.mail },
              {
                label: "SMS · ₦3.80 each",
                sub: "Per 160 characters · the only channel that always arrives",
                icon: ICON.sms,
                tone: "attention",
              },
              { label: "Rich messaging · ₦2.10 each", sub: "Images and attachments, for families with the app", icon: ICON.rich },
            ],
          },
        ],
      },
    ],
  };
}

/* ───────────────────────── Sent ───────────────────────── */

function campaignDrawer(campaign: Campaign, threshold: number | null): DrawerSpec {
  const awaiting = campaign.status === "AWAITING_APPROVAL";

  return {
    kicker: channelLabel(campaign.channel),
    title: campaign.name,
    sub: `${campaign.recipientCount} recipients · ${statusLabel(campaign.status)}`,
    tone: STATUS_TONE[campaign.status] ?? "neutral",
    facts: [
      ["Audience", campaign.audienceLabel],
      ["Channel", channelLabel(campaign.channel)],
      ["Recipients", String(campaign.recipientCount)],
      ["Delivered", String(campaign.deliveredCount)],
      ["Failed", String(campaign.failedCount)],
      ["Credits used", String(campaign.creditsUsed)],
      ["Cost", naira(Math.round(campaign.creditsUsed * 3.8 * 100) / 100)],
      ["Sender", `${campaign.senderName}${campaign.senderRole ? ` · ${roleLabels[campaign.senderRole as Role] ?? ""}` : ""}`],
      ["Raised", whenLabel(campaign.createdAt)],
      ["Scheduled", watLabel(campaign.scheduledAt)],
      ["Sent", whenLabel(campaign.sentAt)],
      ...(campaign.thresholdAt
        ? ([["Threshold", `Above ${campaign.thresholdAt} recipients`]] as [string, string][])
        : []),
      ...(campaign.approvedBy ? ([["Decided by", campaign.approvedBy]] as [string, string][])
        : []),
      ...(campaign.decisionNote ? ([["Reason given", campaign.decisionNote]] as [string, string][]) : []),
    ],
    ...(awaiting
      ? {
          mode: "commit" as const,
          commitLabel: "Approve and send",
          commitNote: threshold
            ? `This send is above the school's ${threshold}-recipient threshold, so it waits for a Principal or Proprietor.`
            : "This send is waiting on a decision.",
          commitDone: "Approved",
          commitDoneBody: `${campaign.name} has gone to ${campaign.recipientCount} recipients.`,
          submit: {
            endpoint: `${BASE}/campaigns/${campaign.id}/decision`,
            method: "PATCH" as const,
            body: { action: "APPROVE" },
            reasonKey: "note",
            reasonLabel: "Anything to note (optional)",
          },
        }
      : campaign.status === "SCHEDULED"
        ? {
            mode: "commit" as const,
            commitLabel: "Cancel the send",
            commitNote: `It has not gone. It goes at ${watLabel(campaign.scheduledAt)} unless it is cancelled.`,
            commitDone: "Cancelled",
            commitDoneBody: `${campaign.name} will not be sent, and nothing is charged.`,
            submit: {
              endpoint: `${BASE}/campaigns/${campaign.id}/decision`,
              method: "PATCH" as const,
              body: { action: "CANCEL" },
              reasonKey: "note",
              reasonLabel: "Why it is not going",
            },
          }
        : { readOnly: true as const, readOnlyNote: "A send is a record of what went out. It is never edited after the fact." }),
  };
}

function deleteDraftDrawer(draft: DraftRow): DrawerSpec {
  return {
    mode: "commit",
    kicker: "Drafts",
    title: `Delete the draft “${draft.name}”`,
    sub: "Only the draft goes. Nothing was ever sent from it.",
    facts: [["Draft", draft.name, channelLabel(draft.channel)], ["Reversible", "No", "Write it again from Compose"]],
    commitLabel: "Delete the draft",
    commitDone: "Draft deleted",
    commitDoneBody: "It is gone from Sent.",
    submit: { endpoint: `${BASE}/campaigns/${draft.id}/draft`, method: "DELETE" },
  };
}

function sentTab(payload: CampaignsPayload): TabContent {
  const { stats, campaigns, failures, threshold, wallet } = payload;
  const awaiting = campaigns.filter((item) => item.status === "AWAITING_APPROVAL");

  const cards: KpiCard[] = [
    { label: "Campaigns this term", value: String(stats.campaigns), },
    {
      label: "Credits used",
      value: stats.creditsUsed.toLocaleString("en-NG"),
    },
    {
      label: "Awaiting approval",
      value: String(stats.awaiting),
      tone: stats.awaiting > 0 ? "submitted" : "positive",
      ...(stats.awaiting > 0 ? { link: "Decide", href: "/approvals-workflow/queue" } : {}),
    },
    {
      label: "Failed deliveries",
      value: String(stats.failed),
      tone: stats.failed > 0 ? "attention" : "positive",
    },
    {
      label: "Credits left",
      value: wallet ? wallet.sms.toLocaleString("en-NG") : "—",
      tone: wallet?.low ? "attention" : "neutral",
    },
  ];

  const rows: TableRow[] = campaigns.map((campaign) => ({
    cells: [
      nameCell(
        campaign.name,
        campaign.status === "AWAITING_APPROVAL"
          ? `Awaiting approval · above the ${campaign.thresholdAt ?? threshold} threshold`
          : campaign.status === "SCHEDULED"
            ? `${campaign.audienceLabel} · goes ${watLabel(campaign.scheduledAt)}`
            : `${campaign.audienceLabel} · ${whenLabel(campaign.sentAt ?? campaign.createdAt)}`,
      ),
      text(channelLabel(campaign.channel)),
      text(String(campaign.recipientCount), { mono: true }),
      text(String(campaign.creditsUsed), { mono: true }),
      pill(statusLabel(campaign.status), STATUS_TONE[campaign.status] ?? "neutral"),
      nameCell(campaign.senderName, campaign.senderRole ? roleLabels[campaign.senderRole as Role] ?? "" : ""),
      {
        kind: "action" as const,
        label: campaign.status === "AWAITING_APPROVAL" ? "Decide" : "Open",
        drawer: campaignDrawer(campaign, threshold),
      },
    ],
    drawer: campaignDrawer(campaign, threshold),
    keywords: `${campaign.audienceLabel} ${campaign.senderName}`,
  }));

  const failureRows: TableRow[] = failures.map((failure) => ({
    cells: [
      nameCell(failure.recipientName, failure.destination ?? "No number on file"),
      text(failure.campaignName),
      text(failure.reason ?? "—"),
      { kind: "action" as const, label: "Fix", href: "/parents-guardians/guardians" },
    ],
    keywords: failure.campaignName,
  }));

  const draftRows: TableRow[] = (payload.drafts ?? []).map((draft) => ({
    cells: [
      nameCell(draft.name, `${channelLabel(draft.channel)} · to ${draft.to.toLowerCase()} · saved ${whenLabel(draft.savedAt)}${draft.mine ? "" : " by a colleague"}`),
      { kind: "action" as const, label: "Open to finish", href: `/communication-center/compose?to=${encodeURIComponent(draft.to)}&draft=${draft.id}` },
      { kind: "action" as const, label: "Delete", drawer: deleteDraftDrawer(draft) },
    ],
    keywords: `${draft.name} ${draft.to}`,
  }));

  return {
    title: "Sent",
    desc: "Everything sent, scheduled and failed.",
    launchers: [{ label: "Compose", href: "/communication-center/compose" }],
    rows: [
      { cols: "1fr", panels: [{ type: "kpi", title: "What has gone out", per: 5, cards }] },
      ...(draftRows.length
        ? [{
            cols: "1fr",
            panels: [{
              type: "table" as const,
              title: "Drafts",
              meta: `${draftRows.length} saved`,
              sub: "Messages put aside to finish or hand to a colleague. Nothing in a draft has been counted, charged or sent.",
              head: ["Draft", "", ""],
              rows: draftRows,
            }],
          }]
        : []),
      ...(awaiting.length
        ? [
            {
              cols: "1fr",
              panels: [
                {
                  type: "note" as const,
                  tone: "submitted" as PanelTone,
                  icon: ICON.warn,
                  title: `${awaiting.length} send${awaiting.length === 1 ? " is" : "s are"} above the school threshold and awaiting your decision`,
                  body: `${awaiting[0].senderName} composed ${awaiting[0].name} to ${awaiting[0].recipientCount} recipients. The school's mass-communication threshold is ${threshold ?? "—"} recipients, so it waits here for a Principal or Proprietor.`,
                  acts: [{ label: "Review and approve", drawer: campaignDrawer(awaiting[0], threshold) }],
                },
              ],
            },
          ]
        : []),
      {
        cols: "1fr",
        panels: [
          {
            type: "table",
            title: "Campaigns",
            sub: campaigns.length
              ? "Sent, scheduled and recurring in one list."
              : "Nothing has been sent from this school yet.",
            meta: "Scope: the whole school",
            search: "Find a campaign by name, sender or audience",
            head: ["Campaign", "Channel", "Recipients", "Credits", "State", "Sender", ""],
            rows,
            per: 8,
            empty: "No campaign matches this filter.",
          },
        ],
      },
      {
        cols: "1.1fr 1fr",
        panels: [
          {
            type: "table",
            title: "Failed deliveries",
            sub: "By family, with the reason and a link to the record that fixes it.",
            meta: failures.length
              ? `${failures.length} failure${failures.length === 1 ? "" : "s"}`
              : "Nothing has failed",
            head: ["Family", "Campaign", "Reason", ""],
            rows: failureRows,
            per: 6,
            empty: "No delivery has failed.",
          },
          {
            type: "list",
            title: "Oversight",
            sub: "The guardrail against training parents to ignore the school.",
            items: [
              {
                label: "Sends this term",
                sub: `${stats.campaigns} campaign${stats.campaigns === 1 ? "" : "s"} · ${stats.creditsUsed.toLocaleString("en-NG")} credit${stats.creditsUsed === 1 ? "" : "s"} · ${naira(stats.naira)}`,
                pill: `${stats.campaigns}`,
              },
              {
                label: "Awaiting a decision",
                sub: threshold
                  ? `Above the ${threshold}-recipient threshold, set in Policies`
                  : "No threshold is set, so nothing is held",
                pill: String(stats.awaiting),
                tone: stats.awaiting > 0 ? "submitted" : "neutral",
              },
              {
                label: "Scheduled, not yet sent",
                sub: "Credits are only spent once a send actually goes",
                pill: String(stats.scheduled),
              },
              {
                label: "Failed deliveries",
                sub: "Each one points at the record that fixes it",
                pill: String(stats.failed),
                tone: stats.failed > 0 ? "attention" : "neutral",
              },
            ],
          },
        ],
      },
    ],
  };
}

/* ───────────────────────── Automation ───────────────────────── */

function ruleDrawer(rule: Rule): DrawerSpec {
  return {
    kicker: rule.channel,
    title: rule.name,
    sub: rule.isMandatory ? "Mandatory · cannot be switched off" : rule.isActive ? "Enabled" : "Disabled",
    tone: rule.isMandatory ? "withheld" : rule.isActive ? "positive" : "neutral",
    facts: [
      ["Channel", rule.channel],
      ["Timing", rule.timing ?? "—"],
      ["Audience", rule.audience],
      ["State", rule.isMandatory ? "Mandatory" : rule.isActive ? "Enabled" : "Disabled"],
      ...(rule.lockedReason ? ([["Why it is locked", rule.lockedReason]] as [string, string][]) : []),
      ["Times fired", String(rule.sendCount)],
      ["Last fired", whenLabel(rule.lastRunAt)],
    ],
    ...(rule.isMandatory
      ? {
          readOnly: true as const,
          readOnlyNote:
            rule.lockedReason ??
            "This rule is mandatory and cannot be switched off by the school.",
        }
      : {
          mode: "commit" as const,
          commitLabel: rule.isActive ? "Switch it off" : "Switch it on",
          commitNote: rule.isActive
            ? "Families stop receiving this message until it is switched back on."
            : "Families begin receiving this message again.",
          commitDone: rule.isActive ? "Rule switched off" : "Rule switched on",
          commitDoneBody: `${rule.name} is now ${rule.isActive ? "off" : "on"}.`,
          submit: {
            endpoint: `${BASE}/rules/${rule.id}`,
            method: "PATCH" as const,
            body: { isActive: !rule.isActive },
          },
        }),
  };
}

function automationTab(payload: RulesPayload, templates: Template[]): TabContent {
  const { stats, rules } = payload;

  const cards: KpiCard[] = [
    { label: "Notification rules", value: String(stats.total), },
    { label: "Enabled", value: String(stats.enabled), tone: "positive", },
    {
      label: "Mandatory and locked",
      value: String(stats.mandatory),
      tone: "withheld",
    },
    {
      label: "Templates",
      value: String(templates.length),
    },
  ];

  const ruleRows: TableRow[] = rules.map((rule) => ({
    cells: [
      nameCell(rule.name, rule.lockedReason ? `Locked · ${rule.lockedReason}` : rule.audience),
      text(rule.channel),
      text(rule.timing ?? "—"),
      text(rule.audience),
      pill(
        rule.isMandatory ? "Mandatory" : rule.isActive ? "Enabled" : "Disabled",
        rule.isMandatory ? "withheld" : rule.isActive ? "positive" : "neutral",
      ),
      {
        kind: "action" as const,
        label: rule.isMandatory ? "Locked" : "Edit",
        drawer: ruleDrawer(rule),
      },
    ],
    drawer: ruleDrawer(rule),
    keywords: `${rule.channel} ${rule.audience}`,
  }));

  const templateRows: TableRow[] = templates.map((template) => ({
    cells: [
      nameCell(
        template.name,
        `${channelLabel(template.channel)} · ${template.variables.length} variable${template.variables.length === 1 ? "" : "s"}`,
      ),
      text(template.owner === "PLATFORM" ? "Future Realm" : template.owner === "SYSTEM" ? "System" : "School"),
      text(String(template.version), { mono: true }),
      text(whenLabel(template.lastUsedAt)),
    ],
    drawer: {
      kicker: channelLabel(template.channel),
      title: template.name,
      sub: `Version ${template.version} · ${template.owner === "SCHOOL" ? "school-owned" : "not editable here"}`,
      readOnly: true,
      readOnlyNote:
        "Versioned, so a sent message always renders as the version that was sent rather than as the template reads today.",
      facts: [
        ["Channel", channelLabel(template.channel)],
        ["Owner", template.owner === "PLATFORM" ? "Future Realm" : template.owner === "SYSTEM" ? "System" : "School"],
        ["Version", String(template.version)],
        ["Merge fields", template.variables.length ? template.variables.join(", ") : "None"],
        ["Last used", whenLabel(template.lastUsedAt)],
        ["Body", template.body],
      ],
    },
    keywords: template.body,
  }));

  return {
    title: "Automation",
    desc: "Messages nobody writes, and the words they use.",
    launchers: [{ label: "Compose", href: "/communication-center/compose" }],
    rows: [
      { cols: "1fr", panels: [{ type: "kpi", title: "What sends itself", per: 4, cards }] },
      {
        cols: "1fr",
        panels: [
          {
            type: "table",
            title: "Notification rules",
            sub: "Each with channel, timing and audience.",
            meta: `${stats.total} rules · ${stats.mandatory} mandatory and locked`,
            search: "Find a rule",
            head: ["Rule", "Channel", "Timing", "Audience", "State", ""],
            rows: ruleRows,
            per: 9,
            empty: "No rule matches this filter.",
          },
        ],
      },
      {
        cols: "1.05fr 1fr",
        panels: [
          {
            type: "table",
            title: "Templates",
            sub: "Versioned, so a sent message always renders as the version sent.",
            meta: `${templates.length} templates · ${templates.filter((t) => t.owner === "SCHOOL").length} school-owned`,
            search: "Find a template",
            head: ["Template", "Owner", "Version", "Last used"],
            rows: templateRows,
            per: 6,
            empty: "No template matches this filter.",
          },
          {
            type: "note",
            tone: "progress",
            icon: ICON.gear,
            title: "Default channel and contact window are one record, shown in two places",
            body: "This is the same record you see in Module 2 · Policies — editing it there edits it here. The mass-communication threshold above is read from that same place.",
            acts: [{ label: "Open in Policies", href: "/school-configuration/policies" }],
          },
        ],
      },
    ],
  };
}

export async function communicationCenterLiveTab(
  tabSlug: string,
  query?: Record<string, string | undefined>,
): Promise<TabContent | undefined> {
  if (tabSlug === "compose") {
    // What can actually leave the building, so a paused channel is not offered as if it would (MO-011).
    const [audiences, delivery] = await Promise.all([
      apiGet(`${BASE}/audience`, observe<Audience[]>(localContracts["src/lib/modules/live/m12-communication-center.ts#cba35da2"])),
      apiGet("/api/v1/delivery/status", observe<DeliveryStatus>(localContracts["src/lib/modules/live/m12-communication-center.ts#0836f464"])).catch(() => null),
    ]);
    // A draft opened from Sent: its words, channel and audience come back as they were left.
    const draft = query?.draft ? await apiGet<SavedDraft>(`${BASE}/campaigns/${encodeURIComponent(query.draft)}/draft`).catch(() => null) : null;
    const who = query?.who?.trim();
    const direct = query?.to === "Staff" && query.staff ? { staffIds: query.staff.split(",").filter(Boolean).slice(0, 50), who: who || "That member of staff" } : null;
    const to = draft?.to ?? query?.to ?? "Guardians";
    const byName = to === "One person" || to === "Selected people";
    const people = byName ? await apiGet<{ people: PickerOption[] }>(`${BASE}/recipients`).catch(() => ({ people: [] })) : { people: [] };
    const picked = draft?.people.length ? draft.people : (query?.guardians ?? "").split(",").filter(Boolean).map((id) => `g:${id}`);
    const chosenDirect = direct ?? (draft?.to === "Staff" && draft.staffIds.length ? { staffIds: draft.staffIds, who: "The people this draft was written for" } : null);
    return composeTab(audiences ?? [], to, chosenDirect, { options: people.people, picked: picked.filter((value) => people.people.some((entry) => entry.value === value)) }, draft, delivery);
  }

  if (tabSlug === "sent") {
    const [payload, delivery] = await Promise.all([
      apiGet(`${BASE}/campaigns`, observe<CampaignsPayload>(localContracts["src/lib/modules/live/m12-communication-center.ts#8f19bed8"])),
      apiGet("/api/v1/delivery/status", observe<DeliveryStatus>(localContracts["src/lib/modules/live/m12-communication-center.ts#0836f464"])),
    ]);
    const tab = sentTab(payload);
    return { ...tab, rows: [deliveryRow(delivery), ...tab.rows] };
  }

  if (tabSlug === "automation") {
    const [rules, templates] = await Promise.all([
      apiGet(`${BASE}/rules`, observe<RulesPayload>(localContracts["src/lib/modules/live/m12-communication-center.ts#f46b06fc"])),
      apiGet(`${BASE}/templates`, observe<Template[]>(localContracts["src/lib/modules/live/m12-communication-center.ts#467bff86"])),
    ]);
    return automationTab(rules, templates ?? []);
  }

  return undefined;
}
