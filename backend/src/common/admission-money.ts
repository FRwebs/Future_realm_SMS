import { BadRequestException } from "@nestjs/common";
import { AuditAction, type PaymentMethod, Prisma } from "@prisma/client";

import { prisma } from "../../../src/lib/db/prisma";

/**
 * Money taken during admission — the application fee and the acceptance deposit — is school money like any other: a successful payment
 * with its own receipt number, so it is in collections, the cash-up and the ledger the moment it is taken, before there is a student.
 * When the applicant is enrolled the money follows the child: the application fee becomes a paid bill of theirs, and the deposit stands
 * as credit against the first bill raised.
 */

export type AdmissionPurpose = "APPLICATION_FEE" | "DEPOSIT";
export const PURPOSE_LABEL: Record<AdmissionPurpose, string> = { APPLICATION_FEE: "Admission application fee", DEPOSIT: "Admission deposit" };

type Meta = { admissionPurpose?: AdmissionPurpose; applicantFirst?: string; applicantLast?: string; applicationRef?: string; refunded?: number };
const metaOf = (value: unknown) => (value ?? {}) as Meta;

/** Who a payment is from, where there is not yet a student: the applicant, said to be one. */
export function payerOf<S>(payment: { student: S | null; metadata?: unknown }): S {
  if (payment.student) return payment.student;
  const meta = metaOf(payment.metadata);
  return { id: "", userId: null, firstName: meta.applicantFirst ?? "Applicant", middleName: null, lastName: `${meta.applicantLast ?? ""} (applicant)`.trim(), admissionNumber: meta.applicationRef ?? "Applicant", currentClass: null, currentClassId: null, guardians: [] } as unknown as S;
}

export async function recordAdmissionPayment(input: {
  schoolId: string; applicationId: string; purpose: AdmissionPurpose; amount: number; method: PaymentMethod; reference: string; actorId: string | undefined; note?: string;
}) {
  const { schoolId, applicationId, purpose, amount, method, actorId } = input;
  const reference = input.reference.trim();
  if (!(amount > 0)) throw new BadRequestException("Give the amount received. To record that nothing was charged, choose Waived and say why.");
  if (!reference) throw new BadRequestException("Give the teller, transfer or receipt reference — it is how this money is found again.");
  const application = await prisma.admissionApplication.findFirstOrThrow({ where: { id: applicationId, schoolId }, select: { firstName: true, lastName: true, applicationNo: true, registeredStudentId: true } });
  const clash = await prisma.payment.findFirst({ where: { schoolId, OR: [{ reference }, { schoolBankReference: reference }] }, select: { id: true } });
  if (clash) throw new BadRequestException("That reference has already been used for another payment. A reference is how a payment is told apart from another.");
  const school = await prisma.school.findUnique({ where: { id: schoolId }, select: { currency: true } });
  const count = await prisma.payment.count({ where: { schoolId, admissionApplicationId: { not: null } } });
  const receiptNumber = `ADM-${new Date().getFullYear()}-${String(count + 1).padStart(5, "0")}`;
  const payment = await prisma.payment.create({
    data: {
      schoolId, admissionApplicationId: applicationId, studentId: application.registeredStudentId, recordedById: actorId, reference, schoolBankReference: reference, receiptNumber,
      amount, currency: school?.currency ?? "NGN", status: "SUCCESS", method, paidAt: new Date(), verifiedAt: new Date(),
      metadata: { admissionPurpose: purpose, applicantFirst: application.firstName, applicantLast: application.lastName, applicationRef: application.applicationNo, note: input.note || PURPOSE_LABEL[purpose] } as Prisma.InputJsonValue
    }
  });
  await prisma.auditLog.create({ data: { schoolId, actorId, action: AuditAction.PAYMENT, entityType: "Payment", entityId: payment.id, metadata: { summary: `${PURPOSE_LABEL[purpose]} received · ${application.firstName} ${application.lastName} · ${amount}`, reference, receiptNumber } } });
  return { id: payment.id, receiptNumber };
}

/**
 * Puts any admission deposit a child still has to their credit against one bill. What is more than the bill stays as credit for the next.
 */
export async function applyAdmissionCredit(schoolId: string, invoiceId: string) {
  const invoice = await prisma.invoice.findFirst({ where: { id: invoiceId, schoolId }, select: { id: true, studentId: true, balance: true, status: true } });
  if (!invoice || invoice.status === "VOID" || Number(invoice.balance) <= 0) return 0;
  const deposits = await prisma.payment.findMany({
    where: { schoolId, studentId: invoice.studentId, admissionApplicationId: { not: null }, status: "SUCCESS", isReversed: false },
    include: { allocations: { select: { amount: true } } }, orderBy: { paidAt: "asc" }
  });
  let owed = Number(invoice.balance);
  let applied = 0;
  for (const deposit of deposits) {
    if (metaOf(deposit.metadata).admissionPurpose !== "DEPOSIT" || owed <= 0) continue;
    // What has been refunded to the family is no longer theirs to spend on a bill.
    const left = Number(deposit.amount) - deposit.allocations.reduce((sum, row) => sum + Number(row.amount), 0) - Number(metaOf(deposit.metadata).refunded ?? 0);
    const portion = Math.round(Math.min(left, owed) * 100) / 100;
    if (portion <= 0) continue;
    owed = Math.round((owed - portion) * 100) / 100;
    applied += portion;
    await prisma.$transaction([
      prisma.paymentAllocation.create({ data: { schoolId, paymentId: deposit.id, invoiceId, amount: portion, metadata: { source: "admission deposit" } } }),
      prisma.invoice.update({ where: { id: invoiceId }, data: { balance: owed, status: owed <= 0 ? "PAID" : "PARTIALLY_PAID" } }),
      ...(deposit.invoiceId ? [] : [prisma.payment.update({ where: { id: deposit.id }, data: { invoiceId } })])
    ]);
  }
  return applied;
}

/** The applicant is now a student: their money moves with them, the application fee as a settled bill and the deposit as credit. */
export async function moveAdmissionMoney(schoolId: string, applicationId: string, studentId: string, actorId: string | undefined) {
  const payments = await prisma.payment.findMany({ where: { schoolId, admissionApplicationId: applicationId } });
  if (!payments.length) return;
  await prisma.payment.updateMany({ where: { schoolId, admissionApplicationId: applicationId }, data: { studentId } });
  const student = await prisma.student.findFirstOrThrow({ where: { id: studentId, schoolId }, select: { currentClassId: true, currentSessionId: true } });
  const term = await prisma.term.findFirst({ where: { schoolId, isCurrent: true }, select: { id: true } });
  for (const [index, payment] of payments.entries()) {
    if (metaOf(payment.metadata).admissionPurpose !== "APPLICATION_FEE" || payment.status !== "SUCCESS" || payment.isReversed || payment.invoiceId) continue;
    const invoice = await prisma.invoice.create({
      data: {
        schoolId, studentId, classId: student.currentClassId, academicSessionId: student.currentSessionId, termId: term?.id ?? null, createdById: actorId,
        invoiceNumber: `INV-ADM-${payment.receiptNumber?.slice(4) ?? `${Date.now()}${index}`}`, issuedOn: payment.paidAt ?? new Date(), dueOn: payment.paidAt ?? new Date(),
        subtotal: payment.amount, discount: 0, fine: 0, total: payment.amount, balance: 0, status: "PAID",
        items: { create: [{ description: PURPOSE_LABEL.APPLICATION_FEE, amount: payment.amount, quantity: 1 }] }
      }
    });
    await prisma.$transaction([
      prisma.payment.update({ where: { id: payment.id }, data: { invoiceId: invoice.id } }),
      prisma.paymentAllocation.create({ data: { schoolId, paymentId: payment.id, invoiceId: invoice.id, amount: payment.amount } }),
      prisma.receipt.create({ data: { schoolId, invoiceId: invoice.id, paymentId: payment.id, issuedById: actorId, receiptNumber: payment.receiptNumber!, amount: payment.amount, currency: payment.currency, issuedAt: payment.paidAt ?? new Date(), metadata: { paymentReference: payment.reference } } })
    ]);
  }
  // A bill already raised for the new student takes the deposit at once; otherwise it waits for the first one.
  const open = await prisma.invoice.findMany({ where: { schoolId, studentId, status: { notIn: ["VOID", "PAID"] }, balance: { gt: 0 } }, orderBy: { issuedOn: "asc" }, select: { id: true } });
  for (const invoice of open) await applyAdmissionCredit(schoolId, invoice.id);
}

/**
 * Admission money taken before there is a bill for it, since a date. Once the child is enrolled it sits on an invoice and is counted
 * there, so only what is still unbilled is added. One figure, read by the Command Center and by Collections, so the two never differ by it.
 */
export async function unbilledAdmissionMoney(schoolId: string, since: Date | null | undefined): Promise<number> {
  const found = await prisma.payment.aggregate({
    where: { schoolId, status: "SUCCESS", isReversed: false, invoiceId: null, admissionApplicationId: { not: null }, ...(since ? { paidAt: { gte: since } } : {}) },
    _sum: { amount: true },
  });
  return Number(found._sum.amount ?? 0);
}
