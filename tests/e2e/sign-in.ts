import type { APIResponse, Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

/*
 * The back office asks for an email code at every sign-in, and allows three requests in fifteen minutes. These tests sign the same
 * platform account in many times over a run, so the window is cleared first (the database is the run's own), and the stand-in code a
 * school sees while no mail server is connected finishes the sign-in. A school account has no code to enter and is untouched.
 */
const STAND_IN_CODE = "1111";
let prisma: PrismaClient | null = null;

export async function apiSignIn(page: Page, email: string, password: string): Promise<APIResponse> {
  prisma ??= new PrismaClient();
  const user = await prisma.user.findUnique({ where: { email: email.toLowerCase() }, select: { id: true } });
  if (user) await prisma.emailVerificationCode.deleteMany({ where: { userId: user.id, purpose: "LOGIN_MFA" } });
  const data = { email, identifier: email, password };
  const first = await page.request.post("/api/v1/auth/login", { data });
  if (first.ok()) return first;
  const body = (await first.json().catch(() => null)) as { code?: string; channel?: string } | null;
  if (body?.code !== "MFA_REQUIRED" || body.channel !== "EMAIL") return first;
  return page.request.post("/api/v1/auth/login", { data: { ...data, mfaCode: STAND_IN_CODE } });
}
