import { toldApart } from "@/lib/domain/namesakes";
import { area, choice, fixed, pick, select } from "@/lib/modules/live/m7-forms";
import { plural } from "@/lib/modules/live/m7-format";
import type { Correction, CorrectionOptions, Grid, SheetPage } from "@/lib/modules/live/m5-types";
import type { DrawerSpec, FormField, PanelFact, PickerOption } from "@/lib/modules/panels";
import { formatDay } from "@/lib/date-format";
import { stampAt } from "@/lib/school-clock";

/** Every modal in Score Entry & Results, as data. */

export const SR = "/api/v1/score-results";

const picker = (label: string, options: PickerOption[], o: Record<string, unknown> = {}) => ({ label, kind: "picker", options, checked: [], span: 2, ...o }) as FormField;

export const sheetHref = (classId: string, subjectId: string) => `/score-entry-results/review/${encodeURIComponent(classId)}/${encodeURIComponent(subjectId)}`;
export const armReviewHref = (classId: string) => `/score-entry-results/review/${encodeURIComponent(classId)}`;
export const reviewStudentHref = (classId: string, studentId: string) => `/score-entry-results/review/${encodeURIComponent(classId)}/students/${encodeURIComponent(studentId)}`;
export const gridHref = (classId: string, subjectId: string) => `/score-entry-results/enter/${encodeURIComponent(classId)}/${encodeURIComponent(subjectId)}`;
export const previewHref = (classId: string, subjectId: string) => `${gridHref(classId, subjectId)}/preview`;
export const broadsheetHref = (classId: string) => `/score-entry-results/enter/${encodeURIComponent(classId)}/broadsheet`;
export const resultArmHref = (classId: string) => `/score-entry-results/results/${encodeURIComponent(classId)}`;
export const resultStudentHref = (classId: string, studentId: string) => `/score-entry-results/results/${encodeURIComponent(classId)}/${encodeURIComponent(studentId)}`;

const when = (iso: string | null | undefined) => (iso ? formatDay(new Date(iso), { day: "numeric", month: "long", year: "numeric" }) : "—");
const spread = (page: SheetPage) => page.distribution.filter((band) => band.count).map((band) => `${band.label} × ${band.count}`).join(" · ") || "Nothing scored";

/* ───────────────────────── deciding a sheet ───────────────────────── */

function decisionFacts(page: SheetPage): PanelFact[] {
  const s = page.stats;
  // Named before the decision, not after it is refused: the children whose rows are not finished, and how far each got.
  const unfinished = page.rows.filter((row) => row.blank > 0);
  const named = toldApart(page.rows);
  const who = unfinished.slice(0, 8).map((row) => `${named(row)} (${row.blank >= page.columns.length ? "nothing entered" : `${page.columns.length - row.blank} of ${page.columns.length} entered`})`).join("; ") + (unfinished.length > 8 ? ` and ${unfinished.length - 8} more` : "");
  return [
    ["Sheet", `${page.subject.name} · ${page.arm.name}`, `${page.term.name} ${page.term.session}${page.frameworkAt ? ` · framework pinned ${when(page.frameworkAt)}` : ""}`],
    ["Teacher", page.teacher?.name ?? "No teacher mapped", page.decision.submittedBy ? `Submitted by ${page.decision.submittedBy}` : "Entered and submitted this sheet"],
    ["Children on the sheet", String(s.roll), unfinished.length ? `${s.scored} scored · ${unfinished.length} not finished: ${who}` : `${s.scored} scored · ${s.roll - s.scored} not scored`],
    ["Components", page.columns.map((column) => `${column.name} ${column.max}`).join(" · "), "Each mark checked against its maximum"],
    ["Subject average", s.mean === null ? "—" : `${s.mean} / 100`, s.armMean === null ? "" : `Arm average ${s.armMean}`],
    ["Highest", s.high ? `${s.high.total} · ${s.high.name}` : "—"],
    ["Lowest", s.low ? `${s.low.total} · ${s.low.name}` : "—", s.low && s.low.total < page.subject.passMark ? "Below the pass mark" : ""],
    ["At credit or above", `${s.passed} of ${s.scored}`, "50 and above"],
    ["Below the pass mark", String(s.failed), `Under ${page.subject.passMark}`],
    ["Grade spread", spread(page), "Against this school's own bands"],
    ["Open flags", String(page.openFlags), page.openFlags ? "Each needs an outcome recorded before approval" : "Nothing flagged"],
    ["Validation", unfinished.length ? `Not ready — ${unfinished.length} ${unfinished.length === 1 ? "child has" : "children have"} marks missing` : "Passed — no mark exceeds its maximum", unfinished.length ? "Each must be scored or marked absent: send the sheet back for rework" : "Absences worked out over what was sat, never scored zero"],
  ];
}

export function decisionDrawer(page: SheetPage, kind: "approve" | "rework" | "void"): DrawerSpec {
  const teacher = page.teacher?.name ?? "the teacher";
  const base = { classId: page.arm.id, subjectId: page.subject.id };
  const endpoint = `${SR}/review/${base.classId}/${base.subjectId}/decide`;
  if (kind === "approve") {
    return {
      mode: "commit", kicker: "Score review · preview before you approve", title: `Approve ${page.subject.name} · ${page.arm.name}`, sub: "The sheet you are approving, exactly as it stands.",
      facts: [...decisionFacts(page), ["What approval does", `Makes all ${page.stats.scored} scores final`, "They feed the broadsheet, the position and the report card"], ["Reversible", "For 48 hours", "After that a correction request with a reason is required"], ["Cards it unblocks", String(page.cardsWaiting), `Every report card in ${page.arm.name} waiting on this subject`]],
      commitLabel: "Approve this sheet", commitNote: "Reversible for 48 hours after that.", commitDone: `${page.subject.name} · ${page.arm.name} approved`,
      commitDoneBody: `All ${page.stats.scored} scores are final and now feed the broadsheet, the positions and the report cards.`,
      next: { label: `Back to ${page.arm.name}`, href: armReviewHref(page.arm.id) },
      submit: { endpoint, method: "POST", body: { decision: "approve" } },
    };
  }
  if (kind === "rework") {
    return {
      mode: "commit", kicker: `Score review · ${page.arm.name}`, title: `Send ${page.subject.name} · ${page.arm.name} back for rework`,
      sub: "The scores already entered are kept. The teacher corrects what you name and resubmits the same sheet.",
      facts: [...decisionFacts(page).slice(0, 5), ["Effect", "The sheet returns to the teacher", "Everything entered is kept"], ["The teacher", "Corrects and resubmits", "They see exactly what you asked for"], ["Cards", "Stay blocked until it comes back", `${page.cardsWaiting} report cards in ${page.arm.name}`]],
      commitLabel: "Send it back", commitNote: `${teacher} is notified with your reason.`, commitDone: "Sent back for rework", commitDoneBody: "It is back with the teacher with your notes. The scores they already entered are kept.",
      next: { label: `Back to ${page.arm.name}`, href: armReviewHref(page.arm.id) },
      submit: { endpoint, method: "POST", body: { decision: "rework" }, reasonKey: "reason", reasonLabel: "What must be corrected — required", reasonRequired: true },
    };
  }
  const marks = page.rows.reduce((total, row) => total + Object.values(row.cells).filter((cell) => cell !== null).length, 0);
  return {
    mode: "commit", kicker: "Score review · this removes marks", title: `Void ${page.subject.name} · ${page.arm.name}`,
    sub: `Every mark on this sheet is removed and ${teacher} must enter it again. To correct some of it, send it back for rework instead — that keeps every mark.`,
    facts: [...decisionFacts(page), ["Marks that will be removed", String(marks), "A copy of each is kept in the audit log"], ["The sheet", "Returns to Not started", `${teacher} enters it again and is told your reason`], ["Cards", "Stay blocked", `${page.cardsWaiting} report cards in ${page.arm.name}`]],
    commitLabel: `Void the sheet and remove ${marks} ${marks === 1 ? "mark" : "marks"}`, commitNote: `${teacher} is notified with your reason.`, commitDone: `${page.subject.name} · ${page.arm.name} voided`,
    commitDoneBody: `The sheet reads Not started again. ${teacher} has your reason. The removed marks are recorded in the audit log.`,
    next: { label: `Back to ${page.arm.name}`, href: armReviewHref(page.arm.id) },
    submit: { endpoint, method: "POST", body: { decision: "void" }, reasonKey: "reason", reasonLabel: "Why the whole sheet is being removed — required", reasonRequired: true },
  };
}

export function reverseDrawer(page: SheetPage): DrawerSpec {
  return {
    mode: "commit", kicker: `Score review · ${page.arm.name}`, title: `Take back the approval of ${page.subject.name}`, sub: "The sheet goes back to waiting for a decision. Nothing the teacher entered changes.",
    facts: [["Sheet", `${page.subject.name} · ${page.arm.name}`, page.decision.decidedBy ? `Approved by ${page.decision.decidedBy} on ${when(page.decision.decidedAt)}` : ""], ["Open until", page.reverseUntil ? stampAt(page.reverseUntil) : "—", "Forty-eight hours from the approval"], ["Effect", "Its scores stop feeding the broadsheet", "Report cards in this arm are blocked again"]],
    commitLabel: "Take the approval back", commitDone: "Approval taken back", commitDoneBody: "The sheet is waiting for a decision again. The reversal is in the audit log under your name.",
    next: { label: "Back to the sheet", href: sheetHref(page.arm.id, page.subject.id) },
    submit: { endpoint: `${SR}/review/${page.arm.id}/${page.subject.id}/reverse`, method: "POST", reasonKey: "reason", reasonLabel: "Why it is being taken back — required", reasonRequired: true },
  };
}

export function flagOutcomeDrawer(page: SheetPage, flag: SheetPage["flags"][number]): DrawerSpec {
  return {
    mode: "form", kicker: `Verification · ${page.subject.name} · ${page.arm.name}`, title: flag.title, sub: flag.detail,
    commitLabel: "Record the outcome", commitDone: "Outcome recorded", commitDoneBody: "The sheet can be approved once every flag has an outcome. This one is kept with the sheet.",
    reviewNote: "A flag is a question the system asks of the numbers. The answer — and who gave it — stays with the sheet.",
    fields: [
      fixed("What was found", flag.detail, { span: 2, hint: flag.blocking ? "Needs an outcome before the sheet can be approved" : "Reported for information" }),
      // The outcome is the whole decision, and it opened on "Checked against the script — correct": four taps
      // and a flag nobody had read was cleared (ST-064). One already recorded stays; a new one starts blank.
      flag.outcome?.outcome
        ? select("Outcome", page.outcomes, { required: true, span: 2, value: flag.outcome.outcome })
        : pick("Outcome", page.outcomes, { span: 2 }),
      area("What you checked", { span: 2, optional: true, value: flag.outcome?.note ?? "", placeholder: "Say what you looked at. A follow-up outcome needs this." }),
    ],
    submit: { endpoint: `${SR}/review/${page.arm.id}/${page.subject.id}/flags`, method: "POST", body: { key: flag.key }, map: { Outcome: "outcome", "What you checked": "note" } },
  };
}

export function approveReadyDrawer(sheets: Array<{ classId: string; subjectId: string; name: string; roll: number }>, scope: string, arms?: string[]): DrawerSpec {
  const students = sheets.reduce((total, sheet) => total + sheet.roll, 0);
  return {
    mode: "commit", kicker: "Score review", title: `Approve ${plural(sheets.length, "sheet")}`, sub: `Every submitted sheet with no open flags${scope ? ` ${scope}` : ""}.`,
    facts: [
      ["Sheets", String(sheets.length), sheets.slice(0, 3).map((sheet) => sheet.name).join(", ") + (sheets.length > 3 ? "…" : "")],
      ["Scores that become final", String(students), "They feed the broadsheet and the report cards"],
      ["Open flags", "None", "A flagged sheet is never bulk-approved"],
      ["Sheets you entered", "Left out", "You cannot approve a sheet you entered"],
      ["Reversible", "For 48 hours", "After that a correction request is required"],
    ],
    commitLabel: `Approve all ${sheets.length}`, commitDone: `${plural(sheets.length, "sheet")} approved`, commitDoneBody: "Their scores are final and now feed the broadsheet.",
    submit: { endpoint: `${SR}/review/approve-ready`, method: "POST", body: arms ? { arms } : { sheets: sheets.map((sheet) => `${sheet.classId}:${sheet.subjectId}`) } },
  };
}

export function approveArmsDrawer(): DrawerSpec {
  return {
    mode: "commit", kicker: "Score review", title: "Approve everything ready in the selected arms", sub: "Every submitted sheet with no open flags, in each arm you ticked.",
    facts: [
      ["Which sheets", "Submitted, with no open flag", "A flagged sheet is never bulk-approved"],
      ["Sheets you entered", "Left out", "You cannot approve a sheet you entered"],
      ["Effect", "Those scores become final", "They feed the broadsheet and the report cards"],
      ["Reversible", "For 48 hours", "After that a correction request is required"],
    ],
    commitLabel: "Approve what is ready", commitDone: "Sheets approved", commitDoneBody: "Their scores are final and now feed the broadsheet. Anything left out is named on the next screen.",
    submit: { endpoint: `${SR}/review/approve-ready`, method: "POST" },
  };
}

/* ───────────────────────── entering ───────────────────────── */

export function submitDrawer(g: Grid): DrawerSpec {
  const s = g.stats;
  const best = g.rows.filter((row) => row.total !== null).slice().sort((a, b) => (b.total as number) - (a.total as number));
  return {
    mode: "commit", kicker: "Enter scores", title: `Submit ${g.subject.name} ${g.arm.name} for approval`, sub: "This is exactly what will be submitted. Check it before it leaves your hands.",
    facts: [
      ["Sheet", `${g.subject.name} · ${g.arm.name}`, `${g.term.name} ${g.term.session}`],
      ["Children", String(s.roll), "Every one of them needs a mark or an A"],
      ["Scored", `${s.scored} of ${s.roll}`, s.blanks ? `${s.blanks} still blank — they will have no total` : "No blanks"],
      ["Marked absent", String(s.absences), "Counted by the school's absence rule"],
      ["Highest", s.high ? String(s.high.total) : "—", s.high?.name ?? ""],
      ["Lowest", s.low ? String(s.low.total) : "—", s.low ? `${s.low.name}${best.length && s.low.total < g.passMark ? " · below the pass mark" : ""}` : ""],
      ["Average", s.mean === null ? "—" : String(s.mean), s.armMean === null ? "" : `Arm average ${s.armMean}`],
      ["Validation", "Passed · no mark exceeds its maximum", g.pinned ? `Checked against the framework pinned ${when(g.frameworkAt)}` : "Checked against the framework in force today"],
      ["Goes to", "The review queue", "An Exam Officer, who decides it"],
      ["After submission", "You can no longer edit it", "A change needs a correction request with a reason"],
    ],
    commitLabel: "Submit for approval", commitDone: "Submitted for approval", commitDoneBody: "It is in the review queue. You will be told when it is approved or returned.",
    next: { label: "Back to choosing a sheet", href: "/score-entry-results/enter" },
    fields: g.state === "Returned" ? [area("What you changed", { span: 2, required: true, placeholder: "e.g. Entered the three missing examination marks." })] : [],
    submit: { endpoint: `${SR}/enter/${g.arm.id}/${g.subject.id}/submit`, method: "POST", map: { "What you changed": "note" } },
  };
}

export function deleteEntryDrawer(g: Grid): DrawerSpec {
  return {
    mode: "commit", kicker: "Enter scores", title: `Delete the entry for ${g.subject.name} · ${g.arm.name}`,
    sub: "Every mark you have entered for this subject is removed. The sheet returns to Not started and nobody can see what was here.",
    facts: [["Sheet", `${g.subject.name} · ${g.arm.name}`, `${g.term.name} ${g.term.session}`], ["Scores removed", String(g.stats.scored), "Every component for every child"], ["Sheet becomes", "Not started", "It can be entered again from scratch"], ["Cards", "Stay blocked", `${g.stats.roll} report cards in ${g.arm.name}`], ["Reversible", "No", "The deletion itself is logged, but the marks are gone"]],
    commitLabel: "Delete the entry", commitNote: "You will be asked to confirm once more.", commitDone: "Entry deleted", commitDoneBody: `${g.subject.name} · ${g.arm.name} reads Not started again. The deletion is in the audit log under your name.`,
    next: { label: "Back to choosing a sheet", href: "/score-entry-results/enter" },
    submit: { endpoint: `${SR}/enter/${g.arm.id}/${g.subject.id}/delete`, method: "POST", reasonKey: "reason", reasonLabel: "Why you are deleting it — required", reasonRequired: true },
  };
}

/* ───────────────────────── corrections ───────────────────────── */

export function requestCorrectionDrawer(o: CorrectionOptions, preset: { student?: string; subject?: string; component?: string; arm?: string; label?: string } = {}): DrawerSpec {
  return {
    mode: "form", kicker: preset.label ?? "Score correction", title: "Request a score correction", sub: "Reason and evidence, two-step approval once a family has seen the result, and the consequence stated up front.",
    commitLabel: "Request the correction", commitDone: "Correction requested", commitDoneBody: "It is with the approvers. The mark does not change until they decide.",
    reviewNote: "A score that has been approved never changes quietly. A correction keeps the old mark, the new mark, your reason and the decision side by side.",
    fields: [
      picker("Child", o.students.map((student) => ({ value: student.id, label: student.name, sub: `${student.adm} · ${student.arm}`, group: student.arm })), { required: true, checked: preset.student ? [preset.student] : [], placeholder: "Search by name or admission number", noun: "child", nounPlural: "children", hint: "Corrections are made one child, one mark at a time." }),
      // Which subject and which component decide which mark changes, so neither is guessed for you (ST-064).
      preset.subject ? select("Subject", o.subjects, { required: true, value: preset.subject }) : pick("Subject", o.subjects),
      preset.component ? select("Component", o.components, { required: true, value: preset.component }) : pick("Component", o.components),
      { label: "Corrected mark", kind: "text", required: true, placeholder: "e.g. 54 — or A for absent", hint: "A mark within the component's maximum." } as FormField,
      pick("Reason", o.reasons, { span: 2 }),
      area("What happened", { span: 2, required: true, placeholder: "Kept permanently beside both marks, and visible to the family if they ask." }),
      { label: "Evidence", kind: "area", span: 2, optional: true, placeholder: "What was seen: the re-marked script, the register of marks, a query letter." } as FormField,
      fixed("Who can decide it", o.routing, { hint: o.routingNote }),
      fixed("If it has reached a family", "A revision is issued and the family told", { hint: "The earlier version is kept — it is revised, not replaced" }),
    ],
    submit: { endpoint: `${SR}/corrections`, preview: { endpoint: `${SR}/corrections/preview` }, method: "POST", map: { Child: "student", Subject: "subject", Component: "component", "Corrected mark": "to", Reason: "reason", "What happened": "explanation", Evidence: "evidence" } },
  };
}

/** What a correction asks to change, in words. A child's late marks are listed; anything else is the old mark and the new one. */
export const changeOf = (c: Correction) => c.marks ?? `${c.from ?? "blank"} → ${c.to < 0 ? "absent" : c.to}`;

const GIVE = "Give their marks";
const EXEMPT = "Exempt — nothing to mark this term";

/** The route for a child who reached the arm after its sheet was approved: their marks, or an exemption, sent for one approval. */
export function lateMarksDrawer(g: Grid): DrawerSpec | null {
  const missing = g.state === "Approved" ? g.rows.filter((row) => row.blank > 0) : [];
  if (!missing.length) return null;
  const markLabel = (column: Grid["columns"][number]) => `${column.name} (of ${column.max})`;
  return {
    mode: "form", kicker: `${g.subject.name} · ${g.arm.name}`, title: "Add marks after approval", sub: "For a child with no mark on this approved sheet. It counts once an approver agrees.",
    confirmTitle: "Send these marks for approval?",
    commitLabel: "Send for approval", commitDone: "Sent for approval", commitDoneBody: "The marks count once they are approved.",
    reviewNote: "Marks already on the sheet are not changed here. Only components the child has nothing in are added.",
    fields: [
      picker("Child", missing.map((row) => ({ value: row.id, label: row.name, sub: row.adm })), { required: true, checked: missing.length === 1 ? [missing[0]!.id] : [], placeholder: "Search by name or admission number", noun: "child", nounPlural: "children" }),
      choice("What to record", [GIVE, EXEMPT], { value: GIVE }),
      ...g.columns.map((column) => ({ label: markLabel(column), kind: "text", placeholder: "Mark, or A for absent", when: { field: "What to record", equals: GIVE } }) as FormField),
      area("What happened", { span: 2, required: true, placeholder: "e.g. Joined from another school on 3 December and sat the examination." }),
    ],
    submit: {
      endpoint: `${SR}/enter/${g.arm.id}/${g.subject.id}/submit`, method: "POST",
      map: { Child: "student", "What to record": "exempt", "What happened": "explanation", ...Object.fromEntries(g.columns.map((column) => [markLabel(column), `marks.${column.key}`])) },
      encode: { "What to record": { [GIVE]: "false", [EXEMPT]: "true" } },
    },
  };
}

export function decideCorrectionDrawer(c: Correction): DrawerSpec {
  const step = c.nextStep ?? 1;
  const effect = c.effect;
  return {
    mode: "decide", kicker: `Score correction · ${c.arm}`, title: `${c.subject} · ${c.student}, ${changeOf(c)}`,
    sub: c.reachedParent ? `Step ${step} of 2 · this result has already reached the family.` : "One approval · this result has not reached the family.",
    facts: [
      ["Subject", `${c.subject} · ${c.arm}`, c.component], ["Child", c.student, c.adm], ["Change", changeOf(c), !c.marks && c.to >= 0 && c.from !== null ? `${c.to - c.from > 0 ? "+" : ""}${c.to - c.from} marks` : ""],
      ["Reason", c.reason, c.evidence ?? "No evidence described"], ["What happened", c.explanation, ""], ["Requested by", c.requestedBy, c.requestedAt],
      ["Effect if approved", effect ? `Average ${effect.avgBefore ?? "—"} → ${effect.avgAfter ?? "—"}` : "Worked out when decided", effect ? `Position ${effect.posBefore ?? "—"} now` : ""],
      ["Reached a family?", c.reachedParent ? "Yes" : "No", c.reachedParent ? "Revision issued and the family told if approved" : "The result has not been published"],
      // Everyone else whose place would move: their cards are revised with this one, and their families told.
      ...(c.reachedParent && effect?.moved
        ? ([["Other cards that will be revised", effect.moved.length ? `${effect.moved.length}` : "None", effect.moved.length ? "Their places move; their own marks do not" : "No other child’s place moves"], ...effect.moved.map((entry): PanelFact => [entry.name, entry.changes.join(" · "), "Card revised and family told"])] as PanelFact[])
        : []),
      ...(c.stepOneBy ? ([["First step", `Agreed by ${c.stepOneBy}`, ""]] as PanelFact[]) : []),
    ],
    fields: [choice("Decision", ["Approve the correction", "Decline the correction"], { value: "Approve the correction" }), area("Note", { span: 2, optional: true, hint: "Required if you decline — the person who asked is told why." })],
    commitLabel: c.reachedParent && step === 1 ? "Record the first step" : "Record the decision", commitDone: "Decision recorded", commitDoneBody: c.reachedParent && step === 1 ? "It now waits for the second step." : "The sheet, the average and the position have moved with it.",
    submit: { endpoint: `${SR}/corrections/${c.id}/decide`, method: "POST", map: { Decision: "decision", Note: "note" } },
  };
}

export function viewCorrectionDrawer(c: Correction): DrawerSpec {
  return {
    mode: "view", kicker: `Score correction · ${c.arm}`, title: `${c.subject} · ${c.student}, ${changeOf(c)}`, sub: `${c.status === "APPROVED" ? "Approved" : "Declined"}${c.decidedBy ? ` by ${c.decidedBy}` : ""}.`, readOnly: true,
    facts: [
      ["Subject", `${c.subject} · ${c.arm}`, c.component], ["Child", c.student, c.adm], ["Change", changeOf(c), ""], ["Reason", c.reason, c.evidence ?? ""], ["What happened", c.explanation, ""],
      ["Requested by", c.requestedBy, c.requestedAt], ["Decided by", c.decidedBy ?? "—", c.decidedAt ?? ""], ...(c.note ? ([["Decision note", c.note, ""]] as PanelFact[]) : []),
      ["Effect", c.effect ? `Average ${c.effect.avgBefore ?? "—"} → ${c.effect.avgAfter ?? "—"}` : "—", c.effect ? `Position ${c.effect.posBefore ?? "—"} → ${c.effect.posAfter ?? "—"}` : ""],
      ["Reached a family?", c.reachedParent ? "Yes" : "No", c.revision ? `Revision ${c.revision} issued · the earlier version is kept` : ""],
      ...(c.effect?.moved?.length ? ([["Other cards revised", `${c.effect.moved.length}`, "Places moved"], ...c.effect.moved.map((entry): PanelFact => [entry.name, entry.changes.join(" · "), ""])] as PanelFact[]) : []),
      ["State", c.status === "APPROVED" ? "Approved" : "Declined", ""],
    ],
  };
}

export const correctionTone = (status: string) => (status === "APPROVED" ? "positive" : status === "DECLINED" ? "neutral" : status === "IN_REVIEW" ? "progress" : "attention");
export const correctionLabel = (status: string) => (status === "APPROVED" ? "Approved" : status === "DECLINED" ? "Declined" : status === "IN_REVIEW" ? "In review" : "Awaiting");

