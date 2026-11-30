import { oversightTab } from "@/lib/modules/live/m1-command-center";
import type { Overview } from "@/lib/modules/live/m3-types";

vi.mock("@/lib/api/server", () => ({ apiGet: vi.fn(), observe: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getServerSession: vi.fn() }));
vi.mock("@/lib/api/platform-sync", () => ({ linkIsOpen: () => true, switchedOffSlugs: async () => new Set<string>() }));
vi.mock("@/lib/modules/live/m1-trial", () => ({ sampleRow: vi.fn(), trialRow: vi.fn() }));
vi.mock("@/lib/modules/live/m3-class-timetable", () => ({ loadOverview: vi.fn() }));

const arm = (id: string, formMaster: boolean, uncoveredSubjects = 0) => ({ id, name: id, isActive: true, formMaster: formMaster ? { id: "t", name: "T" } : null, uncoveredSubjects }) as unknown as Overview["arms"][number];
const structure = (arms: Overview["arms"]) => ({ term: null, classes: [], arms, unallocated: [], balancing: null, recent: [] }) as Overview;

const panels = (content: ReturnType<typeof oversightTab>) => content.rows.flatMap((entry) => ("panels" in entry ? (entry.panels as Array<Record<string, unknown>>) : []));

describe("Oversight blockers", () => {
  it("never says nothing is blocking publication when nothing has been compiled", () => {
    const content = oversightTab([], [], [], null, new Set(), structure([arm("A", true)]));
    const found = panels(content);
    expect(found.some((panel) => panel.title === "Nothing is blocking publication")).toBe(false);
    const blockers = found.find((panel) => panel.type === "blockers") as { items: Array<{ title: string }> };
    expect(blockers.items.map((item) => item.title)).toContain("Classes not yet compiled — 1");
  });

  it("names arms with no form master and subject-arms with no teacher", () => {
    const content = oversightTab([], [], [], null, new Set(), structure([arm("A", false, 3), arm("B", false, 2), arm("C", true)]));
    const blockers = panels(content).find((panel) => panel.type === "blockers") as { items: Array<{ title: string }> };
    expect(blockers.items.map((item) => item.title)).toEqual(expect.arrayContaining(["Arm with no form master — 2", "Subject-arm with no teacher — 5"]));
  });
});
