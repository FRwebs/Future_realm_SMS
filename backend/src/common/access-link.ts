import { sendEmail, smtpIsConfigured } from "../../../src/lib/integrations/mailer";

/**
 * A link that sets a password is the account. Where the platform can send mail it goes to the person and nobody else sees it;
 * only where no mail service is connected is it handed back, because otherwise nobody could ever get in.
 */

/** How long a new person's link lasts: three days, and one for the people who run the school. */
export const linkHours = (role: string) => (["PROPRIETOR", "SCHOOL_OWNER", "PRINCIPAL", "HEAD_TEACHER"].includes(role) ? 24 : 72);

export const maskedEmail = (email: string) => email.replace(/^(.{1,2})[^@]*(@.*)$/, "$1•••$2");

const absolute = (path: string) => `${(process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "")}${path}`;

/**
 * May the link be shown to the person who issued it? Only where mail could never have carried it: no mail service is connected, or the
 * account has no address that mail reaches. Once mail is connected a send that fails is tried again, never handed over instead — so
 * connecting mail closes the hand-over by itself.
 */
export const canHandOver = (person: { email: string | null }) => !smtpIsConfigured() || !person.email || /\.local$|@example\./i.test(person.email);

/** True when it went by mail. */
export async function mailAccessLink(person: { email: string | null; firstName: string }, path: string, hours: number, why: "welcome" | "reset"): Promise<boolean> {
  if (!smtpIsConfigured() || !person.email || /\.local$|@example\./i.test(person.email)) return false;
  const opening = why === "welcome" ? "An account has been made for you. Choose your own password with the link below." : "Choose a new password with the link below. If you did not ask for this, ignore this message.";
  try {
    const sent = await sendEmail({ to: person.email, subject: why === "welcome" ? "Set up your account" : "Reset your password", text: `Hello ${person.firstName},\n\n${opening}\n\n${absolute(path)}\n\nIt works once and lasts ${hours >= 1 && hours < 1.5 ? "an hour" : `${Math.round(hours)} hours`}.` });
    return sent.delivered;
  } catch {
    return false;
  }
}
