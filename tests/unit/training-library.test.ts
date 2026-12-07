import { PLATFORM_COURSES, SCHOOL_PROGRAMME, type SeedCourse } from "../../prisma/data/platform-training";
import { SECTIONS, TOPICS } from "../../backend/src/modules/teacher-workspace/learning.service";

const FORMATS = ["Self-paced", "Blended", "Live cohort"];
const PERSONAS = ["form-master", "head-of-department", "subject-teacher", "early-years", "teaching-assistant", "cover"];
const every: SeedCourse[] = [...PLATFORM_COURSES, ...SCHOOL_PROGRAMME];

/**
 * The library is the mockup's own, carried over course by course. These are the things the service
 * believes about a course: that its section, format, personas and topics are ones it knows, that each
 * lesson's right answer is one of the answers offered, and that the lessons are numbered from one.
 */
describe("the training library", () => {
  it("carries the whole of the mockup's library", () => {
    expect(PLATFORM_COURSES).toHaveLength(10);
    expect(SCHOOL_PROGRAMME).toHaveLength(2);
    expect(every.flatMap((course) => course.lessons)).toHaveLength(48);
    expect(new Set(every.map((course) => course.key)).size).toBe(every.length);
  });

  it("only uses the sections, formats, personas and topics the service knows", () => {
    for (const course of every) {
      expect(SECTIONS, course.key).toContain(course.section);
      expect(FORMATS, course.key).toContain(course.format);
      for (const persona of course.personas) expect(PERSONAS, course.key).toContain(persona);
      for (const topic of course.topics) expect(TOPICS, course.key).toContain(topic);
    }
  });

  it("gives every course something to show and something to do", () => {
    for (const course of every) {
      expect(course.title.length, course.key).toBeGreaterThan(8);
      expect(course.certificateName.length, course.key).toBeGreaterThan(3);
      expect(course.outcomes.length, course.key).toBeGreaterThanOrEqual(3);
      expect(course.hours, course.key).toBeGreaterThan(0);
      expect(course.lessons.length, course.key).toBeGreaterThanOrEqual(4);
    }
  });

  it("numbers the lessons from one, and marks an answer that is actually offered", () => {
    for (const course of every) {
      expect(course.lessons.map((lesson) => lesson.position), course.key).toEqual(course.lessons.map((_, index) => index + 1));
      for (const lesson of course.lessons) {
        expect(lesson.options.length, `${course.key}/${lesson.position}`).toBeGreaterThanOrEqual(2);
        expect(lesson.correctIndex, `${course.key}/${lesson.position}`).toBeGreaterThanOrEqual(0);
        expect(lesson.correctIndex, `${course.key}/${lesson.position}`).toBeLessThan(lesson.options.length);
        expect(lesson.body.length, `${course.key}/${lesson.position}`).toBeGreaterThan(40);
        expect(lesson.explanation.length, `${course.key}/${lesson.position}`).toBeGreaterThan(10);
        expect(lesson.minutes, `${course.key}/${lesson.position}`).toBeGreaterThan(0);
      }
    }
  });

  it("prices in kobo, never a float, and leaves a school's own programme free", () => {
    for (const course of every) {
      if (course.priceKobo === null) continue;
      expect(Number.isInteger(course.priceKobo), course.key).toBe(true);
      expect(course.priceKobo % 100, course.key).toBe(0);
    }
    expect(SCHOOL_PROGRAMME.every((course) => course.priceKobo === null)).toBe(true);
  });
});
