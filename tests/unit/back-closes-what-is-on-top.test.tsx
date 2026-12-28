// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useBackCloses } from "@/lib/ui/back-closes";

/**
 * The phone's own Back button closes what is on top.
 *
 * A phone has one Back and the person uses it for everything. Before this, it
 * acted on the page underneath: a typed remark, an incident report, a leave
 * request, a parent's explanation of an absence and a half-filled enrolment
 * were each lost by pressing it, with nothing asked in between (MO-065).
 *
 * jsdom has a real history, so these are the actual pushes and pops — not a
 * description of them. The one thing jsdom will not do is fire `popstate` for
 * `history.back()`, so the test fires it where the browser would.
 */

function Overlay({ open, onBack }: { open: boolean; onBack: () => void }) {
  useBackCloses(open, onBack);
  return null;
}

/** What the browser does on Back: step the history, then say so. */
function pressBack() {
  act(() => {
    window.history.back();
    window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
  });
}

const overlayOnTop = () => (window.history.state as { overlay?: string } | null)?.overlay ?? null;

afterEach(() => {
  window.history.replaceState({}, "", "/");
});

describe("the phone's Back button", () => {
  it("leaves the page alone and tells the thing on top instead", () => {
    const back = vi.fn();
    render(<Overlay open onBack={back} />);

    expect(overlayOnTop()).toBeTruthy();
    pressBack();

    expect(back).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe("/");
  });

  it("works a second time, because a press that only asks a question is not a close", () => {
    // A form with something typed puts up "Discard your changes?" and stays
    // open. The next Back has to do something too.
    const back = vi.fn();
    render(<Overlay open onBack={back} />);

    pressBack();
    const after = overlayOnTop();
    expect(after).toBeTruthy();

    pressBack();
    expect(back).toHaveBeenCalledTimes(2);
    expect(window.location.pathname).toBe("/");
  });

  it("takes its entry away again when the thing is closed some other way", async () => {
    // Cancel, Escape or a save: the entry has to go, or the next Back is a
    // press that does nothing at all.
    const before = overlayOnTop();
    const view = render(<Overlay open onBack={vi.fn()} />);
    const mine = overlayOnTop();
    expect(mine).toBeTruthy();
    expect(mine).not.toBe(before);

    view.unmount();
    await act(async () => {
      // The tidy-up is on a tick of its own, and the step back is another.
      await new Promise((settle) => setTimeout(settle, 20));
      await new Promise((settle) => setTimeout(settle, 20));
    });

    expect(overlayOnTop()).toBe(before);
  });

  it("does not read its own tidy-up as a press", async () => {
    // One overlay closing must not close the next one.
    const first = vi.fn();
    const second = vi.fn();
    const one = render(<Overlay open onBack={first} />);
    one.unmount();
    render(<Overlay open onBack={second} />);

    await act(async () => {
      await new Promise((settle) => setTimeout(settle, 0));
      window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
    });

    expect(second).not.toHaveBeenCalled();
  });

  it("pushes nothing at all while the thing is shut", () => {
    const before = overlayOnTop();
    render(<Overlay open={false} onBack={vi.fn()} />);
    expect(overlayOnTop()).toBe(before);
  });
});
