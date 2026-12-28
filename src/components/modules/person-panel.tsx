"use client";

import { ChevronRight, Lock, X } from "lucide-react";
import Link from "next/link";
import type { Route } from "next";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import type { PersonPanelProps } from "@/lib/modules/live/m7-pages";
import type { DrawerSpec } from "@/lib/modules/panels";
import { CARD_BORDER, INK, MUTED, toneOf } from "@/lib/modules/tones";

/**
 * The People list's side panel, as the School Admin mockup draws it: the list stays where it is and the person opens beside it —
 * what needs deciding about them, their role and what it opens, a few details, and what they have done this term. The full record
 * is one link away; nothing here is a second copy of it.
 */

const initialsOf = (name: string) =>
  name
    .replace(/^(Mr|Mrs|Miss|Ms|Dr|Prof|Engr|Chief|Alhaji|Alhaja)\.?\s+/i, "")
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");

const PANEL_WIDTH = 410;

function Section({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="border-b px-[20px] py-[16px]" style={{ borderColor: "#EDF3EF" }}>
      <div className="mb-[10px] flex items-center justify-between">
        <h3 className="text-[11px] font-bold uppercase tracking-[0.08em]" style={{ color: MUTED }}>
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function PersonPanel({ panel, closeHref, openDrawer }: { panel: PersonPanelProps; closeHref: string; openDrawer?: (spec: DrawerSpec) => void }) {
  const open = (spec: DrawerSpec | null | undefined) => {
    if (spec && openDrawer) openDrawer(spec);
  };

  // The page makes room for the panel instead of sitting under it, so the list's own buttons stay reachable.
  useEffect(() => {
    const main = document.querySelector("main");
    const wide = window.matchMedia("(min-width: 1100px)");
    if (!main || !wide.matches) return;
    const before = main.style.paddingRight;
    main.style.paddingRight = `${PANEL_WIDTH + 8}px`;
    return () => {
      main.style.paddingRight = before;
    };
  }, []);

  const swatch = toneOf(panel.status.tone);
  // Drawn on the body: the page wraps its content in layers that would otherwise make "fixed" mean "inside this column".
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;

  return createPortal(
    <aside aria-label={`${panel.name}, in brief`} className="fixed bottom-0 right-0 top-0 z-[41] flex w-full flex-col border-l bg-white shadow-[-12px_0_30px_-18px_rgba(13,35,21,0.35)] md:w-[410px]" style={{ borderColor: CARD_BORDER }}>
      <header className="flex items-start gap-[12px] border-b px-[20px] py-[16px]" style={{ borderColor: "#EDF3EF" }}>
        <span aria-hidden="true" className="flex h-[40px] w-[40px] flex-none items-center justify-center rounded-full bg-[#EAF6F0] text-[13px] font-bold text-[#17714F]">
          {initialsOf(panel.name)}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[16px] font-bold leading-tight" style={{ color: INK }}>
            {panel.name}
          </h2>
          <p className="mt-[2px] truncate text-[12px]" style={{ color: MUTED }}>
            {panel.sub}
          </p>
          <p className="mt-[6px] flex items-center gap-[6px] text-[12px]" style={{ color: swatch.fg }}>
            <span aria-hidden="true" className="h-[7px] w-[7px] rounded-full" style={{ background: swatch.dot }} />
            {panel.status.label} · {panel.status.since}
          </p>
        </div>
        <Link href={closeHref as Route} scroll={false} aria-label="Close" className="flex h-[28px] w-[28px] flex-none items-center justify-center rounded-full hover:bg-[#F1F5F3] max-md:h-[40px] max-md:w-[40px] max-md:bg-[#F1F5F3]" style={{ color: MUTED }}>
          <X size={16} aria-hidden="true" />
        </Link>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {panel.note ? (
          <div className="border-b px-[20px] py-[14px]" style={{ background: toneOf(panel.note.tone).bg, borderColor: toneOf(panel.note.tone).bd }}>
            <p className="text-[13px] font-bold" style={{ color: toneOf(panel.note.tone).fg }}>
              {panel.note.title}
            </p>
            <p className="mt-[3px] text-[12px]" style={{ color: "#435048" }}>
              {panel.note.body}
            </p>
            <div className="mt-[10px] flex flex-wrap gap-[8px]">
              {panel.note.acts.map((act) => (
                <button
                  key={act.label}
                  type="button"
                  onClick={() => open(act.drawer)}
                  className="rounded-full px-[14px] py-[6px] text-[12px] font-semibold"
                  style={act.primary ? { background: "#0D2315", color: "#fff" } : { background: "#fff", color: INK, border: `1px solid ${CARD_BORDER}` }}
                >
                  {act.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        <Section title="Role">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[14px] font-bold" style={{ color: INK }}>
                {panel.role.name}
              </p>
              <p className="mt-[2px] text-[12px]" style={{ color: MUTED }}>
                {panel.role.summary}
              </p>
            </div>
            {panel.role.change ? (
              <button type="button" onClick={() => open(panel.role.change)} className="flex-none rounded-full border bg-white px-[14px] py-[6px] text-[12px] font-semibold" style={{ borderColor: CARD_BORDER, color: INK }}>
                Change role
              </button>
            ) : null}
          </div>
          {panel.role.scheduled ? (
            <p className="mt-[10px] text-[12px] font-semibold" style={{ color: "#2A5A96" }}>
              {panel.role.scheduled}
            </p>
          ) : null}
          {panel.role.added.map((added) => (
            <div key={added.name} className="mt-[10px] flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[13px] font-semibold" style={{ color: "#8A6410" }}>
                  + {added.name}
                </p>
                <p className="text-[11px]" style={{ color: MUTED }}>
                  {added.sub}
                </p>
              </div>
              {added.remove ? (
                <button type="button" onClick={() => open(added.remove)} className="flex-none text-[12px] font-semibold text-[#B23B3B]">
                  Remove
                </button>
              ) : null}
            </div>
          ))}
        </Section>

        <Section title="Details">
          <dl className="grid grid-cols-[92px_minmax(0,1fr)] gap-x-3 gap-y-[8px] text-[12px]">
            {panel.details.map((detail) => (
              <div key={detail.label} className="contents">
                <dt style={{ color: MUTED }}>{detail.label}</dt>
                <dd className="flex min-w-0 items-center justify-between gap-2" style={{ color: INK }}>
                  <span className="min-w-0 break-words">{detail.value}</span>
                  {detail.act ? (
                    <button type="button" onClick={() => open(detail.act!.drawer)} className="flex-none text-[12px] font-semibold text-[#17714F]">
                      {detail.act.label}
                    </button>
                  ) : null}
                </dd>
              </div>
            ))}
          </dl>
        </Section>

        <Section
          title="Access"
          aside={
            panel.access.fineTune ? (
              <Link href={panel.access.fineTune as Route} className="text-[12px] font-semibold text-[#17714F] no-underline">
                Fine-tune
              </Link>
            ) : null
          }
        >
          <dl className="grid grid-cols-[92px_minmax(0,1fr)] gap-x-3 gap-y-[8px] text-[12px]">
            {panel.access.rows.map(([label, value]) => (
              <div key={label} className="contents">
                <dt style={{ color: MUTED }}>{label}</dt>
                <dd style={{ color: INK }}>{value}</dd>
              </div>
            ))}
          </dl>
          {panel.access.areas.length ? (
            <>
              <p className="mt-[14px] text-[12px]" style={{ color: MUTED }}>
                Opens {panel.access.opens} of {panel.access.of} areas
              </p>
              <ul className="mt-[6px]">
                {panel.access.areas.map((area) => (
                  <li key={area.name}>
                    <Link href={area.href as Route} className="flex items-center justify-between border-b py-[7px] text-[12px] no-underline" style={{ borderColor: "#F1F5F3", color: INK }}>
                      <span>{area.name}</span>
                      <span className="flex items-center gap-[4px] text-[12px]" style={{ color: MUTED }}>
                        {area.tabs}
                        <ChevronRight size={12} aria-hidden="true" />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              {panel.access.hidden ? (
                <p className="mt-[8px] text-[11px]" style={{ color: MUTED }}>
                  {panel.access.hidden} {panel.access.hidden === 1 ? "area" : "areas"} hidden from their menu
                </p>
              ) : null}
            </>
          ) : null}
        </Section>

        <Section title="Protected records">
          {panel.protectedHeld.length ? (
            <ul className="flex flex-col gap-[6px]">
              {panel.protectedHeld.map((name) => (
                <li key={name} className="flex items-center gap-[8px] text-[12px]" style={{ color: INK }}>
                  <Lock size={12} aria-hidden="true" style={{ color: "#B23B3B" }} />
                  {name}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[12px]" style={{ color: MUTED }}>
              None
            </p>
          )}
        </Section>

        {panel.term.length ? (
          <Section title="This term">
            <dl className="grid grid-cols-[92px_minmax(0,1fr)] gap-x-3 gap-y-[8px] text-[12px]">
              {panel.term.map((row) => (
                <div key={row.label} className="contents">
                  <dt style={{ color: MUTED }}>{row.label}</dt>
                  <dd style={{ color: row.tone ? toneOf(row.tone).fg : INK }}>{row.value}</dd>
                </div>
              ))}
            </dl>
          </Section>
        ) : null}
      </div>

      <footer className="flex flex-wrap items-center gap-[8px] border-t px-[20px] py-[12px] max-md:pb-[calc(12px+env(safe-area-inset-bottom))]" style={{ borderColor: CARD_BORDER }}>
        <Link href={panel.footer.record as Route} className="flex items-center gap-[6px] rounded-full border bg-white px-[14px] py-[7px] text-[12px] font-semibold no-underline" style={{ borderColor: CARD_BORDER, color: INK }}>
          Full record <ChevronRight size={12} aria-hidden="true" />
        </Link>
        {panel.footer.suspend ? (
          <button type="button" onClick={() => open(panel.footer.suspend)} className="rounded-full border bg-white px-[14px] py-[7px] text-[12px] font-semibold" style={{ borderColor: CARD_BORDER, color: INK }}>
            {panel.footer.suspendLabel}
          </button>
        ) : null}
        <Link href={panel.footer.offboard as Route} className="rounded-full border bg-white px-[14px] py-[7px] text-[12px] font-semibold no-underline" style={{ borderColor: "#F3E0E0", color: "#B23B3B" }}>
          Offboard
        </Link>
      </footer>
    </aside>,
    document.body,
  );
}
