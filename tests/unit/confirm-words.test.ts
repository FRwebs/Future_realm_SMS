import { describe, expect, it } from "vitest";

import { confirmWords } from "@/components/modules/module-drawer";

const by = {
  toggle: "When it goes live", on: "Draft — nothing is billed.", off: "Publishes now — {students} to {families}.", ticks: "Classes",
  counts: { "JSS 1": { students: 3, families: [1, 2, 3] }, "JSS 2": { students: 2, families: [3, 4] } },
};

describe("what the confirm box says before a fee structure is made", () => {
  it("says a draft bills nobody", () => {
    expect(confirmWords(by, { "When it goes live": true, Classes: ["JSS 1"] })).toBe("Draft — nothing is billed.");
  });

  it("counts an invoice a child and each family once across the ticked classes", () => {
    expect(confirmWords(by, { "When it goes live": false, Classes: ["JSS 1", "JSS 2"] })).toBe("Publishes now — 5 invoices to 4 families.");
  });
});
