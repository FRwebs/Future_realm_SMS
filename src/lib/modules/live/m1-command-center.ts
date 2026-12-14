import { loadCompletion } from "@/lib/modules/live/m6-completion";
import type { CompletionArm } from "@/lib/modules/live/m6-types";
import { roleLabels } from "@/lib/auth/roles";
import type { Role } from "@/lib/domain/types";
import { formatDay } from "@/lib/date-format";
import { sampleRow, trialRow } from "@/lib/modules/live/m1-trial";
import { apiGet, observe } from "@/lib/api/server";
import { localContracts } from "@/lib/api/local-contracts.zod";
import { linkIsOpen, switchedOffSlugs } from "@/lib/api/platform-sync";
import { getServerSession } from "@/lib/auth/session";
import { getServerPermissions } from "@/lib/auth/server-access";
import { canOpenHref } from "@/lib/modules/link-access";
import { isSchoolStaffRole } from "@/lib/modules/school-access";
import { loadOverview as loadClassOverview } from "@/lib/modules/live/m3-class-timetable";
import type { Overview } from "@/lib/modules/live/m3-types";
import type { KpiCard, Panel, PanelFact, TabContent } from "@/lib/modules/panels";
import { name, pill, row, text } from "@/lib/modules/panels";

/**
 * M01 Command Center · Today, built from the database rather than from the
 * in-repo derived layers.
 *
 * The static content stays where it is and remains the fallback: if the API is
 * unreachable, the tab still renders the authored page rather than an error.
 * That matters because this module is the landing page — an empty Command
 * Center reads as "the school is broken", not "one request failed".
 */

type ApiToday = {
  students: { active: number; joinedThisTerm: number; withdrawnTotal: number };
  attendance: {
    ratePct: number | null;
    present: number;
    marked: number;
    classesTotal: number;
    classesUnmarked: number;
    closed?: string | null;
  };
  collection: { collected: number; expected: number };
  results: { submitted: number; expected: number; returned: number };
  credits: { sms: number; whatsapp: number; threshold: number; low: boolean; configured: boolean };
  sync: { pending: number; lastSyncedAt: string | null };
  activity: Array<{
    id: string;
    actor: string | null;
    actorRole: string | null;
    action: string;
    entityType: string;
    at: string;
    count: number;
    /** How many entries those records were folded from; absent from an older API. */
    times?: number;
    said?: string;
  }>;
  term: { id: string; name: string; startsOn: string | null; endsOn: string | null } | null;
};

type ApiApproval = {
  id: string;
  kind: string;
  title: string;
  summary: string | null;
  blocking: string | null;
  status: string;
  requestedBy: string | null;
  assignedTo: string | null;
  ageDays: number;
  overdue: boolean;
  raisedAt: string;
  /** Set when the decision was read from the Approvals & Workflow queue, which opens it on its own page. */
  key?: string;
  typeName?: string;
};

type HubQueue = { waiting: Array<{ key: string; type: string; typeName: string; title: string; summary: string | null; blocking: string | null; state: string; requester: { name: string } | null; age: number; overdue: boolean; raisedAt: string }> };

/** What is waiting on this person, from the queue that reads every module — not only the decisions raised in the queue itself. */
async function waitingOnMe(): Promise<ApiApproval[]> {
  const hub = await apiGet("/api/v1/approvals-hub/queue", observe<HubQueue>(localContracts["src/lib/modules/live/m1-command-center.ts#c46fa727"])).catch(() => null);
  if (!hub) return apiGet("/api/v1/approvals/queue?assignee=me", observe<ApiApproval[]>(localContracts["src/lib/modules/live/m1-command-center.ts#83dc5473"])).catch(() => [] as ApiApproval[]);
  return hub.waiting.map((item) => ({ id: item.key, key: item.key, kind: item.type, typeName: item.typeName, title: item.title, summary: item.summary, blocking: item.blocking, status: item.state, requestedBy: item.requester?.name ?? null, assignedTo: null, ageDays: item.age, overdue: item.overdue, raisedAt: item.raisedAt }));
}

/** ₦63.7m, ₦254.7k, ₦940 — the scale the mockup prints money at. */
function nairaShort(value: number): string {
  if (value >= 1_000_000) return `₦${(value / 1_000_000).toFixed(1)}m`;
  if (value >= 1_000) return `₦${(value / 1_000).toFixed(1)}k`;
  return `₦${Math.round(value)}`;
}

function sinceText(iso: string | null): string {
  if (!iso) return "never";
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

function ageText(days: number): string {
  if (days <= 0) return "today";
  return `${days} day${days === 1 ? "" : "s"}`;
}

/** APPROVAL_SCORE_CORRECTION → "Score correction". */
function kindLabel(kind: string): string {
  const words = kind.replace(/_/g, " ").toLowerCase().trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What each kind of entry did, as a verb a person would use. */
const DID: Record<string, string> = { CREATE: "added", UPDATE: "changed", DELETE: "removed", APPROVE: "approved", REJECT: "declined", PUBLISH: "published", EXPORT: "exported", SETTINGS_UPDATE: "changed the settings for", PAYMENT: "recorded a payment on", IMPORT: "imported", RESTORE: "restored", SUSPEND: "suspended", ACTIVATE: "restored", RESET_PASSWORD: "sent a sign-in link for", BILLING_UPDATE: "changed the billing for" };

/** What the record is called by a person, where the name it is stored under is the program's. */
const CALLED: Record<string, string> = { user: "account", approval: "request", "approval request": "request", "staff profile": "staff record", "configuration item": "setting", "support elevation": "support request", "platform invoice": "subscription invoice", "student change request": "record change", "guardian submission": "family request", "admission application": "application", "report remark": "report remark", "attendance correction": "register correction" };

export function auditSentence(entry: ApiToday["activity"][number]): string {
  const who = entry.actor ?? "Someone";
  if (entry.said) return `${who} ${entry.said}`;
  const entries = entry.times ?? entry.count;
  const times = entries > 1 ? ` ${entries} times` : "";
  if (entry.action === "LOGIN") return `${who} signed in${times}`;
  if (entry.entityType === "SignIn") return `${who} was refused sign-in${times}`;
  if (entry.action === "LOGOUT") return `${who} signed out${times}`;
  if (entry.action === "IMPERSONATE") return `${who} opened a support session as one of the school's accounts${times}`;
  if (entry.action === "PAYMENT" && entry.entityType === "Payment") return entry.count > 1 ? `${who} recorded ${entry.count} payments` : `${who} recorded a payment`;
  const stored = entry.entityType
    .replace(/[-_]/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .trim();
  const subject = CALLED[stored] ?? stored;
  // A setting is what a settings change touches, so it reads "changed a setting", not "changed the settings for a setting".
  const verb = entry.action === "SETTINGS_UPDATE" && subject === "setting" ? "changed" : (DID[entry.action] ?? entry.action.replace(/_/g, " ").toLowerCase());
  const many = /(s|x|ch|sh)$/.test(subject) ? `${subject}es` : /[^aeiou]y$/.test(subject) ? `${subject.slice(0, -1)}ies` : `${subject}s`;
  // One record touched more than once is still one record: "changed a term twice", never "changed 2 terms".
  const again = entry.count === 1 && entries > 1 ? (entries === 2 ? " twice" : ` ${entries} times`) : "";
  return `${who} ${verb} ${entry.count > 1 ? `${entry.count} ${many}` : `${/^[aeio]|^un(?!i)|^up|^ur/.test(subject) ? "an" : "a"} ${subject}`}${again}`;
}

function kpiCards(data: ApiToday): KpiCard[] {
  const attendance = data.attendance;

  return [
    {
      label: "Total students",       value: data.students.active.toLocaleString(),
      link: "Open registry",
      href: "/student-records/registry",
    },
    {
      label: "Attendance today",       // Nothing marked is not 0% — it is a register nobody has opened.
      value: attendance.closed === "Not a school day" ? "Not a school day" : attendance.closed ? "School closed" : attendance.ratePct === null ? (attendance.marked ? "All excused" : "Not marked") : `${attendance.ratePct}%`,
      tone: attendance.classesUnmarked > 0 ? "attention" : undefined,
      link: attendance.closed ? "Open the register" : "See unmarked",
      href: "/attendance/register",
    },
    {
      label: "Collected this term",       value: nairaShort(data.collection.collected),
      link: "Open collections",
      href: "/fee-management/collections",
    },
    {
      label: "Score sheets handed in",       value: data.results.expected === 0
        ? "None yet"
        : `${data.results.submitted} of ${data.results.expected}`,
      tone: data.results.returned > 0 ? "attention" : undefined,
      link: "Open review",
      href: "/score-entry-results/review",
    },
    {
      label: "Message credits",       // A school with no wallet row has never set messaging up, which is a
      // different thing from a wallet that has run dry.
      value: data.credits.configured ? data.credits.sms.toLocaleString() : "Not set up",
      tone: data.credits.configured && data.credits.low ? "attention" : undefined,
      link: data.credits.configured ? "Top up" : "Set up",
      href: "/subscription-billing/credits",
    },
    {
      label: "Sync depth",       value: String(data.sync.pending),
      unit: "pending",
      tone: data.sync.pending > 0 ? "attention" : undefined,
      link: "Sync detail",
      href: "/sync-support/sync",
    },
  ];
}

/**
 * One row per decision, each opening a drawer that really decides it.
 *
 * The three actions are the three the API accepts. Approve carries no reason;
 * the other two require one, because a refusal nobody can read is the thing
 * that makes people stop trusting a queue.
 */
function queueTable(queue: ApiApproval[]): Panel {
  if (!queue.length) {
    return {
      type: "note",
      title: "My actions",
      body: "Nothing is waiting on you. Decisions routed to you or to a role you hold will appear here.",
      // A note's icon is the path of its drawing, not a name for one: the word "check" was handed to the browser as a path and logged an error on every page view.
      icon: "M5 12.5l4.5 4.5L19 7",
    };
  }

  return {
    type: "table",
    title: "My actions",
    sub: "Decisions routed to you, priority then age.",
    meta: `${queue.length} waiting · ${queue.filter((item) => item.overdue).length} escalating`,
    acts: [{ label: "Open queue", href: "/approvals-workflow/queue" }],
    head: ["Decision", "Type", "Blocking", "Age", "Action"],
    per: 8,
    rows: queue.map((item) => ({
      cells: [
        name(item.title, item.summary ?? item.requestedBy ?? ""),
        pill(item.typeName ?? kindLabel(item.kind)),
        text(item.blocking ?? "—", { tone: item.blocking ? "attention" : undefined, strong: Boolean(item.blocking) }),
        text(ageText(item.ageDays), {
          tone: item.overdue ? "negative" : undefined,
          strong: item.overdue,
        }),
        item.key
          ? { kind: "action" as const, label: "Decide", href: `/approvals-workflow/queue/${encodeURIComponent(item.key)}` }
          : {
          kind: "action" as const,
          label: "Decide",
          drawer: {
            kicker: kindLabel(item.kind),
            title: item.title,
            sub: item.summary ?? undefined,
            mode: "commit" as const,
            commitLabel: "Approve",
            commitNote: "Approving records you as the decider, with a timestamp.",
            commitDone: "Approved",
            commitDoneBody: "The queue and the figures above it have been re-read.",
            facts: [
              ["Raised by", item.requestedBy ?? "—"],
              ["Assigned to", item.assignedTo ?? "a role you hold"],
              ["Waiting", ageText(item.ageDays)],
              ["Blocking", item.blocking ?? "nothing recorded"],
            ] as PanelFact[],
            submit: {
              endpoint: `/api/v1/approvals/${item.id}/decision`,
              method: "PATCH" as const,
              body: { action: "APPROVE" },
              reasonKey: "note",
              reasonLabel: "Note (kept on the decision)",
            },
          },
        },
      ],
      keywords: `${item.kind} ${item.requestedBy ?? ""} ${item.title}`,
    })),
  };
}

function activityList(data: ApiToday): Panel {
  if (!data.activity.length) {
    return {
      type: "note",
      title: "Activity",
      body: "Nothing has been recorded against this school yet.",
      icon: "M12 11v5M12 7.8h.02M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z",
    };
  }

  return {
    type: "list",
    title: "Activity",
    sub: "What has happened across the school, most recent first.",
    acts: [{ label: "Open the full audit log", href: "/audit-security/audit-log" }],
    readOnly: true,
    items: data.activity.map((entry) => ({
      label: auditSentence(entry),
      sub: `${entry.actorRole ? roleLabels[entry.actorRole as Role] ?? "Member of staff" : "The system"} · ${sinceText(entry.at)}`,
      facts: [
        ["Action", entry.action],
        ["Record type", entry.entityType],
        ["Rows", String(entry.count)],
        ["When", new Date(entry.at).toLocaleString()],
      ] as PanelFact[],
    })),
  };
}

type BroadsheetRow = {
  id: string;
  className: string;
  classTeacherName: string | null;
  term: string;
  session: string;
  approvalStage: string;
  metrics: {
    studentCount: number;
    subjectCount: number;
    completeStudents: number;
    incompleteStudents: number;
    missingEntries: number;
    classAverage: number;
    published: boolean;
  };
};

type ReportCardRow = { id: string; studentName: string; className: string; status: string };

/**
 * Tab 2 · Oversight — can we publish, and who is holding us up.
 *
 * Built from the broadsheets rather than from a readiness endpoint, because
 * the broadsheet already carries the completeness figures the tab asks for:
 * how many students have a full sheet, how many entries are missing, and who
 * the class teacher is. A dedicated endpoint would recompute what this one
 * already returns.
 */
/** SA-030: the four things most often started from Today. One that is switched off for this school is not offered. */
function quickActions(open: (href: string) => boolean): Panel | null {
  const tiles = [
    { label: "Mark attendance", sub: "Today’s register", href: "/attendance/mark", icon: "M4 5h16v15H4zM4 9.5h16M8 14l2.5 2.5L16 11" },
    { label: "Review submissions", sub: "Score sheets handed in", href: "/score-entry-results/review", icon: "M5 12.5l4.5 4.5L19 7" },
    { label: "Generate report cards", sub: "Where each arm stands", href: "/report-cards/completion", icon: "M6.5 3.5h8L18.5 8v12.5h-12zM9 12.5h6M9 16h4" },
    { label: "Send a message", sub: "To families or staff", href: "/communication-center/compose", icon: "M4 5.5h16v10.5H9l-5 4z" },
  ].filter((tile) => open(tile.href));
  return tiles.length ? { type: "tiles", title: "Quick actions", per: 4, tiles } : null;
}

/** How far through the term the school is, from the term's own dates. */
function termProgress(term: ApiToday["term"]): Panel | null {
  if (!term?.startsOn || !term.endsOn) return null;
  const [start, end] = [new Date(term.startsOn).getTime(), new Date(term.endsOn).getTime()];
  const pct = end > start ? Math.round(Math.min(1, Math.max(0, (Date.now() - start) / (end - start))) * 100) : 0;
  const day = (value: string) => formatDay(new Date(value), { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const left = Math.ceil((end - Date.now()) / 86_400_000);
  return {
    type: "list", title: "Term progress", sub: term.name, readOnly: true,
    acts: [{ label: "Open the calendar", href: "/school-configuration/calendar" }],
    items: [
      { label: "Term began", sub: day(term.startsOn), pill: Date.now() >= start ? "Done" : "Ahead", tone: Date.now() >= start ? "positive" : "neutral" },
      { label: "Term ends", sub: `${day(term.endsOn)}${left > 0 ? ` · ${left} ${left === 1 ? "day" : "days"} to go` : ""}`, pill: left > 0 ? "Ahead" : "Done", tone: left > 0 ? "progress" : "positive", bar: { pct, label: `${pct}% through`, tone: "progress" } },
    ],
  };
}

export function oversightTab(
  sheets: BroadsheetRow[],
  cards: ReportCardRow[],
  queue: ApiApproval[],
  term: ApiToday["term"],
  /** The modules switched off for the school, or — for a page built for a particular person — whether a link is one they may follow. */
  open: Set<string> | ((href: string) => boolean),
  structure: Overview | null,
  /** Report-card completion's own figures, so "blocked" means the same here as it does there. */
  completion: { blocked: number; blockedArms: string[]; rows?: CompletionArm[] } | null = null,
): TabContent {
  // A class is compiled once any child in it has a full set of scores, read from the same results the Completion page reads.
  const compiled = (completion?.rows ?? []).filter((arm) => arm.roll > arm.blocked);
  const ready = cards.filter((card) => card.status.toUpperCase() === "PUBLISHED").length;
  const blockedSheets = sheets.filter((sheet) => sheet.metrics.incompleteStudents > 0);
  const blockedStudents = blockedSheets.reduce((sum, s) => sum + s.metrics.incompleteStudents, 0);
  const missingEntries = sheets.reduce((sum, s) => sum + s.metrics.missingEntries, 0);
  const teacherless = sheets.filter((sheet) => !sheet.classTeacherName);
  const owners = new Set(
    blockedSheets.map((sheet) => sheet.classTeacherName).filter(Boolean) as string[],
  );

  const slackDays = term?.endsOn
    ? Math.round((new Date(term.endsOn).getTime() - Date.now()) / 86_400_000)
    : null;

  const blockers: Array<{ label: string; count: number; owner: string; clears: string }> = [];
  if (missingEntries) {
    blockers.push({
      label: "Scores not entered",
      count: missingEntries,
      owner: owners.size ? Array.from(owners).join(", ") : "subject teachers",
      clears: "Entering the missing scores on the broadsheet",
    });
  }
  if (blockedStudents) {
    blockers.push({
      label: "Students with an incomplete sheet",
      count: blockedStudents,
      owner: owners.size ? Array.from(owners).join(", ") : "class teachers",
      clears: "Completing every subject for those students",
    });
  }
  // The class structure is the source for what is missing at the school, because a class nobody has compiled has no broadsheet to count from.
  const liveArms = structure ? structure.arms.filter((arm) => arm.isActive) : null;
  const noMaster = liveArms ? liveArms.filter((arm) => !arm.formMaster).length : teacherless.length;
  const noTeacher = liveArms ? liveArms.reduce((sum, arm) => sum + arm.uncoveredSubjects, 0) : 0;
  const uncompiled = liveArms ? (completion?.rows ? Math.max(0, liveArms.length - compiled.length) : sheets.length ? 0 : liveArms.length) : 0;
  if (uncompiled) {
    blockers.push({
      label: "Classes not yet compiled",
      count: uncompiled,
      owner: "class teachers",
      clears: "Compiling each class's broadsheet once its scores are in",
    });
  }
  if (noMaster) {
    blockers.push({
      label: "Arm with no form master",
      count: noMaster,
      owner: "Staff & Access",
      clears: "Naming a form master for that arm",
    });
  }
  if (noTeacher) {
    blockers.push({
      label: "Subject-arm with no teacher",
      count: noTeacher,
      owner: "Class & Timetable",
      clears: "Assigning a teacher, so scores can be entered at all",
    });
  }
  if (queue.length) {
    blockers.push({
      label: "Decisions waiting",
      count: queue.length,
      owner: "you",
      clears: "Deciding them in the queue",
    });
  }

  return {
    title: "Oversight",
    desc: "Can we publish, who is holding us up, and what is quietly rotting.",
    launchers: [
      { label: "Report cards", href: "/report-cards/completion" },
      { label: "Open the queue", href: "/approvals-workflow/queue" },
    ].filter((launcher) => (typeof open === "function" ? open(launcher.href) : linkIsOpen(open, launcher.href))),
    rows: [
      row("1fr", [
        {
          type: "kpi",
          title: "Whether this term can be published",
          per: 4,
          cards: [
            {
              label: "Cards that exist now",
              value: String(ready),
              tone: ready === cards.length && cards.length ? "positive" : "attention",
            },
            {
              label: "Students blocked",
              value: String(completion?.blocked ?? blockedStudents),
              tone: (completion?.blocked ?? blockedStudents) ? "negative" : "positive",
            },
            {
              label: "People holding it up",
              value: String(owners.size + (noMaster ? 1 : 0) + (noTeacher ? 1 : 0)),
              tone: owners.size || noMaster || noTeacher ? "attention" : "positive",
            },
            {
              label: "Days of slack",
              value: slackDays === null ? "—" : String(slackDays),
              tone: slackDays !== null && slackDays < 14 ? "attention" : undefined,
            },
          ],
        },
      ]),
      row("1fr", [
        blockers.length
          ? {
              type: "blockers",
              title: "What is holding publication up",
              sub: "Each one names the record that clears it and the person who owns it.",
              items: blockers.map((blocker) => ({
                title: `${blocker.label} — ${blocker.count}`,
                detail: `Owned by ${blocker.owner}.`,
                action: blocker.clears,
                tone: "attention" as const,
              })),
            }
          : sheets.length || compiled.length
            ? {
                type: "note",
                tone: "positive",
                title: "Nothing is blocking publication",
                body: "Every compiled class has a full sheet for every student, every arm has a form master, and no decision is waiting on you.",
              }
            : {
                type: "note",
                tone: "attention",
                title: "Nothing to publish yet",
                body: "No class has been compiled, so there is nothing to be blocked or ready. This is not an all-clear.",
              },
      ]),
      row("1fr", [
        compiled.length
          ? {
              type: "table",
              title: "Class by class",
              sub: "Where each compiled class stands, most blocked first.",
              meta: `${compiled.length} compiled`,
              head: ["Class", "Form master", "Ready", "Blocked", "Average", "State"],
              per: 10,
              rows: compiled
                .slice()
                .sort((a, b) => b.blocked - a.blocked)
                .map((arm) => ({
                  cells: [
                    text(arm.name, { strong: true }),
                    text(arm.master ?? "none assigned", { tone: arm.master ? undefined : "negative", strong: !arm.master }),
                    text(`${arm.roll - arm.blocked}/${arm.roll}`, { tone: arm.blocked ? "attention" : "positive" }),
                    text(String(arm.blocked), { tone: arm.blocked ? "negative" : undefined, strong: arm.blocked > 0 }),
                    text(arm.average === null ? "—" : `${arm.average}%`),
                    pill(arm.state, arm.state === "Published" || arm.state === "Ready" ? "positive" : "attention"),
                  ],
                  keywords: `${arm.name} ${arm.master ?? ""}`,
                })),
            }
          : sheets.length
          ? {
              type: "table",
              title: "Class by class",
              sub: "Where each class stands, weakest first.",
              meta: `${sheets.length} compiled`,
              head: ["Class", "Class teacher", "Complete", "Missing", "Average", "Stage"],
              per: 10,
              rows: sheets
                .slice()
                .sort((a, b) => b.metrics.incompleteStudents - a.metrics.incompleteStudents)
                .map((sheet) => ({
                  cells: [
                    name(sheet.className, `${sheet.term} · ${sheet.session}`),
                    text(sheet.classTeacherName ?? "none assigned", {
                      tone: sheet.classTeacherName ? undefined : "negative",
                      strong: !sheet.classTeacherName,
                    }),
                    text(`${sheet.metrics.completeStudents}/${sheet.metrics.studentCount}`, {
                      tone: sheet.metrics.incompleteStudents ? "attention" : "positive",
                    }),
                    text(String(sheet.metrics.missingEntries), {
                      tone: sheet.metrics.missingEntries ? "negative" : undefined,
                      strong: sheet.metrics.missingEntries > 0,
                    }),
                    text(`${sheet.metrics.classAverage}%`),
                    pill(
                      sheet.approvalStage.replace(/_/g, " ").toLowerCase(),
                      sheet.metrics.published ? "positive" : "attention",
                    ),
                  ],
                  keywords: `${sheet.className} ${sheet.classTeacherName ?? ""}`,
                })),
            }
          : {
              type: "note",
              tone: "attention",
              title: "No class has been compiled",
              body: "Oversight counts what compilation produced. Until a broadsheet exists there is nothing to be behind on.",
            },
      ]),
    ],
  };
}

/**
 * Errors are left to propagate: the registry turns a failed call into a banner
 * saying the figures are the authored ones. Swallowing it here would fall back
 * silently, and authored figures look exactly like real ones.
 */
export async function commandCenterLiveTab(
  tabSlug: string,
): Promise<TabContent | null | undefined> {
  // A module the Back Office has switched off is left out of the landing page too — no tile, no shortcut into it.
  const session = await getServerSession();

  const off = session ? await switchedOffSlugs(session.schoolId) : new Set<string>();
  // A shortcut is offered only to somebody who can open where it goes: the module is on for the school and their own permissions reach it.
  const held = session && isSchoolStaffRole(session.role) ? new Set(await getServerPermissions(session)) : null;
  const open = (href: string) => linkIsOpen(off, href) && canOpenHref(held, href);

  if (tabSlug === "today") {
    const [data, queue, trial, sample] = await Promise.all([
      apiGet("/api/v1/command-center/today", observe<ApiToday>(localContracts["src/lib/modules/live/m1-command-center.ts#7bd6f981"])),
      waitingOnMe(),
      trialRow(),
      sampleRow(),
    ]);

    return {
      title: "Today",
      desc: data.term
        ? `The decisions waiting on you, and how ${data.term.name} is tracking.`
        : "The decisions waiting on you, and how the term is tracking.",
      ...(open("/score-entry-results/review") ? { primary: { label: "Review submissions", href: "/score-entry-results/review" } } : {}),
      launchers: [{ label: "Open the queue", href: "/approvals-workflow/queue" }].filter((launcher) => open(launcher.href)),
      rows: [
        ...(trial ? [trial] : []),
        ...(sample ? [sample] : []),
        row("1fr", [
          { type: "kpi", title: "Where the school stands today", per: 6, cards: kpiCards(data).filter((card) => !card.href || open(card.href)) },
        ]),
        row("1.55fr 1fr", [queueTable(queue), activityList(data)]),
        ...[quickActions(open), termProgress(data.term)].flatMap((panel) => (panel ? [row("1fr", [panel])] : [])),
      ],
    };
  }

  if (tabSlug === "oversight") {
    const [sheets, cards, queue, data, structure] = await Promise.all([
      apiGet("/api/v1/academics/broadsheets", observe<BroadsheetRow[]>(localContracts["src/lib/modules/live/m1-command-center.ts#b1221398"])).catch(() => [] as BroadsheetRow[]),
      apiGet("/api/v1/academics/report-cards", observe<ReportCardRow[]>(localContracts["src/lib/modules/live/m1-command-center.ts#5313e024"])).catch(() => [] as ReportCardRow[]),
      waitingOnMe(),
      apiGet("/api/v1/command-center/today", observe<ApiToday>(localContracts["src/lib/modules/live/m1-command-center.ts#7bd6f981"])),
      loadClassOverview().catch(() => null),
    ]);
    const completion = await loadCompletion().then((view) => ({ ...view.kpis, rows: view.arms })).catch(() => null);
    return oversightTab(sheets ?? [], cards ?? [], queue ?? [], data?.term ?? null, open, structure, completion);
  }

  return undefined;
}
