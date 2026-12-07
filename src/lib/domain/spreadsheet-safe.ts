/**
 * One cell of a CSV, safe to open in a spreadsheet.
 *
 * A spreadsheet runs a cell that begins with =, +, -, @, a tab or a return as a formula, and much of what a school exports was typed by
 * somebody else — an address, a previous school, a payment reference. Such a cell is written with a leading apostrophe, which a
 * spreadsheet reads as "this is text". A plain number (a negative balance, a +234 phone number) is left as it is.
 */
export function safeCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  if (!/^[=+\-@\t\r]/.test(text) || text === "-" || /^[+-]?[\d,]+(\.\d+)?%?$/.test(text)) return text;
  return `'${text}`;
}
