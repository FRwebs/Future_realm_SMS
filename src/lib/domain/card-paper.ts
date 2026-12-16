import type { CardView } from "@/lib/modules/live/m6-types";
import type { DocumentSpec, PanelTone } from "@/lib/modules/panels";

/**
 * The report card as a document. One description, drawn by the screen's modal, the print page and the PDF a family downloads, from the
 * card the school issued — so no copy of a card can carry a different grade, order, position or school name from another.
 */

const CARD_STATE: Record<CardView["state"], PanelTone> = { Published: "positive", Revised: "attention", Withheld: "withheld", Draft: "neutral" };

const longDate = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

/** Every component any subject carries, in the order the first subject to use it lists it. */
function componentColumns(card: CardView["card"]) {
  const columns = new Map<string, { name: string; short: string; max: number }>();
  for (const subject of card.subjects) for (const component of subject.components) if (!columns.has(component.name)) columns.set(component.name, component);
  return [...columns.values()];
}

/** The card as a family holds it. An unpublished card is stamped so it can never be handed out by mistake. */
export function cardPaperOf(view: CardView, day: (iso: string) => string = longDate): DocumentSpec {
  const card = view.card;
  const components = componentColumns(card);
  const scored = card.subjects.filter((subject) => subject.total !== null);
  const commented = card.subjects.some((subject) => subject.comment);
  const bands = card.bands ?? [];
  return {
    heading: "Report card preview",
    state: { label: view.state, tone: CARD_STATE[view.state] },
    meta: `${card.studentName} · ${card.arm} · ${card.term} ${card.session}`,
    letterhead: { name: view.school.name, place: view.school.place, contact: view.school.contact, ...(view.school.logo ? { logo: view.school.logo } : {}) },
    kicker: "TERMINAL REPORT",
    title: `${card.term} · ${card.session}`,
    ref: `Card ref ${view.reference} · ${view.state === "Draft" ? "not yet issued" : view.revision > 1 ? `revision ${view.revision}` : "original"}`,
    stamp: view.state === "Draft" ? { text: "DRAFT", tone: "attention" } : view.state === "Withheld" ? { text: "WITHHELD", tone: "withheld" } : undefined,
    idents: [
      ["Student", card.studentName],
      ["Admission no", card.admissionNumber],
      ["Class / arm", card.arm],
      ["Form master", card.formMaster ?? "Not named"],
      ["Date of birth", card.dob ? day(card.dob) : "—"],
      ["Gender", card.gender],
      ["Days present", card.attendance.days ? `${card.attendance.present} of ${card.attendance.days}` : "Not marked"],
      ["Attendance", card.attendance.pct === null ? "Not marked" : `${card.attendance.pct}%`],
    ],
    tables: [
      {
        heads: [
          { label: "Subject", align: "left" },
          ...components.map((component) => ({ label: component.max ? `${component.short || component.name} /${component.max}` : component.short || component.name, align: "center" as const })),
          { label: "Total", align: "center" },
          { label: "Grade", align: "center" },
          { label: "Pos", align: "center" },
          { label: "Class avg", align: "center" },
          { label: "Remark", align: "left" },
          ...(commented ? [{ label: "Teacher’s comment", align: "left" as const }] : []),
        ],
        rows: card.subjects.map((subject) => [
          subject.subject,
          // A mark is placed by the component it belongs to, never by the order it happens to be held in.
          ...components.map((component) => {
            const hit = subject.components.find((entry) => entry.name === component.name);
            return hit ? String(hit.score === null ? "—" : hit.score === "ABS" ? "ABS" : hit.score) : "—";
          }),
          { text: subject.total === null ? "—" : String(subject.total), bold: true },
          { text: subject.grade ?? "—", bold: true, tone: subject.total === null ? "negative" : subject.total >= 50 ? "positive" : "negative" },
          subject.pos ? (subject.outOf ? `${subject.pos}/${subject.outOf}` : String(subject.pos)) : "—",
          subject.classAvg === null ? "—" : String(subject.classAvg),
          { text: subject.total === null ? "Awaiting the score sheet" : subject.remark || "—" },
          ...(commented ? [subject.comment ?? "—"] : []),
        ]),
      },
    ],
    totals: [
      { label: "Subjects", sub: `${card.passed} at pass mark or above`, value: `${scored.length} of ${card.subjects.length}`, },
      { label: "Total scored", sub: `Out of ${scored.length * 100}`, value: String(card.total), },
      { label: "Average", sub: card.gradeRemark ?? undefined, value: card.average === null ? "—" : String(card.average), tone: "positive" },
      { label: "Position", sub: card.outOf ? `In a class of ${card.outOf}` : "In the class", value: card.position ? String(card.position) : "—", },
      { label: "Grade", value: card.grade ?? "—", },
    ],
    groups: [
      ...card.traits.map((group) => ({ title: group.title, items: group.items.map((item): [string, string] => [item.label, item.value]) })),
      ...(bands.length ? [{ title: "Grading key", items: bands.map((band): [string, string] => [`${band.label} · ${band.remark}`, `${band.min} – ${band.max}`]) }] : []),
    ],
    blocks: [
      { label: "Form master’s remark", body: card.classTeacherRemark || "Not yet written.", by: card.classTeacherBy ? `${card.classTeacherBy} · Form master` : undefined },
      { label: `${view.signatory ?? "Principal"}’s remark`, body: card.principalRemark || "Not yet written.", by: card.principalBy ? `${card.principalBy} · ${view.signatory ?? "Principal"}` : undefined },
    ],
    signatures: [
      // Signed by the role that holds the authority: a school with no Principal appointed does not
      // print an empty line over a title nobody at the school answers to.
      { label: `${view.signatory ?? "Principal"}’s signature`, ...(view.school.signature ? { image: view.school.signature } : {}) },
      { label: "School stamp", ...(view.school.stamp ? { image: view.school.stamp } : {}) },
    ],
    footNote: `${card.resumption ? `Next term begins ${day(card.resumption)}. ` : "The date the next term begins has not been set. "}${card.frameworkNote} ${card.traits.length ? "" : "No character record was entered for this term. "}This card is invalid without the school stamp. A dash is a component nobody entered; ABS is an absence, counted the way the school’s absence rule says.`,
    footRef: `${view.published ? `Issued ${day(view.published)}` : "Issued on publication"}\n${view.school.name}`,
  };
}
