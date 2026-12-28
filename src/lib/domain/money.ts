/**
 * Money, written the way it is stored.
 *
 * Half a dozen screens each had their own `naira()` and every one of them rounded to whole naira, so a fee of
 * ₦10,000.50 was stored as entered and shown as ₦10,001 everywhere — the school and the family read a figure
 * 50 kobo away from the one being billed, and paying the figure on screen was refused as "₦0 more than is
 * owed" (SA-283).
 *
 * Kobo show only where there are kobo. Writing every whole amount as "₦5,000.00" would be exact and unreadable;
 * writing ₦10,000.50 as "₦10,001" is readable and wrong. This does neither.
 */

/** Two decimal places is as fine as money goes here. Anything finer is a mistake at entry, not a figure to show. */
export const KOBO_PLACES = 2;

/** Rounded to the kobo — the precision money actually has. */
export const toKobo = (value: number): number => Math.round(value * 100) / 100;

const hasKobo = (value: number): boolean => Math.abs(toKobo(value) % 1) > 0;

/**
 * `₦5,000` for a whole amount, `₦10,000.50` for one with kobo. `null` and `undefined` become the dash the
 * tables use for "nothing recorded", which is not the same as zero.
 */
export function naira(value: number | null | undefined, blank = "—"): string {
  if (value === null || value === undefined || Number.isNaN(value)) return blank;
  const exact = toKobo(value);
  return `₦${exact.toLocaleString("en-NG", { minimumFractionDigits: hasKobo(exact) ? KOBO_PLACES : 0, maximumFractionDigits: KOBO_PLACES })}`;
}

/** The short form for a tile, from a million up. Below that the full amount is short enough and exact. */
export function nairaShort(value: number | null | undefined, blank = "—"): string {
  if (value === null || value === undefined || Number.isNaN(value)) return blank;
  if (Math.abs(value) >= 1_000_000) return `₦${(value / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}m`;
  return naira(value, blank);
}

/** Whether a typed amount is money: a number, and no finer than the kobo. Used where a figure is entered. */
export const isMoney = (value: number): boolean => Number.isFinite(value) && Math.abs(value * 100 - Math.round(value * 100)) < 1e-9;
