"use client";

import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useId } from "react";

import type { DrawerSpec } from "@/lib/modules/panels";

type Act = { label: string; href?: string; drawer?: DrawerSpec };
export type StudentNowProps = {
  live: boolean; label: string; when: string; subject: string; who: string; topic: string | null; acts: Act[];
  later: Array<{ time: string; subject: string; who: string; tag: string; brk: boolean }>; laterEmpty: string; laterTitle: string;
  openDrawer?: (spec: DrawerSpec) => void;
};

const ACT = "inline-flex items-center gap-[6px] whitespace-nowrap rounded-[9px] px-[13px] py-[8px] text-[12px] font-semibold transition";

/** The lesson running now, and what is left of the day. It looks again each minute, so "now" stays true. */
export function StudentNow({ live, label, when, subject, who, topic, acts, later, laterEmpty, laterTitle, openDrawer }: StudentNowProps) {
  const router = useRouter();
  const laterId = useId();
  useEffect(() => {
    const timer = window.setInterval(() => router.refresh(), 60_000);
    return () => window.clearInterval(timer);
  }, [router]);

  return (
    <section className="relative min-w-0 overflow-hidden rounded-[16px] text-white" style={{ background: "#0D2315", boxShadow: "0 18px 40px -28px rgba(13,35,21,0.75)" }}>
      <div className="grid gap-[18px] p-[18px] sm:p-[22px] lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <span className="inline-flex items-center gap-[7px] rounded-full px-[10px] py-[4px] text-[11px] font-extrabold uppercase tracking-[0.08em]" style={{ background: live ? "#3EE08A" : "rgba(255,255,255,0.14)", color: live ? "#0D2315" : "#fff" }}>
            <span className="h-[6px] w-[6px] flex-none rounded-full" style={{ background: live ? "#0D2315" : "#5E6D64" }} />
            {label}
          </span>
          <p className="mt-[10px] text-[11px]" style={{ color: "rgba(255,255,255,0.7)" }}>{when}</p>
          <h2 className="mt-[6px] text-balance text-[26px] font-extrabold leading-[1.1] tracking-[-0.03em]">{subject}</h2>
          {who ? <p className="mt-[5px] text-[12px]" style={{ color: "rgba(255,255,255,0.78)" }}>{who}</p> : null}
          {topic ? (
            <div className="mt-[12px] max-w-[520px] rounded-[11px] px-[12px] py-[9px]" style={{ background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.14)" }}>
              <p className="text-[11px] font-bold uppercase tracking-[0.08em]" style={{ color: "rgba(255,255,255,0.6)" }}>This week’s topic</p>
              <p className="mt-[2px] text-pretty text-[13px] font-semibold leading-[1.4]">{topic}</p>
            </div>
          ) : null}
          {acts.length ? (
            <div className="mt-[14px] flex flex-wrap gap-[8px]">
              {acts.map((act, index) => {
                const style = index === 0 ? { background: "#fff", color: "#0D2315", border: "1px solid #fff" } : { background: "rgba(255,255,255,0.08)", color: "#fff", border: "1px solid rgba(255,255,255,0.22)" };
                return act.href ? (
                  <Link key={act.label} href={act.href as Route} className={ACT} style={style}>{act.label}</Link>
                ) : (
                  <button key={act.label} type="button" onClick={() => act.drawer && openDrawer?.(act.drawer)} className={ACT} style={style}>{act.label}</button>
                );
              })}
            </div>
          ) : null}
        </div>
        <div className="min-w-0 border-t pt-[14px] lg:border-l lg:border-t-0 lg:pl-[18px] lg:pt-0" style={{ borderColor: "rgba(255,255,255,0.14)" }}>
          <p id={laterId} className="text-[11px] font-bold uppercase tracking-widest" style={{ color: "rgba(255,255,255,0.6)" }}>{laterTitle}</p>
          {later.length ? (
            /**
             * The rest of the day scrolls once it is longer than the box, and nothing inside it can be
             * tabbed to — so a student using only a keyboard could reach the list and never move it.
             * The box that scrolls is the focus stop, which is what hands them the arrow keys, and the
             * heading above names it so a screen reader says which list has focus. The list stays a
             * list inside it, rather than taking the role itself, so "7 items" is still announced.
             */
            <div
              role="region"
              aria-labelledby={laterId}
              // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
              tabIndex={0}
              className="mt-[8px] max-h-[210px] overflow-y-auto pr-[2px] focus-visible:outline-2 focus-visible:outline-offset-2"
              style={{ outlineColor: "#9EE7CF" }}
            >
              <ul className="grid gap-px">
                {later.map((item) => (
                  <li key={`${item.time}-${item.subject}`} className="flex items-center gap-[10px] border-b py-[7px]" style={{ borderColor: "rgba(255,255,255,0.1)" }}>
                    <span className="w-[42px] flex-none text-[11px] font-semibold tabular-nums" style={{ color: "rgba(255,255,255,0.7)" }}>{item.time}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px]" style={{ fontWeight: item.brk ? 500 : 600, color: item.brk ? "rgba(255,255,255,0.6)" : "#fff" }}>{item.subject}</span>
                      {item.who ? <span className="block truncate text-[11px]" style={{ color: "rgba(255,255,255,0.6)" }}>{item.who}</span> : null}
                    </span>
                    {item.tag ? <span className="flex-none rounded-full px-[7px] py-[2px] text-[11px] font-extrabold uppercase tracking-[0.06em]" style={{ background: "#9EE7CF", color: "#0D2315" }}>{item.tag}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="mt-[10px] text-[12px]" style={{ color: "rgba(255,255,255,0.7)" }}>{laterEmpty}</p>
          )}
        </div>
      </div>
    </section>
  );
}
