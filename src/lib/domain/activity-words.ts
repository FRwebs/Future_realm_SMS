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

/**
 * A sheet or a request sent back is not a refusal. The log keeps one action for both, so the feed reads the summary the entry was written
 * with; null where the entry is not a return.
 */
export function returnWords(summary: string): string | null {
  const [what = "", ...rest] = summary.split(" · ");
  if (what === "Score sheet sent back" && rest.length) return `sent the ${rest.join(", ")} score sheet back for rework`;
  if (what === "Returned for rework" && rest.length) return `sent ${rest.join(" · ")} back for rework`;
  return null;
}

/** What was done to a pupil's record, naming the pupil — "enrolled Ada Obi", never "added a student". */
export function studentWords(summary: string, name: string): string {
  const [what = "", second = ""] = summary.split(" · ");
  if (what === "Student enrolled") return `enrolled ${name}`;
  if (what === "Guidance note recorded") return `recorded a guidance note on ${name}`;
  if (what === "Authorised collector added") return `added an authorised collector for ${name}`;
  if (what === "Document recorded") return `recorded a document for ${name}`;
  if (what === "Record change requested" && second) return `asked for a change to ${name}’s ${second.toLowerCase()}`;
  return `added ${name}`;
}
