import { formatDay } from "@/lib/date-format";
import { DEFAULT_LOCALE, LOCALES, LOCALE_NAMES, type Locale } from "@/i18n/locales";
import { DATE_FORMATS, DENSITIES, NOTIFY_ABOUT, NOTIFY_BY, OPEN_ON_CHOICES, QUIET_HOURS, devicePreferencesFrom, type Preferences } from "@/lib/preferences";
import { systemRoleLabels } from "@/lib/permissions/catalog";
import { schoolModules, schoolTemplateReach } from "@/lib/modules/school-modules";
import { roleTemplateFor, visibleModulesForRole } from "@/lib/modules/school-access";
import type { Role, SessionUser } from "@/lib/domain/types";

/**
 * What `GET /api/v1/profile/me` gives us about the person signed in. The page
 * reads it rather than assuming, so a field that is on file shows what is on
 * file — and one that is not says so.
 */
export type MyProfile = {
  preferredName?: string | null;
  phone?: string | null;
  alternateEmail?: string | null;
  mfaEnabled?: boolean | null;
  /** Is a second step required of this person at sign-in, and does a code actually reach them by email. */
  twoStep?: { required: boolean; byEmail: boolean } | null;
  /** The short ID that signs in exactly like the email. */
  userCode?: string | null;
  /** The language chosen for the product (en, yo, ha, ig), if one has been. */
  locale?: string | null;
  /** How the product opens and behaves for this person. */
  preferences?: Preferences | null;
  lastLoginAt?: string | null;
  accountStatus?: string | null;
};
import {
  name as nameCell,
  pill,
  row,
  text,
  type DrawerSpec,
  type ModuleContent,
  type Panel,
  type PanelFact,
  type TabContent,
  type TableRow,
} from "@/lib/modules/panels";

/**
 * "My account" — the personal page every member of staff reaches from the
 * account menu rather than the sidebar. The mockup keeps it outside the sixteen
 * modules: it is about the person, not the school.
 *
 * Everything here is written against the person signed in. Where the product
 * genuinely does not hold a field the mockup shows — a staff ID, a start date,
 * a phone number — it says so rather than inventing one, because this is the
 * page that tells someone what the school holds about them.
 */
export const accountTabs = [
  { slug: "profile", label: "Profile" },
  { slug: "preferences", label: "Preferences" },
  { slug: "security", label: "Security" },
  { slug: "my-activity", label: "My activity" },
] as const;

export const accountPath = "/account/profile";

/** The initials the product shows wherever no photograph exists. */
export function initialsOf(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0]}${parts.at(-1)![0]}`.toUpperCase();
}

export function roleLabelOf(role: Role): string {
  return systemRoleLabels[role]?.name ?? role.replaceAll("_", " ");
}

/* ----------------------------------------------------------------- Profile */

function accessFacts(role: Role): PanelFact[] {
  const template = roleTemplateFor(role);
  // Read the reach the role actually resolves to, not the template's own — an
  // untemplated staff account still reaches the floor every member of staff has.
  const reach = template ? schoolTemplateReach(template) : visibleModulesForRole(role).length;

  return [
    [
      "Modules visible",
      `${reach} of ${schoolModules.length}`,
      "A module you cannot reach is absent from your navigation entirely",
    ],
    [
      "Role template",
      template ?? "No template",
      template ? "Set by the Proprietor in Staff & Access" : "Your access is the floor every member of staff holds",
    ],
    [
      "Sensitive groups",
      "Granted one by one",
      "Never inherited from a role, and every view is logged",
    ],
    [
      "Full-school export",
      role === "SCHOOL_OWNER" || role === "PROPRIETOR" ? "Yes" : "No — the Proprietor holds this alone",
      "It requires re-authentication and a code to the phone on file",
    ],
    ["Where it is set", "Staff & Access · Permissions", "You cannot widen your own access from here"],
  ];
}

/**
 * What My account says of a person's own sign-in protection — the truth of it, not one sentence for everybody. A leader is asked for a code
 * by email at each sign-in; where the school's server cannot send one, they are let in with a password alone, and are told so, and told what
 * to do about it.
 */
function twoFactorNote(profile: MyProfile): Panel {
  const acts = [{ label: "Enable two-factor", href: "/account/security" }, { label: "Why this matters", href: "/audit-security/monitoring" }];
  if (profile.mfaEnabled) {
    return { type: "note", tone: "positive", title: "Two-factor authentication is on", body: "Your authenticator app confirms each sign-in, as well as your password.", acts: [{ label: "Manage two-factor", href: "/account/security" }] };
  }
  const step = profile.twoStep;
  if (step?.required && step.byEmail) {
    return {
      type: "note", tone: "positive", title: "A code confirms every sign-in",
      body: "Your role needs a second step, so a one-time code is sent to your email each time you sign in. An authenticator app is stronger still, and works if the email is slow.",
      acts: [{ label: "Add an authenticator app", href: "/account/security" }],
    };
  }
  if (step?.required) {
    return {
      type: "note", tone: "attention", title: "Your role needs a second step, but none is protecting you yet",
      body: "This school's server cannot send email codes, so you are being let in with a password alone. You can approve results, waivers and record changes: turn on an authenticator app now so a second step is asked of you.",
      acts,
    };
  }
  return {
    type: "note", tone: "attention", title: "Two-factor authentication is not enabled on your account",
    body: "You can approve results, waivers and record changes. An account that can do those things should need a second factor to sign in.",
    acts,
  };
}

function profileTab(session: SessionUser, schoolName: string, profile: MyProfile): TabContent {
  const role = roleLabelOf(session.role);

  const saveDetails: DrawerSpec = {
    mode: "commit",
    kicker: "Your details",
    title: "Save your details",
    sub: "The name here is the name that appears beside every action you take.",
    facts: [
      ["Full name", session.name, "Beside every action you take, and on the audit log"],
      ["Email", session.email],
      ["Role", role, "Changed by the Proprietor in Staff & Access, not here"],
      ["Audited", "Yes", "A change to your name or phone number is written to the audit log"],
    ],
    commitLabel: "Save changes",
    commitDone: "Your details saved",
    commitDoneBody: "The change is on the audit log, against your name.",
  };

  const uploadPhotograph: DrawerSpec = {
    mode: "commit",
    kicker: "Appearance",
    title: "Upload a photograph",
    sub: "It replaces your initials everywhere your name appears.",
    facts: [
      ["Current", `Initials · ${initialsOf(session.name)}`, "No photograph on file"],
      ["Where it appears", "Beside your name, in every list and every log entry"],
      ["Format", "JPEG or PNG, square, at least 200px"],
      ["Who can see it", "Anyone in the school who can see your name"],
    ],
    commitLabel: "Upload",
    commitDone: "Photograph saved",
    commitDoneBody: "It replaces your initials everywhere your name appears.",
  };

  return {
    title: session.name,
    desc: `${role} · ${session.email} · ${schoolName}`,
    primary: { label: "Save changes", drawer: saveDetails },
    rows: [
      row("1fr", [
        {
          type: "form",
          title: "Your details",
          sub: "The name here is the name that appears beside every action you take.",
          meta: "Some fields are set by the school and cannot be changed here",
          fields: [
            {
              kind: "static",
              label: "Full name",
              value: session.name,
              span: 2,
              hint: "Set by the school in Staff & Access — it is the name on every document you sign.",
            },
            {
              kind: "text",
              label: "Preferred name",
              value: profile.preferredName ?? "",
              placeholder: "Not set",
              hint: "Once set, this is the name shown beside your actions in place of your full name.",
            },
            {
              kind: "static",
              label: "Role",
              value: role,
              hint: "Changed by the Proprietor in Staff & Access.",
            },
            {
              kind: "static",
              label: "User ID",
              value: profile.userCode ?? "Not issued yet",
              hint: "Type it in place of your email at sign-in, with your password. It never changes, and it stays yours if you move school. Your staff number is your school's own number and is not used to sign in.",
            },
            {
              kind: "static",
              label: "Account reference",
              value: session.userId,
              hint: "Permanent — it is how the audit log names you. It is not a sign-in.",
            },
            {
              kind: "text",
              label: "Phone number",
              value: profile.phone ?? "",
              placeholder: "Not on file",
              required: true,
              hint: profile.phone
                ? "Also your two-factor number."
                : "Also your two-factor number — add one before enabling it.",
            },
            {
              kind: "static",
              label: "Email",
              value: session.email,
              hint: "Your sign-in address. The school changes it, so a login is never silently reassigned.",
            },
            {
              kind: "text",
              label: "Alternate email",
              value: profile.alternateEmail ?? "",
              placeholder: "Not on file",
              hint: "Where the school writes if your main address bounces.",
            },
            { kind: "static", label: "School", value: schoolName },
            {
              kind: "area",
              label: "Signature block on documents",
              span: 2,
              value: `${session.name} · ${role} · ${schoolName}`,
              hint: "Printed beneath your signature on report cards and letters.",
            },
          ],
          submit: {
            endpoint: "/api/v1/profile/me",
            method: "PATCH",
            map: {
              "Preferred name": "preferredName",
              "Phone number": "phone",
              "Alternate email": "alternateEmail",
            },
            done: "Saved. The change is on the audit log against your name.",
          },
          formNote: "Changes to your phone number are written to the audit log.",
          actions: [
            { label: "What is saved", drawer: saveDetails },
            { label: "Save changes", primary: true },
          ],
        },
      ]),
      row("1fr 1.15fr", [
        {
          type: "facts",
          title: "Your access",
          tag: role,
          tagTone: "positive",
          sub: "What you can reach, in plain words.",
          per: 2,
          acts: [{ label: "See it in Permissions", href: "/staff-access/permissions" }],
          facts: accessFacts(session.role),
        },
        {
          type: "form",
          title: "Photograph and appearance",
          sub: "Your initials are used wherever no photograph exists.",
          per: 1,
          fields: [
            {
              kind: "static",
              label: "Current",
              value: `Initials · ${initialsOf(session.name)}`,
              hint: "No photograph on file.",
            },
            { kind: "choice", label: "Show me as", value: "Initials", options: ["Initials", "Photograph"] },
            {
              kind: "toggle",
              label: "Show my role beside my name in the top bar",
              on: true,
              onLabel: "Shown",
              offLabel: "Hidden",
            },
          ],
          actions: [
            { label: "Upload a photograph", drawer: uploadPhotograph },
            { label: "Save", primary: true },
          ],
        },
      ]),
      row("1fr", [twoFactorNote(profile)]),
    ],
  };
}

/* ------------------------------------------------------------- Preferences */

/** The words on the account page that are put into the person's language by the page that draws it. */
export type AccountWords = { language: string; languageSub: string; languageHint: string; saved: string; save: string };

/**
 * The Language form: the same panel for staff, students and parents, saved to the person's own account.
 *
 * Where the school's build has only English switched on there is nothing to choose, so it does not
 * pretend otherwise: a one-option picker over a hint naming three other languages read as though they
 * could be picked and did nothing, which is what QA reported as "choosing Hausa changes nothing". It
 * states the language instead, and the hint below still says which languages are coming.
 */
export function languagePanel(profile: Pick<MyProfile, "locale">, words: AccountWords): Panel {
  const current = LOCALE_NAMES[(LOCALES as readonly string[]).includes(profile.locale ?? "") ? (profile.locale as Locale) : DEFAULT_LOCALE];
  if (LOCALES.length < 2) {
    return {
      type: "form",
      title: words.language,
      sub: words.languageSub,
      per: 1,
      fields: [{ kind: "static", label: words.language, value: current, hint: words.languageHint }],
    };
  }
  return {
    type: "form",
    title: words.language,
    sub: words.languageSub,
    per: 1,
    fields: [
      {
        kind: "select",
        label: words.language,
        value: current,
        options: LOCALES.map((code) => LOCALE_NAMES[code]),
        hint: words.languageHint,
      },
    ],
    submit: { endpoint: "/api/v1/profile/me", method: "PATCH", map: { [words.language]: "locale" }, done: words.saved, refreshAfter: true },
    actions: [{ label: words.save, primary: true }],
  };
}

function preferencesTab(session: SessionUser, schoolName: string, profile: MyProfile, words: AccountWords): TabContent {
  const saved = profile.preferences ?? {};
  const device = devicePreferencesFrom(saved);
  const submit = (map: Record<string, string>, done: string, refreshAfter = false) => ({ endpoint: "/api/v1/profile/me", method: "PATCH" as const, map, done, refreshAfter });

  return {
    title: "Preferences",
    desc: `How the product opens for you · ${session.name} · ${schoolName}`,
    rows: [
      row("1fr", [languagePanel(profile, words)]),
      row("1.35fr 1fr", [
        {
          type: "form",
          title: "How the product opens for you",
          sub: "These change your own experience only — never anyone else's. They are saved to your account and follow you onto any device you sign in from.",
          fields: [
            {
              kind: "select",
              label: "Open on",
              value: saved.openOn ?? OPEN_ON_CHOICES[0],
              options: [...OPEN_ON_CHOICES],
              hint: "Where you land when you sign in — if your role cannot see that page, you land where you always have.",
            },
            {
              kind: "choice",
              label: "Density",
              value: device.density,
              options: [...DENSITIES],
              hint: "Compact fits more rows on a screen; comfortable gives tables and lists more room and is easier on a projector.",
            },
            {
              kind: "select",
              label: "Date format",
              value: device.dateFormat,
              options: [...DATE_FORMATS],
              hint: "How every date in the product is written for you — shown here as the same day, 4 September 2026. The second form reads day first, the third month first.",
            },
            {
              kind: "toggle",
              label: "Confirm before I leave an unsaved screen",
              on: device.confirmLeave,
              onLabel: "Always confirm",
              offLabel: "Leave without asking",
            },
            {
              kind: "toggle",
              label: "Keep my work on this device when offline",
              on: device.keepOffline,
              onLabel: "Kept on this device",
              offLabel: "Do not keep",
            },
          ],
          submit: submit(
            {
              "Open on": "preferences.openOn",
              Density: "preferences.density",
              "Date format": "preferences.dateFormat",
              "Confirm before I leave an unsaved screen": "preferences.confirmLeave",
              "Keep my work on this device when offline": "preferences.keepOffline",
            },
            "Saved to your account.",
            true,
          ),
          formNote: "A register or scores typed while offline are kept on the device until you are connected again — switch that off and offline writes are refused instead.",
          actions: [{ label: "Save preferences", primary: true }],
        },
        {
          type: "form",
          title: "What reaches me",
          sub: "Which of the school's notifications come to you, and how.",
          per: 1,
          fields: [
            {
              kind: "checks",
              label: "Notify me about",
              options: [...NOTIFY_ABOUT],
              checked: saved.notifyAbout ?? NOTIFY_ABOUT.slice(0, 4),
            },
            {
              kind: "checks",
              label: "By",
              options: [...NOTIFY_BY],
              checked: saved.notifyBy ?? ["In-app", "Email"],
              row: true,
            },
            {
              kind: "select",
              label: "Quiet hours",
              value: (saved.quietHours ?? QUIET_HOURS[1]).replace(/ WAT$/, ""),
              options: [...QUIET_HOURS],
              hint: "On your school’s clock. Emergency broadcasts ignore quiet hours, by design.",
            },
          ],
          submit: submit({ "Notify me about": "preferences.notifyAbout", By: "preferences.notifyBy", "Quiet hours": "preferences.quietHours" }, "Saved to your account."),
          formNote:
            "Saved against your account. Notices you unticked are left out of your bell and are not emailed or texted; a message that would reach you inside your quiet hours waits until they end. Emergencies and safeguarding alerts always reach you, and a notice the product cannot place in one of these kinds is always delivered.",
          formNoteTone: undefined,
          actions: [{ label: "Save", primary: true }],
        },
      ]),
    ],
  };
}

/* ---------------------------------------------------------------- Security */

/** What the server holds about this account: where it is signed in, and when the password last changed. */
export type MyAccess = {
  passwordChangedAt: string | null;
  accountCreatedAt: string | null;
  failedSignIns: number;
  sessions: Array<{ id: string; device: string; where: string; lastActiveAt: string; startedAt: string; current: boolean }>;
};

export type MyActivity = {
  since: string;
  counts: Record<string, number>;
  entries: Array<{ id: string; at: string; action: string; entity: string; summary: string | null; reason: string | null }>;
};

const when = (iso: string) => formatDay(new Date(iso), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" });
const daysAgo = (iso: string) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));

function securityTab(session: SessionUser, schoolName: string, profile: MyProfile, access: MyAccess | null): TabContent {
  const sessions = access?.sessions ?? [];
  const otherSessions = sessions.filter((entry) => !entry.current).length;
  // Never changed is said as never changed — not as an age somebody made up.
  const changed = !access ? "Not available" : access.passwordChangedAt ? (daysAgo(access.passwordChangedAt) === 0 ? "Today" : `${daysAgo(access.passwordChangedAt)} days ago`) : "Not since the account was made";
  const changePassword: DrawerSpec = {
    mode: "commit",
    kicker: "Security",
    title: "Change your password",
    sub: "You are signed out of every other device when it changes.",
    facts: [
      ["New password", "Eight characters or more", "And not one you have used here before"],
      ["Other sessions", `${otherSessions} signed out`, "This device stays signed in"],
      ["Unsynced work", "Kept on those devices", "It syncs when they sign in again"],
      ["Last changed", changed],
    ],
    commitLabel: "Update password",
    commitDone: "Password updated",
    commitDoneBody: `Your other ${otherSessions} sessions were signed out. Nothing unsynced was lost.`,
  };

  const enableTwoFactor: DrawerSpec = {
    mode: "commit",
    kicker: "Security",
    title: "Require a code at every sign-in",
    sub: "A second factor for an account that can approve results and waivers.",
    tone: "attention",
    facts: [
      [
        "Code goes to",
        profile.phone ?? "The phone number on your profile",
        profile.phone ? "" : "There is none on file yet — add one first",
      ],
      ["At every sign-in", "Yes", "On every device, including this one"],
      ["Recovery codes", "Ten, shown once", "Keep them somewhere the school can reach"],
      ["Why it matters", "You can approve results, waivers and record changes"],
    ],
    commitLabel: "Enable two-factor",
    commitDone: "Two-factor enabled",
    commitDoneBody: "You will be asked for a code at your next sign-in. Your recovery codes are shown once.",
  };

  return {
    title: "Security",
    desc: `Your password, your second factor and where you are signed in · ${session.name} · ${schoolName}`,
    primary: { label: "Change password", drawer: changePassword },
    launchers: [{ label: "Enable two-factor", drawer: enableTwoFactor }],
    rows: [
      row("1fr", [
        {
          type: "kpi",
          per: 4,
          cards: [
            {
              label: "Two-factor",
              value: profile.mfaEnabled ? "Enabled" : profile.twoStep?.required && profile.twoStep.byEmail ? "Code by email" : "Not enabled",
              tone: profile.mfaEnabled || (profile.twoStep?.required && profile.twoStep.byEmail) ? "positive" : "negative",
              link: profile.mfaEnabled ? undefined : "Enable it",
              drawer: profile.mfaEnabled ? undefined : enableTwoFactor,
            },
            {
              label: "Password last changed",
              value: changed,
              link: "Change it",
              drawer: changePassword,
            },
            {
              label: "Active sessions",
              value: access ? String(sessions.length) : "—",
            },
            {
              label: "Failed sign-ins · 30 days",
              value: access ? String(access.failedSignIns) : "—",
              tone: access?.failedSignIns ? "attention" : "positive",
            },
          ],
        },
      ]),
      row("1fr 1.15fr", [
        {
          type: "form",
          title: "Change your password",
          sub: "You are signed out of every other device when it changes.",
          per: 1,
          fields: [
            {
              kind: "text",
              type: "password",
              label: "Current password",
              value: "",
              required: true,
              placeholder: "Enter your current password",
            },
            {
              kind: "text",
              type: "password",
              label: "New password",
              value: "",
              required: true,
              placeholder: "At least 8 characters",
              hint: "Eight characters or more, and not one you have used here before.",
            },
            {
              kind: "text",
              type: "password",
              label: "Confirm new password",
              value: "",
              required: true,
              placeholder: "Type it again",
            },
            {
              kind: "toggle",
              label: "Require a code from my phone at every sign-in",
              on: Boolean(profile.mfaEnabled),
              onLabel: "Two-factor on",
              offLabel: "Two-factor off",
            },
          ],
          submit: {
            endpoint: "/api/v1/profile/me/password",
            method: "PATCH",
            map: {
              "Current password": "currentPassword",
              "New password": "newPassword",
            },
            done: "Password changed. Your other sessions were signed out.",
            clearOnSuccess: ["Current password", "New password", "Confirm new password"],
          },
          formNote: `Changing this signs out your other ${otherSessions} sessions.`,
          actions: [
            { label: "What happens", drawer: changePassword },
            { label: "Update password", primary: true },
          ],
        },
        {
          type: "table",
          title: "Where you are signed in",
          sub: "Any other session can be ended from here.",
          meta: access ? `${sessions.length} ${sessions.length === 1 ? "session" : "sessions"}` : "Not available just now",
          noun: "session",
          nounPlural: "sessions",
          head: ["Device", "Where", "Last active", "State", ""],
          empty: "No session to show.",
          rows: sessions.map(
            (entry): TableRow => ({
              cells: [
                nameCell(entry.device, `Signed in ${when(entry.startedAt)}`, { avatar: false }),
                text(entry.where),
                text(when(entry.lastActiveAt)),
                pill(entry.current ? "This device" : "Active", entry.current ? "positive" : "neutral"),
                entry.current
                  ? text("—")
                  : {
                      kind: "action",
                      label: "End",
                      drawer: {
                        mode: "commit",
                        kicker: "Security",
                        title: `End the session on ${entry.device}`,
                        sub: `Last active ${when(entry.lastActiveAt)}.`,
                        facts: [["Device", entry.device], ["Where", entry.where], ["Effect", "That device is signed out at once"]],
                        commitLabel: "End the session",
                        commitDone: "Session ended",
                        commitDoneBody: `${entry.device} is signed out.`,
                        submit: { endpoint: `/api/v1/profile/me/sessions/${entry.id}/revoke`, method: "POST" },
                      },
                    },
              ],
              keywords: entry.device,
            }),
          ),
        },
      ]),
    ],
  };
}

/* ------------------------------------------------------------- My activity */

const CATEGORY: Record<string, string> = { LOGIN: "Sign-ins", EXPORT: "Exports", APPROVE: "Decisions", REJECT: "Decisions", PAYMENT: "Money", CREATE: "Changes", UPDATE: "Changes", DELETE: "Changes", SETTINGS_UPDATE: "Changes", RESET_PASSWORD: "Access", SUSPEND: "Access", ACTIVATE: "Access" };
const spaced = (value: string) => value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase();
const sentence = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

function myActivityTab(session: SessionUser, schoolName: string, activity: MyActivity | null): TabContent {
  const count = (...actions: string[]) => (activity ? String(actions.reduce((sum, action) => sum + (activity.counts[action] ?? 0), 0)) : "—");
  const entries = (activity?.entries ?? []).map((entry) => ({
    when: when(entry.at),
    action: entry.action === "LOGIN" ? "Signed in" : entry.summary ?? sentence(`${spaced(entry.action)} · ${spaced(entry.entity)}`),
    detail: entry.reason ?? sentence(spaced(entry.entity)),
    category: CATEGORY[entry.action] ?? "Changes",
  }));
  const categories = Array.from(new Set(entries.map((entry) => entry.category)));
  return {
    title: "My activity",
    desc: `Your own slice of the audit log · ${session.name} · ${schoolName}`,
    rows: [
      row("1fr", [
        {
          type: "kpi",
          title: "Last 90 days",
          per: 4,
          cards: [
            { label: "Sign-ins", value: count("LOGIN") },
            { label: "Changes made", value: count("CREATE", "UPDATE", "DELETE", "SETTINGS_UPDATE") },
            { label: "Decisions", value: count("APPROVE", "REJECT") },
            { label: "Exports taken", value: count("EXPORT") },
          ],
        },
      ]),
      row("1fr", [
        {
          type: "table",
          title: "What you have done",
          sub: "Your own slice of the audit log — the same entries anyone reviewing you would see.",
          meta: activity ? "Read-only · the latest 200" : "Not available just now",
          search: "Search your own activity",
          noun: "entry",
          nounPlural: "entries",
          per: 8,
          empty: "Nothing is recorded against your account yet.",
          filters: [{ label: "Category", value: "All", options: ["All", ...categories], column: 3 }],
          head: ["When", "Action", "Detail", "Category"],
          rows: entries.map(
            (entry): TableRow => ({
              cells: [text(entry.when), text(entry.action, { strong: true }), text(entry.detail), text(entry.category)],
              drawer: {
                kicker: `${entry.category} · ${entry.when}`,
                title: entry.action,
                sub: `${session.name} · ${roleLabelOf(session.role)}.`,
                readOnly: true,
                readOnlyNote: "You cannot edit your own activity, and neither can anyone else. This is the entry a reviewer reads.",
                facts: [["When", entry.when], ["Action", entry.action], ["Detail", entry.detail], ["Category", entry.category]],
              },
              keywords: entry.category,
            }),
          ),
        },
      ]),
      row("1fr", [
        {
          type: "note",
          tone: "sensitive",
          icon: "M7 10.5V8a5 5 0 0 1 10 0v2.5M5.5 10.5h13v9h-13z",
          title: "You cannot edit your own activity, and neither can anyone else",
          body: "This tab exists so you can see what is recorded about you, in the same words a reviewer would read.",
          acts: [{ label: "Open the full audit log", href: "/audit-security/audit-log" }],
        },
      ]),
    ],
  };
}

/** The account page, written against the person signed in. */
export function accountContentFor(
  session: SessionUser,
  schoolName = "your school",
  profile: MyProfile = {},
  words: AccountWords = { language: "Language", languageSub: "", languageHint: "", saved: "Saved to your account.", save: "Save language" },
  record: { access?: MyAccess | null; activity?: MyActivity | null } = {},
): ModuleContent {
  return {
    profile: profileTab(session, schoolName, profile),
    preferences: preferencesTab(session, schoolName, profile, words),
    security: securityTab(session, schoolName, profile, record.access ?? null),
    "my-activity": myActivityTab(session, schoolName, record.activity ?? null),
  };
}
