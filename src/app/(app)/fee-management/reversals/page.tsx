import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { ModuleWorkspace } from "@/components/modules/module-workspace";
import { apiGet } from "@/lib/api/server";
import { getServerSession } from "@/lib/auth/session";
import { naira } from "@/lib/modules/live/m10-forms";
import { row, type DrawerSpec, type TableRow } from "@/lib/modules/panels";

export const metadata: Metadata = { title: "Reversals and refunds" };

type Item = { code: string; kind: "REVERSAL" | "REFUND"; amount: number; reason: string; requestedAt: string; status: "PENDING" | "APPROVED" | "DECLINED"; note?: string; number?: string; receipt: string; student: string; requestedBy: string; yours: boolean; canDecide?: boolean };

const decide = (item: Item): DrawerSpec => ({
  mode: "form", kicker: item.receipt, title: `${item.kind === "REVERSAL" ? "Reverse" : "Refund"} ${naira(item.amount)}`, sub: `${item.student} · asked by ${item.requestedBy}: ${item.reason}`,
  commitLabel: "Record the decision", commitDone: "Decision recorded", commitDoneBody: "The balance follows an approval, and the family is told.",
  fields: [
    { kind: "choice", label: "Decision", options: ["Approve", "Decline"], value: "Approve" },
    { kind: "area", label: "Note", span: 2, hint: "Needed if you decline." },
  ],
  submit: { endpoint: `/api/v1/fee-management/reversals/${encodeURIComponent(item.code)}/decide`, method: "POST", map: { Decision: "decision", Note: "note" }, encode: { Decision: { Approve: "approve", Decline: "decline" } } },
});

const withdraw = (item: Item): DrawerSpec => ({
  mode: "form", kicker: item.receipt, title: "Withdraw your request", sub: `${item.student} · ${naira(item.amount)} · ${item.reason}`,
  commitLabel: "Withdraw it", commitDone: "Request withdrawn", commitDoneBody: "Nothing changes on the account.",
  fields: [{ kind: "area", label: "Why you are withdrawing it", span: 2, optional: true }],
  submit: { endpoint: `/api/v1/fee-management/reversals/${encodeURIComponent(item.code)}/decide`, method: "POST", body: { decision: "decline" }, map: { "Why you are withdrawing it": "note" } },
});

/** Where a wrong payment is put right: asked for on the family's page, decided here by somebody else. */
export default async function ReversalsPage() {
  if (!(await getServerSession())) redirect("/login");
  const data = await apiGet<{ items: Item[]; mayDecide: boolean }>("/api/v1/fee-management/reversals").catch(() => null);
  const rows: TableRow[] = (data?.items ?? []).slice().reverse().map((item) => ({
    // The person who asked is offered Approve only where nobody else could decide it; otherwise they can take it back.
    ...(item.status === "PENDING" ? (item.canDecide ? { drawer: decide(item) } : item.yours ? { drawer: withdraw(item) } : {}) : {}),
    cells: [
      { kind: "text", text: item.number ?? item.receipt, mono: true, strong: true },
      { kind: "text", text: item.kind === "REVERSAL" ? "Reversal" : "Refund" },
      { kind: "text", text: item.student },
      { kind: "text", text: naira(item.amount), mono: true },
      { kind: "name", name: item.requestedBy, sub: item.reason, avatar: false },
      { kind: "pill", label: item.status === "PENDING" ? "Waiting" : item.status === "APPROVED" ? "Approved" : "Declined", tone: item.status === "PENDING" ? "attention" : item.status === "APPROVED" ? "positive" : "neutral" },
    ],
  }));
  return (
    <ModuleWorkspace
      eyebrow="Fee Management" title="Reversals and refunds" back={{ label: "Back to Collections", href: "/fee-management/collections" }}
      description="A payment is never edited. A wrong one is reversed, and money paid over is refunded."
      rows={[row("1fr", [{ type: "table", title: "Requests", sub: data ? "Open a waiting one to decide it, or to withdraw one you asked for." : "These are not held by your account.", head: ["Receipt", "Kind", "Student", "Amount", "Asked by", "State"], rows, per: 12, noun: "request", nounPlural: "requests", empty: "Nothing has been asked. Start from a family's page: Reverse or refund, beside the receipt." }])]}
    />
  );
}
