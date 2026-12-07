import { z } from "zod";

import { sayWhatIsWrong } from "../../backend/src/common/api-exception.filter";

describe("what a refused input says", () => {
  it("says what is wrong in words, not the validator's report", () => {
    const result = z.object({ email: z.string().email(), name: z.string().min(2) }).safeParse({ email: "nope", name: "A" });
    expect(result.success).toBe(false);
    const said = sayWhatIsWrong((result as { error: z.ZodError }).error);
    expect(said).toBe("Email is not a complete email address. Name is too short.");
  });

  it("keeps our own sentences and replaces the library's", () => {
    const result = z.object({ kinPhone: z.string(), amount: z.number().min(0), name: z.string().min(3, "Give the child's full name.") }).safeParse({ amount: -2, name: "A" });
    expect(sayWhatIsWrong((result as { error: z.ZodError }).error)).toBe("Kin phone is needed. Amount cannot be below 0. Give the child's full name.");
  });

  it("says how many more there are past the first three", () => {
    const result = z.object({ a: z.string(), b: z.string(), c: z.string(), d: z.string(), e: z.string() }).safeParse({});
    expect(sayWhatIsWrong((result as { error: z.ZodError }).error)).toMatch(/\(and 2 more\)$/);
  });
});
