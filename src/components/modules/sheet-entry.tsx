"use client";

import { useEqualGaps } from "@/lib/ui/equal-gaps";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { useHoldingUnsaved } from "@/lib/offline/unsaved";
import { LateReason } from "@/components/modules/late-reason";

import { isNamesake, namesakesOf } from "@/lib/domain/namesakes";
import { absenceWords, hasTooManyDecimals, scoreTotal, type ScoreCell } from "@/lib/domain/score-total";
import { isErasure, typedMark } from "@/lib/domain/score-typing";
import type { DrawerSpec, SheetEntryPanel } from "@/lib/modules/panels";
import { sendJson } from "@/lib/modules/submit";
import { INK, MUTED, toneOf } from "@/lib/modules/tones";
import { readDevicePreferences } from "@/lib/preferences";

/**
 * Entering a score sheet: every child against every component of one subject. Every column head carries
 * its maximum; a mark is a number, an A is absent, and an empty cell is a score nobody has entered —
 * never a zero. The total, grade and state of each row recompute as you type, and nothing leaves this
 * page until it has been previewed.
 */

// The whole class on one scrolling grid, as the register is: typing runs from the first child to the last without paging.
const PER = 1000;
const SHELL = "min-w-0 overflow-hidden rounded-[14px] border bg-(--color-bg-surface) px-[18px] pb-[12px]";

type Cells = Record<string, Record<string, string>>;

const initial = (panel: SheetEntryPanel): Cells =>
  Object.fromEntries(panel.rows.map((row) => [row.id, Object.fromEntries(panel.columns.map((column) => [column.key, row.cells[column.key] === null || row.cells[column.key] === undefined ? "" : String(row.cells[column.key])]))]));

function gradeOf(bands: Array<{ label: string; min: number }>, total: number): string {
  return bands.find((band) => total >= band.min)?.label ?? bands[bands.length - 1]?.label ?? "—";
}

export function SheetEntry({ panel, openDrawer }: { panel: SheetEntryPanel; openDrawer: (spec: DrawerSpec) => void }) {
  const router = useRouter();
  const [baseline, setBaseline] = useState<Cells>(() => initial(panel));
  const [cells, setCells] = useState<Cells>(() => initial(panel));
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All");
  const [page, setPage] = useState(0);
  const [note, setNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [lateReason, setLateReason] = useState("");
  const locked = Boolean(panel.whyNot);
  const maxTotal = panel.columns.reduce((sum, column) => sum + column.max, 0);

  const read = useMemo(
    () =>
      panel.rows.map((row) => {
        let bad = 0;
        const parsed: Record<string, ScoreCell> = {};
        for (const column of panel.columns) {
          const value = cells[row.id]?.[column.key] ?? "";
          if (value === "") parsed[column.key] = null;
          else if (value === "ABS") parsed[column.key] = "ABS";
          else {
            const number = Number(value);
            if (Number.isNaN(number) || number < 0 || number > column.max || hasTooManyDecimals(value)) { bad += 1; parsed[column.key] = null; }
            else parsed[column.key] = number;
          }
        }
        // The server's own rule, with the school's choice of what an absence does; a blank keeps the row out of the totals.
        const sum = scoreTotal(panel.columns, parsed, panel.absence);
        const blank = sum.blank - bad;
        const done = blank === 0 && bad === 0;
        return { row, total: sum.total, blank, absent: sum.absent, bad, done, grade: done && sum.total !== null ? gradeOf(panel.bands, sum.total) : null, state: bad ? "Out of range" : blank ? "Blank" : sum.held ?? "Scored" };
      }),
    [cells, panel.absence, panel.bands, panel.columns, panel.rows],
  );

  const stats = useMemo(() => {
    const scored = read.filter((entry) => entry.done);
    const totals = scored.map((entry) => entry.total).filter((value): value is number => value !== null);
    return {
      // A child absent from every part has nothing to total: marked, but not scored.
      entered: totals.length,
      total: read.length,
      blankRows: read.filter((entry) => entry.blank > 0).length,
      absent: read.reduce((sum, entry) => sum + entry.absent, 0),
      bad: read.reduce((sum, entry) => sum + entry.bad, 0),
      average: totals.length ? Math.round((totals.reduce((a, b) => a + b, 0) / totals.length) * 10) / 10 : null,
    };
  }, [read]);

  const twins = useMemo(() => namesakesOf(panel.rows.map((row) => row.name)), [panel.rows]);
  const unsaved = useMemo(
    () => panel.rows.reduce((sum, row) => sum + panel.columns.filter((column) => (cells[row.id]?.[column.key] ?? "") !== (baseline[row.id]?.[column.key] ?? "")).length, 0),
    [baseline, cells, panel.columns, panel.rows],
  );
  const dirty = unsaved > 0;
  useHoldingUnsaved(locked ? 0 : unsaved);
  useEffect(() => {
    if (!dirty || locked) return;
    const warn = (event: BeforeUnloadEvent) => { if (readDevicePreferences().confirmLeave) event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, locked]);

  const visible = read.filter((entry) => {
    const needle = query.trim().toLowerCase();
    if (needle && !entry.row.name.toLowerCase().includes(needle) && !entry.row.adm.toLowerCase().includes(needle)) return false;
    return filter === "All" || entry.state === filter;
  });
  const pages = Math.max(1, Math.ceil(visible.length / PER));
  const current = Math.min(page, pages - 1);
  const shown = visible.slice(current * PER, current * PER + PER);
  // Every column ends the same distance after its longest cell, and every row is as tall as the usual one.
  const tableRef = useEqualGaps("sheet-entry", [shown.length, current]);

  const changes = () =>
    panel.rows
      .map((row) => ({ studentId: row.id, cells: Object.fromEntries(panel.columns.filter((column) => (cells[row.id]?.[column.key] ?? "") !== (baseline[row.id]?.[column.key] ?? "")).map((column) => [column.key, cells[row.id]?.[column.key] ?? ""])) }))
      .filter((entry) => Object.keys(entry.cells).length);

  async function save(quiet = false): Promise<boolean> {
    if (stats.bad) {
      setNote({ tone: "error", text: `${stats.bad} ${stats.bad === 1 ? "mark needs" : "marks need"} correcting: not a number, below 0, above the column maximum, or more than two decimal places.` });
      return false;
    }
    const rows = changes();
    if (!rows.length) {
      if (!quiet) setNote({ tone: "ok", text: "Nothing has changed since the last save." });
      return true;
    }
    setBusy(true);
    try {
      const { queued } = await sendJson(panel.saveEndpoint, "POST", { rows, ...(lateReason.trim() ? { lateReason: lateReason.trim() } : {}) });
      setBaseline(cells);
      if (queued) setNote({ tone: "ok", text: "No connection — these marks are held on this device and go to the school by themselves when it is back online. The sheet does not have them yet." });
      else if (!quiet) setNote({ tone: "ok", text: `Draft saved. Nothing has been submitted — the sheet stays with you until you preview and submit it.` });
      return true;
    } catch (cause) {
      setNote({ tone: "error", text: cause instanceof Error ? cause.message : "The draft could not be saved." });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function preview() {
    // A sheet whose window has closed takes marks only with a reason: say so here, beside the box, rather than failing quietly at the server.
    if (panel.late && changes().length && lateReason.trim().length < 8) {
      setNote({ tone: "error", text: "These marks are late. Say why in the box above (at least 8 characters) before you preview — the reason is kept in the sheet's history." });
      return;
    }
    if (await save(true)) router.push(panel.previewHref as Route);
  }

  function type(studentId: string, key: string, raw: string, deleting: boolean) {
    setNote(null);
    setCells((existing) => ({ ...existing, [studentId]: { ...existing[studentId], [key]: typedMark(raw, existing[studentId]?.[key] ?? "", deleting) } }));
  }

  const kpi = (label: string, value: string, sub: string, tone?: "positive" | "attention" | "negative" | "withheld" | "neutral") => (
    <div className="min-w-0 rounded-[12px] border bg-white px-[14px] py-[12px]" style={{ borderColor: "#E4EDE8" }}>
      <p className="text-[11px] font-bold uppercase tracking-[0.06em]" style={{ color: MUTED }}>{label}</p>
      <p className="mt-[5px] text-[22px] font-bold leading-none tabular-nums" style={{ color: tone && tone !== "neutral" ? toneOf(tone).fg : INK }}>{value}</p>
      <p className="mt-[5px] text-[11px] leading-[1.4]" style={{ color: MUTED }}>{sub}</p>
    </div>
  );

  return (
    <div className="grid min-w-0 gap-4">
      <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
        {kpi("Scored", `${stats.entered} of ${stats.total}`, "A fraction, never a percentage", stats.blankRows ? "attention" : "positive")}
        {kpi("Class average", stats.average === null ? "—" : String(stats.average), "Recomputes as you type")}
        {kpi("Blank", String(stats.blankRows), "Blank is not zero", stats.blankRows ? "attention" : "neutral")}
        {kpi("Absent", String(stats.absent), absenceWords(panel.absence), "withheld")}
        {kpi("Out of range", String(stats.bad), stats.bad ? "Not a number, below 0, over the maximum, or more than two decimals" : "Every entry is within its maximum", stats.bad ? "negative" : "positive")}
      </div>

      {panel.whyNot ? (
        <div className="rounded-[12px] border px-[14px] py-[11px]" style={{ background: "#FDF6E7", borderColor: "#F2E4C6" }}>
          <p className="text-[12px] font-bold" style={{ color: "#8A6410" }}>This sheet cannot be typed into</p>
          <p className="mt-[4px] text-[11px] leading-[1.55]" style={{ color: "#8A6410" }}>{panel.whyNot}</p>
        </div>
      ) : (
        <div className="rounded-[12px] border px-[14px] py-[11px]" style={{ background: "#EBF1FA", borderColor: "#DCE7F5" }}>
          <p className="text-[12px] font-bold" style={{ color: "#2A5A96" }}>{panel.frameworkLabel}</p>
          <p className="mt-[4px] text-[11px] leading-[1.55]" style={{ color: "#2A5A96" }}>The rules in force when a score was entered cannot change beneath you — a framework published tomorrow does not restate this sheet.</p>
        </div>
      )}

      {panel.late && !locked ? <LateReason closed={panel.late} value={lateReason} onChange={setLateReason} /> : null}

      {note ? (
        <div className="rounded-[12px] border px-[14px] py-[10px]" style={note.tone === "ok" ? { background: "#EAF6F0", borderColor: "#CFE4DB" } : { background: "#FDF2F2", borderColor: "#F3D2D2" }}>
          <p className="text-[12px] font-semibold" style={{ color: note.tone === "ok" ? "#17714F" : "#A32B2B" }}>{note.text}</p>
        </div>
      ) : null}

      <section className={SHELL} style={{ borderColor: "#DEE8E2" }} aria-label={`Score grid · ${panel.subject}, ${panel.arm}`}>
        <div className="mx-[-18px] flex flex-wrap items-start justify-between gap-[14px] border-b px-[18px] pb-[12px] pt-[14px]" style={{ borderColor: "#EDF3EF" }}>
          <div className="min-w-0 flex-[1_1_260px]">
            <h2 className="text-[13px] font-semibold" style={{ color: INK }}>Score grid · {panel.subject}, {panel.arm}</h2>
            <p className="mt-[3.5px] text-[11px] leading-normal" style={{ color: MUTED }}>Every column head carries its maximum. Type a mark, or A for absent.</p>
          </div>
          <p className="text-right text-[11px] leading-[1.45]" style={{ color: MUTED }}>{panel.rows.length} children · {panel.status}</p>
        </div>
        <div className="mx-[-18px] flex flex-wrap items-center gap-[8px] border-b px-[18px] py-[10px]" style={{ borderColor: "#EDF3EF", background: "#FAFCFB" }}>
          <input value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} placeholder="Find a child by name or admission number" aria-label="Find a child" className="min-w-[200px] flex-1 rounded-[9px] border bg-white px-[11px] py-[7px] text-[12px] max-md:min-h-[46px] max-md:rounded-[12px] max-md:px-[13px] max-md:text-[16px]" style={{ borderColor: "#DEE8E2" }} />
          <select value={filter} onChange={(event) => { setFilter(event.target.value); setPage(0); }} aria-label="State" className="rounded-[9px] border bg-white px-[10px] py-[7px] text-[12px] max-md:min-h-[46px] max-md:rounded-[12px] max-md:text-[16px]" style={{ borderColor: "#DEE8E2" }}>
            {["All", "Scored", "Blank", "Out of range"].map((option) => <option key={option} value={option}>{option === "All" ? "State · All" : option}</option>)}
          </select>
          <button type="button" disabled={locked || busy} onClick={() => save()} className="rounded-[8px] border bg-white px-[10px] py-[6px] text-[11px] font-semibold disabled:opacity-50 max-md:min-h-[44px] max-md:rounded-[12px] max-md:px-[14px] max-md:text-[13px]" style={{ borderColor: "#DEE8E2", color: "#435048" }}>{busy ? "Saving…" : "Save as a draft"}</button>
          <button type="button" disabled={locked || busy} onClick={preview} className="rounded-[8px] px-[11px] py-[6.5px] text-[11px] font-semibold text-white disabled:opacity-50 max-md:min-h-[44px] max-md:rounded-[12px] max-md:px-[15px] max-md:text-[13px]" style={{ background: INK }}>Preview the whole sheet</button>
        </div>

        {/*
          One card per child, below laptop width.

          The grid is 520px before any column gets room, so on a 390px phone it was an eleven-column
          table swiping sideways — and swiping to Test 2 or the exam took the names off the screen
          entirely, which is how a mark goes to the wrong child (MO-002). This is the shape the
          teacher's own sheet already uses, down to the "Mark absent" button: the keypad a score box
          opens has no letters, so "type A for absent" cannot be done on a phone at all, and without
          the button the only way through is 0, which is a real zero.
        */}
        <ul className="mx-[-18px] md:hidden">
          {shown.map((entry, index) => {
            const { row } = entry;
            const gradeColour = entry.grade === null ? "#C2D2C8" : /^[AB]/.test(entry.grade) ? "#17714F" : /^[C]/.test(entry.grade) ? "#4A44A0" : /^[DE]/.test(entry.grade) ? "#8A6410" : "#B23B3B";
            return (
              <li key={row.id} className="px-[18px] py-[14px]" style={index ? { borderTop: "1px solid #EDF3EF" } : undefined}>
                <div className="flex items-start justify-between gap-[10px]">
                  <div className="min-w-0">
                    <p className="text-pretty text-[15px] font-bold leading-[1.3]" style={{ color: INK }}>{row.name}</p>
                    <p className="mt-[1px] font-mono text-[13px]" style={{ color: MUTED }}>{row.adm}</p>
                    {isNamesake(twins, row.name) ? <p className="mt-[4px] inline-block rounded-full px-[8px] py-[2px] text-[12px] font-semibold" style={{ background: "#FDF6E7", color: "#8A6410" }}>Same name as another child</p> : null}
                  </div>
                  <div className="flex flex-none items-center gap-[8px]">
                    <span className="text-[20px] font-black leading-none tabular-nums" style={{ color: entry.done ? INK : "#B8C4BD" }}>{entry.done && entry.total !== null ? entry.total : "—"}</span>
                    {entry.grade ? <span className="rounded-full px-[9px] py-[2px] text-[12px] font-extrabold" style={{ background: "#F1F5F3", color: gradeColour }}>{entry.grade}</span> : null}
                  </div>
                </div>
                <div className="mt-[10px] grid gap-[8px]" style={{ gridTemplateColumns: `repeat(${Math.min(panel.columns.length, 3)}, minmax(0, 1fr))` }}>
                  {panel.columns.map((column) => {
                    const value = cells[row.id]?.[column.key] ?? "";
                    const absent = value === "ABS";
                    const bad = !absent && value !== "" && (Number.isNaN(Number(value)) || Number(value) < 0 || Number(value) > column.max || hasTooManyDecimals(value));
                    return (
                      <label key={column.key} className="grid gap-[4px]">
                        <span className="truncate text-[12px] font-bold" style={{ color: MUTED }}>{column.short} /{column.max}</span>
                        <input
                          value={value}
                          disabled={locked || column.closed}
                          inputMode="decimal"
                          placeholder="–"
                          data-score-box=""
                          aria-label={`${column.name} out of ${column.max} — ${row.name}`}
                          onFocus={(event) => event.currentTarget.select()}
                          onKeyDown={(event) => {
                            if (event.key !== "Enter") return;
                            event.preventDefault();
                            const boxes = Array.from(document.querySelectorAll<HTMLInputElement>("input[data-score-box]")).filter((box) => !box.disabled && box.offsetParent !== null);
                            boxes[boxes.indexOf(event.currentTarget) + 1]?.focus();
                          }}
                          onChange={(event) => type(row.id, column.key, event.target.value, isErasure(event))}
                          className="h-[50px] w-full min-w-0 rounded-[14px] border-0 text-center text-[18px] font-extrabold tabular-nums outline-hidden focus:ring-2 focus:ring-[#12796A] disabled:opacity-60"
                          style={absent ? { background: "#F1EEFA", color: "#6B4E9E", fontSize: 16 } : bad ? { background: "#FDF3F3", color: "#B23B3B" } : { background: "#F1F5F3", color: INK }}
                        />
                        <button
                          type="button"
                          disabled={locked || column.closed}
                          onClick={() => type(row.id, column.key, absent ? "" : "ABS", absent)}
                          aria-pressed={absent}
                          className="min-h-[36px] rounded-[9px] py-[4px] text-[12px] font-bold disabled:opacity-50"
                          style={absent ? { background: "#EDE6F7", color: "#5B3F8C" } : { background: "#F4F6F5", color: MUTED }}
                        >
                          {absent ? "Absent" : "Mark absent"}
                        </button>
                      </label>
                    );
                  })}
                </div>
              </li>
            );
          })}
          {!shown.length ? <li className="px-[18px] py-[24px] text-center text-[13px]" style={{ color: MUTED }}>{panel.rows.length ? "Nobody matches that." : "Nobody is on this arm's roll."}</li> : null}
        </ul>

        <div className="mx-[-18px] overflow-x-auto max-md:hidden">
          <table ref={tableRef} className="w-full border-collapse text-left" style={{ minWidth: 520 + panel.columns.length * 74 }}>
            <thead>
              <tr style={{ background: "#F7FAF8" }}>
                <th className="px-[18px] py-[8px] text-[11px] font-bold uppercase tracking-[0.06em]" style={{ color: MUTED }}>Child</th>
                {panel.columns.map((column) => (
                  <th key={column.key} title={`${column.name} · out of ${column.max} · weight ${column.weight}`} className="px-[6px] py-[8px] text-center text-[11px] font-bold uppercase tracking-[0.04em]" style={{ color: MUTED }}>{column.short} /{column.max}</th>
                ))}
                <th className="px-[8px] py-[8px] text-center text-[11px] font-bold uppercase tracking-[0.04em]" style={{ color: MUTED }}>Total /{maxTotal}</th>
                <th className="px-[8px] py-[8px] text-center text-[11px] font-bold uppercase tracking-[0.04em]" style={{ color: MUTED }}>Grade</th>
                <th className="px-[8px] py-[8px] text-[11px] font-bold uppercase tracking-[0.04em]" style={{ color: MUTED }}>State</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((entry) => {
                const stateTone = entry.state === "Out of range" ? "negative" : entry.state === "Blank" ? "attention" : "positive";
                const swatch = toneOf(stateTone);
                const gradeColour = entry.grade === null ? "#C2D2C8" : /^[AB]/.test(entry.grade) ? "#17714F" : /^[C]/.test(entry.grade) ? "#4A44A0" : /^[DE]/.test(entry.grade) ? "#8A6410" : "#B23B3B";
                return (
                  <tr key={entry.row.id} className="border-t" style={{ borderColor: "#F0F5F2" }}>
                    <td className="px-[18px] py-[7px]">
                      <p className="text-[12px] font-semibold" style={{ color: INK }}>{entry.row.name}</p>
                      <p className="font-mono text-[11px]" style={{ color: MUTED }}>{entry.row.adm}{isNamesake(twins, entry.row.name) ? <span className="ml-[6px] rounded-full px-[6px] py-[1px] font-sans text-[11px] font-semibold" style={{ background: "#FDF6E7", color: "#8A6410" }}>Same name as another child</span> : null}</p>
                    </td>
                    {panel.columns.map((column) => {
                      const value = cells[entry.row.id]?.[column.key] ?? "";
                      const absent = value === "ABS";
                      const bad = !absent && value !== "" && (Number.isNaN(Number(value)) || Number(value) < 0 || Number(value) > column.max || hasTooManyDecimals(value));
                      return (
                        <td key={column.key} className="px-[4px] py-[5px] text-center">
                          <input
                            value={value}
                            disabled={locked || column.closed}
                            inputMode="decimal"
                            placeholder="–"
                            data-score-box=""
                            aria-label={`${column.name} out of ${column.max} — ${entry.row.name}`}
                            onFocus={(event) => event.currentTarget.select()}
                            onKeyDown={(event) => {
                              // Typing replaces the mark already there, and Enter goes to the next box rather
                              // than nowhere — the same two rules the teacher's own sheet now follows (MO-035).
                              if (event.key !== "Enter") return;
                              event.preventDefault();
                              const boxes = Array.from(document.querySelectorAll<HTMLInputElement>("input[data-score-box]")).filter((box) => !box.disabled);
                              boxes[boxes.indexOf(event.currentTarget) + 1]?.focus();
                            }}
                            onChange={(event) => type(entry.row.id, column.key, event.target.value, isErasure(event))}
                            className="w-[60px] rounded-[8px] border px-[6px] py-[6px] text-center text-[12px] font-semibold tabular-nums disabled:bg-[#F4F6F5]"
                            style={absent ? { background: "#F5F0FA", borderColor: "#E7DDF2", color: "#6B4E9E", fontSize: 11, letterSpacing: "0.04em" } : bad ? { background: "#FDF3F3", borderColor: "#E8B4B4", color: "#B23B3B" } : { borderColor: "#DEE8E2", color: INK }}
                          />
                        </td>
                      );
                    })}
                    <td className="px-[8px] py-[7px] text-center font-mono text-[12px] font-bold" style={{ color: entry.done ? INK : "#C2D2C8" }}>{entry.done && entry.total !== null ? entry.total : "—"}</td>
                    <td className="px-[8px] py-[7px] text-center text-[12px] font-bold" style={{ color: gradeColour }}>{entry.grade ?? "—"}</td>
                    <td className="px-[8px] py-[7px]">
                      <span className="inline-flex items-center gap-[5px] whitespace-nowrap rounded-full border px-[8px] py-[2px] text-[11px] font-semibold" style={{ background: swatch.bg, color: swatch.fg, borderColor: swatch.bd }}>
                        <span className="h-[5px] w-[5px] rounded-full" style={{ background: swatch.dot }} />
                        {entry.state}
                      </span>
                    </td>
                  </tr>
                );
              })}
              {!shown.length ? <tr><td colSpan={panel.columns.length + 4} className="px-[18px] py-[24px] text-center text-[12px]" style={{ color: MUTED }}>{panel.rows.length ? "Nobody matches that." : "Nobody is on this arm's roll."}</td></tr> : null}
            </tbody>
          </table>
        </div>

        <div className="mx-[-18px] mb-[-12px] flex flex-wrap items-center justify-between gap-[10px] border-t px-[18px] py-[10px]" style={{ borderColor: "#EDF3EF", background: "#F7FAF8" }}>
          <p className="max-w-[560px] text-[11px] leading-normal" style={{ color: MUTED }}>A = absent. {absenceWords(panel.absence)}. A blank cell is not a zero — it is a score that has not been entered.</p>
          <div className="flex flex-wrap items-center gap-[6px]">
            {pages > 1 ? (
              <>
                <button type="button" disabled={current === 0} onClick={() => setPage(current - 1)} className="rounded-[7px] border bg-white px-[9px] py-[4px] text-[11px] font-semibold disabled:opacity-40 max-md:min-h-[44px] max-md:rounded-[12px] max-md:px-[14px] max-md:text-[13px]" style={{ borderColor: "#DEE8E2" }}>Previous</button>
                <span className="text-[11px]" style={{ color: MUTED }}>Page {current + 1} of {pages}</span>
                <button type="button" disabled={current >= pages - 1} onClick={() => setPage(current + 1)} className="rounded-[7px] border bg-white px-[9px] py-[4px] text-[11px] font-semibold disabled:opacity-40 max-md:min-h-[44px] max-md:rounded-[12px] max-md:px-[14px] max-md:text-[13px]" style={{ borderColor: "#DEE8E2" }}>Next</button>
              </>
            ) : null}
            <button type="button" disabled={locked || busy} onClick={() => save()} className="rounded-[8px] border bg-white px-[10px] py-[6px] text-[11px] font-semibold disabled:opacity-50 max-md:min-h-[44px] max-md:rounded-[12px] max-md:px-[14px] max-md:text-[13px]" style={{ borderColor: "#DEE8E2", color: "#435048" }}>Save as a draft</button>
            {panel.remove && panel.status !== "Not started" ? (
              <button type="button" disabled={locked} onClick={() => openDrawer(panel.remove as DrawerSpec)} className="rounded-[8px] border bg-white px-[10px] py-[6px] text-[11px] font-semibold disabled:opacity-50 max-md:min-h-[44px] max-md:rounded-[12px] max-md:px-[14px] max-md:text-[13px]" style={{ borderColor: "#E8B4B4", color: "#B23B3B" }}>Delete this entry</button>
            ) : null}
            <button type="button" disabled={locked || busy} onClick={preview} className="rounded-[8px] px-[11px] py-[6.5px] text-[11px] font-semibold text-white disabled:opacity-50 max-md:min-h-[44px] max-md:rounded-[12px] max-md:px-[15px] max-md:text-[13px]" style={{ background: INK }}>Preview, then submit for approval</button>
          </div>
        </div>
      </section>
      <p className="text-[11px]" style={{ color: MUTED }}>
        <Link href={panel.backHref as Route} className="font-semibold underline">Back to choosing a sheet</Link>
      </p>
    </div>
  );
}
