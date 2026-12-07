import { describe, expect, it } from "vitest";
import { canAccessPath } from "@/lib/auth/roles";

/** A panel that loads from an address the sign-in gate refuses shows "That record could not be read" and nothing else. */
describe("the addresses record panels load from", () => {
  it("lets staff through to an attendance record, and keeps families out", () => {
    for (const role of ["PROPRIETOR", "PRINCIPAL", "CLASS_TEACHER"] as const) expect(canAccessPath(role, "/attendance/drawers/student/abc"), role).toBe(true);
    expect(canAccessPath("PARENT", "/attendance/drawers/student/abc")).toBe(false);
  });

  it("lets a student open their own scheme file", () => {
    expect(canAccessPath("STUDENT", "/portals/student/scheme/abc")).toBe(true);
  });

  it("sends a wrong address under a module to 'page not found', not to 'not authorised'", () => {
    // "/school-configuration" begins with the gate's old "/school" prefix, so the gate is asked about it.
    expect(canAccessPath("PROPRIETOR", "/school-configuration/zzz-nothing")).toBe(true);
    expect(canAccessPath("PARENT", "/school-configuration/zzz-nothing")).toBe(false);
  });
});
