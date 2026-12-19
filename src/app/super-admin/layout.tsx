import { headers } from "next/headers";
import Link from "next/link";

import { PageLoadBeacon } from "@/components/layout/page-load-beacon";
import { AccessDenied } from "@/components/feedback/access-denied";
import { SuperAdminShell } from "@/components/super-admin/super-admin-shell";
import { apiGet, apiGetEnvelope, observe } from "@/lib/api/server";
import { localContracts } from "@/lib/api/local-contracts.zod";
import { SuperAdminAnalyticsOverviewSchema, SuperAdminPartnerDealRowListSchema } from "@/lib/domain/types.zod";
import { getDefaultPathForRole } from "@/lib/auth/roles";
import { getServerSession } from "@/lib/auth/session";
import type {
  SuperAdminAnalyticsOverview,
  SuperAdminAccountRecoveryRow,
  SuperAdminDuplicateFlagRow,
  SuperAdminPartnerDealRow,
  SuperAdminSuspiciousActivityRow,
  SuperAdminTicketRow,
} from "@/lib/domain/types";
import { platformRoles } from "@/lib/navigation/registry";

/** Back Office module id → the sidebar entries that belong to it. */
const MODULE_NAV: Record<string, string[]> = {
  schools: ["sa_schools", "sa_crm"], migration: ["sa_migration"], billing: ["sa_billing"], partners: ["sa_partners"], users: ["sa_users"],
  communications: ["sa_communications"], support: ["sa_support"], curriculum: ["sa_config_library"], plans: ["sa_feature_flags"],
  infrastructure: ["sa_system_health"], security: ["sa_security", "sa_audit_logs"], team: ["sa_internal_team"], analytics: ["sa_analytics"], settings: ["sa_settings"]
};

type SecurityOverview = { incidents?: { status: string }[] };
type MyWorkOverview = { total?: number };
type MigrationJobRow = { status: string };

export default async function SuperAdminLayout({ children }: { children: React.ReactNode }) {
  const session = await getServerSession();
  if (!session) return null;
  if (!platformRoles.includes(session.role)) {
    return (
      <div className="min-h-screen bg-dashboard-grid p-6">
        <AccessDenied backHref={getDefaultPathForRole(session.role)} />
      </div>
    );
  }

  const [
    overview,
    myWork,
    migrationJobs,
    registeredDeals,
    openTicketsEnvelope,
    security,
    suspiciousEnvelope,
    duplicatesEnvelope,
    recoveryEnvelope,
    myAccess,
    flagsEnvelope,
  ] = await Promise.all([
    apiGet("/api/super-admin/analytics/overview", observe<SuperAdminAnalyticsOverview>(SuperAdminAnalyticsOverviewSchema)).catch(() => null),
    apiGet("/api/super-admin/my-work", observe<MyWorkOverview>(localContracts["src/app/super-admin/layout.tsx#5e3dbcac"])).catch(() => null),
    apiGet("/api/super-admin/migration/jobs", observe<MigrationJobRow[]>(localContracts["src/app/super-admin/layout.tsx#ba4ffc0f"])).catch(() => null),
    apiGet("/api/super-admin/partners/deals?status=REGISTERED", observe<SuperAdminPartnerDealRow[]>(SuperAdminPartnerDealRowListSchema)).catch(() => null),
    apiGetEnvelope<SuperAdminTicketRow[]>("/api/super-admin/support/tickets?status=OPEN&limit=1").catch(() => null),
    apiGet("/api/super-admin/security", observe<SecurityOverview>(localContracts["src/app/super-admin/layout.tsx#bd587995"])).catch(() => null),
    apiGetEnvelope<SuperAdminSuspiciousActivityRow[]>("/api/super-admin/users/suspicious-activity").catch(() => null),
    apiGetEnvelope<SuperAdminDuplicateFlagRow[]>("/api/super-admin/users/duplicates").catch(() => null),
    apiGetEnvelope<SuperAdminAccountRecoveryRow[]>("/api/super-admin/users/recovery").catch(() => null),
    apiGet("/api/super-admin/internal-team/me/access", observe<{ levels: Record<string, string> }>(localContracts["src/app/super-admin/layout.tsx#b191a7a1"])).catch(() => null),
    // Security flags raised on Back Office accounts. A person without Team & Access gets a refusal here, so no badge.
    apiGetEnvelope<Array<{ status: string }>>("/api/super-admin/internal-team/anomalies").catch(() => null),
  ]);
  // A module the person's access grid sets to None is not shown to them at all.
  const hiddenNavIds = Object.entries(myAccess?.levels ?? {}).filter(([, level]) => level === "NONE").flatMap(([id]) => MODULE_NAV[id] ?? []);

  // Every Back Office account should have an authenticator app. Where the platform requires it, only the profile page opens without one.
  const authenticator = (myAccess as { authenticator?: { enabled: boolean; required: boolean } } | null)?.authenticator;
  const unprotected = authenticator ? !authenticator.enabled : false;
  if (unprotected && authenticator?.required && (await headers()).get("x-pathname") !== "/super-admin/profile") {
    return (
      <div className="min-h-screen bg-dashboard-grid p-6">
        <div className="mx-auto max-w-[460px] rounded-[14px] border border-(--color-border-default) bg-(--color-bg-surface) p-6 text-[13px] text-(--color-text-secondary)">
          <h1 className="mb-2 text-[16px] font-bold text-(--color-text-primary)">Add an authenticator app to continue</h1>
          <p className="mb-4">The Back Office needs a second step at sign-in. It takes about a minute with any authenticator app.</p>
          {/* A full page load, so this layout is drawn again for the profile page. */}
          <a href="/super-admin/profile" className="font-semibold text-(--color-text-accent) underline">Set it up on my profile</a>
        </div>
      </div>
    );
  }

  const migrationOpenCount = migrationJobs?.filter((job) => job.status !== "COMPLETED" && job.status !== "ROLLED_BACK").length;
  const openIncidentCount = security?.incidents?.filter((incident) => incident.status !== "RESOLVED").length;
  const openTicketCount = openTicketsEnvelope?.pagination?.total ?? openTicketsEnvelope?.data?.length;
  const openRecoveryCount = recoveryEnvelope?.data?.filter((record) => !record.completedAt).length ?? 0;
  const openFlagCount = flagsEnvelope?.data?.filter((flag) => flag.status === "OPEN").length;
  const userCaseCount =
    suspiciousEnvelope?.data && duplicatesEnvelope?.data
      ? suspiciousEnvelope.data.length + duplicatesEnvelope.data.length + openRecoveryCount
      : undefined;

  return (
    <SuperAdminShell
      session={session}
      platformStats={{
        totalSchools: overview?.schools.total,
        reviewQueueCount: overview?.commandCenter?.onboardingPipeline.pendingVerification,
      }}
      hiddenNavIds={hiddenNavIds}
      navBadges={{
        sa_my_work: myWork?.total,
        sa_schools: overview?.commandCenter?.onboardingPipeline.pendingVerification,
        sa_migration: migrationOpenCount,
        sa_partners: registeredDeals?.length,
        sa_users: userCaseCount,
        sa_support: openTicketCount,
        sa_security: openIncidentCount,
        sa_internal_team: openFlagCount,
      }}
    >
      <PageLoadBeacon />
      {unprotected ? (
        <p role="note" className="mb-[12px] rounded-[10px] border border-[#E5D3A8] bg-[#FBF5E6] px-[14px] py-[9px] text-[12px] font-semibold text-[#6B4E0E]">
          Your account has no authenticator app. <Link href="/super-admin/profile" className="underline">Add one</Link>
        </p>
      ) : null}
      {children}
    </SuperAdminShell>
  );
}
