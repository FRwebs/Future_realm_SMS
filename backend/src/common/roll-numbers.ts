import { ConfigStore } from "../modules/staff-access/staff-access.shared";

/**
 * A child's roll number, fixed for the term once given. The first time a class is read the numbers follow the order it is listed in;
 * a child who joins later takes the next number, so a number written on a paper register keeps meaning the same child.
 */
export async function rollNumbers(schoolId: string, termId: string, classId: string, listed: Array<{ id: string }>): Promise<Map<string, number>> {
  const store = new ConfigStore(schoolId, "roll-numbers");
  const code = `${termId}:${classId}`;
  const held: Record<string, number> = { ...((await store.get<{ numbers?: Record<string, number> }>(code))?.data.numbers ?? {}) };
  let next = Math.max(0, ...Object.values(held));
  let added = false;
  for (const child of listed) {
    if (held[child.id] !== undefined) continue;
    held[child.id] = ++next;
    added = true;
  }
  // Two people opening the same new class at once give the same numbers, so whichever is written second changes nothing.
  if (added) await store.put(code, code, { numbers: held }).catch(() => undefined);
  return new Map(listed.map((child) => [child.id, held[child.id]!]));
}
