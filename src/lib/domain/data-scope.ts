/**
 * The data scopes that limit a person who is not a teacher to part of the school, and exactly what such a person may open.
 *
 * A limited person only reads. They may open the screens listed here, whose records the server filters to their department or
 * campus, and their own account. Everything else is refused: a screen is added here once it has been shown to give away nothing
 * outside the scope, never before. Teachers are not limited this way; they are held to what they teach (backend/common/teaching-scope).
 */

export type ScopeKind = "department" | "campus";

export const DEPARTMENT_SCOPE = "Their whole department";
export const CAMPUS_SCOPE = "A single campus";

export const ENFORCED_SCOPES: Record<string, ScopeKind> = { [DEPARTMENT_SCOPE]: "department", [CAMPUS_SCOPE]: "campus" };

type Screen = { key: string; label: string; href: string; api: RegExp[] };

const PEOPLE: Screen = { key: "staff-access.directory.view", label: "Staff & Access · People", href: "/staff-access/directory", api: [/^\/v1\/staff-access\/directory$/, /^\/v1\/staff-access\/staff\/[^/]+$/] };

export const SCOPED_SCREENS: Record<ScopeKind, Screen[]> = {
  campus: [
    { key: "student-records.registry.view", label: "Student Records · Registry", href: "/student-records/registry", api: [/^\/v1\/student-records\/registry$/, /^\/v1\/student-records\/students\/[^/]+$/, /^\/v1\/student-records\/students\/[^/]+\/results\/[^/]+$/] },
    { key: "attendance.register.view", label: "Attendance · Register", href: "/attendance/register", api: [/^\/v1\/attendance-management\/register$/, /^\/v1\/attendance-management\/register\/[^/]+\/day$/] },
    { key: "attendance.log.view", label: "Attendance · Log", href: "/attendance/log", api: [/^\/v1\/attendance-management\/log$/, /^\/v1\/attendance-management\/register\/[^/]+\/(week|trend)$/, /^\/v1\/attendance-management\/students\/[^/]+$/] },
    PEOPLE,
    { key: "parents-guardians.guardians.view", label: "Parents & Guardians · Guardians", href: "/parents-guardians/guardians", api: [/^\/v1\/parents-guardians\/guardians$/, /^\/v1\/parents-guardians\/guardians\/(?!options$)[^/]+$/] },
    { key: "fee-management.collections.view", label: "Fee Management · Collections", href: "/fee-management/collections", api: [/^\/v1\/fee-management\/collections$/, /^\/v1\/fee-management\/families\/[^/]+$/] },
  ],
  department: [
    PEOPLE,
    { key: "student-records.registry.view", label: "Student Records · Registry", href: "/student-records/registry", api: [/^\/v1\/student-records\/registry$/] },
  ],
};

/** What every signed-in person needs whatever their scope: signing in and out, their own account and notices, and the frame of the page. */
const OWN: Array<{ methods: string[]; path: RegExp }> = [
  { methods: ["GET", "POST", "PATCH", "DELETE"], path: /^\/v1\/auth(\/|$)/ },
  { methods: ["GET", "POST", "PATCH", "DELETE"], path: /^\/v1\/profile\/me(\/|$)/ },
  { methods: ["GET", "POST", "PATCH"], path: /^\/v1\/notifications(\/|$)/ },
  { methods: ["GET", "POST"], path: /^\/v1\/memberships(\/|$)/ },
  { methods: ["GET"], path: /^\/v1\/dashboard\/context$/ },
  { methods: ["GET"], path: /^\/v1\/platform-sync$/ },
  { methods: ["GET"], path: /^\/v1\/school\/[^/]+\/roles-management\/permissions\/my$/ },
  { methods: ["POST"], path: /^\/v1\/telemetry(\/|$)/ },
];

const tidy = (path: string) => path.split("?")[0]!.replace(/^\/api(?=\/)/, "").replace(/\/+$/, "");

export function isOwnAccountRequest(method: string, path: string): boolean {
  const target = tidy(path);
  return OWN.some((entry) => entry.methods.includes(method) && entry.path.test(target));
}

export function scopedScreenFor(kind: ScopeKind, method: string, path: string): Screen | null {
  if (method !== "GET" && method !== "HEAD") return null;
  const target = tidy(path);
  return SCOPED_SCREENS[kind].find((screen) => screen.api.some((pattern) => pattern.test(target))) ?? null;
}

export const scopedViewKeys = (kind: ScopeKind): string[] => SCOPED_SCREENS[kind].map((screen) => screen.key);
