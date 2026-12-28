// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useHoldingUnsaved, useUnsavedHereCount } from "@/lib/offline/unsaved";
import { useAskBeforeLeaving } from "@/lib/ui/back-closes";

/**
 * Work typed on a screen and not saved anywhere.
 *
 * The sync bar counts what the phone is holding to send. Marks typed into a
 * sheet are not that — they are in the page — so the bar said "Synced ·
 * nothing waiting on this phone" at the moment leaving would have thrown them
 * away, and the back arrow left without asking (MO-036).
 */

function Editor({ unsaved }: { unsaved: number | boolean }) {
  useHoldingUnsaved(unsaved);
  return null;
}

function Bar({ seen }: { seen: (count: number) => void }) {
  seen(useUnsavedHereCount());
  return null;
}

function Page({ unsaved, ask }: { unsaved: number; ask: (unsaved: number) => boolean }) {
  useAskBeforeLeaving(unsaved, ask);
  return null;
}

/** What the browser does on Back: step the history, then say so. */
function pressBack() {
  act(() => {
    window.history.back();
    window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
  });
}

describe("work typed and not saved", () => {
  it("is counted for the bar, and stops being counted when the editor is saved", () => {
    const seen = vi.fn();
    const view = render(
      <>
        <Editor unsaved={7} />
        <Bar seen={seen} />
      </>,
    );
    expect(seen).toHaveBeenLastCalledWith(7);

    // Saved: the editor is no longer holding anything.
    view.rerender(
      <>
        <Editor unsaved={0} />
        <Bar seen={seen} />
      </>,
    );
    expect(seen).toHaveBeenLastCalledWith(0);
  });

  it("adds up across two editors on the same screen", () => {
    const seen = vi.fn();
    render(
      <>
        <Editor unsaved={3} />
        <Editor unsaved={2} />
        <Bar seen={seen} />
      </>,
    );
    expect(seen).toHaveBeenLastCalledWith(5);
  });

  it("takes a bare true as one unsaved thing, for an editor that cannot count", () => {
    const seen = vi.fn();
    render(
      <>
        <Editor unsaved />
        <Bar seen={seen} />
      </>,
    );
    expect(seen).toHaveBeenLastCalledWith(1);
  });
});

describe("leaving a screen with unsaved work", () => {
  it("keeps the page when the answer is no, and asks again on the next press", () => {
    const ask = vi.fn(() => false);
    render(<Page unsaved={4} ask={ask} />);

    pressBack();
    expect(ask).toHaveBeenCalledWith(4);
    expect(window.location.pathname).toBe("/");

    pressBack();
    expect(ask).toHaveBeenCalledTimes(2);
    expect(window.location.pathname).toBe("/");
  });

  it("asks nothing at all when nothing is typed", () => {
    const ask = vi.fn(() => false);
    render(<Page unsaved={0} ask={ask} />);
    pressBack();
    expect(ask).not.toHaveBeenCalled();
  });
});
