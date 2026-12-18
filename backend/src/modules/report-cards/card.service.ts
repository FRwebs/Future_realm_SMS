import { ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { assertClassReadable } from "../../common/teaching-scope";
import { AuditAction, Prisma } from "@prisma/client";

import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { prisma } from "../../../../src/lib/db/prisma";
import { attendanceRate, countedDays, daysHere, tallyCounts } from "../../../../src/lib/domain/attendance-rate";
import { currentTerm, dayOf, iso, loadPolicy, longDay } from "../attendance-management/attendance.shared";
import { notifyGuardian } from "../guardian-management/guardians.shared";
import { type ArmData, loadArm, studentResults } from "../score-results/arm";
import { CREDIT_MARK, fullName, gradeOf, loadBands, round2 } from "../score-results/scores.shared";
import { type RemarkRow, cardReference, remarkState } from "./cards.shared";
import { type PublishedCard, readCard } from "./published-card";
import { ConfigStore } from "../staff-access/staff-access.shared";
import { type AdoptedLayout, REPORT_LAYOUT } from "../configuration/report-layout";
import { absenceWords } from "../../../../src/lib/domain/score-total";

/**
 * The card itself. A published card is a snapshot — what the family holds — so a score changing later
 * cannot quietly change it; a correction adds a revision beside it. A card not yet published is read
 * live, and says it is a draft.
 */

export type Term = { id: string; name: string; session: string; sessionId: string; startDate: Date; endDate: Date };

export type CardData = {
  version: 2;
  studentId: string;
  studentName: string;
  admissionNumber: string;
  gender: string;
  dob: string | null;
  classId: string;
  className: string;
  arm: string;
  formMaster: string | null;
  term: string;
  termId: string;
  session: string;
  attendance: { days: number; present: number; absent: number; pct: number | null };
  subjects: Array<{
    subjectId: string; subject: string; teacher: string | null;
    components: Array<{ name: string; short: string; max: number; score: number | "ABS" | null }>;
    total: number | null; grade: string | null; remark: string; pos: number | null; outOf: number; classAvg: number | null; caTotal: number | null; examTotal: number | null;
  }>;
  total: number;
  average: number | null;
  grade: string | null;
  gradeRemark: string | null;
  position: number | null;
  outOf: number;
  passed: number;
  credits: number;
  expected: number;
  classTeacherRemark: string;
  principalRemark: string;
  classTeacherBy: string | null;
  principalBy: string | null;
  traits: Array<{ title: string; items: Array<{ label: string; value: string }> }>;
  resumption: string | null;
  issuedAt: string | null;
  scheme: string;
  frameworkNote: string;
  /** Absent from cards issued before it was recorded; 0 where nothing has changed since the school was set up. */
  curriculumVersion?: number;
  promotionStatus: string | null;
  /** The grading scale the card was issued on, so the key printed on it is the one its grades came from. */
  bands?: Array<{ label: string; min: number; max: number; remark: string }>;
};

const genderOf = (value: string | null | undefined) => (value === "MALE" ? "Male" : value === "FEMALE" ? "Female" : value ? "Other" : "—");

/** A card the first release issued, read into today's shape. What it never kept is left empty rather than worked out afresh. */
function fromFirstRelease(
  held: PublishedCard,
  identity: { studentId: string; studentName: string; admissionNumber: string; gender: string; dob: string | null; classId: string; termId: string; term: string; session: string; arm: string }
): CardData {
  return {
    version: 2, ...identity, className: held.className || identity.arm, arm: held.arm || held.className || identity.arm, formMaster: held.formMaster,
    attendance: held.attendance,
    subjects: held.subjects.map((subject, index) => ({ subjectId: String(index), subject: subject.subject, teacher: subject.teacher, components: subject.components, total: subject.total, grade: subject.grade, remark: subject.remark, pos: subject.pos, outOf: subject.outOf, classAvg: subject.classAvg, caTotal: null, examTotal: null })),
    total: round2(held.subjects.reduce((sum, subject) => sum + (subject.total ?? 0), 0)), average: held.average, grade: held.grade, gradeRemark: held.gradeRemark, position: held.position, outOf: held.outOf,
    passed: held.subjects.filter((subject) => (subject.total ?? 0) >= 40).length, credits: 0, expected: held.subjects.length,
    classTeacherRemark: held.classTeacherRemark, principalRemark: held.principalRemark, classTeacherBy: held.classTeacherBy, principalBy: held.principalBy,
    traits: held.traits, resumption: held.resumption, issuedAt: null, scheme: held.scheme, frameworkNote: held.frameworkNote, promotionStatus: null
  };
}

export type Places = { position: number | null; average?: number | null; outOf: number; subjects: Map<string, { pos: number | null; outOf: number; classAvg: number | null }> };

@Injectable()
export class CardService {
  async term(schoolId: string, termId?: string): Promise<Term> {
    const term = termId ? await prisma.term.findFirst({ where: { id: termId, schoolId }, include: { academicSession: { select: { name: true } } } }) : await currentTerm(schoolId);
    if (!term) throw new NotFoundException("No term is current, so there are no cards to read. Set one in School Configuration.");
    return { id: term.id, name: term.name, session: term.academicSession?.name ?? "", sessionId: term.academicSessionId, startDate: term.startDate, endDate: term.endDate };
  }

  /** Builds the card for one child from the arm's sheets. `approvedOnly` is what is published; a draft preview reads what is entered. */
  async build(schoolId: string, term: Term, arm: ArmData, studentId: string, approvedOnly: boolean): Promise<CardData> {
    return this.withLayout(schoolId, await this.buildCard(schoolId, term, arm, studentId, approvedOnly));
  }

  /**
   * The layout the school adopted from the library decides what the card shows: a no-ranking layout prints no position or class average,
   * a layout without behavioural domains prints none. A school that adopted none sees the card exactly as before.
   */
  private async withLayout(schoolId: string, card: CardData): Promise<CardData> {
    const adopted = await new ConfigStore(schoolId, REPORT_LAYOUT.resource).get<AdoptedLayout>(REPORT_LAYOUT.code);
    const spec = adopted?.data.spec;
    if (!spec) return card;
    const unranked = spec.positionRule === "NONE" || spec.sections?.position === false;
    const unaveraged = spec.averaging === "NONE" || spec.sections?.average === false;
    return {
      ...card,
      position: unranked ? null : card.position,
      subjects: card.subjects.map((subject) => ({ ...subject, pos: unranked ? null : subject.pos, classAvg: unaveraged ? null : subject.classAvg })),
      traits: spec.sections?.domains === false ? [] : card.traits
    };
  }

  private async buildCard(schoolId: string, term: Term, arm: ArmData, studentId: string, approvedOnly: boolean): Promise<CardData> {
    const student = await prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { id: true, firstName: true, middleName: true, lastName: true, admissionNumber: true, gender: true, dateOfBirth: true } });
    if (!student) throw new NotFoundException("That child is not in this school.");
    const results = studentResults(arm, approvedOnly);
    const mine = results.find((entry) => entry.id === studentId);
    const [attendance, sheet, remarks, room, next, skills, subjectComments] = await Promise.all([
      prisma.studentAttendance.groupBy({ by: ["status"], where: { schoolId, studentId, termId: term.id, subjectId: null }, _count: { _all: true } }),
      prisma.resultSheet.findFirst({ where: { schoolId, studentId, termId: term.id }, select: { teacherComment: true, principalComment: true } }),
      prisma.reportRemark.findMany({ where: { schoolId, studentId, termId: term.id, state: "SUBMITTED" } }),
      prisma.classRoom.findFirst({ where: { id: arm.room.id }, select: { classTeacher: { select: { firstName: true, lastName: true } } } }),
      prisma.term.findFirst({ where: { schoolId, startDate: { gt: term.endDate } }, orderBy: { startDate: "asc" }, select: { startDate: true } }),
      prisma.studentSkill.findMany({ where: { schoolId, studentId, termId: term.id }, include: { skill: { select: { name: true, category: true, displayOrder: true } } } }),
      prisma.subjectComment.findMany({ where: { schoolId, studentId, termId: term.id }, select: { subjectId: true, text: true } })
    ]);
    const commentOf = new Map(subjectComments.map((entry) => [entry.subjectId, entry.text]));
    // The one attendance rule: "days" are the days that count (an excused day is not one), so 'present of days' and the percentage never disagree.
    const tally = tallyCounts(attendance.map((row) => ({ status: row.status, count: row._count._all })));
    const attendanceRule = await loadPolicy(schoolId);
    const days = countedDays(tally, attendanceRule);
    const absent = tally.absent;
    const present = daysHere(tally, attendanceRule);
    const remarkOf = (author: string) => remarkState(remarks.find((row) => row.author === author) as RemarkRow | undefined, author === "FORM_MASTER" ? sheet?.teacherComment : sheet?.principalComment);

    const subjects = arm.subjects.map((subject) => {
      const row = subject.rows.find((entry) => entry.id === studentId);
      const usable = !approvedOnly || subject.state === "Approved";
      const total = usable ? row?.total ?? null : null;
      const grade = total === null ? null : gradeOf(arm.bands, total);
      const exam = subject.columns.filter((column) => column.exam).reduce((sum, column) => (typeof row?.cells[column.key] === "number" ? sum + (row?.cells[column.key] as number) : sum), 0);
      const ca = subject.columns.filter((column) => !column.exam).reduce((sum, column) => (typeof row?.cells[column.key] === "number" ? sum + (row?.cells[column.key] as number) : sum), 0);
      return {
        subjectId: subject.subjectId, subject: subject.name, teacher: subject.teacher, comment: commentOf.get(subject.subjectId) ?? null,
        components: subject.columns.map((column) => ({ name: column.name, short: column.short, max: column.max, score: usable ? (row?.cells[column.key] ?? null) : null })),
        total, grade: grade?.label ?? null, remark: grade?.remark ?? (total === null ? (usable && row?.held ? row.held : "Awaiting the score sheet") : ""), pos: usable ? row?.pos ?? null : null, outOf: subject.scored, classAvg: usable ? subject.mean : null,
        caTotal: total === null ? null : round2(ca), examTotal: total === null ? null : round2(exam), counts: subject.counts
      };
    });
    const counting = subjects.filter((entry) => entry.counts && entry.total !== null);
    const sum = round2(counting.reduce((total, entry) => total + (entry.total as number), 0));
    const average = mine?.average ?? null;
    const grouped = new Map<string, Array<{ label: string; value: string; order: number }>>();
    for (const skill of skills) grouped.set(skill.skill.category, [...(grouped.get(skill.skill.category) ?? []), { label: skill.skill.name, value: String(skill.rating), order: skill.skill.displayOrder }]);
    const fmRow = remarks.find((row) => row.author === "FORM_MASTER");
    const prRow = remarks.find((row) => row.author === "PRINCIPAL");
    const names = await prisma.user.findMany({ where: { id: { in: [fmRow?.authorId ?? "", prRow?.authorId ?? ""].filter(Boolean) } }, select: { id: true, firstName: true, lastName: true } });
    const nameOf = (id: string | undefined) => (id ? fullName(names.find((user) => user.id === id)) || null : null);

    // Which version of the school's curriculum this result was worked out under, numbered as the curriculum page numbers them.
    const curriculumVersion = await prisma.auditLog.count({ where: { schoolId, entityType: { in: ["assessment-component", "assessment-component-set", "grade-band"] } } });

    return {
      version: 2, studentId, studentName: [student.firstName, student.middleName, student.lastName].filter(Boolean).join(" "), admissionNumber: student.admissionNumber,
      gender: genderOf(student.gender), dob: student.dateOfBirth ? iso(dayOf(student.dateOfBirth)) : null,
      classId: arm.room.id, className: arm.room.levelName, arm: arm.room.name, formMaster: room?.classTeacher ? fullName(room.classTeacher) : null,
      term: term.name, termId: term.id, session: term.session, attendance: { days, present, absent, pct: attendanceRate(tally, attendanceRule) },
      subjects: subjects.map((entry) => ({ subjectId: entry.subjectId, subject: entry.subject, teacher: entry.teacher, comment: entry.comment, components: entry.components, total: entry.total, grade: entry.grade, remark: entry.remark, pos: entry.pos, outOf: entry.outOf, classAvg: entry.classAvg, caTotal: entry.caTotal, examTotal: entry.examTotal })),
      total: sum, average, grade: mine?.grade ?? null, gradeRemark: average === null ? null : gradeOf(arm.bands, average)?.remark ?? null, position: mine?.pos ?? null, outOf: results.filter((entry) => entry.pos !== null).length,
      passed: counting.filter((entry) => (entry.total as number) >= arm.passMark).length, credits: counting.filter((entry) => (entry.total as number) >= CREDIT_MARK).length, expected: subjects.filter((entry) => entry.counts).length,
      classTeacherRemark: remarkOf("FORM_MASTER").text, principalRemark: remarkOf("PRINCIPAL").text, classTeacherBy: nameOf(fmRow?.authorId), principalBy: nameOf(prRow?.authorId),
      traits: Array.from(grouped.entries()).map(([title, items]) => ({ title, items: items.sort((a, b) => a.order - b.order).map(({ label, value }) => ({ label, value })) })),
      resumption: next ? iso(dayOf(next.startDate)) : null, issuedAt: null, scheme: arm.scheme, curriculumVersion, frameworkNote: `${curriculumVersion ? `Curriculum version ${curriculumVersion}. ` : ""}Graded on ${arm.scheme}. Pass mark ${arm.passMark}. Absences: ${absenceWords(arm.absence).toLowerCase()}.`, promotionStatus: null,
      bands: arm.bands.map((band) => ({ label: band.label, min: band.min, max: band.max, remark: band.remark }))
    };
  }

  /** The card as it should be shown: what the family holds if it is published, otherwise a live draft. */
  async view(session: SessionPayload, studentId: string, termId?: string) {
    const schoolId = session.schoolId;
    const term = await this.term(schoolId, termId);
    const student = await prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { currentClassId: true } });
    if (!student) throw new NotFoundException("That child is not in this school.");
    if (student.currentClassId) await assertClassReadable(session, student.currentClassId, "that child's arm");
    return this.compose(schoolId, term, studentId, student.currentClassId);
  }

  /**
   * The card a family was issued — the same one the school's screen shows — for the parent's or student's printable copy. Without a
   * term, the latest one issued. Nothing unissued, and nothing the school is holding back, is ever handed out here.
   */
  async issued(schoolId: string, studentId: string, termId?: string) {
    const student = await prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { currentClassId: true } });
    if (!student) throw new NotFoundException("That child is not in this school.");
    const [sheets, cards] = await Promise.all([
      prisma.resultSheet.findMany({ where: { schoolId, studentId, ...(termId ? { termId } : {}), status: "PUBLISHED", publishedAt: { not: null } }, select: { termId: true, publishedAt: true } }),
      prisma.reportCard.findMany({ where: { schoolId, studentId, ...(termId ? { termId } : {}) }, select: { termId: true, status: true, publishedAt: true, withheldAt: true } })
    ]);
    const out = [...cards.filter((card) => card.publishedAt), ...sheets].sort((a, b) => b.publishedAt!.getTime() - a.publishedAt!.getTime());
    const latest = out[0];
    if (!latest) throw new ForbiddenException("Report card is available only after result publication.");
    if (cards.some((card) => card.termId === latest.termId && card.withheldAt)) throw new ForbiddenException("The school is holding this report card. Ask the school office.");
    return this.compose(schoolId, await this.term(schoolId, latest.termId), studentId, student.currentClassId);
  }

  /**
   * Every card the school has issued, as each family was given it, and each earlier revision of it — for the school's own
   * full export. A withheld card is still the school's record, so it is here too.
   */
  async issuedForExport(schoolId: string) {
    const [cards, revisions] = await Promise.all([
      prisma.reportCard.findMany({ where: { schoolId, publishedAt: { not: null } }, select: { id: true, studentId: true, termId: true, classId: true, revision: true, student: { select: { admissionNumber: true } } }, orderBy: [{ termId: "asc" }, { studentId: "asc" }] }),
      prisma.reportCardRevision.findMany({ where: { schoolId }, select: { cardId: true, revision: true, data: true, createdAt: true } })
    ]);
    const terms = new Map<string, Term>();
    const out: Array<{ label: string; view: Awaited<ReturnType<CardService["compose"]>> | null }> = [];
    for (const card of cards) {
      let label = `${card.student.admissionNumber} ${card.termId}`;
      try {
        const term = terms.get(card.termId) ?? (await this.term(schoolId, card.termId));
        terms.set(card.termId, term);
        label = `${card.student.admissionNumber} ${term.name} ${term.session}`;
        const current = await this.compose(schoolId, term, card.studentId, card.classId);
        out.push({ label: card.revision > 1 ? `${label} revision ${card.revision}` : label, view: current });
        for (const earlier of revisions.filter((entry) => entry.cardId === card.id && entry.revision < card.revision)) {
          const data = earlier.data as unknown as CardData & { version?: number };
          if (data?.version !== 2) continue;
          out.push({ label: `${label} revision ${earlier.revision} (replaced)`, view: { ...current, card: data.bands ? data : { ...data, bands: current.card.bands }, revision: earlier.revision, state: earlier.revision > 1 ? "Revised" : "Published", published: earlier.createdAt.toISOString() } });
        }
      } catch {
        out.push({ label, view: null });
      }
    }
    return out;
  }

  /** The role that signs a card here: the Principal where one is appointed, otherwise whoever holds that authority. */
  private async signsCards(schoolId: string): Promise<string> {
    const principal = await prisma.user.count({ where: { schoolId, deletedAt: null, isActive: true, role: "PRINCIPAL" } });
    if (principal) return "Principal";
    const owner = await prisma.user.findFirst({ where: { schoolId, deletedAt: null, isActive: true, role: { in: ["PROPRIETOR", "SCHOOL_OWNER"] } }, select: { role: true } });
    return owner?.role === "SCHOOL_OWNER" ? "School owner" : owner ? "Proprietor" : "Principal";
  }

  private async compose(schoolId: string, term: Term, studentId: string, currentClassId: string | null) {
    const sheet = await prisma.resultSheet.findFirst({ where: { schoolId, studentId, termId: term.id }, select: { id: true, classId: true, status: true, publishedAt: true } });
    const classId = currentClassId ?? sheet?.classId;
    if (!classId) throw new NotFoundException("That child sits in no arm, so there is no card to show.");
    const [card, school, revisions] = await Promise.all([
      prisma.reportCard.findFirst({ where: { schoolId, studentId, termId: term.id } }),
      prisma.school.findUnique({ where: { id: schoolId }, select: { name: true, address: true, city: true, mainPhone: true, ownerEmail: true, logoUrl: true, signatureUrl: true, stampUrl: true } }),
      prisma.reportCardRevision.findMany({ where: { schoolId, studentId, termId: term.id }, orderBy: { revision: "asc" }, select: { revision: true, kind: true, reason: true, createdAt: true, notified: true } })
    ]);
    // Whose signature the card is really asking for. A school with no Principal appointed is signed by the
    // authority that stands in for one, and the line says so rather than leaving a blank over the wrong title.
    const signatory = await this.signsCards(schoolId);
    const published = sheet?.status === "PUBLISHED" || Boolean(sheet?.publishedAt) || card?.status === "PUBLISHED";
    let data: CardData | null = published && card && (card.data as { version?: number })?.version === 2 ? (card.data as unknown as CardData) : null;
    const earlier = published && card && !data ? readCard(card.data) : null;
    if (earlier) {
      const pupil = await prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { firstName: true, middleName: true, lastName: true, admissionNumber: true, gender: true, dateOfBirth: true } });
      data = fromFirstRelease(earlier, { studentId, studentName: [pupil?.firstName, pupil?.middleName, pupil?.lastName].filter(Boolean).join(" "), admissionNumber: pupil?.admissionNumber ?? "", gender: genderOf(pupil?.gender), dob: pupil?.dateOfBirth ? iso(dayOf(pupil.dateOfBirth)) : null, classId, termId: term.id, term: term.name, session: term.session, arm: "" });
    }
    let live = false;
    if (!data) {
      const arm = await loadArm(schoolId, term, classId);
      if (!arm) throw new NotFoundException("That arm is not in this school.");
      // A card not yet published is still built from approved sheets only: a preview must not print a figure the school has not approved.
      data = await this.build(schoolId, term, arm, studentId, true);
      live = true;
    }
    // A card issued before the grading scale was kept on it prints the school's scale as it stands, so it still carries a key.
    if (!data.bands) data = { ...data, bands: (await loadBands(schoolId)).bands.map((band) => ({ label: band.label, min: band.min, max: band.max, remark: band.remark })) };
    const peers = await prisma.student.findMany({ where: { schoolId, currentClassId: classId, status: "ACTIVE" }, select: { id: true, firstName: true, lastName: true }, orderBy: [{ lastName: "asc" }, { firstName: "asc" }], take: 40 });
    const withheld = Boolean(card?.withheldAt) && !published;
    return {
      school: { name: school?.name ?? "", place: [school?.address, school?.city].filter(Boolean).join(", "), contact: [school?.mainPhone, school?.ownerEmail].filter(Boolean).join(" · "), logo: school?.logoUrl ?? null, signature: school?.signatureUrl ?? null, stamp: school?.stampUrl ?? null },
      card: data, live, snapshot: !live, signatory,
      state: (published ? (card && card.revision > 1 ? "Revised" : "Published") : withheld ? "Withheld" : "Draft") as "Published" | "Revised" | "Withheld" | "Draft",
      revision: card?.revision ?? 1, reference: card?.reference ?? cardReference(data.admissionNumber, term.name), published: card?.publishedAt?.toISOString() ?? sheet?.publishedAt?.toISOString() ?? null,
      withheldReason: card?.withheldReason ?? null, delivery: card?.deliveryState ?? null, revisions: revisions.map((entry) => ({ ...entry, createdAt: entry.createdAt.toISOString() })),
      peers: peers.map((peer) => ({ id: peer.id, name: fullName(peer) })), term: { id: term.id, name: term.name, session: term.session }, generated: longDay(new Date())
    };
  }

  /**
   * Revises a card whose class figures moved because of somebody else: a corrected mark, or more of the class being computed and
   * published. Places, class size, average and subject class figures change; every mark, remark and rating stays exactly as issued.
   * Two cards of one class must never claim the same place, or disagree about how many are in it.
   * Returns null where the card says nothing that has moved.
   */
  async reposition(schoolId: string, actorId: string, studentId: string, termId: string, places: Places, movedByThis: boolean, reason: string) {
    const card = await prisma.reportCard.findFirst({ where: { schoolId, studentId, termId, publishedAt: { not: null } } });
    if (!card) return null;
    const held = card.data as unknown as CardData & { position?: number | null; average?: number | null; outOf?: number; subjects?: Array<{ subject: string; pos?: number | null; outOf?: number; classAvg?: number | null }> };
    const current = held.version === 2;
    const changes: string[] = [];
    // A card that prints no position (an unranked layout) has none to correct.
    if (typeof held.position === "number" && places.position !== null && held.position !== places.position) changes.push(`overall position ${held.position} → ${places.position}`);
    const average = places.average ?? null;
    const averageMoved = current && typeof held.average === "number" && average !== null && held.average !== average;
    if (current) {
      if (typeof held.position === "number" && places.position !== null && typeof held.outOf === "number" && held.outOf !== places.outOf) changes.push(`class size ${held.outOf} → ${places.outOf}`);
      if (averageMoved) changes.push(`average ${held.average} → ${average}`);
      for (const subject of held.subjects ?? []) {
        const next = places.subjects.get(subject.subject);
        if (typeof subject.pos === "number" && next?.pos != null && subject.pos !== next.pos) changes.push(`${subject.subject} position ${subject.pos} → ${next.pos}`);
      }
    }
    // A first-release card holds positions the engine did not work out, so it is only touched where this correction itself moved the child.
    if (!changes.length || (!current && !movedByThis)) return null;

    const stamp = new Date();
    const data = {
      ...held,
      ...(typeof held.position === "number" && places.position !== null ? { position: places.position, ...(current ? { outOf: places.outOf } : {}) } : {}),
      ...(current
        ? {
            subjects: (held.subjects ?? []).map((subject) => {
              const next = places.subjects.get(subject.subject);
              if (!next) return subject;
              return { ...subject, pos: typeof subject.pos === "number" ? next.pos : subject.pos, outOf: next.outOf, classAvg: typeof subject.classAvg === "number" ? next.classAvg : subject.classAvg };
            }),
            ...(averageMoved ? { average } : {}),
            issuedAt: stamp.toISOString()
          }
        : {})
    };
    const json = data as unknown as Prisma.InputJsonValue;
    const revision = card.revision + 1;
    await prisma.reportCard.update({ where: { id: card.id }, data: { data: json, revision, lockedAt: stamp } });
    const [links, pupil, term] = await Promise.all([
      prisma.studentGuardian.findMany({ where: { studentId }, select: { guardianId: true } }),
      prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { firstName: true, lastName: true } }),
      this.term(schoolId, termId)
    ]);
    const name = fullName(pupil);
    let told = 0;
    for (const link of links) {
      const sent = await notifyGuardian(schoolId, link.guardianId, "A revised report card", `${name}'s ${term.name} report card was revised (revision ${revision}): ${reason} ${name}'s own marks are unchanged. The earlier version is kept on record.`, ["In-app", "SMS"]);
      if (sent.sent.length) told += 1;
    }
    await prisma.reportCardRevision.create({ data: { schoolId, cardId: card.id, studentId, termId, revision, kind: "CORRECTION", reason: `${reason} (${changes.join("; ")})`, data: json, createdById: actorId, notified: told > 0 } });
    await prisma.auditLog.create({ data: { schoolId, actorId, action: AuditAction.UPDATE, entityType: "ReportCard", entityId: card.id, metadata: { summary: `Report card revised · ${name} · revision ${revision} · class figures changed`, reason, changes } } });
    return { revision, told, name, changes };
  }

  /**
   * A correction after publishing: a new revision stored beside the original, the card's snapshot brought up to
   * date from the approved sheets, and the family told what changed and why. The earlier version is kept.
   */
  async reissue(schoolId: string, actorId: string, studentId: string, termId: string, reason: string, kind: "CORRECTION" | "REISSUE" = "CORRECTION") {
    const term = await this.term(schoolId, termId);
    const student = await prisma.student.findFirst({ where: { id: studentId, schoolId }, select: { currentClassId: true } });
    if (!student?.currentClassId) return null;
    const arm = await loadArm(schoolId, term, student.currentClassId);
    if (!arm) return null;
    const data = await this.build(schoolId, term, arm, studentId, true);
    const existing = await prisma.reportCard.findFirst({ where: { schoolId, studentId, termId } });
    const stamp = new Date();
    const nextRevision = existing ? existing.revision + 1 : 1;
    const json = { ...data, issuedAt: stamp.toISOString() } as unknown as Prisma.InputJsonValue;
    const card = existing
      ? await prisma.reportCard.update({ where: { id: existing.id }, data: { data: json, revision: nextRevision, status: "PUBLISHED", publishedAt: existing.publishedAt ?? stamp, lockedAt: stamp } })
      : await prisma.reportCard.create({ data: { schoolId, studentId, termId, classId: student.currentClassId, status: "PUBLISHED", data: json, publishedAt: stamp, lockedAt: stamp, revision: 1, reference: cardReference(data.admissionNumber, term.name), publishedById: actorId, generatedById: actorId } });
    const links = await prisma.studentGuardian.findMany({ where: { studentId }, select: { guardianId: true } });
    let told = 0;
    for (const link of links) {
      const sent = await notifyGuardian(schoolId, link.guardianId, "A revised report card", `${data.studentName}'s ${term.name} report card was revised (revision ${card.revision}): ${reason.replace(/[.!?\s]+$/, "")}. The earlier version is kept on record.`, ["In-app", "SMS"]);
      if (sent.sent.length) told += 1;
    }
    await prisma.reportCardRevision.create({ data: { schoolId, cardId: card.id, studentId, termId, revision: card.revision, kind, reason, data: json, createdById: actorId, notified: told > 0 } });
    await prisma.auditLog.create({ data: { schoolId, actorId, action: AuditAction.UPDATE, entityType: "ReportCard", entityId: card.id, metadata: { summary: `Report card revised · ${data.studentName} · revision ${card.revision}`, reason } } });
    return { cardId: card.id, revision: card.revision, told };
  }
}

