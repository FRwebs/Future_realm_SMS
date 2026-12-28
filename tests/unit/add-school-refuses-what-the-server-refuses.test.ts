import { describe, expect, it } from "vitest";

import { wizardSchema } from "../../src/components/super-admin/add-school-wizard";

/** A school that would be accepted: every value the form asks for, filled in properly. */
const good = {
  schoolName: "Greenfield College", slug: "greenfield", country: "Nigeria", state: "Lagos", city: "Ikeja",
  lga: "Ikeja", address: "12 Allen Avenue, Ikeja", schoolType: "Private", curriculum: "Nigerian NERDC",
  levels: { PRIMARY: true }, studentCount: "120", cacNumber: "RC123456",
  firstName: "Ade", lastName: "Bello", position: "Proprietor", gender: "MALE",
  email: "ade@greenfield.ng", phone: "08030000000", sendChannels: { Email: true },
  tier: "STANDARD", accountType: "Paid", trialEndDate: "", billingCycle: "Termly", leadSource: "",
  partnerName: "", accountManager: "", notificationCredits: "", internalNote: "",
};

const refusalFor = (over: Record<string, unknown>) => {
  const result = wizardSchema.safeParse({ ...good, ...over });
  return result.success ? null : result.error.issues.map((issue) => issue.message).join(" | ");
};

/**
 * BA-090. The server refuses markup, a name with no letters, a phone number that is not one, and an empty
 * address, city or state — but the form let every one of them through and opened the next step. QA typed
 * '<b>QA</b>', -5 students, CAC 'hello', no city, no LGA, no address and no levels, then first name '1', last
 * name '2' and phone 'abcdef', and reached the end of the wizard each time.
 */
describe("what Add school refuses before it moves on", () => {
  it("accepts a school that is properly filled in", () => {
    expect(refusalFor({})).toBeNull();
  });

  it("refuses the exact values the manual test typed", () => {
    expect(refusalFor({ schoolName: "<b>QA</b>" })).toMatch(/cannot contain < or >/);
    expect(refusalFor({ studentCount: "-5" })).toMatch(/cannot be negative/);
    expect(refusalFor({ studentCount: "-3" })).toMatch(/cannot be negative/);
    expect(refusalFor({ cacNumber: "hello" })).toMatch(/CAC number is digits/);
    expect(refusalFor({ city: "" })).toMatch(/Enter the city or town/);
    expect(refusalFor({ lga: "" })).toMatch(/local government area/);
    expect(refusalFor({ address: "" })).toMatch(/street address/);
    expect(refusalFor({ levels: {} })).toMatch(/at least one level/);
    expect(refusalFor({ firstName: "1" })).toMatch(/first name needs letters/);
    expect(refusalFor({ lastName: "2" })).toMatch(/last name needs letters/);
    expect(refusalFor({ phone: "abcdef" })).toMatch(/not a mobile number/);
  });

  it("refuses a city that is only digits, which an earlier retest got through", () => {
    expect(refusalFor({ city: "123" })).toMatch(/city or town needs letters/);
  });

  it("takes a mobile number written either way, and refuses one that is neither", () => {
    expect(refusalFor({ phone: "+2348030000000" })).toBeNull();
    expect(refusalFor({ phone: "0803 000 0000" })).toBeNull();
    expect(refusalFor({ phone: "0123456789" })).toMatch(/not a mobile number/);
  });

  it("leaves the optional entries optional", () => {
    expect(refusalFor({ studentCount: "", cacNumber: "" })).toBeNull();
  });

  it("asks for an LGA only where there is a list to choose from", () => {
    expect(refusalFor({ country: "Ghana", state: "Greater Accra", lga: "" })).toBeNull();
  });
});
