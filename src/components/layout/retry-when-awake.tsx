"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { wakeApi } from "@/lib/api/wake";

/** One automatic reload of a page in this long: a page that fails for another reason must not reload itself for ever. */
const ONCE_PER_MS = 60_000;

/**
 * Under a page that could not be read because the service did not answer: asks until it does (see lib/api/wake), then has the page read
 * itself again. Once only — if that fails too, the note above it stands and the person decides.
 */
export function RetryWhenAwake() {
  const router = useRouter();
  const pathname = usePathname();
  const [line, setLine] = useState<string | null>(null);

  useEffect(() => {
    let gone = false;
    const key = `fr_retried:${pathname}`;
    try {
      if (Date.now() - Number(window.sessionStorage.getItem(key)) < ONCE_PER_MS) return;
    } catch {
      return; // with nowhere to note that it has tried, it does not try
    }
    setLine("Waiting for the service to answer. This page will load by itself.");
    void wakeApi({ fresh: true }).then((state) => {
      if (gone) return;
      if (state !== "ready") {
        setLine(null);
        return;
      }
      window.sessionStorage.setItem(key, String(Date.now()));
      setLine(null);
      router.refresh();
    });
    return () => {
      gone = true;
    };
  }, [pathname, router]);

  return line ? <p role="status" className="px-[4px] text-[11px] text-[#5E6D64]">{line}</p> : null;
}
