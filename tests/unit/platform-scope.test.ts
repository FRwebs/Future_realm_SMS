import { describe, expect, it } from "vitest";

import { effectiveScope } from "../../src/lib/domain/platform-scope";

describe("a Back Office person's data scope", () => {
  it("starts from the default for the role: Support Assigned, Sales Region, the rest Global", () => {
    expect(effectiveScope("SUPPORT_AGENT", null)).toBe("ASSIGNED");
    expect(effectiveScope("SALES_MANAGER", null)).toBe("REGION");
    expect(effectiveScope("FINANCE_MANAGER", null)).toBe("GLOBAL");
    expect(effectiveScope("PLATFORM_ADMIN", undefined)).toBe("GLOBAL");
  });

  it("follows the profile when it names a scope", () => {
    expect(effectiveScope("SUPPORT_AGENT", { dataScope: "PORTFOLIO", scopeStates: [] })).toBe("PORTFOLIO");
    expect(effectiveScope("FINANCE_MANAGER", { dataScope: "NONE" })).toBe("NONE");
  });

  it("reads states on a profile with no scope as Region, as it always was", () => {
    expect(effectiveScope("PLATFORM_ADMIN", { dataScope: null, scopeStates: ["Lagos"] })).toBe("REGION");
  });

  it("never narrows the owner or the Super Admin", () => {
    expect(effectiveScope("PLATFORM_OWNER", { dataScope: "NONE", scopeStates: ["Lagos"] })).toBe("GLOBAL");
    expect(effectiveScope("SUPER_ADMIN", { dataScope: "PORTFOLIO" })).toBe("GLOBAL");
  });

  it("ignores a scope it does not know", () => {
    expect(effectiveScope("SUPPORT_AGENT", { dataScope: "EVERYTHING" })).toBe("ASSIGNED");
  });
});
