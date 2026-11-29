// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";

import { TeacherSheet, type TeacherSheetProps } from "@/components/modules/teacher-sheet";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/score-entry-results/enter/a/b" }));

const props: TeacherSheetProps = {
  arm: "SSS 2 A", subject: "English Language", window: "scores",
  columns: [{ key: "ca", name: "Assignment", short: "CA", max: 10 }],
  rows: [
    { id: "1", name: "Ada Okafor", adm: "GFC/26/0002", roll: 3, cells: { ca: null } },
    { id: "2", name: "Ada Okafor", adm: "GFC/26/0006", roll: 4, cells: { ca: null } },
    { id: "3", name: "Musa Bello", adm: "GFC/26/0007", roll: 5, cells: { ca: null } },
  ],
  bands: [{ label: "A1", min: 75 }, { label: "F9", min: 0 }], whyNot: null, returned: null, saveEndpoint: "/save", previewHref: "/p", importHref: null, switchers: [], frameworkLabel: "", passMark: 40,
};

describe("a score grid with two children of the same name", () => {
  it("shows each child's admission number and flags the namesakes, and only them", () => {
    render(<TeacherSheet {...props} />);
    expect(screen.getAllByText(/GFC\/26\/0002/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/GFC\/26\/0006/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Same name as another child/).length).toBe(2);
    expect(screen.getAllByText(/GFC\/26\/0007/).length).toBeGreaterThan(0);
  });
});
