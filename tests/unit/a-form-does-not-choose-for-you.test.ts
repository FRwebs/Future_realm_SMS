import { describe, expect, it } from "vitest";

import { CHOOSE, pick } from "@/lib/modules/live/m7-forms";
import { stillUnanswered } from "@/components/modules/module-drawer";
import { incidentDrawer, changeDrawer, concernDrawer } from "@/lib/modules/live/t8-students";
import type { FormField } from "@/lib/modules/panels";

/**
 * Forms opened with a choice already made, which reads as an answer somebody gave. On My Students that meant
 * an incident, a safeguarding concern or a record change started on whoever came first alphabetically, so a
 * teacher in a hurry could report the wrong child (ST-064).
 */
const children = [
  { id: "s1", name: "Aisha Abubakar", adm: "GFC/25/JSS3-01", arm: "JSS 3 B" },
  { id: "s2", name: "Daniel Yusuf", adm: "GFC/25/JSS3-09", arm: "JSS 3 B" },
].map((child) => ({ ...child, roll: 1, classId: "c1", own: true, attendance: null, flags: [], guardian: null }));

const field = (fields: FormField[] | undefined, label: string) => fields?.find((entry) => entry.label === label);
const valueOf = (fields: FormField[] | undefined, label: string) => (field(fields, label) as { value?: string } | undefined)?.value;

describe("a choice the form must not make for you", () => {
  it("starts on a prompt and cannot be left there", () => {
    const made = pick("Band", ["Excellent", "Very good"]) as FormField & { options: string[]; value: string };
    expect(made.value).toBe(CHOOSE);
    expect(made.options[0]).toBe(CHOOSE);
    expect(made.required).toBe(true);
    expect(stillUnanswered(made, CHOOSE)).toBe(true);
    expect(stillUnanswered(made, "Excellent")).toBe(false);
  });

  it("still takes a value where context really decides it", () => {
    const made = pick("Band", ["Excellent", "Very good"], { value: "Very good" }) as FormField & { value: string };
    expect(made.value).toBe("Very good");
  });
});

describe("reporting a child from My Students", () => {
  it("names nobody until the teacher does", () => {
    for (const drawer of [incidentDrawer(children), concernDrawer(children), changeDrawer(children)]) {
      expect(valueOf(drawer.fields, "Child")).toBe(CHOOSE);
    }
  });

  it("keeps the child whose record it was opened from", () => {
    const drawer = incidentDrawer(children, { id: "s2" });
    expect(valueOf(drawer.fields, "Child")).toBe("Daniel Yusuf · JSS 3 B · GFC/25/JSS3-09");
  });

  it("does not decide what kind of incident it was, or what should change", () => {
    expect(valueOf(incidentDrawer(children).fields, "What kind of incident")).toBe(CHOOSE);
    expect(valueOf(changeDrawer(children).fields, "What should change")).toBe(CHOOSE);
  });
});
