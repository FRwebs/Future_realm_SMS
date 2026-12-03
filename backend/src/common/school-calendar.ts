import { prisma } from "../../../src/lib/db/prisma";

/**
 * The days the calendar closes the school: any event marked "Close the school on this day". Attached to a term so that every
 * question of the form "is this a school day?" gets the same answer — registers, compliance, rates, My Day and the family view.
 */

type TermDates = { startDate: Date; endDate: Date };

const iso = (day: Date) => day.toISOString().slice(0, 10);
const dayOf = (date: Date) => new Date(`${iso(date)}T00:00:00.000Z`);

export async function closedDays(schoolId: string, from: Date, to: Date): Promise<Record<string, string>> {
  const events = await prisma.calendarEvent.findMany({
    where: { schoolId, schoolClosed: true, campusId: null, startsAt: { lte: new Date(`${iso(to)}T23:59:59.999Z`) }, endsAt: { gte: dayOf(from) } },
    select: { title: true, startsAt: true, endsAt: true },
    orderBy: { startsAt: "asc" }
  });
  const closed: Record<string, string> = {};
  for (const event of events) {
    for (let day = dayOf(event.startsAt); day <= dayOf(event.endsAt); day = new Date(day.getTime() + 86_400_000)) closed[iso(day)] = event.title;
  }
  return closed;
}

export async function withClosures<T extends TermDates>(schoolId: string, term: T): Promise<T & { closed: Record<string, string> }>;
export async function withClosures<T extends TermDates>(schoolId: string, term: T | null): Promise<(T & { closed: Record<string, string> }) | null>;
export async function withClosures<T extends TermDates>(schoolId: string, term: T | null) {
  return term ? { ...term, closed: await closedDays(schoolId, term.startDate, term.endDate) } : null;
}
