import { describe, expect, it } from "vitest";

import { familyIsTold } from "@/lib/domain/attendance-words";

/**
 * The register's absence alert fired only when a register was first sent. A child moved onto absent afterwards
 * — by a same-day edit, or by a correction approved days later — was marked away and nobody told their family
 * (ST-056). This is the rule both routes now ask before they send.
 */
describe("whether a corrected mark reaches the family", () => {
  it("tells them when a child is moved onto absent", () => {
    expect(familyIsTold("PRESENT", "ABSENT")).toBe(true);
    expect(familyIsTold("LATE", "ABSENT")).toBe(true);
    expect(familyIsTold("EXCUSED", "ABSENT")).toBe(true);
  });

  it("withdraws the alert when the child turns out to have been there", () => {
    expect(familyIsTold("ABSENT", "PRESENT")).toBe(true);
    expect(familyIsTold("ABSENT", "LATE")).toBe(true);
    expect(familyIsTold("ABSENT", "EXCUSED")).toBe(true);
  });

  it("stays quiet about the school's own record keeping", () => {
    expect(familyIsTold("PRESENT", "LATE")).toBe(false);
    expect(familyIsTold("LATE", "EXCUSED")).toBe(false);
  });

  it("does not send twice for a mark that did not move", () => {
    expect(familyIsTold("ABSENT", "ABSENT")).toBe(false);
    expect(familyIsTold("PRESENT", "PRESENT")).toBe(false);
  });
});
