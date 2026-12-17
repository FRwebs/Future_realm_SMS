import { renderToStaticMarkup } from "react-dom/server";

import { PanelRows } from "@/components/modules/panel-renderer";
import { changeRoleDrawer, inviteDrawer, permMapDrawer, recertifyDrawer, tabRows, templateTicks } from "@/lib/modules/live/m7-forms";
import { againstTemplate, roleGroupOf, rolesTab } from "@/lib/modules/live/m7-permissions";
import { plainWords } from "@/lib/modules/live/m7-pages";
import { activityTab, addStaffFor, nextStaffNumber, peopleTab } from "@/lib/modules/live/m7-staff-access";
import type { AccessOverview, Activity, Directory, DirectoryRow, ModuleGrant, Person, PersonAccess } from "@/lib/modules/live/m7-types";
import type { DrawerSpec, TabContent } from "@/lib/modules/panels";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/",
}));

const markup = (tab: TabContent) => renderToStaticMarkup(<PanelRows rows={tab.rows} />);

function row(over: Partial<DirectoryRow> = {}): DirectoryRow {
  return {
    id: "sp-1",
    userId: "u-1",
    name: "Boma Hart",
    phone: "+234 803 000 0001",
    email: "boma@school.ng",
    staffNo: "EMP-002",
    role: "Subject Teacher",
    roleCode: "SUBJECT_TEACHER",
    department: "Sciences",
    employment: "Full time",
    joined: "2025-09-01T00:00:00.000Z",
    joinedLabel: "Joined Sep 2025",
    account: "Active",
    accountDays: 2,
    lastLoginAt: "2026-10-13T08:00:00.000Z",
    openTasks: 0,
    periods: 18,
    isYou: false,
    ...over,
  };
}

function directory(rows: DirectoryRow[]): Directory {
  const count = (state: string) => rows.filter((item) => item.account === state).length;
  return {
    counts: {
      total: rows.length,
      departments: new Set(rows.map((item) => item.department)).size,
      active: count("Active"),
      dormant: count("Dormant"),
      never: count("Never activated"),
      suspended: count("Suspended"),
      delegationsActive: 0,
      delegationsExpired: 0,
      offboarded: 0,
    },
    never: [],
    rows,
    delegations: [],
    roleOptions: ["Subject Teacher"],
    departmentOptions: ["Sciences"],
  };
}

const context = {
  roles: [
    { label: "Subject Teacher", role: "SUBJECT_TEACHER", teaching: true, template: "Subject Teacher" },
    { label: "Bursar", role: "BURSAR", teaching: false, template: "Bursar" },
  ],
  subjects: [{ id: "sub-1", label: "Chemistry" }],
  arms: [{ id: "arm-1", label: "SSS 2A" }],
  groups: ["Health and welfare records"],
  ceiling: 24,
};

describe("M07 People", () => {
  it("says who has an invite waiting, and how long, with a way to resend it", () => {
    const tab = peopleTab(
      directory([row(), row({ id: "sp-2", userId: "u-2", name: "Ada Obi", account: "Never activated", lastLoginAt: null, accountDays: 12 })]),
      null,
      {} as DrawerSpec,
    );
    const html = markup(tab);
    expect(html).toContain("Ada Obi");
    expect(html).toContain("Invite not accepted · 12 days");
    expect(html).toContain("Resend");
    expect(html).toContain("Invites pending");
  });

  it("counts what needs attention: an unaccepted invite, a dormant account, extra access", () => {
    const rows = [
      row(),
      row({ id: "sp-2", userId: "u-2", name: "Ada Obi", account: "Never activated", lastLoginAt: null }),
      row({ id: "sp-3", userId: "u-3", name: "Peter Obi", account: "Dormant", accountDays: 96 }),
      row({ id: "sp-4", userId: "u-4", name: "Chinelo Obi" }),
    ];
    const html = markup(peopleTab(directory(rows), overview([person({ userId: "u-4", name: "Chinelo Obi", above: 2 })]), {} as DrawerSpec));
    expect(html).toMatch(/Needs attention[\s\S]*?>3</);
    expect(html).toContain("+ 2 extra actions");
    expect(html).toContain("Dormant · 96 days");
  });

  it("reads the last sign-in from the account, not from a typed field", () => {
    const html = markup(peopleTab(directory([row({ accountDays: 0 }), row({ id: "sp-3", userId: "u-3", name: "Never In", account: "Never activated", lastLoginAt: null })]), null, {} as DrawerSpec));
    expect(html).toContain("Today");
    expect(html).toContain("Never");
  });

  it("filters by status the way the mockup names them", () => {
    const tab = peopleTab(directory([row()]), null, {} as DrawerSpec);
    const table = tab.rows.flatMap((item) => item.panels).find((panel) => panel.type === "table");
    const status = table && table.type === "table" ? table.filters?.find((filter) => filter.label === "Status") : null;
    expect(status?.options).toEqual(["All", "Active", "Needs attention", "Invite pending", "Dormant", "Suspended"]);
  });

  it("keeps the row whose page is open beside the list tinted, and no other", () => {
    const rows = [row(), row({ id: "sp-2", userId: "u-2", name: "Second Person" })];
    const tab = peopleTab(directory(rows), null, {} as DrawerSpec, undefined, "sp-2");
    const table = tab.rows.flatMap((item) => item.panels).find((panel) => panel.type === "table");
    const listed = table && table.type === "table" ? table.rows : [];
    expect(listed.map((entry) => Boolean(entry.current))).toEqual([false, true]);
    const none = peopleTab(directory(rows), null, {} as DrawerSpec).rows.flatMap((item) => item.panels).find((panel) => panel.type === "table");
    expect(none && none.type === "table" ? none.rows.some((entry) => entry.current) : null).toBe(false);
  });

  it("opens the wizard as a page of its own, and offboarding as a way out", () => {
    const tab = peopleTab(directory([row()]), null, {} as DrawerSpec);
    expect(tab.title).toBe("People");
    expect(tab.primary).toMatchObject({ label: "Add staff", drawer: {} });
    expect(tab.primary).not.toHaveProperty("href");
    expect(tab.launchers?.[0]).toMatchObject({ label: "Offboard someone", href: "/staff-access/directory/offboard" });
  });

  it("walks two named stages, and says how onboarding works on the first", () => {
    const spec = addStaffFor(directory([row()]), context);
    expect(spec.steps?.map((step) => step.title)).toEqual(["Who they are, and what they do", "What they can open"]);
    expect(spec.page?.rail.map(([title]) => title)).toContain("No password here");
    expect(spec.page?.back.href).toBe("/staff-access/directory");
  });

  it("asks everything it asked over five stages, having lost no question in the collapse", () => {
    const labels = (addStaffFor(directory([row()]), context).steps ?? []).flatMap((step) => step.fields).map((field) => field.label);

    // One from each stage the flow used to have, so a field dropped in the merge fails here.
    for (const label of ["Full name", "Work email", "Staff number", "Role", "Start date", "Reports to", "Subjects taught", "Class arms", "Data scope", "Fee amounts", "Can approve", "Announce them to the staff directory"]) {
      expect(labels, `${label} went missing`).toContain(label);
    }
  });

  it("reads the access back in words on the stage that set it, not on one of its own", () => {
    const steps = addStaffFor(directory([row()]), context).steps ?? [];
    const last = steps[steps.length - 1];

    expect(last?.fields.some((field) => field.label === "What this person will see")).toBe(true);
    expect(last?.fields.some((field) => field.label === "Data scope")).toBe(true);
  });

  it("numbers the next staff member the way the server will", () => {
    expect(nextStaffNumber([{ staffNo: "EMP-009" }, { staffNo: "EMP-014" }, { staffNo: null }])).toBe("EMP-015");
    expect(nextStaffNumber([])).toBe("EMP-001");
  });

  it("sends every bulk action the ticked people, not a fixed list", () => {
    const tab = peopleTab(directory([row()]), overview([person()]), {} as DrawerSpec);
    const table = tab.rows.flatMap((item) => item.panels).find((panel) => panel.type === "table" && panel.title === "Staff");
    const acts = table && table.type === "table" ? table.bulkActs ?? [] : [];
    expect(acts.map((act) => act.label)).toEqual(["Apply a role template", "Resend invites", "Reactivate", "Suspend", "Export"]);
    for (const act of acts.filter((item) => !item.export)) expect(act.selection).toEqual({ key: "userIds", noun: "person" });
    expect(inviteDrawer([], { selection: true }).submit?.body).toBeUndefined();
  });
});

function module(slug: string, name: string, over: Partial<ModuleGrant> = {}): ModuleGrant {
  const none = { View: false, Create: false, Edit: false, Approve: false, Export: false, Delete: false };
  const all = { ...none, View: true, Edit: true };
  return {
    code: slug.toUpperCase(),
    slug,
    name,
    description: `${name}.`,
    level: 2,
    levelLabel: "Edit",
    all,
    any: all,
    ticks: 2,
    tabs: [{ slug: "main", label: "Main", rowKey: `${slug}.main`, a: all, on: 2 }],
    ...over,
  };
}

function person(over: Partial<Person> = {}): Person {
  return {
    userId: "u-1",
    staffId: "sp-1",
    name: "Boma Hart",
    department: "Sciences",
    role: "Subject Teacher",
    roleCode: "SUBJECT_TEACHER",
    hasTemplate: true,
    reach: 6,
    moduleSlugs: ["m4"],
    tabs: 12,
    scope: "Only their own subject-arms",
    fees: "Cannot see fee information",
    approve: "Nothing",
    sensitive: [],
    account: "Active",
    accountDays: 3,
    above: 0,
    aboveWhere: [],
    below: 0,
    isYou: false,
    ...over,
  };
}

function overview(people: Person[]): AccessOverview {
  return {
    people,
    templates: [
      { name: "Subject Teacher", custom: false, id: null, people: 1, reach: 6, moduleSlugs: ["m4"], scope: "Only their own subject-arms", approve: "Nothing" },
      { name: "Bursar", custom: false, id: null, people: 0, reach: 5, moduleSlugs: ["m10"], scope: "The whole school", approve: "Fee adjustments only" },
    ],
    groups: [],
    delegations: [],
    recertification: { last: null, dueOn: null },
    modules: [],
  };
}

describe("M07 Roles", () => {
  /** What the Roles workspace is handed: the tab embeds one surface rather than drawing a table. */
  const workspace = (tab: ReturnType<typeof rolesTab>) => {
    const panel = tab.rows.flatMap((item) => item.panels).find((item) => item.type === "embed");
    return (panel && panel.type === "embed" ? panel.props : {}) as {
      groups: Array<{ name: string; roles: Array<{ name: string; people: number }> }>;
      detail: null | { summary: string; areaCount: number; areas: Array<{ name: string; on: boolean }> };
      recertify: { submit?: { endpoint?: string } };
    };
  };

  it("lists every role with its people, sorted into the school's own families, with the first role open beside it", () => {
    const tab = rolesTab(overview([person()]));
    const props = workspace(tab);
    expect(tab.title).toBe("Roles");
    expect(props.groups.map((group) => group.name)).toEqual(["Teaching", "Finance & office"]);
    expect(props.groups[0]?.roles).toEqual([{ name: "Subject Teacher", people: 1, href: "/staff-access/permissions?role=Subject%20Teacher" }]);
    expect(props.groups[1]?.roles[0]?.name).toBe("Bursar");
  });

  it("counts areas against the modules the school actually has, not a fixed sixteen", () => {
    const grid = {
      name: "Subject Teacher",
      custom: false,
      id: null,
      purpose: null,
      scope: "Only their own subject-arms",
      approve: "Nothing",
      fees: null,
      people: [{ userId: "u-1", name: "Boma Hart", department: "Sciences", above: 0, below: 0 }],
      modules: Array.from({ length: 17 }, (_, i) => module(`s${i}`, `M${i}`, i < 6 ? {} : { level: 0 })),
    };
    const detail = workspace(rolesTab(overview([person()]), grid as never, true)).detail;
    expect(detail?.areaCount).toBe(17);
    expect(detail?.summary).toBe("1 person · opens 6 of 17 areas");
    expect(detail?.areas.filter((area) => area.on)).toHaveLength(6);
  });

  it("puts a custom role in its own family", () => {
    expect(roleGroupOf({ name: "Exams Secretary", custom: true })).toBe("Custom");
    expect(roleGroupOf({ name: "Bursar" })).toBe("Finance & office");
  });

  it("names the head by what it holds and offers a new role first", () => {
    const tab = rolesTab(overview([person()]));
    expect(tab.desc).toBe("2 roles · 0 protected record groups");
    expect(tab.primary?.label).toBe("New role");
  });

  it("reads where a person stands against their template", () => {
    expect(againstTemplate({ above: 1, below: 0 })).toBe("Above template");
    expect(againstTemplate({ above: 0, below: 2 })).toBe("Below template");
    expect(againstTemplate({ above: 0, below: 0 })).toBe("At template");
  });

  it("keeps the termly recertification one step away, under the protected records", () => {
    const tab = rolesTab(overview([person()]));
    expect(workspace(tab).recertify.submit?.endpoint).toBe("/api/v1/staff-access/access/recertify");
    expect(recertifyDrawer(overview([person()])).mode).toBe("decide");
  });
});

describe("M07 access forms", () => {
  const access = (modules: ModuleGrant[]): PersonAccess =>
    ({ userId: "u-1", name: "Boma Hart", role: "Subject Teacher", scope: "Only their own subject-arms", above: 0, modules, sensitive: [] }) as unknown as PersonAccess;

  it("seeds the access matrix with exactly what is ticked today", () => {
    const drawer = permMapDrawer({ kind: "person", person: access([module("m4", "Attendance")]) });
    const matrix = drawer.fields?.[0];
    expect(matrix && matrix.kind === "matrix" ? matrix.checked : []).toEqual(expect.arrayContaining(["m4|View", "m4|Edit"]));
    expect(drawer.submit?.endpoint).toBe("/api/v1/staff-access/access/people/u-1/grid");
    expect(drawer.submit?.method).toBe("PUT");
  });

  it("works out what a role change gains and loses from the two roles themselves", () => {
    const base = overview([person()]);
    const drawer = changeRoleDrawer({ ...access([module("m4", "Attendance")]), department: "Sciences", sensitive: [], above: 0 } as PersonAccess, base);
    const summary = drawer.fields?.find((field) => field.label === "What changes for them");
    const bursar = summary && summary.kind === "static" ? summary.by?.cases.Bursar : undefined;
    expect(bursar?.value).toContain("Gains: ");
    expect(bursar?.value).toContain("Loses: m4");
    expect(bursar?.value).toContain("data scope:");
  });

  it("counts what a class duty keeps open on the new role", () => {
    const held = { ...access([module("m4", "Attendance")]), department: "Sciences", sensitive: [], above: 0, duties: { formArms: ["JSS 2 Gold"], subjectArms: 2 }, afterRole: { Bursar: { slugs: ["attendance"], fromDuties: ["attendance"] } } } as unknown as PersonAccess;
    const drawer = changeRoleDrawer(held, overview([person()]));
    const summary = drawer.fields?.find((field) => field.label === "What changes for them");
    expect(summary && summary.kind === "static" ? summary.by?.cases.Bursar?.value : "").toContain("Kept as form master of JSS 2 Gold");
    expect(drawer.fields?.map((field) => field.label)).toEqual(expect.arrayContaining(["Hand the form class to", "Hand the subject classes to"]));
  });

  it("lists every tab of every module as a row, grouped by the module", () => {
    const rows = tabRows();
    expect(rows.length).toBeGreaterThan(40);
    expect(rows.every((item) => item.group && item.key.includes("."))).toBe(true);
    expect(templateTicks("Subject Teacher").every((tick) => tick.includes("|"))).toBe(true);
  });
});

describe("M07 plain words", () => {
  it("says what a tab's ticks come to", () => {
    const none = { View: false, Create: false, Edit: false, Approve: false, Export: false, Delete: false };
    expect(plainWords({ ...none, View: true, Edit: true })).toBe("Can see it and change what is there. Cannot add, approve, export and delete.");
    expect(plainWords(none)).toContain("absent");
  });
});

describe("M07 Activity", () => {
  it("shows what each person has done against what they were given", () => {
    const data: Activity = {
      term: { name: "First Term", day: 30 },
      totals: { staff: 1, registerPct: 80, sheetsOutstanding: 2, teachersWithSheets: 1, remarksOutstanding: 4, formMastersNotStarted: 1 },
      rows: [
        {
          id: "sp-1",
          userId: "u-1",
          name: "Boma Hart",
          role: "Form Master",
          department: "Sciences",
          isYou: false,
          registers: { marked: 24, of: 30 },
          sheets: { total: 4, submitted: 2, returned: 1, inProgress: 1 },
          remarks: { written: 0, of: 30 },
          approvals: null,
          messages: 0,
          lastLoginAt: null,
          account: "Never activated",
        },
      ],
    };
    const html = markup(activityTab(data));
    expect(html).toContain("24 / 30");
    expect(html).toContain("2 of 4 submitted");
    // The count of remarks still owed is the card; which form master owes them is the row below it.
    expect(html).toContain("Remarks outstanding");
  });
});

