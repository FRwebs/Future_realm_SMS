import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { AuditAction } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { z } from "zod";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { flag } from "../../../../src/lib/domain/flag";
import { currentTerm, notifyStaff } from "../attendance-management/attendance.shared";
import { ConfigStore } from "../staff-access/staff-access.shared";
import { AcademicsService, FrameworkLockedException } from "./academics.service";
import { assertMayDecideOwn } from "../../common/self-approval";

/**
 * Maximums, weights and grade bands are locked once a term holds marks (BRD: a mark means something only against the rules it was entered
 * under). A change is still possible — for the next term: it is asked for with a reason, approved by a leader other than the person asking,
 * and applied when the next term becomes the current one. Nothing about the term already scored moves.
 */

const RESOURCE = "framework-change";
const PAGE = "/school-configuration/curriculum";
const APPROVERS = ["SCHOOL_OWNER", "PROPRIETOR", "PRINCIPAL", "HEAD_TEACHER", "VICE_PRINCIPAL_ACADEMICS"] as const;
const HOURLY = 60 * 60 * 1000;

/** The framework writes that may be asked for ahead — each is replayed, later, exactly as it was asked. */
export type Deferred =
  | "createSectionAssessmentComponent"
  | "replaceSectionAssessmentComponents"
  | "adjustSectionWeights"
  | "updateSectionAssessmentComponent"
  | "retireSectionAssessmentComponent"
  | "addGradeBand"
  | "updateGradeBand"
  | "deleteGradeBand";

export type FrameworkChange = {
  method: Deferred;
  args: unknown[];
  summary: string;
  reason: string;
  status: "PENDING" | "APPROVED" | "DECLINED" | "APPLIED" | "FAILED";
  /** The term that was running when it was asked for. It applies once another term is current. */
  termId: string;
  termName: string;
  requestedById: string;
  requestedRole: string;
  requestedAt: string;
  decidedById?: string;
  decidedRole?: string;
  decidedAt?: string;
  note?: string;
  appliedAt?: string;
  failure?: string;
};

/** Every change asked for, for the Approvals queue to list beside the module's own page. */
export async function frameworkChangeRows(schoolId: string) {
  return new ConfigStore(schoolId, RESOURCE).list<FrameworkChange>();
}

const askSchema = z.object({ forNextTerm: flag().optional(), reason: z.string().trim().optional() });
const decideSchema = z.object({ decision: z.string().min(1), note: z.string().trim().optional() });

@Injectable()
export class FrameworkChangesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FrameworkChangesService.name);
  private timer?: NodeJS.Timeout;

  constructor(private readonly academics: AcademicsService) {}

  // The term change applies them at once; the timer is for a term made current by some other road.
  onModuleInit() {
    this.timer = setInterval(() => void this.applyEverywhere(), HOURLY);
    this.timer.unref?.();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private store(schoolId: string) {
    return new ConfigStore(schoolId, RESOURCE);
  }

  /* What is being asked for, in words an approver can decide on without opening anything else. */
  async describeComponent(session: SessionPayload, id: string, body: unknown) {
    const row = await prisma.sectionAssessmentComponent.findFirst({ where: { id, schoolId: session.schoolId }, select: { name: true, section: true, maxScore: true, weight: true } });
    const where = row ? `${row.name} (${String(row.section).replace(/_/g, " ").toLowerCase()})` : "an assessment component";
    if (!body) return `Retire ${where}`;
    const asked = body as { maxScore?: unknown; weight?: unknown };
    const changes = [asked.maxScore !== undefined && Number(asked.maxScore) !== row?.maxScore ? `maximum ${row?.maxScore} → ${asked.maxScore}` : "", asked.weight !== undefined && Number(asked.weight) !== row?.weight ? `weight ${row?.weight} → ${asked.weight}` : ""].filter(Boolean);
    return `Change ${where}${changes.length ? `: ${changes.join(", ")}` : ""}`;
  }

  async describeBand(session: SessionPayload, bandId: string | null, body: unknown) {
    const row = bandId ? await prisma.gradeBand.findFirst({ where: { id: bandId, schoolId: session.schoolId }, select: { label: true, minScore: true, maxScore: true } }) : null;
    const asked = (body ?? {}) as { label?: unknown; minScore?: unknown; maxScore?: unknown };
    if (!bandId) return `Add grade band ${asked.label ?? ""} ${asked.minScore ?? ""}–${asked.maxScore ?? ""}`.trim();
    if (!body) return `Remove grade band ${row?.label ?? ""} (${row?.minScore}–${row?.maxScore})`;
    return `Change grade band ${row?.label ?? ""}: ${row?.minScore}–${row?.maxScore} → ${asked.minScore ?? row?.minScore}–${asked.maxScore ?? row?.maxScore}`;
  }

  describeSet(what: string, body: unknown) {
    const asked = (body ?? {}) as { section?: unknown; name?: unknown; weights?: Record<string, unknown> };
    const parts = asked.weights ? Object.entries(asked.weights).map(([key, value]) => `${key} ${value}`).join(", ") : typeof asked.name === "string" ? asked.name : "";
    return `${what}${asked.section ? ` · ${String(asked.section).replace(/_/g, " ").toLowerCase()}` : ""}${parts ? ` · ${parts}` : ""}`;
  }

  /** Runs a framework write. Where the term's lock refuses it and the person asked for next term, it is filed for approval instead. */
  async run<T>(session: SessionPayload, method: Deferred, args: unknown[], body: unknown, describe: () => string | Promise<string>, write: () => Promise<T>) {
    const asked = askSchema.safeParse(body ?? {});
    try {
      return await write();
    } catch (error) {
      if (!(error instanceof FrameworkLockedException)) throw error;
      if (!asked.success || !asked.data.forNextTerm) throw error;
      const reason = asked.data.reason ?? "";
      if (reason.length < 8) throw new BadRequestException("Say why the change is needed — the person approving it reads this and nothing else.");
      const term = await currentTerm(session.schoolId);
      if (!term) throw error;
      const change: FrameworkChange = { method, args, summary: await describe(), reason, status: "PENDING", termId: term.id, termName: term.name, requestedById: session.userId, requestedRole: session.role, requestedAt: new Date().toISOString() };
      const code = randomUUID();
      await this.store(session.schoolId).put(code, change.summary, change);
      await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action: AuditAction.CREATE, entityType: "FrameworkChange", entityId: code, metadata: { summary: `Change asked for next term · ${change.summary}`, reason } } });
      const approvers = await prisma.user.findMany({ where: { schoolId: session.schoolId, isActive: true, deletedAt: null, id: { not: session.userId }, role: { in: [...APPROVERS] } }, select: { id: true } });
      if (approvers.length) await notifyStaff(session.schoolId, session.userId, approvers.map((person) => person.id), { title: "A curriculum change is waiting for approval", body: `${change.summary} — from next term. Why: ${reason}`, channels: ["In-app inbox"], link: PAGE });
      return { pending: true, id: code, fields: [["Change", change.summary], ["Takes effect", `From the term after ${term.name}, once approved`], ["This term", "Unchanged"]] };
    }
  }

  async list(session: SessionPayload) {
    await this.applyDue(session.schoolId);
    const term = await currentTerm(session.schoolId);
    const marks = term ? await prisma.scoreEntry.count({ where: { schoolId: session.schoolId, resultSheet: { termId: term.id } } }) : 0;
    const rows = await this.store(session.schoolId).list<FrameworkChange>();
    const ids = [...new Set(rows.flatMap((row) => [row.data.requestedById, row.data.decidedById ?? ""]).filter(Boolean))];
    const people = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, firstName: true, lastName: true } })).map((person) => [person.id, `${person.firstName} ${person.lastName}`]));
    const others = await prisma.user.count({ where: { schoolId: session.schoolId, isActive: true, deletedAt: null, id: { not: session.userId }, role: { in: [...APPROVERS] } } });
    // The curriculum's own history: every change to a maximum, a weight or a band, oldest first so each is a numbered version.
    const trail = await prisma.auditLog.findMany({
      where: { schoolId: session.schoolId, entityType: { in: ["assessment-component", "assessment-component-set", "grade-band"] } },
      orderBy: { createdAt: "asc" }, take: 500, select: { createdAt: true, actorId: true, metadata: true },
    });
    const actors = new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(trail.map((entry) => entry.actorId).filter((id): id is string => Boolean(id)))] } }, select: { id: true, firstName: true, lastName: true } })).map((person) => [person.id, `${person.firstName} ${person.lastName}`]));
    const approvals = new Map(rows.filter((row) => row.data.status === "APPLIED" && row.data.decidedById).map((row) => [row.data.summary, people.get(row.data.decidedById!) ?? ""]));
    const history = trail.map((entry, index) => {
      const meta = (entry.metadata ?? {}) as { summary?: string; reason?: string };
      const summary = meta.summary ?? "Curriculum changed";
      return { version: index + 1, at: entry.createdAt.toISOString(), by: entry.actorId ? actors.get(entry.actorId) ?? "—" : "—", summary, reason: meta.reason ?? "", approvedBy: approvals.get(summary) || null };
    }).reverse();
    return {
      history,
      locked: marks > 0 && term ? { marks, term: term.name } : null,
      items: rows
        .map((row) => ({
          id: row.code!, summary: row.data.summary, reason: row.data.reason, status: row.data.status, term: row.data.termName,
          requestedBy: people.get(row.data.requestedById) ?? "—", requestedAt: row.data.requestedAt, decidedBy: row.data.decidedById ? people.get(row.data.decidedById) ?? "—" : null, note: row.data.note ?? null, failure: row.data.failure ?? null,
          canDecide: row.data.status === "PENDING" && (APPROVERS as readonly string[]).includes(session.role) && (row.data.requestedById !== session.userId || others === 0),
          yours: row.data.status === "PENDING" && row.data.requestedById === session.userId
        }))
        .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))
    };
  }

  async decide(session: SessionPayload, id: string, body: unknown) {
    const input = decideSchema.parse(body);
    const store = this.store(session.schoolId);
    const row = await store.get<FrameworkChange>(id);
    if (!row) throw new NotFoundException("That change is not on this school's record.");
    if (row.data.status !== "PENDING") throw new BadRequestException("That change has already been decided.");
    // Whoever asked may always take their own change back; approving it is somebody else's.
    if (!/^approve/i.test(input.decision) && row.data.requestedById === session.userId) {
      await store.put(id, row.data.summary, { ...row.data, status: "DECLINED", decidedById: session.userId, decidedAt: new Date().toISOString(), note: `Withdrawn${input.note ? ` · ${input.note}` : ""}` });
      await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action: AuditAction.UPDATE, entityType: "FrameworkChange", entityId: id, metadata: { summary: `Curriculum change withdrawn · ${row.data.summary}`, reason: input.note ?? "" } } });
      return { id, status: "DECLINED" };
    }
    if (!(APPROVERS as readonly string[]).includes(session.role)) throw new ForbiddenException("A curriculum change is approved by the Proprietor, the Principal or the Vice Principal (Academics).");
    const own = row.data.requestedById === session.userId
      ? await assertMayDecideOwn(session.schoolId, (await prisma.user.count({ where: { schoolId: session.schoolId, isActive: true, deletedAt: null, id: { not: session.userId }, role: { in: [...APPROVERS] } } })) > 0, "You asked for this change")
      : null;
    const approve = /^approve/i.test(input.decision);
    if (!approve && (input.note ?? "").length < 4) throw new BadRequestException("Say why it is declined — the person who asked is told.");
    const next: FrameworkChange = { ...row.data, status: approve ? "APPROVED" : "DECLINED", decidedById: session.userId, decidedRole: session.role, decidedAt: new Date().toISOString(), note: input.note };
    await store.put(id, next.summary, next);
    await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action: approve ? AuditAction.APPROVE : AuditAction.REJECT, entityType: "FrameworkChange", entityId: id, metadata: { summary: `Curriculum change ${approve ? "approved for next term" : "declined"} · ${next.summary}${own ? ` · ${own}` : ""}`, reason: input.note ?? next.reason } } });
    if (row.data.requestedById !== session.userId) await notifyStaff(session.schoolId, session.userId, [row.data.requestedById], { title: `Curriculum change ${approve ? "approved" : "declined"}`, body: approve ? `${next.summary} takes effect from the term after ${next.termName}.` : `${next.summary} was declined: ${input.note}`, channels: ["In-app inbox"], link: PAGE });
    return { state: approve ? "Approved" : "Declined", fields: [["Change", next.summary], ["Takes effect", approve ? `From the term after ${next.termName}` : "Never — declined"]] };
  }

  /** Applies every approved change whose term has passed. Safe to call as often as liked. */
  async applyDue(schoolId: string) {
    const term = await currentTerm(schoolId);
    if (!term) return 0;
    const store = this.store(schoolId);
    const due = (await store.list<FrameworkChange>()).filter((row) => row.data.status === "APPROVED" && row.data.termId !== term.id).sort((a, b) => a.data.requestedAt.localeCompare(b.data.requestedAt));
    let applied = 0;
    for (const row of due) {
      const approver = { userId: row.data.decidedById!, schoolId, role: row.data.decidedRole } as SessionPayload;
      let next: FrameworkChange;
      try {
        const write = this.academics[row.data.method] as (...args: unknown[]) => Promise<unknown>;
        await write.call(this.academics, approver, ...(await this.aimAt(schoolId, row.data, { id: term.id, academicSessionId: term.academicSessionId })));
        next = { ...row.data, status: "APPLIED", appliedAt: new Date().toISOString() };
        applied += 1;
      } catch (error) {
        const failure = error instanceof Error ? error.message : "It could not be applied.";
        next = { ...row.data, status: "FAILED", failure };
        await notifyStaff(schoolId, approver.userId, [row.data.requestedById], { title: "A curriculum change could not be applied", body: `${row.data.summary}: ${failure}`, channels: ["In-app inbox"], link: PAGE });
      }
      await store.put(row.code!, next.summary, next);
      await prisma.auditLog.create({ data: { schoolId, actorId: approver.userId, action: AuditAction.UPDATE, entityType: "FrameworkChange", entityId: row.code!, metadata: { summary: `Curriculum change ${next.status === "APPLIED" ? `applied from ${term.name}` : "could not be applied"} · ${next.summary}`, reason: next.reason } } });
    }
    return applied;
  }

  /**
   * The change, pointed at the new term. A section's components may be the term's own, so the new term is first given its own copy of
   * the set as it stood, and the change is made to that copy: the term that was scored keeps exactly the rules it was scored under.
   * Grade bands belong to the school's scale, not to a term, and are applied as asked.
   */
  private async aimAt(schoolId: string, change: FrameworkChange, term: { id: string; academicSessionId: string }) {
    if (/GradeBand/.test(change.method)) return change.args;
    const byId = change.method === "updateSectionAssessmentComponent" || change.method === "retireSectionAssessmentComponent";
    const component = byId ? await prisma.sectionAssessmentComponent.findFirst({ where: { id: String(change.args[0]), schoolId } }) : null;
    if (byId && !component) throw new Error("That assessment component is no longer on the school's record.");
    const body = (byId ? change.args[1] : change.args[0]) as Record<string, unknown> | undefined;
    const section = component?.section ?? (body?.section as never);
    const own = await prisma.sectionAssessmentComponent.count({ where: { schoolId, section, termId: term.id, isActive: true } });
    if (!own) {
      const from = component ? component.termId : (body?.termId as string | null | undefined) ?? change.termId;
      let source = await prisma.sectionAssessmentComponent.findMany({ where: { schoolId, section, termId: from, isActive: true }, orderBy: { order: "asc" } });
      if (!source.length) source = await prisma.sectionAssessmentComponent.findMany({ where: { schoolId, section, termId: null, isActive: true }, orderBy: { order: "asc" } });
      if (source.length) {
        await prisma.sectionAssessmentComponent.createMany({
          data: source.map((row) => ({ schoolId, section: row.section, termId: term.id, academicSessionId: term.academicSessionId, name: row.name, code: row.code, type: row.type, weight: row.weight, maxScore: row.maxScore, order: row.order, isActive: true })),
          skipDuplicates: true
        });
      }
    }
    if (!component) return [{ ...body, termId: term.id }];
    const copy = await prisma.sectionAssessmentComponent.findFirst({ where: { schoolId, section, code: component.code, termId: term.id, isActive: true }, select: { id: true } });
    if (!copy) throw new Error(`${component.name} is not in the new term's set.`);
    return byId && change.method === "updateSectionAssessmentComponent" ? [copy.id, { ...body, termId: term.id }] : [copy.id];
  }

  private async applyEverywhere() {
    try {
      const schools = await prisma.configurationItem.findMany({ where: { resource: RESOURCE, deletedAt: null }, distinct: ["schoolId"], select: { schoolId: true } });
      for (const school of schools) if (school.schoolId) await this.applyDue(school.schoolId);
    } catch (error) {
      this.logger.warn(`Framework changes were not applied: ${error instanceof Error ? error.message : error}`);
    }
  }
}
