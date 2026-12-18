import { APPROVES, KEEP, LEGACY_SCOPES, SCOPES, TEACHING_TEMPLATES, scopeShown } from "@/lib/domain/access-choices";
import { ENFORCED_SCOPES } from "@/lib/domain/data-scope";
import { forgetDataScopes, scopesOpenTo } from "../../common/data-scope";
import { forgetTeachingScope } from "../../common/teaching-scope";
import { TEACHING_ROLES, notifyStaff } from "../attendance-management/attendance.shared";
import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { AuditAction, PermissionOverrideType, Prisma, UserRole } from "@prisma/client";
import { z } from "zod";

import { canManageRole, isOwnerRole, isPlatformRole, isSchoolStaffRole } from "../../../../src/lib/auth/role-architecture";
import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import {
  schoolModuleActions,
  schoolModules,
  schoolPermissionKey,
  schoolPermissionKeysForRoleTemplate,
  schoolRoleTemplates,
  type SchoolModule,
  type SchoolModuleAction
} from "../../../../src/lib/modules/school-modules";
import { roleTemplateFor } from "../../../../src/lib/modules/school-access";
import { RolesManagementService } from "../roles-management/roles-management.service";
import { ROLE_CHOICES, accountState, fullName, store, templateName } from "./staff-access.shared";
import { flag } from "../../../../src/lib/domain/flag";
import { feeSightOf, FEE_CHOICE, ownSight, sightLabel, TEMPLATE_FEES, widestSight } from "../../../../src/lib/domain/fee-sight";
import { isOwnRole } from "../../common/added-roles";
import { addedRoleSights, feeSightFor } from "../../common/fee-sight";
import { dayAt } from "../../../../src/lib/school-clock";

/**
 * Who can reach what — read from the permission keys themselves.
 *
 * The sixteen modules × their tabs × six actions are real permission keys
 * (`attendance.register.view`). A person holds the keys their role template carries,
 * plus any custom role they were put on, plus whatever was granted or taken from them
 * individually. This service reads that and writes the last of those: an individual grant
 * or refusal, which is exactly what "above" and "below their template" mean.
 */

export const ACTIONS = schoolModuleActions;
export type Action = SchoolModuleAction;

const LEVELS = ["No access", "View only", "Can work", "Full"] as const;

/** The role each template name belongs to when somebody is moved onto it. */
const ROLE_FOR_TEMPLATE: Record<string, UserRole> = {
  Proprietor: UserRole.PROPRIETOR,
  Principal: UserRole.PRINCIPAL,
  "Exam Officer": UserRole.EXAM_OFFICER,
  Bursar: UserRole.BURSAR,
  Registrar: UserRole.ADMIN_OFFICER,
  "Head of Department": UserRole.HEAD_OF_DEPARTMENT,
  "Form Master": UserRole.CLASS_TEACHER,
  "Subject Teacher": UserRole.SUBJECT_TEACHER,
  "Teaching Assistant": UserRole.TEACHING_ASSISTANT,
  "Cover / Substitute": UserRole.COVER_TEACHER,
  "School Nurse": UserRole.SCHOOL_NURSE,
  Counsellor: UserRole.GUIDANCE_COUNSELLOR,
  "ICT Officer": UserRole.ICT_CBT_ADMIN
};

export type AccessProfile = {
  scope?: string;
  fees?: string;
  /** The fee level was chosen for this person on purpose, so it holds even where it is narrower than their role's. */
  feesSet?: boolean;
  approve?: string;
  scopeEnds?: string;
  twoStep?: boolean;
  exports?: boolean;
  messaging?: string[];
  accessEnds?: string;
  historic?: string;
};

export type SensitiveGroup = {
  name: string;
  why: string;
  covers: string[];
  roles: string[];
  holders: string[];
  typedReason: boolean;
  password: boolean;
  notify: string;
  approval: string;
  expiry: string;
  review: string;
  tellHolders: boolean;
  createdAt: string;
};

export type Delegation = {
  userId: string;
  holds: string;
  grantedBy: string;
  grantedById: string | null;
  grantedOn: string;
  expiresOn: string | null;
  reason: string;
};

const gridRowKey = (module: SchoolModule, tabSlug: string) => `${module.slug}.${tabSlug}`;
const allGridKeys = schoolModules.flatMap((module) => module.tabs.flatMap((tab) => ACTIONS.map((action) => schoolPermissionKey(module.slug, tab.slug, action))));
const gridKeySet = new Set(allGridKeys);

function slugify(value: string): string {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

const gridSchema = z.object({
  /** "module": ticks are `moduleSlug|Action`; "tabs": ticks are `moduleSlug.tabSlug|Action` inside `moduleSlug`; "full": every row. */
  scope: z.enum(["module", "tabs", "full"]),
  moduleSlug: z.string().optional(),
  ticks: z.array(z.string()),
  reason: z.string().trim().optional()
});

const profileSchema = z.object({
  scope: z.string().trim().optional(),
  fees: z.string().trim().optional(),
  approve: z.string().trim().optional(),
  scopeEnds: z.string().trim().optional().or(z.literal("")),
  historic: z.string().trim().optional(),
  reason: z.string().trim().optional()
});

type ScheduledRole = { userId: string; role: string; due: string; fromRole: string; body: Record<string, unknown>; by: { userId: string; role: string } };

/** What a data scope or an approval right may be: the standard choices, the wordings the role templates carry, and the older ones already on records. */
const knownScopes = () => new Set<string>([...SCOPES, ...LEGACY_SCOPES, ...schoolRoleTemplates.map((template) => template.dataScope)]);
const knownApprovals = () => new Set<string>([...APPROVES, ...schoolRoleTemplates.map((template) => template.canApprove)]);

const changeRoleSchema = z.object({
  role: z.string().min(1, "Choose the new role."),
  scope: z.string().optional(),
  approve: z.string().optional(),
  individual: z.string().optional(),
  sensitive: z.string().optional(),
  routed: z.string().optional(),
  effective: z.string().optional(),
  effectiveDate: z.string().optional().or(z.literal("")),
  /** Who takes over their form class and their subject classes as the role changes; blank keeps them. */
  formTo: z.string().optional(),
  subjectsTo: z.string().optional(),
  reason: z.string().trim().min(3, "Say why the role is changing."),
  tell: flag().optional()
});

const sensitiveSchema = z.object({
  name: z.string().trim().min(3, "Name the group."),
  why: z.string().trim().min(3, "Say why these are held separately."),
  covers: z.array(z.string()).min(1, "Tick at least one record type."),
  roles: z.array(z.string()).default([]),
  holders: z.array(z.string()).default([]),
  typedReason: flag().default(true),
  password: flag().default(true),
  notify: z.string().default("Nobody — the log is enough"),
  approval: z.string().default("The Proprietor’s approval"),
  expiry: z.string().default("At the end of each session"),
  review: z.string().default("Term · at recertification"),
  tellHolders: flag().default(true)
});

const customRoleSchema = z.object({
  name: z.string().trim().min(2, "Name the role."),
  purpose: z.string().trim().min(3, "Say what the role is for."),
  startFrom: z.string().default("An empty role"),
  modules: z.array(z.string()).default([]),
  ticks: z.array(z.string()).default([]),
  scope: z.string().default("Only their own subject-arms"),
  fees: z.string().default("Cannot see fee information"),
  approve: z.string().default("Nothing"),
  /** Left unsaid, a role copied from a teaching template is a teaching role. */
  teaching: flag().optional(),
  people: z.array(z.string()).default([]),
  mode: z.string().default("Add this role on top of what they hold"),
  tell: flag().default(true)
});

const delegationSchema = z.object({
  userId: z.string().min(1, "Choose who holds it."),
  holds: z.string().trim().min(3, "Say what is being delegated."),
  expiresOn: z.string().optional().or(z.literal("")),
  reason: z.string().trim().min(3, "Say why.")
});

/** What a grid save took away and gave, in words, for the audit entry. */
function gridChange(before: Set<string>, after: Set<string>) {
  const words = (keys: string[]) => (keys.length ? keys.map((key) => key.replace(/\./g, " · ")).slice(0, 30).join("; ") + (keys.length > 30 ? ` and ${keys.length - 30} more` : "") : "Nothing");
  return { old: { "Actions taken away": words([...before].filter((key) => !after.has(key))), "Actions held": String(before.size) }, new: { "Actions taken away": "—", "Actions held": String(after.size), "Actions given": words([...after].filter((key) => !before.has(key))) } };
}

@Injectable()
export class AccessService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger("RoleSchedule");
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly roles: RolesManagementService) {}

  /** A role change dated for later is applied by the first look at the school's access after its day, and by this check every fifteen minutes. */
  onModuleInit() {
    if (process.env.ROLE_SCHEDULE === "off") return;
    this.timer = setInterval(() => void this.applyAllDue().catch((error) => this.log.error(error)), 15 * 60 * 1000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Every school with a role change waiting. */
  private async applyAllDue() {
    const rows = await prisma.configurationItem.findMany({ where: { resource: "role-schedule", deletedAt: null }, select: { schoolId: true }, distinct: ["schoolId"] });
    for (const row of rows) await this.applyDueRoleChanges(row.schoolId);
  }

  /** Put into effect each role change whose day has come, as the person who asked for it. A change that can no longer be made is dropped and said so on the audit trail. */
  async applyDueRoleChanges(schoolId: string) {
    const waiting = await store(schoolId, "role-schedule").list<ScheduledRole>();
    const now = Date.now();
    for (const item of waiting) {
      if (new Date(item.data.due).getTime() > now) continue;
      const by = { userId: item.data.by.userId, schoolId, role: item.data.by.role } as unknown as SessionPayload;
      try {
        await this.changeRole(by, item.data.userId, { ...item.data.body, effective: "Immediately" });
      } catch (error) {
        await prisma.auditLog.create({ data: { schoolId, actorId: item.data.by.userId, action: AuditAction.UPDATE, entityType: "StaffRoleAssignment", entityId: item.data.userId, metadata: { summary: `Scheduled role change to ${item.data.role} could not be made · ${(error as Error).message}` } } });
      }
      await store(schoolId, "role-schedule").remove(item.code ?? item.data.userId);
    }
  }

  /** Cancel a role change that has not happened yet. */
  async cancelScheduledRole(session: SessionPayload, userId: string) {
    const entry = await store(session.schoolId, "role-schedule").get<ScheduledRole>(userId);
    if (!entry) throw new NotFoundException("Nothing is scheduled for that person.");
    await store(session.schoolId, "role-schedule").remove(userId);
    await this.audit(session, AuditAction.UPDATE, "StaffRoleAssignment", userId, { summary: `Scheduled role change to ${entry.data.role} cancelled` });
    return { userId };
  }

  /** When a dated change takes effect: the start of tomorrow, of the next term, or of a chosen day. Null means now. */
  private async dueDate(schoolId: string, effective: string | undefined, date: string | undefined): Promise<Date | null> {
    if (!effective || /^(Immediately|Now)$/i.test(effective)) return null;
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    if (/tomorrow/i.test(effective)) return new Date(today.getTime() + 86_400_000);
    if (/next term/i.test(effective)) {
      const next = await prisma.term.findFirst({ where: { schoolId, startDate: { gt: new Date() } }, orderBy: { startDate: "asc" } });
      if (!next) throw new BadRequestException("There is no next term set up yet. Choose Tomorrow or a date.");
      return next.startDate;
    }
    if (!date) throw new BadRequestException("Choose the day it takes effect.");
    const when = new Date(date);
    if (Number.isNaN(when.getTime())) throw new BadRequestException("That is not a date.");
    return when.getTime() > Date.now() ? when : null;
  }

  async ok<T>(dataPromise: Promise<T>, message?: string) {
    return { ok: true, success: true, ...(message ? { message } : {}), data: await dataPromise };
  }

  private async audit(session: SessionPayload, action: AuditAction, entityType: string, entityId: string, metadata?: Prisma.InputJsonValue, change?: { old: Prisma.InputJsonObject; new: Prisma.InputJsonObject }) {
    await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action, entityType, entityId, metadata, ...(change ? { oldValue: change.old, newValue: change.new } : {}) } });
  }

  /* ───────────────────────── people ───────────────────────── */

  private async staffUsers(schoolId: string) {
    const users = await prisma.user.findMany({
      where: { schoolId, deletedAt: null, staffProfile: { isNot: null } },
      include: { staffProfile: { include: { department: { select: { name: true } } } } },
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }]
    });
    return users.filter((user) => isSchoolStaffRole(user.role));
  }

  /** The custom (or second built-in) roles somebody is on beside their own, with what each gives beyond the template. */
  private async addedRolesOf(schoolId: string, userId: string, userRole: UserRole, template: Set<string>) {
    const assignments = await prisma.userRoleAssignment.findMany({
      where: { schoolId, userId, role: { deletedAt: null } },
      include: { role: { include: { rolePermissions: { include: { permission: true } } } }, assignedBy: { select: { firstName: true, lastName: true } } },
      orderBy: { createdAt: "asc" }
    });
    const added = assignments.filter((item) => !isOwnRole(item.role, userRole));
    const sights = await addedRoleSights(schoolId, added.map((item) => item.role));
    return added.map((item, index) => {
      const keys = item.role.rolePermissions.map((row) => row.permission.key).filter((key) => gridKeySet.has(key));
      return { roleId: item.roleId, name: item.role.name, since: item.createdAt.toISOString(), by: fullName(item.assignedBy) || null, sight: sights[index]!, actions: keys.length, beyond: keys.filter((key) => !template.has(key)).length };
    });
  }

  /**
   * Everything the grid needs to know about one person's keys. `template` is what their role alone gives; `base` adds the roles on
   * top of it, which is what individual grants and refusals are written against. "Above" and "below" are both measured from the template.
   */
  private async keysFor(user: { id: string; role: UserRole }, schoolId: string) {
    const [template, base] = await Promise.all([
      this.roles.basePermissionSet(user.id, schoolId, user.role, { added: false }),
      this.roles.basePermissionSet(user.id, schoolId, user.role)
    ]);
    const [overrides, added] = await Promise.all([
      prisma.userPermissionOverride.findMany({ where: { schoolId, userId: user.id }, include: { permission: true } }),
      this.addedRolesOf(schoolId, user.id, user.role, template)
    ]);
    const effective = new Set(base);
    for (const override of overrides) {
      if (override.type === "GRANT") effective.add(override.permission.key);
      if (override.type === "REVOKE") effective.delete(override.permission.key);
    }
    const above = Array.from(effective).filter((key) => gridKeySet.has(key) && !template.has(key));
    const below = Array.from(template).filter((key) => gridKeySet.has(key) && !effective.has(key));
    const individual = above.filter((key) => !base.has(key));
    return { template, base, effective, above, below, individual, added, overrides };
  }

  private grantsOf(keys: Set<string>, module: SchoolModule) {
    const tabs = module.tabs.map((tab) => {
      const a = Object.fromEntries(ACTIONS.map((action) => [action, keys.has(schoolPermissionKey(module.slug, tab.slug, action))])) as Record<Action, boolean>;
      return { slug: tab.slug, label: tab.label, rowKey: gridRowKey(module, tab.slug), a, on: ACTIONS.filter((action) => a[action]).length };
    });
    const viewTabs = tabs.filter((tab) => tab.a.View).length;
    const works = tabs.filter((tab) => tab.a.Create || tab.a.Edit).length;
    const level = viewTabs === 0 ? 0 : works === 0 ? 1 : viewTabs === tabs.length && tabs.every((tab) => tab.a.Create && tab.a.Edit) ? 3 : 2;
    const all = Object.fromEntries(ACTIONS.map((action) => [action, tabs.length > 0 && tabs.every((tab) => tab.a[action])])) as Record<Action, boolean>;
    const any = Object.fromEntries(ACTIONS.map((action) => [action, tabs.some((tab) => tab.a[action])])) as Record<Action, boolean>;
    return { tabs, level, levelLabel: LEVELS[level], viewTabs, all, any, ticks: tabs.reduce((sum, tab) => sum + tab.on, 0) };
  }

  private async profileOf(schoolId: string, userId: string, role: UserRole): Promise<Required<Pick<AccessProfile, "scope" | "fees" | "approve">> & AccessProfile> {
    const stored = (await store(schoolId, "access-profiles").get<AccessProfile>(userId))?.data ?? {};
    const template = roleTemplateFor(role as never);
    const info = schoolRoleTemplates.find((item) => item.name === template);
    return {
      ...stored,
      scope: scopeShown(stored.scope ?? info?.dataScope ?? "Only what they have been assigned"),
      fees: stored.fees ?? (template ? TEMPLATE_FEES[template] ?? "None" : "None"),
      approve: stored.approve ?? info?.canApprove ?? "Nothing"
    };
  }

  private forgetScopes(userId: string, schoolId: string) {
    forgetDataScopes();
    forgetTeachingScope();
    this.roles.invalidatePermissionCache(userId, schoolId);
  }

  /**
   * Every school starts with the four protected groups, held by nobody: a record is opened by being named a holder, never by a role.
   * They are made once, so a school that removes one does not find it back.
   */
  private async standardGroups(schoolId: string) {
    const made = store(schoolId, "sensitive-groups-standard");
    if (await made.get("v1")) return;
    const common = { roles: ["Proprietor", "Principal"], holders: [], typedReason: true, password: true, notify: "Nobody — the log is enough", approval: "The Proprietor’s approval", expiry: "At the end of each session", review: "Term · at recertification", tellHolders: true };
    for (const [name, why, covers] of [
      ["Student Health", "A child's health and learning needs", ["Health and welfare records", "Special educational needs plans"]],
      ["Student Belief", "A child's religion and belief", ["Religion and belief"]],
      ["Student Welfare", "Safeguarding, counselling and home circumstances", ["Safeguarding concerns", "Counselling and guidance notes", "Family circumstances"]],
      ["Staff Sensitive", "Pay, next of kin and a member of staff's disciplinary file", ["Staff salary band and next of kin", "Staff disciplinary file"]],
    ] as Array<[string, string, string[]]>) {
      const code = slugify(name);
      if (!(await store(schoolId, "sensitive-groups").get(code))) await store(schoolId, "sensitive-groups").put(code, name, { ...common, name, why, covers, createdAt: new Date().toISOString() });
    }
    await made.put("v1", "Standard groups made", { at: new Date().toISOString() });
  }

  private async sensitiveGroups(schoolId: string): Promise<Array<{ id: string; slug: string } & SensitiveGroup>> {
    await this.standardGroups(schoolId);
    const rows = await store(schoolId, "sensitive-groups").list<SensitiveGroup>();
    return rows.map((row) => ({ id: row.id, slug: row.code ?? row.id, ...row.data, name: row.name }));
  }

  private async delegationRows(schoolId: string): Promise<Array<{ id: string } & Delegation>> {
    const rows = await store(schoolId, "delegations").list<Delegation>();
    return rows.map((row) => ({ id: row.code ?? row.id, ...row.data }));
  }

  /** The directory of people for the Permissions tab. */
  async overview(session: SessionPayload) {
    const schoolId = session.schoolId;
    await this.applyDueRoleChanges(schoolId);
    const [users, groups, delegations, recerts, schedule] = await Promise.all([
      this.staffUsers(schoolId),
      this.sensitiveGroups(schoolId),
      this.delegationRows(schoolId),
      store(schoolId, "recertifications").list<{ by: string; at: string; people: number; note?: string }>(),
      store(schoolId, "role-schedule").list<ScheduledRole>()
    ]);
    const scheduled = new Map(schedule.map((item) => [item.data.userId, { to: item.data.role, due: item.data.due }]));

    type Person = {
      userId: string; staffId: string | null; name: string; department: string; role: string; roleCode: UserRole; hasTemplate: boolean;
      reach: number; moduleSlugs: string[]; tabs: number; scope: string; fees: string; approve: string; sensitive: string[]; account: string; accountDays: number;
      above: number; aboveWhere: string[]; addedRoles: string[]; below: number; isYou: boolean; scheduled: { to: string; due: string } | null;
    };
    const people: Person[] = [];
    for (const user of users) {
      const { effective, above, below, added } = await this.keysFor(user, schoolId);
      const profile = await this.profileOf(schoolId, user.id, user.role);
      const grants = schoolModules.map((module) => this.grantsOf(effective, module));
      const reach = grants.filter((grant) => grant.level > 0).length;
      const state = accountState(user);
      const template = roleTemplateFor(user.role as never);
      const held = groups.filter((group) => group.holders.includes(user.id)).map((group) => group.name);
      const aboveModules = Array.from(new Set(above.map((key) => schoolModules.find((module) => key.startsWith(`${module.slug}.`))?.name).filter((value): value is string => Boolean(value))));
      people.push({
        userId: user.id,
        staffId: user.staffProfile?.id ?? null,
        name: fullName(user),
        department: user.staffProfile?.department?.name ?? "No department",
        role: template ?? templateName(user.role),
        roleCode: user.role,
        hasTemplate: Boolean(template),
        reach,
        moduleSlugs: schoolModules.filter((_, index) => grants[index].level > 0).map((module) => module.slug),
        tabs: grants.reduce((sum, grant) => sum + grant.viewTabs, 0),
        scope: profile.scope,
        fees: sightLabel(isOwnerRole(user.role) ? "amounts" : widestSight(ownSight(template, profile), ...added.map((role) => role.sight))),
        approve: profile.approve,
        sensitive: held,
        account: state.state,
        accountDays: state.days,
        above: above.length,
        aboveWhere: aboveModules,
        addedRoles: added.map((role) => role.name),
        below: below.length,
        isYou: user.id === session.userId,
        scheduled: scheduled.get(user.id) ?? null
      });
    }

    const owners = await this.owners(schoolId);
    /**
     * Roles with no template of their own.
     *
     * Two kinds, and both belong on the Roles list. The ones staff already hold are on the school's
     * books. The rest are roles Add staff will happily put somebody on — Receptionist, Librarian and
     * the others — and listing only the held ones meant a school could appoint a role it could not
     * then look up anywhere: 13 roles on this page against 22 on the form. A role you can give is a
     * role you can read.
     */
    const without = new Map<string, number>();
    for (const name of Object.keys(ROLE_CHOICES)) {
      if (!schoolRoleTemplates.some((template) => template.name === name)) without.set(name, 0);
    }
    for (const person of people.filter((item) => !item.hasTemplate)) without.set(person.role, (without.get(person.role) ?? 0) + 1);

    const templates = [
      ...schoolRoleTemplates.map((template) => ({
        name: template.name,
        custom: false,
        id: null as string | null,
        people: people.filter((person) => person.role === template.name).length + (template.name === "Proprietor" ? owners.length : 0),
        reach: schoolModules.filter((module) => this.templateReach(template.name, module) > 0).length,
        moduleSlugs: schoolModules.filter((module) => this.templateReach(template.name, module) > 0).map((module) => module.slug),
        scope: template.dataScope,
        approve: template.canApprove,
        // Whether the person asking may put somebody on it: a form never offers a role that would be refused.
        grantable: !ROLE_FOR_TEMPLATE[template.name] || isPlatformRole(session.role as never) || canManageRole(session.role as never, ROLE_FOR_TEMPLATE[template.name] as never)
      }))
    ];
    const customRoles = await prisma.role.findMany({
      where: { schoolId, deletedAt: null, isSystem: false },
      include: { rolePermissions: { include: { permission: true } }, _count: { select: { userRoles: true } } },
      orderBy: { name: "asc" }
    });
    for (const role of customRoles) {
      const keys = new Set(role.rolePermissions.map((item) => item.permission.key));
      const profile = (await store(schoolId, "role-profiles").get<{ scope?: string; approve?: string }>(role.id))?.data ?? {};
      templates.push({
        name: role.name,
        custom: true,
        id: role.id,
        people: role._count.userRoles,
        reach: schoolModules.filter((module) => this.grantsOf(keys, module).level > 0).length,
        moduleSlugs: schoolModules.filter((module) => this.grantsOf(keys, module).level > 0).map((module) => module.slug),
        scope: profile.scope ?? "Only what they are assigned",
        approve: profile.approve ?? "Nothing",
        grantable: true
      });
    }

    const lastRecert = recerts.sort((a, b) => b.data.at.localeCompare(a.data.at))[0]?.data ?? null;
    const now = new Date();
    return {
      people,
      templates,
      otherRoles: Array.from(without, ([name, count]) => ({ name, people: count })).sort((a, b) => a.name.localeCompare(b.name)),
      groups: groups.map((group) => ({
        id: group.id,
        slug: group.slug,
        name: group.name,
        holders: group.holders.map((id) => users.find((user) => user.id === id)).filter(Boolean).map((user) => fullName(user)),
        holderIds: group.holders,
        covers: group.covers
      })),
      delegations: delegations.map((delegation) => ({
        ...delegation,
        person: fullName(users.find((user) => user.id === delegation.userId)) || "Someone",
        status: delegation.expiresOn && new Date(delegation.expiresOn) < now ? "Expired" : "Active"
      })),
      recertification: {
        last: lastRecert,
        dueOn: lastRecert ? new Date(new Date(lastRecert.at).getTime() + 120 * 86_400_000).toISOString() : null
      },
      modules: schoolModules.map((module) => ({ code: module.code, slug: module.slug, name: module.name, tabs: module.tabs }))
    };
  }

  private templateReach(template: string, module: SchoolModule): number {
    const keys = new Set(schoolPermissionKeysForRoleTemplate(template));
    return module.tabs.some((tab) => keys.has(schoolPermissionKey(module.slug, tab.slug, "View"))) ? 1 : 0;
  }

  /** Whoever owns the school has no staff record, but is on the Proprietor role all the same. */
  private async owners(schoolId: string) {
    const users = await prisma.user.findMany({ where: { schoolId, deletedAt: null, isActive: true, staffProfile: { is: null } }, select: { id: true, firstName: true, lastName: true, role: true } });
    return users.filter((user) => isOwnerRole(user.role));
  }

  /* ───────────────────────── one person ───────────────────────── */

  async person(session: SessionPayload, userId: string) {
    const schoolId = session.schoolId;
    const found = await prisma.user.findFirst({
      where: { id: userId, schoolId, deletedAt: null },
      include: { staffProfile: { include: { department: { select: { name: true } } } } }
    });
    if (!found) throw new NotFoundException("That person is not on this school's staff.");

    const { template: templateKeys, effective, above, below, individual, added } = await this.keysFor(found, schoolId);
    const profile = await this.profileOf(schoolId, found.id, found.role);
    const sight = await feeSightFor({ userId: found.id, schoolId, role: found.role });
    const groups = await this.sensitiveGroups(schoolId);
    const state = accountState(found);
    const template = roleTemplateFor(found.role as never);
    const modules = schoolModules.map((module) => {
      const grant = this.grantsOf(effective, module);
      const baseGrant = this.grantsOf(templateKeys, module);
      return {
        code: module.code,
        slug: module.slug,
        name: module.name,
        description: module.description,
        level: grant.level,
        levelLabel: grant.levelLabel,
        all: grant.all,
        any: grant.any,
        ticks: grant.ticks,
        baseTicks: baseGrant.ticks,
        tabs: grant.tabs.map((tab, index) => ({ ...tab, base: baseGrant.tabs[index].a }))
      };
    });
    const [audit, recerts] = await Promise.all([
      prisma.auditLog.findMany({
        where: { schoolId, entityId: found.id, entityType: { in: ["AccessGrant", "StaffRoleAssignment", "SensitiveGroup", "StaffProfile", "AccessProfile"] } },
        orderBy: { createdAt: "desc" },
        take: 8,
        include: { actor: { select: { firstName: true, lastName: true } } }
      }),
      store(schoolId, "recertifications").list<{ by: string; at: string; people: string[] }>()
    ]);
    const mine = recerts.filter((entry) => entry.data.people?.includes(found.id)).sort((a, b) => b.data.at.localeCompare(a.data.at))[0]?.data ?? null;

    return {
      userId: found.id,
      staffId: found.staffProfile?.id ?? null,
      name: fullName(found),
      email: found.email,
      phone: found.phone,
      staffNo: found.staffProfile?.employeeNo ?? null,
      userCode: found.userCode ?? null,
      department: found.staffProfile?.department?.name ?? "No department",
      since: found.staffProfile?.employmentDate?.toISOString() ?? null,
      role: template ?? templateName(found.role),
      roleCode: found.role,
      hasTemplate: Boolean(template),
      account: state.state,
      accountDays: state.days,
      lastLoginAt: found.lastLoginAt?.toISOString() ?? null,
      mfa: found.mfaEnabled,
      scope: profile.scope,
      scopesOpen: await scopesOpenTo(schoolId, found.id, found.role),
      // What is in force, and — for the form that changes it — the person's own level before anything added on top.
      fees: sightLabel(sight),
      ownFees: this.ownFeeWords(template, profile),
      approve: profile.approve,
      accessEnds: profile.accessEnds ?? null,
      scopeEnds: profile.scopeEnds ?? null,
      sensitive: groups.filter((group) => group.holders.includes(found.id)).map((group) => group.name),
      above: above.length,
      aboveKeys: above,
      individual: individual.length,
      addedRoles: added.map((role) => ({ ...role, sight: sightLabel(role.sight) })),
      below: below.length,
      modules,
      ...(await this.afterRoleChange(session, found)),
      changes: audit.map((entry) => {
        const meta = (entry.metadata ?? {}) as { summary?: string; reason?: string };
        return {
          id: entry.id,
          label: meta.summary ?? `${entry.action.toLowerCase()} · ${entry.entityType}`,
          detail: `${fullName(entry.actor) || "Someone"} · ${entry.createdAt.toISOString().slice(0, 10)}${meta.reason ? ` · ${meta.reason}` : ""}`
        };
      }),
      recertified: mine,
      canEdit: await this.canManage(session, found)
    };
  }

  private async canManage(session: SessionPayload, target: { id: string; role: UserRole }): Promise<boolean> {
    if (isPlatformRole(session.role as never)) return true;
    if (target.id === session.userId) return false;
    return canManageRole(session.role as never, target.role as never);
  }

  private async assertCanManage(session: SessionPayload, target: { id: string; role: UserRole }) {
    if (target.id === session.userId) throw new ForbiddenException("Nobody changes their own access. Ask somebody above you.");
    if (!(await this.canManage(session, target))) {
      throw new ForbiddenException("You cannot change the access of somebody with equal or higher authority than yours.");
    }
  }

  private ownFeeWords(template: string | null, profile: AccessProfile): string {
    const sight = ownSight(template, profile);
    return profile.fees && feeSightOf(profile.fees) === sight ? profile.fees : FEE_CHOICE[sight];
  }

  /** Nobody who is sent no amounts may open them to somebody else. */
  async assertMayGiveFees(session: SessionPayload, fees: string | undefined) {
    if (feeSightOf(fees) === "amounts" && (await feeSightFor(session)) !== "amounts") throw new ForbiddenException("You cannot give sight of fee amounts you do not have yourself.");
  }

  /** Teaching staff never see fee amounts, whatever a role is set to (a form master sees paid or unpaid for their own class). */
  private async assertNoTeachingAmounts(schoolId: string, fees: string | undefined, userIds: string[], teachingRole: boolean) {
    if (feeSightOf(fees) !== "amounts") return;
    if (teachingRole) throw new BadRequestException("A teaching role cannot see fee amounts. Choose “Can see paid or unpaid, never amounts”, or make it a non-teaching role.");
    const teacher = userIds.length ? await prisma.user.findFirst({ where: { schoolId, id: { in: userIds }, role: { in: Array.from(TEACHING_ROLES) as never[] } }, select: { firstName: true, lastName: true } }) : null;
    if (teacher) throw new BadRequestException(`${fullName(teacher)} teaches, and teaching staff never see fee amounts. Take them off this role, or choose “Can see paid or unpaid, never amounts”.`);
  }

  /** The keys the actor may hand on: nobody gives away what they do not hold. */
  private async assertCanUse(session: SessionPayload, keys: string[]) {
    if (isPlatformRole(session.role as never) || isOwnerRole(session.role as never)) return;
    const own = new Set(await this.roles.resolveUserPermissions(session.userId, session.schoolId, session));
    const missing = keys.filter((key) => !own.has(key));
    if (missing.length) throw new ForbiddenException(`You cannot grant access you do not hold yourself: ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? " and more" : ""}.`);
  }

  /* ───────────────────────── writing the grid ───────────────────────── */

  /**
   * Turn a set of ticks into the set of keys they mean. A module-level tick means the action on
   * every tab of that module; it only changes what the person's grid shows when the tick moved.
   */
  private desiredKeys(current: Set<string>, input: z.infer<typeof gridSchema>): { keys: Set<string>; touched: Set<string> } {
    const keys = new Set(current);
    const touched = new Set<string>();

    if (input.scope === "module") {
      for (const module of schoolModules) {
        const grant = this.grantsOf(current, module);
        for (const action of ACTIONS) {
          const wanted = input.ticks.includes(`${module.slug}|${action}`);
          // The box is ticked where any tab has the action, so clearing it takes it from every tab, however partly it was held.
          const shown = grant.any[action];
          if (wanted === shown) continue;
          for (const tab of module.tabs) {
            const key = schoolPermissionKey(module.slug, tab.slug, action);
            touched.add(key);
            if (wanted) keys.add(key);
            else keys.delete(key);
            // Taking View away takes the rest of the actions on that tab with it.
            if (!wanted && action === "View") {
              for (const other of ACTIONS) {
                const otherKey = schoolPermissionKey(module.slug, tab.slug, other);
                touched.add(otherKey);
                keys.delete(otherKey);
              }
            }
          }
        }
      }
      return { keys, touched };
    }

    const modulesInScope = input.scope === "tabs" ? schoolModules.filter((module) => module.slug === input.moduleSlug) : schoolModules;
    if (input.scope === "tabs" && !modulesInScope.length) throw new BadRequestException("That module does not exist.");
    for (const module of modulesInScope) {
      for (const tab of module.tabs) {
        const row = gridRowKey(module, tab.slug);
        const viewWanted = input.ticks.includes(`${row}|View`) || input.ticks.includes(`${tab.slug}|View`);
        for (const action of ACTIONS) {
          const key = schoolPermissionKey(module.slug, tab.slug, action);
          const tick = input.ticks.includes(`${row}|${action}`) || input.ticks.includes(`${tab.slug}|${action}`);
          const wanted = tick && (action === "View" || viewWanted);
          if (wanted !== keys.has(key)) touched.add(key);
          if (wanted) keys.add(key);
          else keys.delete(key);
        }
      }
    }
    return { keys, touched };
  }

  /** Make a person's effective keys equal `keys` by granting and refusing individually against their base. */
  private async writeOverrides(session: SessionPayload, user: { id: string; role: UserRole }, desired: Set<string>, touched: Set<string>) {
    const schoolId = session.schoolId;
    const base = await this.roles.basePermissionSet(user.id, schoolId, user.role);
    const [permissions, existing] = await Promise.all([
      prisma.permission.findMany({ where: { key: { in: Array.from(touched) } } }),
      prisma.userPermissionOverride.findMany({ where: { schoolId, userId: user.id } })
    ]);
    const byKey = new Map(permissions.map((permission) => [permission.key, permission]));
    const held = new Map(existing.map((item) => [item.permissionId, item]));
    const granting = Array.from(touched).filter((key) => desired.has(key) && !base.has(key));
    await this.assertCanUse(session, granting);

    let granted = 0;
    let refused = 0;
    let cleared = 0;
    for (const key of touched) {
      const permission = byKey.get(key);
      if (!permission) continue;
      const want = desired.has(key);
      const have = base.has(key);
      const current = held.get(permission.id);
      if (want === have) {
        if (current) {
          await prisma.userPermissionOverride.delete({ where: { id: current.id } });
          cleared += 1;
        }
        continue;
      }
      const type = want ? PermissionOverrideType.GRANT : PermissionOverrideType.REVOKE;
      if (current?.type === type) {
        if (want) granted += 1;
        else refused += 1;
        continue;
      }
      await prisma.userPermissionOverride.upsert({
        where: { schoolId_userId_permissionId: { schoolId, userId: user.id, permissionId: permission.id } },
        update: { type, setById: session.userId },
        create: { schoolId, userId: user.id, permissionId: permission.id, type, setById: session.userId }
      });
      if (want) granted += 1;
      else refused += 1;
    }
    this.roles.invalidatePermissionCache(user.id, schoolId);
    return { granted, refused, cleared };
  }

  /** Give a new account exactly the access chosen for it: every tick is a key, everything else is closed. */
  async setAccessFromTicks(session: SessionPayload, user: { id: string; role: UserRole }, ticks: string[]) {
    const keys = new Set<string>();
    for (const tick of ticks) {
      const [row, action] = tick.split("|");
      const key = `${row}.${(action ?? "").toLowerCase()}`;
      if (gridKeySet.has(key)) keys.add(key);
    }
    return this.writeOverrides(session, user, keys, new Set(allGridKeys));
  }

  async saveGrid(session: SessionPayload, userId: string, body: unknown) {
    const input = gridSchema.parse(body);
    const user = await prisma.user.findFirst({ where: { id: userId, schoolId: session.schoolId, deletedAt: null } });
    if (!user) throw new NotFoundException("That person is not on this school's staff.");
    await this.assertCanManage(session, user);
    const { effective } = await this.keysFor(user, session.schoolId);
    const { keys, touched } = this.desiredKeys(effective, input);
    const result = await this.writeOverrides(session, user, keys, touched);
    if (!result.granted && !result.refused && !result.cleared) return result;
    await this.audit(session, AuditAction.UPDATE, "AccessGrant", user.id, {
      summary: `Access map changed · ${result.granted} granted, ${result.refused} taken away`,
      reason: input.reason,
      scope: input.scope,
      module: input.moduleSlug
    });
    return result;
  }

  /** A template or custom role's own grid. Changing a built-in template records the difference against the code. */
  async saveTemplateGrid(session: SessionPayload, name: string, body: unknown) {
    const input = gridSchema.parse(body);
    const schoolId = session.schoolId;
    const custom = await prisma.role.findFirst({ where: { schoolId, deletedAt: null, isSystem: false, OR: [{ id: name }, { name }] }, include: { rolePermissions: { include: { permission: true } } } });
    if (custom) {
      const current = new Set(custom.rolePermissions.map((item) => item.permission.key));
      const { keys } = this.desiredKeys(current, input);
      await this.assertCanUse(session, Array.from(keys).filter((key) => !current.has(key)));
      const permissions = await prisma.permission.findMany({ where: { key: { in: Array.from(keys).filter((key) => gridKeySet.has(key)) } } });
      const keepOutside = custom.rolePermissions.filter((item) => !gridKeySet.has(item.permission.key)).map((item) => ({ permissionId: item.permissionId }));
      await prisma.$transaction([
        prisma.rolePermission.deleteMany({ where: { roleId: custom.id } }),
        prisma.rolePermission.createMany({ data: [...keepOutside, ...permissions.map((permission) => ({ permissionId: permission.id }))].map((item) => ({ roleId: custom.id, ...item })), skipDuplicates: true })
      ]);
      this.roles.invalidatePermissionCache();
      await this.audit(session, AuditAction.UPDATE, "Role", custom.id, { name: custom.name, summary: `${custom.name} template saved`, reason: input.reason }, gridChange(current, keys));
      return { template: custom.name, custom: true };
    }

    const template = schoolRoleTemplates.find((item) => item.name === name);
    if (!template) throw new NotFoundException("That template does not exist.");
    const staticKeys = new Set(schoolPermissionKeysForRoleTemplate(template.name));
    const saved = (await store(schoolId, "template-grids").get<{ grant?: string[]; revoke?: string[] }>(template.name))?.data ?? {};
    const current = new Set(staticKeys);
    for (const key of saved.grant ?? []) current.add(key);
    for (const key of saved.revoke ?? []) current.delete(key);
    const { keys } = this.desiredKeys(current, input);
    await this.assertCanUse(session, Array.from(keys).filter((key) => !current.has(key)));
    const grant = Array.from(keys).filter((key) => gridKeySet.has(key) && !staticKeys.has(key));
    const revoke = Array.from(staticKeys).filter((key) => !keys.has(key));
    await store(schoolId, "template-grids").put(template.name, template.name, { grant, revoke });
    this.roles.invalidatePermissionCache();
    await this.audit(session, AuditAction.UPDATE, "Role", template.name, { name: template.name, summary: `${template.name} template saved · +${grant.length} / −${revoke.length} against the standard`, reason: input.reason }, gridChange(current, keys));
    return { template: template.name, custom: false, grant: grant.length, revoke: revoke.length };
  }

  async templateGrid(session: SessionPayload, name: string) {
    const schoolId = session.schoolId;
    const custom = await prisma.role.findFirst({ where: { schoolId, deletedAt: null, isSystem: false, OR: [{ id: name }, { name }] }, include: { rolePermissions: { include: { permission: true } } } });
    let keys: Set<string>;
    let scope: string;
    let approve: string;
    let people: Array<{ userId: string; name: string; department: string; above: number; below: number }> = [];
    let purpose: string | null = null;
    let fees: string | null = null;
    if (custom) {
      keys = new Set(custom.rolePermissions.map((item) => item.permission.key));
      const profile = (await store(schoolId, "role-profiles").get<{ scope?: string; approve?: string; purpose?: string; fees?: string }>(custom.id))?.data ?? {};
      scope = profile.scope ?? "Only what they are assigned";
      approve = profile.approve ?? "Nothing";
      fees = profile.fees ?? null;
      purpose = custom.description ?? profile.purpose ?? null;
      const assigned = await prisma.userRoleAssignment.findMany({ where: { schoolId, roleId: custom.id }, include: { user: { include: { staffProfile: { include: { department: true } } } } } });
      people = [];
      for (const item of assigned) {
        const k = await this.keysFor(item.user, schoolId);
        people.push({ userId: item.userId, name: fullName(item.user), department: item.user.staffProfile?.department?.name ?? "No department", above: k.above.length, below: k.below.length });
      }
    } else {
      const template = schoolRoleTemplates.find((item) => item.name === name);
      if (!template) throw new NotFoundException("That template does not exist.");
      keys = new Set(schoolPermissionKeysForRoleTemplate(template.name));
      const saved = (await store(schoolId, "template-grids").get<{ grant?: string[]; revoke?: string[] }>(template.name))?.data ?? {};
      for (const key of saved.grant ?? []) keys.add(key);
      for (const key of saved.revoke ?? []) keys.delete(key);
      scope = template.dataScope;
      approve = template.canApprove;
      const users = await this.staffUsers(schoolId);
      for (const user of users.filter((item) => roleTemplateFor(item.role as never) === template.name)) {
        const k = await this.keysFor(user, schoolId);
        people.push({ userId: user.id, name: fullName(user), department: user.staffProfile?.department?.name ?? "No department", above: k.above.length, below: k.below.length });
      }
      if (template.name === "Proprietor") people.push(...(await this.owners(schoolId)).map((user) => ({ userId: user.id, name: fullName(user), department: "Owner’s account", above: 0, below: 0 })));
    }
    const modules = schoolModules.map((module) => {
      const grant = this.grantsOf(keys, module);
      return {
        code: module.code,
        slug: module.slug,
        name: module.name,
        description: module.description,
        level: grant.level,
        levelLabel: grant.levelLabel,
        all: grant.all,
        any: grant.any,
        ticks: grant.ticks,
        tabs: grant.tabs
      };
    });
    return { name: custom?.name ?? name, custom: Boolean(custom), id: custom?.id ?? null, purpose, scope, approve, fees, people, modules };
  }

  /* ───────────────────────── role, scope, scope ends ───────────────────────── */

  /** A department or a campus limits a person only if there is one on their record to limit them to. */
  private async assertScopeFits(schoolId: string, user: { id: string; role: string }, scope: string | undefined, current: string) {
    if (!scope || scope === current || !ENFORCED_SCOPES[scope]) return;
    if (!(await scopesOpenTo(schoolId, user.id, user.role)).includes(scope)) {
      throw new BadRequestException(ENFORCED_SCOPES[scope] === "campus" ? "A single campus needs two or more campuses, this person's campus on their record, and a role that does not teach." : "Their whole department needs a department on their record, and cannot limit an owner.");
    }
  }

  async setProfile(session: SessionPayload, userId: string, body: unknown) {
    const input = profileSchema.parse(body);
    if (input.scope && !knownScopes().has(input.scope)) throw new BadRequestException(`"${input.scope}" is not a data scope.`);
    if (input.approve && !knownApprovals().has(input.approve)) throw new BadRequestException(`"${input.approve}" is not something a person can approve.`);
    const user = await prisma.user.findFirst({ where: { id: userId, schoolId: session.schoolId, deletedAt: null } });
    if (!user) throw new NotFoundException("That person is not on this school's staff.");
    await this.assertCanManage(session, user);
    const current = await this.profileOf(session.schoolId, user.id, user.role);
    await this.assertScopeFits(session.schoolId, user, input.scope, current.scope);
    const stored = (await store(session.schoolId, "access-profiles").get<AccessProfile>(user.id))?.data;
    const template = roleTemplateFor(user.role as never);
    // Saving the level they already have decides nothing; a different one is a decision about this person.
    const feesChanged = Boolean(input.fees) && feeSightOf(input.fees) !== ownSight(template, stored);
    if (feesChanged) await this.assertMayGiveFees(session, input.fees);
    const next = {
      ...stored,
      ...(input.scope ? { scope: input.scope } : {}),
      ...(input.fees ? { fees: input.fees, feesSet: Boolean(stored?.feesSet) || feesChanged } : {}),
      ...(input.approve ? { approve: input.approve } : {}),
      ...(input.scopeEnds !== undefined ? { scopeEnds: input.scopeEnds } : {}),
      ...(input.historic ? { historic: input.historic } : {})
    };
    await store(session.schoolId, "access-profiles").put(user.id, fullName(user), next);
    this.forgetScopes(user.id, session.schoolId);
    await this.audit(session, AuditAction.UPDATE, "AccessProfile", user.id, {
      summary: `Data scope · ${current.scope} → ${next.scope ?? current.scope}${feesChanged ? ` · fee amounts now "${input.fees}"` : ""}`,
      reason: input.reason
    });
    return { userId: user.id };
  }

  /**
   * What the person would really hold on each role they could be moved to, by the same rule that decides it afterwards: the role's
   * template as this school has it, and the form master's grid that a teacher who is still named for an arm keeps.
   */
  private async afterRoleChange(session: SessionPayload, user: { id: string; role: UserRole }) {
    const schoolId = session.schoolId;
    const [forms, subjects, customRoles] = await Promise.all([
      prisma.classRoom.findMany({ where: { schoolId, classTeacherId: user.id, deletedAt: null }, select: { name: true, arm: true } }),
      prisma.classSubject.count({ where: { schoolId, teacherId: user.id, isActive: true } }),
      prisma.role.findMany({ where: { schoolId, deletedAt: null, isSystem: false }, select: { name: true, rolePermissions: { select: { permission: { select: { key: true } } } } } })
    ]);
    const slugsOf = (keys: Set<string>) => schoolModules.filter((module) => this.grantsOf(keys, module).level > 0).map((module) => module.slug);
    const formGrid = schoolPermissionKeysForRoleTemplate("Form Master");
    const afterRole: Record<string, { slugs: string[]; fromDuties: string[] }> = {};
    for (const [name, role] of Object.entries(ROLE_FOR_TEMPLATE)) {
      const template = await this.roles.basePermissionSet(null, schoolId, role);
      const keeps = forms.length && (role === "TEACHER" || role === "SUBJECT_TEACHER");
      const alone = slugsOf(template);
      const slugs = keeps ? slugsOf(new Set([...template, ...formGrid])) : alone;
      afterRole[name] = { slugs, fromDuties: slugs.filter((slug) => !alone.includes(slug)) };
    }
    if (customRoles.length) {
      // A role of the school's own is added on top of the job they already have.
      const own = await this.roles.basePermissionSet(user.id, schoolId, user.role, { added: false });
      for (const role of customRoles) afterRole[role.name] = { slugs: slugsOf(new Set([...own, ...role.rolePermissions.map((item) => item.permission.key)])), fromDuties: [] };
    }
    return { duties: { formArms: forms.map((room) => `${room.name}${room.arm && !room.name.endsWith(room.arm) ? ` ${room.arm}` : ""}`), subjectArms: subjects }, afterRole };
  }

  /** Move their form class and subject classes to somebody else, and say what moved. */
  private async handOverDuties(session: SessionPayload, user: { id: string; firstName: string; lastName: string }, formTo?: string, subjectsTo?: string) {
    const schoolId = session.schoolId;
    const moved: string[] = [];
    for (const [kind, toId] of [["form", formTo], ["subjects", subjectsTo]] as const) {
      if (!toId) continue;
      if (toId === user.id) throw new BadRequestException("Choose somebody else to hand the duty to.");
      const to = await prisma.user.findFirst({ where: { id: toId, schoolId, deletedAt: null, isActive: true } });
      if (!to) throw new BadRequestException("The person chosen to take the duties is not an active member of staff.");
      const { count } = kind === "form"
        ? await prisma.classRoom.updateMany({ where: { schoolId, classTeacherId: user.id, deletedAt: null }, data: { classTeacherId: to.id } })
        : await prisma.classSubject.updateMany({ where: { schoolId, teacherId: user.id }, data: { teacherId: to.id } });
      if (!count) continue;
      const what = kind === "form" ? `${count} form ${count === 1 ? "class" : "classes"}` : `${count} subject ${count === 1 ? "class" : "classes"}`;
      moved.push(`${what} to ${fullName(to)}`);
      this.roles.invalidatePermissionCache(to.id, schoolId);
      this.forgetScopes(to.id, schoolId);
      await notifyStaff(schoolId, session.userId, [to.id], { title: "Duties handed to you", body: `You now hold ${what} that ${fullName(user)} held.`, channels: ["In-app inbox"] });
    }
    if (moved.length) await this.audit(session, AuditAction.UPDATE, "StaffRoleAssignment", user.id, { name: fullName(user), summary: `Duties handed over · ${moved.join(" · ")}` });
    return moved;
  }

  async changeRole(session: SessionPayload, userId: string, body: unknown) {
    const input = changeRoleSchema.parse(body);
    const schoolId = session.schoolId;
    const user = await prisma.user.findFirst({ where: { id: userId, schoolId, deletedAt: null } });
    if (!user) throw new NotFoundException("That person is not on this school's staff.");
    await this.assertCanManage(session, user);

    const customRole = await prisma.role.findFirst({ where: { schoolId, deletedAt: null, isSystem: false, name: input.role } });
    const target = ROLE_FOR_TEMPLATE[input.role];
    if (!customRole && !target) throw new BadRequestException("That role does not exist.");
    if (target && !canManageRole(session.role as never, target as never) && !isPlatformRole(session.role as never)) {
      throw new ForbiddenException(`You cannot put somebody on the ${input.role} template: it is equal to or above your own authority.`);
    }
    const before = templateName(user.role);
    const effectiveBefore = await this.profileOf(schoolId, user.id, user.role);
    const profileBefore = (await store(schoolId, "access-profiles").get<AccessProfile>(user.id))?.data ?? {};
    const chosenScope = input.scope && input.scope !== KEEP ? input.scope : undefined;
    const chosenApprove = input.approve && input.approve !== KEEP ? input.approve : undefined;
    if (chosenScope && !knownScopes().has(chosenScope)) throw new BadRequestException(`"${chosenScope}" is not a data scope.`);
    if (chosenApprove && !knownApprovals().has(chosenApprove)) throw new BadRequestException(`"${chosenApprove}" is not something a person can approve.`);
    await this.assertScopeFits(schoolId, { id: user.id, role: target ?? user.role }, chosenScope, effectiveBefore.scope);

    const due = await this.dueDate(schoolId, input.effective, input.effectiveDate || undefined);
    if (due) {
      await store(schoolId, "role-schedule").put(user.id, fullName(user), {
        userId: user.id,
        role: input.role,
        due: due.toISOString(),
        fromRole: before,
        body: { ...input, effective: "Immediately", effectiveDate: "" },
        by: { userId: session.userId, role: session.role }
      } satisfies ScheduledRole);
      await this.audit(session, AuditAction.UPDATE, "StaffRoleAssignment", user.id, { name: fullName(user), summary: `Role change scheduled · ${before} → ${input.role} on ${due.toISOString().slice(0, 10)}`, reason: input.reason });
      return { userId: user.id, role: input.role, scheduled: due.toISOString() };
    }

    if (customRole) await this.assertNoTeachingAmounts(schoolId, (await store(schoolId, "role-profiles").get<{ fees?: string }>(customRole.id))?.data?.fees, [user.id], false);
    await this.handOverDuties(session, user, input.formTo, input.subjectsTo);
    const removing = input.individual === "Remove it with the old role";
    let removed: string[] = [];
    if (target) {
      await prisma.user.update({ where: { id: user.id }, data: { role: target } });
      // The system role that mirrored the old job goes with the job, whatever else is kept.
      await prisma.userRoleAssignment.deleteMany({ where: { schoolId, userId: user.id, role: { isSystem: true, systemRole: user.role } } });
    } else if (customRole) {
      const already = await prisma.userRoleAssignment.findFirst({ where: { schoolId, userId: user.id, roleId: customRole.id } });
      if (!already) {
        await prisma.userRoleAssignment.create({ data: { schoolId, userId: user.id, roleId: customRole.id, assignedById: session.userId } });
      }
    }

    if (removing) {
      await prisma.userPermissionOverride.deleteMany({ where: { schoolId, userId: user.id } });
      removed = await this.takeOffAdded(schoolId, user.id, target ?? user.role, customRole ? [customRole.id] : []);
    }
    // The words on the form that mean "as the new role has it" are never saved as a person's access. They clear what the old role left
    // on the person, so the new template is what applies; only a real choice is stored.
    const { scope: _oldScope, approve: _oldApprove, fees: oldFees, feesSet: oldFeesSet, ...otherProfile } = profileBefore;
    void _oldScope;
    void _oldApprove;
    // A new job brings its own fee level; a role added on top leaves the person's own as it was.
    if (!target) Object.assign(otherProfile, { ...(oldFees ? { fees: oldFees } : {}), ...(oldFeesSet ? { feesSet: true } : {}) });
    await store(schoolId, "access-profiles").put(user.id, fullName(user), { ...otherProfile, ...(chosenScope ? { scope: chosenScope } : {}), ...(chosenApprove ? { approve: chosenApprove } : {}) });
    if (input.sensitive === "Remove them with the old role") {
      for (const group of await this.sensitiveGroups(schoolId)) {
        if (group.holders.includes(user.id)) {
          await store(schoolId, "sensitive-groups").put(group.slug, group.name, { ...group, holders: group.holders.filter((id) => id !== user.id) });
        }
      }
    }
    this.roles.invalidatePermissionCache(user.id, schoolId);
    this.forgetScopes(user.id, schoolId);
    // The entry names the person and says what changed — the role, and the scope and approval rights where they were set — as it was and now.
    const standing = await this.profileOf(schoolId, user.id, target ?? user.role);
    const was: Record<string, string> = { Role: before, "Data scope": effectiveBefore.scope, "Approval rights": effectiveBefore.approve };
    const now: Record<string, string> = { Role: input.role, "Data scope": standing.scope, "Approval rights": standing.approve };
    if (removed.length) { was["Added roles"] = removed.join(", "); now["Added roles"] = "Taken off"; }

    await this.audit(
      session,
      AuditAction.UPDATE,
      "StaffRoleAssignment",
      user.id,
      { name: fullName(user), summary: `Role changed · ${before} → ${input.role}`, reason: input.reason, routed: input.routed, individual: input.individual },
      { old: was, new: now }
    );
    if (input.tell) {
      // A change to one person's role, and why, is that person's to read — never an announcement to the whole staff room.
      await notifyStaff(schoolId, session.userId, [user.id], { title: `Your role is now ${input.role}`, body: `Your access matches the ${input.role} role from your next screen. Reason: ${input.reason}`, channels: ["In-app inbox"] });
    }
    return { userId: user.id, role: input.role };
  }

  /** Take every role added on top off somebody (bar the ones named), and say which. */
  private async takeOffAdded(schoolId: string, userId: string, userRole: UserRole, keep: string[] = []): Promise<string[]> {
    const assignments = await prisma.userRoleAssignment.findMany({ where: { schoolId, userId }, include: { role: { select: { name: true, isSystem: true, systemRole: true } } } });
    const going = assignments.filter((item) => !isOwnRole(item.role, userRole) && !keep.includes(item.roleId));
    if (going.length) await prisma.userRoleAssignment.deleteMany({ where: { id: { in: going.map((item) => item.id) } } });
    this.roles.invalidatePermissionCache(userId, schoolId);
    return going.map((item) => item.role.name);
  }

  /** Take one added role off one person, with a reason. Their next request is already without it. */
  async removeAddedRole(session: SessionPayload, userId: string, roleId: string, body: unknown) {
    const input = z.object({ reason: z.string().trim().min(3, "Say why it is being taken off.") }).parse(body);
    const schoolId = session.schoolId;
    const user = await prisma.user.findFirst({ where: { id: userId, schoolId, deletedAt: null } });
    if (!user) throw new NotFoundException("That person is not on this school's staff.");
    await this.assertCanManage(session, user);
    const held = await prisma.userRoleAssignment.findFirst({ where: { schoolId, userId, roleId }, include: { role: { select: { name: true, isSystem: true, systemRole: true } } } });
    if (!held || isOwnRole(held.role, user.role)) throw new NotFoundException("That role is not added on top of their own.");
    await prisma.userRoleAssignment.delete({ where: { id: held.id } });
    this.roles.invalidatePermissionCache(userId, schoolId);
    await this.audit(session, AuditAction.UPDATE, "StaffRoleAssignment", userId, { name: fullName(user), summary: `Added role taken off · ${held.role.name}`, reason: input.reason }, { old: { "Added role": held.role.name }, new: { "Added role": "Taken off" } });
    return { userId, roleId };
  }

  /** Put several people back exactly on their template: every individual grant, refusal, added role and fee level of their own goes. */
  async applyTemplate(session: SessionPayload, body: unknown) {
    const input = z.object({ userIds: z.array(z.string()).min(1, "Tick at least one person."), role: z.string().optional(), reason: z.string().optional() }).parse(body);
    const schoolId = session.schoolId;
    let individual = 0;
    // Applying a template does one of two things to a person, and the answer says which happened to how many.
    let moved = 0;
    let reset = 0;
    const rolesRemoved: string[] = [];
    for (const userId of input.userIds) {
      const user = await prisma.user.findFirst({ where: { id: userId, schoolId, deletedAt: null } });
      if (!user) continue;
      await this.assertCanManage(session, user);
      const overrides = await prisma.userPermissionOverride.count({ where: { schoolId, userId } });
      const held = await this.addedRolesOf(schoolId, userId, user.role, new Set());
      if (input.role && input.role !== templateName(user.role)) {
        await this.changeRole(session, userId, { role: input.role, individual: "Remove it with the old role", reason: input.reason || "Applied a role template", tell: false });
        rolesRemoved.push(...held.filter((role) => role.name !== input.role).map((role) => role.name));
        moved += 1;
      } else {
        reset += 1;
        await prisma.userPermissionOverride.deleteMany({ where: { schoolId, userId } });
        const removed = await this.takeOffAdded(schoolId, userId, user.role);
        rolesRemoved.push(...removed);
        const profile = (await store(schoolId, "access-profiles").get<AccessProfile>(userId))?.data;
        if (profile) {
          const { fees: _fees, feesSet: _set, ...rest } = profile;
          void _fees;
          void _set;
          await store(schoolId, "access-profiles").put(userId, fullName(user), rest);
        }
        await this.audit(session, AuditAction.UPDATE, "StaffRoleAssignment", userId, { name: fullName(user), summary: `Put back on the ${templateName(user.role)} template${removed.length ? ` · took off ${removed.join(", ")}` : ""}`, reason: input.reason });
      }
      individual += overrides;
    }
    const people = (count: number) => `${count} ${count === 1 ? "person" : "people"}`;
    await this.audit(session, AuditAction.UPDATE, "AccessGrant", input.userIds[0], { summary: `Template applied to ${people(input.userIds.length)} · ${moved} moved onto it, ${reset} already on it and put back on it · ${individual} individual, ${rolesRemoved.length} added ${rolesRemoved.length === 1 ? "role" : "roles"} removed`, reason: input.reason });
    return {
      people: input.userIds.length,
      moved,
      reset,
      individualRemoved: individual,
      rolesRemoved: rolesRemoved.length,
      fields: [
        ["Moved onto the role", String(moved)],
        ["Already on it, put back on it", String(reset)],
        ["Individual grants removed", String(individual)],
      ] as Array<[string, string]>,
    };
  }

  /** Copy one module's actions from one person to others — scope, fees and sensitive groups stay their own. */
  async copyModule(session: SessionPayload, userId: string, body: unknown) {
    const input = z.object({ moduleSlug: z.string().min(1), to: z.array(z.string()).min(1, "Choose who to copy it to."), mode: z.string().optional() }).parse(body);
    const schoolId = session.schoolId;
    const module = schoolModules.find((item) => item.slug === input.moduleSlug);
    if (!module) throw new BadRequestException("That module does not exist.");
    const source = await prisma.user.findFirst({ where: { id: userId, schoolId, deletedAt: null } });
    if (!source) throw new NotFoundException("That person is not on this school's staff.");
    const { effective: from } = await this.keysFor(source, schoolId);
    const moduleKeys = module.tabs.flatMap((tab) => ACTIONS.map((action) => schoolPermissionKey(module.slug, tab.slug, action)));
    for (const targetId of input.to) {
      const target = await prisma.user.findFirst({ where: { id: targetId, schoolId, deletedAt: null } });
      if (!target) continue;
      await this.assertCanManage(session, target);
      const { effective } = await this.keysFor(target, schoolId);
      const desired = new Set(effective);
      for (const key of moduleKeys) {
        if (from.has(key)) desired.add(key);
        else if (input.mode?.startsWith("Replace")) desired.delete(key);
      }
      await this.writeOverrides(session, target, desired, new Set(moduleKeys));
    }
    await this.audit(session, AuditAction.UPDATE, "AccessGrant", userId, { summary: `${module.name} copied to ${input.to.length} ${input.to.length === 1 ? "person" : "people"}` });
    return { copied: input.to.length, module: module.name };
  }

  /* ───────────────────────── custom roles ───────────────────────── */

  async createRole(session: SessionPayload, body: unknown) {
    const input = customRoleSchema.parse(body);
    const schoolId = session.schoolId;
    if (await prisma.role.findFirst({ where: { schoolId, deletedAt: null, name: { equals: input.name, mode: "insensitive" } } })) {
      throw new BadRequestException(`There is already a role called ${input.name}.`);
    }
    const keys = new Set<string>();
    for (const tick of input.ticks) {
      const [row, action] = tick.split("|");
      const key = `${row}.${action.toLowerCase()}`;
      if (gridKeySet.has(key)) keys.add(key);
    }
    if (!keys.size) throw new BadRequestException("A role that grants nothing is not a role. Tick at least one action.");
    await this.assertCanUse(session, Array.from(keys));
    await this.assertMayGiveFees(session, input.fees);
    const teaching = input.teaching ?? TEACHING_TEMPLATES.has(input.startFrom);
    await this.assertNoTeachingAmounts(schoolId, input.fees, input.people, teaching);
    const permissions = await prisma.permission.findMany({ where: { key: { in: Array.from(keys) } } });
    const role = await prisma.role.create({
      data: {
        schoolId,
        name: input.name,
        slug: `${slugify(input.name)}-${Date.now().toString(36)}`,
        description: input.purpose,
        createdById: session.userId,
        rolePermissions: { create: permissions.map((permission) => ({ permissionId: permission.id })) }
      }
    });
    // Filed by id on both counts: a deleted role's entry keeps its place, and a new role may take its name.
    await store(schoolId, "role-profiles").put(role.id, role.id, { scope: input.scope, fees: input.fees, approve: input.approve, teaching, purpose: input.purpose, startedFrom: input.startFrom });
    let mapped = 0;
    for (const userId of input.people) {
      const user = await prisma.user.findFirst({ where: { id: userId, schoolId, deletedAt: null } });
      if (!user) continue;
      await this.assertCanManage(session, user);
      await prisma.userRoleAssignment.create({ data: { schoolId, userId, roleId: role.id, assignedById: session.userId } });
      if (input.mode.startsWith("Replace")) {
        await prisma.userPermissionOverride.deleteMany({ where: { schoolId, userId } });
        await this.takeOffAdded(schoolId, userId, user.role, [role.id]);
      }
      this.roles.invalidatePermissionCache(userId, schoolId);
      mapped += 1;
    }
    if (mapped && input.tell) {
      // To the people put on it, and nobody else.
      await notifyStaff(schoolId, session.userId, input.people, { title: `You are now on the ${role.name} role`, body: "Your access follows from your next screen.", channels: ["In-app inbox"] });
    }
    const given = await prisma.user.findMany({ where: { id: { in: input.people }, schoolId }, select: { firstName: true, lastName: true } });
    await this.audit(session, AuditAction.CREATE, "Role", role.id, { name: role.name, summary: `Role created · ${role.name}`, reason: input.purpose, "Given to": given.map((person) => fullName(person)).join(", ") || "Nobody yet", "Access": Array.from(keys).map((key) => key.replace(/\./g, " · ")).slice(0, 30).join("; "), "Fee amounts": input.fees, "Data scope": input.scope, actions: keys.size });
    return { id: role.id, name: role.name, actions: keys.size, mapped };
  }

  /** A custom role's own name, purpose, data scope, fee visibility and what it approves. A built-in template's wording is the product's; its tabs and actions are what a school edits. */
  async updateRole(session: SessionPayload, roleId: string, body: unknown) {
    const input = z
      .object({
        name: z.string().trim().min(2, "Name the role.").optional(),
        purpose: z.string().trim().min(3, "Say what the role is for.").optional(),
        scope: z.string().optional(),
        fees: z.string().optional(),
        approve: z.string().optional()
      })
      .parse(body);
    const schoolId = session.schoolId;
    const role = await prisma.role.findFirst({ where: { id: roleId, schoolId, deletedAt: null, isSystem: false } });
    if (!role) throw new NotFoundException("That custom role does not exist.");
    if (input.name && input.name.toLowerCase() !== role.name.toLowerCase() && (await prisma.role.findFirst({ where: { schoolId, deletedAt: null, id: { not: role.id }, name: { equals: input.name, mode: "insensitive" } } }))) {
      throw new BadRequestException(`There is already a role called ${input.name}.`);
    }
    const before = (await store(schoolId, "role-profiles").get<{ fees?: string }>(role.id))?.data?.fees;
    if (feeSightOf(input.fees) !== feeSightOf(before)) {
      await this.assertMayGiveFees(session, input.fees);
      const holders = (await prisma.userRoleAssignment.findMany({ where: { schoolId, roleId: role.id }, select: { userId: true } })).map((row) => row.userId);
      const teaching = (await store(schoolId, "role-profiles").get<{ teaching?: boolean }>(role.id))?.data?.teaching;
      await this.assertNoTeachingAmounts(schoolId, input.fees, holders, Boolean(teaching));
    }
    const name = input.name ?? role.name;
    await prisma.role.update({ where: { id: role.id }, data: { name, ...(input.purpose ? { description: input.purpose } : {}) } });
    const existing = (await store(schoolId, "role-profiles").get<Record<string, unknown>>(role.id))?.data ?? {};
    await store(schoolId, "role-profiles").put(role.id, role.id, {
      ...existing,
      ...(input.scope ? { scope: input.scope } : {}),
      ...(input.fees ? { fees: input.fees } : {}),
      ...(input.approve ? { approve: input.approve } : {}),
      ...(input.purpose ? { purpose: input.purpose } : {})
    });
    this.roles.invalidatePermissionCache();
    const held = existing as { scope?: string; fees?: string; approve?: string };
    await this.audit(session, AuditAction.UPDATE, "Role", role.id, { name, summary: input.name && input.name !== role.name ? `Role renamed · ${role.name} → ${name}` : `Role saved · ${name}` }, {
      old: { Name: role.name, "Data scope": held.scope ?? "Not set", "Fee amounts": held.fees ?? "Not set", "Approval rights": held.approve ?? "Nothing" },
      new: { Name: name, "Data scope": input.scope ?? held.scope ?? "Not set", "Fee amounts": input.fees ?? held.fees ?? "Not set", "Approval rights": input.approve ?? held.approve ?? "Nothing" }
    });
    return { id: role.id, name };
  }

  /** Delete a custom role. One with people on it goes only where the school says to take it off them, and why. */
  async deleteRole(session: SessionPayload, roleId: string, body?: unknown) {
    const input = z.object({ takeOff: flag().default(false), reason: z.string().trim().optional() }).parse(body ?? {});
    const schoolId = session.schoolId;
    const role = await prisma.role.findFirst({ where: { id: roleId, schoolId, deletedAt: null, isSystem: false } });
    if (!role) throw new NotFoundException("That custom role does not exist.");
    const holders = await prisma.userRoleAssignment.findMany({ where: { schoolId, roleId }, include: { user: true } });
    const living = holders.filter((item) => !item.user.deletedAt);
    if (living.length && !input.takeOff) throw new BadRequestException(`${living.length} ${living.length === 1 ? "person is" : "people are"} on ${role.name}. Move them first, or delete it and take it off them.`);
    if (living.length && (input.reason?.length ?? 0) < 3) throw new BadRequestException("Say why it is being taken off them.");
    for (const item of living) await this.assertCanManage(session, item.user);
    await prisma.$transaction([
      prisma.userRoleAssignment.deleteMany({ where: { schoolId, roleId } }),
      prisma.role.update({ where: { id: roleId }, data: { deletedAt: new Date() } })
    ]);
    this.roles.invalidatePermissionCache();
    for (const item of living) {
      await this.audit(session, AuditAction.UPDATE, "StaffRoleAssignment", item.userId, { name: fullName(item.user), summary: `Added role taken off · ${role.name} (the role was deleted)`, reason: input.reason });
    }
    await this.audit(session, AuditAction.DELETE, "Role", roleId, { summary: `Role deleted · ${role.name}${living.length ? ` · taken off ${living.length}` : ""}`, reason: input.reason });
    return { id: roleId, takenOff: living.length };
  }

  /* ───────────────────────── sensitive groups ───────────────────────── */

  async saveSensitiveGroup(session: SessionPayload, slug: string | null, body: unknown) {
    const input = sensitiveSchema.parse(body);
    const schoolId = session.schoolId;
    const code = slug ?? slugify(input.name);
    const existing = slug ? (await store(schoolId, "sensitive-groups").get<SensitiveGroup>(slug))?.data : null;
    if (!slug && (await store(schoolId, "sensitive-groups").get(code))) throw new BadRequestException(`There is already a group called ${input.name}.`);
    if (input.holders.length > 8) throw new BadRequestException("A group with more than eight holders is not a sensitive group.");
    const users = await prisma.user.findMany({ where: { id: { in: input.holders }, schoolId, deletedAt: null } });
    if (users.length !== new Set(input.holders).size) throw new BadRequestException("One of the holders is not on this school's staff.");
    await store(schoolId, "sensitive-groups").put(code, input.name, { ...input, createdAt: existing?.createdAt ?? new Date().toISOString() });
    await this.audit(session, AuditAction.UPDATE, "SensitiveGroup", code, { summary: `${slug ? "Saved" : "Created"} sensitive group · ${input.name}`, holders: input.holders.length });
    if (input.tellHolders && input.holders.length) {
      // Who may open sensitive records is told to those people, and announced to nobody else.
      await notifyStaff(schoolId, session.userId, input.holders, { title: `You hold a sensitive group: ${input.name}`, body: "Every time you open these records, your name, the record and the time are written to the audit log.", channels: ["In-app inbox"] });
    }
    return { slug: code };
  }

  async deleteSensitiveGroup(session: SessionPayload, slug: string) {
    await store(session.schoolId, "sensitive-groups").remove(slug);
    await this.audit(session, AuditAction.DELETE, "SensitiveGroup", slug, { summary: `Sensitive group deleted · ${slug}` });
    return { slug };
  }

  /* ───────────────────────── delegations ───────────────────────── */

  async addDelegation(session: SessionPayload, body: unknown) {
    const input = delegationSchema.parse(body);
    const user = await prisma.user.findFirst({ where: { id: input.userId, schoolId: session.schoolId, deletedAt: null } });
    if (!user) throw new BadRequestException("That person is not on this school's staff.");
    const actor = await prisma.user.findUnique({ where: { id: session.userId } });
    const id = `d${Date.now().toString(36)}`;
    const data: Delegation = {
      userId: user.id,
      holds: input.holds,
      grantedBy: fullName(actor),
      grantedById: session.userId,
      grantedOn: new Date().toISOString(),
      expiresOn: input.expiresOn ? new Date(input.expiresOn).toISOString() : null,
      reason: input.reason
    };
    await store(session.schoolId, "delegations").put(id, `${fullName(user)} · ${input.holds}`.slice(0, 190), data);
    await this.audit(session, AuditAction.CREATE, "AccessGrant", user.id, { summary: `Delegation · ${input.holds}`, reason: input.reason });
    return { id };
  }

  async endDelegation(session: SessionPayload, id: string) {
    await store(session.schoolId, "delegations").remove(id);
    await this.audit(session, AuditAction.DELETE, "AccessGrant", id, { summary: "Delegation ended" });
    return { id };
  }

  /* ───────────────────────── recertification ───────────────────────── */

  async recertify(session: SessionPayload, body: unknown) {
    const input = z.object({ userIds: z.array(z.string()).optional(), note: z.string().optional() }).parse(body ?? {});
    const staff = await this.staffUsers(session.schoolId);
    const people = (input.userIds?.length ? staff.filter((user) => input.userIds!.includes(user.id)) : staff).map((user) => user.id);
    const actor = await prisma.user.findUnique({ where: { id: session.userId } });
    const id = `r${Date.now().toString(36)}`;
    await store(session.schoolId, "recertifications").put(id, `Recertified ${dayAt(new Date())}`, { by: fullName(actor), at: new Date().toISOString(), people, note: input.note });
    await this.audit(session, AuditAction.APPROVE, "AccessGrant", people[0] ?? id, { summary: `Access confirmed for ${people.length} ${people.length === 1 ? "person" : "people"}`, note: input.note });
    return { people: people.length };
  }

  /* ───────────────────────── the simulator ───────────────────────── */

  async simulate(session: SessionPayload, userId: string) {
    const person = await this.person(session, userId);
    const visible = person.modules.filter((module) => module.level > 0);
    return {
      name: person.name,
      role: person.role,
      modulesVisible: visible.length,
      modulesAbsent: person.modules.length - visible.length,
      navigation: visible.map((module) => ({ name: module.name, tabs: module.tabs.filter((tab) => tab.a.View).map((tab) => tab.label) })),
      absent: person.modules.filter((module) => module.level === 0).map((module) => module.name),
      scope: person.scope,
      approve: person.approve,
      fees: person.fees,
      sensitive: person.sensitive
    };
  }
}
