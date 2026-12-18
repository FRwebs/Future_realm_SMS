import { naira, SMS_NAIRA } from "./message-rates";

/**
 * How a member of staff may choose to tell a guardian of a decision: through their portal alone
 * (free), or the portal and an SMS (one credit).
 *
 * The price is in the words of the choice itself, because that is where it is decided — a figure the
 * teacher reads only on the review step is a figure they have already committed to.
 */
export const TELL_PORTAL_ONLY = "In their portal only — free";
export const TELL_PORTAL_AND_SMS = `In their portal and by SMS — 1 SMS credit, ${naira(SMS_NAIRA)}`;
export const TELL_CHOICES = [TELL_PORTAL_AND_SMS, TELL_PORTAL_ONLY];

/** What the review step says the decision will spend, before it is recorded. */
export const tellCost = (how: string) =>
  how === TELL_PORTAL_AND_SMS ? `1 SMS credit · ${naira(SMS_NAIRA)}` : "Nothing — the portal copy is free";
