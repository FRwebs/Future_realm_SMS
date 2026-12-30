import { describe, expect, it } from "vitest";

import { leavesThePage, plainClick } from "@/lib/ui/leaving";

/**
 * A phone asks before work typed on a screen is thrown away — the bottom tabs, the bar's arrow and the
 * phone's own Back all go through the history guard (MO-036). A laptop has none of those: a teacher leaves a
 * half-marked register by clicking the rail, the header, a breadcrumb or a "Back to …" pill, and the marks
 * went with nothing asked (ST-055). This is the test the shell runs on each click before it lets one through.
 */
const here = { origin: "https://school.test", pathname: "/attendance/register/jss-3-b", search: "?date=2026-04-14" };
const link = (href: string, extra: { target?: string; download?: boolean } = {}) => leavesThePage({ href, ...extra }, here);

describe("whether following a link would lose what is typed", () => {
  it("catches the rail, the header and a breadcrumb", () => {
    expect(link("/command-center/today")).toBe(true);
    expect(link("/attendance/mark")).toBe(true);
    expect(link("https://school.test/score-entry-results/enter")).toBe(true);
  });

  it("catches the same page carrying a different day", () => {
    expect(link("/attendance/register/jss-3-b?date=2026-04-15")).toBe(true);
  });

  it("lets a link that stays on this page through", () => {
    expect(link("/attendance/register/jss-3-b?date=2026-04-14")).toBe(false);
    expect(link("#the-roll")).toBe(false);
    expect(link("")).toBe(false);
  });

  it("does not ask about a link that opens somewhere else", () => {
    expect(link("/command-center/today", { target: "_blank" })).toBe(false);
    expect(link("/reports/term.pdf", { download: true })).toBe(false);
    expect(link("https://waec.org.ng/timetable")).toBe(false);
    expect(link("tel:08036660021")).toBe(false);
    expect(link("mailto:office@school.test")).toBe(false);
  });
});

describe("which clicks follow a link at all", () => {
  const press = (over: Partial<Parameters<typeof plainClick>[0]> = {}) =>
    plainClick({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false, ...over });

  it("is the plain left press, and nothing else", () => {
    expect(press()).toBe(true);
    expect(press({ button: 1 })).toBe(false);
    expect(press({ metaKey: true })).toBe(false);
    expect(press({ ctrlKey: true })).toBe(false);
    expect(press({ shiftKey: true })).toBe(false);
    expect(press({ altKey: true })).toBe(false);
  });

  it("leaves alone a press something else has already handled", () => {
    expect(press({ defaultPrevented: true })).toBe(false);
  });
});
