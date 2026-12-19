import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { EMAIL_MFA_ROLES, needsSecondStep, twoStepFor } from "../../backend/src/common/two-step";

const guard = readFileSync(new URL("../../backend/src/auth/session.guard.ts", import.meta.url), "utf8");

/**
 * SA-006 / BA-087 / BA-011. A school's leaders — owner, Proprietor, Principal, Bursar — must confirm each
 * sign-in with a second step, but the only one built is a code emailed at sign-in, and it is skipped while no
 * mail server is connected, because a code that cannot be sent would shut a school out of its own records.
 * `REQUIRE_SCHOOL_AUTHENTICATOR=on` closes that without waiting for a mail server: the leader uses an
 * authenticator app instead, which the platform already supports.
 */
describe("holding a school leader to a second step", () => {
  it("knows which roles owe one", () => {
    for (const role of ["SCHOOL_OWNER", "PROPRIETOR", "PRINCIPAL", "BURSAR"]) expect(needsSecondStep(role), role).toBe(true);
    for (const role of ["TEACHER", "PARENT", "STUDENT", "SUBJECT_TEACHER"]) expect(needsSecondStep(role), role).toBe(false);
    expect(EMAIL_MFA_ROLES.has("SCHOOL_OWNER")).toBe(true);
  });

  it("still says a second step is required even where no code can be emailed", () => {
    // `required` is about the role; `byEmail` is about whether a code can actually reach them.
    expect(twoStepFor("SCHOOL_OWNER").required).toBe(true);
    expect(twoStepFor("TEACHER").required).toBe(false);
  });

  it("is off unless somebody switches it on, so nobody is shut out by a deploy", () => {
    expect(guard).toMatch(/process\.env\.REQUIRE_SCHOOL_AUTHENTICATOR !== "on"/);
  });

  it("leaves a leader the profile where the app is set up, and the way out", () => {
    const match = /const SETTING_IT_UP = (\/.*\/);/.exec(guard);
    expect(match, "the exempt-path pattern").not.toBeNull();
    const exempt = new RegExp(match![1].slice(1, -1));
    expect(exempt.test("/api/v1/profile/me/mfa/setup")).toBe(true);
    expect(exempt.test("/api/v1/profile/me/mfa/confirm")).toBe(true);
    expect(exempt.test("/api/v1/profile/me")).toBe(true);
    expect(exempt.test("/api/v1/auth/logout")).toBe(true);
    // Everything else in the school is held until the app is on.
    expect(exempt.test("/api/v1/students")).toBe(false);
    expect(exempt.test("/api/v1/finance/payments")).toBe(false);
    expect(exempt.test("/api/v1/profiles/me-too")).toBe(false);
  });

  it("holds only a school's leaders, never the platform's own team", () => {
    expect(guard).toMatch(/isPlatformRole\(session\.role as never\) \|\| !needsSecondStep\(role\)/);
  });

  it("asks for an app rather than refusing without saying why", () => {
    expect(guard).toMatch(/Add an authenticator app on My account to carry on/);
  });
});
