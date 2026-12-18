import { describe, expect, it } from "vitest";

import { consentsPage } from "../../src/lib/modules/live/parent/consents";

/**
 * PA-034 and PA-010: what the rail's badge over "Forms and consents" is made of, and the words on a
 * request once it is closed. Both are read straight off the page the family lands on, so a number in
 * the rail is never a figure the page cannot account for.
 */

vi.mock("../../src/lib/api/server", () => ({
  apiGet: vi.fn(),
  observe: (schema: unknown) => schema,
}));

vi.mock("../../src/lib/api/local-contracts.zod", () => ({ localContracts: new Proxy({}, { get: () => ({}) }) }));

vi.mock("../../src/lib/modules/live/parent/shared", async () => {
  const actual = await vi.importActual<typeof import("../../src/lib/modules/live/parent/shared")>("../../src/lib/modules/live/parent/shared");
  return {
    ...actual,
    loadMe: vi.fn(),
  };
});

import { apiGet } from "../../src/lib/api/server";
import { loadMe } from "../../src/lib/modules/live/parent/shared";

const consent = (over: Partial<Record<string, unknown>> = {}) => ({
  code: "photos", name: "Photography and image use", covers: "Photographs in the newsletter", blocks: "Excluded from every publication",
  required: false, who: "Every guardian", scope: "child", basis: false, version: "standard",
  state: "Not recorded", on: null, how: null, children: [], ...over,
});

const me = (children: Array<{ id: string; first: string }>) => ({
  school: "Greenfield College", children: children.map((kid) => ({ ...kid, name: `${kid.first} Yusuf`, arm: "JSS 3 A", left: false })), sees: ["Fees"],
});

function answers(types: unknown[], forms: unknown[]) {
  (apiGet as unknown as ReturnType<typeof vi.fn>).mockImplementation((url: string) =>
    Promise.resolve(url.includes("/forms") ? { today: "2026-12-16", forms } : { types })
  );
}

describe("what the Forms and consents badge is made of", () => {
  it("names both halves for the whole family, counting a child consent once per child", async () => {
    (loadMe as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(me([{ id: "s1", first: "Daniel" }, { id: "s2", first: "Maryam" }]));
    answers([consent(), consent({ code: "channels", name: "Notification channels", scope: "family" })], []);
    const page = await consentsPage("all", {});
    expect(page.desc).toContain("3 consents the school has never had an answer to");
    expect(page.desc).not.toContain("form");
  });

  it("says nothing is waiting where every consent is answered and no form is open", async () => {
    (loadMe as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(me([{ id: "s1", first: "Daniel" }]));
    answers([consent({ state: "Given", on: "2026-10-01", how: "In the portal" })], []);
    const page = await consentsPage("all", {});
    expect(page.desc).toContain("Nothing is waiting for you here");
  });

  it("gives the Consents tab its own count on a child's page", async () => {
    (loadMe as unknown as ReturnType<typeof vi.fn>).mockResolvedValue(me([{ id: "s1", first: "Daniel" }]));
    answers([consent(), consent({ code: "health", name: "Health and welfare" })], []);
    const page = await consentsPage("s1", {});
    expect(page.tabs?.find((tab) => tab.label === "Consents")?.count).toBe(2);
    expect(page.desc).toContain("for Daniel");
  });
});
