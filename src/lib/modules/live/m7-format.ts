import type { AccountState } from "@/lib/modules/live/m7-types";
import type { PanelTone } from "@/lib/modules/panels";
import { formatDay } from "@/lib/date-format";

/** Small readings every Staff & Access screen shares: dates, plurals, how long since a sign-in. */

export const ACCOUNT_TONE: Record<AccountState, PanelTone> = {
  Active: "positive",
  Dormant: "attention",
  "Never activated": "negative",
  Suspended: "neutral",
};

export const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export function dayLabel(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : formatDay(date, { day: "numeric", month: "short" });
}

export function dayLong(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : formatDay(date, { day: "numeric", month: "long", year: "numeric" });
}

/** "Today", "3 days ago", or "Never" — read from the sign-in itself. */
export function lastSeen(row: { account: AccountState; accountDays: number; lastLoginAt: string | null }): string {
  if (!row.lastLoginAt) return "Never";
  if (row.accountDays === 0) return "Today";
  if (row.accountDays === 1) return "Yesterday";
  return `${row.accountDays} days ago`;
}

/** How long something has waited, said as it is: a change made seconds ago has waited "under a minute", never "1 hour". */
export function waited(item: { age: number; at: string }, now = Date.now()): string {
  if (item.age >= 1) return plural(item.age, "day");
  const minutes = Math.max(0, Math.floor((now - new Date(item.at).getTime()) / 60_000));
  if (minutes < 1) return "Under a minute";
  if (minutes < 60) return plural(minutes, "minute");
  return plural(Math.floor(minutes / 60), "hour");
}

/**
 * What a staff-record field reads for the school's owner, who was never employed and so has no staff
 * record: no staff number, no designation, no department, no start date. Said in those words on every
 * screen rather than left blank, and never filled in with something invented.
 */
export const NO_STAFF_RECORD = "No staff record";
