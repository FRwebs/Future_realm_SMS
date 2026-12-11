/**
 * The one attendance rule: what percentage of a child's counted days they were in school.
 *
 * The school chooses in Policies how an excused day counts. Unless it says otherwise the day is taken out of the count altogether —
 * neither present nor missed — so a child whose only marked day is excused has no rate yet, rather than 0%. A late day counts as
 * present unless the school has chosen otherwise. With nothing to
 * divide the rate is null and a screen shows a dash, never a made-up 0%. The school's register, a child's record, the parent portal and
 * the student portal all read this, so they cannot disagree.
 */

export type AttendanceTally = { present: number; late: number; absent: number; excused: number };

/** How an excused day counts: left out of the total, as a day in school, or as a day missed. */
export type ExcusedRule = "out" | "present" | "absent";

/** The school's attendance rule. A bare boolean is the late rule alone, with excused days left out. */
export type AttendanceRule = boolean | { lateCounts: boolean; excused?: ExcusedRule };

const ruleOf = (rule: AttendanceRule) => (typeof rule === "boolean" ? { lateCounts: rule, excused: "out" as ExcusedRule } : { lateCounts: rule.lateCounts, excused: rule.excused ?? "out" });

/** Whether one mark is part of the total. */
export const countsMark = (status: string, excused: ExcusedRule = "out") => status !== "EXCUSED" || excused !== "out";

/** Whether one counted mark is a day in school, where a late arrival is. */
export const hereMark = (status: string, excused: ExcusedRule = "out") => status !== "ABSENT" && (status !== "EXCUSED" || excused === "present");

export const emptyAttendanceTally = (): AttendanceTally => ({ present: 0, late: 0, absent: 0, excused: 0 });

/** Counts a list of register marks (PRESENT, LATE, ABSENT, EXCUSED); anything else, a holiday for one, is not a day at school. */
export function tallyMarks(marks: Iterable<string>): AttendanceTally {
  const tally = emptyAttendanceTally();
  for (const mark of marks) {
    if (mark === "PRESENT") tally.present += 1;
    else if (mark === "LATE") tally.late += 1;
    else if (mark === "ABSENT") tally.absent += 1;
    else if (mark === "EXCUSED") tally.excused += 1;
  }
  return tally;
}

/** Counts register marks that arrive already grouped, as { status, count }. */
export function tallyCounts(rows: Iterable<{ status: string; count: number }>): AttendanceTally {
  const tally = emptyAttendanceTally();
  for (const { status, count } of rows) {
    if (status === "PRESENT") tally.present += count;
    else if (status === "LATE") tally.late += count;
    else if (status === "ABSENT") tally.absent += count;
    else if (status === "EXCUSED") tally.excused += count;
  }
  return tally;
}

/** The days that count towards the rate: every marked day, with excused days in or out as the school has chosen. */
export const countedDays = (tally: AttendanceTally, rule: AttendanceRule = true) => tally.present + tally.late + tally.absent + (ruleOf(rule).excused === "out" ? 0 : tally.excused);

/** Days that count as being in school. */
export function daysHere(tally: AttendanceTally, rule: AttendanceRule = true) {
  const { lateCounts, excused } = ruleOf(rule);
  return tally.present + (lateCounts ? tally.late : 0) + (excused === "present" ? tally.excused : 0);
}

export function attendanceRate(tally: AttendanceTally, rule: AttendanceRule = true): number | null {
  const denominator = countedDays(tally, rule);
  if (!denominator) return null;
  return Math.round((daysHere(tally, rule) / denominator) * 1000) / 10;
}
