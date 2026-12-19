import type { Prisma } from "@prisma/client";

import { attendanceRate, countedDays, daysHere, tallyCounts } from "../../../../src/lib/domain/attendance-rate";
import { loadPolicy } from "../attendance-management/attendance.shared";
import type { CardData } from "../report-cards/card.service";
import { cardReference } from "../report-cards/cards.shared";
import { CREDIT_MARK, gradeOf, loadBands, round2 } from "../score-results/scores.shared";

/**
 * A past term brought in from the school's own files, put on the child's report card.
 *
 * The result engine works from a child's class today and the live score sheets, so it cannot hold a term the child sat in another
 * class. A past term is therefore issued as what it is — a published card, kept as a snapshot, built only from the marks the
 * school supplied: each subject's total, grade and remark. It has no components, positions or class figures, because the file had
 * none, and it says so on the card. A child who already has a result of their own for that term is never touched.
 */

export type PastResult = { studentId: string; classId: string; className: string; termId: string; sessionLabel: string; termName: string; subjectId: string; subject: string; total: number; grade: string; remark: string | null };

export type IssuedPast = { sheets: string[]; cards: string[]; /** Children whose term already had a result of its own, so it was left as it was. */ kept: Array<{ studentId: string; termId: string }> };

export async function issuePastCards(tx: Prisma.TransactionClient, input: { schoolId: string; userId: string; results: PastResult[] }): Promise<IssuedPast> {
  const { schoolId, userId, results } = input;
  const out: IssuedPast = { sheets: [], cards: [], kept: [] };
  if (!results.length) return out;
  const groups = new Map<string, PastResult[]>();
  for (const result of results) groups.set(`${result.studentId}|${result.termId}`, [...(groups.get(`${result.studentId}|${result.termId}`) ?? []), result]);

  const studentIds = [...new Set(results.map((row) => row.studentId))];
  const termIds = [...new Set(results.map((row) => row.termId))];
  const [sheets, cards, terms, pupils, bandInfo, rule, rooms] = await Promise.all([
    tx.resultSheet.findMany({ where: { schoolId, studentId: { in: studentIds }, termId: { in: termIds } }, select: { studentId: true, termId: true } }),
    tx.reportCard.findMany({ where: { schoolId, studentId: { in: studentIds }, termId: { in: termIds } }, select: { studentId: true, termId: true } }),
    tx.term.findMany({ where: { id: { in: termIds } }, select: { id: true, name: true, endDate: true, academicSessionId: true, academicSession: { select: { name: true } } } }),
    tx.student.findMany({ where: { id: { in: studentIds } }, select: { id: true, firstName: true, middleName: true, lastName: true, admissionNumber: true, gender: true, dateOfBirth: true } }),
    loadBands(schoolId),
    loadPolicy(schoolId),
    tx.classRoom.findMany({ where: { id: { in: [...new Set(results.map((row) => row.classId))] } }, select: { id: true, classLevel: { select: { name: true } } } }),
  ]);
  const levelOf = new Map(rooms.map((room) => [room.id, room.classLevel.name]));
  const has = new Set([...sheets, ...cards].map((row) => `${row.studentId}|${row.termId}`));
  const termOf = new Map(terms.map((term) => [term.id, term]));
  const pupilOf = new Map(pupils.map((pupil) => [pupil.id, pupil]));
  const now = new Date();

  for (const [key, rows] of groups) {
    const [studentId, termId] = key.split("|") as [string, string];
    if (has.has(key)) { out.kept.push({ studentId, termId }); continue; }
    const term = termOf.get(termId);
    const pupil = pupilOf.get(studentId);
    if (!term || !pupil) continue;
    const first = rows[0]!;
    const total = round2(rows.reduce((sum, row) => sum + row.total, 0));
    const average = round2(total / rows.length);
    const grade = gradeOf(bandInfo.bands, average);
    // The day the term closed, not the day the file arrived: the card is dated to the term it belongs to.
    const issued = term.endDate.getTime() > now.getTime() ? now : term.endDate;

    const attendance = await tx.studentAttendance.groupBy({ by: ["status"], where: { schoolId, studentId, termId, subjectId: null }, _count: { _all: true } });
    const tally = tallyCounts(attendance.map((row) => ({ status: row.status, count: row._count._all })));

    const data: CardData & { source: string } = {
      version: 2, source: "import", studentId, studentName: [pupil.firstName, pupil.middleName, pupil.lastName].filter(Boolean).join(" "), admissionNumber: pupil.admissionNumber,
      gender: pupil.gender === "MALE" ? "Male" : pupil.gender === "FEMALE" ? "Female" : pupil.gender ? "Other" : "—", dob: pupil.dateOfBirth ? pupil.dateOfBirth.toISOString().slice(0, 10) : null,
      classId: first.classId, className: levelOf.get(first.classId) ?? first.className, arm: first.className, formMaster: null, term: term.name, termId, session: term.academicSession?.name ?? first.sessionLabel,
      attendance: { days: countedDays(tally, rule), present: daysHere(tally, rule), absent: tally.absent, pct: attendanceRate(tally, rule) },
      subjects: rows.map((row) => ({
        subjectId: row.subjectId, subject: row.subject, teacher: null, components: [], total: row.total, grade: row.grade, remark: row.remark ?? gradeOf(bandInfo.bands, row.total)?.remark ?? "",
        pos: null, outOf: 0, classAvg: null, caTotal: null, examTotal: null,
      })),
      total, average, grade: grade?.label ?? null, gradeRemark: grade?.remark ?? null, position: null, outOf: 0,
      passed: rows.filter((row) => row.total >= bandInfo.passMark).length, credits: rows.filter((row) => row.total >= CREDIT_MARK).length, expected: rows.length,
      classTeacherRemark: "", principalRemark: "", classTeacherBy: null, principalBy: null, traits: [], resumption: null, issuedAt: issued.toISOString(),
      scheme: bandInfo.scheme, curriculumVersion: 0, promotionStatus: null,
      frameworkNote: `Brought in from the school's earlier records. It carries each subject's total, grade and remark as supplied; no position or class figures were kept. Graded on ${bandInfo.scheme}. Pass mark ${bandInfo.passMark}.`,
      bands: bandInfo.bands.map((band) => ({ label: band.label, min: band.min, max: band.max, remark: band.remark })),
    };

    const sheet = await tx.resultSheet.create({ data: { schoolId, studentId, termId, classId: first.classId, createdById: userId, totalScore: total, averageScore: average, grade: grade?.label ?? null, status: "PUBLISHED", approvedAt: issued, publishedAt: issued, lockedAt: issued } });
    const card = await tx.reportCard.create({
      data: { schoolId, studentId, termId, classId: first.classId, academicSessionId: term.academicSessionId, generatedById: userId, status: "PUBLISHED", data: data as unknown as Prisma.InputJsonValue, publishedAt: issued, lockedAt: issued, revision: 1, reference: cardReference(pupil.admissionNumber, term.name), publishedById: userId },
    });
    out.sheets.push(sheet.id);
    out.cards.push(card.id);
  }
  return out;
}
