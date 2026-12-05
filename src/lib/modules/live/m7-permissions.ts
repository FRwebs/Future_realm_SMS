import { schoolModules } from "@/lib/modules/school-modules";
import { customRoleDrawer, recertifyDrawer, sensitiveGroupDrawer } from "@/lib/modules/live/m7-forms";
import type { AccessOverview, GroupRow, Person } from "@/lib/modules/live/m7-types";
import { text, type ListItem, type TabContent, type TableRow } from "@/lib/modules/panels";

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

export function rolesTab(overview: AccessOverview): TabContent {
  const { templates, groups } = overview;
  const areas = overview.modules.length;
  const recertify = recertifyDrawer(overview);
  const order = [...ROLE_GROUPS.map(([name]) => name), "Custom"];
  const sorted = templates
    .map((template) => ({ template, group: roleGroupOf(template) }))
    .sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  const scopes = Array.from(new Set(templates.map((template) => template.scope)));
  const approves = Array.from(new Set(templates.map((template) => template.approve)));
  const present = order.filter((group) => sorted.some((entry) => entry.group === group));

  const roleRows: TableRow[] = sorted.map(({ template, group }) => ({
    id: template.name,
    cells: [
      { kind: "name", name: template.name, sub: group, avatar: false },
      text(String(template.people)),
      text(`${template.reach} of ${areas}`),
      text(template.scope),
      text(template.approve === "Nothing" ? "—" : template.approve),
      { kind: "action", label: "Open", href: roleHref(template.name) },
    ],
    href: roleHref(template.name),
    keywords: `rgroup:${group}|tscope:${template.scope}|tapprove:${template.approve}|`,
  }));

  const groupItems: ListItem[] = groups.map((group) => ({
    label: group.name,
    sub: `${group.holders.length ? group.holders.join(", ") : "Nobody holds it yet"} · every opening is logged`,
    pill: plural(group.holders.length, "holder"),
    tone: group.holders.length > 4 ? "attention" : "sensitive",
    viewLabel: "Manage",
    drawer: sensitiveGroupDrawer(overview, group),
  }));

  return {
    title: "Roles",
    desc: `${plural(templates.length, "role")} · ${plural(groups.length, "protected record group")}`,
    primary: { label: "New role", drawer: customRoleDrawer(overview) },
    launchers: [{ label: "Review everyone’s access", drawer: recertify }],
    rows: [
      {
        cols: "1fr",
        panels: [
          {
            type: "table",
            title: "Roles",
            meta: plural(templates.length, "role"),
            noun: "role",
            nounPlural: "roles",
            search: "Find a role",
            filters: [
              { label: "Group", value: "All groups", options: ["All groups", ...present], match: Object.fromEntries(present.map((group) => [group, `rgroup:${group}|`])) },
              { label: "Sees", value: "All", options: ["All", ...scopes], match: Object.fromEntries(scopes.map((value) => [value, `tscope:${value}|`])) },
              { label: "Approves", value: "All", options: ["All", ...approves], match: Object.fromEntries(approves.map((value) => [value, `tapprove:${value}|`])) },
            ],
            head: ["Role", "People", "Areas open", "Sees", "Approves", ""],
            rows: roleRows,
            per: 20,
            empty: "No role matches.",
          },
        ],
      },
      {
        cols: "1fr",
        panels: [
          {
            type: "list",
            title: "Protected records",
            acts: [{ label: "New protected group", drawer: sensitiveGroupDrawer(overview) }],
            tag: String(groups.length),
            items: groupItems,
            empty: "No protected group exists yet.",
          },
        ],
      },
    ],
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
