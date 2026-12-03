"use client";

import { useEffect, useState } from "react";

import { OUTBOX_KINDS, onOutboxChange, readOutbox, type OutboxEntry } from "@/lib/offline/outbox";

export type HeldCounts = Record<OutboxEntry["kind"] | "ALL", number>;

/** What this device holds, by kind and in all, kept up to date. Null until the device has been read. */
export function useHeldCounts(enabled = true): HeldCounts | null {
  const [held, setHeld] = useState<HeldCounts | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let gone = false;
    const read = () =>
      void readOutbox().then((entries) => {
        if (gone) return;
        setHeld({ ...(Object.fromEntries(OUTBOX_KINDS.map((kind) => [kind, entries.filter((entry) => entry.kind === kind).length])) as Record<OutboxEntry["kind"], number>), ALL: entries.length });
      });
    read();
    const stop = onOutboxChange(read);
    const tick = window.setInterval(read, 15_000);
    return () => {
      gone = true;
      stop();
      window.clearInterval(tick);
    };
  }, [enabled]);
  return held;
}

/**
 * The authored cards with any device figure replaced by what this device is actually holding.
 *
 * A figure above zero means work is waiting to be sent, which is the one thing about it worth
 * noticing, so the card takes the attention tone the moment there is something there.
 */
export function onDevice<T extends { device?: OutboxEntry["kind"] | "ALL"; value: string; tone?: unknown }>(cards: T[], held: HeldCounts | null): T[] {
  if (!held) return cards;
  return cards.map((card) => (card.device ? { ...card, value: String(held[card.device]), tone: held[card.device] ? "attention" : card.tone } : card));
}

/** Whether this device is connected, and how much it is holding to send — what every "all work saved" line reads. */
export function useDeviceSync(): { online: boolean; queued: number } {
  const [state, setState] = useState({ online: true, queued: 0 });
  useEffect(() => {
    let gone = false;
    const read = () =>
      void readOutbox().then((entries) => {
        if (!gone) setState({ online: navigator.onLine, queued: entries.length });
      });
    read();
    const stop = onOutboxChange(read);
    const tick = window.setInterval(read, 10_000);
    return () => {
      gone = true;
      stop();
      window.clearInterval(tick);
    };
  }, []);
  return state;
}
