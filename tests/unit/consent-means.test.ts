import { CONSENT_MEANS, CONSENT_MEANS_CHOICES, consentMeansOf } from "../../backend/src/modules/student-records/consent.shared";

describe("how a guardian's consent is recorded at enrolment (SA-251)", () => {
  it("keeps the means the person at the desk named", () => {
    expect(consentMeansOf("In person")).toBe("IN_PERSON");
    expect(consentMeansOf("On a signed form")).toBe("PAPER");
    expect(consentMeansOf("By phone, noted here")).toBe("PHONE");
  });

  it("refuses to record consent as given when nobody said how", () => {
    expect(() => consentMeansOf(undefined)).toThrow(/how the guardian gave consent/);
    expect(() => consentMeansOf("")).toThrow(/how the guardian gave consent/);
    expect(() => consentMeansOf("Telepathy")).toThrow(/how the guardian gave consent/);
  });

  it("offers exactly the words the enrolment form shows", () => {
    expect(CONSENT_MEANS_CHOICES).toEqual(Object.keys(CONSENT_MEANS));
  });
});
