import { apiGet, observe } from "@/lib/api/server";
import { localContracts } from "@/lib/api/local-contracts.zod";
import { formatDay } from "@/lib/date-format";
import type { PanelRow } from "@/lib/modules/panels";
import {
  addStaffDrawer,
  API,
  applyTemplateDrawer,
  inviteDrawer,
  suspendManyDrawer,
  type Option,
} from "@/lib/modules/live/m7-forms";
import { appraisalTab, loadAppraisal, loadAppraisalHistory, loadModeration } from "@/lib/modules/live/m7-appraisal";
import { learningTab } from "@/lib/modules/live/m7-learning";
import { gapsPanel, type Gaps } from "@/lib/modules/live/t18-employment";
import { leaveTab, loadLeave } from "@/lib/modules/live/m7-leave";
import { loadPayroll, payrollTab } from "@/lib/modules/live/m7-payroll";
import { loadTemplate, personPanel } from "@/lib/modules/live/m7-pages";
import { rolesTab } from "@/lib/modules/live/m7-permissions";
import type {
  AccessOverview,
  Activity,
  Directory,
  DirectoryRow,
  RoleOption,
} from "@/lib/modules/live/m7-types";
import {
  bar,
  name as nameCell,
  pill,
  text,
  type DrawerSpec,
  type KpiCard,
  type PanelTone,
  type TabContent,
  type TableRow,
} from "@/lib/modules/panels";

/**
 * M07 Staff & Access, read from `/api/v1/staff-access`.
 *
 * Six tabs over one idea — who works here, what they hold and what they can reach. The
 * Directory is the people; Permissions is what each can open; Activity is whether they are
 * using it. Payroll, Leave and Appraisal read their own endpoints.
 */

import { ACCOUNT_TONE, dayLabel, dayLong, lastSeen, plural } from "@/lib/modules/live/m7-format";

export { ACCOUNT_TONE, dayLabel, dayLong, lastSeen, plural };

/* ───────────────────────────── Directory ───────────────────────────── */

export type DirectoryContext = {
  roles: RoleOption[];
  subjects: Option[];
  arms: Option[];
  groups: string[];
  ceiling: number;
};

export async function loadDirectory() {
  return apiGet(`${API}/directory`, observe<Directory>(localContracts["src/lib/modules/live/m7-staff-access.ts#4b892fe0"]));
}
export async function loadOverview() {
  return apiGet(`${API}/access/overview`, observe<AccessOverview>(localContracts["src/lib/modules/live/m7-staff-access.ts#7ee71b4d"]));
}
export async function loadActivity() {
  return apiGet(`${API}/activity`, observe<Activity>(localContracts["src/lib/modules/live/m7-staff-access.ts#81c0d915"]));
}

type TeachingLite = { schoolCeiling: number; catalogue: Array<{ id: string; name: string; code?: string; category?: string; offers?: string }> };
type OverviewLite = { arms: Array<{ id: string; name: string }> };

/** Two subjects can share a name; a form that pairs names with ids cannot, so the second is told apart. */
export function uniqueLabels(items: Array<{ id: string; label: string; extra?: string }>): Option[] {
  const seen = new Map<string, number>();
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item.label, (counts.get(item.label) ?? 0) + 1);
  return items.map((item) => {
    if ((counts.get(item.label) ?? 0) < 2) return { id: item.id, label: item.label };
    const withExtra = item.extra ? `${item.label} (${item.extra})` : item.label;
    const times = (seen.get(withExtra) ?? 0) + 1;
    seen.set(withExtra, times);
    return { id: item.id, label: times > 1 ? `${withExtra} · ${times}` : withExtra };
  });
}

/** What the Add-staff wizard needs: roles, the subject and arm catalogue, and the groups. */
export async function loadDirectoryContext(): Promise<DirectoryContext> {
  const [roles, teaching, structure, access] = await Promise.all([
    // What the forms offer. A page read by someone who may not use them still opens, with nothing to choose from.
    apiGet(`${API}/role-options`, observe<RoleOption[]>(localContracts["src/lib/modules/live/m7-staff-access.ts#cff16fd6"])).catch(() => [] as RoleOption[]),
    apiGet("/api/v1/class-structure/teaching", observe<TeachingLite>(localContracts["src/lib/modules/live/m7-staff-access.ts#1e8d07ea"])).catch(() => ({ schoolCeiling: 24, catalogue: [] }) as TeachingLite),
    apiGet("/api/v1/class-structure/overview", observe<OverviewLite>(localContracts["src/lib/modules/live/m7-staff-access.ts#d689bfec"])).catch(() => ({ arms: [] }) as OverviewLite),
    loadOverview().catch(() => null),
  ]);
  return {
    roles,
    // Subjects kept once per section are told apart by the classes they are for ("JSS 1–3"), not by a code nobody knows.
    subjects: uniqueLabels(teaching.catalogue.map((subject) => ({ id: subject.id, label: subject.name, extra: subject.offers || (subject.code ?? subject.category) }))),
    arms: uniqueLabels(structure.arms.map((arm) => ({ id: arm.id, label: arm.name }))),
    groups: access?.groups.map((group) => group.name) ?? [],
    ceiling: teaching.schoolCeiling,
  };
}

/** The next EMP-### the way the backend counts them, so the wizard can show what it will be given. */
export function nextStaffNumber(rows: Array<{ staffNo: string | null }>): string {
  const highest = rows.reduce((max, row) => Math.max(max, Number.parseInt((row.staffNo ?? "").replace(/\D+/g, ""), 10) || 0), 0);
  return `EMP-${String(highest + 1).padStart(3, "0")}`;
}

export function addStaffFor(directory: Directory, context: DirectoryContext): DrawerSpec {
  return addStaffDrawer({
    roles: context.roles,
    departments: directory.departmentOptions,
    campuses: directory.campusOptions ?? [],
    people: directory.supervisors ?? directory.rows.map((row) => ({ id: row.userId, name: row.name, role: row.role })),
    subjects: context.subjects,
    arms: context.arms,
    groups: context.groups,
    nextStaffNo: nextStaffNumber(directory.rows),
    ceiling: context.ceiling,
  });
}

/**
 * What, if anything, about a person's account needs somebody to look at it — the one word the People list puts beside their status.
 * A missing safeguarding check is counted and shown on its own, because it can be true of somebody whose account is also waiting.
 */
export type Attention = { kind: "invite" | "dormant" | "extra"; label: string; tone: PanelTone };

export function attentionOf(row: Pick<DirectoryRow, "account">, extra = 0): Attention | null {
  if (row.account === "Never activated") return { kind: "invite", label: "Invite not accepted", tone: "negative" };
  if (row.account === "Dormant") return { kind: "dormant", label: "Dormant", tone: "attention" };
  if (extra > 0) return { kind: "extra", label: "Extra access to review", tone: "attention" };
  return null;
}

/** The status a person's row says, in the words of the People list: invite waiting, dormant, suspended or active. */
export function statusOf(row: Pick<DirectoryRow, "account" | "accountDays">): { label: string; tone: PanelTone } {
  if (row.account === "Suspended") return { label: "Suspended", tone: "neutral" };
  if (row.account === "Never activated") return { label: `Invite not accepted · ${plural(row.accountDays, "day")}`, tone: "negative" };
  if (row.account === "Dormant") return { label: `Dormant · ${plural(row.accountDays, "day")}`, tone: "attention" };
  return { label: "Active", tone: "positive" };
}

export const STATUS_FILTERS = ["Active", "Needs attention", "Invite pending", "Dormant", "Suspended"] as const;

/**
 * A figure that counts people has to be able to show them. The mockup's "Invites pending · Show" and
 * "Needs attention · Review" both narrow this very list, so each is a link back to the tab carrying the
 * status it counts, which the Status filter then starts on.
 */
export function peopleTab(directory: Directory, overview: AccessOverview | null, addStaff: DrawerSpec, chosen?: string, open?: string): TabContent {
  const status = STATUS_FILTERS.find((option) => option === chosen);
  const keepFilter = status ? `&status=${encodeURIComponent(status)}` : "";
  const showing = (value: (typeof STATUS_FILTERS)[number]) => `/staff-access/directory?status=${encodeURIComponent(value)}`;
  const { counts, rows } = directory;
  const extraBy = new Map((overview?.people ?? []).map((person) => [person.userId, person.above]));
  const addedBy = new Map((overview?.people ?? []).map((person) => [person.userId, person.addedRoles ?? []]));
  const scheduledBy = new Map((overview?.people ?? []).map((person) => [person.userId, person.scheduled ?? null]));
  const attention = new Map(rows.map((row) => [row.userId, attentionOf(row, extraBy.get(row.userId) ?? 0)]));
  const unchecked = rows.filter((row) => row.safeguardingMissing);
  // People, the ones the "Needs attention" filter lists: somebody with two things to look at is still one person.
  const needs = rows.filter((row) => attention.get(row.userId) || row.safeguardingMissing).length;

  const cards: KpiCard[] = [
    // "People", not "Staff": the school's owner is on this list and was never employed.
    { label: "People", value: String(counts.total) },
    { label: "Active", value: String(counts.active), unit: `of ${counts.total}`, tone: counts.active ? "positive" : "neutral" },
    {
      label: "Invites pending",
      value: String(counts.never),
      tone: counts.never ? "negative" : "positive",
      ...(counts.never ? { link: "Show", href: showing("Invite pending") } : {}),
    },
    {
      label: "Needs attention",
      value: String(needs),
      tone: needs ? "attention" : "positive",
      ...(needs ? { link: "Review", href: showing("Needs attention") } : {}),
    },
  ];

  const roleNames = Array.from(new Set(rows.map((row) => row.role)));
  const departments = Array.from(new Set(rows.map((row) => row.department)));
  const token = (kind: string, value: string) => `${kind}:${value}|`;
  const matchFor = (kind: string, values: readonly string[]) => Object.fromEntries(values.map((value) => [value, token(kind, value)]));

  const tableRows: TableRow[] = rows.map((row) => {
    const href = `/staff-access/directory?person=${row.id}${keepFilter}`;
    const note = attention.get(row.userId);
    const status = statusOf(row);
    const extra = extraBy.get(row.userId) ?? 0;
    const state =
      row.account === "Never activated" ? ["Invite pending"] : row.account === "Active" || row.account === "Dormant" || row.account === "Suspended" ? [row.account] : [];
    const stat = [...state, ...(note || row.safeguardingMissing ? ["Needs attention"] : [])].map((value) => token("stat", value)).join("");
    return {
      id: row.userId,
      ...(open && open === row.id ? { current: true } : {}),
      cells: [
        nameCell(row.isYou ? `${row.name} (you)` : row.name, `${row.department} · ${row.userCode ? `User ID ${row.userCode}` : row.staffNo ? `Staff number ${row.staffNo}` : "No User ID yet"}`),
        {
          kind: "name",
          /**
           * The role opens the person, where changing it lives. The mockup draws a dropdown on the row,
           * but a role changed from a row would skip the permission review that every role change goes
           * through — and this list does not hold the access record that review reads. The chevron leads
           * to the one place that does. The bulk action beside it stays "Apply a role template", because
           * that is what it does: somebody already on a role is reset to it, not left alone.
           */
          href,
          name: row.role,
          sub: scheduledBy.get(row.userId) ? `→ ${scheduledBy.get(row.userId)!.to} ${dayLabel(scheduledBy.get(row.userId)!.due)}` : addedBy.get(row.userId)?.length ? `+ ${addedBy.get(row.userId)!.join(", ")}` : extra > 0 ? `+ ${plural(extra, "extra action")}` : undefined,
          avatar: false,
        },
        row.account === "Never activated" ? { kind: "pill", label: status.label, tone: status.tone, plain: true, drawer: inviteDrawer([row]) } : pill(status.label, status.tone, true),
        ...(unchecked.length ? [row.safeguardingMissing ? pill("Check missing", "negative") : text("")] : []),
        text(lastSeen(row), { tone: row.account === "Dormant" || row.account === "Never activated" ? "attention" : undefined }),
        // Review is offered on every row, not only where something is wrong: looking somebody up is the
        // commonest thing done here, and an empty cell made it look as though only flagged people could be.
        note && note.kind === "invite"
          ? { kind: "action", label: "Resend", drawer: inviteDrawer([row]) }
          : { kind: "action", label: "Review", href },
      ],
      href,
      phone: { sub: `${row.role} · ${row.department}`, ...(note ? { note: { label: note.label, tone: note.tone } } : row.safeguardingMissing ? { note: { label: "Safeguarding check missing", tone: "negative" as PanelTone } } : {}) },
      keywords: `${token("role", row.role)}${token("dept", row.department)}${stat}${row.email} ${row.staffNo ?? ""} ${row.userCode ?? ""}`,
    };
  });

  return {
    title: "People",
    desc: "Your people, their roles and what each can open.",
    primary: { label: "Add staff", drawer: addStaff },
    launchers: [{ label: "Offboard someone", href: "/staff-access/directory/offboard" }],
    rows: [
      { cols: "1fr", panels: [{ type: "kpi", per: 4, flat: true, cards }] },
      {
        cols: "1fr",
        panels: [
          {
            type: "table",
            title: "Staff",
            plain: true,
            noun: "person",
            nounPlural: "people",
            search: "Search name, role or staff ID",
            filters: [
              { label: "Role", value: "All", options: ["All", ...roleNames], match: matchFor("role", roleNames) },
              { label: "Department", value: "All", options: ["All", ...departments], match: matchFor("dept", departments) },
              { label: "Status", value: status ?? "All", options: ["All", ...STATUS_FILTERS], match: matchFor("stat", STATUS_FILTERS) },
            ],
            selectable: true,
            bulkActs: [
              {
                // Not "Change role": this applies a template, so somebody already on that role is reset to it rather than left alone.
                label: "Apply a role template",
                ...(overview ? { drawer: applyTemplateDrawer(overview, { names: "the people you ticked" }) } : {}),
                selection: { key: "userIds", noun: "person" },
              },
              { label: "Resend invites", drawer: inviteDrawer([], { selection: true }), selection: { key: "userIds", noun: "person" } },
              { label: "Reactivate", drawer: suspendManyDrawer({ lift: true }), selection: { key: "userIds", noun: "person" } },
              { label: "Suspend", drawer: suspendManyDrawer({}), selection: { key: "userIds", noun: "person" } },
              { label: "Export", primary: true, export: true },
            ],
            head: ["Person", "Role", "Status", ...(unchecked.length ? ["Safeguarding"] : []), "Last active", ""],
            rows: tableRows,
            per: 25,
            empty: "No one matches.",
          },
        ],
      },
    ],
  };
}

/* ───────────────────────────── Activity ───────────────────────────── */

const ratio = (done: number, of: number) => (of > 0 ? Math.round((done / of) * 100) : 0);

export function activityTab(activity: Activity): TabContent {
  const { totals, rows } = activity;
  const term = activity.term ? `${activity.term.name} · day ${activity.term.day}` : "No active term";
  const cards: KpiCard[] = [
    { label: "Staff", value: String(totals.staff), },
    {
      label: "Registers marked",
      value: totals.registerPct === null ? "—" : `${totals.registerPct}%`,
      tone: totals.registerPct === null ? "neutral" : totals.registerPct >= 90 ? "positive" : "attention",
    },
    {
      label: "Score sheets outstanding",
      value: String(totals.sheetsOutstanding),
      tone: totals.sheetsOutstanding ? "attention" : "positive",
    },
    {
      label: "Remarks outstanding",
      value: String(totals.remarksOutstanding),
      tone: totals.remarksOutstanding ? "attention" : "positive",
    },
  ];

  const roleNames = Array.from(new Set(rows.map((row) => row.role)));
  const outstanding = (row: Activity["rows"][number]) =>
    (row.sheets ? row.sheets.inProgress + row.sheets.returned : 0) > 0 ||
    (row.remarks ? row.remarks.of - row.remarks.written : 0) > 0 ||
    (row.registers ? row.registers.of - row.registers.marked : 0) > 0 ||
    (row.approvals ? row.approvals.open : 0) > 0;

  const tableRows: TableRow[] = rows.map((row) => {
    const pending = outstanding(row);
    return {
      id: row.userId,
      cells: [
        nameCell(row.isYou ? `${row.name} (you)` : row.name, `${row.role} · ${row.department}`),
        row.registers
          ? bar(ratio(row.registers.marked, row.registers.of), `${row.registers.marked} / ${row.registers.of}`, ratio(row.registers.marked, row.registers.of) >= 90 ? "positive" : "attention")
          : text("Not a form master"),
        row.sheets
          ? text(`${row.sheets.submitted} of ${row.sheets.total} submitted${row.sheets.returned ? ` · ${row.sheets.returned} returned` : ""}`, { tone: row.sheets.inProgress + row.sheets.returned ? "attention" : undefined })
          : text("None"),
        row.remarks
          ? bar(ratio(row.remarks.written, row.remarks.of), `${row.remarks.written} / ${row.remarks.of}`, row.remarks.written >= row.remarks.of ? "positive" : "attention")
          : text("None"),
        row.approvals ? text(`${row.approvals.decided} decided${row.approvals.open ? ` · ${row.approvals.open} waiting` : ""}`, { tone: row.approvals.open ? "attention" : undefined }) : text("None"),
        text(row.messages ? String(row.messages) : "—"),
        text(row.lastLoginAt ? dayLabel(row.lastLoginAt) : "Never", { tone: row.account === "Dormant" || row.account === "Never activated" ? "attention" : undefined }),
      ],
      href: `/staff-access/directory/${row.id}`,
      keywords: `|role:${row.role}| |work:${pending ? "Has work outstanding" : "Nothing outstanding"}|`,
    };
  });

  return {
    title: "Activity",
    desc: "Whether the access people hold is being used: registers, score sheets, remarks and approvals this term.",
    primary: { label: "Export for review", export: true },
    rows: [
      { cols: "1fr", panels: [{ type: "kpi", title: "What staff have done", sub: term, per: 4, cards }] },
      {
        cols: "1fr",
        panels: [
          {
            type: "table",
            title: "This term by staff member",
            sub: "What each person has actually done, against what they were given to do.",
            meta: `${plural(rows.length, "person", "people")}`,
            noun: "person",
            nounPlural: "people",
            search: "Find a person",
            filters: [
              { label: "Role", value: "All roles", options: ["All roles", ...roleNames], match: Object.fromEntries(roleNames.map((role) => [role, `|role:${role}|`])) },
              {
                label: "Work",
                value: "Everyone",
                options: ["Everyone", "Has work outstanding", "Nothing outstanding"],
                match: { "Has work outstanding": "|work:Has work outstanding|", "Nothing outstanding": "|work:Nothing outstanding|" },
              },
            ],
            acts: [{ label: "Export for review", export: true }],
            head: ["Person", "Registers", "Score sheets", "Remarks", "Approvals", "Messages sent", "Last sign-in"],
            rows: tableRows,
            per: 10,
            empty: "Nobody matches this filter.",
          },
        ],
      },
    ],
  };
}

/* ───────────────────────────── from other schools ───────────────────────────── */

type Joined = { id: string; name: string; email: string; home: string; role: string; expiresAt: string | null };

const loadJoined = () => apiGet(`/api/v1/memberships/school`, observe<Joined[]>(localContracts["src/lib/modules/live/m7-staff-access.ts#j0in3d01"]));

/** People who keep the account they have elsewhere and hold a role here. They are not on this school's staff records, so they are listed apart. */
export function joinedPanel(rows: Joined[]): PanelRow {
  const words = (role: string) => role.replaceAll("_", " ").toLowerCase().replace(/^./, (letter) => letter.toUpperCase());
  return {
    cols: "1fr",
    panels: [{
      type: "table", title: "From other schools", sub: "One account, used here too. Each switches in from the menu under their name.", noun: "person", nounPlural: "people",
      head: ["Name", "Role here", "Their school", "Until", ""],
      rows: rows.map((row) => ({
        cells: [
          nameCell(row.name, row.email),
          text(words(row.role)),
          text(row.home),
          text(row.expiresAt ? formatDay(new Date(row.expiresAt), { day: "numeric", month: "short", year: "numeric" }) : "No end date"),
          { kind: "action" as const, label: "Remove", drawer: {
            mode: "commit" as const, kicker: "Staff · access", title: `Remove ${row.name}`, sub: "Their account and their own school are not touched.",
            commitLabel: "Remove from this school", commitDone: "Removed", commitDoneBody: `${row.name} can no longer open this school, and is signed out of it.`,
            facts: [["Role here", words(row.role)], ["Their school", row.home]] as Array<[string, string]>,
            submit: { endpoint: `/api/v1/memberships/${row.id}/remove`, method: "POST" as const, map: {} },
          } },
        ],
      })),
    }],
  };
}

/* ───────────────────────────── the module ───────────────────────────── */

export async function staffAccessLiveTab(tabSlug: string, query?: Record<string, string | undefined>): Promise<TabContent | undefined> {
  if (tabSlug === "directory") {
    const [directory, overview, context, joined] = await Promise.all([loadDirectory(), loadOverview().catch(() => null), loadDirectoryContext(), loadJoined().catch(() => [] as Joined[])]);
    const listed = peopleTab(directory, overview, addStaffFor(directory, context), query?.status, query?.person);
    const tab = joined.length ? { ...listed, rows: [...listed.rows, joinedPanel(joined)] } : listed;
    // A person opens beside the list rather than in place of it: the address names them, so the list is where it was.
    const panel = query?.person ? await personPanel(query.person) : null;
    if (!panel) return tab;
    return { ...tab, rows: [...tab.rows, { cols: "1fr", panels: [{ type: "embed", component: "person-panel", props: { panel, closeHref: query?.status ? `/staff-access/directory?status=${encodeURIComponent(query.status)}` : "/staff-access/directory" } }] }] };
  }
  if (tabSlug === "permissions") {
    const overview = await loadOverview();
    // The role on the right: the one asked for, else the first the school has.
    const wanted = query?.role && overview.templates.some((template) => template.name === query.role) ? query.role : overview.templates[0]?.name;
    const grid = wanted ? await loadTemplate(wanted).catch(() => null) : null;
    return rolesTab(overview, grid, Boolean(query?.role));
  }
  if (tabSlug === "activity") {
    return activityTab(await loadActivity());
  }
  if (tabSlug === "payroll") {
    return payrollTab(await loadPayroll());
  }
  if (tabSlug === "leave") {
    const [data, gaps] = await Promise.all([loadLeave(), apiGet("/api/v1/teacher-workspace/cover/gaps", observe<Gaps>(localContracts["src/lib/modules/live/m7-staff-access.ts#1150a190"])).catch(() => null)]);
    const content = leaveTab(data);
    return gaps ? { ...content, rows: [...content.rows, gapsPanel(gaps)] } : content;
  }
  if (tabSlug === "appraisal") {
    const [overview, moderation, history] = await Promise.all([loadAppraisal(), loadModeration(), loadAppraisalHistory().catch(() => null)]);
    return appraisalTab(overview, moderation, history);
  }
  if (tabSlug === "learning") {
    return learningTab();
  }
  return undefined;
}

export type { DirectoryRow };
