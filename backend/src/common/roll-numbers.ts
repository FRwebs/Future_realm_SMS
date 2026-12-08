import { prisma } from "../../../src/lib/db/prisma";
import { ConfigStore } from "../modules/staff-access/staff-access.shared";

/**
 * A child's roll number, fixed for the term once given. The first time a class is read, the children who were admitted before the term
 * began are numbered in the order the class is listed, and those admitted during it follow in the order they came; anyone who joins
 * after that takes the next number, so a number written on a paper register keeps meaning the same child.
 */
export async function rollNumbers(schoolId: string, termId: string, classId: string, listed: Array<{ id: string }>): Promise<Map<string, number>> {
  const store = new ConfigStore(schoolId, "roll-numbers");
  const code = `${termId}:${classId}`;
  const held: Record<string, number> = { ...((await store.get<{ numbers?: Record<string, number> }>(code))?.data.numbers ?? {}) };
  const unnumbered = listed.filter((child) => held[child.id] === undefined);
  if (unnumbered.length) {
    const joined = await joinedDuringTerm(schoolId, termId, unnumbered.map((child) => child.id));
    let next = Math.max(0, ...Object.values(held));
    for (const child of [...unnumbered].sort((a, b) => (joined.get(a.id) ?? "").localeCompare(joined.get(b.id) ?? ""))) held[child.id] = ++next;
    // Two people opening the same new class at once give the same numbers, so whichever is written second changes nothing.
    await store.put(code, code, { numbers: held }).catch(() => undefined);
  }
  return new Map(listed.map((child) => [child.id, held[child.id]!]));
}

/** The day each child was admitted, for those admitted after the term began: the class may not have been opened since they came. */
async function joinedDuringTerm(schoolId: string, termId: string, ids: string[]): Promise<Map<string, string>> {
  if (ids.length < 2) return new Map();
  const term = await prisma.term.findFirst({ where: { id: termId }, select: { startDate: true } });
  if (!term) return new Map();
  const late = await prisma.student.findMany({ where: { schoolId, id: { in: ids }, admissionDate: { gt: term.startDate } }, select: { id: true, admissionDate: true } });
  return new Map(late.map((child) => [child.id, child.admissionDate.toISOString()]));
}
