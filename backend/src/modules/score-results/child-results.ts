import { ABSENT } from "./scores.shared";
import { loadArm, studentResults, type SheetState, type Term } from "./arm";

/**
 * One child's results for one term, read from the same engine as the score sheet, the broadsheet and the report card.
 *
 * Every figure a school, a parent or a student is shown as a result — a subject's total and grade, the class average, the child's term
 * average and position — is worked out in one place, from the sheets the school has approved. A child who was absent for an assessment is
 * judged on the ones they sat, never given a zero; a sheet nobody has approved shows what state it is in and no figure at all, so a screen
 * can say a result is on the way without printing a number that may still change.
 */

export type ChildComponent = { name: string; code: string; order: number; score: number | null; max: number; absent: boolean };

export type ChildSubject = {
  subjectId: string;
  name: string;
  category: string;
  teacherId: string | null;
  teacher: string | null;
  state: SheetState;
  /** The sheet is approved: only then does a figure below exist. */
  approved: boolean;
  total: number | null;
  grade: string | null;
  pos: number | null;
  outOf: number;
  classAvg: number | null;
  standing: string;
  /** What was entered against each assessment, in the sheet's own order — the absent one is marked, not zero. */
  components: ChildComponent[];
};

export type ChildFigures = {
  arm: { id: string; name: string };
  subjects: ChildSubject[];
  average: number | null;
  grade: string | null;
  position: number | null;
  outOf: number;
  /** Subjects whose sheet is approved and who have a total for this child, and how many the arm counts. */
  scored: number;
  expected: number;
};

export async function childFigures(schoolId: string, term: Term, classId: string, studentId: string): Promise<ChildFigures | null> {
  const arm = await loadArm(schoolId, term, classId);
  if (!arm || !arm.students.some((student) => student.id === studentId)) return null;
  const results = studentResults(arm);
  const mine = results.find((entry) => entry.id === studentId) ?? null;
  const ranked = results.filter((entry) => entry.pos !== null).length;
  const subjects = arm.subjects.map((subject): ChildSubject => {
    const row = subject.rows.find((entry) => entry.id === studentId);
    const approved = subject.state === "Approved";
    return {
      subjectId: subject.subjectId,
      name: subject.name,
      category: subject.category,
      teacherId: subject.teacherId,
      teacher: subject.teacher,
      state: subject.state,
      approved,
      total: approved ? (row?.total ?? null) : null,
      grade: approved ? (row?.grade ?? null) : null,
      pos: approved ? (row?.pos ?? null) : null,
      outOf: subject.scored,
      classAvg: approved ? subject.mean : null,
      standing: approved && row?.total !== null && row?.total !== undefined ? row.standing : "Waiting on the sheet",
      components: subject.columns.map((column, order) => {
        const cell = row?.cells[column.key] ?? null;
        return { name: column.name, code: column.code, order, score: typeof cell === "number" ? cell : null, max: column.max, absent: cell === ABSENT };
      }),
    };
  });
  return {
    arm: { id: arm.room.id, name: arm.room.name },
    subjects,
    average: mine?.average ?? null,
    grade: mine?.grade ?? null,
    position: mine?.pos ?? null,
    outOf: ranked,
    scored: mine?.scored ?? 0,
    expected: mine?.expected ?? 0,
  };
}
