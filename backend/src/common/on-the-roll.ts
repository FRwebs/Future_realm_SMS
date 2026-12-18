import type { Prisma } from "@prisma/client";

import { REAL_STUDENTS } from "../modules/super-admin/sample";

/**
 * One definition of a child on the roll, for every screen that counts one.
 *
 * A student row outlives the child's time at the school: withdrawing, graduating or suspending a child
 * leaves the row pointing at the class it was in. So `_count: { students: true }` over a class counts
 * children who left, and a school with any history reads a roll larger than the children in the room —
 * while a screen that filters by status reads the real one. Those two figures sat side by side, which is
 * what QA saw as "the number of students differs from screen to screen".
 *
 * Worse than the figures: the same count decides whether an arm has space. An arm of 30 that lost 10
 * children still counted 30 of 30, so enrolling into it was refused outright and a bulk move into it was
 * rejected for want of seats — on a school's real records, never on seed data, where nobody has left.
 *
 * Use this wherever a count stands for children who are at the school now. Where a screen means to show
 * children who have left, it says so and filters for them explicitly.
 */
export const ON_THE_ROLL: Prisma.StudentWhereInput = { status: "ACTIVE" };

/**
 * The platform's own notion: a child the school is actually served for. A new school arrives with a
 * sample class, which is demonstration and not a customer's pupils, so platform figures leave it out.
 * School-facing screens do not use this — the school put the sample children there and can see them.
 */
export const SERVED_STUDENTS: Prisma.StudentWhereInput = { ...ON_THE_ROLL, ...REAL_STUDENTS };
