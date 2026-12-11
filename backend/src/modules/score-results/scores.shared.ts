import { prisma } from "../../../../src/lib/db/prisma";
import { nigerianTermGradeBands } from "../../../../src/lib/domain/grading";
import { round2, scoreTotal, type AbsenceRule, type ScoreTotal } from "../../../../src/lib/domain/score-total";
import { armName, fullName } from "../attendance-management/attendance.shared";

export { armName, fullName, round2 };

/**
 * What every Score Entry & Results tab reads the same way: the framework a sheet is entered under,
 * how a total becomes a grade, who stands where, and which entries deserve a second look. An absence
 * is never a zero and a blank is never a zero; both stay out of every average, and say so.
 */

export const ABSENT = "ABS";

/** The reason given for a child who reached an arm after its sheet was approved. All of that child's marks are asked for, and decided, together. */
export const LATE_REASON = "Added after the sheet was approved";

type CorrectionLike = { id: string; studentId: string; subjectId: string; termId: string; reasonCode: string; createdAt: Date; componentName: string; toScore: number };

const lateKey = (row: CorrectionLike) => `${row.studentId}|${row.subjectId}|${row.termId}|${row.createdAt.getTime()}`;

/** The marks of one late request read as one line, so a queue never asks for the same child four times. `marks` is set only on those. */
export function asOne<T extends CorrectionLike>(rows: T[]): Array<T & { marks?: string }> {
  const groups = new Map<string, T[]>();
  for (const row of rows) if (row.reasonCode === LATE_REASON) groups.set(lateKey(row), [...(groups.get(lateKey(row)) ?? []), row]);
  return rows.flatMap((row): Array<T & { marks?: string }> => {
    if (row.reasonCode !== LATE_REASON) return [row];
    const group = groups.get(lateKey(row));
    if (!group || group[0] !== row) return [];
    const ordered = group.slice().sort((a, b) => a.id.localeCompare(b.id));
    const marks = ordered.every((entry) => entry.toScore < 0) ? "exempt from every assessment" : ordered.map((entry) => `${entry.componentName} ${entry.toScore < 0 ? "absent" : entry.toScore}`).join(", ");
    return [{ ...row, componentName: "Late marks", marks }];
  });
}

/** An exam component is recognised wherever it is stored, so every reader of a score classifies it the same way. */
export const isExamCode = (code: string) => code === "EXAM" || /(^|:)EXAM(:|$)/.test(code);

export type Column = {
  /** Unique within a sheet and stable across a framework edit — the cell's address. */
  key: string;
  /** The AssessmentComponent the score is stored against; absent until the first save. */
  id: string | null;
  code: string;
  name: string;
  short: string;
  max: number;
  weight: number;
  exam: boolean;
};

export type Band = { label: string; min: number; max: number; remark: string; gpa: number | null };

const SHORT: Record<string, string> = { ASSIGNMENT: "Assign", CLASSWORK: "Class", TEST_1: "Test 1", TEST_2: "Test 2", PROJECT: "Proj", PRACTICAL: "Pract", EXAM: "Exam", CA: "CA" };
export const shortOf = (code: string, name: string) => SHORT[code] ?? (name.length <= 7 ? name : name.slice(0, 6));

/** The pinned framework a sheet carries, tolerant of the older shape that had no key. */
export function readFramework(value: unknown): Column[] {
  const items = Array.isArray(value) ? (value as Array<Record<string, unknown>>) : [];
  return items.map((item) => {
    const code = String(item.code ?? "");
    const name = String(item.name ?? code);
    const exam = typeof item.exam === "boolean" ? item.exam : isExamCode(code);
    return {
      key: String(item.key ?? code),
      id: (item.id as string | undefined) ?? null,
      code,
      name,
      short: String(item.short ?? shortOf(code.split(":")[1] ?? code, name)),
      max: Number(item.max ?? item.maxScore ?? 100),
      weight: Number(item.weight ?? item.max ?? 100),
      exam
    };
  });
}

export type SectionName = "CRECHE" | "NURSERY" | "PRIMARY" | "JUNIOR_SECONDARY" | "SENIOR_SECONDARY";

/**
 * The components the school has set for an arm's section this term. These are the columns a sheet is
 * entered under — read from School Configuration, never typed here.
 */
/** The key a component is saved under on a sheet, and the code of the stored component an assessment window is set against. */
export const sectionColumnKey = (section: string, row: { code: string; type: string; maxScore: number }) => `${section}:${row.type === "EXAMINATION" ? "EXAM" : row.code}:${row.maxScore}`;

/**
 * The assessments that belong to a child's own section. A school's stored component carries its section in its code
 * (`PRIMARY:TEST_1:10`), and a Primary child is never marked on a Junior Secondary one — so a family or a student is shown only their own
 * section's, each once. A component with no section in its code (an older, school-wide one) is everyone's.
 */
export function componentsOfSection<T extends { code: string }>(rows: T[], section: string | null | undefined): T[] {
  if (!section) return rows;
  return rows.filter((row) => {
    const owner = row.code.includes(":") ? row.code.split(":")[0] : null;
    return !owner || owner === section;
  });
}

export async function liveFramework(schoolId: string, termId: string, section: SectionName | null): Promise<Column[]> {
  if (!section) return [];
  const rows = await prisma.sectionAssessmentComponent.findMany({ where: { schoolId, section, isActive: true, OR: [{ termId }, { termId: null }] }, orderBy: [{ order: "asc" }] });
  const specific = rows.filter((row) => row.termId === termId);
  const chosen = specific.length ? specific : rows;
  return chosen.map((row) => {
    const exam = row.type === "EXAMINATION";
    return {
      key: sectionColumnKey(section, row),
      id: null,
      code: row.code,
      name: row.name,
      short: shortOf(row.code, row.name),
      max: row.maxScore,
      weight: row.weight,
      exam
    };
  });
}

/** `SECTION:CODE` of a component's code: the same assessment, whatever it is now worth. */
export const componentFamily = (code: string) => code.split(":").slice(0, 2).join(":");

export type EntryState = "open" | "late" | "closed" | "upcoming";

/**
 * Where one entry window stands today. The closing day itself is open. After it, entry is
 * closed, unless the school allows late entry with a reason or has reopened the window.
 */
export function entryState(window: { opensAt: Date; closesAt: Date; allowLateEntry: boolean; reopenedAt: Date | null }, now = new Date()): EntryState {
  const midnight = window.closesAt.getTime() % 86_400_000 === 0;
  const end = window.closesAt.getTime() + (midnight ? 86_399_999 : 0);
  if (window.reopenedAt && window.reopenedAt > window.closesAt) return "open";
  if (now < window.opensAt) return "upcoming";
  if (now.getTime() <= end) return "open";
  return window.allowLateEntry ? "late" : "closed";
}

/** The one line both portals read about a sheet's windows: the next day one closes, or the last day one did. */
export function sheetWindow(windows: Array<{ closesAt: Date; state: EntryState }>): { closes: string | null; shut: "closed" | "late" | null } {
  const open = windows.filter((window) => window.state === "open" || window.state === "upcoming").sort((a, b) => a.closesAt.getTime() - b.closesAt.getTime());
  if (open.length) return { closes: open[0]!.closesAt.toISOString(), shut: null };
  const past = [...windows].sort((a, b) => b.closesAt.getTime() - a.closesAt.getTime());
  if (!past.length) return { closes: null, shut: null };
  return { closes: past[0]!.closesAt.toISOString(), shut: past.some((window) => window.state === "late") ? "late" : "closed" };
}

type SheetEvent = { summary?: string; reason?: string; note?: string; marks?: Array<{ child: string; component: string; from: string; to: string }> };

/**
 * What has happened to a sheet since it was last sent back: the reviewer's comment, the teacher's
 * reply, and each mark as it stood then beside what it is now. Null when it never went back.
 */
export function sinceReturn(events: Array<{ metadata: unknown }>) {
  const meta = events.map((event) => (event.metadata ?? {}) as SheetEvent);
  let at = -1;
  meta.forEach((entry, index) => { if (String(entry.summary ?? "").startsWith("Score sheet sent back")) at = index; });
  if (at < 0) return null;
  const after = meta.slice(at + 1);
  const net = new Map<string, { child: string; component: string; from: string; to: string }>();
  for (const mark of after.flatMap((entry) => entry.marks ?? [])) {
    const key = `${mark.child}|${mark.component}`;
    net.set(key, { ...mark, from: net.get(key)?.from ?? mark.from });
  }
  const reply = after.filter((entry) => String(entry.summary ?? "").startsWith("Score sheet submitted")).pop()?.note ?? null;
  return { comment: meta[at]!.reason ?? "", reply, changes: [...net.values()].filter((mark) => mark.from !== mark.to) };
}

/** Finds or creates the stored component each column is saved against. The key doubles as its code. */
export async function ensureColumns(schoolId: string, columns: Column[]): Promise<Column[]> {
  const out: Column[] = [];
  for (const [index, column] of columns.entries()) {
    if (column.id) {
      out.push(column);
      continue;
    }
    const existing = await prisma.assessmentComponent.findUnique({ where: { schoolId_code: { schoolId, code: column.key } } });
    const row = existing ?? (await prisma.assessmentComponent.create({ data: { schoolId, termId: null, name: column.name, code: column.key, weight: column.weight, maxScore: column.max, order: index + 1, isActive: true } }));
    out.push({ ...column, id: row.id });
  }
  return out;
}

export async function loadBands(schoolId: string): Promise<{ bands: Band[]; passMark: number; scheme: string }> {
  const scheme = await prisma.gradingScheme.findFirst({ where: { schoolId, isActive: true }, include: { bands: { orderBy: { minScore: "desc" } } } });
  if (scheme?.bands.length) {
    return { bands: scheme.bands.map((band) => ({ label: band.label, min: band.minScore, max: band.maxScore, remark: band.remark, gpa: band.gpa })), passMark: scheme.passMark, scheme: scheme.name };
  }
  return { bands: nigerianTermGradeBands.map((band) => ({ label: band.label, min: band.min, max: band.max, remark: band.remark, gpa: band.gpa ?? null })), passMark: 40, scheme: "Nigerian termly A–F" };
}

export function gradeOf(bands: Band[], total: number | null): Band | null {
  if (total === null) return null;
  const rounded = Math.round(total * 100) / 100;
  return bands.find((band) => rounded >= band.min && rounded <= band.max) ?? bands.find((band) => rounded >= band.min) ?? bands[bands.length - 1] ?? null;
}

export const gradeTone = (label: string | null): "positive" | "submitted" | "attention" | "negative" => {
  if (!label) return "negative";
  const first = label[0];
  return first === "A" || first === "B" ? "positive" : first === "C" ? "submitted" : first === "D" || first === "E" ? "attention" : "negative";
};

export const ratingOf = (total: number | null, bands: Band[], passMark: number): string => {
  if (total === null) return "Not scored";
  const band = gradeOf(bands, total);
  if (band && /excellent|very good|good|credit|pass|fair|fail/i.test(band.remark)) return band.remark;
  return total >= 50 ? "Credit" : total >= passMark ? "Pass" : "Fail";
};

export const CREDIT_MARK = 50;

export const round1 = (value: number) => Math.round(value * 10) / 10;
export const mean = (values: number[]) => (values.length ? values.reduce((total, value) => total + value, 0) / values.length : null);

export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10 > 3 ? 0 : n % 10]}`;
}

/** Competition ranking: ties share a position, and the next position skips — 1, 2, 2, 4. */
export function rank(items: Array<{ id: string; value: number }>): Map<string, number> {
  const sorted = items.slice().sort((a, b) => b.value - a.value);
  const out = new Map<string, number>();
  sorted.forEach((item, index) => {
    const previous = sorted[index - 1];
    out.set(item.id, previous && previous.value === item.value ? (out.get(previous.id) as number) : index + 1);
  });
  return out;
}

export type CellValue = number | typeof ABSENT | null;

/** A child's row on a sheet: what is entered against each column, and what it adds up to. The rule is shared with every screen that recomputes it. */
export function totalOf(columns: Column[], cells: Record<string, CellValue>, absence?: AbsenceRule): ScoreTotal {
  return scoreTotal(columns, cells, absence);
}

/* ───────────────────────── verification ───────────────────────── */

export type Flag = { key: string; kind: "anomaly" | "duplicate" | "zero" | "boundary"; title: string; detail: string; studentIds: string[]; blocking: boolean };

type FlagRow = { id: string; name: string; adm?: string; cells: Record<string, CellValue>; total: number | null; others: number | null };
/** A child in a check is named with their admission number: two children can share a name. */
const called = (row: FlagRow) => (row.adm ? `${row.name} (${row.adm})` : row.name);

/**
 * Things worth a second look before a sheet becomes final. Anomalies, copied rows and a column of
 * zeros each need an outcome recorded; a score one mark under a band boundary is only reported.
 */
export function flagsFor(columns: Column[], rows: FlagRow[], bands: Band[], passMark: number): Flag[] {
  const flags: Flag[] = [];
  for (const row of rows) {
    if (row.total !== null && row.others !== null && Math.abs(row.total - row.others) >= 25) {
      flags.push({ key: `anomaly:${row.id}`, kind: "anomaly", blocking: true, studentIds: [row.id], title: `${called(row)} is far from their own pattern`, detail: `${row.total} here against an average of ${round1(row.others)} across their other subjects.` });
    }
  }
  const signature = (row: FlagRow) => columns.map((column) => String(row.cells[column.key] ?? "")).join("|");
  let run: FlagRow[] = [];
  const flush = () => {
    if (run.length >= 5 && signature(run[0]).replace(/\|/g, "").length) {
      flags.push({ key: `duplicate:${run[0].id}`, kind: "duplicate", blocking: true, studentIds: run.map((row) => row.id), title: `${run.length} consecutive children share an identical row`, detail: `${called(run[0])} to ${called(run[run.length - 1])} all carry ${columns.map((column) => `${column.short} ${row0(run[0], column)}`).join(", ")}.` });
    }
    run = [];
  };
  const row0 = (row: FlagRow, column: Column) => String(row.cells[column.key] ?? "—");
  for (const row of rows) {
    if (run.length && signature(run[0]) === signature(row)) run.push(row);
    else {
      flush();
      run = [row];
    }
  }
  flush();
  for (const column of columns) {
    const zeros = rows.filter((row) => row.cells[column.key] === 0);
    // Every zero is confirmed, not only a column full of them: one blank typed as 0 changes one child's whole result.
    if (zeros.length) {
      flags.push({ key: `zero:${column.key}`, kind: "zero", blocking: true, studentIds: zeros.map((row) => row.id), title: `${zeros.length} ${zeros.length === 1 ? "zero" : "zeros"} in ${column.name}`, detail: `${zeros.slice(0, 6).map(called).join(", ")}${zeros.length > 6 ? ` and ${zeros.length - 6} more` : ""}. A genuine zero, or a blank typed as zero? Absence is entered as A, never as 0.` });
    }
  }
  const edges = bands.map((band) => band.min).filter((value) => value > 0).concat(passMark);
  const near = rows.filter((row) => row.total !== null && edges.some((edge) => (row.total as number) >= edge - 1 && (row.total as number) < edge));
  if (near.length) {
    flags.push({ key: "boundary", kind: "boundary", blocking: false, studentIds: near.map((row) => row.id), title: `${near.length} ${near.length === 1 ? "child is" : "children are"} one mark from a band boundary`, detail: near.slice(0, 6).map((row) => `${called(row)} ${row.total}`).join(" · ") });
  }
  return flags;
}

export type FlagOutcome = { outcome: string; note: string; by: string; at: string };
export const FLAG_OUTCOMES = ["Checked against the script — correct", "Entry error — corrected", "Sent back to the teacher", "Needs follow-up outside the system"];
