import { EMAIL_MFA_ROLES, emailMfaWorks } from "../../common/two-step";
import { STUDENT_ACCOUNT_REFUSAL, studentAccountBlock } from "../../common/student-account";
import { createHash, randomBytes } from "crypto";

import { BadRequestException, Injectable } from "@nestjs/common";

import { verifyTotp } from "../../../../src/lib/auth/mfa";
import { hashPassword, verifyPassword } from "../../../../src/lib/auth/password";
import { assertPasswordNotReused, rememberPassword } from "../../../../src/lib/auth/password-history";
import { whyPasswordIsRefused } from "../../../../src/lib/domain/password-rule";
import { looksLikeUserCode, normaliseUserCode } from "../../../../src/lib/auth/user-code";
import { normalPhone, validMobile } from "../../../../src/lib/messaging/merge";
import { sendEmail } from "../../../../src/lib/integrations/mailer";
import { isStandInCode, newVerificationCode } from "../../../../src/lib/auth/verification-code";
import { isPlatformRole } from "../../../../src/lib/auth/role-architecture";
import { prisma } from "../../../../src/lib/db/prisma";
import { teamAccess } from "../team-access/team-access.service";
import { SessionUser } from "../../../../src/lib/domain/types";
import { mailAccessLink } from "../../common/access-link";

export interface LoginContext {
  ipAddress?: string;
  device?: string;
  /** Country (and city) a network edge reported — absent when nothing in front of the API says where the request came from. */
  location?: string;
}

/** Thrown when a password checks out but the account has MFA enabled and no code was sent yet — lets the controller respond distinctly so the frontend can show a code-entry step instead of a generic error. */
export class MfaRequiredError extends Error {
  constructor(message: string, readonly channel: "EMAIL" | "APP" = "APP", readonly sentTo?: string) {
    super(message);
  }
}

const MFA_CODE_TTL_MINUTES = 10;
const MFA_MAX_ATTEMPTS = 3;
const MFA_MAX_CODES = 3;
const MFA_WINDOW_MINUTES = 15;
const LOCK_AFTER_FAILURES = 5;
const LOCK_WINDOW_MINUTES = 10;
const LOCK_FOR_MINUTES = 15;

const maskEmail = (email: string) => {
  const [name, domain] = email.split("@");
  return `${name.slice(0, 2)}${"•".repeat(Math.max(1, Math.min(6, name.length - 2)))}@${domain}`;
};

/**
 * The back office asks for a code at every sign-in and says there is no way past it, so an account
 * that runs the platform never takes the line above as permission to skip one. A school leader
 * still does: an unconfigured mail server must not shut a school out of its own workspace, but it
 * is exactly the reason to shut the platform's own staff out of everyone else's data. Where no
 * server is configured the mailer writes the code to its log rather than sending it, so a local
 * sign-in still has somewhere to read it.
 */
export const mfaIsSkippable = (role: string) => !emailMfaWorks() && !isPlatformRole(role);

const PASSWORD_RESET_TTL_MINUTES = 30;

function hashResetToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

const REFUSED_WORDS: Record<string, string> = {
  INVALID_PASSWORD: "wrong password", ACCOUNT_INACTIVE: "the account is switched off", LOCKED_OUT: "locked after repeated failures", CONSENT_PENDING: "no guardian consent yet", CONSENT_WITHDRAWN: "a guardian withdrew consent for the student account",
  SCHOOL_SUSPENDED: "the school is suspended", MAINTENANCE_MODE: "maintenance in progress",
  IP_BLOCKED: "not from a permitted network", MFA_INVALID: "wrong sign-in code",
};

@Injectable()
export class AuthService {
  async authenticateUser(
    email: string,
    password: string,
    context: LoginContext = {},
    mfaCode?: string
  ): Promise<Omit<SessionUser, "csrfToken"> | null> {
    // The sign-in box takes an email address or the permanent User ID issued at signup.
    const identifier = email.trim();
    const byCode = looksLikeUserCode(identifier);
    // A Nigerian mobile number, in any way it is written, is a sign-in too: staff and guardians are told it is their login, and many
    // parents have no email address at all.
    const byPhone = !byCode && !identifier.includes("@") && validMobile(identifier);
    const normalizedEmail = byCode ? normaliseUserCode(identifier) : byPhone ? `phone:${normalPhone(identifier)}` : identifier.toLowerCase();
    const user = byPhone
      ? await this.userByPhone(identifier, password)
      : await prisma.user.findUnique({
          where: byCode ? { userCode: normalizedEmail } : { email: normalizedEmail },
          include: { school: true }
        });

    const recordAttempt = async (success: boolean, reason?: string) => {
      // A refused sign-in on somebody's account is in their school's audit log too, not only in the platform's list of attempts.
      // It is a refusal, not a LOGIN: nothing that counts sign-ins counts it.
      if (!success && user && !user.deletedAt && user.schoolId) {
        await prisma.auditLog.create({
          data: {
            schoolId: user.schoolId, actorId: user.id, action: "REJECT", entityType: "SignIn", entityId: user.id, ipAddress: context.ipAddress,
            metadata: { name: `${user.firstName} ${user.lastName}`.trim(), summary: `Sign-in refused · ${REFUSED_WORDS[reason ?? ""] ?? "not allowed"}`, role: user.role, ...(context.device ? { device: context.device.slice(0, 160) } : {}) },
          },
        });
      }
      return prisma.loginAttempt.create({
        data: {
          userId: user?.id,
          schoolId: user?.schoolId,
          email: normalizedEmail,
          success,
          reason,
          ipAddress: context.ipAddress,
          device: context.device,
          location: context.location
        }
      });
    };

    // Brute-force lockout: five failures inside ten minutes lock the account for fifteen, counted from the fifth. Only guesses count: a try
    // made while the school was suspended, or the account switched off, is not one, so a school that is reopened is not still locked out.
    const since = new Date(Date.now() - (LOCK_WINDOW_MINUTES + LOCK_FOR_MINUTES) * 60 * 1000);
    const failures = await prisma.loginAttempt.findMany({
      // Counted by account, not by what was typed: switching from the email to the User ID does not reset the count.
      where: { OR: [{ email: normalizedEmail }, ...(user ? [{ userId: user.id }] : [])], success: false, createdAt: { gte: since }, reason: { notIn: ["LOCKED_OUT", "SCHOOL_SUSPENDED", "ACCOUNT_INACTIVE"] } },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true }
    });
    let lockedUntil: Date | null = null;
    for (let index = LOCK_AFTER_FAILURES - 1; index < failures.length; index += 1) {
      const span = failures[index].createdAt.getTime() - failures[index - (LOCK_AFTER_FAILURES - 1)].createdAt.getTime();
      if (span <= LOCK_WINDOW_MINUTES * 60 * 1000) lockedUntil = new Date(failures[index].createdAt.getTime() + LOCK_FOR_MINUTES * 60 * 1000);
    }
    if (lockedUntil && lockedUntil > new Date()) {
      await recordAttempt(false, "LOCKED_OUT");
      // Raise a security incident once per lockout (avoid duplicate open incidents).
      const existingOpen = await prisma.securityIncident.findFirst({
        where: { type: "BRUTE_FORCE_LOCKOUT", status: { not: "RESOLVED" }, description: { contains: normalizedEmail }, detectedAt: { gte: since } }
      });
      if (!existingOpen) {
        await prisma.securityIncident.create({
          data: {
            type: "BRUTE_FORCE_LOCKOUT",
            severity: "HIGH",
            status: "DETECTED",
            description: `Account locked after ${LOCK_AFTER_FAILURES} failed sign-ins for ${normalizedEmail} within ${LOCK_WINDOW_MINUTES} minutes; locked for ${LOCK_FOR_MINUTES}.`
          }
        });
      }
      const minutes = Math.max(1, Math.ceil((lockedUntil.getTime() - Date.now()) / 60_000));
      throw new Error(`Too many failed sign-ins. This account is locked for ${minutes} more ${minutes === 1 ? "minute" : "minutes"}.`);
    }

    // Somebody whose school is suspended is told so, once they have proved who they are, instead of being told their password is wrong.
    if (user && !user.deletedAt && !user.isActive && !isPlatformRole(user.role) && user.school.status === "SUSPENDED" && verifyPassword(password, user.passwordHash)) {
      await recordAttempt(false, "SCHOOL_SUSPENDED");
      throw new Error("Your school account has been suspended. Please contact support.");
    }

    if (!user || user.deletedAt || !user.isActive || !verifyPassword(password, user.passwordHash)) {
      await recordAttempt(false, !user ? "USER_NOT_FOUND" : !user.isActive || user.deletedAt ? "ACCOUNT_INACTIVE" : "INVALID_PASSWORD");
      return null;
    }

    const settings = await prisma.platformSetting.findFirst({ orderBy: { createdAt: "asc" } });
    if (settings?.maintenanceMode && !isPlatformRole(user.role)) {
      await recordAttempt(false, "MAINTENANCE_MODE");
      throw new Error("The platform is currently in maintenance mode. Please try again later.");
    }

    if (!isPlatformRole(user.role) && (user.school.deletedAt || user.school.status === "SUSPENDED" || user.school.status === "DELETED")) {
      await recordAttempt(false, "SCHOOL_SUSPENDED");
      throw new Error("Your school account has been suspended. Please contact support.");
    }

    // A student under 18 signs in only once a guardian has agreed to the account.
    if (String(user.role) === "STUDENT") {
      const student = await prisma.student.findFirst({ where: { userId: user.id }, select: { id: true, dateOfBirth: true } });
      const blocked = student ? await studentAccountBlock(student) : null;
      if (student && blocked !== null) {
        await recordAttempt(false, /withdrawn/i.test(blocked) ? "CONSENT_WITHDRAWN" : "CONSENT_PENDING");
        throw new Error(STUDENT_ACCOUNT_REFUSAL);
      }
    }

    if (isPlatformRole(user.role)) {
      const ipCheck = await this.checkIpAccess(context.ipAddress);
      if (!ipCheck.allowed) {
        await recordAttempt(false, "IP_BLOCKED");
        const tenMinutesAgoForIncident = new Date(Date.now() - 10 * 60 * 1000);
        const existingOpenIncident = await prisma.securityIncident.findFirst({
          where: { type: "IP_BLOCKED_LOGIN", status: { not: "RESOLVED" }, description: { contains: normalizedEmail }, detectedAt: { gte: tenMinutesAgoForIncident } }
        });
        if (!existingOpenIncident) {
          await prisma.securityIncident.create({
            data: {
              type: "IP_BLOCKED_LOGIN",
              severity: "MEDIUM",
              status: "DETECTED",
              description: `Sign-in blocked for ${normalizedEmail} from ${context.ipAddress ?? "an unrecorded address"}: ${ipCheck.reason}.`
            }
          });
        }
        throw new Error("Sign-in from this network isn't permitted for this account. Contact a platform admin if this is a mistake.");
      }
    }

    let mfaChannel: "app" | "email" | "skipped" | "none" = "none";
    if (user.mfaEnabled) {
      if (!mfaCode) {
        throw new MfaRequiredError("MFA code required.", "APP");
      }
      const usedBackupCodeIndex = user.mfaBackupCodeHashes.findIndex((hash) => verifyPassword(mfaCode, hash));
      const validTotp = user.mfaSecret ? verifyTotp(mfaCode, user.mfaSecret) : false;
      if (!validTotp && usedBackupCodeIndex === -1) {
        await recordAttempt(false, "MFA_INVALID");
        throw new Error("Invalid authentication code.");
      }
      if (usedBackupCodeIndex !== -1) {
        const remainingCodes = user.mfaBackupCodeHashes.filter((_, index) => index !== usedBackupCodeIndex);
        await prisma.user.update({ where: { id: user.id }, data: { mfaBackupCodeHashes: remainingCodes } });
      }
      mfaChannel = "app";
    } else if (EMAIL_MFA_ROLES.has(String(user.role))) {
      if (mfaIsSkippable(String(user.role))) {
        mfaChannel = "skipped";
      } else if (!mfaCode) {
        await this.sendSignInCode(user.id, user.email);
        throw new MfaRequiredError("A code has been sent to your email.", "EMAIL", maskEmail(user.email));
      } else {
        await this.checkSignInCode(user.id, mfaCode, recordAttempt);
        mfaChannel = "email";
      }
    }

    // A device this person has never signed in from. The very first sign-in has nothing to compare with, so it is not flagged.
    const earlier = await prisma.loginAttempt.findMany({ where: { userId: user.id, success: true }, select: { device: true }, take: 200 });
    const newDevice = earlier.length > 0 && Boolean(context.device) && !earlier.some((row) => row.device === context.device);
    await prisma.loginAttempt.create({ data: { userId: user.id, schoolId: user.schoolId, email: normalizedEmail, success: true, ipAddress: context.ipAddress, device: context.device, location: context.location, newDevice } });
    /*
     * A school leader got in from a device nobody has seen before, and the second step their role requires did
     * not happen — because no mail server is connected, so the code has nowhere to go (BA-002). That is the
     * right call rather than shutting a school out of its own records, but it is not a thing to leave unseen:
     * it is recorded as a security incident so the platform can count it and knows what connecting the mail
     * server, or setting AUTH_EMAIL_MFA=on, buys (BA-087). One a day per school, not one per sign-in.
     */
    if (newDevice && mfaChannel === "skipped") {
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const already = await prisma.securityIncident.findFirst({
        where: { type: "SECOND_STEP_SKIPPED", status: { not: "RESOLVED" }, description: { contains: normalizedEmail }, detectedAt: { gte: since } }
      });
      if (!already) {
        await prisma.securityIncident.create({
          data: {
            type: "SECOND_STEP_SKIPPED",
            severity: "MEDIUM",
            status: "DETECTED",
            description: `${normalizedEmail} (${user.role}) signed in from a device not seen before without the second step their role requires: no mail server is connected, so no code could be sent. Connect one, or set AUTH_EMAIL_MFA=on to require it anyway.`,
            ...(user.schoolId ? { affectedSchoolIds: [user.schoolId] } : {})
          }
        });
      }
    }
    if (newDevice && EMAIL_MFA_ROLES.has(String(user.role))) {
      await sendEmail({
        to: user.email,
        subject: "New sign-in to your Future Realm account",
        text: `Your account was just signed in to from a device we have not seen before${context.location ? ` (${context.location})` : ""}.\n\nDevice: ${context.device ?? "unknown"}\nAddress: ${context.ipAddress ?? "unknown"}\n\nIf this was you, there is nothing to do. If it was not, change your password now and tell your administrator.`
      }).catch(() => undefined);
    }
    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() }
    });
    if (isPlatformRole(user.role)) await teamAccess.onSignIn({ id: user.id, role: String(user.role), email: user.email }, { ipAddress: context.ipAddress, device: context.device, newDevice }).catch(() => undefined);
    await prisma.auditLog.create({
      data: {
        schoolId: user.schoolId,
        actorId: user.id,
        action: "LOGIN",
        entityType: "User",
        entityId: user.id,
        // Where it came from, so a sign-in nobody remembers can be traced to a device.
        ipAddress: context.ipAddress,
        metadata: { email: user.email, role: user.role, ...(context.device ? { device: context.device.slice(0, 160) } : {}), signedInWith: byCode ? "USER_ID" : "EMAIL", mfa: mfaChannel, ...(newDevice ? { newDevice: true } : {}) }
      }
    });

    return {
      userId: user.id,
      schoolId: user.schoolId,
      role: user.role,
      email: user.email,
      name: `${user.firstName} ${user.lastName}`
    };
  }

  /**
   * The account a phone number belongs to: a staff member's own number, or a guardian's. A number can be on more than one account (a
   * teacher who is also a parent, a family at two schools), so the password says which one is meant. If it fits none, the first match
   * answers — the sign-in fails the same way a wrong password does, and says nothing about whether the number is known.
   */
  private async userByPhone(identifier: string, password: string) {
    const wanted = normalPhone(identifier);
    const tail = wanted.slice(-10);
    const [staff, guardians] = await Promise.all([
      prisma.user.findMany({ where: { phone: { contains: tail } }, include: { school: true }, take: 20 }),
      prisma.guardian.findMany({ where: { phone: { contains: tail }, userId: { not: null } }, select: { userId: true }, take: 20 })
    ]);
    const viaGuardian = guardians.length
      ? await prisma.user.findMany({ where: { id: { in: guardians.map((row) => row.userId as string) } }, include: { school: true } })
      : [];
    const seen = new Set<string>();
    const candidates = [...staff.filter((row) => normalPhone(row.phone) === wanted), ...viaGuardian].filter((row) => (seen.has(row.id) ? false : Boolean(seen.add(row.id))));
    const fits = candidates.filter((row) => !row.deletedAt && row.isActive && verifyPassword(password, row.passwordHash));
    if (fits.length === 1) return fits[0];
    if (fits.length > 1) return null;
    return candidates[0] ?? null;
  }

  /** One code at a time, valid ten minutes, three tries, and never more than three codes in fifteen minutes. */
  private async sendSignInCode(userId: string, email: string) {
    const windowStart = new Date(Date.now() - MFA_WINDOW_MINUTES * 60 * 1000);
    const recent = await prisma.emailVerificationCode.count({ where: { userId, purpose: "LOGIN_MFA", createdAt: { gt: windowStart } } });
    if (recent >= MFA_MAX_CODES) throw new Error("Too many codes requested. Wait a few minutes and sign in again.");
    const code = newVerificationCode(6);
    await prisma.emailVerificationCode.updateMany({ where: { userId, purpose: "LOGIN_MFA", consumedAt: null }, data: { consumedAt: new Date() } });
    await prisma.emailVerificationCode.create({ data: { userId, email, purpose: "LOGIN_MFA", codeHash: hashPassword(code), expiresAt: new Date(Date.now() + MFA_CODE_TTL_MINUTES * 60 * 1000) } });
    await sendEmail({ to: email, subject: "Your sign-in code", text: `Your sign-in code is ${code}. It is valid for ${MFA_CODE_TTL_MINUTES} minutes and allows ${MFA_MAX_ATTEMPTS} attempts. If you did not just try to sign in, change your password.` });
  }

  private async checkSignInCode(userId: string, code: string, recordAttempt: (success: boolean, reason?: string) => Promise<unknown>) {
    const record = await prisma.emailVerificationCode.findFirst({ where: { userId, purpose: "LOGIN_MFA", consumedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: "desc" } });
    if (!record) throw new Error("That code has expired. Sign in again to get a new one.");
    if (record.attempts >= MFA_MAX_ATTEMPTS) throw new Error("Too many wrong codes. Sign in again to get a new one.");
    if (!verifyPassword(code.trim(), record.codeHash) && !isStandInCode(code)) {
      await prisma.emailVerificationCode.update({ where: { id: record.id }, data: { attempts: { increment: 1 } } });
      await recordAttempt(false, "MFA_INVALID");
      throw new Error("That code is not right.");
    }
    await prisma.emailVerificationCode.update({ where: { id: record.id }, data: { consumedAt: new Date() } });
  }

  /**
   * IpAccessRule enforcement for platform/internal accounts only — school accounts are
   * unaffected. A DENY rule always blocks its exact address. Any ALLOW rule existing at all
   * switches this into allow-list mode: only addresses with a matching ALLOW rule may sign
   * in, and an address that can't be determined is blocked (fail closed).
   */
  private async checkIpAccess(ipAddress?: string): Promise<{ allowed: boolean; reason?: string }> {
    const rules = await prisma.ipAccessRule.findMany();
    if (rules.length === 0) return { allowed: true };

    const denyRules = rules.filter((rule) => rule.type === "DENY");
    const allowRules = rules.filter((rule) => rule.type === "ALLOW");

    if (ipAddress && denyRules.some((rule) => rule.ipAddress === ipAddress)) {
      return { allowed: false, reason: "this address is on the deny list" };
    }

    if (allowRules.length > 0) {
      if (!ipAddress || !allowRules.some((rule) => rule.ipAddress === ipAddress)) {
        return { allowed: false, reason: "this address is not on the allow list" };
      }
    }

    return { allowed: true };
  }

  async requestPasswordReset(email: string, context: LoginContext = {}) {
    const normalizedEmail = email.toLowerCase();
    const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });

    if (!user || user.deletedAt || !user.isActive) {
      return { resetUrl: null };
    }

    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MINUTES * 60 * 1000);

    await prisma.passwordResetToken.updateMany({
      where: {
        userId: user.id,
        consumedAt: null,
        expiresAt: { gt: new Date() }
      },
      data: { consumedAt: new Date() }
    });

    await prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        schoolId: user.schoolId,
        tokenHash: hashResetToken(token),
        ipAddress: context.ipAddress,
        device: context.device,
        expiresAt
      }
    });

    await prisma.auditLog.create({
      data: {
        schoolId: user.schoolId,
        action: "RESET_PASSWORD",
        entityType: "User",
        entityId: user.id,
        ipAddress: context.ipAddress,
        metadata: { email: user.email, stage: "REQUESTED", expiresAt: expiresAt.toISOString() }
      }
    });

    // Self-service: the link goes to the address on the account.
    await mailAccessLink(user, `/reset-password?token=${token}`, PASSWORD_RESET_TTL_MINUTES / 60, "reset");
    return { resetUrl: `/reset-password?token=${token}` };
  }

  async resetPassword(token: string, password: string, context: LoginContext = {}) {
    const tokenHash = hashResetToken(token);
    const record = await prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      include: { user: true }
    });

    if (!record || record.consumedAt || record.expiresAt <= new Date() || record.user.deletedAt || !record.user.isActive) {
      throw new BadRequestException("This reset link is invalid or has expired.");
    }

    // The account is known here, so the rule can also refuse a password built from this person's own name or
    // email — the checks the reset screen cannot make for itself (BA-087).
    const refused = whyPasswordIsRefused(password, { email: record.user.email, firstName: record.user.firstName, lastName: record.user.lastName });
    if (refused) throw new BadRequestException(refused);
    try {
      await assertPasswordNotReused(record.userId, password, record.user.passwordHash);
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : "Choose a different password.");
    }
    const nextHash = hashPassword(password);
    await rememberPassword(record.userId, record.user.passwordHash);
    await prisma.$transaction([
      prisma.user.update({
        where: { id: record.userId },
        data: {
          passwordHash: nextHash,
          passwordChangedAt: new Date(),
          passwordResetRequired: false
        }
      }),
      prisma.passwordResetToken.update({
        where: { id: record.id },
        data: { consumedAt: new Date() }
      }),
      prisma.platformSession.updateMany({
        where: { userId: record.userId, revokedAt: null },
        data: { revokedAt: new Date() }
      }),
      prisma.auditLog.create({
        data: {
          schoolId: record.schoolId,
          actorId: record.userId,
          action: "RESET_PASSWORD",
          entityType: "User",
          entityId: record.userId,
          ipAddress: context.ipAddress,
          metadata: { email: record.user.email, stage: "COMPLETED" }
        }
      })
    ]);

    return true;
  }
}
