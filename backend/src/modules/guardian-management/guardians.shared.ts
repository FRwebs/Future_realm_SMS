import { TELL_PORTAL_ONLY } from "../../../../src/lib/domain/tell-guardian";
import { Prisma } from "@prisma/client";

import { CARRIERS } from "../../../../src/lib/integrations/carriers";
import { prisma } from "../../../../src/lib/db/prisma";
import { fullName, normalPhone, portalOf, validMobile } from "../student-records/records.shared";

export { fullName, normalPhone, validMobile };

/**
 * What the Guardians tabs all read the same way: who a family is, whether the portal reaches
 * them, whether a message can be delivered, and where their consent stands.
 */

export type GuardianPortal = "Active" | "Invited" | "Not activated";
/** What the school can say before anything is sent: whether a message could reach this family. It is a prediction, never a delivery receipt. */
export type Delivery = "Reachable" | "Failing" | "No number";
export type ConsentCoverage = "Complete" | "Gaps" | "None";

/** A login that has been used is active; one that exists and has never been used is only invited. */
export function guardianPortal(user: { lastLoginAt: Date | null } | null | undefined): GuardianPortal {
  if (!user) return "Not activated";
  return portalOf(user) === "Active" ? "Active" : "Invited";
}

export function deliveryOf(guardian: { phone: string | null; email: string | null }): Delivery {
  if (!guardian.phone?.trim() && !guardian.email?.trim()) return "No number";
  // A number that cannot receive an SMS is failing — the number is the family's login and every text — even if an email is also on file.
  if (guardian.phone?.trim() && !validMobile(guardian.phone)) return "Failing";
  return "Reachable";
}

export const VISIBILITY = ["Results and report cards", "Attendance", "Fee amounts", "Announcements", "Disciplinary and guidance notes"];

export const RELATIONS = ["Mother", "Father", "Grandparent", "Aunt", "Uncle", "Sponsor", "Legal guardian", "Sibling over 18"];

/**
 * What to tell the person who pressed the button: the channels that actually carried the message, and the ones
 * that could not. A screen that repeats the channels that were *asked for* tells a teacher an SMS went when none
 * was queued and no credit was taken — so the answer to "was the guardian texted?" comes from here, not from the
 * tick boxes on the form.
 */
export function reached(told: Told | null): { toldBy: string[]; notToldBy: string[] } {
  if (!told) return { toldBy: [], notToldBy: [] };
  // A channel still waiting on the carrier has not told anybody, so it belongs with what did not reach them.
  const waiting = (told.waiting ?? []).map((channel) => `${channel} is waiting: sending is not switched on yet`);
  const notToldBy = [...waiting, ...(told.sent.length ? [] : told.skipped)];
  return { toldBy: told.sent, notToldBy };
}

/** What `notifyGuardian` answers: what reached them, what is queued behind a carrier, and why nothing could. */
export type Told = { sent: string[]; waiting?: string[]; skipped: string[] };

export const tellChannels = (how?: string) => (how === TELL_PORTAL_ONLY ? ["In-app"] : ["In-app", "SMS"]);

/** What the confirmation says happened to the guardian — read from what was sent, not from what the form offered. */
export function toldDone(tell: boolean, told: Told | null): { done: { title: string; body: string } } {
  if (!tell || !told) return { done: { title: "Decision recorded", body: "Nobody was told. The guardian will see the answer when they next open the request." } };
  const held = told.waiting ?? [];
  // Said whichever way it went, because a teacher who is told an SMS was sent stops thinking about it.
  const queued = held.length ? ` ${held.join(" and ")} ${held.length === 1 ? "is" : "are"} waiting to go out: the school's ${held.length === 1 ? "sending for that channel is" : "sending for those channels is"} not switched on yet, so no message credit has been used.` : "";
  if (!told.sent.length) return { done: { title: "Decision recorded", body: `The guardian could not be reached${told.skipped.length ? `: ${told.skipped.join("; ")}` : ""}.${queued} The answer is on the request.` } };
  const words = told.sent.map((channel) => (/sms/i.test(channel) ? "by SMS" : /app/i.test(channel) ? "in their portal" : channel.toLowerCase()));
  return { done: { title: "Decision recorded", body: `The guardian was told ${words.join(" and ")}.${queued}` } };
}

/**
 * Queue a message on every channel that reaches a family, and say which did.
 *
 * This sender is for one family, about their own child or their own account: an absence alert, a published card, a
 * balance, a decision on something they asked for. It does not read notification consent, and must not start to —
 * consent governs the broadcasts, which go through `FamilyDispatchService.plan`. See `common/duty-to-tell.ts`.
 * Their own channel choices are still honoured: a family who turned SMS off is written to in-app instead.
 */
export async function notifyGuardian(schoolId: string, guardianId: string, title: string, body: string, channels: string[]) {
  const guardian = await prisma.guardian.findFirst({ where: { id: guardianId, schoolId } });
  if (!guardian) return { sent: [] as string[], waiting: [] as string[], skipped: ["No guardian on record"] };
  const sent: string[] = [];
  const waiting: string[] = [];
  const rows: Prisma.NotificationLogCreateManyInput[] = [];
  // Queued is not sent. A channel only reaches the family once a carrier will actually take it; until
  // then the row is written so nothing is lost, and the person who acted is told it is still waiting.
  const takes = (channel: "SMS" | "EMAIL") => carrierTakes(channel);
  if (channels.some((channel) => /In-app/i.test(channel)) && guardian.userId) {
    // The portal reads this log, so writing the row is the delivery.
    rows.push({ schoolId, userId: guardian.userId, channel: "IN_APP", title, body, status: "QUEUED", sentAt: new Date() });
    sent.push("In-app");
  }
  if (channels.some((channel) => /SMS/i.test(channel)) && guardian.canReceiveSms && guardian.phone) {
    rows.push({ schoolId, userId: guardian.userId ?? undefined, channel: "SMS", title, body, status: "QUEUED", metadata: { phone: guardian.phone } as Prisma.InputJsonValue, ...(takes("SMS") ? { sentAt: new Date() } : {}) });
    (takes("SMS") ? sent : waiting).push("SMS");
  }
  if (channels.some((channel) => /Email/i.test(channel)) && guardian.canReceiveEmail && guardian.email) {
    rows.push({ schoolId, userId: guardian.userId ?? undefined, channel: "EMAIL", title, body, status: "QUEUED", metadata: { email: guardian.email } as Prisma.InputJsonValue, ...(takes("EMAIL") ? { sentAt: new Date() } : {}) });
    (takes("EMAIL") ? sent : waiting).push("Email");
  }
  if (rows.length) await prisma.notificationLog.createMany({ data: rows });
  return { sent, waiting, skipped: sent.length || waiting.length ? [] : ["No channel reaches them"] };
}

/**
 * Whether a carrier will actually take a message on this channel right now.
 *
 * Sending is off until the platform switches delivery on *and* the channel has keys. With either
 * missing, a queued message stays queued and no credit is taken — so nothing may tell a teacher,
 * or a family, that it went (ST-042).
 */
export const carrierTakes = (channel: "SMS" | "EMAIL" | "WHATSAPP") =>
  process.env.DELIVERY_ENABLED === "true" && Boolean(CARRIERS[channel]?.configured());
