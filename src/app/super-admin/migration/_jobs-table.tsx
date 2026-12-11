"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

import { StatusBadge } from "@/components/data-display/status-badge";
import { TableCard } from "@/components/data-display/table-card";
import { TableFilterBar } from "@/components/data-display/table-filter-bar";
import { ResourceActionDialog } from "@/components/forms/resource-action-dialog";
import { ActionMenu } from "@/components/ui/action-menu";
import { formatDate } from "@/lib/utils/formatters";
import type { MigrationJobRow, MigrationJobStatus } from "@/lib/domain/types";

function statusTone(status: string): Parameters<typeof StatusBadge>[0]["tone"] {
  if (status === "SIGNED_OFF" || status === "COMPLETED") return "success";
  if (status === "ROLLED_BACK") return "danger";
  if (status === "INVITED" || status === "FILES_AWAITED") return "warning";
  return "brand";
}

interface JobsTableProps {
  jobs: MigrationJobRow[];
  openCount?: number;
}

export function JobsTable({ jobs, openCount }: JobsTableProps) {
  const [search, setSearch] = useState("");
  const [sourceSystem, setSourceSystem] = useState("All");
  const [status, setStatus] = useState<"All" | MigrationJobStatus>("All");
  const [specialist, setSpecialist] = useState("All");

  const sourceSystemOptions = useMemo(() => ["All", ...Array.from(new Set(jobs.map((job) => job.sourceSystem))).sort()], [jobs]);
  const specialistOptions = useMemo(() => ["All", ...Array.from(new Set(jobs.map((job) => job.specialistName ?? "Unassigned"))).sort()], [jobs]);
  const statusOptions: Array<{ label: string; value: string }> = [
    { label: "All", value: "All" },
    { label: "Invited", value: "INVITED" },
    { label: "Files awaited", value: "FILES_AWAITED" },
    { label: "In progress", value: "IN_PROGRESS" },
    { label: "Preview ready", value: "PREVIEW_READY" },
    { label: "Signed off", value: "SIGNED_OFF" },
    { label: "Completed", value: "COMPLETED" },
    { label: "Rolled back", value: "ROLLED_BACK" }
  ];
  const advanceStatusOptions: Array<{ label: string; value: string }> = [
    { label: "Files awaited", value: "FILES_AWAITED" },
    { label: "In progress", value: "IN_PROGRESS" },
    { label: "Preview ready", value: "PREVIEW_READY" },
    { label: "Signed off", value: "SIGNED_OFF" },
    { label: "Completed", value: "COMPLETED" }
  ];

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return jobs.filter((job) => {
      const matchesSearch = !q || job.schoolName.toLowerCase().includes(q) || job.sourceSystem.toLowerCase().includes(q);
      const matchesSource = sourceSystem === "All" || job.sourceSystem === sourceSystem;
      const matchesStatus = status === "All" || job.status === status;
      const matchesSpecialist = specialist === "All" || (job.specialistName ?? "Unassigned") === specialist;
      return matchesSearch && matchesSource && matchesStatus && matchesSpecialist;
    });
  }, [jobs, search, sourceSystem, status, specialist]);

  return (
    <TableCard
      title="Migration job registry"
      description={`Blocked over 48 hours raises the school’s churn risk.${openCount === undefined ? "" : ` · ${openCount} open job${openCount === 1 ? "" : "s"}`}`}
      footnote="Rollback is available at any point up to sign-off. It records the reason and moves the job to the exception path; records uploaded here are taken back from the job's Records page."
      items={filtered}
      pageSize={false}
      emptyState="No migration jobs match this filter."
      filterBar={
        <TableFilterBar
          search={{ value: search, onChange: setSearch, placeholder: "Search a school or source system" }}
          filters={[
            { label: "Source system", value: sourceSystem, options: sourceSystemOptions.map((value) => ({ label: value, value })), onChange: setSourceSystem },
            { label: "Status", value: status, options: statusOptions, onChange: (value) => setStatus(value as "All" | MigrationJobStatus) },
            { label: "Specialist", value: specialist, options: specialistOptions.map((value) => ({ label: value, value })), onChange: setSpecialist }
          ]}
          note={`${filtered.length} of ${jobs.length} shown`}
        />
      }
      columns={[
        {
          key: "schoolName",
          header: "School",
          render: (job) => (
            <div>
              <p className="font-semibold text-(--color-text-primary)">{job.schoolName}</p>
              <p className="text-xs text-(--color-text-muted)">{job.sourceSystem}</p>
            </div>
          )
        },
        { key: "expected", header: "Expected", render: (job) => ((job.studentsExpected ?? 0) + (job.resultsExpected ?? 0)).toLocaleString() },
        { key: "imported", header: "Imported", render: (job) => (job.studentsImported == null ? <span className="text-(--color-text-muted)">Not recorded</span> : ((job.studentsImported ?? 0) + (job.resultsImported ?? 0)).toLocaleString()) },
        {
          key: "rejected",
          header: "Rejected",
          render: (job) => (job.rowsRejected == null ? <span className="text-(--color-text-muted)">—</span> : <span className="font-semibold" style={{ color: job.rowsRejected ? "var(--color-danger)" : undefined }} title={job.rejectedNote ?? undefined}>{job.rowsRejected.toLocaleString()}</span>)
        },
        { key: "status", header: "Status", render: (job) => <StatusBadge status={job.status} tone={statusTone(job.status)} /> },
        { key: "specialist", header: "Specialist", render: (job) => job.specialistName ?? "Unassigned" },
        {
          key: "scope",
          header: "Scope",
          render: (job) => {
            const enabled = [
              job.includeStudentsGuardians ? "Students" : null,
              job.includeStaffAccounts ? "Staff" : null,
              job.includeHistoricalResults ? "Results" : null,
              job.includeFeesBalances ? "Fees" : null,
              job.includeAttendanceHistory ? "Attendance" : null,
              job.includeBehaviouralRecords ? "Behaviour" : null
            ].filter(Boolean);
            return (
              <div className="flex max-w-[280px] flex-wrap gap-1.5">
                {enabled.length === 0 ? <span className="text-[11px] text-(--color-text-muted)">No scope selected</span> : null}
                {enabled.slice(0, 4).map((label) => (
                  <span key={label} className="rounded-full bg-[#F0F5F2] px-2 py-0.5 text-[11px] font-bold text-[#5D6B63]">
                    {label}
                  </span>
                ))}
                {enabled.length > 4 ? (
                  <span className="rounded-full bg-[#E4F1EC] px-2 py-0.5 text-[11px] font-bold text-[#17604F]">
                    +{enabled.length - 4}
                  </span>
                ) : null}
              </div>
            );
          },
          sortable: false
        },
        { key: "createdAt", header: "Created", render: (job) => formatDate(job.createdAt) },
        { key: "filesReceivedAt", header: "Files received", render: (job) => (job.filesReceivedAt ? formatDate(job.filesReceivedAt) : "Awaiting") },
        { key: "signedOffAt", header: "Signed off", render: (job) => (job.signedOffAt ? formatDate(job.signedOffAt) : "—") },
        {
          key: "actions",
          header: "Actions",
          sortable: false,
          render: (job) => (
            <ActionMenu triggerLabel={`Actions for ${job.schoolName}`}>
              <Link href={`/super-admin/migration/${job.id}`} className="block rounded-[8px] px-3 py-2 text-[13px] font-semibold text-(--color-text-primary) hover:bg-(--color-bg-subtle)">Records and files</Link>
              {job.status === "INVITED" || job.status === "FILES_AWAITED" ? (
                <ResourceActionDialog
                  triggerLabel="Mark files received"
                  title={`Mark files received — ${job.schoolName}`}
                  description="Moves the migration into active work and records the receipt timestamp."
                  endpoint={`/api/super-admin/migration/jobs/${job.id}/files-received`}
                  method="POST"
                  variant="menu"
                  submitLabel="Confirm receipt"
                  fields={[]}
                />
              ) : null}
              {job.status !== "INVITED" && job.status !== "FILES_AWAITED" && job.status !== "ROLLED_BACK" ? (
                <ResourceActionDialog
                  triggerLabel="Record import result"
                  title={`Record what was imported — ${job.schoolName}`}
                  description="For data loaded outside this screen: record what it produced, and why any rows were refused."
                  endpoint={`/api/super-admin/migration/jobs/${job.id}/import-result`}
                  method="POST"
                  variant="menu"
                  submitLabel="Record result"
                  fields={[
                    { name: "studentsImported", label: "Students imported", type: "number", min: 0, defaultValue: job.studentsImported ?? "", required: true },
                    { name: "resultsImported", label: "Result records imported", type: "number", min: 0, defaultValue: job.resultsImported ?? 0 },
                    { name: "rowsRejected", label: "Rows rejected", type: "number", min: 0, defaultValue: job.rowsRejected ?? 0 },
                    { name: "rejectedNote", label: "Why rows were rejected", type: "textarea", defaultValue: job.rejectedNote ?? "" },
                    { name: "filesCount", label: "Source files held", type: "number", min: 0, defaultValue: job.filesCount ?? "", note: "How many source files this job still holds. They are deleted 90 days after sign-off." }
                  ]}
                />
              ) : null}
              {job.status !== "COMPLETED" && job.status !== "ROLLED_BACK" ? (
                <ResourceActionDialog
                  triggerLabel="Advance status"
                  title={`Advance migration — ${job.schoolName}`}
                  description="Move this migration forward. Backward moves are blocked by the API."
                  endpoint={`/api/super-admin/migration/jobs/${job.id}`}
                  method="PATCH"
                  variant="menu"
                  submitLabel="Update status"
                  fields={[
                    {
                      name: "status",
                      label: "Next status",
                      type: "select",
                      defaultValue: job.status,
                      options: advanceStatusOptions
                    }
                  ]}
                />
              ) : null}
              <ResourceActionDialog
                triggerLabel="Update scope"
                title={`Update migration scope — ${job.schoolName}`}
                description="Adjust what the move is expected to carry and which data areas it includes."
                note="Source files are children’s data — deleted 90 days after sign-off, with the clock visible on the job."
                endpoint={`/api/super-admin/migration/jobs/${job.id}`}
                method="PATCH"
                variant="menu"
                submitLabel="Save scope"
                fields={[
                  { name: "studentsExpected", label: "Students expected", type: "number", defaultValue: job.studentsExpected ?? "", min: 0, section: "Records expected" },
                  { name: "resultsExpected", label: "Result records expected", type: "number", defaultValue: job.resultsExpected ?? "", min: 0, section: "Records expected" },
                  { name: "includeStudentsGuardians", label: "Students and guardians", type: "switch", on: Boolean(job.includeStudentsGuardians), note: "Names, classes, contacts", section: "Scope of the move" },
                  { name: "includeStaffAccounts", label: "Staff accounts", type: "switch", on: Boolean(job.includeStaffAccounts), note: "Roles preserved", section: "Scope of the move" },
                  { name: "includeHistoricalResults", label: "Historical results", type: "switch", on: Boolean(job.includeHistoricalResults), note: "Per term, per session", section: "Scope of the move" },
                  { name: "includeFeesBalances", label: "Fees and balances", type: "switch", on: Boolean(job.includeFeesBalances), note: "Opening balances only", section: "Scope of the move" },
                  { name: "includeAttendanceHistory", label: "Attendance history", type: "switch", on: Boolean(job.includeAttendanceHistory), note: "Often incomplete at source", section: "Scope of the move" },
                  { name: "includeBehaviouralRecords", label: "Behavioural records", type: "switch", on: Boolean(job.includeBehaviouralRecords), note: "Rarely exported cleanly", section: "Scope of the move" },
                  { name: "notes", label: "Notes", type: "textarea", defaultValue: job.notes ?? "", section: "Notes" }
                ]}
              />
              {job.status !== "ROLLED_BACK" && job.status !== "COMPLETED" ? (
                <ResourceActionDialog
                  triggerLabel="Roll back"
                  title={`Roll back migration — ${job.schoolName}`}
                  description="Rollback requires a reason and moves the job to the exception path."
                  endpoint={`/api/super-admin/migration/jobs/${job.id}`}
                  method="PATCH"
                  variant="menuDanger"
                  submitLabel="Roll back"
                  confirmLabel="Confirm rollback"
                  confirmMessage="This moves the migration to ROLLED_BACK and records the reason."
                  fields={[
                    { name: "status", label: "Status", type: "select", defaultValue: "ROLLED_BACK", options: [{ label: "Rolled back", value: "ROLLED_BACK" }] },
                    { name: "rollbackReason", label: "Rollback reason", type: "textarea", required: true }
                  ]}
                />
              ) : null}
            </ActionMenu>
          )
        }
      ]}
    />
  );
}
