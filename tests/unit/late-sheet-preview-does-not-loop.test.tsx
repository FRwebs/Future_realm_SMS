// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { TeacherSheet, type TeacherSheetProps } from "@/components/modules/teacher-sheet";

/**
 * ST-047: pressing Preview on a sheet whose window had closed did nothing, said nothing, and put
 * React error #185 in the console. In React 19 that code is thrown by `getRootForUpdatedFiber` once
 * `nestedUpdateCount` passes 50 — "Maximum update depth exceeded". It is a real infinite update
 * loop that takes the page down, not a warning, and it is only minified to a number in a production
 * build, which is what this project's local servers run.
 *
 * This drives the same path in jsdom, where the same loop would throw with its full message. React
 * routes that throw through the console as well, so the test fails on either: a thrown error or a
 * console error naming the update depth.
 */

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/modules/submit", () => ({ sendJson: vi.fn(async () => ({ queued: false })) }));

// One component still open and one shut: the real shape of a sheet being finished after a window closed.
const columns = [
  { key: "CA1", id: "c1", name: "First test", short: "CA1", max: 20 },
  { key: "EXAM", id: "c2", name: "Examination", short: "EXAM", max: 60, closed: true },
];

const rows = [
  { id: "s1", name: "Musa Bello", adm: "LA/26/0001", roll: 1, cells: { CA1: 12, EXAM: 40 } },
  { id: "s2", name: "Fatima Bello", adm: "LA/26/0002", roll: 2, cells: { CA1: null, EXAM: null } },
];

const props: TeacherSheetProps = {
  arm: "Primary 2 A",
  subject: "Mathematics",
  window: "Closed on 11 December",
  columns,
  rows,
  bands: [{ label: "A1", min: 75 }, { label: "C4", min: 50 }, { label: "F9", min: 0 }],
  whyNot: null,
  // The condition the defect needs: the entry window has shut, so a late reason is asked for.
  late: "This sheet's window closed on 11 December",
  returned: null,
  saveEndpoint: "/api/v1/score-results/sheets/x/draft",
  previewHref: "/score-entry/preview",
  importHref: null,
  switchers: [],
  frameworkLabel: "WAEC",
  passMark: 50,
};

describe("previewing a sheet whose window has closed", () => {
  it("does not drive React into an update loop", async () => {
    const seen: string[] = [];
    const realError = console.error;
    console.error = (...args: unknown[]) => {
      seen.push(args.map(String).join(" "));
    };
    try {
      const user = userEvent.setup();
      render(<TeacherSheet {...props} />);

      const preview = async () => {
        for (const button of screen.getAllByRole("button")) {
          if (/preview/i.test(button.textContent ?? "")) await user.click(button);
        }
      };

      // The reported sequence: press Preview on a closed window before any reason is given...
      await preview();

      // ...then type the reason, which is what unlocks the closed columns, change a mark, and press it again.
      const writable = () => (screen.getAllByRole("textbox") as HTMLInputElement[]).filter((box) => !box.readOnly && !box.disabled);
      const lateBox = writable().find((box) => box.value === "");
      if (lateBox) await user.type(lateBox, "The marks came from the exam officer late.");

      const mark = writable().find((box) => box.value === "12");
      expect(mark).toBeTruthy();
      await user.clear(mark!);
      await user.type(mark!, "15");
      await preview();
    } finally {
      console.error = realError;
    }

    const depth = seen.filter((line) => /Maximum update depth|Minified React error #185/i.test(line));
    expect(depth).toEqual([]);
  });

  it("asks for the reason instead of failing quietly", async () => {
    render(<TeacherSheet {...props} />);
    expect(screen.getByText(/Why are these marks late\?/i)).toBeTruthy();
  });
});
