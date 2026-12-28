import type { ReactNode } from "react";

import { ResourceActionDialog } from "@/components/forms/resource-action-dialog";
import type { Route } from "next";
import Link from "next/link";

import { PlanDuplicateDialog, PlanEditDialog, type Entitlements, type PlanRates } from "@/components/super-admin/plan-action-dialogs";
import type { SuperAdminPlanRow } from "@/lib/domain/types";
import { formatCurrency } from "@/lib/utils/formatters";

function parseEntitlements(value: unknown): Entitlements {
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const modules = Array.isArray(record.modules) ? record.modules.filter((item): item is string => typeof item === "string") : [];
    const features = Array.isArray(record.features) ? record.features.filter((item): item is string => typeof item === "string") : [];
    return { modules, features };
  }
  return { modules: [], features: [] };
}

function planCode(plan: SuperAdminPlanRow) {
  return `${plan.plan} · ${plan.slug}`;
}

function planLimits(plan: SuperAdminPlanRow) {
  const students = plan.studentLimit ? `${plan.studentLimit.toLocaleString()} students` : "Unlimited students";
  const staff = plan.staffLimit ? `${plan.staffLimit.toLocaleString()} staff` : "Unlimited staff";
  return `${students} · ${staff}`;
}

function lifecycleOf(plan: SuperAdminPlanRow) {
  return plan.lifecycle ?? (plan.isActive ? "ACTIVE" : "ARCHIVED");
}

function PlanCard({ plan, others, rates }: { plan: SuperAdminPlanRow; others: SuperAdminPlanRow[]; rates?: PlanRates }) {
  const lifecycle = lifecycleOf(plan);
  const entitlements = parseEntitlements(plan.includedModules);
  const bullets = [...entitlements.modules, ...entitlements.features].slice(0, 3);
  const fallbackBullets = [`${plan.supportTier} support`, plan.apiAccess ? "API access" : null, plan.customBranding ? "Custom branding" : null].filter(
    (item): item is string => Boolean(item)
  );
  const shownBullets = bullets.length > 0 ? bullets : fallbackBullets.slice(0, 3);
  const revenue = plan.termRevenue ?? 0;

  return (
    <article className="flex min-w-0 flex-col rounded-[14px] border border-(--color-border-default) bg-white p-[18px]">
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0">
          <p className="truncate font-(--font-heading) text-[15px] font-bold text-(--color-text-primary)">{plan.name}</p>
          <p className="mt-[2.5px] truncate text-[11px] text-(--color-text-muted)">{planCode(plan)}</p>
        </div>
        <span className="shrink-0 whitespace-nowrap rounded-full bg-[#F1F4F2] px-[8px] py-[2.5px] text-[11px] font-bold text-[#5C6A62]">
          {lifecycle.charAt(0) + lifecycle.slice(1).toLowerCase()}{plan.version && plan.version > 1 ? ` · v${plan.version}` : ""}
        </span>
      </div>

      {/*
        A retired plan has no published rate. Falling back to `monthlyPrice` quoted Starter at ₦1,675 beside
        Premium at ₦900, as though both were on sale — and that figure is a retired per-school monthly price,
        not a rate per student per term at all (BA-003).
      */}
      <div className="mt-4 flex items-baseline gap-1.5">
        {plan.termRate === null || plan.termRate === undefined ? (
          <span className="text-[13px] font-bold text-(--color-text-muted)">Not on sale — schools on it keep their agreed rate</span>
        ) : (
          <>
            <span className="text-[20.5px] font-bold text-(--color-text-primary)">{formatCurrency(plan.termRate)}</span>
            <span className="text-[11px] text-(--color-text-muted)">per student, per term{plan.termTier ? ` · ${plan.termTier} rate` : ""}</span>
          </>
        )}
      </div>
      <p className="mt-1 text-[11px] text-(--color-text-muted)">{planLimits(plan)}</p>

      <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[#EDF3EF] pt-3">
        <div>
          <p className="text-[13px] font-bold text-(--color-text-primary)">{plan.subscriberCount}</p>
          <p className="text-[11px] text-(--color-text-muted)">Schools</p>
        </div>
        <div>
          <p className="truncate text-[13px] font-bold text-(--color-text-primary)">{formatCurrency(revenue)}</p>
          <p className="text-[11px] text-(--color-text-muted)">Per term, paying</p>
        </div>
        <div>
          <p className="truncate text-[13px] font-bold text-(--color-text-primary)">{plan.supportTier}</p>
          <p className="text-[11px] text-(--color-text-muted)">Support</p>
        </div>
      </div>

      {shownBullets.length > 0 ? (
        <div className="mt-1.5 grid gap-1.5">
          {shownBullets.map((line) => (
            <div key={line} className="flex items-start gap-2 pt-[4.5px]">
              <span className="mt-[5.5px] h-[4.5px] w-[4.5px] shrink-0 rounded-[2px] bg-[#9FC7B6]" />
              <span className="text-[11px] leading-snug text-[#435048]">{line}</span>
            </div>
          ))}
        </div>
      ) : null}

      <div className="mt-3.5 flex flex-wrap gap-[6.5px] border-t border-[#EDF3EF] pt-[11.5px]">
        <PlanEditDialog plan={plan} variant="cardPrimary" rates={rates} />
        <PlanDuplicateDialog plan={plan} variant="cardCompact" rates={rates} />
        {lifecycle === "DRAFT" ? (
          <>
            <ResourceActionDialog
              triggerLabel="Publish"
              title={`Publish ${plan.name}`}
              description="Makes the plan available to sales and to new schools. Any plan already on offer for this tier moves to Legacy if schools are still on it."
              endpoint={`/api/super-admin/plans-features/plans/${plan.id}/lifecycle`}
              method="POST"
              variant="cardCompact"
              submitLabel="Publish plan"
              note="Publishing is its own act, from Lifecycle — a plan with no way back should not be published."
              impact={{ label: "On publishing", rows: [["Offered to new schools", "Sellable and assignable from today"], ["The plan it replaces", "Stays for the schools already on it, as Legacy; goes if none are"], ["Logged", "A version records who published it and when"]] }}
              fields={[{ name: "lifecycle", label: "Lifecycle", type: "hidden", defaultValue: "ACTIVE" }, { name: "confirm", label: "Publishing", type: "static", placeholder: `${plan.name} · v${plan.version ?? 1}`, section: "What is being published" }]}
            />
            <ResourceActionDialog
              triggerLabel="Discard draft"
              title={`Discard the draft ${plan.name}`}
              description="The draft is archived. Nothing else is affected — no school was ever on it."
              endpoint={`/api/super-admin/plans-features/plans/${plan.id}/lifecycle`}
              method="POST"
              variant="cardCompact"
              submitLabel="Discard draft"
              fields={[{ name: "lifecycle", label: "Lifecycle", type: "hidden", defaultValue: "ARCHIVED" }, { name: "reason", label: "Why it is being discarded", type: "textarea", required: true }]}
            />
          </>
        ) : (
          <>
            <Link href={"/super-admin/feature-flags?tab=matrix" as Route} className="rounded-[8px] border border-(--color-border-default) bg-transparent px-[11px] py-[6px] text-[12px] font-semibold text-[#435048] hover:border-(--color-border-strong)">
              Manage features
            </Link>
            <Link href={"/super-admin/feature-flags?tab=plans#term-prices" as Route} className="rounded-[8px] border border-(--color-border-default) bg-transparent px-[11px] py-[6px] text-[12px] font-semibold text-[#435048] hover:border-(--color-border-strong)">
              Prices
            </Link>
            <ResourceActionDialog
              triggerLabel={lifecycle === "LEGACY" ? "Close plan" : "Archive"}
              title={lifecycle === "LEGACY" ? `Close ${plan.name}` : `Archive ${plan.name}`}
              description={plan.subscriberCount > 0 ? `${plan.subscriberCount} school${plan.subscriberCount === 1 ? " is" : "s are"} on this plan. Choose the plan to move them to; they are moved, recorded and told.` : "Nobody is on this plan, so it can be archived now."}
              endpoint={`/api/super-admin/plans-features/plans/${plan.id}/lifecycle`}
              method="POST"
              variant="cardCompact"
              submitLabel={lifecycle === "LEGACY" ? "Close plan" : "Archive plan"}
              note="An archive needs zero schools on the plan — the migration completes first, and the system blocks it otherwise."
              impact={{ label: "On archiving", rows: [["Schools on the plan", plan.subscriberCount > 0 ? "Moved to the plan you choose, each told in the app" : "None to move"], ["Data is never deleted", "Records outside the new plan’s entitlements stay, read-only"], ["Logged", "The move, who made it and why, in the plan’s history"]] }}
              fields={[
                { name: "lifecycle", label: "Lifecycle", type: "hidden", defaultValue: "ARCHIVED" },
                ...(plan.subscriberCount > 0
                  ? [{ name: "migrateToPlanId", label: "Move schools to", type: "select" as const, required: true, defaultValue: "", options: [{ label: "Choose a plan", value: "" }, ...others.filter((other) => other.id !== plan.id && other.plan !== plan.plan && ["ACTIVE", "LEGACY"].includes(lifecycleOf(other))).map((other) => ({ label: `${other.name} (${other.plan.toLowerCase()})`, value: other.id }))], section: "Plan migration" }]
                  : []),
                { name: "reason", label: "Why it is being closed", type: "textarea", section: "Reason" }
              ]}
            />
            {lifecycle === "ACTIVE" ? (
              <ResourceActionDialog
                triggerLabel="Close to new sales"
                title={`Close ${plan.name} to new sales`}
                description="The plan becomes Legacy: no new school can choose it, and the schools already on it keep it."
                endpoint={`/api/super-admin/plans-features/plans/${plan.id}/lifecycle`}
                method="POST"
                variant="cardCompact"
                submitLabel="Close to new sales"
                fields={[{ name: "lifecycle", label: "Lifecycle", type: "hidden", defaultValue: "LEGACY" }, { name: "reason", label: "Why it is being closed", type: "textarea", required: true }]}
              />
            ) : null}
          </>
        )}
      </div>
    </article>
  );
}

export function PlanCardGrid({ plans, actions, rates }: { plans: SuperAdminPlanRow[]; actions: ReactNode; rates?: PlanRates }) {
  return (
    <section className="grid gap-[14px]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[13px] font-bold text-(--color-text-primary)">Subscription plans</p>
          <p className="mt-1 max-w-2xl text-[11px] text-(--color-text-muted)">
            Priced per student, per term, in Naira — a school pays its enrolled children × the rate for its tier, and every invoice, revenue figure and plan card is worked out that way. The rates are set under “One price, five currencies” below.
          </p>
        </div>
        {actions}
      </div>
      {plans.length === 0 ? (
        <p className="rounded-[14px] border border-(--color-border-default) bg-white p-6 text-[12px] text-(--color-text-muted)">
          No subscription plans configured yet — build one to get started.
        </p>
      ) : (
        <div className="grid items-stretch gap-[11px] grid-cols-[repeat(auto-fill,minmax(232px,1fr))]">
          {plans.map((plan) => (
            <PlanCard key={plan.id} plan={plan} others={plans} rates={rates} />
          ))}
        </div>
      )}
    </section>
  );
}
