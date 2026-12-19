"use client";

import { REACTIVATION_FIELDS, REACTIVATION_LENGTHS } from "@/lib/super-admin/reactivation";
import { columnVisibilityFeature, rowSelectionFeature, tableFeatures, useTable, type ColumnDef, type RowSelectionState, type ColumnVisibilityState } from "@tanstack/react-table";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Columns3, Download, Send, Shuffle, User, X } from "lucide-react";

import { ActionMenu, ActionMenuButton, ActionMenuLink } from "@/components/ui/action-menu";
import { Modal } from "@/components/ui/modal";
import { useEqualGaps } from "@/lib/ui/equal-gaps";
import { InlineNotice, useNotice } from "@/components/ui/inline-notice";
import { ResourceActionDialog } from "@/components/forms/resource-action-dialog";
import type { SuperAdminSchoolRow } from "@/lib/domain/types";
import { SCHOOL_STAGES, STAGE_KEYS, type SchoolStageKey } from "@/lib/domain/school-stage";
import { formatDate } from "@/lib/utils/formatters";
import { daysUntil } from "@/lib/school-clock";
import { canExtendTrial } from "@/lib/domain/trial-rules";
import { safeCell } from "@/lib/domain/spreadsheet-safe";

const STAGE_COLOURS: Record<SchoolStageKey, { bg: string; fg: string }> = {
  PROVISIONED: { bg: "var(--color-bg-subtle)", fg: "var(--color-text-muted)" },
  TRIAL: { bg: "var(--color-warning-dim)", fg: "var(--color-warning)" },
  TRIAL_ENDED: { bg: "var(--color-warning-dim)", fg: "var(--color-warning)" },
  ACTIVE: { bg: "var(--color-success-dim)", fg: "var(--color-success)" },
  GRACE_PERIOD: { bg: "var(--color-warning-dim)", fg: "var(--color-warning)" },
  SUSPENDED: { bg: "var(--color-danger-dim)", fg: "var(--color-danger)" },
  LOCKED: { bg: "var(--color-danger-dim)", fg: "var(--color-danger)" },
  DORMANT: { bg: "var(--color-bg-subtle)", fg: "var(--color-text-muted)" },
  ARCHIVED: { bg: "var(--color-bg-subtle)", fg: "var(--color-text-muted)" },
  DELETED: { bg: "var(--color-danger-dim)", fg: "var(--color-danger)" }
};

/** One reading of where a school is in its life — the same as the school's own page and the Change status form. */
const stageOf = (school: SuperAdminSchoolRow): SchoolStageKey => school.stage ?? (school.status as SchoolStageKey);
const statusToneOf = (school: SuperAdminSchoolRow) => ({ ...STAGE_COLOURS[stageOf(school)], label: SCHOOL_STAGES[stageOf(school)].label });

const statusChangeOptions = STAGE_KEYS.filter((key) => key !== "DELETED").map((key) => ({ label: SCHOOL_STAGES[key].label, value: key }));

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

/** The columns a person can switch off, in the order the table draws them. School and the row menu are always there. */
const COLUMNS = [
  { key: "school", label: "School", fixed: true },
  { key: "tier", label: "Tier" },
  { key: "status", label: "Status" },
  { key: "risk", label: "Risk assessment" },
  { key: "students", label: "Students" },
  { key: "login", label: "Last login" },
  { key: "renewal", label: "Trial / renewal" },
  { key: "churn", label: "Churn risk" },
  { key: "actions", label: "", fixed: true }
] as const;

/** The table's row selection and its switchable columns are TanStack Table's; the markup around them is ours. */
const features = tableFeatures({ rowSelectionFeature, columnVisibilityFeature });
const tableColumns: Array<ColumnDef<typeof features, SuperAdminSchoolRow>> = COLUMNS.map((column) => ({ id: column.key, header: column.label, enableHiding: !("fixed" in column), accessorFn: () => "" }));
const HIDDEN_KEY = "fr:schools:hidden";

function riskColor(value: number) {
  if (value >= 60) return "var(--color-danger)";
  if (value >= 30) return "var(--color-warning)";
  return "var(--color-success)";
}

// healthScore is a 0-100 HEALTH metric (higher = healthier — see listChurnRisk,
// which orders by healthScore ascending and flags scores under 50 as high risk).
// Churn risk is its inverse: a healthy school (high healthScore) is low risk.
function churnRiskPct(healthScore: number | undefined) {
  return 100 - (healthScore ?? 70);
}

function verificationInfo(school: SuperAdminSchoolRow): { label: string; note: string; tone: "success" | "warning" | "danger" | "neutral" } {
  if (school.verifiedAt) return { label: "Clear", note: `Verified ${formatDate(school.verifiedAt)}`, tone: "success" };
  if (school.verificationRejectedAt) return { label: "Rejected", note: school.verificationRejectionReason ?? "No reason recorded", tone: "danger" };
  if (school.flaggedForReviewReason) return { label: "Under review", note: school.flaggedForReviewReason, tone: "warning" };
  return { label: "Not reviewed", note: "No open signal", tone: "neutral" };
}

const verificationToneColors: Record<"success" | "warning" | "danger" | "neutral", { bg: string; fg: string }> = {
  success: { bg: "var(--color-success-dim)", fg: "var(--color-success)" },
  warning: { bg: "var(--color-warning-dim)", fg: "var(--color-warning)" },
  danger: { bg: "var(--color-danger-dim)", fg: "var(--color-danger)" },
  neutral: { bg: "var(--color-bg-subtle)", fg: "var(--color-text-muted)" }
};

function renewalText(school: SuperAdminSchoolRow) {
  if (school.status === "TRIAL" && school.trialEndsAt) {
    // Counted to the end date the school was told, not in 24-hour blocks from this minute.
    const days = daysUntil(school.trialEndsAt) ?? 0;
    return days < 0 ? "Trial ended" : days === 0 ? "Trial ends today" : `Trial · ${days}d left`;
  }
  if (school.billingStatus === "OVERDUE" && school.nextBillingAt) {
    const days = Math.ceil((Date.now() - new Date(school.nextBillingAt).getTime()) / (24 * 60 * 60 * 1000));
    return days > 0 ? `Overdue ${days}d` : "Overdue";
  }
  return school.nextBillingAt ? formatDate(school.nextBillingAt) : "—";
}

function planLabel(plan: string, tier?: string) {
  if (tier) return tier;
  return plan.charAt(0) + plan.slice(1).toLowerCase();
}

function getCookie(name: string) {
  return document.cookie
    .split("; ")
    .find((item) => item.startsWith(`${name}=`))
    ?.split("=")[1];
}

async function authedFetch(url: string, method: string, body: unknown) {
  const response = await fetch(url, {
    method,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      "x-csrf-token": getCookie("fr_csrf") ?? ""
    },
    body: JSON.stringify(body)
  });
  const parsed = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!response.ok || parsed.ok === false) {
    throw new Error(parsed.error ?? "Request failed");
  }
}

function downloadCsv(schools: SuperAdminSchoolRow[]) {
  const headers = ["Name", "Slug", "Tier", "Status", "Students", "State", "Country", "Created"];
  const rows = schools.map((school) => [
    school.name,
    school.slug,
    school.tier ?? school.plan,
    SCHOOL_STAGES[stageOf(school)].label,
    String(school.totalStudents),
    school.state ?? "",
    school.country ?? "",
    school.createdAt
  ]);
  const csv = [headers, ...rows]
    .map((row) => row.map((cell) => `"${safeCell(cell).replaceAll('"', '""')}"`).join(","))
    .join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `schools-export-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function SchoolBulkTable({ schools, filterBar, paginationFooter, managerOptions = [] }: { schools: SuperAdminSchoolRow[]; filterBar?: ReactNode; paginationFooter?: ReactNode; managerOptions?: Array<{ label: string; value: string }> }) {
  // Two places a message belongs: inside the dialog that is open (what is wrong with what was typed), and above the table (what the action did).
  const router = useRouter();
  const dialogNotice = useNotice();
  const barNotice = useNotice();
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [columnVisibility, setColumnVisibility] = useState<ColumnVisibilityState>({});
  const [columnsOpen, setColumnsOpen] = useState(false);
  // Every column ends the same distance after its longest cell, and every row is as tall as the usual one.
  const tableRef = useEqualGaps("schools", [schools.length, columnVisibility]);
  const table = useTable({
    features,
    columns: tableColumns,
    data: schools,
    getRowId: (school) => school.id,
    state: { rowSelection, columnVisibility },
    onRowSelectionChange: setRowSelection,
    onColumnVisibilityChange: (updater) => {
      const next = typeof updater === "function" ? updater(columnVisibility) : updater;
      setColumnVisibility(next);
      try { window.localStorage.setItem(HIDDEN_KEY, JSON.stringify(Object.keys(next).filter((key) => next[key] === false))); } catch { /* best effort */ }
    },
  });
  // Which columns this person switched off is remembered on this device.
  useEffect(() => {
    try { setColumnVisibility(Object.fromEntries((JSON.parse(window.localStorage.getItem(HIDDEN_KEY) ?? "[]") as string[]).map((key) => [key, false]))); } catch { /* storage may be blocked */ }
  }, []);
  const selected = rowSelection;
  const hidden = Object.keys(columnVisibility).filter((key) => columnVisibility[key] === false);
  const hide = (key: string) => (columnVisibility[key] === false ? "hidden" : "");
  const [statusDialogOpen, setStatusDialogOpen] = useState(false);
  const [managerDialogOpen, setManagerDialogOpen] = useState(false);
  const [notifyDialogOpen, setNotifyDialogOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [statusValue, setStatusValue] = useState("ACTIVE");
  const [statusReason, setStatusReason] = useState("");
  const [statusDuration, setStatusDuration] = useState<string>("Indefinitely");
  const [statusUntil, setStatusUntil] = useState("");
  const [managerEmail, setManagerEmail] = useState("");
  const [notifyTitle, setNotifyTitle] = useState("");
  const [notifyBody, setNotifyBody] = useState("");

  const selectedIds = useMemo(() => Object.keys(selected).filter((id) => selected[id]), [selected]);
  const selectedSchools = useMemo(() => schools.filter((school) => selected[school.id]), [schools, selected]);
  const allChecked = table.getIsAllRowsSelected();
  const someChecked = table.getIsSomeRowsSelected();

  const toggleSchool = (id: string) => table.getRow(id).toggleSelected();
  // One press clears whatever is ticked, or ticks everything when nothing is.
  const toggleAll = () => table.toggleAllRowsSelected(!(allChecked || someChecked));
  const clearSelection = () => table.resetRowSelection(true);
  const selectOnly = (id: string) => setRowSelection({ [id]: true });

  useEffect(() => { dialogNotice.clear(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusDialogOpen, managerDialogOpen, notifyDialogOpen]);

  async function submitBatchStatus() {
    if (statusReason.trim().length < 3) {
      dialogNotice.warning("A reason is needed", "Enter at least 3 characters explaining this status change.");
      return;
    }
    if (statusValue === "ACTIVE" && statusDuration === "Until a date" && !statusUntil) {
      dialogNotice.warning("Choose an end date", "Pick the day the reactivation ends, or choose Indefinitely.");
      return;
    }
    dialogNotice.clear();
    setSubmitting(true);
    try {
      await Promise.all(
        selectedIds.map((schoolId) =>
          authedFetch(`/api/super-admin/schools/${schoolId}/status`, "PATCH", { status: statusValue, reason: statusReason.trim(), ...(statusValue === "ACTIVE" ? { duration: statusDuration, until: statusUntil } : {}) })
        )
      );
      barNotice.success("Status updated", `${selectedIds.length} school(s) moved to ${SCHOOL_STAGES[statusValue as SchoolStageKey]?.label ?? statusValue}.`);
      setStatusDialogOpen(false);
      setStatusReason("");
      clearSelection();
      router.refresh();
    } catch (error) {
      dialogNotice.error("The status change failed", error instanceof Error ? error.message : "Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function submitAccountManager() {
    if (!managerEmail.trim()) {
      dialogNotice.warning("Choose a team member", "Pick the account manager from the list.");
      return;
    }
    dialogNotice.clear();
    setSubmitting(true);
    try {
      await Promise.all(
        selectedIds.map((schoolId) => authedFetch(`/api/super-admin/schools/${schoolId}/account-manager`, "POST", { accountManagerEmail: managerEmail.trim() }))
      );
      barNotice.success("Account manager assigned", `Assigned to ${selectedIds.length} school(s).`);
      setManagerDialogOpen(false);
      setManagerEmail("");
      clearSelection();
    } catch (error) {
      dialogNotice.error("The assignment failed", error instanceof Error ? error.message : "Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  async function submitNotification() {
    if (notifyTitle.trim().length < 2 || notifyBody.trim().length < 3) {
      dialogNotice.warning("A title and a message are needed", "Enter a title and a message for the announcement.");
      return;
    }
    dialogNotice.clear();
    setSubmitting(true);
    try {
      await authedFetch("/api/super-admin/communications/announcements", "POST", {
        title: notifyTitle.trim(),
        body: notifyBody.trim(),
        type: "INFO",
        target: { audience: "SPECIFIC_SCHOOLS", schoolIds: selectedIds }
      });
      barNotice.success("Announcement created", `Targeted at ${selectedIds.length} school(s). Review it in Communications.`);
      setNotifyDialogOpen(false);
      setNotifyTitle("");
      setNotifyBody("");
      clearSelection();
    } catch (error) {
      dialogNotice.error("The announcement was not created", error instanceof Error ? error.message : "Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  function handleExport() {
    downloadCsv(selectedSchools);
    barNotice.success("Export ready", `${selectedSchools.length} school(s) exported to CSV.`);
  }

  return (
    <section className="overflow-hidden rounded-[14px] border border-[#DEE8E2] bg-white">
      {filterBar}
      <div className="px-3 pt-3 empty:hidden"><InlineNotice notice={barNotice.notice} onDismiss={barNotice.clear} /></div>
      <div className="p-0">
        {selectedIds.length > 0 ? (
          <div className="m-3 flex flex-wrap items-center justify-between gap-3 rounded-[11px] bg-[#0d2315] px-4 py-[10px]">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={clearSelection}
                className="flex h-[15.5px] w-[15.5px] shrink-0 items-center justify-center rounded-[4.5px] bg-white"
                aria-label="Clear selection"
              >
                <X className="h-3 w-3 text-[#0d2315]" strokeWidth={3.4} />
              </button>
              <p className="text-[12px] font-semibold text-white">
                {selectedIds.length === 1 ? "1 school selected" : `${selectedIds.length} schools selected`}
              </p>
              <button type="button" onClick={clearSelection} className="text-[11px] font-semibold text-[rgba(255,255,255,0.6)] hover:text-white">
                Clear
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setNotifyDialogOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-[7px] bg-white px-3 py-1.5 text-[11px] font-semibold text-[#0d2315]"
              >
                <Send className="h-3.5 w-3.5" />
                Send notification
              </button>
              <button
                type="button"
                onClick={handleExport}
                className="inline-flex items-center gap-1.5 rounded-[7px] border border-[rgba(255,255,255,0.28)] px-3 py-1.5 text-[11px] font-semibold text-white"
              >
                <Download className="h-3.5 w-3.5" />
                Export data
              </button>
              <button
                type="button"
                onClick={() => setStatusDialogOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-[7px] border border-[rgba(255,255,255,0.28)] px-3 py-1.5 text-[11px] font-semibold text-white"
              >
                <Shuffle className="h-3.5 w-3.5" />
                Batch status change
              </button>
              <button
                type="button"
                onClick={() => setManagerDialogOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-[7px] border border-[rgba(255,255,255,0.28)] px-3 py-1.5 text-[11px] font-semibold text-white"
              >
                <User className="h-3.5 w-3.5" />
                Assign account manager
              </button>
            </div>
          </div>
        ) : null}

        {schools.length === 0 ? (
          <div className="empty-state">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-(--color-accent-primary-dim) text-(--color-text-accent)">
              <span className="text-lg font-bold">+</span>
            </div>
            <p className="mt-4 text-[14px] font-semibold text-[#0D2315]">Nothing to display yet</p>
            <p className="mt-1 max-w-md text-[12px] text-[#435048]">No schools match the current filters.</p>
          </div>
        ) : (
          <>
            <div className="grid gap-3 md:hidden">
              {schools.map((school) => {
                const tone = statusToneOf(school);
                const risk = churnRiskPct(school.healthScore);
                const verification = verificationInfo(school);
                const verificationColors = verificationToneColors[verification.tone];
                return (
                  <article
                    key={school.id}
                    className="rounded-[14px] border border-[#DEE8E2] bg-white p-4"
                  >
                    <div className="flex items-start gap-3">
                      <button
                        type="button"
                        onClick={() => toggleSchool(school.id)}
                        className="mt-1 flex h-[15.5px] w-[15.5px] shrink-0 items-center justify-center rounded-[4.5px] border-[1.5px]"
                        style={{
                          background: selected[school.id] ? "#0d2315" : "#fff",
                          borderColor: selected[school.id] ? "#0d2315" : "var(--color-border-default)"
                        }}
                        aria-label={`Select ${school.name}`}
                      >
                        {selected[school.id] ? <span className="block h-2 w-2 rounded-[2px] bg-white" /> : null}
                      </button>
                      <Link href={`/super-admin/schools/${school.id}`} className="min-w-0 flex-1">
                        <p className="truncate text-[14px] font-semibold text-[#0D2315]">{school.name}</p>
                        <p className="truncate text-[11px] text-[#5f6e65]">{[school.city, school.state].filter(Boolean).join(", ") || "—"}</p>
                      </Link>
                      <span className="shrink-0 rounded-full px-[9px] py-[3px] text-[11px] font-bold" style={{ background: tone.bg, color: tone.fg }}>
                        {tone.label}
                      </span>
                    </div>
                    <div className="mt-3 flex items-center gap-2">
                      <span className="rounded-full px-[9px] py-[3px] text-[11px] font-bold" style={{ background: verificationColors.bg, color: verificationColors.fg }}>
                        {verification.label}
                      </span>
                      <span className="truncate text-[11px] text-[#5E6D64]">{verification.note}</span>
                    </div>
                    <dl className="mt-3 grid grid-cols-2 gap-3">
                      <div className="rounded-[9px] bg-[#F7FAF8] px-3 py-2">
                        <dt className="text-[11px] font-semibold uppercase tracking-wider text-[#5f6e65]">Tier</dt>
                        <dd className="mt-1 text-[12px] text-[#435048]">{planLabel(school.plan, school.tier)}</dd>
                      </div>
                      <div className="rounded-[9px] bg-[#F7FAF8] px-3 py-2">
                        <dt className="text-[11px] font-semibold uppercase tracking-wider text-[#5f6e65]">Students</dt>
                        <dd className="mt-1 text-[12px] text-[#435048]">{school.totalStudents.toLocaleString()}</dd>
                      </div>
                      <div className="rounded-[9px] bg-[#F7FAF8] px-3 py-2">
                        <dt className="text-[11px] font-semibold uppercase tracking-wider text-[#5f6e65]">Last login</dt>
                        <dd className="mt-1 text-[12px] text-[#435048]">{school.lastSuccessfulLoginAt ? formatDate(school.lastSuccessfulLoginAt) : "Never"}</dd>
                      </div>
                      <div className="rounded-[9px] bg-[#F7FAF8] px-3 py-2">
                        <dt className="text-[11px] font-semibold uppercase tracking-wider text-[#5f6e65]">Churn risk</dt>
                        <dd className="mt-1 text-[12px] font-bold" style={{ color: riskColor(risk) }}>{risk}%</dd>
                      </div>
                    </dl>
                  </article>
                );
              })}
            </div>

            <div className="hidden md:block">
              <div className="relative flex justify-end border-b border-[#EDF3EF] bg-[#FCFDFC] px-[18px] py-[9px]">
                <button type="button" onClick={() => setColumnsOpen((open) => !open)} aria-haspopup="true" aria-expanded={columnsOpen} className="inline-flex items-center gap-[6px] rounded-[9px] border border-[#DEE8E2] bg-white px-[11px] py-[6.5px] text-[11px] font-semibold text-[#435048] transition hover:border-[#BFDCD1] hover:bg-[#EFF6F2]">
                  <Columns3 className="h-[12px] w-[12px] text-[#12796A]" strokeWidth={2} />
                  Columns{hidden.length ? ` · ${COLUMNS.filter((column) => !("fixed" in column)).length - hidden.length} of ${COLUMNS.filter((column) => !("fixed" in column)).length}` : ""}
                </button>
                {columnsOpen ? (
                  <div className="absolute right-[18px] top-[calc(100%-2px)] z-20 w-[210px] rounded-[12px] border border-[#DEE8E2] bg-white p-2 shadow-[0_18px_40px_-18px_rgba(13,35,21,0.45)]">
                    {COLUMNS.filter((column) => !("fixed" in column)).map((column) => (
                      <label key={column.key} className="flex cursor-pointer items-center gap-2 rounded-[8px] px-2 py-[7px] text-[12px] text-[#435048] hover:bg-[#F1F8F4]">
                        <input type="checkbox" checked={table.getColumn(column.key)?.getIsVisible() ?? true} onChange={() => table.getColumn(column.key)?.toggleVisibility()} className="h-[13px] w-[13px] accent-[#0D2315]" />
                        {column.label}
                      </label>
                    ))}
                    <p className="px-2 pb-1 pt-1.5 text-[11px] text-[#5f6e65]">Remembered on this device</p>
                  </div>
                ) : null}
              </div>
              <div className="overflow-hidden">
                <div className="overflow-x-auto">
                  <table ref={tableRef} className="min-w-full border-separate border-spacing-0">
                    <thead className="bg-[#F7FAF8]">
                      <tr>
                        <th className="w-[30.5px] border-b border-[#E6EEE9] px-[16px] py-3">
                          <button
                            type="button"
                            onClick={toggleAll}
                            className="flex h-[15.5px] w-[15.5px] items-center justify-center rounded-[4.5px] border-[1.5px]"
                            style={{
                              background: allChecked || someChecked ? "#0d2315" : "#fff",
                              borderColor: allChecked || someChecked ? "#0d2315" : "var(--color-border-default)"
                            }}
                            aria-label="Select all schools"
                          >
                            {allChecked ? (
                              <span className="block h-2 w-2 rounded-[1px] bg-white" />
                            ) : someChecked ? (
                              <span className="block h-[2px] w-2 bg-white" />
                            ) : null}
                          </button>
                        </th>
                        {COLUMNS.map(({ key, label }) => (
                          <th
                            key={key}
                            className={`border-b border-[#E6EEE9] px-[16px] py-3 text-left text-[11px] font-semibold uppercase tracking-wider text-[#5f6e65] ${hide(key)}`}
                          >
                            {label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {schools.map((school) => {
                        const tone = statusToneOf(school);
                        const risk = churnRiskPct(school.healthScore);
                        const verification = verificationInfo(school);
                        const verificationColors = verificationToneColors[verification.tone];
                        return (
                          <tr
                            key={school.id}
                            className="text-[12px] text-[#435048] transition hover:bg-[#F7FBF9]"
                            style={{ background: selected[school.id] ? "#F7FBF9" : "#fff" }}
                          >
                            <td className="border-b border-[#F2F7F4] px-[16px] py-3 align-top">
                              <button
                                type="button"
                                onClick={() => toggleSchool(school.id)}
                                className="flex h-[15.5px] w-[15.5px] items-center justify-center rounded-[4.5px] border-[1.5px]"
                                style={{
                                  background: selected[school.id] ? "#0d2315" : "#fff",
                                  borderColor: selected[school.id] ? "#0d2315" : "var(--color-border-default)"
                                }}
                                aria-label={`Select ${school.name}`}
                              >
                                {selected[school.id] ? <span className="block h-2 w-2 rounded-[2px] bg-white" /> : null}
                              </button>
                            </td>
                            <td className="border-b border-[#F2F7F4] px-[16px] py-3 align-top">
                              <Link href={`/super-admin/schools/${school.id}`} className="group flex items-center gap-3">
                                <span className="flex h-[31px] w-[31px] shrink-0 items-center justify-center rounded-[10px] bg-[#F0F5F2] font-(--font-heading) text-[11px] font-bold text-[#0D2315]">
                                  {initials(school.name)}
                                </span>
                                <span className="min-w-0">
                                  <span className="block truncate text-[12px] font-semibold text-[#0D2315] group-hover:text-[#12796A]">
                                    {school.name}
                                  </span>
                                  <span className="block truncate text-[11px] text-[#5f6e65]">{[school.city, school.state].filter(Boolean).join(", ") || "—"}</span>
                                </span>
                              </Link>
                            </td>
                            <td className={`border-b border-[#F2F7F4] px-[16px] py-3 align-top ${hide("tier")}`}>{planLabel(school.plan, school.tier)}</td>
                            <td className={`border-b border-[#F2F7F4] px-[16px] py-3 align-top ${hide("status")}`}>
                              <span className="inline-flex items-center rounded-full px-[9px] py-[3px] text-[11px] font-bold" style={{ background: tone.bg, color: tone.fg }}>
                                {tone.label}
                              </span>
                            </td>
                            <td className={`border-b border-[#F2F7F4] px-[16px] py-3 align-top ${hide("risk")}`}>
                              <span className="inline-flex items-center rounded-full px-[9px] py-[3px] text-[11px] font-bold" style={{ background: verificationColors.bg, color: verificationColors.fg }}>
                                {verification.label}
                              </span>
                              <div className="mt-[2.5px] max-w-[160px] truncate text-[11px] text-[#5f6e65]">{verification.note}</div>
                            </td>
                            <td className={`border-b border-[#F2F7F4] px-[16px] py-3 align-top ${hide("students")}`}>{school.totalStudents.toLocaleString()}</td>
                            <td className={`border-b border-[#F2F7F4] px-[16px] py-3 align-top ${hide("login")}`}>
                              {school.lastSuccessfulLoginAt ? (
                                formatDate(school.lastSuccessfulLoginAt)
                              ) : (
                                <span className="font-semibold text-[#B23B3B]">Never</span>
                              )}
                            </td>
                            <td className={`border-b border-[#F2F7F4] px-[16px] py-3 align-top ${hide("renewal")}`}>{renewalText(school)}</td>
                            <td className={`border-b border-[#F2F7F4] px-[16px] py-3 align-top ${hide("churn")}`}>
                              <div className="flex items-center gap-[7px]">
                                <div className="h-[4px] w-[26px] flex-none overflow-hidden rounded-full bg-[#EDF3EF]">
                                  <div className="h-full rounded-full" style={{ width: `${risk}%`, background: riskColor(risk) }} />
                                </div>
                                <span className="text-[11px] font-semibold" style={{ color: riskColor(risk) }}>{risk}</span>
                              </div>
                            </td>
                            <td className="border-b border-[#F2F7F4] px-[16px] py-3 align-top">
                              <ActionMenu compact triggerLabel={`Actions for ${school.name}`}>
                                <ActionMenuLink href="/super-admin/schools?tab=approval-queue">Open risk review</ActionMenuLink>
                                <ActionMenuLink href={`/super-admin/schools/${school.id}`}>Open school profile</ActionMenuLink>
                                <ActionMenuButton onClick={() => { selectOnly(school.id);                                     setNotifyDialogOpen(true); }}>Send notification</ActionMenuButton>
                                <ActionMenuButton onClick={() => { selectOnly(school.id);                                     setManagerDialogOpen(true); }}>Assign account manager</ActionMenuButton>
                                {/* Only where there is a trial to extend: the endpoint moves the school onto
                                    TRIAL, so offering it on a paying school would be offering to undo the sale. */}
                                {canExtendTrial(school) ? (
                                  <ResourceActionDialog
                                    triggerLabel="Extend trial"
                                    title={`Extend trial — ${school.name}`}
                                    description="Adds days to the trial and moves the billing date with it. The reason and who approved it are written to the audit trail."
                                    endpoint={`/api/super-admin/billing/${school.id}/extend-trial`}
                                    method="POST"
                                    variant="menu"
                                    submitLabel="Extend trial"
                                    fields={[
                                      { name: "days", label: "Days to add", type: "number", defaultValue: 14, min: 1, max: 365 },
                                      { name: "reason", label: "Why the trial is being extended", type: "textarea", required: true, placeholder: "e.g. Migration from their old system slipped two weeks" }
                                    ]}
                                  />
                                ) : null}
                                <ResourceActionDialog
                                  triggerLabel={school.status === "SUSPENDED" ? "Reactivate account" : "Suspend account"}
                                  title={`${school.status === "SUSPENDED" ? "Reactivate" : "Suspend"} — ${school.name}`}
                                  description="Every status change requires a logged reason and is written to the audit trail."
                                  endpoint={`/api/super-admin/schools/${school.id}/status`}
                                  method="PATCH"
                                  variant={school.status === "SUSPENDED" ? "menu" : "menuDanger"}
                                  submitLabel="Update status"
                                  confirmLabel="Confirm"
                                  confirmMessage="This changes tenant access for all school users and is fully audited."
                                  fields={[
                                    { name: "status", label: "New status", type: "select", defaultValue: school.status === "SUSPENDED" ? "ACTIVE" : "SUSPENDED", options: statusChangeOptions },
                                    ...REACTIVATION_FIELDS,
                                    { name: "reason", label: "Reason", type: "textarea", required: true }
                                  ]}
                                />
                              </ActionMenu>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </>
        )}
      </div>

      {paginationFooter}

      <Modal open={statusDialogOpen} onClose={() => setStatusDialogOpen(false)} title="Batch status change" subtitle={`Update ${selectedIds.length} school(s) at once. This is fully audited.`}>
        <div className="grid gap-4">
          <label className="block">
            <span className="mb-1.5 block text-[11px] font-semibold text-(--color-text-secondary)">New status</span>
            <select
              value={statusValue}
              onChange={(event) => setStatusValue(event.target.value)}
              className="field-control h-10 w-full rounded-[9px] text-[12px]"
            >
              {statusChangeOptions.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </label>
          {statusValue === "ACTIVE" ? (
            <>
              <label className="block">
                <span className="mb-1.5 block text-[11px] font-semibold text-(--color-text-secondary)">Active for how long</span>
                <select value={statusDuration} onChange={(event) => setStatusDuration(event.target.value)} className="field-control h-10 w-full rounded-[9px] text-[12px]">
                  {REACTIVATION_LENGTHS.map((length) => (
                    <option key={length} value={length}>{length}</option>
                  ))}
                </select>
                <span className="mt-1 block text-[11px] text-[#5f6e65]">Indefinitely keeps the school active until somebody changes it. A period suspends it again by itself when it ends.</span>
              </label>
              {statusDuration === "Until a date" ? (
                <label className="block">
                  <span className="mb-1.5 block text-[11px] font-semibold text-(--color-text-secondary)">Active through</span>
                  <input type="date" value={statusUntil} onChange={(event) => setStatusUntil(event.target.value)} className="field-control h-10 w-full rounded-[9px] text-[12px]" />
                </label>
              ) : null}
            </>
          ) : null}
          <label className="block">
            <span className="mb-1.5 block text-[11px] font-semibold text-(--color-text-secondary)">Reason</span>
            <textarea
              value={statusReason}
              onChange={(event) => setStatusReason(event.target.value)}
              rows={3}
              className="field-control w-full rounded-[9px] text-[12px]"
              placeholder="Why are these schools changing status?"
            />
          </label>
        </div>
        <InlineNotice notice={dialogNotice.notice} onDismiss={dialogNotice.clear} className="mt-4" />
        <div className="sticky bottom-[-20px] mx-[-23.5px] mb-[-20px] mt-5 flex items-center justify-end gap-2 border-t border-[#EDF3EF] bg-[#FBFDFC] px-[23.5px] py-[13.5px]">
          <button type="button" onClick={() => setStatusDialogOpen(false)} disabled={submitting} className="btn-secondary h-10 px-5 disabled:cursor-not-allowed disabled:opacity-50">Cancel</button>
          <button type="button" onClick={submitBatchStatus} disabled={submitting} className="btn-primary h-10 px-6 disabled:cursor-not-allowed disabled:opacity-60">
            {submitting ? "Updating…" : `Update ${selectedIds.length} school(s)`}
          </button>
        </div>
      </Modal>

      <Modal open={managerDialogOpen} onClose={() => setManagerDialogOpen(false)} title="Assign account manager" subtitle={`Applies to ${selectedIds.length} school(s).`}>
        <div className="grid gap-4">
          <label className="block">
            <span className="mb-1.5 block text-[11px] font-semibold text-(--color-text-secondary)">Account manager</span>
            <select
              value={managerEmail}
              onChange={(event) => setManagerEmail(event.target.value)}
              className="field-control h-10 w-full rounded-[9px] text-[12px]"
            >
              <option value="">Choose a team member</option>
              {managerOptions.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
            <span className="mt-1.5 block text-[11px] text-(--color-text-muted)">Only active back-office team members are listed.</span>
          </label>
        </div>
        <InlineNotice notice={dialogNotice.notice} onDismiss={dialogNotice.clear} className="mt-4" />
        <div className="sticky bottom-[-20px] mx-[-23.5px] mb-[-20px] mt-5 flex items-center justify-end gap-2 border-t border-[#EDF3EF] bg-[#FBFDFC] px-[23.5px] py-[13.5px]">
          <button type="button" onClick={() => setManagerDialogOpen(false)} disabled={submitting} className="btn-secondary h-10 px-5 disabled:cursor-not-allowed disabled:opacity-50">Cancel</button>
          <button type="button" onClick={submitAccountManager} disabled={submitting} className="btn-primary h-10 px-6 disabled:cursor-not-allowed disabled:opacity-60">
            {submitting ? "Assigning…" : `Assign to ${selectedIds.length} school(s)`}
          </button>
        </div>
      </Modal>

      <Modal open={notifyDialogOpen} onClose={() => setNotifyDialogOpen(false)} title="Send notification" subtitle={`Creates a targeted announcement for ${selectedIds.length} school(s).`}>
        <div className="grid gap-4">
          <label className="block">
            <span className="mb-1.5 block text-[11px] font-semibold text-(--color-text-secondary)">Title</span>
            <input
              value={notifyTitle}
              onChange={(event) => setNotifyTitle(event.target.value)}
              className="field-control h-10 w-full rounded-[9px] text-[12px]"
              placeholder="e.g. Scheduled maintenance this weekend"
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-[11px] font-semibold text-(--color-text-secondary)">Message</span>
            <textarea
              value={notifyBody}
              onChange={(event) => setNotifyBody(event.target.value)}
              rows={4}
              className="field-control w-full rounded-[9px] text-[12px]"
              placeholder="What do these schools need to know?"
            />
          </label>
        </div>
        <InlineNotice notice={dialogNotice.notice} onDismiss={dialogNotice.clear} className="mt-4" />
        <div className="sticky bottom-[-20px] mx-[-23.5px] mb-[-20px] mt-5 flex items-center justify-end gap-2 border-t border-[#EDF3EF] bg-[#FBFDFC] px-[23.5px] py-[13.5px]">
          <button type="button" onClick={() => setNotifyDialogOpen(false)} disabled={submitting} className="btn-secondary h-10 px-5 disabled:cursor-not-allowed disabled:opacity-50">Cancel</button>
          <button type="button" onClick={submitNotification} disabled={submitting} className="btn-primary h-10 px-6 disabled:cursor-not-allowed disabled:opacity-60">
            {submitting ? "Sending…" : `Send to ${selectedIds.length} school(s)`}
          </button>
        </div>
      </Modal>
    </section>
  );
}
