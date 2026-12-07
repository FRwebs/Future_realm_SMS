// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { PanelView } from "@/components/modules/panel-renderer";
import type { Panel, TableRow } from "@/lib/modules/panels";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const people = ["Adaeze Okoro", "Chinedu Nwankwo", "Hauwa Garba"];
const rows: TableRow[] = people.map((name, index) => ({
  id: `u${index}`,
  cells: [
    { kind: "name", name, sub: "No department · EMP-007" },
    { kind: "text", text: "Registrar" },
    { kind: "pill", label: "Invite not accepted", tone: "negative" },
    { kind: "text", text: "Never" },
  ],
  href: `/staff-access/directory/u${index}`,
}));

const panel: Extract<Panel, { type: "table" }> = {
  type: "table",
  title: "Staff",
  noun: "person",
  nounPlural: "people",
  selectable: true,
  bulkActs: [{ label: "Resend invite" }, { label: "Suspend" }],
  head: ["Name", "Role", "Status", "Last sign-in"],
  rows,
};

/**
 * The page head is hidden on a phone, and so is the table's own header row — so a table a person can
 * tick had no tick anywhere a thumb could reach, and its bulk actions could not be started at all.
 * Both mobile mockups keep the tick on the card. This is the same rule as the head's actions:
 * a capability only a laptop can reach is a capability a phone does not have.
 */
describe("a table a person can tick, on a phone", () => {
  it("offers a tick for each row", () => {
    render(<PanelView panel={panel} openDrawer={() => {}} />);
    // One per phone card and one per desktop table row: the markup carries both, and CSS picks.
    expect(screen.getAllByRole("checkbox", { name: "Select this person" })).toHaveLength(people.length * 2);
  });

  it("starts the bulk actions once something is ticked", async () => {
    render(<PanelView panel={panel} openDrawer={() => {}} />);
    expect(screen.queryByText("Resend invite")).not.toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("checkbox", { name: "Select this person" })[0]!);
    expect(screen.getByText("1 person selected")).toBeInTheDocument();
    expect(screen.getByText("Resend invite")).toBeInTheDocument();
    expect(screen.getByText("Suspend")).toBeInTheDocument();
  });

  it("leaves a table nobody ticks without one", () => {
    render(<PanelView panel={{ ...panel, selectable: false, bulkActs: undefined }} openDrawer={() => {}} />);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });
});
