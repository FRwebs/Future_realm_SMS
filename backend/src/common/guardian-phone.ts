import { BadRequestException } from "@nestjs/common";
import { prisma } from "../../../src/lib/db/prisma";
import { samePerson } from "../../../src/lib/domain/same-person";

/**
 * A mobile number is a guardian's login, so one number is one guardian. Anywhere a school adds a guardian by name and number, a number
 * already on record is that guardian when the name agrees, and is refused when it does not — never a second account.
 */
const key = (phone: string | null | undefined) => String(phone ?? "").replace(/\D/g, "").slice(-10);

export async function guardianOnPhone(schoolId: string, phone: string, name: string, otherwise: string): Promise<{ id: string; name: string } | null> {
  const wanted = key(phone);
  if (wanted.length < 10) return null;
  const held = (
    await prisma.guardian.findMany({
      where: { schoolId, mergedIntoId: null },
      select: { id: true, firstName: true, lastName: true, phone: true, students: { select: { student: { select: { firstName: true } } } } },
    })
  ).filter((guardian) => key(guardian.phone) === wanted);
  if (!held.length) return null;
  const full = (guardian: { firstName: string; lastName: string }) => `${guardian.firstName} ${guardian.lastName}`;
  const match = held.find((guardian) => samePerson(full(guardian), name));
  if (match) return { id: match.id, name: full(match) };
  const children = held[0]!.students.map((link) => link.student.firstName);
  throw new BadRequestException(`${phone.trim()} is already on record for ${full(held[0]!)}${children.length ? ` (guardian of ${children.join(", ")})` : ""}. ${otherwise}`);
}
