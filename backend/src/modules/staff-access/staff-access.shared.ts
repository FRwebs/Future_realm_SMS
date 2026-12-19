import { Prisma, UserRole } from "@prisma/client";

import { roleTemplateFor } from "../../../../src/lib/modules/school-access";
import { prisma } from "../../../../src/lib/db/prisma";
import { formatDay as writeDay } from "../../common/date-format";

/**
 * Small things every part of Staff & Access reads the same way: how a person is named,
 * what state their account is in, and a store for the records the school keeps here that
 * are not worth a table of their own (delegations, sensitive groups, leave policies,
 * process flows, KPI sets).
 */

export const DAY_MS = 86_400_000;

export function fullName(user: { firstName: string; lastName: string; preferredName?: string | null } | null | undefined): string {
  return user ? [user.firstName, user.lastName].filter(Boolean).join(" ") : "";
}

export function daysSince(date: Date | null | undefined, now = new Date()): number {
  return date ? Math.max(0, Math.floor((now.getTime() - date.getTime()) / DAY_MS)) : 0;
}

/** A role as a title: HEAD_OF_DEPARTMENT → "Head Of Department". */
export function roleTitle(role: string): string {
  return role
    .toLowerCase()
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/** The name of the template a role starts from, or its own title where it has none. */
export function templateName(role: UserRole): string {
  return roleTemplateFor(role as never) ?? roleTitle(role);
}

export type AccountState = "Active" | "Dormant" | "Never activated" | "Suspended";

export const ACTIVE_WITHIN_DAYS = 90;

/**
 * What state a staff account is in, read from what has actually happened to it.
 * Nobody types this: it is a fact about sign-ins.
 */
export function accountState(user: {
  accountStatus: string;
  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
}): { state: AccountState; days: number } {
  if (!user.isActive || user.accountStatus === "SUSPENDED" || user.accountStatus === "LOCKED" || user.accountStatus === "INACTIVE") {
    return { state: "Suspended", days: daysSince(user.lastLoginAt ?? user.createdAt) };
  }
  if (!user.lastLoginAt) return { state: "Never activated", days: daysSince(user.createdAt) };
  const days = daysSince(user.lastLoginAt);
  return { state: days >= ACTIVE_WITHIN_DAYS ? "Dormant" : "Active", days };
}

/* ───────────────────────── a store for what the school keeps here ───────────────────────── */

export class ConfigStore {
  constructor(private readonly schoolId: string, private readonly resource: string) {}

  async list<T = Record<string, unknown>>(): Promise<Array<{ id: string; code: string | null; name: string; data: T; updatedAt: Date }>> {
    const rows = await prisma.configurationItem.findMany({
      where: { schoolId: this.schoolId, resource: this.resource, deletedAt: null },
      orderBy: [{ displayOrder: "asc" }, { createdAt: "asc" }]
    });
    return rows.map((row) => ({ id: row.id, code: row.code, name: row.name, data: (row.data ?? {}) as T, updatedAt: row.updatedAt }));
  }

  async get<T = Record<string, unknown>>(code: string): Promise<{ id: string; name: string; data: T } | null> {
    const row = await prisma.configurationItem.findFirst({ where: { schoolId: this.schoolId, resource: this.resource, code, deletedAt: null } });
    return row ? { id: row.id, name: row.name, data: (row.data ?? {}) as T } : null;
  }

  async put(code: string, name: string, data: unknown, displayOrder = 0): Promise<string> {
    const existing = await prisma.configurationItem.findFirst({ where: { schoolId: this.schoolId, resource: this.resource, code } });
    const json = data as Prisma.InputJsonValue;
    if (existing) {
      await prisma.configurationItem.update({ where: { id: existing.id }, data: { name, data: json, deletedAt: null, status: "ACTIVE", displayOrder } });
      return existing.id;
    }
    const created = await prisma.configurationItem.create({ data: { schoolId: this.schoolId, resource: this.resource, code, name, data: json, displayOrder } });
    return created.id;
  }

  async remove(code: string): Promise<void> {
    await prisma.configurationItem.updateMany({ where: { schoolId: this.schoolId, resource: this.resource, code, deletedAt: null }, data: { deletedAt: new Date(), status: "ARCHIVED" } });
  }
}

export const store = (schoolId: string, resource: string) => new ConfigStore(schoolId, resource);

export function formatDay(date: Date | string | null | undefined): string {
  if (!date) return "—";
  const parsed = typeof date === "string" ? new Date(date) : date;
  return Number.isNaN(parsed.getTime()) ? "—" : writeDay(parsed, { day: "numeric", month: "short" });
}

export function monthYear(date: Date | null | undefined): string {
  return date ? date.toLocaleDateString("en-GB", { month: "short", year: "numeric" }) : "—";
}

/** What the add-staff wizard offers, and the account role each choice becomes. */
export const ROLE_CHOICES: Record<string, UserRole> = {
  "Subject Teacher": UserRole.SUBJECT_TEACHER,
  "Teaching Assistant": UserRole.TEACHING_ASSISTANT,
  "Cover / Substitute": UserRole.COVER_TEACHER,
  "Form Master": UserRole.CLASS_TEACHER,
  "Head of Department": UserRole.HEAD_OF_DEPARTMENT,
  "Exam Officer": UserRole.EXAM_OFFICER,
  Registrar: UserRole.ADMIN_OFFICER,
  "Admissions Officer": UserRole.ADMISSIONS_OFFICER,
  Bursar: UserRole.BURSAR,
  Accountant: UserRole.ACCOUNTANT,
  Librarian: UserRole.LIBRARIAN,
  "School Nurse": UserRole.SCHOOL_NURSE,
  Counsellor: UserRole.GUIDANCE_COUNSELLOR,
  "ICT Officer": UserRole.ICT_CBT_ADMIN,
  Receptionist: UserRole.RECEPTIONIST,
  "Security Officer": UserRole.SECURITY_OFFICER,
  "Maintenance Officer": UserRole.MAINTENANCE_OFFICER,
  "Transport Coordinator": UserRole.TRANSPORT_COORDINATOR,
  "Store Officer": UserRole.STORE_OFFICER,
  "Vice Principal (Academics)": UserRole.VICE_PRINCIPAL_ACADEMICS,
  "Vice Principal (Administration)": UserRole.VICE_PRINCIPAL_ADMINISTRATION,
  Principal: UserRole.PRINCIPAL
};

/**
 * The roles Add staff offers that no template covers at all. A few offered roles borrow another role's template
 * (Accountant reads as Bursar, Admissions Officer as Registrar, a Vice Principal as Head of Department or Registrar):
 * they are already described by that template and counted under it, so listing them again as having none, with nobody
 * on them, would be wrong.
 */
export function rolesWithoutTemplate(templateNames: string[]): string[] {
  return Object.entries(ROLE_CHOICES)
    .filter(([name, role]) => !templateNames.includes(name) && !roleTemplateFor(role as never))
    .map(([name]) => name);
}
