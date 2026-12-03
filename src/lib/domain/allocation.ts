/**
 * A shopping list for families and a fee structure share a table. This is what tells them apart: a fee structure carries a bursary
 * reference or the classes it charges, has been billed from, or holds lines that are plainly fees. A list holds none of those, and
 * only a list is shown under Allocations or sent to families as things to buy.
 */
const FEE_LINES = new Set(["TUITION", "DEVELOPMENT_LEVY", "EXAM_FEE", "ICT_FEE", "PTA_FEE"]);

export function isFeeStructureRecord(record: { ref?: string | null; levels?: number; invoices?: number; items: Array<{ componentType: string }> }): boolean {
  return Boolean(record.ref) || (record.levels ?? 0) > 0 || (record.invoices ?? 0) > 0 || record.items.some((item) => FEE_LINES.has(item.componentType));
}
