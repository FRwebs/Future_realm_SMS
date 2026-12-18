import type { Prisma } from "@prisma/client";

import { prisma } from "../../../src/lib/db/prisma";
import { sendEmail, smtpIsConfigured } from "../../../src/lib/integrations/mailer";

/**
 * Tells the people accountable for the platform — the Platform Owner and Super Admins — about something that cannot wait for
 * somebody to open the Back Office. Each gets an in-app notice and an email; the email leaves only where a mail server is
 * connected. Returns how many people were told. An alert never breaks the work that raised it.
 */
/** Where each kind of platform notice opens in the Back Office, so every item in the bell has somewhere to go. */
const PLATFORM_LINKS: Record<string, string> = {
  BACKUP_FAILED: "/super-admin/system?tab=backups",
  INFRA_ALERT: "/super-admin/system",
  DPA_MISSING: "/super-admin/security",
  SLOW_PROVISIONING: "/super-admin/schools?tab=provisioning",
  SECURITY_FLAG: "/super-admin/internal-team?tab=security"
};

/** What a platform alert really did, for the audit log: an in-app notice always; an email only where a mail server is connected. */
export function howToldPlatform(): string {
  return smtpIsConfigured() ? "in-app notice and email" : "in-app notice only (email is not connected, so none was emailed)";
}

export async function tellPlatformLeads(title: string, body: string, metadata: Record<string, unknown>): Promise<number> {
  const people = await prisma.user.findMany({ where: { role: { in: ["PLATFORM_OWNER", "SUPER_ADMIN"] }, isActive: true, deletedAt: null }, select: { id: true, email: true, schoolId: true } });
  for (const person of people) {
    await prisma.notificationLog.create({ data: { schoolId: person.schoolId, userId: person.id, channel: "IN_APP", title, body, status: "SENT", metadata: ({ link: PLATFORM_LINKS[String(metadata.kind ?? "")], ...metadata }) as Prisma.InputJsonValue } });
    if (person.email) await sendEmail({ to: person.email, subject: title, text: body }).catch(() => undefined);
  }
  return people.length;
}
