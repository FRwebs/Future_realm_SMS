import { apiGet, observe } from "@/lib/api/server";
import { localContracts } from "@/lib/api/local-contracts.zod";
import { dayLabel, plural, waited } from "@/lib/modules/live/m7-format";
import { decideChangeDrawer, listDrawer, migrationDrawer, requestChangeDrawer, SR } from "@/lib/modules/live/m8-forms";
import { studentHref } from "@/lib/modules/live/m8-registry";
import type { Changes, Registry } from "@/lib/modules/live/m8-types";
import { name as nameCell, pill, text, type PanelTone, type TabContent, type TableRow } from "@/lib/modules/panels";

/**
 * Changes: what has been asked of a child's record, what is pending, what is incomplete. A change
 * is never made quietly — it is asked for with the before and the after, and decided by someone
 * who did not ask.
 */

export const loadChanges = () => apiGet(`${SR}/changes`, observe<Changes>(localContracts["src/lib/modules/live/m8-changes.ts#8aa57de6"]));

const ageText = waited;

export function changesTab(data: Changes, registry: Registry | null): TabContent {
  const request = { label: "Request a change", drawer: requestChangeDrawer(data.fields, registry?.rows ?? []) };
  const incomplete = data.completeness.reduce((sum, item) => sum + item.count, 0);

  const pending: TableRow[] = data.pending.map((item) => ({
    id: item.id,
    drawer: decideChangeDrawer(item),
    cells: [nameCell(item.student, item.adm), text(item.field, { strong: true }), text(item.before), text(item.after), nameCell(item.by.name, item.by.role, { avatar: false }), text(ageText(item)), { kind: "action" as const, label: item.ownRequest ? "Yours" : "Decide", drawer: decideChangeDrawer(item) }],
    keywords: `${item.student} ${item.adm} ${item.field}`,
  }));
  const approved: TableRow[] = data.approved.map((item) => ({
    href: studentHref(item.studentId, "/records"),
    cells: [nameCell(item.student, item.adm), text(item.field, { strong: true }), text(item.before), text(item.after), nameCell(item.decidedBy.name, item.decidedBy.role, { avatar: false }), pill(item.status === "APPROVED" ? "Approved" : item.status === "WITHDRAWN" ? "Withdrawn" : "Declined", item.status === "APPROVED" ? "positive" : "neutral"), text(item.decidedAt ? dayLabel(item.decidedAt) : "—")],
    keywords: `${item.student} ${item.field} ${item.before} ${item.after}`,
  }));
  const approvedCount = data.approved.filter((item) => item.status === "APPROVED").length;

  return {
    title: "Changes",
    desc: "What changed, what is pending, what is incomplete.",
    primary: data.pending.length ? { label: `Review ${plural(data.pending.length, "pending change")}`, icon: "M5 12.5l4.5 4.5 9-10", drawer: decideChangeDrawer(data.pending[0]) } : { label: "Request a change", icon: "M12 5.5v13M5.5 12h13", drawer: request.drawer },
    rows: [
      { cols: "1fr", panels: [{ type: "kpi", per: 4, cards: [{ label: "Pending approval", value: String(data.pending.length), tone: data.pending.length ? "attention" : "positive" }, { label: "Approved this term", value: String(approvedCount), }, { label: "Incomplete records", value: String(incomplete), tone: incomplete ? "attention" : "positive" }, { label: "Suspected duplicates", value: String(data.duplicates.length), tone: data.duplicates.length ? "attention" : "positive" }] }] },
      {
        cols: "1fr",
        panels: [
          { type: "table", title: "Pending changes", tag: `${data.pending.length} awaiting approval`, tagTone: data.pending.length ? "attention" : "positive", sub: "Requester, field, before and after, and age.", head: ["Student", "Field", "Before", "After", "Requested by", "Age", "Decide"], noun: "change", nounPlural: "changes", noRowOpen: true, acts: [request], rows: pending, emptyTitle: "Nothing is waiting on a decision", emptyBody: "A correction someone asks for appears here, with its evidence." },
        ],
      },
      {
        cols: "1fr",
        panels: [{ type: "table", title: "Decided this term", meta: `${data.approved.length} decided · ${data.term?.label ?? "this term"}`, search: "Search by student, field or value", head: ["Student", "Field", "Before", "After", "Decided by", "Outcome", "When"], noun: "change", nounPlural: "changes", per: 6, rows: approved, emptyTitle: "Nothing has been decided this term", emptyBody: "Every decision is kept with the before, the after and the reason." }],
      },
      {
        cols: "1fr 1fr 1fr",
        panels: [
          { type: "list", title: "Record completeness", sub: "Each count opens the named records.", items: data.completeness.map((item) => ({ label: item.label, sub: `${plural(item.count, "student")} · ${item.sub}`, pill: String(item.count), tone: (item.count ? item.tone : "positive") as PanelTone, viewLabel: item.count ? "Open" : undefined, drawer: item.count ? listDrawer("Changes · completeness", item.label, item.sub, item.items.map((entry) => ({ label: entry.label, sub: entry.sub })), item.count > item.items.length ? `Showing ${item.items.length} of ${item.count}. Open any student from the registry.` : undefined) : undefined })) },
          { type: "list", title: "Suspected duplicates", sub: "Matched on name and date of birth.", items: data.duplicates.length ? data.duplicates.slice(0, 8).map((item) => ({ label: item.label, sub: item.sub, pill: "Review", tone: "attention" as PanelTone, viewLabel: "Review", drawer: listDrawer("Changes · duplicates", item.label, item.sub, [{ label: "What to do", sub: "Open each record, compare them, and ask for a change to one if they are the same child." }], "A merge never deletes — the school asks for a correction and someone else decides.") })) : [{ label: "No suspected duplicates", sub: "No two students share a name and a date of birth.", pill: "None", tone: "positive" as PanelTone }] },
          { type: "facts", title: "Migration state", tag: data.migration ? (data.migration.rolledBack ? "Rolled back" : "Signed off") : "No migration", tagTone: data.migration ? (data.migration.rolledBack ? "attention" : "positive") : "neutral", sub: "The reconciliation report is a customer-facing document, not a log file.", per: 1, acts: data.migration ? [{ label: "Open report", drawer: migrationDrawer(data.migration) }] : undefined, facts: data.migration ? [["Job", data.migration.job], ["Records presented", data.migration.presented === null ? "Not recorded" : data.migration.presented.toLocaleString("en-NG")], ["Signed off by", data.migration.signedOffBy ?? "—", data.migration.signedOffOn ?? undefined], ["Rollback", data.migration.rolledBack ? "Rolled back" : "No longer available — sign-off completed"]] : [["Job", "None signed off"], ["What this means", "This school's records were entered here, not migrated", "A migration appears here once a specialist has signed it off"]] },
        ],
      },
    ],
  };
}

type Concerns = { canRead: boolean; holder?: string; open: number; urgent: number; rows: Array<{ id: string; studentId: string; child: string; adm: string; arm: string; raisedBy: string; role: string; summary: string; urgent: boolean; status: string; note: string | null; at: string; decidedAt: string | null }> };

export const loadConcerns = () => apiGet(`${SR}/safeguarding`, observe<Concerns>(localContracts["src/lib/modules/live/m8-changes.ts#8d57f908"]));

/** The safeguarding lead's list. Anyone else gets nothing back, so the panel is never drawn for them. */
export async function safeguardingRows(): Promise<import("@/lib/modules/panels").PanelRow[]> {
  const v = await loadConcerns().catch(() => null);
  if (!v || !v.canRead) return [];
  return concernRows(v);
}

export function concernRows(v: Concerns): import("@/lib/modules/panels").PanelRow[] {
  const decide = (row: Concerns["rows"][number]): import("@/lib/modules/panels").DrawerSpec => ({
    mode: "form", kicker: `${row.child} · ${row.arm}`, title: "Record what was done", sub: "Visible to the safeguarding lead and the Principal alone — or to the Proprietor where the school has neither. The person who raised it is told it was received — never what you decide.",
    facts: [["Raised by", `${row.raisedBy}`, dayLabel(row.at)], ["What they said", row.summary, row.urgent ? "Marked urgent: someone may be in immediate danger" : ""]],
    commitLabel: "Record it", commitDone: "Recorded", commitDoneBody: "It is on the separate safeguarding audit stream.",
    fields: [
      { label: "Where it stands", kind: "select", options: ["Acknowledged", "Action taken", "Closed"], value: "Acknowledged" },
      { label: "What was done", kind: "area", required: true, span: 2 },
    ],
    submit: { endpoint: `${SR}/safeguarding/${row.id}/decide`, method: "POST", map: { "Where it stands": "status", "What was done": "note" }, encode: { "Where it stands": { Acknowledged: "ACKNOWLEDGED", "Action taken": "ACTION_TAKEN", Closed: "CLOSED" } } },
  });
  const rows: TableRow[] = v.rows.map((row) => ({
    keywords: `${row.child} ${row.adm} ${row.status}`,
    cells: [nameCell(row.child, `${row.arm} · ${row.adm}`), text(row.summary), text(`${row.raisedBy}`), text(dayLabel(row.at)), pill(row.urgent && row.status === "OPEN" ? "Urgent" : row.status === "OPEN" ? "Open" : row.status === "ACKNOWLEDGED" ? "Acknowledged" : row.status === "ACTION_TAKEN" ? "Action taken" : "Closed", row.urgent && row.status === "OPEN" ? "negative" : row.status === "OPEN" ? "attention" : "positive"), row.status === "CLOSED" ? text("") : { kind: "action" as const, label: "Record", drawer: decide(row) }],
  }));
  return [{ cols: "1fr", panels: [{ type: "table", title: "Safeguarding concerns", tag: `${v.open} open${v.urgent ? ` · ${v.urgent} urgent` : ""}`, tagTone: v.urgent ? "negative" : v.open ? "attention" : "positive", sub: "Raised by a parent or by the staff who work with the child. You hold these; they are on a separate audit stream.", meta: `${v.rows.length} on record`, noun: "concern", nounPlural: "concerns", head: ["Child", "What was said", "Raised by", "When", "State", ""], rows, per: 8, noRowOpen: true, empty: "No concern has been raised." }] }];
}
