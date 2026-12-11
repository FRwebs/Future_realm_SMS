"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/**
 * Product analytics (PostHog) — which screens are used and where people get stuck. Off until NEXT_PUBLIC_POSTHOG_KEY is set.
 *
 * This product holds children's records, so it is deliberately quiet: no session recording, no automatic capture of clicks or typing, no
 * identification of people (events are anonymous), "do not track" is honoured, and a page is reported by its route, never by the ids or
 * query strings inside it. What remains is "this screen was opened", enough to see which features matter and which are never found.
 */
const key = process.env.NEXT_PUBLIC_POSTHOG_KEY;
const host = process.env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://eu.i.posthog.com";

/** `/students/cm9x…/results?term=2` -> `/students/:id/results` */
export const routeOf = (path: string) => path.split("?")[0]!.replace(/\/c[a-z0-9]{20,}/g, "/:id").replace(/\/\d+/g, "/:n");

/*
 * The library is fetched only where a key is set, and after the page is working: a school's phone should not download and run an
 * analytics client before the first screen can be used.
 */
type Client = typeof import("posthog-js").default;
let client: Promise<Client> | null = null;

function analytics(apiKey: string): Promise<Client> {
  client ??= import("posthog-js").then(({ default: posthog }) => {
    posthog.init(apiKey, {
      api_host: host,
      autocapture: false,
      capture_pageview: false,
      disable_session_recording: true,
      person_profiles: "identified_only",
      respect_dnt: true,
      persistence: "memory",
    });
    return posthog;
  });
  return client;
}

export function ProductAnalytics() {
  const pathname = usePathname();

  useEffect(() => {
    if (!key) return;
    const route = routeOf(pathname);
    void analytics(key)
      .then((posthog) => posthog.capture("$pageview", { $current_url: route, $pathname: route }))
      // No connection, or the script is blocked: the product works the same without it.
      .catch(() => {
        client = null;
      });
  }, [pathname]);

  return null;
}
