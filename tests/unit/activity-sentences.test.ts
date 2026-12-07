import { describe, expect, it } from "vitest";
import { auditSentence } from "@/lib/modules/live/m1-command-center";

const entry = (action: string, entityType: string, count = 1) => ({ actor: "Ada Obi", action, entityType, count }) as never;

describe("the activity feed", () => {
  it("reads as something a person would say", () => {
    expect(auditSentence(entry("IMPERSONATE", "User"))).toBe("Ada Obi opened a support session as one of the school's accounts");
    expect(auditSentence(entry("APPROVE", "ApprovalRequest"))).toBe("Ada Obi approved a request");
    expect(auditSentence(entry("UPDATE", "User"))).toBe("Ada Obi changed an account");
    expect(auditSentence(entry("SUSPEND", "StaffProfile"))).toBe("Ada Obi suspended a staff record");
  });
});
