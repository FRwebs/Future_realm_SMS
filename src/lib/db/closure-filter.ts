import { AsyncLocalStorage } from "node:async_hooks";
import { Prisma, type PrismaClient } from "@prisma/client";

/**
 * A day the school was closed counts for nothing in attendance, wherever attendance is counted.
 *
 * Registers refuse a closed day, but a closure can be put on the calendar after a register was taken for it. Those marks stay on
 * file and are left out of every read — rates, registers, record pages, family and student views, returns — in one place, from the
 * calendar itself, so removing the closure brings them back. The exceptions ask for it: the school's own raw export, and the
 * checks that must know whether anything at all was ever recorded (`keepingClosedDays`).
 */

declare global {
  var __prismaClosureFilter__: boolean | undefined;
  var __forgetClosures__: (() => void) | undefined;
}

type Closure = { schoolId: string; from: Date; until: Date };
type Where = Record<string, unknown>;
type Args = Record<string, unknown> & { where?: Where; include?: Record<string, unknown>; select?: Record<string, unknown> };

const LISTS = new Set(["findMany", "findFirst", "findFirstOrThrow", "count", "aggregate", "groupBy"]);
const MARKS = "StudentAttendance";
const TTL = 10_000;
const DAY = 86_400_000;

const keep = new AsyncLocalStorage<true>();
/** Reads inside `work` see every mark, closed days included. */
export const keepingClosedDays = <T>(work: () => Promise<T>): Promise<T> => keep.run(true, async () => await work());

const dayOf = (date: Date) => new Date(`${date.toISOString().slice(0, 10)}T00:00:00.000Z`);

/** The condition that leaves the closed days out, or null when no school has closed one. Exported to be tested without a database. */
export function outsideClosures(closures: Closure[], schoolId?: unknown): Where | null {
  const mine = typeof schoolId === "string" ? closures.filter((entry) => entry.schoolId === schoolId) : closures;
  return mine.length ? { NOT: { OR: mine.map((entry) => ({ schoolId: entry.schoolId, date: { gte: entry.from, lt: entry.until } })) } } : null;
}

export const closureOf = (event: { schoolId: string; startsAt: Date; endsAt: Date }): Closure => ({
  schoolId: event.schoolId,
  from: dayOf(event.startsAt),
  until: new Date(dayOf(event.endsAt > event.startsAt ? event.endsAt : event.startsAt).getTime() + DAY),
});

let models: Map<string, (typeof Prisma.dmmf.datamodel.models)[number]> | null = null;
const modelOf = (name: string) => {
  models ??= new Map(Prisma.dmmf.datamodel.models.map((model) => [model.name, model]));
  return models.get(name);
};

const narrowed = (where: Where | undefined, rule: Where): Where => (where ? { AND: [where, rule] } : rule);

/** Marks brought along with a pupil or a class (include, select, _count) are narrowed too. */
export function withoutClosedMarks(name: string, args: Args, rule: Where): Args {
  const model = modelOf(name);
  if (!model) return args;
  const out: Args = { ...args };
  for (const key of ["include", "select"] as const) {
    const shape = out[key];
    if (!shape) continue;
    const next: Record<string, unknown> = { ...shape };
    for (const [field, value] of Object.entries(shape)) {
      if (!value) continue;
      if (field === "_count") {
        const asked = (value as { select?: Record<string, unknown> }).select;
        if (!asked) continue;
        next[field] = {
          select: Object.fromEntries(Object.entries(asked).map(([counted, wanted]) => {
            const info = model.fields.find((entry) => entry.name === counted && entry.kind === "object");
            if (!wanted || info?.type !== MARKS) return [counted, wanted];
            const own = wanted === true ? {} : (wanted as Args);
            return [counted, { ...own, where: narrowed(own.where, rule) }];
          })),
        };
        continue;
      }
      const info = model.fields.find((entry) => entry.name === field && entry.kind === "object");
      if (!info) continue;
      let nested: Args = value === true ? {} : { ...(value as Args) };
      if (info.isList && info.type === MARKS) nested.where = narrowed(nested.where, rule);
      nested = withoutClosedMarks(info.type, nested, rule);
      next[field] = Object.keys(nested).length ? nested : value;
    }
    out[key] = next;
  }
  return out;
}

let cached: Closure[] | null = null;
let readAt = 0;

async function read(client: PrismaClient): Promise<Closure[]> {
  if (cached && Date.now() - readAt < TTL) return cached;
  const events = await client.calendarEvent.findMany({ where: { schoolClosed: true, campusId: null }, select: { schoolId: true, startsAt: true, endsAt: true } });
  cached = events.map(closureOf);
  readAt = Date.now();
  return cached;
}

export function installClosureFilter(client: PrismaClient) {
  if (globalThis.__prismaClosureFilter__) return;
  globalThis.__prismaClosureFilter__ = true;
  globalThis.__forgetClosures__ = () => { cached = null; readAt = 0; };

  client.$use(async (params, next) => {
    const model = params.model;
    if (!model || model === "CalendarEvent" || !LISTS.has(params.action) || keep.getStore()) return next(params);
    const args = (params.args ?? {}) as Args;
    const bringsMarks = model === MARKS || JSON.stringify([args.include ?? null, args.select ?? null]).includes("ttendance");
    if (!bringsMarks) return next(params);

    const closures = await read(client);
    const rule = outsideClosures(closures, model === MARKS ? args.where?.schoolId : undefined);
    if (!rule) return next(params);
    const nested = withoutClosedMarks(model, args, rule);
    params.args = model === MARKS ? { ...nested, where: narrowed(nested.where, rule) } : nested;
    return next(params);
  });
}
