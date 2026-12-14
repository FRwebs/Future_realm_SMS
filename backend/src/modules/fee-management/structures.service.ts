import { lineAmountProblem, typedAmount } from "../../../../src/lib/domain/typed-amount";
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditAction, FeeComponentType, Prisma } from "@prisma/client";
import { z } from "zod";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { toMoney } from "../../../../src/lib/domain/finance";
import { SMS_NAIRA } from "../communications/family-dispatch.service";
import { ConfigStore } from "../staff-access/staff-access.shared";
import { currentTerm, num } from "./fees.shared";
import { flag } from "../../../../src/lib/domain/flag";
import { RECEIVED_ON, receivedOn } from "../../common/admission-money";
import { settleNewBill } from "../../common/fee-adjustments";

/**
 * Structures: what each group of classes is charged, item by item, and the adjustment rules that
 * sit around it. Creating a structure never bills anybody — publishing does, and publishing says
 * first exactly whom it will bill and for how much.
 */

const KINDS = ["Day", "Boarding supplement", "Concession", "Transport", "One-off"];

const lineSchema = z.object({
  name: z.string().trim().min(1, "Every fee item needs a name."),
  type: z.string().default("Mandatory"),
  freq: z.string().default("Termly"),
  amt: z.union([z.string(), z.number()]).optional()
}).transform((line, context) => {
  const problem = lineAmountProblem(line.name, line.amt);
  if (problem) {
    context.addIssue({ code: "custom", path: ["amt"], message: problem });
    return z.NEVER;
  }
  return { ...line, amt: typedAmount(line.amt)! };
});

const createSchema = z.object({
  name: z.string().trim().min(3, "Name the structure."),
  ref: z.string().trim().optional(),
  kind: z.string().default("Day"),
  classes: z.array(z.string()).default([]),
  items: z.array(lineSchema).default([]),
  from: z.string().optional(),
  draft: flag().default(true)
});

const itemsSchema = z.object({
  items: z.array(lineSchema).min(1, "A structure charges at least one item."),
  takesEffect: z.string().default("The next invoice run"),
  reason: z.string().optional(),
  tell: flag().default(true)
});

const ruleSchema = z.object({
  name: z.string().trim().min(3, "Name the rule."),
  appliesTo: z.string().default("Second child onward"),
  valueIs: z.string().default("A percentage"),
  value: z.coerce.number().positive("Give the value."),
  items: z.array(z.string()).default(["Tuition"]),
  stacks: z.string().default("No · the largest applies"),
  until: z.string().default("I remove it"),
  endDate: z.string().optional(),
  visible: flag().default(true)
}).refine((rule) => !/percentage/i.test(rule.valueIs) || rule.value <= 100, { path: ["value"], message: "A percentage cannot be more than 100: that would take off more than the item costs." });

const LABEL_COMPONENT: Array<[RegExp, FeeComponentType]> = [
  [/tuition/i, "TUITION"],
  [/development/i, "DEVELOPMENT_LEVY"],
  [/exam|waec|neco/i, "EXAM_FEE"],
  [/ict|computer/i, "ICT_FEE"],
  [/pta/i, "PTA_FEE"],
  [/transport|bus/i, "TRANSPORT"],
  [/board|hostel|feeding|laundry/i, "HOSTEL"],
  [/book|stationery/i, "BOOKS"],
  [/uniform|sports/i, "UNIFORM"]
];

export const componentOfLabel = (label: string): FeeComponentType => LABEL_COMPONENT.find(([pattern]) => pattern.test(label))?.[1] ?? "OTHER";

const stateOf = (structure: { listState: string; deletedAt: Date | null }) => (structure.listState === "DRAFT" ? "Draft" : structure.listState === "ARCHIVED" ? "Archived" : "Published");

type StructureRow = Prisma.FeeStructureGetPayload<{ include: { items: true; levels: { include: { classLevel: true } }; classRoom: { include: { classLevel: true } } } }>;

@Injectable()
export class StructuresService {
  async ok<T>(dataPromise: Promise<T>, message?: string) {
    return { ok: true, success: true, ...(message ? { message } : {}), data: await dataPromise };
  }

  private async audit(session: SessionPayload, action: AuditAction, entityType: string, entityId: string, metadata?: Prisma.InputJsonValue) {
    await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action, entityType, entityId, metadata } });
  }

  private rules(schoolId: string) {
    return new ConfigStore(schoolId, "fee-adjustment-rules");
  }

  private classesOf(structure: StructureRow): string[] {
    if (structure.allClasses) return ["All classes"];
    if (structure.levels.length) return structure.levels.map((level) => level.classLevel.name);
    if (structure.classRoom) return [structure.classRoom.classLevel?.name ?? structure.classRoom.name];
    return [];
  }

  /** Mandatory, termly items: what a family on this structure is actually asked for each term. */
  private termly(structure: StructureRow): number {
    return structure.items.filter((item) => item.isActive && item.itemType === "Mandatory" && item.frequency === "Termly").reduce((sum, item) => sum + num(item.amount), 0);
  }

  /** What each structure has actually billed this term, whatever the items' frequency: the figure its invoices add up to. */
  private async billedTotals(schoolId: string): Promise<Map<string, number>> {
    const term = await currentTerm(schoolId);
    const rows = await prisma.invoice.groupBy({ by: ["feeStructureId"], where: { schoolId, status: { not: "VOID" }, feeStructureId: { not: null }, ...(term ? { OR: [{ termId: term.id }, { termId: null }] } : {}) }, _sum: { total: true } });
    return new Map(rows.map((row) => [row.feeStructureId as string, num(row._sum.total)]));
  }

  private async billedStudents(schoolId: string): Promise<Map<string, number>> {
    const rows = await prisma.invoice.groupBy({ by: ["feeStructureId"], where: { schoolId, status: { not: "VOID" }, feeStructureId: { not: null } }, _count: { studentId: true } });
    return new Map(rows.map((row) => [row.feeStructureId as string, row._count.studentId]));
  }

  /**
   * Who a structure would bill: the active students in the classes it is mapped to. A structure that has not been published has billed
   * nobody yet, but it still has a number of students it will bill — shown before publishing, so the expected total is checked against the roll.
   */
  private async eligibleCount(schoolId: string, structure: StructureRow): Promise<number> {
    if (structure.kind === "Concession") return 0;
    const levelIds = structure.levels.map((level) => level.classLevelId);
    if (!structure.allClasses && !levelIds.length && !structure.classId) return 0;
    return prisma.student.count({
      where: {
        schoolId, status: "ACTIVE",
        ...(structure.allClasses ? {} : structure.classId ? { currentClassId: structure.classId } : { currentClass: { classLevelId: { in: levelIds } } }),
        ...(structure.kind === "Boarding supplement" ? { hostelAllocation: { some: { endDate: null } } } : {})
      }
    });
  }

  private mapStructure(structure: StructureRow, students: number, billed?: number) {
    const termly = this.termly(structure);
    // A publication bills every mandatory item, so that is what a structure not yet billed can be expected to bring.
    const each = structure.items.filter((item) => item.isActive && item.itemType === "Mandatory").reduce((sum, item) => sum + num(item.amount), 0);
    return {
      id: structure.id,
      ref: structure.ref ?? `FS-${structure.id.slice(-5).toUpperCase()}`,
      name: structure.name,
      kind: structure.kind,
      state: stateOf(structure),
      classes: this.classesOf(structure),
      mapped: structure.allClasses || structure.levels.length > 0 || Boolean(structure.classRoom),
      items: structure.items.filter((item) => item.isActive).length,
      students,
      termly,
      expected: billed ?? (students ? each * students : 0),
      term: structure.termId,
      session: structure.academicSessionId
    };
  }

  /* ───────────────────────── the list ───────────────────────── */

  async overview(session: SessionPayload) {
    const schoolId = session.schoolId;
    const [structures, billed, rules, levels, families, discount] = await Promise.all([
      prisma.feeStructure.findMany({ where: { schoolId, deletedAt: null }, include: { items: true, levels: { include: { classLevel: true } }, classRoom: { include: { classLevel: true } } }, orderBy: [{ listState: "asc" }, { name: "asc" }] }),
      this.billedStudents(schoolId),
      this.rules(schoolId).list<z.infer<typeof ruleSchema>>(),
      prisma.classLevel.findMany({ where: { schoolId, isActive: true }, orderBy: { order: "asc" }, select: { id: true, name: true } }),
      this.siblingFamilies(schoolId),
      prisma.invoice.aggregate({ where: { schoolId, status: { not: "VOID" } }, _sum: { discount: true } })
    ]);
    const counts = await Promise.all(structures.map(async (structure) => (stateOf(structure) === "Draft" ? this.eligibleCount(schoolId, structure) : billed.get(structure.id) ?? 0)));
    const totals = await this.billedTotals(schoolId);
    const rows = structures.map((structure, at) => this.mapStructure(structure, counts[at] ?? 0, totals.get(structure.id)));
    const live = rows.filter((row) => row.state === "Published");
    const expected = live.reduce((sum, row) => sum + row.expected, 0);
    const mappedLevels = new Set(
      structures
        .filter((structure) => structure.kind === "Day" && stateOf(structure) === "Published")
        .flatMap((structure) => [...structure.levels.map((level) => level.classLevelId), ...(structure.classRoom?.classLevelId ? [structure.classRoom.classLevelId] : [])])
    );
    const term = await currentTerm(schoolId);
    return {
      term: term ? { id: term.id, label: `${term.name} ${term.academicSession?.name ?? ""}`.trim() } : null,
      structures: rows,
      totals: {
        count: rows.length,
        published: live.length,
        draft: rows.length - live.length,
        expected,
        classesMapped: mappedLevels.size,
        classes: levels.length,
        placements: live.reduce((sum, row) => sum + row.students, 0),
        boarders: rows.filter((row) => row.kind === "Boarding supplement").reduce((sum, row) => sum + row.students, 0),
        rules: rules.length,
        discount: num(discount._sum.discount)
      },
      rules: rules.map((rule) => ({ code: rule.code ?? rule.id, ...rule.data, families: /Second child/.test(rule.data.appliesTo) ? families.second : /Every family/.test(rule.data.appliesTo) ? families.all : null })),
      levels: await this.levelRolls(schoolId, levels),
      // What a discount can be taken off: this school's own items, not a standard list.
      items: (await prisma.feeStructureItem.findMany({ where: { feeStructure: { schoolId } }, distinct: ["label"], orderBy: { label: "asc" }, select: { label: true } })).map((item) => item.label),
      unmappedStructures: rows.filter((row) => !row.mapped && row.state === "Published").length
    };
  }

  /** Each class level with how many children it holds and which households they belong to, so a publication can be counted before it is made. */
  private async levelRolls(schoolId: string, levels: Array<{ id: string; name: string }>) {
    const students = await prisma.student.findMany({ where: { schoolId, status: "ACTIVE", currentClassId: { not: null } }, select: { id: true, currentClass: { select: { classLevelId: true } }, guardians: { select: { guardianId: true, isPrimary: true } } } });
    const household = new Map<string, number>();
    const rolls = new Map<string, { students: number; families: Set<number> }>();
    for (const student of students) {
      const key = student.guardians.find((link) => link.isPrimary)?.guardianId ?? student.guardians[0]?.guardianId ?? student.id;
      if (!household.has(key)) household.set(key, household.size + 1);
      const roll = rolls.get(student.currentClass?.classLevelId ?? "") ?? { students: 0, families: new Set<number>() };
      roll.students += 1;
      roll.families.add(household.get(key)!);
      rolls.set(student.currentClass?.classLevelId ?? "", roll);
    }
    return levels.map((level) => ({ ...level, students: rolls.get(level.id)?.students ?? 0, families: [...(rolls.get(level.id)?.families ?? [])] }));
  }

  /** Families as a publication reads them: one for each primary guardian. `second` is the families a second-child rule can change. */
  private async siblingFamilies(schoolId: string) {
    const students = await prisma.student.findMany({ where: { schoolId, status: "ACTIVE" }, select: { id: true, guardians: { select: { guardianId: true, isPrimary: true } } } });
    const size = new Map<string, number>();
    for (const student of students) {
      const key = student.guardians.find((link) => link.isPrimary)?.guardianId ?? student.guardians[0]?.guardianId ?? student.id;
      size.set(key, (size.get(key) ?? 0) + 1);
    }
    return { all: size.size, second: Array.from(size.values()).filter((children) => children > 1).length };
  }

  /* ───────────────────────── one structure ───────────────────────── */

  private async structureOrThrow(schoolId: string, id: string): Promise<StructureRow> {
    const structure = await prisma.feeStructure.findFirst({ where: { id, schoolId, deletedAt: null }, include: { items: true, levels: { include: { classLevel: true } }, classRoom: { include: { classLevel: true } } } });
    if (!structure) throw new NotFoundException("That fee structure does not exist.");
    return structure;
  }

  async detail(session: SessionPayload, id: string) {
    const schoolId = session.schoolId;
    const structure = await this.structureOrThrow(schoolId, id);
    const billed = await this.billedStudents(schoolId);
    const draft = stateOf(structure) === "Draft";
    const students = draft ? await this.eligibleCount(schoolId, structure) : billed.get(structure.id) ?? 0;
    const invoices = await prisma.invoice.findMany({
      where: { schoolId, feeStructureId: id, status: { not: "VOID" } },
      include: { items: true, ...RECEIVED_ON, student: { select: { currentClass: { select: { classLevelId: true, classLevel: { select: { name: true } } } } } } }
    });
    const itemRows = structure.items
      .filter((item) => item.isActive)
      .map((item) => {
        const takers = item.itemType === "Mandatory" ? students : invoices.filter((invoice) => invoice.items.some((line) => line.description === item.label)).length;
        let collected = 0;
        // Money lands on an invoice's lines in the order they are listed, until it runs out — the rule a receipt shows, so the two agree.
        for (const invoice of invoices) {
          let left = receivedOn(invoice);
          for (const line of invoice.items) {
            const taken = Math.min(left, num(line.amount) * line.quantity);
            left -= taken;
            if (line.description === item.label) collected += taken;
          }
        }
        const expected = num(item.amount) * takers;
        return { id: item.id, name: item.label, type: item.itemType, freq: item.frequency, amount: num(item.amount), takers, expected, collected: Math.round(collected), pct: expected ? Math.round((collected / expected) * 100) : null };
      });
    // A structure mapped the old way — to one class room — still charges that class's level.
    const mappedLevels = structure.levels.length
      ? structure.levels.map((level) => ({ classLevelId: level.classLevelId, classLevel: level.classLevel }))
      : structure.classRoom?.classLevel
        ? [{ classLevelId: structure.classRoom.classLevel.id, classLevel: structure.classRoom.classLevel }]
        : [];
    const perLevel = await Promise.all(mappedLevels.map(async (level) => {
      // Before publishing nobody is billed, so the count is the children now in that class who would be.
      if (draft) return { id: level.classLevelId, name: level.classLevel.name, students: await prisma.student.count({ where: { schoolId, status: "ACTIVE", currentClass: { classLevelId: level.classLevelId }, ...(structure.kind === "Boarding supplement" ? { hostelAllocation: { some: { endDate: null } } } : {}) } }), billed: 0, pct: null as number | null };
      // With one class mapped, every invoice on the structure belongs to it — even where a student has since moved.
      const rows = mappedLevels.length === 1 ? invoices : invoices.filter((invoice) => invoice.student.currentClass?.classLevelId === level.classLevelId);
      const billedTotal = rows.reduce((sum, invoice) => sum + num(invoice.total), 0);
      const paid = rows.reduce((sum, invoice) => sum + invoice.payments.reduce((inner, payment) => inner + num(payment.amount), 0), 0);
      return { id: level.classLevelId, name: level.classLevel.name, students: rows.length, billed: billedTotal, pct: billedTotal ? Math.round((paid / billedTotal) * 100) : null };
    }));
    const rules = await this.rules(schoolId).list<z.infer<typeof ruleSchema>>();
    const levels = await prisma.classLevel.findMany({ where: { schoolId, isActive: true }, orderBy: { order: "asc" }, select: { id: true, name: true } });
    const term = structure.termId ? await prisma.term.findUnique({ where: { id: structure.termId }, include: { academicSession: true } }) : null;
    const waiting = await this.unbilled(schoolId, structure);
    return {
      ...this.mapStructure(structure, students, (await this.billedTotals(schoolId)).get(structure.id)),
      unbilled: { count: waiting.length, names: waiting.slice(0, 6).map((student) => `${student.firstName} ${student.lastName}`) },
      items: itemRows,
      levels: perLevel,
      allLevels: levels,
      publishedOn: structure.updatedAt.toISOString(),
      termLabel: term ? `${term.name} ${term.academicSession?.name ?? ""}`.trim() : null,
      termlyAll: itemRows.filter((row) => row.freq === "Termly").reduce((sum, row) => sum + row.amount, 0),
      sessional: itemRows.filter((row) => row.freq === "Sessional").reduce((sum, row) => sum + row.amount, 0),
      rules: rules.map((rule) => ({ name: rule.name, appliesTo: rule.data.appliesTo, valueIs: rule.data.valueIs, value: rule.data.value })),
      owner: structure.ownerName,
      note: structure.familyNote
    };
  }

  /* ───────────────────────── making and changing ───────────────────────── */

  private async termFor(schoolId: string, from?: string) {
    const terms = await prisma.term.findMany({ where: { schoolId }, include: { academicSession: true }, orderBy: { startDate: "asc" } });
    if (from) {
      const found = terms.find((term) => `${term.name} ${term.academicSession?.name ?? ""}`.trim() === from.trim());
      if (found) return found;
    }
    return terms.find((term) => term.isCurrent) ?? terms[terms.length - 1] ?? null;
  }

  async options(session: SessionPayload) {
    const terms = await prisma.term.findMany({ where: { schoolId: session.schoolId }, include: { academicSession: true }, orderBy: { startDate: "desc" }, take: 9 });
    const label = (term: (typeof terms)[number]) => `${term.name} ${term.academicSession?.name ?? ""}`.trim();
    const live = terms.find((term) => term.isCurrent);
    return { terms: terms.map(label), current: live ? label(live) : null, kinds: KINDS };
  }

  /**
   * Map classes onto a structure. A class sits on one structure of a kind at a time, but only a structure that is live takes a class from
   * the one it is on: a draft is mapped without touching anything published, and the move happens when it is published (`takeClasses`).
   */
  private async mapLevelsInternal(schoolId: string, structureId: string, kind: string, names: string[], live = true) {
    const levels = await prisma.classLevel.findMany({ where: { schoolId, name: { in: names } } });
    const removed: string[] = [];
    const willLeave: string[] = [];
    for (const level of levels) {
      const others = await prisma.feeStructureLevel.findMany({ where: { classLevelId: level.id, kind, feeStructureId: { not: structureId } }, include: { feeStructure: { select: { name: true, listState: true } } } });
      if (live) {
        for (const other of others) removed.push(`${level.name} left ${other.feeStructure.name}`);
        await prisma.feeStructureLevel.deleteMany({ where: { classLevelId: level.id, kind, feeStructureId: { not: structureId } } });
      } else {
        for (const other of others.filter((entry) => entry.feeStructure.listState !== "DRAFT" && entry.feeStructure.listState !== "ARCHIVED")) willLeave.push(`${level.name} will leave ${other.feeStructure.name} when this is published`);
      }
      await prisma.feeStructureLevel.upsert({ where: { feeStructureId_classLevelId: { feeStructureId: structureId, classLevelId: level.id } }, update: { kind }, create: { feeStructureId: structureId, classLevelId: level.id, kind } });
    }
    return { mapped: levels.map((level) => level.name), removed, willLeave, unknown: names.filter((name) => !levels.some((level) => level.name === name)) };
  }

  /** Publishing is when a structure takes its classes from the published structure they were on (a draft that shared them is left as it is). */
  private async takeClasses(structureId: string, kind: string) {
    const mine = await prisma.feeStructureLevel.findMany({ where: { feeStructureId: structureId }, select: { classLevelId: true } });
    if (!mine.length) return;
    await prisma.feeStructureLevel.deleteMany({
      where: { classLevelId: { in: mine.map((entry) => entry.classLevelId) }, kind, feeStructureId: { not: structureId }, feeStructure: { listState: { notIn: ["DRAFT", "ARCHIVED"] } } }
    });
  }

  async create(session: SessionPayload, body: unknown) {
    const input = createSchema.parse(body);
    if (!KINDS.includes(input.kind)) throw new BadRequestException("That is not a kind of structure.");
    if (!input.items.length) throw new BadRequestException("A structure charges at least one item.");
    const schoolId = session.schoolId;
    const term = await this.termFor(schoolId, input.from);
    const ref = input.ref || `FS-${input.name.split(/\s+/).map((word) => word.replace(/[^A-Za-z0-9]/g, "")[0] ?? "").join("").toUpperCase().slice(0, 6) || "FEE"}-${Math.floor(Math.random() * 90 + 10)}`;
    if (await prisma.feeStructure.findFirst({ where: { schoolId, ref, deletedAt: null } })) throw new BadRequestException(`The reference ${ref} is already in use.`);
    const created = await prisma.feeStructure.create({
      data: {
        schoolId,
        name: input.name,
        ref,
        kind: input.kind,
        allClasses: input.classes.includes("All classes"),
        academicSessionId: term?.academicSessionId ?? null,
        termId: term?.id ?? null,
        createdById: session.userId,
        listState: input.draft ? "DRAFT" : "PUBLISHED",
        isActive: !input.draft,
        items: { create: input.items.map((item) => this.itemData(item)) }
      }
    });
    const mapping = await this.mapLevelsInternal(schoolId, created.id, input.kind, input.classes.filter((name) => name !== "All classes"), !input.draft);
    await this.audit(session, AuditAction.CREATE, "FeeStructure", created.id, { summary: `Fee structure created · ${input.name}`, ref });
    return { id: created.id, ref, ...mapping };
  }

  private itemData(item: z.infer<typeof lineSchema>) {
    return {
      label: item.name,
      componentType: componentOfLabel(item.name),
      amount: item.amt,
      unitAmount: item.amt,
      quantity: 1,
      itemType: item.type,
      frequency: item.freq,
      isOptional: item.type === "Optional"
    };
  }

  async saveItems(session: SessionPayload, id: string, body: unknown) {
    const input = itemsSchema.parse(body);
    const schoolId = session.schoolId;
    const structure = await this.structureOrThrow(schoolId, id);
    const published = stateOf(structure) === "Published";
    if (published && !input.reason?.trim()) throw new BadRequestException("A change to a published structure restates invoices — say why, so the families can be told.");
    await prisma.$transaction([prisma.feeStructureItem.deleteMany({ where: { feeStructureId: id } }), prisma.feeStructureItem.createMany({ data: input.items.map((item) => ({ feeStructureId: id, ...this.itemData(item) })) })]);
    let restated = 0;
    if (published && /Immediately/.test(input.takesEffect)) restated = await this.restate(schoolId, id);
    await this.audit(session, AuditAction.UPDATE, "FeeStructure", id, { summary: `Fee items changed · ${structure.name}`, reason: input.reason, restated });
    return { items: input.items.length, restated };
  }

  /** Rebuilds the lines of every invoice that has not been settled, from the structure as it now stands. */
  private async restate(schoolId: string, structureId: string): Promise<number> {
    const structure = await prisma.feeStructure.findUniqueOrThrow({ where: { id: structureId }, include: { items: true } });
    const invoices = await prisma.invoice.findMany({ where: { schoolId, feeStructureId: structureId, status: { in: ["ISSUED", "PARTIALLY_PAID", "OVERDUE"] } }, include: { items: true, ...RECEIVED_ON } });
    let count = 0;
    for (const invoice of invoices) {
      const kept = new Set(invoice.items.map((line) => line.description));
      const lines = structure.items.filter((item) => item.isActive && (item.itemType === "Mandatory" || kept.has(item.label)));
      const subtotal = toMoney(lines.reduce((sum, item) => sum + num(item.amount), 0));
      const total = toMoney(Math.max(subtotal - num(invoice.discount) + num(invoice.fine), 0));
      const received = receivedOn(invoice);
      const balance = toMoney(Math.max(total - received, 0));
      await prisma.$transaction([
        prisma.invoiceItem.deleteMany({ where: { invoiceId: invoice.id } }),
        prisma.invoiceItem.createMany({ data: lines.map((item) => ({ invoiceId: invoice.id, description: item.label, amount: item.amount, quantity: 1 })) }),
        prisma.invoice.update({ where: { id: invoice.id }, data: { subtotal, total, balance, status: balance <= 0 ? "PAID" : received > 0 ? "PARTIALLY_PAID" : invoice.status } })
      ]);
      count += 1;
    }
    return count;
  }

  async mapLevels(session: SessionPayload, id: string, body: unknown) {
    const input = z.object({ classes: z.array(z.string()).min(1, "Choose the classes."), from: z.string().optional(), tell: flag().optional() }).parse(body);
    const structure = await this.structureOrThrow(session.schoolId, id);
    const result = await this.mapLevelsInternal(session.schoolId, id, structure.kind, input.classes, stateOf(structure) !== "Draft");
    if (input.classes.includes("All classes")) await prisma.feeStructure.update({ where: { id }, data: { allClasses: true } });
    await this.audit(session, AuditAction.UPDATE, "FeeStructure", id, { summary: `Classes mapped · ${structure.name}`, ...result });
    return result;
  }

  async unmapLevel(session: SessionPayload, id: string, levelId: string) {
    const structure = await this.structureOrThrow(session.schoolId, id);
    await prisma.feeStructureLevel.deleteMany({ where: { feeStructureId: id, classLevelId: levelId } });
    if (!structure.levels.some((level) => level.classLevelId !== levelId) && structure.classRoom?.classLevel?.id === levelId) await prisma.feeStructure.update({ where: { id }, data: { classId: null } });
    await this.audit(session, AuditAction.UPDATE, "FeeStructure", id, { summary: `A class was unmapped · ${structure.name}` });
    return { id };
  }

  async remove(session: SessionPayload, id: string, body: unknown) {
    const input = z.object({ reason: z.string().trim().min(5, "Say why it is being deleted.") }).parse(body);
    const schoolId = session.schoolId;
    const structure = await this.structureOrThrow(schoolId, id);
    const students = (await this.billedStudents(schoolId)).get(id) ?? 0;
    if (students) throw new BadRequestException(`${students} ${students === 1 ? "student is" : "students are"} billed on it. Map their classes to another structure first.`);
    await prisma.feeStructure.update({ where: { id }, data: { deletedAt: new Date(), isActive: false } });
    await this.audit(session, AuditAction.DELETE, "FeeStructure", id, { summary: `Fee structure deleted · ${structure.name}`, reason: input.reason });
    return { id };
  }

  async duplicate(session: SessionPayload, body: unknown) {
    const input = z
      .object({
        from: z.string().min(1, "Choose the structure to copy."),
        name: z.string().trim().min(3, "Name the copy."),
        forTerm: z.string().optional(),
        raise: z.coerce.number().min(0).max(100).default(0),
        copy: z.array(z.string()).default(["Fee items", "Class mapping"]),
        draft: flag().default(true)
      })
      .parse(body);
    const schoolId = session.schoolId;
    const source = await this.structureOrThrow(schoolId, input.from);
    const term = await this.termFor(schoolId, input.forTerm);
    const factor = 1 + input.raise / 100;
    const copyItems = input.copy.includes("Fee items");
    const created = await prisma.feeStructure.create({
      data: {
        schoolId,
        name: input.name,
        ref: `${source.ref ?? "FS"}-C${Math.floor(Math.random() * 90 + 10)}`,
        kind: source.kind,
        allClasses: input.copy.includes("Class mapping") ? source.allClasses : false,
        academicSessionId: term?.academicSessionId ?? source.academicSessionId,
        termId: term?.id ?? null,
        createdById: session.userId,
        listState: input.draft ? "DRAFT" : "PUBLISHED",
        isActive: !input.draft,
        items: copyItems
          ? {
              create: source.items
                .filter((item) => item.isActive && (input.copy.includes("Optional items") || item.itemType !== "Optional"))
                .map((item) => ({ label: item.label, componentType: item.componentType, amount: Math.round(num(item.amount) * factor), unitAmount: Math.round(num(item.amount) * factor), quantity: 1, itemType: item.itemType, frequency: item.frequency, isOptional: item.isOptional }))
            }
          : undefined
      }
    });
    // A copy never takes a class from the structure it was copied from: two structures of one kind cannot both charge a class.
    await this.audit(session, AuditAction.CREATE, "FeeStructure", created.id, { summary: `Fee structure duplicated · ${source.name} → ${input.name}`, raise: input.raise });
    return { id: created.id, mappingNote: input.copy.includes("Class mapping") ? "Classes are mapped when the copy is published, so the original is never left unbilled." : undefined };
  }

  async raise(session: SessionPayload, body: unknown) {
    const input = z
      .object({
        scope: z.string().default("One structure"),
        structure: z.string().optional(),
        percent: z.coerce.number().positive().max(100),
        items: z.array(z.string()).min(1, "Choose which items."),
        round: z.string().default("The nearest ₦1,000"),
        effective: z.string().optional(),
        reason: z.string().trim().min(5, "Say why — it is usually quoted to the parent body."),
        notify: flag().optional()
      })
      .parse(body);
    const schoolId = session.schoolId;
    const where: Prisma.FeeStructureWhereInput = { schoolId, deletedAt: null, ...(input.scope === "One structure" ? { id: input.structure ?? "" } : input.scope === "Every published structure" ? { listState: "PUBLISHED" } : {}) };
    const structures = await prisma.feeStructure.findMany({ where, include: { items: true } });
    if (!structures.length) throw new BadRequestException("Choose a structure to raise.");
    const step = /1,000/.test(input.round) ? 1000 : /500/.test(input.round) ? 500 : 1;
    const every = input.items.includes("Every item");
    const wanted = input.scope === "Tuition across every structure" ? ["Tuition"] : input.items;
    let touched = 0;
    for (const structure of structures) {
      for (const item of structure.items) {
        if (!every && !wanted.some((label) => item.label.toLowerCase().includes(label.toLowerCase()))) continue;
        const next = Math.round((num(item.amount) * (1 + input.percent / 100)) / step) * step;
        await prisma.feeStructureItem.update({ where: { id: item.id }, data: { amount: next, unitAmount: next } });
        touched += 1;
      }
    }
    await this.audit(session, AuditAction.UPDATE, "FeeStructure", structures[0].id, { summary: `Fees raised by ${input.percent}% · ${touched} items across ${structures.length} structures`, reason: input.reason });
    return { structures: structures.length, items: touched, billedNote: "Nothing already billed has changed. The new amounts apply from the next invoice run." };
  }

  /* ───────────────────────── adjustment rules ───────────────────────── */

  async saveRule(session: SessionPayload, code: string | null, body: unknown) {
    const input = ruleSchema.parse(body);
    const key = code ?? `rule-${Date.now().toString(36)}`;
    await this.rules(session.schoolId).put(key, input.name, input);
    await this.audit(session, code ? AuditAction.UPDATE : AuditAction.CREATE, "FeeAdjustmentRule", key, { summary: `Adjustment rule ${code ? "changed" : "added"} · ${input.name}` });
    return { code: key };
  }

  async removeRule(session: SessionPayload, code: string) {
    await this.rules(session.schoolId).remove(code);
    await this.audit(session, AuditAction.DELETE, "FeeAdjustmentRule", code, { summary: "Adjustment rule removed" });
    return { code };
  }

  /* ───────────────────────── publishing ───────────────────────── */

  private async studentsFor(schoolId: string, structure: StructureRow) {
    if (structure.kind === "Concession") return [];
    const levelIds = structure.levels.map((level) => level.classLevelId);
    if (!structure.allClasses && !levelIds.length && !structure.classId) return [];
    return prisma.student.findMany({
      where: {
        schoolId,
        status: "ACTIVE",
        ...(structure.allClasses ? {} : structure.classId ? { currentClassId: structure.classId } : { currentClass: { classLevelId: { in: levelIds } } }),
        ...(structure.kind === "Boarding supplement" ? { hostelAllocation: { some: { endDate: null } } } : {})
      },
      include: { guardians: { include: { guardian: true } }, currentClass: true }
    });
  }

  async preview(session: SessionPayload, id: string) {
    const schoolId = session.schoolId;
    const structure = await this.structureOrThrow(schoolId, id);
    const students = await this.studentsFor(schoolId, structure);
    const existing = await prisma.invoice.findMany({ where: { schoolId, feeStructureId: id, status: { not: "VOID" } }, select: { studentId: true } });
    const done = new Set(existing.map((invoice) => invoice.studentId));
    const fresh = students.filter((student) => !done.has(student.id));
    const mandatory = structure.items.filter((item) => item.isActive && item.itemType === "Mandatory").reduce((sum, item) => sum + num(item.amount), 0);
    const rules = await this.rules(schoolId).list<z.infer<typeof ruleSchema>>();
    const noPhone = fresh.filter((student) => !student.guardians.some((link) => link.guardian.phone && link.guardian.canReceiveSms)).length;
    const noGuardian = fresh.filter((student) => !student.guardians.length).length;
    const families = new Set(fresh.map((student) => student.guardians.find((link) => link.isPrimary)?.guardianId ?? student.guardians[0]?.guardianId ?? student.id));
    const mapped = structure.allClasses || structure.levels.length > 0 || Boolean(structure.classId);
    return {
      id,
      name: structure.name,
      state: stateOf(structure),
      mapped,
      kind: structure.kind,
      invoices: fresh.length,
      alreadyBilled: done.size,
      perStudent: mandatory,
      total: fresh.length * mandatory,
      families: families.size,
      noPhone,
      noGuardian,
      rules: rules.map((rule) => ({ name: rule.data.appliesTo.startsWith("Second child") || rule.data.appliesTo === "Every family" ? `${rule.name} · applied automatically` : `${rule.name} · applied by hand`, auto: rule.data.appliesTo.startsWith("Second child") || rule.data.appliesTo === "Every family" })),
      concession: structure.kind === "Concession" ? "A concession bills nobody by itself — it replaces the structure a staff child would otherwise be on." : null
    };
  }

  /**
   * Who publishing would tell, by which channel, and what that costs. One guardian is told for each family, the way `publish` does it.
   * An SMS is one credit; the school pays for it as the carrier accepts it, so the cost is known before anything goes.
   */
  private async notifyPlan(schoolId: string, structure: StructureRow, channels: string[]) {
    const students = await this.studentsFor(schoolId, structure);
    const existing = new Set((await prisma.invoice.findMany({ where: { schoolId, feeStructureId: structure.id, status: { not: "VOID" } }, select: { studentId: true } })).map((invoice) => invoice.studentId));
    const told = new Map<string, (typeof students)[number]["guardians"][number]["guardian"]>();
    let invoices = 0;
    for (const student of students) {
      if (existing.has(student.id)) continue;
      invoices += 1;
      const guardian = student.guardians.find((link) => link.isPrimary)?.guardian ?? student.guardians[0]?.guardian;
      if (guardian && !told.has(guardian.id)) told.set(guardian.id, guardian);
    }
    const wants = (pattern: RegExp) => channels.some((channel) => pattern.test(channel));
    let sms = 0;
    let email = 0;
    let inApp = 0;
    for (const guardian of told.values()) {
      if (wants(/In-app/i) && guardian.userId) inApp += 1;
      if (wants(/SMS/i) && guardian.canReceiveSms && guardian.phone) sms += 1;
      if (wants(/Email/i) && guardian.canReceiveEmail && guardian.email) email += 1;
    }
    return { invoices, families: told.size, sms, email, inApp };
  }

  /** What publishing would do and cost before it can be confirmed: the review step's answer. It writes and sends nothing. */
  async previewPublish(session: SessionPayload, id: string, body: unknown) {
    const input = z.object({ notify: z.array(z.string()).default(["In-app"]) }).parse(body);
    const schoolId = session.schoolId;
    const structure = await this.structureOrThrow(schoolId, id);
    const plan = await this.notifyPlan(schoolId, structure, input.notify);
    const wallet = await prisma.notificationWallet.findUnique({ where: { schoolId } });
    const balance = wallet?.smsBalance ?? 0;
    const naira = Math.round(plan.sms * SMS_NAIRA * 100) / 100;
    const money = (value: number) => `₦${value.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const enough = plan.sms === 0 || balance >= plan.sms;
    const facts: Array<[string, string, string]> = [
      ["Invoices", String(plan.invoices), "Each becomes money owed the moment this is published"],
      ["Families told", String(plan.families), "One guardian for each family"],
      ["In-app", plan.inApp ? String(plan.inApp) : "None", "Free"],
      ["Email", plan.email ? String(plan.email) : "None", "Free"],
      ["SMS", plan.sms ? `${plan.sms} credits` : "None", plan.sms ? `One credit for each family reached · ${money(SMS_NAIRA)} a credit` : "No SMS is sent"],
      ["Cost", money(naira), plan.sms ? "Taken from the SMS balance as each message is accepted" : "Nothing is charged"],
      ...(plan.sms ? ([["SMS balance now", `${balance} credits`, ""], ["SMS balance after", `${enough ? balance - plan.sms : balance} credits`, enough ? "" : "Not enough — see below"]] as Array<[string, string, string]>) : []),
    ];
    return {
      facts,
      canSend: enough,
      invoices: plan.invoices,
      credits: plan.sms,
      naira,
      balanceBefore: balance,
      balanceAfter: enough ? balance - plan.sms : balance,
      note: enough ? "Nothing has been billed or sent yet." : `Telling the families by SMS needs ${plan.sms} credits and the school has ${balance}. Untick SMS to tell them in-app and by email only, or ask the office to top up.`,
    };
  }

  /**
   * Bills each of the students given who has no invoice on this structure yet — the one way an invoice is raised from a structure, whether
   * at publication or when a child arrives after it.
   */
  private async raiseInvoices(session: SessionPayload, structure: StructureRow, students: Awaited<ReturnType<StructuresService["studentsFor"]>>, input: { termId: string | null; dueOn: Date; applyRules: boolean; notify: string[] }) {
    const schoolId = session.schoolId;
    const id = structure.id;
    const dueOn = input.dueOn;
    const existing = new Set((await prisma.invoice.findMany({ where: { schoolId, feeStructureId: id, status: { not: "VOID" } }, select: { studentId: true } })).map((invoice) => invoice.studentId));
    const lines = structure.items.filter((item) => item.isActive && item.itemType === "Mandatory");
    const subtotal = toMoney(lines.reduce((sum, item) => sum + num(item.amount), 0));
    const rules = input.applyRules ? (await this.rules(schoolId).list<z.infer<typeof ruleSchema>>()).map((rule) => rule.data).filter((rule) => rule.appliesTo.startsWith("Second child") || rule.appliesTo === "Every family") : [];

    // Within a family, the second child onward is ordered by when they joined — across every class the
    // family has children in, not only the classes this structure charges.
    const guardianIds = Array.from(new Set(students.flatMap((student) => student.guardians.map((link) => link.guardianId))));
    const siblings = guardianIds.length
      ? await prisma.studentGuardian.findMany({ where: { guardianId: { in: guardianIds }, student: { status: "ACTIVE", schoolId } }, include: { student: { select: { id: true, admissionDate: true } } } })
      : [];
    const familyOrder = new Map<string, string[]>();
    for (const link of [...siblings].sort((a, b) => a.student.admissionDate.getTime() - b.student.admissionDate.getTime())) {
      familyOrder.set(link.guardianId, [...(familyOrder.get(link.guardianId) ?? []), link.student.id]);
    }
    let created = 0;
    let discounted = 0;
    const notified = new Set<string>();
    for (const student of students) {
      if (existing.has(student.id)) continue;
      const key = student.guardians.find((link) => link.isPrimary)?.guardianId ?? student.guardians[0]?.guardianId ?? student.id;
      const position = familyOrder.has(key) ? (familyOrder.get(key) ?? []).indexOf(student.id) : 0;
      let discount = 0;
      const applied: Array<{ name: string; amount: number; value: number; percentage: boolean }> = [];
      for (const rule of rules) {
        if (rule.appliesTo.startsWith("Second child") && position < 1) continue;
        const base = rule.items.includes("Every item") ? subtotal : lines.filter((item) => rule.items.some((label) => item.label.toLowerCase().includes(label.toLowerCase()))).reduce((sum, item) => sum + num(item.amount), 0);
        const amount = toMoney(/percentage/i.test(rule.valueIs) ? (base * rule.value) / 100 : Math.min(base, rule.value));
        if (/largest/i.test(rule.stacks) && applied.length) {
          if (amount <= applied[0].amount) continue;
          applied.length = 0;
          discount = 0;
        }
        if (amount > 0) {
          applied.push({ name: rule.name, amount, value: rule.value, percentage: /percentage/i.test(rule.valueIs) });
          discount = toMoney(discount + amount);
        }
      }
      const total = toMoney(Math.max(subtotal - discount, 0));
      const number = `INV-${new Date().getFullYear()}-${String(Date.now()).slice(-6)}${String(created).padStart(3, "0")}`;
      const invoice = await prisma.invoice.create({
        data: {
          schoolId,
          studentId: student.id,
          classId: student.currentClassId,
          academicSessionId: student.currentSessionId,
          termId: input.termId,
          feeStructureId: id,
          createdById: session.userId,
          invoiceNumber: number,
          issuedOn: new Date(),
          dueOn,
          subtotal,
          discount,
          fine: 0,
          total,
          balance: total,
          status: "ISSUED",
          items: { create: lines.map((item) => ({ description: item.label, amount: item.amount, quantity: 1 })) }
        }
      });
      for (const line of applied) {
        await prisma.invoiceAdjustment.create({ data: { schoolId, invoiceId: invoice.id, appliedById: session.userId, approvedById: session.userId, type: "DISCOUNT", valueType: line.percentage ? "PERCENTAGE" : "FIXED", value: line.value, amount: line.amount, reason: `${line.name} · applied automatically at publication` } });
      }
      await settleNewBill(schoolId, invoice.id, session.userId);
      if (discount > 0) discounted += 1;
      created += 1;
      const guardian = student.guardians.find((link) => link.isPrimary)?.guardian ?? student.guardians[0]?.guardian;
      if (guardian && !notified.has(guardian.id)) {
        notified.add(guardian.id);
        const rows: Prisma.NotificationLogCreateManyInput[] = [];
        if (input.notify.some((channel) => /In-app/i.test(channel)) && guardian.userId) rows.push({ schoolId, userId: guardian.userId, channel: "IN_APP", title: "Fees invoice issued", body: `${structure.name}: your invoice has been issued.`, status: "QUEUED", sentAt: new Date() });
        if (input.notify.some((channel) => /SMS/i.test(channel)) && guardian.canReceiveSms && guardian.phone) rows.push({ schoolId, userId: guardian.userId ?? undefined, channel: "SMS", title: "Fees invoice issued", body: `${structure.name}: your invoice has been issued.`, status: "QUEUED", metadata: { phone: guardian.phone } as Prisma.InputJsonValue, sentAt: new Date() });
        if (input.notify.some((channel) => /Email/i.test(channel)) && guardian.canReceiveEmail && guardian.email) rows.push({ schoolId, userId: guardian.userId ?? undefined, channel: "EMAIL", title: "Fees invoice issued", body: `${structure.name}: your invoice has been issued.`, status: "QUEUED", metadata: { email: guardian.email } as Prisma.InputJsonValue, sentAt: new Date() });
        if (rows.length) await prisma.notificationLog.createMany({ data: rows });
      }
    }
    return { created, discounted, notified, rulesApplied: rules.length };
  }

  /**
   * A child placed in a class after its structure was published is billed on it at once: every published structure for the term running
   * that charges the child's class, and that has not billed them already. Safe to call for anyone, any number of times.
   */
  async billArrivals(session: SessionPayload, studentIds: string[]) {
    const schoolId = session.schoolId;
    const term = await currentTerm(schoolId);
    const wanted = new Set(studentIds);
    if (!term || !wanted.size) return [] as Array<{ structure: string; invoices: number }>;
    const structures = await prisma.feeStructure.findMany({ where: { schoolId, deletedAt: null, listState: "PUBLISHED", OR: [{ termId: term.id }, { termId: null }] }, include: { items: true, levels: { include: { classLevel: true } }, classRoom: { include: { classLevel: true } } } });
    const out: Array<{ structure: string; invoices: number }> = [];
    for (const structure of structures) {
      const arrivals = (await this.studentsFor(schoolId, structure)).filter((student) => wanted.has(student.id));
      if (!arrivals.length) continue;
      // The structure's own due date, unless it has already passed — a new child is not billed overdue.
      const dueOn = structure.dueDate && structure.dueDate > new Date() ? structure.dueDate : new Date(Date.now() + 14 * 86_400_000);
      const { created } = await this.raiseInvoices(session, structure, arrivals, { termId: structure.termId ?? term.id, dueOn, applyRules: true, notify: ["In-app"] });
      if (!created) continue;
      await this.audit(session, AuditAction.CREATE, "Invoice", structure.id, { summary: `Billed on arrival · ${structure.name} · ${created} ${created === 1 ? "invoice" : "invoices"}` });
      out.push({ structure: structure.name, invoices: created });
    }
    return out;
  }

  /** The children in a published structure's classes who have no invoice on it. */
  private async unbilled(schoolId: string, structure: StructureRow) {
    if (stateOf(structure) !== "Published") return [];
    const billed = new Set((await prisma.invoice.findMany({ where: { schoolId, feeStructureId: structure.id, status: { not: "VOID" } }, select: { studentId: true } })).map((invoice) => invoice.studentId));
    return (await this.studentsFor(schoolId, structure)).filter((student) => !billed.has(student.id));
  }

  async publish(session: SessionPayload, id: string, body: unknown) {
    const input = z.object({ applyRules: flag().default(true), notify: z.array(z.string()).default(["In-app"]), dueOn: z.string().optional() }).parse(body);
    const schoolId = session.schoolId;
    const structure = await this.structureOrThrow(schoolId, id);
    if (stateOf(structure) === "Archived") throw new ForbiddenException("An archived structure cannot be published.");
    const preview = await this.preview(session, id);
    if (!preview.mapped && structure.kind !== "Concession") throw new BadRequestException("Map at least one class to this structure first — publishing bills the classes mapped to it.");
    // The same answer the review step gave: a publish whose SMS the school cannot pay for does not start, rather than billing and then holding the messages.
    const expected = await this.notifyPlan(schoolId, structure, input.notify);
    if (expected.sms) {
      const wallet = await prisma.notificationWallet.findUnique({ where: { schoolId } });
      if ((wallet?.smsBalance ?? 0) < expected.sms) throw new BadRequestException(`Telling the families by SMS needs ${expected.sms} credits and the school has ${wallet?.smsBalance ?? 0}. Untick SMS to tell them in-app and by email only, or ask the office to top up.`);
    }
    await this.takeClasses(id, structure.kind);
    const term = structure.termId ? await prisma.term.findUnique({ where: { id: structure.termId } }) : await currentTerm(schoolId);
    const dueOn = input.dueOn ? new Date(input.dueOn) : structure.dueDate ?? new Date(Date.now() + 14 * 86_400_000);
    const students = await this.studentsFor(schoolId, structure);
    const { created, discounted, notified, rulesApplied } = await this.raiseInvoices(session, structure, students, { termId: term?.id ?? null, dueOn, applyRules: input.applyRules, notify: input.notify });
    await prisma.feeStructure.update({ where: { id }, data: { listState: "PUBLISHED", isActive: true, termId: structure.termId ?? term?.id ?? null, academicSessionId: structure.academicSessionId ?? term?.academicSessionId ?? null } });
    await this.audit(session, AuditAction.CREATE, "Invoice", id, { summary: `Fee structure published · ${structure.name} · ${created} invoices`, rules: rulesApplied });
    return { invoices: created, discounted, families: notified.size, byHand: (await this.rules(schoolId).list<z.infer<typeof ruleSchema>>()).filter((rule) => !(rule.data.appliesTo.startsWith("Second child") || rule.data.appliesTo === "Every family")).map((rule) => rule.name) };
  }
}
