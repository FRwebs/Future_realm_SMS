import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/db/prisma", () => ({ prisma: {} }));

import { receivedOn } from "../../backend/src/common/admission-money";

describe("what one bill has received", () => {
  it("counts a fee payment whole, and admission money only by the part put on this bill", () => {
    const received = receivedOn({
      payments: [{ amount: 4000, admissionApplicationId: null }, { amount: 20000, admissionApplicationId: "a-1" }],
      // A ₦20,000 deposit of which ₦10,000 was this bill; the rest is on the next one or still held.
      allocations: [{ amount: 10000 }],
    });
    expect(received).toBe(14000);
  });
});
