import { renderToStaticMarkup } from "react-dom/server";

import { describe, expect, it, vi } from "vitest";

import { PanelRows } from "@/components/modules/panel-renderer";
import { NO_STAFF_RECORD } from "@/lib/modules/live/m7-format";
import { peopleTab } from "@/lib/modules/live/m7-staff-access";
import type { Directory, DirectoryRow } from "@/lib/modules/live/m7-types";
import type { DrawerSpec, Panel } from "@/lib/modules/panels";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => "/" }));

/**
 * Whoever owns the school was never employed, so they have no staff record — and People, built from
 * staff records, left them out. An access list that omits the person holding the widest access in the
 * school omits the one person you most need to see on it. They are listed now, with the staff-only
 * fields saying there is no staff record rather than carrying a made-up number or start date.
 */
function staff(over: Partial<DirectoryRow> = {}): DirectoryRow {
  return {
    id: "sp-1", userId: "u-1", name: "Boma Hart", phone: "+234 803 000 0001", email: "boma@school.ng", staffNo: "EMP-002",
    role: "Subject Teacher", roleCode: "SUBJECT_TEACHER", department: "Sciences", employment: "Full time",
    joined: "2025-09-01T00:00:00.000Z", joinedLabel: "Joined Sep 2025", account: "Active", accountDays: 2,
    lastLoginAt: "2026-10-13T08:00:00.000Z", openTasks: 0, periods: 18, isYou: false, ...over,
  };
}

const owner = (over: Partial<DirectoryRow> = {}): DirectoryRow =>
  staff({
    id: "u-9", userId: "u-9", name: "Chief Ada Nwosu", staffNo: null, role: "Proprietor", roleCode: "PROPRIETOR",
    department: NO_STAFF_RECORD, employment: "Owner’s account", joined: null, joinedLabel: NO_STAFF_RECORD, periods: 0, ...over,
  });

function directory(rows: DirectoryRow[]): Directory {
  const count = (state: string) => rows.filter((item) => item.account === state).length;
  return {
    counts: {
      total: rows.length,
      // Departments stay a staff record's: "no staff record" is not one.
      departments: new Set(rows.filter((item) => item.department !== NO_STAFF_RECORD).map((item) => item.department)).size,
      active: count("Active"), dormant: count("Dormant"), never: count("Never activated"), suspended: count("Suspended"),
      delegationsActive: 0, delegationsExpired: 0, offboarded: 0,
    },
    never: [], rows, delegations: [],
    roleOptions: Array.from(new Set(rows.map((item) => item.role))).sort(),
    departmentOptions: ["Sciences"], campusOptions: [], supervisors: [],
  } as unknown as Directory;
}

const tab = (rows: DirectoryRow[]) => peopleTab(directory(rows), null, {} as DrawerSpec);
const panels = (rows: DirectoryRow[]): Panel[] => tab(rows).rows.flatMap((item) => item.panels);
const table = (rows: DirectoryRow[]) => panels(rows).find((panel) => panel.type === "table") as Extract<Panel, { type: "table" }>;

describe("the school's owner is on the access list", () => {
  it("lists them beside the staff", () => {
    const names = table([owner(), staff()]).rows.map((row) => row.cells[0]).map((cell) => (cell.kind === "name" ? cell.name : ""));

    expect(names).toContain("Chief Ada Nwosu");
    expect(names).toContain("Boma Hart");
  });

  it("says there is no staff record instead of inventing a number or a start date", () => {
    const html = renderToStaticMarkup(<PanelRows rows={tab([owner(), staff()]).rows} />);

    expect(html).toContain(NO_STAFF_RECORD);
    expect(html).not.toContain("EMP-000");
  });

  it("counts them as people, since they are on the list and were never staff", () => {
    const kpi = panels([owner(), staff()]).find((panel) => panel.type === "kpi") as Extract<Panel, { type: "kpi" }>;
    const people = kpi.cards.find((card) => card.label === "People");

    expect(people?.value).toBe("2");
    expect(kpi.cards.some((card) => card.label === "Staff")).toBe(false);
  });

  it("offers their role as something to filter by", () => {
    const roles = table([owner(), staff()]).filters?.find((filter) => filter.label === "Role");

    expect(roles?.options).toContain("Proprietor");
  });
});

describe("a People row leads to the person from its role and from Review", () => {
  it("opens the person from the role cell, where changing it keeps its permission review", () => {
    const [row] = table([staff()]).rows;
    const role = row!.cells[1];

    expect(role!.kind).toBe("name");
    expect(role && "href" in role ? role.href : null).toBe(row!.href);
  });

  it("offers Review on every row, not only on one that is flagged", () => {
    const rows = table([staff(), staff({ id: "sp-2", userId: "u-2", name: "Ife Bello" })]).rows;

    for (const row of rows) {
      const last = row.cells[row.cells.length - 1];
      expect(last).toMatchObject({ kind: "action", label: "Review" });
    }
  });
});
