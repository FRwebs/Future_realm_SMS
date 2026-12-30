import { schoolModules } from "@/lib/modules/school-modules";
import { scopeShown } from "@/lib/domain/access-choices";
import { missingCheck } from "@/lib/domain/safeguarding-check";
import { apiGet, observe, orNone } from "@/lib/api/server";
import { localContracts } from "@/lib/api/local-contracts.zod";
import {
  ACTIONS,
  API,
  assignmentDrawer,
  applyTemplateDrawer,
  changeRoleDrawer,
  copyModuleDrawer,
  editRecordDrawer,
  inviteDrawer,
  offboardDrawer,
  permMapDrawer,
  permTabsDrawer,
  credentialDrawer,
  revealDrawer,
  scopeDrawer,
  simulateDrawer,
  suspendDrawer,
  addPeopleToRoleDrawer,
  cancelScheduledRoleDrawer,
  customRoleDrawer,
  deleteRoleDrawer,
  editRoleDrawer,
  recertifyDrawer,
  removeAddedRoleDrawer,
} from "@/lib/modules/live/m7-forms";
import { personHref, againstTemplate } from "@/lib/modules/live/m7-permissions";
import { loadPayPerson, loadPayroll, paymentsSection } from "@/lib/modules/live/m7-payroll";
import { ACCOUNT_TONE, dayLabel, dayLong, lastSeen, plural } from "@/lib/modules/live/m7-format";
import { loadActivity, loadDirectory, loadDirectoryContext, loadOverview } from "@/lib/modules/live/m7-staff-access";
import { NO_STAFF_RECORD } from "@/lib/modules/live/m7-format";
import type {
  AccessOverview,
  ActionName,
  ActivityRow,
  ModuleGrant,
  OffboardingPlan,
  PersonAccess,
  StaffRecord,
  TabGrant,
  TemplateGrid,
} from "@/lib/modules/live/m7-types";
import {
  name as nameCell,
  pill,
  text,
  type DrawerSpec,
  type KpiCard,
  type ListItem,
  type Panel,
  type PanelAction,
  type PanelFact,
  type PanelTone,
  type TabContent,
  type TableCellKind,
  type TableRow,
} from "@/lib/modules/panels";

/**
 * The pages Staff & Access opens from its tabs: one staff record in four sections, one
 * person's access map, one module of it, one role template, and the exit.
 */

export type RecordSection = "personal" | "assignments" | "payments" | "access";
export type PageContent = TabContent & { crumb?: { label: string; href: string }; name?: string };

const loadRecord = (id: string) => apiGet(`${API}/staff/${id}`, observe<StaffRecord>(localContracts["src/lib/modules/live/m7-pages.ts#8b6a5a75"]));
const loadPerson = (userId: string) => apiGet(`${API}/access/people/${userId}`, observe<PersonAccess>(localContracts["src/lib/modules/live/m7-pages.ts#023d12f1"]));
export const loadTemplate = (name: string) => apiGet(`${API}/access/templates/${encodeURIComponent(name)}`, observe<TemplateGrid>(localContracts["src/lib/modules/live/m7-pages.ts#00d9538d"]));

/* ───────────────────────── marks and plain words ───────────────────────── */

const cellFor = (grant: ModuleGrant["all"], any: ModuleGrant["any"], action: ActionName): TableCellKind =>
  grant[action] ? { kind: "mark", ok: true } : any[action] ? text("Some", { tone: "attention" }) : { kind: "mark", ok: false };

function listOf(words: string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** What a tab's ticks come to, in a sentence a headteacher could say. */
export function plainWords(a: Record<ActionName, boolean>): string {
  if (!a.View) return "Cannot open this tab — it is absent from their module.";
  const can: string[] = ["see it"];
  if (a.Create) can.push("add to it");
  if (a.Edit) can.push("change what is there");
  if (a.Approve) can.push("approve what is routed to them");
  if (a.Export) can.push("export it");
  if (a.Delete) can.push("delete from it");
  const cannot = ACTIONS.filter((action) => !a[action]).map((action) => (action === "Create" ? "add" : action === "Edit" ? "change" : action === "Approve" ? "approve" : action === "Export" ? "export" : "delete"));
  return `Can ${listOf(can)}.${cannot.length ? ` Cannot ${listOf(cannot)}.` : ""}`;
}

/* ───────────────────────── the staff record ───────────────────────── */

const SECTIONS: Array<{ slug: RecordSection; label: string; path: string }> = [
  { slug: "personal", label: "Overview", path: "" },
  { slug: "assignments", label: "Assignments", path: "/assignments" },
  { slug: "payments", label: "Payments", path: "/payments" },
  { slug: "access", label: "Access & Activity", path: "/access" },
];

export const recordTabs = (id: string) => SECTIONS.map((section) => ({ href: `/staff-access/directory/${id}${section.path}`, label: section.label }));

export type StaffRecordPage = { content: TabContent; tabs: Array<{ href: string; label: string }>; name: string };

/** Every role somebody is on beside their own, each with the way to take it off. */
export function addedRolesPanel(person: PersonAccess, canTakeOff: boolean): Panel {
  const roles = person.addedRoles ?? [];
  return {
    type: "list",
    title: "Roles added on top",
    sub: "Held beside their own role until taken off.",
    tag: String(roles.length),
    items: roles.map((role) => ({
      label: role.name,
      sub: `Added ${dayLong(role.since)}${role.by ? ` by ${role.by}` : ""} · ${plural(role.actions, "action")}, ${role.beyond} beyond their own role · fee amounts: ${role.sight.toLowerCase()}`,
      tone: "attention" as PanelTone,
      ...(canTakeOff && person.canEdit ? { drawer: removeAddedRoleDrawer(person, role), viewLabel: "Take off" } : {}),
    })),
  };
}

/**
 * What the People list's side panel says about one person, as the top of their record: what needs deciding about them, the role they
 * are on and what it opens, what they have done this term. Read from the same places the tabs read, so it cannot disagree with them.
 */
export function overviewRows(
  record: StaffRecord,
  o: {
    person: PersonAccess | null;
    overview: AccessOverview | null;
    activity: ActivityRow | null;
    invite: DrawerSpec;
    suspend: DrawerSpec;
    isYou: boolean;
  },
) {
  const { person, overview, activity } = o;
  const first = record.name.split(" ")[0];
  const rows: Array<{ cols: string; panels: Panel[] }> = [];
  const areas = person?.modules.length ?? 0;

  type Note = { tone: PanelTone; title: string; body: string; acts: PanelAction[] };
  let note: Note | null = null;
  if (record.account === "Never activated") {
    note = { tone: "negative", title: "Invitation not accepted", body: `Sent ${plural(record.accountDays, "day")} ago. ${first} has not signed in yet, so anything routed to their role waits unread.`, acts: [{ label: "Resend invite", drawer: o.invite }] };
  } else if (record.account === "Dormant") {
    note = { tone: "attention", title: `No sign-in for ${plural(record.accountDays, "day")}`, body: `${first} still holds ${plural(record.assignments.filter((item) => item.source !== "duty").length, "teaching or form assignment")}. Suspend the account, or leave it as it is.`, acts: [{ label: "Suspend account", drawer: o.suspend }] };
  } else if (person && person.above > 0 && overview) {
    note = {
      tone: "attention",
      title: "Extra access to review",
      body: `${first} holds ${plural(person.above, "action")} beyond the ${person.role} role${person.aboveKeys.length ? ` — ${person.aboveKeys.slice(0, 2).map((key) => key.replace(/\./g, " · ")).join("; ")}` : ""}. ${aboveFrom(person)}.`,
      acts: [
        { label: "Keep for this term", drawer: recertifyDrawer(overview, { userIds: [person.userId], title: `Keep ${person.name}’s access for this term` }) },
        { label: "Remove it", drawer: applyTemplateDrawer(overview, { userIds: [person.userId], names: person.name, role: person.role }) },
      ],
    };
  }
  if (note) rows.push({ cols: "1fr", panels: [{ type: "note", tone: note.tone, title: note.title, body: note.body, acts: note.acts }] });
  if (record.safeguarding && missingCheck(record.safeguarding) && record.account !== "Suspended") {
    rows.push({ cols: "1fr", panels: [{ type: "note", tone: "negative", title: "No safeguarding check on file", body: `${first} works with children. Record the check with “Edit this record” once it has been seen.` }] });
  }
  const waiting = overview?.people.find((item) => item.userId === record.userId)?.scheduled;
  if (waiting && person) {
    rows.push({
      cols: "1fr",
      panels: [{ type: "note", tone: "progress", title: `Becomes ${waiting.to} on ${dayLong(waiting.due)}`, body: `${first}’s role changes by itself on that day. Until then nothing changes.`, acts: [{ label: "Cancel the change", drawer: cancelScheduledRoleDrawer({ userId: record.userId, name: record.name }, waiting) }] }],
    });
  }

  if (person && overview) {
    const open = person.modules.filter((module) => module.level > 0);
    const hidden = areas - open.length;
    rows.push({
      cols: "1fr 1fr",
      panels: [
        {
          type: "facts",
          title: "Role",
          per: 1,
          facts: [
            ["Role", person.role, `Opens ${open.length} of ${areas} areas`],
            ["Sees", scopeShown(person.scope)],
            ["Fees", person.fees],
            ["Approves", person.approve],
            ...(person.sensitive.length ? ([["Protected records", person.sensitive.join(", ")]] as PanelFact[]) : []),
          ],
          acts: o.isYou ? [] : [{ label: "Change role", drawer: changeRoleDrawer(person, overview) }, { label: "Access map", href: personHref(person.userId) }],
        },
        {
          type: "list",
          title: `Opens ${open.length} of ${areas} areas`,
          tag: hidden ? `${plural(hidden, "area")} hidden from their menu` : undefined,
          items: open.map((module) => ({
            label: module.name,
            sub: `${module.tabs.filter((tab) => tab.a.View).length} of ${module.tabs.length} tabs`,
            href: `${personHref(person.userId)}/${module.slug}`,
            viewLabel: "Tabs",
          })),
          empty: "Nothing opens for them yet.",
        },
      ],
    });
  }

  // Below the role, which is what these are added to.
  if (person?.addedRoles?.length) rows.push({ cols: "1fr", panels: [addedRolesPanel(person, !o.isYou)] });

  const term: PanelFact[] = [];
  if (activity?.registers) term.push(["Registers", `${activity.registers.marked} of ${activity.registers.of} marked`, undefined, activity.registers.marked < activity.registers.of ? "attention" : ""]);
  if (activity?.sheets) term.push(["Score sheets", `${activity.sheets.submitted} in${activity.sheets.returned ? ` · ${activity.sheets.returned} returned` : ""}`, undefined, activity.sheets.returned ? "attention" : ""]);
  if (activity?.remarks) term.push(["Remarks", `${activity.remarks.written} of ${activity.remarks.of}`, undefined, activity.remarks.written < activity.remarks.of ? "attention" : ""]);
  if (activity?.approvals) term.push(["Approvals", `${activity.approvals.decided} decided · ${activity.approvals.open} open`]);
  if (activity?.messages) term.push(["Messages", `${plural(activity.messages, "message")} sent`]);
  if (record.periods) term.push(["Teaching", `${plural(record.periods, "period")} a week`]);
  if (term.length) rows.push({ cols: "1fr", panels: [{ type: "facts", title: "This term", per: 1, facts: term }] });
  return rows;
}

/* ───────────────────────── the People list's side panel ───────────────────────── */

export type PersonPanelProps = {
  staffId: string;
  name: string;
  sub: string;
  status: { label: string; tone: PanelTone; since: string };
  note: { tone: PanelTone; title: string; body: string; acts: Array<{ label: string; drawer: DrawerSpec; primary?: boolean }> } | null;
  role: { name: string; summary: string; change: DrawerSpec | null; added: Array<{ name: string; sub: string; remove: DrawerSpec | null }>; scheduled: string | null };
  details: Array<{ label: string; value: string; act?: { label: string; drawer: DrawerSpec } }>;
  access: { rows: Array<[string, string]>; opens: number; of: number; areas: Array<{ name: string; tabs: string; href: string }>; hidden: number; fineTune: string | null };
  protectedHeld: string[];
  term: Array<{ label: string; value: string; tone?: PanelTone }>;
  footer: { record: string; suspend: DrawerSpec | null; suspendLabel: string; offboard: string };
};

/**
 * One person as the People list's side panel draws it: what needs deciding about them, their role and what it opens, the details a
 * head would want at a glance, and what they have done this term. Read from the places the record's own tabs read.
 */
export async function personPanel(staffId: string): Promise<PersonPanelProps | null> {
  const record = await loadRecord(staffId).catch(orNone);
  if (!record) return null;
  const [directory, person, overview, activity] = await Promise.all([
    loadDirectory(),
    loadPerson(record.userId).catch(() => null),
    loadOverview().catch(() => null),
    loadActivity().then((all) => all.rows.find((item) => item.userId === record.userId) ?? null).catch(() => null),
  ]);
  const isYou = directory.rows.some((row) => row.userId === record.userId && row.isYou);
  const first = record.name.split(" ")[0];
  const suspended = record.account === "Suspended";
  const invite = inviteDrawer([{ userId: record.userId, name: record.name, role: record.role, accountDays: record.accountDays, phone: record.phone, email: record.email }]);

  let note: PersonPanelProps["note"] = null;
  if (record.account === "Never activated") {
    note = { tone: "negative", title: "Invitation not accepted", body: `Sent ${plural(record.accountDays, "day")} ago. ${first} has not signed in yet, so anything routed to their role waits unread.`, acts: [{ label: "Resend the invite", drawer: invite, primary: true }] };
  } else if (record.account === "Dormant") {
    note = { tone: "attention", title: `No sign-in for ${plural(record.accountDays, "day")}`, body: `${first} has not opened the product in that time. Anything routed to them waits.`, acts: [{ label: "Resend the link", drawer: invite, primary: true }] };
  } else if (person && person.above > 0 && overview) {
    note = {
      tone: "attention",
      title: "Extra access with no end date",
      body: `${first} holds ${plural(person.above, "action")} beyond the ${person.role} role.`,
      acts: [
        { label: "Keep for this term", primary: true, drawer: recertifyDrawer(overview, { userIds: [person.userId], title: `Keep ${person.name}’s access for this term` }) },
        { label: "Remove it", drawer: applyTemplateDrawer(overview, { userIds: [person.userId], names: person.name, role: person.role }) },
      ],
    };
  }

  const open = person?.modules.filter((module) => module.level > 0) ?? [];
  const areas = person?.modules.length ?? 0;
  const scheduled = overview?.people.find((item) => item.userId === record.userId)?.scheduled ?? null;

  const term: PersonPanelProps["term"] = [];
  if (activity?.registers) term.push({ label: "Registers", value: `${activity.registers.marked} of ${activity.registers.of} marked`, tone: activity.registers.marked < activity.registers.of ? "attention" : undefined });
  if (activity?.sheets) term.push({ label: "Score sheets", value: `${activity.sheets.submitted} in${activity.sheets.returned ? ` · ${activity.sheets.returned} returned` : ""}`, tone: activity.sheets.returned ? "attention" : undefined });
  if (activity?.remarks) term.push({ label: "Remarks", value: `${activity.remarks.written} of ${activity.remarks.of}`, tone: activity.remarks.written < activity.remarks.of ? "attention" : undefined });
  if (activity?.approvals) term.push({ label: "Approvals", value: `${activity.approvals.decided} decided · ${activity.approvals.open} open` });
  if (record.periods) term.push({ label: "Teaching", value: `${plural(record.periods, "period")} a week` });

  return {
    staffId: record.id,
    name: record.name,
    sub: `${record.department} · ${record.userCode ? `User ID ${record.userCode}` : `Staff number ${record.staffNo}`}`,
    status: { label: record.account === "Never activated" ? "Invite not accepted" : record.account, tone: ACCOUNT_TONE[record.account] ?? "neutral", since: record.account === "Never activated" ? `${plural(record.accountDays, "day")}` : lastSeen({ account: record.account, accountDays: record.accountDays, lastLoginAt: record.lastLoginAt }) },
    note,
    role: {
      name: record.role,
      summary: person ? `${open.length} of ${areas} areas · approves ${person.approve.toLowerCase()}` : record.designation ?? record.role,
      change: person && overview && !isYou ? changeRoleDrawer(person, overview) : null,
      added: (person?.addedRoles ?? []).map((role) => ({ name: role.name, sub: `Added ${dayLong(role.since)}${role.by ? ` by ${role.by}` : ""} · ${plural(role.beyond, "action")} beyond their role`, remove: !isYou && person?.canEdit ? removeAddedRoleDrawer(person, role) : null })),
      scheduled: scheduled ? `Becomes ${scheduled.to} on ${dayLong(scheduled.due)}` : null,
    },
    details: [
      { label: "User ID", value: record.userCode ?? "Issued when they first sign in" },
      // The school's owner has no staff record, so no staff number: said plainly rather than left blank or invented.
      { label: "Staff number", value: record.staffNo ?? NO_STAFF_RECORD },
      { label: "Email", value: record.email },
      { label: "Phone", value: record.phone ?? "Not recorded" },
      { label: "Employment", value: record.since ? `${record.employment} · since ${dayLong(record.since)}` : record.employment },
      { label: "Sign-in", value: record.mfa ? "Password and phone code" : "Password", ...(record.account === "Never activated" || record.account === "Dormant" ? { act: { label: "Reset", drawer: invite } } : {}) },
    ],
    access: {
      rows: person ? [["Sees", scopeShown(person.scope)], ["Fees", person.fees], ["Approves", person.approve]] : [["Sees", record.access.scope], ["Fees", record.access.fees], ["Approves", record.access.approve]],
      opens: open.length,
      of: areas,
      areas: open.map((module) => ({ name: module.name, tabs: `${module.tabs.filter((tab) => tab.a.View).length} of ${module.tabs.length} tabs`, href: `${personHref(person!.userId)}/${module.slug}` })),
      hidden: areas - open.length,
      fineTune: person ? personHref(person.userId) : null,
    },
    protectedHeld: person?.sensitive ?? record.sensitiveHeld,
    term,
    footer: {
      record: `/staff-access/directory/${record.id}`,
      suspend: suspendDrawer({ staffId: record.id, name: record.name, suspended }, directory.rows.filter((row) => row.userId !== record.userId).map((row) => ({ id: row.userId, label: `${row.name} · ${row.role}` }))),
      suspendLabel: suspended ? "Restore" : "Suspend",
      offboard: `/staff-access/directory/${record.id}/offboarding`,
    },
  };
}

export async function staffRecordPage(id: string, section: RecordSection): Promise<StaffRecordPage | null> {
  const record = await loadRecord(id).catch(orNone);
  if (!record) return null;
  const [directory, context] = await Promise.all([loadDirectory(), loadDirectoryContext()]);
  const people = (directory.supervisors ?? directory.rows.map((row) => ({ id: row.userId, name: row.name }))).filter((person) => person.id !== record.userId).map((person) => ({ id: person.id, name: person.name }));
  // Whoever they report to now stays in the list, suspended or not, so saving something else does not quietly change it.
  if (record.reportsTo && !people.some((person) => person.id === record.reportsTo!.id)) people.push(record.reportsTo);
  const first = record.name.split(" ")[0];

  const edit = editRecordDrawer(record, { departments: directory.departmentOptions, people });
  const suspended = record.account === "Suspended";
  const suspend = suspendDrawer(
    { staffId: record.id, name: record.name, suspended },
    directory.rows.filter((row) => row.userId !== record.userId).map((row) => ({ id: row.userId, label: `${row.name} · ${row.role}` })),
  );
  const invite = inviteDrawer([{ userId: record.userId, name: record.name, role: record.role, accountDays: record.accountDays, phone: record.phone, email: record.email }]);
  // The overview a person's record opens on: read from the access and activity endpoints, and left out where the reader may not see them.
  const [person, accessOverview, activityRow] =
    section === "personal"
      ? await Promise.all([
          loadPerson(record.userId).catch(() => null),
          loadOverview().catch(() => null),
          loadActivity().then((activity) => activity.rows.find((item) => item.userId === record.userId) ?? null).catch(() => null),
        ])
      : [null, null, null];

  const launchers = [
    ...(record.account === "Never activated" ? [{ label: "Resend the link", drawer: invite }] : []),
    { label: suspended ? "Restore the account" : "Suspend the account", drawer: suspend },
    { label: "Offboard", href: `/staff-access/directory/${record.id}/offboarding` },
  ];

  const head = {
    title: record.name,
    desc: `${record.role} · ${record.department} · ${record.userCode ? `User ID ${record.userCode}` : `Staff number ${record.staffNo}`}`,
    primary: { label: "Edit this record", drawer: edit },
    launchers,
  };

  if (section === "personal") {
    const personal = record.personal;
    const dob = personal.dateOfBirth ? dayLong(personal.dateOfBirth) : "Not recorded";
    const employment: PanelFact[] = [
      ["User ID", record.userCode ?? "Issued when they first sign in", "What they sign in with. It belongs to the person, not to the school, and it does not change if they move."],
      ["Staff number", record.staffNo ?? NO_STAFF_RECORD, "This school's own number for them. Not used to sign in, and the school may set it however it likes."],
      ["Designation", record.designation ?? NO_STAFF_RECORD],
      ["Role template", record.role, "Decides what they can open"],
      ["Department", record.department],
      ["Employment", record.employment],
      ["Joined", dayLong(record.since)],
      ["Reports to", record.reportsTo?.name ?? "Nobody named", "Where approvals and escalations about them go"],
      ["Campus", record.campus],
      ["Safeguarding check", record.safeguarding?.onFile ? "On file" : record.safeguarding && missingCheck(record.safeguarding) ? "Missing" : "Not on file", record.safeguarding && missingCheck(record.safeguarding) ? "They work with children. Record it with Edit once it is seen." : undefined, record.safeguarding && missingCheck(record.safeguarding) ? "negative" : ""],
      ["Likely cover", record.cover?.name ?? "Nobody in the department", "Someone in the same department; not a formal cover"],
    ];
    const about: PanelFact[] = [
      ["Gender", personal.gender ? personal.gender.charAt(0) + personal.gender.slice(1).toLowerCase() : "Not recorded"],
      ["Date of birth", dob],
      ["Nationality", personal.nationality ?? "Not recorded"],
      ["State of origin", personal.stateOfOrigin ?? "Not recorded"],
      ["Phone", record.phone ?? "Not recorded", record.phoneProblem ? `${record.phoneProblem} Correct it with Edit — it is their sign-in.` : "Their sign-in", record.phoneProblem ? "attention" : ""],
      ["Email", record.email, record.emailProblem ?? undefined, record.emailProblem ? "attention" : ""],
      ["Home address", personal.address ?? "Not recorded"],
      ["Qualification", personal.qualification ?? "Not recorded"],
      ["Years of experience", personal.years === null ? "Not recorded" : String(personal.years)],
    ];
    const holding = record.assignments.filter((item) => item.source !== "duty").length;
    /*
     * Credentials this person has filed, and the office's answer.
     *
     * Filing one said it would show "as waiting for the office until it has been checked" and then reached
     * nobody: no notice, nothing in Approvals, and no tab of this page that showed it, so it could not be
     * opened, accepted or returned by anybody (ST-065). It is read here, where the rest of the person is.
     */
    // Read defensively: a record from an older API, or any caller that builds one by hand, must not take the
    // whole page down over a list that is not there — that is exactly how ST-038 happened.
    const filed = record.credentials ?? [];
    const waiting = filed.filter((item) => item.state === "Waiting");
    const credentials: PanelFact[] = filed.length
      ? filed.map((item): PanelFact => [
          item.title,
          `${item.type}${item.issuedBy ? ` · ${item.issuedBy}` : ""} · filed ${dayLabel(item.filed)}${item.expiresOn ? ` · expires ${dayLabel(item.expiresOn)}` : ""}${item.hasFile ? "" : " · nothing attached"}`,
          item.state === "Waiting" ? "Waiting for you" : item.state,
          item.state === "Waiting" ? "attention" : item.state === "Returned" ? "negative" : "positive",
        ])
      : [["Nothing filed", `${first} has filed no qualification or credential here.`, "", ""]];
    const credentialActs: PanelAction[] = waiting.length
      ? [
          { label: `Accept ${waiting[0].title}`, drawer: credentialDrawer(record.id, waiting[0], "Accept") },
          { label: "Return it", drawer: credentialDrawer(record.id, waiting[0], "Return") },
        ]
      : [];
    return {
      tabs: recordTabs(id),
      name: record.name,
      content: {
        ...head,
        rows: [
          ...overviewRows(record, { person, overview: accessOverview, activity: activityRow, invite, suspend, isYou: directory.rows.some((row) => row.userId === record.userId && row.isYou) }),
          {
            cols: "1fr 1fr",
            panels: [
              { type: "facts", title: "Employment", sub: "The post, and who they answer to.", per: 1, facts: employment, acts: [{ label: "Edit", drawer: edit }] },
              { type: "facts", title: "Personal", sub: "Contact and background.", per: 1, facts: about, acts: [{ label: "Edit", drawer: edit }] },
            ],
          },
          {
            cols: "1fr 1fr",
            panels: [
              {
                type: "facts",
                title: "Sensitive fields",
                sub: "Next of kin, salary band, health details and emergency contacts stay closed until opened — and opening them is logged.",
                per: 1,
                tag: record.sensitiveHeld.length ? `${plural(record.sensitiveHeld.length, "group")} held` : undefined,
                facts: [
                  ["Next of kin", "Held back"],
                  ["Salary band", "Held back"],
                  ["Health and emergency contacts", "Held back"],
                  ...(record.sensitiveHeld.length ? ([["They themselves hold", record.sensitiveHeld.join(", ")]] as PanelFact[]) : []),
                ],
                acts: [{ label: "Open sensitive fields", drawer: revealDrawer({ id: record.id, name: record.name }) }],
              },
              {
                type: "facts",
                title: "Credentials",
                sub: "What they have filed for the office to check, and the answer they were given.",
                per: 1,
                tag: waiting.length ? `${plural(waiting.length, "waiting")}` : undefined,
                tagTone: waiting.length ? "attention" : undefined,
                facts: credentials,
                acts: credentialActs,
              },
            ],
          },
          {
            cols: "1fr",
            panels: [
              {
                type: "note",
                tone: holding ? "attention" : "neutral",
                title: holding ? `Before ${first} can leave` : `${first} holds nothing that blocks an exit`,
                body: holding
                  ? `${first} holds ${plural(holding, "teaching or form assignment")}. Each must be given to somebody else before the exit can complete — the offboarding flow asks for that, one by one.`
                  : `No subject-arm and no form class sits with ${first}, so the exit has nothing to reassign.`,
                acts: [{ label: "Offboard", href: `/staff-access/directory/${record.id}/offboarding` }],
              },
            ],
          },
        ],
      },
    };
  }

  if (section === "assignments") {
    const assign = assignmentDrawer(record, { subjects: context.subjects.map((item) => ({ id: item.id, name: item.label })), arms: context.arms.map((item) => ({ id: item.id, name: item.label })) });
    const subjects = record.assignments.filter((item) => item.kind === "Subject").length;
    const forms = record.assignments.filter((item) => item.kind === "Form class").length;
    const duties = record.assignments.filter((item) => item.source === "duty").length;
    const over = record.periods > record.ceiling;
    const cards: KpiCard[] = [
      { label: "Periods a week", value: String(record.periods), unit: `of ${record.ceiling}`, tone: over ? "negative" : "positive", },
      { label: "Subject-arms", value: String(subjects), },
      { label: "Form class", value: String(forms), },
      { label: "Duties and functions", value: String(duties), },
    ];
    const rows: TableRow[] = record.assignments.map((item) => {
      const drawer = assignmentDrawer(record, { subjects: [], arms: [] }, item);
      return {
        id: item.id,
        cells: [
          text(item.what, { strong: true }),
          pill(item.kind, "neutral"),
          text(item.where),
          text(item.load),
          text(item.since ? dayLabel(item.since) : "Not recorded"),
          pill(item.state, item.state === "Active" ? "positive" : "neutral"),
        ],
        drawer,
        keywords: item.kind,
      };
    });
    return {
      tabs: recordTabs(id),
      name: record.name,
      content: {
        ...head,
        primary: { label: "Assign something", drawer: assign },
        rows: [
          { cols: "1fr", panels: [{ type: "kpi", title: "What they hold", sub: record.role, per: 4, cards }] },
          ...(over
            ? [
                {
                  cols: "1fr",
                  panels: [
                    {
                      type: "note" as const,
                      tone: "attention" as PanelTone,
                      title: `${first} is over the school’s ceiling`,
                      body: `${record.periods} periods a week against a ceiling of ${record.ceiling}. The timetable builder will warn on every week it is built with this load.`,
                      acts: [{ label: "See the load", href: "/class-timetable/teaching" }],
                    },
                  ],
                },
              ]
            : []),
          {
            cols: "1.6fr 1fr",
            panels: [
              {
                type: "table",
                title: "Assignments",
                sub: "Everything this person holds, and where it applies.",
                meta: plural(record.assignments.length, "assignment"),
                noun: "assignment",
                nounPlural: "assignments",
                acts: [{ label: "Assign something", primary: true, drawer: assign }],
                filters: [{ label: "Kind", value: "All kinds", options: ["All kinds", "Subject", "Form class", "Duty", "Approval", "Function"] }],
                head: ["What they hold", "Kind", "Applies to", "Load", "Since", "State"],
                rows,
                empty: "Nothing is assigned yet.",
                emptyTitle: "Nothing assigned",
                emptyBody: `${first} holds no subject, form class or duty yet. Assign one and it routes to them from today.`,
              },
              {
                type: "facts",
                title: "The post",
                sub: "What the role asks, and who is behind them.",
                per: 1,
                facts: [
                  ["Role", record.role],
                  ["Designation", record.designation ?? NO_STAFF_RECORD],
                  ["Department", record.department],
                  ["Reports to", record.reportsTo?.name ?? "Nobody named"],
                  ["Ceiling", `${record.ceiling} periods a week`, "Set by the school in Class & Timetable"],
                ],
                acts: [{ label: "Offboard", href: `/staff-access/directory/${record.id}/offboarding` }],
              },
            ],
          },
        ],
      },
    };
  }

  if (section === "payments") {
    const [pay, overview] = await Promise.all([loadPayPerson(record.id), loadPayroll()]);
    return { tabs: recordTabs(id), name: record.name, content: paymentsSection(pay, record, head, overview) };
  }

  // Access & Activity
  const access = await loadPerson(record.userId);
  const overview = await loadOverview().catch(() => null);
  const open = access.modules.filter((module) => module.level > 0);
  const absent = access.modules.filter((module) => module.level === 0);
  const tabsOn = open.reduce((sum, module) => sum + module.tabs.filter((tab) => tab.a.View).length, 0);
  const cards: KpiCard[] = [
    { label: "Modules", value: String(open.length), unit: `of ${schoolModules.length}`, },
    { label: "Tabs", value: String(tabsOn), },
    { label: "Data scope", value: scopeShown(access.scope), },
    { label: "Fee amounts", value: access.fees, },
    { label: "Can approve", value: access.approve === "Nothing" ? "Nothing" : "Yes", },
    { label: "Sensitive groups", value: String(access.sensitive.length), tone: access.sensitive.length ? "sensitive" : "neutral", },
  ];
  const cannot: ListItem[] = absent.slice(0, 8).map((module) => ({ label: module.name, sub: "Absent from their navigation — not greyed out", pill: "Cannot open", tone: "neutral" as PanelTone }));
  const signIn: PanelFact[] = [
    ["Account", record.account, record.account === "Never activated" ? `The account is ${record.accountDays} days old, with no sign-in` : undefined],
    ["Last sign-in", record.lastLoginAt ? `${dayLong(record.lastLoginAt)} · ${lastSeen(record)}` : "Never"],
    ["Two-step sign-in", record.mfa ? "Required and on" : "Not on", record.mfa ? undefined : "Password only"],
    ["Open sessions", String(record.sessions.length)],
    ["Above their template", access.above ? `${access.above} ${access.above === 1 ? "action" : "actions"}` : "No", access.above ? aboveFrom(access) : "Exactly what the template gives"],
  ];
  const sessions: ListItem[] = record.sessions.map((item) => ({
    label: item.device,
    sub: `${item.ip ?? "Address not recorded"} · started ${dayLabel(item.startedAt)} · active ${dayLabel(item.lastActivityAt)}`,
    pill: "Open",
    tone: "positive",
  }));
  const attempts: ListItem[] = record.signIns.map((item) => ({
    label: item.ok ? "Signed in" : `Refused${item.reason ? ` · ${item.reason}` : ""}`,
    sub: `${dayLong(item.at)} · ${item.device ?? "Device not recorded"}${item.ip ? ` · ${item.ip}` : ""}`,
    pill: item.ok ? "Success" : "Failed",
    tone: item.ok ? "positive" : "attention",
  }));
  void overview;
  return {
    tabs: recordTabs(id),
    name: record.name,
    content: {
      ...head,
      primary: { label: "Open the access map", href: personHref(record.userId) },
      rows: [
        { cols: "1fr", panels: [{ type: "kpi", title: "What they can reach", sub: `${access.role} · read from the permission engine`, per: 6, cards }] },
        ...(access.addedRoles?.length ? [{ cols: "1fr", panels: [addedRolesPanel(access, true)] }] : []),
        {
          cols: "1.5fr 1fr",
          panels: [
            moduleGridTable(access),
            {
              type: "list",
              title: "What they cannot do",
              sub: "Whole modules that are absent for them.",
              tag: String(absent.length),
              items: cannot,
              foot: absent.length > 8 ? `And ${absent.length - 8} more` : absent.length ? undefined : "Every module is open to them.",
            },
          ],
        },
        {
          cols: "1fr 1fr",
          panels: [
            { type: "facts", title: "Sign-in and device", sub: "Read from their account, not typed.", per: 1, facts: signIn },
            {
              type: "list",
              title: "Sessions open now",
              sub: "Where they are signed in at this moment.",
              tag: String(sessions.length),
              items: sessions,
              foot: sessions.length ? undefined : "They have no open session.",
            },
          ],
        },
        {
          cols: "1fr 1fr",
          panels: [
            { type: "list", title: "Recent sign-ins", sub: "Their last attempts, successful or not.", items: attempts, foot: attempts.length ? undefined : "No sign-in has been attempted." },
            {
              type: "list",
              title: "How this access was arrived at",
              sub: "The changes made to it, newest first.",
              items: access.changes.map((change) => ({ label: change.label, sub: change.detail })),
              foot: access.changes.length ? undefined : `Nothing has been changed: ${first} holds exactly what the ${access.role} template gives.`,
            },
          ],
        },
      ],
    },
  };
}

/* ───────────────────────── a person's access map ───────────────────────── */

/** Where what is above the template came from, said as it is. */
function aboveFrom(person: PersonAccess): string {
  const roles = person.addedRoles?.filter((role) => role.beyond > 0).map((role) => role.name) ?? [];
  const single = person.individual ?? person.above;
  return [roles.length ? `From the added ${roles.length === 1 ? "role" : "roles"} ${roles.join(", ")}` : "", single ? `${single} granted to them individually` : ""].filter(Boolean).join(" · ") || "Granted to them individually";
}

export function moduleGridTable(person: PersonAccess, o: { limit?: number; editable?: boolean } = {}) {
  const person_ = person;
  const rows: TableRow[] = person_.modules.slice(0, o.limit ?? person_.modules.length).map((module) => {
    const href = `${personHref(person_.userId)}/${module.slug}`;
    return {
      id: module.slug,
      cells: [
        { kind: "name", name: module.name, sub: module.level ? `${module.tabs.filter((tab) => tab.a.View).length} of ${module.tabs.length} tabs` : "Absent from their navigation", avatar: false },
        ...ACTIONS.map((action) => cellFor(module.all, module.any, action)),
        text(module.level ? person_.scope : "—"),
        { kind: "action", label: module.level ? "Open" : "Grant", href },
      ],
      href,
      keywords: module.level ? "open" : "absent",
    };
  });
  return {
    type: "table" as const,
    title: "Modules and what they may do in each",
    sub: "A tick is every tab of the module; “Some” is some of them. Open a module for the tabs.",
    meta: `${person_.modules.filter((module) => module.level > 0).length} of ${schoolModules.length} open`,
    noun: "module",
    nounPlural: "modules",
    filters: [{ label: "Reach", value: "All modules", options: ["All modules", "Open", "Absent"], match: { Open: "open", Absent: "absent" } }],
    head: ["Module", ...ACTIONS, "Data scope", ""],
    rows,
    empty: "No module matches.",
  };
}

export type PersonPage = { content: PageContent; person: PersonAccess };

export async function personPage(userId: string): Promise<PersonPage | null> {
  const person = await loadPerson(userId).catch(orNone);
  if (!person) return null;
  const overview = await loadOverview();
  const first = person.name.split(" ")[0];
  const open = person.modules.filter((module) => module.level > 0);
  const tabsOn = open.reduce((sum, module) => sum + module.tabs.filter((tab) => tab.a.View).length, 0);
  const mapDrawer = permMapDrawer({ kind: "person", person });
  const cards: KpiCard[] = [
    { label: "Modules", value: String(open.length), unit: `of ${schoolModules.length}`, },
    { label: "Tabs", value: String(tabsOn), },
    { label: "Data scope", value: scopeShown(person.scope), link: "Change", drawer: scopeDrawer(person) },
    { label: "Fee amounts", value: person.fees, },
    { label: "Can approve", value: person.approve === "Nothing" ? "Nothing" : "Yes", },
    { label: "Sensitive groups", value: String(person.sensitive.length), tone: person.sensitive.length ? "sensitive" : "neutral", },
  ];
  const notices = [
    ...(person.account !== "Active"
      ? [
          {
            cols: "1fr",
            panels: [
              {
                type: "note" as const,
                tone: (person.account === "Never activated" ? "negative" : "attention") as PanelTone,
                title: person.account === "Never activated" ? `${first} has never signed in` : person.account === "Dormant" ? `${first} has not signed in for ${person.accountDays} days` : `${first}’s account is suspended`,
                body:
                  person.account === "Never activated"
                    ? "They hold all of this access and have not used it. Anything routed to their role waits unread."
                    : person.account === "Dormant"
                      ? "Dormant accounts hold access nobody is watching. Confirm they still need it, or take it away."
                      : "They cannot sign in; what they held is intact until the account is restored or they are offboarded.",
                acts:
                  person.account === "Never activated"
                    ? [{ label: "Resend the link", drawer: inviteDrawer([{ userId: person.userId, name: person.name, role: person.role, accountDays: person.accountDays, phone: person.phone, email: person.email }]) }]
                    : undefined,
              },
            ],
          },
        ]
      : []),
    ...(person.above
      ? [
          {
            cols: "1fr",
            panels: [
              {
                type: "note" as const,
                tone: "attention" as PanelTone,
                title: `${first} holds ${person.above} ${person.above === 1 ? "action" : "actions"} above the ${person.role} template`,
                body: `${person.aboveKeys.slice(0, 3).map((key) => key.replace(/\./g, " · ")).join("; ")}${person.aboveKeys.length > 3 ? `; and ${person.aboveKeys.length - 3} more` : ""}. ${aboveFrom(person)}. A role change keeps it unless you choose to remove it.`,
                acts: [{ label: "Apply the template", drawer: applyTemplateDrawer(overview, { userIds: [person.userId], names: person.name, role: person.role }) }],
              },
            ],
          },
        ]
      : []),
  ];
  return {
    person,
    content: {
      title: person.name,
      desc: `${person.role} · ${person.department}${person.hasTemplate ? "" : " · custom role"}`,
      crumb: { label: "Back to Roles", href: "/staff-access/permissions" },
      primary: { label: "Edit this access map", drawer: mapDrawer },
      launchers: [
        { label: "Change their role", drawer: changeRoleDrawer(person, overview) },
        { label: "Simulate", drawer: simulateDrawer({ name: person.name, role: person.role, modules: person.modules, scope: person.scope, approve: person.approve, fees: person.fees, sensitive: person.sensitive }) },
      ],
      rows: [
        { cols: "1fr", panels: [{ type: "kpi", title: "Access in force", sub: `${person.role} · ${againstTemplate({ above: person.above, below: person.below }).toLowerCase()}`, per: 6, cards }] },
        ...notices,
        ...(person.addedRoles?.length ? [{ cols: "1fr", panels: [addedRolesPanel(person, true)] }] : []),
        { cols: "1fr", panels: [moduleGridTable(person)] },
        {
          cols: "1fr 1fr",
          panels: [
            {
              type: "facts",
              title: "The person behind the access",
              sub: "What the permissions are attached to.",
              per: 1,
              facts: [
                ["Name", person.name],
                ["Role template", person.role],
                ["Department", person.department],
                ["User ID", person.userCode ?? "Not issued yet", "What they sign in with"],
                ["Staff number", person.staffNo ?? "—", "This school's own number — not used to sign in"],
                ["Account", person.account, person.account === "Never activated" ? `Made ${person.accountDays} days ago` : undefined],
                ["Last sign-in", person.lastLoginAt ? dayLong(person.lastLoginAt) : "Never"],
                ["Two-step sign-in", person.mfa ? "On" : "Not on"],
                ["Access ends", person.accessEnds ? dayLong(person.accessEnds) : "When someone removes it"],
                ["Last recertified", person.recertified ? `${dayLong(person.recertified.at)} · ${person.recertified.by}` : "Not yet"],
              ],
              acts: [
                ...(person.staffId ? [{ label: "Open their record", href: `/staff-access/directory/${person.staffId}` }] : []),
                { label: "Change data scope", drawer: scopeDrawer(person) },
                { label: "Apply a role template", drawer: applyTemplateDrawer(overview, { userIds: [person.userId], names: person.name, role: person.role }) },
              ],
            },
            {
              type: "list",
              title: "Every change to this person’s access",
              sub: "Newest first, with who made it.",
              items: person.changes.map((change) => ({ label: change.label, sub: change.detail })),
              foot: person.changes.length ? undefined : "Nothing has been changed since the account was made.",
            },
          ],
        },
      ],
    },
  };
}

/* ───────────────────────── one module of a person's access ───────────────────────── */

export async function modulePage(userId: string, slug: string): Promise<{ content: PageContent; person: PersonAccess } | null> {
  const person = await loadPerson(userId).catch(orNone);
  const module = person?.modules.find((item) => item.slug === slug);
  if (!person || !module) return null;
  const overview = await loadOverview();
  const first = person.name.split(" ")[0];
  const tabsOn = module.tabs.filter((tab) => tab.a.View);
  const granted = module.tabs.reduce((sum, tab) => sum + tab.on, 0);
  const cards: KpiCard[] = [
    { label: "Reach", value: module.levelLabel || (module.level ? "Open" : "Absent"), },
    { label: "Tabs they can open", value: String(tabsOn.length), unit: `of ${module.tabs.length}` },
    { label: "Actions granted", value: String(granted), unit: `of ${module.tabs.length * ACTIONS.length}`, tone: module.baseTicks !== undefined && granted > module.baseTicks ? "attention" : undefined, },
    { label: "Can approve", value: module.any.Approve ? "Yes" : "No", },
    { label: "Can export", value: module.any.Export ? "Yes" : "No", },
  ];
  const tabRows: TableRow[] = module.tabs.map((tab: TabGrant) => ({
    id: tab.slug,
    cells: [text(tab.label, { strong: true }), ...ACTIONS.map<TableCellKind>((action) => ({ kind: "mark", ok: tab.a[action] })), text(plainWords(tab.a))],
  }));
  const withoutModule = person.modules.filter((item) => item.slug !== slug && item.level > 0).flatMap((item) => ACTIONS.filter((action) => item.any[action]).map((action) => `${item.slug}|${action}`));
  const remove: DrawerSpec = {
    mode: "commit",
    kicker: `Permissions · ${person.name}`,
    title: `Remove ${module.name} from ${person.name}`,
    sub: "The module disappears from their navigation.",
    facts: [["Person", person.name], ["Module", module.name], ["Effect", "Absent from their navigation", "Not greyed out — gone"]],
    commitLabel: "Remove the module",
    commitDone: `${module.name} removed`,
    commitDoneBody: "It is absent for them from their next screen. The history of what they did here stays on the record.",
    submit: { endpoint: `${API}/access/people/${person.userId}/grid`, method: "PUT", body: { scope: "module", ticks: withoutModule }, reasonKey: "reason", reasonRequired: true, reasonLabel: "Why it is being taken away" },
  };
  return {
    person,
    content: {
      title: `${module.name} · ${person.name}`,
      desc: module.description,
      crumb: { label: `Back to ${first}’s access`, href: personHref(person.userId) },
      primary: { label: "Edit the tabs and actions", drawer: permTabsDrawer({ kind: "person", person }, module) },
      launchers: [
        { label: "Copy these actions", drawer: copyModuleDrawer(person, module, overview) },
        ...(module.level ? [{ label: "Remove this module", drawer: remove }] : []),
      ],
      rows: [
        { cols: "1fr", panels: [{ type: "kpi", title: "In this module", sub: person.role, per: 5, cards }] },
        {
          cols: "1fr",
          panels: [
            {
              type: "table",
              title: "Tabs and what they may do in each",
              sub: "Six actions per tab, and the same thing said plainly.",
              noun: "tab",
              nounPlural: "tabs",
              head: ["Tab", ...ACTIONS, "In plain words"],
              rows: tabRows,
            },
          ],
        },
        {
          cols: "1fr 1fr",
          panels: [
            {
              type: "facts",
              title: "How this access behaves",
              tuck: "How this access behaves",
              per: 1,
              facts: [
                ["Whose records", person.scope, "Every tick operates over this"],
                ["A tab with no View", "Absent from the module", "Not locked — gone"],
                ["Approval", "Never their own submission", "Even where Approve is ticked"],
                ["Export", module.any.Export ? "Written to the audit log each time" : "Not granted"],
                ["Changing it", "Ends their session", "They sign in again with the new access"],
              ],
            },
            {
              type: "list",
              title: "In plain words",
              tuck: "What this means in plain words",
              tuckIcon: "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17M8.5 12h7M12 8.5v7",
              sub: "What the ticks come to, tab by tab.",
              items: module.tabs.map((tab) => ({ label: tab.label, sub: plainWords(tab.a), pill: tab.a.View ? `${tab.on} of 6` : "Absent", tone: (tab.a.View ? "neutral" : "negative") as PanelTone })),
            },
          ],
        },
      ],
    },
  };
}

/* ───────────────────────── a role template ───────────────────────── */

export async function rolePage(name: string): Promise<{ content: PageContent; grid: TemplateGrid } | null> {
  const grid = await loadTemplate(name).catch(orNone);
  if (!grid) return null;
  const overview = await loadOverview();
  const open = grid.modules.filter((module) => module.level > 0);
  const areas = grid.modules.length;
  const everything = grid.name === "Proprietor";
  const holders: ListItem[] = grid.people.map((person) => ({
    label: person.name,
    sub: `${person.department}${person.above ? ` · ${plural(person.above, "extra action")}` : ""}${person.below ? ` · ${person.below} below` : ""}`,
    pill: person.above ? "Above" : person.below ? "Below" : undefined,
    tone: (person.above ? "attention" : "positive") as PanelTone,
    href: personHref(person.userId),
    viewLabel: "Open",
  }));
  const onIt = new Set(grid.people.map((person) => person.userId));
  const movable = overview.people.filter((person) => !onIt.has(person.userId) && !person.isYou && person.role !== "Proprietor");
  const rows: TableRow[] = grid.modules.map((module) => {
    const drawer = permTabsDrawer({ kind: "template", grid }, module);
    return {
      id: module.slug,
      cells: [
        text(module.name, { strong: Boolean(module.level) }),
        text(module.level ? module.levelLabel : "Closed", { tone: module.level ? undefined : "neutral" }),
        text(module.level ? `${module.tabs.filter((tab) => tab.a.View).length} of ${module.tabs.length} tabs` : "—"),
        { kind: "action", label: "Tabs", drawer },
      ],
      drawer,
      keywords: module.level ? "open" : "closed",
    };
  });
  const rules: PanelFact[] = [
    ["Sees", grid.scope],
    ["Approves", grid.approve],
    ...(grid.custom ? ([["Fee amounts", grid.fees ?? "Not set"]] as PanelFact[]) : []),
  ];
  const edit = grid.custom && grid.id ? editRoleDrawer({ id: grid.id, name: grid.name, purpose: grid.purpose, scope: grid.scope, approve: grid.approve, fees: grid.fees }) : null;
  return {
    grid,
    content: {
      title: grid.name,
      desc: `${plural(grid.people.length, "person", "people")} · opens ${open.length} of ${areas} areas${everything ? " · always has every area" : ""}`,
      crumb: { label: "Back to Roles", href: "/staff-access/permissions" },
      primary: everything ? undefined : { label: "Edit the areas and tabs", drawer: permMapDrawer({ kind: "template", grid }) },
      launchers: [
        ...(edit ? [{ label: "Rename or edit", drawer: edit }] : []),
        { label: "Duplicate", drawer: customRoleDrawer(overview, grid.name) },
        ...(grid.custom && grid.id ? [{ label: "Delete", drawer: deleteRoleDrawer({ id: grid.id, name: grid.name, people: grid.people.length }) }] : []),
        ...(grid.people.length ? [{ label: `Reset the ${grid.people.length} to it`, drawer: applyTemplateDrawer(overview, { userIds: grid.people.map((person) => person.userId), names: `the ${grid.people.length} on ${grid.name}`, role: grid.name }) }] : []),
      ],
      rows: [
        {
          cols: "1fr 1fr",
          panels: [
            { type: "facts", title: "Rules", per: 1, facts: rules, acts: edit ? [{ label: "Edit", drawer: edit }] : [] },
            {
              type: "list",
              title: "People on it",
              tag: String(holders.length),
              items: holders,
              empty: "Nobody is on it yet.",
              acts: everything || !movable.length ? [] : [{ label: "Put people on it", drawer: addPeopleToRoleDrawer(grid.name, movable.map((person) => ({ userId: person.userId, name: person.name, role: person.role, department: person.department }))) }],
            },
          ],
        },
        {
          cols: "1fr",
          panels: [
            {
              type: "table",
              title: `Areas · ${open.length} of ${areas} open`,
              noun: "area",
              nounPlural: "areas",
              filters: [{ label: "Reach", value: "All areas", options: ["All areas", "Open", "Closed"], match: { Open: "open", Closed: "closed" } }],
              head: ["Area", "Reach", "Tabs", ""],
              rows,
              per: 25,
            },
          ],
        },
      ],
    },
  };
}

/* ───────────────────────── leaving ───────────────────────── */

export async function offboardChooser(): Promise<PageContent> {
  const directory = await loadDirectory();
  const rows: TableRow[] = directory.rows
    .filter((row) => !row.isYou)
    .map((row) => ({
      id: row.id,
      cells: [
        nameCell(row.name, row.phone ?? row.email),
        text(row.role),
        text(row.department),
        pill(row.account, ACCOUNT_TONE[row.account]),
        text(row.periods ? `${row.periods} periods` : "—"),
        { kind: "action", label: "Begin", href: `/staff-access/directory/${row.id}/offboarding` },
      ],
      href: `/staff-access/directory/${row.id}/offboarding`,
      keywords: `${row.email} ${row.staffNo ?? ""}`,
    }));
  return {
    title: "Offboard someone",
    desc: "Choose who is leaving. Everything they hold finds an owner before the account closes.",
    crumb: { label: "Back to People", href: "/staff-access/directory" },
    rows: [
      {
        cols: "1fr",
        panels: [
          {
            type: "table",
            title: "Who is leaving",
            sub: "You cannot offboard yourself, or anybody with equal or higher authority than yours.",
            noun: "person",
            nounPlural: "people",
            search: "Find a person",
            head: ["Name", "Role", "Department", "Account", "Teaching", ""],
            rows,
            per: 12,
          },
        ],
      },
    ],
  };
}

export async function offboardingPage(id: string): Promise<{ content: PageContent; plan: OffboardingPlan } | null> {
  const plan = await apiGet(`${API}/staff/${id}/offboarding`, observe<OffboardingPlan>(localContracts["src/lib/modules/live/m7-pages.ts#2a638795"])).catch(orNone);
  if (!plan) return null;
  const first = plan.name.split(" ")[0];
  const drawer = offboardDrawer(plan);
  const holding = plan.formClasses.length + plan.subjects.length;
  const cards: KpiCard[] = [
    { label: "Form classes", value: String(plan.formClasses.length), tone: plan.formClasses.length ? "attention" : "positive", },
    { label: "Subject-arms", value: String(plan.subjects.length), tone: plan.subjects.length ? "attention" : "positive", },
    { label: "Score sheets unfinished", value: String(plan.unsubmittedSheets), tone: plan.unsubmittedSheets ? "negative" : "positive" },
    { label: "Approvals waiting", value: String(plan.routedApprovals), tone: plan.routedApprovals ? "attention" : "positive" },
    { label: "Delegations", value: String(plan.delegations), },
  ];
  return {
    plan,
    content: {
      title: `Offboard ${plan.name}`,
      desc: "The exit completes only when everything they hold has an owner.",
      crumb: { label: `Back to ${plan.name}`, href: `/staff-access/directory/${plan.id}` },
      primary: { label: "Begin the exit", drawer },
      rows: [
        { cols: "1fr", panels: [{ type: "kpi", title: "What they hold today", sub: plan.name, per: 5, cards }] },
        {
          cols: "1fr",
          panels: [
            {
              type: "note",
              tone: holding ? "attention" : "positive",
              title: holding ? `${plural(holding, "thing")} must find ${holding === 1 ? "an owner" : "owners"} first` : `${first} holds nothing that needs reassigning`,
              body: holding
                ? "The exit is taken in four stages: why, what they hold, who takes each over, and the confirmation. The account closes — it is never deleted — and the history stays."
                : "No form class and no subject sits with them. The exit takes four stages, and the account closes without deleting anything.",
              acts: [{ label: "Begin the exit", drawer }],
            },
          ],
        },
        {
          cols: "1fr 1fr",
          panels: [
            {
              type: "list",
              title: "Form classes",
              items: plan.formClasses.map((arm) => ({ label: arm.name, sub: `${arm.roll} on the roll`, pill: "Needs a form master", tone: "attention" as PanelTone })),
              foot: plan.formClasses.length ? undefined : "None.",
            },
            {
              type: "list",
              title: "Subject-arms",
              items: plan.subjects.map((row) => ({ label: `${row.subject} · ${row.arm}`, pill: "Needs a teacher", tone: "attention" as PanelTone })),
              foot: plan.subjects.length ? undefined : "None.",
            },
          ],
        },
      ],
    },
  };
}
