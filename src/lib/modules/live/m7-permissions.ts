import { schoolModules } from "@/lib/modules/school-modules";
import {
  addPeopleToRoleDrawer,
  APPROVES,
  customRoleDrawer,
  deleteRoleDrawer,
  editRoleDrawer,
  FEES,
  permMapDrawer,
  permTabsDrawer,
  recertifyDrawer,
  SCOPES,
  sensitiveGroupDrawer,
} from "@/lib/modules/live/m7-forms";
import type { AccessOverview, GroupRow, Person, TemplateGrid } from "@/lib/modules/live/m7-types";
import { text, type DrawerSpec, type ListItem, type TabContent, type TableRow } from "@/lib/modules/panels";

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export const personHref = (userId: string) => `/staff-access/permissions/people/${userId}`;
export const roleHref = (name: string) => `/staff-access/permissions/role/${encodeURIComponent(name)}`;

/** Where a person stands against the template they are on, in the mockup's words. */
export function againstTemplate(person: Pick<Person, "above" | "below">): "Above template" | "Below template" | "At template" {
  if (person.above > 0) return "Above template";
  if (person.below > 0) return "Below template";
  return "At template";
}

/** The families the Roles list sorts by — the mockup's own grouping, so a school reads its roles the way its staff think of them. */
export const ROLE_GROUPS: Array<[string, string[]]> = [
  ["Leadership", ["Proprietor", "Principal", "Deputy Head (Academics)", "Deputy Head (Admin)"]],
  ["Teaching", ["Head of Department", "Exam Officer", "Form Master", "Subject Teacher", "Teaching Assistant", "Cover / Substitute"]],
  ["Finance & office", ["Bursar", "Accountant", "Registrar", "Admissions Officer", "HR Officer", "Secretary"]],
  ["Welfare & support", ["School Nurse", "Counsellor", "Boarding Master", "Librarian", "ICT Officer"]],
];

export function roleGroupOf(template: { name: string; custom?: boolean }): string {
  if (template.custom) return "Custom";
  return ROLE_GROUPS.find(([, names]) => names.includes(template.name))?.[0] ?? "Custom";
}

export function rolesTab(overview: AccessOverview, grid?: TemplateGrid | null, chosen = false): TabContent {
  const { templates, groups } = overview;
  const order = [...ROLE_GROUPS.map(([name]) => name), "Custom"];
  const sorted = templates
    .map((template) => ({ template, group: roleGroupOf(template) }))
    .sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  const present = order.filter((group) => sorted.some((entry) => entry.group === group));
  /* A role with no template has no switches of its own, so its name opens the people who hold it. */
  const others = overview.otherRoles ?? [];
  const selected = grid?.name ?? null;

  const detail = grid ? roleDetail(overview, grid) : null;

  return {
    title: "Roles",
    desc: `${plural(templates.length + others.length, "role")} · ${plural(groups.length, "protected record group")}`,
    primary: { label: "New role", drawer: customRoleDrawer(overview) },
    rows: [
      {
        cols: "1fr",
        panels: [
          {
            type: "embed",
            component: "roles-workspace",
            props: {
              groups: [
                ...present.map((name) => ({
                  name,
                  roles: sorted.filter((entry) => entry.group === name).map(({ template }) => ({ name: template.name, people: template.people, href: `/staff-access/permissions?role=${encodeURIComponent(template.name)}` })),
                })),
                ...(others.length ? [{ name: "Without a template", roles: others.map((role) => ({ name: role.name, people: role.people, href: `/staff-access/directory?find=${encodeURIComponent(role.name)}` })) }] : []),
              ],
              selected,
              chosen: chosen && Boolean(grid),
              protectedGroups: groups.map((group) => ({ name: group.name, holders: group.holders.length, drawer: sensitiveGroupDrawer(overview, group) })),
              newRole: customRoleDrawer(overview),
              newProtected: sensitiveGroupDrawer(overview),
              recertify: recertifyDrawer(overview),
              detail,
            },
          },
        ],
      },
    ],
  };
}

/** The chosen role as the workspace draws it: who is on it, its rules, and each area with its switch. */
function roleDetail(overview: AccessOverview, grid: TemplateGrid) {
  const areas = grid.modules.length;
  const open = grid.modules.filter((module) => module.level > 0).length;
  const always = grid.name === "Proprietor";
  const onIt = new Set(grid.people.map((person) => person.userId));
  const movable = overview.people.filter((person) => !onIt.has(person.userId) && !person.isYou && person.role !== "Proprietor");
  const editable = grid.custom && grid.id ? { id: grid.id, name: grid.name, purpose: grid.purpose, scope: grid.scope, approve: grid.approve, fees: grid.fees } : null;
  const rules: Array<{ label: string; key: "scope" | "approve" | "fees"; value: string; options: string[] }> = [
    { label: "Sees", key: "scope", value: grid.scope, options: SCOPES.includes(grid.scope) ? SCOPES : [grid.scope, ...SCOPES] },
    { label: "Approves", key: "approve", value: grid.approve, options: APPROVES.includes(grid.approve) ? APPROVES : [grid.approve, ...APPROVES] },
    { label: "Fee amounts", key: "fees", value: grid.fees ?? "Set by the product", options: grid.fees ? (FEES.includes(grid.fees) ? FEES : [grid.fees, ...FEES]) : [] },
  ];
  const ruleDrawers: Record<string, Record<string, DrawerSpec>> = {};
  if (editable) {
    for (const rule of rules) {
      ruleDrawers[rule.key] = Object.fromEntries(rule.options.map((option) => [option, editRoleDrawer({ ...editable, [rule.key]: option })]));
    }
  }
  return {
    name: grid.name,
    summary: `${plural(grid.people.length, "person", "people")} · opens ${open} of ${areas} areas${always ? " · fixed, cannot be changed" : ""}`,
    custom: grid.custom,
    always,
    rename: editable ? editRoleDrawer(editable) : null,
    duplicate: customRoleDrawer(overview, grid.name),
    remove: editable ? deleteRoleDrawer({ id: editable.id, name: grid.name, people: grid.people.length }) : null,
    people: grid.people.map((person) => ({ name: person.name, href: personHref(person.userId) })),
    addPeople: always || !movable.length ? null : addPeopleToRoleDrawer(grid.name, movable.map((person) => ({ userId: person.userId, name: person.name, role: person.role, department: person.department }))),
    rules,
    ruleDrawers,
    areas: grid.modules.map((module) => ({
      slug: module.slug,
      name: module.name,
      on: module.level > 0,
      tabsOpen: module.tabs.filter((tab) => tab.a.View).length,
      tabsOf: module.tabs.length,
      tabs: module.level > 0 ? permTabsDrawer({ kind: "template", grid }, module) : null,
    })),
    areaCount: areas,
    map: permMapDrawer({ kind: "template", grid }),
    appliesTo: grid.people.length,
  };
}

export type { GroupRow };


/* ─────────────────── what used to sit on the tab, now pages of their own ───────────────────
 *
 * Permissions is a map of people. The role templates behind them and the sensitive groups beside
 * them are reference: looked at when something is being set up, not worked from every day. Leaving
 * them on the tab meant the map — the thing the page is for — opened below the fold.
 */

/** Every role template, and what each one grants. */
export function templatesPage(overview: AccessOverview): TabContent {
  const { templates } = overview;
  const scopes = Array.from(new Set(templates.map((template) => template.scope)));
  const approves = Array.from(new Set(templates.map((template) => template.approve)));
  const rows: TableRow[] = templates.map((template) => ({
    id: template.name,
    cells: [
      { kind: "name", name: template.name, sub: template.custom ? "Custom role" : "Built in", avatar: false },
      text(String(template.people)),
      text(`${template.reach} of ${schoolModules.length}`),
      text(template.scope),
      text(template.approve === "Nothing" ? "—" : template.approve),
      { kind: "action", label: "Open", href: roleHref(template.name) },
    ],
    href: roleHref(template.name),
    keywords: `tscope:${template.scope}|tapprove:${template.approve}|`,
  }));
  return {
    title: "Role templates",
    desc: "What a new account starts from — and what everyone on it holds.",
    primary: { label: "Create a custom role", drawer: customRoleDrawer(overview) },
    rows: [
      {
        cols: "1fr",
        panels: [{
          type: "table", title: "Templates in use", sub: "Open one to see and change every module and tab it grants.",
          meta: plural(templates.length, "template"), noun: "template", nounPlural: "templates", search: "Find a template",
          filters: [
            { label: "Scope", value: "All scopes", options: ["All scopes", ...scopes], match: Object.fromEntries(scopes.map((value) => [value, `tscope:${value}|`])) },
            { label: "Can approve", value: "Any", options: ["Any", ...approves], match: Object.fromEntries(approves.map((value) => [value, `tapprove:${value}|`])) },
          ],
          head: ["Template", "People", "Modules", "Data scope", "Can approve", ""], rows, per: 12,
          empty: "No template matches.",
        }],
      },
    ],
  };
}

/** The records closed to everyone but a named few. */
export function groupsPage(overview: AccessOverview): TabContent {
  const { groups } = overview;
  const items: ListItem[] = groups.map((group) => ({
    label: group.name,
    sub: `${group.holders.length ? group.holders.join(", ") : "Nobody holds it yet"} · ${plural(group.covers.length, "record type")}`,
    pill: plural(group.holders.length, "holder"),
    tone: group.holders.length > 4 ? "attention" : "sensitive",
    viewLabel: "Manage",
    drawer: sensitiveGroupDrawer(overview, group),
  }));
  return {
    title: "Sensitive groups",
    desc: "Records closed to everyone except a named few. Every reveal is logged.",
    primary: { label: "Create a sensitive group", drawer: sensitiveGroupDrawer(overview) },
    rows: [
      {
        cols: "1fr",
        panels: [{
          type: "list", title: "Groups in force", sub: "A group is granted to a person by name, never inherited from a role.",
          tag: String(groups.length), items,
          empty: "No sensitive group exists yet.",
          foot: items.length ? "A group with many holders has stopped being a sensitive group." : "Nothing is closed off yet.",
        }],
      },
    ],
  };
}
