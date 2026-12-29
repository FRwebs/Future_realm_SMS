import { describe, expect, it } from "vitest";

import { givenName } from "@/components/layout/dashboard-shell";

/**
 * An administrator's account is sometimes the school itself rather than a person. The owner of
 * Living Academy is on file as "Living Academy", and the first word of that is "Living" — which
 * is how the phone came to greet them "Good morning, Living" (MO-032).
 *
 * Where the account has no person's name to give, the greeting gives none: "Good morning" on its
 * own is right, and inventing a first name out of an organisation is not.
 */
describe("the name a phone greets somebody by", () => {
  it("gives nothing where the account is the school itself", () => {
    expect(givenName("Living Academy", "Living Academy")).toBe("");
    expect(givenName("living academy", "Living Academy")).toBe("");
    expect(givenName("Living Academy, Ibadan", "Living Academy")).toBe("");
    expect(givenName("Greenfield College", "Greenfield College, Ibadan")).toBe("");
  });

  it("gives the given name of a person at that school", () => {
    expect(givenName("Tunde Adeyemi", "Living Academy")).toBe("Tunde");
    expect(givenName("Ngozi Eze", "Greenfield College, Ibadan")).toBe("Ngozi");
  });

  it("steps past an honorific rather than greeting somebody 'Dr'", () => {
    expect(givenName("Dr Ngozi Eze", "Greenfield College")).toBe("Ngozi");
    expect(givenName("Mrs. Funke Yusuf", "Greenfield College")).toBe("Funke");
    expect(givenName("Alhaji Salisu Mohammed", "Greenfield College")).toBe("Salisu");
  });

  it("still gives a name when the school is not known", () => {
    expect(givenName("Tunde Adeyemi")).toBe("Tunde");
    expect(givenName("Living Academy")).toBe("Living");
  });

  it("gives back what it was handed rather than nothing, when there is only an honorific", () => {
    expect(givenName("Dr", "Greenfield College")).toBe("Dr");
  });
});
