import { describe, expect, it } from "vitest";

import { plainRecord, plainWords } from "@/lib/domain/plain-words";

describe("codes read as words in the Back Office", () => {
  it("turns field names, module keys and enums into plain words", () => {
    expect(plainWords("staffProfiles")).toBe("Staff profiles");
    expect(plainWords("StaffProfile")).toBe("Staff profile");
    expect(plainWords("id_cards")).toBe("ID cards");
    expect(plainWords("visitor_management")).toBe("Visitor management");
    expect(plainWords("GRACE_PERIOD")).toBe("Grace period");
  });

  it("reads a stored record as a sentence, not JSON, and leaves identifiers out", () => {
    expect(plainRecord({ status: "GRACE_PERIOD", userId: "cmttz00000000000000000000", reason: "Late payment", mfa: true })).toBe("Status: grace period · Reason: Late payment · MFA: yes");
    expect(plainRecord({ modules: ["Fees", "Reports"], change: { plan: "Standard" } })).toBe("Modules: Fees, Reports · Change: Plan: Standard");
    expect(plainRecord(null)).toBe("");
    expect(plainRecord({ device: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0 Safari/537.36" })).toBe("Device: Chrome on Mac");
  });
});
