import { prisma } from "../../../../src/lib/db/prisma";
import type { TriggerKey } from "../../../../src/lib/domain/message-triggers";

type Default = { subject: string; body: string; category: "ONBOARDING" | "SUBSCRIPTION" | "OPERATIONAL" };

/**
 * The platform's own notices, written out as library templates. They say what the code would have said, so
 * putting them in the library changes nothing a school receives — it lets a person see them, edit them
 * (an edit makes a new version) and attach a different one.
 */
export const TRIGGER_DEFAULTS: Record<TriggerKey, Default> = {
  "trial.ending": { category: "SUBSCRIPTION", subject: "Your free trial ends soon", body: "{{school}}'s trial ends on {{endDate}}. Choose a plan in Subscription & Billing to carry on without a break." },
  "trial.ended": { category: "SUBSCRIPTION", subject: "Your free trial has ended", body: "{{school}} is now read-only: everything can be read and exported, but nothing can be changed. Choose a plan before {{lockDate}} to switch editing back on; after that the school is locked and only support can reopen it." },
  "trial.lock_reminder": { category: "SUBSCRIPTION", subject: "Your school will be locked soon", body: "{{school}} is read-only and will be locked in {{days}} days unless a plan is chosen." },
  "trial.locked": { category: "SUBSCRIPTION", subject: "Your school has been locked", body: "{{school}} was locked because the trial ended without a plan. Nothing has been deleted. Contact your account manager or support and they can reopen it once a plan is agreed." },
  "discount.reverify": { category: "SUBSCRIPTION", subject: "Your discount needs verifying again", body: "{{school}}'s {{kind}} discount ends on {{endDate}}. Send your current registration evidence to your account manager before then, or the school returns to the plan it was on before the discount." },
  "discount.ended": { category: "SUBSCRIPTION", subject: "Your discount has ended", body: "{{school}}'s {{kind}} discount was not re-verified and has ended, so the school is back on the plan it was on before. Send your evidence to your account manager to be considered again." },
  "dormant.notice": { category: "OPERATIONAL", subject: "Your school has been inactive", body: "Nobody has signed in to {{school}} for {{days}} days. Its web address ({{address}}) will be released on {{releaseDate}} unless someone signs in before then. Nothing else is deleted." },
  "address.released": { category: "OPERATIONAL", subject: "Your web address has been released", body: "{{address}} was released after {{days}} days of inactivity. Your records are kept; contact support to reopen the school on a new address." },
  "trial.day1": { category: "ONBOARDING", subject: "Download your first report card", body: "{{school}} already has a sample class with scores entered. Open Report Cards and download one to see what parents will receive — it takes a minute." },
  "trial.day3": { category: "ONBOARDING", subject: "Bring your students across", body: "The fastest way to make {{school}} real is to import your students. Our migration guide walks through it — or ask your Account Manager to do it with you." },
  "trial.day7": { category: "ONBOARDING", subject: "Invite your teachers", body: "A school runs on its teachers. Invite them to {{school}} from Staff & Access so attendance and scores start flowing." },
  "trial.day14": { category: "ONBOARDING", subject: "Your first two weeks on Future Realm", body: "{{school}} so far: {{students}} students, {{teachers}} teachers, setup {{setup}}. Keep going — your trial has {{days}} days left." },
  "billing.invoice_issued": { category: "SUBSCRIPTION", subject: "An invoice from FutureRealm SMS", body: "Invoice {{invoiceNo}} of {{amount}} for {{school}} is due on {{dueDate}}. Pay it in Subscription & Billing, or by bank transfer to the account shown there." },
  "billing.due_soon": { category: "SUBSCRIPTION", subject: "An invoice is due soon", body: "Invoice {{invoiceNo}} of {{amount}} for {{school}} falls due on {{dueDate}}. Pay it in Subscription & Billing to keep editing switched on." },
  "billing.overdue": { category: "SUBSCRIPTION", subject: "Your subscription payment is overdue", body: "{{school}} is now read-only: everything can be read and exported, but nothing can be changed until the overdue invoice is paid. Pay in Subscription & Billing and editing switches back on at once." },
  "billing.suspension_coming": { category: "SUBSCRIPTION", subject: "Your school will be suspended soon", body: "{{school}} was reopened for a period, and that period ends on {{endDate}} \u2014 {{days}} days from now. Unless it is extended, everyone at the school will be signed out and unable to sign in. Nothing is deleted. Contact your account manager or support to keep it open." },
  "billing.suspended": { category: "SUBSCRIPTION", subject: "Your school has been suspended", body: "{{school}} has been suspended ({{reason}}). Nothing has been deleted. Contact your account manager or support to have it reopened." },
  "billing.reactivated": { category: "SUBSCRIPTION", subject: "Your school has been reopened", body: "{{school}} is open again and everyone can sign in as before." },
  "trial.pricing": { category: "SUBSCRIPTION", subject: "Your trial: pricing for your size", body: "Your trial has {{days}} days left. For {{students}} students, open Subscription & Billing to see exactly what a plan costs and choose one." }
};

/** Puts any missing notice into the library, already approved. A notice that already has a template attached is left alone. */
export async function ensureTriggerTemplates() {
  const attached = await prisma.messageTemplate.findMany({ where: { retiredAt: null, triggerKey: { not: null } }, select: { triggerKey: true } });
  const have = new Set(attached.map((row) => row.triggerKey));
  for (const [key, text] of Object.entries(TRIGGER_DEFAULTS) as Array<[TriggerKey, Default]>) {
    if (have.has(key)) continue;
    const placeholders = Array.from(new Set(Array.from(text.body.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/gi), (match) => match[1] as string)));
    await prisma.messageTemplate.create({ data: { name: text.subject, channel: "EMAIL", category: text.category, body: text.body, placeholders, approvalStatus: "APPROVED", triggerKey: key, reviewNote: "The platform's own wording — edit to change what schools receive." } });
  }
}
