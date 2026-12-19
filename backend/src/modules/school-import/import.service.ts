import { randomBytes } from "crypto";

import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditAction, type Prisma, type UserRole } from "@prisma/client";
import { z } from "zod";

import { hashPassword } from "../../../../src/lib/auth/password";
import { canAssignRole, getStaffTypeForRole, isOwnerRole, isPlatformRole } from "../../../../src/lib/auth/role-architecture";
import type { SessionPayload } from "../../../../src/lib/auth/session-core";
import { keepingClosedDays } from "../../../../src/lib/db/closure-filter";
import { prisma } from "../../../../src/lib/db/prisma";
import { env } from "../../../../src/lib/utils/env";
import { admissionPrefixFor, formatAdmission } from "../../../../src/lib/domain/admission-number";
import { birthDateProblem } from "../../../../src/lib/domain/birth-date";
import { emailProblem, phoneProblem } from "../../../../src/lib/domain/contact";
import { phoneRuleFor } from "../../common/contact-check";
import { billNewArrivals } from "../../common/fee-billing";
import { assertMayDecideOwn } from "../../common/self-approval";
import { readSpreadsheet, writeWorkbook, type Cell } from "../../common/xlsx";
import { armName } from "../attendance-management/attendance.shared";
import { gradeOf, loadBands } from "../score-results/scores.shared";
import { ROLE_CHOICES, ConfigStore } from "../staff-access/staff-access.shared";
import { FIELDS, KIND_LABEL, guessMapping, nameKey, phoneKey, readAmount, readDate, readMark, readPhone, type Kind } from "./import.fields";
import { issuePastCards } from "./past-cards";
import { safeCell } from "../../../../src/lib/domain/spreadsheet-safe";

/**
 * A school bringing its own records in: students and their guardians, guardians, or staff.
 *
 * Upload → say which column is which → every row is checked → the person reads what would land and what is left out →
 * a named officer approves → everything is written in one transaction → a reconciliation says what happened → sign-off.
 * Nothing touches the school's records before approval, and until sign-off the whole import can be taken back.
 */

const MAX_ROWS = 2000;
const MAX_BYTES = 1_500_000;
const VISIBILITY = ["Results and report cards", "Attendance", "Fee amounts", "Announcements"];

type State = "UPLOADED" | "CHECKED" | "AWAITING_APPROVAL" | "IMPORTED" | "SIGNED_OFF" | "ROLLED_BACK";
type Finding = { row: number; name: string; status: "ready" | "problem" | "duplicate"; notes: string[] };
type Landing = Record<string, string>;
type Summary = { total: number; ready: number; problem: number; duplicate: number; newGuardians: number; linkedGuardians: number };
type Created = { students: string[]; guardians: string[]; links: Array<{ studentId: string; guardianId: string }>; users: string[]; staff: string[]; attendance?: string[]; invoices?: string[]; results?: string[]; sheets?: string[]; cards?: string[] };
type Reconciliation = { fileRows: number; imported: number; leftOut: Finding[]; newGuardians: number; linkedGuardians: number; issued: Array<{ row: number; name: string; number: string }>; groups: Array<[string, number]> };
type Batch = {
  kind: Kind; fileName: string; headers: string[]; rows: string[][]; mapping: Record<string, string>; state: State;
  uploadedById: string; uploadedBy: string; uploadedAt: string;
  findings?: Finding[]; summary?: Summary; submittedById?: string; submittedBy?: string; submittedAt?: string;
  approvedBy?: string; approvedAt?: string; approvalNote?: string; created?: Created; reconciliation?: Reconciliation;
  signedOffBy?: string; signedOffAt?: string; rolledBackBy?: string; rolledBackAt?: string; rollbackReason?: string;
};

export type Area = "people" | "staff" | "history";
const KINDS: Record<Area, Kind[]> = { people: ["students", "guardians"], staff: ["staff"], history: ["attendance", "fees", "results"] };

type StudentPlan = { row: number; name: string; firstName: string; middleName: string | null; lastName: string; gender: "MALE" | "FEMALE"; dob: Date; classId: string; arm: string; adm: string | null; admitted: Date; previousSchool: string | null; nationality: string; stateOfOrigin: string | null; address: string | null; guardian: { id: string | null; key: string; firstName: string; lastName: string; phone: string; email: string | null; relation: string } };
type GuardianPlan = { row: number; name: string; id: string | null; firstName: string; lastName: string; phone: string; email: string | null; relation: string; occupation: string | null; address: string | null; children: string[] };
type StaffPlan = { row: number; name: string; firstName: string; lastName: string; email: string; phone: string; roleLabel: string; role: UserRole; staffNo: string | null; departmentId: string | null; gender: "MALE" | "FEMALE" | null; employment: string; qualification: string | null; startDate: Date };
type AttendancePlan = { row: number; name: string; studentId: string; classId: string; termId: string; termName: string; date: Date; status: "PRESENT" | "ABSENT" | "LATE" | "EXCUSED"; reason: string | null };
type FeePlan = { row: number; name: string; studentId: string; classId: string | null; sessionId: string | null; termId: string | null; amount: number; description: string; dueOn: Date };
type ResultPlan = { row: number; name: string; studentId: string; classId: string; className: string; termId: string; sessionId: string | null; termName: string; sessionLabel: string; subjectId: string; subject: string; total: number; grade: string; remark: string | null };
type Analysis = { findings: Finding[]; students: StudentPlan[]; guardians: GuardianPlan[]; staff: StaffPlan[]; attendance: AttendancePlan[]; fees: FeePlan[]; results: ResultPlan[]; summary: Summary };

const store = (schoolId: string) => new ConfigStore(schoolId, "bulk-import");
const title = (value: string) => value.trim().replace(/\s+/g, " ");
const gender = (value: string) => (/^(m|male|boy)$/i.test(value.trim()) ? "MALE" : /^(f|female|girl)$/i.test(value.trim()) ? "FEMALE" : null);
const squashArm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
const MARKS: Record<string, "PRESENT" | "ABSENT" | "LATE" | "EXCUSED"> = { p: "PRESENT", present: "PRESENT", a: "ABSENT", absent: "ABSENT", l: "LATE", late: "LATE", e: "EXCUSED", excused: "EXCUSED" };
const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const naira = (value: number) => `₦${value.toLocaleString("en-NG", { minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: 2 })}`;

@Injectable()
export class SchoolImportService {
  private async actor(session: SessionPayload) {
    const user = await prisma.user.findUnique({ where: { id: session.userId }, select: { firstName: true, lastName: true } });
    return `${user?.firstName ?? ""} ${user?.lastName ?? ""}`.trim() || "Someone";
  }

  private async audit(session: SessionPayload, action: AuditAction, id: string, summary: string, extra: Record<string, unknown> = {}) {
    await prisma.auditLog.create({ data: { schoolId: session.schoolId, actorId: session.userId, action, entityType: "BulkImport", entityId: id, metadata: { summary, ...extra } as Prisma.InputJsonValue } });
  }

  /** Who may approve an import: the people answerable for the school's records. */
  private officer(role: string) {
    return isOwnerRole(role) || isPlatformRole(role as never) || role === "PRINCIPAL" || role === "HEAD_TEACHER";
  }

  private async load(session: SessionPayload, area: Area, id: string) {
    const row = await store(session.schoolId).get<Batch>(id);
    if (!row || !KINDS[area].includes(row.data.kind)) throw new NotFoundException("That import is not on this school's list.");
    return row.data;
  }

  private async save(session: SessionPayload, id: string, batch: Batch) {
    await store(session.schoolId).put(id, id, batch);
  }

  /* ───────────────────────── the template ───────────────────────── */

  async template(session: SessionPayload, kind: Kind) {
    if (!FIELDS[kind]) throw new BadRequestException("Choose what you are bringing in.");
    const fields = FIELDS[kind];
    const help: Cell[][] = [["Column", "Needed", "What to put"], ...fields.map((field): Cell[] => [field.label, field.required ? "Yes" : "No", field.hint])];
    if (kind === "students") {
      const rooms = await prisma.classRoom.findMany({ where: { schoolId: session.schoolId, deletedAt: null, isActive: true }, include: { classLevel: true }, orderBy: [{ classLevel: { order: "asc" } }, { name: "asc" }, { arm: "asc" }] });
      help.push([""], ["Class arms at this school"], ...rooms.map((room): Cell[] => [armName(room)]));
    }
    if (kind === "staff") {
      const departments = await prisma.department.findMany({ where: { schoolId: session.schoolId }, orderBy: { name: "asc" } });
      help.push([""], ["Roles"], ...Object.keys(ROLE_CHOICES).map((role): Cell[] => [role]), [""], ["Departments at this school"], ...departments.map((department): Cell[] => [department.name]));
    }
    if (kind === "attendance") {
      const terms = await prisma.term.findMany({ where: { schoolId: session.schoolId }, orderBy: { startDate: "asc" } });
      help.push([""], ["Terms the school has set up (a date must fall inside one)"], ...terms.map((term): Cell[] => [`${term.name}: ${term.startDate.toISOString().slice(0, 10)} to ${term.endDate.toISOString().slice(0, 10)}`]));
    }
    if (kind === "results") {
      const [terms, subjects] = await Promise.all([
        prisma.term.findMany({ where: { schoolId: session.schoolId }, include: { academicSession: { select: { name: true } } }, orderBy: { startDate: "asc" } }),
        prisma.subject.findMany({ where: { schoolId: session.schoolId, deletedAt: null, isActive: true }, orderBy: { name: "asc" } }),
      ]);
      help.push([""], ["Terms the school has set up"], ...terms.map((term): Cell[] => [`${term.name} · ${term.academicSession?.name ?? ""}`]), [""], ["Subjects at this school"], ...subjects.map((subject): Cell[] => [subject.name]));
    }
    return {
      fileName: `${kind}-import-template.xlsx`,
      bytes: writeWorkbook([{ name: KIND_LABEL[kind], rows: [fields.map((field) => field.label)], widths: fields.map(() => 22) }, { name: "How to fill it", rows: help, widths: [30, 10, 70] }]),
    };
  }

  /* ───────────────────────── reading ───────────────────────── */

  private view(session: SessionPayload, id: string, batch: Batch) {
    const { rows, created: _created, ...rest } = batch;
    void _created;
    return { id, ...rest, fields: FIELDS[batch.kind], rowCount: batch.summary?.total ?? rows.length, sample: rows.slice(0, 3), mayApprove: this.officer(session.role), yours: batch.submittedById === session.userId };
  }

  async list(session: SessionPayload, area: Area) {
    const rows = await store(session.schoolId).list<Batch>();
    return {
      kinds: KINDS[area].map((kind) => ({ kind, label: KIND_LABEL[kind] })),
      batches: rows.filter((row) => KINDS[area].includes(row.data.kind)).sort((a, b) => b.data.uploadedAt.localeCompare(a.data.uploadedAt)).slice(0, 20)
        .map((row) => ({ id: row.code ?? row.id, kind: row.data.kind, label: KIND_LABEL[row.data.kind], fileName: row.data.fileName, state: row.data.state, rows: row.data.summary?.total ?? row.data.rows.length, imported: row.data.reconciliation?.imported ?? null, uploadedBy: row.data.uploadedBy, uploadedAt: row.data.uploadedAt })),
      mayApprove: this.officer(session.role),
    };
  }

  async one(session: SessionPayload, area: Area, id: string) {
    return this.view(session, id, await this.load(session, area, id));
  }

  async upload(session: SessionPayload, area: Area, body: unknown) {
    const input = z.object({ kind: z.string(), name: z.string().trim().min(1), file: z.string().min(10, "Choose a file.") }).parse(body);
    const kind = input.kind as Kind;
    if (!KINDS[area].includes(kind)) throw new BadRequestException("Choose what you are bringing in.");
    // Children's records are not brought onto the platform for a school that has not accepted the data processing agreement. (Demo environments are exempt.)
    if (!env.DEMO_MODE) {
      const school = await prisma.school.findUnique({ where: { id: session.schoolId }, select: { dpaStatus: true } });
      if (school?.dpaStatus !== "SIGNED") throw new BadRequestException("Accept the data processing agreement before bringing in records. The Proprietor accepts it from the school's Subscription & billing page.");
    }
    const bytes = Buffer.from(input.file.replace(/^data:[^,]*,/, ""), "base64");
    if (!bytes.length) throw new BadRequestException("That file is empty.");
    if (bytes.length > MAX_BYTES) throw new BadRequestException("That file is larger than 1.5 MB. Split it into smaller files.");
    let cells: Cell[][];
    try {
      cells = readSpreadsheet(bytes);
    } catch (cause) {
      throw new BadRequestException(cause instanceof Error ? cause.message : "That file could not be read. Save it as .xlsx or CSV.");
    }
    const text = cells.map((row) => row.map((cell) => (cell === null || cell === undefined ? "" : String(cell).trim())));
    const filled = text.filter((row) => row.some(Boolean));
    const [headers, ...rows] = filled;
    if (!headers || !rows.length) throw new BadRequestException("The file needs a row of column names and at least one record under it.");
    if (rows.length > MAX_ROWS) throw new BadRequestException(`One file carries at most ${MAX_ROWS.toLocaleString("en-NG")} records. Split it.`);
    const names = headers.map((header, index) => header || `Column ${index + 1}`);
    const id = `imp-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
    const batch: Batch = { kind, fileName: input.name, headers: names, rows: rows.map((row) => names.map((_, index) => row[index] ?? "")), mapping: guessMapping(kind, names), state: "UPLOADED", uploadedById: session.userId, uploadedBy: await this.actor(session), uploadedAt: new Date().toISOString() };
    await this.save(session, id, batch);
    await this.audit(session, AuditAction.CREATE, id, `${KIND_LABEL[kind]} file uploaded for import · ${input.name} · ${rows.length} rows`);
    return this.view(session, id, batch);
  }

  /* ───────────────────────── checking ───────────────────────── */

  private async analyse(session: SessionPayload, batch: Batch): Promise<Analysis> {
    const schoolId = session.schoolId;
    const columns = new Map(Object.entries(batch.mapping).map(([key, header]) => [key, batch.headers.indexOf(header)]));
    const read = (row: string[], key: string) => { const at = columns.get(key); return at === undefined || at < 0 ? "" : (row[at] ?? "").trim(); };
    const rule = await phoneRuleFor(schoolId);
    const analysis: Analysis = { findings: [], students: [], guardians: [], staff: [], attendance: [], fees: [], results: [], summary: { total: batch.rows.length, ready: 0, problem: 0, duplicate: 0, newGuardians: 0, linkedGuardians: 0 } };
    const finding = (row: number, name: string, problems: string[], duplicates: string[], warnings: string[]) => {
      const status = problems.length ? "problem" : duplicates.length ? "duplicate" : "ready";
      analysis.findings.push({ row, name: name || "(no name)", status, notes: [...problems, ...duplicates, ...warnings] });
      return status === "ready";
    };
    const missing = (row: string[]) => FIELDS[batch.kind].filter((field) => field.required && !read(row, field.key)).map((field) => `${field.label} is blank.`);
    const guardiansNow = batch.kind === "staff" || batch.kind === "attendance" || batch.kind === "fees" || batch.kind === "results" ? [] : await prisma.guardian.findMany({ where: { schoolId, mergedIntoId: null }, select: { id: true, firstName: true, lastName: true, phone: true } });
    const byPhone = new Map<string, typeof guardiansNow>();
    for (const guardian of guardiansNow) { const key = phoneKey(guardian.phone); if (key) byPhone.set(key, [...(byPhone.get(key) ?? []), guardian]); }

    if (batch.kind === "students") {
      const [rooms, existing] = await Promise.all([
        prisma.classRoom.findMany({ where: { schoolId, deletedAt: null, isActive: true }, include: { _count: { select: { students: { where: { status: "ACTIVE" } } } } } }),
        prisma.student.findMany({ where: { schoolId }, select: { firstName: true, lastName: true, dateOfBirth: true, admissionNumber: true, status: true, guardians: { select: { guardian: { select: { phone: true } } } } } }),
      ]);
      const arms = new Map(rooms.map((room) => [squashArm(armName(room)), room]));
      const seats = new Map(rooms.map((room) => [room.id, Math.max(0, room.capacity - room._count.students)]));
      const admissions = new Set(existing.map((student) => student.admissionNumber.toLowerCase()));
      const namesakes = new Map<string, typeof existing>();
      for (const student of existing) { const key = nameKey(student.firstName, student.lastName); namesakes.set(key, [...(namesakes.get(key) ?? []), student]); }
      const inFile = new Map<string, number>();
      const admInFile = new Map<string, number>();
      const guardianInFile = new Map<string, { name: string; row: number }>();

      batch.rows.forEach((cells, index) => {
        const line = index + 2; // the row number the person sees in their spreadsheet, under the headings
        const problems = missing(cells);
        const duplicates: string[] = [];
        const warnings: string[] = [];
        const firstName = title(read(cells, "firstName"));
        const lastName = title(read(cells, "lastName"));
        const sex = gender(read(cells, "gender"));
        if (read(cells, "gender") && !sex) problems.push(`Gender "${read(cells, "gender")}" is not Male or Female.`);
        const born = read(cells, "dob");
        const dob = born ? readDate(born) : null;
        if (born && !dob) problems.push(`Date of birth "${born}" is not a real date. Write day/month/year.`);
        if (dob) { const wrong = birthDateProblem(dob.toISOString().slice(0, 10), { min: 1, max: 25 }); if (wrong) problems.push(`Date of birth: ${wrong}`); }
        const joined = read(cells, "admitted");
        const admitted = joined ? readDate(joined) : new Date();
        if (joined && !admitted) problems.push(`Date admitted "${joined}" is not a real date.`);
        if (admitted && admitted.getTime() > Date.now()) problems.push("Date admitted is in the future.");
        if (admitted && dob && admitted.getTime() < dob.getTime()) problems.push("Date admitted is before the child was born.");
        const wanted = read(cells, "arm");
        const room = wanted ? arms.get(squashArm(wanted)) : undefined;
        if (wanted && !room) problems.push(`The school has no class arm called "${wanted}".`);

        const phone = readPhone(read(cells, "guardianPhone"));
        const wrongPhone = phone ? phoneProblem(phone, { ...rule, kind: "mobile" }) : null;
        if (wrongPhone) problems.push(`Guardian phone: ${wrongPhone}`);
        const email = read(cells, "guardianEmail").toLowerCase();
        const wrongEmail = email ? emailProblem(email) : null;
        if (wrongEmail) problems.push(`Guardian email: ${wrongEmail}`);
        const gFirst = title(read(cells, "guardianFirstName"));
        const gLast = title(read(cells, "guardianLastName"));

        const adm = read(cells, "adm") || null;
        if (adm) {
          if (admissions.has(adm.toLowerCase())) duplicates.push(`Admission number ${adm} already belongs to a child on record.`);
          const seen = admInFile.get(adm.toLowerCase());
          if (seen) duplicates.push(`Admission number ${adm} is also on row ${seen} of this file.`);
          else admInFile.set(adm.toLowerCase(), line);
        }
        if (firstName && lastName && dob) {
          const key = `${nameKey(firstName, lastName)}|${dob.toISOString().slice(0, 10)}`;
          const seen = inFile.get(key);
          if (seen) duplicates.push(`Same name and date of birth as row ${seen} of this file.`);
          else inFile.set(key, line);
          const match = (namesakes.get(nameKey(firstName, lastName)) ?? []).find((other) => other.dateOfBirth.toISOString().slice(0, 10) === dob.toISOString().slice(0, 10) || other.guardians.some((link) => phoneKey(link.guardian.phone) === phoneKey(phone) && phoneKey(phone)));
          if (match) duplicates.push(`Looks like ${match.firstName} ${match.lastName} (${match.admissionNumber}, ${match.status.toLowerCase()}), already on record.`);
        }

        // One mobile number is one guardian. A number that could mean two people cannot be resolved, so the row waits.
        let guardianId: string | null = null;
        const key = phoneKey(phone);
        if (key && gFirst && gLast) {
          const held = byPhone.get(key) ?? [];
          const same = held.filter((guardian) => guardian.lastName.toLowerCase() === gLast.toLowerCase() || guardian.firstName.toLowerCase() === gFirst.toLowerCase());
          if (held.length && same.length === 1) { guardianId = same[0]!.id; warnings.push(`Linked to ${same[0]!.firstName} ${same[0]!.lastName}, already on record with this number.`); }
          else if (held.length) problems.push(`Guardian cannot be resolved: ${phone} is already on record for ${held.map((guardian) => `${guardian.firstName} ${guardian.lastName}`).join(" and ")}.`);
          const earlier = guardianInFile.get(key);
          if (earlier && earlier.name !== nameKey(gFirst, gLast)) problems.push(`Guardian cannot be resolved: row ${earlier.row} gives the same number to a different name.`);
          else if (!earlier) guardianInFile.set(key, { name: nameKey(gFirst, gLast), row: line });
        }

        if (!problems.length && !duplicates.length && room) {
          const left = seats.get(room.id) ?? 0;
          if (left <= 0) problems.push(`${armName(room)} is full (capacity ${room.capacity}).`);
          else seats.set(room.id, left - 1);
        }

        if (finding(line, `${firstName} ${lastName}`.trim(), problems, duplicates, warnings) && dob && room && sex && admitted) {
          analysis.students.push({ row: line, name: `${firstName} ${lastName}`, firstName, middleName: title(read(cells, "middleName")) || null, lastName, gender: sex, dob, classId: room.id, arm: armName(room), adm, admitted, previousSchool: read(cells, "previousSchool") || null, nationality: read(cells, "nationality"), stateOfOrigin: read(cells, "stateOfOrigin") || null, address: read(cells, "address") || null, guardian: { id: guardianId, key, firstName: gFirst, lastName: gLast, phone, email: email || null, relation: read(cells, "relation") || "Guardian" } });
        }
      });
      const ids = new Set(analysis.students.map((plan) => plan.guardian.id).filter(Boolean));
      analysis.summary.linkedGuardians = ids.size;
      analysis.summary.newGuardians = new Set(analysis.students.filter((plan) => !plan.guardian.id).map((plan) => plan.guardian.key)).size;
    }

    if (batch.kind === "guardians") {
      const students = await prisma.student.findMany({ where: { schoolId }, select: { id: true, admissionNumber: true, guardians: { select: { guardianId: true } } } });
      const byAdm = new Map(students.map((student) => [student.admissionNumber.toLowerCase(), student]));
      const seenPhone = new Map<string, number>();
      batch.rows.forEach((cells, index) => {
        const line = index + 2;
        const problems = missing(cells);
        const duplicates: string[] = [];
        const warnings: string[] = [];
        const firstName = title(read(cells, "firstName"));
        const lastName = title(read(cells, "lastName"));
        const phone = readPhone(read(cells, "phone"));
        const wrongPhone = phone ? phoneProblem(phone, { ...rule, kind: "mobile" }) : null;
        if (wrongPhone) problems.push(`Phone: ${wrongPhone}`);
        const email = read(cells, "email").toLowerCase();
        const wrongEmail = email ? emailProblem(email) : null;
        if (wrongEmail) problems.push(`Email: ${wrongEmail}`);
        const asked = read(cells, "children").split(/[;,|]+/).map((value) => value.trim()).filter(Boolean);
        const children = asked.map((adm) => byAdm.get(adm.toLowerCase())).filter((child): child is (typeof students)[number] => Boolean(child));
        const unknown = asked.filter((adm) => !byAdm.has(adm.toLowerCase()));
        if (unknown.length) problems.push(`No child on record has admission number ${unknown.join(", ")}.`);
        const key = phoneKey(phone);
        let id: string | null = null;
        if (key) {
          const seen = seenPhone.get(key);
          if (seen) duplicates.push(`Same phone number as row ${seen} of this file.`);
          else seenPhone.set(key, line);
          const held = byPhone.get(key) ?? [];
          const same = held.filter((guardian) => guardian.lastName.toLowerCase() === lastName.toLowerCase() || guardian.firstName.toLowerCase() === firstName.toLowerCase());
          if (held.length && same.length === 1) {
            id = same[0]!.id;
            if (children.length && children.every((child) => child.guardians.some((link) => link.guardianId === id))) duplicates.push(`${same[0]!.firstName} ${same[0]!.lastName} is already on record with these children.`);
            else warnings.push(`Already on record: only the new children are linked to ${same[0]!.firstName} ${same[0]!.lastName}.`);
          } else if (held.length) problems.push(`Guardian cannot be resolved: ${phone} is already on record for ${held.map((guardian) => `${guardian.firstName} ${guardian.lastName}`).join(" and ")}.`);
        }
        if (finding(line, `${firstName} ${lastName}`.trim(), problems, duplicates, warnings) && children.length) {
          analysis.guardians.push({ row: line, name: `${firstName} ${lastName}`, id, firstName, lastName, phone, email: email || null, relation: read(cells, "relation") || "Guardian", occupation: read(cells, "occupation") || null, address: read(cells, "address") || null, children: children.map((child) => child.id) });
        }
      });
      analysis.summary.newGuardians = analysis.guardians.filter((plan) => !plan.id).length;
      analysis.summary.linkedGuardians = analysis.guardians.filter((plan) => plan.id).length;
    }

    if (batch.kind === "staff") {
      const emails = batch.rows.map((cells) => read(cells, "email").toLowerCase()).filter(Boolean);
      const [taken, numbers, departments] = await Promise.all([
        prisma.user.findMany({ where: { email: { in: emails } }, select: { email: true } }),
        prisma.staffProfile.findMany({ where: { schoolId }, select: { employeeNo: true } }),
        prisma.department.findMany({ where: { schoolId } }),
      ]);
      const held = new Set(taken.map((user) => user.email.toLowerCase()));
      const staffNumbers = new Set(numbers.map((row) => row.employeeNo.toLowerCase()));
      const roles = new Map(Object.keys(ROLE_CHOICES).map((label) => [squashArm(label), label]));
      const emailInFile = new Map<string, number>();
      const numberInFile = new Map<string, number>();
      batch.rows.forEach((cells, index) => {
        const line = index + 2;
        const problems = missing(cells);
        const duplicates: string[] = [];
        const warnings: string[] = [];
        const firstName = title(read(cells, "firstName"));
        const lastName = title(read(cells, "lastName"));
        const email = read(cells, "email").toLowerCase();
        const wrongEmail = email ? emailProblem(email) : null;
        if (wrongEmail) problems.push(`Work email: ${wrongEmail}`);
        const phone = readPhone(read(cells, "phone"));
        const wrongPhone = phone ? phoneProblem(phone, { ...rule, kind: "mobile" }) : null;
        if (wrongPhone) problems.push(`Phone: ${wrongPhone}`);
        const label = roles.get(squashArm(read(cells, "role")));
        if (read(cells, "role") && !label) problems.push(`"${read(cells, "role")}" is not a role the school offers.`);
        const role = label ? ROLE_CHOICES[label]! : null;
        if (role && !isPlatformRole(session.role as never) && !canAssignRole(session.role as never, role as never)) problems.push(`You cannot create a ${label}: it is equal to or above your own authority.`);
        if (email) {
          if (held.has(email)) duplicates.push(`${email} already has an account.`);
          const seen = emailInFile.get(email);
          if (seen) duplicates.push(`Same email as row ${seen} of this file.`);
          else emailInFile.set(email, line);
        }
        const staffNo = read(cells, "staffNo") || null;
        if (staffNo) {
          if (staffNumbers.has(staffNo.toLowerCase())) duplicates.push(`Staff number ${staffNo} is already taken.`);
          const seen = numberInFile.get(staffNo.toLowerCase());
          if (seen) duplicates.push(`Staff number ${staffNo} is also on row ${seen} of this file.`);
          else numberInFile.set(staffNo.toLowerCase(), line);
        }
        const departmentName = read(cells, "department");
        const department = departmentName ? departments.find((entry) => entry.name.toLowerCase() === departmentName.toLowerCase()) : undefined;
        if (departmentName && !department) warnings.push(`No department called "${departmentName}": they are added without one.`);
        const joined = read(cells, "startDate");
        const startDate = joined ? readDate(joined) : new Date();
        if (joined && !startDate) problems.push(`Date employed "${joined}" is not a real date.`);
        if (finding(line, `${firstName} ${lastName}`.trim(), problems, duplicates, warnings) && role && label && startDate) {
          analysis.staff.push({ row: line, name: `${firstName} ${lastName}`, firstName, lastName, email, phone, roleLabel: label, role, staffNo, departmentId: department?.id ?? null, gender: gender(read(cells, "gender")), employment: read(cells, "employment") || "Full time", qualification: read(cells, "qualification") || null, startDate });
        }
      });
    }

    if (batch.kind === "attendance" || batch.kind === "fees") {
      const [children, terms] = await Promise.all([
        prisma.student.findMany({ where: { schoolId, admissionNumber: { in: batch.rows.map((cells) => read(cells, "adm")).filter(Boolean), mode: "insensitive" } }, select: { id: true, firstName: true, lastName: true, admissionNumber: true, status: true, currentClassId: true } }),
        prisma.term.findMany({ where: { schoolId }, select: { id: true, name: true, startDate: true, endDate: true, isCurrent: true, academicSessionId: true } }),
      ]);
      const byAdm = new Map(children.map((child) => [child.admissionNumber.toLowerCase(), child]));
      const current = terms.find((term) => term.isCurrent) ?? null;
      const today = new Date();
      if (batch.kind === "attendance") {
        const marked = await prisma.studentAttendance.findMany({ where: { schoolId, studentId: { in: children.map((child) => child.id) }, subjectId: null }, select: { studentId: true, date: true } });
        const held = new Set(marked.map((mark) => `${mark.studentId}|${dayOf(mark.date)}`));
        const inFile = new Map<string, number>();
        batch.rows.forEach((cells, index) => {
          const line = index + 2;
          const problems = missing(cells);
          const duplicates: string[] = [];
          const warnings: string[] = [];
          const child = byAdm.get(read(cells, "adm").toLowerCase());
          if (read(cells, "adm") && !child) problems.push(`No child on the register has admission number ${read(cells, "adm")}. Import the children first.`);
          if (child && child.status !== "ACTIVE") problems.push(`${child.firstName} ${child.lastName} is ${child.status.toLowerCase()}, not an enrolled child.`);
          if (child && !child.currentClassId) problems.push(`${child.firstName} ${child.lastName} is not placed in a class.`);
          const raw = read(cells, "date");
          const date = raw ? readDate(raw) : null;
          if (raw && !date) problems.push(`Date "${raw}" is not a real date. Write day/month/year.`);
          if (date && date.getTime() > today.getTime()) problems.push("Date is in the future.");
          const term = date ? terms.find((entry) => dayOf(entry.startDate) <= dayOf(date) && dayOf(date) <= dayOf(entry.endDate)) : undefined;
          if (date && !term) problems.push(`${dayOf(date)} is not inside any term the school has set up. Add the past term under Class & Timetable first.`);
          const mark = MARKS[read(cells, "status").toLowerCase()];
          if (read(cells, "status") && !mark) problems.push(`Status "${read(cells, "status")}" is not Present, Absent, Late or Excused.`);
          if (child && date) {
            const key = `${child.id}|${dayOf(date)}`;
            if (held.has(key)) duplicates.push(`${child.firstName} ${child.lastName} already has a mark for ${dayOf(date)}.`);
            const seen = inFile.get(key);
            if (seen) duplicates.push(`Same child and day as row ${seen} of this file.`);
            else if (!problems.length) inFile.set(key, line);
          }
          const name = child ? `${child.firstName} ${child.lastName}` : read(cells, "adm");
          if (finding(line, name, problems, duplicates, warnings) && child && child.currentClassId && date && term && mark) {
            analysis.attendance.push({ row: line, name, studentId: child.id, classId: child.currentClassId, termId: term.id, termName: term.name, date, status: mark, reason: read(cells, "reason") || null });
          }
        });
      } else {
        const sessionRow = await prisma.academicSession.findFirst({ where: { schoolId, isCurrent: true }, select: { id: true } });
        const earlier = await prisma.invoice.findMany({ where: { schoolId, studentId: { in: children.map((child) => child.id) }, feeStructureId: null, status: { not: "VOID" }, items: { some: { feeItemId: null, description: { startsWith: "Balance brought forward" } } } }, select: { studentId: true } });
        const held = new Set(earlier.map((invoice) => invoice.studentId));
        const inFile = new Map<string, number>();
        batch.rows.forEach((cells, index) => {
          const line = index + 2;
          const problems = missing(cells);
          const duplicates: string[] = [];
          const warnings: string[] = [];
          const child = byAdm.get(read(cells, "adm").toLowerCase());
          if (read(cells, "adm") && !child) problems.push(`No child on the register has admission number ${read(cells, "adm")}. Import the children first.`);
          if (child && child.status !== "ACTIVE") problems.push(`${child.firstName} ${child.lastName} is ${child.status.toLowerCase()}, not an enrolled child.`);
          const owed = read(cells, "amount");
          const amount = owed ? readAmount(owed) : null;
          if (owed && amount === null) problems.push(`Amount owed "${owed}" is not a sum of naira above zero.`);
          const dueRaw = read(cells, "due");
          const dueOn = dueRaw ? readDate(dueRaw) : today;
          if (dueRaw && !dueOn) problems.push(`Due date "${dueRaw}" is not a real date.`);
          if (child) {
            if (held.has(child.id)) duplicates.push(`${child.firstName} ${child.lastName} already has a balance brought forward on record.`);
            const seen = inFile.get(child.id);
            if (seen) duplicates.push(`Same child as row ${seen} of this file: one balance for each child.`);
            else if (!problems.length) inFile.set(child.id, line);
          }
          if (!current) warnings.push("The school has no current term, so the invoice is not attached to one.");
          const name = child ? `${child.firstName} ${child.lastName}` : read(cells, "adm");
          if (finding(line, name, problems, duplicates, warnings) && child && amount !== null && dueOn) {
            analysis.fees.push({ row: line, name, studentId: child.id, classId: child.currentClassId, sessionId: current?.academicSessionId ?? sessionRow?.id ?? null, termId: current?.id ?? null, amount, description: read(cells, "description") ? `Balance brought forward · ${read(cells, "description")}` : "Balance brought forward", dueOn });
          }
        });
      }
    }

    if (batch.kind === "results") {
      const [children, terms, rooms, subjects, bandInfo] = await Promise.all([
        prisma.student.findMany({ where: { schoolId, admissionNumber: { in: batch.rows.map((cells) => read(cells, "adm")).filter(Boolean), mode: "insensitive" } }, select: { id: true, firstName: true, lastName: true, admissionNumber: true, status: true, currentClassId: true } }),
        prisma.term.findMany({ where: { schoolId }, select: { id: true, name: true, startDate: true, academicSessionId: true, academicSession: { select: { name: true } } } }),
        prisma.classRoom.findMany({ where: { schoolId, deletedAt: null }, select: { id: true, name: true, arm: true } }),
        prisma.subject.findMany({ where: { schoolId, deletedAt: null, isActive: true }, select: { id: true, name: true, code: true } }),
        loadBands(schoolId),
      ]);
      const byAdm = new Map(children.map((child) => [child.admissionNumber.toLowerCase(), child]));
      const roomOf = new Map<string, (typeof rooms)[number]>();
      for (const room of rooms) { roomOf.set(squashArm(armName(room)), room); roomOf.set(room.id, room); }
      const subjectOf = new Map<string, (typeof subjects)[number]>();
      for (const subject of subjects) { subjectOf.set(squashArm(subject.name), subject); if (subject.code) subjectOf.set(squashArm(subject.code), subject); }
      const [held, live] = await Promise.all([
        prisma.seniorSecondaryResultArchive.findMany({ where: { schoolId, studentId: { in: children.map((child) => child.id) } }, select: { studentId: true, termId: true, subjectId: true } }),
        prisma.scoreEntry.findMany({ where: { schoolId, studentId: { in: children.map((child) => child.id) } }, select: { studentId: true, subjectId: true, resultSheet: { select: { termId: true } } }, distinct: ["studentId", "subjectId", "resultSheetId"] }),
      ]);
      const archived = new Set(held.map((row) => `${row.studentId}|${row.termId}|${row.subjectId}`));
      const scored = new Set(live.map((row) => `${row.studentId}|${row.resultSheet.termId}|${row.subjectId}`));
      const inFile = new Map<string, number>();
      const today = new Date();
      batch.rows.forEach((cells, index) => {
        const line = index + 2;
        const problems = missing(cells);
        const duplicates: string[] = [];
        const warnings: string[] = [];
        const child = byAdm.get(read(cells, "adm").toLowerCase());
        if (read(cells, "adm") && !child) problems.push(`No child on the register has admission number ${read(cells, "adm")}. Import the children first.`);
        if (child && child.status !== "ACTIVE") problems.push(`${child.firstName} ${child.lastName} is ${child.status.toLowerCase()}, not an enrolled child.`);
        // The term: its name, and its session where the name alone is not enough.
        const termText = read(cells, "term");
        const sessionText = read(cells, "session");
        const sameName = termText ? terms.filter((entry) => squashArm(entry.name) === squashArm(termText)) : [];
        const matches = sessionText ? sameName.filter((entry) => squashArm(entry.academicSession?.name ?? "") === squashArm(sessionText)) : sameName;
        let term = matches.length === 1 ? matches[0] : undefined;
        if (termText && !sameName.length) problems.push(`The school has no term called "${termText}". Add the past term under Class & Timetable first.`);
        else if (termText && sessionText && !matches.length) problems.push(`The school has no "${termText}" in session ${sessionText}. Add the past term under Class & Timetable first.`);
        else if (termText && matches.length > 1) problems.push(`"${termText}" is in more than one session. Say which in the Session column.`);
        else if (term && term.startDate.getTime() > today.getTime()) { problems.push(`${term.name} ${term.academicSession?.name ?? ""} has not begun, so it has no results yet.`.replace("  ", " ")); term = undefined; }
        const classText = read(cells, "class");
        const room = classText ? roomOf.get(squashArm(classText)) : child?.currentClassId ? roomOf.get(child.currentClassId) : undefined;
        if (classText && !room) problems.push(`The school has no class called "${classText}".`);
        else if (!classText && child && !room) problems.push(`${child.firstName} ${child.lastName} is not placed in a class: name the class they were in.`);
        const subjectText = read(cells, "subject");
        const subject = subjectText ? subjectOf.get(squashArm(subjectText)) : undefined;
        if (subjectText && !subject) problems.push(`"${subjectText}" is not a subject the school offers. Add it under School Configuration first.`);
        const totalText = read(cells, "total");
        const total = totalText ? readMark(totalText) : null;
        if (totalText && total === null) problems.push(`Total score "${totalText}" is not a mark from 0 to 100.`);
        if (child && term && subject) {
          const key = `${child.id}|${term.id}|${subject.id}`;
          if (archived.has(key)) duplicates.push(`${child.firstName} ${child.lastName} already has ${subject.name} for ${term.name} on record from an earlier import.`);
          if (scored.has(key)) duplicates.push(`${child.firstName} ${child.lastName} already has ${subject.name} scores entered in ${term.name}.`);
          const seen = inFile.get(key);
          if (seen) duplicates.push(`Same child, term and subject as row ${seen} of this file.`);
          else if (!problems.length) inFile.set(key, line);
        }
        const name = child ? `${child.firstName} ${child.lastName}` : read(cells, "adm");
        if (finding(line, name, problems, duplicates, warnings) && child && term && room && subject && total !== null) {
          const band = gradeOf(bandInfo.bands, total);
          analysis.results.push({ row: line, name, studentId: child.id, classId: room.id, className: armName(room), termId: term.id, sessionId: term.academicSessionId, termName: term.name, sessionLabel: term.academicSession?.name ?? "", subjectId: subject.id, subject: subject.name, total, grade: read(cells, "grade") || band?.label || "—", remark: read(cells, "remark") || null });
        }
      });
    }

    for (const entry of analysis.findings) analysis.summary[entry.status] += 1;
    return analysis;
  }

  /** What would land, in the person's words, before anyone approves it. */
  private preview(analysis: Analysis): Landing[] {
    const day = (date: Date) => date.toISOString().slice(0, 10);
    return [
      ...analysis.students.map((plan): Landing => ({ Row: String(plan.row), Name: plan.name, "Admission number": plan.adm ?? "Issued on import", Arm: plan.arm, "Date of birth": day(plan.dob), Guardian: `${plan.guardian.firstName} ${plan.guardian.lastName} · ${plan.guardian.phone}${plan.guardian.id ? " (on record)" : ""}` })),
      ...analysis.guardians.map((plan): Landing => ({ Row: String(plan.row), Name: plan.name, Phone: plan.phone, Record: plan.id ? "Already on record" : "New", Children: String(plan.children.length) })),
      ...analysis.staff.map((plan): Landing => ({ Row: String(plan.row), Name: plan.name, Role: plan.roleLabel, Email: plan.email, "Staff number": plan.staffNo ?? "Issued on import" })),
      ...analysis.attendance.map((plan): Landing => ({ Row: String(plan.row), Name: plan.name, Day: day(plan.date), Mark: plan.status.charAt(0) + plan.status.slice(1).toLowerCase(), Term: plan.termName })),
      ...analysis.fees.map((plan): Landing => ({ Row: String(plan.row), Name: plan.name, Owed: naira(plan.amount), For: plan.description, Due: day(plan.dueOn) })),
      ...analysis.results.map((plan): Landing => ({ Row: String(plan.row), Name: plan.name, Term: `${plan.termName} ${plan.sessionLabel}`.trim(), Class: plan.className, Subject: plan.subject, Total: String(plan.total), Grade: plan.grade })),
    ].slice(0, 100);
  }

  async check(session: SessionPayload, area: Area, id: string, body: unknown) {
    const batch = await this.load(session, area, id);
    if (!["UPLOADED", "CHECKED"].includes(batch.state)) throw new BadRequestException("This import is past checking. Discard it and upload the file again to change it.");
    const input = z.object({ mapping: z.record(z.string(), z.string()).optional() }).parse(body ?? {});
    if (input.mapping) batch.mapping = Object.fromEntries(Object.entries(input.mapping).filter(([key, header]) => FIELDS[batch.kind].some((field) => field.key === key) && batch.headers.includes(header)));
    const unmapped = FIELDS[batch.kind].filter((field) => field.required && !batch.mapping[field.key]);
    if (unmapped.length) throw new BadRequestException(`Say which column holds: ${unmapped.map((field) => field.label.toLowerCase()).join(", ")}.`);
    const analysis = await this.analyse(session, batch);
    batch.state = "CHECKED";
    batch.findings = analysis.findings;
    batch.summary = analysis.summary;
    await this.save(session, id, batch);
    return { ...this.view(session, id, batch), preview: this.preview(analysis) };
  }

  async submit(session: SessionPayload, area: Area, id: string) {
    const batch = await this.load(session, area, id);
    if (batch.state !== "CHECKED") throw new BadRequestException("Check the file first.");
    if (!batch.summary?.ready) throw new BadRequestException("No row is ready to import. Fix the file and upload it again.");
    batch.state = "AWAITING_APPROVAL";
    batch.submittedById = session.userId;
    batch.submittedBy = await this.actor(session);
    batch.submittedAt = new Date().toISOString();
    await this.save(session, id, batch);
    const officers = await prisma.user.findMany({ where: { schoolId: session.schoolId, isActive: true, deletedAt: null, role: { in: ["SCHOOL_OWNER", "PROPRIETOR", "PRINCIPAL", "HEAD_TEACHER"] }, id: { not: session.userId } }, select: { id: true } });
    if (officers.length) await prisma.notificationLog.createMany({ data: officers.map((officer) => ({ schoolId: session.schoolId, userId: officer.id, channel: "IN_APP" as const, title: `${KIND_LABEL[batch.kind]} import waiting for your approval`, body: `${batch.submittedBy} asks to import ${batch.summary!.ready} of ${batch.summary!.total} rows from ${batch.fileName}. Nothing is written until it is approved.`, status: "QUEUED", sentAt: new Date() })) });
    await this.audit(session, AuditAction.UPDATE, id, `Import sent for approval · ${batch.summary.ready} of ${batch.summary.total} rows`);
    return this.view(session, id, batch);
  }

  /* ───────────────────────── approval and writing ───────────────────────── */

  async approve(session: SessionPayload, area: Area, id: string) {
    const batch = await this.load(session, area, id);
    if (batch.state !== "AWAITING_APPROVAL") throw new BadRequestException("This import is not waiting for approval.");
    if (!this.officer(session.role)) throw new ForbiddenException("An import is approved by the Proprietor or the Principal.");
    let note = "";
    if (batch.submittedById === session.userId) {
      const others = await prisma.user.count({ where: { schoolId: session.schoolId, isActive: true, deletedAt: null, role: { in: ["SCHOOL_OWNER", "PROPRIETOR", "PRINCIPAL", "HEAD_TEACHER"] }, id: { not: session.userId } } });
      note = await assertMayDecideOwn(session.schoolId, others > 0, "You sent this import for approval");
    }
    // Checked again against today's records: what was approved is what the approver was shown, or nothing.
    const analysis = await this.analyse(session, batch);
    if (analysis.summary.ready !== batch.summary?.ready) {
      batch.state = "CHECKED";
      batch.findings = analysis.findings;
      batch.summary = analysis.summary;
      await this.save(session, id, batch);
      throw new BadRequestException("The school's records have changed since this was checked. Look at the report again and send it for approval once more.");
    }
    // Claimed before writing, so two clicks cannot import one file twice.
    const claimed = await prisma.configurationItem.updateMany({ where: { schoolId: session.schoolId, resource: "bulk-import", code: id, data: { path: ["state"], equals: "AWAITING_APPROVAL" } }, data: { data: { ...batch, state: "IMPORTED" } as unknown as Prisma.InputJsonValue } });
    if (!claimed.count) throw new BadRequestException("This import is already being written.");
    let written: { created: Created; reconciliation: Reconciliation };
    try {
      written = await this.write(session, batch, analysis);
    } catch (cause) {
      await this.save(session, id, batch);
      throw new BadRequestException(`Nothing was imported: ${cause instanceof Error ? cause.message.split("\n").filter(Boolean).pop() : "the records could not be written"}.`);
    }
    batch.state = "IMPORTED";
    batch.approvedBy = await this.actor(session);
    batch.approvedAt = new Date().toISOString();
    batch.approvalNote = note || undefined;
    batch.created = written.created;
    batch.reconciliation = written.reconciliation;
    await this.save(session, id, batch);
    await this.audit(session, AuditAction.APPROVE, id, `Import approved and written · ${written.reconciliation.imported} ${KIND_LABEL[batch.kind].toLowerCase()}${note ? ` · ${note}` : ""}`, { fileName: batch.fileName });
    return this.view(session, id, batch);
  }

  private async write(session: SessionPayload, batch: Batch, analysis: Analysis) {
    const schoolId = session.schoolId;
    const created: Created = { students: [], guardians: [], links: [], users: [], staff: [], attendance: [], invoices: [], results: [] };
    const issued: Reconciliation["issued"] = [];
    let keptOwn = 0;
    const school = await prisma.school.findUnique({ where: { id: schoolId }, select: { admissionPrefix: true, shortName: true, name: true } });
    const current = await prisma.academicSession.findFirst({ where: { schoolId, isCurrent: true }, select: { id: true } });
    const prefix = admissionPrefixFor(school ?? {});
    const year = new Date().getFullYear();

    await prisma.$transaction(async (tx) => {
      if (batch.kind === "students") {
        const taken = new Set((await tx.student.findMany({ where: { schoolId }, select: { admissionNumber: true } })).map((row) => row.admissionNumber));
        for (const plan of analysis.students) if (plan.adm) taken.add(plan.adm);
        const head = `${prefix}/${String(year).slice(-2)}/`;
        let next = [...taken].reduce((highest, value) => (value.startsWith(head) && /^\d+$/.test(value.slice(head.length)) ? Math.max(highest, Number(value.slice(head.length))) : highest), 0) + 1;
        const made = new Map<string, string>();
        for (const plan of analysis.students) {
          let number = plan.adm;
          if (!number) {
            while (taken.has(formatAdmission(prefix, year, next))) next += 1;
            number = formatAdmission(prefix, year, next);
            taken.add(number);
            issued.push({ row: plan.row, name: plan.name, number });
          }
          let guardianId = plan.guardian.id ?? made.get(plan.guardian.key) ?? null;
          if (!guardianId) {
            const guardian = await tx.guardian.create({ data: { schoolId, firstName: plan.guardian.firstName, lastName: plan.guardian.lastName, phone: plan.guardian.phone, email: plan.guardian.email, relationship: plan.guardian.relation } });
            guardianId = guardian.id;
            made.set(plan.guardian.key, guardianId);
            created.guardians.push(guardianId);
          }
          const student = await tx.student.create({ data: { schoolId, admissionNumber: number, firstName: plan.firstName, middleName: plan.middleName, lastName: plan.lastName, gender: plan.gender, dateOfBirth: plan.dob, admissionDate: plan.admitted, previousSchool: plan.previousSchool, nationality: plan.nationality, stateOfOrigin: plan.stateOfOrigin, address: plan.address, currentClassId: plan.classId, currentSessionId: current?.id ?? null, guardians: { create: { guardianId, isPrimary: true, relation: plan.guardian.relation, visibility: VISIBILITY } } } });
          created.students.push(student.id);
        }
      }
      if (batch.kind === "guardians") {
        for (const plan of analysis.guardians) {
          let guardianId = plan.id;
          if (!guardianId) {
            const guardian = await tx.guardian.create({ data: { schoolId, firstName: plan.firstName, lastName: plan.lastName, phone: plan.phone, email: plan.email, relationship: plan.relation, occupation: plan.occupation, address: plan.address } });
            guardianId = guardian.id;
            created.guardians.push(guardianId);
          }
          for (const studentId of plan.children) {
            if (await tx.studentGuardian.findFirst({ where: { studentId, guardianId } })) continue;
            const hasPrimary = await tx.studentGuardian.findFirst({ where: { studentId, isPrimary: true } });
            await tx.studentGuardian.create({ data: { studentId, guardianId, isPrimary: !hasPrimary, relation: plan.relation, visibility: VISIBILITY } });
            created.links.push({ studentId, guardianId });
          }
        }
      }
      if (batch.kind === "staff") {
        const numbers = (await tx.staffProfile.findMany({ where: { schoolId }, select: { employeeNo: true } })).map((row) => row.employeeNo);
        const taken = new Set([...numbers, ...analysis.staff.map((plan) => plan.staffNo).filter((value): value is string => Boolean(value))]);
        let next = [...taken].reduce((highest, value) => Math.max(highest, Number.parseInt(value.replace(/\D+/g, ""), 10) || 0), 0) + 1;
        for (const plan of analysis.staff) {
          let employeeNo = plan.staffNo;
          if (!employeeNo) {
            while (taken.has(`EMP-${String(next).padStart(3, "0")}`)) next += 1;
            employeeNo = `EMP-${String(next).padStart(3, "0")}`;
            taken.add(employeeNo);
            issued.push({ row: plan.row, name: plan.name, number: employeeNo });
          }
          // No password is typed or sent: each person sets their own from the link the school sends when it is ready.
          const user = await tx.user.create({ data: { schoolId, firstName: plan.firstName, lastName: plan.lastName, email: plan.email, phone: plan.phone, gender: plan.gender, role: plan.role, passwordHash: hashPassword(randomBytes(24).toString("hex")), passwordResetRequired: true, isActive: true, accountStatus: "ACTIVE", mfaEnabled: false } });
          const staff = await tx.staffProfile.create({ data: { schoolId, userId: user.id, employeeNo, designation: plan.roleLabel, staffType: getStaffTypeForRole(plan.role), departmentId: plan.departmentId, employmentType: plan.employment, qualification: plan.qualification, employmentDate: plan.startDate } });
          created.users.push(user.id);
          created.staff.push(staff.id);
        }
      }
      if (batch.kind === "attendance") {
        for (const plan of analysis.attendance) {
          // Marked in the name of whoever approved the import; a mark that predates registers has no clock time.
          const mark = await tx.studentAttendance.create({ data: { schoolId, studentId: plan.studentId, classId: plan.classId, termId: plan.termId, markedById: session.userId, date: plan.date, status: plan.status, reason: plan.reason, markedAt: null } });
          created.attendance!.push(mark.id);
        }
      }
      if (batch.kind === "fees") {
        const stamp = Date.now().toString(36).toUpperCase();
        let at = 0;
        for (const plan of analysis.fees) {
          at += 1;
          const overdue = dayOf(plan.dueOn) < dayOf(new Date());
          const invoice = await tx.invoice.create({
            data: {
              schoolId, studentId: plan.studentId, classId: plan.classId, academicSessionId: plan.sessionId, termId: plan.termId, createdById: session.userId,
              invoiceNumber: `INV-BF-${stamp}-${String(at).padStart(4, "0")}`, issuedOn: new Date(), dueOn: plan.dueOn,
              subtotal: plan.amount, discount: 0, fine: 0, total: plan.amount, balance: plan.amount, status: overdue ? "OVERDUE" : "ISSUED",
              items: { create: { description: plan.description, amount: plan.amount, quantity: 1 } },
            },
          });
          created.invoices!.push(invoice.id);
        }
      }
      if (batch.kind === "results") {
        for (const plan of analysis.results) {
          const row = await tx.seniorSecondaryResultArchive.create({ data: { schoolId, studentId: plan.studentId, academicSessionId: plan.sessionId, termId: plan.termId, classId: plan.classId, subjectId: plan.subjectId, sessionLabel: plan.sessionLabel, className: plan.className, subject: plan.subject, total: plan.total, grade: plan.grade, remark: plan.remark, data: { source: "import", importedBy: session.userId } } });
          created.results!.push(row.id);
        }
        // The marks are also put on each child's report card for that term, where the child has no result of their own for it.
        const past = await issuePastCards(tx, { schoolId, userId: session.userId, results: analysis.results });
        created.sheets = past.sheets;
        created.cards = past.cards;
        keptOwn = past.kept.length;
      }
    }, { timeout: 120_000, maxWait: 10_000 });

    // Counted back out of the records themselves, so the reconciliation is what is there and not what was meant.
    const imported = batch.kind === "students" ? await prisma.student.count({ where: { schoolId, id: { in: created.students } } })
      : batch.kind === "staff" ? await prisma.staffProfile.count({ where: { schoolId, id: { in: created.staff } } })
      : batch.kind === "attendance" ? await prisma.studentAttendance.count({ where: { schoolId, id: { in: created.attendance } } })
      : batch.kind === "fees" ? await prisma.invoice.count({ where: { schoolId, id: { in: created.invoices } } })
      : batch.kind === "results" ? await prisma.seniorSecondaryResultArchive.count({ where: { schoolId, id: { in: created.results } } })
      : analysis.guardians.length;
    const groups = new Map<string, number>();
    for (const plan of analysis.students) groups.set(plan.arm, (groups.get(plan.arm) ?? 0) + 1);
    for (const plan of analysis.staff) groups.set(plan.roleLabel, (groups.get(plan.roleLabel) ?? 0) + 1);
    for (const plan of analysis.attendance) groups.set(plan.termName, (groups.get(plan.termName) ?? 0) + 1);
    for (const plan of analysis.results) { const label = `${plan.termName} ${plan.sessionLabel}`.trim(); groups.set(label, (groups.get(label) ?? 0) + 1); }
    if (created.cards?.length) groups.set("Report cards issued for those terms", created.cards.length);
    if (keptOwn) groups.set("Terms that already had a result of their own, left as they were", keptOwn);
    if (analysis.fees.length) groups.set(`Owing ${naira(analysis.fees.reduce((sum, plan) => sum + plan.amount, 0))} in all`, analysis.fees.length);
    const reconciliation: Reconciliation = { fileRows: batch.rows.length, imported, leftOut: analysis.findings.filter((entry) => entry.status !== "ready"), newGuardians: created.guardians.length, linkedGuardians: analysis.summary.linkedGuardians, issued, groups: [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])) };
    return { created, reconciliation };
  }

  /* ───────────────────────── after ───────────────────────── */

  async signOff(session: SessionPayload, area: Area, id: string) {
    const batch = await this.load(session, area, id);
    if (batch.state !== "IMPORTED") throw new BadRequestException("Only a written import is signed off.");
    if (!this.officer(session.role)) throw new ForbiddenException("An import is signed off by the Proprietor or the Principal.");
    batch.state = "SIGNED_OFF";
    batch.signedOffBy = await this.actor(session);
    batch.signedOffAt = new Date().toISOString();
    // The source rows are children's and staff data: they are not kept once the school has accepted the result.
    batch.rows = [];
    await this.save(session, id, batch);
    // Fees are billed only now, so that taking an import back never leaves invoices behind.
    if (batch.created?.students.length) await billNewArrivals(session, batch.created.students);
    await this.audit(session, AuditAction.APPROVE, id, `Import signed off · ${batch.reconciliation?.imported ?? 0} ${KIND_LABEL[batch.kind].toLowerCase()}`);
    return this.view(session, id, batch);
  }

  /** What has been recorded against the imported people since: if anything has, taking them out would destroy it. */
  private async inUse(schoolId: string, created: Created): Promise<string[]> {
    const used: string[] = [];
    const count = async (label: string, query: Promise<number>) => { const total = await query; if (total) used.push(`${total} ${label}`); };
    if (created.students.length) {
      const where = { studentId: { in: created.students } };
      await count("attendance marks", keepingClosedDays(() => prisma.studentAttendance.count({ where })));
      await count("scores", prisma.scoreEntry.count({ where }));
      await count("invoices", prisma.invoice.count({ where }));
      await count("payments", prisma.payment.count({ where }));
      await count("report cards", prisma.reportCard.count({ where }));
      await count("documents", prisma.studentDocument.count({ where }));
      await count("health visits", prisma.healthVisit.count({ where }));
      await count("behaviour entries", prisma.behaviorLog.count({ where }));
      await count("record changes", prisma.studentChangeRequest.count({ where }));
    }
    if (created.cards?.length) {
      await count("report cards revised since", prisma.reportCard.count({ where: { id: { in: created.cards }, OR: [{ revision: { gt: 1 } }, { withheldAt: { not: null } }] } }));
      await count("scores entered against these terms", prisma.scoreEntry.count({ where: { resultSheetId: { in: created.sheets ?? [] } } }));
    }
    if (created.invoices?.length) {
      await count("payments against these balances", prisma.payment.count({ where: { invoiceId: { in: created.invoices }, isReversed: false } }));
      await count("waivers or adjustments on these balances", prisma.invoiceAdjustment.count({ where: { invoiceId: { in: created.invoices } } }));
    }
    if (created.guardians.length) {
      await count("parent accounts already opened", prisma.guardian.count({ where: { id: { in: created.guardians }, userId: { not: null } } }));
      await count("requests from these parents", prisma.guardianSubmission.count({ where: { guardianId: { in: created.guardians } } }));
    }
    if (created.users.length) {
      await count("staff who have signed in", prisma.user.count({ where: { id: { in: created.users }, lastLoginAt: { not: null } } }));
      await count("teaching assignments", prisma.classSubject.count({ where: { schoolId, teacherId: { in: created.users } } }));
      await count("form classes", prisma.classRoom.count({ where: { schoolId, classTeacherId: { in: created.users } } }));
      await count("payslips", prisma.payrollItem.count({ where: { staffId: { in: created.staff } } }));
    }
    return used;
  }

  async rollback(session: SessionPayload, area: Area, id: string, body: unknown) {
    const batch = await this.load(session, area, id);
    if (batch.state !== "IMPORTED") throw new BadRequestException(batch.state === "SIGNED_OFF" ? "This import has been signed off, so it can no longer be taken back." : "There is nothing written to take back.");
    if (!this.officer(session.role)) throw new ForbiddenException("An import is taken back by the Proprietor or the Principal.");
    const input = z.object({ reason: z.string().trim().min(8, "Say why, in a sentence.") }).parse(body);
    const created: Created = batch.created ?? { students: [], guardians: [], links: [], users: [], staff: [] };
    const used = await this.inUse(session.schoolId, created);
    if (used.length) throw new BadRequestException(`This import is already in use (${used.join(", ")}), so taking it out would lose that work. Correct the records one by one instead.`);
    await prisma.$transaction(async (tx) => {
      if (created.cards?.length) {
        await tx.reportCardRevision.deleteMany({ where: { schoolId: session.schoolId, cardId: { in: created.cards } } });
        await tx.reportCard.deleteMany({ where: { schoolId: session.schoolId, id: { in: created.cards } } });
      }
      if (created.sheets?.length) await tx.resultSheet.deleteMany({ where: { schoolId: session.schoolId, id: { in: created.sheets } } });
      if (created.results?.length) await tx.seniorSecondaryResultArchive.deleteMany({ where: { schoolId: session.schoolId, id: { in: created.results } } });
      if (created.attendance?.length) await tx.studentAttendance.deleteMany({ where: { schoolId: session.schoolId, id: { in: created.attendance } } });
      if (created.invoices?.length) {
        await tx.invoiceItem.deleteMany({ where: { invoiceId: { in: created.invoices } } });
        await tx.invoice.deleteMany({ where: { schoolId: session.schoolId, id: { in: created.invoices } } });
      }
      if (created.links.length) await tx.studentGuardian.deleteMany({ where: { OR: created.links } });
      if (created.students.length) {
        await tx.studentGuardian.deleteMany({ where: { studentId: { in: created.students } } });
        await tx.student.deleteMany({ where: { schoolId: session.schoolId, id: { in: created.students } } });
      }
      // A guardian made by this import who has since been given another child stays.
      if (created.guardians.length) await tx.guardian.deleteMany({ where: { schoolId: session.schoolId, id: { in: created.guardians }, students: { none: {} } } });
      if (created.staff.length) await tx.staffProfile.deleteMany({ where: { schoolId: session.schoolId, id: { in: created.staff } } });
      if (created.users.length) await tx.user.deleteMany({ where: { schoolId: session.schoolId, id: { in: created.users } } });
    }, { timeout: 120_000, maxWait: 10_000 });
    batch.state = "ROLLED_BACK";
    batch.rolledBackBy = await this.actor(session);
    batch.rolledBackAt = new Date().toISOString();
    batch.rollbackReason = input.reason;
    batch.rows = [];
    await this.save(session, id, batch);
    await this.audit(session, AuditAction.DELETE, id, "Import taken back before sign-off", { reason: input.reason });
    return this.view(session, id, batch);
  }

  async discard(session: SessionPayload, area: Area, id: string) {
    const batch = await this.load(session, area, id);
    if (!["UPLOADED", "CHECKED", "AWAITING_APPROVAL"].includes(batch.state)) throw new BadRequestException("A written import is taken back, not discarded.");
    await store(session.schoolId).remove(id);
    await this.audit(session, AuditAction.DELETE, id, `Import file discarded · ${batch.fileName}`);
    return { discarded: true };
  }

  /** The exception report, or the reconciliation once written, as a file the school can work from. */
  async report(session: SessionPayload, area: Area, id: string) {
    const batch = await this.load(session, area, id);
    const findings = batch.findings ?? [];
    const cell = (value: unknown) => { const text = safeCell(value); return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; };
    const issued = new Map((batch.reconciliation?.issued ?? []).map((entry) => [entry.row, entry.number]));
    const written = Boolean(batch.reconciliation);
    const rows = [
      ["Row", "Name", "Result", "Number issued", "Notes"],
      ...findings.map((entry) => [entry.row, entry.name, entry.status === "ready" ? (written ? "Imported" : "Ready") : entry.status === "duplicate" ? "Left out · likely duplicate" : "Left out · problem", issued.get(entry.row) ?? "", entry.notes.join(" ")]),
    ];
    return { fileName: `${written ? "reconciliation" : "exceptions"}-${batch.kind}.csv`, content: `${String.fromCharCode(0xfeff)}${rows.map((row) => row.map(cell).join(",")).join("\r\n")}\r\n` };
  }
}
