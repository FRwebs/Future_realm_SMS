"use client";

import { useEffect, useRef } from "react";

/**
 * Bring the selected item of a sideways-scrolling strip into view.
 *
 * A strip of tabs, or of a parent's children, always starts drawn from its left edge. On a phone
 * only two or three of them fit, so opening a page whose tab sits fourth along showed a row in
 * which nothing looked selected at all — on Tobi's Fees page the strip read "Family, Chidinma",
 * with Tobi himself off the right-hand side (MO-009).
 *
 * The strip is scrolled, never the page: `scrollIntoView` would carry every ancestor with it and
 * drag the page sideways or upwards. A selection already fully in view is left where it is, so a
 * re-render never nudges the strip under someone's thumb, and a strip with nothing to scroll is
 * left alone entirely.
 *
 * `key` is whatever identifies the selection — a pathname, a child's id. The strip is re-read
 * whenever it changes.
 *
 * The selected element is found by `aria-current` or `aria-selected`, which a strip must set
 * anyway for a screen reader to announce it, or by `data-selected="true"` where it sets neither.
 */
export function useShowSelected<T extends HTMLElement = HTMLElement>(key: string | null | undefined) {
  const ref = useRef<T | null>(null);

  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    // Nothing to scroll: a strip that fits needs no help, and measuring one costs a layout.
    if (box.scrollWidth <= box.clientWidth + 1) return;

    const picked = box.querySelector<HTMLElement>('[aria-current]:not([aria-current="false"]), [aria-selected="true"], [data-selected="true"]');
    if (!picked) return;

    const strip = box.getBoundingClientRect();
    const item = picked.getBoundingClientRect();
    // Already whole and inside: leave it be.
    if (item.left >= strip.left - 1 && item.right <= strip.right + 1) return;

    const centred = item.left - strip.left - (box.clientWidth - item.width) / 2;
    box.scrollBy({ left: centred, behavior: "auto" });
  }, [key]);

  return ref;
}
