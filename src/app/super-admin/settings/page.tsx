import { ReferenceList } from "@/components/data-display/reference-list";
import { DetailTabs } from "@/components/data-display/detail-tabs";
import { ModuleHero } from "@/components/data-display/module-hero";
import { StatusBadge } from "@/components/data-display/status-badge";
import { TableCard } from "@/components/data-display/table-card";
import { ResourceActionDialog } from "@/components/forms/resource-action-dialog";
import { apiGet, observe } from "@/lib/api/server";
import { localContracts } from "@/lib/api/local-contracts.zod";
import { SuperAdminInfraMonitoringSchema, SuperAdminSettingsViewSchema } from "@/lib/domain/types.zod";
import type { SuperAdminInfraMonitoring, SuperAdminSettingsView } from "@/lib/domain/types";
import { formatDate } from "@/lib/utils/formatters";
import { ADDRESS_RULE } from "@/lib/domain/reserved-addresses";
import { SCHOOL_STAGES, type SchoolStageKey } from "@/lib/domain/school-stage";

type Policy = {
  trial: { days: number; readOnlyDays: number; lockReminderDays: number };
  dormancy: { watchDays: number; dormantDays: number; noticeDays: number; trialWatchDays: number; trialDormantDays: number; trialNoticeDays: number };
  invoice: { netDays: number; rounding: "NONE" | "NEAREST_NAIRA" | "NEAREST_FIVE" | "NEAREST_TEN"; graceAfterDueDays: number; dueSoonDays: number };
  identity: { platformName: string; supportEmail: string; supportPhone: string; timeZone: string };
  messaging: { quietFrom: string; quietTo: string; quietHoursOn: boolean; dailyCapPerRecipient: number; maxAttempts: number; providerCostSms: number; providerCostSmsInternational: number; providerCostWhatsapp: number; providerCostEmail: number };
};
type LifecycleItem = { schoolId: string; school: string; kind: string; status: string; lastLoginAt: string | null };
type CarrierStatus = { enabled: boolean; carriers: Array<{ channel: string; provider: string; configured: boolean }>; emailMfa: boolean; scheduler: boolean };

const ROUNDING_LABEL: Record<Policy["invoice"]["rounding"], string> = { NONE: "No rounding — to the kobo", NEAREST_NAIRA: "Nearest ₦1", NEAREST_FIVE: "Nearest ₦5", NEAREST_TEN: "Nearest ₦10" };
const LIFECYCLE_LABEL: Record<string, string> = {
  CONCESSION_DUE: "Remind the owner the NGO / mission discount is ending",
  CONCESSION_EXPIRED: "End the discount and return the school to the plan it was on before",
  TRIAL_ENDING: "Remind the owner the trial is ending",
  TRIAL_READ_ONLY: "Make the school read-only (trial ended)",
  TRIAL_LOCK_DUE: "Remind the owner the school will be locked",
  TRIAL_LOCK: "Lock the school (read-only window over)",
  DORMANT_WATCH: "Put on inactivity watch and tell the account manager",
  DORMANT: "Mark dormant and tell the owner",
  RECOVERED: "Clear dormancy — somebody signed in",
  ADDRESS_RELEASE: "Release the web address",
  OVERDUE_GRACE: "Move the school to Grace Period (read-only) — an invoice is unpaid past its due date",
  INVOICE_DUE_SOON: "Remind the owner an invoice is about to fall due",
};

const loadPolicy = () => apiGet("/api/super-admin/platform-policy", observe<Policy>(localContracts["src/app/super-admin/settings/page.tsx#bb9cf141"]));

function integrationStatusTone(status: string): "success" | "warning" | "danger" | "neutral" {
  if (status === "HEALTHY") return "success";
  if (status === "WARNING" || status === "PARTIAL") return "warning";
  if (status === "CRITICAL") return "danger";
  return "neutral";
}

function tabHref(tab: string) {
  return tab === "platform" ? "/super-admin/settings" : `/super-admin/settings?tab=${tab}`;
}

export default async function SuperAdminSettingsPage({ searchParams }: { searchParams?: Promise<{ tab?: string }> }) {
  const { tab: rawTab } = searchParams ? await searchParams : {};
  const validTabs = new Set(["platform", "defaults", "notifications", "security", "integrations"]);
  const tab = rawTab && validTabs.has(rawTab) ? rawTab : "platform";

  const tabs = [
    { label: "Platform", href: tabHref("platform"), active: tab === "platform" },
    { label: "School Defaults", href: tabHref("defaults"), active: tab === "defaults" },
    { label: "Notifications", href: tabHref("notifications"), active: tab === "notifications" },
    { label: "Security", href: tabHref("security"), active: tab === "security" },
    { label: "Integrations", href: tabHref("integrations"), active: tab === "integrations" }
  ];

  return (
    <div className="grid gap-[14px]">
      <ModuleHero
        eyebrow="SETTINGS"
        title="Settings"
        description="How the platform behaves by default, before any school changes anything."
      />

      <DetailTabs tabs={tabs} />

      {tab === "platform" ? <PlatformTab /> : null}
      {tab === "defaults" ? <DefaultsTab /> : null}
      {tab === "notifications" ? <NotificationsTab /> : null}
      {tab === "security" ? <SecurityTab /> : null}
      {tab === "integrations" ? <IntegrationsTab /> : null}
    </div>
  );
}

async function PlatformTab() {
  const [usage, settings, policy, lifecycle, carriers, library, fx] = await Promise.all([
    apiGet("/api/super-admin/student-portal/usage", observe<{ rows: Array<{ schoolId: string; school: string; status: string; enabled: boolean; students: number; withAccount: number; everSignedIn: number; active: number }>; totals: { students: number; withAccount: number; everSignedIn: number; active: number } }>(localContracts["src/app/super-admin/settings/page.tsx#2c4cfc8d"])).catch(() => null),
    apiGet("/api/super-admin/settings", observe<SuperAdminSettingsView>(SuperAdminSettingsViewSchema)),
    loadPolicy(),
    apiGet("/api/super-admin/lifecycle/preview", observe<LifecycleItem[]>(localContracts["src/app/super-admin/settings/page.tsx#e1dedcad"])).catch(() => [] as LifecycleItem[]),
    apiGet("/api/super-admin/delivery-carriers", observe<CarrierStatus>(localContracts["src/app/super-admin/settings/page.tsx#4fb2a85a"])),
    apiGet("/api/super-admin/config-library", observe<{ profiles: Array<{ country: string; isLive: boolean }> }>(localContracts["src/app/super-admin/settings/page.tsx#ce0eb49f"])).catch(() => ({ profiles: [] })),
    apiGet("/api/super-admin/billing-extras/currencies", observe<{ anchor: "NGN" | "USD"; source: string; ratesFor: string; shockPercent: number; refreshConfigured: boolean; rates: { usd: number }; pending: { moved: string } | null }>(localContracts["src/app/super-admin/settings/page.tsx#d87d35ac"])).catch(() => null)
  ]);
  const openCountries = library.profiles.filter((profile) => profile.isLive).map((profile) => profile.country);

  return (
    <section className="grid gap-[14px]">
      <ReferenceList
        title="What this page is"
        sub="Platform-wide defaults. Everything here is what a school gets before it has decided anything of its own — and every school can override most of it."
        items={[
          { label: "A default is not a rule", detail: "Change one and only new schools follow it. Nobody's existing configuration moves.", tone: "good" },
          { label: "Nothing here reaches a school's own data", detail: "These are our settings, not theirs. No control on this page can edit what a school has configured.", tone: "bad" },
          { label: "Every change is logged", detail: "Who changed a setting and when, with the new values recorded — written to the audit log the moment you save.", tone: "good" }
        ]}
      />

      <TableCard
        title="Platform identity"
        description="The things that appear in front of a school or a parent and should almost never change. The name and contact are on every email the platform sends."
        items={[
          { setting: "Platform name", value: policy.identity.platformName, by: "Super Admin" },
          { setting: "Maintenance mode", value: settings.maintenanceMode ? "On — school sign-ins are blocked and schools already in can only read" : "Off", by: "Super Admin" },
          { setting: "Platform announcement", value: settings.platformAnnouncement || "None — shown at the top of every school page when set", by: "Super Admin" },
          { setting: "School web address", value: `Chosen at signup, ${ADDRESS_RULE.charAt(0).toLowerCase()}${ADDRESS_RULE.slice(1).replace(/\.$/, "")}; permanent from the minute it is created`, by: "Fixed" },
          { setting: "Back-office address", value: "Wherever this console is deployed — set at deployment, not here", by: "Fixed" },
          { setting: "Support email shown to schools", value: policy.identity.supportEmail || "Not set — emails carry the platform name only", by: "Super Admin" },
          { setting: "Support phone shown to schools", value: policy.identity.supportPhone || "Not set", by: "Super Admin" },
          { setting: "Platform time zone", value: `${policy.identity.timeZone} — for the platform’s own clocks only`, by: "Super Admin" },
          { setting: "Countries open for signup", value: openCountries.length ? openCountries.join(", ") : "None live — open a country in Curriculum & Academics → Country Settings", by: "Country Settings" }
        ]}
        actions={
          <div className="flex items-center gap-2">
            <ResourceActionDialog
            triggerLabel="Edit"
            title="Platform identity"
            description="Changing these never moves a school that already exists. The change is written to the audit log."
            endpoint="/api/super-admin/platform-policy"
            method="PUT"
            variant="secondary"
            submitLabel="Save"
            fields={[
              { name: "identity_platformName", label: "Platform name", defaultValue: policy.identity.platformName },
              { name: "identity_supportEmail", label: "Support email", type: "email", defaultValue: policy.identity.supportEmail },
              { name: "identity_supportPhone", label: "Support phone", defaultValue: policy.identity.supportPhone },
              { name: "identity_timeZone", label: "Platform time zone (IANA name)", defaultValue: policy.identity.timeZone, placeholder: "Africa/Lagos" }
            ]}
          />
            <ResourceActionDialog
              triggerLabel="Update platform message"
              title="Platform announcement"
              description="Publish a message for school administrators and control maintenance mode."
              endpoint="/api/super-admin/settings"
              method="PATCH"
              variant="secondary"
              submitLabel="Publish settings"
              confirmLabel="Confirm Settings"
              fields={[
                { name: "maintenanceMode", label: "Maintenance mode", type: "switch", on: Boolean(settings.maintenanceMode), note: "New school sign-ins are blocked, and schools already signed in can read but not change records, until it is switched off", section: "State" },
                { name: "platformAnnouncement", label: "Platform announcement", type: "textarea", defaultValue: settings.platformAnnouncement ?? "", section: "Message to school administrators" }
              ]}
          />
          </div>
        }
        footnote="A school’s web address is permanent from the minute it is created. Opening a country in Country Settings is what lets a school there sign up."
        pageSize={false}
        getRowKey={(item) => item.setting}
        columns={[
          { key: "setting", header: "Setting", render: (item) => <span className="font-bold text-(--color-text-primary)">{item.setting}</span> },
          { key: "value", header: "Value", render: (item) => <span className="text-(--color-text-secondary)">{item.value}</span> },
          { key: "by", header: "Changeable by", render: (item) => <span className="inline-flex items-center rounded-full px-[9px] py-[3px] text-[11px] font-bold" style={{ background: "var(--color-bg-subtle)", color: "var(--color-text-muted)" }}>{item.by}</span> }
        ]}
      />

      <section className="grid items-start gap-[14px] lg:grid-cols-[1.2fr_1fr]">
        <TableCard
          title="Pricing and currency"
          description={fx?.anchor === "USD" ? "Plans are priced in US dollars; every naira figure is derived from the rate fixed for the term. Manage it on Plans & Features → Plans." : "Plans are priced in naira. Author them in US dollars on Plans & Features → Plans to have every local figure follow one rate."}
          items={[
            { setting: "Pricing currency", value: fx?.anchor === "USD" ? "USD — authored once per plan" : "NGN — authored directly in naira", state: "Set by Super Admin" },
            { setting: "Rate source", value: fx?.source ? fx.source : fx?.refreshConfigured ? "A rate provider is set up; fetched at term start" : "Entered by hand — no rate provider is connected yet", state: fx?.refreshConfigured ? "Automatic" : "Manual" },
            { setting: "Rate refresh", value: fx?.ratesFor ? `Fixed for ${fx.ratesFor}; refreshed at term rollover only, never mid-term` : "No rates fixed yet", state: "Enforced" },
            { setting: "Rounding", value: "Naira prices from dollars are rounded to the nearest 50 kobo; invoices round as set below", state: "Enforced" },
            { setting: "Currency shock guard", value: `A move above ${fx?.shockPercent ?? 15}% on any currency is held for Finance to decide${fx?.pending ? ` — ${fx.pending.moved} waiting now` : ""}`, state: "Enforced" },
            { setting: "Invoicing currency", value: "The school’s own, always", state: "Enforced" }
          ]}
          pageSize={false}
          getRowKey={(item) => item.setting}
          columns={[
            { key: "setting", header: "Setting", render: (item) => <span className="font-bold text-(--color-text-primary)">{item.setting}</span> },
            { key: "value", header: "Value", render: (item) => <span className="text-(--color-text-secondary)">{item.value}</span> },
            { key: "state", header: "State", render: (item) => <span className="text-[11px] text-(--color-text-muted)">{item.state}</span> }
          ]}
        />
        <TableCard
          title="Trial, dormancy and invoice defaults"
          description="Enforced by the lifecycle engine and by every platform invoice. A change applies from the next run; nothing already done is undone."
          items={[
            { setting: "Trial length", value: `${policy.trial.days} calendar days from the day the school starts its trial` },
            { setting: "Read-only window after a trial", value: `${policy.trial.readOnlyDays} days — the school can read and export but not change anything; paying switches editing back on` },
            { setting: "Trial lock", value: `Day ${policy.trial.readOnlyDays} after the trial ends — the school is locked and only support can reopen it. The owner is reminded ${policy.trial.lockReminderDays} days before.` },
            { setting: "Invoice payment terms", value: `Net ${policy.invoice.netDays} — every platform invoice falls due ${policy.invoice.netDays} days after it is raised` },
            { setting: "Grace period after due", value: policy.invoice.graceAfterDueDays === 0 ? "An Active school moves to Grace Period (read-only) the day one of our invoices falls due unpaid; paying switches editing back on." : `An Active school moves to Grace Period (read-only) ${policy.invoice.graceAfterDueDays} day${policy.invoice.graceAfterDueDays === 1 ? "" : "s"} after one of our invoices falls due unpaid; paying switches editing back on.` },
            { setting: "Reminder before an invoice falls due", value: policy.invoice.dueSoonDays === 0 ? "No reminder is sent before the due date." : `The owner is reminded ${policy.invoice.dueSoonDays} day${policy.invoice.dueSoonDays === 1 ? "" : "s"} before one of our invoices falls due unpaid.` },
            { setting: "Dormancy stage 1 — watch", value: `${policy.dormancy.watchDays} days without a sign-in: the account manager is told` },
            { setting: "Dormancy stage 2 — dormant", value: `${policy.dormancy.dormantDays} days without a sign-in: the school is marked dormant and its owner is told when the address will be released` },
            { setting: "Web address release", value: `${policy.dormancy.noticeDays} days after the owner is told, unless somebody signs in. An address is only released when the school has no real student records; while any are on the roll it is held, and a person is told.` },
            { setting: "Dormancy while on trial", value: `Watch at ${policy.dormancy.trialWatchDays} days, dormant at ${policy.dormancy.trialDormantDays} days, address released ${policy.dormancy.trialNoticeDays} days after the notice — a school still on its trial is chased sooner.` }
          ]}
          actions={
            <ResourceActionDialog
              triggerLabel="Edit defaults"
              title="Trial, dormancy and invoice defaults"
              description="Each value is checked against the others before it is saved. The change is written to the audit log with the old and new values."
              endpoint="/api/super-admin/platform-policy"
              method="PUT"
              variant="secondary"
              submitLabel="Save defaults"
              fields={[
                { name: "trial_days", label: "Trial length (days)", type: "number", defaultValue: policy.trial.days, min: 1, max: 120, section: "Trial" },
                { name: "trial_readOnlyDays", label: "Read-only days after the trial", type: "number", defaultValue: policy.trial.readOnlyDays, min: 0, max: 60, section: "Trial" },
                { name: "trial_lockReminderDays", label: "Remind the owner this many days before", type: "number", defaultValue: policy.trial.lockReminderDays, min: 0, max: 30, section: "Trial" },
                { name: "dormancy_watchDays", label: "Inactivity watch after (days)", type: "number", defaultValue: policy.dormancy.watchDays, min: 7, max: 720, section: "Dormancy" },
                { name: "dormancy_dormantDays", label: "Dormant after (days)", type: "number", defaultValue: policy.dormancy.dormantDays, min: 14, max: 1080, section: "Dormancy" },
                { name: "dormancy_noticeDays", label: "Release the address after the notice (days)", type: "number", defaultValue: policy.dormancy.noticeDays, min: 7, max: 365, section: "Dormancy" },
                { name: "dormancy_trialWatchDays", label: "Trial: inactivity watch after (days)", type: "number", defaultValue: policy.dormancy.trialWatchDays, min: 3, max: 720, section: "Dormancy" },
                { name: "dormancy_trialDormantDays", label: "Trial: dormant after (days)", type: "number", defaultValue: policy.dormancy.trialDormantDays, min: 7, max: 1080, section: "Dormancy" },
                { name: "dormancy_trialNoticeDays", label: "Trial: release the address after the notice (days)", type: "number", defaultValue: policy.dormancy.trialNoticeDays, min: 3, max: 365, section: "Dormancy" },
                { name: "invoice_netDays", label: "Invoice terms — Net (days)", type: "number", defaultValue: policy.invoice.netDays, min: 0, max: 90, section: "Invoices" },
                { name: "invoice_graceAfterDueDays", label: "Move to Grace Period after the due date (days)", type: "number", defaultValue: policy.invoice.graceAfterDueDays, min: 0, max: 60, section: "Invoices" },
                { name: "invoice_dueSoonDays", label: "Remind the owner before an invoice falls due (days, 0 = never)", type: "number", defaultValue: policy.invoice.dueSoonDays, min: 0, max: 30, section: "Invoices" },
                { name: "invoice_rounding", label: "Rounding", type: "select", defaultValue: policy.invoice.rounding, options: (Object.keys(ROUNDING_LABEL) as Array<Policy["invoice"]["rounding"]>).map((value) => ({ label: ROUNDING_LABEL[value], value })), section: "Invoices" }
              ]}
            />
          }
          pageSize={false}
          getRowKey={(item) => item.setting}
          columns={[
            { key: "setting", header: "Setting", render: (item) => <span className="font-bold text-(--color-text-primary)">{item.setting}</span> },
            { key: "value", header: "Value", render: (item) => <span className="text-(--color-text-secondary)">{item.value}</span> }
          ]}
          footnote="Data is never deleted at any of these stages. Access narrows and the web address can be released; the records stay."
        />
      </section>

      {usage ? (
        <TableCard
          title="Who is using the student portal"
          description={`${usage.totals.active.toLocaleString("en-NG")} of ${usage.totals.withAccount.toLocaleString("en-NG")} students with an account signed in during the last 30 days; ${usage.totals.everSignedIn.toLocaleString("en-NG")} have signed in at least once.`}
          items={usage.rows}
          pageSize={false}
          getRowKey={(item) => item.schoolId}
          emptyState="No school has students yet."
          columns={[
            { key: "school", header: "School", render: (item) => <span className="font-bold text-(--color-text-primary)">{item.school}</span> },
            { key: "enabled", header: "Portal", render: (item) => <StatusBadge status={item.enabled ? "On" : "Switched off"} tone={item.enabled ? "success" : "danger"} /> },
            { key: "students", header: "Students", render: (item) => item.students.toLocaleString("en-NG") },
            { key: "withAccount", header: "With an account", render: (item) => item.withAccount.toLocaleString("en-NG") },
            { key: "everSignedIn", header: "Ever signed in", render: (item) => `${item.everSignedIn.toLocaleString("en-NG")}${item.withAccount ? ` · ${Math.round((item.everSignedIn / item.withAccount) * 100)}%` : ""}` },
            { key: "active", header: "Last 30 days", render: (item) => `${item.active.toLocaleString("en-NG")}${item.withAccount ? ` · ${Math.round((item.active / item.withAccount) * 100)}%` : ""}` }
          ]}
        />
      ) : null}

      <TableCard
        title="What the lifecycle engine would do now"
        description={`Checked every 30 minutes${carriers.scheduler ? "" : " — the scheduler is switched off on this deployment, so nothing runs by itself"}. Nothing below has happened yet.`}
        items={lifecycle}
        pageSize={false}
        getRowKey={(item) => `${item.schoolId}:${item.kind}`}
        emptyState="Nothing is due. Every school is where its trial and its sign-ins say it should be."
        actions={
          lifecycle.length ? (
            <ResourceActionDialog
              triggerLabel="Run it now"
              title="Run the lifecycle engine"
              description="Applies every action listed. Each one is written to the audit log and tells the school's owner."
              endpoint="/api/super-admin/lifecycle/run"
              method="POST"
              variant="secondary"
              submitLabel="Run now"
              confirmLabel="Apply to every school listed"
              fields={[]}
            />
          ) : undefined
        }
        columns={[
          { key: "school", header: "School", render: (item) => <span className="font-bold text-(--color-text-primary)">{item.school}</span> },
          { key: "status", header: "Status now", render: (item) => <span className="text-[11px] text-(--color-text-muted)">{SCHOOL_STAGES[item.status as SchoolStageKey]?.label ?? item.status.replaceAll("_", " ").toLowerCase()}</span> },
          { key: "kind", header: "What happens", render: (item) => <span className="text-[12px] text-(--color-text-secondary)">{LIFECYCLE_LABEL[item.kind] ?? item.kind}</span> },
          { key: "login", header: "Last sign-in", render: (item) => <span className="text-[11px] text-(--color-text-muted)">{item.lastLoginAt ? formatDate(new Date(item.lastLoginAt)) : "Never"}</span> }
        ]}
      />
    </section>
  );
}

async function DefaultsTab() {
  const rawSettings = await apiGet("/api/super-admin/settings", observe<SuperAdminSettingsView>(SuperAdminSettingsViewSchema));
  type Band = { grade: string; min: number; max: number; remark?: string };
  const settings = { ...rawSettings, defaultGradingScale: (Array.isArray(rawSettings.defaultGradingScale) ? rawSettings.defaultGradingScale : []) as Band[] };

  return (
    <section className="grid gap-[14px]">
      <TableCard
        title="What a new school starts with"
        description="The configuration a school receives at setup. Each one is a starting point the school can change for itself — except where the row says otherwise."
        actions={
          <div className="flex items-center gap-2">
            <ResourceActionDialog
              triggerLabel="Edit grading scale"
              title="Edit a platform default"
              description="A default is what a new school starts with. Changing one never moves a school that has already decided for itself."
              endpoint="/api/super-admin/settings"
              method="PATCH"
              variant="secondary"
              submitLabel="Save default"
              note="Every change here is written to the audit log with the new value."
              impact={{ label: "On saving", rows: [["New schools only", "Nothing that exists today moves"], ["Reversible", "A default is a starting point, not a migration — change it back and new schools follow again"], ["Logged", "The new value, your name and the time"]] }}
              fields={[
                { name: "setting", label: "Setting", type: "static", placeholder: "Default grading scale", section: "What you are changing" },
                { name: "current", label: "Current value", type: "static", placeholder: `${settings.defaultGradingScale.length} bands · ${settings.defaultGradingScale.map((band) => band.grade).join(" · ")}`, section: "What you are changing" },
                { name: "defaultGradingScale", label: "New value — one band per line", type: "textarea", parse: "bands", required: true, defaultValue: settings.defaultGradingScale.map((band) => `${band.grade} | ${band.min}-${band.max} | ${band.remark ?? ""}`).join("\n"), note: "Write each band as: grade | from-to | remark. The bands must cover 0 to 100 with no gap or overlap, or the country’s own scale is used instead.", section: "What you are changing" },
                { name: "newSchools", label: "New schools", type: "static", placeholder: "Every school created after you save", section: "Who it touches" },
                { name: "existing", label: "Existing schools", type: "static", placeholder: "None — each keeps the scale it is on", section: "Who it touches" }
              ]}
            />
            <ResourceActionDialog
              triggerLabel="Edit modules"
              title="Edit a platform default"
              description="Which modules are available platform-wide, on top of each school’s own plan and configuration."
              endpoint="/api/super-admin/settings"
              method="PATCH"
              variant="secondary"
              submitLabel="Save default"
              note="Switching a module off removes it for every school at once. Nothing a school recorded in it is deleted."
              impact={{ label: "On saving", rows: [["Takes effect for every school", "A module switched off disappears from each school’s navigation"], ["Data is kept", "Everything already recorded stays, and returns when the module is switched back on"], ["Logged", "The new set, your name and the time"]] }}
              fields={Object.entries(settings.globalModuleAvailability).map(([module, enabled]) => ({ name: module, object: "globalModuleAvailability", label: module.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase()), type: "switch" as const, on: Boolean(enabled), section: "Which modules are available" }))}
            />
          </div>
        }
        items={[
          { setting: "Curriculum template", value: "The country's own: the Nigerian subject catalogue for Nigeria, a plain international set for every other country — loaded for each section the school runs, with each class offered its own level's subjects", canChange: "Yes", where: "Curriculum & Academics, then the school's own School Configuration" },
          { setting: "Grading scale", value: `${settings.defaultGradingScale.length} bands, ${settings.defaultGradingScale.map((band) => band.grade).join(" · ")} — applied to every new school. If it is not a usable scale (it must cover 0 to 100), the country's own scale is used instead.`, canChange: "Yes", where: "This page — Default grading scale" },
          { setting: "Module availability", value: `${Object.values(settings.globalModuleAvailability).filter(Boolean).length} of ${Object.keys(settings.globalModuleAvailability).length} modules on platform-wide — on top of each school’s own plan`, canChange: "No", where: "This page — Edit modules" },
          { setting: "Report card layout", value: "One platform layout. No per-school template model exists, so nothing is linked at signup.", canChange: "No", where: "Fixed" },
          { setting: "Assessment weights (CA/exam)", value: "Seven components: assignment, classwork, two tests, project and practical at 10 each, and a terminal exam at 40", canChange: "Yes", where: "The school's Score Entry framework" },
          { setting: "Academic calendar", value: "The school year the school is in, September to July in three terms, with the current term set. A sample class marks attendance up to yesterday.", canChange: "Yes", where: "School Configuration → Calendar" },
          { setting: "Notification channels", value: "SMS, email, in-app and WhatsApp (from templates Meta has approved, to people who opted in).", canChange: "Yes", where: "Communication Center" },
          { setting: "Quiet hours", value: "Platform-wide, in the Notifications tab", canChange: "No", where: "This page — Notifications" },
          { setting: "Fee balance on report cards", value: "Not on the card. The report card carries scores, position, attendance, remarks and traits.", canChange: "No", where: "Fixed" },
          { setting: "Class position on report cards", value: "Shown — competition ranking within the arm, from the approved sheets", canChange: "No", where: "Fixed" },
          { setting: "Guardian portal", value: "On from the Premium tier up. A school on a trial has every feature.", canChange: "Yes", where: "Subscription & Billing → Plan" },
          { setting: "Student portal", value: `${settings.globalModuleAvailability.student_portal === false ? "Switched off for every school" : "On for every student account"} — and a school can be switched off on its own page. A student also loses any page whose module is off for the school (attendance, report cards, timetable, messaging).`, canChange: "No", where: "This page — Edit modules, or a school’s own Features" },
          { setting: "Sample class", value: "30 sample students with a marked term, scored subjects and 30 report cards — no guardians, phones or emails, removable in one action", canChange: "Yes — the school removes it", where: "Schools → Provisioning" },
          { setting: "Full account data export", value: "A school's proprietor can request a full export with the password and a code; a Super Admin can also run one for a compliance request", canChange: "Yes", where: "Analytics & Reports · Security & Compliance" },
          { setting: "Audit log", value: "Written platform-wide on every mutating action", canChange: "No", where: "AuditLog — no toggle to hide it from a school exists" }
        ]}
        pageSize={false}
        getRowKey={(item) => item.setting}
        columns={[
          { key: "setting", header: "Setting", render: (item) => <span className="font-bold text-(--color-text-primary)">{item.setting}</span> },
          { key: "value", header: "Default for a new school", render: (item) => <span className="text-(--color-text-secondary)">{item.value}</span> },
          {
            key: "canChange",
            header: "School can change",
            render: (item) => {
              const tone = item.canChange === "Yes"
                ? { bg: "var(--color-success-dim)", fg: "var(--color-success)" }
                : item.canChange === "N/A"
                  ? { bg: "var(--color-bg-subtle)", fg: "var(--color-text-muted)" }
                  : { bg: "var(--color-danger-dim)", fg: "var(--color-danger)" };
              return <span className="inline-flex items-center rounded-full px-[9px] py-[3px] text-[11px] font-bold" style={{ background: tone.bg, color: tone.fg }}>{item.canChange}</span>;
            }
          },
          { key: "where", header: "Where it lives", render: (item) => <span className="text-[11px] text-(--color-text-muted)">{item.where}</span> }
        ]}
        footnote="The last two cannot be switched off by anyone, at any tier, for any reason. A school must always be able to see what was done in its workspace and to take its data with it."
      />
    </section>
  );
}

async function NotificationsTab() {
  const [policy, carriers] = await Promise.all([loadPolicy(), apiGet("/api/super-admin/delivery-carriers", observe<CarrierStatus>(localContracts["src/app/super-admin/settings/page.tsx#4fb2a85a"]))]);
  const m = policy.messaging;
  const carrier = (channel: string) => carriers.carriers.find((entry) => entry.channel === channel);
  return (
    <section className="grid items-start gap-[14px] xl:grid-cols-[1.3fr_1fr]">
      <TableCard
        title="Sending rules"
        description="How the platform behaves when it sends something, above any individual template. Enforced by the delivery worker."
        actions={
          <ResourceActionDialog
            triggerLabel="Edit rules"
            title="Sending rules"
            description="Applies to every school's queued SMS and email from the next delivery run."
            endpoint="/api/super-admin/platform-policy"
            method="PUT"
            variant="secondary"
            submitLabel="Save rules"
            fields={[
              { name: "messaging_quietHoursOn", label: "Quiet hours", type: "switch", on: (String(m.quietHoursOn)) === "true", note: "Hold messages during the quiet window" },
              { name: "messaging_quietFrom", label: "Quiet from (Lagos time)", type: "text", defaultValue: m.quietFrom, placeholder: "21:00" },
              { name: "messaging_quietTo", label: "Quiet until", type: "text", defaultValue: m.quietTo, placeholder: "06:00" },
              { name: "messaging_dailyCapPerRecipient", label: "Daily cap per recipient (0 = none)", type: "number", defaultValue: m.dailyCapPerRecipient, min: 0, max: 100 },
              { name: "messaging_maxAttempts", label: "Attempts before a message is marked failed", type: "number", defaultValue: m.maxAttempts, min: 1, max: 10 }
            ]}
          />
        }
        items={[
          { rule: "Quiet hours", value: m.quietHoursOn ? `Held between ${m.quietFrom} and ${m.quietTo} (Lagos time) and sent when they end` : "Off — messages can send at any time", state: m.quietHoursOn ? "good" : "mute" },
          { rule: "Retry on failure", value: `A message the carrier could not take is retried until it has had ${m.maxAttempts} attempts; one the carrier refuses outright is failed at once, with the carrier's reason`, state: "good" },
          { rule: "Daily cap per recipient", value: m.dailyCapPerRecipient ? `${m.dailyCapPerRecipient} a day to any one address; the rest are held and go the next day` : "None", state: m.dailyCapPerRecipient ? "good" : "mute" },
          { rule: "SMS credits", value: "One credit is taken for each SMS before it is sent and given back if the carrier refuses it; with none left the message is held", state: "good" },
          { rule: "Marketing consent", value: "Checked per recipient at send time, for promotional campaigns only — operational messages bypass it", state: "good" },
          { rule: "Administrative messages", value: "Sent regardless of marketing consent — maintenance, billing, and security notices concern the service a school is paying for", state: "good" },
          { rule: "Third-party commercial messages to parents", value: "Not built — no code path composes or sends one", state: "bad" }
        ]}
        pageSize={false}
        getRowKey={(item) => item.rule}
        columns={[
          { key: "rule", header: "Rule", render: (item) => <span className="font-bold text-(--color-text-primary)">{item.rule}</span> },
          { key: "value", header: "Value", render: (item) => item.value },
          {
            key: "state",
            header: "State",
            render: (item) => {
              const tone = { good: { bg: "var(--color-success-dim)", fg: "var(--color-success)", label: "Enforced" }, warn: { bg: "var(--color-warning-dim)", fg: "var(--color-warning)", label: "Partial" }, bad: { bg: "var(--color-danger-dim)", fg: "var(--color-danger)", label: "Not built" }, mute: { bg: "var(--color-bg-subtle)", fg: "var(--color-text-muted)", label: "Not set" } }[item.state as "good" | "warn" | "bad" | "mute"];
              return <span className="inline-flex items-center rounded-full px-[9px] py-[3px] text-[11px] font-bold" style={{ background: tone.bg, color: tone.fg }}>{tone.label}</span>;
            }
          }
        ]}
        emptyState="No rules recorded."
        footnote="The last row is not a switch that is turned off. There is no code path that sends it, which is why it can be stated as a fact rather than a policy."
      />
      <ReferenceList
        title="Providers in use"
        sub="Read from this deployment's own settings — what is set up to send right now."
        items={[
          { label: "Email", detail: carrier("EMAIL")?.configured ? "Sent over SMTP: signup and sign-in codes, invoices, notices, and the school's own queued mail." : "No mail server is set up on this deployment, so mail is recorded, not sent. An engineer needs to connect the mail server.", tone: carrier("EMAIL")?.configured ? "good" : "bad" },
          { label: "SMS", detail: carrier("SMS")?.configured ? `Sent through ${carrier("SMS")?.provider}. ${carriers.enabled ? "The delivery worker is on." : "The delivery worker is off — queued messages wait until an engineer switches it on."}` : "No SMS carrier is connected on this deployment, so SMS is queued and recorded, not sent.", tone: carrier("SMS")?.configured && carriers.enabled ? "good" : "bad" },
          { label: "WhatsApp Business", detail: carrier("WHATSAPP")?.configured ? `Sent through ${carrier("WHATSAPP")?.provider} as approved templates; delivery and read receipts come back through the webhook at /api/v1/webhooks/whatsapp.` : "Not connected. Set WHATSAPP_TOKEN and WHATSAPP_PHONE_ID (and WHATSAPP_BUSINESS_ID to submit templates, WHATSAPP_VERIFY_TOKEN and WHATSAPP_APP_SECRET for the webhook). Until then nothing is sent on it.", tone: carrier("WHATSAPP")?.configured ? "good" : "bad" },
          { label: "In-app", detail: "Real — its own delivery channel, written to the notification log and read back in the parent, teacher, and student portals' own notification inboxes.", tone: "good" }
        ]}
      />
    </section>
  );
}

async function SecurityTab() {
  const carriers = await apiGet("/api/super-admin/delivery-carriers", observe<CarrierStatus>(localContracts["src/app/super-admin/settings/page.tsx#4fb2a85a"]));
  return (
    <TableCard
      title="Internal security"
      description="Applied to FutureRealm team accounts. What's actually true of this system today, not what's planned."
      items={[
        { requirement: "Two-factor authentication", spec: "Every team account, and every Principal, Proprietor and Bursar, confirms each sign-in with a 6-digit code sent by email — valid 10 minutes, 3 attempts. It applies wherever mail can be delivered; an authenticator-app code is available to anyone from Profile.", state: carriers.emailMfa ? "good" : "warn" },
        { requirement: "Password minimum", spec: "8 characters, and refused if guessable, repeated, a keyboard run, or made from the person's own name, email or school. No breach-list check — it would mean sending part of every password away.", state: "good" },
        { requirement: "Password reuse", spec: "A password cannot repeat any of the last 3", state: "good" },
        { requirement: "Sign-in lockout", spec: "5 failed attempts in 10 minutes lock the account for 15, counted per account whichever way it is typed", state: "good" },
        { requirement: "Password rotation", spec: "None enforced", state: "mute" },
        { requirement: "Session lifetime", spec: "8 hours by default, 30 days if “Trust this device” is checked at login — no idle timeout", state: "warn" },
        { requirement: "Privilege change effect", spec: "A role change, an offboard or a switched-off account ends the session on its next request (checked every few seconds). A fine-grained permission-grid edit is read from the database on each protected request.", state: "bad" },
        { requirement: "Support access to a school", spec: "A 30-minute logged impersonation with a required reason, read-only unless the school has approved otherwise — every write is refused by the session interceptor. The row below covers what approval unlocks.", state: "good" },
        { requirement: "Acting on a school's behalf beyond support access", spec: "Enforced — a support session is read-only by default and every write is refused. To act rather than look, support raises a request into the school's own approvals queue with a reason; a Proprietor, Principal or Owner decides it. The approval is good for one session, expires after 24 hours and cannot be used twice. Safeguarding-restricted, ownership-disputed and address-disputed accounts are refused outright.", state: "good" },
        { requirement: "Reading a student's academic record directly", spec: "Not possible outside the logged impersonation flow above — no platform-level endpoint exposes it", state: "good" },
        { requirement: "Out-of-hours privilege change flagging", spec: "Detected when a Super Admin runs the suspicious-activity scan — not continuous or automatic yet", state: "warn" },
        { requirement: "Audit log", spec: "Append-only in practice — no code path in this system updates or deletes an entry", state: "good" }
      ]}
      pageSize={false}
      getRowKey={(item) => item.requirement}
      columns={[
        { key: "requirement", header: "Requirement", render: (item) => <span className="font-bold text-(--color-text-primary)">{item.requirement}</span> },
        { key: "spec", header: "Specification", render: (item) => <span className="text-[12px] leading-5 text-(--color-text-secondary)">{item.spec}</span> },
        {
          key: "state",
          header: "State",
          render: (item) => {
            const tone = { good: { bg: "var(--color-success-dim)", fg: "var(--color-success)", label: "Enforced" }, warn: { bg: "var(--color-warning-dim)", fg: "var(--color-warning)", label: "Partial" }, bad: { bg: "var(--color-danger-dim)", fg: "var(--color-danger)", label: "Not built" }, mute: { bg: "var(--color-bg-subtle)", fg: "var(--color-text-muted)", label: "By design" } }[item.state as "good" | "warn" | "bad" | "mute"];
            return <span className="inline-flex items-center rounded-full px-[9px] py-[3px] text-[11px] font-bold" style={{ background: tone.bg, color: tone.fg }}>{tone.label}</span>;
          }
        }
      ]}
      emptyState="No requirements recorded."
      footnote="Nothing on this page is adjustable from this screen. A control that can be relaxed under pressure is not a control — these change in code and ship with a release."
    />
  );
}

const integrationPurpose: Record<string, string> = {
  "Transactional email (SMTP)": "All email sent by the platform",
  "SMS": "SMS delivery",
  "WhatsApp Business API": "WhatsApp template messages",
  "Paystack": "Card payments",
  "Flutterwave": "Card payments · secondary",
  "Object storage (S3-compatible)": "Files and source exports"
};

// The health check names a service after whichever provider is wired in — "SMS
// (Termii)" rather than "SMS" — so an exact-key lookup silently lost the purpose
// of any row whose provider is named. Fall back to the longest key the name starts with.
function purposeOf(name: string) {
  if (integrationPurpose[name]) return integrationPurpose[name];
  const key = Object.keys(integrationPurpose)
    .filter((candidate) => name.startsWith(candidate))
    .sort((a, b) => b.length - a.length)[0];
  return key ? integrationPurpose[key] : "—";
}

async function IntegrationsTab() {
  const [monitoring, team] = await Promise.all([
    apiGet("/api/super-admin/system/monitoring", observe<SuperAdminInfraMonitoring>(SuperAdminInfraMonitoringSchema)),
    apiGet("/api/super-admin/internal-team", observe<Array<{ id: string; name: string; role: string; status?: string }>>(localContracts["src/app/super-admin/settings/page.tsx#17f86e65"])).catch(() => [] as Array<{ id: string; name: string; role: string; status?: string }>)
  ]);
  const people = (team ?? []).filter((member) => !member.status || member.status === "ACTIVE").map((member) => ({ label: `${member.name} · ${member.role.replaceAll("_", " ").toLowerCase()}`, value: member.id }));

  return (
    <TableCard
      title="Connected services"
      description="What the platform actually depends on outside itself right now, read live from the same health check Infrastructure uses. Each service has a named owner — the person who is told first and answers for it."
      items={monitoring.integrations}
      pageSize={false}
      getRowKey={(item) => item.name}
      columns={[
        { key: "name", header: "Service", render: (item) => <div><p className="font-bold text-(--color-text-primary)">{item.name}</p><p className="text-[11px] text-(--color-text-muted)">Checked {item.checkFrequency.toLowerCase()}</p></div> },
        { key: "purpose", header: "Purpose", render: (item) => purposeOf(item.name) },
        { key: "onFailure", header: "If it fails", render: (item) => <span className="text-[12px] text-(--color-text-secondary)">{item.onFailure}</span> },
        {
          key: "owner",
          header: "Owner",
          render: (item) => (
            <div className="flex items-center gap-3">
              <span className={item.owner ? "font-semibold text-(--color-text-primary)" : "text-(--color-text-muted)"}>{item.owner ?? "Nobody yet"}</span>
              <ResourceActionDialog
                triggerLabel={item.owner ? "Change" : "Assign"}
                title={`Owner of ${item.name}`}
                description="The person accountable when this service fails — the one the failure answer in this table is addressed to."
                endpoint="/api/super-admin/infra-extras/integration-owners"
                method="POST"
                variant="textAction"
                submitLabel="Save owner"
                fields={[
                  { name: "name", label: "Service", type: "select", defaultValue: item.name, options: [{ label: item.name, value: item.name }], section: "Which service" },
                  { name: "ownerId", label: "Owner", type: "select", defaultValue: item.ownerId ?? "", options: [{ label: "Nobody", value: "" }, ...people], section: "Who answers for it" }
                ]}
              />
            </div>
          )
        },
        { key: "status", header: "State", render: (item) => <StatusBadge status={item.status} tone={integrationStatusTone(item.status)} /> }
      ]}
      emptyState="No integrations recorded."
      footnote="“If it fails” is the column that matters: a dependency whose failure has no stated answer is one nobody has thought through yet."
    />
  );
}
