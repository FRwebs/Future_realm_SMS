import { apiGet, observe } from "@/lib/api/server";
import { localContracts } from "@/lib/api/local-contracts.zod";
import { row } from "@/lib/modules/panels";
import type { DrawerSpec, FormField, ListItem, PanelFact, PanelTone } from "@/lib/modules/panels";
import { PW, dLong, dShort } from "@/lib/modules/live/parent/shared";
import type { ParentContent } from "@/lib/modules/live/parent/shared";
import { correctionDrawer } from "@/lib/modules/live/parent/profile";

type Item = {
  id: string; type: string; detail: string; evidence: string | null; proof: { name: string; size: number } | null; dates: string[]; childId: string | null; child: string | null;
  state: string; open: boolean; owner: string | null; role: string | null; outcome: string | null;
  opened: string; closed: string | null; due: string | null; late: boolean; channel: string | null;
};
type Requests = {
  today: string; items: Item[]; typical: number | null;
  types: Array<{ name: string; days: number; reviewer: string; accepted: boolean }>;
  children: Array<{ id: string; first: string; name: string; holder?: string | null }>;
  /** The concerns this parent raised about a child's safety: received or closed, and never what the school did about them. */
  concerns?: Array<{ id: string; child: string | null; urgent: boolean; closed: boolean; opened: string; holder?: string | null }>;
  /** The school's own number, so a worried parent can ring at once. */
  schoolPhone?: string | null;
  /** Named only when the family is at more than one school. */
  schools?: Array<{ id: string; name: string }>;
};

const TABS = ["Open", "Closed", "All"];

/** Who holds a concern at the child's school — named from the school's own staff, so a family is never told about a role the school does not have. */
const GENERIC_HOLDER = "the people at the school who hold safeguarding concerns";
const holderOf = (kids: Array<{ holder?: string | null }>) => {
  const named = [...new Set(kids.map((entry) => entry.holder).filter((value): value is string => Boolean(value)))];
  return named.length === 1 ? named[0]! : GENERIC_HOLDER;
};
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const toneOf = (item: Item): PanelTone => (item.state === "Resolved" ? "positive" : item.state === "Declined" || item.state === "Withdrawn" ? "neutral" : item.late ? "negative" : "progress");
const age = (from: string, to: string) => {
  const days = Math.max(0, Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000));
  return days === 0 ? "today" : days === 1 ? "1 day" : `${days} days`;
};

export const loadRequests = (child: string) => apiGet(`${PW}/requests?child=${encodeURIComponent(child)}`, observe<Requests>(localContracts["src/lib/modules/live/parent/requests.ts#ed1af676"]));

export async function requestsPage(child: string, query: Record<string, string | undefined>): Promise<ParentContent> {
  const data = await loadRequests(child);
  const one = child === "all" ? null : data.children.find((entry) => entry.id === child) ?? null;
  const tab = TABS.includes(query.tab ?? "") ? query.tab! : TABS[0]!;
  const open = data.items.filter((item) => item.open);
  const closed = data.items.filter((item) => !item.open);
  const list = tab === "Open" ? open : tab === "Closed" ? closed : data.items;
  const late = open.filter((item) => item.late).length;

  return {
    eyebrow: one ? one.name : "Whole family", title: "Requests to the school",
    tabs: [{ label: "Open", count: open.length || undefined }, { label: "Closed", count: closed.length || undefined }, { label: "All" }], tab,
    desc: "Each request goes to a named person and closes only with a written answer.",
    primary: { label: "Start a request", drawer: chooseDrawer(data, one?.id) },
    rows: [
      row("1fr", [{
        type: "kpi", bare: true, per: 4,
        cards: [
          { label: "Open", value: String(open.length), tone: (open.length ? "progress" : "positive") as PanelTone, icon: "listCheck" },
          { label: "Answered", value: String(closed.filter((item) => item.state === "Resolved" || (item.state === "Declined" && item.outcome)).length), tone: "positive" as PanelTone, icon: "person" },
          { label: "Typical answer time", value: data.typical === null ? "—" : `${data.typical} ${data.typical === 1 ? "day" : "days"}`, tone: "neutral" as PanelTone, icon: "clock" },
          { label: "Past its promised date", value: String(late), tone: (late ? "negative" : "positive") as PanelTone, icon: "calendar" },
        ],
      }]),
      row("minmax(0,1.55fr) minmax(0,1fr)", [
        {
          type: "list", title: tab === "Closed" ? "Answered" : tab === "All" ? "Every request" : "In progress", sub: "Tap a request to see who has it and every step so far.",
          empty: tab === "Open" ? "No open requests." : "Nothing here yet.",
          items: list.map((item) => requestItem(item, !one, data)),
        },
        {
          // A list of request types is not found by name (MO-016).
          type: "list", title: "Start a request", sub: "Choose what you need. Each type goes to one named role.", search: "Find what you need — fees, an absence, a result",
          items: startItems(data, one?.id),
        },
      ]),
      ...(data.concerns?.length
        ? [row("1fr", [{
            type: "list" as const, title: "Concerns you raised", sub: `Held privately by ${holderOf(data.children)}. Nobody else can read them.`,
            items: data.concerns.map((concern): ListItem => ({
              label: `A concern about ${concern.child ?? "your child"}`,
              sub: `Sent ${dShort(concern.opened)}${concern.urgent ? " · marked urgent" : ""}`,
              pill: concern.closed ? "Closed" : `With ${concern.holder ?? GENERIC_HOLDER}`, tone: concern.closed ? "neutral" : "progress",
            })),
          }])]
        : []),
    ],
  };
}

export function requestItem(item: Item, withChild: boolean, data: Requests): ListItem {
  const where = item.owner ? `With ${item.owner}${item.role ? `, ${item.role}` : ""}` : item.closed ? "Answered by the school" : "Not yet with anyone";
  return {
    label: `${item.type}${withChild && item.child ? ` · ${item.child}` : ""}`,
    sub: `${where} · sent ${dShort(item.opened)}${item.open && item.due ? ` · answer by ${dShort(item.due)}` : item.closed ? ` · closed ${dShort(item.closed)}` : ""}`,
    pill: item.open && item.late ? "Past its date" : item.state, tone: toneOf(item),
    drawer: detailDrawer(item, data),
  };
}

/** Every step the school's records hold: sent, who has it, and — once closed — the written answer. */
function detailDrawer(item: Item, data: Requests): DrawerSpec {
  const facts: PanelFact[] = [
    // Open, it says who has it; closed, it says who answered — "With" a person who has finished reads as though they still hold it.
    item.closed
      ? [item.state === "Withdrawn" ? "Closed by" : "Answered by", item.state === "Withdrawn" ? "You" : item.owner ?? "The school", item.state === "Withdrawn" ? "You withdrew it" : item.role ?? ""]
      : ["With", item.owner ?? "Not yet with anyone", item.role ?? ""],
    ["Sent", dLong(item.opened), item.closed ? (age(item.opened, item.closed) === "today" ? "Closed the same day" : `${age(item.opened, item.closed)} from sent to closed`) : age(item.opened, data.today) === "today" ? "Today" : `${age(item.opened, data.today)} ago`],
    item.closed
      ? ["Closed", dLong(item.closed), item.state]
      : ["Answer promised by", item.due ? dLong(item.due) : "No date promised", item.late ? "That date has passed" : "The school’s own reply time", item.late ? "negative" : ""],
    ["Your words", item.detail, item.dates.length ? `Days: ${item.dates.map((day) => dShort(day)).join(", ")}` : item.evidence ? `Backed up by: ${item.evidence}` : ""],
    ...(item.outcome ? [["Outcome", item.outcome, "", item.state === "Resolved" ? "positive" : ""] as PanelFact] : []),
    ...(item.proof ? [["What you attached", item.proof.name, `${Math.max(1, Math.round(item.proof.size / 1024))} KB · the school can open it`] as PanelFact] : []),
    ["Every step", `Sent ${dShort(item.opened)} through the portal`, [item.owner ? `Given to ${item.owner}` : "Waiting for someone at the school to take it", item.closed ? `Closed ${dShort(item.closed)}` : ""].filter(Boolean).join(" · ")],
  ];
  // The family can look at their own paper again — the one answer to "did it go through?" that does not need the school.
  const files = item.proof ? [{ label: "Open what you attached", href: `${PW}/requests/${item.id}/proof` }] : [];
  return item.open
    ? {
        mode: "commit", tone: "attention", kicker: item.type, title: `${item.type}${item.child ? ` · ${item.child}` : ""}`, sub: "This is with the school. You can withdraw it if you no longer need an answer.",
        facts, ...(files.length ? { files } : {}), commitLabel: "Withdraw this request", commitNote: "It closes now, with “Withdrawn by the family” as the outcome. You can send a new one any time.",
        commitDone: "Request withdrawn", commitDoneBody: `${item.owner ?? "The school"} has been told.`,
        submit: { endpoint: `${PW}/requests/${item.id}/withdraw`, method: "POST" },
      }
    : { mode: "view", readOnly: true, kicker: item.type, title: `${item.type}${item.child ? ` · ${item.child}` : ""}`, sub: item.state, facts, ...(files.length ? { files } : {}) };
}

const PROOF = "Anything that shows it";

/** The kinds of request where paper exists to be shown: a card for an absence, a slip for money, a sheet for a mark. */
const PAPER_KINDS = new Set(["Absence explanation", "Fee query", "Result query"]);

/**
 * The paper a family can put behind what they are saying — a hospital card, a bank slip.
 *
 * Never required: most of what a family writes in about has no paper at all, and a form that insists
 * on one turns a two-minute message into a trip to the hospital for a copy.
 */
const proofField = (hint: string): FormField => ({
  kind: "file", label: PROOF, optional: true, accept: "application/pdf,image/png,image/jpeg,image/webp,image/heic,image/heif,.heic,.heif", maxKb: 1500,
  hint: `${hint} — a photo or a PDF. A photo straight off a phone is fine: it is shrunk here before it is sent, iPhone photos included. Where the photo was taken is removed before the school sees it.`,
} as FormField);

/** What a family may ask the school, and the one thing each type promises: an owner, and a clock. */
const KINDS: Array<{ type: string; label: string; sub: string; need: "child" | "any" }> = [
  { type: "Absence explanation", label: "Explain an absence", sub: "Tell the school why your child was away, or will be.", need: "child" },
  { type: "Record correction", label: "Update your child’s record", sub: "Fix a wrong detail, or add a collection person.", need: "child" },
  { type: "Result query", label: "Ask about a result", sub: "A score or grade that looks wrong to you.", need: "child" },
  { type: "Fee query", label: "Fees: a question or a payment", sub: "A payment, a line you question, or a plan.", need: "any" },
  { type: "Meeting request", label: "Request a meeting", sub: "With the form master, a teacher or the Principal.", need: "any" },
  { type: "General question", label: "A general question", sub: "Anything else you would like to ask the school, such as a date or a rule.", need: "any" },
];

function startItems(data: Requests, chosen?: string): ListItem[] {
  const kids = data.children;
  // First, and always on offer: a worried parent should not have to read past seven other types to find it.
  const items: ListItem[] = [{
    label: "A concern about my child’s safety or wellbeing",
    sub: `Goes privately to ${holderOf(data.children)} — not to the form master.${data.schoolPhone ? ` In danger now? Call the school on ${data.schoolPhone}.` : ""}`,
    viewLabel: "Start", drawer: concernDrawer(data, chosen),
  }];
  items.push(...KINDS.map((kind): ListItem => {
    const type = data.types.find((entry) => entry.name === kind.type);
    if (!type?.accepted) return { label: kind.label, sub: "Not offered here — the school handles this in person.", pill: "In person", tone: "neutral" };
    // A data copy request runs on the law's clock, in calendar days; every other kind on the school's own promise, in school days.
    const reply = type.days ? ` Answer within ${type.days} ${type.name === "Data copy request" ? "" : "school "}${type.days === 1 ? "day" : "days"}.` : "";
    const drawer = kind.type === "Record correction" ? correctionDrawer(kids, kids.find((entry) => entry.id === chosen)) : askDrawer(kind.type, data, chosen);
    return { label: kind.label, sub: `${kind.sub}${reply}`, viewLabel: "Start", drawer };
  }));
  items.push(
    { label: "Update your contact details", sub: "A new phone number, email or home address.", viewLabel: "Start", href: "/portals/parent/account" },
    { label: "Give or withdraw a consent", sub: "Photography, health data, sharing results. Recorded at once.", viewLabel: "Start", href: "/portals/parent/consents" },
    { label: "Withdrawal or transfer notice", sub: "Your child is leaving the school. The school handles this in person.", pill: "In person", tone: "neutral" },
  );
  return items;
}

/**
 * A concern about a child's safety or wellbeing. Not a request: no form master, no office, no clock a family could watch run — it goes to the
 * safeguarding lead and the Principal, and the school's number is on the form and on the answer.
 */
function concernDrawer(data: Requests, chosen?: string): DrawerSpec {
  const kids = data.children;
  const phone = data.schoolPhone;
  return {
    kicker: "Requests", title: "A concern about my child’s safety or wellbeing", mode: "form",
    sub: `Only ${holderOf(kids)} can read this — not the form master, not the school office.${phone ? ` If a child is in danger now, call the school on ${phone}.` : ""}`,
    fields: [
      { kind: "select", label: "Who is it about?", required: true, value: kids.find((entry) => entry.id === chosen)?.name ?? kids[0]?.name ?? "", options: kids.map((entry) => entry.name) },
      { kind: "area", label: "What is worrying you?", required: true, value: "", placeholder: "Your own words — what you have seen or been told, and when. You do not need to be sure." },
      { kind: "choice", label: "Is anyone in danger right now?", value: "No", options: ["No", "Yes"], hint: phone ? `If yes, call the school on ${phone} as well — do not wait for a reply.` : "If yes, call the school as well — do not wait for a reply." },
    ],
    confirmTitle: `Send this to ${holderOf(kids)}?`, commitLabel: "Send it privately", commitDone: "Sent privately",
    commitDoneBody: `${sentence(holderOf(kids))} ${/\band\b/.test(holderOf(kids)) || holderOf(kids) === GENERIC_HOLDER ? "have" : "has"} been told. Nobody else can read it.`,
    submit: {
      endpoint: `${PW}/concerns`, method: "POST",
      map: { "Who is it about?": "child", "What is worrying you?": "detail", "Is anyone in danger right now?": "urgent" },
      encode: { "Who is it about?": Object.fromEntries(kids.map((entry) => [entry.name, entry.id])), "Is anyone in danger right now?": { No: "false", Yes: "true" } },
    },
  };
}

/**
 * "Start a request" with nothing chosen for the family: they say what it is about first, so a general question is never filed as a
 * query about a result. Each choice goes to the person the school named for that kind.
 */
function chooseDrawer(data: Requests, chosen?: string): DrawerSpec {
  const kids = data.children;
  const offered = KINDS.filter((kind) => kind.type !== "Record correction" && data.types.find((entry) => entry.name === kind.type)?.accepted);
  const aboutLabel = "What is it about?";
  const schools = data.schools ?? [];
  const fields: FormField[] = [
    { kind: "select", label: aboutLabel, required: true, value: "", placeholder: "Choose what it is about", options: offered.map((kind) => kind.label), hint: "Each kind goes to a different person at the school." } as FormField,
    ...(kids.length ? [{ kind: "select", label: "Who is it about?", value: kids.find((entry) => entry.id === chosen)?.name ?? kids[0]?.name ?? "", options: kids.map((entry) => entry.name), hint: "The child it concerns." } as FormField] : []),
    ...(schools.length > 1 ? [{ kind: "select", label: "Which school, if it is not about one child?", value: schools[0]!.name, options: schools.map((entry) => entry.name) } as FormField] : []),
    { kind: "text", type: "date", label: "Which day?", required: true, value: "", when: { field: aboutLabel, equals: "Explain an absence" } } as FormField,
    { kind: "area", label: "What would you like to say?", required: true, value: "", placeholder: "Your own words — the person who reads it has only these" },
    { ...proofField("A photo of a hospital card, a letter or a payment slip"), when: { field: aboutLabel, equals: ["Explain an absence", "Fees: a question or a payment", "Ask about a result"] } },
  ];
  const encode = {
    [aboutLabel]: Object.fromEntries(offered.map((kind) => [kind.label, kind.type])),
    ...(kids.length ? { "Who is it about?": Object.fromEntries(kids.map((entry) => [entry.name, entry.id])) } : {}),
    ...(schools.length > 1 ? { "Which school, if it is not about one child?": Object.fromEntries(schools.map((entry) => [entry.name, entry.id])) } : {}),
  };
  return {
    kicker: "Requests", title: "Ask the school something", mode: "form",
    sub: "Say what it is about and it goes to the person the school named for that. You can follow it on this page.",
    fields, confirmTitle: "Send this to the school?", commitLabel: "Send the request", commitDone: "Sent to the school",
    commitDoneBody: "You can follow it on this page. A request closes only with a written answer.",
    submit: {
      endpoint: "/api/v1/parent-portal/submissions", method: "POST",
      map: { [aboutLabel]: "type", "Who is it about?": "child", ...(schools.length > 1 ? { "Which school, if it is not about one child?": "school" } : {}), "Which day?": "dates", "What would you like to say?": "detail", [PROOF]: "proof" },
      encode,
    },
  };
}

/** One form for the asks that are only words: a child, and what you would like to say. */
function askDrawer(type: string, data: Requests, chosen?: string): DrawerSpec {
  const kids = data.children;
  const kind = KINDS.find((entry) => entry.type === type);
  const target = data.types.find((entry) => entry.name === type);
  const needsChild = kind?.need === "child";
  const schools = data.schools ?? [];
  const fields: FormField[] = [
    ...(kids.length > 1 || needsChild
      ? [{ kind: "select", label: "Who is it about?", required: needsChild, value: kids.find((entry) => entry.id === chosen)?.name ?? kids[0]?.name ?? "", options: kids.map((entry) => entry.name) } as FormField]
      : []),
    // A request about no child in particular has to be told which school it is for, when there is more than one.
    ...(schools.length > 1 && !needsChild ? [{ kind: "select", label: "Which school, if it is not about one child?", value: schools[0]!.name, options: schools.map((entry) => entry.name), hint: "Leave it as it is when you have chosen a child above — it goes to that child’s school." } as FormField] : []),
    ...(type === "Absence explanation" ? [{ kind: "text", type: "date", label: "Which day?", required: true, value: "" } as FormField] : []),
    { kind: "area", label: "What would you like to say?", required: true, value: "", placeholder: "Your own words — the person who reads it has only these" },
    ...(PAPER_KINDS.has(type) ? [proofField(type === "Absence explanation" ? "A photo of a hospital card or a letter" : "A photo of the receipt, slip or statement")] : []),
  ];
  const encode = {
    ...(kids.length ? { "Who is it about?": Object.fromEntries(kids.map((entry) => [entry.name, entry.id])) } : {}),
    ...(schools.length > 1 ? { "Which school, if it is not about one child?": Object.fromEntries(schools.map((entry) => [entry.name, entry.id])) } : {}),
  };
  return {
    kicker: "Requests", title: kind?.label ?? "Ask the school something", mode: "form",
    sub: `${kind?.sub ?? "It goes to the school as a request you can follow."}${target?.reviewer ? ` It goes to the ${target.reviewer.toLowerCase()}.` : ""}`,
    fields, confirmTitle: "Send this to the school?", commitLabel: "Send the request", commitDone: "Sent to the school",
    commitDoneBody: "You can follow it on this page. A request closes only with a written answer.",
    submit: {
      endpoint: "/api/v1/parent-portal/submissions", method: "POST",
      map: { "Who is it about?": "child", ...(schools.length > 1 && !needsChild ? { "Which school, if it is not about one child?": "school" } : {}), "Which day?": "dates", "What would you like to say?": "detail", ...(PAPER_KINDS.has(type) ? { [PROOF]: "proof" } : {}) },
      body: { type }, ...(Object.keys(encode).length ? { encode } : {}),
    },
  };
}

