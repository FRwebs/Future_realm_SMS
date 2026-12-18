// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";

import { describe, expect, it, vi } from "vitest";

import { StudentNow } from "@/components/portals/student/student-now";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => "/" }));

/**
 * "The rest of today" is capped in height and scrolls once the day is longer than the box. Nothing
 * inside it can be tabbed to — the lessons are text, not links — so a student using only a keyboard
 * could reach the list and never move it. Axe calls that `scrollable-region-focusable`, and it broke
 * the build; it only broke it in the morning, when a student still has a day ahead of them long enough
 * to overflow, which is why it came and went.
 *
 * jsdom lays nothing out, so it cannot tell whether the box overflows. This asserts the thing that
 * makes the rule pass whether it overflows or not: the box that scrolls is a named focus stop.
 */
const lessons = Array.from({ length: 9 }, (_, index) => ({
  time: `${8 + index}:00`,
  subject: `Subject ${index + 1}`,
  who: "Mrs Okoye",
  tag: "",
  brk: false,
}));

const draw = (later = lessons) =>
  render(
    <StudentNow
      live
      label="Now"
      when="9:00 – 9:40"
      subject="Mathematics"
      who="Mrs Okoye"
      topic="Fractions"
      acts={[]}
      later={later}
      laterEmpty="Nothing else today."
      laterTitle="The rest of today"
    />,
  );

describe("the rest of the day can be scrolled with a keyboard", () => {
  it("makes the box that scrolls a focus stop", () => {
    draw();
    const region = screen.getByRole("region", { name: "The rest of today" });

    expect(region).toHaveAttribute("tabindex", "0");
    expect(region.className).toContain("overflow-y-auto");
  });

  it("names it from the heading above it, so a screen reader says which list has focus", () => {
    draw();

    expect(screen.getByRole("region", { name: "The rest of today" })).toBeInTheDocument();
  });

  it("leaves the lessons a list inside it, so how many there are is still announced", () => {
    draw();
    const region = screen.getByRole("region", { name: "The rest of today" });

    expect(within(region).getAllByRole("listitem")).toHaveLength(lessons.length);
    expect(within(region).getByRole("list")).not.toHaveAttribute("tabindex");
  });

  it("says so in words instead, when there is nothing left of the day", () => {
    draw([]);

    expect(screen.queryByRole("region", { name: "The rest of today" })).not.toBeInTheDocument();
    expect(screen.getByText("Nothing else today.")).toBeInTheDocument();
  });
});
