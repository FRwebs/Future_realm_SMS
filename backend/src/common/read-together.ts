import type { Prisma } from "@prisma/client";

import { prisma } from "../../../src/lib/db/prisma";

/**
 * One thing sent to one person is read once. A school message sits in the inbox and also rings the bell, and a school's alert is listed
 * with the messages: opening it in either place puts it away in both.
 */

/** The alerts the school sends a family that are listed with their messages. */
export const familyAlerts = (userId: string): Prisma.NotificationLogWhereInput => ({
  userId, channel: "IN_APP", OR: [{ title: { contains: "Attendance alert" } }, { title: { contains: "absence explanation" } }],
});

/** Bell notices that have been opened: the inbox copy of each is opened too. */
export async function readInboxCopies(logIds: string[]) {
  if (logIds.length) await prisma.messageDelivery.updateMany({ where: { logId: { in: logIds }, readAt: null }, data: { readAt: new Date() } });
}

/** An inbox message that has been opened: its bell notice is put away. */
export async function readBellCopy(logId: string | null) {
  if (logId) await prisma.notificationLog.updateMany({ where: { id: logId, channel: "IN_APP", status: { not: "READ" } }, data: { status: "READ" } });
}
