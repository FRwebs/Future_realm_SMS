import { getInvoiceStatus, toMoney } from "../../../src/lib/domain/finance";
import { prisma } from "../../../src/lib/db/prisma";
import { applyAdmissionCredit } from "./admission-money";

/**
 * A discount, waiver, scholarship or surcharge that is meant to run — "This session" or "Until I remove it" — is put on each later fee
 * bill of the same child as it is raised, until somebody stops it. One that was reversed or stopped goes no further.
 */

export type AdjustmentMeta = {
  appliesTo?: string;
  item?: string;
  duration?: string;
  /** The first adjustment of the run, on each copy a later bill carries. */
  carriedFrom?: string;
  ended?: { at: string; by: string; reason: string };
  reversed?: { at: string; by: string; reason: string };
};

export const adjustmentMeta = (value: unknown) => (value ?? {}) as AdjustmentMeta;
export const runsOn = (meta: AdjustmentMeta) => meta.duration === "This session" || meta.duration === "Until I remove it";

async function carryStandingAdjustments(schoolId: string, invoiceId: string, actorId: string | undefined) {
  const bill = await prisma.invoice.findFirst({
    where: { id: invoiceId, schoolId },
    select: { id: true, studentId: true, termId: true, academicSessionId: true, feeStructureId: true, status: true },
  });
  // Only a term's fee bill carries a standing adjustment: not a draft, and not a one-off charge for a trip or a form.
  if (!bill?.feeStructureId || !bill.termId || bill.status === "DRAFT" || bill.status === "VOID") return;
  const earlier = await prisma.invoiceAdjustment.findMany({
    where: { schoolId, invoice: { studentId: bill.studentId, id: { not: bill.id }, status: { not: "VOID" } } },
    include: { invoice: { select: { termId: true, academicSessionId: true } } },
    orderBy: { createdAt: "asc" },
  });
  for (const source of earlier) {
    const meta = adjustmentMeta(source.metadata);
    if (meta.carriedFrom || meta.ended || meta.reversed || !runsOn(meta) || source.type === "WRITE_OFF") continue;
    if (meta.duration === "This session" && source.invoice.academicSessionId !== bill.academicSessionId) continue;
    // Once a term: not again on the term it was given in, nor on a second bill of a term that already has it.
    if (source.invoice.termId === bill.termId) continue;
    if (earlier.some((row) => adjustmentMeta(row.metadata).carriedFrom === source.id && row.invoice.termId === bill.termId)) continue;

    const fresh = await prisma.invoice.findUniqueOrThrow({ where: { id: bill.id } });
    const fine = source.type === "FINE";
    const asked = source.valueType === "PERCENTAGE" ? (Number(fresh.total) * Number(source.value)) / 100 : Number(source.value);
    const amount = toMoney(fine ? asked : Math.min(asked, Number(fresh.balance)));
    if (amount <= 0) continue;
    const total = toMoney(Number(fresh.total) + (fine ? amount : -amount));
    const balance = toMoney(Number(fresh.balance) + (fine ? amount : -amount));
    await prisma.$transaction([
      prisma.invoiceAdjustment.create({
        data: { schoolId, invoiceId: bill.id, appliedById: actorId, approvedById: source.approvedById, type: source.type, valueType: source.valueType, value: source.value, amount, reason: source.reason, metadata: { ...meta, carriedFrom: source.id } },
      }),
      prisma.invoice.update({
        where: { id: bill.id },
        data: { ...(fine ? { fine: toMoney(Number(fresh.fine) + amount) } : { discount: toMoney(Number(fresh.discount) + amount) }), total, balance, status: getInvoiceStatus(total, balance, fresh.dueOn) },
      }),
    ]);
  }
}

/** Everything a bill picks up the moment it is raised: the child's standing adjustments, then any credit the school is holding. */
export async function settleNewBill(schoolId: string, invoiceId: string, actorId: string | undefined) {
  await carryStandingAdjustments(schoolId, invoiceId, actorId);
  await applyAdmissionCredit(schoolId, invoiceId, actorId);
}
