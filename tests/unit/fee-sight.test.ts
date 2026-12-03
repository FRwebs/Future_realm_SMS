import { describe, expect, it } from "vitest";

import { isOwnRole } from "../../backend/src/common/added-roles";
import { feeSightOf, ownSight, sightLabel, widestSight } from "@/lib/domain/fee-sight";

describe("how much of the fees somebody sees", () => {
  it("reads every wording a school can choose", () => {
    expect(["Cannot see fee information", "None", undefined].map(feeSightOf)).toEqual(["none", "none", "none"]);
    expect(["Can see paid or unpaid, never amounts", "Status only"].map(feeSightOf)).toEqual(["status", "status"]);
    expect(["Full amounts", "Can see full amounts", "Can see amounts and record payments"].map(feeSightOf)).toEqual(["amounts", "amounts", "amounts"]);
  });

  it("gives a person what their role gives, whatever an untouched form stored", () => {
    expect(ownSight("Bursar", null)).toBe("amounts");
    expect(ownSight("Bursar", { fees: "Cannot see fee information" })).toBe("amounts");
    expect(ownSight("Form Master", {})).toBe("status");
    expect(ownSight("Subject Teacher", null)).toBe("none");
    expect(ownSight(null, null)).toBe("none");
  });

  it("holds to a level chosen for that person on purpose, narrower or wider", () => {
    expect(ownSight("Bursar", { fees: "Cannot see fee information", feesSet: true })).toBe("none");
    expect(ownSight("Subject Teacher", { fees: "Can see full amounts", feesSet: true })).toBe("amounts");
  });

  it("takes the widest of a person's own level and each role added on top, and loses it with the role", () => {
    expect(sightLabel(widestSight("status", "amounts"))).toBe("Full amounts");
    expect(sightLabel(widestSight("status"))).toBe("Status only");
  });
});

describe("which assigned roles are added on top", () => {
  it("does not count the system role that mirrors the person's own", () => {
    expect(isOwnRole({ isSystem: true, systemRole: "CLASS_TEACHER" }, "CLASS_TEACHER")).toBe(true);
  });

  it("counts a school's own role, and a second built-in one", () => {
    expect(isOwnRole({ isSystem: false, systemRole: null }, "CLASS_TEACHER")).toBe(false);
    expect(isOwnRole({ isSystem: true, systemRole: "BURSAR" }, "CLASS_TEACHER")).toBe(false);
  });
});
