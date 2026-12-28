"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * Work typed on this screen and not yet saved.
 *
 * The sync pill counts what the device is holding to *send*. Marks being typed into a score grid are not
 * that: they are in the page, not in the outbox, so the pill said "All work saved" — and on a phone
 * "Synced · nothing waiting on this phone" — at the very moment leaving the page would have thrown the
 * marks away (MO-036). An editor registers here while it is dirty, saying how much it is holding, and
 * both bars tell the truth about both kinds of unsaved work.
 */
const held = new Map<symbol, number>();
const listeners = new Set<() => void>();

function total() {
  let sum = 0;
  for (const count of held.values()) sum += count;
  return sum;
}

let last = 0;

function tell() {
  const now = total();
  if (now === last) return;
  last = now;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/**
 * Registers this editor as holding unsaved work.
 *
 * `unsaved` is how much: a count where the editor knows one (marks changed, rows touched), or simply
 * true while it is dirty. Zero or false is saved, and takes the editor off the list.
 */
export function useHoldingUnsaved(unsaved: number | boolean): void {
  const count = unsaved === true ? 1 : unsaved === false ? 0 : Math.max(0, Math.round(unsaved));
  useEffect(() => {
    if (!count) return;
    const mine = Symbol("unsaved");
    held.set(mine, count);
    tell();
    return () => {
      held.delete(mine);
      tell();
    };
  }, [count]);
}

/** How much is typed and unsaved on this screen. Zero on the server, where nothing has been typed. */
export function useUnsavedHereCount(): number {
  return useSyncExternalStore(subscribe, () => last, () => 0);
}

/** Whether anything on this screen is typed and unsaved. */
export function useUnsavedHere(): boolean {
  return useUnsavedHereCount() > 0;
}
