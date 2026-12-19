import { describe, expect, it } from "vitest";

import { passwordIsAcceptable, whyPasswordIsRefused } from "../../src/lib/domain/password-rule";

/**
 * BA-087. The rule was "at least 8 characters" and nothing else, on accounts holding children's records and a
 * school's fees — so `password`, `12345678` and a person's own surname all passed.
 */
describe("what a password is refused for", () => {
  it("still asks for the length first, and says the number", () => {
    expect(whyPasswordIsRefused("short")).toBe("Use at least 8 characters.");
    expect(whyPasswordIsRefused("")).toBe("Choose a password.");
    expect(whyPasswordIsRefused("short", {}, 12)).toBe("Use at least 12 characters.");
    expect(whyPasswordIsRefused("        ")).toMatch(/not spaces/);
  });

  it("refuses the passwords guessed first", () => {
    for (const guess of ["password", "Password", "12345678", "letmein123", "admin123", "changeme", "qwertyuiop"]) {
      expect(passwordIsAcceptable(guess), guess).toBe(false);
    }
  });

  it("refuses one character over and over, and a straight run of the keyboard", () => {
    expect(whyPasswordIsRefused("aaaaaaaaaa")).toMatch(/same character/);
    expect(whyPasswordIsRefused("abcdefghij")).toMatch(/straight run/);
    expect(whyPasswordIsRefused("jihgfedcba")).toMatch(/straight run/);
    expect(whyPasswordIsRefused("sdfghjkl")).toMatch(/straight run/);
  });

  it("refuses a password built from the person's own name, email or school", () => {
    const who = { email: "adebello@greenfield.ng", firstName: "Ade", lastName: "Bello", organisation: "Greenfield College" };
    expect(whyPasswordIsRefused("Bello2020!", who)).toMatch(/your name/);
    expect(whyPasswordIsRefused("adebello.2020", who)).toMatch(/your email address|your name/);
    expect(whyPasswordIsRefused("greenfield99", who)).toMatch(/school's name/);
  });

  it("does not refuse half the alphabet over a three-letter surname", () => {
    expect(passwordIsAcceptable("ezekwesili-rain-42", { lastName: "Eze" })).toBe(true);
  });

  it("accepts a password that is none of those things", () => {
    expect(whyPasswordIsRefused("copper-lantern-47", { email: "adebello@greenfield.ng", organisation: "Greenfield College" })).toBeNull();
    expect(passwordIsAcceptable("Tr0mbone#Mango")).toBe(true);
  });

  it("gives one reason, not a list of everything to avoid", () => {
    const reason = whyPasswordIsRefused("password");
    expect(reason).toBeTypeOf("string");
    expect(reason?.split(". ").filter(Boolean).length).toBeLessThanOrEqual(2);
  });
});
