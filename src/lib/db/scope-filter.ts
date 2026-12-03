import { Prisma, type PrismaClient } from "@prisma/client";

/**
 * A person limited to a department or a campus reads only those records, wherever in the product the question is asked.
 *
 * While such a person's read is being answered, the API holds the ids that are theirs (backend/common/data-scope). Every query on
 * a model that holds a pupil, a class, a member of staff or a guardian is narrowed to those ids here, including the lists a query
 * brings along with it, so no screen has to remember to. A row that belongs to nobody in particular is left out: when in doubt,
 * it is not shown. Writes are not narrowed here — a limited person cannot make any (the session guard refuses them).
 */

export type ScopeIds = {
  kind: "department" | "campus";
  campusId: string | null;
  students: string[];
  arms: string[];
  staff: string[];
  users: string[];
  guardians: string[];
  /** A department's subjects; null for a campus, which teaches them all. */
  subjects: string[] | null;
};

declare global {
  var __prismaScopeFilter__: boolean | undefined;
  /** The ids the request being served is limited to, or nothing when it is not limited. */
  var __dataScope__: (() => ScopeIds | undefined) | undefined;
}

type Where = Record<string, unknown>;
type Args = Record<string, unknown> & { where?: Where; include?: Record<string, unknown>; select?: Record<string, unknown> };

const READS = new Set(["findMany", "findFirst", "findFirstOrThrow", "findUnique", "findUniqueOrThrow", "count", "aggregate", "groupBy"]);

type Model = (typeof Prisma.dmmf.datamodel.models)[number];
let models: Map<string, Model> | null = null;
const modelOf = (name: string) => {
  models ??= new Map(Prisma.dmmf.datamodel.models.map((model) => [model.name, model]));
  return models.get(name);
};

const among = (ids: string[]) => ({ in: ids });

/** The condition a model's rows must meet to be inside the scope, or null for records that are nobody's (settings, reference data). */
export function scopeWhere(name: string, scope: ScopeIds): Where | null {
  const model = modelOf(name);
  if (!model) return null;
  const has = (field: string) => model.fields.find((entry) => entry.name === field && entry.kind === "scalar" && !entry.isList);
  const relation = (field: string, type: string) => model.fields.some((entry) => entry.name === field && entry.kind === "object" && entry.type === type && !entry.isList);

  const rules: Where[] = [];
  if (name === "Student") rules.push({ id: among(scope.students) });
  else if (name === "ClassRoom") rules.push({ id: among(scope.arms) });
  else if (name === "StaffProfile") rules.push({ id: among(scope.staff) });
  else if (name === "Guardian") rules.push({ id: among(scope.guardians) });
  else if (name === "User") rules.push({ id: among(scope.users) });
  // Applicants are not yet anybody's pupil: only the campus they applied to places them.
  else if (name === "AdmissionApplication") rules.push(scope.campusId ? { campusId: scope.campusId } : { id: among([]) });
  // The closest thing a row belongs to decides: the pupil before the class they happened to be in when it was written.
  else if (has("studentId")) rules.push({ studentId: among(scope.students) });
  else if (has("classId")) rules.push({ classId: among(scope.arms) });
  else if (has("currentClassId")) rules.push({ currentClassId: among(scope.arms) });
  else if (has("staffId")) rules.push({ staffId: among(scope.staff) });
  else if (has("guardianId")) rules.push({ guardianId: among(scope.guardians) });
  else if (relation("invoice", "Invoice")) rules.push({ invoice: { studentId: among(scope.students) } });
  else if (relation("payment", "Payment")) rules.push({ payment: { studentId: among(scope.students) } });
  else if (has("userId")) rules.push({ userId: among(scope.users) });
  else if (has("actorId")) rules.push({ actorId: among(scope.users) });

  const subject = has("subjectId");
  if (scope.subjects && subject && name !== "Subject") {
    // A row with no subject (the daily register) is not another department's.
    rules.push(subject.isRequired ? { subjectId: among(scope.subjects) } : { OR: [{ subjectId: null }, { subjectId: among(scope.subjects) }] });
  }
  if (scope.subjects && name === "Subject") rules.push({ id: among(scope.subjects) });
  return rules.length ? (rules.length === 1 ? rules[0]! : { AND: rules }) : null;
}

const narrowed = (where: Where | undefined, rule: Where): Where => (where ? { AND: [where, rule] } : rule);

/** Lists brought along with a row (include, select, counts) are narrowed too; a single related row cannot be, and is the row's own. */
function narrowNested(name: string, args: Args, scope: ScopeIds): Args {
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
        next[field] = narrowCount(model, value, scope);
        continue;
      }
      const info = model.fields.find((entry) => entry.name === field && entry.kind === "object");
      if (!info) continue;
      let nested: Args = value === true ? {} : { ...(value as Args) };
      const rule = info.isList ? scopeWhere(info.type, scope) : null;
      if (rule) nested.where = narrowed(nested.where, rule);
      nested = narrowNested(info.type, nested, scope);
      next[field] = Object.keys(nested).length ? nested : value;
    }
    out[key] = next;
  }
  return out;
}

function narrowCount(model: Model, value: unknown, scope: ScopeIds): unknown {
  const asked = value === true ? Object.fromEntries(model.fields.filter((field) => field.kind === "object" && field.isList).map((field) => [field.name, true])) : (value as { select?: Record<string, unknown> }).select;
  if (!asked) return value;
  const select = Object.fromEntries(Object.entries(asked).map(([field, wanted]) => {
    const info = model.fields.find((entry) => entry.name === field && entry.kind === "object");
    const rule = info && wanted ? scopeWhere(info.type, scope) : null;
    if (!rule) return [field, wanted];
    const own = wanted === true ? {} : (wanted as Args);
    return [field, { ...own, where: narrowed(own.where, rule) }];
  }));
  return { select };
}

/** The arguments a read is actually run with while it is limited. Exported so it can be tested without a database. */
export function scopedArgs(model: string, args: unknown, scope: ScopeIds): Args {
  const given = (args ?? {}) as Args;
  const next = narrowNested(model, given, scope);
  const rule = scopeWhere(model, scope);
  if (!rule) return next;
  // A lookup by unique key keeps its key where Prisma needs it and gains the rule beside it.
  const where = next.where;
  const existing = where?.AND ? (Array.isArray(where.AND) ? where.AND : [where.AND]) : [];
  return { ...next, where: where ? { ...where, AND: [...existing, rule] } : rule };
}

export function installScopeFilter(client: PrismaClient) {
  if (globalThis.__prismaScopeFilter__) return;
  globalThis.__prismaScopeFilter__ = true;
  client.$use(async (params, next) => {
    const scope = globalThis.__dataScope__?.();
    if (!scope || !params.model || !READS.has(params.action)) return next(params);
    params.args = scopedArgs(params.model, params.args, scope);
    return next(params);
  });
}
