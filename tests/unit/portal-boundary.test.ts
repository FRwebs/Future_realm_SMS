import { portalMayCall } from "../../backend/src/common/portal-boundary";

describe("what a parent or a student may call", () => {
  it("lets each reach their own portal and account, and not the other's", () => {
    expect(portalMayCall("PARENT", "GET", "/api/v1/parent-portal/overview")).toBe(true);
    expect(portalMayCall("PARENT", "POST", "/api/v1/parent-portal/payments")).toBe(true);
    expect(portalMayCall("STUDENT", "GET", "/api/v1/student-portal/today?x=1")).toBe(true);
    expect(portalMayCall("PARENT", "GET", "/api/v1/student-portal/today")).toBe(false);
    expect(portalMayCall("STUDENT", "GET", "/api/v1/parent-portal/overview")).toBe(false);
  });

  it("keeps the shell they need: sign-in, their own profile, notices, the school frame", () => {
    for (const path of ["/api/v1/auth/login", "/api/v1/profile/me", "/api/v1/profile/me/activity", "/api/v1/notifications/mine", "/api/v1/dashboard/context", "/api/v1/platform-sync", "/api/v1/learning/verify/ABC123"]) {
      expect(portalMayCall("PARENT", "GET", path)).toBe(true);
      expect(portalMayCall("STUDENT", "GET", path)).toBe(true);
    }
  });

  it("refuses the staff lists a family used to be able to read", () => {
    for (const path of [
      "/api/v1/operations/result-entry-windows",
      "/api/v1/nigeria-operations/curriculum",
      "/api/v1/class-structure/timetables",
      "/api/v1/communications/announcements",
      "/api/v1/entitlements",
      "/api/v1/configuration",
      "/api/v1/staff/payroll",
      "/api/v1/teacher-workspace/learning/catalogue",
      "/api/v1/curriculum-catalogue",
      "/api/v1/sync/replay"
    ]) {
      expect(portalMayCall("PARENT", "GET", path)).toBe(false);
      expect(portalMayCall("STUDENT", "POST", path)).toBe(false);
    }
  });

  it("says nothing about staff, whose own permissions decide", () => {
    expect(portalMayCall("TEACHER", "GET", "/api/v1/operations/result-entry-windows")).toBeNull();
    expect(portalMayCall("PRINCIPAL", "GET", "/api/v1/staff/payroll")).toBeNull();
  });
});
