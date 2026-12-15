import { describe, expect, it } from "vitest";

import { askDrawer } from "@/lib/modules/live/student/shared";

const people = [{ id: "t1", name: "Aisha Bamidele", role: "Form master" }];

describe("a student's question about a result", () => {
  it("offers the results to pick from and sends the choice as the result", () => {
    const drawer = askDrawer(people, { topic: "A question about a result", results: ["Mathematics · 72 B"] }) as { fields: Array<{ label: string; options?: string[] }>; submit: { map: Record<string, string> } };
    expect(drawer.fields.find((field) => field.label === "Which result?")?.options).toEqual(["Not about one result", "Mathematics · 72 B"]);
    expect(drawer.submit.map["Which result?"]).toBe("result");
  });

  it("asks nothing about a result for any other question", () => {
    const drawer = askDrawer(people, { topic: "A question about work" }) as { fields: Array<{ label: string }>; submit: { map: Record<string, string> } };
    expect(drawer.fields.some((field) => field.label === "Which result?")).toBe(false);
    expect(drawer.submit.map["Which result?"]).toBeUndefined();
  });
});
