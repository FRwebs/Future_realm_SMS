import { BadRequestException } from "@nestjs/common";
import { AuditAction } from "@prisma/client";
import { z } from "zod";

import { absenceWords, DEFAULT_ABSENCE, type AbsenceRule } from "../../../src/lib/domain/score-total";
import { prisma } from "../../../src/lib/db/prisma";
import { ConfigStore } from "../modules/staff-access/staff-access.shared";

/**
 * What an absent mark does, by term. A term keeps the rule it was marked under: a change is filed against the term it starts in,
 * and every later term follows it until the school changes it again.
 */
export async function absenceRuleFor(schoolId: string, termId: string): Promise<AbsenceRule> {
  const rows = await prisma.configurationItem.findMany({ where: { schoolId, resource: "absence-rule", deletedAt: null }, select: { code: true, data: true } });
  if (!rows.length) return DEFAULT_ABSENCE;
  const terms = await prisma.term.findMany({ where: { schoolId }, select: { id: true, startDate: true } });
  const start = new Map(terms.map((term) => [term.id, term.startDate.getTime()]));
  const at = start.get(termId);
  if (at === undefined) return DEFAULT_ABSENCE;
  const held = rows
    .filter((row) => (start.get(row.code ?? "") ?? Infinity) <= at)
    .sort((a, b) => start.get(b.code!)! - start.get(a.code!)!)[0];
  const data = held?.data as Partial<AbsenceRule> | undefined;
  return data?.rule ? { rule: data.rule, limit: data.limit ?? 100 } : DEFAULT_ABSENCE;
}

/** What is in force now, and what has been set to start with a later term. */
export async function absenceRuleView(schoolId: string) {
  const term = await prisma.term.findFirst({ where: { schoolId, isCurrent: true }, select: { id: true, name: true, startDate: true } });
  const current = term ? await absenceRuleFor(schoolId, term.id) : DEFAULT_ABSENCE;
  const next = term ? await prisma.term.findFirst({ where: { schoolId, startDate: { gt: term.startDate } }, orderBy: { startDate: "asc" }, select: { id: true, name: true } }) : null;
  const later = next ? await absenceRuleFor(schoolId, next.id) : null;
  return {
    term: term?.name ?? null,
    current: { ...current, words: absenceWords(current) },
    next: next && later && (later.rule !== current.rule || later.limit !== current.limit) ? { term: next.name, ...later, words: absenceWords(later) } : null
  };
}

/**
 * Sets the rule. It starts with this term only while the term holds no marks; once it does, marks already judged one way are not
 * judged again, and the change starts with the next term.
 */
export async function setAbsenceRule(by: { schoolId: string; userId: string }, body: unknown) {
  const input = z
    .object({ rule: z.enum(["prorate", "marks-only", "withhold"]), limit: z.coerce.number().int().min(0).max(100).optional(), reason: z.string().trim().min(3, "Say why the rule is changing.") })
    .parse(body);
  const { schoolId, userId } = by;
  const term = await prisma.term.findFirst({ where: { schoolId, isCurrent: true }, select: { id: true, name: true, startDate: true } });
  if (!term) throw new BadRequestException("No term is current. Set one before choosing what an absence does.");
  const marked = await prisma.scoreEntry.count({ where: { schoolId, resultSheet: { termId: term.id } } });
  const target = marked ? await prisma.term.findFirst({ where: { schoolId, startDate: { gt: term.startDate } }, orderBy: { startDate: "asc" }, select: { id: true, name: true, startDate: true } }) : term;
  if (!target) throw new BadRequestException(`${term.name} already holds marks, so the change starts next term — set that term up first.`);
  const rule: AbsenceRule = { rule: input.rule, limit: input.rule === "prorate" ? input.limit ?? 100 : 100 };
  const before = await absenceRuleFor(schoolId, target.id);
  const store = new ConfigStore(schoolId, "absence-rule");
  // A choice made now holds from its term onwards, so anything filed for a later term is superseded.
  const later = await prisma.term.findMany({ where: { schoolId, startDate: { gt: target.startDate } }, select: { id: true } });
  for (const item of later) await store.remove(item.id);
  await store.put(target.id, target.id, rule);
  await prisma.auditLog.create({ data: { schoolId, actorId: userId, action: AuditAction.UPDATE, entityType: "AssessmentRule", entityId: target.id, metadata: { summary: `Absent handling from ${target.name}: ${absenceWords(rule)}`, reason: input.reason }, oldValue: { "Absent handling": absenceWords(before) }, newValue: { "Absent handling": absenceWords(rule) } } });
  return { appliesFrom: target.name, thisTerm: target.id === term.id, words: absenceWords(rule) };
}
