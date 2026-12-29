"use client";

import Link from "next/link";
import type { Route } from "next";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";

import { usePhoneKind } from "@/components/layout/phone-shell";
import { useUiText } from "@/hooks/use-ui-text";
import { useShowSelected } from "@/lib/ui/show-selected";
import { cn } from "@/lib/utils/cn";

export type TabBarItem = {
  href: string;
  label: string;
  /** Optional count shown in a pill inside the tab. */
  count?: string;
};

/**
 * The tab strip inside a module.
 *
 * The mockup underlines the current tab rather than enclosing it: flat labels
 * in a row, the active one inked and carrying a 2px accent rule, all sitting on
 * a hairline that runs the width of the page. Values are matched to the
 * mockup's own tab style — 11.5px, 9px/13px padding, 3px between tabs.
 */
export function TabBar({ items, ariaLabel, hideOnTeacherPhone }: { items: TabBarItem[]; ariaLabel: string; hideOnTeacherPhone?: boolean }) {
  const pathname = usePathname();
  const ui = useUiText();
  const kind = usePhoneKind();
  const teacherPhone = kind !== null;
  // Only a teacher's phone replaces the tabs with something else (the account's one-page reading);
  // on every other phone hiding them left no way at all to reach the other tabs (MO-063).
  const hidden = hideOnTeacherPhone && kind === "teacher";
  const router = useRouter();
  const asked = useRef<Set<string>>(new Set());
  // Both strips scroll sideways, so both bring the current tab into view when the page opens.
  const pill = useShowSelected<HTMLDivElement>(pathname);
  const underline = useShowSelected<HTMLElement>(pathname);

  /**
   * Fetch the tab before it is clicked.
   *
   * A tab is a route of its own, so switching to one is a round trip to the server and the module
   * blinks through its skeleton on the way. Next prefetches a dynamic route's shell only; asking
   * for it outright the moment a pointer or the keyboard reaches the tab means the page is usually
   * already in hand by the time it is pressed. Each tab is asked for once per visit, so hovering
   * along a row of them costs one request each, not one per movement.
   */
  const warm = useCallback((href: string) => {
    if (asked.current.has(href)) return;
    asked.current.add(href);
    router.prefetch(href as Route);
  }, [router]);

  /**
   * The other tabs of this module, fetched once the page has settled.
   *
   * Hovering warms a tab, but a touch screen has no hover and a keyboard reaches it only on the
   * way in. A module has a handful of tabs and someone who opened one is very likely to open
   * another, so they are asked for at the browser's own idle moment — after the page it is on has
   * finished, never competing with it.
   */
  useEffect(() => {
    const others = items.map((item) => item.href).filter((href) => href !== pathname);
    if (!others.length) return undefined;
    const run = () => others.forEach((href) => { if (!asked.current.has(href)) { asked.current.add(href); router.prefetch(href as Route); } });
    const idle = window.requestIdleCallback;
    if (typeof idle === "function") {
      const handle = idle(run, { timeout: 3000 });
      return () => window.cancelIdleCallback?.(handle);
    }
    const timer = window.setTimeout(run, 1200);
    return () => window.clearTimeout(timer);
  }, [items, pathname, router]);

  if (items.length <= 1) return null;

  return (
    <>
    {teacherPhone ? (
      // On a teacher's phone the tabs are a segmented control: one white pill, the current segment filled ink.
      <nav aria-label={ariaLabel} className={cn("min-w-0 md:hidden", hidden && "max-md:hidden")}>
        <div ref={pill} className="flex gap-[4px] overflow-x-auto rounded-[15px] bg-white p-[4px]" style={{ boxShadow: "0 1px 2px rgba(13,35,21,0.05), 0 8px 22px -14px rgba(13,35,21,0.22)" }}>
          {items.map((item) => {
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href as Route}
                aria-current={active ? "page" : undefined}
                onTouchStart={() => warm(item.href)}
                onFocus={() => warm(item.href)}
                className={cn(
                  "flex min-h-[44px] flex-1 basis-0 items-center justify-center gap-[6px] whitespace-nowrap rounded-[11px] px-[8px] text-[13px] font-extrabold transition-colors",
                  active ? "bg-[#0D2315] text-white" : "text-[#435048]",
                )}
              >
                <span>{ui(item.label)}</span>
                {item.count ? <span className={cn("rounded-full px-[6px] py-[1px] text-[11px] font-black", active ? "bg-white/20 text-white" : "bg-[#EDF3EF] text-[#435048]")}>{item.count}</span> : null}
              </Link>
            );
          })}
        </div>
      </nav>
    ) : null}
    <nav
      ref={underline}
      aria-label={ariaLabel}
      className={cn("-mx-1 flex items-center gap-[3px] overflow-x-auto border-b border-[#DEE8E2] px-1", teacherPhone && "max-md:hidden")}
    >
      {items.map((item) => {
        const active = pathname === item.href;

        return (
          <Link
            key={item.href}
            href={item.href as Route}
            aria-current={active ? "page" : undefined}
            onMouseEnter={() => warm(item.href)}
            onFocus={() => warm(item.href)}
            className={cn(
              "group -mb-px flex flex-none items-center gap-[7px] whitespace-nowrap border-b-2 px-[13px] py-[9px] text-[12px] transition-[color,border-color] duration-150 hover:border-b-[#BFDCD1] hover:text-[#0D2315]",
              active
                ? "border-b-[#12796A] font-semibold text-[#0D2315]"
                : "border-b-transparent font-medium text-[#5E6D64]",
            )}
          >
            <span>{ui(item.label)}</span>
            {item.count ? (
              <span
                className={cn(
                  "rounded-full px-[6px] py-[1.5px] text-[11px] font-bold leading-[1.2]",
                  active ? "bg-[#E4F1EC] text-[#17604F]" : "bg-[#F1F4F2] text-[#5C6A62]",
                )}
              >
                {item.count}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
    </>
  );
}
