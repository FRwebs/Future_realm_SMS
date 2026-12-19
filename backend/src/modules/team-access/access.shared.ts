/**
 * The Back Office access vocabulary: its modules, the six things a person can do in one, and the levels that
 * stand for sets of those. A leaf on purpose — it reads nothing and imports nothing, so the role matrix and
 * the guard that enforces it can both read it without importing each other.
 */

/** The Back Office modules a person's access is set against, in sidebar order. */
export const BACK_OFFICE_MODULES = [
  { id: "schools", label: "School Accounts" },
  { id: "migration", label: "Onboarding & Migration" },
  { id: "billing", label: "Subscriptions & Billing" },
  { id: "partners", label: "Partners & Commission" },
  { id: "users", label: "Users" },
  { id: "communications", label: "Communications" },
  { id: "support", label: "Support" },
  { id: "curriculum", label: "Curriculum & Academics" },
  { id: "plans", label: "Plans & Features" },
  { id: "infrastructure", label: "Infrastructure" },
  { id: "security", label: "Security & Compliance" },
  { id: "team", label: "Team & Access" },
  { id: "analytics", label: "Analytics & BI" },
  { id: "settings", label: "Settings" }
] as const;

/** The six things a person can do in a module. A level is a shorthand for a set of these; a person can also be given an exact set. */
export const ACTIONS = [
  { id: "view", label: "View" },
  { id: "export", label: "Export" },
  { id: "create", label: "Create" },
  { id: "edit", label: "Edit" },
  { id: "approve", label: "Approve or decide" },
  { id: "delete", label: "Delete" }
] as const;
export type ActionId = (typeof ACTIONS)[number]["id"];
/** What each level allows. Viewing and exporting what you can see go together; Full adds deleting. */
export const LEVEL_ACTIONS: Record<string, readonly ActionId[]> = {
  NONE: [],
  VIEW: ["view", "export"],
  EDIT: ["view", "export", "create", "edit", "approve"],
  FULL: ["view", "export", "create", "edit", "approve", "delete"]
};

export type Level = "NONE" | "VIEW" | "EDIT" | "FULL";
export const RANK: Record<Level, number> = { NONE: 0, VIEW: 1, EDIT: 2, FULL: 3 };
export const LEVELS = new Set<string>(["NONE", "VIEW", "EDIT", "FULL"]);

