import { describe, expect, it } from "vitest";

import { cardPaperOf } from "@/lib/domain/card-paper";
import type { CardView } from "@/lib/modules/live/m6-types";

/**
 * SA-245: a card printed "Principal's signature" at a school with no Principal appointed, so the
 * line asked for a signature from a title nobody there answers to. It is now signed by whatever
 * role actually holds that authority, and the remark above it is attributed to the same role.
 */

const view = (signatory?: string, principalBy: string | null = null) =>
  ({
    school: { name: "Living Academy", place: "Ibadan", contact: "" },
    signatory,
    card: {
      studentId: "s1", studentName: "Fatima Bello", admissionNumber: "GFC/26/0010", gender: "Female", dob: null,
      className: "Primary 1", arm: "Primary 1 A", formMaster: null, term: "First Term", termId: "t", session: "2026/2027", classId: "c",
      attendance: { days: 2, present: 2, absent: 0, pct: 100 },
      subjects: [{ subjectId: "e", subject: "English", teacher: null, components: [{ name: "Test", short: "T1", max: 10, score: 8 }], total: 80, grade: "A1", remark: "Excellent", pos: 1, outOf: 10, classAvg: 70, caTotal: null, examTotal: null }],
      total: 80, average: 80, grade: "A1", gradeRemark: "Excellent", position: 1, outOf: 10, passed: 1, credits: 1, expected: 1,
      classTeacherRemark: "Good.", principalRemark: "Well done.", classTeacherBy: null, principalBy,
      traits: [], resumption: null, issuedAt: null, scheme: "WAEC", frameworkNote: "",
      bands: [{ label: "A1", min: 75, max: 100, remark: "Excellent" }],
    },
    live: false, snapshot: true, state: "Published", revision: 1, reference: "LA-FIR", published: "2026-12-07",
    withheldReason: null, delivery: null, revisions: [], peers: [],
    term: { id: "t", name: "First Term", session: "2026/2027" }, generated: "",
  }) as unknown as CardView;

const labels = (signatory?: string) => cardPaperOf(view(signatory)).signatures!.map((line) => line.label);

describe("a card is signed by the role that holds the authority", () => {
  it("asks the Principal where one is appointed", () => {
    expect(labels("Principal")[0]).toBe("Principal’s signature");
  });

  it("asks whoever stands in where none is", () => {
    expect(labels("Proprietor")[0]).toBe("Proprietor’s signature");
    expect(labels("School owner")[0]).toBe("School owner’s signature");
  });

  it("keeps the school stamp beside it either way", () => {
    expect(labels("Proprietor")[1]).toBe("School stamp");
  });

  it("falls back to the Principal when the server said nothing, rather than printing a blank title", () => {
    expect(labels()[0]).toBe("Principal’s signature");
  });

  it("attributes the remark above it to the same role", () => {
    const blocks = cardPaperOf(view("Proprietor", "Ngozi Eze")).blocks!;
    const remark = blocks.find((block) => block.label.includes("remark") && block.label.includes("Proprietor"));
    expect(remark?.by).toBe("Ngozi Eze · Proprietor");
  });
});
