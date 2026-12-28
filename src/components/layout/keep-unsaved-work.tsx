"use client";

import { useUnsavedHereCount } from "@/lib/offline/unsaved";
import { readDevicePreferences } from "@/lib/preferences";
import { useAskBeforeLeaving } from "@/lib/ui/back-closes";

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
  return null;
}
