import { BadRequestException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy } from "@nestjs/common";
import { AuditAction, PlatformTicketCategory, PlatformTicketPriority, Prisma } from "@prisma/client";
import { z } from "zod";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { sendNotification } from "../../../../src/lib/integrations/notifications";
import { ticketReachWhere } from "../team-access/team-access.service";
import { addWorkingHours, parseWorkingHours, workingHoursBetween, type WorkingHours } from "./working-time";

const HOUR = 3_600_000;
const DAY = 86_400_000;
const OPEN = ["OPEN", "TRIAGED", "IN_PROGRESS", "AWAITING_SCHOOL_RESPONSE", "ESCALATED"] as const;
const FINISHED = ["RESOLVED", "CLOSED"];

/** The service levels. `alertAfter` is hours after the ticket is opened at which the support leads are told it is at risk. */
export const SERVICE_LEVELS = [
  { key: "CRITICAL", label: "Critical", hours: 1, alertAfter: 0, definition: "Result or data visibility issue, login failure, data loss", escalation: "Immediate alert to the support leads" },
  { key: "HIGH", label: "High", hours: 4, alertAfter: 2, definition: "Core workflow broken — results, fees, attendance — with no workaround", escalation: "Alert at 2 hours if unresolved" },
  { key: "MEDIUM", label: "Standard", hours: 8, alertAfter: 6, definition: "Feature not behaving as expected; a workaround exists", escalation: "Alert at 6 hours" },
  { key: "LOW", label: "Low", hours: 24, alertAfter: 20, definition: "How-to question, minor inconvenience, feature request", escalation: "Alert at 20 hours" }
] as const;

/** Every category a ticket must carry before it can leave New, and what it covers. */
export const CATEGORIES: Array<{ key: PlatformTicketCategory; label: string; covers: string }> = [
  { key: "ACCOUNT_ACCESS", label: "Login and Access", covers: "Cannot log in, forgotten password, wrong permissions" },
  { key: "RESULT_COMPUTATION", label: "Result Computation", covers: "Incorrect grade, missing score, result not publishing" },
  { key: "FEE_MANAGEMENT", label: "Fee Management", covers: "Incorrect balance, payment not reflecting, receipt error" },
  { key: "NOTIFICATION_DELIVERY", label: "Notification Delivery", covers: "Message not sending or not received on any channel" },
  { key: "SYNC_OFFLINE_ISSUE", label: "Sync and Offline", covers: "Data not syncing, offline records missing after reconnection" },
  { key: "BILLING", label: "Billing and Subscription", covers: "Invoice query, payment not confirmed, tier change request" },
  { key: "DATA_CORRECTION_REQUEST", label: "Data Correction", covers: "Name error, wrong student in class, published result error" },
  { key: "DATA_MIGRATION", label: "Data Migration", covers: "Import problem, records rejected, reconciliation dispute" },
  { key: "ONBOARDING_SETUP", label: "Onboarding and Setup", covers: "Setup wizard, configuration, template selection" },
  { key: "FEATURE_REQUEST", label: "Feature Question", covers: "How-to, training request, configuration guidance" },
  { key: "TECHNICAL_BUG", label: "Bug Report", covers: "Behaviour not matching expected behaviour" },
  { key: "DATA_ISSUE", label: "Data Issue", covers: "Records missing or wrong — older tickets filed before Data Correction existed" },
  { key: "OTHER", label: "Other", covers: "Must be reclassified before the ticket can be closed" }
];

const targetHours = (priority: string) => SERVICE_LEVELS.find((level) => level.key === priority)?.hours ?? 8;
const hoursBetween = (from: Date, to: Date) => (to.getTime() - from.getTime()) / HOUR;
/** How long a resolved ticket took: in the school's working hours where its country has them, else plain elapsed hours. */
const spent = (hm: Map<string, WorkingHours | null>, t: { createdAt: Date; resolvedAt: Date | null; schoolId: string }) => {
  const working = hm.get(t.schoolId);
  return working ? workingHoursBetween(t.createdAt, t.resolvedAt as Date, working) : hoursBetween(t.createdAt, t.resolvedAt as Date);
};
const round1 = (value: number) => Math.round(value * 10) / 10;
const avg = (values: number[]) => (values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null);

const idsSchema = z.object({ ticketIds: z.array(z.string()).min(1, "Choose at least one ticket.") });
const assignSchema = idsSchema.extend({ assignedToId: z.string().min(1, "Choose who the tickets go to.") });
const prioritySchema = idsSchema.extend({ priority: z.nativeEnum(PlatformTicketPriority) });
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour time, like 08:00.");
const DAY_SETS: Record<string, { days: number[]; label: string }> = { MON_FRI: { days: [1, 2, 3, 4, 5], label: "Mon–Fri" }, MON_SAT: { days: [1, 2, 3, 4, 5, 6], label: "Mon–Sat" }, SUN_THU: { days: [7, 1, 2, 3, 4], label: "Sun–Thu" } };
const countrySchema = z.object({
  country: z.string().trim().min(2, "Name the country."),
  timeZone: z.string().trim().min(3, "Give the time zone, like Africa/Lagos."),
  workStart: clock,
  workEnd: clock,
  workDays: z.enum(["MON_FRI", "MON_SAT", "SUN_THU"]).default("MON_FRI"),
  holidayDates: z.string().optional().default("")
});

@Injectable()
export class SupportDeskService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger("SupportSla");
  private timer: NodeJS.Timeout | null = null;

  onApplicationBootstrap() {
    if (process.env.SLA_MONITOR === "off") return;
    this.timer = setInterval(() => void this.scanSla().catch((error) => this.log.error(error)), 300_000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async actorId(session: SessionPayload) {
    return (await prisma.user.findFirst({ where: { OR: [{ id: session.userId }, { email: session.email }] }, select: { id: true } }))?.id ?? null;
  }

  private async audit(session: SessionPayload | null, entityType: string, entityId: string, metadata: Prisma.InputJsonValue, schoolId?: string | null) {
    await prisma.auditLog.create({ data: { schoolId: schoolId ?? null, actorId: session ? await this.actorId(session) : null, action: AuditAction.UPDATE, entityType, entityId, metadata } });
  }

  /* ───────────────────────── the clocks ───────────────────────── */

  /** Each school's working hours, taken from its country's record. A school whose country has none set falls back to flat hours. */
  async hoursFor(schoolIds: string[]): Promise<Map<string, WorkingHours | null>> {
    const schools = await prisma.school.findMany({ where: { id: { in: Array.from(new Set(schoolIds)) } }, select: { id: true, country: true } });
    const profiles = await prisma.countryProfile.findMany({ where: { country: { in: Array.from(new Set(schools.map((s) => s.country ?? "Nigeria"))) } } });
    const byCountry = new Map(profiles.map((p) => [p.country, parseWorkingHours(p)]));
    return new Map(schools.map((school) => [school.id, byCountry.get(school.country ?? "Nigeria") ?? null]));
  }

  /** When a ticket of this priority, opened at `from`, falls due — in the school's own working hours where they are configured. */
  async slaDueAt(schoolId: string, priority: string, from = new Date()): Promise<Date> {
    const hours = targetHours(priority);
    const working = (await this.hoursFor([schoolId])).get(schoolId);
    return working ? addWorkingHours(from, hours, working) : new Date(from.getTime() + hours * HOUR);
  }


  /**
   * Tell the support leads about a ticket that has reached its alert point. One alert per ticket per priority — changing a
   * ticket's priority starts its clock again. The clock is flat hours from the ticket being opened, not the school's working hours.
   */
  async scanSla() {
    const tickets = await prisma.supportTicket.findMany({ where: { status: { in: [...OPEN] } }, include: { school: { select: { name: true } }, assignedTo: { select: { id: true, schoolId: true } } } });
    const alerted = await prisma.auditLog.findMany({ where: { entityType: "TicketSlaAlert", entityId: { in: tickets.map((t) => t.id) } }, select: { entityId: true, metadata: true } });
    const done = new Set(alerted.map((row) => `${row.entityId}:${(row.metadata as { priority?: string } | null)?.priority}`));
    // The alert goes to whoever is named Support Lead; until somebody is, to every administrator.
    const named = await prisma.internalProfile.findMany({ where: { responsibilities: { has: "SUPPORT_LEAD" } }, select: { userId: true } });
    const leads = await prisma.user.findMany({ where: named.length ? { id: { in: named.map((n) => n.userId) }, isActive: true } : { role: { in: ["SUPER_ADMIN", "PLATFORM_ADMIN", "PLATFORM_OWNER"] }, isActive: true }, select: { id: true, schoolId: true } });
    const hoursMap = await this.hoursFor(tickets.map((t) => t.schoolId));
    let sent = 0;
    for (const ticket of tickets) {
      const level = SERVICE_LEVELS.find((l) => l.key === ticket.priority);
      if (!level || done.has(`${ticket.id}:${ticket.priority}`)) continue;
      const working = hoursMap.get(ticket.schoolId);
      const alertAt = working ? addWorkingHours(ticket.createdAt, level.alertAfter, working) : new Date(ticket.createdAt.getTime() + level.alertAfter * HOUR);
      if (Date.now() < alertAt.getTime()) continue;
      const breached = Boolean(ticket.slaDueAt && ticket.slaDueAt < new Date());
      const title = breached ? `SLA breached: ${ticket.ticketNo}` : `SLA at risk: ${ticket.ticketNo}`;
      const body = `${ticket.school.name} — ${ticket.subject}. ${level.label} priority, target ${level.hours} hour${level.hours === 1 ? "" : "s"}${ticket.assignedToId ? "" : ", and nobody owns it yet"}.`;
      const recipients = [...leads, ...(ticket.assignedTo ? [{ id: ticket.assignedTo.id, schoolId: ticket.assignedTo.schoolId }] : [])];
      const seen = new Set<string>();
      for (const person of recipients) {
        if (seen.has(person.id)) continue;
        seen.add(person.id);
        await prisma.notificationLog.create({ data: { schoolId: person.schoolId, userId: person.id, channel: "IN_APP", title, body, status: "SENT", metadata: { kind: "TICKET_SLA", ticketId: ticket.id } } });
      }
      await this.audit(null, "TicketSlaAlert", ticket.id, { priority: ticket.priority, breached, notified: seen.size }, ticket.schoolId);
      sent += 1;
    }
    return { checked: tickets.length, alerted: sent };
  }

  /* ───────────────────────── the board ───────────────────────── */

  async board(session: SessionPayload) {
    const reach = await ticketReachWhere(session);
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const weekAgo = new Date(Date.now() - 7 * DAY);
    const twoWeeks = new Date(Date.now() - 14 * DAY);
    const [open, resolvedToday, resolvedWeek, resolvedPrev, csat] = await Promise.all([
      prisma.supportTicket.findMany({ where: { status: { in: [...OPEN] }, AND: [reach] }, select: { priority: true, slaDueAt: true } }),
      prisma.supportTicket.findMany({ where: { resolvedAt: { gte: todayStart }, AND: [reach] }, select: { resolvedAt: true, slaDueAt: true } }),
      prisma.supportTicket.findMany({ where: { resolvedAt: { gte: weekAgo }, AND: [reach] }, select: { createdAt: true, resolvedAt: true, schoolId: true } }),
      prisma.supportTicket.findMany({ where: { resolvedAt: { gte: twoWeeks, lt: weekAgo }, AND: [reach] }, select: { createdAt: true, resolvedAt: true, schoolId: true } }),
      prisma.ticketCsatResponse.aggregate({ where: { submittedAt: { gte: weekAgo }, ticket: reach }, _avg: { score: true }, _count: { _all: true } })
    ]);
    const hm = await this.hoursFor([...resolvedWeek, ...resolvedPrev].map((t) => t.schoolId));
    const hours = (rows: Array<{ createdAt: Date; resolvedAt: Date | null; schoolId: string }>) => avg(rows.filter((r) => r.resolvedAt).map((r) => spent(hm, r)));
    const thisWeek = hours(resolvedWeek);
    const lastWeek = hours(resolvedPrev);
    return {
      open: open.length,
      critical: open.filter((t) => t.priority === "CRITICAL").length,
      breaching: open.filter((t) => t.slaDueAt && t.slaDueAt < now).length,
      resolvedToday: resolvedToday.length,
      resolvedTodayWithinSla: resolvedToday.filter((t) => !t.slaDueAt || (t.resolvedAt as Date) <= t.slaDueAt).length,
      avgResolutionWeek: thisWeek === null ? null : round1(thisWeek),
      avgResolutionLastWeek: lastWeek === null ? null : round1(lastWeek),
      csat: csat._avg.score === null ? null : round1(csat._avg.score),
      csatResponses: csat._count._all
    };
  }

  /* ───────────────────────── service levels, categories, working hours ───────────────────────── */

  async serviceLevels() {
    const term = new Date(Date.now() - 120 * DAY);
    const [open, byCategory, openByCategory, countries] = await Promise.all([
      prisma.supportTicket.groupBy({ by: ["priority"], where: { status: { in: [...OPEN] } }, _count: { _all: true } }),
      prisma.supportTicket.groupBy({ by: ["category"], where: { createdAt: { gte: term } }, _count: { _all: true } }),
      prisma.supportTicket.groupBy({ by: ["category"], where: { status: { in: [...OPEN] } }, _count: { _all: true } }),
      prisma.countryProfile.findMany({ orderBy: [{ isLive: "desc" }, { country: "asc" }] })
    ]);
    const count = (rows: Array<{ category: string; _count: { _all: number } }>, key: string) => rows.find((row) => row.category === key)?._count._all ?? 0;
    const categories = CATEGORIES.map((c) => ({ key: c.key, label: c.label, covers: c.covers, volume: count(byCategory, c.key), open: count(openByCategory, c.key) })).filter((c) => c.key !== "DATA_ISSUE" || c.volume > 0);
    return {
      levels: SERVICE_LEVELS.map((l) => ({ key: l.key, label: l.label, hours: l.hours, definition: l.definition, escalation: l.escalation, open: open.find((row) => row.priority === l.key)?._count._all ?? 0 })),
      categories,
      termVolume: categories.reduce((sum, c) => sum + c.volume, 0),
      newCategoryVolume: categories.filter((c) => ["DATA_MIGRATION", "ONBOARDING_SETUP"].includes(c.key)).reduce((sum, c) => sum + c.volume, 0),
      countries: countries.map((c) => ({ country: c.country, hours: c.supportHours, holidays: c.publicHolidays, live: c.isLive, configured: Boolean(c.workStart && c.workEnd && c.timeZone), timeZone: c.timeZone, workStart: c.workStart, workEnd: c.workEnd, holidayDates: c.holidayDates }))
    };
  }

  async saveCountryHours(session: SessionPayload, body: unknown) {
    const input = countrySchema.parse(body);
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: input.timeZone });
    } catch {
      throw new BadRequestException(`“${input.timeZone}” is not a time zone name. Use one like Africa/Lagos or Europe/London.`);
    }
    if (input.workEnd <= input.workStart) throw new BadRequestException("The desk must close after it opens.");
    const holidays = input.holidayDates.split(/[\s,;]+/).filter(Boolean);
    const bad = holidays.find((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)));
    if (bad) throw new BadRequestException(`“${bad}” is not a date. Write holidays as YYYY-MM-DD, separated by commas.`);
    const set = DAY_SETS[input.workDays];
    const short = input.timeZone.split("/").pop()?.replaceAll("_", " ");
    const data = { timeZone: input.timeZone, workStart: input.workStart, workEnd: input.workEnd, workDays: set.days, holidayDates: Array.from(new Set(holidays)).sort(), supportHours: `${input.workStart}–${input.workEnd} ${short}, ${set.label}`, publicHolidays: new Set(holidays).size };
    const row = await prisma.countryProfile.upsert({ where: { country: input.country }, create: { country: input.country, ...data }, update: data });
    await this.audit(session, "CountryProfile", row.id, { country: row.country, ...data });
    return { country: row.country };
  }

  /* ───────────────────────── analytics ───────────────────────── */

  async analytics(session: SessionPayload) {
    const reach = await ticketReachWhere(session);
    const now = Date.now();
    const weekAgo = new Date(now - 7 * DAY);
    const twoWeeks = new Date(now - 14 * DAY);
    const month = new Date(now - 30 * DAY);
    const [openedWeek, openedPrev, resolvedWeek, resolved30, csat30, recent, agents] = await Promise.all([
      prisma.supportTicket.count({ where: { createdAt: { gte: weekAgo }, AND: [reach] } }),
      prisma.supportTicket.count({ where: { createdAt: { gte: twoWeeks, lt: weekAgo }, AND: [reach] } }),
      prisma.supportTicket.findMany({ where: { resolvedAt: { gte: weekAgo }, AND: [reach] }, select: { createdAt: true, resolvedAt: true, slaDueAt: true, assignedToId: true } }),
      prisma.supportTicket.findMany({ where: { resolvedAt: { gte: month }, AND: [reach] }, select: { createdAt: true, resolvedAt: true, priority: true, slaDueAt: true, schoolId: true } }),
      prisma.ticketCsatResponse.findMany({ where: { submittedAt: { gte: month }, ticket: reach }, select: { score: true, ticket: { select: { assignedToId: true } } } }),
      prisma.supportTicket.findMany({ where: { createdAt: { gte: new Date(now - 60 * DAY) }, AND: [reach] }, select: { id: true, schoolId: true, category: true, createdAt: true, assignedToId: true } }),
      prisma.user.findMany({ where: { OR: [{ role: "SUPPORT_AGENT" }, { assignedSupportTickets: { some: { createdAt: { gte: month } } } }] }, select: { id: true, firstName: true, lastName: true, role: true } })
    ]);
    const within = (rows: Array<{ resolvedAt: Date | null; slaDueAt: Date | null }>) => (rows.length ? Math.round((rows.filter((r) => !r.slaDueAt || (r.resolvedAt as Date) <= r.slaDueAt).length / rows.length) * 100) : null);
    const hm30 = await this.hoursFor(resolved30.map((t) => t.schoolId));
    const critical = resolved30.filter((r) => r.priority === "CRITICAL" && r.resolvedAt);
    const criticalAvg = avg(critical.map((r) => spent(hm30, r)));
    // A repeat is a ticket in the last 30 days whose school already had one in the same category in the 30 days before it.
    const lastMonth = recent.filter((t) => t.createdAt >= month);
    const repeats = lastMonth.filter((t) => recent.some((o) => o.id !== t.id && o.schoolId === t.schoolId && o.category === t.category && o.createdAt < t.createdAt && t.createdAt.getTime() - o.createdAt.getTime() <= 30 * DAY));
    const scores = csat30.map((c) => c.score);
    const perAgent = agents.map((agent) => {
      const handled = recent.filter((t) => t.assignedToId === agent.id && t.createdAt >= weekAgo).length;
      const done = resolvedWeek.filter((t) => t.assignedToId === agent.id);
      const mine = csat30.filter((c) => c.ticket.assignedToId === agent.id).map((c) => c.score);
      const csatAvg = avg(mine);
      const sla = within(done);
      let standing = "No ratings yet";
      let tone = "mute";
      if (csatAvg !== null) {
        if (mine.length >= 3 && csatAvg < 3.5) { standing = "Coaching review"; tone = "bad"; }
        else if (csatAvg >= 4.5 && (sla === null || sla >= 90)) { standing = "Strong"; tone = "good"; }
        else { standing = "On track"; tone = "teal"; }
      }
      return { id: agent.id, name: `${agent.firstName} ${agent.lastName}`, assigned: handled, resolved: done.length, withinSla: sla, csat: csatAvg === null ? null : round1(csatAvg), responses: mine.length, standing, tone };
    }).filter((row) => row.assigned || row.resolved || row.responses);
    return {
      kpis: {
        openedWeek, openedPrev,
        withinSla: within(resolvedWeek), resolvedWeek: resolvedWeek.length,
        criticalMinutes: criticalAvg === null ? null : Math.round(criticalAvg * 60), criticalCount: critical.length,
        repeatRate: lastMonth.length ? round1((repeats.length / lastMonth.length) * 100) : null, sampled: lastMonth.length,
        csat: scores.length ? round1(avg(scores) as number) : null, csatResponses: scores.length
      },
      perAgent,
      byPriority: SERVICE_LEVELS.map((level) => {
        const rows = resolved30.filter((r) => r.priority === level.key && r.resolvedAt);
        const mean = avg(rows.map((r) => spent(hm30, r)));
        return { key: level.key, label: level.label, target: level.hours, hours: mean === null ? null : round1(mean), count: rows.length };
      })
    };
  }

  /* ───────────────────────── tickets in bulk ───────────────────────── */

  async assignMany(session: SessionPayload, body: unknown) {
    const input = assignSchema.parse(body);
    const agent = await prisma.user.findUnique({ where: { id: input.assignedToId }, select: { id: true, firstName: true, lastName: true } });
    if (!agent) throw new NotFoundException("That person does not exist.");
    const tickets = await prisma.supportTicket.findMany({ where: { id: { in: input.ticketIds }, status: { notIn: FINISHED as never }, AND: [await ticketReachWhere(session)] } });
    for (const ticket of tickets) {
      await prisma.supportTicket.update({ where: { id: ticket.id }, data: { assignedToId: agent.id, status: ticket.status === "OPEN" ? "TRIAGED" : ticket.status } });
      await this.audit(session, "SupportTicket", ticket.id, { assignedToId: agent.id, bulk: true }, ticket.schoolId);
    }
    return { assigned: tickets.length, skipped: input.ticketIds.length - tickets.length, to: `${agent.firstName} ${agent.lastName}` };
  }

  /** A new priority starts a new clock, measured from when the ticket was opened. */
  async changePriorityMany(session: SessionPayload, body: unknown) {
    const input = prioritySchema.parse(body);
    const tickets = await prisma.supportTicket.findMany({ where: { id: { in: input.ticketIds }, status: { notIn: FINISHED as never }, AND: [await ticketReachWhere(session)] } });
    for (const ticket of tickets) {
      await prisma.supportTicket.update({ where: { id: ticket.id }, data: { priority: input.priority, slaDueAt: await this.slaDueAt(ticket.schoolId, input.priority, ticket.createdAt) } });
      await this.audit(session, "SupportTicket", ticket.id, { priority: input.priority, was: ticket.priority, bulk: true }, ticket.schoolId);
    }
    return { changed: tickets.length, skipped: input.ticketIds.length - tickets.length };
  }

  /** Closing needs a real category: a ticket left as Other has to be reclassified first. */
  async closeMany(session: SessionPayload, body: unknown) {
    const input = idsSchema.parse(body);
    const tickets = await prisma.supportTicket.findMany({ where: { id: { in: input.ticketIds }, AND: [await ticketReachWhere(session)] } });
    const skipped: Array<{ ticket: string; why: string }> = [];
    let closed = 0;
    for (const ticket of tickets) {
      if (ticket.status === "CLOSED") { skipped.push({ ticket: ticket.ticketNo, why: "Already closed" }); continue; }
      if (ticket.category === "OTHER") { skipped.push({ ticket: ticket.ticketNo, why: "Categorised as Other — reclassify it first" }); continue; }
      await prisma.supportTicket.update({ where: { id: ticket.id }, data: { status: "CLOSED", closedAt: new Date(), resolvedAt: ticket.resolvedAt ?? new Date() } });
      await this.audit(session, "SupportTicket", ticket.id, { status: "CLOSED", bulk: true }, ticket.schoolId);
      closed += 1;
    }
    if (!closed && skipped.length) throw new BadRequestException(skipped.map((s) => `${s.ticket}: ${s.why}`).join("; "));
    return { closed, skipped };
  }

  /* ───────────────────────── data corrections ───────────────────────── */

  /** Operations checks the evidence the school supplied. Only then can a Super Admin be asked to approve. */
  async validateCorrection(session: SessionPayload, recordId: string) {
    const record = await prisma.dataCorrectionRecord.findUnique({ where: { id: recordId }, include: { ticket: true } });
    if (!record) throw new NotFoundException("That correction request does not exist.");
    if (record.status !== "PENDING") throw new BadRequestException("Only a request waiting for validation can be validated.");
    const actor = await this.actorId(session);
    await prisma.dataCorrectionRecord.update({ where: { id: recordId }, data: { validatedById: actor, validatedAt: new Date() } });
    await this.audit(session, "DataCorrectionRecord", recordId, { validated: true, fieldCorrected: record.fieldCorrected }, record.ticket.schoolId);
    return { validated: true };
  }

  /** Tell the school what was corrected: the field, the old value, the new one. */
  async notifySchoolOfCorrection(recordId: string) {
    const record = await prisma.dataCorrectionRecord.findUnique({ where: { id: recordId }, include: { ticket: { include: { school: { select: { id: true, name: true, ownerEmail: true } } } } } });
    if (!record || record.status !== "COMPLETED") return { notified: false };
    const school = record.ticket.school;
    const body = `As requested on ${record.ticket.ticketNo}, we corrected ${record.fieldCorrected}: "${record.oldValue}" is now "${record.newValue}". The change is recorded in your school's audit trail.`;
    const owners = await prisma.user.findMany({ where: { schoolId: school.id, role: { in: ["SCHOOL_OWNER", "PROPRIETOR", "PRINCIPAL"] }, isActive: true }, select: { id: true } });
    if (owners.length) await prisma.notificationLog.createMany({ data: owners.map((owner) => ({ schoolId: school.id, userId: owner.id, channel: "IN_APP" as const, title: "A correction has been made to your records", body, status: "SENT" as const, metadata: { kind: "DATA_CORRECTION", recordId } })) });
    if (school.ownerEmail) await sendNotification({ channel: "EMAIL", recipient: school.ownerEmail, title: "A correction has been made to your records", body }).catch(() => undefined);
    await this.audit(null, "DataCorrectionNotice", recordId, { school: school.name }, school.id);
    return { notified: true };
  }

  /* ───────────────────────── the knowledge tab ───────────────────────── */

  async knowledge() {
    const [responses, articles] = await Promise.all([
      prisma.cannedResponse.findMany({ orderBy: [{ usedCount: "desc" }, { title: "asc" }] }),
      prisma.knowledgeBaseArticle.findMany({ orderBy: { updatedAt: "desc" }, select: { id: true, title: true, category: true, status: true, updatedAt: true, views: true } })
    ]);
    const stale = Date.now() - 60 * DAY;
    return {
      responses: responses.map((r) => ({ id: r.id, title: r.title, category: r.category, used: r.usedCount, updatedAt: r.updatedAt.toISOString(), needsReview: r.updatedAt.getTime() < stale })),
      articles: articles.map((a) => ({ id: a.id, title: a.title, category: a.category, status: a.status, views: a.views, updatedAt: a.updatedAt.toISOString() }))
    };
  }
}

export const supportDesk = new SupportDeskService();
