"use client";

import { useEffect, useRef } from "react";

import { useUnsavedHereCount } from "@/lib/offline/unsaved";
import { readDevicePreferences } from "@/lib/preferences";
import { useAskBeforeLeaving } from "@/lib/ui/back-closes";
import { leavesThePage, plainClick } from "@/lib/ui/leaving";

/**
 * What a page asks before work typed on it is thrown away.
 *
 * Whether to ask at all is the person's own choice, in Preferences — the same
 * choice that governs closing the tab. The browser's own question is used, and
 * not a card of ours, because the press it answers is the phone's hardware Back
 * or the bar's arrow: there is no page left to draw a card on by the time the
 * answer matters, and it has to be the same question whichever way they leave.
 */
export function askBeforeLosing(unsaved: number) {
  if (unsaved <= 0) return true;
  if (!readDevicePreferences().confirmLeave) return true;
  return window.confirm(
    `${unsaved} ${unsaved === 1 ? "change is" : "changes are"} typed here and not saved yet. Leave this screen and lose ${unsaved === 1 ? "it" : "them"}?`,
  );
}

/**
 * The phone's own Back button, on a page with marks typed into it.
 *
 * The back arrow left at once and the marks were gone — as the teacher, and as
 * the owner — while the bar still said everything was synced. The bottom tabs
 * already asked; now the arrow and the phone's Back ask too, wherever the
 * screen is holding unsaved work (MO-036).
 */
export function KeepUnsavedWork() {
  const unsaved = useUnsavedHereCount();
  useAskBeforeLeaving(unsaved, askBeforeLosing);
  useAskBeforeFollowingALink(unsaved);
  useWarnBeforeClosingTheTab(unsaved);
  return null;
}

/**
 * Closing the tab, or reloading it. Each editor used to add this itself, which meant an editor that forgot
 * — and the laptop-only ones did — had no warning at all. It is one rule, so it lives in one place, reading
 * the same count the bars and the other two guards read.
 */
function useWarnBeforeClosingTheTab(unsaved: number) {
  const holding = unsaved > 0;
  useEffect(() => {
    if (!holding || typeof window === "undefined") return;
    const warn = (event: BeforeUnloadEvent) => {
      if (readDevicePreferences().confirmLeave) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [holding]);
}

/**
 * The same question, for the way a laptop leaves a page: a click on the rail, the header, a breadcrumb or a
 * "Back to …" pill.
 *
 * None of those touch history until the navigation has already happened, so the browser's own Back guard and
 * the tab-close warning both arrive too late — a half-marked register, a lesson note mid-sentence or a changed
 * phone number went with nothing asked (ST-055). One listener on the way down catches every link on the page,
 * including ones drawn after this mounted, which is why it is here rather than on each link.
 */
function useAskBeforeFollowingALink(unsaved: number) {
  const latest = useRef(unsaved);
  useEffect(() => {
    latest.current = unsaved;
  });

  const holding = unsaved > 0;
  useEffect(() => {
    if (!holding || typeof document === "undefined") return;
    const onClick = (event: MouseEvent) => {
      if (!plainClick(event)) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      const here = { origin: window.location.origin, pathname: window.location.pathname, search: window.location.search };
      if (!leavesThePage({ href: anchor.getAttribute("href") ?? "", target: anchor.target, download: anchor.hasAttribute("download") }, here)) return;
      if (askBeforeLosing(latest.current)) return;
      // Down the capture phase, before the router sees it: once Next has started the navigation there is
      // nothing left to stop.
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [holding]);
}
