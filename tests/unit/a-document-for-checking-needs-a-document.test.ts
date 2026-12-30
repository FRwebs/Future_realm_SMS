import { describe, expect, it } from "vitest";

import { stillUnanswered } from "@/components/modules/module-drawer";
import type { FormField } from "@/lib/modules/panels";

/**
 * "Send for verification" on a credential promised the office would check it against the photo attached, and
 * then let it through with no photo: the asset field's value is an object, so the form's own required test
 * ("is this empty text?") always passed it (ST-065).
 */
const photo = { label: "Photo of it", kind: "asset", options: ["No photo", "Attach a photo", "Remove it"], required: true } as FormField;

describe("a document sent for checking", () => {
  it("is not sent on the strength of a pressed button", () => {
    expect(stillUnanswered(photo, undefined)).toBe(true);
    expect(stillUnanswered(photo, { choice: "No photo" })).toBe(true);
    expect(stillUnanswered(photo, { choice: "Attach a photo" })).toBe(true);
  });

  it("goes once a file is actually on it", () => {
    expect(stillUnanswered(photo, { choice: "Attach a photo", data: "data:image/jpeg;base64,/9j/", name: "licence.jpg" })).toBe(false);
  });

  it("leaves an optional photo alone", () => {
    expect(stillUnanswered({ ...photo, required: false } as FormField, { choice: "No photo" })).toBe(false);
  });
});

describe("the fields beside it", () => {
  it("still asks for text, a choice and a list the way it always did", () => {
    expect(stillUnanswered({ label: "Title", kind: "text", required: true } as FormField, "   ")).toBe(true);
    expect(stillUnanswered({ label: "Title", kind: "text", required: true } as FormField, "TRCN licence")).toBe(false);
    expect(stillUnanswered({ label: "Type", kind: "select", options: ["Select…"], required: true } as FormField, "Select…")).toBe(true);
    expect(stillUnanswered({ label: "Arms", kind: "checks", options: [], required: true } as unknown as FormField, [])).toBe(true);
    expect(stillUnanswered({ label: "Arms", kind: "checks", options: [], required: true } as unknown as FormField, ["JSS 1 A"])).toBe(false);
  });

  it("asks nothing of a field that is not required", () => {
    expect(stillUnanswered({ label: "Note", kind: "area" } as FormField, "")).toBe(false);
  });
});
