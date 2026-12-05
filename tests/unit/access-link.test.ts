import { afterEach, describe, expect, it, vi } from "vitest";

import { canHandOver } from "../../backend/src/common/access-link";

const person = { email: "ada@school.ng" };

afterEach(() => vi.unstubAllEnvs());

describe("who may be shown a link that sets someone's password", () => {
  it("is handed over while no mail service is connected, because nobody could otherwise get in", () => {
    vi.stubEnv("SMTP_HOST", "");
    expect(canHandOver(person)).toBe(true);
  });

  it("is never handed over once mail is connected and the person has a real address", () => {
    vi.stubEnv("SMTP_HOST", "smtp.example.ng");
    vi.stubEnv("SMTP_PORT", "587");
    expect(canHandOver(person)).toBe(false);
  });

  it("is still handed over for an account mail cannot reach", () => {
    vi.stubEnv("SMTP_HOST", "smtp.example.ng");
    vi.stubEnv("SMTP_PORT", "587");
    expect(canHandOver({ email: null })).toBe(true);
    expect(canHandOver({ email: "ada@school.local" })).toBe(true);
  });
});
