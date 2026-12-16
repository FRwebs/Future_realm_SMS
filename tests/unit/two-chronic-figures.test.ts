import { describe, expect, it, vi } from "vitest";

/**
 * SA-158: "Chronic absence cases 1" sat beside "0 chronic" on the same page, which reads as the
 * page contradicting itself. Both figures were right and they count different things: a case is
 * opened once and kept until somebody closes it, so it outlives the child's spell below the line.
 * Each now says which it is.
 *
 * SA-220: the bell is ordered newest first on `sentAt`, which is nullable — and Postgres puts
 * NULLs first in a descending order, so one notice written without a date (a discipline incident)
 * pinned itself above every dated one. That is the "new item sits 5th" QA saw.
 */

vi.mock("../../src/lib/api/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/api/server")>()),
  apiGet: vi.fn(),
  observe: (schema: unknown) => schema,
}));
vi.mock("../../src/lib/api/local-contracts.zod", () => ({ localContracts: new Proxy({}, { get: () => ({}) }) }));

import { logTab } from "../../src/lib/modules/live/m4-log";

const POLICY = { target: 95, watch: 90, chronic: 85, minDays: 10, excused: "Left out of the total" };

const log = (over: Record<string, unknown> = {}) =>
  ({
    term: { name: "Second Term", id: "t1" },
    schoolDays: 42,
    plannedDays: 60,
    since: null,
    weeks: [1, 2],
    policy: POLICY,
    kpis: {
      rate: 91,
      best: null,
      worst: null,
      // One case is open; nobody is under the line on today's figures.
      chronic: 1,
      formal: 1,
      corrections: { all: 0, awaiting: 0 },
    },
    flagged: [],
    trend: [],
    arms: [],
    corrections: [],
    ...over,
  }) as unknown as Parameters<typeof logTab>[0];

const OPTIONS = { school: "Living Academy", staff: [], students: [], arms: [] };

const tab = (over?: Record<string, unknown>) => logTab(log(over), OPTIONS);
const panels = (over?: Record<string, unknown>) => JSON.stringify(tab(over));

describe("an open case and a child below the line are different figures", () => {
  it("does not label the two with the same word", () => {
    const text = panels();
    expect(text).toContain("Chronic absence cases");
    expect(text).toContain("below the line today");
    // The bare "N chronic" tag was the half of the pair that said nothing about what it counted.
    expect(text).not.toContain("0 chronic");
  });

  it("says why they can differ, where the smaller one is shown", () => {
    expect(panels()).toContain("A case stays open until somebody closes it");
  });

  it("still offers a way in when a case is open but nobody is below the line today", () => {
    expect(tab().launchers?.[0]?.label).toBe("Open the chronic absence cases");
  });

  it("offers nothing to open when there is neither a case nor anybody below the line", () => {
    expect(tab({ kpis: { ...log().kpis, chronic: 0, formal: 0 } }).launchers ?? []).toHaveLength(0);
  });
});
