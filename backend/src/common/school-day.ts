import { prisma } from "../../../src/lib/db/prisma";
import { policyDefinition } from "../../../src/lib/modules/school-policies";

/**
 * When the school's day opens and closes: School Configuration → Policies → School day. A timetable is checked against it before it is
 * saved, so lessons are never built on hours nobody is at school for.
 */
export const SCHOOL_DAY_CODE = "school_day";

export async function schoolDay(schoolId: string): Promise<{ starts: string; ends: string }> {
  const fallback = policyDefinition(SCHOOL_DAY_CODE)!.defaults as { starts: string; ends: string };
  const row = await prisma.configurationItem.findFirst({ where: { schoolId, resource: "school-policies", code: SCHOOL_DAY_CODE, deletedAt: null }, select: { data: true } });
  const values = (row?.data as { values?: { starts?: unknown; ends?: unknown } } | null)?.values ?? {};
  const time = (value: unknown, otherwise: string) => (typeof value === "string" && /^\d{2}:\d{2}$/.test(value) ? value : otherwise);
  return { starts: time(values.starts, fallback.starts), ends: time(values.ends, fallback.ends) };
}

/** The first thing wrong with a day of these periods against the school's day, in words — or null when it fits. */
export function schoolDayProblem(day: { starts: string; ends: string }, plan: { periodsPerDay: number; periodMinutes: number; firstStarts: string }, lastEnds: string): string | null {
  if (plan.firstStarts < day.starts) return `The first period starts at ${plan.firstStarts}, before the school day opens at ${day.starts}. Start at ${day.starts} or later, or change the school day in School Configuration › Policies.`;
  if (lastEnds > day.ends || lastEnds < plan.firstStarts) return `With ${plan.periodsPerDay} periods of ${plan.periodMinutes} minutes from ${plan.firstStarts}, the last one ends at ${lastEnds}. This school's day ends at ${day.ends}: use fewer or shorter periods, or change the school day in School Configuration › Policies.`;
  return null;
}
