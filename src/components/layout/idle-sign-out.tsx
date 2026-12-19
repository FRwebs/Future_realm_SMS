"use client";

import { useEffect } from "react";

import { ApiRequestError, apiJson, getUrl } from "@/lib/api/client";
import { aliveContract } from "@/lib/api/contracts";

/**
 * The school's idle sign-out, on the screen. The server is what refuses an idle sign-in; this keeps that fair — somebody typing on a
 * long form tells the server they are still there — and takes an abandoned screen back to sign-in instead of leaving records showing.
 * Activity is shared between tabs, so working in one never signs another out.
 */
const KEY = "fr-last-active";
const PING_MS = 2 * 60_000;

const read = () => {
  try {
    return Number(localStorage.getItem(KEY)) || 0;
  } catch {
    return 0;
  }
};
const write = (at: number) => {
  try {
    localStorage.setItem(KEY, String(at));
  } catch {
    /* private window: this tab still keeps its own time */
  }
};

export function IdleSignOut() {
  useEffect(() => {
    let minutes = 30;
    let mine = Date.now();
    let pinged = 0;
    let stopped = false;
    write(mine);

    const alive = async () => {
      pinged = Date.now();
      try {
        const answer = await apiJson(getUrl("/api/v1/profile/me/alive"), undefined, aliveContract, { fresh: true });
        if (answer.idleMinutes) minutes = answer.idleMinutes;
      } catch (error) {
        // Signed out elsewhere: go and sign in. Any other failure is being offline, and the timer below still runs.
        if (error instanceof ApiRequestError && error.status === 401 && !stopped) window.location.assign("/login");
      }
    };
    const idle = () => Date.now() - Math.max(mine, read());
    const leave = async () => {
      stopped = true;
      // Work held on this device stays held; it is sent after the next sign-in.
      await fetch("/api/v1/auth/logout", { method: "POST", credentials: "include" }).catch(() => undefined);
      window.location.assign("/login");
    };
    const check = () => {
      if (!stopped && navigator.onLine !== false && idle() > minutes * 60_000) void leave();
    };
    const touched = () => {
      // A scroll fires many times a second; once a second is plenty.
      if (stopped || Date.now() - mine < 1000) return;
      // Judged before the clock is reset, so coming back to an abandoned screen does not revive it.
      if (idle() > minutes * 60_000 && navigator.onLine !== false) return void leave();
      mine = Date.now();
      write(mine);
      if (mine - pinged > PING_MS) void alive();
    };

    void alive();
    const events = ["keydown", "pointerdown", "scroll", "touchstart"] as const;
    for (const event of events) window.addEventListener(event, touched, { passive: true, capture: true });
    document.addEventListener("visibilitychange", check);
    const timer = window.setInterval(check, 30_000);
    return () => {
      for (const event of events) window.removeEventListener(event, touched, { capture: true });
      document.removeEventListener("visibilitychange", check);
      window.clearInterval(timer);
    };
  }, []);
  return null;
}
