"use client";

import { useEffect, useRef } from "react";

/**
 * The phone's own Back button closes whatever is on top.
 *
 * A phone has one Back, and the person uses it for everything — it is how you
 * leave a form, not just a page. Without this it acted on the page underneath:
 * a typed remark, an incident report, a leave request, a parent's explanation
 * of an absence, a child's question to a teacher and a half-filled enrolment
 * were all lost that way, with no "Discard your changes?" in between, and the
 * More menu and the bell made it leave the page instead of closing them
 * (MO-065).
 *
 * The trick is an entry of our own in the browser's history, pushed when the
 * thing opens: Back then has something to pop that is not the page, and we
 * close instead of going anywhere. `onBack` should do exactly what the thing's
 * own Cancel or Escape does — including asking first where there is something
 * to lose, and stepping back one step in a form that has steps. Because a
 * press may close nothing — it may put up the question, or go back one step —
 * the entry is replaced as soon as it is spent, so the next press works too.
 * Whatever is left when the thing goes is taken away with it.
 */

/**
 * Backs we asked for ourselves, tidying up an entry nobody pressed. They must
 * not read as the person pressing Back, or one overlay's tidy-up would close
 * the next one.
 */
let unwinding = 0;

/** The marks live overlays are using, so a spare entry is reused, not doubled. */
const claimed = new Set<string>();

const newMark = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const onTop = () => (window.history.state as { overlay?: string } | null)?.overlay ?? null;

export function useBackCloses(open: boolean, onBack: () => void) {
  const latest = useRef(onBack);
  useEffect(() => {
    latest.current = onBack;
  });

  useEffect(() => {
    if (!open || typeof window === "undefined") return;

    /*
     * The browser's own pushState, not the router's. Next patches
     * window.history.pushState to keep its own state in step, and that update
     * re-runs the effect that closes a sheet on a route change — which shut the
     * very sheet we had just opened. The entry changes no URL, so the router
     * has nothing to learn from it.
     */
    const push = (value: string) =>
      History.prototype.pushState.call(window.history, { ...(window.history.state ?? {}), overlay: value }, "");

    // An overlay entry on top that no live overlay claims is a spare left by a
    // remount: take that one over rather than stacking another on it.
    const spare = onTop();
    let mark = spare && !claimed.has(spare) ? spare : "";
    if (!mark) {
      mark = newMark();
      push(mark);
    }
    claimed.add(mark);

    function onPop() {
      if (unwinding > 0) {
        unwinding -= 1;
        return;
      }
      // The entry has been spent. Put another in its place first, so a press
      // that only puts up a question leaves Back something to do next time.
      claimed.delete(mark);
      mark = newMark();
      push(mark);
      claimed.add(mark);
      latest.current();
    }
    window.addEventListener("popstate", onPop);

    return () => {
      window.removeEventListener("popstate", onPop);
      const going = mark;
      claimed.delete(going);
      /*
       * The entry has to go with the thing it belonged to, or the next Back
       * would appear to do nothing. On a tick of its own: development remounts
       * every effect at once, and by the next tick the top entry is the
       * remount's, which is not ours to take away. The same test leaves alone
       * an entry belonging to a page the person has since navigated to.
       */
      setTimeout(() => {
        if (claimed.has(going) || onTop() !== going) return;
        unwinding += 1;
        window.history.back();
      }, 0);
    };
  }, [open]);
}

/**
 * Holds a page against the phone's own Back while something is typed and not
 * saved, and asks before letting it go.
 *
 * The same entry trick as `useBackCloses`, but the answer may be to leave after
 * all: say yes and the page goes, because the entry has already been popped and
 * one more step back is the page the person came from. Say no and a fresh entry
 * takes its place, so the next press asks again (MO-036).
 */
export function useAskBeforeLeaving(unsaved: number, ask: (unsaved: number) => boolean) {
  const latest = useRef({ unsaved, ask });
  useEffect(() => {
    latest.current = { unsaved, ask };
  });

  const holding = unsaved > 0;
  useEffect(() => {
    if (!holding || typeof window === "undefined") return;

    const push = (value: string) =>
      History.prototype.pushState.call(window.history, { ...(window.history.state ?? {}), overlay: value }, "");
    let mark = newMark();
    push(mark);
    claimed.add(mark);
    let gone = false;

    function onPop() {
      if (unwinding > 0) {
        unwinding -= 1;
        return;
      }
      const now = latest.current;
      if (now.unsaved > 0 && !now.ask(now.unsaved)) {
        // Staying: put the entry back, so the next press asks again.
        claimed.delete(mark);
        mark = newMark();
        push(mark);
        claimed.add(mark);
        return;
      }
      gone = true;
      claimed.delete(mark);
      window.history.back();
    }
    window.addEventListener("popstate", onPop);

    return () => {
      window.removeEventListener("popstate", onPop);
      if (gone) return;
      const going = mark;
      claimed.delete(going);
      setTimeout(() => {
        if (claimed.has(going) || onTop() !== going) return;
        unwinding += 1;
        window.history.back();
      }, 0);
    };
  }, [holding]);
}
