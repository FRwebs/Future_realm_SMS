import type { ReactNode } from "react";

import { birthDateProblem } from "@/lib/domain/birth-date";
import { emailProblem, phoneProblem } from "@/lib/domain/contact";
import { lineAmountProblem } from "@/lib/domain/typed-amount";

/**
 * The panel vocabulary the School Admin mockup builds every tab from.
 *
 * The mockup composes each tab as rows of panels, where a row declares its
 * column widths and holds one or more panels. These types mirror that exactly so
 * module content stays data rather than bespoke markup.
 */

/**
 * The mockup's status vocabulary. A state is never typed free-hand: every
 * figure, pill and chip in the product picks one of these.
 * ("negative" is the mockup's "critical".)
 */
export type PanelTone =
  | "neutral"
  | "positive"
  | "attention"
  | "negative"
  | "progress"
  | "submitted"
  | "withheld"
  | "sensitive"
  | "offline"
  | "vendor";

/** One chip in a row of them: lit when you are on it, drawn but not offered when there is nothing behind it. */
export type PanelChip = { label: string; href?: string; on?: boolean; disabled?: boolean };

/**
 * A label/value pair with an optional explanatory third line, and an optional
 * tone that colours the value — the mockup uses it for a fact that is itself a
 * state, such as two-step sign-in being on.
 */
export type PanelFact = [label: string, value: string, hint?: string, tone?: PanelTone | ""];

/**
 * What opens when a trigger is pulled.
 *
 * The mockup's drawer is either a record you are reading — a list of facts — or
 * a decision you are about to commit, which states plainly what it will do
 * before it does it, and what it changed afterwards.
 *
 * Triggers are data rather than callbacks so module content stays serializable
 * and can be authored on the server.
 */
/**
 * What a commit drawer actually sends.
 *
 * Authored as data for the same reason every other trigger is: content is
 * written on the server, and a callback cannot cross that boundary. Without
 * this a commit drawer only *looked* like it did something — it flipped a local
 * flag and showed "Done" while the record behind it never moved.
 */
export type DrawerSubmit = {
  endpoint: string;
  /** The page being looked at is about the record this removes: once the person has read that it is done, go here. */
  leaveTo?: string;
  method?: "POST" | "PATCH" | "PUT" | "DELETE";
  /** Sent as-is, so the drawer never has to know what the record is. */
  body?: Record<string, unknown>;
  /**
   * Field label → payload key, for a drawer that edits rather than confirms.
   * A field not listed here is shown and never sent, exactly as in a form
   * panel — which is what lets a drawer display a value the endpoint would
   * reject alongside the ones it accepts.
   */
  map?: Record<string, string>;
  /**
   * Field label → (what the person picked → what the endpoint stores).
   *
   * A select reads "Senior Secondary" and the column holds SENIOR_SECONDARY.
   * Putting the enum on screen to keep the payload honest is the wrong trade,
   * and a callback cannot travel in server-authored content — so the pairing
   * is carried as data beside the field it belongs to.
   */
  encode?: Record<string, Record<string, string>>;
  /**
   * Field label → [record key, entry key]: gathers many fields into one object, for an endpoint that
   * takes "who covers each of these" as a record. `encode` still applies to each value.
   */
  nest?: Record<string, [key: string, entry: string]>;
  /**
   * A send that costs something shows what it would do before it can be confirmed. On the review step the drawer asks this endpoint
   * (with the same body the save would carry) and shows its answer — `{ facts: [label, value, hint][], canSend, note }` — and the
   * confirm button stays shut while it cannot go. The endpoint changes nothing.
   */
  preview?: { endpoint: string };
  /** Set this and the drawer asks for a reason, sent under this key. */
  reasonKey?: string;
  reasonLabel?: string;
  /** A refusal that carries no reason cannot be acted on, so require it. */
  reasonRequired?: boolean;
};

export type DrawerStep = {
  title: string;
  /** One line on what this stage is for, shown under its title. */
  hint?: string;
  fields: FormField[];
};

/**
 * A document — a report card, a receipt, a fee schedule, an invoice — as data.
 *
 * The mockup shows these in a modal over the page they were opened from, with the page behind still
 * there, and prints the same paper. One spec draws both: the modal reads it, and so does the print page.
 */
export type DocCell = string | { text: string; tone?: PanelTone; bold?: boolean; mono?: boolean };
export type DocAct = { label: string; href?: string; drawer?: DrawerSpec; /** Prints the paper itself. */ print?: boolean; primary?: boolean };
export type DocumentSpec = {
  /** What the modal's bar calls it: "Report card preview". */
  heading: string;
  state?: { label: string; tone: PanelTone };
  meta?: string;
  letterhead: { name: string; place?: string; contact?: string; /** The school's mark, as a data image. */ logo?: string };
  kicker: string;
  title: string;
  ref?: string;
  /** Stamped across the paper, so it can never pass for something it is not: DRAFT, DUPLICATE, PAID. */
  stamp?: { text: string; tone: PanelTone };
  idents: Array<[string, string]>;
  tables?: Array<{ title?: string; heads: Array<{ label: string; align?: "left" | "center" | "right" }>; rows: DocCell[][] }>;
  totals?: Array<{ label: string; value: string; sub?: string; tone?: PanelTone }>;
  /** Lines that sum something up, right-aligned under the table: subtotal, VAT, total. */
  summary?: Array<{ label: string; value: string; strong?: boolean }>;
  groups?: Array<{ title: string; items: Array<[string, string]> }>;
  blocks?: Array<{ label: string; body: string; by?: string }>;
  /** Lines a person signs or stamps, with the image on file where there is one. */
  signatures?: Array<{ label: string; image?: string }>;
  /** A short list under the blocks: the payments against an invoice. */
  list?: { title: string; empty: string; items: Array<{ left: string; right: string }> };
  footNote?: string;
  footRef?: string;
  /** Said in the modal's footer, beside the actions. */
  note?: string;
  /** Others like this one, to move between without closing: the rest of the arm. */
  peers?: { label: string; items: Array<{ label: string; load: string; active?: boolean }> };
  acts?: DocAct[];
};

export type DrawerSpec = {
  kicker?: string;
  title: string;
  sub?: string;
  facts?: PanelFact[];
  /**
   * What kind of decision the modal is, in the mockup's own vocabulary.
   *
   * The mode is not decoration: it picks the chip at the top of the modal —
   * a tone, an icon and a plain label ("Full record", "Confirm before it
   * runs") — so a person knows what is about to happen before they read the
   * title. "edit" additionally takes the change in two stages.
   *
   * "read" is kept as the older name for "view".
   */
  mode?: "read" | "view" | "edit" | "form" | "decide" | "output" | "commit" | "info" | "document";
  /** Set, and the overlay is the paper itself rather than a drawer: a report card, a receipt, an invoice. */
  doc?: DocumentSpec;
  commitLabel?: string;
  commitNote?: string;
  commitDone?: string;
  commitDoneBody?: string;
  /**
   * How to take back what this just wrote, when the write can really be reversed. `{id}` is filled from the id the server answered with.
   * Left out, the done sheet offers no Undo — a button that did nothing would be a lie.
   */
  undo?: { endpoint: string; method?: "POST" | "DELETE"; label?: string };
  /** Omit and the drawer confirms without sending — a dry run, not a decision. */
  submit?: DrawerSubmit;
  /** What the sheet asks before it writes, when the title does not make a sentence of its own — "Send this to the school?". */
  confirmTitle?: string;
  /** What the sheet says will happen, where that turns on a switch: `on` when it is on, `off` otherwise, counted from what is ticked. */
  confirmBy?: { toggle: string; on: string; off: string; ticks?: string; counts?: Record<string, { students: number; families: number[] }> };
  /**
   * A form taken in stages.
   *
   * Some edits ask for more than fits in one honest glance — an address, then
   * the authority that registered it, then who answers for it. Splitting those
   * is not decoration: a single wall of boxes makes somebody skim, and the
   * fields people skim are the ones that end up wrong.
   *
   * Steps and `fields` are alternatives. A drawer with steps collects across
   * all of them and sends one payload at the end.
   */
  steps?: DrawerStep[];
  /**
   * Set on a staged form that the mockup takes as a page rather than a modal — enrolling a student,
   * onboarding a member of staff. The page walks the same steps with the stages named, shows what has been
   * entered so far, and reads each stage back before anything is written.
   */
  page?: {
    /** What the person is making, for the review page's header. */
    reviewDesc?: string;
    /** Said in the confirmation that stands between the last stage and the write. */
    confirmBody: string;
    railTitle: string;
    rail: Array<[string, string]>;
    /** Said under the last stage's form. */
    footNote?: string;
    back: { label: string; href: string };
  };
  /**
   * Inputs, for an "Edit …" drawer.
   *
   * The mockup opens editing in a drawer rather than an inline form, so the
   * drawer has to be able to collect values — without this every "Edit X"
   * trigger could only describe a change and then confirm it, which is the
   * same hollow gesture the commit button used to be.
   */
  fields?: FormField[];
  /**
   * A URL that answers with the rest of this drawer as JSON, read when it is opened. For a record that
   * would cost a query per row to prepare for a list nobody opens — the drawer shows what it knows
   * (title, kicker) while the rest arrives, and is replaced by it.
   */
  load?: string;
  /**
   * Offered once it has gone through, for the page that follows from it — "Back to the register".
   *
   * `inOnePress` additionally puts a button beside the main one that saves and goes straight there
   * without stopping on the done sheet. For a run of one-per-child forms — a form master's remark
   * for thirty-five children — the stop between each is most of the work: opening, writing, saving,
   * reading the confirmation and closing came to about six taps a child, some two hundred for a
   * class (MO-050).
   */
  next?: { label: string; href: string; inOnePress?: string };
  /**
   * Papers the record carries, opened straight from the drawer — the bank slip behind a reported
   * payment, the hospital card behind an absence. A fact can only say a file is there; this is how
   * the person reading it gets to look at the thing itself.
   */
  files?: Array<{ label: string; href: string }>;
  /**
   * A number this drawer exists to ring, offered as the first thing in it.
   *
   * "Call" on a guardian used to open a form to log a call that the app had no way of starting:
   * the number was printed as text and had to be read, remembered and typed into the dialler
   * (MO-046). With this set the drawer dials first and logs second — the button hands the number
   * to the phone, and the form underneath is there for afterwards.
   */
  call?: { number: string; label?: string; note?: string };
  /** A record that can be read but never edited — an audit entry, say. */
  readOnly?: boolean;
  readOnlyNote?: string;
  tone?: PanelTone;
  /**
   * Said above the values on the review stage of a form, e.g. "School days are
   * counted from the dates and the weekly pattern". The mockup gives every form
   * one, because the review is where a person decides whether to trust the save.
   */
  reviewNote?: string;
  /**
   * What opens when a record that was only being read is taken into editing —
   * the mockup's "Edit this record". A record is read first and changed on
   * purpose, so nobody lands in a form they did not ask for.
   */
  edit?: DrawerSpec;
  /** What the button into `edit` says, where "Edit this record" would be the wrong verb — "Notify them". */
  editLabel?: string;
  /**
   * Deleting the record this drawer shows. It always asks first, and says what
   * is being deleted and what it takes with it.
   */
  remove?: {
    endpoint: string;
    /** "event", "term" — used in "Delete this event?" */
    noun: string;
    warn?: string;
    done?: string;
    doneBody?: string;
    /** As on `DrawerSubmit`: where to go once the record this page was about is deleted. */
    leaveTo?: string;
  };
};

/** Where a trigger goes: another page, or a drawer over this one. */
export type Trigger = {
  href?: string;
  drawer?: DrawerSpec;
  /**
   * The href hands back a file rather than a page.
   *
   * A route that answers with a CSV is not somewhere the router can go: asked through the client
   * router it fetches, finds no page, and nothing happens — which is how "Export the day" came to
   * do nothing at all. Marked this way it is drawn as a plain link the browser downloads.
   */
  download?: boolean;
  /** The link leads somewhere whose purpose is to change a record, so a read-only school is shown it switched off. */
  writes?: boolean;
  /** Runs in the browser — for a surface that is built on the client and holds its own state. Never authored on the server. */
  run?: () => void;
};

export type TrayItem = {
  label: string;
  /** Said under the shelf when this segment is lit. */
  desc?: string;
  count: number;
  on?: boolean;
  /** A dot beside the count: something here is due, or recommended. */
  flag?: boolean;
  flagTone?: "due" | "rec";
  /** Name, value and whether the value is something owed — "Due", "2 required · by 12 Jan". */
  facts?: Array<[string, string, ("due" | undefined)?]>;
  /** The one thing to do with this section, said at the right of the line beneath. */
  cta?: { label: string } & Trigger;
} & Trigger;

export type KpiCard = {
  label: string;
  value: string;
  unit?: string;
  /*
   * A card has no second line. The figure and what it is called are the whole card; a sentence
   * under it was read after the number it qualified, which is too late to change how it was read.
   * Where the qualification matters it belongs in the label, or on the page the card links to.
   */
  tone?: PanelTone;
  /** Text of the card's link through to the list or record behind the figure. */
  link?: string;
  /** A name from the card icon set; left out, the label (then the shape of the figure) picks one. */
  icon?: string;
  /**
   * A figure that belongs to the device, not the school: how much work of this kind is still
   * waiting here. The page is drawn on the server, which cannot know, so the authored value stands
   * until the device has been read and then the real count replaces it.
   */
  device?: "ATTENDANCE" | "SCORE_ENTRY" | "OBSERVATION" | "ALL";
} & Trigger;

export type TableCellKind =
  | { kind: "text"; text: string; tone?: PanelTone; strong?: boolean; mono?: boolean }
  | {
      kind: "name";
      name: string;
      sub?: string;
      /** The mockup shows a 24px initials avatar unless a cell opts out. */
      avatar?: false;
      avatarTone?: PanelTone;
    } & Trigger
  | ({ kind: "pill"; label: string; tone?: PanelTone; /** A dot and the words, with no bubble round them — the People list's status. */ plain?: boolean } & Trigger)
  /** How full something is: a bar with the figure beside it, e.g. "34 / 32". */
  | { kind: "bar"; pct: number; label: string; tone?: PanelTone }
  /** A capability a tier either has or does not: a tick, or a muted dash. */
  | { kind: "mark"; ok: boolean }
  /** A cell drawn by the client that holds it — a score being typed. `plain` is what search and filters read. */
  | { kind: "node"; node: ReactNode; plain?: string }
  | ({ kind: "action"; label: string } & Trigger);

export type TableRow = {
  /** What a bulk action sends for this row. */
  id?: string;
  cells: TableCellKind[];
  /** Opened when the row itself is clicked. */
  drawer?: DrawerSpec;
  href?: string;
  /** This is the row whose page is open beside the list, so it stays tinted while that page is read. */
  current?: boolean;
  /** Free text the table's search box matches against, beyond the visible cells. */
  keywords?: string;
  /** When this row happened (an ISO time), for a filter that narrows by how recent it is. */
  at?: string;
  /**
   * What the row says on a phone when the table is a plain list of people: one line under the name, and the one thing about them that
   * needs a look. The other columns are the desktop's; a phone reads a person, not a grid.
   */
  phone?: { sub: string; note?: { label: string; tone: PanelTone } };
};

/**
 * A long table is sent one page at a time. The page the server drew, how many rows matched what was searched and chosen, and the address
 * that downloads all of them — so the table asks the server for the next page instead of holding every row.
 */
export type TableWindow = {
  /** What this table's controls are called in the address: `t0_1` is the second panel of the first row. */
  key: string;
  page: number;
  size: number;
  matched: number;
  total: number;
  q: string;
  /** The choice made on each filter, by its label. */
  filters: Record<string, string>;
  exportUrl: string;
  /** Where any other page of this table is read from (`/table-window`), given the search, filters and page wanted. */
  pageUrl: string;
};

/** A named dropdown over one column, e.g. ["State", "All", ["All","Marked","Unmarked"]]. */
export type TableFilter = {
  label: string;
  /** The option selected to begin with — usually the "all" one. */
  value: string;
  options: string[];
  /** Which column the filter narrows, by head index. Omit to match any cell. */
  column?: number;
  /**
   * What an option is looked for as, where the words on screen would match too much —
   * "Assigned" is inside "Unassigned". The row's `keywords` carry the token.
   */
  match?: Record<string, string>;
  /**
   * Option → hours. Choosing one keeps the rows whose `at` falls within that many hours of now: "Last 7 days". The first option ("Any date")
   * is the "all" one and never narrows.
   */
  since?: Record<string, number>;
  /**
   * Option → hours, looking the other way. Choosing one keeps the rows whose `at` falls between now
   * and that many hours ahead: "Next 7 days" on a calendar, where what has already happened is the
   * part you are trying to get past. The first option is the "all" one and never narrows.
   */
  within?: Record<string, number>;
  /** Option → page. Choosing one goes there instead of narrowing the rows: a switcher between arms or subjects. */
  go?: Record<string, string>;
};

export type PanelAction = {
  label: string;
  primary?: boolean;
  /** On a form: what this button adds to the body it saves with — a form with Save draft and Submit saves the same fields twice over, once as `final: false`, once as `final: true`. */
  submitBody?: Record<string, unknown>;
  /** On a form: what to say once this button's save has gone through, where it differs from the form's own. */
  submitDone?: string;
  /** On a form with a cost check: this button shows the message as one recipient would read it, and sends nothing. */
  phonePreview?: boolean;
  /** SVG path for the header's primary button. Defaults to a plus. */
  icon?: string;
  /** What the phone's floating button says, when the header's label is too long for a button — "Mark register", not "Mark JSS 2 Gold · 9 children". */
  phoneLabel?: string;
  /** On a table: download the rows as they are (or only the ticked ones, from the bulk bar) as a CSV. */
  export?: boolean;
  /**
   * On a table's bulk bar: the drawer acts on the ticked rows. Their `id`s are sent
   * under `key`, and the drawer says how many rows it applies to. On an action that
   * goes to a page (`href`) the ids travel on its query, comma-separated, under `key`.
   */
  selection?: { key: string; noun: string };
  /**
   * Drawn only at a phone's width.
   *
   * The page head is replaced on a phone by a plain title with no buttons, so an action the head
   * carries would otherwise be unreachable there. The workspace repeats those on the first panel's
   * strip and marks them with this, which hides them again on a laptop where the head has them.
   */
  phoneOnly?: boolean;
  /**
   * Drawn only from laptop width up.
   *
   * A phone draws every one of a page's shortcuts in its own row under the title, where the design
   * puts them (MO-023) — so the copies the workspace spills onto the first panel's strip, which are
   * for a laptop whose head card has room for only two, must not appear there as well.
   */
  laptopOnly?: boolean;
} & Trigger;

export type ListItem = {
  /** A small date tile (month over day) in place of the state dot — for a list that is read by when. */
  lead?: { top?: string; value: string; tone?: PanelTone };
  label: string;
  sub?: string;
  pill?: string;
  tone?: PanelTone;
  /** A small line under the pill, at the right edge — "34 children". */
  side?: string;
  /** A figure set bold above the pill, at the right edge — a sheet's average, "53.5". */
  figure?: string;
  /** SVG path for a round icon at the row's left, in place of a date tile. */
  icon?: string;
  /** A returned comment, quoted in a tinted box under the row's text. */
  quote?: string;
  /** Initials in a round tile at the row's left — a person, not a thing. */
  avatar?: string;
  /** One button at the row's right in place of the pill — "Call". */
  act?: { label: string; icon?: string; drawer?: DrawerSpec; href?: string };
  /** A thin progress line under the row's text, with its figure at the right — "21 of 34". */
  bar?: { pct: number; label: string; tone?: PanelTone };
  viewLabel?: string;
  /** Opened in a drawer, so a record reads the same wherever it is reached from. */
  facts?: PanelFact[];
  drawer?: DrawerSpec;
  href?: string;
  /** Runs in the browser, for a list built by a client surface (see `Trigger.run`). */
  run?: () => void;
};

/**
 * A term's short name for a chart axis: "T2 25/26".
 *
 * A term-by-term line can hold a dozen points, and "Second Term 2025/2026"
 * under each one would collide into a grey smear. This is the form the mockup
 * uses on its own axes.
 */
export function termShort(term: string, session: string): string {
  const n = /first/i.test(term) ? "T1" : /second/i.test(term) ? "T2" : /third/i.test(term) ? "T3" : term.replace(/ Term$/, "");
  const years = session.match(/(\d{4})\D+(\d{4})/);
  return years ? `${n} ${years[1]!.slice(2)}/${years[2]!.slice(2)}` : `${n} ${session}`;
}

/**
 * One day in a `calendar`. A blank cell is the padding before a month's first
 * weekday — it is not a day, so it says nothing and does nothing.
 */
export type CalendarCell = {
  label: string;
  /** The one line inside the cell: what the mark was, or why there is none. */
  note?: string;
  tone?: PanelTone;
  /** Ringed, because it is today. */
  today?: boolean;
  blank?: boolean;
  /** A Saturday or Sunday: drawn without a tile on a phone, as the mockup's are. */
  weekend?: boolean;
} & Partial<Trigger>;

/** One point on a `line` panel. A null value is a gap — the line breaks rather than being drawn across it. */
export type LinePoint = {
  label: string;
  v: number | null;
  /** Shown above the point instead of the figure, where the value is a state rather than a number. */
  vLabel?: string;
  tone?: PanelTone;
  tip?: string;
  /** The point being read: this week, this term. */
  on?: boolean;
  /** Where clicking the point goes. */
  href?: string;
};

export type BarRow = {
  label: string;
  value: number;
  /** Rendered at the end of the bar, e.g. "94.2%" or "₦1.2m". */
  display: string;
  sub?: string;
  tone?: PanelTone;
};

export type TileItem = {
  label: string;
  sub?: string;
  tone?: PanelTone;
  /** SVG path for the tile's icon chip. Defaults to the mockup's arrow. */
  icon?: string;
} & Trigger;

export type PickerOption = { value: string; label: string; sub?: string; group?: string };
export type MatrixRow = {
  key: string;
  label: string;
  sub?: string;
  /** Columns that can never be ticked on this row. */
  lock?: string[];
  /** The module this row belongs to; hidden unless `groupFrom` ticks it. */
  group?: string;
};
/** An SMS price that grows with the message: what one part to everybody costs, and the field the message is typed in. */
export type SmsPrice = { field: string; credits: number; naira: number; about?: boolean };

export type LineColumn = {
  key: string;
  label: string;
  kind?: "text" | "select";
  options?: string[];
  num?: boolean;
  w?: string;
  placeholder?: string;
  /** Every row needs a sum of money here, 0 or more; the row is named by its first column when it is not. */
  money?: boolean;
};

/**
 * One field of a form panel.
 *
 * These are the mockup's own field kinds. A form is the only panel a person
 * types into, so it is the one place the product shows a control rather than a
 * value — a settings page rendered as a list of facts reads as a report.
 */
const PHONE_LABEL = /^(mobile( number)?|phone( number)?|(second contact|next of kin|emergency contact|guardian)['’]?s? (number|phone)|next of kin number)$/i;
const EMAIL_LABEL = /^(work |personal |guardian )?email( address)?$/i;

/** Why an amount typed into a field is not acceptable, in words — or null when it is, or when the field has no limits. */
export function amountProblem(field: { kind: string; label?: string; amount?: { min?: number; max?: number; over?: string; under?: string }; age?: { min: number; max: number }; notAfter?: { day: string; says: string }; notBefore?: { day: string; says: string }; cols?: unknown }, value: unknown): string | null {
  if (field.kind === "lines") {
    const cols = (field.cols ?? []) as LineColumn[];
    const money = cols.find((col) => col.money);
    if (!money) return null;
    const rows = (value as Array<Record<string, string>> | undefined) ?? [];
    return rows.map((row, index) => lineAmountProblem(row[cols[0]!.key] || `Line ${index + 1}`, row[money.key])).find(Boolean) ?? null;
  }
  if (field.kind === "text" && field.age) return birthDateProblem(String(value ?? ""), field.age);
  if (field.kind === "text" && field.notAfter && String(value ?? "") > field.notAfter.day) return field.notAfter.says;
  if (field.kind === "text" && field.notBefore && String(value ?? "") && String(value) < field.notBefore.day) return field.notBefore.says;
  if (field.kind === "text" && "label" in field) {
    const label = String((field as { label?: unknown }).label ?? "");
    // A phone number or an email address is checked for its shape as it is typed; the country's own rule is the server's.
    if (PHONE_LABEL.test(label)) return phoneProblem(String(value ?? ""), { country: "shape only" });
    if (EMAIL_LABEL.test(label)) return emailProblem(String(value ?? ""));
  }
  const limits = field.kind === "text" ? field.amount : undefined;
  if (!limits) return null;
  const text = String(value ?? "").replace(/[₦$£€\s,]/g, "");
  if (!text) return null;
  const figure = Number(text);
  if (!Number.isFinite(figure)) return "Type the amount as a number, like 5000.";
  if (limits.max !== undefined && figure > limits.max) return limits.over ?? `That is more than ${limits.max}.`;
  if (limits.min !== undefined && figure < limits.min) return limits.under ?? `That is less than ${limits.min}.`;
  return null;
}

export type FormField = {
  label: string;
  hint?: string;
  /** Fills the whole row rather than one column. */
  span?: 2;
  required?: boolean;
  optional?: boolean;
  /** Shown to the right of a text field, e.g. "characters". */
  unit?: string;
  /** Shown only while another field holds (or includes) a value, e.g. a duty question for a non-teaching role. */
  when?: { field: string; equals?: string | string[]; includes?: string; excludes?: string };
} & (
  | {
      kind: "text"; value?: string; placeholder?: string; readOnly?: boolean; type?: "text" | "password" | "date" | "time";
      /** A figure that must stay within limits — an amount to pay cannot be more than is owed. `over` / `under` say so in words. */
      amount?: { min?: number; max?: number; over?: string; under?: string };
      /** For a date of birth: the ages (in years) the form accepts. A day in the future is never accepted. */
      age?: { min: number; max: number };
      /** Asked of the server as the step is left: `GET <check>?value=…` answers `{ data: { problem } }`. */
      check?: string;
      /** What to offer when the server answers `join: true`: a form that opens with what was typed already in it. */
      offer?: { label: string; into: string; drawer: DrawerSpec };
      /** The latest day a date may be, as YYYY-MM-DD — a payment cannot have been made tomorrow. */
      notAfter?: { day: string; says: string };
      /** The earliest day a date may be — a reply cannot be due yesterday. */
      notBefore?: { day: string; says: string };
    }
  | { kind: "area"; value?: string; placeholder?: string }
  | { kind: "select"; value?: string; options: string[]; /** Takes this value whenever another field changes to the key. */ seeds?: { field: string; sets: Record<string, string> }; /** The options depend on another field: what that field holds picks the list, and the field falls back to the list's first option when its answer is no longer in it. */ optionsBy?: { field: string; options: Record<string, string[]> } }
  | { kind: "toggle"; on?: boolean; onLabel?: string; offLabel?: string; seeds?: { field: string; sets: Record<string, boolean> } }
  | {
      kind: "choice";
      value?: string;
      options: string[];
      /**
       * Options that cannot be picked, by option, with the reason. A channel with no provider behind it
       * is still shown — an owner has to see that SMS exists and why it will not go — but it cannot be
       * ticked, and a message cannot be sent on it in the belief that a family was reached (MO-011).
       */
      unavailable?: Record<string, string>;
    }
  | {
      kind: "checks";
      checked?: string[];
      options: string[];
      /** Lay short options out as one wrapping line. */
      row?: boolean;
      /** Lets the person type an option the list does not hold; it becomes a real, ticked one. */
      addable?: boolean;
      addPlaceholder?: string;
      addLabel?: string;
      /** Starts again from the set for another field's value whenever that field changes. */
      seeds?: { field: string; sets: Record<string, string[]> };
      /** The options offered depend on another field: what that field holds picks the list; ticks no longer on it are dropped. */
      optionsBy?: { field: string; options: Record<string, string[]> };
    }
  | {
      kind: "static";
      value: string;
      /** What it says depends on another field: the case for that field's current value, else `value`. */
      by?: {
        field: string;
        cases: Record<string, { value: string; hint?: string; perPart?: SmsPrice }>;
        /** A second field the answer also depends on (a switch reads "on" or "off"): its case is looked up first as "<first>|<second>". */
        and?: string;
      };
      /**
       * The product of two other fields, worked out as they are typed.
       *
       * A quantity and a unit price with no line total beside them makes the reader do the
       * multiplication, or save and go and look. `money` writes the answer in naira.
       */
      times?: { fields: [string, string]; money?: boolean; empty?: string };
      /**
       * A plain-English summary of other fields as they stand: one sentence for each, in order. A list reads as its items, a switch as
       * `yes` or `no`, anything else as what is in it. It is how a review says what the answers above add up to.
       */
      echo?: Array<{ lead: string; field: string; as?: "list" | "switch"; yes?: string; no?: string; empty?: string; suffix?: string }>;
    }
  /** Many people (or things) picked from a searchable list, with the chosen ones shown beside it. */
  | { kind: "picker"; options: PickerOption[]; checked?: string[]; placeholder?: string; noun?: string; nounPlural?: string; groupAll?: string }
  /**
   * Rows down, actions across: a tick for each. A row may belong to a group (a module), and a
   * group's rows are only offered while another field ticks that group. `seeds` replaces the
   * ticks when the field it names changes, so a role chosen as a starting point arrives set.
   */
  | {
      kind: "matrix";
      cols: string[];
      rows: MatrixRow[];
      checked?: string[];
      /** Ticks that hold for only part of their row — drawn as a dash while they stay ticked. */
      partial?: string[];
      rowHead?: string;
      quick?: Array<{ label: string; set: "view" | "all" | "none" }>;
      groupFrom?: string;
      seeds?: { field: string; sets: Record<string, string[]> };
    }
  /** Rows a person writes: each column a text, a number or a choice. */
  | {
      kind: "lines";
      cols: LineColumn[];
      rows?: Array<Record<string, string>>;
      blank: Record<string, string>;
      addLabel?: string;
      presets?: Array<{ label: string; rows: Array<Record<string, string>> }>;
    }
  /**
   * A file the school keeps on record — a logo, a signature, a stamp. Three
   * choices, in this order: keep what is there, upload a new one, remove it.
   * Choosing the second opens a file picker; the image is shrunk in the browser
   * and kept on the record as it is, so nothing depends on a file store.
   */
  | { kind: "asset"; options: [keep: string, upload: string, remove: string] }
  /**
   * A document a person attaches: a scan or a photo of the paper. Read in the browser and sent whole as a data URL with its name, so the
   * answer is `{ name, data, size }`; a file larger than `maxKb` is refused where it is chosen, not after the upload.
   */
  | { kind: "file"; accept?: string; maxKb?: number }
);

/**
 * What a form does when it is saved.
 *
 * `map` names which fields travel and under what key, so a form can show a
 * field the endpoint does not accept (a name the school sets) without silently
 * dropping it into a payload that would be rejected.
 */
export type FormSubmit = {
  endpoint: string;
  method?: "PATCH" | "POST";
  /** Sent as-is, beside whatever the fields contribute. */
  body?: Record<string, unknown>;
  /** Field label → payload key. A field not listed here is never sent. */
  map: Record<string, string>;
  /**
   * Field label → (what the person picked → what the endpoint stores), and field label →
   * [record key, entry key] for an endpoint that takes many fields as one object. Both mean exactly
   * what they mean on a drawer: a form written on the page and the same form in a drawer post the
   * same thing.
   */
  encode?: Record<string, Record<string, string>>;
  nest?: Record<string, [key: string, entry: string]>;
  /**
   * A send that costs something does not go on the first press. Where this is set, the primary button first asks this endpoint (with
   * the same body the save would carry) what would happen, shows the answer — facts, and whether it can go — and only a second press
   * saves. The endpoint answers `{ facts: [label, value, hint][], canSend, note }` and changes nothing.
   */
  preview?: { endpoint: string; confirmLabel?: string };
  /** What to say once it has saved. */
  done: string;
  /** Clear these fields after a successful save, e.g. password boxes. */
  clearOnSuccess?: string[];
  /** Draw the page again after a successful save — for a setting that changes how the page itself is drawn, like the language. */
  refreshAfter?: boolean;
};

export type CourseCard = {
  title: string;
  meta: string;
  /** SVG path for the icon chip. */
  icon?: string;
  pill: string;
  tone: PanelTone;
  /** "Why this is for you" — said in a green strip under the title. */
  why?: string;
  /** 0–100. Omit for a course that has not been opened. */
  pct?: number;
  progress?: string;
  cta: string;
  href: string;
};

export type StepItem = {
  label: string;
  sub?: string;
  /** The number in the step's dot, where the steps are a window onto a longer run (the 9th child of 30). */
  n?: number;
  state: "done" | "current" | "todo" | "blocked";
  /** Where the stage opens — the applicants behind a pipeline count, say. */
  href?: string;
};

/**
 * One thing standing between the school and a deadline. Each names the record
 * that clears it and the person who owns it — never a bare count.
 */

/**
 * A register: the class's roll, taken as one action.
 *
 * This is the first panel whose interaction the vocabulary cannot express as
 * triggers — a status per child, submitted together. The panel carries the
 * roll and the endpoint; the renderer owns the grid, exactly as `form` does.
 */
export type RosterStudent = {
  id: string;
  name: string;
  admissionNumber: string | null;
  /** What is already marked for this day, if anything. */
  status: "PRESENT" | "ABSENT" | "LATE" | "EXCUSED" | null;
};

/**
 * Changing tier part-way through a term.
 *
 * A panel rather than a drawer because the figure moves as the school picks a
 * tier: the headcount, the days left and the prorated difference are read back
 * from the server for the tier under the cursor, and a drawer carries authored
 * data that cannot be recomputed. The school should see the number it will be
 * charged before it agrees to it.
 */
export type TierChangePanel = {
  type: "tierChange";
  title: string;
  sub?: string;
  meta?: string;
  /** The tier the school is on now. */
  currentTier: { key: string; name: string; rate: number };
  /** Everything it could move to, dearest and cheapest alike. */
  tiers: Array<{ key: string; name: string; rate: number }>;
  /** Where a preview is read from, and where a change is posted. */
  previewEndpoint: string;
  changeEndpoint: string;
  /** A change already scheduled, which a new choice replaces. */
  pending?: { tier: string; from: string | null } | null;
  cancelEndpoint?: string;
  /** The term every figure on this panel is "per", and the dates it covers. */
  term?: { label: string; startDate: string; endDate: string } | null;
  /** The roll the next bill is counted from. */
  headcount?: number;
};

export type RosterPanel = {
  type: "roster";
  title: string;
  sub?: string;
  meta?: string;
  date: string;
  classId: string;
  classes: Array<{ id: string; name: string; students: number }>;
  students: RosterStudent[];
  /** Where the whole register is posted, in one request. */
  endpoint: string;
  done: string;
  /** Shown instead of the grid when there is nobody to mark. */
  emptyNote?: string;
};

/**
 * A register being taken: a status for every child of an arm on one day, kept as a draft until it
 * is submitted whole. The component owns the grid; the panel carries the roll and what the server
 * says about it.
 */
export type MarkerStudent = {
  id: string;
  roll: number;
  name: string;
  adm: string;
  status: "PRESENT" | "ABSENT" | "LATE" | "EXCUSED" | null;
  reason: string;
  reasonCode: string;
  termRate: number | null;
  /** The family told the school about this day and the school accepted it. */
  noticed?: boolean;
};

export type MarkerPanel = {
  type: "marker";
  classId: string;
  arm: string;
  date: string;
  label: string;
  /** The register as it stood when this page was drawn, so a later save cannot overwrite somebody else's unseen change. */
  version?: string | null;
  students: MarkerStudent[];
  reasons: string[];
  /** new, draft or submitted. */
  mode: string;
  /** Null when the person can edit; otherwise the reason they cannot. */
  whyNot: string | null;
  backdated: boolean;
  cutoff: string;
  /** Which marks the school will not save without a reason: absences only, absences and late arrivals, or none. */
  reasonRule?: "absent" | "absentLate" | "optional";
  startedAt: string | null;
  markedAt: string | null;
  draftEndpoint: string;
  submitEndpoint: string;
  overviewHref: string;
};

/** One column of a score sheet, pinned to the sheet when it was begun. */
export type SheetColumn = { key: string; id: string | null; code: string; name: string; short: string; max: number; weight: number; /** Its entry window is shut and nothing is taken with a reason: the box cannot be typed in. */ closed?: boolean };

export type SheetRowData = {
  id: string;
  name: string;
  adm: string;
  /** Column key → what is entered: a mark, "ABS" for absent, or null for nothing yet. */
  cells: Record<string, number | "ABS" | null>;
  /** What the other sheets of this child say, for the anomaly check. */
  others: number | null;
};

/**
 * A score sheet being entered: every child of an arm against the components of one subject.
 * Blank is not zero and absent is not zero, so the three states stay distinct all the way down.
 */
export type SheetEntryPanel = {
  type: "sheet";
  classId: string;
  subjectId: string;
  arm: string;
  subject: string;
  columns: SheetColumn[];
  rows: SheetRowData[];
  /** What an absent mark does this term — the grid totals by the same rule the server uses. */
  absence?: import("@/lib/domain/score-total").AbsenceRule;
  /** Grade bands in force, highest first. */
  bands: Array<{ label: string; min: number }>;
  passMark: number;
  /** Null when it can be typed into; otherwise why not. */
  whyNot: string | null;
  frameworkLabel: string;
  /** Which assessments closed and may still be entered with a reason. */
  late?: string;
  saveEndpoint: string;
  /** Deleting the whole entry: asks why, and says what goes with it. */
  remove?: DrawerSpec;
  previewHref: string;
  backHref: string;
  status: string;
};

/** A strip of days (or weeks) that can be walked: each is a link to the same page on another date. */
export type DayStripPanel = {
  type: "days";
  title: string;
  sub?: string;
  days: Array<{ label: string; sub?: string; href: string; state: "now" | "done" | "missing" | "plain" }>;
};

export type BlockerItem = {
  title: string;
  detail: string;
  action: string;
  tone?: PanelTone;
} & Trigger;

/**
 * One unit of outstanding work, with the person it sits with.
 * The mockup's trackers always name an owner and an age — never a bare count.
 */
export type TrackerRow = {
  unit: string;
  sub?: string;
  owner: string;
  role: string;
  state: string;
  age: string;
  overdue?: boolean;
  /** Where the work that clears it is done. */
  href?: string;
  /** How many records are behind the row; zero reads as clear. */
  count?: number;
  /** Opened by the row's own action, for work done in place rather than elsewhere. */
  drawer?: DrawerSpec;
  /** What that action says. */
  act?: string;
};

/** One cell of an editable grid: a figure or a sentence a person may type over. */
export type GridCell = {
  value: string;
  /** Not typed into. */
  static?: boolean;
  num?: boolean;
  bold?: boolean;
  /** Draws it as wrong (a rung that pays less than the one below it). */
  bad?: boolean;
  placeholder?: string;
  /** Chosen from a list rather than typed. */
  options?: string[];
  /** Shown in full naira, grouped, instead of as typed. */
  naira?: boolean;
  /** Worked out from other cells of the row: "c2 + c3", "(c2 + c3) * 12". Cells count from 0. */
  calc?: string;
};

export type GridRow = {
  /** What a save sends this row back as. */
  id?: string;
  cells: GridCell[];
  /** Offers to remove the row, which calls this endpoint. */
  remove?: { endpoint: string; method?: "DELETE" | "POST"; warn: string };
};

/**
 * A table whose cells are typed over in place — the pay ladder, the allowances, the KPI set.
 * Nothing is written until Save; the meter says whether what is typed is acceptable.
 */
export type GridPanel = {
  type: "grid";
  title: string;
  sub?: string;
  meta?: string;
  tag?: string;
  tagTone?: PanelTone;
  head: string[];
  /** Grid columns template, e.g. "0.4fr 1.05fr 0.85fr". */
  cols?: string;
  /** Column indexes laid right-aligned. */
  right?: number[];
  rows: GridRow[];
  /** Buttons that reshape a column: "grow" compounds `rate` % a row from the first, "flat" copies the first, "reset" restores. */
  presets?: Array<{ label: string; column: number; apply: "grow" | "flat" | "reset"; rate?: number; on?: boolean }>;
  presetLabel?: string;
  /** A last row the person fills in and adds. */
  draft?: { label: string; cells: GridCell[]; add: { endpoint: string; method?: "POST"; keys: string[]; body?: Record<string, unknown> } };
  /** A reading of a column's total against a target. */
  meter?: { label: string; column: number; target: number; each?: [number, number]; unit?: string; note: string; okNote: string };
  /** Where Save sends the typed values: one object per row, by `keys`. */
  save?: { endpoint: string; method?: "PATCH" | "POST" | "PUT"; keys: string[]; label?: string; body?: Record<string, unknown>; done: string };
  acts?: PanelAction[];
  foot?: string;
};

/** One stage of a process: who acts, what they may do, how long they have, what happens if they do nothing. */
export type FlowStage = {
  name: string;
  who: string;
  does: string;
  scope: string;
  win: string;
  silence: string;
  notify: string[];
};

/** A process shown as its stages in order, each editable, movable and removable. */
export type FlowPanel = {
  type: "flow";
  flow: string;
  title: string;
  sub?: string;
  tag?: string;
  tagTone?: PanelTone;
  stages: FlowStage[];
  /** The stage the live item is at, if one is. */
  nowIndex?: number;
  /** A line generated from the stages. */
  plain?: string;
  presets?: Array<{ label: string }>;
  rules?: string[];
  /** Drawers for each stage's edit form, same order as `stages`, then one for adding. */
  editDrawers: DrawerSpec[];
  addDrawer: DrawerSpec;
  endpoint: string;
  acts?: PanelAction[];
};

export type Quote = { label: string; by: string; role?: string; when?: string; pill?: string; tone?: PanelTone; text?: string; emptyText?: string; act?: string; trigger?: Trigger; /** Pictures that go with it — addresses the browser can fetch with the reader's own sign-in. */ photos?: string[] };
export type QuotesPanel = { type: "quotes"; title: string; sub?: string; quotes: Quote[] };

export type Panel =
  | {
      type: "kpi";
      /** Names what the row counts. Left out, the tab's own heading is used. */
      title?: string;
      /** The line under it: the term the figures are for, or how to read them. */
      sub?: string;
      per?: number;
      /**
       * Draw the cards straight onto the page with no panel around them and no
       * heading. The School Admin mockup heads every run of figures; the
       * student's own pages let the cards stand on their own, each already a
       * bordered tile — a panel around them would be a second border.
       */
      bare?: boolean;
      /** On a phone, every card the same: the School Admin mockup does not lead its figures with a dark one. */
      flat?: boolean;
      cards: KpiCard[];
    }
  | {
      type: "tracker";
      title: string;
      sub?: string;
      meta?: string;
      rows: TrackerRow[];
      /** What the count of rows with nothing outstanding is called, e.g. "checks clear". */
      noun?: string;
      /** Ways the rows can be grouped, e.g. ["By issue type", "By owner"]. */
      groups?: string[];
      /** Rows for a group that is a different reading of the findings, not a re-sort of `rows`. */
      groupRows?: Record<string, TrackerRow[]>;
      /** Shown when nothing is outstanding. */
      clear?: { title: string; body: string };
    }
  | {
      type: "table";
      /** Lifted off the page: offered as one line at its foot, which opens it. The rule behind a page without making the page half rules. */
      tuck?: string;
      tuckIcon?: string;
      tuckKicker?: string;
      tuckNote?: string;
      title: string;
      sub?: string;
      meta?: string;
      tag?: string;
      tagTone?: PanelTone;
      head: string[];
      /**
       * A hand-written weight per column, e.g. "1.25fr 0.95fr 1.5fr".
       *
       * An opinion, not a rule: it is averaged with what the column actually holds, so a template
       * written before the data grew cannot squeeze a column of long names. Left out, the content
       * decides on its own.
       */
      cols?: string;
      rows: TableRow[];
      acts?: PanelAction[];
      /*
       * A table has no foot. Nothing is drawn under the rows, so there is no field to write one
       * into: a qualifier is read after the rows it qualifies, which is too late to change how they
       * were read. Say it in the heading, in `sub`, or `tuck` the rule to the foot of the page.
       */
      /** Shown instead of rows when there are none. */
      empty?: string;
      /** The cells are themselves the controls, so a row does not also open a record behind them. */
      noRowOpen?: boolean;
      /** Placeholder for the table's own search box. */
      search?: string;
      filters?: TableFilter[];
      /** Set by the server on a long table: `rows` is one page of a longer list. */
      window?: TableWindow;
      /** Rows can be ticked, which reveals the bulk actions. */
      selectable?: boolean;
      bulkActs?: PanelAction[];
      /** Rows per page. Omit to show every row. */
      per?: number;
      /** Totals laid under the last page, e.g. a leave table's days taken. */
      summaryRows?: TableCellKind[][];
      emptyTitle?: string;
      emptyBody?: string;
      /** What one row is, for counts: "3 arms", "no teachers match". */
      noun?: string;
      nounPlural?: string;
      /** A wide table that fits its panel instead of sliding: tighter cells and headings that wrap, for tables of many small figures. */
      dense?: boolean;
      /**
       * The mockup's People list: no heading row above the search, and a pale column heading in small capitals instead of the dark band.
       * `title` is still what an export is named.
       */
      plain?: boolean;
    }
  | {
      type: "list";
      /** On a phone a long list is searchable; this turns the box off where the list is a to-do, not a directory. */
      noFind?: boolean;
      /**
       * What the search box says it looks through, where "Find by name" is wrong — a list of
       * request types, of papers, of events. Left out, the box reads from the list's own noun.
       */
      search?: string;
      /** What one row of this list is, for the search box and the empty line — "request type", "paper". */
      noun?: string;
      /** Lifted off the page: offered as one line at its foot, which opens it. The rule behind a page without making the page half rules. */
      tuck?: string;
      tuckIcon?: string;
      tuckKicker?: string;
      tuckNote?: string;
      title: string;
      sub?: string;
      meta?: string;
      tag?: string;
      tagTone?: PanelTone;
      items: ListItem[];
      acts?: PanelAction[];
      readOnly?: boolean;
      foot?: string;
      /** Said when there is nothing in the list, rather than leaving an empty box. */
      empty?: string;
    }
  | {
      type: "facts";
      /** Lifted off the page: offered as one line at its foot, which opens it. The rule behind a page without making the page half rules. */
      tuck?: string;
      tuckIcon?: string;
      tuckKicker?: string;
      tuckNote?: string;
      title: string;
      sub?: string;
      meta?: string;
      tag?: string;
      tagTone?: PanelTone;
      facts: PanelFact[];
      acts?: PanelAction[];
      foot?: string;
      /** On a teacher's phone this block is one folded row that opens on a tap, as the mockup draws its rules. */
      phoneFold?: boolean;
      show?: "desktop" | "phone";
      /**
       * Facts per row. The mockup lays them out as an auto-fit grid, so `per`
       * only widens the minimum column: 1 gives one wide column of prose.
       */
      per?: number;
    }
  | {
      type: "note";
      /** Lifted off the page: offered as one line at its foot, which opens it. The rule behind a page without making the page half rules. */
      tuck?: string;
      tuckIcon?: string;
      tuckKicker?: string;
      tuckNote?: string;
      title?: string;
      body: string;
      tone?: PanelTone;
      /** SVG path for the note's icon chip. Defaults to the mockup's warning triangle. */
      icon?: string;
      acts?: PanelAction[];
      /** The note says the service did not answer: the page asks until it does, then reads itself again. */
      awaitService?: boolean;
      /** Drawn on one kind of screen only. A phone has no room for the desktop's explanations; a laptop has no use for the phone's. */
      show?: "desktop" | "phone";
    }
  | RosterPanel
  | TierChangePanel
  | MarkerPanel
  | DayStripPanel
  | SheetEntryPanel
  | { type: "bars"; title: string; sub?: string; rows: BarRow[]; foot?: string }
  /**
   * A month of days as a grid, each saying what happened on it.
   *
   * A calendar is the one shape that answers "which days" without being read
   * line by line: a parent scanning a term for absences sees the pattern — a
   * run of Mondays, a week in March — that the same days as a list would hide.
   * Weekend columns are simply left out, because a school week is five days and
   * a seven-column grid spends two of them on nothing.
   */
  | {
      type: "calendar";
      title: string;
      sub?: string;
      /** Columns — five for a school week. */
      per?: number;
      /** The column headings. */
      dow?: string[];
      /** Which month is being shown, as chips above the grid. */
      acts?: Array<{ label: string; href: string; on?: boolean; count?: number }>;
      cells: CalendarCell[];
      /** What the colours mean. Left out, no key is drawn. */
      legend?: Array<{ label: string; tone: PanelTone }>;
      foot?: string;
    }
  /**
   * A measure over time: one point per day, week, term or cycle, joined by a
   * line, with the range the values actually occupy filling the plot rather
   * than a 0–100 axis that flattens them. Where the measure has a target, it is
   * drawn behind as a dashed rule.
   *
   * Only for something ordered, where the space between two points means
   * elapsed time. Comparing categories — grades, payment methods, classes —
   * is what `bars` is for: a line across those draws a slope through a gap
   * where no value exists.
   */
  | {
      type: "line";
      title: string;
      sub?: string;
      points: LinePoint[];
      /** The figure the measure is out of. 100 for a percentage. */
      ceiling?: number;
      target?: { value: number; label: string };
      /** What the point colours mean. Left out, no key is drawn. */
      keys?: Array<{ label: string; tone: PanelTone }>;
      /** A unit to put after each figure, for a measure that is not a percentage. */
      unit?: string;
      /** Said instead of an empty pair of axes when there is nothing on record yet. */
      empty?: string;
      foot?: string;
    }
  /**
   * A segmented shelf: every section on one line with its count, the one you are on lit, and beneath it one line on what that section
   * holds, what it costs and who awards it. Each segment goes to its own page, so which one is lit is the server's to say.
   */
  | { type: "tray"; items: TrayItem[]; /** The small line of type above the shelf saying what the segments are. */ eyebrow?: string }
  /**
   * Two rows of chips that pick a session and then a term inside it, with what
   * that term's figures are worth beside them — "In progress · week 7", or
   * "Final · published 14 July". A term the student has no record for is drawn
   * but not offered, so a gap in their history reads as a gap rather than as a
   * missing chip. Each chip goes to its own address, so what is lit is the
   * server's to say.
   */
  | {
      type: "termFilter";
      sessions: PanelChip[];
      terms: PanelChip[];
      /** One line explaining the shape of what is on offer — why a term is not there. */
      hint?: string;
      status: string;
      statusTone?: PanelTone;
      /** Shown while a past term is being read, to get back to the one running. */
      back?: { label: string; href: string };
    }
  | {
      type: "tiles";
      title: string;
      sub?: string;
      meta?: string;
      tag?: string;
      tagTone?: PanelTone;
      per?: number;
      tiles: TileItem[];
    }
  /**
   * What this device itself knows and the server cannot: whether it is online, what it has queued, and how much
   * of the browser's storage it holds. Drawn on the device, so it is always about the device being used.
   */
  | { type: "device"; title?: string; sub?: string }
  | {
      type: "steps";
      title?: string;
      sub?: string;
      steps: StepItem[];
      foot?: string;
      /** Arrows either side, for steps that are a window onto a longer run. */
      prevHref?: string;
      nextHref?: string;
      prevTitle?: string;
      nextTitle?: string;
      /** Said at the right of the bar: "8 of 9 · Business Studies JSS 2 Gold". */
      note?: string;
    }
  | {
      type: "form";
      title?: string;
      sub?: string;
      meta?: string;
      tag?: string;
      tagTone?: PanelTone;
      /** 1 widens the minimum column, for fields whose value is a sentence. */
      per?: number;
      fields: FormField[];
      /** Wires the primary action to a real endpoint. */
      submit?: FormSubmit;
      formNote?: string;
      formNoteTone?: "critical";
      actions?: PanelAction[];
    }
  | { type: "quote"; body: string; attribution?: string }
  /**
   * A purpose-built surface that the panel vocabulary cannot draw — a scheme of work with its week ribbon, a note being written.
   * The server names the component and hands it its data; the component is looked up in the embed registry on the client.
   */
  | { type: "embed"; component: string; props: Record<string, unknown> }
  /** Courses as cards: what it is, where it stands, how far through, and — for a recommendation — why it was chosen. */
  | { type: "courses"; title: string; sub?: string; cards: CourseCard[] }
  | GridPanel
  | FlowPanel
  | QuotesPanel
  | {
      type: "blockers";
      title: string;
      sub?: string;
      meta?: string;
      tag?: string;
      tagTone?: PanelTone;
      items: BlockerItem[];
      acts?: PanelAction[];
    }
  | {
      /**
       * A tab whose content is not built yet. It states what the mockup puts
       * here rather than pretending the surface is finished.
       */
      type: "pending";
      title: string;
      body: string;
      contains: string[];
    };

/** A row of panels with its column template, e.g. "1.55fr 1fr". */
export type PanelRow = {
  cols: string;
  panels: Panel[];
  /** A row drawn only on a wide screen (the desktop's reading of a page) or only on a phone (its own screen for the same facts). */
  show?: "desktop" | "phone";
};

export type TabContent = {
  /** Overrides the module heading for this tab, as the mockup does on Today. */
  title?: string;
  desc?: string;
  /**
   * A short state beside the title — "Observed this half-term", "3 of 10 ready".
   *
   * The mockup gives its per-record pages one: where this one record stands, said once at the top
   * instead of being worked out from the panels below.
   */
  tag?: string;
  tagTone?: PanelTone;
  /** The tab's single most important action, shown in the header. */
  primary?: PanelAction;
  /** Secondary jumps out of this tab, beside the primary action. */
  launchers?: PanelAction[];
  /** The small green line over the title on a teacher's phone: "Attendance · Thursday 4 September". Defaults to the module and the tab. */
  phoneEyebrow?: string;
  /** The title and line under it on a teacher's phone, when the mockup words them differently from the desktop. */
  phoneTitle?: string;
  phoneDesc?: string;
  /** The phone's floating button, when it is not the desktop header's primary — "This week's note" where the header says "Add a subject". */
  phonePrimary?: PanelAction;
  /** The page carries its own bar of buttons on a phone, so the floating one is not drawn over it. */
  noFab?: boolean;
  rows: PanelRow[];
};

/** One module's content, keyed by tab slug. */
export type ModuleContent = Record<string, TabContent>;

export function row(cols: string, panels: Panel[]): PanelRow {
  return { cols, panels };
}

/** Shorthands mirroring the mockup's own cell helpers. */
export function text(
  value: string,
  options: { tone?: PanelTone; strong?: boolean; mono?: boolean } = {},
): TableCellKind {
  return { kind: "text", text: value, ...options };
}

export function name(
  value: string,
  sub?: string,
  options: { avatar?: false; avatarTone?: PanelTone } = {},
): TableCellKind {
  return { kind: "name", name: value, sub, ...options };
}

export function pill(label: string, tone: PanelTone = "neutral", plain = false): TableCellKind {
  return plain ? { kind: "pill", label, tone, plain } : { kind: "pill", label, tone };
}

export function bar(pct: number, label: string, tone: PanelTone = "positive"): TableCellKind {
  return { kind: "bar", pct, label, tone };
}

export function action(label: string, href?: string): TableCellKind {
  return { kind: "action", label, href };
}

export function mark(ok: boolean): TableCellKind {
  return { kind: "mark", ok };
}
