import { getCanonicalRole } from "../../../src/lib/auth/role-architecture";

/**
 * Which of the roles somebody is assigned is simply their own role again (accounts carry the matching system role), and which are
 * added on top of it. Everything added is listed on their record, counted against the template, and can be taken off.
 */
export function isOwnRole(held: { isSystem: boolean; systemRole: string | null }, userRole: string): boolean {
  return held.isSystem && Boolean(held.systemRole) && getCanonicalRole(held.systemRole as never) === getCanonicalRole(userRole as never);
}
