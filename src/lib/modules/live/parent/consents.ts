import { apiGet, observe } from "@/lib/api/server";
import { localContracts } from "@/lib/api/local-contracts.zod";
import { name as nameCell, pill, row, text } from "@/lib/modules/panels";
import type { DrawerSpec, FormField, ListItem, PanelTone, TableCellKind, TableRow } from "@/lib/modules/panels";
import { PW, dLong, dShort, loadMe, stillHere } from "@/lib/modules/live/parent/shared";
import type { ParentContent, ParentMe } from "@/lib/modules/live/parent/shared";

type Consent = {
  code: string; name: string; covers: string; blocks: string; required: boolean; who: string;
  /** "child": answered for one child at a time. "family": the guardian's own, held once. */
  scope: "child" | "family";
  /** The basis for holding the record: the one consent a parent changes by talking to the school. */
  basis: boolean; version: string;
  state: "Given" | "Withdrawn" | "Declined" | "Not recorded" | "Differs by child"; on: string | null; how: string | null;
  /** Whole-family view only: what each child's own answer is. */
  children: Array<{ id: string; first: string; state: string }>;
};

type SchoolForm = {
  id: string; title: string; kind: string; audience: string; due: string | null; open: boolean;
  facts: Array<[string, string, string?]>; ask: string | null; yes: string; no: string; sentOn: string; by: string;
  children: Array<{ id: string; first: string }>; answer: FormAnswer | null;
  /** Each child the form concerns, with their own answer (an older answer given for the whole family reads as theirs). */
  answers: Array<{ childId: string; first: string; answer: FormAnswer | null }>;
};
type FormAnswer = { decision: "YES" | "NO"; text: string; at: string };
type Forms = { today: string; forms: SchoolForm[] };

const TABS = ["Forms to sign", "Consents"];
const TONE: Record<Consent["state"], PanelTone> = { Given: "positive", Withdrawn: "neutral", Declined: "neutral", "Not recorded": "attention", "Differs by child": "attention" };

/** Giving, declining or withdrawing — each says plainly what the school may do, and is recorded at once. */
function decide(consent: Consent, status: "GIVEN" | "WITHDRAWN" | "NOT_GIVEN", school: string, child: { id: string; first: string }): DrawerSpec {
  const verb = status === "GIVEN" ? "Give" : status === "NOT_GIVEN" ? "Decline" : "Withdraw";
  return {
    mode: "commit", tone: status === "GIVEN" ? "progress" : "attention", kicker: "Forms and consents",
    title: consent.scope === "child" ? `${verb} consent for ${consent.name.toLowerCase()}, for ${child.first} only?` : `${verb} consent for ${consent.name.toLowerCase()}?`,
    sub: (status === "GIVEN"
      ? `${school} may use this: ${consent.covers.charAt(0).toLowerCase()}${consent.covers.slice(1)}.`
      : `${consent.blocks || "The school will stop"}. You can change your mind at any time.`) + (consent.scope === "child" ? ` This does not change what you have said for your other children.` : ""),
    // What the consent is and which wording is being answered, in the dialog itself — a yes or no is only informed if it can be read there.
    facts: [
      ["What it covers", consent.covers || consent.name],
      ["If it is not given", consent.blocks || "The school will not use it"],
      ["Who it is for", consent.scope === "child" ? child.first : "You, for the whole family"],
      ["Wording", consent.version === "standard" ? "The school’s standard notice" : `The school’s notice of ${dLong(consent.version)}`],
    ],
    commitLabel: verb, commitNote: status === "GIVEN" ? "Recorded at once, with your name, the time and the wording above. You can withdraw it here at any time." : "Takes effect at once, with your name and the time. You can give it again here at any time.",
    commitDone: status === "GIVEN" ? "Consent given" : status === "NOT_GIVEN" ? "Consent declined" : "Consent withdrawn",
    commitDoneBody: "It is on the school’s consent register now.",
    submit: { endpoint: `${PW}/consents`, method: "POST", body: { code: consent.code, status, ...(consent.scope === "child" ? { student: child.id } : {}) } },
  };
}

function actions(consent: Consent, school: string, child: { id: string; first: string }): TableCellKind[] {
  if (consent.basis && consent.state === "Given") return [{ kind: "text", text: "" }, { kind: "action", label: "Talk to the school", href: "/portals/parent/requests" }];
  if (consent.basis) return [{ kind: "action", label: "Talk to the school", href: "/portals/parent/requests" }, { kind: "action", label: "Give", drawer: decide(consent, "GIVEN", school, child) }];
  if (consent.state === "Given") return [{ kind: "text", text: "" }, { kind: "action", label: "Withdraw", drawer: decide(consent, "WITHDRAWN", school, child) }];
  if (consent.state === "Not recorded") return [{ kind: "action", label: "Decline", drawer: decide(consent, "NOT_GIVEN", school, child) }, { kind: "action", label: "Give", drawer: decide(consent, "GIVEN", school, child) }];
  return [{ kind: "text", text: "" }, { kind: "action", label: "Give", drawer: decide(consent, "GIVEN", school, child) }];
}

export async function consentsPage(child: string, query: Record<string, string | undefined>): Promise<ParentContent> {
  const [me, data, sent] = await Promise.all([
    loadMe(),
    apiGet(`${PW}/consents?child=${encodeURIComponent(child)}`, observe<{ types: Consent[] }>(localContracts["src/lib/modules/live/parent/consents.ts#d42e60d4"])),
    apiGet(`${PW}/forms`, observe<Forms>(localContracts["src/lib/modules/live/parent/consents.ts#f0a4c8e1"])),
  ]);
  const one = child === "all" ? null : me.children.find((entry) => entry.id === child) ?? null;
  const forms = one ? sent.forms.filter((form) => form.children.some((kid) => kid.id === one.id)) : sent.forms;
  const answerOf = (form: SchoolForm) => (one ? form.answers.find((entry) => entry.childId === one.id)?.answer ?? null : form.answer);
  const waiting = forms.filter((form) => form.open && !answerOf(form)).length;
  // A parent with a form waiting lands on it; otherwise on the consents.
  const tab = TABS.includes(query.tab ?? "") ? query.tab! : waiting ? TABS[0]! : TABS[1]!;
  return one ? childConsents(one, data.types, me, tab, forms, sent.today, waiting) : familyConsents(data.types, me, forms, sent.today, waiting);
}

/** What a family sees of a form, and the one decision it asks for. The school's own words for yes and no are the buttons. */
/**
 * What a family sees of a form, and the decision it asks for, one child at a time. The school's own words for yes and no are the buttons.
 * Opened from a child's page it is that child's alone; opened from the family page it says which children the answer is for, so one can be
 * agreed for and another declined.
 */
function formDrawer(form: SchoolForm, today: string, only?: { id: string; first: string }): DrawerSpec {
  const closed = !form.open;
  const mine = only ? form.answers.find((entry) => entry.childId === only.id)?.answer ?? null : form.answers.find((entry) => entry.answer)?.answer ?? null;
  const unanswered = form.answers.filter((entry) => !entry.answer).map((entry) => entry.first);
  // With every child answered, a change starts from the children who gave the answer shown, not from all of them: another child's different answer is left alone.
  const sameAsMine = form.answers.filter((entry) => entry.answer && mine && entry.answer.decision === mine.decision).map((entry) => entry.first);
  const choose = !only && form.children.length > 1;
  const fields: FormField[] = [
    ...form.facts.map(([label, value, hint]): FormField => ({ kind: "static", label, value, ...(hint ? { hint } : {}) })),
    { kind: "static", label: "From", value: form.by, hint: `Sent ${dLong(form.sentOn)}${form.due ? ` · reply by ${dLong(form.due)}` : ""}` },
    ...(closed || !choose ? [] : [
      { kind: "checks", label: "This answer is for", required: true, options: form.children.map((kid) => kid.first), checked: unanswered.length ? unanswered : sameAsMine.length ? sameAsMine : form.children.map((kid) => kid.first), span: 2, hint: "Choose the children this answer covers. Answer again for the others if theirs is different." } as FormField,
    ]),
    ...(closed ? [] : [
      { kind: "choice", label: "Your answer", required: true, value: mine && !(choose && unanswered.length) ? (mine.decision === "YES" ? form.yes : form.no) : "", options: [form.yes, form.no] } as FormField,
      ...(form.ask ? [{ kind: "text", label: form.ask, required: true, value: mine?.text ?? "", when: { field: "Your answer", equals: form.yes } } as FormField] : []),
    ]),
  ];
  const answeredAlready = only ? Boolean(mine) : form.answers.some((entry) => entry.answer);
  return {
    kicker: `${form.kind} form${only ? ` · ${only.first}` : ""}`, title: form.title, mode: closed ? "view" : "form", readOnly: closed,
    sub: closed ? "The school has closed this form." : form.due && form.due < today ? "The date to reply by has passed, but the school has not closed it." : "Your answer goes to the school at once. You can change it until the school closes the form.",
    fields, confirmTitle: "Send your answer to the school?", commitLabel: answeredAlready ? "Change my answer" : "Send my answer", commitDone: "Answer sent", commitDoneBody: "The school can see it now.",
    submit: {
      endpoint: `${PW}/forms/${form.id}/answer`, method: "POST",
      ...(only ? { body: { childIds: [only.id] } } : {}),
      map: { "Your answer": "decision", ...(choose ? { "This answer is for": "childIds" } : {}), ...(form.ask ? { [form.ask]: "text" } : {}) },
      encode: { "Your answer": { [form.yes]: "YES", [form.no]: "NO" }, ...(choose ? { "This answer is for": Object.fromEntries(form.children.map((kid) => [kid.first, kid.id])) } : {}) },
    },
  };
}

/** What each child's answer is, in a line: one answer for all of them, or each child's own. */
function answerLine(form: SchoolForm): string {
  const words = (answer: FormAnswer) => (answer.decision === "YES" ? form.yes : form.no);
  const given = form.answers.filter((entry) => entry.answer);
  if (!given.length) return "";
  const same = given.every((entry) => entry.answer!.decision === given[0]!.answer!.decision) && given.length === form.answers.length;
  if (same || form.answers.length === 1) {
    const answer = given[0]!.answer!;
    return `You answered “${words(answer)}” on ${dLong(answer.at.slice(0, 10))}${answer.text ? ` · ${answer.text}` : ""}`;
  }
  return form.answers.map((entry) => `${entry.first}: ${entry.answer ? `“${words(entry.answer)}”` : "waiting"}`).join(" · ");
}

function formItem(form: SchoolForm, today: string, withChildren: boolean, only?: { id: string; first: string }): ListItem {
  const answered = only ? form.answers.find((entry) => entry.childId === only.id)?.answer ?? null : form.answer;
  const partly = !only && !answered && form.answers.some((entry) => entry.answer);
  const late = form.open && !answered && form.due !== null && form.due < today;
  const showing = only ? { ...form, answers: form.answers.filter((entry) => entry.childId === only.id) } : form;
  return {
    label: form.title,
    sub: answered || partly
      ? answerLine(showing)
      : `${form.kind} form${withChildren && form.children.length ? ` · ${form.children.map((kid) => kid.first).join(" and ")}` : ""}${form.due ? ` · reply by ${dLong(form.due)}` : ""}`,
    pill: answered ? (answered.decision === "YES" ? "Signed" : "Declined") : partly ? "Part answered" : late ? "Past its date" : form.due ? `Reply by ${dShort(form.due)}` : "Waiting",
    tone: answered ? (answered.decision === "YES" ? "positive" : "neutral") : late ? "negative" : "attention",
    viewLabel: answered || partly ? (form.open ? "Change" : "View") : "Review", drawer: formDrawer(form, today, only),
  };
}

const NO_FORMS_EMPTY = "No form is waiting. When the school sends a trip, leave or agreement form, it appears here.";

/**
 * What the rail's badge over this page is made of, said on the page itself.
 *
 * The badge counts both halves — a form the school sent and a consent it has never had an answer to
 * — and a parent who opened it expecting only forms read the number as wrong. The count is right;
 * what was missing was the page saying which half it came from.
 */
const madeOf = (waiting: number, unanswered: number) => {
  const parts = [
    waiting ? `${waiting} form${waiting === 1 ? "" : "s"} waiting for you` : "",
    unanswered ? `${unanswered} consent${unanswered === 1 ? "" : "s"} the school has never had an answer to` : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" and ") : "Nothing is waiting for you here";
};

/** A consent nobody has answered yet, counted the way the rail counts it: once for each child it is asked of. */
const unansweredIn = (types: Consent[], children: number) =>
  types.reduce((sum, type) => sum + (type.state === "Not recorded" ? (type.scope === "child" ? Math.max(1, children) : 1) : type.state === "Differs by child" ? type.children.filter((kid) => kid.state === "Not recorded").length : 0), 0);

function familyConsents(types: Consent[], me: ParentMe, forms: SchoolForm[], today: string, waiting: number): ParentContent {
  const unanswered = unansweredIn(types, stillHere(me.children).length);
  return {
    eyebrow: "Whole family", title: "Forms and consents",
    desc: `${madeOf(waiting, unanswered)}. Forms first, then every consent at a glance.`,
    rows: [
      row("1fr", [{ type: "list", title: "Forms waiting for you", sub: `Across ${stillHere(me.children).length === 1 ? "your child" : `all ${stillHere(me.children).length} children`}.`, items: forms.filter((form) => form.open && !form.answer).map((form) => formItem(form, today, true)), empty: NO_FORMS_EMPTY }]),
      ...(forms.some((form) => form.answer) ? [row("1fr", [{ type: "list" as const, title: "Forms you have answered", sub: "What you said for each child. You can change it until the school closes the form.", items: forms.filter((form) => form.answer).map((form) => formItem(form, today, true)) }])] : []),
      row("1fr", [{
        type: "table", title: "Consents at a glance", sub: "Each child has their own answer. Open a child to change one.",
        noun: "consent", nounPlural: "consents", dense: true, head: ["Purpose", "Status", "Recorded"],
        rows: types.map((type): TableRow => ({
          keywords: type.name, href: me.children[0] ? `/portals/parent/consents?child=${me.children[0].id}` : undefined,
          cells: [nameCell(type.name, type.covers, { avatar: false }), pill(type.state, TONE[type.state]), text(type.state === "Differs by child" ? type.children.map((kid) => `${kid.first}: ${kid.state.toLowerCase()}`).join(" · ") : type.on ? `${dLong(type.on)}${type.how ? ` · ${type.how}` : ""}` : "Never recorded")],
        })),
      }]),
    ],
  };
}

function childConsents(child: ParentMe["children"][number], types: Consent[], me: ParentMe, tab: string, forms: SchoolForm[], today: string, waiting: number): ParentContent {
  const { first, arm } = child;
  const unanswered = unansweredIn(types, 1);
  const head = {
    eyebrow: `${first} · ${arm}`, title: "Forms and consents",
    // Both halves carry their own number, so the one in the rail is never a figure the page cannot account for.
    tabs: [{ label: TABS[0]!, count: waiting || undefined }, { label: TABS[1]!, count: unanswered || undefined }], tab,
    desc: `${madeOf(waiting, unanswered)} for ${first}. Held under the school’s own consent register; changes are recorded at once.`,
  };
  if (tab === TABS[0]) {
    return { ...head, rows: [row("1fr", [{ type: "list", title: "Forms", sub: "Trips, leave and agreements the school needs you to answer.", items: forms.map((form) => formItem(form, today, false, { id: child.id, first })), empty: `No form for ${first}. When the school sends one, it appears here.` }])] };
  }
  return {
    ...head,
    rows: [row("1fr", [{
      type: "table", title: "What you have agreed to", sub: `Each line records who gave it, when, how and under which wording. What you say here is for ${first} alone; your notification channels are yours, so they read the same under every child.`,
      noun: "consent", nounPlural: "consents", dense: true, noRowOpen: true, head: ["Purpose", "Status", "Recorded", "", ""],
      rows: types.map((type): TableRow => ({
        keywords: type.name,
        cells: [
          nameCell(type.name, type.covers, { avatar: false }), pill(type.state, TONE[type.state]),
          { kind: "text", text: type.on ? `${dLong(type.on)}${type.how ? ` · ${type.how}` : ""}` : "Never recorded" },
          // A child who has left is read about, not asked about.
          ...(child.left && type.scope === "child" ? [{ kind: "text", text: "" }, { kind: "text", text: "" }] as TableCellKind[] : actions(type, me.school, child)),
        ],
      })),
      empty: "The school has not asked for any consent.",
    }])],
  };
}

