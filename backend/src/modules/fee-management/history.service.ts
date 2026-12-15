import { Injectable } from "@nestjs/common";
import { z } from "zod";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { PAYMENT_MODE, armName, currentTerm, fullName, isoDay, loadFamilies, num } from "./fees.shared";
import { COUNTS_AS_COLLECTED, payerOf, RECEIVED_ON, receivedOn, unbilledAdmissionMoney } from "../../common/admission-money";

/**
 * History: the ledger. Every term, every section, every receipt — and a statement a school can
 * hand a board, a bank or an auditor, read off the payments themselves rather than re-keyed.
 */

const sectionOf = (section: string) => (/NURSERY|PRIMARY|CRECHE|EARLY/i.test(section) ? "Nursery and Primary" : /JUNIOR|JSS/i.test(section) ? "Junior Secondary" : /SENIOR|SSS|SECONDARY/i.test(section) ? "Senior Secondary" : "Other");

/** The family somebody means, with every child of it; or, where the words fit more than one, the choices. */
async function familyNamed(schoolId: string, which: string) {
  const students = await prisma.student.findMany({
    where: { schoolId, guardians: { some: {} } },
    select: { id: true, firstName: true, lastName: true, admissionNumber: true, guardians: { orderBy: { isPrimary: "desc" }, select: { guardian: { select: { id: true, firstName: true, lastName: true } } } } }
  });
  const families = new Map<string, { id: string; name: string; children: string[]; words: string[]; studentIds: Set<string> }>();
  for (const student of students) {
    const head = student.guardians[0]!.guardian;
    const name = `${head.firstName} ${head.lastName}`.trim();
    const entry = families.get(head.id) ?? { id: head.id, name, children: [], words: [head.id.toLowerCase(), name.toLowerCase(), `${head.lastName} family`.toLowerCase()], studentIds: new Set<string>() };
    entry.children.push(`${student.firstName} ${student.lastName}`);
    entry.words.push(`${student.firstName} ${student.lastName}`.toLowerCase(), student.admissionNumber.toLowerCase());
    entry.studentIds.add(student.id);
    families.set(head.id, entry);
  }
  const list = [...families.values()].sort((a, b) => a.name.localeCompare(b.name));
  const exact = list.filter((entry) => entry.words.includes(which));
  const found = exact.length ? exact : which ? list.filter((entry) => entry.words.some((word) => word.includes(which))) : [];
  const said = (entry: (typeof list)[number]) => ({ id: entry.id, name: entry.name, children: entry.children.join(", ") });
  return { chosen: found.length === 1 ? found[0]! : null, matches: found.slice(0, 20).map(said), all: list.slice(0, 1000).map(said) };
}

const statementSchema = z.object({
  scope: z.string().default("The whole school"),
  which: z.string().optional(),
  period: z.string().default("This session"),
  from: z.string().optional(),
  to: z.string().optional(),
  include: z.string().optional(),
  groupBy: z.string().optional()
});

@Injectable()
export class HistoryService {
  async ok<T>(dataPromise: Promise<T>, message?: string) {
    return { ok: true, success: true, ...(message ? { message } : {}), data: await dataPromise };
  }

  async overview(session: SessionPayload) {
    const schoolId = session.schoolId;
    const current = await currentTerm(schoolId);
    const [terms, invoices, receipts, reversed, admissions, sessionRow] = await Promise.all([
      prisma.term.findMany({ where: { schoolId }, include: { academicSession: true }, orderBy: { startDate: "desc" } }),
      prisma.invoice.findMany({ where: { schoolId, status: { not: "VOID" } }, include: { ...RECEIVED_ON, student: { select: { currentClass: { select: { classLevel: { select: { schoolSection: true, section: true } } } } } } } }),
      prisma.receipt.findMany({ where: { schoolId, status: "ISSUED", payment: COUNTS_AS_COLLECTED }, include: { payment: { include: { student: { include: { currentClass: true } }, recordedBy: { select: { firstName: true, lastName: true } } } }, invoice: { select: { invoiceNumber: true } } }, orderBy: { issuedAt: "desc" }, take: 300 }),
      prisma.payment.aggregate({ where: { schoolId, isReversed: true }, _count: { id: true }, _sum: { amount: true } }),
      // Admission money is receipted on the payment itself, with no Receipt row behind it, so the archive
      // never saw it and History quoted a smaller morning's takings than Collections did.
      prisma.payment.findMany({
        where: { schoolId, ...COUNTS_AS_COLLECTED, admissionApplicationId: { not: null }, receiptNumber: { not: null } },
        include: { student: { include: { currentClass: true } }, recordedBy: { select: { firstName: true, lastName: true } } },
        orderBy: { paidAt: "desc" }, take: 300
      }),
      prisma.academicSession.findFirst({ where: { schoolId, isCurrent: true } })
    ]);
    const received = (invoice: (typeof invoices)[number]) => receivedOn(invoice);
    const termRows = terms.map((term) => {
      // An invoice with no term of its own belongs to the term the school is in.
      const own = invoices.filter((invoice) => invoice.termId === term.id || (!invoice.termId && current?.id === term.id));
      const expected = own.reduce((sum, invoice) => sum + num(invoice.total), 0);
      const collected = own.reduce((sum, invoice) => sum + received(invoice), 0);
      return { id: term.id, session: term.academicSession?.name ?? "", term: term.name, expected, collected, rate: expected ? Math.round((collected / expected) * 100) : null, never: expected - collected, receipts: own.reduce((sum, invoice) => sum + invoice.payments.length, 0), state: term.id === current?.id ? "In progress" : term.endDate < new Date() ? "Closed" : "Upcoming" };
    }).filter((row) => row.expected > 0 || row.state === "In progress");

    const sessionTerms = new Set(terms.filter((term) => term.academicSessionId === sessionRow?.id).map((term) => term.id));
    const inSession = invoices.filter((invoice) => (invoice.termId && sessionTerms.has(invoice.termId)) || !invoice.termId);
    const sections = new Map<string, { expected: number; collected: number; students: Set<string> }>();
    for (const invoice of inSession) {
      const key = sectionOf(String(invoice.student.currentClass?.classLevel?.schoolSection ?? invoice.student.currentClass?.classLevel?.section ?? "Other"));
      const entry = sections.get(key) ?? { expected: 0, collected: 0, students: new Set<string>() };
      entry.expected += num(invoice.total);
      entry.collected += received(invoice);
      entry.students.add(invoice.studentId);
      sections.set(key, entry);
    }
    // Admission money not yet on a bill is money collected all the same: Collections counts it, so History does too, or the two screens
    // quote different figures for one morning's takings. It has no level, so it is its own line under the levels.
    const [unbilledSession, unbilledTerm] = await Promise.all([unbilledAdmissionMoney(schoolId, sessionRow?.startDate), unbilledAdmissionMoney(schoolId, current?.startDate)]);
    if (unbilledSession > 0) sections.set("Admission money not yet on a bill", { expected: 0, collected: unbilledSession, students: new Set<string>() });
    const collectedSession = inSession.reduce((sum, invoice) => sum + received(invoice), 0) + unbilledSession;
    const termNow = termRows.find((row) => row.state === "In progress");
    if (termNow) termNow.collected += unbilledTerm;
    const people = new Map<string, string>();
    for (const receipt of receipts) if (receipt.payment?.recordedBy) people.set(fullName(receipt.payment.recordedBy), "");

    return {
      session: sessionRow?.name ?? "",
      kpis: {
        collectedSession,
        collectedTerm: termNow?.collected ?? 0,
        expectedTerm: termNow?.expected ?? 0,
        receipts: (await prisma.receipt.count({ where: { schoolId, status: "ISSUED", payment: COUNTS_AS_COLLECTED } })) + admissions.length,
        reversals: reversed._count.id,
        reversalValue: num(reversed._sum.amount),
        outstanding: inSession.reduce((sum, invoice) => sum + num(invoice.balance), 0)
      },
      terms: termRows,
      sections: Array.from(sections.entries()).map(([name, value]) => ({ name, students: value.students.size, expected: value.expected, collected: value.collected, rate: value.expected ? Math.round((value.collected / value.expected) * 100) : null })),
      receipts: [...receipts.map((receipt) => ({
        id: receipt.paymentId ?? receipt.id,
        ref: receipt.receiptNumber,
        student: receipt.payment ? fullName(receipt.payment.student) : "—",
        adm: receipt.payment ? payerOf(receipt.payment).admissionNumber : "",
        arm: armName(receipt.payment ? payerOf(receipt.payment).currentClass : undefined),
        amount: num(receipt.amount),
        mode: receipt.payment ? PAYMENT_MODE[String(receipt.payment.method)] ?? String(receipt.payment.method) : "—",
        bankRef: receipt.payment?.schoolBankReference ?? null,
        by: receipt.payment?.recordedBy ? fullName(receipt.payment.recordedBy) : "—",
        at: receipt.issuedAt.toISOString()
      })), ...admissions.map((payment) => ({
        id: payment.id,
        ref: payment.receiptNumber ?? payment.reference,
        student: fullName(payerOf(payment)),
        adm: payerOf(payment).admissionNumber,
        arm: armName(payerOf(payment).currentClass),
        amount: num(payment.amount),
        mode: PAYMENT_MODE[String(payment.method)] ?? String(payment.method),
        bankRef: payment.schoolBankReference ?? null,
        by: payment.recordedBy ? fullName(payment.recordedBy) : "—",
        at: (payment.paidAt ?? new Date()).toISOString()
      }))].sort((a, b) => b.at.localeCompare(a.at)),
      recorders: Array.from(people.keys()),
      options: { sessions: Array.from(new Set(terms.map((term) => term.academicSession?.name ?? ""))).filter(Boolean) }
    };
  }

  /** Rows of a statement, as the scope and period ask for them. */
  async statement(session: SessionPayload, query: unknown) {
    const input = statementSchema.parse(query);
    const schoolId = session.schoolId;
    const now = new Date();
    const term = await currentTerm(schoolId);
    const sessionRow = await prisma.academicSession.findFirst({ where: { schoolId, isCurrent: true } });
    const from = input.period === "This term" ? term?.startDate : input.period === "This session" ? sessionRow?.startDate : input.period === "A date range" && input.from ? new Date(input.from) : undefined;
    const to = input.period === "A date range" && input.to ? new Date(`${input.to}T23:59:59`) : now;
    const payments = await prisma.payment.findMany({
      where: { schoolId, ...COUNTS_AS_COLLECTED, ...(from ? { paidAt: { gte: from, lte: to } } : {}) },
      include: { student: { include: { currentClass: { include: { classLevel: true } }, guardians: { include: { guardian: true } } } }, recordedBy: { select: { firstName: true, lastName: true } }, invoice: { select: { invoiceNumber: true } }, receipts: { select: { receiptNumber: true } } },
      orderBy: { paidAt: "desc" }
    });
    const which = (input.which ?? "").trim().toLowerCase();
    // One family is picked by anything a bursar would type: the guardian, a child, an admission number. All of its children come with it.
    const family = input.scope === "One family" ? await familyNamed(schoolId, which) : null;
    const rows = payments.map((payment) => ({ ...payment, student: payerOf(payment) })).filter((payment) => {
      const level = payment.student.currentClass?.classLevel;
      if (input.scope === "A section") return which && sectionOf(String(level?.schoolSection ?? level?.section ?? "")).toLowerCase() === which;
      if (input.scope === "A class") return which && (level?.name ?? "").toLowerCase() === which;
      if (input.scope === "An arm") return which && armName(payment.student.currentClass).toLowerCase() === which;
      if (input.scope === "One family") return Boolean(family?.chosen?.studentIds.has(payment.student.id));
      return true;
    });
    // What is still owed is said for the same scope as the payments — never the whole school's figure under one family's name.
    const owing = /outstanding/i.test(input.include ?? "") ? await loadFamilies(schoolId) : [];
    const inScope = (child: { studentId: string; arm: string; level: string; section: string }) =>
      input.scope === "One family" ? Boolean(family?.chosen?.studentIds.has(child.studentId))
        : input.scope === "A section" ? sectionOf(child.section).toLowerCase() === which
        : input.scope === "A class" ? child.level.toLowerCase() === which
        : input.scope === "An arm" ? child.arm.toLowerCase() === which
        : true;
    const outstanding = input.scope === "One family"
      // Child by child, so the parent can see whose balance is whose.
      ? owing.flatMap((entry) => entry.children.filter((child) => inScope(child) && child.owing > 0).map((child) => ({ family: child.name, owing: child.owing, days: entry.days })))
      : owing.map((entry) => ({ family: entry.name, owing: entry.children.filter(inScope).reduce((sum, child) => sum + child.owing, 0), days: entry.days })).filter((entry) => entry.owing > 0);
    return {
      rows: rows.map((payment) => ({
        receipt: payment.receipts[0]?.receiptNumber ?? payment.receiptNumber ?? payment.paymentNumber ?? payment.reference,
        student: fullName(payment.student),
        adm: payment.student.admissionNumber,
        arm: armName(payment.student.currentClass),
        section: sectionOf(String(payment.student.currentClass?.classLevel?.schoolSection ?? payment.student.currentClass?.classLevel?.section ?? "")),
        amount: num(payment.amount),
        mode: PAYMENT_MODE[String(payment.method)] ?? String(payment.method),
        reference: payment.schoolBankReference ?? payment.reference,
        by: payment.recordedBy ? fullName(payment.recordedBy) : "",
        date: payment.paidAt ? isoDay(payment.paidAt) : "",
        invoice: payment.invoice?.invoiceNumber ?? ""
      })),
      outstanding,
      ...(family ? { family: family.chosen?.name ?? null, matches: family.chosen ? [] : family.matches, families: family.all } : {}),
      scope: input.scope,
      period: input.period
    };
  }
}
