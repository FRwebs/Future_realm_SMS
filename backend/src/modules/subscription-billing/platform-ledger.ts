import { prisma } from "../../../../src/lib/db/prisma";

/**
 * Every money figure the platform shows about its own invoices, worked out once from one set of rows.
 *
 * They used to be worked out where they were shown, and so disagreed. The Command Center summed invoices
 * **issued this month** and set it beside overdue **of all time**, which read "0 of ₦27,000 invoiced" next to
 * "Overdue ₦36,900" — more owed than had ever been billed. Analytics summed the same owed invoices but added
 * the tax, and showed a third number again (BA-005).
 *
 * The figures here are built from a single query and split in memory, so they cannot contradict each other by
 * construction: overdue is a subset of receivables, and both are subsets of everything ever raised. Each one
 * says what window it covers and whether tax is in it, because that is the part the screens got wrong.
 */

/** Raised and still owed. A draft has not been raised; a cancelled or void one is no longer owed. */
export const OWED_STATUSES = ["PENDING", "SENT", "OVERDUE", "PARTIALLY_PAID"] as const;

/** Every invoice that has actually been raised against a school, paid or not. */
export const RAISED_STATUSES = [...OWED_STATUSES, "PAID"] as const;

export type LedgerFigure = {
  /** Net of tax — the figure the plan's own arithmetic produces. */
  amount: number;
  tax: number;
  /** What the school is actually asked for: amount plus tax. */
  total: number;
  invoices: number;
  schools: number;
};

const EMPTY: LedgerFigure = { amount: 0, tax: 0, total: 0, invoices: 0, schools: 0 };

type Row = {
  schoolId: string;
  amount: unknown;
  taxAmount: unknown;
  status: string;
  dueAt: Date;
  issuedAt: Date;
  school: { billingStatus: string; trialEndsAt: Date | null };
};

const money = (value: unknown) => Math.round(Number(value ?? 0) * 100) / 100;

function sum(rows: Row[]): LedgerFigure {
  if (!rows.length) return { ...EMPTY };
  const amount = money(rows.reduce((total, row) => total + Number(row.amount ?? 0), 0));
  const tax = money(rows.reduce((total, row) => total + Number(row.taxAmount ?? 0), 0));
  return { amount, tax, total: money(amount + tax), invoices: rows.length, schools: new Set(rows.map((row) => row.schoolId)).size };
}

export type PlatformLedger = {
  /** Raised in the window asked for — or ever, where no window was given. */
  invoiced: LedgerFigure;
  /** Raised, still owed and past its due date. All time: a debt does not stop being one when the month turns. */
  overdue: LedgerFigure;
  /** Everything still owed, whether or not it is due yet. Always at least `overdue`. */
  receivables: LedgerFigure;
  /** Money that actually arrived and was reconciled, in the window. Never an invoice — only a reconciled payment counts. */
  collected: { amount: number; payments: number };
  /** What `invoiced` and `collected` cover, for a screen that has to say so beside the figure. */
  window: { from: Date | null; to: Date };
  /** The overdue invoices themselves, for ageing bands — exactly the rows the `overdue` figure is made of. */
  overdueRows: Array<{ schoolId: string; amount: number; tax: number; dueAt: Date }>;
};

/**
 * `from` scopes the two figures that are about activity (what was raised, what came in). The two that are
 * about standing (what is owed, what is late) are always all-time, because that is what being owed money means.
 */
export async function platformLedger(from: Date | null = null, now: Date = new Date()): Promise<PlatformLedger> {
  const [rows, collected] = await Promise.all([
    prisma.platformInvoice.findMany({
      where: { status: { in: [...RAISED_STATUSES] }, school: { deletedAt: null } },
      select: { schoolId: true, amount: true, taxAmount: true, status: true, dueAt: true, issuedAt: true, school: { select: { billingStatus: true, trialEndsAt: true } } },
    }),
    prisma.platformBillingTransaction.aggregate({
      where: { reconciledAt: from ? { gte: from, lte: now } : { not: null } },
      _sum: { amount: true },
      _count: true,
    }),
  ]);

  const owed = rows.filter((row) => (OWED_STATUSES as readonly string[]).includes(row.status));
  /*
   * A school cannot be behind on a bill it is not yet being asked to pay. Invoices raised under the old model
   * carry due dates inside the school's free trial, and counting them as overdue is how two schools on Trial
   * Active appeared in the overdue figures (BA-006). Their due dates are wrong and are a person's to correct;
   * reading them as overdue meanwhile is not.
   */
  const onTrial = (row: Row) => row.school.billingStatus === "TRIAL" && row.school.trialEndsAt !== null && row.school.trialEndsAt.getTime() > now.getTime();
  const late = owed.filter((row) => row.dueAt < now && !onTrial(row));
  return {
    invoiced: sum(from ? rows.filter((row) => row.issuedAt >= from && row.issuedAt <= now) : rows),
    overdue: sum(late),
    receivables: sum(owed),
    collected: { amount: money(collected._sum.amount), payments: collected._count },
    window: { from, to: now },
    overdueRows: late.map((row) => ({ schoolId: row.schoolId, amount: money(row.amount), tax: money(row.taxAmount), dueAt: row.dueAt })),
  };
}
