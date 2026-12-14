import type { ScoreSheet } from "@prisma/client";

import { prisma } from "../../../../src/lib/db/prisma";
import { isRanked } from "../../../../src/lib/domain/score-total";
import {
  ABSENT, type Band, type CellValue, type Column, type Flag, type FlagOutcome, type SectionName, armName, flagsFor, fullName, gradeOf, liveFramework, loadBands, mean, rank, ratingOf, readFramework,
  round2, totalOf, CREDIT_MARK
} from "./scores.shared";
import { absenceRuleFor } from "../../common/absence-rule";
import type { AbsenceRule } from "../../../../src/lib/domain/score-total";
import { standingOf } from "../../../../src/lib/domain/standing";
import { TEACHING_ROLES } from "../attendance-management/attendance.shared";

/**
 * One arm, read once: its children, the subjects it offers and who teaches each, every sheet and what
 * is entered on it. Every figure on the Review, Enter and Results pages is derived from this, so a page
 * cannot say something the sheet behind it does not.
 */

export type SheetState = "Not started" | "In progress" | "Submitted" | "Returned" | "Approved" | "Unassigned";

export const STATE_OF: Record<string, SheetState> = { IN_PROGRESS: "In progress", SUBMITTED: "Submitted", RETURNED: "Returned", APPROVED: "Approved" };

export type RowView = {
  id: string;
  name: string;
  adm: string;
  cells: Record<string, CellValue>;
  total: number | null;
  /** The total before rounding, for averages. */
  exact?: number | null;
  held?: "Withheld" | "Not assessed" | null;
  blank: number;
  absent: number;
  complete: boolean;
  grade: string | null;
  rating: string;
  pos: number | null;
  /** Where the total reads against the arm's own average for this subject (lib/domain/standing). */
  standing: string;
};

export type SubjectView = {
  csId: string;
  subjectId: string;
  name: string;
  code: string;
  category: string;
  teacherId: string | null;
  teacher: string | null;
  assistantId: string | null;
  /** People holding this subject-arm on cover today — they enter its scores exactly as its teacher would. */
  coverIds: string[];
  passMark: number;
  counts: boolean;
  state: SheetState;
  sheet: ScoreSheet | null;
  columns: Column[];
  pinned: boolean;
  rows: RowView[];
  scored: number;
  roll: number;
  mean: number | null;
  high: { name: string; total: number } | null;
  low: { name: string; total: number } | null;
  passed: number;
  failed: number;
  flags: Flag[];
  outcomes: Record<string, FlagOutcome>;
  openFlags: number;
  entered: Date | null;
  enteredByIds: string[];
  /** Who the marks standing on the sheet now were entered by — a mark replaced by somebody else is theirs, not the first person's. */
  markedByIds?: string[];
};

export type ArmData = {
  room: { id: string; name: string; classTeacherId: string | null; section: SectionName | null; levelId: string; levelName: string };
  students: Array<{ id: string; name: string; adm: string }>;
  subjects: SubjectView[];
  bands: Band[];
  passMark: number;
  scheme: string;
  termId: string;
  /** What an absent mark does this term. */
  absence?: AbsenceRule;
};

export type Term = { id: string; name: string };

/** Why this person may not type into this subject-arm, or null when they may — the subject's own teacher, its cover, or an administrator. */
export function entryRefusal(session: { role: string; userId: string }, subject: SubjectView): string | null {
  if (!subject.teacherId) return `Nobody teaches ${subject.name} in this arm, so nobody can enter a score for it. Name a teacher on Class & Timetable first.`;
  if (TEACHING_ROLES.has(session.role) && subject.teacherId !== session.userId && subject.assistantId !== session.userId && !subject.coverIds.includes(session.userId)) {
    return `${subject.name} here is entered by ${subject.teacher ?? "its own teacher"}. Ask a school administrator to enter it for them.`;
  }
  return null;
}

type Entry = { score: number; at: Date; by: string; componentId: string };

/** Everything entered this term, by arm, subject and child — one query for as many arms as are asked for. */
export async function loadEntries(schoolId: string, termId: string, classIds?: string[]) {
  const rows = await prisma.scoreEntry.findMany({
    where: { schoolId, resultSheet: { termId }, ...(classIds ? { student: { currentClassId: { in: classIds } } } : {}) },
    select: { studentId: true, subjectId: true, assessmentComponentId: true, score: true, recordedAt: true, enteredById: true, student: { select: { currentClassId: true } } }
  });
  const byArm = new Map<string, Map<string, Map<string, Entry[]>>>();
  for (const row of rows) {
    const classKey = row.student.currentClassId ?? "";
    const arm = byArm.get(classKey) ?? new Map<string, Map<string, Entry[]>>();
    const subject = arm.get(row.subjectId) ?? new Map<string, Entry[]>();
    const list = subject.get(row.studentId) ?? [];
    list.push({ score: row.score, at: row.recordedAt, by: row.enteredById, componentId: row.assessmentComponentId });
    subject.set(row.studentId, list);
    arm.set(row.subjectId, subject);
    byArm.set(classKey, arm);
  }
  return byArm;
}

export async function loadStaffNames(schoolId: string, ids: string[]) {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  const users = unique.length ? await prisma.user.findMany({ where: { schoolId, id: { in: unique } }, select: { id: true, firstName: true, lastName: true } }) : [];
  return new Map(users.map((user) => [user.id, fullName(user)]));
}

const SECTIONS = new Set(["CRECHE", "NURSERY", "PRIMARY", "JUNIOR_SECONDARY", "SENIOR_SECONDARY"]);

/** An arm's subject views, from what has been loaded. Flags are worked out only for sheets someone has to decide. */
export async function loadArm(schoolId: string, term: Term, classId: string, shared?: { bands: Awaited<ReturnType<typeof loadBands>>; entries: Awaited<ReturnType<typeof loadEntries>>; names: Map<string, string> }): Promise<ArmData | null> {
  const room = await prisma.classRoom.findFirst({ where: { id: classId, schoolId, deletedAt: null }, include: { classLevel: { select: { id: true, name: true, schoolSection: true } } } });
  if (!room) return null;
  const section = room.classLevel.schoolSection && SECTIONS.has(room.classLevel.schoolSection) ? (room.classLevel.schoolSection as SectionName) : null;
  const todayLagos = (() => { const local = new Date(Date.now() + 3_600_000); return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate())); })();
  const [students, classSubjects, sheets, bandInfo, entryMap, live, covers] = await Promise.all([
    prisma.student.findMany({ where: { schoolId, currentClassId: classId, status: "ACTIVE" }, select: { id: true, firstName: true, lastName: true, admissionNumber: true }, orderBy: [{ lastName: "asc" }, { firstName: "asc" }] }),
    prisma.classSubject.findMany({ where: { schoolId, classId, isActive: true, subject: { deletedAt: null, isActive: true } }, include: { subject: { select: { id: true, name: true, code: true, sortOrder: true, subjectCategory: { select: { name: true } }, isCore: true } } } }),
    prisma.scoreSheet.findMany({ where: { schoolId, termId: term.id, classId } }),
    shared?.bands ?? loadBands(schoolId),
    shared?.entries ?? loadEntries(schoolId, term.id, [classId]),
    liveFramework(schoolId, term.id, section),
    prisma.coverAssignment.findMany({ where: { schoolId, classId, endedAt: null, scope: "REGISTER_AND_SCORES", startsOn: { lte: todayLagos }, endsOn: { gte: todayLagos } }, select: { coverUserId: true, subjectId: true } })
  ]);
  const names = shared?.names ?? (await loadStaffNames(schoolId, classSubjects.flatMap((entry) => [entry.teacherId ?? "", entry.assistantTeacherId ?? ""])));
  const sheetOf = new Map(sheets.map((sheet) => [sheet.subjectId, sheet]));
  const absence = await absenceRuleFor(schoolId, term.id);
  const armEntries = entryMap.get(classId) ?? new Map<string, Map<string, Entry[]>>();
  const roster = students.map((student) => ({ id: student.id, name: fullName(student), adm: student.admissionNumber }));

  const subjects: SubjectView[] = classSubjects
    .slice()
    .sort((a, b) => (a.subject.sortOrder ?? 0) - (b.subject.sortOrder ?? 0) || a.subject.name.localeCompare(b.subject.name))
    .map((entry) => {
      const sheet = sheetOf.get(entry.subjectId) ?? null;
      const pinned = sheet ? readFramework(sheet.framework) : [];
      const columns = pinned.length ? pinned : live;
      const idToKey = new Map(columns.filter((column) => column.id).map((column) => [column.id as string, column.key]));
      const bySubject = armEntries.get(entry.subjectId) ?? new Map<string, Entry[]>();
      const absences = (sheet?.absences ?? {}) as Record<string, string[]>;
      let latest: Date | null = null;
      const rows: RowView[] = roster.map((student) => {
        const cells: Record<string, CellValue> = {};
        for (const column of columns) cells[column.key] = null;
        for (const value of bySubject.get(student.id) ?? []) {
          const key = idToKey.get(value.componentId);
          if (key) {
            cells[key] = value.score;
            if (!latest || value.at > latest) latest = value.at;
          }
        }
        for (const key of absences[student.id] ?? []) if (key in cells) cells[key] = ABSENT;
        const sum = totalOf(columns, cells, absence);
        // One rule for a row with a blank: it has no total, no grade and no standing, and is left out of every figure that totals or ranks.
        // What was typed so far stays in `cells`; it is not a result.
        const total = isRanked(sum) ? sum.total : null;
        const band = gradeOf(bandInfo.bands, total);
        return { id: student.id, name: student.name, adm: student.adm, cells, total, exact: total === null ? null : sum.exact, held: sum.complete ? sum.held : null, blank: sum.blank, absent: sum.absent, complete: sum.complete, grade: band?.label ?? null, rating: ratingOf(total, bandInfo.bands, entry.passMark), pos: null, standing: "—" };
      });
      // Ranked, and counted in the class statistics: children whose row is complete and has a total. A half-entered row is neither.
      const scoredRows = rows.filter(isRanked);
      const average = mean(scoredRows.map((row) => row.total as number));
      const ranks = rank(scoredRows.map((row) => ({ id: row.id, value: row.total as number })));
      for (const row of rows) {
        row.pos = ranks.get(row.id) ?? null;
        row.standing = row.total === null || average === null ? "—" : standingOf(row.total, average);
      }
      const sorted = scoredRows.slice().sort((a, b) => (b.total as number) - (a.total as number));
      const state: SheetState = !entry.teacherId && !sheet ? "Unassigned" : sheet ? (STATE_OF[sheet.status] ?? "In progress") : "Not started";
      const teacher = entry.teacherId ? names.get(entry.teacherId) ?? null : null;
      return {
        csId: entry.id, subjectId: entry.subjectId, name: entry.subject.name, code: entry.subject.code, category: entry.subject.subjectCategory?.name ?? (entry.subject.isCore ? "Core" : "Elective"),
        teacherId: entry.teacherId, teacher, assistantId: entry.assistantTeacherId, coverIds: covers.filter((cover) => cover.subjectId === entry.subjectId).map((cover) => cover.coverUserId), passMark: entry.passMark, counts: entry.countsToAverage, state, sheet, columns, pinned: pinned.length > 0, rows,
        scored: scoredRows.length, roll: rows.length, mean: average === null ? null : round2(average),
        high: sorted[0] ? { name: sorted[0].name, total: sorted[0].total as number } : null,
        low: sorted.length ? { name: sorted[sorted.length - 1].name, total: sorted[sorted.length - 1].total as number } : null,
        passed: scoredRows.filter((row) => (row.total as number) >= CREDIT_MARK).length, failed: scoredRows.filter((row) => (row.total as number) < entry.passMark).length,
        flags: [], outcomes: ((sheet?.flagOutcomes ?? {}) as Record<string, FlagOutcome>), openFlags: 0, entered: latest, enteredByIds: sheet?.enteredByIds ?? [], markedByIds: [...new Set([...bySubject.values()].flat().map((value) => value.by))]
      };
    });

  /* the anomaly check needs every other subject's total for the same child */
  const totalsByStudent = new Map<string, Array<{ subjectId: string; total: number }>>();
  for (const subject of subjects) for (const row of subject.rows) if (subject.state === "Approved" && row.total !== null) totalsByStudent.set(row.id, [...(totalsByStudent.get(row.id) ?? []), { subjectId: subject.subjectId, total: row.total }]);
  for (const subject of subjects) {
    if (subject.state !== "Submitted" && subject.state !== "In progress" && subject.state !== "Returned") continue;
    const flagRows = subject.rows.map((row) => {
      const others = (totalsByStudent.get(row.id) ?? []).filter((entry) => entry.subjectId !== subject.subjectId);
      return { id: row.id, name: row.name, adm: row.adm, cells: row.cells, total: row.total, others: others.length >= 3 ? mean(others.map((entry) => entry.total)) : null };
    });
    subject.flags = flagsFor(subject.columns, flagRows, bandInfo.bands, subject.passMark);
    subject.openFlags = subject.flags.filter((flag) => flag.blocking && !subject.outcomes[flag.key]).length;
  }

  return { room: { id: room.id, name: armName(room), classTeacherId: room.classTeacherId, section, levelId: room.classLevel.id, levelName: room.classLevel.name }, students: roster, subjects, bands: bandInfo.bands, passMark: bandInfo.passMark, scheme: bandInfo.scheme, termId: term.id, absence };
}

/* ───────────────────────── a child's result across the arm ───────────────────────── */

export type StudentResult = {
  id: string;
  name: string;
  adm: string;
  /** The mean of every subject total they have — absences and blanks are not in it. */
  average: number | null;
  scored: number;
  expected: number;
  grade: string | null;
  pos: number | null;
  /** Subjects with no approved total: what a report card is waiting on. */
  blockedBy: string[];
  ready: boolean;
  total: number;
  /** The average before it is rounded for display: positions are worked from this, so a tie is a real tie. */
  exactAverage: number | null;
};

/**
 * Each child's average, position and grade across the arm — the one place these are worked out.
 *
 * Only approved sheets count, by default: an average, a position or a grade is something a family and a report card may be shown, and a
 * sheet nobody has approved (or that has a single mark on it) must not move any of them. `approvedOnly = false` reads everything
 * entered and exists only for a screen that says plainly it is showing work in progress.
 */
export function studentResults(arm: ArmData, approvedOnly = true): StudentResult[] {
  const counted = arm.subjects.filter((subject) => subject.counts);
  const expected = counted.length;
  const out: StudentResult[] = arm.students.map((student) => {
    const totals: number[] = [];
    // The average is taken over the unrounded totals and rounded once; the printed total is still the sum of the printed lines.
    const exacts: number[] = [];
    const blockedBy: string[] = [];
    for (const subject of counted) {
      const row = subject.rows.find((entry) => entry.id === student.id);
      const approved = subject.state === "Approved";
      if (row?.total !== null && row?.total !== undefined && (!approvedOnly || approved)) {
        totals.push(row.total);
        exacts.push(row.exact ?? row.total);
      }
      if (!approved) blockedBy.push(`${subject.name} · ${subject.state === "Unassigned" ? "no teacher" : subject.state.toLowerCase()}`);
      else if (row?.held === "Not assessed") continue; // sat none of it: left out of the average, and nothing waits for it
      else if (!row || row.total === null) blockedBy.push(`${subject.name} · ${row?.held === "Withheld" ? "withheld until a make-up" : "no score for this child"}`);
    }
    const average = mean(exacts);
    return { id: student.id, name: student.name, adm: student.adm, average: average === null ? null : round2(average), exactAverage: average, scored: totals.length, expected, grade: gradeOf(arm.bands, average === null ? null : round2(average))?.label ?? null, pos: null, blockedBy, ready: expected > 0 && blockedBy.length === 0, total: round2(totals.reduce((sum, value) => sum + value, 0)) };
  });
  // A position is only given to a child whose results are complete: a child still waiting on a sheet is out of the ranking, never placed on part of their marks.
  // A screen that says plainly it is showing work in progress (approvedOnly false) ranks everyone who has an average.
  // Ranked on the unrounded average: two children are tied only when their averages really are equal, not when they round to the same figure.
  const ranks = rank(out.filter((entry) => entry.average !== null && (!approvedOnly || entry.ready)).map((entry) => ({ id: entry.id, value: entry.exactAverage ?? (entry.average as number) })));
  for (const entry of out) entry.pos = ranks.get(entry.id) ?? null;
  return out;
}

/** The arm as it would stand with one mark changed, worked out by the sheet's own rules. Nothing is written. */
export function withMark(arm: ArmData, subjectId: string, studentId: string, columnKey: string, value: CellValue): ArmData {
  return {
    ...arm,
    subjects: arm.subjects.map((subject) => {
      if (subject.subjectId !== subjectId) return subject;
      const rows = subject.rows.map((row) => {
        if (row.id !== studentId) return { ...row };
        const cells = { ...row.cells, [columnKey]: value };
        const sum = totalOf(subject.columns, cells, arm.absence);
        const total = isRanked(sum) ? sum.total : null;
        return { ...row, cells, total, exact: total === null ? null : sum.exact, held: sum.complete ? sum.held : null, blank: sum.blank, absent: sum.absent, complete: sum.complete, grade: gradeOf(arm.bands, total)?.label ?? null };
      });
      const scored = rows.filter(isRanked);
      const ranks = rank(scored.map((row) => ({ id: row.id, value: row.total as number })));
      for (const row of rows) row.pos = ranks.get(row.id) ?? null;
      const average = mean(scored.map((row) => row.total as number));
      return { ...subject, rows, scored: scored.length, mean: average === null ? null : round2(average) };
    })
  };
}

/** What a card prints that other people's marks can change: the average, the place and class size, and each subject's place and figures. */
export function placesOf(arm: ArmData, studentId: string) {
  const results = studentResults(arm, true);
  const subjects = new Map<string, { pos: number | null; outOf: number; classAvg: number | null }>();
  for (const subject of arm.subjects) {
    const approved = subject.state === "Approved";
    subjects.set(subject.name, { pos: approved ? subject.rows.find((row) => row.id === studentId)?.pos ?? null : null, outOf: subject.scored, classAvg: approved ? subject.mean : null });
  }
  const mine = results.find((entry) => entry.id === studentId);
  return { position: mine?.pos ?? null, average: mine?.average ?? null, outOf: results.filter((entry) => entry.pos !== null).length, subjects };
}

/** The arm's average: the mean of its children's approved averages. Every screen that shows an arm average reads this one. */
export function armAverage(arm: ArmData): number | null {
  const averages = studentResults(arm).filter((result) => result.average !== null).map((result) => result.average as number);
  const value = mean(averages);
  return value === null ? null : round2(value);
}

/** The school's average: the mean of every child's approved average, across all the arms given. The same rule as an arm's, so the two never disagree. */
export function schoolAverage(arms: ArmData[]): number | null {
  const averages = arms.flatMap((arm) => studentResults(arm).filter((result) => result.average !== null).map((result) => result.average as number));
  const value = mean(averages);
  return value === null ? null : round2(value);
}

/** Every arm that has children and subjects, read together so the school-wide pages cost one pass. */
export async function loadAll(schoolId: string, term: Term, only?: string[]): Promise<ArmData[]> {
  const rooms = await prisma.classRoom.findMany({
    where: { schoolId, deletedAt: null, isActive: true, ...(only ? { id: { in: only } } : {}), students: { some: { status: "ACTIVE" } }, classSubjects: { some: { isActive: true } } },
    select: { id: true, classLevel: { select: { order: true } }, name: true },
    orderBy: [{ classLevel: { order: "asc" } }, { name: "asc" }]
  });
  if (!rooms.length) return [];
  const [bands, entries, subjectStaff] = await Promise.all([
    loadBands(schoolId),
    loadEntries(schoolId, term.id, rooms.map((room) => room.id)),
    prisma.classSubject.findMany({ where: { schoolId, classId: { in: rooms.map((room) => room.id) } }, select: { teacherId: true, assistantTeacherId: true } })
  ]);
  const names = await loadStaffNames(schoolId, subjectStaff.flatMap((entry) => [entry.teacherId ?? "", entry.assistantTeacherId ?? ""]));
  const arms: ArmData[] = [];
  for (const room of rooms) {
    const arm = await loadArm(schoolId, term, room.id, { bands, entries, names });
    if (arm) arms.push(arm);
  }
  return arms;
}
