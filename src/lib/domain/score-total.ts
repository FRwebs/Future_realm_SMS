/**
 * What a child's row on a score sheet adds up to — one rule, used by the server and by every screen that recomputes as you type, so a
 * preview, a sheet list, a card and a remark page can never rank the same child differently.
 *
 * What an absence does is the school's choice (`AbsenceRule`). Left alone, a child absent for one assessment is judged on what they sat:
 * the marks entered are scaled up to the full marks of the sheet (70 of 90 sat → 77.78 of 100). A blank is a mark not yet entered; it
 * stays out of the total, and the row is not complete — and so not ranked — until it is filled or the child is marked absent.
 */

export type ScoreCell = number | "ABS" | null;

/**
 * `prorate`: worked out over what was sat. `marks-only`: only the marks obtained count; a missed assessment adds nothing.
 * `withhold`: no subject total until a make-up is entered. `limit` caps prorating: miss more than that share of the marks and
 * the total is withheld instead, so one absence on a heavy paper cannot lift a grade.
 */
export type AbsenceRule = { rule: "prorate" | "marks-only" | "withhold"; limit: number };
export const DEFAULT_ABSENCE: AbsenceRule = { rule: "prorate", limit: 100 };

export function absenceWords(absence: AbsenceRule = DEFAULT_ABSENCE): string {
  if (absence.rule === "marks-only") return "Only the marks obtained count";
  if (absence.rule === "withhold") return "The total is withheld until a make-up";
  return absence.limit < 100 ? `Worked out over what was sat, up to ${absence.limit}% missed; more than that is withheld` : "Worked out over what was sat";
}

/** `total` is the figure shown. `exact` is the same total before rounding — what an average is worked out from, so rounding happens once. */
export type ScoreTotal = {
  total: number | null; exact: number | null; blank: number; absent: number; entered: number; complete: boolean;
  /** Why there is no total: withheld by the school's absence rule, or the child sat none of the subject's assessments. */
  held: "Withheld" | "Not assessed" | null;
};

/**
 * The one rounding rule for a mark or a total: two decimals, half up, applied once at the end. Trimming to 12 significant digits first
 * keeps a value that is exactly on a half (89.555) from falling to the wrong side because of how binary numbers are stored.
 */
export const round2 = (value: number) => Math.round(Number((value * 100).toPrecision(12))) / 100;

/** A mark is entered to at most two decimals, so what is typed is what is stored, graded and shown. */
export const MARK_DECIMALS = 2;
export const hasTooManyDecimals = (value: string | number) => {
  const text = String(value).trim();
  const point = text.indexOf(".");
  return point !== -1 && text.length - point - 1 > MARK_DECIMALS;
};

export function scoreTotal(columns: Array<{ key: string; max: number }>, cells: Record<string, ScoreCell | undefined>, absence: AbsenceRule = DEFAULT_ABSENCE): ScoreTotal {
  let total = 0;
  let blank = 0;
  let absent = 0;
  let entered = 0;
  let sat = 0;
  let missed = 0;
  for (const column of columns) {
    const value = cells[column.key];
    if (value === undefined || value === null) blank += 1;
    else if (value === "ABS") {
      absent += 1;
      missed += column.max;
    } else {
      total += value;
      entered += 1;
      sat += column.max;
    }
  }
  const full = columns.reduce((sum, column) => sum + column.max, 0);
  const none = absent > 0 && !entered && !blank;
  const tooMuch = absent > 0 && !none && absence.rule === "prorate" && full > 0 && (missed / full) * 100 > absence.limit + 1e-9;
  const held = absent > 0 && absence.rule === "withhold" ? "Withheld" : none ? "Not assessed" : tooMuch ? "Withheld" : null;
  const scaled = absence.rule === "prorate" && absent > 0 && entered > 0 && sat > 0 && full > sat ? total * (full / sat) : total;
  const stands = entered > 0 && !held;
  return { total: stands ? round2(scaled) : null, exact: stands ? scaled : null, blank, absent, entered, complete: blank === 0 && columns.length > 0, held };
}

/** A child is ranked, and counts towards the class statistics, when their row is complete and has a total. */
export const isRanked = (row: { total: number | null; complete: boolean }) => row.complete && row.total !== null;
