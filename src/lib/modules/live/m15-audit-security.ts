import { CORRECTION_KIND } from "@/lib/domain/attendance-words";
import { roleWords } from "@/lib/auth/roles";
import { apiGet, observe } from "@/lib/api/server";
import { localContracts } from "@/lib/api/local-contracts.zod";
import { integrationsTab } from "@/lib/modules/live/m15-integrations";
import {
  name as nameCell,
  pill,
  text,
  type DrawerSpec,
  type KpiCard,
  type PanelFact,
  type PanelRow,
  type PanelTone,
  type TabContent,
  type TableRow,
} from "@/lib/modules/panels";
import { formatDay } from "@/lib/date-format";
import { stampAt } from "@/lib/school-clock";

/**
 * M15 Audit & Security · Audit log, read from `GET /v1/audit/recent`.
 *
 * The log has always been written; what was missing was a school-facing way to
 * read it. Everything under super-admin is platform-wide, and a principal has
 * to be able to read their own school's trail without platform access.
 */

type AuditEntry = {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actor: string | null;
  actorRole: string | null;
  actorEmail: string | null;
  ipAddress: string | null;
  metadata: unknown;
  /** For a change: the fields that changed, as they were and as they are now. */
  oldValue?: unknown;
  newValue?: unknown;
  createdAt: string;
};

type AuditFeed = {
  entries: AuditEntry[];
  total: number;
  byAction: Array<{ action: string; count: number }>;
  byActor: Array<{ actor: string; count: number }>;
  firstAt: string | null;
  lastAt: string | null;
};

/** Actions that change who can do what, or that touch money. */
const SENSITIVE = new Set([
  "RESET_PASSWORD",
  "SETTINGS_UPDATE",
  "PERMISSION_CHANGE",
  "ROLE_CHANGE",
  "DELETE",
  "IMPERSONATE",
]);

function readable(value: string): string {
  // `startDate` reads "Start date", `SETTINGS_UPDATE` reads "Settings update".
  const words = value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase().trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * What an entry is about, in words: the kind of record, and the person or thing it names. The stored id stays
 * in the entry's facts.
 *
 * Where the writer stored no name, the entry's own summary usually carries one after its first segment
 * ("Message sent · Resumption notice"), so the row says which record it was rather than only its kind.
 */
function recordLabel(entry: { entityType: string; metadata?: unknown }): string {
  const meta = entry.metadata && typeof entry.metadata === "object" ? (entry.metadata as Record<string, unknown>) : {};
  const kind = readable(entry.entityType.replace(/-/g, " "));
  const named = namedIn(meta);
  if (named) return `${kind} · ${named}`;
  const summary = typeof meta.summary === "string" ? meta.summary : "";
  const fromSummary = summary.split(" · ").slice(1).find((part) => part.trim() && part.trim().length <= 60);
  return fromSummary ? `${kind} · ${fromSummary.trim()}` : kind;
}

function actionTone(action: string): PanelTone {
  if (SENSITIVE.has(action.toUpperCase())) return "attention";
  if (action.toUpperCase() === "DELETE") return "negative";
  if (action.toUpperCase() === "APPROVE") return "positive";
  return "neutral";
}

function whenLabel(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  // An audit log is read across years, so its entries carry one.
  return stampAt(date, { long: true });
}

/** A value as a person would read it in a "was → now" line: dates as dates, yes/no, nothing as a dash. */
/**
 * Capitals that are a name rather than a state, and are left exactly as they are: an exam board, a currency, a
 * grade. Everything else in capitals is the database's own word for a state and is put into English.
 */
const KEPT_AS_WRITTEN = new Set([
  "WAEC", "NECO", "NABTEB", "JAMB", "IGCSE", "BECE", "NGN", "USD", "GBP", "EUR",
  "SMS", "PDF", "CSV", "API", "URL", "PIN", "OTP", "MFA", "NIN", "BVN", "PTA",
  "ICT", "HOD", "NDPR", "NDPA", "CBT", "JSS", "SSS", "ID", "IP", "CA"
]);

function shown(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/.test(value)) {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date.toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  }
  // A stored code is shown in words, whether or not it has an underscore in it: "FINANCIALLY_CLEARED" and
  // "ACCEPTED" are both the machine's word for a state, and neither is what a person reading the log calls it.
  if (typeof value === "string" && /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/.test(value) && !KEPT_AS_WRITTEN.has(value)) {
    return CORRECTION_KIND[value] ?? roleWords(value);
  }
  if (Array.isArray(value) && value.every((item) => typeof item === "string" || typeof item === "number")) return value.length ? value.join(", ") : "—";
  if (typeof value === "object") {
    const text = JSON.stringify(value);
    return text.length > 140 ? `${text.slice(0, 137)}…` : text;
  }
  return String(value);
}

const lengthOf = (seconds: number) => {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hour${hours === 1 ? "" : "s"}${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
};

/**
 * A Future Realm "view as" session, in the words a school needs: whose account was opened, by whom and why, from when to when and for how
 * long, whether it could change anything, and who at the school said it could. A session that is not marked ended is read as ending when its
 * time ran out — it cannot last longer.
 */
function impersonationFacts(entry: AuditEntry, meta: Record<string, unknown>): PanelFact[] {
  const text = (key: string) => (typeof meta[key] === "string" && meta[key] ? (meta[key] as string) : null);
  const started = text("startedAt") ?? entry.createdAt;
  const limit = typeof meta.maxAgeSeconds === "number" ? meta.maxAgeSeconds : 1800;
  const endsAt = text("endsAt") ?? (started ? new Date(new Date(started).getTime() + limit * 1000).toISOString() : null);
  const endedAt = text("endedAt");
  const over = endsAt ? new Date(endsAt).getTime() <= Date.now() : false;
  const seconds = typeof meta.durationSeconds === "number" ? meta.durationSeconds : null;
  const approver = text("approvedBy");
  return [
    ["Action", "Future Realm opened an account (view as)"],
    ["Whose account", text("email") ?? entry.entityId ?? "—", text("role") ? roleWords(String(meta.role)) : undefined] as PanelFact,
    ["Opened by", entry.actor ?? "Future Realm", [entry.actorRole ? roleWords(entry.actorRole) : "", entry.actorEmail ?? ""].filter(Boolean).join(" · ") || undefined] as PanelFact,
    ["Why", text("reason") ?? "No reason recorded"],
    ["Started", whenLabel(started)],
    [endedAt ? "Ended" : over ? "Ended (time ran out)" : "Ends by", whenLabel(endedAt ?? endsAt)],
    ["Lasted", endedAt && seconds !== null ? lengthOf(seconds) : over ? `up to ${lengthOf(limit)}` : `up to ${lengthOf(limit)} — still open`],
    ["What it could do", meta.elevated ? "Change records, as that person" : "Look only — nothing could be changed"],
    ["Approved by the school", approver ? `${approver}${text("approvedByRole") ? ` · ${text("approvedByRole")}` : ""}` : meta.elevated ? "Recorded approval" : "Not asked — a look-only session does not need it", approver && text("approvedAt") ? whenLabel(text("approvedAt")) : undefined] as PanelFact,
    ["From", entry.ipAddress ?? "not recorded"],
  ];
}

/**
 * What was actually done. The stored action is a broad kind (approve, reject, update); the entry's own
 * summary says which act it was — "Lesson note signed", "Score sheet sent back".
 */
function actionName(entry: { action: string; metadata?: unknown }): string {
  const summary = (entry.metadata as { summary?: unknown } | null | undefined)?.summary;
  const said = typeof summary === "string" ? summary.split(" · ")[0]!.trim() : "";
  return said && said.length <= 48 ? said : readable(entry.action);
}

/** What the entry calls the record it is about, under whichever name the writer stored it. */
const NAME_KEYS = ["name", "student", "child", "family", "person", "title"];
function namedIn(meta: Record<string, unknown>): string | null {
  for (const key of NAME_KEYS) {
    const value = meta[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

type MarkMove = { child: string; component: string; from: string; to: string };
const isMarkMove = (value: unknown): value is MarkMove => Boolean(value) && typeof value === "object" && "child" in (value as object) && "component" in (value as object);

/** Who, what, when, where, why — and, for a change, each field as it was and as it is now. */
export function entryFacts(entry: AuditEntry): PanelFact[] {
  const meta = entry.metadata && typeof entry.metadata === "object" && !Array.isArray(entry.metadata) ? (entry.metadata as Record<string, unknown>) : {};
  if (entry.action.toUpperCase() === "IMPERSONATE" && !meta.blocked) return impersonationFacts(entry, meta);
  const was = entry.oldValue && typeof entry.oldValue === "object" ? (entry.oldValue as Record<string, unknown>) : {};
  const now = entry.newValue && typeof entry.newValue === "object" ? (entry.newValue as Record<string, unknown>) : {};
  // A label already written for a person ("Exam · Weight") is kept as written; a field name (`startDate`) is made readable. A record that was deleted has only a "was".
  const label = (key: string) => (/\s/.test(key) ? key : readable(key));
  const changes = Array.from(new Set([...Object.keys(was), ...Object.keys(now)])).map((key) => [label(key), `${shown(was[key])} → ${shown(now[key])}`, "Was → now"] as PanelFact);
  // A decision's note is its reason: entries that carry it under that name are read the same way.
  const whyKey = typeof meta.reason === "string" && meta.reason ? "reason" : "note";
  const why = typeof meta[whyKey] === "string" && meta[whyKey] ? String(meta[whyKey]) : null;
  // Each mark a save moved, as a line a person can read: whose, which assessment, from what to what.
  const marks = Array.isArray(meta.marks) ? meta.marks.filter(isMarkMove).map((mark) => [`${mark.child} · ${mark.component}`, `${mark.from} → ${mark.to}`, "Was → now"] as PanelFact) : [];
  // What the entry says beyond the lines above, in the words it was written with.
  const rest = Object.entries(meta)
    .filter(([key]) => !["reason", "device", ...NAME_KEYS, ...(marks.length ? ["marks"] : []), ...(why ? [whyKey] : [])].includes(key))
    .slice(0, 6)
    .map(([key, value]) => [readable(key), shown(value)] as PanelFact);
  const where = [entry.ipAddress, typeof meta.device === "string" ? meta.device : null].filter(Boolean).join(" · ");

  return [
    ["Action", actionName(entry)],
    ["Record type", readable(entry.entityType.replace(/-/g, " "))],
    // The id is a reference, not a name: it goes under the line, and never stands in as the record's title.
    ["Record", namedIn(meta) ?? "Not recorded by name", entry.entityId ? `Reference ${entry.entityId}` : undefined] as PanelFact,
    ["Who", entry.actor ?? "system"],
    ["Role", entry.actorRole ? roleWords(entry.actorRole) : "—"],
    ["Email", entry.actorEmail ?? "—"],
    ["From", where || "not recorded"],
    ["When", whenLabel(entry.createdAt)],
    ["Why", why ?? "No reason recorded"],
    ...changes,
    ...marks,
    ...rest,
  ];
}

function auditTab(feed: AuditFeed): TabContent {
  const sensitive = feed.byAction.filter((row) => SENSITIVE.has(row.action.toUpperCase()));
  const sensitiveCount = sensitive.reduce((sum, row) => sum + row.count, 0);
  const noIp = feed.entries.filter((entry) => !entry.ipAddress).length;
  const systemRows = feed.entries.filter((entry) => !entry.actor).length;

  return {
    title: "Audit log",
    desc: "Everything that has happened to this school's records, and who did it.",
    launchers: [{ label: "Command Center", href: "/command-center/today" }],
    rows: [
      {
        cols: "1fr",
        panels: [
          {
            type: "kpi",
            title: "What the trail covers",
            per: 4,
            cards: [
              {
                label: "Entries",
                value: feed.total.toLocaleString(),
              },
              {
                label: "Sensitive actions",
                value: String(sensitiveCount),
                tone: sensitiveCount ? "attention" : "positive",
              },
              {
                label: "Acting people",
                value: String(feed.byActor.length),
              },
              {
                label: "Oldest entry",
                value: feed.firstAt
                  ? formatDay(new Date(feed.firstAt), { day: "numeric", month: "short" }, "en-NG")
                  : "—",
              },
            ],
          },
        ],
      },
      {
        cols: "1.1fr 1fr",
        panels: [
          {
            type: "bars",
            title: "By action",
            sub: "What this school's records are mostly subjected to.",
            rows: feed.byAction.slice(0, 8).map((row) => ({
              label: readable(row.action),
              value: row.count,
              display: String(row.count),
              tone: actionTone(row.action),
            })),
          },
          {
            type: "bars",
            title: "By person",
            sub: "Counted off the entries on this page, not the whole table.",
            rows: feed.byActor.map((row) => ({
              label: row.actor,
              value: row.count,
              display: String(row.count),
            })),
          },
        ],
      },
      {
        cols: "1fr",
        panels: [
          noIp
            ? {
                type: "note",
                tone: "attention",
                title: `${noIp} of the ${feed.entries.length} entries shown carry no IP address`,
                body: "An entry with no origin can say what was done and by whom, but not from where. That is the difference between an audit trail and an investigation.",
              }
            : {
                type: "note",
                tone: "positive",
                icon: "M20 6 9 17l-5-5",
                title: "Every entry shown carries an origin",
                body: "Each one can be traced to the address it came from.",
              },
        ],
      },
      {
        cols: "1fr",
        panels: [
          feed.entries.length
            ? {
                type: "table",
                title: "The trail",
                sub: "Most recent first. Entries are written once and never edited.",
                meta: `${feed.entries.length} of ${feed.total.toLocaleString()} · ${systemRows} by the system`,
                head: ["Who", "Action", "Record", "From", "When", ""],
                per: 15,
                rows: feed.entries.map((entry) => ({
                  cells: [
                    nameCell(
                      entry.actor ?? "System",
                      entry.actorRole ? roleWords(entry.actorRole) : "automated",
                    ),
                    pill(actionName(entry), actionTone(entry.action)),
                    text(recordLabel(entry)),
                    text(entry.ipAddress ?? "—", {
                      mono: Boolean(entry.ipAddress),
                      tone: entry.ipAddress ? undefined : "attention",
                    }),
                    text(whenLabel(entry.createdAt)),
                    {
                      kind: "action" as const,
                      label: "View",
                      drawer: {
                        kicker: actionName(entry),
                        title: entry.actor ?? "System",
                        sub: recordLabel(entry),
                        tone: actionTone(entry.action),
                        facts: entryFacts(entry),
                        readOnly: true,
                        readOnlyNote:
                          "An audit entry is a record of what happened. It cannot be edited or deleted, by anyone, including you.",
                      },
                    },
                  ],
                  keywords: `${entry.actor ?? "system"} ${entry.action} ${actionName(entry)} ${entry.entityType} ${recordLabel(entry)}`,
                })),
              }
            : {
                type: "note",
                tone: "attention",
                title: "Nothing has been recorded against this school",
                body: "An empty trail means either a school that has done nothing, or auditing that is not writing. On a school with records, it is the second.",
              },
        ],
      },
    ],
  };
}


type LoginAttempt = {
  id: string;
  userId: string | null;
  email: string | null;
  success: boolean;
  reason: string | null;
  ipAddress: string | null;
  device: string | null;
  createdAt: string;
};

/**
 * M15 · Monitoring, read from `GET /v1/configuration/login-history`.
 *
 * This tab exists to answer one question — would this school notice someone
 * trying to get in — and on the evidence it would not. The attempts are
 * recorded, but without an origin or a device there is nothing to tell a
 * legitimate login from a credential-stuffing run against the same account.
 * The page says that rather than printing a reassuring row of zeroes.
 */
function monitoringTab(attempts: LoginAttempt[]): TabContent {
  const failed = attempts.filter((row) => !row.success);
  const succeeded = attempts.filter((row) => row.success);
  const origins = new Set(attempts.map((row) => row.ipAddress).filter(Boolean));
  const noOrigin = attempts.filter((row) => !row.ipAddress).length;
  const noDevice = attempts.filter((row) => !row.device).length;

  const byAccount = new Map<string, { ok: number; bad: number }>();
  for (const row of attempts) {
    const key = row.email ?? "unknown";
    const entry = byAccount.get(key) ?? { ok: 0, bad: 0 };
    if (row.success) entry.ok += 1;
    else entry.bad += 1;
    byAccount.set(key, entry);
  }

  const blind = noOrigin === attempts.length && attempts.length > 0;

  return {
    title: "Monitoring",
    desc: "Who has been signing in, and whether the school could tell if somebody should not have been.",
    launchers: [{ label: "Audit log", href: "/audit-security/audit-log" }],
    rows: [
      {
        cols: "1fr",
        panels: [
          {
            type: "kpi",
            title: "Sign-in attempts on record",
            per: 4,
            cards: [
              { label: "Attempts", value: String(attempts.length), },
              {
                label: "Failed",
                value: String(failed.length),
                tone: failed.length ? "attention" : "positive",
              },
              {
                label: "Distinct origins",
                value: String(origins.size),
                tone: origins.size ? undefined : "negative",
              },
              {
                label: "Succeeded",
                value: String(succeeded.length),
              },
            ],
          },
        ],
      },
      {
        cols: "1fr",
        panels: [
          blind
            ? {
                type: "note",
                tone: "negative",
                title: "Sign-ins are recorded without an origin, so an attack would look like normal use",
                body: `All ${attempts.length} attempts on file carry no IP address${noDevice === attempts.length ? " and no device" : ""}. The school can see that somebody signed in and when, but not from where — which means a credential-stuffing run against one account is indistinguishable from that person working late. Capturing the address at the point of the attempt is what would make this tab able to answer the question it is named after.`,
              }
            : noOrigin
              ? {
                  type: "note",
                  tone: "attention",
                  title: `${noOrigin} of ${attempts.length} attempts carry no origin`,
                  body: "Those ones can say who and when, but not from where.",
                }
              : {
                  type: "note",
                  tone: "positive",
                  icon: "M20 6 9 17l-5-5",
                  title: "Every attempt carries an origin",
                  body: "A sign-in from an unexpected address would stand out.",
                },
        ],
      },
      {
        cols: "1.1fr 1fr",
        panels: [
          {
            type: "table",
            title: "By account",
            sub: "Repeated failures against one account are the shape worth noticing.",
            head: ["Account", "Succeeded", "Failed"],
            per: 10,
            rows: Array.from(byAccount.entries())
              .sort((a, b) => b[1].bad - a[1].bad || b[1].ok - a[1].ok)
              .map(([email, counts]) => ({
                cells: [
                  text(email, { strong: true }),
                  text(String(counts.ok), { tone: "positive" }),
                  text(String(counts.bad), {
                    tone: counts.bad ? "negative" : undefined,
                    strong: counts.bad > 0,
                  }),
                ],
                keywords: email,
              })),
          },
          {
            type: "note",
            tone: "neutral",
            title: "What this page cannot tell you", tuck: "What this page cannot tell you", tuckIcon: "M12 6.5C10.5 5 8 4.5 4 4.5v13c4 0 6.5.5 8 2 1.5-1.5 4-2 8-2v-13c-4 0-6.5.5-8 2zM12 6.5v13", tuckKicker: "How this works",
            body: "Uptime, request failures and rate-limit hits are not collected anywhere on this stack, so nothing on this tab speaks to availability. It covers sign-ins only, which is the one signal that is actually recorded.",
          },
        ],
      },
      {
        cols: "1fr",
        panels: [
          attempts.length
            ? {
                type: "table",
                title: "Attempts",
                sub: "Most recent first.",
                meta: `${attempts.length} attempts · ${failed.length} refused`,
                head: ["Account", "Result", "Reason", "From", "Device", "When"],
                per: 15,
                rows: attempts.map((row) => ({
                  cells: [
                    text(row.email ?? "—", { strong: true }),
                    pill(row.success ? "Signed in" : "Refused", row.success ? "positive" : "negative"),
                    text(row.reason ?? "—"),
                    text(row.ipAddress ?? "not recorded", {
                      mono: Boolean(row.ipAddress),
                      tone: row.ipAddress ? undefined : "attention",
                    }),
                    text(row.device ?? "not recorded", {
                      tone: row.device ? undefined : "attention",
                    }),
                    text(whenLabel(row.createdAt)),
                  ],
                  keywords: `${row.email ?? ""} ${row.success ? "success" : "failed"}`,
                })),
              }
            : {
                type: "note",
                tone: "attention",
                title: "No sign-in has been recorded",
                body: "Either nobody has signed in, or attempts are not being written. On a school in use it is the second.",
              },
        ],
      },
    ],
  };
}


type DataProtection = {
  holdings: Array<{ category: string; count: number; special: boolean }>;
  specialCategoryRecords: number;
  guardians: number;
  /** Guardians with a child at the school now: what both consent figures are counted over. */
  families?: number;
  guardiansWithoutConsent: number;
  audit: { entries: number; firstAt: string | null; lastAt: string | null; spanDays: number };
  loginAttempts: number;
  retentionConfigured: boolean;
};

/**
 * M15 · Data protection, read from `GET /v1/audit/data-protection`.
 *
 * A data-protection page is usually a policy document — what the school
 * intends. This counts what it actually holds: whose dates of birth are on
 * file, how many medical records, how many guardians were never asked for
 * consent, and how far back the record of who-touched-what reaches. Those are
 * what a regulator asks for and a policy document cannot answer.
 */
function dataProtectionTab(data: DataProtection): TabContent {
  const childRecords = data.holdings.find((row) => row.category === "Children on the roll")?.count ?? 0;

  return {
    title: "Data protection",
    desc: "What personal data this school holds, and what it can account for.",
    launchers: [{ label: "Audit log", href: "/audit-security/audit-log" }],
    rows: [
      {
        cols: "1fr",
        panels: [
          {
            type: "kpi",
            title: "Personal data on file",
            per: 4,
            cards: [
              {
                label: "Children's records",
                value: childRecords.toLocaleString(),
              },
              {
                label: "Special-category records",
                value: data.specialCategoryRecords.toLocaleString(),
                tone: data.specialCategoryRecords ? "attention" : "positive",
              },
              {
                label: "Guardians never asked",
                value: String(data.guardiansWithoutConsent),
                tone: data.guardiansWithoutConsent ? "negative" : "positive",
              },
              {
                label: "Accountable since",
                value: data.audit.firstAt
                  ? formatDay(new Date(data.audit.firstAt), {
                      day: "numeric",
                      month: "short",
                      year: "numeric",
                    }, "en-NG")
                  : "—",
                tone: data.audit.entries ? undefined : "negative",
              },
            ],
          },
        ],
      },
      {
        cols: "1fr",
        panels: [
          {
            type: "note",
            tone: "attention",
            title: data.retentionConfigured ? "The retention schedule is policy, not enforced by the system" : "No retention schedule is written down",
            body: `Nothing is deleted by itself: records, including ${data.specialCategoryRecords} special-category records about children, are kept until somebody removes them. ${data.retentionConfigured ? "The periods in the schedule are what the school has decided to keep to." : "Decide how long each kind of record is kept."}`,
          },
        ],
      },
      {
        cols: "1.1fr 1fr",
        panels: [
          {
            type: "table",
            title: "What is held",
            sub: "Counted from the records themselves, not from a policy.",
            head: ["Category", "Records", "Sensitivity"],
            per: 12,
            rows: data.holdings.map((row) => ({
              cells: [
                text(row.category, { strong: true }),
                text(row.count.toLocaleString()),
                row.special
                  ? pill("special category", "attention")
                  : pill("ordinary", "neutral"),
              ],
              keywords: row.category,
            })),
          },
          {
            type: "facts",
            title: "What can be accounted for",
            sub: "Whether the school could answer a subject-access request.",
            facts: [
              ["Audit entries", data.audit.entries.toLocaleString()],
              [
                "Trail reaches back",
                data.audit.spanDays ? `${data.audit.spanDays} days` : "no entries",
              ],
              ["Sign-in attempts recorded", data.loginAttempts.toLocaleString()],
              ["Guardians with a consent record", String((data.families ?? data.guardians) - data.guardiansWithoutConsent)],
              ["Guardians never asked", String(data.guardiansWithoutConsent)],
              ["Retention schedule", data.retentionConfigured ? "Written down · applied by hand" : "None"],
              [
                "Deletion on request",
                "no mechanism — records are removed by hand or not at all",
              ],
            ] as PanelFact[],
          },
        ],
      },
      {
        cols: "1fr",
        panels: [
          data.guardiansWithoutConsent
            ? {
                type: "note",
                tone: "attention",
                title: `${data.guardiansWithoutConsent} ${data.guardiansWithoutConsent === 1 ? "guardian has" : "guardians have"} no consent record of any kind`,
                body: "Holding a phone number is not the same as being allowed to use it. Those guardians were never asked, so every message sent to them rests on an assumption rather than a decision they made.",
              }
            : {
                type: "note",
                tone: "positive",
                icon: "M20 6 9 17l-5-5",
                title: "Every guardian has been asked for consent",
                body: "Contact rests on a recorded decision rather than an assumption.",
              },
        ],
      },
    ],
  };
}


/* ───────── Integrity monitors and the data-protection register ───────── */

type IntegrityPayload = {
  stats: {
    open: number;
    monitors: number;
    noMfa: number;
    activeUsers: number;
    failedLogins: number;
    dormant: number;
    exports30: number;
    permChanges: number;
  };
  monitors: Array<{ monitor: string; count: number; detail: string; severity: string; clean: boolean }>;
  flags: Array<{
    id: string;
    monitor: string;
    detail: string;
    severity: string;
    status: string;
    ageDays: number;
    resolution: string | null;
    resolvedBy: string | null;
  }>;
};

/** A request made in person, by letter or by phone. */
function logRequestDrawer(): DrawerSpec {
  return {
    mode: "form", kicker: "Data protection", title: "Log a subject request", sub: "The 30-day clock starts today.",
    commitLabel: "Log it", commitDone: "Request logged", commitDoneBody: "It has a reference, an owner and a deadline.",
    fields: [
      { kind: "select", label: "What they ask for", options: ["A copy of the data", "A correction", "Erasure", "Their data to take elsewhere", "To object to its use"], value: "A copy of the data", required: true },
      { kind: "text", label: "Who is asking", required: true },
      { kind: "text", label: "Whose data, if not theirs", optional: true },
    ],
    submit: { endpoint: "/api/v1/governance/data-subject-requests", method: "POST", map: { "What they ask for": "kind", "Who is asking": "requesterName", "Whose data, if not theirs": "subjectName" }, encode: { "What they ask for": { "A copy of the data": "ACCESS", "A correction": "CORRECTION", "Erasure": "ERASURE", "Their data to take elsewhere": "PORTABILITY", "To object to its use": "OBJECTION" } } },
  };
}

function breachDrawer(): DrawerSpec {
  return {
    mode: "form", kicker: "Data protection", title: "Record a data breach", sub: "A lost laptop, a list sent to the wrong people, an account someone else used.",
    commitLabel: "Record it", commitDone: "Breach recorded", commitDoneBody: "The 72-hour clock runs from the day you gave.",
    fields: [
      { kind: "area", label: "What happened and whose records", required: true, span: 2 },
      { kind: "text", label: "Day it was found", type: "date", required: true, value: "" },
      { kind: "text", label: "People affected", optional: true },
    ],
    submit: { endpoint: "/api/v1/governance/breaches", method: "POST", map: { "What happened and whose records": "what", "Day it was found": "discoveredOn", "People affected": "affected" } },
  };
}

function decideRequestDrawer(item: { id: string; reference: string; requesterName: string }): DrawerSpec {
  return {
    mode: "form", kicker: item.reference, title: `Answer ${item.requesterName}`, sub: "Record what was done.",
    commitLabel: "Record the answer", commitDone: "Answer recorded", commitDoneBody: "It is on the register.",
    fields: [
      { kind: "choice", label: "Answer", options: ["Responded", "Refused", "Closed"], value: "Responded" },
      { kind: "area", label: "What was done", required: true, span: 2 },
    ],
    submit: { endpoint: `/api/v1/governance/data-subject-requests/${item.id}`, method: "PATCH", map: { Answer: "action", "What was done": "outcome" }, encode: { Answer: { Responded: "RESPOND", Refused: "REFUSE", Closed: "CLOSE" } } },
  };
}

type DsrPayload = {
  breaches: Array<{ id: string; detail: string; foundOn: string; open: boolean; hoursLeft: number | null; resolution: string | null }>;
  stats: { open: number; closestDays: number | null; consentHeld: number; consentTotal: number; incidents: number };
  requests: Array<{
    id: string;
    reference: string;
    kind: string;
    requesterName: string;
    subjectName: string | null;
    status: string;
    receivedOn: string;
    daysLeft: number | null;
    closedOn: string | null;
    outcome: string | null;
    ownerName: string | null;
    ownerRole: string | null;
    fromFamily?: boolean;
  }>;
  retention: Array<{ id: string; dataClass: string; retention: string; basis: string; hostedIn: string }>;
};

const SEVERITY_TONE: Record<string, PanelTone> = {
  NORMAL: "neutral",
  ATTENTION: "attention",
  CRITICAL: "negative",
};

function titleCase(value: string): string {
  return value.toLowerCase().split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

/**
 * A flag is closed by saying what was found, never by a bare click — the
 * resolution is what somebody reads a year later when they ask why this was
 * dismissed.
 */
function flagDrawer(flag: IntegrityPayload["flags"][number]): DrawerSpec {
  const open = flag.status === "OPEN";
  return {
    kicker: titleCase(flag.severity),
    title: flag.monitor,
    sub: open ? `Open for ${flag.ageDays} day${flag.ageDays === 1 ? "" : "s"}` : titleCase(flag.status),
    tone: SEVERITY_TONE[flag.severity] ?? "neutral",
    facts: [
      ["Monitor", flag.monitor],
      ["What was found", flag.detail],
      ["Severity", titleCase(flag.severity)],
      ["Age", `${flag.ageDays} days`],
      ["State", titleCase(flag.status)],
      ...(flag.resolution ? ([["Resolution", flag.resolution]] as PanelFact[]) : []),
      ...(flag.resolvedBy ? ([["Closed by", flag.resolvedBy]] as PanelFact[]) : []),
    ],
    ...(open
      ? {
          mode: "commit" as const,
          commitLabel: "Close this flag",
          commitNote: "A flag raised by the records closes itself when the records are fixed. Closing it by hand records your reason instead.",
          commitDone: "Flag closed",
          commitDoneBody: `${flag.monitor} is no longer open.`,
          submit: {
            endpoint: `/api/v1/governance/integrity/${flag.id}`,
            method: "PATCH" as const,
            body: { action: "RESOLVE" },
            reasonKey: "resolution",
            reasonLabel: "What was found",
            reasonRequired: true,
          },
        }
      : { readOnly: true as const, readOnlyNote: "This flag is closed. The record of why is kept." }),
  };
}

function integrityRows(payload: IntegrityPayload): PanelRow[] {
  const { stats, monitors, flags } = payload;
  const open = flags.filter((flag) => flag.status === "OPEN");

  const cards: KpiCard[] = [
    {
      label: "Open integrity flags",
      value: String(stats.open),
      tone: stats.open ? "attention" : "positive",
    },
    {
      label: "Users without two-factor",
      value: `${stats.noMfa} of ${stats.activeUsers}`,
      tone: stats.noMfa ? "negative" : "positive",
      link: "See users",
      href: "/staff-access/permissions",
    },
    {
      label: "Dormant accounts",
      value: String(stats.dormant),
      tone: stats.dormant ? "attention" : "positive",
    },
    {
      label: "Exports, 30 days",
      value: String(stats.exports30),
    },
  ];

  const monitorRows: TableRow[] = monitors.map((monitor) => ({
    cells: [
      text(monitor.monitor, { strong: true }),
      text(String(monitor.count), { mono: true, tone: monitor.clean ? "neutral" : "negative" }),
      text(monitor.detail),
      pill(monitor.clean ? "Clean" : titleCase(monitor.severity), monitor.clean ? "positive" : SEVERITY_TONE[monitor.severity] ?? "attention"),
    ],
    keywords: monitor.detail,
  }));

  const flagRows: TableRow[] = flags.map((flag) => ({
    cells: [
      nameCell(flag.monitor, flag.detail),
      pill(titleCase(flag.severity), SEVERITY_TONE[flag.severity] ?? "neutral"),
      text(`${flag.ageDays}d`, { mono: true }),
      pill(titleCase(flag.status), flag.status === "OPEN" ? "attention" : "positive"),
      { kind: "action" as const, label: flag.status === "OPEN" ? "Review" : "Open", drawer: flagDrawer(flag) },
    ],
    drawer: flagDrawer(flag),
    keywords: flag.detail,
  }));

  return [
    { cols: "1fr", panels: [{ type: "kpi", title: "What needs attention now", per: 4, cards }] },
    ...(open.length
      ? [
          {
            cols: "1fr",
            panels: [
              {
                type: "note" as const,
                tone: "attention" as PanelTone,
                title: `${open.length} integrity flag${open.length === 1 ? " is" : "s are"} open`,
                body: `${open.map((flag) => flag.detail).join(" ")} Each one was raised by the records themselves, and closes on its own once the records stop matching.`,
              },
            ],
          },
        ]
      : []),
    {
      cols: "1fr",
      panels: [
        {
          type: "table",
          title: "Integrity monitors",
          sub: "Each runs against the records on every read, so a clean monitor is a fact rather than a claim.",
          meta: `${stats.monitors} monitors · ${stats.open} open`,
          head: ["Monitor", "Found", "What was found", "State"],
          rows: monitorRows,
          per: 10,
          empty: "No monitor is configured.",
        },
      ],
    },
    ...(flagRows.length
      ? [
          {
            cols: "1fr",
            panels: [
              {
                type: "table" as const,
                title: "Flags",
                sub: "Raised by a monitor, closed by somebody who says what they found.",
                meta: `${open.length} open · ${flagRows.length - open.length} closed`,
                head: ["Flag", "Severity", "Age", "State", ""],
                rows: flagRows,
                per: 8,
                empty: "Nothing has been flagged.",
              },
            ],
          },
        ]
      : []),
  ];
}

function dsrRows(payload: DsrPayload): PanelRow[] {
  const { stats, requests, retention } = payload;
  const open = requests.filter((item) => item.status === "OPEN");

  const cards: KpiCard[] = [
    {
      label: "Open subject requests",
      value: String(stats.open),
      tone: stats.open ? "attention" : "positive",
    },
    {
      label: "Closest deadline",
      value: stats.closestDays === null ? "—" : `${stats.closestDays} days`,
      tone: stats.closestDays !== null && stats.closestDays <= 7 ? "negative" : "neutral",
    },
    {
      label: "Core consent held",
      value: `${stats.consentHeld} of ${stats.consentTotal}`,
      tone: stats.consentHeld < stats.consentTotal ? "attention" : "positive",
      link: "See consent",
      href: "/parents-guardians/guardians",
    },
    {
      label: "Incidents recorded",
      value: String(stats.incidents),
      tone: stats.incidents ? "negative" : "positive",
    },
  ];

  const requestRows: TableRow[] = requests.map((item) => ({
    // A request logged here is decided here; one a family sent is answered under Parents & Guardians, where the family reads the reply.
    ...(item.status !== "OPEN" ? {} : item.fromFamily ? { href: "/parents-guardians/submissions" } : { drawer: decideRequestDrawer(item) }),
    cells: [
      text(item.reference, { mono: true, strong: true }),
      text(titleCase(item.kind)),
      nameCell(item.requesterName, item.subjectName ?? ""),
      text([item.ownerName, item.ownerRole].filter(Boolean).join(" · ") || "Not assigned"),
      text(
        item.closedOn ? "Closed" : item.daysLeft === null ? "—" : `${item.daysLeft} days`,
        { tone: item.daysLeft !== null && item.daysLeft <= 7 ? "negative" : "neutral" },
      ),
      pill(titleCase(item.status), item.status === "OPEN" ? "attention" : "positive"),
    ],
    keywords: `${item.requesterName} ${item.kind}`,
  }));

  const retentionRows: TableRow[] = retention.map((item) => ({
    cells: [
      text(item.dataClass, { strong: true }),
      text(item.retention),
      text(item.basis),
      text(item.hostedIn),
    ],
    keywords: item.basis,
  }));

  return [
    { cols: "1fr", panels: [{ type: "kpi", title: "The school as data controller", per: 4, cards }] },
    {
      cols: "1fr",
      panels: [
        {
          type: "table",
          title: "Subject requests",
          sub: "Five types, each with a reference, an owner and a response clock.",
          meta: `${open.length} open · statutory response 30 days`,
          head: ["Reference", "Type", "Requester", "Owner", "Days left", "State"],
          rows: requestRows,
          per: 8,
          empty: "No subject request yet. What families send from their portal appears here; log one made in person, by letter or by phone.",
          acts: [{ label: "Log a request", drawer: logRequestDrawer() }],
        },
      ],
    },
    {
      cols: "1fr",
      panels: [
        {
          type: "table",
          title: "Data breaches",
          sub: "The regulator (NDPC) is to be told within 72 hours of one being found.",
          meta: `${payload.breaches.filter((item) => item.open).length} open`,
          head: ["Found", "What happened", "72-hour clock", "State"],
          rows: payload.breaches.map((item): TableRow => ({
            cells: [
              text(formatDay(new Date(item.foundOn), { day: "numeric", month: "short", year: "numeric" }, "en-NG")),
              text(item.detail, { strong: true }),
              text(item.hoursLeft === null ? "—" : item.hoursLeft > 0 ? `${item.hoursLeft} hours left to notify` : `Overdue by ${-item.hoursLeft} hours`, { tone: item.hoursLeft !== null && item.hoursLeft <= 24 ? "negative" : "neutral" }),
              pill(item.open ? "Open" : "Closed", item.open ? "negative" : "positive"),
            ],
          })),
          per: 5,
          empty: "No breach is recorded.",
          acts: [{ label: "Record a breach", drawer: breachDrawer() }],
        },
      ],
    },
    {
      cols: "1fr",
      panels: [
        {
          type: "table",
          title: "Retention schedule",
          sub: "How long the school has decided to keep each class of data, and on what basis. Policy, not enforced by the system.",
          meta: `${retention.length} classes · hosting: ${retention[0]?.hostedIn ?? "Not recorded"}`,
          head: ["Data class", "Retention", "Basis", "Hosted"],
          rows: retentionRows,
          per: 8,
          empty: "No retention rule is configured, so everything is held indefinitely.",
        },
      ],
    },
  ];
}

export async function auditSecurityLiveTab(
  tabSlug: string,
): Promise<TabContent | null | undefined> {
  if (tabSlug === "audit-log") {
    const feed = await apiGet("/api/v1/audit/recent?take=120", observe<AuditFeed>(localContracts["src/lib/modules/live/m15-audit-security.ts#9cef54f5"]));
    if (!feed) return undefined;
    return auditTab(feed);
  }

  if (tabSlug === "integrations") return integrationsTab();

  if (tabSlug === "monitoring") {
    const [payload, integrity] = await Promise.all([
      apiGet("/api/v1/configuration/login-history", observe<{ records: LoginAttempt[] }>(localContracts["src/lib/modules/live/m15-audit-security.ts#5d4467fc"])),
      apiGet("/api/v1/governance/integrity", observe<IntegrityPayload>(localContracts["src/lib/modules/live/m15-audit-security.ts#7ee26e1d"])),
    ]);
    const base = monitoringTab(payload?.records ?? []);
    // The monitors lead: what needs attention now, which is the tab's job. The
    // sign-in history that was already here stays underneath as the evidence.
    return integrity ? { ...base, rows: [...integrityRows(integrity), ...base.rows] } : base;
  }

  if (tabSlug === "data-protection") {
    const [data, register] = await Promise.all([
      apiGet("/api/v1/audit/data-protection", observe<DataProtection>(localContracts["src/lib/modules/live/m15-audit-security.ts#ca7b0dc5"])),
      apiGet("/api/v1/governance/data-subject-requests", observe<DsrPayload>(localContracts["src/lib/modules/live/m15-audit-security.ts#a95b0ee6"])),
    ]);
    if (!data) return undefined;
    const base = dataProtectionTab(data);
    return register
      ? {
          ...base,
          desc: "The school operating its own responsibility as data controller.",
          rows: [...dsrRows(register), ...base.rows],
        }
      : base;
  }

  return undefined;
}
