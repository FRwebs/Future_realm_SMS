"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

import { wakeApi } from "@/lib/api/wake";

/**
 * Starts waking the API as soon as any page is open (see lib/api/wake), and again when a person moves to another page or comes back to the
 * tab — a tab left open outlasts the service's idle limit. Asks at most every few minutes. Draws nothing.
 */
export function WarmApi() {
  const pathname = usePathname();

  useEffect(() => {
    void wakeApi();
  }, [pathname]);

  useEffect(() => {
    const back = () => {
      if (document.visibilityState === "visible") void wakeApi();
    };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, []);

  return null;
}
