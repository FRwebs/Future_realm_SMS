/**
 * The ten places a school can be in its life on the platform (Platform Admin BRD 2.4): Provisioned, Trial Active, Trial Ended, Active, Grace
 * Period, Suspended, Locked, Dormant, Deactivated / Closed and Deleted.
 *
 * The database holds six statuses (`TenantStatus`) and the rest are told apart by facts the school already carries — whether its trial
 * ended, whether the engine locked it, whether it has gone dormant, whether anybody has ever signed in — so one reading serves the lists,
 * the detail page and the Change status form, and they can never disagree.
 */

export type SchoolStageKey = "PROVISIONED" | "TRIAL" | "TRIAL_ENDED" | "ACTIVE" | "GRACE_PERIOD" | "SUSPENDED" | "LOCKED" | "DORMANT" | "ARCHIVED" | "DELETED";

export type SchoolStageFacts = {
  status: string;
  billingStatus?: string | null;
  dormantAt?: string | Date | null;
  lifecycleNote?: string | null;
  /** Has anybody signed in to the school since it was set up? Left out when it is not known — the school is then read as Trial Active. */
  signedInEver?: boolean | null;
};

export const SCHOOL_STAGES: Record<SchoolStageKey, { label: string; meaning: string }> = {
  PROVISIONED: { label: "Provisioned", meaning: "Set up and waiting for somebody to sign in for the first time." },
  TRIAL: { label: "Trial Active", meaning: "On its free trial; full access." },
  TRIAL_ENDED: { label: "Trial Ended", meaning: "The trial is over and no plan has been chosen: read-only until one is." },
  ACTIVE: { label: "Active", meaning: "Paying subscription in good standing." },
  GRACE_PERIOD: { label: "Grace Period", meaning: "A payment is overdue: read-only until it is paid." },
  SUSPENDED: { label: "Suspended", meaning: "Everybody at the school is switched off." },
  LOCKED: { label: "Locked", meaning: "Closed to the school until a plan is agreed; only support can reopen it. Nothing is deleted." },
  DORMANT: { label: "Dormant", meaning: "Nobody has signed in for the policy's number of days; the web address will be released unless somebody does." },
  ARCHIVED: { label: "Deactivated / Closed", meaning: "The school has formally left the platform." },
  DELETED: { label: "Deleted", meaning: "Soft-deleted: hidden from the lists, kept for audit." },
};

/** What each stage writes onto the school when a person picks it in Change status. `TENANT` is the stored status the stage sits on. */
export const STAGE_TENANT: Record<SchoolStageKey, { status: "TRIAL" | "ACTIVE" | "GRACE_PERIOD" | "SUSPENDED" | "ARCHIVED" | "DELETED"; billing: "TRIAL" | "ACTIVE" | "OVERDUE" | "SUSPENDED" | "CANCELLED" | null }> = {
  PROVISIONED: { status: "TRIAL", billing: "TRIAL" },
  TRIAL: { status: "TRIAL", billing: "TRIAL" },
  TRIAL_ENDED: { status: "GRACE_PERIOD", billing: "TRIAL" },
  ACTIVE: { status: "ACTIVE", billing: "ACTIVE" },
  GRACE_PERIOD: { status: "GRACE_PERIOD", billing: "OVERDUE" },
  SUSPENDED: { status: "SUSPENDED", billing: "SUSPENDED" },
  LOCKED: { status: "SUSPENDED", billing: null },
  DORMANT: { status: "ACTIVE", billing: null },
  ARCHIVED: { status: "ARCHIVED", billing: "CANCELLED" },
  DELETED: { status: "DELETED", billing: "CANCELLED" },
};

export const STAGE_KEYS = Object.keys(SCHOOL_STAGES) as SchoolStageKey[];
export const isStageKey = (value: string): value is SchoolStageKey => (STAGE_KEYS as string[]).includes(value);

/** The note a lock leaves on the school, by the engine (`Trial ended: locked`) or by a person (`Locked`). */
export const LOCK_NOTE = /^(trial ended: locked|locked)/i;

export function schoolStage(school: SchoolStageFacts): SchoolStageKey {
  if (school.status === "DELETED") return "DELETED";
  if (school.status === "ARCHIVED") return "ARCHIVED";
  if (school.status === "SUSPENDED") return school.lifecycleNote && LOCK_NOTE.test(school.lifecycleNote) ? "LOCKED" : "SUSPENDED";
  if (school.dormantAt) return "DORMANT";
  if (school.status === "GRACE_PERIOD") return school.billingStatus === "TRIAL" ? "TRIAL_ENDED" : "GRACE_PERIOD";
  if (school.status === "TRIAL") return school.signedInEver === false ? "PROVISIONED" : "TRIAL";
  return "ACTIVE";
}

/** The statuses that still count as a school the platform has kept: a school on trial or in its grace period has not left. Retention reads this everywhere. */
export const RETAINED_STATUSES = ["ACTIVE", "TRIAL", "GRACE_PERIOD"] as const;
