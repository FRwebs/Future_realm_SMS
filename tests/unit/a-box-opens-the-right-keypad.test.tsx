// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";

import { Field } from "@/components/modules/field";
import { text } from "@/lib/modules/live/m7-forms";

/**
 * Amounts, marks, phone numbers and email addresses were all plain text boxes, so every one of
 * them opened the letter keyboard: a parent entering what they paid had to find the number row,
 * and an "@" was three taps away (MO-024).
 *
 * The keypad is read from the box itself — what it is called, and whether a figure's limits are
 * set on it — because an explicit type was never given to most of these fields.
 */
const box = (field: Parameters<typeof Field>[0]["field"]) => {
  render(<Field field={field} value="" setValue={() => {}} />);
  return screen.getByLabelText(field.label) as HTMLInputElement;
};

describe("the keypad a box opens", () => {
  it("opens the number pad for a box with a figure's limits on it", () => {
    const input = box(text("How much", { amount: { min: 1, max: 250_000, over: "More than is owed." } }));
    expect(input.inputMode).toBe("decimal");
  });

  it("opens the number pad for a figure named as one, even with no limits set", () => {
    for (const label of ["Marks available", "Periods a day", "Number of children", "Capacity"]) {
      const input = box(text(label, {}));
      expect(input.inputMode, label).toBe("decimal");
      screen.getByLabelText(label).remove();
    }
  });

  it("opens the dialler for a phone number, and keeps it a tel box so a leading zero survives", () => {
    const input = box(text("Phone number", {}));
    expect(input.type).toBe("tel");
    expect(input.inputMode).toBe("tel");
    expect(input.autocomplete).toBe("tel");
  });

  it("opens the email keyboard for an email address", () => {
    const input = box(text("Email address", {}));
    expect(input.type).toBe("email");
    expect(input.inputMode).toBe("email");
  });

  it("leaves an ordinary box, and one with its own type, alone", () => {
    expect(box(text("Why", {})).inputMode).toBe("");
    screen.getByLabelText("Why").remove();
    const day = box(text("First day", { type: "date" }));
    expect(day.type).toBe("date");
    expect(day.inputMode).toBe("");
  });

  it("gives every box a thumb-sized target and text an iPhone will not zoom in on", () => {
    const input = box(text("Why", {}));
    // 16px is the size below which Safari zooms the page and leaves it zoomed; 44px is the target
    // the mobile design asks for. Both are set for phone widths only — the laptop keeps its own.
    expect(input.className).toContain("max-md:text-[16px]");
    expect(input.className).toContain("max-md:min-h-[46px]");
  });
});
