"use client";

import { createContext, useContext } from "react";

import { writableWhileReadOnly } from "@/lib/domain/read-only";
import type { DrawerSpec, PanelAction } from "@/lib/modules/panels";

/**
 * Whether this school may change anything at the moment, and why not. The dashboard shell provides it; anything that offers a write asks.
 * Null means the school can write as usual.
 */
const ReadOnly = createContext<string | null>(null);

export const ReadOnlyProvider = ReadOnly.Provider;
export const useReadOnly = () => useContext(ReadOnly);

/* Pages whose whole purpose is to create something: reached by a link, so the link is not offered either. */
const CREATE_PAGES = /\/(new|create|build|import)(\/|\?|$)/;

/** Whether this action would try to change a record the school may not change just now. */
export function writes(act: { drawer?: DrawerSpec; href?: string; writes?: boolean }): boolean {
  if (act.writes) return true;
  const endpoint = act.drawer?.submit?.endpoint;
  if (endpoint) return !writableWhileReadOnly(endpoint);
  return Boolean(act.href && !act.href.startsWith("/api/") && CREATE_PAGES.test(act.href));
}

/** The reason an action cannot be used right now, or null when it can. */
export function useBlocked(): (act: PanelAction | { drawer?: DrawerSpec; href?: string; writes?: boolean }) => string | null {
  const reason = useReadOnly();
  return (act) => (reason && writes(act) ? reason : null);
}

/**
 * The same drawer, when the school may not write: what it showed can still be read, but there is nothing to type into and nothing to
 * press, and it says why before anything is typed.
 */
export function readOnlyView(spec: DrawerSpec, reason: string | null): DrawerSpec {
  if (!reason) return spec;
  const edit = spec.edit && writes({ drawer: spec.edit }) ? undefined : spec.edit;
  if (!writes({ drawer: spec })) return edit === spec.edit ? spec : { ...spec, edit };
  return { ...spec, mode: "view", readOnly: true, readOnlyNote: reason, submit: undefined, fields: undefined, steps: undefined, remove: undefined, edit: undefined };
}

/**
 * Round a screen that writes through its own controls — a register, a score grid, a builder: when the school may not write, nothing in
 * it can be typed into or pressed, and one line says why. What it shows can still be read.
 */
export function ReadOnlyFence({ children }: { children: React.ReactNode }) {
  const reason = useReadOnly();
  if (!reason) return children;
  return (
    // One box, so the reason stays above what it is about wherever this sits.
    <div className="flex min-w-0 flex-col">
      <p role="status" className="mb-[10px] rounded-[10px] border border-[#E9D49B] bg-[#FBF5E1] px-[12px] py-[9px] text-[11.5px] font-semibold text-[#7A5B0E]">{reason}</p>
      {/* A switched-off control has to look switched off, or a press that does nothing reads as a fault. */}
      <fieldset disabled className="contents [&_:is(input,select,textarea):disabled]:cursor-not-allowed [&_button:disabled]:cursor-not-allowed [&_button:disabled]:opacity-45">{children}</fieldset>
    </div>
  );
}
