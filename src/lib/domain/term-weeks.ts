/**
 * A term's weeks as a school counts them: Monday to Friday, the first one the week the term opens in (however late in it), and a week the
 * mid-term break covers in full not counted at all. Counting seven-day blocks from the opening day instead put week 1 on a Thursday and
 * called the break a teaching week.
 */
const DAY = 86_400_000;

export type TermWeek = { week: number; from: Date; to: Date };

const midnight = (date: Date) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());

export function termWeeks(start: Date, end: Date, breakStart: Date | null, breakEnd: Date | null): TermWeek[] {
  const opening = midnight(start);
  const last = midnight(end);
  const dow = new Date(opening).getUTCDay();
  // Saturday and Sunday belong to the week that has just ended: a term opening then begins on the Monday after.
  let monday = dow === 6 ? opening + 2 * DAY : dow === 0 ? opening + DAY : opening - (dow - 1) * DAY;
  const weeks: TermWeek[] = [];
  for (; monday <= last; monday += 7 * DAY) {
    const friday = monday + 4 * DAY;
    if (breakStart && breakEnd && midnight(breakStart) <= monday && midnight(breakEnd) >= friday) continue;
    weeks.push({ week: weeks.length + 1, from: new Date(Math.max(monday, opening)), to: new Date(Math.min(friday, last)) });
  }
  return weeks;
}

/** The week a date falls in: the latest week that has begun, so a weekend or a break stays with the week before it. */
export function weekOn(weeks: TermWeek[], date: Date): number | null {
  const day = midnight(date);
  const began = weeks.filter((entry) => midnight(entry.from) <= day);
  return began.length ? began[began.length - 1]!.week : null;
}
