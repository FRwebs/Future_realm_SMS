import { apiGet, observe } from "@/lib/api/server";
import { localContracts } from "@/lib/api/local-contracts.zod";
import type { TeacherWorkspaceView } from "@/lib/api/teacher-workspace";
import { TELL_CHOICES, tellCost } from "@/lib/domain/tell-guardian";
import { area, checks, choice, select, text as input, toggle } from "@/lib/modules/live/m7-forms";
import type { DrawerSpec, PanelFact, PanelRow, PanelTone, TabContent, TableCellKind, TableRow } from "@/lib/modules/panels";
import { pill, row, text } from "@/lib/modules/panels";
import { formatDay } from "@/lib/date-format";
import { plural } from "@/lib/modules/live/m7-format";

/**
 * M09 for a teaching person: the families of their class — a number to call, and what those families have sent in. Contact details
 * only; a guardian writes to the school, and the form master is the person who acts on it.
 */

type GuardiansView = {
  arms: Array<{ id: string; name: string; roll: number }>;
  rows: Array<{ id: string; name: string; relation: string; phone: string | null; email: string | null; children: Array<{ id: string; name: string; arm: string }>; portal: string; delivery: string; language: string; channel: string; phoneOnly: boolean; calls: Array<{ at: string; outcome: string; note: string; child: string; by: string }> }>;
  /** Children with nobody to call: no guardian on record, or none with a number that can take an SMS. */
  unreachable?: Array<{ id: string; name: string }>;
  /** Whether a text message can leave the school at all. */
  textsConnected?: boolean;
  kpis: { households: number; reachable: number; noPhone: number; otherLanguage: number };
};
type SubmissionsView = {
  arms: Array<{ id: string; name: string; roll: number }>;
  items: Array<{ id: string; type: string; child: string; childId: string | null; arm: string; guardian: string; relation: string; detail: string; state: string; open: boolean; canDecide: boolean; days: number; outcome: string | null; at: string; decidedAt: string | null; absences: Array<{ date: string; label: string; reason: string | null }>; evidence: string | null; claimedDates: string[]; claimed: string[]; lapsed?: string[]; kind: "absence" | "collection" | "meeting" | "other"; collector: { name: string; relation: string; phone: string; date: string | null } | null; ifAccept: string; ifDecline: string }>;
  kpis: { waiting: number; decided: number; accepted?: number; declined?: number; median: number | null; withoutEvidence: number; collections?: number };
  oldest: number;
};

const API = "/api/v1/teacher-workspace";
const MSG = "M4 5.5h16v10.5H9l-5 4zM8 9.5h8M8 12.8h5";
const CHECK = "M5 12.5l4.5 4.5 9-10";
const WARN = "M12 8.2v4.6M12 16h.02M12 3.6 21 19.4H3z";
const EYE = "M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 14.6a2.6 2.6 0 1 0 0-5.2 2.6 2.6 0 0 0 0-5.2";
const pair = (items: Array<{ value: string; label: string }>) => Object.fromEntries(items.map((item) => [item.label, item.value]));
const stamp = (iso: string) => formatDay(new Date(iso), { day: "numeric", month: "short", timeZone: "Africa/Lagos" });

export async function teacherGuardiansTab(tabSlug: string, me: TeacherWorkspaceView, permissions: string[]): Promise<TabContent | null | undefined> {
  const held = new Set(permissions);
  if (tabSlug === "guardians") return guardiansTab(await apiGet(`${API}/guardians`, observe<GuardiansView>(localContracts["src/lib/modules/live/t9-guardians.ts#4af392a8"])), me, held);
  if (tabSlug === "submissions") return submissionsTab(await apiGet(`${API}/submissions`, observe<SubmissionsView>(localContracts["src/lib/modules/live/t9-guardians.ts#feae8ea4"])), me);
  return undefined;
}

function noClass(title: string, desc: string): TabContent {
  return { title, desc, rows: [row("1fr", [{ type: "note", tone: "neutral", icon: EYE, title: "You hold no form class this term", body: "The families of a class are the form master’s to reach. When the school gives you a class, its guardians appear here." }])] };
}

const clock = (iso: string) => formatDay(new Date(iso), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" });
const OUTCOMES = ["Spoke to them", "No answer", "Left a message", "Number not working"];

/** What a person opens from a guardian's row: the number to ring, what is known of how they like to be reached, and a place to say how the call went. */
function callDrawer(guardian: GuardiansView["rows"][number]): DrawerSpec {
  const child = guardian.children[0];
  const last = guardian.calls[0];
  const kids = guardian.children.map((entry) => entry.name);
  return {
    mode: "form", kicker: `Guardian · ${kids.join(", ")}`, title: guardian.name, sub: "Contact details only. Everything else about this family belongs to somebody else.",
    // The number is the point of this drawer, so it rings before anything is filled in.
    ...(guardian.phone
      ? { call: { number: guardian.phone, label: `Call ${guardian.phone}`, note: "Say how it went below once the call is over — a call nobody answered is worth keeping too." } }
      : {}),
    commitLabel: "Log the call", commitDone: "Call logged", commitDoneBody: `It is on ${kids.length === 1 ? `${kids[0]}’s` : "the"} record, under your name.`,
    reviewNote: "A call that was not answered is as worth keeping as one that was: it is how the next person knows this number has been tried.",
    facts: [
      ["Child", kids.join(", "), child?.arm ?? ""], ["Relation", guardian.relation, guardian.portal === "Active" ? "Portal active" : "Has never activated the portal"],
      ["Phone", guardian.phone || "No number on file", guardian.delivery === "Failing" ? "Messages to this number are failing" : guardian.phone ? "Primary contact" : "The office is chasing it"],
      ["Prefers", `${guardian.language} · ${guardian.channel}`, guardian.email ? guardian.email : ""],
      ["Fees", "Not visible to you", "Paid or unpaid is all your role may see"],
      ...(last ? ([["Last call", last.outcome, `${clock(last.at)} · ${last.by}${last.note ? ` · ${last.note}` : ""}`]] as PanelFact[]) : ([["A call you log", "Appears on the child’s record", "Under your name"]] as PanelFact[])),
    ],
    fields: [
      ...(kids.length > 1 ? [choice("About which child", kids, { span: 2 })] : []),
      choice("How did it go", OUTCOMES, { span: 2, value: OUTCOMES[0] }),
      area("A note — optional", { span: 2, placeholder: "What was said, or what to do next." }),
    ],
    submit: { endpoint: `${API}/guardians/${guardian.id}/calls`, method: "POST", map: { "About which child": "child", "How did it go": "outcome", "A note — optional": "note" }, encode: { "About which child": Object.fromEntries(guardian.children.map((entry) => [entry.name, entry.id])) } },
  };
}

function guardiansTab(v: GuardiansView, me: TeacherWorkspaceView, held: Set<string>): TabContent {
  const arm = v.arms[0];
  if (!arm) return noClass("Guardians", "A number to call. Contact details only.");
  const armLabel = v.arms.length > 3 ? `Your ${v.arms.length} classes` : v.arms.map((entry) => entry.name).join(" and ");
  const roll = v.arms.reduce((sum, entry) => sum + entry.roll, 0);
  const canMessage = held.has("communication-center.compose.view");
  const rows: TableRow[] = v.rows.map((guardian) => ({
    id: guardian.id,
    keywords: `${guardian.name} ${guardian.phone ?? ""} ${guardian.children.map((child) => child.name).join(" ")} ${guardian.portal} ${guardian.language}`,
    cells: [
      { kind: "name", name: guardian.name, sub: guardian.relation }, text(guardian.children.map((child) => child.name).join(", ")), text(guardian.phone || "No number", { mono: true, tone: guardian.phone ? undefined : "negative" }),
      pill(guardian.portal === "Active" ? "Active" : "Never activated", guardian.portal === "Active" ? "positive" : "attention"), text(`${guardian.language} · ${guardian.channel}`),
      { kind: "action", label: "Call", drawer: callDrawer(guardian) },
    ] as TableCellKind[],
  }));
  const k = v.kpis;
  const languages = [...new Set(v.rows.map((row) => row.language))].sort();
  const panels: Array<PanelRow | null> = [
    row("1fr", [{
      type: "kpi", sub: `${armLabel} · ${roll} children, ${k.households} households.`, per: 4,
      cards: [
        { label: "Households", value: String(k.households), },
        { label: "Reachable in-app", value: String(k.reachable), unit: `of ${k.households}`, tone: k.reachable === k.households ? "positive" : "attention" },
        { label: "Children with no one to call", value: String((v.unreachable ?? []).length), tone: (v.unreachable ?? []).length ? "negative" : "positive" },
        { label: "Guardians with no number", value: String(k.noPhone), tone: k.noPhone ? "negative" : "positive" },
        { label: "Prefer another language", value: String(k.otherLanguage), },
      ],
    }]),
    (v.unreachable ?? []).length
      ? row("1fr", [{ type: "note", tone: "negative", icon: "M12 8.2v4.6M12 16h.02M12 3.6 21 19.4H3z", title: `${plural((v.unreachable ?? []).length, "child has", "children have")} no one the school can reach`, body: `${(v.unreachable ?? []).slice(0, 12).map((kid) => kid.name).join(", ")}${(v.unreachable ?? []).length > 12 ? ` and ${(v.unreachable ?? []).length - 12} more` : ""}. If one is absent, no family is told — follow it up yourself that morning.` }])
      : null,
    v.textsConnected === false && k.reachable < k.households
      ? row("1fr", [{ type: "note", tone: "attention", icon: "M12 8.2v4.6M12 16h.02M12 3.6 21 19.4H3z", title: "Text messages are not connected yet", body: "An absence alert is written but not sent by text. It is seen only by a family that signs in to the portal — call the others yourself that morning." }])
      : null,
    // The phone reads the same guardians as people to call: initials, who they are to which child, how to reach them, and one tap to call.
    {
      ...row("1fr", [{
        type: "list", title: `${armLabel} guardians`, foot: "A contact restricted by the Safeguarding Lead is simply not shown.", empty: "No guardian is on record for this class yet.",
        items: v.rows.map((guardian) => {
          const words = guardian.name.split(/\s+/).filter((word) => !/^(mr|mrs|ms|miss|dr|prof|chief|alhaji|alhaja|pastor|rev|engr)\.?$/i.test(word));
          return {
            avatar: ((words[0]?.[0] ?? "") + (words.length > 1 ? words[words.length - 1]![0] ?? "" : "")).toUpperCase() || "?", tone: guardian.portal === "Active" ? ("neutral" as const) : ("attention" as const),
            label: guardian.name,
            sub: `${guardian.relation} of ${guardian.children.map((child) => child.name).join(", ")} · ${guardian.portal === "Active" ? "In-app" : "Never activated · SMS only"}${guardian.language !== "English" ? ` · ${guardian.language}` : ""}`,
            act: { label: "Call", icon: "M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2", drawer: callDrawer(guardian) },
          };
        }),
      }]),
      show: "phone" as const,
    },
    { ...row("1fr", [{
      type: "table", title: `${armLabel} guardians`, sub: "Contacts and preferences. No financial or safeguarding context.", meta: `${k.households} households · contact details only`, noun: "guardian", nounPlural: "guardians",
      search: "Find a guardian, a child or a number",
      filters: [
        { label: "Portal", value: "All", options: ["All", "Active", "Never activated"], column: 3 },
        ...(languages.length > 1 ? [{ label: "Prefers", value: "All", options: ["All", ...languages], column: 4 }] : []),
      ],
      selectable: true,
      bulkActs: [
        ...(canMessage ? [{ label: "Message the selected families", icon: MSG, href: "/communication-center/compose", selection: { key: "ids", noun: "family" } }] : []),
        { label: "Export contacts", primary: true, export: true },
      ],
      head: ["Guardian", "Child", "Phone", "Portal", "Prefers", ""], rows, per: 10, noRowOpen: true,
      empty: "No guardian is on record for this class yet.",     }]), show: "desktop" as const },
  ];
  return {
    title: "Guardians", desc: "A number to call. Contact details only.",
    phoneEyebrow: `Guardians · ${armLabel}`, phoneTitle: "A number to call", phoneDesc: `${roll} children, ${k.households} households. Contact details only.`,
    primary: canMessage ? { label: "Message these families", phoneLabel: "Message families", icon: MSG, href: "/communication-center/compose" } : undefined,
    rows: panels.filter((entry): entry is PanelRow => Boolean(entry)),
  };
}

const tone = (state: string): PanelTone => (state === "New" ? "attention" : state === "Resolved" ? "positive" : "neutral");

function meetingDrawer(item: SubmissionsView["items"][number]): DrawerSpec {
  const book = { field: "Decision", equals: "Book the meeting" };
  return {
    mode: "form", kicker: "Guardian submission", title: `${item.child} · meeting request`, sub: "The family sees the meeting you book, and is reminded the day before.",
    commitLabel: "Record the decision", commitDone: "Decision recorded", commitDoneBody: `The decision is on the request.`,
    reviewNote: "Booking puts the meeting on the family’s calendar and on yours. Declining needs a reason, and the guardian reads it.",
    facts: [["Child", item.child, item.arm], ["Asked by", item.guardian, item.relation], ["What they say", item.detail, ""]],
    fields: [
      choice("Decision", ["Book the meeting", "Decline"], { span: 2, value: "Book the meeting" }),
      input("Meeting date", { type: "date", value: "", required: true, when: book }),
      input("Time", { value: "14:30", required: true, when: book }),
      input("Where", { span: 2, optional: true, placeholder: "Your classroom", when: book }),
      area("Your note — the guardian will read it", { span: 2, placeholder: "Required if you decline." }),
      toggle("Tell the guardian", true, "They will read your note", "Do not tell them", { span: 2 }),
      select("How to tell them", TELL_CHOICES, { span: 2, hint: "An SMS goes only where their number can take one; the portal copy is always kept." }),
      // What it spends, read back on the review step — a cost seen only after confirming is a cost already spent.
      {
        label: "What this costs",
        kind: "static" as const,
        span: 2 as const,
        value: tellCost(TELL_CHOICES[0]!),
        by: { field: "How to tell them", cases: Object.fromEntries(TELL_CHOICES.map((choice) => [choice, { value: tellCost(choice) }])) },
        hint: "Taken from the school's message credit when the decision is recorded.",
      },
    ],
    submit: { endpoint: `${API}/submissions/${item.id}/decide`, method: "POST", map: { Decision: "decision", "Meeting date": "date", Time: "time", Where: "place", "Your note — the guardian will read it": "note", "Tell the guardian": "tell", "How to tell them": "how" } },
  };
}

function decideDrawer(item: SubmissionsView["items"][number]): DrawerSpec {
  if (item.kind === "meeting") return meetingDrawer(item);
  const inWords = (day: string) => formatDay(new Date(`${day}T00:00:00Z`), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  // The days the family named that are still to come are offered too, as notice given in advance. A day that has gone by with no absence on
  // the register is not offered: there is nothing there to excuse.
  const lapsed = item.lapsed ?? [];
  const ahead = item.claimedDates.filter((day) => !item.absences.some((absence) => absence.date === day) && !lapsed.includes(day)).map((day) => ({ value: day, label: `${inWords(day)} · notice in advance` }));
  const options = [...item.absences.map((absence) => ({ value: absence.date, label: absence.label })), ...ahead];
  const asked = options.filter((option) => item.claimedDates.includes(option.value));
  const ticked = asked.length ? asked : lapsed.length ? [] : options.slice(0, 1);
  const collection = item.kind === "collection";
  // Said before anything is filled in, rather than after two confirmations.
  const cannot = !collection && !options.length
    ? lapsed.length ? `${lapsed.map(inWords).join(", ")} ${lapsed.length === 1 ? "has" : "have"} passed with no absence on the register.` : "No absence is on the register to excuse."
    : null;
  return {
    mode: "form", kicker: "Guardian submission", title: `${item.child} · ${item.type.toLowerCase()}`, sub: "Your decision is logged under your name, and the guardian reads your note.",
    commitLabel: "Record the decision", commitDone: "Decision recorded", commitDoneBody: `The decision is on the request.`,
    reviewNote: collection ? "Accepting puts the named adult on the list for the time the family asked for — a day, or for good — and they may collect once a photograph is on file. Declining needs a reason, and the guardian reads it." : "Accepting turns the days you choose from absent to excused. Declining needs a reason, and the guardian reads it.",
    facts: [
      ["Child", item.child, item.arm], ["Submitted by", item.guardian, item.relation], ["What they say", item.detail, ""],
      ...(!collection && item.claimedDates.length ? [["Days they gave", item.claimedDates.map(inWords).join(", "), ""] as PanelFact] : []),
      ...(cannot ? [["Can it be accepted?", "No", `${cannot} You can decline it and tell the family why.`] as PanelFact] : []),
      ["Evidence", item.evidence || (collection ? "A named adult" : "None offered"), collection && item.collector ? `${item.collector.name} · ${item.collector.relation} · ${item.collector.phone}` : ""],
      ...(cannot ? [] : [["If you accept", item.ifAccept, ""] as PanelFact]), ["If you decline", item.ifDecline, "The guardian is told, with your note"],
    ],
    fields: [
      choice("Decision", cannot ? ["Decline"] : ["Accept", "Decline"], { span: 2, value: cannot ? "Decline" : "Accept" }),
      ...(!collection && options.length ? [checks("Days it covers", options.map((option) => option.label), ticked.map((option) => option.label), { span: 2, hint: asked.length ? "The days the family named are ticked. A day already marked absent is excused; a day still to come is accepted as notice and the child shows as excused when that register is taken." : "Only days marked absent can be excused", when: { field: "Decision", equals: "Accept" } })] : []),
      area("Your note — the guardian will read it", { span: 2, required: Boolean(cannot), placeholder: "Required if you decline." }),
      toggle("Tell the guardian", true, "They will read your note", "Do not tell them", { span: 2 }),
      select("How to tell them", TELL_CHOICES, { span: 2, hint: "An SMS goes only where their number can take one; the portal copy is always kept." }),
      // What it spends, read back on the review step — a cost seen only after confirming is a cost already spent.
      {
        label: "What this costs",
        kind: "static" as const,
        span: 2 as const,
        value: tellCost(TELL_CHOICES[0]!),
        by: { field: "How to tell them", cases: Object.fromEntries(TELL_CHOICES.map((choice) => [choice, { value: tellCost(choice) }])) },
        hint: "Taken from the school's message credit when the decision is recorded.",
      },
    ],
    submit: { endpoint: `${API}/submissions/${item.id}/decide`, method: "POST", map: { Decision: "decision", "Days it covers": "dates", "Your note — the guardian will read it": "note", "Tell the guardian": "tell", "How to tell them": "how" }, encode: { "Days it covers": pair(options) } },
  };
}

function submissionsTab(v: SubmissionsView, me: TeacherWorkspaceView): TabContent {
  const arm = v.arms[0];
  if (!arm) return noClass("Submissions", "What the families of your class have sent in.");
  const open = v.items.filter((item) => item.open);
  const decidable = open.find((item) => item.canDecide);
  const items = v.items.map((item) => ({
    label: `${item.child} · ${item.type}`, pill: item.state, tone: tone(item.state), viewLabel: item.canDecide ? "Decide" : "View", sub: `${item.guardian}: ${item.detail}`,
    facts: [["Submitted by", item.guardian, item.relation], ["What", item.detail, ""], ["Evidence", item.evidence || (item.kind === "collection" ? "A named adult" : "None offered"), item.collector ? `${item.collector.name} · ${item.collector.phone}` : ""], ["Sent", stamp(item.at), `${item.days} day${item.days === 1 ? "" : "s"} ago`], ["State", item.state, item.outcome ?? (item.open && !item.canDecide ? "A decision for the office, not for a class" : "")]] as Array<[string, string, string]>,
    ...(item.canDecide ? { drawer: decideDrawer(item) } : {}),
  }));
  const k = v.kpis;
  return {
    title: "Submissions", desc: `What the families of ${arm.name} have sent in, and what you do about it.`,
    primary: decidable ? { label: "Decide the oldest", icon: CHECK, drawer: decideDrawer(decidable) } : undefined,
    rows: [
      row("1fr", [{
        type: "kpi", sub: "Your class only. A guardian writes to the school; you are the person who acts on it.", per: 4,
        cards: [
          { label: "Waiting on you", value: String(open.length), tone: open.length ? "attention" : "positive" },
          { label: "Decided this term", value: String(k.decided), },
          { label: "Median time to decide", value: k.median === null ? "—" : String(k.median), unit: k.median === null ? undefined : "days", tone: k.median !== null && k.median <= 2 ? "positive" : "neutral" },
          me.persona === "early-years"
            ? { label: "Collection changes", value: String(k.collections ?? 0), tone: "neutral" as PanelTone }
            : { label: "Without evidence", value: String(k.withoutEvidence), tone: "neutral" as PanelTone },
        ],
      }]),
      row("1fr", [{ type: "list", title: "From families", tag: `${open.length} waiting`, tagTone: open.length ? "attention" : "positive", sub: "A guardian submits; you decide; the decision is logged.", meta: `${arm.name} · this term`, items: items.length ? items : [{ label: "Nothing has been sent in", sub: "When a family writes to the school about a child in your class, it appears here.", pill: "Clear", tone: "positive" as PanelTone }] }]),
      row("1fr", [{ type: "note", tone: "progress", icon: WARN, title: "Why this reaches you, not the office", tuck: "Why this reaches you, not the office", tuckIcon: "M12 6.5C10.5 5 8 4.5 4 4.5v13c4 0 6.5.5 8 2 1.5-1.5 4-2 8-2v-13c-4 0-6.5.5-8 2zM12 6.5v13", tuckKicker: "How this works", body: `Without it, an explanation stops with an administrator — and the ${me.persona === "early-years" ? "class teacher" : "form master"} rings a parent who already wrote in.` }]),
    ],
  };
}
