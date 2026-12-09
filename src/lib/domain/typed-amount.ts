/**
 * A sum of money as a person writes it: "5000", "₦5,000", "5,000.50". Anything else is not read as some other figure — a minus stays a
 * minus, "8,5" is not 85, and an empty box is no amount at all.
 */
export function typedAmount(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = String(value ?? "").replace(/[₦\s]/g, "");
  return /^-?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(text) ? Number(text.replace(/,/g, "")) : null;
}

/** Why a named line's amount cannot be saved, in words — or null when it can. */
export function lineAmountProblem(name: string, value: unknown): string | null {
  const amount = typedAmount(value);
  if (amount === null) return String(value ?? "").trim() ? `“${name}”: write the amount as a number, like 5000.` : `“${name}” has no amount. Type one, or 0 if it is free.`;
  return amount < 0 ? `“${name}” cannot be less than ₦0.` : null;
}
