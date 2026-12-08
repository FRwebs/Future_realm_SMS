import { describe, expect, it, vi } from "vitest";

const exception = vi.fn();
vi.mock("../../backend/src/common/self-approval", () => ({ standingException: (...args: unknown[]) => exception(...args) }));

import { sayWhoDecides } from "../../backend/src/common/who-decides";

const principal = { id: "u-1", firstName: "Tunde", lastName: "Adeyemi", role: "PRINCIPAL" };

describe("saying who can decide a request before it is sent", () => {
  it("names the people, not a role nobody holds", async () => {
    const who = await sayWhoDecides("s-1", [principal]);
    expect(who.nobody).toBe(false);
    expect(who.line).toContain("Tunde Adeyemi");
  });

  it("says there is nobody else, and what would fix it", async () => {
    exception.mockResolvedValue(null);
    const who = await sayWhoDecides("s-1", []);
    expect(who.line).toBe("Nobody but you");
    expect(who.note).toContain("Staff & Access");
    expect(who.note).toContain("standing exception");
  });

  it("says a standing exception will be used where one is recorded", async () => {
    exception.mockResolvedValue({ by: "Owner", reason: "Only authority", at: "2026-12-01" });
    expect((await sayWhoDecides("s-1", [])).note).toContain("decide it yourself under the standing exception");
  });

  it("never offers the exception for leave", async () => {
    exception.mockResolvedValue({ by: "Owner", reason: "Only authority", at: "2026-12-01" });
    expect((await sayWhoDecides("s-1", [], { exception: false })).note).not.toContain("standing exception");
  });

  it("warns that one person cannot take both steps on a published result", async () => {
    expect((await sayWhoDecides("s-1", [principal], { twoSteps: true })).note).toContain("needs a second person");
  });
});
