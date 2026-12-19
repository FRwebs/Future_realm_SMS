import { describe, expect, it } from "vitest";

import { BACK_OFFICE_MODULES, LEVEL_ACTIONS, type Level } from "../../backend/src/modules/team-access/access.shared";
import { DEFAULT_ROLE_GRID, defaultGridFor, hasDefaultGrid } from "../../backend/src/modules/team-access/role-matrix";

const MODULE_IDS = BACK_OFFICE_MODULES.map((module) => module.id);
/** Every platform role that is not Platform Owner or Super Admin, both of which hold everything in access.ts. */
const SCOPED_ROLES = ["PLATFORM_ADMIN", "SUPPORT_AGENT", "SALES_MANAGER", "FINANCE_MANAGER", "DEVELOPER"];

/**
 * BA-076. Team & Access read "Modules open 0 of 14" and "Nothing set — role rules apply" for every role,
 * there were no templates to copy, and a role with nothing set was answered yes by `actionAllowed` — so the
 * grid was decorative and no staff member but the one Super Admin could be added safely.
 */
describe("the default access of a Back Office role", () => {
  it("covers every scoped platform role", () => {
    for (const role of SCOPED_ROLES) expect(hasDefaultGrid(role), role).toBe(true);
  });

  it("gives every role an answer for every module, so none is left unset", () => {
    for (const role of SCOPED_ROLES) {
      const roleGrid = defaultGridFor(role);
      expect(Object.keys(roleGrid).sort(), role).toEqual([...MODULE_IDS].sort());
      for (const id of MODULE_IDS) expect(["NONE", "VIEW", "EDIT", "FULL"], `${role}.${id}`).toContain(roleGrid[id]);
    }
  });

  it("opens each role on the work its own description names", () => {
    expect(defaultGridFor("SUPPORT_AGENT").support).toBe("FULL");
    expect(defaultGridFor("SALES_MANAGER").partners).toBe("FULL");
    expect(defaultGridFor("FINANCE_MANAGER").billing).toBe("FULL");
    expect(defaultGridFor("DEVELOPER").infrastructure).toBe("FULL");
    expect(defaultGridFor("DEVELOPER").plans).toBe("FULL");
  });

  it("closes what a role has no business in", () => {
    expect(defaultGridFor("DEVELOPER").billing).toBe("NONE");
    expect(defaultGridFor("DEVELOPER").users).toBe("NONE");
    expect(defaultGridFor("SUPPORT_AGENT").billing).toBe("VIEW");
    expect(defaultGridFor("SUPPORT_AGENT").partners).toBe("NONE");
    expect(defaultGridFor("SUPPORT_AGENT").settings).toBe("NONE");
    expect(defaultGridFor("FINANCE_MANAGER").infrastructure).toBe("NONE");
    expect(defaultGridFor("SALES_MANAGER").support).toBe("NONE");
  });

  it("leaves changing the team to the Platform Owner — nobody scoped may edit Team & Access", () => {
    for (const role of SCOPED_ROLES) {
      const level = defaultGridFor(role).team as Level;
      expect(LEVEL_ACTIONS[level], role).not.toContain("edit");
    }
  });

  it("gives nothing at all to a role it has never heard of", () => {
    expect(defaultGridFor("TEACHER")).toEqual({});
    expect(hasDefaultGrid("SUPER_ADMIN")).toBe(false);
    expect(hasDefaultGrid("PLATFORM_OWNER")).toBe(false);
  });

  it("names only real modules", () => {
    for (const roleGrid of Object.values(DEFAULT_ROLE_GRID)) {
      for (const id of Object.keys(roleGrid)) expect(MODULE_IDS).toContain(id);
    }
  });
});
