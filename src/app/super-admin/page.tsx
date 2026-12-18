import { getServerSession } from "@/lib/auth/session";
import { apiGet, apiGetEnvelope, isRefusal, observe } from "@/lib/api/server";
import { localContracts } from "@/lib/api/local-contracts.zod";
import { SuperAdminAnalyticsOverviewSchema, SuperAdminRevenueReportSchema, SuperAdminRevenueViewSchema } from "@/lib/domain/types.zod";
import { roleLabels } from "@/lib/auth/roles";
import { DashboardExportButton, type DashboardExportRow } from "@/components/super-admin/dashboard-export-button";
import type {
  SuperAdminAnalyticsOverview,
  SuperAdminPartnerCommissionSummaryRow,
  SuperAdminRevenueReport,
  SuperAdminRevenueView
} from "@/lib/domain/types";
import { formatCurrency, formatDate } from "@/lib/utils/formatters";
import Link from "next/link";
import type { Route } from "next";
import { Sparkles } from "lucide-react";
import { HEALTH_THRESHOLDS, deliveryFailureLevel, infrastructureAlertLevel, responseLevel, seconds, syncFailureLevel, uptimeLevel, type HealthLevel } from "@/lib/domain/health-thresholds";

type DashboardPrivacyRequest = {
  id: string;
  type: string;
  status: string;
  subject: string;
  school?: { name: string } | null;
  createdAt: string;
};

type DashboardSecurityIncident = {
  id: string;
  type: string;
  severity: string;
  status: string;
  detectedAt: string;
};

type DashboardSecurityView = {
  privacy: DashboardPrivacyRequest[];
  incidents: DashboardSecurityIncident[];
};

const NDPA_RESPONSE_WINDOW_DAYS = 30;
const BREACH_CONTAINMENT_HOURS = 72;

function platformGreeting(role: string, name?: string) {
  const firstName = name?.split(" ")[0] ?? "there";
  const titles: Record<string, string> = {
    PLATFORM_OWNER: `Good day, ${firstName}. Here is the whole platform.`,
    SUPER_ADMIN: `Good day, ${firstName}. Here is the whole platform.`,
    PLATFORM_ADMIN: `Good day, ${firstName}. Platform operations are ready.`,
    SUPPORT_AGENT: `Good day, ${firstName}. Your support queue is ready.`,
    SALES_MANAGER: `Good day, ${firstName}. Pipeline and trials are ready.`,
    FINANCE_MANAGER: `Good day, ${firstName}. Revenue and billing are ready.`,
    DEVELOPER: `Good day, ${firstName}. Technical controls are ready.`
  };
  return titles[role] ?? `Good day, ${firstName}.`;
}

function platformProfile(role?: string) {
  const profiles: Record<string, { eyebrow: string; mission: string; focus: string[]; actions: Array<{ label: string; href: string; description: string }> }> = {
    PLATFORM_OWNER: {
      eyebrow: "Platform command center",
      mission: "Growth, revenue, school health, risk and compliance — read live from every module and filtered to your data scope.",
      focus: ["Tenant growth", "MRR / ARR", "Risk", "Product health"],
      actions: [
        { label: "Schools", href: "/super-admin/schools", description: "Open tenant management." },
        { label: "Billing", href: "/super-admin/billing", description: "Review subscription revenue." },
        { label: "Analytics", href: "/super-admin/analytics", description: "Inspect platform growth." }
      ]
    },
    PLATFORM_ADMIN: {
      eyebrow: "Platform admin cockpit",
      mission: "Keep tenant operations, user support, billing status, and security controls stable.",
      focus: ["Tenant operations", "Users", "Security", "Support"],
      actions: [
        { label: "Users", href: "/super-admin/users", description: "Support platform users." },
        { label: "Schools", href: "/super-admin/schools", description: "Manage tenants." },
        { label: "Security", href: "/super-admin/security", description: "Review access events." }
      ]
    },
    SUPPORT_AGENT: {
      eyebrow: "Support operations cockpit",
      mission: "Resolve tenant issues quickly with school, user, audit, and support visibility.",
      focus: ["Support queue", "User lookup", "Tenant context", "Audit trail"],
      actions: [
        { label: "Support", href: "/super-admin/support", description: "Open support workspace." },
        { label: "Users", href: "/super-admin/users", description: "Find affected users." },
        { label: "Schools", href: "/super-admin/schools", description: "Check tenant status." }
      ]
    },
    SALES_MANAGER: {
      eyebrow: "Sales growth cockpit",
      mission: "Track trials, plan mix, school signups, and conversion opportunities.",
      focus: ["Trials", "Plan mix", "Signups", "Pipeline"],
      actions: [
        { label: "CRM", href: "/super-admin/crm", description: "Open sales pipeline." },
        { label: "Schools", href: "/super-admin/schools", description: "Review trial tenants." },
        { label: "Analytics", href: "/super-admin/analytics", description: "Inspect growth trends." }
      ]
    },
    FINANCE_MANAGER: {
      eyebrow: "Platform finance cockpit",
      mission: "Track subscriptions, MRR, ARR, renewals, overdue billing, and plan distribution.",
      focus: ["MRR", "ARR", "Renewals", "Plan mix"],
      actions: [
        { label: "Billing", href: "/super-admin/billing", description: "Open subscription billing." },
        { label: "Analytics", href: "/super-admin/analytics", description: "Review revenue." },
        { label: "Schools", href: "/super-admin/schools", description: "Inspect tenant billing status." }
      ]
    },
    DEVELOPER: {
      eyebrow: "Developer operations cockpit",
      mission: "Watch platform health, security events, feature flags, and tenant risk indicators.",
      focus: ["Feature flags", "Security", "Audit logs", "Platform health"],
      actions: [
        { label: "Feature flags", href: "/super-admin/feature-flags", description: "Review rollout controls." },
        { label: "Security", href: "/super-admin/security", description: "Inspect security events." },
        { label: "Audit logs", href: "/super-admin/audit-logs", description: "Open platform audit trail." }
      ]
    }
  };
  return profiles[role ?? ""] ?? profiles.PLATFORM_OWNER;
}

function formatPercent(value: number) {
  return `${Math.round(value * 10) / 10}%`;
}

function formatHours(value: number) {
  if (!value) return "0h";
  return `${value}h`;
}

type HealthTone = "good" | "warn" | "danger";

const toneColors: Record<HealthTone, { bg: string; fg: string }> = {
  good: { bg: "var(--color-success-dim)", fg: "var(--color-success)" },
  warn: { bg: "var(--color-warning-dim)", fg: "var(--color-warning)" },
  danger: { bg: "var(--color-danger-dim)", fg: "var(--color-danger)" }
};

function CardHeader({ title, meta, sub }: { title: string; meta?: string; sub?: string }) {
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[13px] font-semibold text-(--color-text-primary)">{title}</h2>
        {meta ? <p className="shrink-0 text-[11px] text-[#5E6D64]">{meta}</p> : null}
      </div>
      {sub ? <p className="mt-1.5 text-[11px] leading-5 text-[#5f6e65]">{sub}</p> : null}
    </div>
  );
}

function Sparkline({ values, stroke, fill, dot, width = 132, height = 30 }: { values: number[]; stroke: string; fill: string; dot: string; width?: number; height?: number }) {
  if (values.length < 2) return null;
  const w = width;
  const h = height;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const range = max - min || 1;
  const points = values.map((value, index) => {
    const x = (index / (values.length - 1)) * w;
    const y = h - ((value - min) / range) * h;
    return [x, y] as const;
  });
  const line = points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = `M${points[0][0]},${h} ` + points.map(([x, y]) => `L${x.toFixed(1)},${y.toFixed(1)}`).join(" ") + ` L${points[points.length - 1][0]},${h} Z`;
  const [endX, endY] = points[points.length - 1];
  return (
    <svg width="100%" height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid meet" fill="none" className="flex-1 shrink-0" style={{ height: h, maxWidth: w }}>
      <path d={area} fill={fill} />
      <polyline points={line} fill="none" stroke={stroke} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      <circle cx={endX} cy={endY} r={2.4} fill={dot} />
    </svg>
  );
}

function StatusPill({ tone, label }: { tone: HealthTone; label: string }) {
  const colors = toneColors[tone];
  return (
    <span className="inline-flex items-center rounded-full px-[9px] py-[3px] text-[11px] font-bold" style={{ background: colors.bg, color: colors.fg }}>
      {label}
    </span>
  );
}

/** The pill for a health figure: the level comes from the shared thresholds, the same ones Infrastructure › Health applies. */
function healthPill(level: HealthLevel): { tone: HealthTone; label: string } {
  if (level === "NOT_MEASURED") return { tone: "warn", label: "Not measured" };
  if (level === "HEALTHY") return { tone: "good", label: "Healthy" };
  return level === "WARNING" ? { tone: "warn", label: "Watch" } : { tone: "danger", label: "Critical" };
}

/** The obligations the command centre always shows, due or not — the ones a regulator asks about first. */
const WATCHED_OBLIGATIONS = new Set(["REGISTRATION", "DPO", "DPIA", "ANNUAL_AUDIT"]);

/** The part of the compliance register the command centre's watch reads. */
type ComplianceWatchFeed = {
  obligations: Array<{ id: string; code: string; title: string; state: string; dueAt: string | null; daysToDue: number | null; reference: string | null; ownerRole: string }>;
  nextFiling: { title: string; dueAt: string | null; days: number | null } | null;
};

/** A read whose refusal the page can live without. Only a refusal: everything else is still thrown. */
async function orRefused<T>(reading: Promise<T>): Promise<T | null> {
  try {
    return await reading;
  } catch (error) {
    if (isRefusal(error)) return null;
    throw error;
  }
}

const tierColors = ["#12796A", "#3F9C86", "#7FBBA8", "#B7D6C9", "#DEE8E2", "#0D2315"];

export default async function SuperAdminDashboardPage() {
  const session = await getServerSession();
  const [overview, revenue, revenueReport, commissionSummary, securityData, complianceEnvelope] = await Promise.all([
    apiGet("/api/super-admin/analytics/overview", observe<SuperAdminAnalyticsOverview>(SuperAdminAnalyticsOverviewSchema)),
    // What this cockpit costs and earns is not every internal role's to see: a Support Agent and a
    // Developer are refused the money reads by the API, as they should be. Losing the whole page
    // over that was wrong — the refusal costs its own panel and nothing else. Anything other than
    // a refusal still throws, so a real failure is still loud.
    orRefused(apiGet("/api/super-admin/analytics/revenue", observe<SuperAdminRevenueView>(SuperAdminRevenueViewSchema))),
    orRefused(apiGet("/api/super-admin/analytics/revenue-report", observe<SuperAdminRevenueReport>(SuperAdminRevenueReportSchema))),
    orRefused(apiGetEnvelope<SuperAdminPartnerCommissionSummaryRow[]>("/api/super-admin/partners/commission-summary").then((envelope) => envelope.data ?? [])),
    // Security is another read that is not every role's — a Finance Lead is refused it. Losing the
    // incidents and requests costs those rows of the watch; the obligations beside them stay.
    orRefused(apiGet("/api/super-admin/security", observe<DashboardSecurityView>(localContracts["src/app/super-admin/page.tsx#96259927"]))),
    // The obligations register, which is where the regulator's own artefacts live — registration,
    // the DPO, the DPIA and what is filed next. Only the few fields the watch draws are read.
    apiGetEnvelope<ComplianceWatchFeed>("/api/super-admin/compliance").catch(() => ({ data: null }))
  ]);
  const obligations = complianceEnvelope.data?.obligations ?? [];

  const profile = platformProfile(session?.role ?? "PLATFORM_OWNER");
  const commandCenter = overview.commandCenter ?? {
    pulse: {
      totalActiveSchools: overview.schools.active,
      totalStudents: overview.users.students,
      schoolsOnline: 0,
      uptime30Day: null,
      offlineSyncQueueSize: 0,
      lastSuccessfulBackupAt: null
    },
    revenueSnapshot: {
      currentMonthRevenue: overview.revenue.mrr,
      currentTermCollected: overview.revenue.mrr,
      currentTermInvoiced: overview.revenue.mrr,
      overdueBalances: 0,
      overdueAging: [],
      overdueSchoolCount: 0,
      newlyOverdueLast30Days: 0,
      monthOverMonthGrowth: 0,
      newMrrThisMonth: 0,
      newMrrDeltaPct: null,
      newMrrBars: [],
      notificationCreditRevenue: 0,
      notificationCreditDeltaPct: null,
      notificationCreditBars: [],
      reconciledToBank: 0,
      reconciledCount: 0,
      reconciledDeltaPct: null,
      reconciledBars: [],
      unreconciledTotal: 0,
      unreconciledCount: 0,
      unreconciledOverSevenDays: 0,
      oldestUnreconciledDays: null,
      unreconciledBars: []
    },
    subscriptionHealth: {
      trialsExpiringNext7Days: 0,
      churnRiskSchools: 0,
      gracePeriodSchools: overview.schools.suspended
    },
    onboardingPipeline: {
      pendingVerification: overview.schools.trial,
      schoolsInTrial: overview.schools.trial,
      stuckMidOnboarding: 0,
      convertedThisWeek: overview.signups.last7Days
    },
    supportQueue: {
      totalOpenTickets: 0,
      criticalOpenTickets: 0,
      ticketsBreachingSla: 0,
      averageResolutionHoursThisWeek: 0,
      averageResolutionHoursLastWeek: 0
    },
    systemHealth: {
      apiUptime: null,
      averageResponseMs: null,
      syncFailureRate24h: 0,
      notificationDeliveryRate: null,
      activeInfrastructureAlerts: 0
    },
    geography: [],
    alerts: []
  };

  const pulseCells: Array<{ label: string; value: string; tone: HealthTone }> = [
    { label: "Active schools", value: commandCenter.pulse.totalActiveSchools.toLocaleString(), tone: "good" },
    { label: "Total students", value: commandCenter.pulse.totalStudents.toLocaleString(), tone: "good" },
    { label: "Online now", value: commandCenter.pulse.schoolsOnline.toLocaleString(), tone: "good" },
    { label: "Uptime (30d)", value: commandCenter.pulse.uptime30Day === null ? "Not measured" : formatPercent(commandCenter.pulse.uptime30Day), tone: commandCenter.pulse.uptime30Day !== null && commandCenter.pulse.uptime30Day >= 99.5 ? "good" : "warn" },
    { label: "Sync queue", value: commandCenter.pulse.offlineSyncQueueSize.toLocaleString(), tone: commandCenter.pulse.offlineSyncQueueSize > 0 ? "warn" : "good" },
    { label: "Last backup", value: commandCenter.pulse.lastSuccessfulBackupAt ? formatDate(commandCenter.pulse.lastSuccessfulBackupAt) : "Not logged", tone: commandCenter.pulse.lastSuccessfulBackupAt && !commandCenter.pulse.backupStale ? "good" : "danger" }
  ];

  const revenueSparkline = (revenue?.monthlyRevenue ?? []).slice(-8).map((item) => item.amount);

  const collectedPct = commandCenter.revenueSnapshot.currentTermInvoiced > 0
    ? Math.min(100, Math.round((commandCenter.revenueSnapshot.currentTermCollected / commandCenter.revenueSnapshot.currentTermInvoiced) * 1000) / 10)
    : 0;
  const collectionGap = Math.max(0, commandCenter.revenueSnapshot.currentTermInvoiced - commandCenter.revenueSnapshot.currentTermCollected);
  const overdueAgingMax = Math.max(...commandCenter.revenueSnapshot.overdueAging.map((band) => band.amount), 1);
  const overdueBandTone: Record<string, "warn" | "bad"> = { "0-30 days": "warn", "31-60 days": "warn", "60+ days": "bad" };

  type RevenueTile = { label: string; value: string; secondary: string; delta: string; since: string; positive: boolean; bars: number[] };
  const revenueTiles: RevenueTile[] = [
    {
      label: "Reconciled to bank",
      value: formatCurrency(commandCenter.revenueSnapshot.reconciledToBank),
      secondary: "this month",
      delta: commandCenter.revenueSnapshot.reconciledDeltaPct === null ? "—" : `${commandCenter.revenueSnapshot.reconciledDeltaPct >= 0 ? "+" : ""}${commandCenter.revenueSnapshot.reconciledDeltaPct}%`,
      since: "vs last month",
      positive: (commandCenter.revenueSnapshot.reconciledDeltaPct ?? 0) >= 0,
      bars: commandCenter.revenueSnapshot.reconciledBars
    },
    {
      label: "Recorded, not yet matched",
      value: formatCurrency(commandCenter.revenueSnapshot.unreconciledTotal),
      secondary: `${commandCenter.revenueSnapshot.unreconciledCount} payment${commandCenter.revenueSnapshot.unreconciledCount === 1 ? "" : "s"}`,
      delta: `${commandCenter.revenueSnapshot.unreconciledOverSevenDays} over 7 days`,
      since: commandCenter.revenueSnapshot.oldestUnreconciledDays === null ? "none pending" : `oldest is ${commandCenter.revenueSnapshot.oldestUnreconciledDays}d`,
      positive: commandCenter.revenueSnapshot.unreconciledOverSevenDays === 0,
      bars: commandCenter.revenueSnapshot.unreconciledBars
    },
    {
      label: "New recurring revenue",
      value: formatCurrency(commandCenter.revenueSnapshot.newMrrThisMonth),
      secondary: `${overview.signups.last30Days} school(s) signed up`,
      delta: commandCenter.revenueSnapshot.newMrrDeltaPct === null ? "—" : `${commandCenter.revenueSnapshot.newMrrDeltaPct >= 0 ? "+" : ""}${commandCenter.revenueSnapshot.newMrrDeltaPct}%`,
      since: "vs last month",
      positive: (commandCenter.revenueSnapshot.newMrrDeltaPct ?? 0) >= 0,
      bars: commandCenter.revenueSnapshot.newMrrBars
    },
    {
      label: "Notification credit revenue",
      value: formatCurrency(commandCenter.revenueSnapshot.notificationCreditRevenue),
      secondary: revenueReport ? `${formatPercent(revenueReport.creditRevenueSharePct)} of platform revenue` : "Share of platform revenue is not yours to see",
      delta: commandCenter.revenueSnapshot.notificationCreditDeltaPct === null ? "—" : `${commandCenter.revenueSnapshot.notificationCreditDeltaPct >= 0 ? "+" : ""}${commandCenter.revenueSnapshot.notificationCreditDeltaPct}%`,
      since: "vs last month",
      positive: (commandCenter.revenueSnapshot.notificationCreditDeltaPct ?? 0) >= 0,
      bars: commandCenter.revenueSnapshot.notificationCreditBars
    }
  ];

  const tierTotal = (revenue?.schoolsByPlan ?? []).reduce((sum, item) => sum + item.count, 0) || 1;

  function complianceCountdown(deadline: Date) {
    const days = Math.ceil((deadline.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
    if (days < 0) return { countdown: `${Math.abs(days)}d overdue`, tone: "danger" as HealthTone, deadline };
    if (days <= 3) return { countdown: `${days}d left`, tone: "danger" as HealthTone, deadline };
    if (days <= 10) return { countdown: `${days}d left`, tone: "warn" as HealthTone, deadline };
    return { countdown: `${days}d left`, tone: "good" as HealthTone, deadline };
  }

  const complianceWatchItems = [
    ...(securityData?.privacy ?? [])
      .filter((request) => request.status === "OPEN" || request.status === "IN_REVIEW")
      .map((request) => {
        const deadline = new Date(new Date(request.createdAt).getTime() + NDPA_RESPONSE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
        const countdown = complianceCountdown(deadline);
        return {
          id: request.id,
          label: `${request.type.replaceAll("_", " ")} request — ${request.subject}`,
          detail: `${request.school?.name ?? "Platform-wide"} · opened ${formatDate(request.createdAt)} · NDPA 30-day response window`,
          ...countdown,
          fixed: false
        };
      }),
    ...(securityData?.incidents ?? [])
      .filter((incident) => incident.status !== "RESOLVED")
      .map((incident) => {
        const deadline = new Date(new Date(incident.detectedAt).getTime() + BREACH_CONTAINMENT_HOURS * 60 * 60 * 1000);
        const countdown = complianceCountdown(deadline);
        return {
          id: incident.id,
          label: `${incident.type} incident containment`,
          detail: `${incident.severity} severity · detected ${formatDate(incident.detectedAt)} · 72h containment window`,
          ...countdown,
          // A breach nobody has closed is red from the moment it is known, however much of the
          // 72 hours is left. The clock running is not the same as the duty being met, and this
          // is the one row on the page that cannot be put aside.
          tone: "danger" as HealthTone,
          fixed: true
        };
      }),
    // The regulator's own artefacts: whether registration stands, whether a DPO is named and
    // registered, whether the impact assessment is current, and what is due next.
    ...obligations
      .filter((row) => WATCHED_OBLIGATIONS.has(row.code) || row.state === "OVERDUE")
      .map((row) => {
        const deadline = row.dueAt ? new Date(row.dueAt) : null;
        const countdown = deadline
          ? complianceCountdown(deadline)
          : { countdown: row.state === "COMPLIANT" ? "In order" : "No date set", tone: (row.state === "COMPLIANT" ? "good" : "warn") as HealthTone, deadline: new Date(8640000000000000) };
        return {
          id: `obligation-${row.id}`,
          label: row.title,
          detail: `${row.ownerRole} · ${row.reference ? `${row.reference} · ` : ""}${row.state.toLowerCase().replaceAll("_", " ")}`,
          ...countdown,
          tone: row.state === "OVERDUE" ? ("danger" as HealthTone) : countdown.tone,
          fixed: false
        };
      })
  ].sort((left, right) => left.deadline.getTime() - right.deadline.getTime()).slice(0, 8);
  const nextFiling = complianceEnvelope.data?.nextFiling ?? null;

  const commissionWatchItems = [...(commissionSummary ?? [])]
    .sort((left, right) => right.totalCommissionOwed - left.totalCommissionOwed)
    .slice(0, 5);

  const geoRevenueByState = new Map((revenueReport?.revenueByState ?? []).map((item) => [item.state, item.revenue]));

  const healthFlags = [
    { label: "Trials expiring 7d", value: commandCenter.subscriptionHealth.trialsExpiringNext7Days, tone: "warn" as HealthTone },
    { label: "Churn-risk flagged", value: commandCenter.subscriptionHealth.churnRiskSchools, tone: "danger" as HealthTone },
    { label: "In grace period", value: commandCenter.subscriptionHealth.gracePeriodSchools, tone: "good" as HealthTone }
  ];

  const pipelineStages = [
    { label: "Open cases (Reviews & Cases)", value: commandCenter.onboardingPipeline.pendingVerification },
    { label: "In trial", value: commandCenter.onboardingPipeline.schoolsInTrial },
    { label: "Stuck mid-onboarding", value: commandCenter.onboardingPipeline.stuckMidOnboarding },
    { label: "Converted this week", value: commandCenter.onboardingPipeline.convertedThisWeek }
  ];
  const pipelineMax = Math.max(...pipelineStages.map((stage) => stage.value), 1);

  const geographyMax = Math.max(...commandCenter.geography.map((item) => item.schoolCount), 1);

  const health = commandCenter.systemHealth;
  const T = HEALTH_THRESHOLDS;
  const deliveryFailure = health.notificationDeliveryRate === null ? null : Math.round((100 - health.notificationDeliveryRate) * 10) / 10;
  const systemHealthRows: Array<{ key: string; label: string; value: string | number; level: HealthLevel; threshold: string }> = [
    { key: "apiUptime", label: "API uptime", value: health.apiUptime === null ? "Not measured" : formatPercent(health.apiUptime), level: uptimeLevel(health.apiUptime), threshold: `warn below ${T.apiUptime.warnBelow}%, critical below ${T.apiUptime.criticalBelow}%` },
    { key: "averageResponseMs", label: "Avg response time", value: health.averageResponseMs === null ? "Not measured" : `${health.averageResponseMs}ms`, level: responseLevel(health.averageResponseMs), threshold: `warn above ${seconds(T.responseMs.warnAbove)}, critical above ${seconds(T.responseMs.criticalAbove)}` },
    { key: "syncFailureRate24h", label: "Sync failure rate (24h)", value: formatPercent(health.syncFailureRate24h), level: syncFailureLevel(health.syncFailureRate24h), threshold: `warn above ${T.syncFailureRate.warnAbove}%, critical above ${T.syncFailureRate.criticalAbove}%` },
    { key: "notificationDeliveryRate", label: "Notification delivery", value: health.notificationDeliveryRate === null ? "Not measured" : formatPercent(health.notificationDeliveryRate), level: deliveryFailureLevel("EMAIL", deliveryFailure), threshold: `warn above ${T.deliveryFailure.EMAIL.warnAbove}% failed, critical above ${T.deliveryFailure.EMAIL.criticalAbove}%` },
    { key: "activeInfrastructureAlerts", label: "Infrastructure alerts", value: health.activeInfrastructureAlerts, level: infrastructureAlertLevel(health.activeInfrastructureAlerts), threshold: `warn at ${T.infrastructureAlerts.warnAtLeast}, critical at ${T.infrastructureAlerts.criticalAtLeast}` }
  ];

  const activityFeed = overview.recentActivity.slice(0, 7);

  const exportRows: DashboardExportRow[] = [
    ...pulseCells.map((cell) => ({ section: "Pulse", label: cell.label, value: cell.value })),
    { section: "Revenue", label: "Revenue collected this month", value: formatCurrency(commandCenter.revenueSnapshot.currentTermCollected) },
    { section: "Revenue", label: "Term invoiced", value: formatCurrency(commandCenter.revenueSnapshot.currentTermInvoiced) },
    { section: "Revenue", label: "Overdue balances", value: formatCurrency(commandCenter.revenueSnapshot.overdueBalances) },
    ...revenueTiles.map((tile) => ({ section: "Revenue", label: tile.label, value: tile.value })),
    { section: "Support", label: "Open tickets", value: String(commandCenter.supportQueue.totalOpenTickets) },
    { section: "Support", label: "SLA breaches", value: String(commandCenter.supportQueue.ticketsBreachingSla) },
    ...systemHealthRows.map((row) => ({ section: "System health", label: row.label, value: String(row.value) }))
  ];

  return (
    <div className="grid gap-[14px]">
      <section className="relative overflow-hidden rounded-[18px] bg-[#0d2315] px-6 py-[27px] text-white md:px-8">
        <div className="pointer-events-none absolute right-[-99px] -top-40 h-[420px] w-[420px] rounded-full border border-[rgba(95,214,180,0.13)]" />
        <div className="pointer-events-none absolute -right-10 top-[-81px] h-[270px] w-[270px] rounded-full border border-[rgba(95,214,180,0.09)]" />
        <div className="pointer-events-none absolute bottom-[-135px] left-[-54px] h-[300px] w-[300px] rounded-full border border-white/5" />
        <div className="relative z-1 flex flex-wrap items-end justify-between gap-[27px]">
          <div className="min-w-0 flex-1">
            <div className="mb-[15.5px] inline-flex items-center gap-2 rounded-full border border-[rgba(255,255,255,0.16)] bg-white/9 px-[12.5px] py-[5.5px]">
              <Sparkles className="h-[11.5px] w-[11.5px] shrink-0 text-[#5FD6B4]" />
              <span className="whitespace-nowrap text-[11px] font-bold uppercase tracking-[0.13em] text-white/84">{profile.eyebrow}</span>
            </div>
            <h1 className="max-w-[600px] text-pretty font-(--font-heading) text-[23.5px] font-extrabold leading-[1.1] tracking-[-0.032em] text-white md:text-[29.5px]">
              {platformGreeting(session?.role ?? "SUPER_ADMIN", session?.name)}
            </h1>
            <p className="mt-3 max-w-[560px] text-pretty text-[12px] leading-[1.55] text-[rgba(255,255,255,0.62)]">
              {profile.mission} {session ? `${roleLabels[session.role]} · Africa/Lagos.` : ""}
            </p>
          </div>
          <div className="flex flex-none flex-wrap items-center gap-2">
            {profile.actions.map((action) => (
              <Link
                key={action.href}
                href={action.href as Route}
                className="whitespace-nowrap rounded-full border border-[rgba(255,255,255,0.18)] bg-white/10 px-4 py-2.5 text-[12px] font-semibold text-white transition hover:bg-white/20"
              >
                {action.label}
              </Link>
            ))}
            <DashboardExportButton rows={exportRows} />
          </div>
        </div>
      </section>

      <section className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl bg-[#0D2315] p-1 sm:grid-cols-3 lg:grid-cols-6">
        {pulseCells.map((cell) => {
          const dotColor = cell.tone === "danger" ? "#e97070" : cell.tone === "warn" ? "#e5b33d" : "#3ee08a";
          const valueColor = cell.tone === "danger" ? "#f0a0a0" : cell.tone === "warn" ? "#f2c766" : "#fff";
          return (
            <div key={cell.label} className="border-white/9 px-[16px] py-4 lg:border-r lg:last:border-r-0">
              <div className="flex items-center gap-[6.5px]">
                <span className="h-[6.5px] w-[6.5px] shrink-0 rounded-full" style={{ background: dotColor }} />
                <p className="truncate text-[11px] font-bold uppercase tracking-[0.09em] text-white/50">{cell.label}</p>
              </div>
              <p className="mt-[8px] truncate font-(--font-mono) text-[20.5px] font-extrabold leading-none tracking-tight" style={{ color: valueColor }}>{cell.value}</p>
            </div>
          );
        })}
      </section>

      <section className="grid gap-3.5 lg:grid-cols-[1.5fr_1fr]">
        <article className="flex flex-col justify-between rounded-[14px] bg-[#0d2315] px-6 pb-5 pt-[20px]">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-[0.07em] text-white/50">Collected against invoiced · Term 1</p>
              <div className="mt-3 flex flex-wrap items-baseline gap-2.5">
                <p className="font-(--font-heading) text-[38px] font-extrabold tracking-tight text-white">{formatCurrency(commandCenter.revenueSnapshot.currentTermCollected)}</p>
                <p className="text-[12px] text-white/55">of {formatCurrency(commandCenter.revenueSnapshot.currentTermInvoiced)} invoiced</p>
              </div>
            </div>
            <div className="w-[200px] shrink-0 opacity-90">
              <Sparkline values={revenueSparkline} stroke="#5FD6B4" fill="rgba(95,214,180,0.16)" dot="#5FD6B4" width={200} height={44} />
            </div>
          </div>
          <div className="mt-5">
            <div className="h-[8px] overflow-hidden rounded-full bg-white/10">
              <div className="h-full rounded-full" style={{ width: `${collectedPct}%`, background: "linear-gradient(90deg,#2FA98F,#5FD6B4)" }} />
            </div>
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-baseline gap-1.5">
                <span className="font-(--font-heading) text-[12px] font-bold text-[#5FD6B4]">{formatPercent(collectedPct)}</span>
                <span className="text-[11px] text-white/55">collected · {formatCurrency(collectionGap)} still to collect</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-bold" style={{ color: commandCenter.revenueSnapshot.monthOverMonthGrowth >= 0 ? "#5FD6B4" : "#F0A0A0" }}>
                  {commandCenter.revenueSnapshot.monthOverMonthGrowth >= 0 ? "+" : ""}{formatPercent(commandCenter.revenueSnapshot.monthOverMonthGrowth)}
                </span>
                <span className="text-[11px] text-white/60">vs last month</span>
              </div>
            </div>
          </div>
        </article>

        <article className="flex flex-col rounded-[14px] border px-[20px] py-5" style={{ borderColor: "#f0dfdf", background: "var(--color-bg-surface)" }}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-[0.07em]" style={{ color: "#8C4F4B" }}>Overdue balances</p>
              <div className="mt-[10px] flex items-baseline gap-2">
                <p className="font-(--font-heading) text-[29px] font-extrabold text-(--color-text-primary)">{formatCurrency(commandCenter.revenueSnapshot.overdueBalances)}</p>
                <p className="text-[11px] text-[#5E6D64]">{commandCenter.revenueSnapshot.overdueSchoolCount} school{commandCenter.revenueSnapshot.overdueSchoolCount === 1 ? "" : "s"}</p>
              </div>
            </div>
            {commandCenter.revenueSnapshot.newlyOverdueLast30Days > 0 ? (
              <div className="flex shrink-0 flex-col items-end gap-0.5">
                <span className="font-(--font-heading) text-[12px] font-bold" style={{ color: "#B23B3B" }}>+{formatCurrency(commandCenter.revenueSnapshot.newlyOverdueLast30Days)}</span>
                <span className="text-right text-[11px] text-[#a9b6ae]">new overdue (30d)</span>
              </div>
            ) : null}
          </div>
          <div className="mt-4 flex flex-col gap-[8px]">
            {commandCenter.revenueSnapshot.overdueAging.map((band) => (
              <div key={band.band}>
                <div className="mb-[4.5px] flex items-baseline justify-between gap-2 text-[11px]">
                  <span className="text-(--color-text-muted)">{band.band}</span>
                  <span className="flex items-baseline gap-1.5">
                    <span className="font-(--font-mono) font-bold text-(--color-text-primary)">{formatCurrency(band.amount)}</span>
                    <span className="text-[11px] text-(--color-text-muted)">{band.count} school{band.count === 1 ? "" : "s"}</span>
                  </span>
                </div>
                <div className="h-[4.5px] overflow-hidden rounded-full bg-(--color-bg-subtle)">
                  <div
                    className="h-full rounded-full"
                    style={{ width: `${(band.amount / overdueAgingMax) * 100}%`, background: overdueBandTone[band.band] === "bad" ? "#B23B3B" : "#D9A22B" }}
                  />
                </div>
              </div>
            ))}
          </div>
        </article>
      </section>

      <section className="grid gap-3.5 md:grid-cols-2 lg:grid-cols-4">
        {revenueTiles.map((tile) => {
          const color = tile.positive ? "#12796A" : "#B23B3B";
          return (
            <article key={tile.label} className="rounded-[14px] border px-[16px] pb-[12.5px] pt-4" style={{ borderColor: "#DEE8E2", background: "#fff" }}>
              <p className="min-h-[28px] text-[11px] leading-[1.35] text-[#5f6e65]">{tile.label}</p>
              <div className="mt-[8px] flex items-baseline gap-[6.5px]">
                <p className="font-(--font-heading) text-[21.5px] font-extrabold tracking-tight text-[#0D2315]">{tile.value}</p>
                <p className="min-w-0 truncate text-[11px] text-[#5E6D64]">{tile.secondary}</p>
              </div>
              <div className="mt-3 flex min-w-0 items-end justify-between gap-2.5">
                <div className="flex shrink-0 flex-col gap-0.5">
                  <span className="font-(--font-heading) text-[11px] font-bold" style={{ color }}>{tile.delta}</span>
                  <span className="whitespace-nowrap text-[11px] text-[#a9b6ae]">{tile.since}</span>
                </div>
                <Sparkline values={tile.bars} stroke={color} fill={tile.positive ? "rgba(18,121,106,0.10)" : "rgba(178,59,59,0.09)"} dot={color} />
              </div>
            </article>
          );
        })}
      </section>

      <section className="grid gap-3.5 xl:grid-cols-[1.35fr_1fr]">
        <section className="surface-card p-5">
          <CardHeader
            title="Regulatory obligations watch"
            meta="Module 10 · NDPA 2023 & GAID 2025"
            sub={securityData
              ? "Registration, the DPO, the impact assessment, every open data-subject request and every unresolved security incident, counted down against its own window. Nothing here is dismissible."
              : "Registration, the DPO and the impact assessment, counted down against each one's own window. Requests and incidents are not open to your role, so they are not counted here. Nothing shown is dismissible."}
          />
          {nextFiling ? (
            <p className="mt-2.5 rounded-[9px] px-[11px] py-[7px] text-[11px] font-semibold" style={{ background: "var(--color-bg-subtle)", color: "var(--color-text-secondary)" }}>
              Next filing: {nextFiling.title}
              {typeof nextFiling.days === "number" ? ` · ${nextFiling.days < 0 ? `${Math.abs(nextFiling.days)}d overdue` : `${nextFiling.days}d left`}` : ""}
            </p>
          ) : null}
          <div className="mt-3.5 grid gap-0">
            {complianceWatchItems.map((item) => {
              const colors = toneColors[item.tone];
              return (
                <div key={item.id} className="flex items-start gap-2.5 border-b border-(--color-border-muted) py-[8px] last:border-b-0">
                  <span className="mt-1.5 h-[6.5px] w-[6.5px] shrink-0 rounded-full" style={{ background: colors.fg }} />
                  <div className="min-w-0 flex-1">
                    <p className="text-[12px] leading-5 text-(--color-text-primary)">{item.label}</p>
                    <p className="mt-0.5 text-[11px] text-(--color-text-muted)">{item.detail}</p>
                  </div>
                  {item.fixed ? (
                    <span className="shrink-0 self-center rounded-full border px-[7px] py-[2px] text-[11px] font-bold uppercase tracking-[0.04em]" style={{ borderColor: toneColors.danger.fg, color: toneColors.danger.fg }}>
                      Cannot be set aside
                    </span>
                  ) : null}
                  <span className="shrink-0 rounded-full px-[9px] py-[3px] text-[11px] font-bold" style={{ background: colors.bg, color: colors.fg }}>{item.countdown}</span>
                </div>
              );
            })}
            {complianceWatchItems.length === 0 ? (
              <p className="rounded-[9px] px-4 py-6 text-center text-sm font-semibold" style={{ background: "var(--color-success-dim)", color: "var(--color-success)" }}>
                {securityData ? "No open compliance obligations." : "No open obligations among the ones your role can see."}
              </p>
            ) : null}
          </div>
        </section>

        <section className="rounded-[14px] border border-[#0d2315] bg-[#0d2315] p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[13px] font-semibold text-white">Channel &amp; commission</h2>
            <p className="text-[11px] text-white/50">Module 13</p>
          </div>
          <p className="mt-2.5 text-[11px] leading-5 text-white/60">Accrued on reconciled revenue only — never on an invoice.</p>
          <div className="mt-3.5 grid gap-0">
            {commissionWatchItems.map((partner) => (
              <div key={partner.partnerId} className="flex items-start justify-between gap-3 border-b border-white/10 py-2.5 last:border-b-0">
                <div className="min-w-0">
                  <p className="text-[12px] leading-5 text-white/86">{partner.partnerName}</p>
                  <p className="mt-0.5 truncate text-[11px] text-white/50">{partner.convertedDealCount} converted deal{partner.convertedDealCount === 1 ? "" : "s"}{partner.territory ? ` · ${partner.territory}` : ""}</p>
                </div>
                <p className="shrink-0 font-(--font-heading) text-[15px] font-bold text-[#5FD6B4]">{formatCurrency(partner.totalCommissionOwed)}</p>
              </div>
            ))}
            {commissionWatchItems.length === 0 ? (
              <p className="py-4 text-center text-[11px] font-semibold text-white/50">
                {commissionSummary ? "No commission activity recorded." : "Commission is not open to your role."}
              </p>
            ) : null}
          </div>
        </section>
      </section>

      <section className="grid gap-3.5 lg:grid-cols-[1.15fr_1fr_1fr]">
        <section className="surface-card p-5">
          <CardHeader title="Subscription health" meta={revenue ? `${tierTotal.toLocaleString()} accounts` : undefined} />
          {revenue && revenue.schoolsByPlan.length > 0 ? (
            <>
              <div className="mt-4 flex h-2.5 overflow-hidden rounded-full bg-(--color-bg-subtle)">
                {revenue.schoolsByPlan.map((item, index) => (
                  <div key={item.plan} style={{ width: `${(item.count / tierTotal) * 100}%`, background: tierColors[index % tierColors.length] }} />
                ))}
              </div>
              <div className="mt-0 grid gap-0">
                {revenue.schoolsByPlan.map((item, index) => (
                  <div key={item.plan} className="flex items-center gap-[8px] py-1.5">
                    <span className="h-[8px] w-[8px] shrink-0 rounded-[2.5px]" style={{ background: tierColors[index % tierColors.length] }} />
                    <span className="flex-1 text-[12px] text-(--color-text-secondary)">{item.plan}</span>
                    <span className="text-[12px] font-semibold text-(--color-text-primary)">{item.count}</span>
                    <span className="w-[34px] text-right text-[11px] text-[#5E6D64]">{Math.round((item.count / tierTotal) * 100)}%</span>
                  </div>
                ))}
              </div>
            </>
          ) : revenue ? null : (
            <p className="mt-4 text-[11px] text-(--color-text-muted)">The plan mix is part of the revenue reads, which your role is not given.</p>
          )}
          <div className="mt-3.5 flex gap-2 border-t border-(--color-border-muted) pt-3.5">
            {healthFlags.map((flag) => {
              const colors = toneColors[flag.tone];
              return (
                <div key={flag.label} className="flex-1 rounded-[9px] px-3 py-[10px]" style={{ background: colors.bg }}>
                  <p className="font-(--font-heading) text-[16px] font-bold leading-none" style={{ color: colors.fg }}>{flag.value}</p>
                  <p className="mt-0.5 text-[11px]" style={{ color: colors.fg }}>{flag.label}</p>
                </div>
              );
            })}
          </div>
        </section>

        <section className="surface-card p-5">
          <CardHeader title="Onboarding & trial pipeline" sub="No approval stage — schools provision instantly." />
          <div className="mt-3.5 grid gap-3.5">
            {pipelineStages.map((stage) => (
              <div key={stage.label}>
                <div className="mb-1.5 flex items-center justify-between text-[12px]">
                  <span className="text-(--color-text-secondary)">{stage.label}</span>
                  <span className="font-(--font-heading) text-[12px] font-bold text-(--color-text-primary)">{stage.value}</span>
                </div>
                <div className="h-[5.5px] overflow-hidden rounded-full bg-(--color-border-muted)">
                  <div className="h-full rounded-full bg-(--color-accent-primary)" style={{ width: `${(stage.value / pipelineMax) * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="surface-card p-5">
          <CardHeader title="Support queue" />
          <div className="mt-3.5 grid gap-0">
            <div className="flex items-center justify-between border-b border-(--color-border-muted) py-2.5">
              <div className="flex items-center gap-2.5">
                <span className="h-[6.5px] w-[6.5px] shrink-0 rounded-full" style={{ background: "var(--color-text-muted)" }} />
                <span className="text-[12px] text-(--color-text-secondary)">Open tickets</span>
              </div>
              <span className="font-(--font-heading) text-[14px] font-bold text-(--color-text-primary)">{commandCenter.supportQueue.totalOpenTickets}</span>
            </div>
            <div className="flex items-center justify-between border-b border-(--color-border-muted) py-2.5">
              <div className="flex items-center gap-2.5">
                <span className="h-[6.5px] w-[6.5px] shrink-0 rounded-full" style={{ background: "var(--color-danger)" }} />
                <span className="text-[12px] text-(--color-text-secondary)">Critical open</span>
              </div>
              <span className="font-(--font-heading) text-[14px] font-bold" style={{ color: commandCenter.supportQueue.criticalOpenTickets > 0 ? "var(--color-danger)" : "var(--color-text-primary)" }}>{commandCenter.supportQueue.criticalOpenTickets}</span>
            </div>
            <div className="flex items-center justify-between border-b border-(--color-border-muted) py-2.5 last:border-b-0">
              <div className="flex items-center gap-2.5">
                <span className="h-[6.5px] w-[6.5px] shrink-0 rounded-full" style={{ background: "var(--color-danger)" }} />
                <span className="text-[12px] text-(--color-text-secondary)">Past their SLA</span>
              </div>
              <span className="font-(--font-heading) text-[14px] font-bold" style={{ color: "var(--color-danger)" }}>{commandCenter.supportQueue.ticketsBreachingSla}</span>
            </div>
            <div className="flex items-center justify-between py-2.5 last:border-b-0">
              <div className="flex items-center gap-2.5">
                <span className="h-[6.5px] w-[6.5px] shrink-0 rounded-full" style={{ background: "var(--color-success)" }} />
                <span className="text-[12px] text-(--color-text-secondary)">Avg resolution this week</span>
              </div>
              <span className="font-(--font-heading) text-[14px] font-bold text-(--color-text-primary)">{formatHours(commandCenter.supportQueue.averageResolutionHoursThisWeek)}</span>
            </div>
          </div>
          {commandCenter.supportQueue.ticketsBreachingSla > 0 ? (
            <div className="mt-3.5 rounded-[9px] border px-3.5 py-2.5" style={{ borderColor: "#f6dede", background: "var(--color-danger-dim)" }}>
              <p className="text-[11px] font-semibold" style={{ color: "var(--color-danger)" }}>
                {commandCenter.supportQueue.ticketsBreachingSla} ticket{commandCenter.supportQueue.ticketsBreachingSla === 1 ? " is" : "s are"} past {commandCenter.supportQueue.ticketsBreachingSla === 1 ? "its" : "their"} SLA — marked “SLA breached” on the Support Board
              </p>
            </div>
          ) : null}
        </section>
      </section>

      <section className="grid items-start gap-[14px] xl:grid-cols-[1.3fr_1fr]">
        <section className="surface-card overflow-hidden p-0">
          <div className="flex items-center justify-between border-b border-(--color-border-muted) px-5 py-4">
            <h2 className="text-[13px] font-semibold text-(--color-text-primary)">Alert centre</h2>
            <p className="text-[11px] font-semibold" style={{ color: "var(--color-accent-primary)" }}>Every alert carries a one-click action</p>
          </div>
          <div className="grid gap-0">
            {commandCenter.alerts.map((alert) => {
              const alertColor = alert.severity === "danger" ? "var(--color-danger)" : "var(--color-warning)";
              return (
                <div key={alert.id} className="flex items-center gap-3 border-b border-(--color-border-muted) px-5 py-3.5 last:border-b-0">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: alertColor }} />
                  <div className="min-w-0 flex-1">
                    <p className="text-[12px] leading-5 text-(--color-text-primary)">{alert.title}</p>
                    <p className="mt-0.5 text-[11px] text-(--color-text-muted)">{alert.detail}</p>
                  </div>
                  <Link
                    href={alert.actionHref as Route}
                    className="shrink-0 text-[11px] font-bold transition hover:underline"
                    style={{ color: "var(--color-accent-primary)" }}
                  >
                    Review
                  </Link>
                </div>
              );
            })}
            {commandCenter.alerts.length === 0 ? (
              <p className="px-5 py-8 text-center text-sm font-semibold" style={{ color: "var(--color-success)" }}>
                No active command-center alerts.
              </p>
            ) : null}
          </div>
        </section>

        <section className="surface-card p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-[13px] font-semibold text-(--color-text-primary)">Activity feed</h2>
            <span className="flex items-center gap-[4.5px] text-[11px] font-semibold" style={{ color: "var(--color-success)" }}>
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: "var(--color-success)" }} />
              Live
            </span>
          </div>
          <div className="mt-3.5 grid gap-0">
            {activityFeed.map((item, index) => (
              <div key={`${item.timestamp}-${index}`} className="flex gap-[10px]">
                <div className="flex shrink-0 flex-col items-center">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: "var(--color-accent-primary)" }} />
                  {index < activityFeed.length - 1 ? <span className="mt-[2.5px] w-px flex-1 bg-(--color-border-muted)" /> : null}
                </div>
                <div className="pb-2">
                  <p className="text-[12px] leading-5 text-(--color-text-primary)">
                    {item.superAdmin} <span className="text-(--color-text-secondary)">{item.action.replaceAll("_", " ").toLowerCase()}</span> {item.target === item.superAdmin ? "" : item.target}
                  </p>
                  <p className="mt-0.5 text-[11px] text-(--color-text-muted)">{item.schoolName ?? "Platform"} · {formatDate(item.timestamp)}</p>
                </div>
              </div>
            ))}
            {activityFeed.length === 0 ? <p className="py-8 text-center text-sm font-semibold text-(--color-text-muted)">No recent activity.</p> : null}
          </div>
        </section>
      </section>

      <section className="grid gap-3.5 xl:grid-cols-2">
        <section className="surface-card p-5">
          <CardHeader title="System health indicators" meta="Module 12 · real-time" />
          <div className="mt-3.5 grid gap-0">
            {systemHealthRows.map((item) => {
              const { tone, label } = healthPill(item.level);
              return (
                <div key={item.label} className="grid grid-cols-[1.4fr_0.8fr_1fr] items-center gap-3 border-b border-(--color-border-muted) py-2.5 last:border-b-0">
                  <span className="text-[12px] text-(--color-text-secondary)">{item.label}</span>
                  <span className="font-(--font-heading) text-[13px] font-bold text-(--color-text-primary)">{item.value}</span>
                  <div className="flex items-center justify-end gap-2">
                    <span className="text-[11px] text-(--color-text-muted)">{item.threshold}</span>
                    <StatusPill tone={tone} label={label} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="surface-card p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-[13px] font-semibold text-(--color-text-primary)">Geographic distribution</h2>
            <span className="text-[11px] font-semibold" style={{ color: "var(--color-accent-primary)" }}>State density view</span>
          </div>
          <div className="mt-3.5 grid grid-cols-[1.1fr_2.4fr_0.7fr_0.9fr] gap-3 border-b border-(--color-border-muted) pb-2.5 text-[11px] font-semibold uppercase tracking-wider text-(--color-text-muted)">
            <span>State</span>
            <span>Share</span>
            <span>Schools</span>
            <span className="text-right">MRR</span>
          </div>
          {commandCenter.geography.slice(0, 6).map((item) => {
            const stateMrr = geoRevenueByState.get(item.state) ?? 0;
            return (
              <div key={item.state} className="grid grid-cols-[1.1fr_2.4fr_0.7fr_0.9fr] items-center gap-3 border-b border-(--color-border-muted) py-2.5 last:border-b-0">
                <span className="truncate text-[12px] text-(--color-text-secondary)">{item.state}</span>
                <div className="h-[6.5px] overflow-hidden rounded-full bg-(--color-border-muted)">
                  <div className="h-full rounded-full bg-(--color-accent-primary)" style={{ width: `${(item.schoolCount / geographyMax) * 100}%` }} />
                </div>
                <span className="text-[12px] text-(--color-text-secondary)">{item.schoolCount}</span>
                <span className="text-right text-[12px] font-semibold text-(--color-text-primary)">{formatCurrency(stateMrr)}</span>
              </div>
            );
          })}
          {commandCenter.geography.length === 0 ? <p className="py-8 text-center text-sm font-semibold text-(--color-text-muted)">No school location data yet.</p> : null}
        </section>
      </section>
    </div>
  );
}
