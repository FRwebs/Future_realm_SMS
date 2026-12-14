import { isOwnAccountRequest } from "../../../src/lib/domain/data-scope";

/**
 * A parent or a student signs in to their own portal, and to nothing else.
 *
 * Every staff screen has its own permission, but a permission is something a controller has to remember to ask for, and several
 * controllers serve more than one kind of person. Nothing else stood between a family's session and the school's internal lists
 * (result-entry windows with who created them, the whole scheme of work including drafts, the timetable builder, the plan and its
 * billing state, the staff directory). Closing the door here, once, for the two kinds of person who are never staff, means a
 * controller that forgets its permission is no longer a leak to families.
 *
 * Only what a portal needs is listed. A new portal route lives under its own prefix and needs no entry; a shared route is added
 * here deliberately, with a reason, after being shown to give away nothing outside the person's own family or school notices.
 */
const OWN_PORTAL: Record<string, RegExp> = {
  PARENT: /^\/v1\/(parent-portal|parent-calendar)(\/|$)/,
  STUDENT: /^\/v1\/(student-portal|student-calendar)(\/|$)/
};

/** Open to anyone signed in or not: a page that confirms a certificate's code, a mail-open pixel, and the school's public forms. */
const SHARED: RegExp[] = [/^\/v1\/public(\/|$)/, /^\/v1\/learning\/verify\/[^/]+$/, /^\/v1\/track(\/|$)/];

const tidy = (path: string) => path.split("?")[0]!.replace(/^\/api(?=\/)/, "").replace(/\/+$/, "");

/**
 * Whether this request is one a person in `role` may make. Null for a role that is not a family's: this rule says nothing about staff.
 */
export function portalMayCall(role: string, method: string, path: string): boolean | null {
  const own = OWN_PORTAL[role];
  if (!own) return null;
  const target = tidy(path);
  return own.test(target) || SHARED.some((pattern) => pattern.test(target)) || isOwnAccountRequest(method, target);
}

export const PORTAL_REFUSAL = "That is not part of your portal.";
