import { describe, expect, it } from "vitest";

import { shownOptions } from "@/components/modules/field";
import { registerSubjectsDrawer } from "@/lib/modules/live/m3-forms";
import type { FormField } from "@/lib/modules/panels";

const arms = [
  { id: "p1", name: "Primary 1 A", roll: 10, capacity: 30 },
  { id: "j1", name: "JSS 1 A", roll: 10, capacity: 30 },
];
const teaching = {
  term: null, schoolCeiling: 30, subjectArms: [], teachers: [], invalidCombinations: [], subjectCount: 2,
  catalogue: [
    { id: "s1", name: "Arabic", code: "ARB", category: "Core", department: null, offers: "Primary 1–3", armIds: ["p1"] },
    { id: "s2", name: "Arabic", code: "ARB", category: "Core", department: null, offers: "JSS 1–3", armIds: ["j1"] },
  ],
};

describe("a tick list that follows another field", () => {
  it("offers only the arms of the chosen subject's own stage", () => {
    const drawer = registerSubjectsDrawer(teaching as never, arms as never);
    const offer = (drawer as { fields: FormField[] }).fields.find((field) => field.label === "Offer to")!;
    expect(shownOptions(offer, { Subject: "Arabic · ARB · Primary 1–3" })).toEqual(["Primary 1 A"]);
    expect(shownOptions(offer, { Subject: "Arabic · ARB · JSS 1–3" })).toEqual(["JSS 1 A"]);
  });
});
