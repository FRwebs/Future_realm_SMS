import type { Prisma } from "@prisma/client";

/**
 * What changed between two states of a record: only the fields that differ, as they were and as they are now — the "before" and
 * "after" an audit entry has to carry. Dates travel as ISO strings, money as text, so the log reads the same wherever it is opened.
 */
const NEVER = new Set(["updatedAt", "createdAt"]);

function plain(value: unknown): Prisma.InputJsonValue | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object" && typeof (value as { toFixed?: unknown }).toFixed === "function") return String(value);
  if (typeof value === "object") return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  return value as Prisma.InputJsonValue;
}

export function changeOf(before: object | null | undefined, after: object, only?: string[]): { old: Prisma.InputJsonObject; new: Prisma.InputJsonObject } | null {
  const was = (before ?? {}) as Record<string, unknown>;
  const now = after as Record<string, unknown>;
  const oldValue: Record<string, Prisma.InputJsonValue | null> = {};
  const newValue: Record<string, Prisma.InputJsonValue | null> = {};
  for (const key of only ?? Object.keys(now)) {
    if (NEVER.has(key) || !(key in now)) continue;
    const a = plain(was[key]);
    const b = plain(now[key]);
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    oldValue[key] = a;
    newValue[key] = b;
  }
  return Object.keys(newValue).length ? { old: oldValue as Prisma.InputJsonObject, new: newValue as Prisma.InputJsonObject } : null;
}

/** The reason a person gave for a change, if they gave one. */
export const reasonOf = (body: unknown): string | undefined => {
  const value = (body as { reason?: unknown } | null)?.reason;
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 500) : undefined;
};

type ComponentShape = { code: string; name: string; weight: number; maxScore: number; type: string };

/**
 * What changed between two sets of assessment components, in the words the log shows: one line per thing that changed, by the component's
 * own name — "Exam · Weight  40% → 50%" — and nothing for the components that stayed as they were.
 */
export function componentSetChange(before: ComponentShape[], after: ComponentShape[]): { before: Record<string, string | number | null>; after: Record<string, string | number | null> } {
  const was: Record<string, string | number | null> = {};
  const now: Record<string, string | number | null> = {};
  const prior = new Map(before.map((row) => [row.code, row]));
  const kept = new Set(after.map((row) => row.code));
  const describe = (row: { weight: number; maxScore: number }) => `${row.weight}% of the total · marked out of ${row.maxScore}`;
  for (const row of after) {
    const old = prior.get(row.code);
    if (!old) { was[row.name] = null; now[row.name] = `Added · ${describe(row)}`; continue; }
    if (old.name !== row.name) { was[`${old.name} · Name`] = old.name; now[`${old.name} · Name`] = row.name; }
    if (old.weight !== row.weight) { was[`${row.name} · Weight`] = `${old.weight}%`; now[`${row.name} · Weight`] = `${row.weight}%`; }
    if (old.maxScore !== row.maxScore) { was[`${row.name} · Marked out of`] = old.maxScore; now[`${row.name} · Marked out of`] = row.maxScore; }
    if (old.type !== row.type) { was[`${row.name} · Kind`] = old.type; now[`${row.name} · Kind`] = row.type; }
  }
  for (const row of before) if (!kept.has(row.code)) { was[row.name] = describe(row); now[row.name] = null; }
  return { before: was, after: now };
}
