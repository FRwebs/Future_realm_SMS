"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * A new page opens at its top.
 *
 * The app scrolls inside its own `<main>` rather than the window, and that element deliberately survives a
 * navigation — keying it on the route would tear the whole subtree down and rebuild it every time. The cost was
 * that its scroll position survived too, so opening a page while part-way down another one landed up to 430 px
 * in, past the title and the first tiles (MO-038).
 *
 * Going back is left alone. Someone returning to a list wants the row they were reading, not the top of it, so
 * a navigation that follows the browser's own Back or Forward is not reset.
 */
export function OpenAtTheTop() {
  const pathname = usePathname();
  const first = useRef(true);
  const wentBack = useRef(false);

  useEffect(() => {
    const onPop = () => {
      wentBack.current = true;
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    // The first render is the page the person asked for; it is already where it should be.
    if (first.current) {
      first.current = false;
      return;
    }
    if (wentBack.current) {
      wentBack.current = false;
      return;
    }
    document.querySelector<HTMLElement>("main.finance-scroll")?.scrollTo({ top: 0 });
    window.scrollTo({ top: 0 });
  }, [pathname]);

  return null;
}
