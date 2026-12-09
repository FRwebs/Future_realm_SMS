import { apiGet, observe } from "@/lib/api/server";
import { localContracts } from "@/lib/api/local-contracts.zod";
import { API } from "@/lib/modules/live/m7-forms";
import { dayLong, plural } from "@/lib/modules/live/m7-format";
import {
  completeReviewDrawer,
  copySetDrawer,
  deadlineDrawer,
  defineKpiDrawer,
  flowPanel,
  flowStageDrawer,
  kpiDrawer,
  moderationDrawer,
  publishCycleDrawer,
  remindDrawer,
  resetSetDrawer,
  returnReviewDrawer,
  reviewDrawer,
} from "@/lib/modules/live/m7-pay-forms";
import type { AppraisalHistory, AppraisalOne, AppraisalOverview, Moderation } from "@/lib/modules/live/m7-types";
import { isAutomaticSource, type KpiSetName } from "@/lib/modules/staff-policy";
import {
  name as nameCell,
  pill,
  text,
  type GridCell,
  type KpiCard,
  type Panel,
  type PanelFact,
  type PanelTone,
  type TabContent,
  type TableRow,
} from "@/lib/modules/panels";

/**
 * Appraisal: a KPI set per kind of role, published to the people on it, completed by them,
 * reviewed by their manager, then moderated. A KPI is read from a figure the product holds,
 * or rated by a named person — never a number somebody simply types.
 */

/** One figure from several, each by its weight; a KPI with no figure is left out and its weight with it. */
function weighted<T extends { weight: number }>(items: T[], of: (item: T) => number | null): string {
  const held = items.filter((item) => of(item));
  const total = held.reduce((sum, item) => sum + item.weight, 0);
  return total ? (held.reduce((sum, item) => sum + (of(item) as number) * item.weight, 0) / total).toFixed(1) : "—";
}

export const loadAppraisal = () => apiGet(`${API}/appraisal`, observe<AppraisalOverview>(localContracts["src/lib/modules/live/m7-appraisal.ts#724e07ab"]));
export const loadModeration = () => apiGet(`${API}/appraisal/moderation`, observe<Moderation>(localContracts["src/lib/modules/live/m7-appraisal.ts#28f3ebe2"]));
export const loadAppraisalHistory = () => apiGet(`${API}/appraisal/history`, observe<AppraisalHistory>(localContracts["src/lib/modules/live/m7-appraisal.ts#0000history"]));
export const loadAppraisalOne = (id: string) => apiGet(`${API}/appraisal/people/${id}`, observe<AppraisalOne>(localContracts["src/lib/modules/live/m7-appraisal.ts#8e8192f0"]));

const STAGE_TONE: Record<string, PanelTone> = { Complete: "positive", "With you": "attention", "Self-assessment": "progress", "Not started": "neutral" };
const REGISTER = "/staff-access/appraisal/export";
const BOOK = "M12 6.5C10.5 5 8 4.5 4 4.5v13c4 0 6.5.5 8 2 1.5-1.5 4-2 8-2v-13c-4 0-6.5.5-8 2zM12 6.5v13";
const cap = (value: string) => `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
const five = (value: number | null) => (value === null ? "—" : `${value.toFixed(1)} of 5`);
const token = (kind: string, value: string) => `${kind}:${value}|`;

export const historyHref = (staffId?: string) => `/staff-access/appraisal/history${staffId ? `/${staffId}` : ""}`;
export const roleHref = (role: string) => `/staff-access/appraisal/roles/${encodeURIComponent(role)}`;
export const reviewHref = (id: string) => `/staff-access/appraisal/people/${id}`;

export function appraisalTab(data: AppraisalOverview, moderation: Moderation, history?: AppraisalHistory | null): TabContent {
  const { cycle, kpis, people } = data;
  const mine = people.filter((person) => person.stage === "With you" && person.isReviewer && person.appraisalId);
  const first = mine[0];
  const publish = publishCycleDrawer(data);
  const setup = setupPanels(data);

  const cards: KpiCard[] = [
    { label: "Cycle", value: cycle.name.split(" ").slice(0, 2).join(" "), tone: cycle.published ? "neutral" : "attention", ...(cycle.published ? {} : { link: "Publish it", drawer: publish }) },
    { label: "Published to", value: String(kpis.published), unit: "staff" },
    { label: "Completed by staff", value: String(kpis.completed), unit: `of ${kpis.published}`, tone: "progress", },
    { label: "Waiting on your review", value: String(kpis.withMe), tone: kpis.withMe ? "attention" : "positive", ...(kpis.withMe && first ? { link: "Review them", href: reviewHref(first.appraisalId as string) } : {}) },
    { label: "Average rating", value: kpis.average === null ? "—" : kpis.average.toFixed(1), unit: kpis.average === null ? undefined : "of 5", },
    { label: "Past cycles", value: String(history?.cycles.length ?? 0), link: "Open history", href: historyHref() },
  ];

  const personRows: TableRow[] = people.map((person) => {
    const href = person.appraisalId ? reviewHref(person.appraisalId) : undefined;
    const rating = person.mine;
    return {
      id: person.id,
      cells: [
        nameCell(person.name, person.department),
        text(person.role),
        text(cap(person.set)),
        person.stage === "Not started" ? text("Not started", { tone: "negative", strong: true }) : person.selfScore ? text("Submitted", { tone: "positive" }) : person.stage === "Complete" ? text("Not recorded") : text("In progress", { tone: "attention" }),
        person.evidence ? text(String(person.evidence)) : text("—"),
        text(five(person.selfScore), { mono: true }),
        text(five(person.mine), { mono: true, strong: Boolean(person.mine) }),
        pill(person.stage, STAGE_TONE[person.stage] ?? "neutral"),
        href ? { kind: "action", label: person.stage === "With you" && person.isReviewer ? "Review" : "Open", href } : { kind: "action", label: "Publish", drawer: publish },
      ],
      href,
      keywords: `${token("stage", person.stage)}${token("set", cap(person.set))}${token("rating", rating === null ? "Not rated" : rating >= 4 ? "4 and above" : rating >= 3 ? "3 to 4" : "Below 3")}`,
    };
  });

  return {
    title: "Appraisal",
    desc: "KPIs per role: published, self-assessed, then reviewed by the manager.",
    ...(first ? { primary: { label: `Review the ${mine.length} that ${mine.length === 1 ? "has" : "have"} come back`, icon: "M5 12h13M13 6.5l5.5 5.5L13 17.5", href: reviewHref(first.appraisalId as string) } } : {}),
    // The head holds the review queue's own decision. Defining what is measured, publishing it
    // and changing the sequence are the cycle's setup, and live on the page that holds them.
    launchers: [{ label: "Appraisal history", href: historyHref() }],
    rows: [
      { cols: "1fr", panels: [{ type: "kpi", per: 6, flat: true, cards }] },
      // How a rating is arrived at, then what each role is measured on, then where each person is, then how the cycle runs.
      { cols: "1fr", panels: [setup.ratingFacts] },
      { cols: "1fr", panels: [setup.setsTable] },
      {
        cols: "1fr",
        panels: [
          {
            type: "table",
            title: "Where each person is",
            tag: `${mine.length} with you`,
            tagTone: mine.length ? "attention" : "positive",
            sub: "One line per person. Open anyone to read their self-assessment and write the review.",
            meta: `${cycle.name}${cycle.deadline ? ` · closes ${dayLong(cycle.deadline)}` : ""} · ${people.filter((person) => person.stage === "Complete").length} complete`,
            noun: "staff member",
            nounPlural: "staff",
            search: "Find a staff member",
            filters: [
              { label: "Stage", value: "All", options: ["All", "Not started", "Self-assessment", "With you", "Complete"], match: Object.fromEntries(["Not started", "Self-assessment", "With you", "Complete"].map((name) => [name, token("stage", name)])) },
              { label: "KPI set", value: "All", options: ["All", "Teaching", "Leadership", "Support"], match: Object.fromEntries(["Teaching", "Leadership", "Support"].map((name) => [name, token("set", name)])) },
              { label: "Rating", value: "All", options: ["All", "4 and above", "3 to 4", "Below 3", "Not rated"], match: Object.fromEntries(["4 and above", "3 to 4", "Below 3", "Not rated"].map((name) => [name, token("rating", name)])) },
            ],
            acts: [
              { label: "Send a reminder", drawer: remindDrawer() },
              { label: "Export the cycle", href: REGISTER, download: true },
              { label: "Moderate the ratings", drawer: moderationDrawer(moderation) },
              ...(first ? [{ label: "Review the next one", primary: true, href: reviewHref(first.appraisalId as string) }] : []),
            ],
            selectable: true,
            bulkActs: [
              { label: "Send a reminder", drawer: remindDrawer(), selection: { key: "people", noun: "person" } },
              { label: "Extend the deadline", drawer: deadlineDrawer(cycle.deadline) },
              { label: "Export selected", primary: true, export: true },
            ],
            head: ["Staff member", "Role", "KPI set", "Self-assessment", "Evidence", "Their score", "Reviewer’s score", "Stage", ""],
            rows: personRows,
            per: 10,
            emptyTitle: "The cycle has not been published",
            emptyBody: "Publish it and every person appears here against their role’s KPIs.",
            empty: "Nobody matches.",
          },
        ],
      },
      { cols: "1fr", panels: [setup.cycleFlow] },
    ],
  };
}

/** The three panels the cycle's setup is made of: how a rating is arrived at, the KPI set of each role, and how the cycle runs. */
function setupPanels(data: AppraisalOverview): { ratingFacts: Panel; setsTable: Panel; cycleFlow: Panel } {
  const { cycle, kpis, roles, flow } = data;
  const roleRows: TableRow[] = roles.map((role) => ({
    id: role.role,
    cells: [
      text(role.role, { strong: true }),
      text(cap(role.set)),
      text(String(role.kpis)),
      text(`${Math.round(role.weight)}%`, { mono: true, strong: true, tone: role.publishable ? "positive" : "negative" }),
      text(`${role.automatic} read from the product · ${role.kpis - role.automatic} rated by the manager`),
      text(String(role.people)),
      pill(role.people ? (role.publishable ? "Publishable" : "Weights off") : "Not in use", role.people ? (role.publishable ? "positive" : "negative") : "neutral"),
      { kind: "action", label: "Open", href: roleHref(role.role) },
    ],
    href: roleHref(role.role),
    keywords: `${token("set", cap(role.set))}${token("pub", role.people ? (role.publishable ? "Publishable" : "Weights off") : "Not in use")}`,
  }));

  return {
    ratingFacts: {
            type: "facts",
            title: "How a rating is arrived at",
            tuck: "How a rating is arrived at",
            tuckIcon: BOOK,
            tuckKicker: "How this works",
            sub: "So the same performance gets the same number in every department.",
            per: 1,
            facts: [
              ["Automatic KPIs", "Read from the product", "Registers, score sheets, report-card remarks — where the product holds the figure"],
              ["Where it holds none", "The KPI says so, and the manager rates it", "Never an invented number"],
              ["Rated KPIs", "Scored by the manager, with evidence", "Observations, conduct"],
              ["Weighting", "Each KPI carries its weight", "The set must total 100 to be published"],
              ["The staff member first", "They self-assess against the same KPIs", "They see the automatic figures too"],
              ["Then the manager", "Agrees, or differs with a reason", "A silent disagreement is not a review"],
              ["Then moderation", "Managers compared against each other", "Outliers are a conversation, never an edit"],
              ["Outcome", "Rating, comments, and any step increase", "A step increase is mapped in Payroll as a named variation"],
            ] as PanelFact[],
          },
    setsTable: {
            type: "table",
            title: "KPI sets, by role",
            tag: `${roles.length} roles`,
            sub: "Open a role to set its KPIs. Nothing publishes until the weights total 100.",
            meta: "A person is appraised against their role’s set — never against a set written for somebody else",
            noun: "role",
            nounPlural: "roles",
            search: "Find a role",
            acts: [
              { label: "Define a KPI", drawer: defineKpiDrawer() },
              { label: "Publish the cycle", primary: true, drawer: publishCycleDrawer(data) },
            ],
            filters: [
              { label: "Set", value: "All", options: ["All", "Teaching", "Leadership", "Support"], match: Object.fromEntries(["Teaching", "Leadership", "Support"].map((name) => [name, token("set", name)])) },
              { label: "Published", value: "All", options: ["All", "Publishable", "Weights off", "Not in use"], match: Object.fromEntries(["Publishable", "Weights off", "Not in use"].map((name) => [name, token("pub", name)])) },
            ],
            head: ["Role", "KPI set", "KPIs", "Weight", "Where the numbers come from", "People", "State", ""],
            rows: roleRows,
            per: 11,
          },
    cycleFlow: flowPanel("appraisal", flow, { title: "How this cycle runs", sub: `Where the ${cycle.name} cycle stands. Edit, reorder or remove any stage.`, tag: cycle.published ? "Published" : "Not published", tagTone: cycle.published ? "progress" : "attention", nowIndex: !cycle.published ? 0 : kpis.withMe ? 2 : kpis.writing ? 1 : 3 }),
  };
}

/* ───────────────────────────── history ───────────────────────────── */

const changeText = (change: number | null) => (change === null ? "—" : change > 0 ? `+${change.toFixed(1)}` : change < 0 ? `−${Math.abs(change).toFixed(1)}` : "No change");
const changeTone = (change: number | null): PanelTone | undefined => (change === null || change === 0 ? undefined : change > 0 ? "positive" : "attention");

/** Every closed cycle, every person: what they were rated, and how that differs from the cycle before. */
export function appraisalHistoryPage(history: AppraisalHistory): TabContent & { crumb: { label: string; href: string } } {
  const { cycles, records } = history;
  const rated = records.filter((record) => record.rating !== null);
  const average = rated.length ? rated.reduce((sum, record) => sum + (record.rating as number), 0) / rated.length : null;
  const cards: KpiCard[] = [
    { label: "Past cycles", value: String(cycles.length) },
    { label: "Reviews on record", value: String(records.length) },
    { label: "Average rating", value: average === null ? "—" : average.toFixed(1), unit: average === null ? undefined : "of 5" },
  ];
  const rows: TableRow[] = records.map((record) => ({
    id: record.id,
    cells: [
      text(record.cycle, { strong: true }),
      nameCell(record.name, `${record.role} · ${record.department}`),
      text(five(record.rating), { mono: true, strong: true }),
      text(changeText(record.change), { mono: true, tone: changeTone(record.change) }),
      text(record.reviewer),
      { kind: "action", label: "Open", href: reviewHref(record.id) },
    ],
    href: reviewHref(record.id),
    keywords: `${token("cycle", record.cycle)}`,
  }));
  return {
    title: "Appraisal history",
    desc: "Every closed cycle, for every person.",
    crumb: { label: "Back to Appraisal", href: "/staff-access/appraisal" },
    rows: [
      { cols: "1fr", panels: [{ type: "kpi", per: 3, cards }] },
      {
        cols: "1fr",
        panels: [
          {
            type: "table",
            title: "Past cycles",
            noun: "cycle",
            nounPlural: "cycles",
            head: ["Cycle", "Reviews", "Average rating"],
            rows: cycles.map((cycle) => ({ cells: [text(cycle.cycle, { strong: true }), text(String(cycle.count)), text(five(cycle.average), { mono: true })] })),
            empty: "No cycle has been closed yet.",
          },
        ],
      },
      {
        cols: "1fr",
        panels: [
          {
            type: "table",
            title: "Every review",
            noun: "review",
            nounPlural: "reviews",
            search: "Find a person",
            filters: [{ label: "Cycle", value: "All cycles", options: ["All cycles", ...cycles.map((cycle) => cycle.cycle)], match: Object.fromEntries(cycles.map((cycle) => [cycle.cycle, token("cycle", cycle.cycle)])) }],
            head: ["Cycle", "Staff member", "Rating", "Since the cycle before", "Reviewer", ""],
            rows,
            per: 12,
            emptyTitle: "No review has been shared yet",
            emptyBody: "A review appears here once its reviewer has completed it and shared it with the person.",
            empty: "No review matches.",
          },
        ],
      },
    ],
  };
}

/** One person's rating, cycle after cycle. */
export function appraisalPersonHistoryPage(history: AppraisalHistory, staffId: string): (TabContent & { crumb: { label: string; href: string } }) | null {
  const own = history.records.filter((record) => record.staffId === staffId);
  if (!own.length) return null;
  const first = own[0];
  const rated = own.filter((record) => record.rating !== null);
  const latest = rated[0]?.rating ?? null;
  const cards: KpiCard[] = [
    { label: "Latest rating", value: latest === null ? "—" : latest.toFixed(1), unit: latest === null ? undefined : "of 5", tone: latest === null ? "neutral" : latest >= 4 ? "positive" : latest < 3 ? "attention" : undefined },
    { label: "Cycles on record", value: String(own.length) },
    { label: "Average", value: rated.length ? (rated.reduce((sum, record) => sum + (record.rating as number), 0) / rated.length).toFixed(1) : "—", unit: rated.length ? "of 5" : undefined },
  ];
  return {
    title: first.name,
    desc: `${first.role} · ${first.department}`,
    crumb: { label: "Back to history", href: historyHref() },
    rows: [
      { cols: "1fr", panels: [{ type: "kpi", per: 3, cards }] },
      {
        cols: "1fr",
        panels: [
          {
            type: "table",
            title: "Cycle by cycle",
            noun: "cycle",
            nounPlural: "cycles",
            head: ["Cycle", "Rating", "Since the cycle before", "Reviewer", ""],
            rows: own.map((record) => ({
              id: record.id,
              cells: [
                text(record.cycle, { strong: true }),
                text(five(record.rating), { mono: true, strong: true }),
                text(changeText(record.change), { mono: true, tone: changeTone(record.change) }),
                text(record.reviewer),
                { kind: "action" as const, label: "Open", href: reviewHref(record.id) },
              ],
              href: reviewHref(record.id),
            })),
          },
        ],
      },
    ],
  };
}

/* ─────────────── what is measured, and in what order — a page of its own ───────────────
 *
 * A KPI set is written once a cycle and read when something is being set up; the sequence is the
 * school's own and changed about as often. Below the queue they were two thirds of the tab, so
 * the review queue — the work — opened under the fold. They are reached by name instead.
 */

export function appraisalSetsPage(data: AppraisalOverview): TabContent {
  const { cycle } = data;
  const publish = publishCycleDrawer(data);
  const { ratingFacts, setsTable, cycleFlow } = setupPanels(data);

  return {
    title: "KPI sets and the cycle",
    desc: "What each role is measured on, and the order the cycle runs in.",
    tag: cycle.published ? "Published" : "Not published",
    tagTone: cycle.published ? "progress" : "attention",
    primary: { label: cycle.published ? "Publish to anyone new" : "Publish the cycle to staff", icon: "M5 12h13M13 6.5l5.5 5.5L13 17.5", drawer: publish },
    launchers: [
      { label: "Define a KPI", drawer: defineKpiDrawer() },
      { label: "Change how the cycle runs", drawer: flowStageDrawer("appraisal", data.flow, 0) },
    ],
    rows: [
      { cols: "1fr", panels: [ratingFacts] },
      { cols: "1fr", panels: [setsTable] },
      { cols: "1fr", panels: [cycleFlow] },
    ],
  };
}


/* ───────────────────────────── one role's KPIs ───────────────────────────── */

export function roleKpiPage(data: AppraisalOverview, role: string) {
  const summary = data.roles.find((item) => item.role === role);
  if (!summary) return null;
  const setName = summary.set as KpiSetName;
  const set = data.sets[setName];
  const kpis = set.kpis;
  const total = kpis.reduce((sum, item) => sum + item.weight, 0);
  const ok = Math.round(total) === 100;
  const auto = kpis.filter((item) => isAutomaticSource(item.source));
  const sameSet = data.people.filter((person) => person.set === setName);
  const onRole = data.people.filter((person) => person.role === role);
  const publish = publishCycleDrawer(data);
  const cards: KpiCard[] = [
    { label: "KPIs", value: String(kpis.length), },
    { label: "Weights", value: `${Math.round(total)}%`, tone: ok ? "positive" : "negative", },
    { label: "People on this role", value: String(onRole.length), },
    { label: "Measured by the product", value: `${Math.round(auto.reduce((sum, item) => sum + item.weight, 0))}%`, tone: "positive", },
    { label: "Last changed", value: set.changedAt ? dayLong(set.changedAt).replace(/ \d{4}$/, "") : "Standard", },
  ];
  const cells = (index: number): GridCell[] => {
    const item = kpis[index];
    return [
      { value: item.name, bold: true },
      { value: item.measure },
      { value: item.source, static: true },
      { value: String(item.weight), num: true, bold: true, bad: !ok },
      { value: item.target },
    ];
  };
  const peopleRows: TableRow[] = sameSet.map((person) => ({
    id: person.id,
    cells: [nameCell(person.name, person.role), text(person.department), pill(person.stage, STAGE_TONE[person.stage] ?? "neutral"), person.appraisalId ? { kind: "action" as const, label: "Open", href: reviewHref(person.appraisalId) } : text("—")],
    href: person.appraisalId ? reviewHref(person.appraisalId) : undefined,
  }));
  return {
    title: `${role} · KPIs`,
    desc: `${auto.length} of ${kpis.length} KPIs read a figure the product already holds. This is the ${setName} set — it applies to every role on it.`,
    crumb: { label: "Back to Appraisal", href: "/staff-access/appraisal" },
    primary: { label: ok ? (data.people.length ? `Publish the ${setName} set to ${plural(sameSet.length, "person", "people")}` : "Publish to the staff") : "Weights must total 100 to publish", icon: ok ? "M5 12h13M13 6.5l5.5 5.5L13 17.5" : "M12 8.2v4.6M12 16h.02M12 3.6 21 19.4H3z", drawer: publish },
    launchers: [
      { label: "Define a KPI", drawer: kpiDrawer(setName) },
      { label: "Copy this set to another", drawer: copySetDrawer(setName) },
      { label: "Reset to the standard", drawer: resetSetDrawer(setName) },
    ],
    rows: [
      { cols: "1fr" as const, panels: [{ type: "kpi" as const, title: `${cap(setName)} set`, sub: role, per: 5, cards }] },
      {
        cols: "1fr",
        panels: [
          {
            type: "grid" as const,
            title: "The KPIs for this set",
            sub: "One line per KPI: what it is, how it is measured, where the number comes from, what it is worth. Type over any cell and save.",
            cols: "1.15fr 1.4fr 1.05fr 0.5fr 1fr",
            right: [3],
            head: ["KPI", "How it is measured", "Where the number comes from", "Weight", "Target"],
            rows: kpis.map((_, index) => ({ id: String(index), cells: cells(index), remove: { endpoint: `${API}/appraisal/sets/${setName}/kpis/${index}`, method: "DELETE" as const, warn: "It leaves the set. Weights will no longer total 100, so the set cannot publish until you fix them." } })),
            acts: [{ label: "Define a KPI in full", drawer: kpiDrawer(setName) }],
            save: { endpoint: `${API}/appraisal/sets/${setName}`, method: "PATCH" as const, keys: ["name", "measure", "source", "weight", "target"], label: "Save the set", done: "Saved. If the weights no longer total 100, the set cannot publish until they do." },
            draft: {
              label: "Add a KPI",
              cells: [{ value: "", placeholder: "What is being measured" }, { value: "", placeholder: "How it is measured, in a sentence" }, { value: "Manager rating", static: true }, { value: "", num: true, placeholder: "%" }, { value: "", placeholder: "Target" }] as GridCell[],
              add: { endpoint: `${API}/appraisal/sets/${setName}/kpis`, method: "POST" as const, keys: ["name", "measure", "source", "weight", "target"] },
            },
            meter: {
              label: "Weights total {total}% of 100",
              column: 3,
              target: 100,
              each: [0, 100] as [number, number],
              unit: "%",
              note: total > 100 ? `Over 100 — somebody’s rating would exceed the scale. Reduce ${Math.round(total - 100)}%.` : `${Math.round(100 - total)}% is unallocated, so part of the rating would come from nowhere.`,
              okNote: "Publishable. Every KPI carries its stated share of the rating.",
            },
          },
        ],
      },
      {
        cols: "1.1fr 1fr",
        panels: [
          { type: "table" as const, title: "Who is appraised on this set", tag: plural(sameSet.length, "person", "people"), sub: "Open anyone to see where they are in the cycle.", noun: "person", nounPlural: "people", head: ["Staff member", "Department", "Stage", ""], rows: peopleRows, empty: "Nobody is on this set.", per: 10 },
          {
            type: "facts" as const,
            title: "What makes a KPI usable",
            tuck: "What makes a KPI usable",
            sub: "So it survives moderation.",
            per: 1,
            facts: [
              ["One thing", "Measurable, with a target", "Not “be a good colleague”"],
              ["A named source", "A figure the product holds, or a named rater", "If you cannot say where the number comes from, it is a hope"],
              ["A weight", "Its share of the rating", "The set totals 100"],
              ["No figure yet", "Says so, and the manager rates it", "Never an invented number"],
            ] as PanelFact[],
          },
        ],
      },
    ],
  };
}

/* ───────────────────────────── one appraisal ───────────────────────────── */

export function appraisalOnePage(one: AppraisalOne) {
  const first = one.name.split(" ")[0];
  const draft = one.status === "DRAFT";
  const review = reviewDrawer(one);
  const complete = completeReviewDrawer(one);
  const rated = one.kpis.filter((item) => item.mine || item.auto !== null).length;
  const cards: KpiCard[] = [
    // Weighted like the reviewer's, so the two figures on this page are the same kind of number.
    { label: "Their rating", value: weighted(one.kpis, (item) => item.self), unit: "of 5", },
    { label: "The product says", value: weighted(one.kpis, (item) => item.auto), unit: "of 5", },
    { label: "Reviewer’s rating", value: one.overall ? one.overall.toFixed(1) : "—", unit: "of 5", tone: one.overall ? "positive" : "neutral", },
    { label: "KPIs covered", value: `${rated}`, unit: `of ${one.kpis.length}`, tone: rated === one.kpis.length ? "positive" : "attention", },
    { label: "Status", value: draft ? "Draft" : one.status === "ACKNOWLEDGED" ? "Acknowledged" : "Shared", tone: draft ? "attention" : "positive", },
  ];
  return {
    title: `${one.name} · ${one.cycle}`,
    desc: `${one.role} · ${one.department} · reviewed by ${one.reviewer}`,
    crumb: { label: "Back to Appraisal", href: "/staff-access/appraisal" },
    primary: draft && one.isReviewer ? { label: "Write your review", drawer: review } : undefined,
    launchers: draft && one.isReviewer ? [{ label: "Complete the review", drawer: complete }, { label: "Return for evidence", drawer: returnReviewDrawer(one) }] : [],
    rows: [
      { cols: "1fr" as const, panels: [{ type: "kpi" as const, title: "Where it stands", sub: `${cap(one.set)} set`, per: 5, cards }] },
      {
        cols: "1fr",
        panels: [
          {
            type: "table" as const,
            title: "KPI by KPI",
            sub: "What they said, what the product says, and what the reviewer says.",
            noun: "KPI",
            nounPlural: "KPIs",
            head: ["KPI", "Target", "Weight", "They said", "The product says", "Reviewer says", "Source"],
            rows: one.kpis.map((kpi): TableRow => ({
              id: kpi.name,
              cells: [
                { kind: "name", name: kpi.name, sub: kpi.measure, avatar: false },
                text(kpi.target),
                text(`${kpi.weight}%`, { mono: true }),
                text(kpi.self ? `${kpi.self} of 5` : "Not yet", { tone: kpi.self ? undefined : "attention" }),
                kpi.auto !== null && kpi.how ? { kind: "name", name: `${kpi.auto.toFixed(1)} of 5`, sub: kpi.how, avatar: false } : text(kpi.auto !== null ? `${kpi.auto.toFixed(1)} of 5` : isAutomaticSource(kpi.source) ? "No figure held yet" : "Not measured", { tone: kpi.auto !== null ? "positive" : undefined }),
                text(kpi.mine ? `${kpi.mine} of 5` : "Not rated", { strong: Boolean(kpi.mine), tone: kpi.mine ? undefined : "attention" }),
                text(kpi.source),
              ],
            })),
          },
        ],
      },
      {
        cols: "1fr",
        panels: [
          {
            type: "quotes" as const,
            title: "In their words, and the reviewer’s",
            quotes: [
              { label: `${first}’s own words`, by: one.name, role: one.role, text: one.staffComment ?? undefined, emptyText: `${first} has not written anything yet.` },
              { label: "What they do well", by: one.reviewer, text: one.strengths ?? undefined, emptyText: "Not written yet." },
              { label: "What would help them", by: one.reviewer, text: one.improvements ?? undefined, emptyText: "Not written yet." },
              { label: "The review", by: one.reviewer, pill: draft ? "Draft" : "Shared", tone: (draft ? "attention" : "positive") as PanelTone, text: one.reviewerComment ?? undefined, emptyText: "The reviewer has not written the review yet.", ...(draft && one.isReviewer ? { act: "Write it", trigger: { drawer: review } } : {}) },
            ],
          },
        ],
      },
      {
        cols: "1fr 1fr",
        panels: [
          {
            type: "list" as const,
            title: "What happens next",
            items: [
              { label: draft ? "The reviewer completes the review" : "The outcome is shared", sub: draft ? "Every KPI needs a rating or a figure, and the review needs words" : "It is theirs permanently, and quoted at the next cycle", pill: draft ? "Next" : "Done", tone: (draft ? "attention" : "positive") as PanelTone },
              { label: "Moderation compares managers", sub: "Outliers are a conversation, never an edit", pill: "Then", tone: "neutral" as PanelTone },
              { label: "Any step increase reaches Payroll", sub: "Mapped as a named variation on the next run", pill: "Then", tone: "neutral" as PanelTone },
            ],
          },
          {
            type: "facts" as const,
            title: "Rules on this review",
            tuck: "The rules on this review",
            per: 1,
            facts: [
              ["Nobody reviews themselves", "The reviewer is never the person being reviewed"],
              ["A rating is always explained", "Where it differs from what they said, in the review"],
              ["Evidence", "Returned if it is missing, with what is missing"],
            ] as PanelFact[],
          },
        ],
      },
    ],
  };
}
