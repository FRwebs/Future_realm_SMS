import { invoiceDocDrawer } from "@/lib/modules/live/documents";
import { apiGet, observe } from "@/lib/api/server";
import { localContracts } from "@/lib/api/local-contracts.zod";
import { dayLabel, dayLong, plural } from "@/lib/modules/live/m7-format";
import { SB, cancelSwitchDrawer, naira, payOneDrawer, renewDrawer, switchDrawer, topUpDrawer } from "@/lib/modules/live/m11-forms";
import type { Credits, InvoiceDoc, InvoiceRow, Plan } from "@/lib/modules/live/m11-types";
import { name as nameCell, pill, text, type KpiCard, type PanelTone, type TabContent, type TableRow } from "@/lib/modules/panels";

/**
 * Plan: what Future Realm costs at the school's current roll, and how to change it. Priced per
 * student per term, so renewal is arithmetic — students × rate — and the estimate is the form.
 */

export const loadPlan = () => apiGet(`${SB}/plan`, observe<Plan>(localContracts["src/lib/modules/live/m11-plan.ts#ae2f98a0"]));

/** Why the school was charged what it was charged, and the term it is read against. */
export type BillingLedger = {
  term: { label: string; startDate: string; endDate: string } | null;
  entries: Array<{
    id: string;
    type: string;
    amount: number;
    studentCountSnapshot: number;
    prorationRatio: number;
    fromTier: string | null;
    toTier: string | null;
    description: string;
    term: string | null;
    createdAt: string;
  }>;
};
export const loadLedger = () =>
  apiGet(`${SB}/plan/ledger`, observe<BillingLedger>(localContracts["src/lib/modules/live/m11-plan.ts#f79963e1"])).catch(() => ({ term: null, entries: [] }) as BillingLedger);
export const loadCreditsForTopUp = () => apiGet(`${SB}/credits`, observe<Credits>(localContracts["src/lib/modules/live/m11-plan.ts#bfac50d6"]));
export const loadInvoice = (id: string) => apiGet(`${SB}/invoices/${encodeURIComponent(id)}`, observe<InvoiceDoc>(localContracts["src/lib/modules/live/m11-plan.ts#1fe6eaf9"]));

/** What each ledger row is, in the words a school would use. */
const LEDGER_KIND: Record<string, string> = {
  INITIAL_BILL: "Termly plan",
  MIDTERM_UPGRADE_CHARGE: "Mid-term upgrade",
  MIDTERM_DOWNGRADE_CREDIT: "Mid-term credit",
};

export const STATE_TONE: Record<string, PanelTone> = { Paid: "positive", "Covered by trial": "positive", Outstanding: "attention", Overdue: "negative", Active: "positive", Low: "attention", "No wallet": "negative", "Not included": "neutral", Completed: "neutral", ACTIVE: "positive", TRIAL: "attention" };
const accountTone = (state: string): PanelTone => (state === "Paid and current" ? "positive" : state === "Overdue" ? "negative" : "attention");

export function planTab(p: Plan, credits: Credits, ledger?: BillingLedger): TabContent {
  const renew = renewDrawer(p);
  const open = p.invoices.filter((invoice) => invoice.state !== "Paid" && invoice.state !== "Covered by trial");
  const latest = p.invoices[0];
  const payNow = open[0] ? payOneDrawer(open[0], p) : undefined;
  const trial = p.school.billingStatus === "TRIAL";
  const shortTerm = (term: { label: string } | null) => (term ? term.label.split(" ").slice(0, 2).join(" ") : "");
  /*
   * A term is renewed once.
   *
   * The renew button used to be offered whatever had already happened, so a school that renewed and
   * came back could raise a second invoice for the same term by clicking it again, with nothing on
   * the page saying the first one existed. Where the next term already has a termly invoice, the
   * action opens that invoice — to pay it, or to read it — instead of raising another.
   */
  const renewed = p.next ? p.invoices.find((invoice) => invoice.kind === "TERMLY" && invoice.termLabel === p.next!.label) : undefined;
  const renewLabel = renewed
    ? renewed.state === "Paid" ? `${shortTerm(p.next)} is renewed` : `Pay the ${shortTerm(p.next)} invoice`
    : p.renewal.startsNow || p.renewal.trialCovers ? `Pay for ${shortTerm(p.renewal.target)}` : p.next ? `Renew for ${shortTerm(p.next)}` : "Renew for next term";
  const renewAct = renewed
    ? renewed.state === "Paid"
      ? { label: `Open the ${shortTerm(p.next)} invoice`, drawer: invoiceDocDrawer(renewed.id, renewed.no) }
      : { label: renewLabel, drawer: payOneDrawer(renewed, p) }
    : { label: renewLabel, drawer: renew };

  const cards: KpiCard[] = [
    // The figure and its words are one thing: an issued invoice says what it was raised for, and an estimate says it is one.
    { label: "This term", value: naira(p.thisTerm.amount), unit: p.thisTerm.billed ? `invoice ${p.thisTerm.invoice ?? ""} · ${p.thisTerm.students.toLocaleString("en-NG")} students × ${naira(p.thisTerm.rate)}${p.thisTerm.vat ? " + VAT" : ""}`.replace("invoice  ·", "invoice ·") : `estimate · ${p.thisTerm.students.toLocaleString("en-NG")} students · ${naira(p.thisTerm.rate)} each`, tone: "neutral" },
    { label: "Plan", value: p.tierName, tone: "positive" },
    { label: "Students billed", value: p.roll.toLocaleString("en-NG"), },
    // On a trial nothing renews: the date that matters is the one the trial ends, and what follows it is paying.
    ...(trial && p.school.trialEndsAt && !renewed
      ? [{ label: "Trial ends", value: dayLabel(p.school.trialEndsAt), unit: `${(() => { const days = Math.ceil((new Date(p.school.trialEndsAt).getTime() - Date.now()) / 86_400_000); return days >= 0 ? `in ${plural(days, "day")}` : "ended"; })()}${p.next ? ` · then pay for ${shortTerm(p.next)}` : ""}`, tone: "attention" as const }]
      : [{
      label: "Renews",
      value: p.next ? dayLabel(p.next.start) : "Not set",
      unit: renewed
        ? renewed.state === "Paid" ? `renewed · ${renewed.no}` : `invoiced · ${renewed.no} unpaid`
        : p.next ? ((p.daysToRenew ?? 0) >= 0 ? `in ${plural(p.daysToRenew ?? 0, "day")}` : `began ${plural(-(p.daysToRenew ?? 0), "day")} ago`) : undefined,
      tone: renewed ? (renewed.state === "Paid" ? "positive" : "attention") : p.daysToRenew !== null && p.daysToRenew < 30 ? "attention" : "neutral",
      ...(renewed ? { link: renewed.state === "Paid" ? "Open the invoice" : "Pay it", drawer: renewed.state === "Paid" ? invoiceDocDrawer(renewed.id, renewed.no) : payOneDrawer(renewed, p) } : {}),
    }] as KpiCard[]),
    { label: "Account state", value: p.account.state, tone: accountTone(p.account.state) },
    { label: "Outstanding", value: naira(p.account.outstanding), tone: p.account.outstanding ? "attention" : "positive", link: payNow ? "Pay it" : undefined, drawer: payNow },
  ];

  const running: TableRow[] = p.running.map((item) => ({
    cells: [
      text(item.name, { strong: true }),
      text(item.basis),
      item.units === null ? text("—") : text(item.units.toLocaleString("en-NG"), { mono: true }),
      item.rate === null ? text("—") : text(item.rate >= 100 ? naira(item.rate) : `₦${item.rate.toFixed(2)}`, { mono: true }),
      item.thisTerm === null ? text(item.name.includes("credits") ? "From the wallet" : "Included") : text(naira(item.thisTerm), { mono: true, strong: true }),
      text(item.renews ? dayLabel(item.renews) : item.name.includes("credits") ? "On top-up" : item.name.includes("portal") ? "With the plan" : "—"),
      pill(item.state, STATE_TONE[item.state] ?? "neutral"),
      item.action === "Switch" ? { kind: "action" as const, label: "Switch", drawer: switchDrawer(p) } : item.action === "Top up SMS" ? { kind: "action" as const, label: "Top up", drawer: topUpDrawer(credits, "SMS") } : item.action === "Top up WhatsApp" ? { kind: "action" as const, label: "Top up", drawer: topUpDrawer(credits, "WhatsApp") } : text("—"),
    ],
  }));

  const invoiceRows: TableRow[] = p.invoices.map((invoice: InvoiceRow) => ({
    drawer: invoiceDocDrawer(invoice.id, invoice.no),
    keywords: `${invoice.no} ${invoice.period} kind:${invoice.kindLabel} state:${invoice.state}`,
    cells: [text(invoice.no, { strong: true, mono: true }), text(invoice.period), text(naira(invoice.total), { mono: true, strong: true }), text(dayLabel(invoice.issued)), pill(invoice.state, STATE_TONE[invoice.state]), invoice.state === "Paid" ? { kind: "action" as const, label: "View invoice", drawer: invoiceDocDrawer(invoice.id, invoice.no) } : { kind: "action" as const, label: "Pay", drawer: payOneDrawer(invoice, p) }],
  }));

  const yes = (ok: boolean) => ({ kind: "mark" as const, ok });
  const comparison: TableRow[] = [
    { cells: [text("Per student, per term", { strong: true }), ...p.comparison.tiers.map((tier) => text(naira(tier.rate), { mono: true }))] },
    { cells: [text(`At ${p.comparison.roll.toLocaleString("en-NG")} students, a term`, { strong: true }), ...p.comparison.tiers.map((tier) => text(naira(tier.term), { mono: true }))] },
    { cells: [text("Across three terms", { strong: true }), ...p.comparison.tiers.map((tier) => text(naira(tier.session), { mono: true }))] },
    ...p.comparison.capabilities.map((capability) => ({ cells: [text(capability.label), yes(capability.standard), yes(capability.premium), yes(capability.elite)] })),
  ];

  return {
    title: "Plan",
    desc: "What Future Realm costs at your current roll, and how to change it.",
    primary: { ...renewAct, icon: "M20 11.5a8 8 0 0 0-13.7-5L4 8.8M4 12.5a8 8 0 0 0 13.7 5l2.3-2.3M4 4.5v4.3h4.3" },
    launchers: [
      { label: "Switch plan", drawer: switchDrawer(p) },
      ...(payNow ? [{ label: "Pay by card", drawer: payNow }] : []),
      ...(latest ? [{ label: "Download an invoice", drawer: invoiceDocDrawer(latest.id, latest.no) }] : []),
    ],
    rows: [
      ...(trial ? [{ cols: "1fr", panels: [{ type: "note" as const, tone: "attention" as PanelTone, title: "This account is on a trial", body: p.renewal.startsNow ? `Pay for ${p.renewal.target?.label ?? "this term"} and the school moves onto the plan you choose from today${p.school.trialEndsAt ? `, before the trial ends on ${dayLong(p.school.trialEndsAt)}` : ""}. You are not booked for the next term.` : p.renewal.trialCovers && p.school.trialEndsAt ? `The free trial covers the rest of ${p.renewal.current ?? "this term"}, until ${dayLong(p.school.trialEndsAt)}, so there is nothing to pay for it${open.some((invoice) => invoice.state === "Overdue") ? " — an older invoice is still overdue, below" : ""}. Pay for ${p.renewal.target?.label ?? "the next term"} before the trial ends so nothing is interrupted.` : p.school.trialEndsAt ? `The trial ends on ${dayLong(p.school.trialEndsAt)}. Renew before then so nothing is interrupted.` : "Renew to move the school onto a paid plan.", acts: [renewed ? renewAct : { label: p.renewal.startsNow || p.renewal.trialCovers ? "Pay and upgrade now" : "Renew now", drawer: renew }] }] }] : []),
      ...(p.pending ? [{ cols: "1fr", panels: [{ type: "note" as const, tone: "progress" as PanelTone, title: `A switch to ${p.pending.tier} is scheduled`, body: `It takes effect from ${dayLong(p.pending.from)}${p.pending.reason ? ` — you gave “${p.pending.reason.toLowerCase()}” as the reason` : ""}. Nothing changes for the rest of this term.`, acts: [{ label: "Change it", drawer: switchDrawer(p) }, { label: "Withdraw it", drawer: cancelSwitchDrawer(p) }] }] }] : []),
      ...(open.some((invoice) => invoice.state === "Overdue") ? [{ cols: "1fr", panels: [{ type: "note" as const, tone: "negative" as PanelTone, title: "An invoice is overdue", body: `${open.filter((invoice) => invoice.state === "Overdue").map((invoice) => `${invoice.no} (${invoice.kindLabel.toLowerCase()}), ${naira(invoice.total)}, was due ${dayLong(invoice.due)}`).join("; ")}. ${trial ? "It is owed on top of the trial: the trial covers the term’s subscription, not this." : "Pay it to keep the account current."}`, acts: payNow ? [{ label: "Pay by card", drawer: payNow }] : [] }] }] : []),
      { cols: "1fr", panels: [{ type: "kpi", title: p.term?.label ?? "This term", per: 6, cards }] },
      { cols: "1fr", panels: [{ type: "table", title: "What is running on this account", tag: `${p.running.filter((item) => item.state === "Active").length} active`, tagTone: "positive", sub: "Everything currently billed to this school, and when each of them renews.", meta: `${p.tierName} · per student per term${p.next ? ` · next renewal ${dayLong(p.next.start)}` : ""}`, acts: [{ label: "Switch plan", drawer: switchDrawer(p) }, { ...renewAct, primary: true }], head: ["What is running", "Basis", "Units", "Rate", "This term", "Renews", "State", ""], noun: "item", nounPlural: "items", noRowOpen: true, rows: running, }] },
      {
        cols: "1fr",
        panels: [
          {
            type: "tierChange" as const,
            title: "Change plan",
            sub: trial ? "You are on a trial and nothing is paid yet: the plan you choose when you pay applies from that day." : "Moving up: charged for the rest of this term, in effect at once. Moving down waits for next term, because this one is paid for.",
            currentTier: { key: p.tier, name: p.tierName, rate: p.rate },
            tiers: p.comparison.tiers.map((tier) => ({ key: tier.key, name: tier.name, rate: tier.rate })),
            previewEndpoint: `${SB}/plan/midterm/preview`,
            changeEndpoint: `${SB}/plan/midterm/change`,
            cancelEndpoint: `${SB}/plan/midterm/cancel-downgrade`,
            pending: p.pending ? { tier: p.pending.tier, from: p.pending.from } : null,
            term: ledger?.term ?? null,
            headcount: p.roll,
          },
        ],
      },

      ...(ledger?.entries.length
        ? [
            {
              cols: "1fr",
              panels: [
                {
                  type: "table" as const,
                  title: "Why you were charged what you were charged",
                  sub: "Every plan charge, with the roll and the part-term it was worked out from — frozen when the charge was made, never recounted since.",
                  meta: `${ledger.entries.length} ${ledger.entries.length === 1 ? "entry" : "entries"}`,
                  head: ["What", "Plan", "Students", "Part of term", "Amount", "When"],
                  noun: "entry",
                  nounPlural: "entries",
                  noRowOpen: true,
                  per: 8,
                  rows: ledger.entries.map((entry) => ({
                    cells: [
                      nameCell(LEDGER_KIND[entry.type] ?? entry.type, entry.term ?? undefined),
                      text(entry.fromTier && entry.toTier ? `${entry.fromTier} \u2192 ${entry.toTier}` : (entry.toTier ?? "\u2014")),
                      text(entry.studentCountSnapshot.toLocaleString("en-NG"), { mono: true }),
                      text(entry.prorationRatio >= 1 ? "Whole term" : `${Math.round(entry.prorationRatio * 100)}%`, { mono: true }),
                      text(naira(entry.amount), { strong: true }),
                      text(dayLong(entry.createdAt)),
                    ],
                    keywords: `${entry.description} ${entry.type}`,
                  })),
                },
              ],
            },
          ]
        : []),
      { cols: "1fr", panels: [{ type: "facts", title: "Value this session", tag: "Presented without spin", tagTone: "neutral", sub: "What the school actually got for what it pays each term, read off the work done.", meta: "This session · to date", per: 5, facts: p.value }] },
      {
        cols: "1.05fr 1fr",
        panels: [
          { type: "table", title: "Invoices from Future Realm", sub: "Every invoice, with VAT. Open one to print it or save it as a PDF.", meta: `${plural(p.invoices.length, "invoice")} · ${naira(p.invoices.filter((invoice) => invoice.state === "Paid").reduce((sum, invoice) => sum + invoice.total, 0))} paid`, filters: [{ label: "Kind", value: "All", options: ["All", "Termly plan", "Credit top-up", "One-off"], match: { "Termly plan": "kind:Termly plan", "Credit top-up": "kind:Credit top-up", "One-off": "kind:One-off" } }, { label: "State", value: "All", options: ["All", "Paid", "Outstanding", "Overdue"], column: 4 }], head: ["Invoice", "Period", "Amount", "Issued", "State", "Get"], noun: "invoice", nounPlural: "invoices", per: 8, rows: invoiceRows, emptyTitle: "Nothing has been invoiced", emptyBody: "Renew for next term and the invoice appears here." },
          { type: "table", title: "Plan comparison", sub: `At ${p.comparison.roll.toLocaleString("en-NG")} students, per term. Switching takes effect next term.`, meta: `Per student, per term · you are on ${p.tierName}`, acts: [{ label: "Switch plan", primary: true, drawer: switchDrawer(p) }], head: ["Capability", "Standard", "Premium", "Elite"], noun: "capability", nounPlural: "capabilities", noRowOpen: true, rows: comparison },
        ],
      },
    ],
  };
}
