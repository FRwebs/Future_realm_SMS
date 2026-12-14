"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * Work typed on this screen and not yet saved.
 *
 * The sync pill in the top bar counts what the device is holding to *send*. Marks being typed into a score
 * grid are not that: they are in the page, not in the outbox, so the pill said "All work saved" at the very
 * moment leaving the page would have thrown the marks away. An editor registers here while it is dirty, and
 * the pill tells the truth about both kinds of unsaved work.
 */
let open = 0;
const listeners = new Set<() => void>();

function set(next: number) {
  if (next === open) return;
  open = next;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Registers this editor as holding unsaved work for as long as `dirty` is true. */
export function useHoldingUnsaved(dirty: boolean): void {
  useEffect(() => {
    if (!dirty) return;
    set(open + 1);
    return () => set(Math.max(0, open - 1));
  }, [dirty]);
}

/** Whether anything on this screen is typed and unsaved. False on the server, where nothing has been typed. */
export function useUnsavedHere(): boolean {
  return useSyncExternalStore(subscribe, () => open > 0, () => false);
}
