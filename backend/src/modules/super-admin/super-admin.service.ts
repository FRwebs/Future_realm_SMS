import os from "os";
import { CARRIERS } from "../notification-delivery/providers";
import { TRIGGER_KEYS } from "../platform-policy/triggers";
import { tellSchoolOwners } from "../platform-policy/school-notice";
import { TRIGGERS } from "../../../../src/lib/domain/message-triggers";
import { approvedToAct, supportAccess } from "../support-access/support-access.service";
import { contrastOnWhite } from "../plans-features/branding";
import { forgetAccess } from "../team-access/access";
import { schoolScopeWhere, scopedSchoolIds, teamAccess, ticketReachWhere } from "../team-access/team-access.service";
import { analytics } from "../analytics-bi/analytics.service";
import { templates } from "../config-library/templates.service";
import { supportDesk } from "../support-desk/support-desk.service";
import { plansFeatures } from "../plans-features/plans-features.service";
import { createHash, randomBytes } from "crypto";
import { addressProblem } from "../../../../src/lib/domain/reserved-addresses";
import { alignTierToPlan } from "../platform-sync/plan-sync";
import { forgetAvailability } from "../platform-sync/availability";
import { forgetReadOnly } from "../platform-policy/read-only.interceptor";
import { PolicyService } from "../platform-policy/policy.service";

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import { AuditAction, Prisma, SchoolCategory, SubscriptionPlan, TenantStatus, UserRole } from "@prisma/client";
import { z } from "zod";
import { phoneText } from "../../common/contact-check";

import { hashPassword } from "../../../../src/lib/auth/password";
import { phoneProblem } from "../../../../src/lib/domain/contact";
import { plainRecord, plainWords } from "../../../../src/lib/domain/plain-words";
import { isStageKey, RETAINED_STATUSES, schoolStage, STAGE_KEYS, STAGE_TENANT, type SchoolStageKey } from "../../../../src/lib/domain/school-stage";
import { walletIsLow } from "../../../../src/lib/domain/wallet-floor";
import { platformLedger } from "../subscription-billing/platform-ledger";
import { publishedPlan } from "../subscription-billing/plan-catalogue";
import { createSessionToken, SessionPayload } from "../../../../src/lib/auth/session-core";
import { platformIdentity } from "../../../../src/lib/platform-identity";
import { prisma } from "../../../../src/lib/db/prisma";
import { forgetAccountState } from "../../auth/session.guard";
import { PLATFORM_IDLE_MINUTES } from "../auth/platform-auth.service";
import { daysUntil } from "../../../../src/lib/school-clock";
import { canExtendTrial } from "../../../../src/lib/domain/trial-rules";
import type { Role } from "../../../../src/lib/domain/types";
import { sendNotification } from "../../../../src/lib/integrations/notifications";
import { partnerEngine } from "../partners/partner-engine.service";
import { assertLga } from "./lga";
import { backupEveryHours, BackupService } from "./backup.service";
import { objectStore } from "../../../../src/lib/integrations/object-store";
import { platformPolicy } from "../platform-policy/policy.service";
import { roundAmount } from "../platform-policy/policy.shared";
import { REAL_STUDENTS } from "./sample";
import { syncClosedAddresses } from "../web-address-registry/closed-addresses";
import { HEALTH_THRESHOLDS, deliveryFailureLevel, responseLevel, syncFailureLevel, uptimeLevel } from "../../../../src/lib/domain/health-thresholds";
import { PLAN_TO_TIER, TIERS, nextInvoiceNo, rateOf, taxRate, tierOf } from "../subscription-billing/billing.shared";
import { flag } from "../../../../src/lib/domain/flag";
import { safeCell } from "../../../../src/lib/domain/spreadsheet-safe";

const pageSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().optional(),
  schoolId: z.string().trim().optional(),
  status: z.string().trim().optional(),
  plan: z.string().trim().optional(),
  state: z.string().trim().optional(),
  category: z.string().trim().optional(),
  priority: z.string().trim().optional(),
  assignedToId: z.string().trim().optional(),
  sla: z.string().trim().optional(),
  role: z.string().trim().optional(),
  action: z.string().trim().optional(),
  dateFrom: z.coerce.date().optional(),
  dateTo: z.coerce.date().optional(),
  lastLogin: z.string().trim().optional(),
  device: z.string().trim().optional()
});

const planSchema = z.nativeEnum(SubscriptionPlan);
const tenantStatusSchema = z.nativeEnum(TenantStatus);
const zBool = (defaultValue: boolean) => z.preprocess((value) => value === true || value === "true", z.boolean()).default(defaultValue);
const zOptionalPlan = () => z.preprocess((value) => (value === "" ? undefined : value), planSchema.optional());
const zOptionalId = () => z.string().trim().optional().transform((value) => (value === "" ? undefined : value));

/** The page tells the new administrator their link is good for 24 hours, so it is good for 24 hours. */
const FOUNDING_INVITE_HOURS = 24;

/**
 * The phone signal is read against the number as it stands now and the country's own format, so a valid number is never reported as wrong
 * (and one that really is too short still is). Other signals are left as they were stored.
 */
async function readRiskSignals(school: { riskSignals: unknown; ownerPhone: string | null; country: string | null }) {
  if (!Array.isArray(school.riskSignals)) return school.riskSignals;
  const country = school.country ?? "Nigeria";
  const profile = await prisma.countryProfile.findUnique({ where: { country }, select: { phonePattern: true } });
  const phoneOk = school.ownerPhone ? phoneProblem(school.ownerPhone, { country, pattern: profile?.phonePattern ?? null }) === null : false;
  return (school.riskSignals as Array<{ label: string; weight: number; triggered: boolean }>).map((signal) => (/^Phone number missing/.test(signal.label) && signal.triggered ? { ...signal, triggered: !phoneOk } : signal));
}

/** A name is words: it may not carry markup, and it needs at least one letter (not "1" or "2"). */
const personOrSchoolName = (label: string) =>
  z.string().trim().min(2, `${label} needs at least two characters.`).superRefine((value, ctx) => {
    if (/[<>]/.test(value)) ctx.addIssue({ code: "custom", message: `${label} cannot contain < or >.` });
    else if (!/\p{L}/u.test(value)) ctx.addIssue({ code: "custom", message: `${label} needs letters, not only numbers or marks.` });
  });
const requiredPlace = (label: string) => z.string().trim().min(2, `${label} is required.`).refine((value) => !/[<>]/.test(value), `${label} cannot contain < or >.`);

export const schoolCreateSchema = z.object({
  name: personOrSchoolName("The school name"),
  adminName: personOrSchoolName("The administrator's name").optional(),
  adminEmail: z.string().trim().email().optional(),
  ownerName: personOrSchoolName("The administrator's name"),
  ownerEmail: z.string().trim().email(),
  // The invitation can go by SMS or WhatsApp, so the number is required and must be a real mobile number.
  ownerPhone: phoneText("mobile").refine((value) => value.length > 0, "The administrator's phone number is required."),
  address: requiredPlace("The address"),
  city: requiredPlace("The city"),
  lga: z.string().trim().optional(),
  state: requiredPlace("The state"),
  country: z.string().trim().default("Nigeria"),
  category: z.enum(["NURSERY", "PRIMARY", "SECONDARY", "COLLEGE", "MIXED"]).default("MIXED"),
  plan: planSchema.default("BASIC"),
  trialEndDate: z.coerce.date().optional(),
  notes: z.string().optional(),
  // The address the Back Office chose and checked. Left out, the school's name still decides one.
  slug: z.string().trim().toLowerCase().optional(),
  sendWelcomeEmail: flag().default(true),
  // Which ways the invitation goes out. The page offers all three and only email ever left, so the
  // other two are carried here rather than implied.
  sendWhatsApp: flag().default(false),
  sendSms: flag().default(false),
  // Chosen from the live lists on the form, so a partner registered a moment ago and a team member
  // added this morning are both there to be picked. A blank choice arrives as "".
  partnerId: zOptionalId(),
  accountManagerId: zOptionalId()
});

const schoolUpdateSchema = z.object({
  name: z.string().trim().min(2).optional(),
  plan: planSchema.optional(),
  status: tenantStatusSchema.optional(),
  prioritySupport: flag().optional(),
  // The school's place on the map, corrected by the Back Office. A blank box arrives as "" and clears the value.
  address: z.string().trim().max(240).optional(),
  city: z.string().trim().max(120).optional(),
  state: z.string().trim().max(120).optional(),
  lga: z.string().trim().max(120).optional(),
  country: z.string().trim().min(2).max(120).optional()
});


/** The people a suspension switched off: they carry the time it did so. Accounts that were never on (an invitation not yet accepted) are not switched on by a reopening. */
const BACK_ON = { deletedAt: null, suspendedAt: { not: null } } as const;
/** What a suspension recorded on the school itself, cleared when it is reopened so nothing still reads it as locked. */
const REOPENED = { suspendedAt: null, suspendedReason: null, lifecycleNote: null } as const;

const schoolStatusChangeSchema = z.object({
  /** A stored status (Trial, Active, Grace Period, Suspended, Archived, Deleted) or one of the ten stages of a school's life (see lib/domain/school-stage). */
  status: z.enum([...Object.keys(TenantStatus), ...STAGE_KEYS].filter((key, at, all) => all.indexOf(key) === at) as [string, ...string[]]),
  reason: z.string().trim().min(3, "A reason is required for every status change."),
  /** How long a reactivation lasts: "Indefinitely" (the default), a number of days, or "Until a date" with `until`. Read only when the status is Active. */
  duration: z.string().trim().optional(),
  until: z.string().trim().optional()
});

const DAY_MS = 86_400_000;

/** The School Accounts status filter: a stored status, or one of the stages the stored statuses do not name (lib/domain/school-stage). */
function stageFilter(value: string | undefined): Prisma.SchoolWhereInput {
  const key = (value ?? "").toUpperCase();
  if (!key) return {};
  /* A school is in exactly one stage (schoolStage reads them in this order), so each filter excludes what an earlier stage would claim:
     a locked school is not "Suspended", a dormant one is not "Active" or "Grace Period", and a school whose trial ended is not in "Grace Period". */
  const notDormant = { dormantAt: null };
  const lockedNote = { OR: [{ lifecycleNote: { startsWith: "Locked", mode: "insensitive" as const } }, { lifecycleNote: { startsWith: "Trial ended: locked", mode: "insensitive" as const } }] };
  const neverSignedIn = { loginAttempts: { none: { success: true } } };
  switch (key) {
    case "TRIAL_ENDED": return { status: "GRACE_PERIOD", billingStatus: "TRIAL", ...notDormant };
    case "GRACE_PERIOD": return { status: "GRACE_PERIOD", billingStatus: { not: "TRIAL" }, ...notDormant };
    case "LOCKED": return { status: "SUSPENDED", ...lockedNote };
    case "SUSPENDED": return { status: "SUSPENDED", OR: [{ lifecycleNote: null }, { NOT: lockedNote }] };
    case "DORMANT": return { dormantAt: { not: null }, status: { notIn: ["ARCHIVED", "DELETED", "SUSPENDED"] } };
    case "PROVISIONED": return { status: "TRIAL", ...notDormant, ...neverSignedIn };
    case "TRIAL": return { status: "TRIAL", ...notDormant, loginAttempts: { some: { success: true } } };
    case "ACTIVE": return { status: "ACTIVE", ...notDormant };
    default: return { status: key as TenantStatus };
  }
}

/**
 * When a reactivation ends, as a date — or null for one that does not. A school reactivated for a period is suspended again by itself at the
 * end of it; one reactivated indefinitely stays active until somebody changes it.
 */
export function reactivationEnd(duration: string | undefined, until: string | undefined, now = new Date()): Date | null {
  const choice = (duration ?? "").trim().toLowerCase();
  if (!choice || choice.startsWith("indefinite")) return null;
  const days = /^(\d{1,3})\s*days?$/.exec(choice);
  if (days) return new Date(now.getTime() + Number(days[1]) * DAY_MS);
  if (choice.startsWith("until")) {
    if (!until) throw new BadRequestException("Choose the date the reactivation ends.");
    const end = new Date(`${until.slice(0, 10)}T23:59:59.999Z`);
    if (Number.isNaN(end.getTime())) throw new BadRequestException("That is not a real date.");
    if (end.getTime() <= now.getTime()) throw new BadRequestException("The reactivation has to end in the future.");
    if (end.getTime() - now.getTime() > 3660 * DAY_MS) throw new BadRequestException("A reactivation can be set for ten years at most; choose Indefinitely for no end.");
    return end;
  }
  throw new BadRequestException("Choose how long the school is reactivated for.");
}

const accountManagerSchema = z.object({
  accountManagerEmail: z.string().trim().email()
});

const VERIFICATION_METHODS = ["CALLED_OWNER", "CHECKED_REGISTRATION", "VISITED_SCHOOL", "CHECKED_DOCUMENTS", "OTHER"] as const;
const schoolExportSchema = z.object({
  basis: z.enum(["CLOSURE", "SCHOOL_REQUEST"], { message: "Say why the data is leaving: the school is closing, or the school asked for it." }),
  reason: z.string().trim().min(10, "Name who asked for it and where that instruction is written down.")
});

const verificationClearSchema = z.object({
  method: z.enum(VERIFICATION_METHODS, { message: "Say how the school was checked." }),
  evidence: z.string().trim().min(10, "Write what you checked and what you found — at least a sentence.")
});

const verificationRejectSchema = z.object({
  reason: z.string().trim().min(3, "A reason is required to reject a school's verification.")
});

const schoolContactSchema = z.object({
  name: z.string().trim().min(2),
  role: z.string().trim().min(2),
  phone: z.string().trim().optional(),
  email: z.string().trim().email().optional(),
  isPrimary: flag().default(false)
});

const schoolGroupCreateSchema = z.object({
  name: z.string().trim().min(2),
  ownerName: z.string().trim().optional(),
  ownerEmail: z.string().trim().email().optional().or(z.literal("")),
  billingMode: z.enum(["GROUP", "BRANCH"]).default("GROUP")
});

const schoolGroupUpdateSchema = z.object({
  name: z.string().trim().min(2).optional(),
  ownerName: z.string().trim().optional(),
  ownerEmail: z.string().trim().email().optional().or(z.literal("")),
  billingMode: z.enum(["GROUP", "BRANCH"]).optional()
});

const linkSchoolGroupSchema = z.object({
  schoolGroupId: z.string().trim().min(1)
});

/** A form sends an untouched box as ""; that means "not given", not an invalid value. */
const blankAsUnset = (value: unknown) => (value === "" ? undefined : value);
const optionalDate = z.preprocess(blankAsUnset, z.coerce.date().optional());

const createInvoiceSchema = z.object({
  schoolId: z.string().min(1),
  amount: z.coerce.number().positive(),
  taxAmount: z.coerce.number().min(0).default(0),
  dueAt: optionalDate,
  note: z.string().optional()
});

const invoiceRunSchema = z.object({
  // Sent by the multiselect field as a JSON-stringified array; empty/omitted means "every eligible school".
  schoolIds: z.preprocess((value) => {
    if (typeof value !== "string") return [];
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }, z.array(z.string())),
  dueAt: optionalDate,
  excludeTrial: z.string().optional(),
  excludeGracePeriod: z.string().optional(),
  excludeUnverified: z.string().optional(),
  note: z.string().trim().optional()
});

/** What can be corrected on a draft: the children and rate of a termly invoice, or the amount of a hand-made one, and when it falls due. */
const editDraftSchema = z.object({
  units: z.preprocess(blankAsUnset, z.coerce.number().int().min(1, "An invoice needs at least one child.").optional()),
  rate: z.preprocess(blankAsUnset, z.coerce.number().positive().optional()),
  amount: z.preprocess(blankAsUnset, z.coerce.number().positive("An invoice needs an amount above zero.").optional()),
  dueAt: optionalDate,
  note: z.string().trim().max(500).optional(),
  reason: z.string().trim().min(3, "Say what is being corrected.")
});

const recordPaymentSchema = z.object({
  amount: z.coerce.number().positive("The amount received must be more than zero."),
  method: z.string().trim().min(2),
  reference: z.string().trim().min(2),
  // The day the money landed is part of the record, so it has to be given (BA-092).
  paidOn: z.coerce.date({ error: "Say the date the money was received." }),
  payerName: z.string().trim().max(160).optional(),
  payerRole: z.string().trim().max(80).optional(),
  onBehalfOf: z.string().trim().max(160).optional(),
  receiptEmail: z.string().trim().email().optional().or(z.literal("").transform(() => undefined))
});

const cancelInvoiceSchema = z.object({
  reason: z.string().trim().min(3, "A reason is required to cancel an invoice.")
});

const walletTopUpSchema = z.object({
  smsCredits: z.coerce.number().int().min(0).default(0),
  whatsappCredits: z.coerce.number().int().min(0).default(0),
  reason: z.string().trim().min(5, "Say why the credit is being added by hand.").optional()
});

const promoCodeCreateSchema = z.object({
  code: z.string().trim().min(3).toUpperCase(),
  type: z.enum(["PERCENTAGE", "FIXED"]),
  value: z.coerce.number().positive(),
  campaignName: z.string().trim().optional(),
  maxUses: z.coerce.number().int().positive().optional(),
  expiresAt: z.coerce.date().optional()
});

const applyPromoCodeSchema = z.object({
  schoolId: z.string().min(1),
  code: z.string().trim().min(3).toUpperCase(),
  reason: z.string().trim().min(3)
});

const impersonateSchema = z.object({
  reason: z.string().trim().min(3, "A reason is required before starting an impersonation session."),
  /** An approval from the school's leadership to act, not only look. Without one the session is read-only. */
  elevationId: z.string().trim().optional().transform((v) => v || undefined)
});

const resolveSuspiciousActivitySchema = z.object({
  action: z.enum(["DISMISS", "FORCE_RESET", "SUSPEND"])
});

const resolveDuplicateFlagSchema = z.object({
  action: z.enum(["MERGE", "DISMISS", "ESCALATE"]),
  keepUserId: z.string().optional()
});

const accountRecoverySchema = z.object({
  verificationMethod: z.string().trim().min(3),
  newEmail: z.preprocess((value) => (value === "" ? undefined : value), z.string().trim().email().optional())
});

const billingUpdateSchema = z.object({
  plan: planSchema
});

const trialSchema = z.object({
  days: z.coerce.number().int().min(1).max(365),
  // Extending a trial is giving a school the product for longer without charging for it, which is
  // one of the consequential acts the back office promises never to take on nobody's word.
  reason: z.string().trim().min(5, "Say why the trial is being extended — the reason goes in the audit log.")
});

const settingsSchema = z.object({
  maintenanceMode: z.preprocess((value) => value === true || value === "true", z.boolean()).optional(),
  platformAnnouncement: z.string().max(500).optional(),
  defaultGradingScale: z.unknown().optional(),
  globalModuleAvailability: z.record(z.string(), z.boolean()).optional()
});

const featureSchema = z.record(z.string(), z.boolean());
const featurePayloadSchema = z.union([featureSchema, z.object({ features: featureSchema })]);

const ticketCategoryValues = ["BILLING", "TECHNICAL_BUG", "FEATURE_REQUEST", "ACCOUNT_ACCESS", "DATA_ISSUE", "RESULT_COMPUTATION", "NOTIFICATION_DELIVERY", "SYNC_OFFLINE_ISSUE", "DATA_CORRECTION_REQUEST", "FEE_MANAGEMENT", "DATA_MIGRATION", "ONBOARDING_SETUP", "OTHER"] as const;
const ticketStatusValues = ["OPEN", "TRIAGED", "IN_PROGRESS", "AWAITING_SCHOOL_RESPONSE", "ESCALATED", "RESOLVED", "CLOSED"] as const;

const supportTicketSchema = z.object({
  schoolId: z.string().min(1),
  subject: z.string().min(3),
  description: z.string().min(5),
  category: z.enum(ticketCategoryValues).default("OTHER"),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).default("MEDIUM"),
  assignedToId: z.string().optional()
});

const ticketMessageSchema = z.object({
  body: z.string().optional(),
  cannedResponseId: z.string().optional(),
  internalOnly: flag().default(false)
});

const ticketStatusSchema = z.object({
  status: z.enum(ticketStatusValues)
});

const ticketAssignSchema = z.object({
  assignedToId: z.string().min(1)
});

const ticketCsatSchema = z.object({
  score: z.coerce.number().int().min(1).max(5),
  comment: z.string().trim().optional()
});

const cannedResponseSchema = z.object({
  category: z.enum(ticketCategoryValues),
  title: z.string().trim().min(3),
  body: z.string().trim().min(5)
});

const dataCorrectionRequestSchema = z.object({
  fieldCorrected: z.string().trim().min(2),
  oldValue: z.string().trim(),
  newValue: z.string().trim()
});

const rejectDataCorrectionSchema = z.object({
  reason: z.string().trim().min(2)
});

const tierFeatureSchema = z.object({
  name: z.string().trim().min(2),
  module: z.string().trim().min(2),
  starterAccess: zBool(false),
  standardAccess: zBool(false),
  eliteAccess: zBool(true)
});

function normalizePlanEntitlements(value: unknown) {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return { modules: [], features: [] };
    try {
      return normalizePlanEntitlements(JSON.parse(trimmed));
    } catch {
      return { modules: trimmed.split(",").map((module) => module.trim()).filter(Boolean), features: [] };
    }
  }
  if (Array.isArray(value)) {
    return { modules: value.map((item) => String(item).trim()).filter(Boolean), features: [] };
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const modules = Array.isArray(record.modules) ? record.modules.map((item) => String(item).trim()).filter(Boolean) : [];
    const features = Array.isArray(record.features) ? record.features.map((item) => String(item).trim()).filter(Boolean) : [];
    return { modules, features };
  }
  return { modules: [], features: [] };
}

const featureOverrideRequestSchema = z.object({
  schoolId: z.string().min(1),
  flagId: z.string().min(1),
  overrideStatus: z.enum(["GRANTED", "RESTRICTED"]).default("GRANTED"),
  reason: z.string().trim().min(3),
  expiryDate: z.coerce.date()
});

const brandingAssetSchema = z
  .object({
    schoolId: z.string().min(1),
    logoUrl: z.string().trim().optional(),
    primaryColour: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, "Use a hex colour like #25593f"),
    secondaryColour: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, "Use a hex colour like #c28c3d")
  })
  .superRefine((value, ctx) => {
    if (value.logoUrl && !/^https:\/\/[^\s]+\.(png|jpe?g|svg|webp)(\?[^\s]*)?$/i.test(value.logoUrl)) ctx.addIssue({ code: "custom", path: ["logoUrl"], message: "The logo must be a secure (https) link to a PNG, JPG, SVG or WebP file." });
    // The primary colour carries the headings on a printed report, so it has to be readable on white paper.
    if (contrastOnWhite(value.primaryColour) < 3) ctx.addIssue({ code: "custom", path: ["primaryColour"], message: `${value.primaryColour} is too light to read on white paper (contrast ${contrastOnWhite(value.primaryColour)}:1; 3:1 is the minimum). Choose a darker primary colour.` });
  });

const announcementSchema = z.object({
  title: z.string().min(2),
  body: z.string().min(3),
  type: z.enum(["INFO", "WARNING", "CRITICAL", "NEW_FEATURE", "PROMOTION"]).default("INFO"),
  target: z.unknown().default({ audience: "ALL_SCHOOLS" }),
  scheduledAt: z.coerce.date().optional(),
  expiresAt: z.coerce.date().optional()
});

const audienceFilterSchema = z.object({
  role: z.string().trim().optional(),
  plan: zOptionalPlan(),
  state: z.string().trim().optional(),
  city: z.string().trim().optional(),
  lastLoginWithinDays: z.coerce.number().int().positive().optional(),
  optedInOnly: flag().optional(),
  // Set by the server from the sender's data scope, never from the request: a narrowed account writes to the schools it may reach.
  schoolIds: z.array(z.string()).optional()
});

const campaignSchema = z.object({
  name: z.string().trim().min(2),
  type: z.enum(["OPERATIONAL", "PROMOTIONAL"]).default("OPERATIONAL"),
  channel: z.enum(["EMAIL", "SMS", "WHATSAPP"]),
  subject: z.string().trim().optional(),
  body: z.string().trim().min(3),
  templateId: z.string().optional(),
  scheduledAt: z.coerce.date().optional(),
  recurrence: z.enum(["", "WEEKLY", "MONTHLY"]).optional(),
  // Audience fields are accepted flat (matching the composer form) and assembled into audienceFilter.
  role: z.string().trim().optional(),
  plan: zOptionalPlan(),
  state: z.string().trim().optional(),
  city: z.string().trim().optional(),
  lastLoginWithinDays: z.coerce.number().int().positive().optional()
});

const messageTemplateSchema = z.object({
  name: z.string().trim().min(2),
  channel: z.enum(["EMAIL", "SMS", "WHATSAPP"]),
  category: z.enum(["ONBOARDING", "SUBSCRIPTION", "OPERATIONAL", "COMMERCIAL"]),
  body: z.string().trim().min(3),
  placeholders: z.array(z.string()).default([]),
  metaTemplateId: z.string().optional(),
  triggerKey: z.preprocess((v) => (v === "" ? undefined : v), z.enum(TRIGGER_KEYS).optional())
});

const templateApprovalSchema = z.object({
  approvalStatus: z.enum(["PENDING_META_APPROVAL", "PENDING_REVIEW", "APPROVED", "REJECTED"]),
  reviewNote: z.string().trim().optional()
});

const templateEditSchema = z.object({
  name: z.string().trim().min(2).optional(),
  body: z.string().trim().min(3).optional(),
  channel: z.enum(["EMAIL", "SMS", "WHATSAPP"]).optional(),
  category: z.enum(["ONBOARDING", "SUBSCRIPTION", "OPERATIONAL", "COMMERCIAL"]).optional(),
  /** "" detaches the template from its trigger; omitted keeps it. */
  triggerKey: z.union([z.literal(""), z.enum(TRIGGER_KEYS)]).optional()
});

const consentSchema = z.object({
  userId: z.string().min(1),
  source: z.string().trim().optional(),
  channel: z.enum(["EMAIL", "SMS", "WHATSAPP"]),
  optedIn: zBool(true)
});

const churnReasonValues = ["PRICE_TOO_HIGH", "SWITCHED_TO_COMPETITOR", "SCHOOL_CLOSED", "PRODUCT_ISSUES", "INSUFFICIENT_SUPPORT", "LOW_STAFF_ADOPTION", "OTHER"] as const;

const logChurnSchema = z.object({
  schoolId: z.string().min(1),
  reason: z.enum(churnReasonValues),
  notes: z.string().trim().optional()
});

const npsSchema = z.object({
  schoolId: z.string().min(1),
  score: z.coerce.number().int().min(0).max(10),
  comment: z.string().trim().optional()
});

const reportCardTemplateSchema = z.object({
  name: z.string().trim().min(2),
  layout: z.string().trim().min(2),
  bestFor: z.string().trim().optional(),
  /** A layout is a draft until it is made live; a draft is not offered to any school. */
  isActive: z.preprocess((v) => (v === undefined ? undefined : v === true || v === "true"), z.boolean().optional()),
  applicableCurricula: z.array(z.string()).default([]),
  availableToTiers: z.array(z.string()).default([])
});

const platformRoleValues = ["PLATFORM_OWNER", "PLATFORM_ADMIN", "SUPPORT_AGENT", "SALES_MANAGER", "FINANCE_MANAGER", "DEVELOPER", "SUPER_ADMIN"] as const;

const internalUserSchema = z.object({
  firstName: z.string().trim().min(1),
  lastName: z.string().trim().min(1),
  email: z.string().trim().email(),
  role: z.enum(platformRoleValues),
  department: z.string().trim().optional(),
  departmentId: z.string().trim().optional(),
  managerId: z.string().trim().optional(),
  level: z.string().trim().optional(),
  scopeStates: z.string().trim().optional(),
  dataScope: z.string().trim().optional(),
  staffNumber: z.string().trim().optional(),
  isExternal: z.preprocess((v) => v === true || v === "true", z.boolean()).default(false)
});

const internalDepartmentSchema = z.object({
  name: z.string().trim().min(2),
  leadEmail: z.preprocess((value) => (value === "" ? undefined : value), z.string().trim().email().optional()),
  permissionCeiling: z.unknown().optional()
});

const permissionTemplateSchema = z.object({
  roleName: z.enum(platformRoleValues),
  defaultGrid: z.record(z.string(), z.enum(["NONE", "VIEW", "EDIT", "FULL"]))
});

const accessGrantSchema = z.object({
  userId: z.string().min(1),
  moduleId: z.string().trim().min(1),
  functionId: z.string().trim().optional(),
  expiresAt: z.coerce.date()
});

const crmInteractionSchema = z.object({
  schoolId: z.string().min(1),
  type: z.string().min(2),
  summary: z.string().min(3),
  outcome: z.string().optional(),
  nextAction: z.string().optional(),
  followUpAt: z.coerce.date().optional()
});

const leadSchema = z.object({
  prospectName: z.string().min(2),
  contactName: z.string().min(2),
  email: z.string().email(),
  phone: z.string().optional(),
  source: z.string().optional(),
  stage: z.enum(["LEAD", "CONTACTED", "DEMO_SCHEDULED", "TRIAL", "PROPOSAL_SENT", "NEGOTIATION", "WON", "LOST"]).default("LEAD"),
  estimatedMrr: z.coerce.number().min(0).default(0),
  notes: z.string().optional()
});

const leadStageUpdateSchema = z.object({
  stage: z.enum(["LEAD", "CONTACTED", "DEMO_SCHEDULED", "TRIAL", "PROPOSAL_SENT", "NEGOTIATION", "WON", "LOST"]),
  wonReason: z.string().trim().optional(),
  lostReason: z.string().trim().optional()
});

const planConfigSchema = z.object({
  name: z.string().min(2),
  slug: z.string().min(2),
  plan: planSchema,
  monthlyPrice: z.coerce.number().min(0),
  annualPrice: z.coerce.number().min(0),
  studentLimit: z.coerce.number().int().min(0).optional(),
  staffLimit: z.coerce.number().int().min(0).optional(),
  storageLimitGb: z.coerce.number().min(0).optional(),
  smsUnitsPerMonth: z.coerce.number().int().min(0).default(0),
  emailSendsPerMonth: z.coerce.number().int().min(0).default(0),
  supportTier: z.enum(["COMMUNITY", "EMAIL", "PRIORITY", "DEDICATED"]).default("EMAIL"),
  apiAccess: zBool(false),
  customBranding: zBool(false),
  includedModules: z.unknown().default({ modules: [], features: [] }).transform(normalizePlanEntitlements)
});
const planConfigUpdateSchema = planConfigSchema.partial();
const planCreateSchema = planConfigSchema.extend({ lifecycle: z.enum(["DRAFT", "ACTIVE"]).optional() });

const privacyRequestSchema = z.object({
  schoolId: zOptionalId(),
  userId: zOptionalId(),
  type: z.enum(["ACCESS", "EXPORT", "ERASURE", "RECTIFICATION", "GRIEVANCE"]),
  subject: z.string().min(2),
  details: z.string().optional()
});

const riskClosureSchema = z.object({
  evidenceNotes: z.string().trim().min(1, "Evidence is required to close a risk-flagged account.")
});

const privacyStatusSchema = z.object({
  status: z.enum(["OPEN", "IN_REVIEW", "COMPLETED", "REJECTED"]),
  /** Said when a request is turned down, so there is a record of why. */
  reason: z.string().trim().max(1000).optional()
});

const securityIncidentSchema = z.object({
  type: z.string().trim().min(2),
  severity: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]),
  description: z.string().trim().min(5)
});

const securityIncidentUpdateSchema = z.object({
  status: z.enum(["DETECTED", "INVESTIGATING", "CONTAINED", "RESOLVED"]),
  postIncidentNotes: z.string().trim().optional()
});

const maintenanceWindowSchema = z.object({
  title: z.string().min(2),
  message: z.string().min(3),
  startsAt: z.coerce.date(),
  endsAt: z.coerce.date(),
  isActive: flag().default(false),
  whitelist: z.unknown().optional()
});

const platformModules = [
  "students",
  "teachers",
  "parents",
  "classes",
  "subjects",
  "timetable",
  "attendance",
  "results",
  "admissions",
  "exams",
  "transport",
  "library",
  "hostel",
  "fees",
  "health",
  "discipline",
  "counseling",
  "events",
  "messaging",
  "announcements",
  "inventory",
  "facilities",
  "staff_leave",
  "payroll",
  "id_cards",
  "visitor_management",
  "online_payments",
  "e_learning",
  "report_cards",
  "analytics",
  "student_portal"
] as const;

const schoolAdminRoles: UserRole[] = [
  "SCHOOL_OWNER",
  "PROPRIETOR",
  "ADMINISTRATOR",
  "PRINCIPAL",
  "HEAD_TEACHER",
  "ADMIN_OFFICER"
];

/** A platform campaign goes to the people who run a school. Families hear from their own school, and a student is never written to. */
const FAMILY_ROLES = new Set<UserRole>(["PARENT", "STUDENT"]);

const platformRoles = new Set<UserRole>([
  "PLATFORM_OWNER",
  "PLATFORM_ADMIN",
  "SUPPORT_AGENT",
  "SALES_MANAGER",
  "FINANCE_MANAGER",
  "DEVELOPER",
  "SUPER_ADMIN"
]);

const billingRoles = new Set<UserRole>(["PLATFORM_OWNER", "FINANCE_MANAGER", "PLATFORM_ADMIN", "SUPER_ADMIN"]);
const salesRoles = new Set<UserRole>(["PLATFORM_OWNER", "SALES_MANAGER", "PLATFORM_ADMIN", "SUPER_ADMIN"]);
const technicalRoles = new Set<UserRole>(["PLATFORM_OWNER", "DEVELOPER", "PLATFORM_ADMIN", "SUPER_ADMIN"]);

function assertSuperAdmin(session: SessionPayload) {
  if (!platformRoles.has(session.role as UserRole)) {
    throw new ForbiddenException("Platform admin access required.");
  }
}

function assertAnyPlatformRole(session: SessionPayload, allowed: Set<UserRole>, message = "This platform role cannot perform this action.") {
  assertSuperAdmin(session);
  if (!allowed.has(session.role as UserRole)) {
    throw new ForbiddenException(message);
  }
}

function slugify(value: string) {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function splitName(value: string) {
  const [firstName, ...rest] = value.trim().split(/\s+/);
  return {
    firstName: firstName || "School",
    lastName: rest.join(" ") || "Administrator"
  };
}

function pagination(page: number, limit: number, total: number) {
  return {
    page,
    limit,
    total,
    totalPages: Math.max(1, Math.ceil(total / limit))
  };
}

/**
 * What each school pays Future Realm for a term: its enrolled children × its rate per child. One price model, read the same way by
 * every screen — the school's own billing works it out the same way. A school that pays nothing (still on its trial, suspended,
 * archived, or not paying) adds nothing to revenue.
 *
 * Nor does a school that has never paid. Revenue is money that arrived, not money a plan says is due: a school could be Active and
 * billing-Active from the day it was set up and carry a full term's value into the revenue figures while Billing, counting the same
 * thing properly, said "No school has paid yet" (BA-005). What such a school is worth if it pays is a pipeline figure, not revenue.
 */
type ValueSchool = { id: string; plan: string; status: string; billingStatus?: string | null };
const NON_PAYING = new Set(["TRIAL", "SUSPENDED", "ARCHIVED", "DEACTIVATED"]);
/** The directory's Tier filter: Standard, Premium or Elite, matched on the tier a school bills on (its own record, else the plan it was sold). */
function tierFilter(value: string): Prisma.SchoolWhereInput {
  const key = value.toUpperCase();
  if (key === "STANDARD" || key === "PREMIUM" || key === "ELITE") {
    const plans = Object.entries(PLAN_TO_TIER).filter(([, tier]) => tier === key).map(([plan]) => plan as SubscriptionPlan);
    return { OR: [{ schoolSubscription: { is: { tier: key } } }, { schoolSubscription: { is: null }, plan: { in: plans } }] };
  }
  return { plan: key as SubscriptionPlan };
}
async function getSchoolValues() {
  const [counts, subs, schools] = await Promise.all([
    prisma.student.groupBy({ by: ["schoolId"], where: { status: "ACTIVE", ...REAL_STUDENTS }, _count: { _all: true } }),
    prisma.schoolSubscription.findMany(),
    prisma.school.findMany({ where: { deletedAt: null }, select: { id: true, plan: true, lastPaymentAt: true } })
  ]);
  const studentsOf = new Map(counts.map((row) => [row.schoolId, row._count._all]));
  const subOf = new Map(subs.map((row) => [row.schoolId, row]));
  const planOf = new Map(schools.map((row) => [row.id, row.plan]));
  const hasPaid = new Set(schools.filter((row) => row.lastPaymentAt !== null).map((row) => row.id));
  const students = (school: ValueSchool) => studentsOf.get(school.id) ?? 0;
  const rate = (school: ValueSchool) => rateOf({ plan: planOf.get(school.id) ?? school.plan, schoolSubscription: (subOf.get(school.id) ?? null) as never });
  /** The termly value of a school that is paying: on a paying status, billing in good standing, and has paid at least once. */
  const of = (school: ValueSchool) =>
    NON_PAYING.has(school.status) || (school.billingStatus && school.billingStatus !== "ACTIVE") || !hasPaid.has(school.id)
      ? 0
      : Math.round(students(school) * rate(school) * 100) / 100;
  return { of, students, rate, tier: (school: ValueSchool) => TIERS[tierOf({ plan: planOf.get(school.id) ?? school.plan, schoolSubscription: (subOf.get(school.id) ?? null) as never })].name };
}

function featureDefaults() {
  return Object.fromEntries(platformModules.map((module) => [module, true]));
}

function jsonRecord(value: Prisma.JsonValue | null): Record<string, boolean> {
  if (!value || Array.isArray(value) || typeof value !== "object") return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"));
}

function defaultSettingsData() {
  return {
    maintenanceMode: false,
    platformAnnouncement: "",
    defaultGradingScale: [
      { grade: "A", min: 70, max: 100, remark: "Excellent" },
      { grade: "B", min: 60, max: 69, remark: "Very good" },
      { grade: "C", min: 50, max: 59, remark: "Good" },
      { grade: "D", min: 45, max: 49, remark: "Fair" },
      { grade: "E", min: 40, max: 44, remark: "Pass" },
      { grade: "F", min: 0, max: 39, remark: "Needs improvement" }
    ],
    globalModuleAvailability: featureDefaults()
  };
}

/** The words a WhatsApp template can be filled with. */
function fillName(key: string, who: { first: string; last: string; school: string } | undefined): string {
  if (!who) return "";
  const k = key.toLowerCase();
  if (k === "first_name" || k === "name" || k === "firstname") return who.first;
  if (k === "last_name" || k === "lastname") return who.last;
  if (k === "school" || k === "school_name") return who.school;
  if (k === "admin_name" || k === "full_name") return `${who.first} ${who.last}`.trim();
  return "";
}

/** The merge fields a campaign may use — each one is filled in per person at send time, on every channel. */
export const CAMPAIGN_FIELDS = ["school_name", "first_name", "last_name", "admin_name"] as const;

/** What the sender is called ahead of an SMS, which has no From line of its own. */
const smsPrefix = () => `${platformIdentity().platformName}: `;

function unknownCampaignFields(body: string): string[] {
  const found = Array.from(body.matchAll(/{{\s*(\w+)\s*}}/g)).map((m) => m[1]);
  return Array.from(new Set(found.filter((key) => !(CAMPAIGN_FIELDS as readonly string[]).includes(key.toLowerCase()))));
}

// Nothing writes OVERDUE, so an invoice unpaid past its due date is read as overdue wherever its status is shown (BA-057).
const UNPAID_BEFORE_DUE = ["PENDING", "SENT", "ISSUED", "PARTIALLY_PAID"] as const;
/**
 * What an unpaid invoice reads as now. Nothing writes OVERDUE, so an invoice past its due date is read as
 * overdue wherever its status is shown (BA-057).
 *
 * Except while the school still has free trial left. A school cannot be behind on a bill it is not yet being
 * asked to pay, and two schools on Trial Active were shown invoices marked Overdue because the invoices had
 * been raised under the old model with a due date inside the trial (BA-006). The due date on those invoices is
 * wrong and is for a person to correct; reading them as overdue in the meantime is not.
 */
function invoiceStatusNow(status: string, dueAt: Date, now = new Date(), trialEndsAt: Date | null = null) {
  if (!(UNPAID_BEFORE_DUE as readonly string[]).includes(status)) return status;
  if (dueAt.getTime() >= now.getTime()) return status;
  if (trialEndsAt && trialEndsAt.getTime() > now.getTime()) return status;
  return "OVERDUE";
}

/** A backup older than this (26 hours: a daily run and a little slack) counts as missed. */
const BACKUP_STALE_MS = 26 * 60 * 60 * 1000;

function billedStudents(metadata: Prisma.JsonValue): number | undefined {
  const meta = (metadata ?? {}) as { kind?: string; units?: unknown; students?: unknown };
  const count = meta.units ?? meta.students; // the term-rollover invoice records `students`
  return meta.kind !== "TOPUP" && typeof count === "number" ? count : undefined;
}

@Injectable()
export class SuperAdminService {
  constructor(private readonly backupService: BackupService, private readonly policy: PolicyService) {}

  private response<T>(data: T, message = "Request completed", paginationData?: ReturnType<typeof pagination>) {
    return {
      ok: true,
      success: true,
      message,
      data,
      ...(paginationData ? { pagination: paginationData } : {})
    };
  }

  private async audit(session: SessionPayload, action: AuditAction, entityType: string, entityId: string, metadata?: Prisma.InputJsonValue, schoolId?: string | null) {
    const actor = await prisma.user.findFirst({
      where: { OR: [{ id: session.userId }, { email: session.email }] },
      select: { id: true }
    });
    await prisma.auditLog.create({
      data: {
        schoolId: schoolId ?? null,
        actorId: actor?.id ?? null,
        action,
        entityType,
        entityId,
        metadata
      }
    });
  }

  private async settingsRecord() {
    const existing = await prisma.platformSetting.findFirst({ orderBy: { createdAt: "asc" } });
    // A switch added after these settings were saved is on until somebody turns it off — so it shows up here to be turned off.
    if (existing) return { ...existing, globalModuleAvailability: { ...featureDefaults(), ...jsonRecord(existing.globalModuleAvailability) } };
    return prisma.platformSetting.create({ data: defaultSettingsData() });
  }

  /**
   * What every recent signup was given, how long it took, and whether each step came out clean — read from the log the
   * signup wrote, plus what exists now. A school the sample class was removed from is not a failure.
   */
  async provisioning(session: SessionPayload) {
    assertSuperAdmin(session);
    const since = new Date(Date.now() - 7 * 86_400_000);
    const schools = await prisma.school.findMany({ where: { deletedAt: null, isPersonalWorkspace: false }, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, name: true, slug: true, status: true, createdAt: true, trialStartedAt: true, trialEndsAt: true, sampleDataLoadedAt: true, sampleDataClearedAt: true } });
    const ids = schools.map((school) => school.id);
    const [logs, realStudents, levels, subjects, schemes, wallets, manifests, last7] = await Promise.all([
      prisma.auditLog.findMany({ where: { schoolId: { in: ids }, entityType: "Provisioning" }, select: { schoolId: true, metadata: true } }),
      prisma.student.groupBy({ by: ["schoolId"], where: { schoolId: { in: ids }, ...REAL_STUDENTS }, _count: { _all: true } }),
      prisma.classLevel.groupBy({ by: ["schoolId"], where: { schoolId: { in: ids }, name: { not: "Sample Class" } }, _count: { _all: true } }),
      prisma.subject.groupBy({ by: ["schoolId"], where: { schoolId: { in: ids }, deletedAt: null }, _count: { _all: true } }),
      prisma.gradingScheme.groupBy({ by: ["schoolId"], where: { schoolId: { in: ids }, isActive: true }, _count: { _all: true } }),
      prisma.notificationWallet.findMany({ where: { schoolId: { in: ids } }, select: { schoolId: true, smsBalance: true, whatsappBalance: true } }),
      prisma.configurationItem.findMany({ where: { schoolId: { in: ids }, resource: "sample-data", code: "manifest", deletedAt: null }, select: { schoolId: true, data: true } }),
      prisma.auditLog.findMany({ where: { entityType: "Provisioning", createdAt: { gte: since } }, select: { metadata: true } }),
    ]);
    const by = <T extends { schoolId: string }>(rows: T[]) => new Map(rows.map((row) => [row.schoolId, row]));
    const logOf = by(logs.map((row) => ({ schoolId: row.schoolId as string, metadata: (row.metadata ?? {}) as { elapsedMs?: number; steps?: Array<{ key: string; label: string; detail: string }>; clean?: boolean } })));
    const studentsOf = new Map(realStudents.map((row) => [row.schoolId, row._count._all]));
    const levelsOf = new Map(levels.map((row) => [row.schoolId, row._count._all]));
    const subjectsOf = new Map(subjects.map((row) => [row.schoolId, row._count._all]));
    const schemeOf = new Map(schemes.map((row) => [row.schoolId, row._count._all]));
    const walletOf = by(wallets);
    const manifestOf = new Map(manifests.map((row) => [row.schoolId, (row.data ?? {}) as { students?: number; days?: number; subjects?: number }]));
    const runs = schools.map((school) => {
      const log = logOf.get(school.id)?.metadata;
      const manifest = manifestOf.get(school.id);
      return {
        id: school.id, name: school.name, slug: school.slug, status: school.status, createdAt: school.createdAt.toISOString(),
        elapsedMs: log?.elapsedMs ?? null, clean: log?.clean ?? null, steps: log?.steps ?? [],
        classes: levelsOf.get(school.id) ?? 0, subjects: subjectsOf.get(school.id) ?? 0, grading: (schemeOf.get(school.id) ?? 0) > 0,
        smsCredits: walletOf.get(school.id)?.smsBalance ?? null, whatsappCredits: walletOf.get(school.id)?.whatsappBalance ?? null,
        trialStartedAt: school.trialStartedAt?.toISOString() ?? null, trialEndsAt: school.trialEndsAt?.toISOString() ?? null,
        sample: manifest ? "LOADED" : school.sampleDataClearedAt ? "REMOVED" : school.sampleDataLoadedAt ? "LOADED" : "NEVER",
        sampleStudents: manifest?.students ?? 0, sampleDays: manifest?.days ?? 0,
        realStudents: studentsOf.get(school.id) ?? 0,
      };
    });
    const recent = last7.map((row) => (row.metadata ?? {}) as { clean?: boolean });
    return this.response({ runs, last7: { signups: recent.length, clean: recent.filter((entry) => entry.clean !== false).length } });
  }

  async listSchools(session: SessionPayload, query: unknown) {
    assertSuperAdmin(session);
    const parsed = pageSchema.parse(query);
    const scope = await schoolScopeWhere(session);
    const where: Prisma.SchoolWhereInput = {
      deletedAt: null,
      /* A teacher's own free workspace is not a school: it is counted under Users › Individual Teachers. */
      isPersonalWorkspace: false,
      ...(scope ? { AND: [scope] } : {}),
      ...(parsed.search ? { name: { contains: parsed.search, mode: "insensitive" } } : {}),
      ...stageFilter(parsed.status),
      ...(parsed.plan ? tierFilter(parsed.plan) : {}),
      ...(parsed.state ? { state: { equals: parsed.state, mode: "insensitive" } } : {}),
      ...(parsed.category ? { category: parsed.category.toUpperCase() as SchoolCategory } : {}),
      ...(parsed.dateFrom || parsed.dateTo
        ? { createdAt: { ...(parsed.dateFrom ? { gte: parsed.dateFrom } : {}), ...(parsed.dateTo ? { lte: parsed.dateTo } : {}) } }
        : {})
    };
    const [schools, total, priceMap] = await Promise.all([
      prisma.school.findMany({
        where,
        include: { _count: { select: { users: true, students: { where: { ...REAL_STUDENTS, status: "ACTIVE" } }, staffProfiles: true } } },
        orderBy: { createdAt: "desc" },
        skip: (parsed.page - 1) * parsed.limit,
        take: parsed.limit
      }),
      prisma.school.count({ where }),
      getSchoolValues()
    ]);
    const lastLogins = await prisma.loginAttempt.groupBy({
      by: ["schoolId"],
      where: { success: true, schoolId: { in: schools.map((school) => school.id) } },
      _max: { createdAt: true }
    });
    const lastLoginMap = new Map(lastLogins.filter((row) => row.schoolId).map((row) => [row.schoolId as string, row._max.createdAt]));
    return this.response(
      schools.map((school) => ({
        id: school.id,
        name: school.name,
        slug: school.slug,
        subdomain: school.subdomain,
        schoolCode: school.schoolCode,
        plan: school.plan,
        status: school.status,
        billingStatus: school.billingStatus,
        category: school.category,
        country: school.country,
        state: school.state,
        city: school.city,
        address: school.address,
        ownerName: school.ownerName,
        ownerEmail: school.ownerEmail,
        ownerPhone: school.ownerPhone,
        healthScore: school.healthScore,
        riskScore: school.riskScore,
        flaggedForReviewReason: school.flaggedForReviewReason,
        verifiedAt: school.verifiedAt?.toISOString() ?? null,
        verificationRejectedAt: school.verificationRejectedAt?.toISOString() ?? null,
        verificationRejectionReason: school.verificationRejectionReason,
        mrr: priceMap.of(school),
        tier: priceMap.tier(school),
        totalUsers: school._count.users,
        totalStudents: school._count.students,
        totalTeachers: school._count.staffProfiles,
        createdAt: school.createdAt.toISOString(),
        trialEndsAt: school.trialEndsAt?.toISOString(),
        lastPaymentAt: school.lastPaymentAt?.toISOString(),
        nextBillingAt: school.nextBillingAt?.toISOString(),
        lastSuccessfulLoginAt: lastLoginMap.get(school.id)?.toISOString() ?? null,
        stage: schoolStage({ status: school.status, billingStatus: school.billingStatus, dormantAt: school.dormantAt, lifecycleNote: school.lifecycleNote, signedInEver: lastLoginMap.has(school.id) })
      })),
      "Schools loaded",
      pagination(parsed.page, parsed.limit, total)
    );
  }

  async getSchool(session: SessionPayload, schoolId: string) {
    assertSuperAdmin(session);
    const scope = await schoolScopeWhere(session);
    const school = await prisma.school.findFirst({
      where: { id: schoolId, deletedAt: null, ...(scope ? { AND: [scope] } : {}) },
      include: {
        users: {
          where: { role: { in: schoolAdminRoles }, deletedAt: null },
          select: { id: true, firstName: true, lastName: true, email: true, role: true, isActive: true, createdAt: true }
        },
        schoolGroup: { select: { id: true, name: true } },
        _count: { select: { users: true, students: { where: { ...REAL_STUDENTS, status: "ACTIVE" } }, staffProfiles: true, invoices: true, payments: true, guardians: true } }
      }
    });
    if (!school) throw new NotFoundException("School not found.");

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const [
      accountManager,
      contacts,
      activityLog,
      sessionCount,
      termCount,
      activeGradingScheme,
      classLevelCount,
      classRoomCount,
      subjectCount,
      lastLoginUser,
      notificationCount,
      supportTicketCount,
      loginCountLast30Days,
      partnerDeal,
      wallet
    ] = await Promise.all([
      school.accountManagerId ? prisma.user.findUnique({ where: { id: school.accountManagerId }, select: { id: true, firstName: true, lastName: true, email: true } }) : null,
      prisma.schoolContact.findMany({ where: { schoolId }, orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }] }),
      prisma.auditLog.findMany({ where: { schoolId }, include: { actor: true, school: true }, orderBy: { createdAt: "desc" }, take: 20 }),
      prisma.academicSession.count({ where: { schoolId } }),
      prisma.term.count({ where: { schoolId } }),
      prisma.gradingScheme.findFirst({ where: { schoolId, isActive: true }, select: { name: true, passMark: true } }),
      prisma.classLevel.count({ where: { schoolId } }),
      prisma.classRoom.count({ where: { schoolId } }),
      prisma.subject.count({ where: { schoolId } }),
      // Nulls sort first when descending, so people who never signed in are left out or the newest sign-in is never found.
      prisma.user.findFirst({ where: { schoolId, lastLoginAt: { not: null } }, orderBy: { lastLoginAt: "desc" }, select: { lastLoginAt: true } }),
      prisma.notificationLog.count({ where: { schoolId, sentAt: { gte: thirtyDaysAgo } } }),
      prisma.supportTicket.count({ where: { schoolId } }),
      prisma.auditLog.count({ where: { schoolId, action: "LOGIN", createdAt: { gte: thirtyDaysAgo } } }),
      prisma.partnerDeal.findFirst({ where: { schoolId }, orderBy: { createdAt: "asc" }, include: { partner: { select: { name: true } } } }),
      prisma.notificationWallet.findUnique({ where: { schoolId } })
    ]);

    const values = await getSchoolValues();
    return this.response({
      tier: values.tier(school),
      credits: wallet ? { sms: wallet.smsBalance, whatsapp: wallet.whatsappBalance, low: walletIsLow(wallet), lastToppedUpAt: wallet.lastToppedUpAt?.toISOString() ?? null } : null,
      trialStartedAt: school.trialStartedAt?.toISOString() ?? null,
      id: school.id,
      name: school.name,
      slug: school.slug,
      category: school.category,
      ownerName: school.ownerName,
      ownerEmail: school.ownerEmail,
      ownerPhone: school.ownerPhone,
      address: school.address,
      city: school.city,
      state: school.state,
      lga: school.lga,
      country: school.country,
      timezone: school.timezone,
      currency: school.currency,
      subdomain: school.subdomain,
      cacNumber: school.cacNumber,
      ministryApprovalNumber: school.ministryApprovalNumber,
      flaggedForReviewReason: school.flaggedForReviewReason,
      riskScore: school.riskScore,
      riskSignals: await readRiskSignals(school),
      verifiedAt: school.verifiedAt?.toISOString() ?? null,
      verificationRejectedAt: school.verificationRejectedAt?.toISOString() ?? null,
      verificationRejectionReason: school.verificationRejectionReason,
      acquisitionSource: partnerDeal ? `Partner referral · ${partnerDeal.partner.name}` : "Direct signup",
      plan: school.plan,
      status: school.status,
      stage: schoolStage({ status: school.status, billingStatus: school.billingStatus, dormantAt: school.dormantAt, lifecycleNote: school.lifecycleNote, signedInEver: Boolean(lastLoginUser?.lastLoginAt) }),
      billingStatus: school.billingStatus,
      healthScore: school.healthScore,
      storageUsedGb: school.storageUsedGb,
      limits: {
        students: school.studentLimit,
        staff: school.staffLimit,
        storageGb: school.storageLimitGb,
        sms: school.smsLimitPerMonth,
        email: school.emailLimitPerMonth
      },
      featureFlags: { ...featureDefaults(), ...jsonRecord(school.featureFlags) },
      trialEndsAt: school.trialEndsAt?.toISOString(),
      lastPaymentAt: school.lastPaymentAt?.toISOString(),
      nextBillingAt: school.nextBillingAt?.toISOString(),
      createdAt: school.createdAt.toISOString(),
      counts: school._count,
      admins: school.users.map((user) => ({
        id: user.id,
        name: `${user.firstName} ${user.lastName}`,
        email: user.email,
        role: user.role,
        status: user.isActive ? "ACTIVE" : "SUSPENDED",
        createdAt: user.createdAt.toISOString()
      })),
      prioritySupport: school.prioritySupport,
      schoolGroup: school.schoolGroup ? { id: school.schoolGroup.id, name: school.schoolGroup.name } : null,
      dataExportedAt: school.dataExportedAt?.toISOString() ?? null,
      statusReason: school.statusReason,
      activeUntil: school.activeUntil?.toISOString() ?? null,
      statusChangedAt: school.statusChangedAt?.toISOString() ?? null,
      accountManager: accountManager ? { id: accountManager.id, name: `${accountManager.firstName} ${accountManager.lastName}`, email: accountManager.email } : null,
      contacts: contacts.map((contact) => ({
        id: contact.id,
        name: contact.name,
        role: contact.role,
        phone: contact.phone,
        email: contact.email,
        isPrimary: contact.isPrimary,
        createdAt: contact.createdAt.toISOString()
      })),
      configuration: {
        academicSessionCount: sessionCount,
        termCount: termCount,
        activeGradingScheme: activeGradingScheme?.name ?? null,
        passMark: activeGradingScheme?.passMark ?? null,
        classLevelCount,
        classRoomCount,
        subjectCount
      },
      usage: {
        moduleAdoptionCount: Object.values(school.featureFlags ?? featureDefaults()).filter(Boolean).length,
        moduleTotal: Object.keys(school.featureFlags ?? featureDefaults()).length,
        lastActivityAt: lastLoginUser?.lastLoginAt?.toISOString() ?? null,
        notificationVolumeLast30Days: notificationCount,
        supportTicketCount,
        loginCountLast30Days
      },
      activityLog: await this.mapAuditLogs(activityLog)
    });
  }

  /**
   * The administrator's invitation: one link, theirs alone, good for a day.
   *
   * An account that opens a whole school is the most valuable one the platform issues, so it is
   * never created with a password anybody could know. The link is stored as a hash — a readable
   * table of these would be a list of ways into schools — and only the plaintext that goes out on
   * the wire is ever returned.
   */
  private async inviteFoundingAdmin(user: { id: string; schoolId: string }) {
    const token = randomBytes(32).toString("base64url");
    await prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        schoolId: user.schoolId,
        tokenHash: createHash("sha256").update(token).digest("hex"),
        expiresAt: new Date(Date.now() + FOUNDING_INVITE_HOURS * 60 * 60 * 1000)
      }
    });
    return `${process.env.APP_URL ?? "http://localhost:3000"}/reset-password?token=${token}`;
  }

  async createSchool(session: SessionPayload, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = schoolCreateSchema.parse(payload);
    // A school is added only where the platform is open for signup; opening a country is a decision made under Country Settings.
    const profile = await prisma.countryProfile.findUnique({ where: { country: parsed.country }, select: { isLive: true } });
    if (!profile?.isLive) throw new BadRequestException(`FutureRealm is not open for signup in ${parsed.country} yet. Open it under Country Settings first.`);
    // The address the Back Office checked is the one issued. Only when none was chosen does the
    // name decide it, and then it is the plain name or nothing: a clash is told to the person, never hidden behind random characters.
    const slug = parsed.slug ?? slugify(parsed.name);
    if (!parsed.slug) {
      const problem = addressProblem(slug, parsed.country);
      if (problem) throw new BadRequestException(`Choose a web address for ${parsed.name}. ${problem}`);
    }
    const clash = await prisma.school.findFirst({
      where: { deletedAt: null, OR: [{ slug }, { subdomain: slug }] },
      select: { id: true }
    });
    if (clash) throw new BadRequestException(`The web address ${slug} already belongs to another school. Choose another, for example ${slug}-lagos.`);
    assertLga(parsed.country, parsed.state, parsed.lga);
    // Both choices are checked before the school exists, so a refusal leaves nothing half made.
    const partner = parsed.partnerId ? await partnerEngine.assertCanAttribute(parsed.partnerId) : null;
    const manager = parsed.accountManagerId
      ? await prisma.user.findFirst({ where: { id: parsed.accountManagerId, role: { in: Array.from(platformRoles) }, deletedAt: null, isActive: true }, select: { id: true, firstName: true, lastName: true } })
      : null;
    if (parsed.accountManagerId && !manager) throw new BadRequestException("That account manager is not an active member of the platform team.");
    const adminName = splitName(parsed.adminName ?? parsed.ownerName);
    const adminEmail = (parsed.adminEmail ?? parsed.ownerEmail).toLowerCase();
    const schoolCode = `SCH-${Date.now().toString(36).toUpperCase()}`;
    const school = await prisma.school.create({
      data: {
        name: parsed.name,
        slug,
        subdomain: slug,
        schoolCode,
        ownerName: parsed.ownerName,
        ownerEmail: parsed.ownerEmail.toLowerCase(),
        ownerPhone: parsed.ownerPhone,
        address: parsed.address,
        city: parsed.city,
        lga: parsed.lga,
        state: parsed.state,
        country: parsed.country,
        category: parsed.category,
        plan: parsed.plan,
        status: parsed.trialEndDate ? "TRIAL" : "ACTIVE",
        billingStatus: parsed.trialEndDate ? "TRIAL" : "ACTIVE",
        trialEndsAt: parsed.trialEndDate,
        nextBillingAt: parsed.trialEndDate,
        featureFlags: featureDefaults(),
        healthScore: parsed.trialEndDate ? 62 : 78,
        verifiedAt: new Date(),
        accountManagerId: manager?.id ?? null,
        users: {
          create: {
            email: adminEmail,
            firstName: adminName.firstName,
            lastName: adminName.lastName,
            // No password is set here. The only way into this account is the invitation below, so
            // there is nothing to guess and nothing shared between two schools.
            passwordHash: hashPassword(randomBytes(32).toString("base64url")),
            role: "ADMINISTRATOR",
            passwordResetRequired: true
          }
        }
      },
      include: { users: { select: { id: true }, take: 1 } }
    });

    // Attribution is what the partner's commission hangs on. It is written in the same request that
    // makes the school; if it cannot be, the Back Office is told rather than shown a quiet success.
    const attribution = partner ? await partnerEngine.attributeAtOnboarding(session.userId, school.id, school.name, partner.id) : null;
    const founder = school.users[0];
    const link = founder ? await this.inviteFoundingAdmin({ id: founder.id, schoolId: school.id }) : null;
    const greeting = `Hello ${adminName.firstName}, your ${parsed.name} workspace on ${platformIdentity().platformName} is ready.`;
    const body = `${greeting} Use this link to set your password and open it. It works once and stops working in ${FOUNDING_INVITE_HOURS} hours.\n\n${link}`;
    // Each channel the Back Office ticked is attempted on its own, and one carrier refusing is not
    // allowed to swallow the others. What actually left is recorded, so "we sent it" can be checked.
    const channels: Array<{ channel: "EMAIL" | "SMS"; recipient: string; label: string }> = [];
    if (link && parsed.sendWelcomeEmail) channels.push({ channel: "EMAIL", recipient: adminEmail, label: "email" });
    if (link && parsed.ownerPhone && parsed.sendSms) channels.push({ channel: "SMS", recipient: parsed.ownerPhone, label: "sms" });
    if (link && parsed.ownerPhone && parsed.sendWhatsApp) channels.push({ channel: "SMS", recipient: parsed.ownerPhone, label: "whatsapp" });
    const delivery: Record<string, boolean> = {};
    for (const target of channels) {
      const sent = await sendNotification({
        channel: target.channel,
        recipient: target.recipient,
        title: `Your ${parsed.name} invitation`,
        body
      }).catch(() => ({ delivered: false }));
      delivery[target.label] = Boolean(sent.delivered);
    }

    await this.audit(
      session,
      "CREATE",
      "School",
      school.id,
      { name: parsed.name, slug: school.slug, plan: parsed.plan, notes: parsed.notes, invitationHours: FOUNDING_INVITE_HOURS, invitationSentOn: delivery, partner: partner?.name ?? null, accountManager: manager ? `${manager.firstName} ${manager.lastName}` : null },
      school.id
    );
    return this.response({ id: school.id, slug: school.slug, invitationHours: FOUNDING_INVITE_HOURS, invitationSentOn: delivery, partner: attribution }, "School tenant created");
  }

  async updateSchool(session: SessionPayload, schoolId: string, payload: unknown) {
    assertSuperAdmin(session);
    await this.assertSchoolInReach(session, schoolId);
    const parsed = schoolUpdateSchema.parse(payload);
    if (parsed.state !== undefined || parsed.lga !== undefined || parsed.country !== undefined) {
      // Checked against what the school will say after this change, not against what was sent alone.
      const now = await prisma.school.findUnique({ where: { id: schoolId }, select: { country: true, state: true, lga: true } });
      if (!now) throw new NotFoundException("School not found.");
      const country = parsed.country ?? now.country;
      const state = parsed.state ?? now.state;
      // Moving to another state without naming an LGA must not leave the old state's LGA behind.
      const lga = parsed.lga !== undefined ? parsed.lga : parsed.state !== undefined && parsed.state !== now.state ? "" : now.lga;
      assertLga(country, state, lga);
      parsed.lga = lga ?? undefined;
    }
    const { address, city, state, lga, country, ...rest } = parsed;
    const place = {
      ...(address !== undefined ? { address: address || null } : {}),
      ...(city !== undefined ? { city: city || null } : {}),
      ...(state !== undefined ? { state: state || null } : {}),
      ...(lga !== undefined ? { lga: lga || null } : {}),
      ...(country !== undefined ? { country } : {})
    };
    const school = await prisma.school.update({
      where: { id: schoolId },
      data: { ...rest, ...place }
    });
    await this.audit(session, "UPDATE", "School", school.id, parsed as Prisma.InputJsonValue, school.id);
    return this.response({ id: school.id }, "School updated");
  }

  async suspendSchool(session: SessionPayload, schoolId: string) {
    assertSuperAdmin(session);
    await this.assertSchoolInReach(session, schoolId);
    const school = await prisma.school.update({
      where: { id: schoolId },
      data: { status: "SUSPENDED", billingStatus: "SUSPENDED", activeUntil: null, statusChangedAt: new Date(), users: { updateMany: { where: { role: { notIn: Array.from(platformRoles) } }, data: { isActive: false, suspendedAt: new Date() } } } }
    });
    await tellSchoolOwners(school, `Your school has been suspended`, `${school.name} has been suspended (by FutureRealm). Nothing has been deleted. Contact your account manager or support to have it reopened.`, { key: "billing.suspended", vars: { school: school.name, reason: "by FutureRealm" } }).catch(() => undefined);
    await this.audit(session, "SUSPEND", "School", school.id, { reason: "Suspended by Super Admin" }, school.id);
    return this.response({ id: school.id, status: school.status }, "School suspended");
  }

  /** A person whose data scope is narrower than the whole platform can act on the schools in their reach, and only those. */
  private async assertSchoolInReach(session: SessionPayload, schoolId: string) {
    const scope = await schoolScopeWhere(session);
    if (!scope) return;
    const found = await prisma.school.findFirst({ where: { id: schoolId, AND: [scope] }, select: { id: true } });
    if (!found) throw new NotFoundException("School not found.");
  }

  async activateSchool(session: SessionPayload, schoolId: string) {
    assertSuperAdmin(session);
    await this.assertSchoolInReach(session, schoolId);
    await this.assertNoUnresolvedRiskFlag(schoolId);
    const school = await prisma.school.update({
      where: { id: schoolId },
      data: { status: "ACTIVE", billingStatus: "ACTIVE", activeUntil: null, ...REOPENED, users: { updateMany: { where: BACK_ON, data: { isActive: true, suspendedAt: null } } } }
    });
    await tellSchoolOwners(school, `Your school has been reopened`, `${school.name} is open again and everyone can sign in as before.`, { key: "billing.reactivated", vars: { school: school.name } }).catch(() => undefined);
    await this.audit(session, "ACTIVATE", "School", school.id, { reason: "Activated by Super Admin" }, school.id);
    return this.response({ id: school.id, status: school.status }, "School activated");
  }

  async softDeleteSchool(session: SessionPayload, schoolId: string) {
    assertSuperAdmin(session);
    await this.assertSchoolInReach(session, schoolId);
    const school = await prisma.school.update({
      where: { id: schoolId },
      data: {
        status: "DELETED",
        deletedAt: new Date(),
        users: { updateMany: { where: { role: { notIn: Array.from(platformRoles) } }, data: { isActive: false, deletedAt: new Date() } } }
      }
    });
    await this.audit(session, "DELETE", "School", school.id, { softDelete: true }, school.id);
    return this.response({ id: school.id }, "School soft-deleted");
  }

  // M2.9.4 — a flagged school may not convert to paid while the flag stands. The block
  // sits here, in the billing-adjacent status transition, rather than in the school's own
  // interface: the school always sees a normal payment path.
  private async assertNoUnresolvedRiskFlag(schoolId: string) {
    const school = await prisma.school.findUnique({
      where: { id: schoolId },
      select: { flaggedForReviewReason: true, verifiedAt: true, verificationRejectedAt: true }
    });
    if (school?.flaggedForReviewReason && !school.verifiedAt && !school.verificationRejectedAt) {
      throw new BadRequestException("This school has an open risk flag, so it cannot be made Active until the flag clears review. Clear it under Reviews & Cases first.");
    }
  }

  async updateSchoolStatus(session: SessionPayload, schoolId: string, payload: unknown) {
    assertSuperAdmin(session);
    await this.assertSchoolInReach(session, schoolId);
    const parsed = schoolStatusChangeSchema.parse(payload);
    // Every choice in the form is one of the ten stages of a school's life; the database keeps six statuses and the stage marks the rest.
    const stage: SchoolStageKey = isStageKey(parsed.status) ? parsed.status : (parsed.status as SchoolStageKey);
    const target = STAGE_TENANT[stage];
    if (stage === "ACTIVE") {
      await this.assertNoUnresolvedRiskFlag(schoolId);
    }
    const existing = await prisma.school.findFirst({ where: { id: schoolId, deletedAt: null } });
    if (!existing) throw new NotFoundException("School not found.");
    const closingStatuses: string[] = ["ARCHIVED", "DELETED"];
    if (closingStatuses.includes(target.status) && !existing.dataExportedAt) {
      throw new BadRequestException("A full data export must be completed before this school can be deactivated or closed.");
    }
    if (stage === "DORMANT" && !["TRIAL", "ACTIVE", "GRACE_PERIOD"].includes(existing.status)) {
      throw new BadRequestException("Only a school that is open (on a trial, Active or in Grace Period) can be marked Dormant. Reopen it first, or leave it as it is.");
    }

    const now = new Date();
    const shouldDisableUsers = target.status === "SUSPENDED" && stage !== "LOCKED" || target.status === "ARCHIVED" || target.status === "DELETED";
    // Leaving a suspension, into any status that lets the school work, switches its people back on — not only into Active, which left a
    // school moved to Trial or Grace period with nobody able to sign in.
    const shouldReenableUsers = ["ACTIVE", "TRIAL", "GRACE_PERIOD"].includes(target.status) && stage !== "DORMANT";

    // Only an Active school can carry an end date: any other status clears it.
    const activeUntil = stage === "ACTIVE" ? reactivationEnd(parsed.duration, parsed.until) : null;
    const reasonText = activeUntil ? `${parsed.reason} (active until ${activeUntil.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })})` : parsed.reason;

    // What the stage leaves on the school so every screen reads it the same way (lib/domain/school-stage).
    const policy = await this.policy.get();
    const markers: Prisma.SchoolUpdateInput =
      stage === "LOCKED" ? { lifecycleNote: "Locked — only support can reopen it", suspendedAt: now, suspendedReason: parsed.reason, dormantAt: null, dormancyNoticeAt: null, addressReleaseDueAt: null }
      : stage === "DORMANT" ? { dormantAt: now, dormancyNoticeAt: now, addressReleaseDueAt: new Date(now.getTime() + (existing.billingStatus === "TRIAL" ? policy.dormancy.trialNoticeDays : policy.dormancy.noticeDays) * DAY_MS), lifecycleNote: "Dormant — marked by a person" }
      : stage === "SUSPENDED" ? { lifecycleNote: null, dormantAt: null, dormancyNoticeAt: null, addressReleaseDueAt: null }
      : stage === "PROVISIONED" ? { lifecycleNote: "Provisioned — waiting for the first sign-in", dormantAt: null, dormancyNoticeAt: null, addressReleaseDueAt: null }
      : stage === "TRIAL_ENDED" ? { lifecycleNote: "Trial ended: read-only", dormantAt: null, dormancyNoticeAt: null, addressReleaseDueAt: null }
      : { dormantAt: null, dormancyNoticeAt: null, addressReleaseDueAt: null };
    const school = await prisma.$transaction(async (tx) => {
      const updated = await tx.school.update({
        where: { id: schoolId },
        data: {
          ...(stage === "DORMANT" ? {} : { status: target.status }),
          ...(target.billing ? { billingStatus: target.billing } : {}),
          activeUntil,
          statusReason: reasonText,
          statusChangedAt: now,
          deletedAt: target.status === "DELETED" ? now : undefined,
          ...(shouldDisableUsers
            ? { users: { updateMany: { where: { role: { notIn: Array.from(platformRoles) } }, data: { isActive: false, suspendedAt: now } } } }
            : {}),
          ...(shouldReenableUsers ? { ...REOPENED, users: { updateMany: { where: BACK_ON, data: { isActive: true, suspendedAt: null } } } } : {}),
          ...markers
        }
      });
      // A locked school is closed to its people at once: whoever is signed in is signed out (as the lifecycle engine does when a trial runs out).
      if (stage === "LOCKED") await tx.platformSession.updateMany({ where: { schoolId, revokedAt: null }, data: { revokedAt: now } });
      // A closed account's address moves to Held with its release date; a reopened one gets it back.
      await syncClosedAddresses(tx, schoolId);
      return updated;
    });
    forgetReadOnly(schoolId);
    const auditAction: AuditAction = target.status === "ACTIVE" ? "ACTIVATE" : target.status === "SUSPENDED" ? "SUSPEND" : target.status === "DELETED" ? "DELETE" : "UPDATE";
    await this.audit(session, auditAction, "School", school.id, { status: school.status, stage, reason: parsed.reason, ...(stage === "ACTIVE" ? { activeUntil: activeUntil?.toISOString() ?? "Indefinitely" } : {}) }, school.id);
    return this.response({ id: school.id, status: school.status, stage, activeUntil: school.activeUntil?.toISOString() ?? null }, "School status updated");
  }

  async listPendingVerificationSchools(session: SessionPayload) {
    assertSuperAdmin(session);
    const schools = await prisma.school.findMany({
      where: { deletedAt: null, verifiedAt: null, verificationRejectedAt: null, flaggedForReviewReason: { not: null } },
      orderBy: [{ riskScore: "asc" }, { createdAt: "asc" }],
      include: { _count: { select: { students: { where: REAL_STUDENTS } } } }
    });
    const now = Date.now();
    const profiles = await prisma.countryProfile.findMany({ select: { country: true, phonePattern: true } });
    const patternOf = new Map(profiles.map((profile) => [profile.country.toLowerCase(), profile.phonePattern]));
    return this.response(
      schools.map((school) => {
        // The phone signal is read against the number as it stands now and the country's own format, so a valid number is never reported as wrong.
        const phoneOk = school.ownerPhone ? phoneProblem(school.ownerPhone, { country: school.country ?? "Nigeria", pattern: patternOf.get((school.country ?? "Nigeria").toLowerCase()) ?? null }) === null : false;
        const signals = Array.isArray(school.riskSignals)
          ? (school.riskSignals as Array<{ label: string; weight: number; triggered: boolean }>).map((signal) => (/^Phone number missing/.test(signal.label) ? { ...signal, triggered: !phoneOk } : signal))
          : school.riskSignals;
        // M2.9.4 — the internal SLA is "cleared before trial end", surfaced at 7 days
        // remaining and auto-escalated to the Onboarding Lead and Super Admin at 3 days.
        const daysRemaining = school.trialEndsAt ? daysUntil(school.trialEndsAt, now) : null;
        return {
          id: school.id,
          name: school.name,
          slug: school.slug,
          category: school.category,
          curriculum: school.category,
          city: school.city,
          state: school.state,
          country: school.country,
          ownerName: school.ownerName,
          ownerEmail: school.ownerEmail,
          ownerPhone: school.ownerPhone,
          cacNumber: school.cacNumber,
          ministryApprovalNumber: school.ministryApprovalNumber,
          flaggedForReviewReason: school.flaggedForReviewReason,
          riskScore: school.riskScore,
          riskSignals: signals,
          studentCount: school._count.students,
          slaDaysRemaining: daysRemaining,
          slaEscalated: daysRemaining !== null && daysRemaining <= 3,
          createdAt: school.createdAt.toISOString()
        };
      }),
      "Pending verification schools loaded"
    );
  }

  async verifySchool(session: SessionPayload, schoolId: string, payload: unknown) {
    assertSuperAdmin(session);
    await this.assertSchoolInReach(session, schoolId);
    // Clearing a flag is a decision about a school's honesty: it needs the method used and what was found, under the reviewer's name.
    const parsed = verificationClearSchema.parse(payload ?? {});
    const existing = await prisma.school.findFirst({ where: { id: schoolId, deletedAt: null }, select: { riskSignals: true } });
    if (!existing) throw new NotFoundException("School not found.");
    // A review cannot read Cleared while a signal is still open: clearing closes each open signal under the reviewer's name and evidence,
    // so what the Risk section shows afterwards is a closed signal with its answer, never a live one beside a "Verified" tag.
    const closedAt = new Date().toISOString();
    const open: string[] = [];
    const signals = Array.isArray(existing.riskSignals)
      ? (existing.riskSignals as Array<Record<string, unknown>>).map((signal) => {
          if (!signal || signal.triggered !== true) return signal;
          open.push(String(signal.label ?? "Signal"));
          return { ...signal, triggered: false, closedAt, closedBy: session.userId, closedWith: parsed.evidence };
        })
      : existing.riskSignals;
    const school = await prisma.school.update({
      where: { id: schoolId },
      data: { verifiedAt: new Date(), verificationRejectedAt: null, verificationRejectionReason: null, ...(open.length ? { riskSignals: signals as Prisma.InputJsonValue } : {}) }
    });
    await this.audit(session, "UPDATE", "School", school.id, { action: "VERIFY", method: parsed.method, evidence: parsed.evidence, reviewedBy: session.userId, signalsClosed: open }, school.id);
    return this.response({ id: school.id, verifiedAt: school.verifiedAt?.toISOString() }, "School verified");
  }

  async rejectSchoolVerification(session: SessionPayload, schoolId: string, payload: unknown) {
    assertSuperAdmin(session);
    await this.assertSchoolInReach(session, schoolId);
    const parsed = verificationRejectSchema.parse(payload);
    const school = await prisma.school.update({
      where: { id: schoolId },
      data: {
        verificationRejectedAt: new Date(),
        verificationRejectionReason: parsed.reason,
        status: "SUSPENDED",
        activeUntil: null,
        billingStatus: "SUSPENDED",
        statusReason: `Verification rejected: ${parsed.reason}`,
        statusChangedAt: new Date(),
        users: { updateMany: { where: { role: { notIn: Array.from(platformRoles) } }, data: { isActive: false, suspendedAt: new Date() } } }
      }
    });
    await this.audit(session, "SUSPEND", "School", school.id, { action: "REJECT_VERIFICATION", reason: parsed.reason }, school.id);
    return this.response({ id: school.id, status: school.status }, "School verification rejected");
  }

  // M2.9.4 — closing an account under risk review is Super Admin only (literally, not the
  // broader platform-staff set `assertSuperAdmin` actually permits), requires the recorded
  // evidence, and triggers immediate deletion scheduling rather than the standard retention
  // clock — there is no legitimate school whose records would be worth preserving.
  async closeRiskFlaggedAccount(session: SessionPayload, schoolId: string, payload: unknown) {
    if (session.role !== "SUPER_ADMIN") {
      throw new ForbiddenException("Closing a risk-flagged account is restricted to Super Admin.");
    }
    const parsed = riskClosureSchema.parse(payload);
    const school = await prisma.school.findFirst({ where: { id: schoolId, deletedAt: null } });
    if (!school) throw new NotFoundException("School not found.");
    if (!school.flaggedForReviewReason || school.verifiedAt || school.verificationRejectedAt) {
      throw new BadRequestException("This school has no open risk flag to close under.");
    }

    await prisma.school.update({
      where: { id: schoolId },
      data: {
        status: "SUSPENDED",
        activeUntil: null,
        billingStatus: "SUSPENDED",
        statusReason: `Closed under risk review: ${parsed.evidenceNotes}`,
        statusChangedAt: new Date(),
        verificationRejectedAt: new Date(),
        verificationRejectionReason: parsed.evidenceNotes,
        users: { updateMany: { where: { deletedAt: null }, data: { isActive: false, suspendedAt: new Date() } } }
      }
    });

    const privacyRequest = await prisma.dataPrivacyRequest.create({
      data: {
        schoolId,
        type: "ERASURE",
        subject: school.name,
        details: `M2.9 risk closure — immediate deletion, no standard retention clock. Evidence: ${parsed.evidenceNotes}`
      }
    });

    await this.audit(session, "DELETE", "School", schoolId, { action: "CLOSE_RISK_FLAGGED_ACCOUNT", evidenceNotes: parsed.evidenceNotes, privacyRequestId: privacyRequest.id }, schoolId);
    return this.response({ id: schoolId, privacyRequestId: privacyRequest.id }, "Account closed. Deletion scheduled immediately.");
  }

  async assignAccountManager(session: SessionPayload, schoolId: string, payload: unknown) {
    assertSuperAdmin(session);
    await this.assertSchoolInReach(session, schoolId);
    const parsed = accountManagerSchema.parse(payload);
    const manager = await prisma.user.findFirst({
      where: { email: parsed.accountManagerEmail.toLowerCase(), role: { in: Array.from(platformRoles) }, deletedAt: null }
    });
    if (!manager) throw new NotFoundException("No active platform team member found with that email.");
    const school = await prisma.school.update({ where: { id: schoolId }, data: { accountManagerId: manager.id } });
    await this.audit(session, "UPDATE", "School", school.id, { accountManagerId: manager.id, accountManagerEmail: manager.email }, school.id);
    return this.response({ id: school.id, accountManagerId: manager.id }, "Account manager assigned");
  }

  async listSchoolContacts(session: SessionPayload, schoolId: string) {
    assertSuperAdmin(session);
    await this.assertSchoolInReach(session, schoolId);
    const contacts = await prisma.schoolContact.findMany({ where: { schoolId }, orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }] });
    return this.response(contacts.map((contact) => ({
      id: contact.id,
      name: contact.name,
      role: contact.role,
      phone: contact.phone,
      email: contact.email,
      isPrimary: contact.isPrimary,
      createdAt: contact.createdAt.toISOString()
    })));
  }

  async addSchoolContact(session: SessionPayload, schoolId: string, payload: unknown) {
    assertSuperAdmin(session);
    await this.assertSchoolInReach(session, schoolId);
    const parsed = schoolContactSchema.parse(payload);
    const contact = await prisma.schoolContact.create({ data: { schoolId, ...parsed } });
    await this.audit(session, "CREATE", "SchoolContact", contact.id, parsed as Prisma.InputJsonValue, schoolId);
    return this.response({ id: contact.id }, "Contact added");
  }

  async removeSchoolContact(session: SessionPayload, schoolId: string, contactId: string) {
    assertSuperAdmin(session);
    await this.assertSchoolInReach(session, schoolId);
    const contact = await prisma.schoolContact.findFirst({ where: { id: contactId, schoolId } });
    if (!contact) throw new NotFoundException("Contact not found.");
    await prisma.schoolContact.delete({ where: { id: contactId } });
    await this.audit(session, "DELETE", "SchoolContact", contactId, { name: contact.name }, schoolId);
    return this.response({ id: contactId }, "Contact removed");
  }

  async listSchoolGroups(session: SessionPayload) {
    assertSuperAdmin(session);
    const groups = await prisma.schoolGroup.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        schools: {
          where: { deletedAt: null },
          include: { _count: { select: { students: { where: REAL_STUDENTS } } } },
          orderBy: { createdAt: "asc" }
        }
      }
    });
    return this.response(
      groups.map((group) => ({
        id: group.id,
        name: group.name,
        ownerName: group.ownerName,
        ownerEmail: group.ownerEmail,
        billingMode: group.billingMode,
        createdAt: group.createdAt.toISOString(),
        branchCount: group.schools.length,
        totalStudents: group.schools.reduce((sum, school) => sum + school._count.students, 0),
        branches: group.schools.map((school) => ({ id: school.id, name: school.name, totalStudents: school._count.students, plan: school.plan, status: school.status }))
      })),
      "School groups loaded"
    );
  }

  async createSchoolGroup(session: SessionPayload, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = schoolGroupCreateSchema.parse(payload);
    const group = await prisma.schoolGroup.create({
      data: {
        name: parsed.name,
        ownerName: parsed.ownerName || null,
        ownerEmail: parsed.ownerEmail || null,
        billingMode: parsed.billingMode
      }
    });
    await this.audit(session, "CREATE", "SchoolGroup", group.id, { name: group.name }, null);
    return this.response({ id: group.id }, "School group created");
  }

  async updateSchoolGroup(session: SessionPayload, groupId: string, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = schoolGroupUpdateSchema.parse(payload);
    const existing = await prisma.schoolGroup.findUnique({ where: { id: groupId } });
    if (!existing) throw new NotFoundException("School group not found.");
    const group = await prisma.schoolGroup.update({
      where: { id: groupId },
      data: {
        ...(parsed.name !== undefined ? { name: parsed.name } : {}),
        ...(parsed.ownerName !== undefined ? { ownerName: parsed.ownerName || null } : {}),
        ...(parsed.ownerEmail !== undefined ? { ownerEmail: parsed.ownerEmail || null } : {}),
        ...(parsed.billingMode !== undefined ? { billingMode: parsed.billingMode } : {})
      }
    });
    await this.audit(session, "UPDATE", "SchoolGroup", group.id, parsed as Prisma.InputJsonValue, null);
    return this.response({ id: group.id }, "School group updated");
  }

  async deleteSchoolGroup(session: SessionPayload, groupId: string) {
    assertSuperAdmin(session);
    const group = await prisma.schoolGroup.findUnique({ where: { id: groupId }, include: { _count: { select: { schools: true } } } });
    if (!group) throw new NotFoundException("School group not found.");
    if (group._count.schools > 0) {
      throw new BadRequestException("Unlink every branch from this group before deleting it.");
    }
    await prisma.schoolGroup.delete({ where: { id: groupId } });
    await this.audit(session, "DELETE", "SchoolGroup", groupId, { name: group.name }, null);
    return this.response({ id: groupId }, "School group deleted");
  }

  async linkSchoolToGroup(session: SessionPayload, schoolId: string, payload: unknown) {
    assertSuperAdmin(session);
    await this.assertSchoolInReach(session, schoolId);
    const parsed = linkSchoolGroupSchema.parse(payload);
    const group = await prisma.schoolGroup.findUnique({ where: { id: parsed.schoolGroupId } });
    if (!group) throw new NotFoundException("School group not found.");
    const school = await prisma.school.update({ where: { id: schoolId }, data: { schoolGroupId: group.id } });
    await this.audit(session, "UPDATE", "School", school.id, { schoolGroupId: group.id, schoolGroupName: group.name }, school.id);
    return this.response({ id: school.id, schoolGroupId: group.id }, "School linked to group");
  }

  async unlinkSchoolFromGroup(session: SessionPayload, schoolId: string) {
    assertSuperAdmin(session);
    await this.assertSchoolInReach(session, schoolId);
    const school = await prisma.school.update({ where: { id: schoolId }, data: { schoolGroupId: null } });
    await this.audit(session, "UPDATE", "School", school.id, { schoolGroupId: null }, school.id);
    return this.response({ id: school.id }, "School removed from group");
  }

  async exportSchoolData(session: SessionPayload, schoolId: string, query: unknown) {
    assertSuperAdmin(session);
    await this.assertSchoolInReach(session, schoolId);
    // A school's data leaves only for its closure or on its own documented instruction; the reason is kept and the school is told.
    const why = schoolExportSchema.parse(query ?? {});
    const school = await prisma.school.findFirst({ where: { id: schoolId, deletedAt: null } });
    if (!school) throw new NotFoundException("School not found.");

    const [students, staff, invoices, payments] = await Promise.all([
      prisma.student.findMany({ where: { schoolId }, select: { id: true, firstName: true, lastName: true, admissionNumber: true, status: true, admissionDate: true } }),
      prisma.staffProfile.findMany({ where: { schoolId }, select: { id: true, employeeNo: true, staffType: true, user: { select: { firstName: true, lastName: true, email: true, isActive: true } } } }),
      prisma.invoice.findMany({ where: { schoolId }, select: { id: true, status: true, total: true, dueOn: true, issuedOn: true } }),
      prisma.payment.findMany({ where: { schoolId }, select: { id: true, amount: true, method: true, status: true, paidAt: true } })
    ]);

    const escape = (value: unknown) => `"${safeCell(value).replaceAll('"', '""')}"`;
    const section = (title: string, header: string[], rows: string[][]) => [
      `# ${title}`,
      header.map(escape).join(","),
      ...rows.map((row) => row.map(escape).join(","))
    ].join("\n");

    const csv = [
      section("Students", ["ID", "Admission No", "First Name", "Last Name", "Status", "Enrolled"], students.map((s) => [s.id, s.admissionNumber ?? "", s.firstName, s.lastName, s.status, s.admissionDate.toISOString()])),
      section("Staff", ["ID", "Employee No", "Name", "Email", "Type", "Status"], staff.map((s) => [s.id, s.employeeNo ?? "", `${s.user?.firstName ?? ""} ${s.user?.lastName ?? ""}`.trim(), s.user?.email ?? "", s.staffType, s.user?.isActive ? "ACTIVE" : "SUSPENDED"])),
      section("Invoices", ["ID", "Status", "Amount", "Due Date", "Issued"], invoices.map((i) => [i.id, i.status, String(i.total), i.dueOn?.toISOString() ?? "", i.issuedOn.toISOString()])),
      section("Payments", ["ID", "Amount", "Method", "Status", "Paid At"], payments.map((p) => [p.id, String(p.amount), p.method, p.status, p.paidAt?.toISOString() ?? ""]))
    ].join("\n\n");

    await prisma.school.update({ where: { id: schoolId }, data: { dataExportedAt: new Date() } });
    await this.audit(session, "EXPORT", "School", schoolId, { basis: why.basis, reason: why.reason, studentCount: students.length, staffCount: staff.length, invoiceCount: invoices.length, paymentCount: payments.length }, schoolId);
    const owners = await prisma.user.findMany({ where: { schoolId, isActive: true, deletedAt: null, role: { in: ["SCHOOL_OWNER", "PROPRIETOR"] } }, select: { id: true } });
    if (owners.length) {
      await prisma.notificationLog.createMany({
        data: owners.map((owner) => ({
          schoolId, userId: owner.id, channel: "IN_APP" as const, status: "SENT" as const, sentAt: new Date(),
          title: "Future Realm exported your school's records",
          body: `${why.basis === "CLOSURE" ? "For your school's closure" : "On your request"}: ${why.reason.replace(/[.\s]+$/, "")}. The file holds your students, staff, invoices and payments.`,
          metadata: { link: "/audit-security/audit-log" }
        }))
      });
    }
    return csv;
  }

  private lastLoginFilter(bucket?: string): Prisma.UserWhereInput {
    if (!bucket) return {};
    const now = Date.now();
    if (bucket.toUpperCase() === "NEVER") return { lastLoginAt: null };
    if (bucket.toUpperCase() === "TODAY") return { lastLoginAt: { gte: new Date(now - 24 * 60 * 60 * 1000) } };
    if (bucket.toUpperCase() === "WEEK") return { lastLoginAt: { gte: new Date(now - 7 * 24 * 60 * 60 * 1000) } };
    if (bucket.toUpperCase() === "30D") return { lastLoginAt: { gte: new Date(now - 30 * 24 * 60 * 60 * 1000) } };
    return {};
  }

  /** A campaign role is one of the staff choices; a typo or a family role is refused, not turned into "everyone". */
  private assertCampaignRole(role?: string) {
    if (!role?.trim()) return;
    const value = role.trim().toUpperCase();
    const known = value === "SCHOOL_ADMIN" || value === "TEACHER" || Object.values(UserRole).includes(value as UserRole);
    if (!known) throw new BadRequestException(`“${role}” is not a role. Choose one from the list.`);
    if (FAMILY_ROLES.has(value as UserRole) || platformRoles.has(value as UserRole)) throw new BadRequestException("A campaign goes to school staff. Families hear from their own school.");
  }

  private roleFilter(role?: string): UserRole[] | undefined {
    if (!role) return undefined;
    const value = role.toUpperCase();
    if (value === "SCHOOL_ADMIN") return schoolAdminRoles;
    if (value === "TEACHER") return ["TEACHER", "SUBJECT_TEACHER", "CLASS_TEACHER", "HEAD_OF_DEPARTMENT", "TEACHING_ASSISTANT", "COVER_TEACHER"];
    if (value === "PARENT") return ["PARENT"];
    if (value === "STUDENT") return ["STUDENT"];
    return Object.values(UserRole).includes(value as UserRole) ? [value as UserRole] : undefined;
  }

  private userListWhere(parsed: {
    role?: string;
    schoolId?: string;
    status?: string;
    lastLogin?: string;
    search?: string;
    device?: string;
  }): Prisma.UserWhereInput {
    const roleIn = this.roleFilter(parsed.role);
    // A device is what a session recorded, so "mobile" and "desktop" are read from those words — any session the person has had.
    const deviceWords = parsed.device === "MOBILE" ? ["Android", "iOS", "iPhone", "iPad", "Mobile", "tablet"] : parsed.device === "DESKTOP" ? ["Windows", "Mac", "Linux", "Chrome OS"] : [];
    return {
      deletedAt: null,
      school: { deletedAt: null },
      // The Users directory is the school-side people: proprietors, staff, parents, students. The back-office
      // team lives in Team & Access, and only there, so one person is never in both lists.
      ...(roleIn ? { role: { in: roleIn.filter((role) => !platformRoles.has(role)) } } : { role: { notIn: Array.from(platformRoles) } }),
      ...(parsed.schoolId ? { schoolId: parsed.schoolId } : {}),
      ...(parsed.status ? { isActive: parsed.status.toUpperCase() !== "SUSPENDED" } : {}),
      ...this.lastLoginFilter(parsed.lastLogin),
      ...(deviceWords.length ? { platformSessions: { some: { OR: deviceWords.map((word) => ({ device: { contains: word, mode: "insensitive" as const } })) } } } : {}),
      ...(parsed.search
        ? {
            OR: [
              { firstName: { contains: parsed.search, mode: "insensitive" } },
              { lastName: { contains: parsed.search, mode: "insensitive" } },
              { email: { contains: parsed.search, mode: "insensitive" } },
              { phone: { contains: parsed.search.replace(/\s+/g, ""), mode: "insensitive" } }
            ]
          }
        : {})
    };
  }

  async listUsers(session: SessionPayload, query: unknown) {
    assertSuperAdmin(session);
    const parsed = pageSchema.parse(query);
    const reach = await scopedSchoolIds(session);
    const where: Prisma.UserWhereInput = reach ? { AND: [this.userListWhere(parsed), { schoolId: { in: reach } }] } : this.userListWhere(parsed);
    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        include: {
          school: { select: { id: true, name: true, status: true } },
          platformSessions: { orderBy: { lastActivityAt: "desc" }, take: 1, select: { device: true } }
        },
        orderBy: { createdAt: "desc" },
        skip: (parsed.page - 1) * parsed.limit,
        take: parsed.limit
      }),
      prisma.user.count({ where })
    ]);
    return this.response(
      users.map((user) => ({
        id: user.id,
        name: `${user.firstName} ${user.lastName}`,
        email: user.email,
        role: user.role,
        schoolId: user.schoolId,
        schoolName: user.school.name,
        schoolStatus: user.school.status,
        status: user.isActive ? "ACTIVE" : "SUSPENDED",
        phone: user.phone ?? null,
        pendingActivation: user.isActive && !user.lastLoginAt,
        lastLoginAt: user.lastLoginAt?.toISOString(),
        createdAt: user.createdAt.toISOString(),
        lastDevice: user.platformSessions[0]?.device ?? null
      })),
      "Users loaded",
      pagination(parsed.page, parsed.limit, total)
    );
  }

  /**
   * Platform-wide (unfiltered) user counts for the Directory tab's headline
   * KPI row — deliberately independent of whatever search/role/school filter
   * is currently applied to the table below it.
   */
  async getUserStats(session: SessionPayload) {
    assertSuperAdmin(session);
    const teacherRoles: UserRole[] = ["TEACHER", "SUBJECT_TEACHER", "CLASS_TEACHER", "HEAD_OF_DEPARTMENT", "TEACHING_ASSISTANT", "COVER_TEACHER"];
    const parentStudentRoles: UserRole[] = ["PARENT", "STUDENT"];
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const [roleGroups, suspendedCount, activeSchoolCount, teacherTotal, teacherLoggedInWeek, parentStudentTotal, parentStudentActivated] =
      await Promise.all([
        prisma.user.groupBy({ by: ["role"], where: { deletedAt: null, school: { deletedAt: null }, role: { notIn: Array.from(platformRoles) } }, _count: true }),
        prisma.user.count({ where: { deletedAt: null, school: { deletedAt: null }, role: { notIn: Array.from(platformRoles) }, isActive: false } }),
        // A school on its free trial or in grace is in use too: counting only paid-up ones read "0 active schools" while two were live (BA-084).
        prisma.school.count({ where: { deletedAt: null, isPersonalWorkspace: false, status: { in: ["ACTIVE", "TRIAL", "GRACE_PERIOD"] } } }),
        prisma.user.count({ where: { deletedAt: null, school: { deletedAt: null }, role: { in: teacherRoles } } }),
        prisma.user.count({ where: { deletedAt: null, school: { deletedAt: null }, role: { in: teacherRoles }, lastLoginAt: { gte: sevenDaysAgo } } }),
        prisma.user.count({ where: { deletedAt: null, school: { deletedAt: null }, role: { in: parentStudentRoles } } }),
        prisma.user.count({ where: { deletedAt: null, school: { deletedAt: null }, role: { in: parentStudentRoles }, lastLoginAt: { not: null } } })
      ]);

    const roleCounts = Object.fromEntries(roleGroups.map((group) => [group.role, group._count as number]));
    const totalUsers = Object.values(roleCounts).reduce((sum, count) => sum + count, 0);
    const schoolAdmins = schoolAdminRoles.reduce((sum, role) => sum + (roleCounts[role] ?? 0), 0);

    return this.response({
      totalUsers,
      activeSchools: activeSchoolCount,
      schoolAdmins,
      adminsPerSchoolAvg: activeSchoolCount > 0 ? Math.round((schoolAdmins / activeSchoolCount) * 10) / 10 : 0,
      teachers: teacherTotal,
      teachersLoggedInWeekPct: teacherTotal > 0 ? Math.round((teacherLoggedInWeek / teacherTotal) * 100) : 0,
      parentsAndStudents: parentStudentTotal,
      parentsAndStudentsActivatedPct: parentStudentTotal > 0 ? Math.round((parentStudentActivated / parentStudentTotal) * 100) : 0,
      suspended: suspendedCount
    });
  }

  async getUser(session: SessionPayload, userId: string) {
    assertSuperAdmin(session);
    const user = await prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      include: {
        school: true,
        // A guardian login can belong to several schools; the platform's own view of a user shows all of them.
        guardians: { include: { school: { select: { name: true } }, students: { include: { student: { select: { id: true, firstName: true, lastName: true } } } } } },
        student: true,
        staffProfile: true
      }
    });
    if (!user) throw new NotFoundException("User not found.");
    // The Users directory holds school accounts only; a back-office person is opened from Team & Access, so an old link here finds no one.
    if (platformRoles.has(user.role)) throw new NotFoundException("User not found. Back-office team members are opened from Team & Access.");
    await this.assertSchoolInReach(session, user.schoolId);

    const termStart = new Date();
    termStart.setDate(termStart.getDate() - 90);

    const [sessions, scoreEntryCount, attendanceMarkedCount, notificationsReceived, adminActionCount] = await Promise.all([
      prisma.platformSession.findMany({ where: { userId }, orderBy: { lastActivityAt: "desc" }, take: 10 }),
      prisma.scoreEntry.count({ where: { enteredById: userId, recordedAt: { gte: termStart } } }),
      prisma.studentAttendance.count({ where: { markedById: userId, date: { gte: termStart } } }),
      prisma.notificationLog.count({ where: { userId, sentAt: { gte: termStart } } }),
      prisma.auditLog.count({ where: { actorId: userId, createdAt: { gte: termStart } } })
    ]);

    return this.response({
      id: user.id,
      name: `${user.firstName} ${user.lastName}`,
      email: user.email,
      phone: user.phone,
      role: user.role,
      status: user.isActive ? "ACTIVE" : "SUSPENDED",
      lastLoginAt: user.lastLoginAt?.toISOString(),
      createdAt: user.createdAt.toISOString(),
      school: { id: user.school.id, name: user.school.name, status: user.school.status, plan: user.school.plan },
      profileType: user.student ? "STUDENT" : user.guardians.length ? "PARENT" : user.staffProfile ? "STAFF" : "USER",
      recentSessions: sessions.map((s) => ({
        id: s.id,
        startedAt: s.createdAt.toISOString(),
        lastActivityAt: s.lastActivityAt.toISOString(),
        device: s.device,
        ipAddress: s.ipAddress,
        // "Live" means in use now: not signed out, not expired, and active in the last 30 minutes — a sign-in left behind days ago is not live.
        active: !s.revokedAt && s.expiresAt > new Date() && Date.now() - s.lastActivityAt.getTime() < 30 * 60 * 1000
      })),
      activitySummary: user.staffProfile
        ? { type: "STAFF", scoreEntriesSubmitted: scoreEntryCount, attendanceMarked: attendanceMarkedCount }
        : user.guardians.length
        ? { type: "PARENT", notificationsReceived }
        : { type: "ADMIN", adminActionsTaken: adminActionCount },
      linkedAccounts: user.guardians.flatMap((guardian) =>
        guardian.students.map((sg) => ({ studentId: sg.student.id, studentName: `${sg.student.firstName} ${sg.student.lastName}`, isPrimary: sg.isPrimary, school: guardian.school.name }))
      )
    });
  }

  /** The Users directory holds school accounts only; a back-office person is managed from Team & Access, so these actions refuse them. */
  private async assertSchoolAccount(session: SessionPayload, userId: string) {
    const found = await prisma.user.findFirst({ where: { id: userId, deletedAt: null }, select: { role: true, schoolId: true } });
    if (!found) throw new NotFoundException("User not found.");
    if (platformRoles.has(found.role)) throw new BadRequestException("A back-office account is managed from Team & Access, not from here.");
    await this.assertSchoolInReach(session, found.schoolId);
  }

  async resetPassword(session: SessionPayload, userId: string) {
    assertSuperAdmin(session);
    await this.assertSchoolAccount(session, userId);
    const tempPassword = `FutureRealm${Math.floor(100000 + Math.random() * 900000)}!`;
    const user = await prisma.user.update({
      where: { id: userId },
      data: { passwordHash: hashPassword(tempPassword), passwordResetRequired: true }
    });
    await this.audit(session, "RESET_PASSWORD", "User", user.id, { email: user.email }, user.schoolId);
    return this.response({ id: user.id, temporaryPassword: tempPassword }, "Password reset generated");
  }

  async suspendUser(session: SessionPayload, userId: string) {
    assertSuperAdmin(session);
    await this.assertSchoolAccount(session, userId);
    const user = await prisma.user.update({ where: { id: userId }, data: { isActive: false, suspendedAt: new Date() } });
    await this.audit(session, "SUSPEND", "User", user.id, { email: user.email }, user.schoolId);
    return this.response({ id: user.id }, "User suspended");
  }

  async reinstateUser(session: SessionPayload, userId: string) {
    assertSuperAdmin(session);
    await this.assertSchoolAccount(session, userId);
    const user = await prisma.user.update({ where: { id: userId }, data: { isActive: true, suspendedAt: null } });
    await this.audit(session, "ACTIVATE", "User", user.id, { email: user.email }, user.schoolId);
    return this.response({ id: user.id }, "User reinstated");
  }

  async softDeleteUser(session: SessionPayload, userId: string, payload?: unknown) {
    assertSuperAdmin(session);
    const reason = typeof (payload as { reason?: unknown } | null)?.reason === "string" ? String((payload as { reason: string }).reason).trim() : "";
    if (reason.length < 5) throw new BadRequestException("Say why this account is being removed before it is.");
    const existing = await prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
    if (!existing) throw new NotFoundException("That account was not found or is already removed.");
    if (platformRoles.has(existing.role)) throw new BadRequestException("A back-office account is removed from Team & Access, not from here.");
    await this.assertSchoolInReach(session, existing.schoolId);
    // A school is never left with nobody who can run it.
    if (existing.role === "SCHOOL_OWNER" || existing.role === "PROPRIETOR") {
      const others = await prisma.user.count({ where: { schoolId: existing.schoolId, id: { not: existing.id }, role: { in: ["SCHOOL_OWNER", "PROPRIETOR"] }, isActive: true, deletedAt: null } });
      if (!others) throw new BadRequestException("This is the school's only owner. Add another owner first, or close the school instead.");
    }
    const user = await prisma.user.update({ where: { id: userId }, data: { isActive: false, deletedAt: new Date() } });
    await this.audit(session, "DELETE", "User", user.id, { email: user.email, role: user.role, reason: reason.slice(0, 500), softDelete: true }, user.schoolId);
    // The school's own owners are told, with the reason, so removal is never unseen.
    const owners = await prisma.user.findMany({ where: { schoolId: user.schoolId, id: { not: user.id }, isActive: true, deletedAt: null, role: { in: ["SCHOOL_OWNER", "PROPRIETOR"] } }, select: { id: true } });
    if (owners.length) {
      await prisma.notificationLog.createMany({
        data: owners.map((owner) => ({
          schoolId: user.schoolId, userId: owner.id, channel: "IN_APP" as const, status: "SENT" as const, sentAt: new Date(),
          title: "Future Realm removed an account at your school",
          body: `${user.firstName} ${user.lastName} (${user.role.replaceAll("_", " ").toLowerCase()}) was removed from your school: ${reason.replace(/[.\s]+$/, "")}.`,
          metadata: { link: "/audit-security/audit-log" }
        }))
      });
    }
    return this.response({ id: user.id }, "User soft-deleted");
  }

  async initiateAccountRecovery(session: SessionPayload, userId: string, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = accountRecoverySchema.parse(payload);
    const user = await prisma.user.findFirst({ where: { id: userId, deletedAt: null } });
    if (!user) throw new NotFoundException("User not found.");
    if (platformRoles.has(user.role)) throw new BadRequestException("A back-office account is managed from Team & Access, not from here.");
    await this.assertSchoolInReach(session, user.schoolId);

    const tempPassword = `FutureRealm${Math.floor(100000 + Math.random() * 900000)}!`;
    const record = await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          passwordHash: hashPassword(tempPassword),
          passwordResetRequired: true,
          ...(parsed.newEmail ? { email: parsed.newEmail.toLowerCase() } : {})
        }
      });
      return tx.accountRecoveryRecord.create({
        data: {
          userId,
          verifiedById: session.userId,
          verificationMethod: parsed.verificationMethod,
          newEmail: parsed.newEmail,
          completedAt: new Date()
        }
      });
    });

    await sendNotification({
      channel: "EMAIL",
      recipient: parsed.newEmail ?? user.email,
      title: "Account access restored",
      body: "Your account was recovered by FutureRealm support after identity verification. A temporary password has been set — you will be asked to change it on next login."
    });
    await this.audit(session, "RESET_PASSWORD", "User", userId, { verificationMethod: parsed.verificationMethod, recoveryRecordId: record.id }, user.schoolId);
    return this.response({ id: record.id, temporaryPassword: tempPassword }, "Account recovery completed");
  }

  async listAccountRecoveries(session: SessionPayload) {
    assertSuperAdmin(session);
    const records = await prisma.accountRecoveryRecord.findMany({
      include: { user: true, verifiedBy: true },
      orderBy: { createdAt: "desc" },
      take: 100
    });
    return this.response(records.map((r) => ({
      id: r.id,
      userId: r.userId,
      userName: `${r.user.firstName} ${r.user.lastName}`,
      userEmail: r.user.email,
      verificationMethod: r.verificationMethod,
      newEmail: r.newEmail,
      verifiedBy: r.verifiedBy ? `${r.verifiedBy.firstName} ${r.verifiedBy.lastName}` : "System",
      completedAt: r.completedAt?.toISOString(),
      createdAt: r.createdAt.toISOString()
    })));
  }

  async recalculateSuspiciousActivity(session: SessionPayload) {
    assertSuperAdmin(session);
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const thirtyMinutesAgo = new Date(Date.now() - 30 * 60 * 1000);
    const businessStartHour = 6;
    const businessEndHour = 22;

    const [failedLoginGroupsRaw, activeSessions, recentSensitiveActions] = await Promise.all([
      prisma.loginAttempt.groupBy({ by: ["email"], where: { success: false, createdAt: { gte: oneHourAgo } }, _count: { email: true } }),
      prisma.platformSession.findMany({ where: { revokedAt: null, expiresAt: { gt: new Date() }, lastActivityAt: { gte: thirtyMinutesAgo } }, select: { userId: true, ipAddress: true } }),
      prisma.auditLog.findMany({ where: { action: { in: ["SUSPEND", "ACTIVATE", "RESET_PASSWORD"] }, createdAt: { gte: oneHourAgo }, actorId: { not: null } }, select: { actorId: true, createdAt: true } })
    ]);
    const failedLoginGroups = failedLoginGroupsRaw.filter((group) => group._count.email > 10);

    const flagsCreated: Array<{ userId: string; flagType: string; detail: string }> = [];

    for (const group of failedLoginGroups) {
      const user = await prisma.user.findUnique({ where: { email: group.email } });
      if (user) flagsCreated.push({ userId: user.id, flagType: "EXCESSIVE_FAILED_LOGINS", detail: `${group._count.email} failed login attempts in the last hour` });
    }

    const sessionsByUser = new Map<string, Set<string>>();
    for (const s of activeSessions) {
      if (!s.ipAddress) continue;
      const set = sessionsByUser.get(s.userId) ?? new Set<string>();
      set.add(s.ipAddress);
      sessionsByUser.set(s.userId, set);
    }
    for (const [userId, ips] of sessionsByUser.entries()) {
      if (ips.size >= 2) flagsCreated.push({ userId, flagType: "SIMULTANEOUS_SESSIONS", detail: `Active sessions from ${ips.size} distinct locations at once` });
    }

    for (const log of recentSensitiveActions) {
      if (!log.actorId) continue;
      const hour = log.createdAt.getHours();
      if (hour < businessStartHour || hour >= businessEndHour) {
        flagsCreated.push({ userId: log.actorId, flagType: "OUTSIDE_HOURS_PERMISSION_CHANGE", detail: `Sensitive account action taken at ${log.createdAt.toLocaleTimeString()}` });
      }
    }

    let created = 0;
    for (const flag of flagsCreated) {
      const existing = await prisma.suspiciousActivityFlag.findFirst({ where: { userId: flag.userId, flagType: flag.flagType, resolvedAt: null } });
      if (existing) continue;
      await prisma.suspiciousActivityFlag.create({ data: flag });
      created += 1;
    }

    await this.audit(session, "UPDATE", "SuspiciousActivityFlag", "bulk", { newFlags: created }, null);
    return this.response({ newFlags: created }, "Suspicious activity scan complete");
  }

  async listSuspiciousActivity(session: SessionPayload) {
    assertSuperAdmin(session);
    const flags = await prisma.suspiciousActivityFlag.findMany({
      where: { resolvedAt: null },
      include: { user: { select: { firstName: true, lastName: true, email: true, schoolId: true } } },
      orderBy: { detectedAt: "desc" }
    });
    return this.response(flags.map((flag) => ({
      id: flag.id,
      userId: flag.userId,
      userName: `${flag.user.firstName} ${flag.user.lastName}`,
      userEmail: flag.user.email,
      flagType: flag.flagType,
      detail: flag.detail,
      detectedAt: flag.detectedAt.toISOString()
    })));
  }

  async resolveSuspiciousActivity(session: SessionPayload, flagId: string, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = resolveSuspiciousActivitySchema.parse(payload);
    const flag = await prisma.suspiciousActivityFlag.findUnique({ where: { id: flagId } });
    if (!flag) throw new NotFoundException("Flag not found.");

    if (parsed.action === "FORCE_RESET") {
      await this.resetPassword(session, flag.userId);
    } else if (parsed.action === "SUSPEND") {
      await this.suspendUser(session, flag.userId);
    }

    const updated = await prisma.suspiciousActivityFlag.update({ where: { id: flagId }, data: { adminAction: parsed.action, resolvedAt: new Date() } });
    await this.audit(session, "UPDATE", "SuspiciousActivityFlag", flagId, { action: parsed.action }, null);
    return this.response({ id: updated.id }, "Flag resolved");
  }

  async recalculateDuplicateAccounts(session: SessionPayload) {
    assertSuperAdmin(session);
    const users = await prisma.user.findMany({ where: { deletedAt: null, phone: { not: null } }, select: { id: true, phone: true, firstName: true, lastName: true, schoolId: true } });
    const byPhone = new Map<string, typeof users>();
    for (const user of users) {
      if (!user.phone) continue;
      const list = byPhone.get(user.phone) ?? [];
      list.push(user);
      byPhone.set(user.phone, list);
    }

    let created = 0;
    for (const [, group] of byPhone.entries()) {
      if (group.length < 2) continue;
      for (let i = 0; i < group.length; i += 1) {
        for (let j = i + 1; j < group.length; j += 1) {
          const [a, b] = [group[i].id, group[j].id].sort();
          const existing = await prisma.duplicateFlag.findFirst({ where: { OR: [{ userIdA: a, userIdB: b }, { userIdA: b, userIdB: a }] } });
          if (existing) continue;
          await prisma.duplicateFlag.create({ data: { userIdA: a, userIdB: b, matchCriteria: "Same phone number" } });
          created += 1;
        }
      }
    }

    await this.audit(session, "UPDATE", "DuplicateFlag", "bulk", { newFlags: created }, null);
    return this.response({ newFlags: created }, "Duplicate account scan complete");
  }

  async listDuplicateAccounts(session: SessionPayload) {
    assertSuperAdmin(session);
    const flags = await prisma.duplicateFlag.findMany({
      where: { status: "PENDING" },
      include: {
        userA: { select: { firstName: true, lastName: true, email: true, phone: true } },
        userB: { select: { firstName: true, lastName: true, email: true, phone: true } }
      },
      orderBy: { createdAt: "desc" }
    });
    return this.response(flags.map((flag) => ({
      id: flag.id,
      matchCriteria: flag.matchCriteria,
      status: flag.status,
      userA: { id: flag.userIdA, name: `${flag.userA.firstName} ${flag.userA.lastName}`, email: flag.userA.email, phone: flag.userA.phone },
      userB: { id: flag.userIdB, name: `${flag.userB.firstName} ${flag.userB.lastName}`, email: flag.userB.email, phone: flag.userB.phone },
      createdAt: flag.createdAt.toISOString()
    })));
  }

  async resolveDuplicateAccount(session: SessionPayload, flagId: string, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = resolveDuplicateFlagSchema.parse(payload);
    const flag = await prisma.duplicateFlag.findUnique({ where: { id: flagId } });
    if (!flag) throw new NotFoundException("Flag not found.");

    if (parsed.action === "MERGE") {
      const keepUserId = parsed.keepUserId ?? flag.userIdA;
      const removeUserId = keepUserId === flag.userIdA ? flag.userIdB : flag.userIdA;
      await prisma.user.update({ where: { id: removeUserId }, data: { isActive: false, deletedAt: new Date() } });
    }

    const updated = await prisma.duplicateFlag.update({ where: { id: flagId }, data: { status: parsed.action === "MERGE" ? "MERGED" : parsed.action, resolvedAt: new Date() } });
    await this.audit(session, "UPDATE", "DuplicateFlag", flagId, { action: parsed.action, keepUserId: parsed.keepUserId }, null);
    return this.response({ id: updated.id }, "Duplicate flag resolved");
  }

  async listBilling(session: SessionPayload, query: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>([...billingRoles, ...salesRoles]), "Billing views are restricted to commercial and finance platform roles.");
    const parsed = pageSchema.parse(query);
    const where: Prisma.SchoolWhereInput = {
      deletedAt: null,
      ...(parsed.search ? { name: { contains: parsed.search, mode: "insensitive" } } : {})
    };
    const [schools, total, priceMap] = await Promise.all([
      prisma.school.findMany({ where, orderBy: { createdAt: "desc" }, skip: (parsed.page - 1) * parsed.limit, take: parsed.limit }),
      prisma.school.count({ where }),
      getSchoolValues()
    ]);
    const studentTotals = new Map((await prisma.student.groupBy({ by: ["schoolId"], where: { schoolId: { in: schools.map((x) => x.id) }, ...REAL_STUDENTS }, _count: { _all: true } })).map((row) => [row.schoolId, row._count._all]));
    return this.response(
      schools.map((school) => ({
        schoolId: school.id,
        schoolName: school.name,
        students: studentTotals.get(school.id) ?? 0,
        plan: school.plan,
        status: school.billingStatus,
        tenantStatus: school.status,
        lastPaymentAt: school.lastPaymentAt?.toISOString(),
        nextDueAt: school.nextBillingAt?.toISOString(),
        trialEndsAt: school.trialEndsAt?.toISOString(),
        monthlyAmount: priceMap.of(school),
        tier: priceMap.tier(school)
      })),
      "Billing loaded",
      pagination(parsed.page, parsed.limit, total)
    );
  }

  async updateBilling(session: SessionPayload, schoolId: string, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>([...billingRoles, ...salesRoles]), "Plan changes are restricted to commercial and finance platform roles.");
    await this.assertSchoolInReach(session, schoolId);
    const parsed = billingUpdateSchema.parse(payload);
    const before = await prisma.school.findUnique({ where: { id: schoolId }, select: { plan: true } });
    const school = await prisma.school.update({ where: { id: schoolId }, data: { plan: parsed.plan, billingStatus: "ACTIVE", status: "ACTIVE" } });
    // The school bills on its own tier; without this it kept paying for, and being shown, the plan it was moved off.
    await alignTierToPlan(school.id, school.plan);
    await this.audit(session, "BILLING_UPDATE", "School", school.id, { plan: parsed.plan, fromPlan: before?.plan ?? null }, school.id);
    return this.response({ schoolId: school.id, plan: school.plan }, "Subscription plan updated");
  }

  async extendTrial(session: SessionPayload, schoolId: string, payload: unknown) {
    assertAnyPlatformRole(session, salesRoles, "Trial extensions are restricted to owner, platform admin, and sales roles.");
    await this.assertSchoolInReach(session, schoolId);
    const parsed = trialSchema.parse(payload);
    const school = await prisma.school.findUnique({ where: { id: schoolId } });
    if (!school) throw new NotFoundException("School not found.");
    // This moves the school onto TRIAL, so on a school that is paying it would quietly undo the
    // sale. Extending something that is not running is not an extension.
    if (!canExtendTrial(school)) {
      throw new BadRequestException(`${school.name} is not on a trial, so there is nothing to extend.`);
    }
    const baseDate = school.trialEndsAt && school.trialEndsAt > new Date() ? school.trialEndsAt : new Date();
    const nextTrialEnd = new Date(baseDate);
    nextTrialEnd.setDate(nextTrialEnd.getDate() + parsed.days);
    const updated = await prisma.school.update({ where: { id: schoolId }, data: { trialEndsAt: nextTrialEnd, nextBillingAt: nextTrialEnd, billingStatus: "TRIAL", status: "TRIAL" } });
    await this.audit(session, "BILLING_UPDATE", "School", updated.id, { trialExtendedDays: parsed.days, reason: parsed.reason, trialEndsAt: nextTrialEnd.toISOString() }, updated.id);
    return this.response({ schoolId: updated.id, trialEndsAt: nextTrialEnd.toISOString() }, "Trial extended");
  }

  async suspendBilling(session: SessionPayload, schoolId: string) {
    assertAnyPlatformRole(session, billingRoles, "Billing suspension is restricted to platform finance roles.");
    await this.assertSchoolInReach(session, schoolId);
    const school = await prisma.school.update({ where: { id: schoolId }, data: { billingStatus: "OVERDUE", status: "SUSPENDED", activeUntil: null } });
    await this.audit(session, "BILLING_UPDATE", "School", school.id, { billingStatus: "OVERDUE" }, school.id);
    return this.response({ schoolId: school.id }, "Billing suspended");
  }

  async listInvoices(session: SessionPayload, query: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>([...billingRoles, ...salesRoles]), "Invoice views are restricted to commercial and finance platform roles.");
    const parsed = pageSchema.parse(query);
    const reach = await scopedSchoolIds(session);
    const where: Prisma.PlatformInvoiceWhereInput = {
      ...(parsed.schoolId ? { schoolId: parsed.schoolId } : {}),
      ...(reach ? { AND: [{ schoolId: { in: reach } }] } : {}),
      ...(() => {
        const wanted = parsed.status?.toUpperCase();
        if (!wanted) return {};
        const now = new Date();
        if (wanted === "OVERDUE") return { OR: [{ status: "OVERDUE" }, { status: { in: [...UNPAID_BEFORE_DUE] }, dueAt: { lt: now } }] };
        if ((UNPAID_BEFORE_DUE as readonly string[]).includes(wanted)) return { status: wanted, dueAt: { gte: now } };
        return { status: wanted };
      })()
    };
    const [invoices, total] = await Promise.all([
      prisma.platformInvoice.findMany({
        where,
        include: { school: { select: { name: true, trialEndsAt: true, billingStatus: true } }, transactions: true },
        orderBy: { issuedAt: "desc" },
        skip: (parsed.page - 1) * parsed.limit,
        take: parsed.limit
      }),
      prisma.platformInvoice.count({ where })
    ]);
    return this.response(
      invoices.map((invoice) => ({
        id: invoice.id,
        invoiceNo: invoice.invoiceNo,
        schoolId: invoice.schoolId,
        schoolName: invoice.school.name,
        // The number the invoice was raised for, not today's roll; absent on credit top-ups and hand-made invoices, which bill no children.
        students: billedStudents(invoice.metadata),
        amount: Number(invoice.amount),
        taxAmount: Number(invoice.taxAmount),
        totalAmount: Number(invoice.amount) + Number(invoice.taxAmount),
        amountPaid: invoice.transactions.filter((t) => t.status === "SUCCESS").reduce((sum, t) => sum + Number(t.amount), 0),
        status: invoiceStatusNow(invoice.status, invoice.dueAt, new Date(), invoice.school.billingStatus === "TRIAL" ? invoice.school.trialEndsAt : null),
        issuedAt: invoice.issuedAt.toISOString(),
        dueAt: invoice.dueAt.toISOString(),
        paidAt: invoice.paidAt?.toISOString(),
        ...(() => {
          const meta = (invoice.metadata ?? {}) as { description?: string; units?: number; rate?: number; tier?: string; trialEndsAt?: string };
          return { description: meta.description, units: meta.units, rate: meta.rate, tier: meta.tier, trialEndsAt: meta.trialEndsAt };
        })()
      })),
      "Invoices loaded",
      pagination(parsed.page, parsed.limit, total)
    );
  }

  async createInvoice(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, billingRoles, "Invoice creation is restricted to platform finance roles.");
    const parsed = createInvoiceSchema.parse(payload);
    const school = await prisma.school.findFirst({ where: { id: parsed.schoolId, deletedAt: null } });
    if (!school) throw new NotFoundException("School not found.");
    if (school.isPersonalWorkspace) throw new BadRequestException("A teacher's own free workspace is never invoiced.");
    if (!(parsed.amount > 0)) throw new BadRequestException("An invoice needs an amount above zero.");
    const invoiceNo = await nextInvoiceNo();
    const terms = await platformPolicy.invoiceTerms(parsed.amount);
    const rounding = (await platformPolicy.get()).invoice.rounding;
    // Nothing falls due while the school still has free trial left, however the invoice was raised: a date
    // typed by hand used to go straight on, which is how a school on trial until 19 Dec was given 5 Dec (BA-006).
    const asked = parsed.dueAt ?? terms.dueAt;
    const trialLeft = school.trialEndsAt && school.trialEndsAt.getTime() > Date.now() ? school.trialEndsAt : null;
    const dueAt = trialLeft && trialLeft > asked ? trialLeft : asked;
    const invoice = await prisma.platformInvoice.create({
      data: {
        schoolId: parsed.schoolId,
        invoiceNo,
        amount: terms.amount,
        taxAmount: roundAmount(parsed.taxAmount ?? 0, rounding),
        status: "DRAFT",
        dueAt,
        metadata: { kind: "ONE_OFF", description: parsed.note ? `One-off invoice — ${parsed.note}` : "One-off invoice entered by hand", ...(parsed.note ? { note: parsed.note } : {}) }
      }
    });
    await this.audit(session, "CREATE", "PlatformInvoice", invoice.id, { schoolId: parsed.schoolId, amount: parsed.amount, dueAt: dueAt.toISOString(), ...(dueAt !== asked ? { dueMovedToTrialEnd: true } : {}) }, parsed.schoolId);
    return this.response(
      { id: invoice.id, invoiceNo: invoice.invoiceNo },
      dueAt === asked ? "Invoice drafted" : `Invoice drafted, due ${dueAt.toISOString().slice(0, 10)} — the school's free trial runs until then.`
    );
  }

  /**
   * The mockup's "Create invoice run": draft a PlatformInvoice for many schools at once,
   * each priced from that school's own current plan (the same flat per-school rate every
   * other revenue figure on this page already uses — see getPlanPriceMap). Every exclusion
   * here is a real, queryable school field (status, verifiedAt) — there's no "NGO awaiting
   * verification" concept in this schema, so that mockup checkbox has no real equivalent
   * and isn't offered. Every invoice is created as DRAFT, same as the single-school flow —
   * nothing is sent to a school until someone reviews and sends it separately.
   */
  async createInvoiceRun(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, billingRoles, "Invoice creation is restricted to platform finance roles.");
    const parsed = invoiceRunSchema.parse(payload);
    const excludeTrial = parsed.excludeTrial === "true";
    const excludeGracePeriod = parsed.excludeGracePeriod === "true";
    const excludeUnverified = parsed.excludeUnverified === "true";

    const statusNotIn: TenantStatus[] = ["SUSPENDED", "ARCHIVED"];
    if (excludeTrial) statusNotIn.push("TRIAL");
    if (excludeGracePeriod) statusNotIn.push("GRACE_PERIOD");

    const schools = await prisma.school.findMany({
      where: {
        deletedAt: null,
        // A teacher's free personal workspace is never invoiced (BA-058).
        isPersonalWorkspace: false,
        status: { notIn: statusNotIn },
        ...(parsed.schoolIds.length ? { id: { in: parsed.schoolIds } } : {}),
        ...(excludeUnverified ? { verifiedAt: { not: null } } : {})
      },
      include: { schoolSubscription: true }
    });
    if (schools.length === 0) throw new BadRequestException("No schools matched this run's scope and exclusions.");

    // One price model: enrolled children × the school's rate per child for a term, plus VAT — the same sum the school's own billing shows.
    const results: Array<{ schoolId: string; schoolName: string; invoiceNo?: string; skipped?: string }> = [];
    const baseDue = parsed.dueAt ?? (await platformPolicy.invoiceTerms(0)).dueAt;

    for (const school of schools) {
      const students = await prisma.student.count({ where: { schoolId: school.id, status: "ACTIVE", ...REAL_STUDENTS } });
      if (!students) {
        results.push({ schoolId: school.id, schoolName: school.name, skipped: "No enrolled children to bill for yet" });
        continue;
      }
      const rate = rateOf(school as never);
      const gross = Math.round(students * rate * 100) / 100;
      const amount = (await platformPolicy.invoiceTerms(gross)).amount;
      const tax = Math.round(amount * (await taxRate(school.country)) * 100) / 100;
      const trialEnd = school.trialEndsAt && school.trialEndsAt.getTime() > Date.now() ? school.trialEndsAt : null;
      // Nothing falls due before the free trial ends.
      const dueAt = trialEnd && trialEnd > baseDue ? trialEnd : baseDue;
      const tier = TIERS[tierOf(school as never)].name;
      const invoice = await prisma.platformInvoice.create({
        data: {
          schoolId: school.id,
          invoiceNo: await nextInvoiceNo(),
          amount,
          taxAmount: tax,
          currency: school.currency,
          status: "DRAFT",
          dueAt,
          metadata: { kind: "TERMLY", batchRun: true, units: students, rate, tier, description: `${tier} · ${students.toLocaleString("en-NG")} students × ₦${rate.toLocaleString("en-NG")} per student for the term`, ...(trialEnd ? { trialEndsAt: trialEnd.toISOString() } : {}), ...(parsed.note ? { note: parsed.note } : {}) } as Prisma.InputJsonValue
        }
      });
      results.push({ schoolId: school.id, schoolName: school.name, invoiceNo: invoice.invoiceNo });
    }

    const created = results.filter((row) => row.invoiceNo).length;
    await this.audit(session, "CREATE", "PlatformInvoice", "batch-run", {
      schoolsTargeted: schools.length,
      invoicesCreated: created,
      dueAt: parsed.dueAt?.toISOString() ?? "policy terms",
      excludeTrial,
      excludeGracePeriod,
      excludeUnverified
    });
    return this.response(
      { schoolsTargeted: schools.length, invoicesCreated: created, results },
      `Drafted ${created} invoice${created === 1 ? "" : "s"} across ${schools.length} school${schools.length === 1 ? "" : "s"}.`
    );
  }

  async sendInvoice(session: SessionPayload, invoiceId: string) {
    assertAnyPlatformRole(session, billingRoles, "Sending invoices is restricted to platform finance roles.");
    const invoice = await prisma.platformInvoice.findUnique({ where: { id: invoiceId }, include: { school: true } });
    if (!invoice) throw new NotFoundException("Invoice not found.");
    if (invoice.status !== "DRAFT") throw new BadRequestException("Only draft invoices can be sent.");
    const meta = (invoice.metadata ?? {}) as { kind?: string; units?: number };
    if (Number(invoice.amount) <= 0 || (meta.kind === "TERMLY" && !meta.units)) throw new BadRequestException("This invoice has no children to bill for, so it cannot be sent. Cancel it and draft a new one once the school has enrolled children.");
    const updated = await prisma.platformInvoice.update({ where: { id: invoiceId }, data: { status: "SENT" } });
    const total = `${Number(invoice.amount) + Number(invoice.taxAmount)} ${invoice.currency}`;
    await tellSchoolOwners(invoice.school, `Invoice ${invoice.invoiceNo} from FutureRealm SMS`, `An invoice for ${total} is due ${invoice.dueAt.toDateString()}.`, { key: "billing.invoice_issued", vars: { school: invoice.school.name, invoiceNo: invoice.invoiceNo, amount: total, dueDate: invoice.dueAt.toDateString() } }).catch(() => undefined);
    await this.audit(session, "UPDATE", "PlatformInvoice", invoice.id, { status: "SENT" }, invoice.schoolId);
    return this.response({ id: updated.id, status: updated.status }, "Invoice sent to school");
  }

  /** Corrects a draft before it is issued. An issued invoice is never edited: it is cancelled with a reason and a new one drafted. */
  async editDraftInvoice(session: SessionPayload, invoiceId: string, payload: unknown) {
    assertAnyPlatformRole(session, billingRoles, "Editing invoices is restricted to platform finance roles.");
    const parsed = editDraftSchema.parse(payload);
    const invoice = await prisma.platformInvoice.findUnique({ where: { id: invoiceId }, include: { school: true } });
    if (!invoice) throw new NotFoundException("Invoice not found.");
    if (invoice.status !== "DRAFT") throw new BadRequestException("Only a draft can be edited. Cancel an issued invoice and draft a new one.");
    const meta = (invoice.metadata ?? {}) as { kind?: string; units?: number; rate?: number; tier?: string; description?: string; note?: string };
    const rounding = (await platformPolicy.get()).invoice.rounding;
    const termly = meta.kind === "TERMLY";
    const units = termly ? parsed.units ?? meta.units : undefined;
    const rate = termly ? parsed.rate ?? meta.rate : undefined;
    const gross = termly ? (units && rate ? Math.round(units * rate * 100) / 100 : Number(invoice.amount)) : parsed.amount ?? Number(invoice.amount);
    const amount = roundAmount(gross, rounding);
    // VAT follows the amount; an untouched amount keeps the VAT it was drafted with.
    const tax = amount === Number(invoice.amount) ? Number(invoice.taxAmount) : Number(invoice.taxAmount) === 0 && !termly ? 0 : roundAmount(amount * (await taxRate(invoice.school.country)), rounding);
    const trialEnd = invoice.school.trialEndsAt && invoice.school.trialEndsAt.getTime() > Date.now() ? invoice.school.trialEndsAt : null;
    const dueAt = parsed.dueAt ?? invoice.dueAt;
    if (trialEnd && dueAt < trialEnd) throw new BadRequestException(`Nothing falls due before the free trial ends on ${trialEnd.toDateString()}.`);
    const next = {
      ...meta,
      ...(termly && units && rate ? { units, rate, description: `${meta.tier ?? "Plan"} · ${units.toLocaleString("en-NG")} students × ₦${rate.toLocaleString("en-NG")} per student for the term` } : {}),
      ...(parsed.note ? { note: parsed.note, ...(termly ? {} : { description: `One-off invoice — ${parsed.note}` }) } : {})
    };
    const updated = await prisma.platformInvoice.update({ where: { id: invoiceId }, data: { amount, taxAmount: tax, dueAt, metadata: next as Prisma.InputJsonValue } });
    await this.audit(session, "UPDATE", "PlatformInvoice", invoice.id, { reason: parsed.reason, amountBefore: Number(invoice.amount), amountAfter: amount, dueAt: dueAt.toISOString() }, invoice.schoolId);
    return this.response({ id: updated.id, amount: Number(updated.amount), taxAmount: Number(updated.taxAmount) }, "Draft updated");
  }

  async recordInvoicePayment(session: SessionPayload, invoiceId: string, payload: unknown) {
    assertAnyPlatformRole(session, billingRoles, "Recording payments is restricted to platform finance roles.");
    const parsed = recordPaymentSchema.parse(payload);
    const invoice = await prisma.platformInvoice.findUnique({ where: { id: invoiceId }, include: { school: true, transactions: true } });
    if (!invoice) throw new NotFoundException("Invoice not found.");
    if (invoice.status === "CANCELLED") throw new BadRequestException("Cannot record a payment against a cancelled invoice.");
    if (parsed.paidOn.getTime() > Date.now() + 24 * 60 * 60 * 1000) throw new BadRequestException("The date received cannot be in the future.");
    const owed = Math.round((Number(invoice.amount) + Number(invoice.taxAmount) - invoice.transactions.filter((t) => t.status === "SUCCESS").reduce((sum, t) => sum + Number(t.amount), 0)) * 100) / 100;
    if (parsed.amount > owed + 0.005) throw new BadRequestException(`This invoice has ${owed.toLocaleString("en-NG", { minimumFractionDigits: 2 })} left to pay. Record no more than that.`);

    await prisma.platformBillingTransaction.create({
      data: {
        schoolId: invoice.schoolId,
        invoiceId: invoice.id,
        amount: parsed.amount,
        method: parsed.method,
        status: "SUCCESS",
        reference: parsed.reference,
        processedAt: parsed.paidOn,
        recordedById: session.userId
      }
    });

    const totalDue = Number(invoice.amount) + Number(invoice.taxAmount);
    const totalPaid = invoice.transactions.filter((t) => t.status === "SUCCESS").reduce((sum, t) => sum + Number(t.amount), 0) + parsed.amount;
    const fullyPaid = totalPaid >= totalDue;

    const updated = await prisma.platformInvoice.update({
      where: { id: invoiceId },
      data: { status: fullyPaid ? "PAID" : "PARTIALLY_PAID", paidAt: fullyPaid ? parsed.paidOn : null }
    });

    if (fullyPaid) {
      await prisma.school.update({
        where: { id: invoice.schoolId },
        data: { billingStatus: "ACTIVE", status: invoice.school.status === "SUSPENDED" || invoice.school.status === "GRACE_PERIOD" ? "ACTIVE" : invoice.school.status, lastPaymentAt: parsed.paidOn }
      });
      await sendNotification({
        channel: "EMAIL",
        recipient: invoice.school.ownerEmail ?? "",
        title: "Payment confirmed",
        body: `We have received your payment of ${parsed.amount} ${invoice.currency} for invoice ${invoice.invoiceNo}. Thank you.`
      });
    }

    if (parsed.receiptEmail && parsed.receiptEmail !== invoice.school.ownerEmail) {
      await sendNotification({
        channel: "EMAIL",
        recipient: parsed.receiptEmail,
        title: "Payment received",
        body: `We have received ${parsed.amount} ${invoice.currency} for invoice ${invoice.invoiceNo}${parsed.payerName ? ` from ${parsed.payerName}` : ""}. Thank you.`
      });
    }

    await this.audit(session, "PAYMENT", "PlatformInvoice", invoice.id, { amount: parsed.amount, method: parsed.method, reference: parsed.reference, fullyPaid, payerName: parsed.payerName ?? null, payerRole: parsed.payerRole ?? null, onBehalfOf: parsed.onBehalfOf ?? null }, invoice.schoolId);
    return this.response({ id: updated.id, status: updated.status }, "Payment recorded");
  }

  async cancelInvoice(session: SessionPayload, invoiceId: string, payload: unknown) {
    assertAnyPlatformRole(session, billingRoles, "Cancelling invoices is restricted to platform finance roles.");
    const parsed = cancelInvoiceSchema.parse(payload);
    const invoice = await prisma.platformInvoice.findUnique({ where: { id: invoiceId } });
    if (!invoice) throw new NotFoundException("Invoice not found.");
    if (invoice.status === "PAID" || invoice.status === "CANCELLED") throw new BadRequestException(`A ${invoice.status.toLowerCase()} invoice cannot be cancelled.`);
    const updated = await prisma.platformInvoice.update({ where: { id: invoiceId }, data: { status: "CANCELLED", metadata: { ...(invoice.metadata as object ?? {}), cancelReason: parsed.reason } } });
    await this.audit(session, "UPDATE", "PlatformInvoice", invoice.id, { status: "CANCELLED", reason: parsed.reason }, invoice.schoolId);
    return this.response({ id: updated.id, status: updated.status }, "Invoice cancelled");
  }

  async listReconciliationQueue(session: SessionPayload) {
    assertAnyPlatformRole(session, billingRoles, "Reconciliation is restricted to platform finance roles.");
    const transactions = await prisma.platformBillingTransaction.findMany({
      where: { status: { in: ["SUCCESS", "PAID", "COMPLETED"] }, reconciledAt: null },
      include: { school: { select: { name: true } }, invoice: { select: { invoiceNo: true } }, recordedBy: { select: { firstName: true, lastName: true } } },
      orderBy: { processedAt: "asc" }
    });
    return this.response(
      transactions.map((t) => ({
        id: t.id,
        schoolName: t.school.name,
        invoiceNo: t.invoice?.invoiceNo ?? null,
        amount: Number(t.amount),
        recordedBy: t.recordedBy ? `${t.recordedBy.firstName} ${t.recordedBy.lastName}` : "Unknown",
        recordedById: t.recordedById,
        reference: t.reference,
        processedAt: t.processedAt.toISOString(),
        ageDays: Math.floor((Date.now() - t.processedAt.getTime()) / (24 * 60 * 60 * 1000))
      }))
    );
  }

  async reconcileTransaction(session: SessionPayload, transactionId: string) {
    assertAnyPlatformRole(session, billingRoles, "Reconciliation is restricted to platform finance roles.");
    const transaction = await prisma.platformBillingTransaction.findUnique({ where: { id: transactionId } });
    if (!transaction) throw new NotFoundException("Transaction not found.");
    if (transaction.reconciledAt) throw new BadRequestException("This payment has already been reconciled.");
    if (transaction.recordedById && transaction.recordedById === session.userId) {
      throw new BadRequestException("Reconciliation must be performed by someone other than whoever recorded the payment.");
    }
    const updated = await prisma.platformBillingTransaction.update({
      where: { id: transactionId },
      data: { reconciledAt: new Date(), reconciledById: session.userId }
    });
    await this.audit(session, "UPDATE", "PlatformBillingTransaction", transaction.id, { reconciled: true, reference: transaction.reference }, transaction.schoolId);
    // Reconciliation is the event that earns a partner commission — if the invoice is now fully settled and the school is attributed.
    const commission = await partnerEngine.accrueForTransaction(updated.id).catch(() => null);
    return this.response({ id: updated.id, reconciledAt: updated.reconciledAt, commission }, commission?.accrued ? "Payment reconciled to bank — partner commission accrued" : "Payment reconciled to bank");
  }

  async recalculateChurnRisk(session: SessionPayload) {
    assertAnyPlatformRole(session, new Set<UserRole>([...billingRoles, "PLATFORM_OWNER", "PLATFORM_ADMIN", "DEVELOPER", "SUPER_ADMIN"]), "Churn scoring is restricted to finance and technical platform roles.");
    const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    const fourteenDaysAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
    const sevenDaysFromNow = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const termStart = new Date();
    termStart.setDate(termStart.getDate() - 60);

    const schools = await prisma.school.findMany({ where: { deletedAt: null, status: { in: ["ACTIVE", "TRIAL", "GRACE_PERIOD"] } } });
    const results: Array<{ schoolId: string; score: number; signals: string[] }> = [];

    for (const school of schools) {
      const [lastLogin, lastScoreEntry, lastPayment, openCriticalTicket, parentNotificationCount] = await Promise.all([
        prisma.user.findFirst({ where: { schoolId: school.id, deletedAt: null, lastLoginAt: { not: null } }, orderBy: { lastLoginAt: "desc" }, select: { lastLoginAt: true } }),
        prisma.scoreEntry.findFirst({ where: { schoolId: school.id }, orderBy: { recordedAt: "desc" }, select: { recordedAt: true } }),
        prisma.payment.findFirst({ where: { schoolId: school.id }, orderBy: { paidAt: "desc" }, select: { paidAt: true } }),
        prisma.supportTicket.findFirst({ where: { schoolId: school.id, status: { in: ["OPEN", "IN_PROGRESS"] }, priority: "CRITICAL", createdAt: { lte: fiveDaysAgo } } }),
        prisma.notificationLog.count({ where: { schoolId: school.id, sentAt: { gte: termStart } } })
      ]);

      const signals: string[] = [];
      let score = 100;

      if (!lastLogin?.lastLoginAt || lastLogin.lastLoginAt < tenDaysAgo) {
        signals.push("No admin or teacher login in 10+ days");
        score -= 25;
      }
      if (!lastScoreEntry || lastScoreEntry.recordedAt < fourteenDaysAgo) {
        signals.push("No result or score entry in 14+ days");
        score -= 25;
      }
      if (!lastPayment || lastPayment.paidAt === null || lastPayment.paidAt < fourteenDaysAgo) {
        signals.push("No fee recording activity in 14+ days");
        score -= 15;
      }
      if (school.trialEndsAt && school.trialEndsAt <= sevenDaysFromNow && (!lastLogin?.lastLoginAt || lastLogin.lastLoginAt < sevenDaysAgo)) {
        signals.push("Trial nearing expiry with low engagement");
        score -= 25;
      }
      if (openCriticalTicket) {
        signals.push("Critical support ticket unresolved 5+ days");
        score -= 15;
      }
      if (parentNotificationCount === 0) {
        signals.push("No parent notification sent all term");
        score -= 5;
      }

      score = Math.max(0, Math.min(100, score));
      results.push({ schoolId: school.id, score, signals });

      await prisma.school.update({ where: { id: school.id }, data: { healthScore: score } });
      await prisma.churnSignalLog.create({ data: { schoolId: school.id, score, signals } });
    }

    await this.audit(session, "UPDATE", "ChurnSignalLog", "bulk", { schoolsScored: results.length }, null);
    return this.response({ schoolsScored: results.length, highRisk: results.filter((r) => r.score < 50).length }, "Churn risk recalculated");
  }

  async listChurnRisk(session: SessionPayload) {
    assertAnyPlatformRole(session, new Set<UserRole>([...billingRoles, "PLATFORM_OWNER", "PLATFORM_ADMIN", "DEVELOPER", "SUPER_ADMIN"]), "Churn risk views are restricted to finance and technical platform roles.");
    const schools = await prisma.school.findMany({
      where: { deletedAt: null, status: { in: ["ACTIVE", "TRIAL", "GRACE_PERIOD"] } },
      orderBy: { healthScore: "asc" },
      take: 50,
      select: { id: true, name: true, healthScore: true, status: true, plan: true, churnSignalLogs: { orderBy: { calculatedAt: "desc" }, take: 1 } }
    });
    return this.response(schools.map((school) => ({
      schoolId: school.id,
      schoolName: school.name,
      score: school.healthScore,
      status: school.status,
      plan: school.plan,
      signals: (school.churnSignalLogs[0]?.signals as string[] | undefined) ?? [],
      lastCalculatedAt: school.churnSignalLogs[0]?.calculatedAt.toISOString() ?? null
    })));
  }

  async getNotificationWallet(session: SessionPayload, schoolId: string) {
    assertAnyPlatformRole(session, new Set<UserRole>([...billingRoles, ...salesRoles]), "Notification wallet views are restricted to commercial and finance platform roles.");
    await this.assertSchoolInReach(session, schoolId);
    const wallet = await prisma.notificationWallet.upsert({
      where: { schoolId },
      create: { schoolId },
      update: {}
    });
    return this.response({
      schoolId,
      smsBalance: wallet.smsBalance,
      whatsappBalance: wallet.whatsappBalance,
      lowBalanceThreshold: wallet.lowBalanceThreshold,
      isLow: walletIsLow(wallet),
      lastToppedUpAt: wallet.lastToppedUpAt?.toISOString() ?? null
    });
  }

  async topUpNotificationWallet(session: SessionPayload, schoolId: string, payload: unknown) {
    assertAnyPlatformRole(session, billingRoles, "Topping up notification credits is restricted to platform finance roles.");
    await this.assertSchoolInReach(session, schoolId);
    const parsed = walletTopUpSchema.parse(payload);
    const wallet = await prisma.notificationWallet.upsert({
      where: { schoolId },
      create: { schoolId, smsBalance: parsed.smsCredits, whatsappBalance: parsed.whatsappCredits, lastToppedUpAt: new Date() },
      update: { smsBalance: { increment: parsed.smsCredits }, whatsappBalance: { increment: parsed.whatsappCredits }, lastToppedUpAt: new Date() }
    });
    const note = parsed.reason ? `Added by hand · ${parsed.reason}` : "Added by hand";
    const actor = await prisma.user.findFirst({ where: { OR: [{ id: session.userId }, { email: session.email }] }, select: { id: true } });
    for (const [channel, credits] of [["SMS", parsed.smsCredits], ["WHATSAPP", parsed.whatsappCredits]] as const) {
      if (credits > 0) await prisma.creditLedger.create({ data: { schoolId, channel, kind: "TOPUP", credits, amount: 0, method: "BY_HAND", note, createdById: actor?.id ?? null } });
    }
    await this.audit(session, "UPDATE", "NotificationWallet", wallet.id, { smsCredits: parsed.smsCredits, whatsappCredits: parsed.whatsappCredits, reason: parsed.reason ?? null }, schoolId);
    return this.response({ schoolId, smsBalance: wallet.smsBalance, whatsappBalance: wallet.whatsappBalance }, "Notification credits topped up");
  }

  // Billing > Wallets — "Automatic top-up history". Every manual top-up is already
  // audit-logged in topUpNotificationWallet above; this reads that trail rather than
  // keeping a second, parallel ledger. There is no automatic/gateway-charged top-up in
  // this system yet — every entry here was added by hand, which the source column says
  // plainly rather than implying a payment gateway retry that doesn't exist.
  async notificationWalletTopUpHistory(session: SessionPayload) {
    assertAnyPlatformRole(session, new Set<UserRole>([...billingRoles, ...salesRoles]), "Wallet top-up history is restricted to commercial and finance platform roles.");
    const entries = await prisma.auditLog.findMany({
      where: { entityType: "NotificationWallet", action: "UPDATE" },
      include: { school: { select: { name: true } }, actor: { select: { firstName: true, lastName: true } } },
      orderBy: { createdAt: "desc" },
      take: 100
    });
    return this.response(
      entries.map((entry) => {
        const metadata = (entry.metadata ?? {}) as { smsCredits?: number; whatsappCredits?: number };
        return {
          id: entry.id,
          schoolName: entry.school?.name ?? "Unknown school",
          actorName: entry.actor ? `${entry.actor.firstName} ${entry.actor.lastName}` : "System",
          smsCredits: metadata.smsCredits ?? 0,
          whatsappCredits: metadata.whatsappCredits ?? 0,
          createdAt: entry.createdAt.toISOString()
        };
      })
    );
  }

  async listPromoCodes(session: SessionPayload) {
    assertAnyPlatformRole(session, new Set<UserRole>([...billingRoles, ...salesRoles]), "Promo code views are restricted to commercial and finance platform roles.");
    const codes = await prisma.promoCode.findMany({ orderBy: { createdAt: "desc" }, include: { redemptions: true } });
    return this.response(codes.map((code) => ({
      id: code.id,
      code: code.code,
      type: code.type,
      value: Number(code.value),
      campaignName: code.campaignName,
      maxUses: code.maxUses,
      uses: code.uses,
      expiresAt: code.expiresAt?.toISOString(),
      isActive: code.isActive,
      totalDiscountIssued: code.redemptions.reduce((sum, r) => sum + Number(r.value), 0),
      schoolsConverted: new Set(code.redemptions.map((r) => r.schoolId)).size
    })));
  }

  async createPromoCode(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "PLATFORM_ADMIN", "SUPER_ADMIN"]), "Only Super Admin can create promo codes.");
    const parsed = promoCodeCreateSchema.parse(payload);
    const existing = await prisma.promoCode.findUnique({ where: { code: parsed.code } });
    if (existing) throw new BadRequestException("A promo code with this code already exists.");
    const code = await prisma.promoCode.create({ data: parsed });
    await this.audit(session, "CREATE", "PromoCode", code.id, { code: code.code, campaignName: code.campaignName }, null);
    return this.response({ id: code.id, code: code.code }, "Promo code created");
  }

  async applyPromoCode(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>([...billingRoles, ...salesRoles]), "Applying promo codes is restricted to commercial and finance platform roles.");
    const parsed = applyPromoCodeSchema.parse(payload);
    const code = await prisma.promoCode.findUnique({ where: { code: parsed.code } });
    if (!code || !code.isActive) throw new NotFoundException("Promo code not found or inactive.");
    if (code.expiresAt && code.expiresAt < new Date()) throw new BadRequestException("This promo code has expired.");
    if (code.maxUses && code.uses >= code.maxUses) throw new BadRequestException("This promo code has reached its maximum redemptions.");
    const school = await prisma.school.findFirst({ where: { id: parsed.schoolId, deletedAt: null } });
    if (!school) throw new NotFoundException("School not found.");

    const discount = await prisma.$transaction(async (tx) => {
      const created = await tx.platformDiscount.create({
        data: { schoolId: parsed.schoolId, type: code.type, value: code.value, reason: parsed.reason, appliedBy: session.userId, promoCodeId: code.id, expiresAt: code.expiresAt }
      });
      await tx.promoCode.update({ where: { id: code.id }, data: { uses: { increment: 1 } } });
      return created;
    });

    await this.audit(session, "UPDATE", "PromoCode", code.id, { schoolId: parsed.schoolId, discountId: discount.id }, parsed.schoolId);
    return this.response({ id: discount.id }, "Promo code applied to school");
  }

  async promoCodeCampaignReport(session: SessionPayload) {
    assertAnyPlatformRole(session, new Set<UserRole>([...billingRoles, ...salesRoles]), "Campaign reporting is restricted to commercial and finance platform roles.");
    const codes = await prisma.promoCode.findMany({ include: { redemptions: true } });
    const campaigns = new Map<string, { campaignName: string; totalRedemptions: number; totalDiscountIssued: number; schoolIds: Set<string> }>();
    for (const code of codes) {
      const name = code.campaignName ?? "Uncategorized";
      const entry = campaigns.get(name) ?? { campaignName: name, totalRedemptions: 0, totalDiscountIssued: 0, schoolIds: new Set<string>() };
      entry.totalRedemptions += code.redemptions.length;
      entry.totalDiscountIssued += code.redemptions.reduce((sum, r) => sum + Number(r.value), 0);
      code.redemptions.forEach((r) => entry.schoolIds.add(r.schoolId));
      campaigns.set(name, entry);
    }
    return this.response(Array.from(campaigns.values()).map((entry) => ({
      campaignName: entry.campaignName,
      totalRedemptions: entry.totalRedemptions,
      totalDiscountIssued: entry.totalDiscountIssued,
      schoolsConverted: entry.schoolIds.size
    })));
  }

  async analyticsOverview(session: SessionPayload) {
    assertSuperAdmin(session);
    const sevenDays = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const fiveDays = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
    const thisWeek = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const lastWeekStart = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    const thirtyDays = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const thirtyMinutes = new Date(Date.now() - 30 * 60 * 1000);
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const nextSevenDays = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const fourteenDaysAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const sevenDaysAgoForAlerts = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    /** The NDPA answers a data subject within thirty days, so a request opened before this has a week left. */
    const dsrWarningFrom = new Date(Date.now() - 23 * 24 * 60 * 60 * 1000);
    const previousMonthStart = new Date(monthStart);
    previousMonthStart.setMonth(previousMonthStart.getMonth() - 1);
    const previousMonthEnd = new Date(monthStart.getTime() - 1);
    const eightWeeksAgo = new Date(Date.now() - 8 * 7 * 24 * 60 * 60 * 1000);

    const [
      schools,
      users,
      totalStudents,
      weekSignups,
      monthSignups,
      activeUsers,
      onlineSchoolSessions,
      pendingSyncDrafts,
      lastBackup,
      currentMonthPayments,
      previousMonthPayments,
      ledger,
      notificationCreditThisMonth,
      notificationCreditLastMonth,
      notificationCreditRecent,
      reconciledThisMonth,
      reconciledLastMonth,
      reconciledRecent,
      unreconciledAll,
      newSchoolsThisMonth,
      newSchoolsLastMonth,
      newSchoolsRecent,
      trialsExpiring,
      churnRiskSchools,
      gracePeriodSchools,
      stuckTrialSchools,
      convertedThisWeek,
      riskFlaggedPending,
      riskFlaggedEscalated,
      supportOpen,
      supportCriticalOpen,
      supportSlaBreaching,
      resolvedThisWeek,
      resolvedLastWeek,
      apiUsage,
      failedSyncDrafts,
      notificationLogs,
      geographySchools,
      auditLogs,
      priceMap,
      zeroLoginSchools,
      blockedMigrations,
      failedBackups,
      dsrDueSoon
    ] = await Promise.all([
      prisma.school.groupBy({ by: ["status"], where: { deletedAt: null, isPersonalWorkspace: false }, _count: true }),
      prisma.user.groupBy({ by: ["role"], where: { deletedAt: null }, _count: true }),
      // The same count the Directory rows add up to: enrolled pupils in real schools, not sample pupils or withdrawn ones.
      prisma.student.count({ where: { status: "ACTIVE", school: { deletedAt: null, isPersonalWorkspace: false }, ...REAL_STUDENTS } }),
      prisma.school.count({ where: { createdAt: { gte: sevenDays }, deletedAt: null, isPersonalWorkspace: false } }),
      prisma.school.count({ where: { createdAt: { gte: thirtyDays }, deletedAt: null, isPersonalWorkspace: false } }),
      prisma.user.count({ where: { lastLoginAt: { gte: thirtyDays }, deletedAt: null } }),
      prisma.platformSession.findMany({
        where: { schoolId: { not: null }, revokedAt: null, expiresAt: { gt: new Date() }, lastActivityAt: { gte: thirtyMinutes } },
        distinct: ["schoolId"],
        select: { schoolId: true }
      }),
      prisma.syncDraft.count({ where: { syncedAt: null, school: { deletedAt: null } } }),
      prisma.backupRecord.findFirst({ where: { status: { in: ["SUCCESS", "COMPLETED", "COMPLETED_SUCCESSFULLY"] } }, orderBy: { endedAt: "desc" } }),
      prisma.platformBillingTransaction.aggregate({ where: { status: { in: ["SUCCESS", "PAID", "COMPLETED"] }, processedAt: { gte: monthStart } }, _sum: { amount: true } }),
      prisma.platformBillingTransaction.aggregate({ where: { status: { in: ["SUCCESS", "PAID", "COMPLETED"] }, processedAt: { gte: previousMonthStart, lte: previousMonthEnd } }, _sum: { amount: true } }),
      // One ledger: what was raised this month and what is overdue come from the same rows, so overdue can never
      // exceed what has been billed — which is what "0 of ₦27,000 invoiced · Overdue ₦36,900" was (BA-005).
      platformLedger(monthStart),
      prisma.platformBillingTransaction.aggregate({ where: { status: "SUCCESS", metadata: { path: ["type"], equals: "notification_credit" }, processedAt: { gte: monthStart } }, _sum: { amount: true } }),
      prisma.platformBillingTransaction.aggregate({ where: { status: "SUCCESS", metadata: { path: ["type"], equals: "notification_credit" }, processedAt: { gte: previousMonthStart, lte: previousMonthEnd } }, _sum: { amount: true } }),
      prisma.platformBillingTransaction.findMany({ where: { status: "SUCCESS", metadata: { path: ["type"], equals: "notification_credit" }, processedAt: { gte: eightWeeksAgo } }, select: { amount: true, processedAt: true } }),
      prisma.platformBillingTransaction.aggregate({ where: { reconciledAt: { gte: monthStart } }, _sum: { amount: true }, _count: true }),
      prisma.platformBillingTransaction.aggregate({ where: { reconciledAt: { gte: previousMonthStart, lte: previousMonthEnd } }, _sum: { amount: true } }),
      prisma.platformBillingTransaction.findMany({ where: { reconciledAt: { gte: eightWeeksAgo } }, select: { amount: true, reconciledAt: true } }),
      prisma.platformBillingTransaction.findMany({ where: { status: { in: ["SUCCESS", "PAID", "COMPLETED"] }, reconciledAt: null }, select: { amount: true, processedAt: true } }),
      prisma.school.findMany({ where: { deletedAt: null, createdAt: { gte: monthStart } }, select: { id: true, plan: true, status: true, billingStatus: true } }),
      prisma.school.findMany({ where: { deletedAt: null, createdAt: { gte: previousMonthStart, lte: previousMonthEnd } }, select: { id: true, plan: true, status: true, billingStatus: true } }),
      prisma.school.findMany({ where: { deletedAt: null, createdAt: { gte: eightWeeksAgo } }, select: { id: true, plan: true, status: true, billingStatus: true, createdAt: true } }),
      prisma.school.count({ where: { deletedAt: null, status: "TRIAL", trialEndsAt: { gte: new Date(), lte: nextSevenDays } } }),
      prisma.school.count({ where: { deletedAt: null, healthScore: { lt: 50 } } }),
      prisma.school.count({ where: { deletedAt: null, billingStatus: { in: ["OVERDUE", "SUSPENDED"] } } }),
      prisma.school.count({ where: { deletedAt: null, status: "TRIAL", updatedAt: { lt: fiveDays } } }),
      // A school converts when its first payment is reconciled — the funnel's own rule — not when its record last changed.
      prisma.platformBillingTransaction
        .groupBy({ by: ["schoolId"], where: { reconciledAt: { not: null }, status: { in: ["SUCCESS", "PAID", "COMPLETED"] }, school: { isPersonalWorkspace: false, deletedAt: null } }, _min: { reconciledAt: true } })
        .then((rows) => rows.filter((row) => row._min.reconciledAt && row._min.reconciledAt >= thisWeek).length),
      // M2.9.4 — the internal review SLA, surfaced here at 7 days remaining and escalated
      // (below) at 3 days. flaggedForReviewReason is cleared by verify/reject, so an unset
      // verifiedAt/verificationRejectedAt with a flag still means "awaiting review."
      prisma.school.count({
        where: { deletedAt: null, verifiedAt: null, verificationRejectedAt: null, flaggedForReviewReason: { not: null }, trialEndsAt: { lte: nextSevenDays } }
      }),
      prisma.school.count({
        where: { deletedAt: null, verifiedAt: null, verificationRejectedAt: null, flaggedForReviewReason: { not: null }, trialEndsAt: { lte: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000) } }
      }),
      prisma.supportTicket.count({ where: { status: { in: ["OPEN", "IN_PROGRESS"] } } }),
      prisma.supportTicket.count({ where: { status: { in: ["OPEN", "IN_PROGRESS"] }, priority: "CRITICAL" } }),
      // A ticket past its due time that is not resolved or closed — the Support Board's "SLA breached", counted the same way.
      prisma.supportTicket.count({ where: { status: { notIn: ["RESOLVED", "CLOSED"] }, slaDueAt: { lt: new Date() } } }),
      prisma.supportTicket.findMany({ where: { resolvedAt: { gte: thisWeek } }, select: { createdAt: true, resolvedAt: true } }),
      prisma.supportTicket.findMany({ where: { resolvedAt: { gte: lastWeekStart, lt: thisWeek } }, select: { createdAt: true, resolvedAt: true } }),
      prisma.apiUsageLog.findMany({ where: { createdAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } }, select: { status: true, durationMs: true } }),
      prisma.syncDraft.count({ where: { syncedAt: null, createdAt: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) }, school: { deletedAt: null } } }),
      prisma.notificationLog.findMany({ where: { sentAt: { gte: thirtyDays } }, select: { status: true } }),
      prisma.school.findMany({ where: { deletedAt: null }, select: { state: true, plan: true, status: true } }),
      prisma.auditLog.findMany({ include: { actor: true, school: true }, orderBy: { createdAt: "desc" }, take: 10 }),
      getSchoolValues(),
      // A live school nobody has signed in to for a fortnight. A school that has only just been
      // created has not had the chance yet, so it is not counted against itself.
      prisma.school.count({
        where: {
          deletedAt: null,
          status: { in: ["ACTIVE", "TRIAL"] },
          createdAt: { lt: fourteenDaysAgo },
          users: { none: { deletedAt: null, lastLoginAt: { gte: fourteenDaysAgo } } }
        }
      }),
      // The same rule the migration workspace draws its own "Blocked over 48 hours" tile from:
      // a job that should be moving and has not moved in two days.
      prisma.migrationJob.count({
        where: { status: { in: ["FILES_AWAITED", "IN_PROGRESS"] }, updatedAt: { lt: twoDaysAgo } }
      }),
      prisma.backupRecord.count({ where: { status: "FAILED", startedAt: { gte: sevenDaysAgoForAlerts } } }),
      // A data subject request inside the last week of the NDPA's thirty-day answer window.
      prisma.dataPrivacyRequest.count({
        where: { status: { in: ["OPEN", "IN_REVIEW"] }, createdAt: { lt: dsrWarningFrom } }
      })
    ]);
    const overdueInvoices = ledger.overdueRows;
    const overdueTotal = ledger.overdue.total;
    const overdueAgingBuckets = {
      "0-30 days": { amount: 0, schoolIds: new Set<string>() },
      "31-60 days": { amount: 0, schoolIds: new Set<string>() },
      "60+ days": { amount: 0, schoolIds: new Set<string>() }
    };
    let newlyOverdueLast30Days = 0;
    const thirtyDaysAgoMs = Date.now() - 30 * 24 * 60 * 60 * 1000;
    for (const invoice of overdueInvoices) {
      const daysOverdue = Math.floor((Date.now() - invoice.dueAt.getTime()) / (24 * 60 * 60 * 1000));
      const bucket = daysOverdue <= 30 ? "0-30 days" : daysOverdue <= 60 ? "31-60 days" : "60+ days";
      const owed = invoice.amount + invoice.tax;
      overdueAgingBuckets[bucket].amount += owed;
      overdueAgingBuckets[bucket].schoolIds.add(invoice.schoolId);
      if (invoice.dueAt.getTime() >= thirtyDaysAgoMs) newlyOverdueLast30Days += owed;
    }
    const overdueAging = Object.entries(overdueAgingBuckets).map(([band, value]) => ({ band, amount: value.amount, count: value.schoolIds.size }));
    const overdueSchoolCount = new Set(overdueInvoices.map((invoice) => invoice.schoolId)).size;

    // 8 weekly buckets ending now, oldest first — used for the Command Center's revenue trend sparklines.
    const weeklyBuckets = (items: Array<{ amount: number; date: Date }>, weeks = 8) => {
      const bucketMs = 7 * 24 * 60 * 60 * 1000;
      const now = Date.now();
      const totals = Array.from({ length: weeks }, () => 0);
      for (const item of items) {
        const age = now - item.date.getTime();
        const index = weeks - 1 - Math.floor(age / bucketMs);
        if (index >= 0 && index < weeks) totals[index] += item.amount;
      }
      return totals;
    };

    const reconciledBars = weeklyBuckets(reconciledRecent.map((t) => ({ amount: Number(t.amount), date: t.reconciledAt as Date })));
    const unreconciledBars = weeklyBuckets(unreconciledAll.map((t) => ({ amount: Number(t.amount), date: t.processedAt })));
    const notificationCreditBars = weeklyBuckets(notificationCreditRecent.map((t) => ({ amount: Number(t.amount), date: t.processedAt })));
    const newMrrBars = weeklyBuckets(newSchoolsRecent.map((s) => ({ amount: priceMap.of(s), date: s.createdAt })));

    const reconciledThisMonthAmount = Number(reconciledThisMonth._sum.amount ?? 0);
    const reconciledLastMonthAmount = Number(reconciledLastMonth._sum.amount ?? 0);
    const reconciledDeltaPct = reconciledLastMonthAmount > 0 ? Math.round(((reconciledThisMonthAmount - reconciledLastMonthAmount) / reconciledLastMonthAmount) * 1000) / 10 : null;

    const unreconciledTotal = unreconciledAll.reduce((sum, t) => sum + Number(t.amount), 0);
    const unreconciledOverSevenDays = unreconciledAll.filter((t) => Date.now() - t.processedAt.getTime() > 7 * 24 * 60 * 60 * 1000).length;
    const oldestUnreconciledDays = unreconciledAll.length
      ? Math.floor((Date.now() - Math.min(...unreconciledAll.map((t) => t.processedAt.getTime()))) / (24 * 60 * 60 * 1000))
      : null;

    const newMrrThisMonthAmount = newSchoolsThisMonth.reduce((sum, s) => sum + priceMap.of(s), 0);
    const newMrrLastMonthAmount = newSchoolsLastMonth.reduce((sum, s) => sum + priceMap.of(s), 0);
    const newMrrDeltaPct = newMrrLastMonthAmount > 0 ? Math.round(((newMrrThisMonthAmount - newMrrLastMonthAmount) / newMrrLastMonthAmount) * 1000) / 10 : null;

    const notificationCreditThisMonthAmount = Number(notificationCreditThisMonth._sum.amount ?? 0);
    const notificationCreditLastMonthAmount = Number(notificationCreditLastMonth._sum.amount ?? 0);
    const notificationCreditDeltaPct = notificationCreditLastMonthAmount > 0
      ? Math.round(((notificationCreditThisMonthAmount - notificationCreditLastMonthAmount) / notificationCreditLastMonthAmount) * 1000) / 10
      : null;
    const statusCounts = Object.fromEntries(schools.map((item) => [item.status, item._count]));
    const roleCounts = Object.fromEntries(users.map((item) => [item.role, item._count]));
    const currentMonthRevenue = Number(currentMonthPayments._sum.amount ?? 0);
    const previousMonthRevenue = Number(previousMonthPayments._sum.amount ?? 0);
    const monthOverMonthGrowth = previousMonthRevenue > 0 ? ((currentMonthRevenue - previousMonthRevenue) / previousMonthRevenue) * 100 : currentMonthRevenue > 0 ? 100 : 0;
    const averageResolutionHours = (tickets: typeof resolvedThisWeek) => {
      if (!tickets.length) return 0;
      const totalMs = tickets.reduce((sum, ticket) => {
        if (!ticket.resolvedAt) return sum;
        return sum + (ticket.resolvedAt.getTime() - ticket.createdAt.getTime());
      }, 0);
      return Math.round((totalMs / tickets.length / (60 * 60 * 1000)) * 10) / 10;
    };
    const successfulApiRequests = apiUsage.filter((item) => item.status < 500).length;
    const apiUptime = apiUsage.length ? Math.round((successfulApiRequests / apiUsage.length) * 1000) / 10 : null;
    const responseSamples = apiUsage.filter((item) => typeof item.durationMs === "number");
    const averageResponseMs = responseSamples.length ? Math.round(responseSamples.reduce((sum, item) => sum + (item.durationMs ?? 0), 0) / responseSamples.length) : null;
    // Counted the way Infrastructure › Delivery counts it: only messages that were actually tried. Waiting and simulated ones are neither a delivery nor a failure,
    // and with nothing tried there is no rate to call healthy.
    const deliveredNotifications = notificationLogs.filter((item) => ["SENT", "DELIVERED", "SUCCESS", "COMPLETED"].includes(item.status.toUpperCase())).length;
    const failedNotifications = notificationLogs.filter((item) => item.status.toUpperCase() === "FAILED").length;
    const attemptedNotifications = deliveredNotifications + failedNotifications;
    const notificationDeliveryRate = attemptedNotifications ? Math.round((deliveredNotifications / attemptedNotifications) * 1000) / 10 : null;
    const geography = Array.from(
      geographySchools.reduce((map, school) => {
        const state = school.state?.trim() || "Unspecified";
        const existing = map.get(state) ?? { state, schoolCount: 0, activeSchools: 0, trialSchools: 0, suspendedSchools: 0, planMix: {} as Record<string, number> };
        existing.schoolCount += 1;
        if (school.status === "ACTIVE") existing.activeSchools += 1;
        if (school.status === "TRIAL") existing.trialSchools += 1;
        if (school.status === "SUSPENDED") existing.suspendedSchools += 1;
        existing.planMix[school.plan] = (existing.planMix[school.plan] ?? 0) + 1;
        map.set(state, existing);
        return map;
      }, new Map<string, { state: string; schoolCount: number; activeSchools: number; trialSchools: number; suspendedSchools: number; planMix: Record<string, number> }>())
    ).map(([, value]) => value).sort((left, right) => right.schoolCount - left.schoolCount);
    const alerts = [
      trialsExpiring ? { id: "trials-expiring", severity: "warning", title: "Trials expiring soon", detail: `${trialsExpiring} school(s) have trials ending within 7 days.`, actionHref: "/super-admin/schools?status=TRIAL" } : null,
      overdueTotal > 0 ? { id: "overdue-invoices", severity: "danger", title: "Overdue platform invoices", detail: `${overdueTotal.toLocaleString()} outstanding beyond due date.`, actionHref: "/super-admin/billing" } : null,
      failedSyncDrafts ? { id: "sync-backlog", severity: "warning", title: "Offline sync backlog", detail: `${failedSyncDrafts} sync record(s) have been pending for more than 24 hours.`, actionHref: "/super-admin/analytics" } : null,
      supportSlaBreaching ? { id: "support-sla", severity: "danger", title: "Support SLA breach", detail: `${supportSlaBreaching} support ticket(s) are beyond SLA.`, actionHref: "/super-admin/support" } : null,
      churnRiskSchools ? { id: "churn-risk", severity: "warning", title: "Churn risk schools", detail: `${churnRiskSchools} school(s) have health scores below 50.`, actionHref: "/super-admin/crm" } : null,
      riskFlaggedPending
        ? {
            id: "risk-review-sla",
            severity: riskFlaggedEscalated ? "danger" : "warning",
            title: riskFlaggedEscalated ? "Risk review escalated" : "Risk-flagged accounts awaiting review",
            detail: riskFlaggedEscalated
              ? `${riskFlaggedEscalated} of ${riskFlaggedPending} flagged school(s) are within 3 days of trial end, or past it — escalated to the Onboarding Lead and Super Admin.`
              : `${riskFlaggedPending} flagged school(s) must clear review within 7 days, before trial end.`,
            actionHref: "/super-admin/schools?tab=approval-queue"
          }
        : null,
      zeroLoginSchools
        ? { id: "zero-logins", severity: "warning", title: "Schools with no sign-in", detail: `${zeroLoginSchools} live school(s) have had no sign-in for 14 days.`, actionHref: "/super-admin/schools?status=ACTIVE" }
        : null,
      blockedMigrations
        ? { id: "migration-blocked", severity: "danger", title: "Migration blocked", detail: `${blockedMigrations} migration job(s) have not moved in 48 hours.`, actionHref: "/super-admin/migration" }
        : null,
      // A copy of every school's records that is missing or a day old is the platform's biggest single risk, so it is never quiet: it stays until a good backup completes.
      !lastBackup || Date.now() - (lastBackup.endedAt ?? lastBackup.startedAt).getTime() > BACKUP_STALE_MS
        ? { id: "backup-missing", severity: "danger", title: lastBackup ? "No recent backup" : "No backup has ever been taken", detail: lastBackup ? `The last good backup finished ${(lastBackup.endedAt ?? lastBackup.startedAt).toISOString().slice(0, 16).replace("T", " ")} UTC — over a day ago. This alert stays until a new one completes.` : "Nothing is held if the server or database is lost. This alert stays until a backup completes.", actionHref: "/super-admin/system" }
        : null,
      lastBackup && !objectStore()
        ? { id: "backup-local", severity: "warning", title: "Backups are not stored offsite", detail: "Copies are kept on the server only, and are lost with it. Connect a storage bucket.", actionHref: "/super-admin/system?tab=backups" }
        : null,
      uptimeLevel(apiUptime) === "WARNING" || uptimeLevel(apiUptime) === "CRITICAL"
        ? { id: "api-uptime", severity: uptimeLevel(apiUptime) === "CRITICAL" ? "danger" : "warning", title: uptimeLevel(apiUptime) === "CRITICAL" ? "API uptime is critical" : "API uptime is below target", detail: `${apiUptime}% of requests succeeded over the period measured (target ${HEALTH_THRESHOLDS.apiUptime.warnBelow}%).`, actionHref: "/super-admin/system" }
        : null,
      responseLevel(averageResponseMs) === "WARNING" || responseLevel(averageResponseMs) === "CRITICAL"
        ? { id: "api-slow", severity: responseLevel(averageResponseMs) === "CRITICAL" ? "danger" : "warning", title: "The API is slow", detail: `Requests are taking ${averageResponseMs}ms on average (warning above ${HEALTH_THRESHOLDS.responseMs.warnAbove / 1000}s).`, actionHref: "/super-admin/system" }
        : null,
      failedBackups
        ? { id: "backup-failed", severity: "danger", title: "Backup failed", detail: `${failedBackups} backup run(s) failed in the last 7 days.`, actionHref: "/super-admin/system" }
        : null,
      dsrDueSoon
        ? { id: "dsr-deadline", severity: "danger", title: "Data subject request deadline", detail: `${dsrDueSoon} request(s) are inside the last week of the 30-day answer window.`, actionHref: "/super-admin/security" }
        : null
    ].filter(Boolean);

    // Every open case Reviews & Cases lists — flagged schools awaiting a decision, ownership transfers not yet executed and address disputes not yet decided —
    // counted the same way, so the header and the tab's "All open" can never disagree.
    const [riskReviews, openTransfers, openDisputes] = await Promise.all([
      prisma.school.count({ where: { deletedAt: null, verifiedAt: null, verificationRejectedAt: null, flaggedForReviewReason: { not: null } } }),
      prisma.ownershipTransfer.count({ where: { status: { not: "EXECUTED" } } }),
      prisma.addressDispute.count({ where: { status: { not: "DECIDED" } } })
    ]);
    const openRiskReviews = riskReviews + openTransfers + openDisputes;
    return this.response({
      schools: {
        total: Object.values(statusCounts).reduce((sum, count) => sum + count, 0),
        active: statusCounts.ACTIVE ?? 0,
        suspended: statusCounts.SUSPENDED ?? 0,
        trial: statusCounts.TRIAL ?? 0
      },
      users: {
        total: Object.values(roleCounts).reduce((sum, count) => sum + count, 0),
        parents: roleCounts.PARENT ?? 0,
        teachers: (roleCounts.TEACHER ?? 0) + (roleCounts.CLASS_TEACHER ?? 0) + (roleCounts.SUBJECT_TEACHER ?? 0) + (roleCounts.HEAD_OF_DEPARTMENT ?? 0) + (roleCounts.TEACHING_ASSISTANT ?? 0) + (roleCounts.COVER_TEACHER ?? 0),
        students: roleCounts.STUDENT ?? 0,
        schoolAdmins: schoolAdminRoles.reduce((sum, role) => sum + (roleCounts[role] ?? 0), 0)
      },
      signups: { last7Days: weekSignups, last30Days: monthSignups },
      mau: activeUsers,
      revenue: await this.revenueSummary(),
      commandCenter: {
        pulse: {
          totalActiveSchools: statusCounts.ACTIVE ?? 0,
          totalStudents,
          schoolsOnline: onlineSchoolSessions.length,
          uptime30Day: await this.uptime30d(),
          offlineSyncQueueSize: pendingSyncDrafts,
          lastSuccessfulBackupAt: lastBackup?.endedAt?.toISOString() ?? lastBackup?.startedAt.toISOString() ?? null,
          backupStale: !lastBackup || Date.now() - (lastBackup.endedAt ?? lastBackup.startedAt).getTime() > BACKUP_STALE_MS
        },
        revenueSnapshot: {
          currentMonthRevenue,
          // One basis for all of these: the total a school is asked for, tax included, because a payment is of
          // that. Collected is reconciled money only — what the bank has — so this figure, Billing's and the
          // Reconciliation tab's are the same number rather than three (BA-005).
          currentTermCollected: ledger.collected.amount,
          currentTermInvoiced: ledger.invoiced.total,
          overdueBalances: overdueTotal,
          overdueAging,
          overdueSchoolCount,
          newlyOverdueLast30Days,
          monthOverMonthGrowth,
          newMrrThisMonth: newMrrThisMonthAmount,
          newMrrDeltaPct,
          newMrrBars,
          notificationCreditRevenue: notificationCreditThisMonthAmount,
          notificationCreditDeltaPct,
          notificationCreditBars,
          reconciledToBank: ledger.collected.amount,
          reconciledCount: reconciledThisMonth._count,
          reconciledDeltaPct,
          reconciledBars,
          unreconciledTotal,
          unreconciledCount: unreconciledAll.length,
          unreconciledOverSevenDays,
          oldestUnreconciledDays,
          unreconciledBars
        },
        subscriptionHealth: {
          trialsExpiringNext7Days: trialsExpiring,
          churnRiskSchools,
          gracePeriodSchools
        },
        onboardingPipeline: {
          pendingVerification: openRiskReviews,
          schoolsInTrial: statusCounts.TRIAL ?? 0,
          stuckMidOnboarding: stuckTrialSchools,
          convertedThisWeek
        },
        supportQueue: {
          totalOpenTickets: supportOpen,
          criticalOpenTickets: supportCriticalOpen,
          ticketsBreachingSla: supportSlaBreaching,
          averageResolutionHoursThisWeek: averageResolutionHours(resolvedThisWeek),
          averageResolutionHoursLastWeek: averageResolutionHours(resolvedLastWeek)
        },
        systemHealth: {
          apiUptime,
          averageResponseMs,
          syncFailureRate24h: pendingSyncDrafts > 0 ? Math.round((failedSyncDrafts / pendingSyncDrafts) * 1000) / 10 : 0,
          notificationDeliveryRate,
          // The alerts that send you to Infrastructure — not support tickets, which have their own card.
          activeInfrastructureAlerts: (alerts as Array<{ actionHref?: string } | null>).filter((alert) => alert?.actionHref?.startsWith("/super-admin/system")).length
        },
        geography,
        alerts
      },
      recentActivity: await this.mapAuditLogs(auditLogs)
    });
  }

  async usage(session: SessionPayload) {
    assertSuperAdmin(session);
    const schools = await prisma.school.findMany({
      where: { deletedAt: null },
      include: { _count: { select: { users: true, auditLogs: true, academicAssessments: true, payments: true, admissions: true } } },
      orderBy: { updatedAt: "desc" },
      take: 50
    });
    return this.response(schools.map((school) => ({
      schoolId: school.id,
      schoolName: school.name,
      logins: school._count.auditLogs,
      activeUsers: school._count.users,
      modulesUsed: [
        school._count.academicAssessments ? "assessments" : null,
        school._count.payments ? "fees" : null,
        school._count.admissions ? "admissions" : null
      ].filter(Boolean)
    })));
  }

  private async revenueSummary() {
    const [paidSchools, values] = await Promise.all([
      prisma.school.findMany({ where: { deletedAt: null, billingStatus: "ACTIVE", status: { notIn: ["TRIAL", "SUSPENDED", "ARCHIVED"] } }, select: { id: true, plan: true, status: true, billingStatus: true } }),
      getSchoolValues()
    ]);
    // Recurring revenue from paying schools only: what they pay for a term, spread over the months of a year (three terms).
    const perTerm = paidSchools.reduce((sum, school) => sum + values.of(school), 0);
    const mrr = Math.round((perTerm * 3 / 12) * 100) / 100;
    return { mrr, arr: Math.round(perTerm * 3 * 100) / 100, totalPaidSchools: paidSchools.length };
  }

  async revenue(session: SessionPayload) {
    assertSuperAdmin(session);
    const twelveMonthsAgo = new Date();
    twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 11);
    twelveMonthsAgo.setDate(1);
    twelveMonthsAgo.setHours(0, 0, 0, 0);

    const [schoolsByPlan, transactions] = await Promise.all([
      // A teacher's own free workspace is not a school on a plan: counting it read "5 accounts" for 4 schools (BA-004).
      prisma.school.groupBy({ by: ["plan"], where: { deletedAt: null, isPersonalWorkspace: false }, _count: true }),
      prisma.platformBillingTransaction.findMany({
        where: { status: { in: ["SUCCESS", "PAID", "COMPLETED"] }, processedAt: { gte: twelveMonthsAgo } },
        select: { amount: true, processedAt: true }
      })
    ]);

    const monthBuckets = Array.from({ length: 12 }, (_, index) => {
      const date = new Date(twelveMonthsAgo);
      date.setMonth(date.getMonth() + index);
      return { key: `${date.getFullYear()}-${date.getMonth()}`, month: date.toLocaleString("en", { month: "short" }), amount: 0 };
    });
    const bucketByKey = new Map(monthBuckets.map((bucket) => [bucket.key, bucket]));
    for (const transaction of transactions) {
      const key = `${transaction.processedAt.getFullYear()}-${transaction.processedAt.getMonth()}`;
      const bucket = bucketByKey.get(key);
      if (bucket) bucket.amount += Number(transaction.amount);
    }

    return this.response({
      ...(await this.revenueSummary()),
      schoolsByPlan: schoolsByPlan.map((item) => ({ plan: item.plan, count: item._count })),
      monthlyRevenue: monthBuckets.map((bucket) => ({ month: bucket.month, amount: bucket.amount }))
    });
  }

  async revenueReport(session: SessionPayload) {
    assertAnyPlatformRole(session, billingRoles, "Revenue reporting is restricted to platform finance roles.");
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    // Only DRAFT, SENT, PARTIALLY_PAID, PAID, CANCELLED are ever actually
    // written to PlatformInvoice.status — SENT/PARTIALLY_PAID are the only
    // "still owed" states.
    const [schools, ledger, notificationRevenue, renewedRecently, activeSchoolCount, priceMap] = await Promise.all([
      prisma.school.findMany({ where: { deletedAt: null }, select: { id: true, plan: true, status: true, state: true, city: true, billingStatus: true, createdAt: true } }),
      // The same ledger the Command Center reads, so receivables there and here are one number (BA-005).
      platformLedger(),
      prisma.platformBillingTransaction.aggregate({ where: { status: "SUCCESS", metadata: { path: ["type"], equals: "notification_credit" } }, _sum: { amount: true } }),
      /*
       * Only a school that has paid before can fail to renew: one still on its free trial has nothing to renew
       * yet. Counted on reconciled payments, the same rule the growth funnel uses — `lastPaymentAt` is set when
       * a payment is taken rather than when the money is confirmed, so this read "1 of 1 renewed · 100%" beside
       * a funnel that said nobody had paid and an MRR of nothing (BA-005).
       */
      prisma.platformBillingTransaction
        .findMany({
          where: { reconciledAt: { gte: ninetyDaysAgo }, status: { in: ["SUCCESS", "PAID", "COMPLETED"] }, school: { isPersonalWorkspace: false, deletedAt: null } },
          select: { schoolId: true },
          distinct: ["schoolId"]
        })
        .then((rows) => rows.length),
      prisma.platformBillingTransaction
        .findMany({
          where: { reconciledAt: { not: null }, status: { in: ["SUCCESS", "PAID", "COMPLETED"] }, school: { isPersonalWorkspace: false, deletedAt: null, billingStatus: "ACTIVE" } },
          select: { schoolId: true },
          distinct: ["schoolId"]
        })
        .then((rows) => rows.length),
      getSchoolValues()
    ]);

    const now = Date.now();
    const revenueByTier = new Map<string, number>();
    const tenureMonthsByTier = new Map<string, number[]>();
    const revenueByState = new Map<
      string,
      { revenue: number; schoolCount: number; cityCounts: Map<string, number>; newSchools90d: number }
    >();

    let mrr = 0;
    const valuesByTier = new Map<string, number[]>();
    for (const school of schools) {
      // What a paying school adds each month: a term's fee over the four months a term runs. A school on trial, suspended or closed adds nothing.
      const perTerm = priceMap.of(school);
      const monthly = Math.round((perTerm / 4) * 100) / 100;
      const tierName = priceMap.tier(school);
      revenueByTier.set(tierName, (revenueByTier.get(tierName) ?? 0) + monthly);

      if (perTerm > 0) {
        mrr += monthly;
        const months = (now - school.createdAt.getTime()) / (1000 * 60 * 60 * 24 * 30);
        const tenures = tenureMonthsByTier.get(tierName) ?? [];
        tenures.push(months);
        tenureMonthsByTier.set(tierName, tenures);
        valuesByTier.set(tierName, [...(valuesByTier.get(tierName) ?? []), perTerm]);
      }

      const state = school.state?.trim() || "Unspecified";
      const existing = revenueByState.get(state) ?? { revenue: 0, schoolCount: 0, cityCounts: new Map<string, number>(), newSchools90d: 0 };
      existing.revenue += monthly;
      existing.schoolCount += 1;
      const city = school.city?.trim();
      if (city) existing.cityCounts.set(city, (existing.cityCounts.get(city) ?? 0) + 1);
      if (school.createdAt >= ninetyDaysAgo) existing.newSchools90d += 1;
      revenueByState.set(state, existing);
    }

    const ltvByTier = Array.from(revenueByTier.entries()).map(([plan, revenue]) => {
      const tenures = tenureMonthsByTier.get(plan) ?? [];
      const avgTenureMonths = tenures.length > 0 ? tenures.reduce((sum, months) => sum + months, 0) / tenures.length : 0;
      const payers = valuesByTier.get(plan) ?? [];
      const termlyValue = payers.length ? Math.round((payers.reduce((sum, value) => sum + value, 0) / payers.length) * 100) / 100 : 0;
      return {
        plan,
        revenue,
        avgTenureMonths: Math.round(avgTenureMonths * 10) / 10,
        termlyValue,
        ltv: termlyValue * (avgTenureMonths / 4)
      };
    });

    // What the schools are actually asked for, tax included — the same rows the Command Center ages into bands.
    const outstandingReceivables = ledger.receivables.total;
    const unpaidSchoolCount = ledger.receivables.schools;
    const notificationCreditRevenue = Number(notificationRevenue._sum.amount ?? 0);
    const paidSchoolCount = schools.filter((school) => priceMap.of(school) > 0).length;

    return this.response({
      mrr,
      arpu: paidSchoolCount > 0 ? mrr / paidSchoolCount : 0,
      paidSchoolCount,
      revenueByTier: Array.from(revenueByTier.entries()).map(([plan, revenue]) => ({ plan, revenue })),
      revenueByState: Array.from(revenueByState.entries())
        .map(([state, value]) => ({
          state,
          revenue: value.revenue,
          schoolCount: value.schoolCount,
          arpu: value.schoolCount > 0 ? value.revenue / value.schoolCount : 0,
          topCity: Array.from(value.cityCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
          newSchools90d: value.newSchools90d
        }))
        .sort((a, b) => b.revenue - a.revenue),
      notificationCreditRevenue,
      creditRevenueSharePct: mrr + notificationCreditRevenue > 0 ? Math.round((notificationCreditRevenue / (mrr + notificationCreditRevenue)) * 1000) / 10 : 0,
      outstandingReceivables,
      unpaidSchoolCount,
      renewalRate: activeSchoolCount > 0 ? Math.round((renewedRecently / activeSchoolCount) * 1000) / 10 : null,
      renewedRecently,
      activeSchoolCount,
      ltvByTier
    });
  }

  async listAuditLogs(session: SessionPayload, query: unknown) {
    assertSuperAdmin(session);
    const parsed = pageSchema.parse(query);
    // A narrowed account reads the entries of the schools it may reach, and what it did itself.
    const reach = await scopedSchoolIds(session);
    const where: Prisma.AuditLogWhereInput = {
      ...(reach ? { AND: [{ OR: [{ schoolId: { in: reach } }, { actorId: session.userId }] }] } : {}),
      ...(parsed.schoolId ? { schoolId: parsed.schoolId } : {}),
      ...(parsed.action ? { action: parsed.action.toUpperCase() as AuditAction } : {}),
      ...(parsed.dateFrom || parsed.dateTo ? { createdAt: { ...(parsed.dateFrom ? { gte: parsed.dateFrom } : {}), ...(parsed.dateTo ? { lte: parsed.dateTo } : {}) } } : {})
    };
    const [logs, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        include: { actor: true, school: true },
        orderBy: { createdAt: "desc" },
        skip: (parsed.page - 1) * parsed.limit,
        take: parsed.limit
      }),
      prisma.auditLog.count({ where })
    ]);
    return this.response(await this.mapAuditLogs(logs), "Audit logs loaded", pagination(parsed.page, parsed.limit, total));
  }

  async exportUsersCsv(session: SessionPayload, query: unknown) {
    assertSuperAdmin(session);
    const parsed = pageSchema.parse(query);
    // A file of people leaves the platform only for a stated purpose (BA-077).
    const reason = typeof (query as Record<string, unknown> | null)?.reason === "string" ? String((query as Record<string, unknown>).reason).trim() : "";
    if (reason.length < 5) throw new BadRequestException("Say why this export is needed (a few words naming the purpose and who asked) before the file is made.");
    const reach = await scopedSchoolIds(session);
    const listWhere: Prisma.UserWhereInput = reach ? { AND: [this.userListWhere(parsed), { schoolId: { in: reach } }] } : this.userListWhere(parsed);
    // The accounts of children are never in this file: it lists staff and families, not pupils.
    const where: Prisma.UserWhereInput = { AND: [listWhere, { role: { not: "STUDENT" } }] };
    const [users, studentAccountsLeftOut] = await Promise.all([
      prisma.user.findMany({
        where,
        include: { school: { select: { name: true, status: true } } },
        orderBy: { createdAt: "desc" }
      }),
      prisma.user.count({ where: { AND: [listWhere, { role: "STUDENT" }] } })
    ]);
    const escape = (value: unknown) => `"${safeCell(value).replaceAll('"', '""')}"`;
    await this.audit(session, "EXPORT", "User", "registry", {
      search: parsed.search ?? null,
      role: parsed.role ?? null,
      schoolId: parsed.schoolId ?? null,
      status: parsed.status ?? null,
      lastLogin: parsed.lastLogin ?? null,
      reason: reason.slice(0, 500),
      rowCount: users.length,
      studentAccountsLeftOut
    });
    return [
      ["Name", "Email", "Role", "School", "School status", "Account status", "Last login", "Created"].map(escape).join(","),
      ...users.map((user) => [
        `${user.firstName} ${user.lastName}`,
        user.email,
        user.role,
        user.school.name,
        user.school.status,
        user.isActive ? "ACTIVE" : "SUSPENDED",
        user.lastLoginAt?.toISOString() ?? "Never",
        user.createdAt.toISOString()
      ].map(escape).join(","))
    ].join("\n");
  }

  async exportAuditLogsCsv(session: SessionPayload, query: unknown) {
    const result = await this.listAuditLogs(session, { ...(query as Record<string, unknown>), page: 1, limit: 100 });
    const rows = result.data as ReturnType<SuperAdminService["mapAuditLog"]>[];
    const escape = (value: unknown) => `"${safeCell(value).replaceAll('"', '""')}"`;
    return [
      ["Timestamp", "Super Admin", "Action", "Target", "School", "Details"].map(escape).join(","),
      ...rows.map((row) => [
        row.timestamp,
        row.superAdmin,
        row.action,
        row.target,
        row.schoolName ?? "Platform",
        JSON.stringify(row.details ?? {})
      ].map(escape).join(","))
    ].join("\n");
  }

  /**
   * One line of a JSON value, for the before/after column.
   *
   * An audit row answers "what changed", and a pretty-printed blob of metadata
   * does not: it is the same width for a one-field edit as for a whole record.
   * Scalars read as themselves; an object reads as its fields, longest ones cut
   * rather than wrapped, because the full value is still on the record.
   */
  private summariseAuditValue(value: Prisma.JsonValue | null): string | undefined {
    const line = plainRecord(value);
    if (!line) return undefined;
    return line.length > 90 ? `${line.slice(0, 89)}…` : line;
  }

  /** Which area of the product an entry belongs to, from what it touched. */
  private auditCategory(entityType: string, action: string): string {
    const type = entityType.toLowerCase();
    if (/score|result|broadsheet|grade/.test(type)) return "Scores";
    if (/invoice|payment|fee|wallet|subscription|plan/.test(type)) return "Finance";
    if (/attendance|register/.test(type)) return "Attendance";
    if (/approval|request/.test(type)) return "Approvals";
    if (/user|staff|role|permission|session/.test(type)) return "Access";
    if (/campaign|message|notification|template/.test(type)) return "Communications";
    if (/school|admission|student|guardian/.test(type)) return "Records";
    if (action === "EXPORT") return "Exports";
    return entityType;
  }

  /** Audit rows with what they touched named: a person or a school by name, anything else by what kind of record it is. */
  private async mapAuditLogs(logs: Array<Prisma.AuditLogGetPayload<{ include: { actor: true; school: true } }>>) {
    const userIds = logs.filter((log) => log.entityType === "User").map((log) => log.entityId);
    const users = userIds.length ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, firstName: true, lastName: true } }) : [];
    const names = new Map(users.map((user) => [user.id, `${user.firstName} ${user.lastName}`]));
    return logs.map((log) => this.mapAuditLog(log, log.entityType === "School" && log.entityId === log.schoolId ? log.school?.name : names.get(log.entityId)));
  }

  private mapAuditLog(log: Prisma.AuditLogGetPayload<{ include: { actor: true; school: true } }>, targetName?: string) {
    return {
      id: log.id,
      timestamp: log.createdAt.toISOString(),
      action: log.action,
      superAdmin: log.actor ? `${log.actor.firstName} ${log.actor.lastName}` : "System",
      target: targetName ?? plainWords(log.entityType),
      entityType: log.entityType,
      entityId: log.entityId,
      before: this.summariseAuditValue(log.oldValue),
      after: this.summariseAuditValue(log.newValue),
      category: this.auditCategory(log.entityType, log.action),
      schoolId: log.schoolId,
      schoolName: log.school?.name,
      ipAddress: log.ipAddress,
      details: log.metadata
    };
  }

  async impersonate(session: SessionPayload, userId: string, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = impersonateSchema.parse(payload);
    const user = await prisma.user.findFirst({ where: { id: userId, deletedAt: null, isActive: true }, include: { school: true } });
    if (!user) throw new NotFoundException("User not found or inactive.");
    if (platformRoles.has(user.role)) throw new BadRequestException("Cannot impersonate another platform admin account.");
    await this.assertSchoolInReach(session, user.schoolId);
    const blocked = await supportAccess.blockedReason(user.id);
    if (blocked) {
      // A refused attempt is a record too: who tried, which account, and which gate stopped it.
      await this.audit(session, "IMPERSONATE", "User", user.id, { email: user.email, role: user.role, schoolId: user.schoolId, reason: parsed.reason, startedAt: new Date().toISOString(), blocked: blocked }, user.schoolId);
      throw new BadRequestException(blocked);
    }
    // Nobody from the platform opens a school account the school has not said they may open — to look or to act.
    if (!parsed.elevationId) throw new BadRequestException("The school has to approve before its account can be opened. Ask under Users › Support access, then enter the approval reference.");
    const permission = await supportAccess.redeem(parsed.elevationId, user.id);
    const elevated = approvedToAct(permission);
    const maxAgeSeconds = 30 * 60;
    const startedAt = new Date();
    const token = await createSessionToken({
      userId: user.id,
      schoolId: user.schoolId,
      role: user.role as Role,
      email: user.email,
      name: `${user.firstName} ${user.lastName}`,
      impersonation: {
        impersonatorUserId: session.userId,
        impersonatorName: session.name,
        impersonatorEmail: session.email,
        startedAt: startedAt.toISOString(),
        expiresAt: new Date(startedAt.getTime() + maxAgeSeconds * 1000).toISOString(),
        reason: parsed.reason,
        elevated,
        elevationId: parsed.elevationId
      }
    }, { maxAgeSeconds });
    // What the school reads in its own audit log: when the session began, when it must end, and — if it could change records — who at the school said it could.
    const approval = parsed.elevationId ? await prisma.approvalRequest.findUnique({ where: { id: parsed.elevationId }, include: { decidedBy: { select: { firstName: true, lastName: true, role: true } } } }) : null;
    await this.audit(session, "IMPERSONATE", "User", user.id, {
      email: user.email, role: user.role, schoolId: user.schoolId, reason: parsed.reason, startedAt: startedAt.toISOString(), maxAgeSeconds,
      endsAt: new Date(startedAt.getTime() + maxAgeSeconds * 1000).toISOString(), elevated,
      ...(parsed.elevationId ? { elevationId: parsed.elevationId } : {}),
      ...(approval?.decidedBy ? { approvedBy: `${approval.decidedBy.firstName} ${approval.decidedBy.lastName}`, approvedByRole: String(approval.decidedBy.role).replace(/_/g, " ").toLowerCase(), approvedAt: approval.decidedAt?.toISOString() ?? null } : {}),
    }, user.schoolId);
    await supportAccess.tellSchool(user.schoolId, session.name ?? "A Future Realm agent", `${user.firstName} ${user.lastName}`, elevated, parsed.reason);
    return this.response({ token, expiresInSeconds: maxAgeSeconds, user: { id: user.id, email: user.email, role: user.role, schoolName: user.school.name } }, "Impersonation token generated");
  }

  async listImpersonationLog(session: SessionPayload) {
    assertSuperAdmin(session);
    const events = await prisma.auditLog.findMany({
      where: { entityType: "User", action: "IMPERSONATE" },
      include: { actor: true, school: true },
      orderBy: { createdAt: "desc" },
      take: 100
    });
    const elevationIds = events.map((e) => ((e.metadata ?? {}) as { elevationId?: string }).elevationId).filter((id): id is string => Boolean(id));
    const approvals = await prisma.approvalRequest.findMany({ where: { id: { in: elevationIds } }, include: { decidedBy: { select: { firstName: true, lastName: true, role: true } } } });
    const approval = new Map(approvals.map((a) => [a.id, a]));
    return this.response(events.map((event) => {
      const metadata = (event.metadata ?? {}) as Record<string, unknown>;
      const granted = typeof metadata.elevationId === "string" ? approval.get(metadata.elevationId) : undefined;
      const startedAt = (metadata.startedAt as string) ?? event.createdAt.toISOString();
      return {
        id: event.id,
        impersonatedBy: event.actor ? `${event.actor.firstName} ${event.actor.lastName}` : "System",
        agentRole: event.actor ? String(event.actor.role).replaceAll("_", " ").toLowerCase() : null,
        targetEmail: (metadata.email as string) ?? "Unknown",
        targetRole: (metadata.role as string) ?? null,
        schoolName: event.school?.name ?? "Platform",
        reason: (metadata.reason as string) ?? null,
        startedAt,
        maxAgeSeconds: (metadata.maxAgeSeconds as number) ?? null,
        elevated: Boolean(metadata.elevated),
        blocked: (metadata.blocked as string) ?? null,
        confirmedBy: granted?.decidedBy ? `${granted.decidedBy.firstName} ${granted.decidedBy.lastName} · ${String(granted.decidedBy.role).replaceAll("_", " ").toLowerCase()}` : null,
        durationSeconds: typeof metadata.durationSeconds === "number" ? metadata.durationSeconds : null,
        windowEnded: !metadata.blocked && (Boolean(metadata.endedAt) || Date.now() - new Date(startedAt).getTime() > ((metadata.maxAgeSeconds as number) ?? 1800) * 1000)
      };
    }));
  }

  /** How the students' portal is being used, school by school: who has an account, who has ever signed in, and who did in the last 30 days. */
  async studentPortalUsage(session: SessionPayload) {
    assertSuperAdmin(session);
    const since = new Date(Date.now() - 30 * 86_400_000);
    const [schools, students] = await Promise.all([
      prisma.school.findMany({ where: { deletedAt: null, isPersonalWorkspace: false }, select: { id: true, name: true, status: true, featureFlags: true }, orderBy: { name: "asc" } }),
      prisma.student.findMany({ where: { ...REAL_STUDENTS, status: "ACTIVE", school: { deletedAt: null, isPersonalWorkspace: false } }, select: { schoolId: true, userId: true, user: { select: { lastLoginAt: true, isActive: true } } } })
    ]);
    const rows = schools.map((school) => {
      const mine = students.filter((student) => student.schoolId === school.id);
      const withAccount = mine.filter((student) => student.userId && student.user?.isActive !== false);
      const everSignedIn = withAccount.filter((student) => student.user?.lastLoginAt).length;
      const active = withAccount.filter((student) => student.user?.lastLoginAt && student.user.lastLoginAt >= since).length;
      return { schoolId: school.id, school: school.name, status: school.status, enabled: jsonRecord(school.featureFlags).student_portal !== false, students: mine.length, withAccount: withAccount.length, everSignedIn, active };
    });
    return this.response({ rows, totals: rows.reduce((sum, row) => ({ students: sum.students + row.students, withAccount: sum.withAccount + row.withAccount, everSignedIn: sum.everSignedIn + row.everSignedIn, active: sum.active + row.active }), { students: 0, withAccount: 0, everSignedIn: 0, active: 0 }) });
  }

  async getSettings(session: SessionPayload) {
    assertSuperAdmin(session);
    const settings = await this.settingsRecord();
    return this.response(settings);
  }

  async updateSettings(session: SessionPayload, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = settingsSchema.parse(payload);
    const settings = await this.settingsRecord();
    const updated = await prisma.platformSetting.update({
      where: { id: settings.id },
      data: parsed as Prisma.PlatformSettingUpdateInput
    });
    await this.audit(session, "SETTINGS_UPDATE", "PlatformSetting", updated.id, parsed as Prisma.InputJsonValue, null);
    // Maintenance and module availability reach every school, so none of them should keep an old answer.
    forgetAvailability();
    forgetReadOnly();
    return this.response(updated, "Platform settings updated");
  }

  async getFeatures(session: SessionPayload, schoolId: string) {
    assertSuperAdmin(session);
    await this.assertSchoolInReach(session, schoolId);
    const school = await prisma.school.findUnique({ where: { id: schoolId }, select: { id: true, name: true, featureFlags: true } });
    if (!school) throw new NotFoundException("School not found.");
    return this.response({ schoolId: school.id, schoolName: school.name, features: { ...featureDefaults(), ...jsonRecord(school.featureFlags) } });
  }

  async updateFeatures(session: SessionPayload, schoolId: string, payload: unknown) {
    assertSuperAdmin(session);
    await this.assertSchoolInReach(session, schoolId);
    const raw = featurePayloadSchema.parse(payload);
    const parsed = ("features" in raw ? raw.features : raw) as Record<string, boolean>;
    const invalidModules = Object.keys(parsed).filter((key) => !platformModules.includes(key as (typeof platformModules)[number]));
    if (invalidModules.length) throw new BadRequestException(`Unsupported feature flag(s): ${invalidModules.join(", ")}`);
    const current = await prisma.school.findUnique({ where: { id: schoolId }, select: { featureFlags: true } });
    if (!current) throw new NotFoundException("School not found.");
    const features = { ...featureDefaults(), ...jsonRecord(current.featureFlags), ...parsed };
    const school = await prisma.school.update({ where: { id: schoolId }, data: { featureFlags: features } });
    forgetAvailability(school.id);
    await this.audit(session, "UPDATE", "SchoolFeature", school.id, features, school.id);
    return this.response({ schoolId: school.id, features }, "School feature flags updated");
  }

  /** The tickets an account may read: those of schools within its data scope, and those assigned to it. */
  private ticketReach(session: SessionPayload): Promise<Prisma.SupportTicketWhereInput> {
    return ticketReachWhere(session);
  }

  private async assertTicketReach(session: SessionPayload, ticketId: string) {
    if (!(await prisma.supportTicket.findFirst({ where: { id: ticketId, ...(await this.ticketReach(session)) }, select: { id: true } }))) throw new NotFoundException("Ticket not found.");
  }

  async listSupportTickets(session: SessionPayload, query: unknown) {
    assertSuperAdmin(session);
    const parsed = pageSchema.parse(query);
    const statusFilter: Prisma.SupportTicketWhereInput =
      !parsed.status || parsed.status.toLowerCase() === "active" ? { status: { notIn: ["RESOLVED", "CLOSED"] } }
      : parsed.status.toLowerCase() === "all" ? {}
      : { status: parsed.status.toUpperCase() as never };
    const where: Prisma.SupportTicketWhereInput = {
      AND: [await this.ticketReach(session)],
      ...(parsed.schoolId ? { schoolId: parsed.schoolId } : {}),
      ...statusFilter,
      ...(parsed.category ? { category: parsed.category.toUpperCase() as never } : {}),
      ...(parsed.priority ? { priority: parsed.priority.toUpperCase() as never } : {}),
      ...(parsed.assignedToId ? (parsed.assignedToId === "none" ? { assignedToId: null } : { assignedToId: parsed.assignedToId }) : {}),
      ...(parsed.sla === "breached" ? { slaDueAt: { lt: new Date() }, status: { notIn: ["RESOLVED", "CLOSED"] } } : {}),
      ...(parsed.search ? { OR: [{ subject: { contains: parsed.search, mode: "insensitive" } }, { ticketNo: { contains: parsed.search, mode: "insensitive" } }] } : {})
    };
    const [tickets, total] = await Promise.all([
      prisma.supportTicket.findMany({
        where,
        include: { school: true, assignedTo: true, createdBy: true, csatResponse: true, _count: { select: { messages: true } } },
        orderBy: [{ priority: "desc" }, { slaDueAt: "asc" }, { updatedAt: "desc" }],
        skip: (parsed.page - 1) * parsed.limit,
        take: parsed.limit
      }),
      prisma.supportTicket.count({ where })
    ]);
    return this.response(tickets.map((ticket) => ({
      id: ticket.id,
      ticketNo: ticket.ticketNo,
      schoolId: ticket.schoolId,
      schoolName: ticket.school.name,
      subject: ticket.subject,
      category: ticket.category,
      priority: ticket.priority,
      status: ticket.status,
      assignedTo: ticket.assignedTo ? `${ticket.assignedTo.firstName} ${ticket.assignedTo.lastName}` : "Unassigned",
      messageCount: ticket._count.messages,
      slaDueAt: ticket.slaDueAt?.toISOString(),
      slaBreached: Boolean(ticket.slaDueAt && ticket.slaDueAt < new Date() && !["RESOLVED", "CLOSED"].includes(ticket.status)),
      createdAt: ticket.createdAt.toISOString(),
      updatedAt: ticket.updatedAt.toISOString(),
      resolvedAt: ticket.resolvedAt?.toISOString() ?? null,
      csatScore: ticket.csatResponse?.score ?? null
    })), "Support tickets loaded", pagination(parsed.page, parsed.limit, total));
  }

  private ticketSlaHours(priority: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL") {
    if (priority === "CRITICAL") return 1;
    if (priority === "HIGH") return 4;
    if (priority === "MEDIUM") return 8;
    return 24;
  }

  async createSupportTicket(session: SessionPayload, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = supportTicketSchema.parse(payload);
    const actor = await prisma.user.findFirst({ where: { OR: [{ id: session.userId }, { email: session.email }] } });
    const ticket = await prisma.supportTicket.create({
      data: {
        schoolId: parsed.schoolId,
        createdById: actor?.id,
        assignedToId: parsed.assignedToId,
        ticketNo: `SUP-${Date.now().toString(36).toUpperCase()}`,
        subject: parsed.subject,
        description: parsed.description,
        category: parsed.category,
        priority: parsed.priority,
        status: parsed.assignedToId ? "TRIAGED" : "OPEN",
        slaDueAt: await supportDesk.slaDueAt(parsed.schoolId, parsed.priority),
        messages: { create: { authorId: actor?.id, body: parsed.description, internalOnly: false } }
      }
    });
    await this.audit(session, "CREATE", "SupportTicket", ticket.id, { subject: parsed.subject, priority: parsed.priority }, parsed.schoolId);
    return this.response({ id: ticket.id, ticketNo: ticket.ticketNo }, "Support ticket created");
  }

  async getSupportTicket(session: SessionPayload, ticketId: string) {
    assertSuperAdmin(session);
    await this.assertTicketReach(session, ticketId);
    const ticket = await prisma.supportTicket.findUnique({
      where: { id: ticketId },
      include: {
        school: { select: { id: true, name: true } },
        assignedTo: { select: { id: true, firstName: true, lastName: true } },
        createdBy: { select: { id: true, firstName: true, lastName: true } },
        messages: { include: { author: { select: { firstName: true, lastName: true } } }, orderBy: { createdAt: "asc" } },
        csatResponse: true,
        dataCorrectionRecords: { orderBy: { createdAt: "desc" } }
      }
    });
    if (!ticket) throw new NotFoundException("Support ticket not found.");
    return this.response({
      id: ticket.id,
      ticketNo: ticket.ticketNo,
      schoolId: ticket.schoolId,
      schoolName: ticket.school.name,
      subject: ticket.subject,
      description: ticket.description,
      category: ticket.category,
      priority: ticket.priority,
      status: ticket.status,
      assignedTo: ticket.assignedTo ? { id: ticket.assignedTo.id, name: `${ticket.assignedTo.firstName} ${ticket.assignedTo.lastName}` } : null,
      createdBy: ticket.createdBy ? `${ticket.createdBy.firstName} ${ticket.createdBy.lastName}` : "Unknown",
      slaDueAt: ticket.slaDueAt?.toISOString(),
      slaBreached: Boolean(ticket.slaDueAt && ticket.slaDueAt < new Date() && !["RESOLVED", "CLOSED"].includes(ticket.status)),
      resolvedAt: ticket.resolvedAt?.toISOString(),
      closedAt: ticket.closedAt?.toISOString(),
      createdAt: ticket.createdAt.toISOString(),
      messages: ticket.messages.map((m) => ({
        id: m.id,
        body: m.body,
        internalOnly: m.internalOnly,
        author: m.author ? `${m.author.firstName} ${m.author.lastName}` : "School contact",
        createdAt: m.createdAt.toISOString()
      })),
      csat: ticket.csatResponse ? { score: ticket.csatResponse.score, comment: ticket.csatResponse.comment, submittedAt: ticket.csatResponse.submittedAt.toISOString() } : null,
      dataCorrectionRecords: ticket.dataCorrectionRecords.map((r) => ({
        id: r.id,
        fieldCorrected: r.fieldCorrected,
        oldValue: r.oldValue,
        newValue: r.newValue,
        status: r.status,
        completedAt: r.completedAt?.toISOString(),
        createdAt: r.createdAt.toISOString()
      }))
    });
  }

  async addTicketMessage(session: SessionPayload, ticketId: string, payload: unknown) {
    assertSuperAdmin(session);
    await this.assertTicketReach(session, ticketId);
    const parsed = ticketMessageSchema.parse(payload);
    const ticket = await prisma.supportTicket.findUnique({ where: { id: ticketId }, include: { school: { select: { name: true } } } });
    if (!ticket) throw new NotFoundException("Support ticket not found.");
    // A saved answer stands in for the message: it is personalised with the school's name and counted as used.
    const canned = parsed.cannedResponseId ? await prisma.cannedResponse.findUnique({ where: { id: parsed.cannedResponseId } }) : null;
    if (parsed.cannedResponseId && !canned) throw new NotFoundException("That saved answer no longer exists.");
    const text = (parsed.body?.trim() || (canned ? canned.body.replaceAll("{{school}}", ticket.school.name).replaceAll("{{ticket_no}}", ticket.ticketNo) : "")).trim();
    if (text.length < 2) throw new BadRequestException("Write a message, or choose a saved answer.");
    if (canned && !parsed.body?.trim()) await prisma.cannedResponse.update({ where: { id: canned.id }, data: { usedCount: { increment: 1 } } });
    const actor = await prisma.user.findFirst({ where: { OR: [{ id: session.userId }, { email: session.email }] } });
    const message = await prisma.ticketMessage.create({ data: { ticketId, authorId: actor?.id, body: text, internalOnly: parsed.internalOnly } });
    if (!["RESOLVED", "CLOSED"].includes(ticket.status)) {
      await prisma.supportTicket.update({ where: { id: ticketId }, data: { status: parsed.internalOnly ? ticket.status : "AWAITING_SCHOOL_RESPONSE" } });
    }
    await this.audit(session, "UPDATE", "SupportTicket", ticketId, { messageId: message.id, internalOnly: parsed.internalOnly }, ticket.schoolId);
    return this.response({ id: message.id }, "Ticket message added");
  }

  async updateTicketStatus(session: SessionPayload, ticketId: string, payload: unknown) {
    assertSuperAdmin(session);
    await this.assertTicketReach(session, ticketId);
    const parsed = ticketStatusSchema.parse(payload);
    const ticket = await prisma.supportTicket.findUnique({ where: { id: ticketId }, include: { school: true } });
    if (!ticket) throw new NotFoundException("Support ticket not found.");
    if (parsed.status === "CLOSED" && ticket.category === "OTHER") throw new BadRequestException("This ticket is categorised as Other. Reclassify it before it can be closed.");

    const updated = await prisma.supportTicket.update({
      where: { id: ticketId },
      data: {
        status: parsed.status,
        resolvedAt: parsed.status === "RESOLVED" ? new Date() : ticket.resolvedAt,
        closedAt: parsed.status === "CLOSED" ? new Date() : ticket.closedAt
      }
    });

    if (parsed.status === "RESOLVED") {
      await sendNotification({
        channel: "EMAIL",
        recipient: ticket.school.ownerEmail ?? "",
        title: `Ticket ${ticket.ticketNo} resolved — how did we do?`,
        body: "Your support ticket has been marked resolved. Please rate your experience from 1 (poor) to 5 (excellent)."
      });
    }

    await this.audit(session, "UPDATE", "SupportTicket", ticketId, { status: parsed.status }, ticket.schoolId);
    return this.response({ id: updated.id, status: updated.status }, "Ticket status updated");
  }

  async assignTicket(session: SessionPayload, ticketId: string, payload: unknown) {
    assertSuperAdmin(session);
    await this.assertTicketReach(session, ticketId);
    const parsed = ticketAssignSchema.parse(payload);
    const ticket = await prisma.supportTicket.findUnique({ where: { id: ticketId } });
    if (!ticket) throw new NotFoundException("Support ticket not found.");
    const updated = await prisma.supportTicket.update({
      where: { id: ticketId },
      data: { assignedToId: parsed.assignedToId, status: ticket.status === "OPEN" ? "TRIAGED" : ticket.status }
    });
    await this.audit(session, "UPDATE", "SupportTicket", ticketId, { assignedToId: parsed.assignedToId }, ticket.schoolId);
    return this.response({ id: updated.id }, "Ticket reassigned");
  }

  async submitTicketCsat(session: SessionPayload, ticketId: string, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = ticketCsatSchema.parse(payload);
    const ticket = await prisma.supportTicket.findUnique({ where: { id: ticketId } });
    if (!ticket) throw new NotFoundException("Support ticket not found.");
    const csat = await prisma.ticketCsatResponse.upsert({
      where: { ticketId },
      create: { ticketId, score: parsed.score, comment: parsed.comment },
      update: { score: parsed.score, comment: parsed.comment, submittedAt: new Date() }
    });
    await this.audit(session, "UPDATE", "SupportTicket", ticketId, { csatScore: parsed.score }, ticket.schoolId);
    return this.response({ id: csat.id }, "CSAT response recorded");
  }

  async listCannedResponses(session: SessionPayload) {
    assertSuperAdmin(session);
    const responses = await prisma.cannedResponse.findMany({ orderBy: { category: "asc" } });
    return this.response(responses.map((r) => ({ id: r.id, category: r.category, title: r.title, body: r.body, updatedAt: r.updatedAt.toISOString() })));
  }

  async createCannedResponse(session: SessionPayload, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = cannedResponseSchema.parse(payload);
    const response = await prisma.cannedResponse.create({ data: { ...parsed, updatedById: session.userId } });
    await this.audit(session, "CREATE", "CannedResponse", response.id, { title: response.title }, null);
    return this.response({ id: response.id }, "Canned response created");
  }

  async updateCannedResponse(session: SessionPayload, responseId: string, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = cannedResponseSchema.partial().parse(payload);
    const response = await prisma.cannedResponse.update({ where: { id: responseId }, data: { ...parsed, updatedById: session.userId } });
    await this.audit(session, "UPDATE", "CannedResponse", response.id, parsed as Prisma.InputJsonValue, null);
    return this.response({ id: response.id }, "Canned response updated");
  }

  async requestDataCorrection(session: SessionPayload, ticketId: string, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = dataCorrectionRequestSchema.parse(payload);
    const ticket = await prisma.supportTicket.findUnique({ where: { id: ticketId } });
    if (!ticket) throw new NotFoundException("Support ticket not found.");
    const record = await prisma.dataCorrectionRecord.create({
      data: { ticketId, requestedById: session.userId, status: "PENDING", ...parsed }
    });
    await this.audit(session, "UPDATE", "SupportTicket", ticketId, { dataCorrectionRequested: record.id }, ticket.schoolId);
    return this.response({ id: record.id }, "Data correction requested — awaiting Super Admin approval");
  }

  async approveDataCorrection(session: SessionPayload, recordId: string) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "SUPER_ADMIN"]), "Data corrections can only be approved by Super Admin.");
    const record = await prisma.dataCorrectionRecord.findUnique({ where: { id: recordId }, include: { ticket: true } });
    if (!record) throw new NotFoundException("Data correction record not found.");
    if (record.status !== "PENDING") throw new BadRequestException("This correction has already been resolved.");
    if (!record.validatedAt) throw new BadRequestException("Operations has not validated this request yet. Validate the evidence the school supplied first.");
    const updated = await prisma.dataCorrectionRecord.update({
      where: { id: recordId },
      data: { status: "COMPLETED", approvedById: session.userId, completedAt: new Date() }
    });
    await this.audit(session, "UPDATE", "DataCorrectionRecord", record.id, { fieldCorrected: record.fieldCorrected, oldValue: record.oldValue, newValue: record.newValue }, record.ticket.schoolId);
    await supportDesk.notifySchoolOfCorrection(record.id).catch(() => undefined);
    return this.response({ id: updated.id, status: updated.status }, "Data correction approved and logged");
  }

  async rejectDataCorrection(session: SessionPayload, recordId: string, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "SUPER_ADMIN"]), "Data corrections can only be rejected by Super Admin.");
    const parsed = rejectDataCorrectionSchema.parse(payload);
    const record = await prisma.dataCorrectionRecord.findUnique({ where: { id: recordId }, include: { ticket: true } });
    if (!record) throw new NotFoundException("Data correction record not found.");
    if (record.status !== "PENDING") throw new BadRequestException("This correction has already been resolved.");
    const updated = await prisma.dataCorrectionRecord.update({
      where: { id: recordId },
      data: { status: "REJECTED", approvedById: session.userId, completedAt: new Date() }
    });
    await this.audit(session, "UPDATE", "DataCorrectionRecord", record.id, { fieldCorrected: record.fieldCorrected, reason: parsed.reason }, record.ticket.schoolId);
    return this.response({ id: updated.id, status: updated.status }, "Data correction rejected");
  }

  async listDataCorrections(session: SessionPayload) {
    assertSuperAdmin(session);
    const records = await prisma.dataCorrectionRecord.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        ticket: { select: { id: true, ticketNo: true, subject: true, school: { select: { id: true, name: true } } } },
        requestedBy: { select: { firstName: true, lastName: true } },
        approvedBy: { select: { firstName: true, lastName: true } }
      }
    });
    return this.response(
      records.map((record) => ({
        validatedAt: record.validatedAt?.toISOString() ?? null,
        id: record.id,
        ticketId: record.ticket.id,
        ticketNo: record.ticket.ticketNo,
        schoolName: record.ticket.school?.name ?? "Unknown school",
        fieldCorrected: record.fieldCorrected,
        oldValue: record.oldValue,
        newValue: record.newValue,
        status: record.status,
        requestedBy: record.requestedBy ? `${record.requestedBy.firstName} ${record.requestedBy.lastName}` : null,
        approvedBy: record.approvedBy ? `${record.approvedBy.firstName} ${record.approvedBy.lastName}` : null,
        createdAt: record.createdAt.toISOString(),
        completedAt: record.completedAt?.toISOString() ?? null
      })),
      "Data correction requests loaded"
    );
  }

  /** Share of API requests over the last 30 days that did not fail on our side (status under 500). Counted, not sampled. */
  private async uptime30d(): Promise<number | null> {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const [total, failed] = await Promise.all([
      prisma.apiUsageLog.count({ where: { createdAt: { gte: since } } }),
      prisma.apiUsageLog.count({ where: { createdAt: { gte: since }, status: { gte: 500 } } })
    ]);
    return total ? Math.round(((total - failed) / total) * 10000) / 100 : null;
  }

  async ticketAnalytics(session: SessionPayload) {
    assertSuperAdmin(session);
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const mine = await this.ticketReach(session);
    const [totalOpened, resolvedTickets, categoryBreakdown, agentGroups, csatResponses] = await Promise.all([
      prisma.supportTicket.count({ where: { ...mine, createdAt: { gte: thirtyDaysAgo } } }),
      prisma.supportTicket.findMany({ where: { ...mine, resolvedAt: { gte: thirtyDaysAgo, not: null } }, select: { createdAt: true, resolvedAt: true, slaDueAt: true, priority: true, assignedToId: true, category: true } }),
      prisma.supportTicket.groupBy({ by: ["category"], where: { ...mine, createdAt: { gte: thirtyDaysAgo } }, _count: { category: true } }),
      prisma.supportTicket.groupBy({ by: ["assignedToId"], where: { ...mine, createdAt: { gte: thirtyDaysAgo }, assignedToId: { not: null } }, _count: { assignedToId: true } }),
      prisma.ticketCsatResponse.findMany({ where: { submittedAt: { gte: thirtyDaysAgo }, ticket: mine }, include: { ticket: { select: { assignedToId: true } } } })
    ]);

    const resolvedWithinSla = resolvedTickets.filter((t) => !t.slaDueAt || (t.resolvedAt && t.resolvedAt <= t.slaDueAt)).length;
    const avgResolutionByPriority: Record<string, number> = {};
    for (const priority of ["LOW", "MEDIUM", "HIGH", "CRITICAL"]) {
      const group = resolvedTickets.filter((t) => t.priority === priority);
      avgResolutionByPriority[priority] = group.length
        ? Math.round((group.reduce((sum, t) => sum + (t.resolvedAt!.getTime() - t.createdAt.getTime()), 0) / group.length / (60 * 60 * 1000)) * 10) / 10
        : 0;
    }

    const agentIds = agentGroups.map((g) => g.assignedToId).filter((id): id is string => Boolean(id));
    const agents = agentIds.length ? await prisma.user.findMany({ where: { id: { in: agentIds } }, select: { id: true, firstName: true, lastName: true } }) : [];
    const csatByAgent = new Map<string, number[]>();
    for (const csat of csatResponses) {
      if (!csat.ticket.assignedToId) continue;
      const list = csatByAgent.get(csat.ticket.assignedToId) ?? [];
      list.push(csat.score);
      csatByAgent.set(csat.ticket.assignedToId, list);
    }

    return this.response({
      totalOpened,
      totalResolved: resolvedTickets.length,
      resolvedWithinSla,
      avgResolutionByPriority,
      categoryBreakdown: categoryBreakdown.map((c) => ({ category: c.category, count: c._count.category })),
      perAgent: agentGroups.map((g) => {
        const agent = agents.find((a) => a.id === g.assignedToId);
        const scores = csatByAgent.get(g.assignedToId!) ?? [];
        return {
          agentId: g.assignedToId,
          agentName: agent ? `${agent.firstName} ${agent.lastName}` : "Unknown",
          ticketsHandled: g._count.assignedToId,
          avgCsat: scores.length ? Math.round((scores.reduce((sum, s) => sum + s, 0) / scores.length) * 10) / 10 : null
        };
      })
    });
  }

  async listFeatureFlags(session: SessionPayload) {
    assertAnyPlatformRole(session, technicalRoles, "Feature flags are restricted to platform owner, admin, and technical admin roles.");
    return this.response(await plansFeatures.listFlags());
  }

  async createFeatureFlag(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, technicalRoles, "Feature flag changes are restricted to technical platform roles.");
    return this.response(await plansFeatures.createFlag(session, payload), "Feature flag created");
  }

  async updateFeatureFlagRollout(session: SessionPayload, flagId: string, payload: unknown) {
    assertAnyPlatformRole(session, technicalRoles, "Feature flag rollout changes are restricted to CTO, Product Lead, and Super Admin.");
    return this.response(await plansFeatures.advanceFlag(session, flagId, payload), "Rollout updated");
  }

  async rollbackFeatureFlag(session: SessionPayload, flagId: string) {
    assertAnyPlatformRole(session, technicalRoles, "Feature flag rollback is restricted to CTO, Product Lead, and Super Admin.");
    return this.response(await plansFeatures.rollbackFlag(session, flagId, { reason: "Instant rollback" }), "Feature disabled platform-wide (instant rollback)");
  }

  async listTierFeatures(session: SessionPayload) {
    assertSuperAdmin(session);
    const features = await prisma.tierFeature.findMany({ orderBy: [{ module: "asc" }, { name: "asc" }] });
    return this.response(features.map((f) => ({
      id: f.id,
      name: f.name,
      module: f.module,
      starterAccess: f.starterAccess,
      standardAccess: f.standardAccess,
      eliteAccess: f.eliteAccess
    })));
  }

  async upsertTierFeature(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, technicalRoles, "Editing the tier-feature matrix is restricted to CTO, Product Lead, and Super Admin.");
    const parsed = tierFeatureSchema.parse(payload);
    const feature = await prisma.tierFeature.upsert({
      where: { name: parsed.name },
      create: parsed,
      update: { module: parsed.module, starterAccess: parsed.starterAccess, standardAccess: parsed.standardAccess, eliteAccess: parsed.eliteAccess }
    });
    await this.audit(session, "UPDATE", "TierFeature", feature.id, parsed as Prisma.InputJsonValue, null);
    return this.response({ id: feature.id }, "Tier-feature matrix updated");
  }

  async listFeatureOverrides(session: SessionPayload) {
    assertSuperAdmin(session);
    const overrides = await prisma.platformFeatureFlagOverride.findMany({
      include: { flag: { select: { name: true, key: true } }, school: { select: { name: true } }, requestedBy: true, approvedBy: true },
      orderBy: { createdAt: "desc" }
    });
    return this.response(overrides.map((o) => ({
      id: o.id,
      flagName: o.flag.name,
      flagKey: o.flag.key,
      schoolId: o.schoolId,
      schoolName: o.school.name,
      overrideStatus: o.overrideStatus,
      status: o.status,
      reason: o.reason,
      expiryDate: o.expiryDate?.toISOString(),
      requestedBy: o.requestedBy ? `${o.requestedBy.firstName} ${o.requestedBy.lastName}` : "Unknown",
      approvedBy: o.approvedBy ? `${o.approvedBy.firstName} ${o.approvedBy.lastName}` : null,
      createdAt: o.createdAt.toISOString()
    })));
  }

  async requestFeatureOverride(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>([...salesRoles, ...technicalRoles]), "Requesting a feature override is restricted to sales and above.");
    const parsed = featureOverrideRequestSchema.parse(payload);
    if (parsed.expiryDate <= new Date()) throw new BadRequestException("Override expiry date must be in the future.");
    const override = await prisma.platformFeatureFlagOverride.upsert({
      where: { flagId_schoolId: { flagId: parsed.flagId, schoolId: parsed.schoolId } },
      create: { flagId: parsed.flagId, schoolId: parsed.schoolId, overrideStatus: parsed.overrideStatus, reason: parsed.reason, expiryDate: parsed.expiryDate, status: "PENDING", requestedById: session.userId, enabled: parsed.overrideStatus === "GRANTED" },
      update: { overrideStatus: parsed.overrideStatus, reason: parsed.reason, expiryDate: parsed.expiryDate, status: "PENDING", requestedById: session.userId, approvedById: null, enabled: parsed.overrideStatus === "GRANTED" }
    });
    await this.audit(session, "UPDATE", "PlatformFeatureFlagOverride", override.id, { schoolId: parsed.schoolId, flagId: parsed.flagId, requested: true }, parsed.schoolId);
    return this.response({ id: override.id, status: override.status }, "Feature override requested — awaiting Product Lead approval");
  }

  async approveFeatureOverride(session: SessionPayload, overrideId: string) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "DEVELOPER", "SUPER_ADMIN"]), "Approving overrides is restricted to Product Lead and Super Admin.");
    const override = await prisma.platformFeatureFlagOverride.findUnique({ where: { id: overrideId } });
    if (!override) throw new NotFoundException("Override request not found.");
    if (override.status !== "PENDING") throw new BadRequestException("This override has already been resolved.");
    const updated = await prisma.platformFeatureFlagOverride.update({
      where: { id: overrideId },
      data: { status: "APPROVED", approvedById: session.userId }
    });
    await this.audit(session, "UPDATE", "PlatformFeatureFlagOverride", updated.id, { approved: true }, override.schoolId);
    return this.response({ id: updated.id, status: updated.status }, "Feature override approved");
  }

  async listBrandingAssets(session: SessionPayload) {
    assertSuperAdmin(session);
    const assets = await prisma.brandingAsset.findMany({ include: { school: { select: { name: true } }, approvedBy: true }, orderBy: { createdAt: "desc" } });
    // Applied branding is only right while the school's plan (or an approved exception, or its free trial) still includes it; the queue says when it no longer does.
    const rights = new Map<string, { allowed: boolean; why: string }>();
    for (const schoolId of new Set(assets.map((a) => a.schoolId))) rights.set(schoolId, await plansFeatures.entitled(schoolId, "branding.custom"));
    return this.response(assets.map((a) => ({
      id: a.id,
      schoolId: a.schoolId,
      schoolName: a.school.name,
      entitled: rights.get(a.schoolId)?.allowed ?? false,
      entitledWhy: rights.get(a.schoolId)?.why ?? "",
      logoUrl: a.logoUrl,
      primaryColour: a.primaryColour,
      secondaryColour: a.secondaryColour,
      status: a.status,
      appliedTo: a.appliedTo,
      appliedAt: a.appliedAt?.toISOString(),
      approvedBy: a.approvedBy ? `${a.approvedBy.firstName} ${a.approvedBy.lastName}` : null,
      createdAt: a.createdAt.toISOString()
    })));
  }

  async submitBrandingAsset(session: SessionPayload, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = brandingAssetSchema.parse(payload);
    const school = await prisma.school.findFirst({ where: { id: parsed.schoolId, deletedAt: null } });
    if (!school) throw new NotFoundException("School not found.");
    await plansFeatures.require(school.id, "branding.custom");
    const asset = await prisma.brandingAsset.create({ data: { ...parsed, status: "PENDING" } });
    await this.audit(session, "CREATE", "BrandingAsset", asset.id, { schoolId: parsed.schoolId }, parsed.schoolId);
    return this.response({ id: asset.id }, "Branding asset submitted for review");
  }

  async approveBrandingAsset(session: SessionPayload, assetId: string) {
    assertSuperAdmin(session);
    const asset = await prisma.brandingAsset.findUnique({ where: { id: assetId } });
    if (!asset) throw new NotFoundException("Branding asset not found.");
    const updated = await prisma.brandingAsset.update({ where: { id: assetId }, data: { status: "APPROVED", approvedById: session.userId } });
    await this.audit(session, "APPROVE", "BrandingAsset", updated.id, {}, asset.schoolId);
    return this.response({ id: updated.id, status: updated.status }, "Branding asset approved");
  }

  async applyBrandingAsset(session: SessionPayload, assetId: string) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "SUPER_ADMIN"]), "Applying branding to a live account requires Super Admin confirmation.");
    const asset = await prisma.brandingAsset.findUnique({ where: { id: assetId } });
    if (!asset) throw new NotFoundException("Branding asset not found.");
    if (asset.status !== "APPROVED") throw new BadRequestException("Branding must be reviewed and approved before it can be applied.");
    await plansFeatures.require(asset.schoolId, "branding.custom");
    await prisma.$transaction([
      prisma.school.update({ where: { id: asset.schoolId }, data: { logoUrl: asset.logoUrl ?? undefined, primaryColor: asset.primaryColour, secondaryColor: asset.secondaryColour } }),
      prisma.brandingAsset.update({ where: { id: assetId }, data: { status: "APPLIED", appliedAt: new Date() } })
    ]);
    await this.audit(session, "UPDATE", "BrandingAsset", asset.id, { applied: true }, asset.schoolId);
    return this.response({ id: asset.id, status: "APPLIED" }, "Branding applied to the school's live account");
  }

  /**
   * Branding the plan does not include must stop reaching report cards and receipts. Withdrawing marks the asset withdrawn and puts the school's
   * colours back to the platform's own; the school's logo is its identity, not a plan feature, so it stays. The reason is kept.
   */
  async withdrawBrandingAsset(session: SessionPayload, assetId: string, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "SUPER_ADMIN"]), "Withdrawing branding from a live account requires Super Admin confirmation.");
    const { reason } = z.object({ reason: z.string().trim().min(10, "Say why, in at least a sentence, so the school can be told.") }).parse(payload ?? {});
    const asset = await prisma.brandingAsset.findUnique({ where: { id: assetId } });
    if (!asset) throw new NotFoundException("Branding asset not found.");
    if (asset.status !== "APPLIED") throw new BadRequestException("Only branding that is applied can be withdrawn.");
    const school = await prisma.school.findUnique({ where: { id: asset.schoolId }, select: { primaryColor: true, secondaryColor: true } });
    const sameColours = school?.primaryColor === asset.primaryColour && school?.secondaryColor === asset.secondaryColour;
    await prisma.$transaction([
      prisma.brandingAsset.update({ where: { id: assetId }, data: { status: "WITHDRAWN" } }),
      ...(sameColours ? [prisma.school.update({ where: { id: asset.schoolId }, data: { primaryColor: null, secondaryColor: null } })] : [])
    ]);
    await this.audit(session, "UPDATE", "BrandingAsset", asset.id, { withdrawn: true, reason, coloursReset: sameColours }, asset.schoolId);
    return this.response({ id: asset.id, status: "WITHDRAWN" }, sameColours ? "Branding withdrawn; the school's colours are back to the platform's own" : "Branding withdrawn");
  }

  async listCommunications(session: SessionPayload) {
    assertSuperAdmin(session);
    const [announcements, maintenance] = await Promise.all([
      prisma.platformAnnouncement.findMany({ include: { _count: { select: { views: true } } }, orderBy: { createdAt: "desc" }, take: 100 }),
      prisma.maintenanceWindow.findMany({ orderBy: { startsAt: "desc" }, take: 20 })
    ]);
    return this.response({ announcements, maintenance });
  }

  async createAnnouncement(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "PLATFORM_ADMIN", "SALES_MANAGER", "DEVELOPER", "SUPER_ADMIN"]));
    const parsed = announcementSchema.parse(payload);
    const actor = await prisma.user.findFirst({ where: { OR: [{ id: session.userId }, { email: session.email }] } });
    const announcement = await prisma.platformAnnouncement.create({
      data: {
        title: parsed.title,
        body: parsed.body,
        type: parsed.type,
        target: parsed.target as Prisma.InputJsonValue,
        scheduledAt: parsed.scheduledAt,
        expiresAt: parsed.expiresAt,
        publishedAt: parsed.scheduledAt ? undefined : new Date(),
        ...(actor ? { author: { connect: { id: actor.id } } } : {})
      }
    });
    await this.audit(session, "CREATE", "PlatformAnnouncement", announcement.id, { title: parsed.title, type: parsed.type }, null);
    return this.response({ id: announcement.id }, "Announcement created");
  }

  async listCrm(session: SessionPayload) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "PLATFORM_ADMIN", "SALES_MANAGER", "SUPPORT_AGENT", "SUPER_ADMIN"]));
    const [schools, interactions, leads, nps] = await Promise.all([
      prisma.school.findMany({ where: { deletedAt: null }, include: { accountManager: true, _count: { select: { supportTickets: true, crmInteractions: true } } }, orderBy: { healthScore: "asc" }, take: 50 }),
      // Only what the page shows of the people and schools around a record: a whole user row carries a password hash and a two-step secret.
      prisma.crmInteraction.findMany({ include: { school: { select: { id: true, name: true } }, createdBy: { select: { id: true, firstName: true, lastName: true } } }, orderBy: { createdAt: "desc" }, take: 50 }),
      prisma.lead.findMany({ include: { assignedTo: { select: { id: true, firstName: true, lastName: true } } }, orderBy: { updatedAt: "desc" }, take: 100 }),
      prisma.npsResponse.findMany({ include: { school: { select: { id: true, name: true } } }, orderBy: { createdAt: "desc" }, take: 50 })
    ]);
    return this.response({
      accounts: schools.map((school) => ({
        id: school.id,
        name: school.name,
        plan: school.plan,
        status: school.status,
        healthScore: school.healthScore,
        accountManager: school.accountManager ? `${school.accountManager.firstName} ${school.accountManager.lastName}` : "Unassigned",
        supportTickets: school._count.supportTickets,
        interactions: school._count.crmInteractions,
        nextBillingAt: school.nextBillingAt?.toISOString()
      })),
      interactions,
      // Money held as an exact decimal travels as text; the page adds these up, so they leave here as numbers.
      leads: leads.map((lead) => ({ ...lead, estimatedMrr: Number(lead.estimatedMrr) })),
      nps
    });
  }

  async createCrmInteraction(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "PLATFORM_ADMIN", "SALES_MANAGER", "SUPPORT_AGENT", "SUPER_ADMIN"]));
    const parsed = crmInteractionSchema.parse(payload);
    const actor = await prisma.user.findFirst({ where: { OR: [{ id: session.userId }, { email: session.email }] } });
    const interaction = await prisma.crmInteraction.create({ data: { ...parsed, createdById: actor?.id } });
    await this.audit(session, "CREATE", "CrmInteraction", interaction.id, { schoolId: parsed.schoolId, type: parsed.type }, parsed.schoolId);
    return this.response({ id: interaction.id }, "CRM interaction logged");
  }

  async createLead(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, salesRoles, "Lead management is restricted to owner, platform admin, and sales roles.");
    const parsed = leadSchema.parse(payload);
    const lead = await prisma.lead.create({ data: parsed as Prisma.LeadCreateInput });
    await this.audit(session, "CREATE", "Lead", lead.id, { prospectName: parsed.prospectName, stage: parsed.stage }, null);
    return this.response({ id: lead.id }, "Lead created");
  }

  async updateLeadStage(session: SessionPayload, leadId: string, payload: unknown) {
    assertAnyPlatformRole(session, salesRoles, "Lead management is restricted to owner, platform admin, and sales roles.");
    const parsed = leadStageUpdateSchema.parse(payload);
    if (parsed.stage === "WON" && !parsed.wonReason) throw new BadRequestException("A reason is required when marking a lead Won.");
    if (parsed.stage === "LOST" && !parsed.lostReason) throw new BadRequestException("A reason is required when marking a lead Lost.");
    const lead = await prisma.lead.update({
      where: { id: leadId },
      data: { stage: parsed.stage, wonReason: parsed.wonReason, lostReason: parsed.lostReason }
    });
    await this.audit(session, "UPDATE", "Lead", lead.id, { stage: parsed.stage }, null);
    return this.response({ id: lead.id, stage: lead.stage }, "Lead stage updated");
  }

  async securityOverview(session: SessionPayload) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "PLATFORM_ADMIN", "DEVELOPER", "SUPPORT_AGENT", "SUPER_ADMIN"]));
    const platformRoleList = [...technicalRoles, "SUPPORT_AGENT", "SALES_MANAGER", "FINANCE_MANAGER"] as UserRole[];
    const [sessions, attempts, privacy, backups, systemLogs, incidents, platformAccountCount, mfaEnabledCount] = await Promise.all([
      // A sign-in left idle past the platform limit has ended in effect, so it is not listed as live (BA-026).
      prisma.platformSession.findMany({ where: { revokedAt: null, expiresAt: { gt: new Date() }, lastActivityAt: { gte: new Date(Date.now() - PLATFORM_IDLE_MINUTES * 60_000) } }, include: { user: true, school: true }, orderBy: { lastActivityAt: "desc" }, take: 50 }),
      prisma.loginAttempt.findMany({ include: { school: true }, orderBy: { createdAt: "desc" }, take: 50 }),
      prisma.dataPrivacyRequest.findMany({ include: { school: true, handledBy: true }, orderBy: { createdAt: "desc" }, take: 50 }),
      prisma.backupRecord.findMany({ include: { school: { select: { id: true, name: true } } }, orderBy: { startedAt: "desc" }, take: 20 }),
      prisma.systemLog.findMany({ orderBy: { createdAt: "desc" }, take: 50 }),
      prisma.securityIncident.findMany({ include: { reportedBy: true, resolvedBy: true }, orderBy: { detectedAt: "desc" }, take: 50 }),
      prisma.user.count({ where: { role: { in: platformRoleList }, deletedAt: null, isActive: true } }),
      prisma.user.count({ where: { role: { in: platformRoleList }, deletedAt: null, isActive: true, mfaEnabled: true } })
    ]);
    return this.response({
      mfaCoverage: { enabled: mfaEnabledCount, total: platformAccountCount },
      sessions: sessions.map((s) => ({
        id: s.id,
        user: s.user ? { firstName: s.user.firstName, lastName: s.user.lastName, email: s.user.email, role: s.user.role } : null,
        school: s.school ? { name: s.school.name } : null,
        ipAddress: s.ipAddress,
        device: s.device,
        lastActivityAt: s.lastActivityAt.toISOString()
      })),
      attempts: attempts.map((a) => ({
        id: a.id,
        email: a.email,
        status: a.success ? "SUCCESS" : "FAILED",
        ipAddress: a.ipAddress,
        device: a.device,
        location: a.location,
        newDevice: a.newDevice,
        failureReason: a.reason,
        school: a.school ? { name: a.school.name } : null,
        createdAt: a.createdAt.toISOString()
      })),
      privacy: privacy.map((p) => ({
        id: p.id,
        type: p.type,
        status: p.status,
        subject: p.subject,
        confirmationHash: p.confirmationHash,
        completedAt: p.completedAt?.toISOString(),
        school: p.school ? { name: p.school.name } : null,
        direct: Boolean(p.details?.startsWith("Direct request.")),
        createdAt: p.createdAt.toISOString()
      })),
      backups,
      systemLogs,
      incidents: incidents.map((i) => ({
        id: i.id,
        type: i.type,
        severity: i.severity,
        status: i.status,
        description: i.description,
        detectedAt: i.detectedAt.toISOString(),
        resolvedAt: i.resolvedAt?.toISOString(),
        postIncidentNotes: i.postIncidentNotes,
        containedAt: i.containedAt?.toISOString() ?? null,
        containment: i.containment,
        assessment: i.assessment,
        affectedSchoolIds: i.affectedSchoolIds,
        regulatorNotifiedAt: i.regulatorNotifiedAt?.toISOString() ?? null,
        regulatorReference: i.regulatorReference,
        schoolsNotifiedAt: i.schoolsNotifiedAt?.toISOString() ?? null,
        schoolsNotifiedCount: i.schoolsNotifiedCount,
        reportedBy: i.reportedBy ? `${i.reportedBy.firstName} ${i.reportedBy.lastName}` : "System",
        resolvedBy: i.resolvedBy ? `${i.resolvedBy.firstName} ${i.resolvedBy.lastName}` : null
      }))
    });
  }

  async revokeSession(session: SessionPayload, sessionId: string) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "PLATFORM_ADMIN", "DEVELOPER", "SUPER_ADMIN"]));
    const target = await prisma.platformSession.findUnique({ where: { id: sessionId } });
    if (!target) throw new NotFoundException("Session not found.");
    if (target.revokedAt) throw new BadRequestException("This session has already been revoked.");
    await prisma.platformSession.update({ where: { id: sessionId }, data: { revokedAt: new Date() } });
    forgetAccountState(target.userId);
    await this.audit(session, "UPDATE", "PlatformSession", sessionId, { forcedLogout: true }, target.schoolId ?? null);
    return this.response({ id: sessionId }, "Session revoked — the user has been logged out");
  }

  async createPrivacyRequest(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "PLATFORM_ADMIN", "DEVELOPER", "SUPER_ADMIN"]));
    const parsed = privacyRequestSchema.parse(payload);
    const request = await prisma.dataPrivacyRequest.create({ data: parsed });
    await this.audit(session, "CREATE", "DataPrivacyRequest", request.id, { type: parsed.type, subject: parsed.subject }, parsed.schoolId ?? null);
    return this.response({ id: request.id }, "Privacy request created");
  }

  async updatePrivacyRequestStatus(session: SessionPayload, requestId: string, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "PLATFORM_ADMIN", "SUPER_ADMIN"]));
    const parsed = privacyStatusSchema.parse(payload);
    if (parsed.status === "REJECTED" && (parsed.reason ?? "").length < 10) {
      throw new BadRequestException("Say why this request is being rejected (at least a sentence), so the person and the regulator can be told.");
    }
    const before = parsed.status === "REJECTED" ? await prisma.dataPrivacyRequest.findUnique({ where: { id: requestId }, select: { details: true } }) : null;
    const request = await prisma.dataPrivacyRequest.update({
      where: { id: requestId },
      data: {
        status: parsed.status,
        handledById: session.userId,
        resolvedAt: parsed.status === "REJECTED" ? new Date() : undefined,
        // The reason stays with the request, under what the person wrote.
        ...(parsed.status === "REJECTED" ? { details: `${before?.details ? `${before.details}\n\n` : ""}Rejected ${new Date().toISOString().slice(0, 10)}: ${parsed.reason}` } : {})
      }
    });
    await this.audit(session, "UPDATE", "DataPrivacyRequest", request.id, { status: parsed.status, ...(parsed.status === "REJECTED" ? { reason: parsed.reason } : {}) }, request.schoolId);
    return this.response({ id: request.id, status: request.status }, "Privacy request updated");
  }

  async completeDataDeletion(session: SessionPayload, requestId: string) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "SUPER_ADMIN"]), "Only Super Admin can confirm a data deletion.");
    const request = await prisma.dataPrivacyRequest.findUnique({ where: { id: requestId } });
    if (!request) throw new NotFoundException("Data privacy request not found.");
    if (request.type !== "ERASURE") throw new BadRequestException("Only erasure (data deletion) requests can be completed this way.");
    if (request.status === "COMPLETED") throw new BadRequestException("This deletion has already been completed.");

    const completedAt = new Date();
    const confirmationHash = createHash("sha256")
      .update(`${request.id}:${request.schoolId ?? "platform"}:${completedAt.toISOString()}:${session.userId}`)
      .digest("hex");

    const updated = await prisma.dataPrivacyRequest.update({
      where: { id: requestId },
      data: { status: "COMPLETED", completedById: session.userId, completedAt, dataExportedAt: request.dataExportedAt ?? completedAt, confirmationHash }
    });
    await this.audit(session, "DELETE", "DataPrivacyRequest", request.id, { ndpcCompletion: true, confirmationHash }, request.schoolId);
    return this.response({ id: updated.id, status: updated.status, confirmationHash }, "Data deletion completed and logged for NDPC compliance");
  }

  async complianceReport(session: SessionPayload) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "PLATFORM_ADMIN", "SUPER_ADMIN"]));
    const requests = await prisma.dataPrivacyRequest.findMany({ where: { type: "ERASURE" }, include: { school: true, completedBy: true }, orderBy: { createdAt: "desc" } });
    const byStatus = requests.reduce((acc, r) => { acc[r.status] = (acc[r.status] ?? 0) + 1; return acc; }, {} as Record<string, number>);
    return this.response({
      totalDeletionRequests: requests.length,
      byStatus,
      completed: requests.filter((r) => r.status === "COMPLETED").map((r) => ({
        id: r.id,
        schoolName: r.school?.name ?? "Platform",
        subject: r.subject,
        completedBy: r.completedBy ? `${r.completedBy.firstName} ${r.completedBy.lastName}` : "Unknown",
        completedAt: r.completedAt?.toISOString(),
        confirmationHash: r.confirmationHash
      })),
      all: requests.map((r) => ({
        id: r.id,
        schoolName: r.school?.name ?? "Platform",
        subject: r.subject,
        status: r.status,
        createdAt: r.createdAt.toISOString(),
        completedBy: r.completedBy ? `${r.completedBy.firstName} ${r.completedBy.lastName}` : null,
        completedAt: r.completedAt?.toISOString() ?? null,
        confirmationHash: r.confirmationHash
      }))
    });
  }

  async listSecurityIncidents(session: SessionPayload) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "DEVELOPER", "SUPER_ADMIN"]), "Security incident management is restricted to CTO and Super Admin.");
    const incidents = await prisma.securityIncident.findMany({ include: { reportedBy: true, resolvedBy: true }, orderBy: { detectedAt: "desc" } });
    return this.response(incidents.map((i) => ({
      id: i.id,
      type: i.type,
      severity: i.severity,
      status: i.status,
      description: i.description,
      detectedAt: i.detectedAt.toISOString(),
      resolvedAt: i.resolvedAt?.toISOString(),
      postIncidentNotes: i.postIncidentNotes,
      containedAt: i.containedAt?.toISOString() ?? null,
      containment: i.containment,
      assessment: i.assessment,
      affectedSchoolIds: i.affectedSchoolIds,
      regulatorNotifiedAt: i.regulatorNotifiedAt?.toISOString() ?? null,
      regulatorReference: i.regulatorReference,
      schoolsNotifiedAt: i.schoolsNotifiedAt?.toISOString() ?? null,
      schoolsNotifiedCount: i.schoolsNotifiedCount,
      reportedBy: i.reportedBy ? `${i.reportedBy.firstName} ${i.reportedBy.lastName}` : "System",
      resolvedBy: i.resolvedBy ? `${i.resolvedBy.firstName} ${i.resolvedBy.lastName}` : null
    })));
  }

  async createSecurityIncident(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "DEVELOPER", "SUPER_ADMIN"]), "Security incident management is restricted to CTO and Super Admin.");
    const parsed = securityIncidentSchema.parse(payload);
    const incident = await prisma.securityIncident.create({ data: { ...parsed, status: "DETECTED", reportedById: session.userId } });
    await this.audit(session, "CREATE", "SecurityIncident", incident.id, { type: parsed.type, severity: parsed.severity }, null);
    return this.response({ id: incident.id }, "Security incident logged");
  }

  async updateSecurityIncident(session: SessionPayload, incidentId: string, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "DEVELOPER", "SUPER_ADMIN"]), "Security incident management is restricted to CTO and Super Admin.");
    const parsed = securityIncidentUpdateSchema.parse(payload);
    if (parsed.status === "RESOLVED" && !parsed.postIncidentNotes) {
      throw new BadRequestException("A post-incident note (root cause, actions, prevention) is required to resolve an incident.");
    }
    const incident = await prisma.securityIncident.update({
      where: { id: incidentId },
      data: {
        status: parsed.status,
        postIncidentNotes: parsed.postIncidentNotes,
        resolvedById: parsed.status === "RESOLVED" ? session.userId : undefined,
        resolvedAt: parsed.status === "RESOLVED" ? new Date() : undefined
      }
    });
    await this.audit(session, "UPDATE", "SecurityIncident", incident.id, { status: parsed.status }, null);
    return this.response({ id: incident.id, status: incident.status }, "Security incident updated");
  }

  async listPlans(session: SessionPayload) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "PLATFORM_ADMIN", "SALES_MANAGER", "FINANCE_MANAGER", "SUPER_ADMIN"]));
    const [plans, schoolsByPlan] = await Promise.all([
      prisma.platformSubscriptionPlan.findMany({ orderBy: { monthlyPrice: "asc" } }),
      // A teacher's own free workspace is not a school on a plan: counting it read "5 accounts" for 4 schools (BA-004).
      prisma.school.groupBy({ by: ["plan"], where: { deletedAt: null, isPersonalWorkspace: false }, _count: true })
    ]);
    const subscriberCounts = new Map(schoolsByPlan.map((row) => [row.plan, row._count]));
    // One price model: a plan is sold per child per term, at its tier's rate; revenue is what the paying schools on it pay for a term.
    const values = await getSchoolValues();
    const onPlans = await prisma.school.findMany({ where: { deletedAt: null }, select: { id: true, plan: true, status: true, billingStatus: true } });
    const revenueOf = new Map<string, number>();
    for (const school of onPlans) revenueOf.set(school.plan, (revenueOf.get(school.plan) ?? 0) + values.of(school));
    // Prices are money held as exact decimals, which travel as text; the page does sums with them, so they leave here as numbers.
    /*
     * The rate comes from the published list, not from the plan's own `monthlyPrice` column and not from a tier
     * map that could not tell two plans apart. A retired plan has no published rate: the schools on it keep what
     * they were given, which lives on the school's own subscription row, so there is nothing to quote (BA-003).
     */
    return this.response(
      plans.map((plan) => {
        const published = publishedPlan(plan.plan);
        return {
          ...plan,
          monthlyPrice: Number(plan.monthlyPrice),
          annualPrice: Number(plan.annualPrice),
          subscriberCount: subscriberCounts.get(plan.plan) ?? 0,
          termRate: published ? TIERS[published.tier].rate : null,
          termTier: published ? TIERS[published.tier].name : null,
          published: Boolean(published),
          termRevenue: Math.round((revenueOf.get(plan.plan) ?? 0) * 100) / 100
        };
      })
    );
  }

  async createPlan(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "SUPER_ADMIN"]));
    const parsed = planCreateSchema.parse(payload);
    const lifecycle = parsed.lifecycle ?? "ACTIVE";
    const plan = await prisma.platformSubscriptionPlan.create({ data: { ...parsed, lifecycle, isActive: lifecycle === "ACTIVE" } as Prisma.PlatformSubscriptionPlanCreateInput });
    await this.audit(session, "CREATE", "PlatformSubscriptionPlan", plan.id, { slug: parsed.slug, monthlyPrice: parsed.monthlyPrice, lifecycle }, null);
    return this.response({ id: plan.id }, "Subscription plan created");
  }

  async updatePlan(session: SessionPayload, planId: string, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "SUPER_ADMIN"]));
    const parsed = planConfigUpdateSchema.parse(payload);
    if (Object.keys(parsed).length === 0) {
      throw new BadRequestException("Provide at least one plan field to update.");
    }

    const existing = await prisma.platformSubscriptionPlan.findUnique({ where: { id: planId } });
    if (!existing) throw new NotFoundException("Subscription plan not found.");

    if (parsed.slug && parsed.slug !== existing.slug) {
      const duplicate = await prisma.platformSubscriptionPlan.findFirst({
        where: { slug: parsed.slug, id: { not: planId } },
        select: { id: true }
      });
      if (duplicate) throw new BadRequestException("Plan slug is already in use.");
    }

    const priceChanging = (parsed.monthlyPrice !== undefined && parsed.monthlyPrice !== Number(existing.monthlyPrice)) || (parsed.annualPrice !== undefined && parsed.annualPrice !== Number(existing.annualPrice));
    if (priceChanging) {
      const onPlan = await prisma.school.count({ where: { deletedAt: null, plan: existing.plan } });
      if (onPlan > 0) throw new BadRequestException(`${onPlan} school${onPlan === 1 ? " is" : "s are"} on this plan, so its price cannot be edited in place. Use “Schedule a price change” — it tells them and waits out the 30 days' notice.`);
    }
    const plan = await prisma.platformSubscriptionPlan.update({
      where: { id: planId },
      data: parsed as Prisma.PlatformSubscriptionPlanUpdateInput
    });
    const changed = Object.keys(parsed).filter((key) => JSON.stringify((existing as Record<string, unknown>)[key]) !== JSON.stringify((plan as Record<string, unknown>)[key]));
    if (changed.length) await plansFeatures.recordVersion(plan.id, `Edited ${changed.join(", ")}`, (await prisma.user.findFirst({ where: { OR: [{ id: session.userId }, { email: session.email }] }, select: { id: true } }))?.id ?? null);
    await this.audit(session, "SETTINGS_UPDATE", "PlatformSubscriptionPlan", plan.id, { slug: plan.slug, monthlyPrice: plan.monthlyPrice }, null);
    return this.response({ id: plan.id }, "Subscription plan updated");
  }

  async togglePlanActive(session: SessionPayload, planId: string) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "SUPER_ADMIN"]));
    const existing = await prisma.platformSubscriptionPlan.findUnique({ where: { id: planId } });
    if (!existing) throw new NotFoundException("Subscription plan not found.");
    const activating = !existing.isActive;
    if (!activating) {
      const onPlan = await prisma.school.count({ where: { deletedAt: null, plan: existing.plan } });
      if (onPlan > 0) throw new BadRequestException(`${onPlan} school${onPlan === 1 ? " is" : "s are"} on this plan. Close it to new schools as Legacy, or archive it by choosing a plan to move them to — both are under “Plan lifecycle”.`);
    }

    const plan = await prisma.$transaction(async (tx) => {
      if (activating) {
        // Only one live, publicly-orderable plan per tier at a time — activating this one
        // retires any other plan sharing its tier so pricing surfaces (landing page, onboarding,
        // billing) never see two active prices for the same tier.
        await tx.platformSubscriptionPlan.updateMany({
          where: { plan: existing.plan, id: { not: planId }, isActive: true },
          data: { isActive: false }
        });
      }
      return tx.platformSubscriptionPlan.update({ where: { id: planId }, data: { isActive: activating, lifecycle: activating ? "ACTIVE" : "ARCHIVED" } });
    });

    await this.audit(session, "SETTINGS_UPDATE", "PlatformSubscriptionPlan", plan.id, { isActive: plan.isActive }, null);
    return this.response({ id: plan.id, isActive: plan.isActive }, plan.isActive ? "Plan activated" : "Plan archived");
  }

  async listPlanLifecycle(session: SessionPayload) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "PLATFORM_ADMIN", "SALES_MANAGER", "FINANCE_MANAGER", "SUPER_ADMIN"]));
    const events = await prisma.auditLog.findMany({
      where: { entityType: "School", action: "UPDATE" },
      include: { school: true, actor: true },
      orderBy: { createdAt: "desc" },
      take: 100
    });
    const migrations = events.filter((event) => {
      const metadata = event.metadata as Record<string, unknown> | null;
      return Boolean(metadata && typeof metadata === "object" && "plan" in metadata);
    });
    return this.response(migrations.map((event) => ({
      id: event.id,
      schoolId: event.schoolId,
      schoolName: event.school?.name ?? "Unknown school",
      toPlan: (event.metadata as Record<string, unknown>).plan as string,
      changedBy: event.actor ? `${event.actor.firstName} ${event.actor.lastName}` : "System",
      changedAt: event.createdAt.toISOString()
    })));
  }

  async createMaintenanceWindow(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, technicalRoles, "Maintenance windows are restricted to technical platform roles.");
    const parsed = maintenanceWindowSchema.parse(payload);
    if (parsed.endsAt <= parsed.startsAt) throw new BadRequestException("Maintenance end time must be after start time.");
    const actor = await prisma.user.findFirst({ where: { OR: [{ id: session.userId }, { email: session.email }] } });
    const window = await prisma.maintenanceWindow.create({
      data: {
        title: parsed.title,
        message: parsed.message,
        startsAt: parsed.startsAt,
        endsAt: parsed.endsAt,
        isActive: parsed.isActive,
        whitelist: parsed.whitelist as Prisma.InputJsonValue,
        ...(actor ? { createdBy: { connect: { id: actor.id } } } : {})
      }
    });
    await this.audit(session, "SETTINGS_UPDATE", "MaintenanceWindow", window.id, { title: parsed.title, isActive: parsed.isActive }, null);
    return this.response({ id: window.id }, "Maintenance window created");
  }

  private buildAudienceWhere(filter: z.infer<typeof audienceFilterSchema>): Prisma.UserWhereInput {
    const roleIn = this.roleFilter(filter.role);
    return {
      deletedAt: null,
      isActive: true,
      school: { deletedAt: null, ...(filter.schoolIds ? { id: { in: filter.schoolIds } } : {}), ...(filter.plan ? { plan: filter.plan } : {}), ...(filter.state ? { state: { equals: filter.state, mode: "insensitive" } } : {}), ...(filter.city ? { city: { equals: filter.city, mode: "insensitive" } } : {}) },
      // A campaign goes to schools' people, never to the platform's own team.
      role: roleIn ? { in: roleIn.filter((role) => !platformRoles.has(role) && !FAMILY_ROLES.has(role)) } : { notIn: [...platformRoles, ...FAMILY_ROLES] },
      ...(filter.lastLoginWithinDays ? { lastLoginAt: { gte: new Date(Date.now() - filter.lastLoginWithinDays * 24 * 60 * 60 * 1000) } } : {})
    };
  }

  async previewAudience(session: SessionPayload, payload: unknown) {
    assertSuperAdmin(session);
    const filter = { ...audienceFilterSchema.parse(payload), schoolIds: (await scopedSchoolIds(session)) ?? undefined };
    this.assertCampaignRole(filter.role);
    const { type, channel } = z.object({ type: z.enum(["OPERATIONAL", "PROMOTIONAL"]).optional(), channel: z.enum(["EMAIL", "SMS", "WHATSAPP"]).optional() }).parse(payload);
    const matched = this.buildAudienceWhere(filter);
    // A promotional campaign reaches only people who said yes on that channel: no record is not a yes.
    const where: Prisma.UserWhereInput = type === "PROMOTIONAL" ? { AND: [matched, { consentRecords: { some: { channel: channel ?? "EMAIL", optedIn: true } } }] } : matched;
    const [count, sample, schools, audience] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({ where, select: { id: true, firstName: true, lastName: true, email: true, role: true, school: { select: { name: true } } }, take: 10 }),
      prisma.user.findMany({ where, select: { schoolId: true }, distinct: ["schoolId"] }),
      prisma.user.count({ where: matched })
    ]);
    return this.response({
      recipientCount: count,
      audienceSize: audience,
      schoolCount: schools.length,
      sample: sample.map((u) => ({ name: `${u.firstName} ${u.lastName}`, email: u.email, role: u.role, school: u.school.name }))
    });
  }

  async listCampaigns(session: SessionPayload) {
    assertSuperAdmin(session);
    const campaigns = await prisma.campaign.findMany({ include: { createdBy: true, approvedBy: true }, orderBy: { createdAt: "desc" } });
    const rows = [];
    for (const c of campaigns) {
      const counts = c.status === "SENT" ? await this.tally(c.id) : { sent: 0, failed: 0, queued: 0, held: 0, opened: 0, emailsSent: 0 };
      rows.push({
        id: c.id, name: c.name, type: c.type, channel: c.channel,
        status: c.status === "SENT" && (counts.queued > 0 || counts.held > 0) ? "SENDING" : c.status,
        recipientCount: c.recipientCount, deliveredCount: counts.sent, failedCount: counts.failed, queuedCount: counts.queued + counts.held, openedCount: counts.emailsSent > 0 && process.env.PUBLIC_API_URL ? counts.opened : null, emailsSent: counts.emailsSent,
        scheduledAt: c.scheduledAt?.toISOString(), sentAt: c.sentAt?.toISOString(), recurrence: c.recurrence,
        createdBy: c.createdBy ? `${c.createdBy.firstName} ${c.createdBy.lastName}` : "Unknown",
        approvedBy: c.approvedBy ? `${c.approvedBy.firstName} ${c.approvedBy.lastName}` : null,
        createdAt: c.createdAt.toISOString()
      });
    }
    return this.response(rows);
  }

  async createCampaign(session: SessionPayload, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = campaignSchema.parse(payload);
    if (parsed.channel === "SMS" && smsPrefix().length + parsed.body.length > 160) throw new BadRequestException(`An SMS is limited to 160 characters, and it opens with “${smsPrefix().trim()}” — ${smsPrefix().length + parsed.body.length} as written.`);
    if (parsed.channel !== "WHATSAPP") {
      const unknown = unknownCampaignFields(`${parsed.subject ?? ""} ${parsed.body}`);
      if (unknown.length) throw new BadRequestException(`${unknown.map((key) => `{{${key}}}`).join(", ")} ${unknown.length === 1 ? "is not a field" : "are not fields"} a campaign can fill in. Use ${CAMPAIGN_FIELDS.map((key) => `{{${key}}}`).join(", ")}.`);
    }
    if (parsed.channel === "WHATSAPP" && !parsed.templateId) throw new BadRequestException("A WhatsApp campaign is sent from a template Meta has approved. Choose one.");
    if (parsed.templateId) {
      const template = await prisma.messageTemplate.findUnique({ where: { id: parsed.templateId } });
      if (!template || template.retiredAt) throw new BadRequestException("That template does not exist or has been replaced by a newer version.");
      if (template.approvalStatus !== "APPROVED") throw new BadRequestException("That template has not been approved, so it cannot be used. A second person must approve it first.");
      if (parsed.channel === "WHATSAPP" && (template.channel !== "WHATSAPP" || !template.metaTemplateId)) throw new BadRequestException("That is not a WhatsApp template Meta has approved. Submit one to Meta from Templates first.");
    }
    this.assertCampaignRole(parsed.role);
    const audienceFilter = audienceFilterSchema.parse({
      role: parsed.role,
      plan: parsed.plan,
      state: parsed.state,
      city: parsed.city,
      lastLoginWithinDays: parsed.lastLoginWithinDays,
      schoolIds: (await scopedSchoolIds(session)) ?? undefined
    });
    const recipientCount = await prisma.user.count({ where: this.buildAudienceWhere(audienceFilter) });
    const campaign = await prisma.campaign.create({
      data: {
        name: parsed.name,
        type: parsed.type,
        channel: parsed.channel,
        subject: parsed.subject,
        body: parsed.body,
        templateId: parsed.templateId,
        audienceFilter: audienceFilter as Prisma.InputJsonValue,
        scheduledAt: parsed.scheduledAt,
        recurrence: parsed.recurrence || null,
        recipientCount,
        status: "DRAFT",
        createdById: session.userId
      }
    });
    await this.audit(session, "CREATE", "Campaign", campaign.id, { name: parsed.name, type: parsed.type, channel: parsed.channel }, null);
    return this.response({ id: campaign.id, recipientCount }, "Campaign drafted");
  }

  /**
   * A test goes to the person composing and to nobody else — their own inbox, their own phone, and their own notifications — so the
   * words and the merge fields can be read as a recipient would read them before anything is approved.
   */
  async testCampaign(session: SessionPayload, payload: unknown) {
    assertSuperAdmin(session);
    const input = z.object({ channel: z.enum(["EMAIL", "SMS", "WHATSAPP"]), subject: z.string().trim().optional(), body: z.string().trim().min(3, "Write the message first.") }).parse(payload);
    const me = await prisma.user.findFirst({ where: { OR: [{ id: session.userId }, { email: session.email }] }, select: { id: true, schoolId: true, email: true, phone: true, firstName: true, lastName: true, school: { select: { name: true } } } });
    if (!me) throw new NotFoundException("Your account could not be found.");
    const merge = (text: string) => text.replace(/{{\s*(\w+)\s*}}/g, (_m, key: string) => fillName(key, { first: me.firstName, last: me.lastName, school: me.school.name }));
    const title = `[Test] ${merge(input.subject?.trim() || "Campaign test")}`;
    const text = merge(input.body);
    const sender = platformIdentity().platformName;
    const now = new Date();
    const reached: string[] = ["your notifications"];
    await prisma.notificationLog.create({ data: { schoolId: me.schoolId, userId: me.id, channel: "IN_APP", title, body: text, status: "SENT", sentAt: now, metadata: { from: sender, kind: "CAMPAIGN_TEST" } as Prisma.InputJsonValue } });
    if (input.channel === "EMAIL" && me.email) {
      await prisma.notificationLog.create({ data: { schoolId: me.schoolId, userId: me.id, channel: "EMAIL", title, body: text, status: "QUEUED", sentAt: now, metadata: { billing: "PLATFORM", email: me.email, test: true } as Prisma.InputJsonValue } });
      reached.push(me.email);
    } else if (input.channel === "SMS" && me.phone) {
      await prisma.notificationLog.create({ data: { schoolId: me.schoolId, userId: me.id, channel: "SMS", title, body: `${smsPrefix()}${text}`, status: "QUEUED", sentAt: now, metadata: { billing: "PLATFORM", phone: me.phone, test: true } as Prisma.InputJsonValue } });
      reached.push(me.phone);
    }
    const missing = input.channel === "WHATSAPP" ? "A WhatsApp test is not sent — it needs an approved template — so this one went to your notifications only." : (input.channel === "EMAIL" ? !me.email : !me.phone) ? `There is no ${input.channel === "EMAIL" ? "email address" : "phone number"} on your account, so this one went to your notifications only.` : null;
    return this.response({ reached, note: missing }, `Test sent to ${reached.join(" and ")}`);
  }

  async approveCampaign(session: SessionPayload, campaignId: string) {
    const campaign = await prisma.campaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new NotFoundException("Campaign not found.");
    // Operational campaigns: a Super Admin. Promotional: a Super Admin or a Sales / Account Manager.
    if (campaign.type === "PROMOTIONAL") {
      assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "SALES_MANAGER", "SUPER_ADMIN"]), "Promotional campaigns need a Super Admin or a Sales / Account Manager to approve them.");
    } else {
      assertSuperAdmin(session);
    }
    if (campaign.createdById && campaign.createdById === session.userId && campaign.type === "PROMOTIONAL") throw new BadRequestException("A promotional campaign needs a second person to approve it.");
    const future = campaign.scheduledAt && campaign.scheduledAt.getTime() > Date.now();
    const updated = await prisma.campaign.update({ where: { id: campaignId }, data: { status: future ? "SCHEDULED" : "APPROVED", approvedById: session.userId } });
    await this.audit(session, "APPROVE", "Campaign", updated.id, { type: campaign.type }, null);
    return this.response({ id: updated.id, status: updated.status }, "Campaign approved");
  }

  async sendCampaign(session: SessionPayload, campaignId: string) {
    assertSuperAdmin(session);
    return this.response(await this.dispatchCampaign(campaignId, session.userId), "Campaign queued for delivery");
  }

  /**
   * Queues one message per recipient — and nothing more. Whether each one was delivered is whatever the delivery worker
   * and the carrier say afterwards, read back from the message rows; this never invents a rate. Promotional campaigns
   * honour opt-outs and never go to students, who are minors.
   */
  async dispatchCampaign(campaignId: string, actorId: string | null) {
    const campaign = await prisma.campaign.findUnique({ where: { id: campaignId } });
    if (!campaign) throw new NotFoundException("Campaign not found.");
    if (campaign.status !== "APPROVED" && campaign.status !== "SCHEDULED") throw new BadRequestException("Only an approved campaign can be sent.");
    if (campaign.channel !== "EMAIL" && campaign.channel !== "SMS" && campaign.channel !== "WHATSAPP") throw new BadRequestException("This channel cannot be delivered from this platform.");

    const filter = audienceFilterSchema.parse(campaign.audienceFilter ?? {});
    let recipients = await prisma.user.findMany({ where: this.buildAudienceWhere(filter), select: { id: true, schoolId: true, email: true, phone: true, role: true } });
    let withheld = 0;
    if (campaign.type === "PROMOTIONAL") {
      // Only people who said yes on this channel: having no record is not a yes.
      const optedIn = await prisma.consentRecord.findMany({ where: { channel: campaign.channel, optedIn: true, userId: { in: recipients.map((r) => r.id) } }, select: { userId: true } });
      const yes = new Set(optedIn.map((o) => o.userId));
      const before = recipients.length;
      recipients = recipients.filter((r) => yes.has(r.id) && r.role !== "STUDENT");
      withheld = before - recipients.length;
    }
    // WhatsApp only reaches people who said yes to it, whatever the campaign is for.
    let whatsappTemplate: { name: string; language: string; placeholders: string[]; body: string } | null = null;
    const names = new Map<string, { first: string; last: string; school: string }>();
    if (campaign.channel === "WHATSAPP") {
      const template = campaign.templateId ? await prisma.messageTemplate.findUnique({ where: { id: campaign.templateId } }) : null;
      if (!template?.metaTemplateId || template.approvalStatus !== "APPROVED") throw new BadRequestException("The WhatsApp template behind this campaign is not approved by Meta.");
      whatsappTemplate = { name: template.metaTemplateId, language: process.env.WHATSAPP_LANGUAGE || "en", placeholders: Array.from(template.body.matchAll(/{{\s*(\w+)\s*}}/g)).map((m) => m[1]), body: template.body };
      const yes = await prisma.consentRecord.findMany({ where: { channel: "WHATSAPP", optedIn: true, userId: { in: recipients.map((r) => r.id) } }, select: { userId: true } });
      const optedIn = new Set(yes.map((o) => o.userId));
      const before = recipients.length;
      recipients = recipients.filter((r) => optedIn.has(r.id) && r.role !== "STUDENT");
      withheld += before - recipients.length;
      const people = await prisma.user.findMany({ where: { id: { in: recipients.map((r) => r.id) } }, select: { id: true, firstName: true, lastName: true, school: { select: { name: true } } } });
      for (const person of people) names.set(person.id, { first: person.firstName, last: person.lastName, school: person.school.name });
    }

    const now = new Date();
    const title = campaign.subject?.trim() || campaign.name;
    // Every message is personal: the fields in it are filled in for each person, whatever the channel.
    if (names.size === 0) {
      const people = await prisma.user.findMany({ where: { id: { in: recipients.map((r) => r.id) } }, select: { id: true, firstName: true, lastName: true, school: { select: { name: true } } } });
      for (const person of people) names.set(person.id, { first: person.firstName, last: person.lastName, school: person.school.name });
    }
    const merge = (text: string, userId: string) => text.replace(/{{\s*(\w+)\s*}}/g, (_m, key: string) => fillName(key, names.get(userId)));
    const sender = platformIdentity().platformName;
    const rows: Prisma.NotificationLogCreateManyInput[] = recipients.map((user) => {
      const address = campaign.channel === "EMAIL" ? user.email : user.phone;
      const text = whatsappTemplate ? merge(whatsappTemplate.body, user.id) : merge(campaign.body, user.id);
      const body = campaign.channel === "SMS" ? `${smsPrefix()}${text}` : text;
      return { schoolId: user.schoolId, userId: user.id, channel: campaign.channel as "EMAIL" | "SMS" | "WHATSAPP", title: merge(title, user.id), body, status: address ? "QUEUED" : "FAILED", sentAt: now, metadata: { campaignId, billing: "PLATFORM", ...(whatsappTemplate ? { template: { name: whatsappTemplate.name, language: whatsappTemplate.language, params: whatsappTemplate.placeholders.map((key) => fillName(key, names.get(user.id))) } } : {}), ...(campaign.channel === "EMAIL" ? { email: user.email } : { phone: user.phone }), ...(address ? {} : { error: `No ${campaign.channel === "EMAIL" ? "email address" : "phone number"} on file` }) } as Prisma.InputJsonValue };
    });
    for (let at = 0; at < rows.length; at += 1000) await prisma.notificationLog.createMany({ data: rows.slice(at, at + 1000) });

    // The same message waits in the person's own notifications, so a school that missed the email or SMS still finds it in the app.
    // It is not counted as a delivery: the channel's own row is what the delivery log and the campaign's figures read.
    const inApp: Prisma.NotificationLogCreateManyInput[] = recipients.map((user) => ({ schoolId: user.schoolId, userId: user.id, channel: "IN_APP" as const, title: merge(title, user.id), body: merge(campaign.body, user.id), status: "SENT", sentAt: now, metadata: { from: sender, platformCampaign: campaign.name, kind: "PLATFORM_CAMPAIGN" } as Prisma.InputJsonValue }));
    for (let at = 0; at < inApp.length; at += 1000) await prisma.notificationLog.createMany({ data: inApp.slice(at, at + 1000) });

    await prisma.campaign.update({ where: { id: campaignId }, data: { status: "SENT", sentAt: now, lastRunAt: now, recipientCount: recipients.length, deliveredCount: 0, failedCount: rows.filter((row) => row.status === "FAILED").length, openedCount: 0 } });
    if (campaign.recurrence) {
      const next = new Date(now.getTime() + (campaign.recurrence === "WEEKLY" ? 7 : 30) * 86_400_000);
      await prisma.campaign.create({ data: { name: campaign.name, type: campaign.type, channel: campaign.channel, subject: campaign.subject, body: campaign.body, templateId: campaign.templateId, audienceFilter: (campaign.audienceFilter ?? {}) as Prisma.InputJsonValue, scheduledAt: next, recurrence: campaign.recurrence, status: "SCHEDULED", recipientCount: 0, createdById: campaign.createdById, approvedById: campaign.approvedById } });
    }
    await prisma.auditLog.create({ data: { schoolId: null, actorId, action: "UPDATE", entityType: "Campaign", entityId: campaignId, metadata: { summary: `Campaign queued · ${recipients.length} messages`, withheld, recurring: campaign.recurrence ?? null } as Prisma.InputJsonValue } });
    return { id: campaignId, status: "SENT", queued: rows.filter((row) => row.status === "QUEUED").length, withheld, recipientCount: recipients.length };
  }

  /** Scheduled campaigns that have come due, sent by the platform itself. */
  async runDueCampaigns() {
    const due = await prisma.campaign.findMany({ where: { status: "SCHEDULED", scheduledAt: { lte: new Date() }, approvedById: { not: null } } });
    const sent: string[] = [];
    for (const campaign of due) {
      try {
        await this.dispatchCampaign(campaign.id, null);
        sent.push(campaign.name);
      } catch {
        await prisma.campaign.update({ where: { id: campaign.id }, data: { status: "DRAFT" } });
      }
    }
    return sent;
  }

  /** What actually happened to a campaign's messages, counted from the messages themselves. */
  private async tally(campaignId: string) {
    const rows = await prisma.notificationLog.groupBy({ by: ["status"], where: { metadata: { path: ["campaignId"], equals: campaignId } }, _count: { _all: true } });
    const n = (status: string) => rows.filter((row) => row.status === status).reduce((sum, row) => sum + row._count._all, 0);
    // Opens: only an email sent while PUBLIC_API_URL was set carries the pixel, so this counts what could be counted.
    const opened = await prisma.notificationLog.count({ where: { channel: "EMAIL", status: "SENT", AND: [{ metadata: { path: ["campaignId"], equals: campaignId } }, { metadata: { path: ["openedAt"], not: Prisma.DbNull } }] } });
    const emailsSent = await prisma.notificationLog.count({ where: { channel: "EMAIL", status: "SENT", metadata: { path: ["campaignId"], equals: campaignId } } });
    return { sent: n("SENT"), failed: n("FAILED"), queued: n("QUEUED"), held: n("HELD"), opened, emailsSent };
  }

  /** The delivery log: one line per recipient, with the carrier's reason when it failed. */
  async campaignDeliveries(session: SessionPayload, campaignId: string, status?: string) {
    assertSuperAdmin(session);
    const rows = await prisma.notificationLog.findMany({ where: { metadata: { path: ["campaignId"], equals: campaignId }, ...(status ? { status } : {}) }, orderBy: { sentAt: "asc" }, take: 500, include: { school: { select: { name: true } } } });
    const users = new Map((await prisma.user.findMany({ where: { id: { in: rows.map((row) => row.userId).filter((id): id is string => Boolean(id)) } }, select: { id: true, firstName: true, lastName: true } })).map((user) => [user.id, `${user.firstName} ${user.lastName}`.trim()]));
    return this.response(rows.map((row) => { const meta = (row.metadata ?? {}) as { email?: string; phone?: string; error?: string; deliveredAt?: string; provider?: string; attempts?: number }; return { id: row.id, recipient: row.userId ? users.get(row.userId) ?? "Unknown" : "Unknown", school: row.school.name, address: meta.email ?? meta.phone ?? null, channel: row.channel, status: row.status, error: meta.error ?? null, deliveredAt: meta.deliveredAt ?? null, provider: meta.provider ?? null, attempts: meta.attempts ?? 0 }; }));
  }

  /** Why messages fail across the platform in the last 30 days — the carrier's own words, counted. */
  async deliveryFailures(session: SessionPayload) {
    assertSuperAdmin(session);
    const since = new Date(Date.now() - 30 * 86_400_000);
    const [failed, held, sent] = await Promise.all([
      prisma.notificationLog.findMany({ where: { status: "FAILED", sentAt: { gte: since }, channel: { in: ["SMS", "EMAIL"] } }, select: { channel: true, metadata: true }, take: 5000 }),
      prisma.notificationLog.groupBy({ by: ["channel"], where: { status: { in: ["HELD", "QUEUED"] }, channel: { in: ["SMS", "EMAIL", "WHATSAPP"] }, sentAt: { gte: since } }, _count: { _all: true } }),
      prisma.notificationLog.count({ where: { status: "SENT", sentAt: { gte: since } } })
    ]);
    const reasons = new Map<string, { channel: string; count: number }>();
    for (const row of failed) {
      const reason = String(((row.metadata ?? {}) as { error?: string }).error ?? "No reason recorded");
      const key = `${row.channel}:${reason}`;
      reasons.set(key, { channel: row.channel, count: (reasons.get(key)?.count ?? 0) + 1 });
    }
    return this.response({ sent, failed: failed.length, held: held.reduce((sum, row) => sum + row._count._all, 0), reasons: Array.from(reasons.entries()).map(([key, value]) => ({ reason: key.slice(key.indexOf(":") + 1), channel: value.channel, count: value.count })).sort((a, b) => b.count - a.count).slice(0, 12) });
  }

  async getCampaignReport(session: SessionPayload, campaignId: string) {
    assertSuperAdmin(session);
    const c = await prisma.campaign.findUnique({ where: { id: campaignId }, include: { createdBy: true, approvedBy: true } });
    if (!c) throw new NotFoundException("Campaign not found.");
    const counts = await this.tally(campaignId);
    const settled = counts.sent + counts.failed;
    return this.response({
      id: c.id, name: c.name, type: c.type, channel: c.channel, status: c.status === "SENT" && (counts.queued > 0 || counts.held > 0) ? "SENDING" : c.status,
      subject: c.subject, body: c.body, recipientCount: c.recipientCount,
      deliveredCount: counts.sent, failedCount: counts.failed, queuedCount: counts.queued, heldCount: counts.held,
      // Opens are known for email only, and only when the API has a public address to put the pixel on. SMS has no open.
      openedCount: counts.emailsSent > 0 && process.env.PUBLIC_API_URL ? counts.opened : null,
      openRate: counts.emailsSent > 0 && process.env.PUBLIC_API_URL ? Math.round((counts.opened / counts.emailsSent) * 1000) / 10 : null,
      deliveryRate: settled > 0 ? Math.round((counts.sent / settled) * 1000) / 10 : null,
      scheduledAt: c.scheduledAt?.toISOString(), sentAt: c.sentAt?.toISOString(), recurrence: c.recurrence,
      approvedBy: c.approvedBy ? `${c.approvedBy.firstName} ${c.approvedBy.lastName}` : null
    });
  }

  async listMessageTemplates(session: SessionPayload) {
    assertSuperAdmin(session);
    const [templates, uses] = await Promise.all([
      prisma.messageTemplate.findMany({ where: { retiredAt: null }, orderBy: [{ category: "asc" }, { name: "asc" }] }),
      prisma.campaign.groupBy({ by: ["templateId"], where: { templateId: { not: null } }, _count: { _all: true } })
    ]);
    const used = new Map(uses.map((row) => [row.templateId as string, row._count._all]));
    return this.response(templates.map((t) => ({
      triggerKey: t.triggerKey, version: t.version, uses: used.get(t.id) ?? 0, createdById: t.createdById, reviewedById: t.reviewedById, reviewNote: t.reviewNote,
      id: t.id,
      name: t.name,
      channel: t.channel,
      category: t.category,
      body: t.body,
      placeholders: t.placeholders,
      approvalStatus: t.approvalStatus,
      metaTemplateId: t.metaTemplateId,
      updatedAt: t.updatedAt.toISOString()
    })));
  }

  async createMessageTemplate(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "SUPER_ADMIN"]), "Only Super Admin can add message templates.");
    const parsed = messageTemplateSchema.parse(payload);
    await this.checkTrigger(parsed.triggerKey, parsed.channel);
    this.checkFields(parsed.triggerKey, parsed.body);
    // Nobody approves their own wording: a new template waits for a second person (and, on WhatsApp, for Meta).
    const template = await prisma.messageTemplate.create({
      data: { ...parsed, approvalStatus: parsed.channel === "WHATSAPP" ? "PENDING_META_APPROVAL" : "PENDING_REVIEW", createdById: session.userId }
    });
    await this.audit(session, "CREATE", "MessageTemplate", template.id, { name: parsed.name, channel: parsed.channel }, null);
    return this.response({ id: template.id }, "Message template created");
  }

  /** Every {{field}} in the wording must be one the trigger can fill in — otherwise the draft is blocked, not sent with a hole in it. */
  private checkFields(triggerKey: string | undefined | null, body: string) {
    if (!triggerKey) return;
    const trigger = TRIGGERS.find((t) => t.key === triggerKey);
    if (!trigger) return;
    const unknown = Array.from(new Set(Array.from(body.matchAll(/{{\s*(\w+)\s*}}/g)).map((m) => m[1]))).filter((name) => !(trigger.vars as readonly string[]).includes(name));
    if (unknown.length) throw new BadRequestException(`“${trigger.label}” cannot fill in ${unknown.map((n) => `{{${n}}}`).join(", ")}. The fields it offers are ${trigger.vars.map((v) => `{{${v}}}`).join(", ")}.`);
  }

  /** A trigger is worded from one template at a time, and only an email can stand in for the notice. */
  private async checkTrigger(triggerKey: string | undefined, channel: string, exceptId?: string) {
    if (!triggerKey) return;
    if (channel !== "EMAIL") throw new BadRequestException("The platform's own notices go out as in-app messages and email, so only an email template can be attached to a trigger.");
    const taken = await prisma.messageTemplate.findFirst({ where: { triggerKey, retiredAt: null, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { name: true } });
    if (taken) throw new BadRequestException(`“${taken.name}” is already attached to that trigger. Retire or re-point it first.`);
  }

  async updateTemplateApproval(session: SessionPayload, templateId: string, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "PLATFORM_ADMIN", "SUPER_ADMIN"]), "Only a platform administrator can review a template.");
    const parsed = templateApprovalSchema.parse(payload);
    const current = await prisma.messageTemplate.findUnique({ where: { id: templateId } });
    if (!current || current.retiredAt) throw new NotFoundException("That template does not exist, or has been replaced by a newer version.");
    if (parsed.approvalStatus === "APPROVED" && current.channel !== "WHATSAPP" && current.createdById && current.createdById === session.userId) throw new BadRequestException("The person who wrote a template cannot approve it. Ask a second Super Admin.");
    const template = await prisma.messageTemplate.update({ where: { id: templateId }, data: { approvalStatus: parsed.approvalStatus, reviewedById: session.userId, reviewNote: parsed.reviewNote ?? null } });
    await this.audit(session, "UPDATE", "MessageTemplate", template.id, { approvalStatus: parsed.approvalStatus }, null);
    return this.response({ id: template.id, approvalStatus: template.approvalStatus }, "Template approval updated");
  }

  /** Editing is a new version: the wording that went out under the old one stays exactly as it was, and the new one waits for review. */
  async editMessageTemplate(session: SessionPayload, templateId: string, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "SUPER_ADMIN"]), "Only Super Admin can edit message templates.");
    const parsed = templateEditSchema.parse(payload);
    const current = await prisma.messageTemplate.findUnique({ where: { id: templateId } });
    if (!current || current.retiredAt) throw new NotFoundException("That template does not exist, or is already an older version.");
    const channel = parsed.channel ?? current.channel;
    const triggerKey = parsed.triggerKey === undefined ? current.triggerKey : parsed.triggerKey || null;
    await this.checkTrigger(triggerKey ?? undefined, channel, current.id);
    this.checkFields(triggerKey, parsed.body ?? current.body);
    const [, created] = await prisma.$transaction([
      prisma.messageTemplate.update({ where: { id: templateId }, data: { retiredAt: new Date() } }),
      prisma.messageTemplate.create({ data: { name: parsed.name ?? current.name, channel, category: parsed.category ?? current.category, body: parsed.body ?? current.body, placeholders: current.placeholders, triggerKey, version: current.version + 1, supersedesId: current.id, createdById: session.userId, approvalStatus: channel === "WHATSAPP" ? "PENDING_META_APPROVAL" : "PENDING_REVIEW" } })
    ]);
    await this.audit(session, "UPDATE", "MessageTemplate", created.id, { supersedes: current.id, version: created.version }, null);
    return this.response({ id: created.id, version: created.version }, "A new version was created and is waiting for review");
  }

  async setConsent(session: SessionPayload, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = consentSchema.parse(payload);
    const consent = await prisma.consentRecord.upsert({
      where: { userId_channel: { userId: parsed.userId, channel: parsed.channel } },
      create: { userId: parsed.userId, channel: parsed.channel, optedIn: parsed.optedIn, optedOutAt: parsed.optedIn ? null : new Date(), schoolId: (await prisma.user.findUnique({ where: { id: parsed.userId }, select: { schoolId: true } }))?.schoolId ?? null, source: parsed.source ?? "Recorded by a platform admin" },
      update: { optedIn: parsed.optedIn, optedOutAt: parsed.optedIn ? null : new Date(), source: parsed.source ?? "Recorded by a platform admin" }
    });
    await this.audit(session, "UPDATE", "ConsentRecord", consent.id, { userId: parsed.userId, channel: parsed.channel, optedIn: parsed.optedIn }, null);
    return this.response({ id: consent.id, optedIn: consent.optedIn }, "Consent updated");
  }

  async listConsentRecords(session: SessionPayload) {
    assertSuperAdmin(session);
    const records = await prisma.consentRecord.findMany({
      include: { user: { include: { school: { select: { name: true } } } } },
      orderBy: { updatedAt: "desc" },
      take: 200
    });
    return this.response(records.map((r) => ({
      school: r.user.school.name, source: r.source,
      id: r.id,
      userId: r.userId,
      userName: `${r.user.firstName} ${r.user.lastName}`,
      userEmail: r.user.email,
      userRole: r.user.role,
      channel: r.channel,
      optedIn: r.optedIn,
      optedOutAt: r.optedOutAt?.toISOString(),
      updatedAt: r.updatedAt.toISOString()
    })));
  }

  async biOverview(session: SessionPayload) {
    assertSuperAdmin(session);
    const now = new Date();
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    const fourteenDaysAgo = new Date(now.getTime() - 14 * 24 * 60 * 60 * 1000);
    const [
      schools,
      totalSchools,
      featureRequests,
      weeklyLogins,
      signedUpThisWeek,
      signedUpLastWeek
    ] = await Promise.all([
      prisma.school.findMany({ where: { deletedAt: null, isPersonalWorkspace: false }, select: { id: true, createdAt: true, status: true, featureFlags: true } }),
      prisma.school.count({ where: { deletedAt: null, isPersonalWorkspace: false } }),
      prisma.supportTicket.findMany({ where: { category: "FEATURE_REQUEST" }, include: { school: { select: { plan: true } } } }),
      prisma.auditLog.groupBy({ by: ["schoolId"], where: { action: "LOGIN", createdAt: { gte: sevenDaysAgo } }, _count: true }),
      // Week-over-week funnel movement — inflow into each stage during the current vs
      // previous 7-day window, not the cumulative stage total above.
      prisma.school.count({ where: { deletedAt: null, isPersonalWorkspace: false, createdAt: { gte: sevenDaysAgo } } }),
      prisma.school.count({ where: { deletedAt: null, isPersonalWorkspace: false, createdAt: { gte: fourteenDaysAgo, lt: sevenDaysAgo } } })
    ]);

    // Product adoption heatmap: average enabled-module adoption across schools per module.
    const moduleCounts = new Map<string, number>();
    for (const s of schools) {
      const flags = (s.featureFlags ?? {}) as Record<string, boolean>;
      for (const [key, enabled] of Object.entries(flags)) {
        if (enabled) moduleCounts.set(key, (moduleCounts.get(key) ?? 0) + 1);
      }
    }
    const heatmap = Array.from(moduleCounts.entries()).map(([module, count]) => {
      const pct = totalSchools > 0 ? count / totalSchools : 0;
      return { module, schoolsUsing: count, adoptionPct: Math.round(pct * 1000) / 10, level: pct >= 0.66 ? "HIGH" : pct >= 0.33 ? "MEDIUM" : "LOW" };
    }).sort((a, b) => b.adoptionPct - a.adoptionPct);

    // Conversion funnel, each stage a subset of the one before it. Trial starts at signup (nothing to approve), so "Signed up" is also
    // "Trial started"; "paid" means a payment that has been reconciled against the bank statement, not a status someone set.
    const loginRows = await prisma.school.findMany({ where: { deletedAt: null, users: { some: { lastLoginAt: { not: null }, role: { notIn: Array.from(platformRoles) } } } }, select: { id: true } });
    const loggedIn = new Set(loginRows.map((row) => row.id));
    const firstPayments = await prisma.platformBillingTransaction.groupBy({ by: ["schoolId"], where: { reconciledAt: { not: null }, status: { in: ["SUCCESS", "PAID", "COMPLETED"] } }, _min: { reconciledAt: true } });
    const paidSchools = firstPayments.filter((row) => row.schoolId && loggedIn.has(row.schoolId));
    const paidIds = new Set(paidSchools.map((row) => row.schoolId as string));
    const secondTermCutoff = new Date(now.getFullYear(), now.getMonth() - 4, 1);
    const secondTermPaid = schools.filter((school) => school.status === "ACTIVE" && school.createdAt < secondTermCutoff && school.id && paidIds.has(school.id)).length;
    const funnel = [
      { stage: "Signed up (trial starts)", count: totalSchools },
      { stage: "Recorded a login", count: loggedIn.size },
      { stage: "Paid (reconciled payment)", count: paidIds.size },
      { stage: "Still paying in a second term", count: secondTermPaid }
    ];
    const firstPaidIn = (from: Date, to: Date) => paidSchools.filter((row) => row._min?.reconciledAt && row._min.reconciledAt >= from && row._min.reconciledAt < to).length;

    const weekOverWeek = [
      { stage: "Signed up (trial starts)", thisWeek: signedUpThisWeek, lastWeek: signedUpLastWeek },
      { stage: "Paid (reconciled payment)", thisWeek: firstPaidIn(sevenDaysAgo, new Date(now.getTime() + 1)), lastWeek: firstPaidIn(fourteenDaysAgo, sevenDaysAgo) }
    ].map((row) => ({
      ...row,
      changePct: row.lastWeek > 0 ? Math.round(((row.thisWeek - row.lastWeek) / row.lastWeek) * 1000) / 10 : row.thisWeek > 0 ? 100 : 0
    }));

    // Cohort retention: group by join month, count the schools kept. "Kept" is the same reading the month columns use (RETAINED_STATUSES), so the totals and the columns agree.
    const cohortMap = new Map<string, { joined: number; active: number }>();
    for (const s of schools) {
      const key = s.createdAt.toISOString().slice(0, 7);
      const c = cohortMap.get(key) ?? { joined: 0, active: 0 };
      c.joined += 1;
      if ((RETAINED_STATUSES as readonly string[]).includes(s.status)) c.active += 1;
      cohortMap.set(key, c);
    }
    const cohorts = Array.from(cohortMap.entries())
      .map(([cohort, v]) => ({ cohort, joined: v.joined, stillActive: v.active, retentionPct: v.joined > 0 ? Math.round((v.active / v.joined) * 1000) / 10 : 0 }))
      .sort((a, b) => a.cohort.localeCompare(b.cohort));

    // Feature request intelligence: keyword frequency from feature-request tickets.
    const stopWords = new Set(["the", "a", "an", "to", "for", "and", "or", "of", "in", "on", "with", "please", "can", "we", "our", "add", "need", "would", "like", "want"]);
    const keywordMap = new Map<string, { count: number; schools: Set<string>; tiers: Set<string>; worst: number }>();
    const priorityRank: Record<string, number> = { LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 3 };
    for (const t of featureRequests) {
      const words = t.subject.toLowerCase().replace(/[^a-z0-9\s]/g, "").split(/\s+/).filter((w) => w.length > 3 && !stopWords.has(w));
      for (const w of new Set(words)) {
        const entry = keywordMap.get(w) ?? { count: 0, schools: new Set<string>(), tiers: new Set<string>(), worst: 0 };
        entry.count += 1;
        entry.worst = Math.max(entry.worst, priorityRank[String(t.priority)] ?? 2);
        entry.schools.add(t.schoolId);
        entry.tiers.add(t.school.plan);
        keywordMap.set(w, entry);
      }
    }
    const featureRequestsRanked = Array.from(keywordMap.entries())
      .map(([keyword, v]) => ({ keyword, requestCount: v.count, schoolsRequesting: v.schools.size, tiersRequesting: v.tiers.size, severity: v.worst >= 3 ? "HIGH" : v.worst === 2 ? "MEDIUM" : "LOW", priorityScore: v.count * 2 + v.schools.size + v.tiers.size }))
      .sort((a, b) => b.priorityScore - a.priorityScore)
      .slice(0, 10);

    return this.response({
      heatmap,
      funnel,
      weekOverWeek,
      cohorts,
      featureRequests: featureRequestsRanked,
      schoolsActiveThisWeek: weeklyLogins.length
    });
  }

  // Growth > Displacement: which system a school moved from, computed from real migration
  // records rather than a market-research estimate. "Won" = the migration was signed off
  // or completed; "Lost" = it was rolled back and the school reverted to its old system.
  async displacementAnalysis(session: SessionPayload) {
    assertSuperAdmin(session);
    const [jobs, totalSchools, adapters] = await Promise.all([
      prisma.migrationJob.findMany({ include: { school: { select: { name: true } } }, orderBy: { createdAt: "desc" } }),
      prisma.school.count({ where: { deletedAt: null } }),
      prisma.migrationSourceAdapter.findMany()
    ]);

    const availableAdapterNames = new Set(adapters.filter((a) => a.status === "available").map((a) => a.name.toLowerCase()));
    const bySource = new Map<string, { won: number; lost: number; inProgress: number }>();
    for (const job of jobs) {
      const entry = bySource.get(job.sourceSystem) ?? { won: 0, lost: 0, inProgress: 0 };
      if (job.status === "SIGNED_OFF" || job.status === "COMPLETED") entry.won += 1;
      else if (job.status === "ROLLED_BACK") entry.lost += 1;
      else entry.inProgress += 1;
      bySource.set(job.sourceSystem, entry);
    }

    const bySourceSystem = Array.from(bySource.entries())
      .map(([sourceSystem, v]) => {
        const total = v.won + v.lost;
        return {
          sourceSystem,
          won: v.won,
          lost: v.lost,
          inProgress: v.inProgress,
          migrationRatePct: total > 0 ? Math.round((v.won / total) * 1000) / 10 : null,
          adapterAvailable: availableAdapterNames.has(sourceSystem.toLowerCase())
        };
      })
      .sort((a, b) => b.won - a.won);

    const totalWon = jobs.filter((j) => j.status === "SIGNED_OFF" || j.status === "COMPLETED").length;
    const totalLost = jobs.filter((j) => j.status === "ROLLED_BACK").length;
    const completionRate = totalWon + totalLost > 0 ? Math.round((totalWon / (totalWon + totalLost)) * 1000) / 10 : 0;
    const paperOrSpreadsheet = jobs.filter((j) => /paper|spreadsheet|excel|manual/i.test(j.sourceSystem) && (j.status === "SIGNED_OFF" || j.status === "COMPLETED")).length;
    const displacedFromSystem = totalWon - paperOrSpreadsheet;
    const unreadableSourceCount = bySourceSystem.filter((s) => s.lost > 0 && s.won === 0 && !s.adapterAvailable).length;

    const lossAnalysis = jobs
      .filter((j) => j.status === "ROLLED_BACK")
      .slice(0, 20)
      .map((j) => ({ schoolName: j.school.name, sourceSystem: j.sourceSystem, reason: j.rollbackReason ?? "No reason recorded" }));

    return this.response({
      displacementRatePct: totalWon > 0 ? Math.round((displacedFromSystem / totalWon) * 1000) / 10 : 0,
      paperOrSpreadsheetPct: totalWon > 0 ? Math.round((paperOrSpreadsheet / totalWon) * 1000) / 10 : 0,
      migrationCompletionRatePct: completionRate,
      trialledAndReturned: totalLost,
      unreadableSourceCount,
      totalSchools,
      bySourceSystem,
      lossAnalysis
    });
  }

  async logChurn(session: SessionPayload, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = logChurnSchema.parse(payload);
    const record = await prisma.churnRecord.create({ data: { schoolId: parsed.schoolId, reason: parsed.reason, notes: parsed.notes, loggedById: session.userId } });
    await this.audit(session, "UPDATE", "ChurnRecord", record.id, { schoolId: parsed.schoolId, reason: parsed.reason }, parsed.schoolId);
    return this.response({ id: record.id }, "Churn reason logged");
  }

  async churnAnalysis(session: SessionPayload) {
    assertSuperAdmin(session);
    const [records, activeByTier] = await Promise.all([
      prisma.churnRecord.findMany({ include: { school: { select: { name: true, plan: true, createdAt: true } } }, orderBy: { churnedAt: "desc" } }),
      // A teacher's own free workspace is not a school on a plan: counting it read "5 accounts" for 4 schools (BA-004).
      prisma.school.groupBy({ by: ["plan"], where: { deletedAt: null, isPersonalWorkspace: false }, _count: true })
    ]);
    const byReason = records.reduce((acc, r) => { acc[r.reason] = (acc[r.reason] ?? 0) + 1; return acc; }, {} as Record<string, number>);
    const churnedByTier = records.reduce((acc, r) => { acc[r.school.plan] = (acc[r.school.plan] ?? 0) + 1; return acc; }, {} as Record<string, number>);
    const activeCountByTier = new Map(activeByTier.map((row) => [row.plan, row._count]));
    const tiers = new Set([...Object.keys(churnedByTier), ...activeCountByTier.keys()]);
    const byTier = Array.from(tiers).map((plan) => {
      const churned = churnedByTier[plan] ?? 0;
      const stillActive = activeCountByTier.get(plan as SubscriptionPlan) ?? 0;
      const everOnTier = churned + stillActive;
      return { plan, churned, ratePct: everOnTier > 0 ? Math.round((churned / everOnTier) * 1000) / 10 : 0 };
    }).sort((a, b) => b.ratePct - a.ratePct);

    // Churn by tenure: how long each school had been on the platform before it churned,
    // bucketed into ~4-month terms. Shown as a share of all churn (composition), not a
    // survival rate — there's no separate "converted to paid at" timestamp to build a true
    // cohort-survival denominator from.
    const tenureBuckets = ["Term 1 (0-4 months)", "Term 2 (4-8 months)", "Term 3 (8-12 months)", "Term 4+ (12+ months)"];
    const tenureCounts = new Map<string, number>(tenureBuckets.map((label) => [label, 0]));
    for (const r of records) {
      const months = (r.churnedAt.getTime() - r.school.createdAt.getTime()) / (30 * 24 * 60 * 60 * 1000);
      const bucket = months < 4 ? tenureBuckets[0] : months < 8 ? tenureBuckets[1] : months < 12 ? tenureBuckets[2] : tenureBuckets[3];
      tenureCounts.set(bucket, (tenureCounts.get(bucket) ?? 0) + 1);
    }
    const byTenure = tenureBuckets.map((label) => ({
      bucket: label,
      count: tenureCounts.get(label) ?? 0,
      pct: records.length > 0 ? Math.round(((tenureCounts.get(label) ?? 0) / records.length) * 1000) / 10 : 0
    }));

    return this.response({
      total: records.length,
      byReason: Object.entries(byReason).map(([reason, count]) => ({ reason, count, pct: records.length > 0 ? Math.round((count / records.length) * 1000) / 10 : 0 })).sort((a, b) => b.count - a.count),
      byTier,
      byTenure
    });
  }

  async submitNps(session: SessionPayload, payload: unknown) {
    assertSuperAdmin(session);
    const parsed = npsSchema.parse(payload);
    const nps = await prisma.npsResponse.create({ data: { schoolId: parsed.schoolId, score: parsed.score, comment: parsed.comment } });
    await this.audit(session, "CREATE", "NpsResponse", nps.id, { schoolId: parsed.schoolId, score: parsed.score }, parsed.schoolId);
    return this.response({ id: nps.id }, "NPS response recorded");
  }

  async npsAnalytics(session: SessionPayload) {
    assertSuperAdmin(session);
    const [responses, eligibleSchoolCount] = await Promise.all([
      prisma.npsResponse.findMany({ include: { school: { select: { name: true, plan: true, state: true } } }, orderBy: { createdAt: "desc" } }),
      // Response rate denominator: every non-deleted school has exactly one admin who could
      // answer a survey, so a school count is the real, honest eligible-respondent count.
      prisma.school.count({ where: { deletedAt: null } })
    ]);
    const total = responses.length;
    const promoters = responses.filter((r) => r.score >= 9).length;
    const detractors = responses.filter((r) => r.score <= 6).length;
    const npsScore = total > 0 ? Math.round(((promoters - detractors) / total) * 100) : 0;
    const responseRatePct = eligibleSchoolCount > 0 ? Math.round((total / eligibleSchoolCount) * 1000) / 10 : 0;

    function scoreNps(scores: number[]) {
      const p = scores.filter((s) => s >= 9).length;
      const d = scores.filter((s) => s <= 6).length;
      return scores.length > 0 ? Math.round(((p - d) / scores.length) * 100) : 0;
    }

    const byTierMap = new Map<string, number[]>();
    const byStateMap = new Map<string, number[]>();
    for (const r of responses) {
      byTierMap.set(r.school.plan, [...(byTierMap.get(r.school.plan) ?? []), r.score]);
      const state = r.school.state?.trim() || "Unspecified";
      byStateMap.set(state, [...(byStateMap.get(state) ?? []), r.score]);
    }
    const byTier = Array.from(byTierMap.entries())
      .map(([plan, scores]) => ({ plan, responses: scores.length, npsScore: scoreNps(scores) }))
      .sort((a, b) => b.npsScore - a.npsScore);

    // Combined tier + region breakdown for a single bars panel, matching the mockup's
    // "NPS by tier and region" — tagged so the frontend can label each row's kind.
    const byTierAndRegion = [
      ...byTier.map((row) => ({ label: `${row.plan} tier`, kind: "tier" as const, responses: row.responses, npsScore: row.npsScore })),
      ...Array.from(byStateMap.entries())
        .map(([state, scores]) => ({ label: state, kind: "region" as const, responses: scores.length, npsScore: scoreNps(scores) }))
        .sort((a, b) => b.responses - a.responses)
        .slice(0, 6)
    ];

    return this.response({
      npsScore,
      total,
      promoters,
      passives: total - promoters - detractors,
      detractors,
      responseRatePct,
      byTier,
      byTierAndRegion,
      lowScoreFlags: responses.filter((r) => r.score <= 6).slice(0, 20).map((r) => ({ id: r.id, schoolName: r.school.name, score: r.score, comment: r.comment, createdAt: r.createdAt.toISOString() })),
      comments: responses.filter((r) => r.comment).slice(0, 30).map((r) => ({ schoolName: r.school.name, score: r.score, comment: r.comment }))
    });
  }

  // Product > Adoption. Every school gets every module flag at signup and toggles them
  // voluntarily from their own configuration — there is no tier-based entitlement gate in
  // this codebase. So "adoption" here is genuinely a usage signal, not an entitlement gap,
  // and there is no real per-module price to attribute a fabricated "value at risk" figure
  // to; the gaps table instead reports the real school counts on each side of the gap.
  private readonly coreModules = ["admissions", "students", "staff", "classes", "subjects", "timetable", "attendance", "academics", "finance", "communications", "configuration", "operations"];
  private readonly stateHeatmapModules = ["attendance", "academics", "finance", "communications", "students", "timetable"];

  async productAdoption(session: SessionPayload) {
    assertSuperAdmin(session);
    const [schools, weeklyLogins] = await Promise.all([
      prisma.school.findMany({ where: { deletedAt: null }, select: { id: true, plan: true, state: true } }),
      prisma.auditLog.groupBy({ by: ["schoolId"], where: { action: "LOGIN", createdAt: { gte: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) } }, _count: true })
    ]);

    const totalSchools = schools.length;
    // Used, not switched on: a school counts for a module when it did something in it in the last 60 days.
    const used = await analytics.usage();
    const isEnabled = (school: (typeof schools)[number], module: string) => Boolean(used.get(module as never)?.has(school.id));

    const overallAdoption = this.coreModules.map((module) => {
      const using = schools.filter((s) => isEnabled(s, module)).length;
      return { module, schoolsUsing: using, adoptionPct: totalSchools > 0 ? Math.round((using / totalSchools) * 1000) / 10 : 0 };
    });
    const adoptionIndex = overallAdoption.length > 0 ? Math.round(overallAdoption.reduce((sum, m) => sum + m.adoptionPct, 0) / overallAdoption.length) : 0;
    const belowFloor = overallAdoption.filter((m) => m.adoptionPct < 40);

    const tiers: SubscriptionPlan[] = ["BASIC", "STANDARD", "PROFESSIONAL", "ENTERPRISE", "CUSTOM"];
    const schoolsByTier = new Map(tiers.map((tier) => [tier, schools.filter((s) => s.plan === tier)]));
    const heatmapByTier = this.coreModules.map((module) => ({
      module,
      cells: tiers.map((tier) => {
        const group = schoolsByTier.get(tier) ?? [];
        if (group.length === 0) return null;
        return Math.round((group.filter((s) => isEnabled(s, module)).length / group.length) * 1000) / 10;
      })
    }));
    const tierColumns = tiers.map((tier) => ({ plan: tier, schoolCount: (schoolsByTier.get(tier) ?? []).length }));

    const gaps = belowFloor
      .map((m) => ({ module: m.module, adoptionPct: m.adoptionPct, schoolsUsing: m.schoolsUsing, schoolsNotUsing: totalSchools - m.schoolsUsing }))
      .sort((a, b) => a.adoptionPct - b.adoptionPct);

    const byState = new Map<string, (typeof schools)[number][]>();
    for (const school of schools) {
      const state = school.state?.trim() || "Unspecified";
      byState.set(state, [...(byState.get(state) ?? []), school]);
    }
    const heatmapByState = Array.from(byState.entries())
      .map(([state, group]) => ({
        state,
        schoolCount: group.length,
        cells: this.stateHeatmapModules.map((module) => Math.round((group.filter((s) => isEnabled(s, module)).length / group.length) * 1000) / 10)
      }))
      .sort((a, b) => b.schoolCount - a.schoolCount);

    return this.response({
      schoolsActiveThisWeek: weeklyLogins.length,
      adoptionIndex,
      modulesTracked: this.coreModules.length,
      modulesBelowFloor: belowFloor.length,
      topModule: overallAdoption.slice().sort((a, b) => b.adoptionPct - a.adoptionPct)[0] ?? null,
      tierColumns,
      heatmapByTier,
      heatmapByState,
      stateHeatmapModules: this.stateHeatmapModules,
      gaps
    });
  }

  async listCustomReports(session: SessionPayload) {
    assertSuperAdmin(session);
    return this.response(await analytics.list(session));
  }

  async createCustomReport(session: SessionPayload, payload: unknown) {
    assertSuperAdmin(session);
    return this.response(await analytics.save(session, payload), "Custom report saved");
  }

  async runCustomReport(session: SessionPayload, reportId: string) {
    assertSuperAdmin(session);
    return this.response(await analytics.runReport(session, reportId));
  }

  async infrastructureMonitoring(session: SessionPayload) {
    assertAnyPlatformRole(session, technicalRoles, "Infrastructure monitoring is restricted to CTO, technical, and Super Admin roles.");
    const now = new Date();
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const [apiUsage, pendingSync, failedSync, oldestSync, pendingDrafts, notificationLogs, backups] = await Promise.all([
      prisma.apiUsageLog.findMany({ where: { createdAt: { gte: oneDayAgo } }, select: { status: true, durationMs: true } }),
      prisma.syncDraft.count({ where: { syncedAt: null, school: { deletedAt: null } } }),
      prisma.syncDraft.count({ where: { syncedAt: null, createdAt: { lt: oneDayAgo }, school: { deletedAt: null } } }),
      prisma.syncDraft.findFirst({ where: { syncedAt: null, school: { deletedAt: null } }, orderBy: { createdAt: "asc" }, include: { school: { select: { name: true } } } }),
      prisma.syncDraft.findMany({
        where: { syncedAt: null, school: { deletedAt: null } },
        select: { schoolId: true, createdAt: true, state: true, school: { select: { name: true } } }
      }),
      prisma.notificationLog.findMany({ where: { sentAt: { gte: thirtyDaysAgo } }, select: { channel: true, status: true } }),
      prisma.backupRecord.findMany({ orderBy: { startedAt: "desc" }, take: 30, include: { school: { select: { name: true } } } })
    ]);

    // What this server and its database are doing right now — measured, not estimated.
    const dbStart = Date.now();
    await prisma.$queryRaw`select 1`;
    const dbPingMs = Date.now() - dbStart;
    const fiveMinutesAgo = new Date(now.getTime() - 5 * 60 * 1000);
    const [activeSessions, pageLoads] = await Promise.all([
      prisma.platformSession.findMany({ where: { revokedAt: null, lastActivityAt: { gte: fiveMinutesAgo } }, select: { userId: true } }),
      prisma.pageLoadSample.findMany({ where: { createdAt: { gte: thirtyDaysAgo } }, select: { loadMs: true, connection: true }, take: 20000 })
    ]);
    const p75 = (values: number[]) => (values.length ? values.slice().sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * 0.75))] : null);
    const slow = pageLoads.filter((sample) => sample.connection === "3g" || sample.connection === "2g" || sample.connection === "slow-2g");
    const cpus = os.cpus().length || 1;
    const runtime = {
      cpuPercent: Math.min(100, Math.round((os.loadavg()[0] / cpus) * 1000) / 10),
      loadAverage: Math.round(os.loadavg()[0] * 100) / 100, cpuCores: cpus,
      memoryMb: Math.round(process.memoryUsage().rss / 1_048_576), systemMemoryPercent: Math.round((1 - os.freemem() / os.totalmem()) * 100),
      processUptimeMinutes: Math.round(process.uptime() / 60),
      dbPingMs,
      concurrentUsers: new Set(activeSessions.map((row) => row.userId)).size,
      pageLoad: { samples: pageLoads.length, p75Ms: p75(pageLoads.map((sample) => sample.loadMs)), slowSamples: slow.length, slowP75Ms: p75(slow.map((sample) => sample.loadMs)) }
    };

    // Uptime & performance.
    const apiUptime = await this.uptime30d();
    const durations = apiUsage.filter((a) => typeof a.durationMs === "number").map((a) => a.durationMs as number);
    const avgResponseMs: number | null = durations.length ? Math.round(durations.reduce((s, d) => s + d, 0) / durations.length) : null;

    // Sync queue.
    const oldestSyncAgeHours = oldestSync ? Math.round(((now.getTime() - oldestSync.createdAt.getTime()) / (60 * 60 * 1000)) * 10) / 10 : 0;
    const syncFailureRate = pendingSync > 0 ? Math.round((failedSync / pendingSync) * 1000) / 10 : 0;
    const ageHoursOf = (createdAt: Date) => (now.getTime() - createdAt.getTime()) / (60 * 60 * 1000);
    const avgQueueAgeHours = pendingDrafts.length
      ? Math.round((pendingDrafts.reduce((sum, draft) => sum + ageHoursOf(draft.createdAt), 0) / pendingDrafts.length) * 10) / 10
      : 0;
    const bySchool = new Map<string, { schoolName: string; queued: number; oldestAgeHours: number; refused: number; conflicts: number }>();
    for (const draft of pendingDrafts) {
      const ageHours = ageHoursOf(draft.createdAt);
      const row = bySchool.get(draft.schoolId) ?? { schoolName: draft.school.name, queued: 0, oldestAgeHours: 0, refused: 0, conflicts: 0 };
      row.queued += 1;
      if (draft.state === "REJECTED") row.refused += 1;
      if (draft.state === "CONFLICT") row.conflicts += 1;
      if (ageHours > row.oldestAgeHours) row.oldestAgeHours = ageHours;
      bySchool.set(draft.schoolId, row);
    }
    const perSchoolSync = Array.from(bySchool.values())
      .sort((a, b) => b.oldestAgeHours - a.oldestAgeHours)
      .slice(0, 10)
      .map((row) => ({
        schoolName: row.schoolName,
        queued: row.queued,
        refused: row.refused,
        conflicts: row.conflicts,
        oldestAgeHours: Math.round(row.oldestAgeHours * 10) / 10,
        status: row.oldestAgeHours > 6 || row.refused >= 5 ? "CRITICAL" : row.oldestAgeHours > 2 || row.refused > 0 || row.conflicts > 0 ? "WARNING" : "HEALTHY"
      }));

    // Delivery health per channel.
    const channels = ["EMAIL", "SMS", "WHATSAPP"] as const;
    const deliveryHealth = channels.map((ch) => {
      const logs = notificationLogs.filter((l) => l.channel === ch);
      const count = (...statuses: string[]) => logs.filter((l) => statuses.includes(l.status.toUpperCase())).length;
      const sent = count("SENT", "DELIVERED", "SUCCESS", "COMPLETED");
      const failed = count("FAILED");
      // Only messages that actually left (or tried to) count toward the rate. Queued rows have not been tried, and
      // MOCK_SENT rows are from before delivery was real — neither is a delivery or a failure.
      const attempted = sent + failed;
      const failureRate = attempted ? Math.round((failed / attempted) * 1000) / 10 : 0;
      const queued = count("QUEUED", "HELD", "SENDING");
      // A channel with no provider connected has not failed — nothing was ever tried — but it is not healthy either: while messages
      // wait on it, it is Critical, and with nothing waiting it simply reads Not connected. Healthy is only ever said of a working channel.
      const connected = ch === "EMAIL" ? Boolean(process.env.SMTP_HOST) : process.env.DELIVERY_ENABLED === "true" && CARRIERS[ch === "SMS" ? "SMS" : "WHATSAPP"].configured();
      const status = !connected ? (queued ? "CRITICAL" : "NOT_CONNECTED") : deliveryFailureLevel(ch, failureRate) === "NOT_MEASURED" ? "HEALTHY" : deliveryFailureLevel(ch, failureRate);
      return { channel: ch, total: logs.length, sent, failed, queued, simulated: count("MOCK_SENT"), failureRate, status };
    });

    // Integration status: real for the two payment gateways (env-key gated) and
    // transactional email (SMTP, console-log fallback when unconfigured); SMS and
    // WhatsApp are not wired to a real provider yet — every send there goes through
    // the same mock notifier, so their status reflects that honestly rather than
    // claiming a live channel.
    const lastSuccessfulBackup = backups.find((b) => ["SUCCESS", "COMPLETED", "COMPLETED_SUCCESSFULLY"].includes(b.status.toUpperCase()));
    const deliveryOn = process.env.DELIVERY_ENABLED === "true";
    const integrationList = [
      { name: "Transactional email (SMTP)", checkFrequency: "Every 5 minutes", status: process.env.SMTP_HOST ? deliveryHealth.find((d) => d.channel === "EMAIL")!.status : "NOT_CONNECTED", onFailure: process.env.SMTP_HOST ? "Row marked failed with the mail server's reason; sign-in codes and alerts fall back to a log line" : "Falls back to a console log entry — nothing is actually sent" },
      { name: "SMS (Termii)", checkFrequency: "Every queued message", status: deliveryOn && CARRIERS.SMS.configured() ? deliveryHealth.find((d) => d.channel === "SMS")!.status : "NOT_CONNECTED", onFailure: deliveryOn && CARRIERS.SMS.configured() ? "The row is marked failed with the carrier's reason; retried up to the attempt limit" : "Messages stay queued — nothing is sent until the delivery worker is switched on and the SMS carrier is connected" },
      { name: "WhatsApp Business API", checkFrequency: "Every queued message", status: deliveryOn && CARRIERS.WHATSAPP.configured() ? deliveryHealth.find((d) => d.channel === "WHATSAPP")?.status ?? "HEALTHY" : "NOT_CONNECTED", onFailure: deliveryOn && CARRIERS.WHATSAPP.configured() ? "The row is marked failed with Meta's reason; retried up to the attempt limit, and a template Meta rejected is never sent" : "Messages stay queued — nothing is sent until the delivery worker is switched on and WhatsApp Business is connected" },
      { name: "Paystack", checkFrequency: "Every 5 minutes", status: process.env.PAYSTACK_SECRET_KEY ? "HEALTHY" : "NOT_CONNECTED", onFailure: "Alert Finance Lead + CTO" },
      { name: "Flutterwave", checkFrequency: "Every 5 minutes", status: process.env.FLUTTERWAVE_SECRET_KEY ? "HEALTHY" : "NOT_CONNECTED", onFailure: "Alert Finance Lead + CTO" },
      { name: "Object storage (S3-compatible)", checkFrequency: "Not applicable", status: process.env.S3_BUCKET ? "PARTIAL" : "NOT_CONNECTED", onFailure: process.env.S3_BUCKET ? "Configured, but uploads are not yet sent to it; files are held in the database" : "Not needed yet: documents and photos (up to about 1.5 MB each) are kept in the platform database, which is backed up. Larger files would need this." }
    ];
    const ownerRows = await prisma.integrationOwner.findMany();
    const ownerPeople = await prisma.user.findMany({ where: { id: { in: ownerRows.map((row) => row.ownerId) } }, select: { id: true, firstName: true, lastName: true } });
    const ownerName = new Map(ownerPeople.map((person) => [person.id, `${person.firstName} ${person.lastName}`]));
    const integrations = integrationList.map((entry) => {
      const owner = ownerRows.find((row) => row.name === entry.name);
      return { ...entry, ownerId: owner?.ownerId ?? null, owner: owner ? (ownerName.get(owner.ownerId) ?? null) : null };
    });

    return this.response({
      uptime: {
        apiUptime,
        avgResponseMs,
        // Nothing measured is "not measured", never "Healthy": a figure with no requests behind it says so.
        apiUptimeStatus: uptimeLevel(apiUptime),
        responseStatus: responseLevel(avgResponseMs),
        requestsLast24h: apiUsage.length
      },
      syncQueue: {
        pending: pendingSync,
        failedOver24h: failedSync,
        oldestAgeHours: oldestSyncAgeHours,
        oldestSchool: oldestSync?.school.name ?? null,
        failureRate: syncFailureRate,
        status: oldestSyncAgeHours > 6 || syncFailureLevel(syncFailureRate) === "CRITICAL" ? "CRITICAL" : oldestSyncAgeHours > 2 || syncFailureLevel(syncFailureRate) === "WARNING" ? "WARNING" : "HEALTHY",
        avgQueueAgeHours: avgQueueAgeHours,
        schoolsWithPending: bySchool.size,
        perSchool: perSchoolSync
      },
      deliveryHealth,
      integrations,
      runtime,
      backups: {
        lastSuccessfulAt: lastSuccessfulBackup?.endedAt?.toISOString() ?? lastSuccessfulBackup?.startedAt.toISOString() ?? null,
        lastVerifiedAt: backups.find((b) => b.verifiedAt)?.verifiedAt?.toISOString() ?? null,
        lastRestoreTestAt: backups.find((b) => b.restoreTestedAt && b.status === "SUCCESS")?.restoreTestedAt?.toISOString() ?? null,
        lastRestoreResult: backups.find((b) => b.restoreTestedAt && b.status === "SUCCESS")?.restoreResult ?? null,
        region: objectStore() ? process.env.BACKUP_REGION ?? `the ${objectStore()!.bucket} storage bucket` : "this server only",
        offsite: Boolean(objectStore()),
        everyHours: backupEveryHours(),
        scheduled: process.env.BACKUP_SCHEDULER === "on",
        retentionDays: Number(process.env.BACKUP_KEEP_DAYS ?? 14),
        recent: backups.map((b) => ({ id: b.id, scope: b.scope, status: b.status, sizeMb: b.sizeMb, school: b.school?.name ?? "Platform", startedAt: b.startedAt.toISOString(), endedAt: b.endedAt?.toISOString(), verified: Boolean(b.verifiedAt), restoreTested: Boolean(b.restoreTestedAt), sha256: b.sha256, note: b.note, reason: b.reason, location: b.location }))
      },
      generatedAt: now.toISOString(),
      recentWindow: twoHoursAgo.toISOString()
    });
  }

  /** A real backup, made now: a pg_dump file that is hashed, read back, and — when asked — restored into an empty database. */
  async triggerBackup(session: SessionPayload, payload?: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "DEVELOPER", "SUPER_ADMIN"]), "Manual backups are restricted to CTO and Super Admin.");
    const input = z.object({ verifyArchive: zBool(true), restoreTest: zBool(false), reason: z.string().trim().optional() }).parse(payload ?? {});
    const record = await this.backupService.backup({ verify: Boolean(input.verifyArchive), restoreTest: Boolean(input.restoreTest), reason: input.reason, actorId: session.userId });
    await this.audit(session, "SETTINGS_UPDATE", "BackupRecord", record.id, { manual: true, status: record.status, verified: Boolean(record.verifiedAt), restoreTested: Boolean(record.restoreTestedAt) }, null);
    if (record.status !== "SUCCESS") throw new BadRequestException(record.note ?? "The backup failed.");
    return this.response({ id: record.id, status: record.status, sizeMb: record.sizeMb, verified: Boolean(record.verifiedAt), restoreTested: Boolean(record.restoreTestedAt), note: record.note }, record.restoreTestedAt ? "Backup made, read back and restored successfully" : record.verifiedAt ? "Backup made and read back successfully" : "Backup made");
  }

  async listSyncFailures(session: SessionPayload) {
    assertAnyPlatformRole(session, new Set<UserRole>([...technicalRoles, "SUPPORT_AGENT"]), "Sync failure logs are restricted to technical and support platform roles.");
    const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const drafts = await prisma.syncDraft.findMany({
      where: { syncedAt: null, createdAt: { lt: oneDayAgo }, school: { deletedAt: null } },
      include: { school: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
      take: 100
    });
    return this.response(drafts.map((d) => ({
      id: d.id,
      schoolName: d.school.name,
      type: d.type,
      ageHours: Math.round(((Date.now() - d.createdAt.getTime()) / (60 * 60 * 1000)) * 10) / 10,
      createdAt: d.createdAt.toISOString()
    })));
  }

  async listConfigLibrary(session: SessionPayload) {
    assertSuperAdmin(session);
    return this.response(await templates.overview());
  }

  async upsertCurriculumTemplate(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "DEVELOPER", "SUPER_ADMIN"]), "Editing the curriculum library is restricted to Product Lead and Super Admin.");
    return this.response(await templates.saveCurriculum(session, payload), "Curriculum template saved as a draft");
  }

  async upsertGradingScaleTemplate(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "DEVELOPER", "SUPER_ADMIN"]), "Editing the grading scale library is restricted to Product Lead and Super Admin.");
    return this.response(await templates.saveGrading(session, payload), "Grading scale saved as a draft");
  }

  async upsertReportCardTemplate(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "DEVELOPER", "SUPER_ADMIN"]), "Editing the report card library is restricted to Product Lead and Super Admin.");
    const parsed = reportCardTemplateSchema.parse(payload);
    const template = await prisma.reportCardTemplate.upsert({
      where: { name: parsed.name },
      create: { name: parsed.name, layoutConfig: { layout: parsed.layout, ...(parsed.bestFor ? { bestFor: parsed.bestFor } : {}) }, applicableCurricula: parsed.applicableCurricula, availableToTiers: parsed.availableToTiers, isActive: parsed.isActive ?? false },
      update: { layoutConfig: { layout: parsed.layout, ...(parsed.bestFor !== undefined ? { bestFor: parsed.bestFor } : {}) }, applicableCurricula: parsed.applicableCurricula, availableToTiers: parsed.availableToTiers, ...(parsed.isActive === undefined ? {} : { isActive: parsed.isActive }) }
    });
    await this.audit(session, "UPDATE", "ReportCardTemplate", template.id, { name: parsed.name }, null);
    return this.response({ id: template.id }, "Report card template saved");
  }

  async listInternalTeam(session: SessionPayload, query: unknown = {}) {
    assertSuperAdmin(session);
    const parsed = pageSchema.parse(query);
    const where: Prisma.UserWhereInput = {
      role: { in: parsed.role ? [parsed.role.toUpperCase() as UserRole] : Array.from(platformRoles) },
      ...(parsed.status === "REVOKED" ? { deletedAt: { not: null } } : parsed.status ? { deletedAt: null, isActive: parsed.status.toUpperCase() !== "SUSPENDED" } : {}),
      ...(parsed.search
        ? {
            OR: [
              { firstName: { contains: parsed.search, mode: "insensitive" } },
              { lastName: { contains: parsed.search, mode: "insensitive" } },
              { email: { contains: parsed.search, mode: "insensitive" } }
            ]
          }
        : {})
    };
    const members = await prisma.user.findMany({
      where,
      select: { id: true, firstName: true, lastName: true, email: true, phone: true, role: true, isActive: true, deletedAt: true, lastLoginAt: true, createdAt: true },
      orderBy: { createdAt: "asc" }
    });
    return this.response(members.map((m) => ({
      id: m.id,
      name: `${m.firstName} ${m.lastName}`,
      email: m.email,
      phone: m.phone ?? undefined,
      role: m.role,
      status: m.deletedAt ? "REVOKED" : m.isActive ? "ACTIVE" : "SUSPENDED",
      lastLoginAt: m.lastLoginAt?.toISOString(),
      createdAt: m.createdAt.toISOString(),
      revokedAt: m.deletedAt?.toISOString()
    })));
  }

  async createInternalUser(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "SUPER_ADMIN"]), "Only Super Admin can create internal accounts.");
    const parsed = internalUserSchema.parse(payload);
    const email = parsed.email.toLowerCase();
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) throw new BadRequestException("A user with this email already exists.");
    const actor = await prisma.user.findFirst({ where: { OR: [{ id: session.userId }, { email: session.email }] }, select: { schoolId: true } });
    if (!actor) throw new NotFoundException("Acting account not found.");
    const tempPassword = `FutureRealm${Math.floor(100000 + Math.random() * 900000)}!`;
    const user = await prisma.user.create({
      data: { schoolId: actor.schoolId, email, firstName: parsed.firstName, lastName: parsed.lastName, role: parsed.role, passwordHash: hashPassword(tempPassword), passwordResetRequired: true }
    });
    if (parsed.departmentId || parsed.managerId || parsed.level || parsed.scopeStates || parsed.dataScope || parsed.staffNumber || parsed.isExternal) {
      await teamAccess.saveProfile(session, user.id, { departmentId: parsed.departmentId, managerId: parsed.managerId, level: parsed.level, scopeStates: parsed.scopeStates, dataScope: parsed.dataScope, staffNumber: parsed.staffNumber, isExternal: parsed.isExternal });
    }
    // Apply the role's default permission grid, if a template exists.
    const template = await prisma.internalPermissionTemplate.findUnique({ where: { roleName: parsed.role } });
    if (template && template.defaultGrid && typeof template.defaultGrid === "object") {
      const grid = template.defaultGrid as Record<string, string>;
      await prisma.$transaction(Object.entries(grid).map(([moduleId, accessLevel]) =>
        prisma.internalPermissionGrid.upsert({ where: { userId_moduleId: { userId: user.id, moduleId } }, create: { userId: user.id, moduleId, accessLevel }, update: { accessLevel } })
      ));
    }
    await sendNotification({ channel: "EMAIL", recipient: email, title: "Welcome to the Future Realm platform team", body: `Your internal account has been created with the ${parsed.role} role. A temporary password has been set — change it on first login, and turn on two-factor authentication from your profile whenever you're ready.` });
    await this.audit(session, "CREATE", "InternalUser", user.id, { email, role: parsed.role, department: parsed.department }, null);
    return this.response({ id: user.id, temporaryPassword: tempPassword }, "Internal account created");
  }

  async revokeInternalUser(session: SessionPayload, userId: string) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "SUPER_ADMIN"]), "Only Super Admin can offboard internal accounts.");
    const user = await prisma.user.findFirst({ where: { id: userId, role: { in: Array.from(platformRoles) } } });
    if (!user) throw new NotFoundException("Internal user not found.");
    // Instant offboarding: deactivate, revoke sessions, revoke time-bound grants.
    await prisma.$transaction([
      prisma.user.update({ where: { id: userId }, data: { isActive: false, suspendedAt: new Date(), deletedAt: new Date() } }),
      prisma.platformSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),
      prisma.internalAccessGrant.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } })
    ]);
    // Every live sign-in of theirs ends on its next request: the guard reads the account and the session record on each one.
    forgetAccountState(userId);
    await this.audit(session, "DELETE", "InternalUser", userId, { offboarded: true }, null);
    return this.response({ id: userId }, "Internal account offboarded — access revoked immediately");
  }

  async listDepartments(session: SessionPayload) {
    assertSuperAdmin(session);
    const departments = await prisma.internalDepartment.findMany({ include: { lead: true }, orderBy: { name: "asc" } });
    return this.response(departments.map((d) => ({
      id: d.id,
      name: d.name,
      lead: d.lead ? `${d.lead.firstName} ${d.lead.lastName}` : "Unassigned",
      leadEmail: d.lead?.email,
      permissionCeiling: d.permissionCeiling,
      createdAt: d.createdAt.toISOString()
    })));
  }

  async upsertDepartment(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "SUPER_ADMIN"]), "Only Super Admin can manage departments.");
    const parsed = internalDepartmentSchema.parse(payload);
    let leadId: string | undefined;
    if (parsed.leadEmail) {
      const lead = await prisma.user.findFirst({ where: { email: parsed.leadEmail.toLowerCase(), role: { in: Array.from(platformRoles) } } });
      if (!lead) throw new NotFoundException("No internal team member found with that lead email.");
      leadId = lead.id;
    }
    const department = await prisma.internalDepartment.upsert({
      where: { name: parsed.name },
      create: { name: parsed.name, leadId, permissionCeiling: parsed.permissionCeiling as Prisma.InputJsonValue | undefined },
      update: { leadId, permissionCeiling: parsed.permissionCeiling as Prisma.InputJsonValue | undefined }
    });
    await this.audit(session, "UPDATE", "InternalDepartment", department.id, { name: parsed.name }, null);
    return this.response({ id: department.id }, "Department saved");
  }

  async listPermissionTemplates(session: SessionPayload) {
    assertSuperAdmin(session);
    const templates = await prisma.internalPermissionTemplate.findMany({ orderBy: { roleName: "asc" } });
    return this.response(templates.map((t) => ({
      id: t.id,
      roleName: t.roleName,
      modules: t.defaultGrid && typeof t.defaultGrid === "object" ? Object.keys(t.defaultGrid as object).length : 0,
      defaultGrid: t.defaultGrid,
      updatedAt: t.updatedAt.toISOString()
    })));
  }

  async upsertPermissionTemplate(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "SUPER_ADMIN"]), "Only Super Admin can manage permission templates.");
    const parsed = permissionTemplateSchema.parse(payload);
    const template = await prisma.internalPermissionTemplate.upsert({
      where: { roleName: parsed.roleName },
      create: { roleName: parsed.roleName, defaultGrid: parsed.defaultGrid as Prisma.InputJsonValue },
      update: { defaultGrid: parsed.defaultGrid as Prisma.InputJsonValue }
    });
    forgetAccess();
    await this.audit(session, "UPDATE", "InternalPermissionTemplate", template.id, { roleName: parsed.roleName }, null);
    return this.response({ id: template.id }, "Permission template saved");
  }

  async getInternalUserPermissions(session: SessionPayload, userId: string) {
    assertSuperAdmin(session);
    const [grid, grants] = await Promise.all([
      prisma.internalPermissionGrid.findMany({ where: { userId, accessLevel: { not: "INHERIT" } }, orderBy: { moduleId: "asc" } }),
      prisma.internalAccessGrant.findMany({ where: { userId }, include: { grantedBy: true }, orderBy: { createdAt: "desc" } })
    ]);
    return this.response({
      grid: grid.map((g) => ({ moduleId: g.moduleId, accessLevel: g.accessLevel })),
      grants: grants.map((g) => ({
        id: g.id,
        moduleId: g.moduleId,
        functionId: g.functionId,
        expiresAt: g.expiresAt?.toISOString(),
        expired: Boolean(g.expiresAt && g.expiresAt < new Date()),
        revoked: Boolean(g.revokedAt),
        grantedBy: g.grantedBy ? `${g.grantedBy.firstName} ${g.grantedBy.lastName}` : "Unknown",
        createdAt: g.createdAt.toISOString()
      }))
    });
  }

  async setPermissionGrid(session: SessionPayload, payload: unknown) {
    return this.response(await teamAccess.setGrid(session, payload), "Permission updated");
  }

  async listPermissionGridMatrix(session: SessionPayload) {
    assertSuperAdmin(session);
    return this.response(await teamAccess.matrix());
  }

  async grantTimeBoundAccess(session: SessionPayload, payload: unknown) {
    assertAnyPlatformRole(session, new Set<UserRole>(["PLATFORM_OWNER", "SUPER_ADMIN"]), "Only Super Admin can grant time-bound access.");
    const parsed = accessGrantSchema.parse(payload);
    if (parsed.expiresAt <= new Date()) throw new BadRequestException("Grant expiry must be in the future.");
    const grant = await prisma.internalAccessGrant.create({
      data: { userId: parsed.userId, grantedById: session.userId, moduleId: parsed.moduleId, functionId: parsed.functionId, expiresAt: parsed.expiresAt }
    });
    forgetAccess(parsed.userId);
    await this.audit(session, "UPDATE", "InternalAccessGrant", grant.id, { userId: parsed.userId, moduleId: parsed.moduleId, expiresAt: parsed.expiresAt.toISOString() }, null);
    return this.response({ id: grant.id }, "Time-bound access granted");
  }

  async listTimeBoundAccessGrants(session: SessionPayload) {
    assertSuperAdmin(session);
    const grants = await prisma.internalAccessGrant.findMany({
      where: { revokedAt: null },
      include: { user: true, grantedBy: true },
      orderBy: { expiresAt: "asc" }
    });
    const now = Date.now();
    return this.response(grants.map((grant) => {
      const daysLeft = grant.expiresAt ? Math.ceil((grant.expiresAt.getTime() - now) / (24 * 60 * 60 * 1000)) : null;
      return {
        id: grant.id,
        name: `${grant.user.firstName} ${grant.user.lastName}`,
        email: grant.user.email,
        moduleId: grant.moduleId,
        functionId: grant.functionId,
        grantedBy: grant.grantedBy ? `${grant.grantedBy.firstName} ${grant.grantedBy.lastName}` : "Unknown",
        expiresAt: grant.expiresAt?.toISOString() ?? null,
        daysLeft,
        expired: daysLeft !== null && daysLeft < 0
      };
    }));
  }

  async teamActivityDashboard(session: SessionPayload) {
    assertSuperAdmin(session);
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const members = await prisma.user.findMany({ where: { role: { in: Array.from(platformRoles) }, deletedAt: null }, select: { id: true, firstName: true, lastName: true, role: true, lastLoginAt: true } });
    const [ticketsByAgent, schoolsOnboarded, actionsByActor, paymentsByRecorder] = await Promise.all([
      prisma.supportTicket.groupBy({ by: ["assignedToId"], where: { resolvedAt: { gte: thirtyDaysAgo }, assignedToId: { not: null } }, _count: { assignedToId: true } }),
      prisma.school.count({ where: { createdAt: { gte: thirtyDaysAgo }, deletedAt: null } }),
      prisma.auditLog.groupBy({ by: ["actorId"], where: { createdAt: { gte: thirtyDaysAgo }, actorId: { not: null } }, _count: { actorId: true } }),
      prisma.payment.groupBy({ by: ["recordedById"], where: { recordedById: { not: null }, paidAt: { gte: thirtyDaysAgo }, status: "SUCCESS" }, _sum: { amount: true } })
    ]);
    const profiles = await prisma.internalProfile.findMany({ where: { userId: { in: members.map((m) => m.id) } }, select: { userId: true, departmentId: true } });
    const departments = await prisma.internalDepartment.findMany({ select: { id: true, name: true } });
    const departmentName = new Map(departments.map((d) => [d.id, d.name]));
    const departmentOf = new Map(profiles.map((p) => [p.userId, p.departmentId ? (departmentName.get(p.departmentId) ?? null) : null]));
    const ticketMap = new Map(ticketsByAgent.map((t) => [t.assignedToId, t._count.assignedToId]));
    const actionMap = new Map(actionsByActor.map((a) => [a.actorId, a._count.actorId]));
    const revenueMap = new Map(paymentsByRecorder.map((p) => [p.recordedById, Number(p._sum?.amount ?? 0)]));
    const totalRevenueReconciled = paymentsByRecorder.reduce((sum, p) => sum + Number(p._sum?.amount ?? 0), 0);
    return this.response({
      schoolsOnboardedThisMonth: schoolsOnboarded,
      totalRevenueReconciled,
      members: members.map((m) => ({
        id: m.id,
        name: `${m.firstName} ${m.lastName}`,
        role: m.role,
        department: departmentOf.get(m.id) ?? null,
        lastLoginAt: m.lastLoginAt?.toISOString(),
        ticketsResolved: ticketMap.get(m.id) ?? 0,
        actionsTaken: actionMap.get(m.id) ?? 0,
        revenueReconciled: revenueMap.get(m.id) ?? 0
      })).sort((a, b) => b.actionsTaken - a.actionsTaken)
    });
  }
}
