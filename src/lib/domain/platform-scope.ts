/**
 * Which schools a Back Office person's queries may reach (Platform Admin BRD, Section A and M11.2).
 *
 *  Global     every school.
 *  Region     schools in the states on the person's profile, plus the schools they look after.
 *  Portfolio  the schools the person is the account manager of.
 *  Assigned   the schools the person looks after, plus any school with a support ticket assigned to them.
 *  Partner    the schools registered to the partners the person manages.
 *  Own        only the schools the person added themselves.
 *  None       no school at all.
 *
 * Each role has a default; a profile can set another. A person with states on their profile and no explicit scope is read as Region, as
 * they always were.
 */

export type PlatformScopeKey = "GLOBAL" | "REGION" | "PORTFOLIO" | "ASSIGNED" | "PARTNER" | "OWN" | "NONE";

export const PLATFORM_SCOPES: Record<PlatformScopeKey, { label: string; meaning: string }> = {
  GLOBAL: { label: "Global", meaning: "Every school on the platform." },
  REGION: { label: "Region", meaning: "Schools in the states set on the profile, and the schools they are account manager of." },
  PORTFOLIO: { label: "Portfolio", meaning: "Only the schools they are account manager of." },
  ASSIGNED: { label: "Assigned", meaning: "The schools they are account manager of and any school with a support ticket assigned to them." },
  PARTNER: { label: "Partner", meaning: "Schools registered to the partners they manage." },
  OWN: { label: "Own", meaning: "Only the schools they added themselves." },
  NONE: { label: "None", meaning: "No school's data." },
};

export const PLATFORM_SCOPE_KEYS = Object.keys(PLATFORM_SCOPES) as PlatformScopeKey[];
export const isPlatformScope = (value: string): value is PlatformScopeKey => (PLATFORM_SCOPE_KEYS as string[]).includes(value);

/** What each role starts with when nobody has chosen. */
export const ROLE_DEFAULT_SCOPE: Record<string, PlatformScopeKey> = {
  PLATFORM_OWNER: "GLOBAL",
  SUPER_ADMIN: "GLOBAL",
  PLATFORM_ADMIN: "GLOBAL",
  FINANCE_MANAGER: "GLOBAL",
  DEVELOPER: "GLOBAL",
  SUPPORT_AGENT: "ASSIGNED",
  SALES_MANAGER: "REGION",
};

/** The scope in force for a person: the one on the profile, else Region when states are set, else the role's default. */
export function effectiveScope(role: string, profile: { dataScope?: string | null; scopeStates?: string[] } | null | undefined): PlatformScopeKey {
  if (role === "PLATFORM_OWNER" || role === "SUPER_ADMIN") return "GLOBAL";
  if (profile?.dataScope && isPlatformScope(profile.dataScope)) return profile.dataScope;
  if (profile?.scopeStates?.length) return "REGION";
  return ROLE_DEFAULT_SCOPE[role] ?? "GLOBAL";
}
