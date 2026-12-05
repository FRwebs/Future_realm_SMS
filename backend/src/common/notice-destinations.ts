/**
 * Where a notice opens. A notice that tells a person something has happened must take them to the screen where they act on it, so every
 * bell item has a place to go: the link the sender stored with it, or — for the families' portals — the page its words are about.
 */
const PARENT: Array<[RegExp, string]> = [
  [/attendance alert|absence|absent|late arrival/i, "/portals/parent/attendance"],
  [/explanation|request|submission|correction|concern|collect/i, "/portals/parent/requests"],
  [/form needs your answer/i, "/portals/parent/consents?tab=Forms%20to%20sign"],
  [/fee|invoice|payment|receipt|balance|bill/i, "/portals/parent/fees"],
  [/result|report card|score/i, "/portals/parent/results"],
  [/consent|permission/i, "/portals/parent/consents"],
  [/message|notice|announcement|school/i, "/portals/parent/messages"],
];

const STUDENT: Array<[RegExp, string]> = [
  [/answered|question|message/i, "/portals/student/messages"],
  [/assignment|homework/i, "/portals/student/assignments"],
  [/result|report card|score|mark/i, "/portals/student/results"],
  [/attendance|absent/i, "/portals/student/attendance"],
  [/timetable|lesson/i, "/portals/student/timetable"],
];

export function noticeDestination(kind: "parent" | "student", title: string, metadata?: unknown): string | null {
  const stored = (metadata as { link?: unknown } | null)?.link;
  if (typeof stored === "string" && stored.startsWith("/")) return stored;
  return (kind === "parent" ? PARENT : STUDENT).find(([pattern]) => pattern.test(title))?.[1] ?? null;
}
