import { prisma } from "../../../src/lib/db/prisma";
import { idleMinutesFrom } from "../../../src/lib/domain/idle";

const TTL_MS = 30_000;
const held = new Map<string, { at: number; minutes: number }>();

/** How long a sign-in at this school may sit idle: the school's own Session timeout policy. */
export async function schoolIdleMinutes(schoolId: string): Promise<number> {
  const hit = held.get(schoolId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.minutes;
  const row = await prisma.configurationItem.findFirst({ where: { schoolId, resource: "school-policies", code: "session_timeout", deletedAt: null }, select: { data: true } });
  const minutes = idleMinutesFrom((row?.data as { values?: { mode?: string } } | null)?.values?.mode);
  held.set(schoolId, { at: Date.now(), minutes });
  return minutes;
}
