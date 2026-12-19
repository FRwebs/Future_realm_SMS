import { prisma } from "../../../../src/lib/db/prisma";
import { sendEmail, smtpIsConfigured } from "../../../../src/lib/integrations/mailer";
import { platformPolicy } from "./policy.service";
import { renderTrigger, type TriggerKey } from "./triggers";

/**
 * Tells a school's owner about something the platform did or is about to do: an in-app notice for each owner and an email
 * where a mail server is connected. A notice switched off in Communications → Triggers is not sent; one with an approved
 * template attached is worded from it, else the wording given here is used. The same path serves the lifecycle engine and
 * the Back Office actions (an invoice sent, a school suspended or reopened), so the Triggers page lists what really fires.
 */
/** What a notice really did, in words the audit log can carry: an in-app notice is always shown; an email leaves only where a mail server is connected. */
export function howTold(emailAddressed: boolean): string {
  if (!emailAddressed) return "in-app notice only (no email address on record)";
  return smtpIsConfigured() ? "in-app notice and email" : "in-app notice only (email is not connected, so none was emailed)";
}

export async function tellSchoolOwners(
  school: { id: string; ownerEmail: string | null },
  subjectIn: string,
  bodyIn: string,
  trigger?: { key: TriggerKey; vars: Record<string, string | number> }
) {
  if (trigger && (await platformPolicy.get()).messaging.disabledTriggers.includes(trigger.key)) return;
  const { subject, body } = trigger ? await renderTrigger(trigger.key, trigger.vars, { subject: subjectIn, body: bodyIn }) : { subject: subjectIn, body: bodyIn };
  const owners = await prisma.user.findMany({ where: { schoolId: school.id, isActive: true, deletedAt: null, role: { in: ["SCHOOL_OWNER", "PROPRIETOR", "PRINCIPAL"] } }, select: { id: true } });
  if (owners.length) await prisma.notificationLog.createMany({ data: owners.map((owner) => ({ schoolId: school.id, userId: owner.id, channel: "IN_APP" as const, title: subject, body, status: "QUEUED", sentAt: new Date() })) });
  if (school.ownerEmail) await sendEmail({ to: school.ownerEmail, subject, text: body }).catch(() => undefined);
}
