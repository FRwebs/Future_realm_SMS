import { cardPaperOf } from "@/lib/domain/card-paper";
import { naira } from "@/lib/modules/live/m10-forms";
import type { InvoiceDoc } from "@/lib/modules/live/m11-types";
import type { ReceiptDoc, StructureDetail } from "@/lib/modules/live/m10-types";
import type { CardView } from "@/lib/modules/live/m6-types";
import type { DocumentSpec, DrawerSpec, PanelTone } from "@/lib/modules/panels";
import { formatDay } from "@/lib/date-format";

/**
 * The documents the school hands over — a report card, a receipt, a fee schedule, an invoice — as data.
 *
 * The mockup opens each in a modal over the page it was opened from, and prints the same paper. These
 * builders make that paper once; the modal and the print page both draw it, so they cannot differ.
 */

export type DocumentKind = "card" | "receipt" | "structure" | "invoice";

/** Where a document's spec is read from when its modal opens. */
export const documentUrl = (kind: DocumentKind, id: string, query: Record<string, string | undefined> = {}) => {
  const params = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => Boolean(entry[1])));
  return `/documents/${kind}/${encodeURIComponent(id)}${params.toString() ? `?${params.toString()}` : ""}`;
};

/** A trigger that opens a document in its modal. */
export const documentDrawer = (kind: DocumentKind, id: string, o: { title: string; kicker?: string; query?: Record<string, string | undefined> }): DrawerSpec => ({
  mode: "document",
  kicker: o.kicker,
  title: o.title,
  load: documentUrl(kind, id, o.query),
});

const day = (iso: string | null | undefined) => (iso ? formatDay(new Date(iso), { day: "numeric", month: "long", year: "numeric" }) : "—");

/* ───────────────────────── the report card ───────────────────────── */

/** The card as a family holds it (see lib/domain/card-paper), with dates written the way this person reads them. */
export const cardPaper = (view: CardView): DocumentSpec => cardPaperOf(view, day);

/* ───────────────────────── a receipt ───────────────────────── */

/** A reprint is stamped DUPLICATE on the paper itself — the original stays the only payment recorded. */
export function receiptPaper(receipt: ReceiptDoc, duplicate: boolean): DocumentSpec {
  return {
    heading: "Receipt preview",
    state: duplicate ? { label: "Duplicate", tone: "attention" } : { label: "Receipt issued", tone: "positive" },
    meta: `${receipt.ref} · ${receipt.student} · ${naira(receipt.paid)}`,
    letterhead: { name: receipt.school.name, place: receipt.school.address, contact: [receipt.school.phone, receipt.school.email].filter(Boolean).join(" · ") },
    kicker: duplicate ? "DUPLICATE RECEIPT" : "OFFICIAL RECEIPT",
    title: `Receipt ${receipt.ref}`,
    ref: `${day(receipt.date)}${receipt.term ? ` · ${receipt.term}` : ""}`,
    stamp: duplicate ? { text: "DUPLICATE", tone: "negative" } : undefined,
    idents: [
      ["Received from", receipt.payer],
      ["On behalf of", receipt.student],
      ["Admission number", receipt.adm],
      ["Class / arm", receipt.arm],
      ["Payment mode", receipt.mode],
      ["Reference", receipt.bankRef || "—"],
      ["Date received", day(receipt.date)],
      ["Received by", `${receipt.by} · Bursary`],
    ],
    tables: [
      {
        heads: [{ label: "Fee item", align: "left" }, { label: "Billed" }, { label: "Previously paid" }, { label: "This payment" }, { label: "Balance" }],
        rows: receipt.items.map((item) => [item.label, { text: naira(item.billed), mono: true }, { text: naira(item.previously), mono: true }, { text: naira(item.applied), mono: true, bold: true, tone: "positive" as const }, { text: naira(item.balance), mono: true, tone: item.balance > 0 ? ("attention" as const) : ("positive" as const) }]),
      },
    ],
    totals: [
      { label: "Billed this term", sub: receipt.invoice ?? `${receipt.items.length} fee items`, value: naira(receipt.billed), },
      { label: "This payment", value: naira(receipt.paid), tone: "positive" },
      { label: "Paid to date", sub: "Including this payment", value: naira(receipt.paidToDate), },
      { label: "Still outstanding", sub: receipt.balance ? receipt.ageing : "Settled in full", value: naira(receipt.balance), tone: receipt.balance ? "attention" : "positive" },
    ],
    blocks: [
      {
        label: "Note",
        by: `Issued by ${receipt.by} · ${day(receipt.date)}`,
        body: receipt.balance ? `Thank you. A balance of ${naira(receipt.balance)} remains on this account${receipt.term ? ` for ${receipt.term}` : ""}. Payment may be made by transfer, card, POS or at the bursary.` : `Thank you. This account is settled in full${receipt.term ? ` for ${receipt.term}` : ""}.`,
      },
    ],
    footNote: duplicate ? "DUPLICATE — this is a reprint of a receipt already issued. The original remains the only payment recorded." : "A receipt is a record of money received. It is never edited — a mistake is corrected by a named reversal. Keep it until the end of the session.",
    footRef: `Receipt ${receipt.ref}\n${receipt.school.name}`,
    note: receipt.balance ? `${naira(receipt.balance)} still outstanding on this account.` : "This account is settled in full.",
    acts: [{ label: "Open the family", href: "/parents-guardians/guardians" }, { label: "Print", print: true, primary: true }],
  };
}

/* ───────────────────────── a fee schedule ───────────────────────── */

/** A fee structure as a family would read it: the classes, and every line with its price. */
export function structurePaper(structure: StructureDetail, school: { name: string; place?: string; contact?: string }): DocumentSpec {
  const groups = ["Termly", "Sessional", "Once"].map((freq) => ({ freq, items: structure.items.filter((item) => item.freq === freq) })).filter((group) => group.items.length);
  return {
    heading: "Fee schedule preview",
    state: { label: structure.state, tone: structure.state === "Published" ? "positive" : structure.state === "Draft" ? "attention" : "neutral" },
    meta: `${structure.name} · ${structure.ref}`,
    letterhead: school,
    kicker: "FEE SCHEDULE",
    title: structure.name,
    ref: `${structure.ref}${structure.termLabel ? ` · ${structure.termLabel}` : ""}`,
    stamp: structure.state === "Draft" ? { text: "DRAFT", tone: "attention" } : undefined,
    idents: [
      ["Structure", structure.name],
      ["Reference", structure.ref],
      ["For", structure.classes.join(", ") || "Classes to be confirmed"],
      ["Term", structure.termLabel ?? "—"],
    ],
    tables: groups.map((group) => ({
      title: group.freq,
      heads: [{ label: group.freq === "Termly" ? "Charged each term" : group.freq === "Sessional" ? "Charged once a session" : "Charged once", align: "left" as const }, { label: "Type", align: "left" as const }, { label: "Amount" }],
      rows: group.items.map((item) => [item.name, { text: item.type, tone: "neutral" as const }, { text: naira(item.amount), mono: true, bold: true }]),
    })),
    totals: [
      { label: "Compulsory each term", sub: "Mandatory items only", value: naira(structure.termly), tone: "positive" },
      { label: "Every item, each term", sub: "If every optional item is taken", value: naira(structure.termlyAll), },
      { label: "Charged once a session", sub: "Sessional items", value: naira(structure.sessional), },
      { label: "Classes", sub: structure.classes.slice(0, 3).join(", "), value: String(structure.classes.length), },
    ],
    blocks: structure.rules.length ? [{ label: "What is deducted from this", body: structure.rules.map((rule) => `${rule.name} (${rule.appliesTo})`).join(". ") + ".", by: "Applied automatically at invoice time" }] : undefined,
    footNote: "An optional item is billed only to the families who elect it. Discounts and concessions appear as their own line on the invoice.",
    footRef: `${structure.ref}\n${school.name}`,
    note: structure.state === "Published" ? "Published — invoices have been generated on it." : "Draft — nobody has been billed on it yet.",
    acts: [{ label: "Back to the structure", href: `/fee-management/structures/${structure.id}` }, { label: "Print", print: true, primary: true }],
  };
}

/* ───────────────────────── an invoice ───────────────────────── */

/** An invoice: who issued it, who it is for, what each line is, the VAT, and every payment against it. */
export function invoicePaper(invoice: InvoiceDoc): DocumentSpec {
  const paid = invoice.state === "Paid";
  const tone: PanelTone = paid ? "positive" : invoice.state === "Overdue" ? "negative" : "attention";
  return {
    heading: "Invoice preview",
    state: { label: invoice.state, tone },
    meta: `${invoice.no} · ${naira(invoice.total)}`,
    letterhead: { name: "Future Realm", place: "School management platform" },
    kicker: `${invoice.kind} INVOICE`,
    title: invoice.no,
    ref: `Issued ${day(invoice.issued)}`,
    stamp: { text: paid ? "PAID" : invoice.state === "Overdue" ? "OVERDUE" : "UNPAID", tone },
    idents: [
      ["Billed to", invoice.billTo.name],
      ["Attention", invoice.billTo.attention || "—"],
      ["Address", invoice.billTo.address || "—"],
      ["Email", invoice.billTo.email || "—"],
      ["Issued", day(invoice.issued)],
      ["Due", day(invoice.due)],
      ["State", invoice.state],
      ["Paid on", day(invoice.paidAt)],
    ],
    tables: [{ heads: [{ label: "Description", align: "left" }, { label: "Quantity" }, { label: "Rate" }, { label: "Amount" }], rows: invoice.lines.map((line) => [line.description, line.qty, { text: line.rate, mono: true }, { text: naira(line.amount), mono: true }]) }],
    summary: [{ label: "Subtotal", value: naira(invoice.subtotal) }, { label: "VAT", value: naira(invoice.tax) }, { label: "Total", value: naira(invoice.total), strong: true }],
    list: {
      title: "Payments against this invoice",
      empty: `No payment has been made against it yet. Pay by card from the Plan tab. ${invoice.payTo ?? `By transfer, quote ${invoice.no}.`}`,
      items: invoice.payments.map((payment) => ({ left: `${day(payment.at)} · ${payment.method} · ${payment.reference} · ${payment.status}`, right: naira(payment.amount) })),
    },
    footNote: "An invoice is never edited; a correction is a new invoice.",
    footRef: invoice.no,
    note: paid ? "Paid in full." : `${naira(invoice.total - invoice.paid)} to pay${invoice.due ? `, due ${day(invoice.due)}` : ""}.`,
    acts: [...(paid ? [] : [{ label: "Pay from the Plan tab", href: "/subscription-billing/plan" }]), { label: "Print", print: true, primary: true }],
  };
}

/* ───────────────────────── the triggers ───────────────────────── */

export const receiptDrawer = (id: string, ref: string, duplicate = false): DrawerSpec => documentDrawer("receipt", id, { title: `Receipt ${ref}`, kicker: "Payments", query: { duplicate: duplicate ? "1" : undefined } });
export const structureDrawer = (id: string, name: string): DrawerSpec => documentDrawer("structure", id, { title: `${name} · fee schedule`, kicker: "Fee structures" });
export const invoiceDocDrawer = (id: string, no: string): DrawerSpec => documentDrawer("invoice", id, { title: `Invoice ${no}`, kicker: "Subscription & Billing" });
