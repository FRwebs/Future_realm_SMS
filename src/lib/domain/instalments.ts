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
