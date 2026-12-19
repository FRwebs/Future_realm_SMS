import { REACTIVATION_FIELDS } from "@/lib/super-admin/reactivation";
import type { ReactNode } from "react";
import Link from "next/link";

import { ViewTracker } from "@/components/super-admin/view-tracker";

import { DetailTabs } from "@/components/data-display/detail-tabs";
import { StatusBadge } from "@/components/data-display/status-badge";
import { plainWords } from "@/lib/domain/plain-words";
import { SCHOOL_STAGES, STAGE_KEYS, type SchoolStageKey } from "@/lib/domain/school-stage";
import { TableCard } from "@/components/data-display/table-card";
import { ResourceActionDialog } from "@/components/forms/resource-action-dialog";
import { EditSchoolLocation } from "@/components/super-admin/edit-school-location";
import { geoFor } from "@/lib/onboarding/geo";
import { apiGet, apiGetEnvelope, observe } from "@/lib/api/server";
import { SuperAdminSchoolDetailSchema } from "@/lib/domain/types.zod";
import type { SuperAdminSchoolDetail, SuperAdminSchoolGroup } from "@/lib/domain/types";
import { formatDate, formatDateTime } from "@/lib/utils/formatters";

const COUNT_LABELS: Record<string, string> = { users: "User accounts", students: "Active students", staffProfiles: "Staff", guardians: "Guardians", invoices: "Fee invoices", payments: "Fee payments" };

const moduleLabels: Record<string, string> = {
  transport: "Transport",
  library: "Library",
  hostel: "Hostel",
  fees: "Fees",
  "e-learning": "E-learning",
  messaging: "Messaging",
  report_cards: "Report cards",
  student_portal: "Student portal"
};

const statusOptions = STAGE_KEYS.map((key) => ({ label: SCHOOL_STAGES[key].label, value: key }));

/** How each stage reads on a badge. */
const STAGE_TONE: Record<SchoolStageKey, "success" | "warning" | "danger" | "neutral"> = { PROVISIONED: "neutral", TRIAL: "warning", TRIAL_ENDED: "warning", ACTIVE: "success", GRACE_PERIOD: "warning", SUSPENDED: "danger", LOCKED: "danger", DORMANT: "neutral", ARCHIVED: "neutral", DELETED: "danger" };

const planTierOptions = [{ label: "Standard", value: "STANDARD" }, { label: "Premium", value: "PROFESSIONAL" }, { label: "Elite", value: "ENTERPRISE" }];

const actionLabels: Record<string, string> = {
  CREATE: "Created",
  UPDATE: "Updated",
  DELETE: "Deleted",
  LOGIN: "Signed in",
  EXPORT: "Exported",
  APPROVE: "Approved",
  REJECT: "Rejected",
  PAYMENT: "Payment recorded",
  SUSPEND: "Suspended",
  ACTIVATE: "Activated",
  RESET_PASSWORD: "Password reset",
  IMPERSONATE: "Impersonated a user",
  SETTINGS_UPDATE: "Settings updated",
  BILLING_UPDATE: "Billing updated"
};

/** One row per module: some schools carry two spellings of the same key ("e-learning" and "e_learning"). The stored underscore key wins. */
function moduleRows(flags: SuperAdminSchoolDetail["featureFlags"]): Array<[string, boolean]> {
  const rows = new Map<string, boolean>();
  for (const [key, enabled] of Object.entries(flags)) {
    const label = moduleLabels[key.replaceAll("_", "-")] ?? moduleLabels[key] ?? plainWords(key);
    if (!rows.has(label) || key.includes("_")) rows.set(label, Boolean(enabled));
  }
  return [...rows];
}

function actionLabel(action: string) {
  return actionLabels[action] ?? action.charAt(0) + action.slice(1).toLowerCase().replaceAll("_", " ");
}

function initials(name: string) {
  const letters = name
    .replace(/[^A-Za-z ]/g, "")
    .split(" ")
    .filter(Boolean)
    .map((word) => word[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
  return letters || "—";
}

function verificationInfo(school: SuperAdminSchoolDetail): { label: string; tone: "success" | "warning" | "danger" | "neutral" } {
  if (school.verifiedAt) return { label: "Verified", tone: "success" };
  if (school.verificationRejectedAt) return { label: "Rejected", tone: "danger" };
  if (school.flaggedForReviewReason) return { label: "Under review", tone: "warning" };
  return { label: "Not reviewed", tone: "neutral" };
}

function outcomeText(school: SuperAdminSchoolDetail) {
  if (school.verifiedAt) return `Cleared — verified ${formatDate(school.verifiedAt)}`;
  if (school.verificationRejectedAt) return `Rejected — ${school.verificationRejectionReason ?? "no reason recorded"}`;
  if (school.flaggedForReviewReason) return "Open in risk review";
  return "No review required yet";
}

function renewalText(school: SuperAdminSchoolDetail) {
  if (school.status === "TRIAL" && school.trialEndsAt) {
    const days = Math.ceil((new Date(school.trialEndsAt).getTime() - Date.now()) / (24 * 60 * 60 * 1000));
    return days <= 0 ? "Trial ended" : `Trial ends in ${days} day${days === 1 ? "" : "s"}`;
  }
  if (school.billingStatus === "OVERDUE" && school.nextBillingAt) {
    const days = Math.ceil((Date.now() - new Date(school.nextBillingAt).getTime()) / (24 * 60 * 60 * 1000));
    return days > 0 ? `Overdue ${days}d` : "Overdue";
  }
  return school.nextBillingAt ? formatDate(school.nextBillingAt) : "—";
}

function metadataLine(details: unknown): string | null {
  if (!details || typeof details !== "object") return null;
  const entries = Object.entries(details as Record<string, unknown>).filter(
    ([key, value]) => key !== "reason" && value !== null && value !== undefined && value !== ""
  );
  if (entries.length === 0) return null;
  return entries
    .slice(0, 3)
    .map(([key, value]) => `${key.replace(/([A-Z])/g, " $1").toLowerCase()}: ${String(value)}`)
    .join(" · ");
}

function reasonFromDetails(details: unknown): string | null {
  if (!details || typeof details !== "object") return null;
  const reason = (details as Record<string, unknown>).reason ?? (details as Record<string, unknown>).note;
  return typeof reason === "string" ? reason : null;
}

function DetailSection({ title, fields }: { title: string; fields: Array<{ label: string; value: ReactNode }> }) {
  return (
    <div className="overflow-hidden rounded-[14px] border border-(--color-border-default) bg-(--color-bg-surface)">
      <div className="border-b border-(--color-border-muted) px-[16px] py-[11.5px] text-[12px] font-semibold text-(--color-text-primary)">
        {title}
      </div>
      {fields.map((field, index) => (
        <div
          key={field.label}
          className={`flex items-start justify-between gap-4 px-[16px] py-[9px] ${index < fields.length - 1 ? "border-b border-(--color-border-muted)" : ""}`}
        >
          <dt className="shrink-0 text-[11px] text-(--color-text-muted)">{field.label}</dt>
          <dd className="text-right text-[11px] font-semibold text-(--color-text-primary)">{field.value}</dd>
        </div>
      ))}
    </div>
  );
}

function tabHref(schoolId: string, tab: string) {
  return tab === "overview" ? `/super-admin/schools/${schoolId}` : `/super-admin/schools/${schoolId}?tab=${tab}`;
}

function FieldList({ fields }: { fields: Array<{ label: string; value: ReactNode }> }) {
  return (
    <dl className="overflow-hidden rounded-[9px] border border-(--color-border-default)">
      {fields.map((field, index) => (
        <div
          key={field.label}
          className={`flex items-center justify-between gap-4 px-4 py-3 ${index % 2 === 1 ? "bg-(--color-bg-subtle)" : "bg-(--color-bg-surface)"}`}
        >
          <dt className="text-[12px] font-medium text-(--color-text-secondary)">{field.label}</dt>
          <dd className="text-right text-[12px] font-semibold text-(--color-text-primary)">{field.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function TogglePill({ enabled }: { enabled: boolean }) {
  return (
    <span
      className="inline-flex items-center rounded-full px-[9px] py-[3px] text-[11px] font-bold"
      style={{
        background: enabled ? "var(--color-success-dim)" : "var(--color-bg-subtle)",
        color: enabled ? "var(--color-success)" : "var(--color-text-muted)"
      }}
    >
      {enabled ? "Enabled" : "Disabled"}
    </span>
  );
}

export default async function SuperAdminSchoolDetailPage({
  params,
  searchParams
}: {
  params: Promise<{ schoolId: string }>;
  searchParams?: Promise<{ tab?: string }>;
}) {
  const { schoolId } = await params;
  const { tab = "overview" } = searchParams ? await searchParams : {};
  const school = await apiGet(`/api/super-admin/schools/${schoolId}`, observe<SuperAdminSchoolDetail>(SuperAdminSchoolDetailSchema));
  const groupsEnvelope = await apiGetEnvelope<SuperAdminSchoolGroup[]>("/api/super-admin/schools/groups");
  // The team is read so an account manager is picked, not typed: an address with one letter wrong assigns nobody.
  const teamEnvelope = await apiGetEnvelope<Array<{ name: string; email: string; status: string }>>("/api/super-admin/internal-team").catch(() => ({ data: [] as Array<{ name: string; email: string; status: string }> }));
  const managerOptions = [{ label: "Choose a team member", value: "" }, ...(teamEnvelope.data ?? []).filter((member) => member.status === "ACTIVE").map((member) => ({ label: `${member.name} · ${member.email}`, value: member.email }))];
  const availableGroups = groupsEnvelope.data ?? [];

  const tabs = [
    { label: "Overview", href: tabHref(schoolId, "overview"), active: tab === "overview" },
    { label: "Configuration", href: tabHref(schoolId, "configuration"), active: tab === "configuration" },
    { label: "Usage", href: tabHref(schoolId, "usage"), active: tab === "usage" },
    { label: "Subscription", href: tabHref(schoolId, "subscription"), active: tab === "subscription" },
    { label: "Activity Log", href: tabHref(schoolId, "activity"), active: tab === "activity" }
  ];

  const canClose = Boolean(school.dataExportedAt);
  const verification = verificationInfo(school);
  const verificationColor = verification.tone === "neutral" ? "var(--color-text-muted)" : `var(--color-${verification.tone})`;

  return (
    <div className="grid gap-[14px]">
      <ViewTracker kind="SCHOOL" entityId={schoolId} label={school.name} href={`/super-admin/schools/${schoolId}`} />
      <section className="rounded-[14px] border border-(--color-border-default) bg-white p-[20px]">
        <Link href="/super-admin/schools" className="mb-4 inline-flex text-[12px] font-semibold text-[#12796A] underline">
          ← Back to schools
        </Link>
        <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="flex h-[47px] w-[47px] shrink-0 items-center justify-center rounded-[14px] bg-[#0D2315] font-(--font-heading) text-[16px] font-bold text-white">
              {initials(school.name)}
            </div>
            <div className="min-w-0">
              <div className="mb-[4.5px] flex flex-wrap items-center gap-2.5">
                <h1 className="truncate font-(--font-heading) text-[17px] font-bold text-[#0D2315]">{school.name}</h1>
                <StatusBadge status={SCHOOL_STAGES[school.stage ?? (school.status as SchoolStageKey)].label} tone={STAGE_TONE[school.stage ?? (school.status as SchoolStageKey)]} />
                <span className="inline-flex rounded-full bg-[#0D2315] px-[8px] py-[2.5px] text-[11px] font-bold text-white">
                  {school.tier ?? school.plan} tier
                </span>
                <StatusBadge status={verification.label} tone={verification.tone} />
              </div>
              <p className="text-[12px] text-[#5f6e65]">
                {[school.city, school.state].filter(Boolean).join(", ") || "Location not recorded"} · {school.subdomain ? school.subdomain : "No web address"} · Joined {formatDate(school.createdAt)}
              </p>
              {school.accountManager ? (
                <p className="mt-1 text-[11px] text-[#5f6e65]">Account manager: {school.accountManager.name}</p>
              ) : null}
              {school.statusReason ? <p className="mt-1 text-[11px] text-[#5f6e65]">Last status reason: {school.statusReason}</p> : null}
              {school.status === "ACTIVE" && school.activeUntil ? <p className="mt-1 text-[11px] font-semibold text-[#8A5A10]">Reactivated until {formatDate(school.activeUntil)} · suspended again automatically after that</p> : null}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/super-admin/users" className="btn-secondary px-4 py-2 text-[12px] font-semibold">
              Support access
            </Link>
            <ResourceActionDialog
              triggerLabel="Change status"
              title="Change tenant status"
              description="Every status change requires a logged reason and is written to the audit trail."
              endpoint={`/api/super-admin/schools/${school.id}/status`}
              method="PATCH"
              variant="secondary"
              submitLabel="Update status"
              confirmLabel="Confirm"
              confirmMessage="This changes tenant access for all school users and is fully audited."
              fields={[
                { name: "status", label: "New status", type: "select", defaultValue: school.stage ?? school.status, options: statusOptions },
                ...REACTIVATION_FIELDS,
                { name: "reason", label: "Reason", type: "textarea", required: true }
              ]}
            />
          </div>
        </div>
      </section>

      <DetailTabs tabs={tabs} />

      {tab === "overview" ? (
        <>
          <section className="grid gap-3 md:grid-cols-4">
            {Object.entries(school.counts).map(([label, value]) => (
              <article key={label} className="surface-card p-4">
                <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-(--color-text-muted)">{COUNT_LABELS[label] ?? plainWords(label)}</p>
                <p className="mt-2 font-(--font-heading) text-[20px] font-bold text-(--color-text-primary)">{value}</p>
              </article>
            ))}
          </section>

          <section className="grid gap-3 md:grid-cols-2">
            <DetailSection
              title="Registration"
              fields={[
                { label: "School name", value: school.name },
                {
                  label: "Web address",
                  value: school.subdomain ? (
                    <span className="rounded-[5.5px] bg-(--color-bg-subtle) px-1.5 py-0.5 font-(--font-mono) text-[11px]">{school.subdomain}</span>
                  ) : (
                    <span className="text-(--color-warning)">Not assigned</span>
                  )
                },
                {
                  label: "Location",
                  value: (
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <span>{[school.address, school.city, school.lga ? `${school.lga} ${geoFor(school.country ?? "Nigeria").level2Label}` : null, school.state, school.country].filter(Boolean).join(", ") || "Not recorded"}</span>
                      <EditSchoolLocation schoolId={school.id} current={{ address: school.address, city: school.city, state: school.state, lga: school.lga ?? undefined, country: school.country }} />
                    </div>
                  )
                },
                { label: "Registered on", value: formatDate(school.createdAt) },
                { label: "Acquisition source", value: school.acquisitionSource ?? "Direct signup" },
                { label: "Account manager", value: school.accountManager ? school.accountManager.name : "Unassigned" }
              ]}
            />
            <DetailSection
              title="Risk assessment"
              fields={[
                { label: "Assessment", value: <span style={{ color: verificationColor }}>{verification.label}</span> },
                { label: school.verifiedAt ? "Signal (closed)" : "Open signal", value: school.verifiedAt ? (school.flaggedForReviewReason ? `Closed when cleared: ${school.flaggedForReviewReason}` : "No open signal") : school.flaggedForReviewReason ?? "No open signal" },
                { label: "CAC number", value: school.cacNumber ?? "Not supplied" },
                { label: "Ministry approval", value: school.ministryApprovalNumber ?? "Not supplied" },
                { label: "Primary administrator", value: school.ownerName ?? "Not recorded" },
                { label: "Outcome", value: outcomeText(school) }
              ]}
            />
            <DetailSection
              title="Commercial"
              fields={[
                { label: "Tier", value: `${school.tier ?? school.plan} tier` },
                { label: "Status", value: SCHOOL_STAGES[school.stage ?? (school.status as SchoolStageKey)].label },
                { label: "Renewal", value: renewalText(school) },
                { label: "Notification credits", value: school.credits ? `${school.credits.sms.toLocaleString()} SMS · ${school.credits.whatsapp.toLocaleString()} WhatsApp${school.credits.low ? " · low" : ""}` : "No wallet yet" },
                { label: "Trial", value: school.billingStatus === "TRIAL" ? (school.trialStartedAt ? `Started ${formatDate(school.trialStartedAt)}` : "Not started — begins when the school starts it") : "Not on a trial" },
                { label: "Churn risk", value: school.healthScore === null || school.healthScore === undefined ? "Not scored" : `${100 - school.healthScore}%` }
              ]}
            />
            <DetailSection
              title="Usage"
              fields={[
                { label: "Students enrolled", value: (school.counts.students ?? 0).toLocaleString() },
                { label: "Staff accounts", value: (school.counts.staffProfiles ?? 0).toLocaleString() },
                { label: "Guardian accounts", value: (school.counts.guardians ?? 0).toLocaleString() },
                { label: "Last login", value: school.usage.lastActivityAt ? formatDate(school.usage.lastActivityAt) : "No activity yet" },
                { label: "Contact email", value: school.ownerEmail ?? "Not recorded" },
                { label: "Contact phone", value: school.ownerPhone ?? "Not recorded" }
              ]}
            />
          </section>

          <section className="grid items-start gap-[14px] lg:grid-cols-2">
            <section className="surface-card p-6">
              <h2 className="text-[13px] font-semibold text-(--color-text-primary)">Contact & ownership</h2>
              <p className="mt-2 text-[12px] text-(--color-text-secondary)">Account manager, school group and status actions for this tenant.</p>

              <div className="mt-5 rounded-[9px] bg-(--color-bg-subtle) p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-(--color-text-muted)">Account manager</p>
                    <p className="mt-1 text-[12px] font-semibold text-(--color-text-primary)">
                      {school.accountManager ? `${school.accountManager.name} · ${school.accountManager.email}` : "Unassigned"}
                    </p>
                  </div>
                  <ResourceActionDialog
                    triggerLabel="Assign"
                    title="Assign account manager"
                    description="Set the internal platform team member accountable for this school relationship."
                    endpoint={`/api/super-admin/schools/${school.id}/account-manager`}
                    method="POST"
                    variant="secondary"
                    submitLabel="Assign manager"
                    fields={[{ name: "accountManagerEmail", label: "Team member", type: "select", required: true, options: managerOptions }]}
                  />
                </div>
              </div>

              <div className="mt-3 rounded-[9px] bg-(--color-bg-subtle) p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-(--color-text-muted)">School group</p>
                    <p className="mt-1 text-[12px] font-semibold text-(--color-text-primary)">
                      {school.schoolGroup ? school.schoolGroup.name : "Not linked to a group"}
                    </p>
                  </div>
                  {school.schoolGroup ? (
                    <ResourceActionDialog
                      triggerLabel="Unlink"
                      title={`Remove from ${school.schoolGroup.name}`}
                      description="This school will no longer roll up to the group's billing or aggregate reporting."
                      endpoint={`/api/super-admin/schools/${school.id}/group`}
                      method="DELETE"
                      variant="secondary"
                      submitLabel="Unlink"
                      confirmLabel="Confirm"
                      confirmMessage="This removes the school from its group."
                      fields={[]}
                    />
                  ) : availableGroups.length > 0 ? (
                    <ResourceActionDialog
                      triggerLabel="Link to group"
                      title="Link to a school group"
                      description="Linking never merges student or result data — only billing and account management can roll up to the group."
                      endpoint={`/api/super-admin/schools/${school.id}/group`}
                      method="POST"
                      variant="secondary"
                      submitLabel="Link school"
                      fields={[
                        { name: "schoolGroupId", label: "Group", type: "select", required: true, options: availableGroups.map((group) => ({ label: group.name, value: group.id })) }
                      ]}
                    />
                  ) : (
                    <Link href="/super-admin/schools?tab=groups" className="btn-link text-[12px]">
                      Create a group first
                    </Link>
                  )}
                </div>
              </div>

              <div className="mt-4 flex flex-wrap gap-2">
                <ResourceActionDialog
                  triggerLabel={school.prioritySupport ? "Remove priority flag" : "Flag for priority support"}
                  title="Priority support flag"
                  description="Priority-flagged schools are surfaced first in the support queue."
                  endpoint={`/api/super-admin/schools/${school.id}`}
                  method="PATCH"
                  variant="secondary"
                  submitLabel="Save"
                  fields={[{ name: "prioritySupport", label: "Priority support", type: "switch", on: !school.prioritySupport, note: school.prioritySupport ? "Switch on to keep this school at the front of the queue; off removes the flag" : "Switch on to surface this school first in the support queue", section: "Support queue" }]}
                />
                <ResourceActionDialog
                  triggerLabel="Change status"
                  title="Change tenant status"
                  description="Every status change requires a logged reason and is written to the audit trail."
                  endpoint={`/api/super-admin/schools/${school.id}/status`}
                  method="PATCH"
                  variant="secondary"
                  submitLabel="Update status"
                  confirmLabel="Confirm"
                  confirmMessage="This changes tenant access for all school users and is fully audited."
                  fields={[
                    { name: "status", label: "New status", type: "select", defaultValue: school.stage ?? school.status, options: statusOptions },
                    ...REACTIVATION_FIELDS,
                    { name: "reason", label: "Reason", type: "textarea", required: true }
                  ]}
                />
              </div>
              {!canClose ? <p className="mt-3 text-[11px] text-(--color-text-muted)">A full data export is required before this school can be deactivated or closed.</p> : null}
            </section>

            <section className="surface-card p-6">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="text-[13px] font-semibold text-(--color-text-primary)">School contacts</h2>
                  <p className="mt-2 text-[12px] text-(--color-text-secondary)">Secondary contacts beyond the primary owner.</p>
                </div>
                <ResourceActionDialog
                  triggerLabel="Add contact"
                  title="Add school contact"
                  description="Add a secondary contact for this school."
                  endpoint={`/api/super-admin/schools/${school.id}/contacts`}
                  method="POST"
                  variant="secondary"
                  submitLabel="Add contact"
                  fields={[
                    { name: "name", label: "Full name", required: true },
                    { name: "role", label: "Role", required: true, placeholder: "e.g. Vice Principal" },
                    { name: "phone", label: "Phone" },
                    { name: "email", label: "Email", type: "email" },
                    { name: "isPrimary", label: "Primary contact", type: "select", options: [{ label: "No", value: "false" }, { label: "Yes", value: "true" }] }
                  ]}
                />
              </div>
              <div className="mt-4 grid gap-2">
                {school.contacts.length === 0 ? (
                  <p className="rounded-[9px] bg-(--color-bg-subtle) px-4 py-6 text-center text-[12px] text-(--color-text-muted)">No additional contacts recorded.</p>
                ) : null}
                {school.contacts.map((contact) => (
                  <div key={contact.id} className="flex items-center justify-between rounded-[9px] bg-(--color-bg-subtle) px-4 py-3">
                    <div>
                      <p className="flex items-center gap-2 text-[12px] font-semibold text-(--color-text-primary)">
                        {contact.name}
                        {contact.isPrimary ? (
                          <span className="rounded-full px-2 py-0.5 text-[11px] font-bold uppercase" style={{ background: "var(--color-success-dim)", color: "var(--color-success)" }}>
                            Primary
                          </span>
                        ) : null}
                      </p>
                      <p className="text-[11px] text-(--color-text-muted)">{contact.role} · {contact.email ?? "no email"} · {contact.phone ?? "no phone"}</p>
                    </div>
                    <ResourceActionDialog
                      triggerLabel="Remove"
                      title={`Remove ${contact.name}`}
                      description="Remove this contact from the school profile."
                      endpoint={`/api/super-admin/schools/${school.id}/contacts/${contact.id}`}
                      method="DELETE"
                      variant="menuDanger"
                      submitLabel="Remove contact"
                      confirmLabel="Confirm"
                      confirmMessage="This removes the contact permanently."
                      fields={[]}
                    />
                  </div>
                ))}
              </div>
            </section>
          </section>

          <TableCard
            title="School admins"
            description="Administrators and leaders attached to this tenant."
            items={school.admins}
            columns={[
              { key: "name", header: "Name", render: (item) => item.name },
              { key: "email", header: "Email", render: (item) => item.email },
              { key: "role", header: "Role", render: (item) => item.role.replaceAll("_", " ") },
              { key: "status", header: "Status", render: (item) => <StatusBadge status={item.status} /> },
              { key: "joined", header: "Joined", render: (item) => formatDate(item.createdAt) }
            ]}
          />
        </>
      ) : null}

      {tab === "configuration" ? (
        <section className="surface-card p-6">
          <p className="section-eyebrow">Read-only — owned by the school</p>
          <h2 className="mt-2 text-[13px] font-semibold text-(--color-text-primary)">Academic configuration</h2>
          <p className="mt-2 text-[12px] text-(--color-text-secondary)">Configuration belongs to the school; Future Realm admins can view but not edit it here.</p>
          <div className="mt-5">
            <FieldList
              fields={[
                { label: "Academic sessions", value: school.configuration.academicSessionCount },
                { label: "Terms configured", value: school.configuration.termCount },
                { label: "Active grading scheme", value: school.configuration.activeGradingScheme ?? "Not set" },
                { label: "Pass mark", value: school.configuration.passMark ?? "—" },
                { label: "Class levels", value: school.configuration.classLevelCount },
                { label: "Class rooms / arms", value: school.configuration.classRoomCount },
                { label: "Subjects", value: school.configuration.subjectCount }
              ]}
            />
          </div>
        </section>
      ) : null}

      {tab === "usage" ? (
        <section className="surface-card p-6">
          <p className="section-eyebrow">Usage — module adoption and activity</p>
          <h2 className="mt-2 text-[13px] font-semibold text-(--color-text-primary)">Usage & engagement</h2>
          <p className="mt-2 text-[12px] text-(--color-text-secondary)">Module adoption and recent activity for this tenant.</p>
          <div className="mt-5">
            <FieldList
              fields={[
                { label: "Modules adopted", value: `${school.usage.moduleAdoptionCount} / ${school.usage.moduleTotal}` },
                { label: "Last activity", value: school.usage.lastActivityAt ? formatDate(school.usage.lastActivityAt) : "No activity yet" },
                { label: "Notification volume (30d)", value: school.usage.notificationVolumeLast30Days },
                { label: "Support tickets raised", value: school.usage.supportTicketCount },
                { label: "Logins (last 30 days)", value: school.usage.loginCountLast30Days },
                { label: "Health score", value: `${school.healthScore}%` }
              ]}
            />
          </div>

          <p className="mt-6 text-[11px] font-bold uppercase tracking-[0.16em] text-(--color-text-muted)">Feature modules</p>
          <div className="mt-3 grid gap-2">
            {moduleRows(school.featureFlags).map(([label, enabled]) => (
              <div key={label} className="flex items-center justify-between rounded-[9px] bg-(--color-bg-subtle) px-4 py-3">
                <span className="text-[12px] font-semibold text-(--color-text-primary)">{label}</span>
                <TogglePill enabled={enabled} />
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {tab === "subscription" ? (
        <>
          <section className="surface-card p-6">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
              <div>
                <p className="section-eyebrow">Subscription & billing</p>
                <h2 className="mt-2 text-[13px] font-semibold text-(--color-text-primary)">Plan and billing status</h2>
              </div>
              <div className="flex flex-wrap gap-2">
                <ResourceActionDialog
                  triggerLabel="Change plan"
                  title={`Change subscription tier — ${school.name}`}
                  description="Migrates this school to a different subscription tier. The change is recorded in Lifecycle & Migration."
                  endpoint={`/api/super-admin/schools/${school.id}`}
                  method="PATCH"
                  variant="secondary"
                  submitLabel="Change plan"
                  confirmLabel="Confirm migration"
                  confirmMessage={`This changes ${school.name}'s billing tier immediately.`}
                  fields={[{ name: "plan", label: "New tier", type: "select", defaultValue: school.plan === "BASIC" ? "STANDARD" : school.plan === "CUSTOM" ? "ENTERPRISE" : school.plan, options: planTierOptions }]}
                />
                <ResourceActionDialog
                  triggerLabel="Update features"
                  title="School feature flags"
                  description="Which modules this school can use, on top of what its plan includes."
                  note="Switching a module off hides it from the school’s navigation. Nothing it recorded is deleted."
                  endpoint={`/api/super-admin/schools/${school.id}/features`}
                  method="PATCH"
                  variant="secondary"
                  submitLabel="Save features"
                  fields={[
                    ...Object.entries((school.featureFlags ?? {}) as Record<string, unknown>).map(([module, enabled]) => ({ name: module, object: "features", label: module.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase()), type: "switch" as const, on: Boolean(enabled), section: "Modules available to this school" }))
                  ]}
                />
              </div>
            </div>
            <div className="mt-5">
              <FieldList
                fields={[
                  { label: "Plan", value: school.tier ?? school.plan },
                  { label: "Billing status", value: school.billingStatus },
                  { label: "Trial ends", value: school.trialEndsAt ? formatDate(school.trialEndsAt) : "Not on trial" },
                  { label: "Last payment", value: school.lastPaymentAt ? formatDate(school.lastPaymentAt) : "None recorded" },
                  { label: "Next billing date", value: school.nextBillingAt ? formatDate(school.nextBillingAt) : "—" }
                ]}
              />
            </div>
          </section>

          <section className="surface-card p-6">
            <h2 className="text-[13px] font-semibold text-(--color-text-primary)">Data export & closure</h2>
            <p className="mt-2 text-[12px] text-(--color-text-secondary)">
              {school.dataExportedAt
                ? ["TRIAL", "ACTIVE", "GRACE_PERIOD"].includes(school.status)
                  ? `Last full export taken ${formatDateTime(school.dataExportedAt)}. It stays on record: this school is open, so nothing needs closing.`
                  : `Last full export taken ${formatDateTime(school.dataExportedAt)}. This school can now be deactivated or closed.`
                : "A full export of students, staff, and finance records is required before this school can be deactivated or closed."}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <ResourceActionDialog
                triggerLabel="Download full data export"
                title={`Export ${school.name}'s records`}
                description="A school's records leave the platform only when the school is closing or has asked for them in writing. This is recorded, and the school's owners are told."
                endpoint={`/api/super-admin/schools/${school.id}/export`}
                downloadHref={`/api/super-admin/schools/${school.id}/export`}
                variant="secondary"
                submitLabel="Export"
                note="The export is written to the audit log with your reason, and the school's owners see a notice that it happened."
                fields={[
                  { name: "what", label: "What leaves", type: "static", placeholder: "Students (names, admission numbers, status), staff, invoices and payments — as one CSV", section: "What leaves", full: true },
                  { name: "basis", label: "Why the data is leaving", type: "select", required: true, defaultValue: "", options: [{ label: "Choose one", value: "" }, { label: "The school is closing", value: "CLOSURE" }, { label: "The school asked for its data, in writing", value: "SCHOOL_REQUEST" }], section: "Reason (required)" },
                  { name: "reason", label: "Who asked, and where it is written down", type: "textarea", required: true, placeholder: "e.g. Proprietor's email of 3 December, ticket FR-2231", section: "Reason (required)" }
                ]}
              />
            </div>
          </section>
        </>
      ) : null}

      {tab === "activity" ? (
        <section className="overflow-hidden rounded-[14px] border border-(--color-border-default) bg-(--color-bg-surface)">
          <div className="border-b border-(--color-border-muted) px-[20px] py-[15.5px]">
            <p className="text-[11px] font-bold uppercase tracking-[0.16em] text-(--color-text-muted)">History</p>
            <h2 className="mt-1 text-[13px] font-semibold text-(--color-text-primary)">{school.name}</h2>
            <p className="mt-2 text-[11px] leading-normal text-(--color-text-secondary)">
              Every entry on this record: who, what, when and why. Immutable — no user at any level can alter them.
            </p>
          </div>
          {school.activityLog.length === 0 ? (
            <p className="px-[20px] py-10 text-center text-[12px] text-(--color-text-muted)">No audit activity recorded for this school yet.</p>
          ) : (
            school.activityLog.map((entry) => {
              const isSystem = entry.superAdmin === "System";
              const reason = reasonFromDetails(entry.details);
              const detailLine = metadataLine(entry.details);
              return (
                <div key={entry.id} className="flex items-start gap-[10px] border-b border-(--color-border-muted) px-[20px] py-[13.5px] last:border-b-0">
                  <span
                    className="mt-[4.5px] h-2 w-2 shrink-0 rounded-full"
                    style={{ background: isSystem ? "var(--color-text-muted)" : "var(--color-accent-primary)" }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-3">
                      <p className="text-[12px] font-semibold text-(--color-text-primary)">
                        {actionLabel(entry.action)} · {entry.target}
                      </p>
                      <p className="whitespace-nowrap text-[11px] text-(--color-text-muted)">{formatDate(entry.timestamp)}</p>
                    </div>
                    {reason ? <p className="mt-1.5 text-[11px] leading-normal text-(--color-text-secondary)">{reason}</p> : null}
                    {!reason && detailLine ? (
                      <span className="mt-1.5 inline-block rounded-[6.5px] border border-(--color-border-muted) bg-(--color-bg-subtle) px-2 py-0.5 text-[11px] text-(--color-text-muted)">
                        {detailLine}
                      </span>
                    ) : null}
                    <p className="mt-1.5 text-[11px] text-(--color-text-muted)">{entry.superAdmin}</p>
                  </div>
                </div>
              );
            })
          )}
          <div className="flex items-center justify-between px-[20px] py-4">
            <p className="text-[11px] text-(--color-text-muted)">This trail is permanent — entries are never edited or deleted.</p>
            <Link href={`/super-admin/audit-logs?schoolId=${school.id}`} className="text-[11px] font-semibold text-(--color-text-accent) underline">
              View in the full audit log & export
            </Link>
          </div>
        </section>
      ) : null}
    </div>
  );
}
