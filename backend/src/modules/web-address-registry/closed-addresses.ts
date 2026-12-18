import type { Prisma, PrismaClient } from "@prisma/client";

/** How long a closed school's address is kept for it before it can be given to anyone else. */
export const ADDRESS_HOLD_MONTHS = 12;

type Client = PrismaClient | Prisma.TransactionClient;

/**
 * An account that closes keeps its address, held for twelve months and then released; an account that is reopened gets it back live.
 * Run when a school's status changes and whenever the registry is read, so an account closed before this existed is brought in line too.
 */
export async function syncClosedAddresses(client: Client, schoolId?: string) {
  const scope = schoolId ? { id: schoolId } : {};
  const closed = await client.school.findMany({ where: { ...scope, status: { in: ["ARCHIVED", "DELETED"] }, webAddressRecords: { some: { state: "LIVE" } } }, select: { id: true, statusChangedAt: true, updatedAt: true } });
  for (const school of closed) {
    const since = school.statusChangedAt ?? school.updatedAt;
    const until = new Date(since);
    until.setUTCMonth(until.getUTCMonth() + ADDRESS_HOLD_MONTHS);
    await client.webAddressRecord.updateMany({ where: { schoolId: school.id, state: "LIVE" }, data: { state: "HELD", retiredAt: since, releaseEligibleAt: until } });
  }
  const reopened = await client.school.findMany({ where: { ...scope, status: { notIn: ["ARCHIVED", "DELETED"] }, webAddressRecords: { some: { state: "HELD" } } }, select: { id: true } });
  if (reopened.length) await client.webAddressRecord.updateMany({ where: { schoolId: { in: reopened.map((school) => school.id) }, state: "HELD" }, data: { state: "LIVE", retiredAt: null, releaseEligibleAt: null } });
}
