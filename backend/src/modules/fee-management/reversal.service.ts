import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditAction } from "@prisma/client";
import { z } from "zod";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { getInvoiceStatus, toMoney } from "../../../../src/lib/domain/finance";
import { peopleHolding, sayWhoDecides } from "../../common/who-decides";
import { assertMayDecideOwn } from "../../common/self-approval";
import { notifyGuardian } from "../guardian-management/guardians.shared";
import { ConfigStore } from "../staff-access/staff-access.shared";
import { fullName, num } from "./fees.shared";

/**
 * A payment is never edited. A wrong one is reversed and money paid over is refunded — each asked for with a reason, decided by
 * somebody else, recorded with its own number, told to the family and written to the audit log.
 */

export type MoneyRequest = {
  paymentId: string;
  kind: "REVERSAL" | "REFUND";
  amount: number;
  reason: string;
  requestedById: string;
  requestedAt: string;
  status: "PENDING" | "APPROVED" | "DECLINED";
  decidedAt?: string; decidedById?: string;
  note?: string;
  number?: string;
};

const DECIDERS = ["SCHOOL_OWNER", "PROPRIETOR", "PRINCIPAL", "SUPER_ADMIN"];
const askSchema = z.object({ kind: z.enum(["REVERSAL", "REFUND"]).default("REVERSAL"), amount: z.preprocess((value) => (value === "" || value === null ? undefined : value), z.coerce.number().positive().optional()), reason: z.string().trim().min(8, "Say what is wrong, in a sentence.") });
const decideSchema = z.object({ decision: z.enum(["approve", "decline"]), note: z.string().trim().optional() });
const naira = (value: number) => `₦${value.toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

const store = (schoolId: string) => new ConfigStore(schoolId, "payment-reversal");

/** Every reversal or refund asked for, with the child and receipt it is about: read by the Approvals queue and the family's page. */
export async function reversalRequests(schoolId: string) {
  const rows = await store(schoolId).list<MoneyRequest>();
  const payments = rows.length ? await prisma.payment.findMany({ where: { schoolId, id: { in: rows.map((row) => row.data.paymentId) } }, select: { id: true, receiptNumber: true, student: { select: { firstName: true, lastName: true } }, receipts: { select: { receiptNumber: true } } } }) : [];
  return rows.map((row) => {
    const payment = payments.find((entry) => entry.id === row.data.paymentId);
    return { ...row.data, code: row.code ?? row.id, receipt: payment?.receipts[0]?.receiptNumber ?? payment?.receiptNumber ?? "—", student: payment?.student ? fullName(payment.student) : "A child" };
  });
}

@Injectable()
export class ReversalService {
  private async payment(schoolId: string, paymentId: string) {
    const payment = await prisma.payment.findFirst({
      where: { schoolId, id: paymentId },
      include: { allocations: true, receipts: { select: { receiptNumber: true } }, student: { include: { guardians: { orderBy: { isPrimary: "desc" } } } } }
    });
    if (!payment) throw new NotFoundException("That payment does not exist.");
    return payment;
  }

  /** What of a payment is not set against any bill, less what has already been handed back. */
  private overpaid(payment: { amount: unknown; invoiceId: string | null; allocations: Array<{ amount: unknown }>; metadata: unknown }) {
    const set = payment.allocations.length ? payment.allocations.reduce((sum, row) => sum + num(row.amount as never), 0) : payment.invoiceId ? num(payment.amount as never) : 0;
    const back = Number((payment.metadata as { refunded?: number } | null)?.refunded ?? 0);
    return toMoney(Math.max(0, num(payment.amount as never) - set - back));
  }

  async list(session: SessionPayload) {
    const rows = await store(session.schoolId).list<MoneyRequest>();
    const payments = await prisma.payment.findMany({ where: { schoolId: session.schoolId, id: { in: rows.map((row) => row.data.paymentId) } }, select: { id: true, receiptNumber: true, amount: true, student: { select: { firstName: true, lastName: true } }, receipts: { select: { receiptNumber: true } } } });
    const people = new Map((await prisma.user.findMany({ where: { id: { in: rows.map((row) => row.data.requestedById) } }, select: { id: true, firstName: true, lastName: true } })).map((user) => [user.id, fullName(user)]));
    const others = await prisma.user.count({ where: { schoolId: session.schoolId, isActive: true, deletedAt: null, id: { not: session.userId }, role: { in: ["SCHOOL_OWNER", "PROPRIETOR", "PRINCIPAL"] } } });
    return {
      items: rows.map((row) => {
        const payment = payments.find((entry) => entry.id === row.data.paymentId);
        return { id: row.id, code: row.code ?? row.id, ...row.data, receipt: payment?.receipts[0]?.receiptNumber ?? payment?.receiptNumber ?? "—", student: payment?.student ? fullName(payment.student) : "—", requestedBy: people.get(row.data.requestedById) ?? "A member of staff", yours: row.data.requestedById === session.userId, canDecide: DECIDERS.includes(session.role) && (row.data.requestedById !== session.userId || others === 0) };
      }),
      mayDecide: DECIDERS.includes(session.role)
    };
  }

  /** Who can decide a reversal or refund this person asks for. Changes nothing. */
  async preview(session: SessionPayload) {
    return sayWhoDecides(session.schoolId, await peopleHolding(session.schoolId, DECIDERS.filter((role) => role !== "SUPER_ADMIN"), session.userId));
  }

  async ask(session: SessionPayload, paymentId: string, body: unknown) {
    const input = askSchema.parse(body);
    const payment = await this.payment(session.schoolId, paymentId);
    if (payment.status !== "SUCCESS" || payment.isReversed) throw new BadRequestException("Only a payment that stands can be reversed or refunded.");
    const waiting = (await store(session.schoolId).list<MoneyRequest>()).find((row) => row.data.paymentId === paymentId && row.data.status === "PENDING");
    if (waiting) throw new BadRequestException("A request on this payment is already waiting for a decision.");
    const spare = this.overpaid(payment);
    const amount = input.kind === "REVERSAL" ? num(payment.amount) : input.amount ?? spare;
    if (input.kind === "REFUND" && (spare <= 0 || amount > spare)) {
      throw new BadRequestException(spare <= 0 ? "Nothing was paid over on this receipt — it is all set against a bill. If it was recorded wrongly, reverse it." : `Only ${naira(spare)} of this receipt is over what was billed.`);
    }
    const code = `${paymentId}:${Date.now()}`;
    await store(session.schoolId).put(code, code, { paymentId, kind: input.kind, amount, reason: input.reason, requestedById: session.userId, requestedAt: new Date().toISOString(), status: "PENDING" } satisfies MoneyRequest);
    await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action: AuditAction.CREATE, entityType: "Payment", entityId: paymentId, metadata: { summary: `${input.kind === "REVERSAL" ? "Reversal" : "Refund"} requested · ${naira(amount)}`, reason: input.reason } } });
    const deciders = await prisma.user.findMany({ where: { schoolId: session.schoolId, isActive: true, deletedAt: null, id: { not: session.userId }, role: { in: ["SCHOOL_OWNER", "PROPRIETOR", "PRINCIPAL"] } }, select: { id: true } });
    if (deciders.length) await prisma.notificationLog.createMany({ data: deciders.map((user) => ({ schoolId: session.schoolId, userId: user.id, channel: "IN_APP" as const, title: `A payment ${input.kind === "REVERSAL" ? "reversal" : "refund"} is waiting for you`, body: `${naira(amount)} · ${input.reason}`, status: "SENT" as const, sentAt: new Date(), metadata: { link: "/fee-management/reversals" } })) });
    return { code, waiting: true };
  }

  async decide(session: SessionPayload, code: string, body: unknown) {
    const input = decideSchema.parse(body);
    const item = await store(session.schoolId).get<MoneyRequest>(code);
    if (!item) throw new NotFoundException("That request does not exist.");
    const request = item.data;
    if (request.status !== "PENDING") throw new BadRequestException("That request has already been decided.");
    // Whoever asked may always take their own request back; deciding it is somebody else's.
    if (input.decision === "decline" && request.requestedById === session.userId) {
      await store(session.schoolId).put(code, code, { ...request, status: "DECLINED", decidedById: session.userId, decidedAt: new Date().toISOString(), note: `Withdrawn${input.note ? ` · ${input.note}` : ""}` } satisfies MoneyRequest);
      await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action: AuditAction.UPDATE, entityType: "MoneyRequest", entityId: code, metadata: { summary: `${request.kind === "REVERSAL" ? "Reversal" : "Refund"} request withdrawn`, reason: input.note ?? "" } } });
      return { state: "Withdrawn" };
    }
    if (!DECIDERS.includes(session.role)) throw new ForbiddenException("A reversal or refund is decided by the Proprietor or the Principal.");
    const own = request.requestedById === session.userId
      ? await assertMayDecideOwn(session.schoolId, (await prisma.user.count({ where: { schoolId: session.schoolId, isActive: true, deletedAt: null, id: { not: session.userId }, role: { in: ["SCHOOL_OWNER", "PROPRIETOR", "PRINCIPAL"] } } })) > 0, "You asked for this")
      : null;
    if (input.decision === "decline") {
      if ((input.note?.length ?? 0) < 4) throw new BadRequestException("Say why it is declined — the person who asked is told.");
      await store(session.schoolId).put(code, code, { ...request, status: "DECLINED", decidedById: session.userId, decidedAt: new Date().toISOString(), note: input.note } satisfies MoneyRequest);
      await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action: AuditAction.REJECT, entityType: "Payment", entityId: request.paymentId, metadata: { summary: `${request.kind === "REVERSAL" ? "Reversal" : "Refund"} declined`, reason: input.note } } });
      return { state: "Declined" };
    }

    const payment = await this.payment(session.schoolId, request.paymentId);
    if (payment.status !== "SUCCESS" || payment.isReversed) throw new BadRequestException("That payment no longer stands.");
    const original = payment.receipts[0]?.receiptNumber ?? payment.receiptNumber ?? payment.reference;
    const number = `${request.kind === "REVERSAL" ? "REV" : "RFD"}-${original}`;
    if (request.kind === "REVERSAL") {
      // Each bill the money was set against owes it again.
      const set = payment.allocations.length ? payment.allocations.map((row) => ({ invoiceId: row.invoiceId, amount: num(row.amount) })) : payment.invoiceId ? [{ invoiceId: payment.invoiceId, amount: num(payment.amount) }] : [];
      await prisma.$transaction(async (tx) => {
        for (const part of set) {
          if (!part.invoiceId) continue;
          const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: part.invoiceId } });
          const balance = toMoney(num(invoice.balance) + part.amount);
          await tx.invoice.update({ where: { id: invoice.id }, data: { balance, status: getInvoiceStatus(num(invoice.total), balance, invoice.dueOn) } });
          await tx.invoiceAdjustment.create({ data: { schoolId: session.schoolId, invoiceId: invoice.id, appliedById: request.requestedById, approvedById: session.userId, type: "REVERSAL", valueType: "FIXED", value: part.amount, amount: part.amount, reason: request.reason, metadata: { paymentId: payment.id, reversalNumber: number } } });
        }
        await tx.payment.update({ where: { id: payment.id }, data: { status: "REVERSED", isReversed: true, reversalReason: request.reason, reversedById: session.userId, reversedAt: new Date() } });
      });
    } else {
      if (request.amount > this.overpaid(payment)) throw new BadRequestException("Less than that is over what was billed now.");
      const metadata = (payment.metadata ?? {}) as Record<string, unknown>;
      await prisma.payment.update({ where: { id: payment.id }, data: { metadata: { ...metadata, refunded: toMoney(Number(metadata.refunded ?? 0) + request.amount), refundNumber: number } } });
    }
    await store(session.schoolId).put(code, code, { ...request, status: "APPROVED", decidedById: session.userId, decidedAt: new Date().toISOString(), note: input.note, number } satisfies MoneyRequest);
    await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action: AuditAction.APPROVE, entityType: "Payment", entityId: payment.id, metadata: { summary: `${request.kind === "REVERSAL" ? "Payment reversed" : "Refund approved"} · ${number} · ${naira(request.amount)}${own ? ` · ${own}` : ""}`, reason: request.reason } } });
    const guardian = payment.student?.guardians[0]?.guardianId;
    if (guardian) {
      await notifyGuardian(session.schoolId, guardian, request.kind === "REVERSAL" ? "A payment was reversed" : "A refund was approved", request.kind === "REVERSAL" ? `Receipt ${original} for ${naira(num(payment.amount))} was reversed (${number}). What it paid is owed again. Ask the bursary if you have a question about it.` : `${naira(request.amount)} paid over on receipt ${original} is to be refunded (${number}). Ask the bursary if you have a question about it.`, ["In-app", "SMS"]);
    }
    return { state: "Approved", number };
  }
}
