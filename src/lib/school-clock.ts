/**
 * The clock the school runs on.
 *
 * A time is stored as an instant. The web server and the API run on UTC; people in a school do not. A time written without saying which
 * zone it is in is written in the server's, which put every time in the app an hour behind Lagos. Every time a person reads — the audit
 * log, an approval deadline, a message — is written through here, in the school's zone, so one place decides what "10:34" means.
 *
 * The zone is configuration (`APP_TIME_ZONE`, or `NEXT_PUBLIC_SCHOOL_TIME_ZONE` for the browser), and is Africa/Lagos until a deployment
 * says otherwise.
 */
export const SCHOOL_ZONE: string = process.env.NEXT_PUBLIC_SCHOOL_TIME_ZONE?.trim() || process.env.APP_TIME_ZONE?.trim() || "Africa/Lagos";

const valid = (input: Date | string | number) => {
  const date = input instanceof Date ? input : new Date(input);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** "09:34" — the time of day, in the school's zone. */
export function timeAt(input: Date | string | number, zone: string = SCHOOL_ZONE): string {
  const date = valid(input);
  return date ? new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date) : "—";
}

/** "2026-11-20" — the calendar day the instant falls on in the school's zone. */
export function dayAt(input: Date | string | number, zone: string = SCHOOL_ZONE): string {
  const date = valid(input);
  return date ? new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date) : "";
}

/** Whole calendar days from one instant's day to another's, in the school's zone: 5 when something ends on the 19th and it is the 14th, whatever the hour. Negative once the day has passed. */
export function daysUntil(end: Date | string | number, from: Date | string | number = new Date(), zone: string = SCHOOL_ZONE): number | null {
  const a = dayAt(from, zone);
  const b = dayAt(end, zone);
  if (!a || !b) return null;
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** "20 Nov, 09:57" (or "20 November 2026, 09:57" when `long`) — a day and its time, in the school's zone. */
export function stampAt(input: Date | string | number, options: { long?: boolean; zone?: string } = {}): string {
  const date = valid(input);
  if (!date) return "—";
  const zone = options.zone ?? SCHOOL_ZONE;
  const day = new Intl.DateTimeFormat("en-GB", options.long ? { timeZone: zone, day: "numeric", month: "long", year: "numeric" } : { timeZone: zone, day: "numeric", month: "short" }).format(date);
  return `${day}, ${timeAt(date, zone)}`;
}
