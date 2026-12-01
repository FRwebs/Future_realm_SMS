import { smtpIsConfigured } from "@/lib/integrations/mailer";

/**
 * The code a school sees while no mail server is connected.
 *
 * A confirmation code is only useful if someone can read it. With no SMTP host set, nothing is ever delivered, so a random code is a
 * door nobody can open and sign-up stops at "Verify your email". Until mail is connected every code is this one, and the moment
 * SMTP_HOST is set the codes are random again — nothing else has to be switched off.
 */
export const STAND_IN_CODE = "1111";

export function newVerificationCode(length: number): string {
  if (!smtpIsConfigured()) return STAND_IN_CODE;
  return Array.from({ length }, () => Math.floor(Math.random() * 10)).join("");
}

/**
 * Is this the stand-in code? Sign-in and sign-up both say "6-digit code", so someone told the code is 1111 types six ones as often as
 * four. While no mail server is connected either is accepted; once one is, only the code that was mailed is.
 */
export function isStandInCode(input: string): boolean {
  if (smtpIsConfigured()) return false;
  const typed = input.trim();
  return typed === STAND_IN_CODE || typed === STAND_IN_CODE.repeat(3).slice(0, 6);
}
