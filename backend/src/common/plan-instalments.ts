import { instalmentsOwed } from "../../../src/lib/domain/instalments";

type Item = { id: string; dueOn: Date; amount: unknown; paidAmount: unknown; status: string };

/** A plan's instalments as they stand today. A plan not tied to a bill keeps what was written on it. */
export function planItems<T extends Item>(items: T[], balance: unknown) {
  const ordered = [...items].sort((a, b) => a.dueOn.getTime() - b.dueOn.getTime());
  if (balance === null || balance === undefined) return ordered.map((item) => ({ ...item, amount: Number(item.amount), paidAmount: Number(item.paidAmount) }));
  const owed = instalmentsOwed(ordered.map((item) => Number(item.amount)), Number(balance));
  return ordered.map((item, index) => ({ ...item, amount: owed[index]!.amount, paidAmount: owed[index]!.paid, status: item.status === "CANCELLED" ? item.status : owed[index]!.status }));
}
