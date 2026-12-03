import { prisma } from "../../../../src/lib/db/prisma";

/**
 * Which government returns a school owes depends on which sections it runs. A school with only primary classes does not
 * enter candidates for WAEC, and is not asked for their photographs.
 */

const SENIOR = /\bSSS?\s*[1-3]|senior/i;
const FINAL_SENIOR = /\bSSS?\s*3|senior secondary\s*3/i;

export type SchoolShape = { senior: boolean; basic: boolean; finalRoomIds: string[] };

export async function schoolShape(schoolId: string): Promise<SchoolShape> {
  const rooms = await prisma.classRoom.findMany({
    where: { schoolId, deletedAt: null },
    select: { id: true, name: true, _count: { select: { students: { where: { status: "ACTIVE" } } } }, classLevel: { select: { name: true, schoolSection: true } } },
  });
  // The sections with children in them; a school that has not enrolled anyone yet is judged by the classes it has set up.
  const occupied = rooms.filter((room) => room._count.students > 0);
  const counted = occupied.length ? occupied : rooms;
  const isSenior = (room: (typeof rooms)[number]) => room.classLevel?.schoolSection === "SENIOR_SECONDARY" || SENIOR.test(`${room.classLevel?.name ?? ""} ${room.name}`);
  return {
    senior: counted.some(isSenior),
    basic: !counted.length || counted.some((room) => !isSenior(room)),
    finalRoomIds: rooms.filter((room) => FINAL_SENIOR.test(`${room.classLevel?.name ?? ""} ${room.name}`)).map((room) => room.id),
  };
}

/** A return the school added itself always applies; only the standard ones that belong to a section are filtered. */
export function returnApplies(name: string, shape: SchoolShape): boolean {
  if (name === "Examination entry file") return shape.senior;
  if (name === "Termly enrolment return") return shape.basic;
  return true;
}
