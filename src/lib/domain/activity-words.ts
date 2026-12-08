/**
 * What a money entry in the audit log says in the activity feed — whose money and how much, never "a payment on a payment".
 * Read from the summary the entry was written with, and the child where one is known; null where the summary is not one of these.
 */
export function moneyWords(summary: string, child?: string | null): string | null {
  const [what = "", second = "", third = ""] = summary.split(" · ");
  const on = child ? ` on ${child}’s payment` : "";
  if (what === "Payment recorded" && third) return `recorded ${third} from ${second}’s family`;
  if (what === "Reversal requested" || what === "Refund requested") return `asked for a ${what.split(" ")[0]!.toLowerCase()} of ${second}${on}`;
  if (what === "Reversal declined" || what === "Refund declined") return `declined a ${what.split(" ")[0]!.toLowerCase()} request${on}`;
  if (what === "Payment reversed" && third) return `approved the reversal of ${third}${on}`;
  if (what === "Refund approved" && third) return `approved a refund of ${third}${on}`;
  return null;
}

/** A payment that came in, named by the child it was for. */
export const paymentWords = (amount: number, child?: string | null) => `recorded ₦${amount.toLocaleString("en-NG", { maximumFractionDigits: 2 })}${child ? ` from ${child}’s family` : ""}`;
