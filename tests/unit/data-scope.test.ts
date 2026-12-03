import { describe, expect, it } from "vitest";

import { isOwnAccountRequest, scopedScreenFor, scopedViewKeys } from "@/lib/domain/data-scope";
import { scopedArgs, scopeWhere, type ScopeIds } from "@/lib/db/scope-filter";

const scope: ScopeIds = { kind: "campus", campusId: "c1", students: ["s1"], arms: ["a1"], staff: ["p1"], users: ["u1"], guardians: ["g1"], subjects: null };

describe("a limited person reads only what is theirs", () => {
  it("narrows pupils, classes and their records", () => {
    expect(scopeWhere("Student", scope)).toEqual({ id: { in: ["s1"] } });
    expect(scopeWhere("ClassRoom", scope)).toEqual({ id: { in: ["a1"] } });
    expect(scopeWhere("Invoice", scope)).toEqual({ studentId: { in: ["s1"] } });
  });

  it("keeps a lookup by id and adds the limit beside it, so another campus's pupil is not found", () => {
    expect(scopedArgs("Student", { where: { id: "s2" } }, scope).where).toEqual({ id: "s2", AND: [{ id: { in: ["s1"] } }] });
  });

  it("narrows the lists a row brings with it", () => {
    const args = scopedArgs("ClassRoom", { include: { students: true } }, scope) as { include: { students: { where: unknown } } };
    expect(args.include.students.where).toEqual({ id: { in: ["s1"] } });
  });

  it("refuses every write and every screen not listed, and leaves their own account alone", () => {
    expect(scopedScreenFor("campus", "GET", "/api/v1/student-records/registry")).not.toBeNull();
    expect(scopedScreenFor("campus", "POST", "/api/v1/student-records/registry")).toBeNull();
    expect(scopedScreenFor("campus", "GET", "/api/v1/audit/log")).toBeNull();
    expect(scopedScreenFor("department", "GET", "/api/v1/fee-management/collections")).toBeNull();
    expect(isOwnAccountRequest("PATCH", "/api/v1/profile/me")).toBe(true);
    expect(scopedViewKeys("department").every((key) => key.endsWith(".view"))).toBe(true);
  });
});
