import { renderToStaticMarkup } from "react-dom/server";

import { describe, expect, it, vi } from "vitest";

import { PanelRows } from "@/components/modules/panel-renderer";
import { remarksTab } from "@/lib/modules/live/m6-remarks";
import type { RemarksOverview } from "@/lib/modules/live/m6-types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => "/" }));
vi.mock("@/lib/api/server", () => ({ observe: (schema: unknown) => ({ observed: schema }), apiGet: async () => ({}) }));

/**
 * A remark saved as a draft is not on the card, so it is rightly not counted as written. But the tracker
 * showed only the written figure, so a form master who had just saved one read "0 of 1" and "Not started"
 * in red against their own name — which is what QA reported as the screen not updating after a save. The
 * count was right and the work was safe; the screen simply never said so.
 */
const term = { id: "t1", name: "Second Term", session: "2025/2026" };

const remarks = (over: Partial<RemarksOverview> = {}): RemarksOverview => ({
  term, levels: ["JSS 1"], level: null, arms: [{ id: "a1", name: "JSS 1 A", level: "JSS 1" }], arm: null, label: "the whole school",
  students: [{ id: "s1", classId: "a1", arm: "JSS 1 A", name: "Ada Obi", adm: "GFC/1", average: 78, band: "Excellent", attendance: 96, teacher: "Draft", reviewed: false, state: "Remark owed", flags: [], roll: 1 }],
  tracker: [{ classId: "a1", arm: "JSS 1 A", owner: "Mrs Okoye", ownerId: "u1", written: 0, drafts: 1, roll: 1, state: "In progress" }],
  kpis: { students: 1, teacherIn: 0, waiting: 0, reviewed: 0, firstWaiting: null, first: { classId: "a1", id: "s1" } },
  publishDate: null, bands: ["Excellent", "Weak"], unavailable: false, school: "Greenfield", owing: [{ id: "u1", name: "Mrs Okoye" }], ...over,
});

const markup = (over: Partial<RemarksOverview> = {}) => renderToStaticMarkup(<PanelRows rows={remarksTab(remarks(over), "Greenfield").rows} />);

describe("a remark saved as a draft shows on the tracker", () => {
  it("says the draft is there, beside the written count", () => {
    const html = markup();

    expect(html).toContain("0 of 1 form master remarks");
    expect(html).toContain("1 saved as a draft");
  });

  it("says what is in draft and what is still owed", () => {
    expect(markup()).toContain("1 in draft, 1 owed");
  });

  it("says nothing about drafts where there are none", () => {
    const html = markup({ tracker: [{ classId: "a1", arm: "JSS 1 A", owner: "Mrs Okoye", ownerId: "u1", written: 0, drafts: 0, roll: 1, state: "Not started" }] });

    expect(html).toContain("0 of 1 form master remarks");
    expect(html).not.toContain("saved as a draft");
    expect(html).toContain("1 owed");
  });
});
