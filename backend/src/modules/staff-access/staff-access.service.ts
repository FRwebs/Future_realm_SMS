import { loadArms, loadPolicy as loadAttendancePolicy, notifyStaff, termCalendar, today } from "../attendance-management/attendance.shared";
import { buildLedger, teacherRecord } from "../attendance-management/ledger";
import { deviceLabel } from "../../../../src/lib/utils/device";
import { createHash, randomBytes } from "crypto";

import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditAction, Prisma, UserRole } from "@prisma/client";
import { z } from "zod";
import { checkContacts, emailText, phoneRuleFor, phoneText } from "../../common/contact-check";
import { emailProblem, phoneProblem } from "../../../../src/lib/domain/contact";

import { hashPassword } from "../../../../src/lib/auth/password";
import { CAMPUS_SCOPE, DEPARTMENT_SCOPE } from "../../../../src/lib/domain/data-scope";
import { TEACHING_ROLES } from "../../common/teaching-scope";
import { canAssignRole, canManageRole, getStaffTypeForRole, isOwnerRole, isPlatformRole, isSchoolStaffRole } from "../../../../src/lib/auth/role-architecture";
import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { roleTemplateFor } from "../../../../src/lib/modules/school-access";
import { ClassStructureService, refuseWrongSubject } from "../class-structure/class-structure.service";
import { offeredAtLevel } from "../../../../src/lib/domain/subject-offering";
import { WORKS_WITH_CHILDREN, missingCheck, safeguardingOf, withSafeguarding } from "../../../../src/lib/domain/safeguarding-check";
import { RolesManagementService } from "../roles-management/roles-management.service";
import { AccessService } from "./access.service";
import { ROLE_CHOICES, accountState, daysSince, fullName, monthYear, roleTitle, store, templateName, type AccountState } from "./staff-access.shared";
import { flag } from "../../../../src/lib/domain/flag";
import { ensureUserCode, issueSchoolUserCode } from "../../../../src/lib/auth/user-code";
import { canHandOver, linkHours, mailAccessLink, maskedEmail } from "../../common/access-link";
import { dayAt } from "../../../../src/lib/school-clock";

/**
 * The staff directory, the record behind each name, and the three things that happen to a
 * person's place at the school: they join (with the access they will hold), they are given
 * and relieved of work, and they leave — which is a gate, not a reminder.
 */
const TEACHING_CHOICES = new Set(["Subject Teacher", "Teaching Assistant", "Cover / Substitute", "Form Master", "Head of Department", "Vice Principal (Academics)", "Principal"]);

const onboardSchema = z.object({
  title: z.string().optional(),
  name: z.string().trim().min(3, "Give their full name."),
  gender: z.string().optional(),
  phone: phoneText().min(1, "Their mobile number is their login."),
  email: emailText().min(3, "A work email is needed for the activation link."),
  staffNo: z.string().trim().optional(),
  nationality: z.string().optional(),
  address: z.string().optional(),
  kin: z.string().optional(),
  kinPhone: phoneText().optional(),
  role: z.string().min(1, "Choose a role."),
  department: z.string().optional(),
  campus: z.string().optional(),
  employment: z.string().default("Full time"),
  startDate: z.string().min(1, "Their access begins on a start date."),
  reportsTo: z.string().optional(),
  documents: z.array(z.string()).default([]),
  subjects: z.array(z.string()).default([]),
  arms: z.array(z.string()).default([]),
  formArm: z.string().optional(),
  periods: z.coerce.number().int().min(0).max(40).optional().or(z.literal("")),
  responsibilities: z.array(z.string()).default([]),
  children: z.string().optional(),
  hours: z.string().optional(),
  days: z.string().optional(),
  modules: z.array(z.string()).default([]),
  ticks: z.array(z.string()).default([]),
  scope: z.string().optional(),
  fees: z.string().optional(),
  approve: z.string().optional(),
  sensitive: z.array(z.string()).default([]),
  messaging: z.array(z.string()).default([]),
  exports: flag().default(false),
  twoStep: flag().default(false),
  accessEnds: z.string().optional(),
  channels: z.array(z.string()).default([]),
  announce: flag().default(true)
});

const assignmentSchema = z.object({
  kind: z.enum(["Subject", "Form class", "Duty", "Approval", "Function"]),
  subjectId: z.string().optional(),
  classId: z.string().optional(),
  what: z.string().trim().optional(),
  where: z.string().optional(),
  load: z.string().optional(),
  periods: z.coerce.number().int().min(1).max(40).optional().or(z.literal("")),
  startDate: z.string().optional(),
  ends: z.string().optional(),
  endDate: z.string().optional()
});

const offboardSchema = z.object({
  reason: z.string().min(1, "Say why they are leaving."),
  lastDay: z.string().min(1, "Give their last working day."),
  note: z.string().optional(),
  formMasters: z.record(z.string(), z.string()).default({}),
  subjects: z.record(z.string(), z.string()).default({}),
  revokeDelegations: flag().default(true),
  confirm: z.string().optional()
});

const updateSchema = z.object({
  phone: phoneText().optional(),
  email: emailText().optional(),
  designation: z.string().trim().optional(),
  department: z.string().trim().optional(),
  employmentType: z.string().trim().optional(),
  reportsTo: z.string().optional(),
  staffNo: z.string().trim().optional(),
  address: z.string().optional(),
  safeguarding: z.enum(["On file", "Not on file"]).optional(),
  reason: z.string().trim().optional()
});

function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

/** What a staff-record field says for the school's owner, who has never been employed and so has none. */
const NO_STAFF_RECORD = "No staff record";

type Row = {
  id: string;
  userId: string;
  name: string;
  phone: string | null;
  email: string;
  staffNo: string | null;
  role: string;
  roleCode: UserRole;
  department: string;
  employment: string;
  joined: string | null;
  joinedLabel: string;
  account: AccountState;
  accountDays: number;
  lastLoginAt: string | null;
  openTasks: number;
  periods: number;
  isYou: boolean;
};

@Injectable()
export class StaffAccessService {
  constructor(
    private readonly structure: ClassStructureService,
    private readonly roles: RolesManagementService,
    private readonly access: AccessService
  ) {}

  async ok<T>(dataPromise: Promise<T>, message?: string) {
    return { ok: true, success: true, ...(message ? { message } : {}), data: await dataPromise };
  }

  private async audit(session: SessionPayload, action: AuditAction, entityType: string, entityId: string, metadata?: Prisma.InputJsonValue) {
    await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action, entityType, entityId, metadata } });
  }

  /* ───────────────────────── directory ───────────────────────── */

  async directory(session: SessionPayload) {
    const schoolId = session.schoolId;
    const [users, teaching, accessOverview, appraisals, offboarded] = await Promise.all([
      prisma.user.findMany({
        where: { schoolId, deletedAt: null, staffProfile: { isNot: null } },
        include: { staffProfile: { include: { department: { select: { name: true } } } } },
        orderBy: [{ firstName: "asc" }]
      }),
      this.structure.teaching(session),
      this.access.overview(session),
      prisma.staffAppraisal.groupBy({ by: ["reviewerId"], where: { schoolId, status: "DRAFT" }, _count: { _all: true } }),
      prisma.auditLog.count({ where: { schoolId, entityType: "StaffOffboarding" } })
    ]);

    // Everyone on the list has a User ID; people added before IDs were issued get theirs now, one after another so the count stays in order.
    for (const user of users) if (!user.userCode && isSchoolStaffRole(user.role)) user.userCode = await ensureUserCode(user.id);

    const load = new Map(teaching.teachers.map((teacher) => [teacher.id, teacher]));
    const reviewing = new Map(appraisals.map((row) => [row.reviewerId, row._count._all]));
    const rows: Row[] = users
      .filter((user) => isSchoolStaffRole(user.role))
      .map((user) => {
        const state = accountState(user);
        const teacher = load.get(user.id);
        const profile = user.staffProfile!;
        return {
          id: profile.id,
          userId: user.id,
          name: fullName(user),
          phone: user.phone,
          email: user.email,
          staffNo: profile.employeeNo,
          userCode: user.userCode,
          role: templateName(user.role),
          roleCode: user.role,
          department: profile.department?.name ?? "No department",
          employment: profile.employmentType ?? "Full time",
          joined: profile.employmentDate.toISOString(),
          joinedLabel: `Joined ${monthYear(profile.employmentDate)}`,
          account: state.state,
          accountDays: state.days,
          lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
          openTasks: (teacher?.sheetsOwed ?? 0) + (reviewing.get(user.id) ?? 0),
          periods: teacher?.periods ?? 0,
          isYou: user.id === session.userId,
          // Somebody who has left or is suspended is not working with children today, so nothing is owed for them.
          safeguardingMissing: user.isActive && missingCheck(safeguardingOf(profile.notes, getStaffTypeForRole(user.role) === "ACADEMIC"))
        };
      });

    const countOf = (list: Row[], state: AccountState) => list.filter((row) => row.account === state).length;
    /**
     * Whoever owns the school has no staff record — they were never employed — so they fell out of a list
     * built from staff records, and an access list left out the one person holding the widest access in
     * the school. They are listed now, with the staff-only fields saying plainly that there is no staff
     * record rather than carrying a made-up staff number, department or start date.
     */
    const owners = await prisma.user.findMany({
      where: { schoolId, deletedAt: null, isActive: true, role: { in: ["PROPRIETOR", "SCHOOL_OWNER"] }, id: { notIn: rows.map((row) => row.userId) } },
      select: { id: true, firstName: true, lastName: true, role: true, phone: true, email: true, userCode: true, lastLoginAt: true, isActive: true, accountStatus: true, createdAt: true },
      orderBy: { firstName: "asc" }
    });
    for (const owner of owners) if (!owner.userCode) owner.userCode = await ensureUserCode(owner.id);
    const ownerRows: Row[] = owners.map((owner) => {
      const state = accountState(owner);
      return {
        id: owner.id,
        userId: owner.id,
        name: fullName(owner),
        phone: owner.phone,
        email: owner.email,
        staffNo: null,
        userCode: owner.userCode,
        role: templateName(owner.role),
        roleCode: owner.role,
        department: NO_STAFF_RECORD,
        employment: "Owner’s account",
        joined: null,
        joinedLabel: NO_STAFF_RECORD,
        account: state.state,
        accountDays: state.days,
        lastLoginAt: owner.lastLoginAt?.toISOString() ?? null,
        openTasks: 0,
        periods: 0,
        isYou: owner.id === session.userId,
        // Nothing is owed: a safeguarding check is kept on a staff record, and the owner has none to keep it on.
        safeguardingMissing: false
      };
    });
    // The owner is now on the list, so they are offered to report to from there rather than added a second time.
    const people = [...ownerRows, ...rows];
    return {
      supervisors: people.filter((row) => row.account !== "Suspended").map((row) => ({ id: row.userId, name: row.name, role: row.role })),
      counts: {
        // Everyone on the list, so the figure and the table below it agree. The owner is one of them.
        total: people.length,
        // Departments are a staff record's, and the owner has none — "no staff record" is not a department.
        departments: new Set(rows.map((row) => row.department)).size,
        active: countOf(people, "Active"),
        dormant: countOf(people, "Dormant"),
        never: countOf(people, "Never activated"),
        suspended: countOf(people, "Suspended"),
        delegationsActive: accessOverview.delegations.filter((item) => item.status === "Active").length,
        delegationsExpired: accessOverview.delegations.filter((item) => item.status === "Expired").length,
        offboarded
      },
      never: people.filter((row) => row.account === "Never activated").map((row) => ({ id: row.id, name: row.name, role: row.role, days: row.accountDays })),
      rows: people,
      delegations: accessOverview.delegations,
      roleOptions: Array.from(new Set(people.map((row) => row.role))).sort(),
      // Offered as a department to put somebody in, so only a real one: never the owner's "no staff record".
      departmentOptions: Array.from(new Set(rows.map((row) => row.department))).sort(),
      // Offered when somebody is added only where there is more than one to choose between.
      campusOptions: await prisma.campus.findMany({ where: { schoolId }, orderBy: { name: "asc" }, select: { name: true } }).then((found) => (found.length > 1 ? found.map((item) => item.name) : []))
    };
  }

  /* ───────────────────────── one person ───────────────────────── */

  /** A person's staff record, by the record's own id or by their account's: registers, arms and sheets name the person by account. */
  private async profileOrThrow(schoolId: string, staffId: string) {
    const profile = await prisma.staffProfile.findFirst({
      where: { OR: [{ id: staffId }, { userId: staffId }], schoolId, user: { deletedAt: null } },
      include: { user: true, department: true, campus: true, payBand: true }
    });
    if (!profile) throw new NotFoundException("That staff member does not exist.");
    return profile;
  }

  /**
   * The person a People row stands for: usually a staff record, but the school's owner has none and is on
   * that list all the same. Their row carries their own id, so a record that is not found as a staff
   * record is looked for as an owner's account before it is called missing.
   */
  private async subjectOrThrow(schoolId: string, staffId: string) {
    const profile = await prisma.staffProfile.findFirst({
      where: { OR: [{ id: staffId }, { userId: staffId }], schoolId, user: { deletedAt: null } },
      include: { user: true, department: true, campus: true, payBand: true }
    });
    if (profile) return { profile, user: profile.user };
    const owner = await prisma.user.findFirst({ where: { id: staffId, schoolId, deletedAt: null, role: { in: ["PROPRIETOR", "SCHOOL_OWNER"] } } });
    if (!owner) throw new NotFoundException("That staff member does not exist.");
    return { profile: null, user: owner };
  }

  private async assertCanManage(session: SessionPayload, target: { id: string; role: UserRole }, verb: string) {
    if (isPlatformRole(session.role as never)) return;
    if (target.id === session.userId) throw new ForbiddenException(`Nobody can ${verb} their own account.`);
    if (!canManageRole(session.role as never, target.role as never)) {
      throw new ForbiddenException(`You cannot ${verb} somebody with equal or higher authority than yours.`);
    }
  }

  async record(session: SessionPayload, staffId: string) {
    const schoolId = session.schoolId;
    const profile = await this.profileOrThrow(schoolId, staffId);
    const user = profile.user;
    const [assignments, teaching, supervisor, groups, access, sessions, attempts] = await Promise.all([
      this.assignmentsOf(session, user.id),
      this.structure.teaching(session),
      profile?.supervisorId ? prisma.user.findFirst({ where: { id: profile.supervisorId }, select: { id: true, firstName: true, lastName: true } }) : Promise.resolve(null),
      store(schoolId, "sensitive-groups").list<{ holders: string[] }>(),
      this.access.person(session, user.id),
      prisma.platformSession.findMany({ where: { userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { lastActivityAt: "desc" }, take: 5 }),
      prisma.loginAttempt.findMany({ where: { userId: user.id }, orderBy: { createdAt: "desc" }, take: 6 })
    ]);
    // The credentials this person has filed. Without them on the record, a document sent "for verification"
    // reached nobody: there was no queue, no notice, and no tab of this page that showed it (ST-065).
    const filed = await prisma.profileDocument.findMany({
      where: { schoolId, userId: user.id, deletedAt: null },
      orderBy: [{ verificationStatus: "asc" }, { createdAt: "desc" }],
      select: { id: true, title: true, type: true, issuedBy: true, expiresOn: true, fileUrl: true, notes: true, verificationStatus: true, createdAt: true }
    });
    const teacher = teaching.teachers.find((item) => item.id === user.id);
    const state = accountState(user);
    const peer = profile?.departmentId
      ? await prisma.staffProfile.findFirst({
          where: { schoolId, id: { not: profile.id }, departmentId: profile.departmentId, user: { deletedAt: null, isActive: true } },
          include: { user: true }
        })
      : null;
    const held = groups.filter((group) => group.data.holders?.includes(user.id)).map((group) => group.name);
    const rule = await phoneRuleFor(schoolId);

    return {
      id: profile?.id ?? user.id,
      userId: user.id,
      name: fullName(user),
      email: user.email,
      phone: user.phone,
      /** What is wrong with the number or address already on file, if anything — they were typed before the rule existed. */
      phoneProblem: phoneProblem(user.phone, rule),
      emailProblem: emailProblem(user.email),
      // Null, not a made-up number: the owner has no staff record to carry one, and the panel says so in those words.
      staffNo: profile?.employeeNo ?? null,
      userCode: await ensureUserCode(user.id),
      designation: profile?.designation ?? null,
      role: templateName(user.role),
      roleCode: user.role,
      safeguarding: profile ? safeguardingOf(profile.notes, getStaffTypeForRole(user.role) === "ACADEMIC") : undefined,
      department: profile ? profile.department?.name ?? "No department" : NO_STAFF_RECORD,
      campus: profile?.campus?.name ?? "Main campus",
      employment: profile ? profile.employmentType ?? "Full time" : "Owner’s account",
      since: profile?.employmentDate.toISOString() ?? null,
      account: state.state,
      accountDays: state.days,
      lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
      reportsTo: supervisor ? { id: supervisor.id, name: fullName(supervisor) } : null,
      cover: peer ? { id: peer.userId, name: fullName(peer.user) } : null,
      personal: {
        gender: user.gender,
        dateOfBirth: user.dateOfBirth?.toISOString() ?? null,
        nationality: user.nationality,
        stateOfOrigin: user.stateOfOrigin,
        address: user.homeAddress,
        qualification: profile?.qualification ?? null,
        years: profile?.yearsOfExperience ?? null
      },
      sensitiveHeld: held,
      credentials: filed.map((document) => ({
        id: document.id,
        title: document.title,
        type: document.type,
        issuedBy: document.issuedBy,
        expiresOn: document.expiresOn?.toISOString() ?? null,
        filed: document.createdAt.toISOString(),
        note: document.notes,
        hasFile: Boolean(document.fileUrl),
        state: document.verificationStatus === "VERIFIED" ? "Accepted" : document.verificationStatus === "REJECTED" ? "Returned" : "Waiting"
      })),
      periods: teacher?.periods ?? 0,
      ceiling: teacher?.ceiling ?? teaching.schoolCeiling,
      subjects: teacher?.subjects ?? [],
      arms: teacher?.arms ?? [],
      assignments,
      pay: profile?.payBand
        ? { band: profile.payBand.code, bandName: profile.payBand.name, step: profile.payStep, method: profile.payMethod }
        : null,
      access: { scope: access.scope, fees: access.fees, approve: access.approve, above: access.above },
      mfa: user.mfaEnabled,
      sessions: sessions.map((item) => ({ id: item.id, device: item.device ? deviceLabel(item.device) : "Unknown device", ip: item.ipAddress, lastActivityAt: item.lastActivityAt.toISOString(), startedAt: item.createdAt.toISOString() })),
      signIns: attempts.map((item) => ({ id: item.id, ok: item.success, reason: item.reason, device: item.device ? deviceLabel(item.device) : null, ip: item.ipAddress, at: item.createdAt.toISOString() }))
    };
  }

  /* ───────────────────────── what a person holds ───────────────────────── */

  private async assignmentsOf(session: SessionPayload, userId: string) {
    const schoolId = session.schoolId;
    const [teaching, arms, duties] = await Promise.all([
      this.structure.teaching(session),
      prisma.classRoom.findMany({ where: { schoolId, classTeacherId: userId, deletedAt: null }, include: { _count: { select: { students: { where: { status: "ACTIVE" } } } } } }),
      store(schoolId, "staff-duties").get<{ items: Array<{ id: string; what: string; kind: string; where: string; load: string; since: string; state: string; endsOn?: string | null }> }>(userId)
    ]);
    const out: Array<{ id: string; source: "subject" | "form" | "duty"; ref: string; what: string; kind: string; where: string; load: string; since: string; state: string }> = [];
    for (const row of teaching.subjectArms.filter((item) => item.teacher?.id === userId)) {
      out.push({ id: `s:${row.id}`, source: "subject", ref: row.id, what: row.subject, kind: "Subject", where: row.arm, load: `${row.periods} periods`, since: "", state: "Active" });
    }
    for (const row of teaching.subjectArms.filter((item) => item.assistant?.id === userId)) {
      out.push({ id: `a:${row.id}`, source: "subject", ref: row.id, what: `${row.subject} · second teacher`, kind: "Subject", where: row.arm, load: "Cover", since: "", state: "Active" });
    }
    for (const arm of arms) {
      out.push({ id: `f:${arm.id}`, source: "form", ref: arm.id, what: "Form master", kind: "Form class", where: `${arm.name}${arm.arm && !arm.name.endsWith(arm.arm) ? ` ${arm.arm}` : ""}`, load: `Daily register · ${arm._count.students} students`, since: "", state: "Active" });
    }
    for (const item of duties?.data.items ?? []) {
      out.push({ id: `d:${item.id}`, source: "duty", ref: item.id, what: item.what, kind: item.kind, where: item.where, load: item.load, since: item.since, state: item.state });
    }
    return out;
  }

  async assignments(session: SessionPayload, staffId: string) {
    const profile = await this.profileOrThrow(session.schoolId, staffId);
    return this.assignmentsOf(session, profile.userId);
  }

  async addAssignment(session: SessionPayload, staffId: string, body: unknown) {
    const input = assignmentSchema.parse(body);
    const profile = await this.profileOrThrow(session.schoolId, staffId);
    const schoolId = session.schoolId;
    // A suspended account cannot sign in to do what it is given, and a form class or a duty held by nobody is worse than one left unfilled.
    if (!profile.user.isActive) throw new BadRequestException(`${fullName(profile.user)}'s account is suspended, so nothing can be assigned to it. Restore the account first, or choose someone else.`);
    if (input.kind === "Subject") {
      if (!input.subjectId || !input.classId) throw new BadRequestException("A subject assignment names the subject and the arm.");
      await this.structure.mapSubject(session, {
        teacherId: profile.userId,
        subjectId: input.subjectId,
        classIds: [input.classId],
        role: "PRIMARY",
        periodsPerWeek: input.periods === "" ? undefined : input.periods,
        overCeilingReason: "Assigned from the staff record"
      });
    } else if (input.kind === "Form class") {
      if (!input.classId) throw new BadRequestException("Choose the arm they are form master of.");
      const arm = await prisma.classRoom.findFirst({ where: { id: input.classId, schoolId, deletedAt: null }, select: { id: true } });
      if (!arm) throw new BadRequestException("That arm is not in this school.");
      await prisma.classRoom.update({ where: { id: arm.id }, data: { classTeacherId: profile.userId } });
    } else {
      if (!input.what) throw new BadRequestException("Say what they hold.");
      const current = (await store(schoolId, "staff-duties").get<{ items: Array<Record<string, unknown>> }>(profile.userId))?.data.items ?? [];
      current.push({
        id: `x${Date.now().toString(36)}`,
        what: input.what,
        kind: input.kind,
        where: input.where ?? "The whole school",
        load: input.load ?? "Standing",
        since: input.startDate ?? dayAt(new Date()),
        state: "Active",
        endsOn: input.ends === "On a date I choose" ? input.endDate ?? null : null
      });
      await store(schoolId, "staff-duties").put(profile.userId, fullName(profile.user), { items: current });
    }
    await this.audit(session, AuditAction.CREATE, "StaffProfile", profile.id, { summary: `Assigned ${input.kind.toLowerCase()} · ${input.what ?? input.kind}` });
    return { id: profile.id };
  }

  async removeAssignment(session: SessionPayload, staffId: string, assignmentId: string) {
    const profile = await this.profileOrThrow(session.schoolId, staffId);
    const [kind, ref] = assignmentId.split(":");
    if (kind === "s") {
      await prisma.classSubject.updateMany({ where: { id: ref, schoolId: session.schoolId, teacherId: profile.userId }, data: { teacherId: null } });
    } else if (kind === "a") {
      await prisma.classSubject.updateMany({ where: { id: ref, schoolId: session.schoolId, assistantTeacherId: profile.userId }, data: { assistantTeacherId: null } });
    } else if (kind === "f") {
      await prisma.classRoom.updateMany({ where: { id: ref, schoolId: session.schoolId, classTeacherId: profile.userId }, data: { classTeacherId: null } });
    } else if (kind === "d") {
      const entry = await store(session.schoolId, "staff-duties").get<{ items: Array<{ id: string }> }>(profile.userId);
      await store(session.schoolId, "staff-duties").put(profile.userId, fullName(profile.user), { items: (entry?.data.items ?? []).filter((item) => item.id !== ref) });
    }
    await this.audit(session, AuditAction.DELETE, "StaffProfile", profile.id, { summary: "An assignment was removed" });
    return { id: assignmentId };
  }

  /* ───────────────────────── invitations ───────────────────────── */

  private async issueLink(userId: string, schoolId: string, hours: number) {
    const token = randomBytes(32).toString("base64url");
    await prisma.passwordResetToken.updateMany({ where: { userId, consumedAt: null, expiresAt: { gt: new Date() } }, data: { consumedAt: new Date() } });
    await prisma.passwordResetToken.create({
      data: { userId, schoolId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + hours * 3_600_000) }
    });
    return `/reset-password?token=${token}`;
  }

  /**
   * Somebody other than the person has been shown the link that sets their password. It is written to the audit by name, and the
   * school's owner is told, so a hand-over is never something only the sender knows about. The link itself goes in neither.
   */
  private async recordHandOver(session: SessionPayload, names: string[]) {
    await this.audit(session, AuditAction.RESET_PASSWORD, "User", session.userId, { summary: `Activation ${names.length === 1 ? "link" : "links"} shown to the sender because mail cannot reach the person · ${names.join(", ")}` });
    const [owners, sender] = await Promise.all([
      prisma.user.findMany({ where: { schoolId: session.schoolId, role: { in: ["SCHOOL_OWNER", "PROPRIETOR"] }, isActive: true, deletedAt: null, id: { not: session.userId } }, select: { id: true } }),
      prisma.user.findUnique({ where: { id: session.userId }, select: { firstName: true, lastName: true } })
    ]);
    if (!owners.length) return;
    await notifyStaff(session.schoolId, session.userId, owners.map((owner) => owner.id), {
      title: "An activation link was handed over",
      body: `${sender ? fullName(sender) : "A member of staff"} was shown the activation link for ${names.join(", ")}, because email cannot reach them. If a person did not receive their link from the sender, issue a new one.`,
      channels: ["In-app inbox"]
    });
  }

  async invite(session: SessionPayload, body: unknown) {
    const input = z.object({ userIds: z.array(z.string()).min(1, "Choose who to send it to.") }).parse(body);
    const out: Array<{ userId: string; name: string; link: string; phone: string | null; email: string }> = [];
    const emailed: string[] = [];
    const failed: string[] = [];
    for (const userId of input.userIds) {
      const user = await prisma.user.findFirst({ where: { id: userId, schoolId: session.schoolId, deletedAt: null } });
      if (!user) continue;
      const hours = linkHours(user.role);
      const link = await this.issueLink(user.id, session.schoolId, hours);
      // Sent to the person where it can be; the sender never sees it.
      if (await mailAccessLink(user, link, hours, "welcome")) emailed.push(`${fullName(user)} (${maskedEmail(user.email)})`);
      else if (canHandOver(user)) out.push({ userId, name: fullName(user), link, phone: user.phone, email: user.email });
      else failed.push(`${fullName(user)} (${maskedEmail(user.email)})`);
    }
    const count = out.length + emailed.length;
    await this.audit(session, AuditAction.RESET_PASSWORD, "User", input.userIds[0], { summary: `Activation ${count === 1 ? "link" : "links"} issued to ${count} · ${emailed.length} emailed to the person, ${out.length} handed to the sender` });
    if (out.length) await this.recordHandOver(session, out.map((entry) => entry.name));
    const words = [
      emailed.length ? `Emailed to ${emailed.join(", ")}. Only they can use it.` : "",
      failed.length ? `The email to ${failed.join(", ")} did not go. Check the address, then send again.` : ""
    ].filter(Boolean).join(" ");
    return { links: out, ...(words ? { note: words } : {}) };
  }

  /* ───────────────────────── onboarding ───────────────────────── */

  roleOptions(session: SessionPayload) {
    return Object.entries(ROLE_CHOICES)
      .filter(([, role]) => isPlatformRole(session.role as never) || canAssignRole(session.role as never, role as never))
      .map(([label, role]) => ({ label, role, teaching: TEACHING_CHOICES.has(label), template: roleTemplateFor(role as never) ?? roleTitle(role) }));
  }

  /** One email is one account: say whose it is as far as this school may know, and offer to bring an outside account in. */
  async emailTaken(session: SessionPayload, value: string) {
    const email = value.trim().toLowerCase();
    const taken = email.includes("@") ? await prisma.user.findUnique({ where: { email }, select: { id: true, schoolId: true, deletedAt: true } }) : null;
    if (!taken) return { problem: null, join: false };
    if (taken.schoolId === session.schoolId) return { problem: "Someone on this school\u2019s records already uses this email. Find them under People.", join: false };
    if (taken.deletedAt) return { problem: "A closed account used this email. Use another address.", join: false };
    const member = await prisma.schoolMembership.findFirst({ where: { userId: taken.id, schoolId: session.schoolId, status: "ACTIVE" } });
    if (member) return { problem: "They already have a role in this school. See \u201cFrom other schools\u201d under People.", join: false };
    return { problem: "This email already has an account. Invite them to join: their account, password and work stay as they are.", join: true };
  }

  async onboard(session: SessionPayload, body: unknown) {
    const input = onboardSchema.parse(body);
    const schoolId = session.schoolId;
    await checkContacts(schoolId, [{ field: "Mobile", phone: input.phone, email: input.email }, { field: "Next of kin's number", phone: input.kinPhone }]);
    const role = ROLE_CHOICES[input.role];
    if (!role) throw new BadRequestException("That role is not offered.");
    // A department or a campus limits a person only if there is one on their record, so it is chosen here with the scope.
    const campuses = await prisma.campus.findMany({ where: { schoolId }, select: { id: true, name: true } });
    const campus = campuses.length > 1 ? campuses.find((item) => item.name === input.campus) ?? null : null;
    if (input.scope === DEPARTMENT_SCOPE) {
      // A department limits somebody only if there is one on their record, and never an owner.
      if (!input.department?.trim() || /^no department$/i.test(input.department.trim())) throw new BadRequestException("“Their whole department” needs a department chosen for them on the Role step. Choose one, or pick another data scope.");
      if (isOwnerRole(role)) throw new BadRequestException("A department scope cannot limit an owner. Choose another data scope.");
    } else if (input.scope === CAMPUS_SCOPE) {
      if (!campus) throw new BadRequestException("“A single campus” needs a campus chosen for them on the Role step, in a school with two or more.");
      if (isOwnerRole(role) || TEACHING_ROLES.has(role)) throw new BadRequestException("A campus scope cannot limit a teacher or an owner: a teacher is held to what they teach. Choose another data scope.");
    }
    if (!isPlatformRole(session.role as never) && !canAssignRole(session.role as never, role as never)) {
      throw new ForbiddenException(`You cannot create a ${input.role}: it is equal to or above your own authority.`);
    }
    await this.access.assertMayGiveFees(session, input.fees);
    const email = input.email.toLowerCase();
    if (await prisma.user.findUnique({ where: { email } })) throw new BadRequestException("A person with that email already has an account.");

    const [first, ...rest] = input.name.replace(/^(Mr|Mrs|Miss|Ms|Dr|Prof|Alhaji|Hajiya|Rev)\.?\s+/i, "").trim().split(/\s+/);
    const last = rest.join(" ") || first;
    const department = input.department ? await prisma.department.findFirst({ where: { schoolId, name: { equals: input.department, mode: "insensitive" } } }) : null;
    const employeeNo = input.staffNo || (await this.nextEmployeeNo(schoolId));
    if (await prisma.staffProfile.findFirst({ where: { schoolId, employeeNo } })) throw new BadRequestException(`Staff number ${employeeNo} is already taken.`);
    const supervisor = input.reportsTo ? await prisma.user.findFirst({ where: { id: input.reportsTo, schoolId, deletedAt: null } }) : null;
    if (!supervisor) throw new BadRequestException("Choose who they report to, on the Role step: approvals and escalations about them go to that person.");
    const userCode = await issueSchoolUserCode(schoolId);
    const start = new Date(input.startDate);
    if (Number.isNaN(start.getTime())) throw new BadRequestException("The start date is not a date.");
    if (start.getTime() > Date.now() + 366 * 86_400_000) throw new BadRequestException("The start date is more than a year away. Give the day they actually begin.");
    // What they will teach is checked before the account exists: each subject goes to the chosen classes it is for, and one that is for
    // none of them stops here.
    const teaches: Array<{ subjectId: string; arms: string[] }> = [];
    if (TEACHING_CHOICES.has(input.role) && input.subjects.length && input.arms.length) {
      const [subjects, arms] = await Promise.all([
        prisma.subject.findMany({ where: { schoolId, id: { in: input.subjects }, deletedAt: null } }),
        prisma.classRoom.findMany({ where: { schoolId, id: { in: input.arms }, deletedAt: null }, include: { classLevel: true } })
      ]);
      for (const subject of subjects) {
        const fits = arms.filter((arm) => offeredAtLevel(subject, arm.classLevel ?? { name: arm.name }));
        if (!fits.length) refuseWrongSubject(subject, arms);
        teaches.push({ subjectId: subject.id, arms: fits.map((arm) => arm.id) });
      }
    }

    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          schoolId,
          firstName: first,
          lastName: last,
          email,
          phone: input.phone,
          gender: input.gender === "Female" ? "FEMALE" : input.gender === "Male" ? "MALE" : null,
          nationality: input.nationality ?? null,
          homeAddress: input.address || null,
          nextOfKinFirstName: input.kin || null,
          nextOfKinPhone: input.kinPhone || null,
          role,
          // Nobody ever types a password here: they choose their own from the activation link.
          passwordHash: hashPassword(randomBytes(24).toString("hex")),
          passwordResetRequired: true,
          isActive: true,
          accountStatus: "ACTIVE",
          mfaEnabled: false,
          userCode
        }
      });
      const staff = await tx.staffProfile.create({
        data: {
          schoolId,
          userId: user.id,
          employeeNo,
          designation: input.role,
          staffType: getStaffTypeForRole(role),
          departmentId: department?.id ?? null,
          campusId: campus?.id ?? null,
          employmentType: input.employment,
          employmentDate: start,
          supervisorId: supervisor?.id ?? null,
          notes: (() => {
            const list = [...input.documents, ...(/^yes/i.test(input.children ?? "") ? [WORKS_WITH_CHILDREN] : [])];
            return list.length ? `On file: ${list.join(", ")}` : null;
          })()
        }
      });
      return { user, staff };
    });

    const warnings: string[] = [];
    // What they teach, and who they answer for: each is a real mapping, refused if it breaks a rule.
    if (teaches.length) {
      const pairs = teaches.reduce((sum, entry) => sum + entry.arms.length, 0);
      const perWeek = input.periods === "" || input.periods === undefined ? undefined : Math.max(1, Math.round(Number(input.periods) / Math.max(1, pairs)));
      for (const { subjectId, arms } of teaches) {
        try {
          await this.structure.mapSubject(session, { teacherId: created.user.id, subjectId, classIds: arms, role: "PRIMARY", periodsPerWeek: perWeek, overCeilingReason: "Assigned when they were added" });
        } catch (cause) {
          warnings.push(cause instanceof Error ? cause.message : "A subject could not be assigned.");
        }
      }
    }
    if (input.formArm) {
      await prisma.classRoom.update({ where: { id: input.formArm }, data: { classTeacherId: created.user.id } }).catch(() => warnings.push("The form class could not be assigned."));
    }
    if (input.responsibilities.length) {
      await store(schoolId, "staff-duties").put(created.user.id, fullName(created.user), {
        items: input.responsibilities.map((what, index) => ({
          id: `i${index}${Date.now().toString(36)}`,
          what,
          kind: "Duty",
          where: "The whole school",
          load: "Standing",
          since: start.toISOString().slice(0, 10),
          state: "Active"
        }))
      });
    }

    // The access they hold from the first sign-in.
    if (input.ticks.length) {
      try {
        await this.access.setAccessFromTicks(session, created.user, input.ticks);
      } catch (cause) {
        warnings.push(cause instanceof Error ? cause.message : "Their access could not be set exactly.");
      }
    }
    await store(schoolId, "access-profiles").put(created.user.id, fullName(created.user), {
      scope: input.scope,
      // Only a level actually chosen is a decision about this person; left to the role, nothing is stored.
      ...(input.fees ? { fees: input.fees, feesSet: true } : {}),
      approve: input.approve,
      twoStep: input.twoStep,
      exports: input.exports,
      messaging: input.messaging,
      accessEnds: input.accessEnds
    });
    for (const groupName of input.sensitive) {
      const groups = await store(schoolId, "sensitive-groups").list<{ holders: string[] }>();
      const found = groups.find((group) => group.name.toLowerCase() === groupName.toLowerCase());
      if (found) await store(schoolId, "sensitive-groups").put(found.code ?? found.id, found.name, { ...found.data, holders: Array.from(new Set([...(found.data.holders ?? []), created.user.id])) });
    }

    const hours = linkHours(created.user.role);
    const link = await this.issueLink(created.user.id, schoolId, hours);
    const emailed = await mailAccessLink(created.user, link, hours, "welcome");
    if (input.announce) {
      await prisma.announcement.create({
        data: { schoolId, createdById: session.userId, channel: "IN_APP", audience: "Teachers and staff", title: `${fullName(created.user)} has joined`, body: `${fullName(created.user)} joins as ${input.role}${department ? ` in ${department.name}` : ""}.` }
      });
    }
    this.roles.invalidatePermissionCache(created.user.id, schoolId);
    await this.audit(session, AuditAction.CREATE, "StaffProfile", created.staff.id, { summary: `Staff member created · ${input.role}`, employeeNo, warnings: warnings.length });
    const handOver = !emailed && canHandOver(created.user);
    if (handOver) await this.recordHandOver(session, [fullName(created.user)]);
    return {
      id: created.staff.id, userId: created.user.id, name: fullName(created.user), employeeNo, warnings,
      ...(emailed
        ? { note: `The activation link was emailed to ${maskedEmail(created.user.email)}. It works once, for ${hours} hours.` }
        : handOver ? { link } : { note: `The account is made, but the email to ${maskedEmail(created.user.email)} did not go. Check the address, then use Resend invite on their record.` })
    };
  }

  private async nextEmployeeNo(schoolId: string): Promise<string> {
    const numbers = await prisma.staffProfile.findMany({ where: { schoolId }, select: { employeeNo: true } });
    const highest = numbers.reduce((max, item) => Math.max(max, Number.parseInt(item.employeeNo.replace(/\D+/g, ""), 10) || 0), 0);
    return `EMP-${String(highest + 1).padStart(3, "0")}`;
  }

  /* ───────────────────────── edit, suspend ───────────────────────── */

  async update(session: SessionPayload, staffId: string, body: unknown) {
    const input = updateSchema.parse(body);
    await checkContacts(session.schoolId, [{ field: "Mobile", phone: input.phone, email: input.email }]);
    const profile = await this.profileOrThrow(session.schoolId, staffId);
    await this.assertCanManage(session, profile.user, "edit the record of");
    if (input.email && input.email.toLowerCase() !== profile.user.email) {
      if (await prisma.user.findUnique({ where: { email: input.email.toLowerCase() } })) throw new BadRequestException("That email already has an account.");
    }
    const department = input.department && input.department !== "No department" ? await prisma.department.findFirst({ where: { schoolId: session.schoolId, name: { equals: input.department, mode: "insensitive" } } }) : null;
    await prisma.$transaction([
      prisma.user.update({
        where: { id: profile.userId },
        data: { ...(input.phone !== undefined ? { phone: input.phone || null } : {}), ...(input.email ? { email: input.email.toLowerCase() } : {}), ...(input.address !== undefined ? { homeAddress: input.address || null } : {}) }
      }),
      prisma.staffProfile.update({
        where: { id: profile.id },
        data: {
          ...(input.designation ? { designation: input.designation } : {}),
          ...(input.employmentType ? { employmentType: input.employmentType } : {}),
          ...(input.staffNo ? { employeeNo: input.staffNo } : {}),
          ...(input.reportsTo !== undefined ? { supervisorId: input.reportsTo || null } : {}),
          ...(input.department !== undefined ? { departmentId: department?.id ?? null } : {}),
          ...(input.safeguarding ? { notes: withSafeguarding(profile.notes, input.safeguarding === "On file") } : {})
        }
      })
    ]);
    await this.audit(session, AuditAction.UPDATE, "StaffProfile", profile.id, { summary: "Staff record edited", fields: Object.keys(input).filter((key) => key !== "reason"), reason: input.reason });
    return { id: profile.id };
  }

  /**
   * Suspend (or restore) several people at once from the People list. Each goes through the same checks as one: nobody can suspend
   * themselves or somebody at or above their own authority, so those are left out and counted rather than failing the rest.
   */
  async suspendMany(session: SessionPayload, body: unknown) {
    const input = z
      .object({
        userIds: z.array(z.string()).min(1, "Tick at least one person."),
        reason: z.string().min(1, "Say why."),
        routed: z.string().optional(),
        lift: flag().optional()
      })
      .parse(body);
    const profiles = await prisma.staffProfile.findMany({ where: { schoolId: session.schoolId, userId: { in: input.userIds }, user: { deletedAt: null } }, select: { id: true } });
    let done = 0;
    let left = input.userIds.length - profiles.length;
    for (const profile of profiles) {
      try {
        await this.suspend(session, profile.id, { reason: input.reason, routed: input.routed, lift: input.lift });
        done += 1;
      } catch {
        left += 1;
      }
    }
    return { done, left };
  }

  async suspend(session: SessionPayload, staffId: string, body: unknown) {
    const input = z
      .object({
        reason: z.string().min(1, "Say why."),
        routed: z.string().optional(),
        moveTo: z.string().optional(),
        duties: z.string().optional(),
        until: z.string().optional(),
        liftOn: z.string().optional(),
        note: z.string().optional(),
        lift: flag().optional()
      })
      .parse(body);
    const profile = await this.profileOrThrow(session.schoolId, staffId);
    await this.assertCanManage(session, profile.user, input.lift ? "restore" : "suspend");
    // Where their waiting work goes is settled before the account is touched, so it never goes to nobody.
    let takes: string | null = null;
    if (!input.lift && /line manager/i.test(input.routed ?? "")) {
      takes = profile.supervisorId;
      if (!takes) throw new BadRequestException(`${fullName(profile.user)} has no line manager named, so their work cannot move to one. Name a person to take it, or leave it queued.`);
    }
    if (!input.lift && /named person/i.test(input.routed ?? "")) {
      takes = input.moveTo && input.moveTo !== "Nobody in particular" ? input.moveTo : null;
      if (!takes) throw new BadRequestException("Choose who takes their waiting work.");
    }
    const receiver = takes ? await prisma.user.findFirst({ where: { id: takes, schoolId: session.schoolId, isActive: true, deletedAt: null, NOT: { id: profile.userId } }, select: { id: true, firstName: true, lastName: true, role: true } }) : null;
    if (takes && !receiver) throw new BadRequestException("The person chosen to take their work is not an active member of staff.");
    if (receiver) {
      await prisma.$transaction([
        prisma.approvalRequest.updateMany({ where: { schoolId: session.schoolId, assigneeId: profile.userId, status: "PENDING" }, data: { assigneeId: receiver.id } }),
        prisma.guardianSubmission.updateMany({ where: { schoolId: session.schoolId, ownerUserId: profile.userId, state: { notIn: ["RESOLVED", "DECLINED"] } }, data: { ownerUserId: receiver.id, ownerName: fullName(receiver), ownerRole: templateName(receiver.role) } })
      ]);
    }
    await prisma.user.update({
      where: { id: profile.userId },
      data: input.lift ? { accountStatus: "ACTIVE", isActive: true, suspendedAt: null } : { accountStatus: "SUSPENDED", isActive: false, suspendedAt: new Date() }
    });
    if (!input.lift && input.duties === "Reassign now") {
      // The arm they led has nobody marking its register: say so rather than leave it silently.
      const arms = await prisma.classRoom.count({ where: { schoolId: session.schoolId, classTeacherId: profile.userId, deletedAt: null } });
      if (arms) await this.audit(session, AuditAction.UPDATE, "StaffProfile", profile.id, { summary: `${arms} form ${arms === 1 ? "class" : "classes"} need a new form master` });
    }
    this.roles.invalidatePermissionCache(profile.userId, session.schoolId);
    await this.audit(session, input.lift ? AuditAction.ACTIVATE : AuditAction.SUSPEND, "StaffProfile", profile.id, {
      summary: input.lift ? "Account restored" : `Account suspended · ${input.reason}`,
      routed: input.routed,
      note: input.note
    });
    return { id: profile.id };
  }

  /* ───────────────────────── offboarding ───────────────────────── */

  async offboardingPlan(session: SessionPayload, staffId: string) {
    const schoolId = session.schoolId;
    const profile = await this.profileOrThrow(schoolId, staffId);
    const [arms, teaching, delegations, others] = await Promise.all([
      prisma.classRoom.findMany({ where: { schoolId, classTeacherId: profile.userId, deletedAt: null }, include: { _count: { select: { students: { where: { status: "ACTIVE" } } } } } }),
      this.structure.teaching(session),
      this.access.overview(session).then((overview) => overview.delegations.filter((item) => item.userId === profile.userId)),
      prisma.user.findMany({ where: { schoolId, deletedAt: null, id: { not: profile.userId }, staffProfile: { isNot: null }, isActive: true }, orderBy: { firstName: "asc" } })
    ]);
    const subjects = teaching.subjectArms.filter((row) => row.teacher?.id === profile.userId);
    const owed = subjects.filter((row) => row.scores.state === "In progress" || row.scores.state === "Returned");
    const approvals = await prisma.approvalRequest.count({ where: { schoolId, assigneeId: profile.userId, status: "PENDING" } });
    return {
      id: profile.id,
      name: fullName(profile.user),
      formClasses: arms.map((arm) => ({ id: arm.id, name: `${arm.name}${arm.arm && !arm.name.endsWith(arm.arm) ? ` ${arm.arm}` : ""}`, roll: arm._count.students })),
      subjects: subjects.map((row) => ({ id: row.id, subject: row.subject, arm: row.arm, classId: row.classId })),
      unsubmittedSheets: owed.length,
      delegations: delegations.length,
      routedApprovals: approvals,
      candidates: others.filter((user) => isSchoolStaffRole(user.role)).map((user) => ({ id: user.id, name: fullName(user), role: templateName(user.role) }))
    };
  }

  async offboard(session: SessionPayload, staffId: string, body: unknown) {
    const input = offboardSchema.parse(body);
    const schoolId = session.schoolId;
    const profile = await this.profileOrThrow(schoolId, staffId);
    await this.assertCanManage(session, profile.user, "offboard");
    const plan = await this.offboardingPlan(session, staffId);

    // The gate: everything they hold must find an owner before the exit can complete.
    const unowned = [
      ...plan.formClasses.filter((arm) => !input.formMasters[arm.id]).map((arm) => `${arm.name} needs a new form master`),
      ...plan.subjects.filter((row) => !input.subjects[row.id]).map((row) => `${row.subject} in ${row.arm} needs a teacher`)
    ];
    if (unowned.length) {
      throw new BadRequestException(`The exit cannot complete while ${unowned.length} ${unowned.length === 1 ? "thing is" : "things are"} unowned: ${unowned.slice(0, 3).join("; ")}${unowned.length > 3 ? "; and more" : ""}.`);
    }
    if (plan.unsubmittedSheets && input.confirm !== "OFFBOARD") {
      throw new BadRequestException(`${plan.unsubmittedSheets} score ${plan.unsubmittedSheets === 1 ? "sheet is" : "sheets are"} unfinished. Type OFFBOARD to confirm they will be finished by whoever takes them over.`);
    }

    await prisma.$transaction(async (tx) => {
      for (const [armId, userId] of Object.entries(input.formMasters)) {
        await tx.classRoom.updateMany({ where: { id: armId, schoolId, classTeacherId: profile.userId }, data: { classTeacherId: userId } });
      }
      for (const [mappingId, userId] of Object.entries(input.subjects)) {
        await tx.classSubject.updateMany({ where: { id: mappingId, schoolId, teacherId: profile.userId }, data: { teacherId: userId, assignedById: session.userId, assignedAt: new Date() } });
      }
      await tx.classSubject.updateMany({ where: { schoolId, assistantTeacherId: profile.userId }, data: { assistantTeacherId: null } });
      await tx.user.update({ where: { id: profile.userId }, data: { isActive: false, accountStatus: "INACTIVE", suspendedAt: new Date() } });
    });
    if (input.revokeDelegations) {
      for (const delegation of (await this.access.overview(session)).delegations.filter((item) => item.userId === profile.userId)) {
        await this.access.endDelegation(session, delegation.id);
      }
    }
    this.roles.invalidatePermissionCache(profile.userId, schoolId);
    await this.audit(session, AuditAction.UPDATE, "StaffOffboarding", profile.id, {
      summary: `Offboarded · ${input.reason}`,
      lastDay: input.lastDay,
      note: input.note,
      reassigned: Object.keys(input.formMasters).length + Object.keys(input.subjects).length
    });
    return { id: profile.id, name: fullName(profile.user), reassigned: Object.keys(input.formMasters).length + Object.keys(input.subjects).length };
  }

  /* ───────────────────────── sensitive fields ───────────────────────── */

  /** Opening the sensitive fields is logged at the moment it opens, with the reason given. */
  /**
   * The office's answer to a credential a member of staff filed: accepted, or returned with a reason.
   *
   * Filing said "it shows as waiting for the office until it has been checked", and the office had no way to
   * check it and the person no way to hear back (ST-065). Both halves are here: the answer is written, the
   * person is told, and it is on the audit log under the name of whoever decided it.
   */
  async decideCredential(session: SessionPayload, staffId: string, documentId: string, body: unknown) {
    const input = z.object({
      decision: z.enum(["Accept", "Return"]),
      note: z.string().trim().optional()
    }).parse(body);
    const profile = await this.profileOrThrow(session.schoolId, staffId);
    const document = await prisma.profileDocument.findFirst({ where: { id: documentId, schoolId: session.schoolId, userId: profile.user.id, deletedAt: null } });
    if (!document) throw new NotFoundException("That document is not on this person's record.");
    const returned = input.decision === "Return";
    if (returned && !(input.note ?? "").trim()) throw new BadRequestException("Say why it is being returned — the person reads it, and it is the only thing they have to go on.");
    // The office's answer is added to the note, never over it: what the person wrote when they filed it is
    // theirs, and it is what the next reader needs beside the decision. Who decided is on the audit log.
    const answer = input.note?.trim() ? `${returned ? "Returned by the office" : "Accepted by the office"}: ${input.note.trim()}` : returned ? "Returned by the office." : "Accepted by the office.";
    await prisma.profileDocument.update({
      where: { id: document.id },
      data: { verificationStatus: returned ? "REJECTED" : "VERIFIED", notes: [document.notes?.trim(), answer].filter(Boolean).join("\n\n").slice(0, 1000) }
    });
    await prisma.notificationLog.create({
      data: {
        schoolId: session.schoolId, userId: profile.user.id, channel: "IN_APP", status: "QUEUED", sentAt: new Date(),
        title: returned ? `Document returned · ${document.title}` : `Document accepted · ${document.title}`,
        body: returned
          ? `The office could not accept it. ${input.note!.trim()} File it again once that is sorted.`
          : `The office has checked it. It counts on your record from today.${input.note?.trim() ? ` ${input.note.trim()}` : ""}`,
        metadata: { link: "/my-employment/payslips" }
      }
    });
    await this.audit(session, returned ? AuditAction.REJECT : AuditAction.APPROVE, "ProfileDocument", document.id, {
      summary: `Credential ${returned ? "returned" : "accepted"} · ${fullName(profile.user)} · ${document.title}`,
      ...(input.note?.trim() ? { reason: input.note.trim() } : {})
    });
    return { id: document.id, state: returned ? "Returned" : "Accepted" };
  }

  async reveal(session: SessionPayload, staffId: string, body: unknown) {
    const input = z.object({ reason: z.string().trim().min(5, "A reason is required, and it is kept.") }).parse(body);
    const profile = await this.profileOrThrow(session.schoolId, staffId);
    const groups = await store(session.schoolId, "sensitive-groups").list<{ holders: string[]; covers: string[] }>();
    const mayOpen =
      isPlatformRole(session.role as never) ||
      session.userId === profile.userId ||
      groups.some((group) => group.data.covers?.includes("Staff salary band and next of kin") && group.data.holders?.includes(session.userId));
    if (!mayOpen) {
      await this.audit(session, AuditAction.EXPORT, "SensitiveReveal", profile.id, { summary: `Refused · ${fullName(profile.user)}'s sensitive fields`, reason: input.reason });
      throw new ForbiddenException("You do not hold the group these fields sit in. The attempt has been logged.");
    }
    await this.audit(session, AuditAction.EXPORT, "SensitiveReveal", profile.id, { summary: `Opened ${fullName(profile.user)}'s sensitive fields`, reason: input.reason });
    const user = profile.user;
    return {
      name: fullName(user),
      fields: [
        ["Next of kin", [user.nextOfKinFirstName, user.nextOfKinLastName].filter(Boolean).join(" ") || "Not recorded"],
        ["Next of kin phone", user.nextOfKinPhone ?? "Not recorded"],
        ["Next of kin relationship", user.nextOfKinRelationship ?? "Not recorded"],
        ["Salary band", profile.payBand ? `${profile.payBand.code} · ${profile.payBand.name} · step ${profile.payStep ?? "—"}` : "Not on a band"],
        ["Blood group and genotype", [user.bloodGroup, user.genotype].filter(Boolean).join(" · ") || "Not recorded"],
        ["Emergency contact", [profile.emergencyContactName, profile.emergencyContactPhone].filter(Boolean).join(" · ") || "Not recorded"]
      ]
    };
  }

  /* ───────────────────────── activity ───────────────────────── */

  async activity(session: SessionPayload) {
    const schoolId = session.schoolId;
    const term = await prisma.term.findFirst({ where: { schoolId, isCurrent: true } });
    const directory = await this.directory(session);
    const teaching = await this.structure.teaching(session);
    const now = new Date();
    const termDay = term ? Math.max(1, daysSince(term.startDate, now)) : 0;

    /**
     * Counted by the one register rule, the same one the Attendance screens use. This said it counted
     * them that way and did not: it read attendance rows rather than the register, so a register still
     * saved as a draft counted as taken; it owed a register from the term's first day rather than from
     * the day the school actually started keeping them; it always counted today, whose register is not
     * late until the cutoff; and it owed one for arms that are closed or have nobody on the roll. Four
     * ways to differ from the figure beside it, which is what QA saw as 6 of 74 against 16 of 76.
     */
    const attendancePolicy = await loadAttendancePolicy(schoolId);
    const calendar = term ? await termCalendar(schoolId, term, today(now), attendancePolicy.markCutoff) : null;
    const [registerArms, ledger] = term && calendar
      ? await Promise.all([loadArms(schoolId), buildLedger(schoolId, term, attendancePolicy)])
      : [[], null];

    const sheets = await prisma.resultSheet.findMany({ where: { schoolId, ...(term ? { termId: term.id } : {}) }, select: { classId: true, teacherComment: true } });
    const remarksDone = new Map<string, { written: number; roll: number }>();
    const arms = await prisma.classRoom.findMany({ where: { schoolId, deletedAt: null, classTeacherId: { not: null } }, include: { _count: { select: { students: { where: { status: "ACTIVE" } } } } } });
    for (const arm of arms) {
      const own = sheets.filter((sheet) => sheet.classId === arm.id);
      const current = remarksDone.get(arm.classTeacherId!) ?? { written: 0, roll: 0 };
      current.written += own.filter((sheet) => sheet.teacherComment && sheet.teacherComment.trim()).length;
      current.roll += arm._count.students;
      remarksDone.set(arm.classTeacherId!, current);
    }

    const approvals = await prisma.approvalRequest.groupBy({ by: ["decidedById", "status"], where: { schoolId, decidedById: { not: null } }, _count: { _all: true } });
    const open = await prisma.approvalRequest.groupBy({ by: ["assigneeId"], where: { schoolId, status: "PENDING", assigneeId: { not: null } }, _count: { _all: true } });
    const messages = await prisma.announcement.groupBy({ by: ["createdById"], where: { schoolId, createdById: { not: null } }, _count: { _all: true } });

    const rows = directory.rows.map((row) => {
      const mine = teaching.subjectArms.filter((item) => item.teacher?.id === row.userId);
      const states = (name: string) => mine.filter((item) => item.scores.state === name).length;
      const decided = approvals.filter((item) => item.decidedById === row.userId).reduce((sum, item) => sum + item._count._all, 0);
      const pending = open.find((item) => item.assigneeId === row.userId)?._count._all ?? 0;
      const remarks = remarksDone.get(row.userId);
      const formArms = registerArms.filter((arm) => arm.masterId === row.userId);
      const register = ledger && calendar && formArms.length ? teacherRecord(formArms, ledger, calendar.days) : null;
      return {
        id: row.id,
        userId: row.userId,
        name: row.name,
        role: row.role,
        department: row.department,
        isYou: row.isYou,
        // Taken means on record: a draft is not, which is the rule the arm's own page and Compliance follow.
        registers: register ? { marked: register.owed - register.missing, of: register.owed } : null,
        sheets: mine.length ? { total: mine.length, submitted: mine.length - states("In progress") - states("Not started"), returned: states("Returned"), inProgress: states("In progress") } : null,
        remarks: remarks ? { written: remarks.written, of: remarks.roll } : null,
        approvals: decided || pending ? { decided, open: pending } : null,
        messages: messages.find((item) => item.createdById === row.userId)?._count._all ?? 0,
        lastLoginAt: row.lastLoginAt,
        account: row.account
      };
    });

    const withRegisters = rows.filter((row) => row.registers);
    const registersMarked = withRegisters.reduce((sum, row) => sum + (row.registers?.marked ?? 0), 0);
    const registersOf = withRegisters.reduce((sum, row) => sum + (row.registers?.of ?? 0), 0);
    return {
      term: term ? { name: term.name, day: termDay } : null,
      rows,
      totals: {
        staff: rows.length,
        registerPct: registersOf ? Math.round((registersMarked / registersOf) * 100) : null,
        sheetsOutstanding: rows.reduce((sum, row) => sum + (row.sheets ? row.sheets.inProgress + row.sheets.returned : 0), 0),
        teachersWithSheets: rows.filter((row) => row.sheets && row.sheets.inProgress + row.sheets.returned > 0).length,
        remarksOutstanding: rows.reduce((sum, row) => sum + (row.remarks ? Math.max(0, row.remarks.of - row.remarks.written) : 0), 0),
        formMastersNotStarted: rows.filter((row) => row.remarks && row.remarks.written === 0 && row.remarks.of > 0).length
      }
    };
  }

}
