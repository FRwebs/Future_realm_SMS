import { describe, expect, it } from "vitest";

import { spilled } from "@/components/modules/module-workspace";
import type { PanelAction } from "@/lib/modules/panels";

const acts = (labels: string[]): PanelAction[] => labels.map((label) => ({ label, href: `/${label}` }) as PanelAction);

/**
 * A phone is never shown the head card, so an action that only lives there cannot be reached at
 * all — which is how the pages lifted out of Leave, Appraisal and Payroll would have been lost on
 * a phone.
 *
 * A phone now draws every one of a page's launchers in its own quick-buttons row under the title,
 * where the design puts them (MO-023) — so nothing spills there at all. What spills is for a
 * laptop, whose head card has room for only two: the rest go to the first panel's strip, marked so
 * a phone does not show them a second time.
 */
describe("the head's actions on a phone", () => {
  it("spills to the laptop only what its head card has no room for", () => {
    const primary: PanelAction = { label: "Decide them" };
    const out = spilled(acts(["Leave policy", "Balances", "Export the register"]), primary);
    // One place on the head beside a primary, so "Leave policy" is already there.
    expect(out.map((act) => act.label)).toEqual(["Balances", "Export the register"]);
    expect(out.every((act) => act.laptopOnly)).toBe(true);
  });

  it("keeps two for the head when there is no primary", () => {
    const out = spilled(acts(["KPI sets", "Moderate", "Export"]));
    expect(out.map((act) => act.label)).toEqual(["Export"]);
    expect(out.every((act) => act.laptopOnly)).toBe(true);
  });

  it("spills nothing a phone would then say twice", () => {
    expect(spilled(acts(["KPI sets", "Moderate"])).map((act) => act.label)).toEqual([]);
    expect(spilled(acts(["Only one"]), { label: "Primary" }).map((act) => act.label)).toEqual([]);
  });

  it("has nothing to spill when a tab offers no launchers", () => {
    expect(spilled(undefined, { label: "Export for review" })).toEqual([]);
  });
});
