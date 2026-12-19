import { createHash } from "crypto";

import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException
} from "@nestjs/common";
import type { Request } from "express";

import {
  SESSION_COOKIE_NAME,
  verifySessionToken
} from "../../../src/lib/auth/session-core";
import { isPlatformRole } from "../../../src/lib/auth/role-architecture";
import { isOwnAccountRequest, scopedScreenFor } from "../../../src/lib/domain/data-scope";
import { prisma } from "../../../src/lib/db/prisma";
import { needsSecondStep } from "../common/two-step";
import { memberships } from "../modules/memberships/memberships.service";
import { schoolIdleMinutes } from "../common/idle-limit";
import { dataScopeFor, refusal } from "../common/data-scope";
import { limitRequestTo } from "../common/request-origin";
import { PORTAL_REFUSAL, portalMayCall } from "../common/portal-boundary";

type AuthenticatedRequest = Request & {
  user?: Awaited<ReturnType<typeof verifySessionToken>>;
  /** The hash of the token this request arrived with, so a page can say which device is this one. */
  sessionTokenHash?: string;
};

function getBearerToken(authorization?: string) {
  const [scheme, token] = authorization?.split(" ") ?? [];
  return scheme?.toLowerCase() === "bearer" && token ? token : null;
}

/**
 * A signed session is trusted as issued — until the person it names has changed. Every request is checked (cached for a
 * few seconds, so it costs one lookup in many) against the account itself: switched off, removed, given a different role,
 * signed out from the Sessions list, had its password changed — or its school suspended or removed by the Back Office. Any of
 * those ends the session on the next request, not at the next sign-in.
 */
const STATE_TTL_MS = 10_000;
/** Back Office accounts are signed out after this long without a request. 0 turns it off. School accounts follow their school's own policy. */
const IDLE_MINUTES = Number(process.env.PLATFORM_IDLE_MINUTES ?? 30);
const state = new Map<string, { at: number; ok: boolean; reason: string | null }>();

/** Forget what was remembered about a person's sessions, so a sign-out, suspension or offboarding takes hold on their very next request, not within the cache window. */
export function forgetAccountState(userId: string) {
  const prefix = `${userId}:`;
  for (const key of state.keys()) if (key.startsWith(prefix)) state.delete(key);
}

/**
 * Whether a token was minted before the account's password was changed.
 *
 * Both sides are compared in whole seconds. A token's `iat` is floored to the
 * second, so a token minted in the same second as the change looks almost a
 * second older than it — and comparing in milliseconds signs out the very
 * device that just changed its own password, which is the opposite of what
 * every account page in this product promises.
 */
export function predatesPasswordChange(issuedAt: number, passwordChangedAt: Date | null | undefined): boolean {
  if (!passwordChangedAt) return false;
  return issuedAt < Math.floor(passwordChangedAt.getTime() / 1000);
}

async function accountStillMatches(userId: string, role: string, tokenHash: string, schoolId: string, issuedAt: number): Promise<{ ok: boolean; reason: string | null }> {
  const key = `${userId}:${tokenHash}`;
  const hit = state.get(key);
  if (hit && Date.now() - hit.at < STATE_TTL_MS) return hit;
  const [user, platformSession, school] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { isActive: true, deletedAt: true, role: true, passwordChangedAt: true } }),
    prisma.platformSession.findFirst({ where: { tokenHash }, select: { revokedAt: true, lastActivityAt: true } }),
    schoolId ? prisma.school.findUnique({ where: { id: schoolId }, select: { status: true, deletedAt: true } }) : Promise.resolve(null)
  ]);
  // The limit this sign-in is held to: the Back Office's own, or the school's Session timeout policy.
  const idle = user && platformSession ? (isPlatformRole(user.role) ? IDLE_MINUTES : schoolId ? await schoolIdleMinutes(schoolId) : 0) : 0;
  const result = !user || user.deletedAt || !user.isActive
    ? { ok: false, reason: "This account has been switched off." }
    : !isPlatformRole(user.role) && school && (school.deletedAt || school.status === "SUSPENDED" || school.status === "DELETED")
      ? { ok: false, reason: "Your school account has been suspended. Please contact support." }
    // Changing a password signs the other devices out, which is what every
    // account page in this product promises. A token minted before the change
    // is one of those other devices; the one that made the change is given a
    // fresh cookie in the same response, so it keeps working.
    : predatesPasswordChange(issuedAt, user.passwordChangedAt)
      ? { ok: false, reason: "The password on this account was changed. Sign in again." }
    : String(user.role) !== role && !(await memberships.holds(userId, schoolId, role))
      ? { ok: false, reason: "Your access has changed. Sign in again." }
      : platformSession?.revokedAt
        ? { ok: false, reason: "This session was signed out." }
        : platformSession && idle > 0 && Date.now() - platformSession.lastActivityAt.getTime() > idle * 60_000
          ? { ok: false, reason: `Signed out after ${idle} minutes without activity. Sign in again.` }
          : { ok: true, reason: null };
  state.set(key, { at: Date.now(), ...result });
  return result;
}

/**
 * A person limited to a department or a campus reads the screens that are filtered for it, and nothing else changes in their
 * hands: their own account aside, anything else is refused here, before the page's own rules are asked.
 */
async function holdToScope(session: { userId: string; schoolId: string; role: unknown }, request: Request) {
  const path = request.originalUrl ?? request.url ?? "";
  if (isOwnAccountRequest(request.method, path)) return;
  const scope = await dataScopeFor(session as never);
  if (!scope) return;
  if (!scopedScreenFor(scope.kind, request.method, path) || !limitRequestTo(scope)) throw new ForbiddenException(refusal(scope));
}

/**
 * With REQUIRE_PLATFORM_AUTHENTICATOR on, a Back Office account without an authenticator app reaches nothing in the Back Office until it
 * adds one. Its own profile, where the app is set up, is not part of the Back Office API.
 */
async function holdToAuthenticator(session: { userId: string; role: unknown }, request: Request) {
  if (process.env.REQUIRE_PLATFORM_AUTHENTICATOR !== "on" || !isPlatformRole(session.role as never)) return;
  const path = request.originalUrl ?? request.url ?? "";
  if (!path.includes("/super-admin/") || path.includes("/internal-team/me/access")) return;
  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { mfaEnabled: true } });
  if (!user?.mfaEnabled) throw new ForbiddenException("Add an authenticator app on your profile before using the Back Office.");
}

/** The paths a person must still reach with no second step: signing out, and the profile where the app is set up. */
const SETTING_IT_UP = /\/(auth\/logout|profile\/me)(\/|$|\?)/;

/**
 * The same for a school's own leaders, who hold children's records and move money.
 *
 * Their second step is a code emailed at every sign-in, and it is skipped while no mail server is connected,
 * because a code that cannot be sent would shut a school out of its own records. With
 * REQUIRE_SCHOOL_AUTHENTICATOR on, a leader uses an authenticator app instead and so has a second step either
 * way — which closes the gap without waiting for a mail server (SA-006, BA-087, BA-011).
 *
 * Off by default, and deliberately: switching it on while leaders have no app set up stops them reaching their
 * school until they add one, so it is a decision with a date behind it, not a default. They keep their profile
 * and the way out while they set it up.
 */
async function holdSchoolLeaderToAuthenticator(session: { userId: string; role: unknown }, request: Request) {
  if (process.env.REQUIRE_SCHOOL_AUTHENTICATOR !== "on") return;
  const role = String(session.role);
  if (isPlatformRole(session.role as never) || !needsSecondStep(role)) return;
  const path = request.originalUrl ?? request.url ?? "";
  if (SETTING_IT_UP.test(path)) return;
  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { mfaEnabled: true } });
  if (!user?.mfaEnabled) {
    throw new ForbiddenException("Your role needs a second step at every sign-in. Add an authenticator app on My account to carry on.");
  }
}

@Injectable()
export class SessionGuard implements CanActivate {
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = request.cookies?.[SESSION_COOKIE_NAME] ?? getBearerToken(request.headers.authorization);

    if (!token) {
      throw new UnauthorizedException("Unauthorized");
    }

    const session = await verifySessionToken(token);
    if (!session) {
      throw new UnauthorizedException("Unauthorized");
    }

    const tokenHash = createHash("sha256").update(token).digest("hex");
    const standing = await accountStillMatches(session.userId, String(session.role), tokenHash, session.schoolId, session.iat);
    if (!standing.ok) throw new UnauthorizedException(standing.reason ?? "Unauthorized");

    request.user = session;
    request.sessionTokenHash = tokenHash;
    // A family's session reaches its own portal and account, whatever a controller forgot to ask for.
    if (portalMayCall(String(session.role), request.method, request.originalUrl ?? request.url ?? "") === false) {
      new Logger("PortalBoundary").warn(`${session.role} ${request.method} ${request.originalUrl ?? request.url} refused: not part of the portal`);
      throw new ForbiddenException(PORTAL_REFUSAL);
    }
    await holdToScope(session, request);
    await holdToAuthenticator(session, request);
    await holdSchoolLeaderToAuthenticator(session, request);
    // Fire-and-forget so request latency is unaffected; keeps "online now" widgets and
    // session-based suspicious-activity detection working off real activity data.
    prisma.platformSession
      .updateMany({
        where: { tokenHash, revokedAt: null },
        data: { lastActivityAt: new Date() }
      })
      .catch(() => undefined);
    return true;
  }
}
