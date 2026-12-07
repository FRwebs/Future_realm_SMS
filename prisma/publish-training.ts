import { PrismaClient } from "@prisma/client";

import { PLATFORM_COURSES, PLATFORM_PROVIDER, SCHOOL_PROGRAMME, type SeedCourse } from "./data/platform-training";

/**
 * Puts the training library where the product can serve it.
 *
 * The Training module was built to the mockup and then showed its empty state on every school, because
 * no course had ever been published anywhere: `TrainingCourse` was empty in every database. This writes
 * the library, and nothing else — it creates no school, touches no person, and deletes nothing, so it is
 * safe to run against a live database. Each course keeps a stable id, so running it again edits the
 * course that is already there instead of publishing a second copy of it.
 */

const idOf = (course: SeedCourse, schoolId?: string) => (schoolId ? `tr-sch-${schoolId}-${course.key}` : `tr-pl-${course.key}`);

type Written = { published: number; updated: number };

async function write(
  prisma: PrismaClient,
  courses: SeedCourse[],
  shape: { schoolId: string | null; origin: string; provider: string; required?: { personas: string[]; by: Date; note: string } },
): Promise<Written> {
  const out: Written = { published: 0, updated: 0 };
  for (const course of courses) {
    const id = idOf(course, shape.schoolId ?? undefined);
    const required = shape.required && course.key === "safe" ? shape.required : null;
    const data = {
      schoolId: shape.schoolId,
      origin: shape.origin,
      title: course.title,
      section: course.section,
      provider: shape.provider,
      hours: course.hours,
      format: course.format,
      certificateName: course.certificateName,
      validMonths: course.validMonths,
      pathway: course.pathway,
      priceKobo: course.priceKobo,
      outcomes: course.outcomes,
      task: course.task,
      personas: course.personas,
      subjects: course.subjects,
      topics: course.topics,
      requiredFor: required ? required.personas : [],
      requiredBy: required ? required.by : null,
      requiredNote: required ? required.note : null,
      publishedAt: new Date(),
      archivedAt: null,
    };
    const had = await prisma.trainingCourse.findUnique({ where: { id }, select: { id: true } });
    await prisma.trainingCourse.upsert({ where: { id }, create: { id, ...data }, update: data });
    // The lessons are the course; a changed library replaces them rather than leaving an old question behind.
    await prisma.trainingLesson.deleteMany({ where: { courseId: id } });
    await prisma.trainingLesson.createMany({ data: course.lessons.map((lesson) => ({ ...lesson, courseId: id })) });
    if (had) out.updated += 1;
    else out.published += 1;
  }
  return out;
}

/** The courses the platform gives every school. They belong to no school, which is how the teacher's own query finds them. */
export async function publishPlatformCourses(prisma: PrismaClient): Promise<Written> {
  return write(prisma, PLATFORM_COURSES, { schoolId: null, origin: "PLATFORM", provider: PLATFORM_PROVIDER });
}

/**
 * A school's own programme — only for a school that has asked for it, because requiring staff training is
 * the school's decision and no platform's. Safeguarding is set as required, as the mockup's school sets it.
 */
export async function publishSchoolProgramme(prisma: PrismaClient, schoolId: string, provider: string, requiredBy: Date, requiredNote: string): Promise<Written> {
  return write(prisma, SCHOOL_PROGRAMME, {
    schoolId,
    origin: "SCHOOL",
    provider,
    required: { personas: ["form-master", "head-of-department", "subject-teacher", "early-years", "teaching-assistant", "cover"], by: requiredBy, note: requiredNote },
  });
}

/** Run on its own (`tsx prisma/publish-training.ts`) to publish the platform library to whatever database DATABASE_URL names. */
async function main() {
  const prisma = new PrismaClient();
  try {
    const result = await publishPlatformCourses(prisma);
    const lessons = PLATFORM_COURSES.reduce((sum, course) => sum + course.lessons.length, 0);
    console.log(`Training library: ${result.published} published, ${result.updated} updated · ${lessons} lessons · provider ${PLATFORM_PROVIDER}`);
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1]?.endsWith("publish-training.ts")) void main();
