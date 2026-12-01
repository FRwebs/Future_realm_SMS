
import { amountProblem } from "@/lib/modules/panels";

describe("a phone number or an email typed into a form", () => {
  const text = (label: string) => ({ kind: "text", label });
  it("is checked for its shape as it is typed, so a step does not go on with one that cannot be right", () => {
    expect(amountProblem(text("Mobile number"), "12345")).toMatch(/only 5 digits/);
    expect(amountProblem(text("Next of kin number"), "abc")).toMatch(/digits only/);
    expect(amountProblem(text("Work email"), "qa.bisi@")).toMatch(/not complete/);
    expect(amountProblem(text("Mobile number"), "08031234567")).toBeNull();
    expect(amountProblem(text("Next of kin number"), "")).toBeNull();
  });
  it("leaves other fields alone", () => {
    expect(amountProblem(text("Next of kin"), "Ade, brother")).toBeNull();
  });
});
