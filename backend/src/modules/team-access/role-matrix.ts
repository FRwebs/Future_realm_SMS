import { BACK_OFFICE_MODULES, type Level } from "./access.shared";

/**
 * What each Back Office role may reach, by default.
 *
 * There was no such default. Every role's access was whatever the endpoint it happened to call checked for,
 * and the grid showed only what somebody had typed in by hand — so Team & Access read "Modules open 0 of 14"
 * and "Nothing set — role rules apply" for every role, no template existed to copy, and a new staff member
 * got no defined access at all. Worse, with nothing set `actionAllowed` answered yes, so the grid was
 * decorative: it was not safe to add anybody but the one Super Admin (BA-076).
 *
 * This is the least each role needs for the job its own description names, written down so it can be read,
 * shown and argued with. It is a default, not a ceiling or a floor: a platform template row for the role
 * overrides it, a person's own grid row overrides that, and a time-bound grant lifts a single module. Platform
 * Owner and Super Admin are not here — they hold everything, in `access.ts`.
 */

export type RoleGrid = Record<string, Level>;

const ALL = BACK_OFFICE_MODULES.map((module) => module.id);

/** Everything not named is closed. Stating the closed ones too would hide the shape behind a wall of NONE. */
const grid = (levels: Partial<Record<(typeof ALL)[number], Level>>): RoleGrid =>
  Object.fromEntries(ALL.map((id) => [id, levels[id] ?? "NONE"])) as RoleGrid;

export const DEFAULT_ROLE_GRID: Record<string, RoleGrid> = {
  /* General platform administration: runs the day-to-day, but does not change who is on the team, what the
     platform charges, or the servers. Those stay with the Platform Owner. */
  PLATFORM_ADMIN: grid({
    schools: "FULL", migration: "EDIT", billing: "EDIT", partners: "EDIT", users: "EDIT",
    communications: "EDIT", support: "EDIT", curriculum: "EDIT", plans: "VIEW",
    infrastructure: "VIEW", security: "VIEW", team: "VIEW", analytics: "VIEW", settings: "VIEW",
  }),

  /* Support: answers schools. Needs to see a school's account and its invoices to explain them, and to work
     its own tickets. It does not change money, plans or anybody's access. */
  SUPPORT_AGENT: grid({
    support: "FULL", schools: "VIEW", users: "VIEW", billing: "VIEW",
    migration: "VIEW", communications: "VIEW", curriculum: "VIEW",
  }),

  /* Sales: partners, commission and the schools they bring in, and the campaigns they send. A sales or
     account manager also approves a promotional campaign, so Communications is Edit, not View. */
  SALES_MANAGER: grid({
    partners: "FULL", schools: "EDIT", communications: "EDIT", migration: "VIEW",
    users: "VIEW", billing: "VIEW", plans: "VIEW", analytics: "VIEW",
  }),

  /* Finance: the platform's own invoices and what came in. Sees the schools and plans behind a figure; does
     not change them. */
  FINANCE_MANAGER: grid({
    billing: "FULL", schools: "VIEW", users: "VIEW", partners: "VIEW", plans: "VIEW", analytics: "VIEW",
  }),

  /* Engineering: the servers, the backups and the feature flags. No reason to reach a child's record, a
     school's money or the support queue to do any of it. */
  DEVELOPER: grid({
    infrastructure: "FULL", plans: "FULL", security: "VIEW", analytics: "VIEW", settings: "VIEW",
  }),
};

/** The default for a role, or an empty grid for one with no default — an unknown role is given nothing here. */
export const defaultGridFor = (role: string): RoleGrid => DEFAULT_ROLE_GRID[role] ?? {};

export const hasDefaultGrid = (role: string): boolean => role in DEFAULT_ROLE_GRID;
