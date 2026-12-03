import { describe, expect, it } from "vitest";

import { placesOf, withMark, type ArmData } from "../../backend/src/modules/score-results/arm";
import { movedBy } from "../../backend/src/modules/score-results/corrections.service";
import { cardPaperOf } from "@/lib/domain/card-paper";
import { printable, renderDocumentPdf } from "@/lib/pdf/document";
import type { CardView } from "@/lib/modules/live/m6-types";

const view = {
  school: { name: "Living Academy", place: "Ibadan", contact: "" },
  card: {
    studentId: "s1", studentName: "Ọlá Ṣadé", admissionNumber: "LA/26/0001", gender: "Female", dob: null, className: "Primary 1", arm: "Primary 1 A", formMaster: null, term: "First Term", termId: "t", session: "2026/2027", classId: "c",
    attendance: { days: 2, present: 1, absent: 1, pct: 50 },
    // The second subject holds its components in another order, and one the first never had.
    subjects: [
      { subjectId: "e", subject: "English", teacher: null, components: [{ name: "Assignment", short: "ASG", max: 10, score: 6 }, { name: "Test 2", short: "T2", max: 10, score: 7 }], total: 80, grade: "A1", remark: "Excellent", pos: 7, outOf: 30, classAvg: 70, caTotal: null, examTotal: null },
      { subjectId: "m", subject: "Mathematics", teacher: null, components: [{ name: "Test 2", short: "T2", max: 10, score: 8 }, { name: "Assignment", short: "ASG", max: 10, score: 6 }, { name: "Project", short: "PRJ", max: 5, score: "ABS" as const }], total: 62, grade: "C4", remark: "Credit", pos: 25, outOf: 30, classAvg: 66, caTotal: null, examTotal: null },
    ],
    total: 142, average: 71, grade: "B2", gradeRemark: "Very good", position: 9, outOf: 29, passed: 2, credits: 2, expected: 2,
    classTeacherRemark: "Good.", principalRemark: "", classTeacherBy: null, principalBy: null, traits: [], resumption: null, issuedAt: null, scheme: "WAEC", frameworkNote: "",
    bands: [{ label: "A1", min: 75, max: 100, remark: "Excellent" }],
  },
  live: false, snapshot: true, state: "Revised", revision: 2, reference: "LA-FIR", published: "2026-12-03", withheldReason: null, delivery: null, revisions: [], peers: [], term: { id: "t", name: "First Term", session: "2026/2027" }, generated: "",
} as unknown as CardView;

describe("every copy of a report card", () => {
  const doc = cardPaperOf(view);
  const table = doc.tables![0]!;

  it("puts each mark under its own component, whatever order a subject holds them in", () => {
    expect(table.heads.slice(1, 4).map((head) => head.label)).toEqual(["ASG /10", "T2 /10", "PRJ /5"]);
    expect(table.rows[0]!.slice(1, 4)).toEqual(["6", "7", "—"]);
    expect(table.rows[1]!.slice(1, 4)).toEqual(["6", "8", "ABS"]);
  });

  it("carries the revision, the grading key and the lines for signing and stamping", () => {
    expect(doc.ref).toContain("revision 2");
    expect(doc.groups!.at(-1)).toMatchObject({ title: "Grading key", items: [["A1 · Excellent", "75 – 100"]] });
    expect(doc.signatures!.map((line) => line.label)).toEqual(["Principal’s signature", "School stamp"]);
  });

  it("draws as a PDF even where a name has letters the built-in font lacks", async () => {
    expect(printable("Ọlá Ṣadé ₦", new Set([..."OláSadé N"].map((char) => char.codePointAt(0)!)))).toBe("Olá Sadé N");
    const bytes = await renderDocumentPdf(doc);
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe("%PDF-");
  });
});

/* A class of three: one subject, approved, with an exam out of 100. */
const arm = (marks: Record<string, number>): ArmData => {
  const students = Object.keys(marks).map((id) => ({ id, name: id, adm: id }));
  const rows = students.map(({ id, name, adm }) => ({ id, name, adm, cells: { EXAM: marks[id]! }, total: marks[id]!, blank: 0, absent: 0, complete: true, grade: null, rating: "", pos: null as number | null, standing: "" }));
  [...rows].sort((a, b) => b.total - a.total).forEach((row, index) => (row.pos = index + 1));
  return {
    room: { id: "c", name: "A", classTeacherId: null, section: null, levelId: "l", levelName: "Primary 1" }, students, bands: [{ label: "A", min: 0, max: 100, remark: "", gpa: null }], passMark: 40, scheme: "x", termId: "t",
    subjects: [{ subjectId: "m", name: "Mathematics", counts: true, state: "Approved", columns: [{ key: "EXAM", name: "Exam", short: "Exam", max: 100, weight: 100, exam: true }], rows, scored: rows.length, mean: null } as unknown as ArmData["subjects"][number]],
  };
};

describe("a correction after publishing", () => {
  const before = arm({ chidinma: 70, victoria: 71, tobi: 90 });
  const after = withMark(before, "m", "chidinma", "EXAM", 72);

  it("moves places by the sheet's own rules", () => {
    expect(placesOf(before, "victoria").position).toBe(2);
    expect(placesOf(after, "victoria").position).toBe(3);
    expect(placesOf(after, "chidinma").position).toBe(2);
  });

  it("names every other child holding a card whose place moves, and nobody else", () => {
    const moved = movedBy(before, after, new Set(["chidinma", "victoria", "tobi"]), "chidinma");
    expect(moved).toEqual([{ student: "victoria", name: "victoria", changes: ["overall 2nd → 3rd", "Mathematics 2nd → 3rd"] }]);
    expect(movedBy(before, after, new Set(["chidinma"]), "chidinma")).toEqual([]);
  });
});
