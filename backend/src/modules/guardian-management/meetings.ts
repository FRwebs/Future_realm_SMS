import { BadRequestException } from "@nestjs/common";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { notifyStaff } from "../attendance-management/attendance.shared";
import { ConfigStore } from "../staff-access/staff-access.shared";
import { fullName } from "../student-records/records.shared";
import { notifyGuardian } from "./guardians.shared";

const ZONE = "Africa/Lagos";
export const meetingDay = (when: Date) => when.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "long", timeZone: ZONE });
export const meetingTime = (when: Date) => when.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: ZONE });

/**
 * Book the meeting a family asked for. It is a record both sides read: the family under their meetings and calendar, whoever attends and the
 * child's form master on theirs. Returns the words that say what was booked.
 */
export async function bookMeeting(
  session: SessionPayload,
  request: { guardianId: string; studentId: string | null },
  ask: { date?: string; time?: string; place?: string; attendee?: string },
) {
  const schoolId = session.schoolId;
  if (!ask.date) throw new BadRequestException("Give the date of the meeting.");
  const when = new Date(`${ask.date}T${/^\d{2}:\d{2}$/.test(ask.time ?? "") ? ask.time : "10:00"}:00+01:00`);
  if (Number.isNaN(when.getTime()) || when.getTime() < Date.now()) throw new BadRequestException("Give a meeting date and time still to come.");
  const attendee = await prisma.user.findFirst({
    where: { id: ask.attendee || session.userId, schoolId, deletedAt: null },
    select: { id: true, firstName: true, lastName: true, staffProfile: { select: { id: true } } },
  });
  if (!attendee) throw new BadRequestException("Choose a member of staff to attend.");
  const child = request.studentId
    ? await prisma.student.findFirst({ where: { id: request.studentId, schoolId }, select: { firstName: true, currentClass: { select: { classTeacherId: true } } } })
    : null;
  const place = ask.place?.trim();
  const staffId = attendee.staffProfile?.id ?? null;
  await prisma.parentMeeting.create({
    data: {
      schoolId, studentId: request.studentId, guardianId: request.guardianId, scheduledById: session.userId, staffId,
      title: child ? `Meeting about ${child.firstName}` : "Meeting with the school",
      scheduledAt: when, status: "SCHEDULED",
      // Somebody with no staff record cannot be linked as the attendee, so their name is kept with the place.
      notes: [place, staffId ? "" : `With ${fullName(attendee)}`].filter(Boolean).join(" · ") || null,
    },
  });
  const words = `Meeting on ${meetingDay(when)} at ${meetingTime(when)}${place ? `, ${place}` : ""}, with ${fullName(attendee)}`;
  const told = [...new Set([attendee.id, child?.currentClass?.classTeacherId ?? ""])].filter((id) => id && id !== session.userId);
  if (told.length) await notifyStaff(schoolId, session.userId, told, { title: child ? `Meeting booked about ${child.firstName}` : "Meeting booked with a family", body: words, channels: ["In-app"] });
  return words;
}

/** The day before — or at once, where it was booked closer than that — the family and whoever attends are reminded, once. */
export async function remindMeetings(now = new Date()) {
  const due = await prisma.parentMeeting.findMany({
    where: { deletedAt: null, status: { in: ["SCHEDULED", "CONFIRMED", "INVITED"] }, scheduledAt: { gt: now, lte: new Date(now.getTime() + 24 * 3_600_000) } },
    include: { staff: { select: { userId: true } }, student: { select: { firstName: true } } },
    take: 200,
  });
  let reminded = 0;
  for (const meeting of due) {
    const sent = new ConfigStore(meeting.schoolId, "meeting-reminders");
    if (await sent.get(meeting.id)) continue;
    await sent.put(meeting.id, "Reminded", { at: now.toISOString() });
    const body = `${meeting.title}: ${meetingDay(meeting.scheduledAt)} at ${meetingTime(meeting.scheduledAt)}${meeting.notes ? `, ${meeting.notes}` : ""}.`;
    if (meeting.guardianId) await notifyGuardian(meeting.schoolId, meeting.guardianId, "Reminder: your meeting with the school", body, ["In-app", "SMS"]);
    const staff = meeting.staff?.userId ?? meeting.scheduledById;
    if (staff) await notifyStaff(meeting.schoolId, staff, [staff], { title: "Reminder: a meeting with a family", body, channels: ["In-app"] });
    reminded += 1;
  }
  return reminded;
}
