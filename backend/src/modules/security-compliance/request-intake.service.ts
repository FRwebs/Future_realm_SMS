import { BadRequestException, HttpException, HttpStatus, Injectable, NotFoundException } from "@nestjs/common";
import { AuditAction } from "@prisma/client";
import { z } from "zod";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { sendEmail } from "../../../../src/lib/integrations/mailer";

const OWNER_ROLES = ["SCHOOL_OWNER", "PROPRIETOR", "PRINCIPAL"] as const;
const RESPONSE_WINDOW_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;

const intakeSchema = z.object({
  requesterName: z.string().trim().min(2, "Tell us your name.").max(120),
  requesterEmail: z.string().trim().toLowerCase().email("Give an email address we can reply to."),
  type: z.enum(["ACCESS", "EXPORT", "ERASURE", "RECTIFICATION", "GRIEVANCE"]),
  schoolName: z.string().trim().max(160).optional(),
  details: z.string().trim().min(10, "Say what you are asking for.").max(4000)
});

const hits = new Map<string, number[]>();
/** A public form is open to anyone, so one address or one email can send only a few a day. */
function allow(key: string) {
  const now = Date.now();
  const recent = (hits.get(key) ?? []).filter((at) => now - at < DAY);
  if (recent.length >= 5) return false;
  recent.push(now);
  hits.set(key, recent);
  return true;
}

/**
 * A data request that reaches Future Realm directly (the privacy page, not a school's own inbox): it is written down at once with its
 * 30-day clock, the person is told it was received, and if the school can be identified the school's leadership is told the same day.
 * One that names no school we know stays on the platform queue marked as needing routing, and the Requests tab shows it that way.
 */
@Injectable()
export class RequestIntakeService {
  private async tellSchool(school: { id: string; ownerEmail: string | null }, requestId: string, who: string, type: string, reference: string, due: Date) {
    const owners = await prisma.user.findMany({ where: { schoolId: school.id, isActive: true, deletedAt: null, role: { in: [...OWNER_ROLES] } }, select: { id: true, email: true } });
    const title = "A data request needs your response";
    const body = `${who} sent ${/^[aeiou]/i.test(type) ? "an" : "a"} ${type.toLowerCase()} request about their data (${reference}). The law gives a response within ${RESPONSE_WINDOW_DAYS} days, by ${due.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}. Future Realm has logged it; please reply to the person directly and record the outcome in Data requests.`;
    if (owners.length) await prisma.notificationLog.createMany({ data: owners.map((owner) => ({ schoolId: school.id, userId: owner.id, channel: "IN_APP" as const, title, body, status: "SENT", sentAt: new Date(), metadata: { kind: "DIRECT_DATA_REQUEST", requestId } })) });
    const recipients = new Set([...(school.ownerEmail ? [school.ownerEmail] : []), ...owners.map((owner) => owner.email)]);
    for (const to of recipients) await sendEmail({ to, subject: title, text: body }).catch(() => undefined);
  }

  /** A Super Admin places a direct request that named no school we know: it is attached to the school and the school's leadership is told. */
  async route(session: SessionPayload, requestId: string, payload: unknown) {
    const { schoolId } = z.object({ schoolId: z.string().min(1, "Choose the school.") }).parse(payload);
    const request = await prisma.dataPrivacyRequest.findUnique({ where: { id: requestId } });
    if (!request) throw new NotFoundException("Request not found.");
    if (request.schoolId) throw new BadRequestException("This request is already with a school.");
    const school = await prisma.school.findFirst({ where: { id: schoolId, deletedAt: null }, select: { id: true, name: true, ownerEmail: true, status: true } });
    if (!school) throw new NotFoundException("School not found.");
    if (school.status === "ARCHIVED") throw new BadRequestException(`${school.name} is closed, so it cannot take this request. Choose a school that is open.`);
    await prisma.dataPrivacyRequest.update({ where: { id: requestId }, data: { schoolId: school.id, handledById: session.userId } });
    const reference = `DR-${request.id.slice(-8).toUpperCase()}`;
    await this.tellSchool(school, request.id, request.subject.split(" — ")[0] ?? "A person", request.type, reference, new Date(request.createdAt.getTime() + RESPONSE_WINDOW_DAYS * DAY));
    await prisma.auditLog.create({ data: { schoolId: school.id, actorId: session.userId, action: AuditAction.UPDATE, entityType: "DataPrivacyRequest", entityId: request.id, metadata: { summary: `Direct request ${reference} routed to ${school.name}`, reference } } });
    return { id: request.id, school: school.name };
  }

  async receive(payload: unknown, ip?: string) {
    const parsed = intakeSchema.parse(payload);
    if (!allow(`ip:${ip ?? "unknown"}`) || !allow(`email:${parsed.requesterEmail}`)) {
      throw new HttpException("Too many requests from this address today. Please try again tomorrow, or write to your school.", HttpStatus.TOO_MANY_REQUESTS);
    }

    const school = parsed.schoolName
      ? await prisma.school.findFirst({ where: { deletedAt: null, OR: [{ name: { equals: parsed.schoolName, mode: "insensitive" } }, { slug: { equals: parsed.schoolName, mode: "insensitive" } }] }, select: { id: true, name: true, ownerEmail: true } })
      : null;

    const request = await prisma.dataPrivacyRequest.create({
      data: {
        schoolId: school?.id ?? null,
        type: parsed.type,
        subject: `${parsed.requesterName} — ${parsed.type.toLowerCase()} request`,
        details: `Direct request. From ${parsed.requesterName} <${parsed.requesterEmail}>${parsed.schoolName && !school ? `. School named: ${parsed.schoolName} (not found — needs routing)` : ""}.\n\n${parsed.details}`
      }
    });
    const reference = `DR-${request.id.slice(-8).toUpperCase()}`;
    const due = new Date(request.createdAt.getTime() + RESPONSE_WINDOW_DAYS * DAY);

    await prisma.auditLog.create({
      data: { schoolId: school?.id ?? null, action: AuditAction.CREATE, entityType: "DataPrivacyRequest", entityId: request.id, ipAddress: ip ?? null, metadata: { summary: `Direct ${parsed.type.toLowerCase()} request logged from the public form${school ? ` and routed to ${school.name}` : " — school not identified, needs routing"}`, reference } }
    });

    let routed = false;
    if (school) {
      await this.tellSchool(school, request.id, parsed.requesterName, parsed.type, reference, due);
      routed = true;
    }

    await sendEmail({
      to: parsed.requesterEmail,
      subject: `We received your request (${reference})`,
      text: `Hello ${parsed.requesterName},\n\nWe have received your ${parsed.type.toLowerCase()} request and recorded it as ${reference}. ${routed ? `We have passed it to ${school?.name}, which holds your data and will respond to you` : "We are finding the school that holds your data and will pass it on"}. The law gives a response within ${RESPONSE_WINDOW_DAYS} days, which is by ${due.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}.\n\nIf you did not make this request, you can ignore this email.`
    }).catch(() => undefined);

    return { reference, routed, respondBy: due.toISOString() };
  }
}
