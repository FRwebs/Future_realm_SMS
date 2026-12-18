/**
 * What is left on each instalment of a plan, worked out from what the bill still owes: money paid goes to the earliest instalment first,
 * and anything the plan does not cover falls on the last. What is left on them always adds up to the balance.
 */
export type InstalmentState = { amount: number; paid: number; status: "PAID" | "PARTIALLY_PAID" | "PENDING" };

const money = (value: number) => Math.round(value * 100) / 100;

/** `amounts` in the order they fall due. */
export function instalmentsOwed(amounts: number[], balance: number): InstalmentState[] {
  let owed = Math.max(0, money(balance));
  const left = amounts.map(() => 0);
  // Counted back from the last, so that what has been paid comes off the front.
  for (let index = amounts.length - 1; index >= 0; index -= 1) {
    left[index] = Math.min(amounts[index]!, owed);
    owed = money(owed - left[index]!);
  }
  if (owed > 0 && left.length) left[left.length - 1] = money(left[left.length - 1]! + owed);
  return amounts.map((scheduled, index) => {
    const amount = Math.max(scheduled, left[index]!);
    const paid = money(amount - left[index]!);
    return { amount, paid, status: left[index] === 0 ? "PAID" : paid > 0 ? "PARTIALLY_PAID" : "PENDING" };
  });
}

/**
 * How an instalment stands today, for the family and for the school alike.
 *
 * Lateness is the due date against today, never a stored status: `instalmentsOwed` recomputes every
 * instalment from what the bill still owes and only ever returns PAID, PARTIALLY_PAID or PENDING, and
 * nothing in the system ever writes OVERDUE onto an instalment. A screen that asked for that status
 * read "Due" on an instalment months late — which is what the school's own collections screen did while
 * the family's screen, which judged by the date, correctly said "Overdue". The bursar, the one person
 * who has to chase it, was the one who could not see it.
 */
export type InstalmentStanding = "Paid" | "Cancelled" | "Overdue" | "Due";

/** `dueOn` and `today` as ISO days (`YYYY-MM-DD`), so they compare as text. */
export function instalmentStanding(status: string, dueOn: string, today: string): InstalmentStanding {
  if (status === "PAID") return "Paid";
  if (status === "CANCELLED") return "Cancelled";
  return dueOn.slice(0, 10) < today.slice(0, 10) ? "Overdue" : "Due";
}

/** The one colour each standing carries, so the same instalment never looks calmer on one screen than another. */
export const INSTALMENT_TONE: Record<InstalmentStanding, "positive" | "neutral" | "negative" | "attention"> = {
  Paid: "positive",
  Cancelled: "neutral",
  Overdue: "negative",
  Due: "attention",
};
