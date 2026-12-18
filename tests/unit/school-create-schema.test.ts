import { describe, expect, it } from "vitest";

import { schoolCreateSchema } from "../../backend/src/modules/super-admin/super-admin.service";

const good = {
  name: "Greenfield College",
  ownerName: "Ada Obi",
  ownerEmail: "ada@example.com",
  ownerPhone: "08031234567",
  address: "12 Ring Road",
  city: "Ibadan",
  state: "Oyo"
};

const problems = (change: Record<string, unknown>) => {
  const result = schoolCreateSchema.safeParse({ ...good, ...change });
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
};

describe("creating a school", () => {
  it("takes a complete, well-formed school", () => {
    expect(schoolCreateSchema.safeParse(good).success).toBe(true);
  });

  it("refuses markup in the school name", () => {
    expect(problems({ name: "<b>QA</b>" }).join(" ")).toMatch(/cannot contain/);
  });

  it("refuses an administrator named only with numbers", () => {
    expect(problems({ ownerName: "12", adminName: "12" }).join(" ")).toMatch(/needs letters/);
  });

  it("refuses a phone number with letters, and a missing one", () => {
    expect(problems({ ownerPhone: "abcdef" }).join(" ")).toMatch(/digits only/);
    expect(problems({ ownerPhone: "" }).join(" ")).toMatch(/required/);
  });

  it("needs an address, city and state", () => {
    const found = problems({ address: "", city: "", state: "" }).join(" ");
    expect(found).toMatch(/address is required/);
    expect(found).toMatch(/city is required/);
    expect(found).toMatch(/state is required/);
  });
});
