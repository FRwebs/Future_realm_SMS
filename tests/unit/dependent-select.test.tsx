// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";

import { Field, shownOptions } from "@/components/modules/field";
import { enrolDrawer } from "@/lib/modules/live/m8-forms";
import type { EnrolOptions } from "@/lib/modules/live/m8-types";
import type { FormField } from "@/lib/modules/panels";

vi.mock("@/components/layout/phone-shell", () => ({ usePhoneKind: () => null }));

const arm: FormField = { label: "Class arm", kind: "select", options: ["Any", "P1 A", "P2 A"], value: "Any", optionsBy: { field: "Level", options: { "Primary 1": ["Any", "P1 A"], "Primary 2": ["Any", "P2 A"] } } } as FormField;

function Harness() {
  const [values, setValues] = useState<Record<string, unknown>>({ Level: "Primary 1", "Class arm": "P1 A" });
  return (
    <>
      <button onClick={() => setValues((current) => ({ ...current, Level: "Primary 2" }))}>Move level</button>
      <Field field={arm} value={values["Class arm"]} values={values} setValue={(next) => setValues((current) => ({ ...current, "Class arm": next }))} />
      <output data-testid="answer">{String(values["Class arm"])}</output>
    </>
  );
}

describe("a select whose list follows another field", () => {
  it("offers only the chosen level's options and moves off an answer that is no longer on the list", async () => {
    render(<Harness />);
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Any", "P1 A"]);
    await userEvent.click(screen.getByRole("button", { name: "Move level" }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["Any", "P2 A"]);
    expect(screen.getByTestId("answer")).toHaveTextContent("Any");
  });

  it("falls back to the whole list when the governing field holds nothing known", () => {
    expect(shownOptions(arm, { Level: "" })).toEqual(["Any", "P1 A", "P2 A"]);
  });
});

describe("the enrolment form", () => {
  const data = { admissionNumber: "1", levels: ["Primary 1", "Primary 2"], arms: [{ id: "a", name: "P1 A", level: "Primary 1", seats: 3 }, { id: "b", name: "P2 A", level: "Primary 2", seats: 3 }], terms: ["Third Term 2026/2027", "First Term 2026/2027"], currentTerm: "First Term 2026/2027", guardians: [] } as EnrolOptions;
  const fields = () => enrolDrawer(data).steps!.flatMap((step) => step.fields);

  it("enters a child into the term the school is in, not the newest one", () => {
    const term = fields().find((field) => field.label === "Entry term") as Extract<FormField, { kind: "select" }>;
    expect(term.value).toBe("First Term 2026/2027");
  });

  it("lists only the arms of the chosen level", () => {
    const arms = fields().find((field) => field.label === "Class arm") as Extract<FormField, { kind: "select" }>;
    expect(shownOptions(arms, { Level: "Primary 2" })).toEqual(["Any arm with space", "P2 A"]);
  });
});
