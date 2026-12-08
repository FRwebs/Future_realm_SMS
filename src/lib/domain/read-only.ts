/**
 * When a school may read and export but change nothing — and what stays open while it cannot.
 *
 * One rule for the server, which refuses the write, and for the screens, which must not offer it: a form that opens, takes what a person
 * types and is only then refused loses their work with no warning.
 */

export type ReadOnlyKind = "maintenance" | "trial" | "lapsed";

export const READ_ONLY_REASONS: Record<ReadOnlyKind, string> = {
  maintenance: "FutureRealm is in maintenance, so every school can read but not change records until it ends.",
  trial: "Your free trial has ended, so the school is read-only. Choose a plan in Subscription & Billing to switch editing back on.",
  lapsed: "The subscription payment is overdue, so the school is read-only. Pay in Subscription & Billing to switch editing back on.",
};

/** Grace Period is read-only whether it is a trial that ended or a subscription that lapsed (Platform Admin BRD 2.4). */
export function readOnlyKind(school: { status?: string | null; billingStatus?: string | null } | null | undefined, maintenance: boolean): ReadOnlyKind | null {
  if (maintenance) return "maintenance";
  if (school?.status !== "GRACE_PERIOD") return null;
  return school.billingStatus === "TRIAL" ? "trial" : "lapsed";
}

/* The routes that let a school get out of this state (plans, payment, support) or prove who it is (sign-in, profile). */
const OPEN = ["/api/v1/auth", "/api/v1/subscription-billing", "/api/v1/support", "/api/v1/onboarding", "/api/v1/profile", "/api/v1/dashboard/context", "/api/v1/platform-sync", "/api/v1/notifications"];
/* Asked with POST, but they change no record: working something out before doing it, taking a copy away, or looking at a hidden figure. */
// A report or a statutory return is a copy taken away too: producing one keeps who asked and when, and changes nothing about the school.
const LOOKING = /\/(preview|export|print|audit-exports|reveal)$|\/analytics-reports\/(reports\/run|compliance\/[^/]+\/run)$/;

export function writableWhileReadOnly(path: string): boolean {
  const clean = path.split("?")[0]!;
  return OPEN.some((prefix) => clean === prefix || clean.startsWith(`${prefix}/`)) || LOOKING.test(clean);
}
