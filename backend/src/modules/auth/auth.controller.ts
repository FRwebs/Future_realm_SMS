import { createHash } from "crypto";

import {
  Body,
  Controller,
  Get,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards
} from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import type { Request, Response } from "express";
import { z } from "zod";

import {
  createSessionToken,
  CSRF_COOKIE_NAME,
  getCookieOptions,
  SESSION_COOKIE_NAME,
  SESSION_MAX_AGE,
  TRUSTED_DEVICE_MAX_AGE
} from "../../../../src/lib/auth/session-core";
import { verifySessionToken } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { CurrentSession } from "../../auth/current-session.decorator";
import { supportAccess } from "../support-access/support-access.service";
import { SessionGuard } from "../../auth/session.guard";
import { AuthService, MfaRequiredError } from "./auth.service";
import { rememberDevicePreferences, rememberLocale, toLocale } from "../../common/locale";
import { canAccessPath } from "../../../../src/lib/auth/roles";
import { isPlatformRole } from "../../../../src/lib/auth/role-architecture";
import type { Role } from "../../../../src/lib/domain/types";
import { landingPathFor, type Preferences } from "../../../../src/lib/preferences";

function clientIp(request: Request) {
  const forwarded = request.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length > 0) return forwarded.split(",")[0].trim();
  return request.ip ?? request.socket.remoteAddress ?? undefined;
}

/** Where a network edge says the request came from (Cloudflare, Vercel, CloudFront). Nothing is guessed from the address. */
function clientLocation(request: Request) {
  const header = (name: string) => {
    const value = request.headers[name];
    return typeof value === "string" && value.trim() ? decodeURIComponent(value.trim()) : null;
  };
  // Passed on by our web service, which saw the person's own request (src/proxy.ts); this edge's own headers describe the web service.
  const passed = header("x-client-country");
  const country = passed ?? header("cf-ipcountry") ?? header("x-vercel-ip-country") ?? header("cloudfront-viewer-country");
  const city = passed ? header("x-client-city") : header("cf-ipcity") ?? header("x-vercel-ip-city") ?? header("cloudfront-viewer-city");
  const place = [city, country && country !== "XX" ? country : null].filter(Boolean).join(", ");
  return place || undefined;
}

const loginSchema = z.object({
  /** An email address or the permanent User ID. `email` is still accepted from older clients. */
  identifier: z.string().trim().min(3).optional(),
  email: z.string().trim().min(3).optional(),
  password: z.string().min(8),
  trustDevice: z.boolean().optional(),
  mfaCode: z.string().trim().min(1).optional()
});

const forgotPasswordSchema = z.object({
  email: z.string().email()
});

const resetPasswordSchema = z.object({
  token: z.string().min(24),
  password: z.string().min(8)
});

@ApiTags("auth")
@Controller("v1/auth")
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post("login")
  async login(
    @Body() body: Record<string, unknown>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response
  ) {
    const payload = loginSchema.parse(body);
    const ipAddress = clientIp(request);
    const device = request.headers["user-agent"];

    let user: Awaited<ReturnType<AuthService["authenticateUser"]>>;
    try {
      user = await this.authService.authenticateUser(payload.identifier ?? payload.email ?? "", payload.password, { ipAddress, device, location: clientLocation(request) }, payload.mfaCode);
    } catch (error) {
      if (error instanceof MfaRequiredError) {
        response.status(401);
        return error.channel === "EMAIL"
          ? { ok: false, error: `We sent a 6-digit code to ${error.sentTo}. Enter it to finish signing in.`, code: "MFA_REQUIRED", channel: "EMAIL", sentTo: error.sentTo }
          : { ok: false, error: "Enter your authenticator code to continue.", code: "MFA_REQUIRED", channel: "APP" };
      }
      throw error;
    }

    if (!user) {
      throw new UnauthorizedException("Invalid email, phone number, User ID or password");
    }

    const maxAgeSeconds = payload.trustDevice ? TRUSTED_DEVICE_MAX_AGE : SESSION_MAX_AGE;
    const token = await createSessionToken(user, { maxAgeSeconds });
    const session = await verifySessionToken(token);
    if (!session) {
      throw new UnauthorizedException("Unable to create session");
    }

    await prisma.platformSession.create({
      data: {
        userId: user.userId,
        schoolId: user.schoolId,
        tokenHash: createHash("sha256").update(token).digest("hex"),
        ipAddress,
        device,
        expiresAt: new Date(Date.now() + maxAgeSeconds * 1000)
      }
    });

    response.cookie(SESSION_COOKIE_NAME, token, getCookieOptions(true, maxAgeSeconds));
    response.cookie(CSRF_COOKIE_NAME, session.csrfToken, getCookieOptions(false, maxAgeSeconds));
    // Signing in on a new device brings the person's chosen language with them.
    const saved = await prisma.user.findUnique({ where: { id: user.userId }, select: { locale: true, preferences: true } });
    rememberLocale(response, toLocale(saved?.locale));
    const preferences = (saved?.preferences as Preferences | null) ?? null;
    rememberDevicePreferences(response, preferences);
    // Where this person asked to open — only if their role may see it; otherwise the usual place.
    const asked = landingPathFor(preferences);

    return {
      ok: true,
      data: {
        user: session,
        landingPath: asked && canAccessPath(session.role as Role, asked) ? asked : null
      }
    };
  }

  @Post("forgot-password")
  async forgotPassword(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const payload = forgotPasswordSchema.parse(body);
    const result = await this.authService.requestPasswordReset(payload.email, {
      ipAddress: clientIp(request),
      device: request.headers["user-agent"]
    });

    return {
      ok: true,
      data: {
        message: "If an active account exists for that email, a reset link will be sent.",
        resetUrl: process.env.NODE_ENV === "production" ? null : result.resetUrl
      }
    };
  }

  @Post("reset-password")
  async resetPassword(@Body() body: Record<string, unknown>, @Req() request: Request) {
    const payload = resetPasswordSchema.parse(body);
    await this.authService.resetPassword(payload.token, payload.password, {
      ipAddress: clientIp(request),
      device: request.headers["user-agent"]
    });

    return {
      ok: true,
      data: {
        message: "Your password has been changed. You can now sign in."
      }
    };
  }

  @Post("logout")
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const token = request.cookies?.[SESSION_COOKIE_NAME];
    if (token) {
      // Signing out of a support session ends it, and the school's record of it says when.
      const ending = await verifySessionToken(token).catch(() => null);
      if (ending?.impersonation) await supportAccess.endSession(ending.impersonation, ending.userId).catch(() => undefined);
      await prisma.platformSession.updateMany({
        where: { tokenHash: createHash("sha256").update(token).digest("hex"), revokedAt: null },
        data: { revokedAt: new Date() }
      });
    }
    response.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
    response.clearCookie(CSRF_COOKIE_NAME, { path: "/" });
    return { ok: true };
  }

  /**
   * Ends a support session and puts the agent back in the Back Office they started from, rather than signing them out of everything.
   * The support session is a token the agent holds in place of their own, so the way back is a fresh sign-in for the same person,
   * granted only if that person is still an active back-office account.
   */
  @Post("end-support-session")
  async endSupportSession(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const token = request.cookies?.[SESSION_COOKIE_NAME];
    const ending = token ? await verifySessionToken(token).catch(() => null) : null;
    if (!token || !ending?.impersonation) throw new UnauthorizedException("There is no support session to end.");
    await supportAccess.endSession(ending.impersonation, ending.userId).catch(() => undefined);
    await prisma.platformSession.updateMany({ where: { tokenHash: createHash("sha256").update(token).digest("hex"), revokedAt: null }, data: { revokedAt: new Date() } });
    const agent = await prisma.user.findFirst({ where: { id: ending.impersonation.impersonatorUserId, isActive: true, deletedAt: null } });
    response.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
    response.clearCookie(CSRF_COOKIE_NAME, { path: "/" });
    if (!agent || !isPlatformRole(agent.role)) return { ok: true, data: { returnTo: "/login" } };
    const next = await createSessionToken({ userId: agent.id, schoolId: agent.schoolId, role: agent.role as never, email: agent.email, name: `${agent.firstName} ${agent.lastName}` }, { maxAgeSeconds: SESSION_MAX_AGE });
    const fresh = await verifySessionToken(next);
    if (!fresh) return { ok: true, data: { returnTo: "/login" } };
    await prisma.platformSession.create({
      data: { userId: agent.id, schoolId: agent.schoolId, tokenHash: createHash("sha256").update(next).digest("hex"), ipAddress: clientIp(request), device: request.headers["user-agent"], expiresAt: new Date(Date.now() + SESSION_MAX_AGE * 1000) }
    });
    response.cookie(SESSION_COOKIE_NAME, next, getCookieOptions(true, SESSION_MAX_AGE));
    response.cookie(CSRF_COOKIE_NAME, fresh.csrfToken, getCookieOptions(false, SESSION_MAX_AGE));
    return { ok: true, data: { returnTo: "/super-admin/users?tab=support" } };
  }

  @Get("session")
  @UseGuards(SessionGuard)
  session(@CurrentSession() session: unknown) {
    return {
      ok: true,
      data: {
        user: session
      }
    };
  }
}
