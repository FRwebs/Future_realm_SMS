import { assertLga } from "../../backend/src/modules/super-admin/lga";

describe("a school's LGA", () => {
  it("must be one of the state's own", () => {
    expect(() => assertLga("Nigeria", "Lagos", "Ikeja")).not.toThrow();
    expect(() => assertLga("Nigeria", "Kano", "Ikeja")).toThrow(/not a local government area of Kano/);
    expect(() => assertLga("Nigeria", "Lagos", "ikeja lga")).toThrow();
  });

  it("is optional, and free text where the country has no list", () => {
    expect(() => assertLga("Nigeria", "Lagos", "")).not.toThrow();
    expect(() => assertLga("Nigeria", "Lagos", undefined)).not.toThrow();
    expect(() => assertLga("Kenya", "Nairobi", "Westlands")).not.toThrow();
  });
});
