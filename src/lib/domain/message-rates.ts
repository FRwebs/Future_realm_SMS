/**
 * What one message costs a school, in naira, by channel.
 *
 * One figure, in one place, because three screens quote it to different people: the office writing a
 * campaign, the back office reading its own margin, and a teacher deciding whether to spend a credit
 * telling one guardian. It lives here rather than in a service so the forms that quote it before a
 * person commits can read the same number the server charges afterwards.
 */
export const CHANNEL_NAIRA = { SMS: 3.8, WHATSAPP: 4.4, SMS_INTERNATIONAL: 11.2 } as const;

/** One SMS to one person: what the teacher's "tell the guardian" choice spends. */
export const SMS_NAIRA = CHANNEL_NAIRA.SMS;

/** In the words a form puts beside a choice, e.g. "₦3.80". */
export const naira = (value: number) => `₦${value.toLocaleString("en-NG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
