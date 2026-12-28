"use client";

import { toldApart } from "@/lib/domain/namesakes";
import { useEqualGaps } from "@/lib/ui/equal-gaps";
import Link from "next/link";
import type { Route } from "next";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useHoldingUnsaved } from "@/lib/offline/unsaved";

import type { DrawerSpec, MarkerPanel, PanelFact } from "@/lib/modules/panels";
import { sendJson } from "@/lib/modules/submit";
import { INK, MUTED, toneOf } from "@/lib/modules/tones";
import { cn } from "@/lib/utils/cn";
import { readDevicePreferences } from "@/lib/preferences";
import { NOTICE_CODE, NO_REASON_CODE, hasReason, reasonsFor } from "@/lib/domain/attendance-reason";

/**
 * Taking a register, the way the mockup takes it: nobody is present until someone says so, one tap per
 * status, the exceptions first and "mark the rest present" last, and a preview of exactly what will be
 * written before it is. The marks live here until submitted; a draft can be kept on the server.
 */

type Status = "PRESENT" | "ABSENT" | "LATE" | "EXCUSED";
type Entry = { status: Status | null; reason: string; reasonCode: string };

const CHOICES: Array<{ value: Status; short: string; label: string; tone: "positive" | "negative" | "attention" | "submitted" }> = [
  { value: "PRESENT", short: "P", label: "Present", tone: "positive" },
  { value: "ABSENT", short: "A", label: "Absent", tone: "negative" },
  { value: "LATE", short: "L", label: "Late", tone: "attention" },
  { value: "EXCUSED", short: "E", label: "Excused", tone: "submitted" },
];
// The filter that shows only the marks still owing a reason.
const NO_REASON_FILTER = "Needs a reason";
const LABEL: Record<Status, string> = { PRESENT: "Present", ABSENT: "Absent", LATE: "Late", EXCUSED: "Excused" };
// The whole roster on one scrolling list: a class of thirty is not thirty taps and a page turn.
const PER = 1000;
const SHELL = "min-w-0 overflow-clip rounded-[14px] border bg-(--color-bg-surface) px-[18px] pb-[12px]";
const NEEDS_REASON = new Set<Status>(["ABSENT", "EXCUSED"]);

function Kpi({ label, value, unit, sub, tone }: { label: string; value: string; unit?: string; sub: string; tone?: "positive" | "negative" | "attention" | "submitted" | "neutral" }) {
  const swatch = toneOf(tone ?? "neutral");
  return (
    <div className="min-w-0 rounded-[12px] border bg-white px-[14px] py-[12px]" style={{ borderColor: "#E4EDE8" }}>
      <p className="text-[11px] font-bold uppercase tracking-[0.06em]" style={{ color: MUTED }}>{label}</p>
      <p className="mt-[5px] text-[22px] font-bold leading-none tabular-nums" style={{ color: tone && tone !== "neutral" ? swatch.fg : INK }}>
        {value}
        {unit ? <span className="ml-[5px] text-[11px] font-semibold" style={{ color: MUTED }}>{unit}</span> : null}
      </p>
      <p className="mt-[5px] text-[11px] leading-[1.4]" style={{ color: MUTED }}>{sub}</p>
    </div>
  );
}

export function RegisterMarker({ panel, openDrawer }: { panel: MarkerPanel; openDrawer: (spec: DrawerSpec) => void }) {
  const openedAt = useRef(new Date().toISOString());
  const [marks, setMarks] = useState<Record<string, Entry>>(() =>
    Object.fromEntries(panel.students.map((student) => [student.id, { status: student.status, reason: student.reason, reasonCode: student.reasonCode }])),
  );
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All");
  const [page, setPage] = useState(0);
  const [note, setNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState(false);
  const locked = Boolean(panel.whyNot);
  const reasonRequired = panel.reasonRule === "absent" || panel.reasonRule === "absentLate";
  const submitted = panel.mode === "submitted";

  // One rule for "this mark still owes a reason", used by the tally, the
  // filter and the check before submitting.
  const wantsReason = useCallback(
    (entry: Entry | undefined) => {
      const needs = entry?.status === "ABSENT" || entry?.status === "EXCUSED" || (panel.reasonRule === "absentLate" && entry?.status === "LATE");
      return Boolean(needs) && !hasReason(entry ?? { reason: "", reasonCode: "" });
    },
    [panel.reasonRule],
  );

  // Show the notice and take the teacher back to the top of the roster, which
  // on a phone is thousands of pixels above the button they just tapped.
  const sayAtTheTop = useCallback((said: { tone: "ok" | "error"; text: string }) => {
    setNote(said);
    requestAnimationFrame(() => topRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }));
  }, []);

  const counts = useMemo(() => {
    const tally = { PRESENT: 0, ABSENT: 0, LATE: 0, EXCUSED: 0, unmarked: 0, noReason: 0 };
    for (const student of panel.students) {
      const entry = marks[student.id];
      if (!entry?.status) tally.unmarked += 1;
      else {
        tally[entry.status] += 1;
        if (wantsReason(entry)) tally.noReason += 1;
      }
    }
    return tally;
  }, [marks, panel.students, wantsReason]);
  const total = panel.students.length;
  const done = counts.unmarked === 0;

  // A page that still has unsaved marks says so before it is left, and says how
  // many: the bar counts them, as the computer's does (MO-036).
  const unsaved = useMemo(() => panel.students.filter((student) => (marks[student.id]?.status ?? null) !== student.status).length, [marks, panel.students]);
  const touched = unsaved > 0;
  useHoldingUnsaved(locked ? 0 : unsaved);
  useEffect(() => {
    if (!touched || locked) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (readDevicePreferences().confirmLeave) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [touched, locked]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return panel.students.filter((student) => {
      const entry = marks[student.id];
      if (filter === "Unmarked" && entry?.status) return false;
      if (filter === NO_REASON_FILTER && !wantsReason(entry)) return false;
      if (filter !== "All" && filter !== "Unmarked" && filter !== NO_REASON_FILTER && entry?.status !== filter.toUpperCase()) return false;
      return !needle || student.name.toLowerCase().includes(needle) || student.adm.toLowerCase().includes(needle);
    });
  }, [filter, marks, panel.students, query, wantsReason]);
  const pages = Math.max(1, Math.ceil(visible.length / PER));
  const current = Math.min(page, pages - 1);
  const shown = visible.slice(current * PER, current * PER + PER);
  // Every column ends the same distance after its longest cell, and every row is as tall as the usual one.
  const tableRef = useEqualGaps("register", [shown.length, current]);

  function set(id: string, chosen: Status) {
    setNote(null);
    // A child whose family gave notice and who is not here is excused, which is what the school will record; the reason is already known.
    const excused = chosen === "ABSENT" && Boolean(panel.students.find((student) => student.id === id)?.noticed);
    const status: Status = excused ? "EXCUSED" : chosen;
    if (excused) {
      setMarks((existing) => ({ ...existing, [id]: { status, reason: existing[id]?.reason ?? "", reasonCode: existing[id]?.reasonCode || NOTICE_CODE } }));
      return;
    }
    setMarks((existing) => ({ ...existing, [id]: { status, reason: NEEDS_REASON.has(status) || status === "LATE" ? existing[id]?.reason ?? "" : "", reasonCode: NEEDS_REASON.has(status) || status === "LATE" ? existing[id]?.reasonCode ?? "" : "" } }));
  }
  function setReason(id: string, patch: Partial<Entry>) {
    setMarks((existing) => ({ ...existing, [id]: { ...existing[id], ...patch } }));
  }
  function restPresent() {
    setNote(null);
    setMarks((existing) => Object.fromEntries(Object.entries(existing).map(([id, entry]) => [id, entry.status ? entry : { status: "PRESENT" as Status, reason: "", reasonCode: "" }])));
  }
  function clearAll() {
    setNote(null);
    setMarks(Object.fromEntries(panel.students.map((student) => [student.id, { status: null, reason: "", reasonCode: "" }])));
  }

  const entries = () =>
    panel.students
      .filter((student) => marks[student.id]?.status)
      .map((student) => ({ studentId: student.id, status: marks[student.id].status as Status, reason: marks[student.id].reason, reasonCode: marks[student.id].reasonCode }));

  async function saveDraft() {
    setSaving(true);
    setNote(null);
    try {
      await sendJson(panel.draftEndpoint, "POST", { date: panel.date, entries: entries(), basedOn: panel.version });
      setNote({ tone: "ok", text: `Draft saved · ${entries().length} of ${total} marked. Nothing is on the register until you submit it.` });
    } catch (cause) {
      setNote({ tone: "error", text: cause instanceof Error ? cause.message : "The draft could not be saved." });
    } finally {
      setSaving(false);
    }
  }

  function review() {
    if (!done) {
      // Show those children rather than describe them: an unmarked child is not
      // a present one, so the register cannot go in until each row is set.
      setFilter("Unmarked");
      setPage(0);
      setQuery("");
      sayAtTheTop({
        tone: "error",
        text: `${counts.unmarked} of ${total} ${counts.unmarked === 1 ? "child has" : "children have"} no status yet, and an unmarked child is not a present one. Only those ${counts.unmarked === 1 ? "is" : "are"} shown below — set each row, or mark the rest present.`,
      });
      return;
    }
    if (reasonRequired && counts.noReason) {
      // Each of those children, with their own reason box, instead of a list of
      // names the teacher then has to hunt for.
      const bare = panel.students.filter((student) => wantsReason(marks[student.id]));
      setFilter(NO_REASON_FILTER);
      setPage(0);
      setQuery("");
      sayAtTheTop({
        tone: "error",
        text: `${counts.noReason} ${counts.noReason === 1 ? "mark has" : "marks have"} no reason yet — your school will not save an unexplained absence. ${bare.slice(0, 3).map(toldApart(panel.students)).join(", ")}${bare.length > 3 ? ` and ${bare.length - 3} more` : ""} ${bare.length === 1 ? "is" : "are"} shown below: pick a reason on each row, or type one in their own words.`,
      });
      return;
    }
    const exceptions = panel.students.filter((student) => marks[student.id]?.status && marks[student.id].status !== "PRESENT");
    // Correcting a register already in: each child whose mark or reason changes, named, with what it was and what it will be.
    const changed: PanelFact[] = submitted
      ? panel.students.flatMap((student): PanelFact[] => {
          const now = marks[student.id];
          if (!now?.status) return [];
          const was = student.status ? LABEL[student.status] : "Unmarked";
          const reasonOf = (entry: { reason?: string | null; reasonCode?: string | null }) => entry.reasonCode || entry.reason || "";
          if (now.status !== student.status) return [[`Changed · ${toldApart(panel.students)(student)}`, `${was} → ${LABEL[now.status]}`, reasonOf(now)]];
          return reasonOf(now) !== reasonOf(student) ? [[`Changed · ${toldApart(panel.students)(student)}`, `${was} · reason ${reasonOf(student) || "none"} → ${reasonOf(now) || "none"}`, ""]] : [];
        })
      : [];
    const facts: PanelFact[] = [
      ["Arm", panel.arm, panel.label],
      ...(submitted ? (changed.length ? changed : ([["Changed", "Nothing differs from what is on the register", ""]] as PanelFact[])) : []),
      ["Children", String(total), "Every one of them is marked"],
      ["Present", String(counts.PRESENT), ""],
      ["Absent", String(counts.ABSENT), counts.noReason ? (reasonRequired ? `${counts.noReason} with no reason — add one before submitting` : `${counts.noReason} with no reason — allowed, but recorded as unexplained`) : counts.ABSENT ? "All with a reason" : "Nobody absent"],
      ["Late", String(counts.LATE), "Counted as in the room"],
      ["Excused", String(counts.EXCUSED), "Explanation accepted"],
      ...exceptions.map((student): PanelFact => [toldApart(panel.students)(student), LABEL[marks[student.id].status as Status], marks[student.id].reasonCode || marks[student.id].reason || "No reason given"]),
    ];
    if (panel.backdated) facts.unshift(["Backdated", "This register is for a day that has passed", "It is listed on Compliance with the reason you give"]);
    openDrawer({
      mode: "commit",
      kicker: "Attendance · Mark",
      title: `${submitted ? "Save the corrections to" : "Submit the register for"} ${panel.arm}`,
      sub: "This is what will be written to the day's register. Check it before it goes in.",
      facts,
      commitLabel: submitted ? "Save the corrections" : "Submit to the register",
      commitNote: submitted ? "A same-day change keeps both values and is logged under your name." : panel.backdated ? "A backdated register is listed on Compliance, with the reason you give." : "Correctable until midnight without approval. After that it needs one.",
      commitDone: submitted ? `Register corrected · ${panel.arm}` : `Register submitted · ${panel.arm}`,
      commitDoneBody: submitted
        ? "The old and new marks are both kept. The figures on the whole-school view have moved with it."
        : "It is on the day's register and this arm now reads Marked. Guardians of absent children are told, as your policy sets.",
      next: { label: "See the whole school", href: "/attendance/register" },
      submit: {
        endpoint: panel.submitEndpoint,
        method: "POST",
        body: { date: panel.date, entries: entries(), openedAt: openedAt.current, basedOn: panel.version },
        reasonKey: panel.backdated ? "backdateReason" : submitted ? "note" : undefined,
        reasonLabel: panel.backdated ? "Why this register is being taken late" : submitted ? (reasonRequired ? "What changed" : "What changed (optional)") : undefined,
        reasonRequired: panel.backdated || (submitted && reasonRequired),
      },
    });
  }

  const unmarkedTone = done ? "positive" : "attention";

  return (
    <div className="grid min-w-0 gap-4">
      {/* A phone reads the day as one card: how far through, and the four counts that matter. */}
      <div className="rounded-[20px] bg-white px-[16px] py-[14px] md:hidden" style={{ boxShadow: "0 1px 2px rgba(13,35,21,0.05), 0 8px 22px -16px rgba(13,35,21,0.22)" }}>
        <div className="flex items-center justify-between gap-[10px]">
          <p><span className="text-[26px] font-black leading-none" style={{ color: INK }}>{total - counts.unmarked}</span><span className="ml-[6px] text-[14px] font-semibold" style={{ color: MUTED }}>of {total} marked</span></p>
          <span className="rounded-full px-[12px] py-[4px] text-[12px] font-extrabold" style={submitted ? { background: "#EAF6F0", color: "#17714F" } : done ? { background: "#EEEDFA", color: "#4A44A0" } : { background: "#FDF6E7", color: "#8A6410" }}>{submitted ? "Submitted" : done ? "Ready" : counts.unmarked === total ? "Not started" : "In progress"}</span>
        </div>
        <div className="mt-[10px] h-[6px] overflow-hidden rounded-full" style={{ background: "#EDF3EF" }}><div className="h-full rounded-full" style={{ width: `${total ? Math.round(((total - counts.unmarked) / total) * 100) : 0}%`, background: "#22A06B" }} /></div>
        <div className="mt-[12px] grid grid-cols-4 gap-[8px]">
          {([["Present", counts.PRESENT, "positive"], ["Absent", counts.ABSENT, "negative"], ["Late", counts.LATE, "attention"], ["Excused", counts.EXCUSED, "submitted"]] as const).map(([label, value, tone]) => (
            <div key={label} className="rounded-[14px] px-[10px] py-[8px]" style={{ background: value ? toneOf(tone).bg : "#F4F7F5" }}>
              <p className="text-[19px] font-black leading-none" style={{ color: value ? toneOf(tone).fg : "#9AA8A0" }}>{value}</p>
              <p className="mt-[3px] text-[12px] font-semibold" style={{ color: MUTED }}>{label}</p>
            </div>
          ))}
        </div>
      </div>
      <div className="grid gap-3 max-md:hidden" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
        <Kpi label="Marked" value={String(total - counts.unmarked)} unit={`of ${total}`} sub={done ? "Every child accounted for" : `${counts.unmarked} still unmarked`} tone={unmarkedTone} />
        <Kpi label="Present" value={String(counts.PRESENT)} sub="On time" tone={counts.PRESENT ? "positive" : "neutral"} />
        <Kpi label="Absent" value={String(counts.ABSENT)} sub={counts.noReason ? `${counts.noReason} with no reason yet` : counts.ABSENT ? "All have a reason" : "None absent"} tone={counts.noReason ? "negative" : counts.ABSENT ? "attention" : "neutral"} />
        <Kpi label="Late" value={String(counts.LATE)} sub="Counted as in the room" tone={counts.LATE ? "attention" : "neutral"} />
        <Kpi label="Excused" value={String(counts.EXCUSED)} sub="Explanation accepted" tone={counts.EXCUSED ? "submitted" : "neutral"} />
      </div>

      <div ref={topRef} aria-hidden className="scroll-mt-[96px]" />

      {panel.whyNot ? (
        <div className="rounded-[12px] border px-[14px] py-[11px]" style={{ background: "#FDF6E7", borderColor: "#F2E4C6" }}>
          <p className="text-[12px] font-bold" style={{ color: "#8A6410" }}>This register cannot be edited here</p>
          <p className="mt-[4px] text-[11px] leading-[1.55]" style={{ color: "#8A6410" }}>{panel.whyNot}</p>
          <Link href={panel.overviewHref as Route} className="mt-[7px] inline-block text-[11px] font-semibold underline" style={{ color: "#8A6410" }}>Back to the whole school</Link>
        </div>
      ) : null}

      {note ? (
        <div className="rounded-[12px] border px-[14px] py-[10px]" style={note.tone === "ok" ? { background: "#EAF6F0", borderColor: "#CFE4DB" } : { background: "#FDF2F2", borderColor: "#F3D2D2" }}>
          <p className="text-[12px] font-semibold" style={{ color: note.tone === "ok" ? "#17714F" : "#A32B2B" }}>{note.text}</p>
        </div>
      ) : null}

      <section className={cn(SHELL)} style={{ borderColor: "#DEE8E2" }} aria-label={`Roster · ${panel.arm}`}>
        <div className="mx-[-18px] flex flex-wrap items-start justify-between gap-[14px] border-b px-[18px] pb-[12px] pt-[14px] max-md:hidden" style={{ borderColor: "#EDF3EF" }}>
          <div className="min-w-0 flex-[1_1_260px]">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[13px] font-semibold" style={{ color: INK }}>Roster · {panel.arm}</h2>
              <span className="rounded-full border px-[8px] py-[2px] text-[11px] font-semibold" style={{ background: toneOf(submitted ? "positive" : done ? "submitted" : "attention").bg, color: toneOf(submitted ? "positive" : done ? "submitted" : "attention").fg, borderColor: toneOf(submitted ? "positive" : done ? "submitted" : "attention").bd }}>
                {submitted ? "Submitted" : done ? "Ready" : `${counts.unmarked} unmarked`}
              </span>
            </div>
            <p className="mt-[3.5px] text-[11px] leading-normal" style={{ color: MUTED }}>Tap P, A, L or E on a row. A reason on an absence travels to that child&rsquo;s register.</p>
          </div>
          <p className="text-right text-[11px] leading-[1.45]" style={{ color: MUTED }}>
            {total} children · {total - counts.unmarked} marked · cutoff {panel.cutoff}
            {panel.startedAt ? ` · started ${panel.startedAt}` : ""}
          </p>
        </div>

        <div className="mx-[-18px] mb-[12px] grid gap-[12px] px-[18px] md:hidden">
          <label className="flex h-[48px] items-center gap-[10px] rounded-[16px] bg-white px-[14px]" style={{ boxShadow: "0 1px 2px rgba(13,35,21,0.05), 0 8px 22px -16px rgba(13,35,21,0.22)" }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#8C9A92" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></svg>
            <input value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }} placeholder="Find a child by name or roll number" aria-label="Find a child" className="min-w-0 flex-1 bg-transparent text-[14px] font-medium outline-none" style={{ color: INK }} />
          </label>
          <div className="-mx-[18px] flex gap-[8px] overflow-x-auto px-[18px] pb-[2px]" style={{ scrollbarWidth: "none" }} role="tablist" aria-label="Show">
            {([["All", total], ["Unmarked", counts.unmarked], ...(reasonRequired && counts.noReason ? [[NO_REASON_FILTER, counts.noReason] as const] : []), ["Present", counts.PRESENT], ["Absent", counts.ABSENT], ["Late", counts.LATE], ["Excused", counts.EXCUSED]] as const).map(([name, n]) => (
              <button key={name} type="button" role="tab" aria-selected={filter === name} onClick={() => { setFilter(name); setPage(0); }} className="flex min-h-[40px] flex-none items-center gap-[7px] rounded-full border px-[15px] text-[14px] font-bold" style={filter === name ? { background: "#E3F1EA", borderColor: "#5FBF9F", color: INK } : { background: "#fff", borderColor: "#E4EDE8", color: "#435048" }}>
                {name}<span className="rounded-full px-[7px] text-[12px] font-black" style={{ background: filter === name ? INK : "#EDF3EF", color: filter === name ? "#fff" : "#435048" }}>{n}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="mx-[-18px] flex flex-wrap items-center gap-[8px] border-b px-[18px] py-[10px] max-md:hidden" style={{ borderColor: "#EDF3EF", background: "#FAFCFB" }}>
          <input
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
            }}
            placeholder="Find a child by name or admission number"
            aria-label="Find a child"
            className="min-w-[200px] flex-1 rounded-[9px] border bg-white px-[11px] py-[7px] text-[12px]"
            style={{ borderColor: "#DEE8E2" }}
          />
          <select
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
              setPage(0);
            }}
            aria-label="Status"
            className="rounded-[9px] border bg-white px-[10px] py-[7px] text-[12px]"
            style={{ borderColor: "#DEE8E2" }}
          >
            {["All", "Unmarked", ...(reasonRequired && counts.noReason ? [NO_REASON_FILTER] : []), "Present", "Absent", "Late", "Excused"].map((option) => (
              <option key={option} value={option}>{option === "All" ? "Status · All" : option}</option>
            ))}
          </select>
          <button type="button" disabled={locked} onClick={clearAll} className="rounded-[8px] border bg-white px-[10px] py-[6px] text-[11px] font-semibold disabled:opacity-50" style={{ borderColor: "#DEE8E2", color: "#435048" }}>Clear the register</button>
          <button type="button" disabled={locked} onClick={restPresent} className="rounded-[8px] border bg-white px-[10px] py-[6px] text-[11px] font-semibold disabled:opacity-50" style={{ borderColor: "#DEE8E2", color: "#435048" }}>Mark the rest present</button>
          {!submitted ? (
            <button type="button" disabled={locked || saving || !entries().length} onClick={saveDraft} className="rounded-[8px] border bg-white px-[10px] py-[6px] text-[11px] font-semibold disabled:opacity-50" style={{ borderColor: "#DEE8E2", color: "#435048" }}>{saving ? "Saving…" : "Save as a draft"}</button>
          ) : null}
          <button type="button" disabled={locked} onClick={review} className="rounded-[8px] px-[11px] py-[6.5px] text-[11px] font-semibold text-white disabled:opacity-50" style={{ background: INK }}>
            {done ? (submitted ? "Review and save the corrections" : "Review and submit") : `${counts.unmarked} still unmarked`}
          </button>
        </div>

        {/*
          A register on a phone.

          Marking one is the thing a form master does standing up, between a
          doorway and a bell, and the grid a wide screen can hold needs 760px —
          so on a phone the mark buttons sat off the right edge, past a sideways
          scroll. The mobile mockup stacks each child instead: who they are,
          then the four marks across the full width where a thumb lands, then a
          reason only when the mark asks for one. Same marks, same state, same
          save.
        */}
        <ul className="mx-[-18px] md:hidden">
          {shown.map((student) => {
            const entry = marks[student.id];
            const status = entry?.status ?? null;
            const needs = status === "ABSENT" && !hasReason(entry);
            const pill = toneOf(status ? CHOICES.find((choice) => choice.value === status)?.tone : "neutral");
            const away = status === "ABSENT" || status === "EXCUSED" || status === "LATE";
            return (
              <li key={student.id} className="border-t px-[16px] py-[10px]" style={{ borderColor: "#F0F5F2" }}>
                <div className="flex items-center gap-[10px]">
                  <span aria-label={status ? LABEL[status] : "Unmarked"} className="h-[9px] w-[9px] flex-none rounded-full border" style={{ background: status ? pill.dot : "transparent", borderColor: status ? pill.dot : "#C9D6CE" }} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] font-bold leading-[1.3]" style={{ color: INK }}>{student.name}</span>
                    <span className="mt-[1px] block text-[12px] font-medium" style={{ color: MUTED }}>
                      Roll {String(student.roll).padStart(2, "0")}
                      {student.termRate !== null ? <span style={{ color: student.termRate < 75 ? "#B23B3B" : MUTED }}>{` · term ${student.termRate}%`}</span> : null}
                    </span>
                    {student.noticed ? <span className="mt-[1px] block text-[12px] font-bold" style={{ color: "#12796A" }}>Notice given by the family</span> : null}
                  </span>
                  <div className="flex flex-none gap-[6px]" role="group" aria-label={`Mark for ${student.name}`}>
                    {CHOICES.map((choice) => {
                      const on = status === choice.value;
                      const swatch = toneOf(choice.tone);
                      return (
                        <button
                          key={choice.value}
                          type="button"
                          disabled={locked}
                          aria-pressed={on}
                          aria-label={`${choice.label} — ${student.name}`}
                          onClick={() => set(student.id, choice.value)}
                          className="flex h-[40px] w-[40px] items-center justify-center rounded-[12px] text-[14px] font-extrabold disabled:cursor-not-allowed disabled:opacity-50"
                          style={{ background: on ? swatch.dot : "#EEF3F0", color: on ? "#fff" : "#5C6B62" }}
                        >
                          {choice.short}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {away ? (
                  <div className="mt-[8px] grid gap-[6px]">
                    <select
                      disabled={locked}
                      value={entry.reasonCode}
                      aria-label={`Reason — ${student.name}`}
                      onChange={(event) => setReason(student.id, { reasonCode: event.target.value, reason: "" })}
                      className="h-[42px] w-full rounded-[10px] border bg-white px-[10px] text-[13px]"
                      style={{ borderColor: needs ? "#E8B4B4" : "#DEE8E2", color: entry.reasonCode ? "#435048" : needs ? "#B23B3B" : "#12796A" }}
                    >
                      <option value="">{needs ? "Add a reason" : "No reason yet"}</option>
                      {reasonsFor(panel.reasons, student, entry.reasonCode).map((reason) => (
                        <option key={reason} value={reason}>{reason}</option>
                      ))}
                    </select>
                    {entry.reasonCode ? (
                      <input
                        disabled={locked}
                        value={entry.reason}
                        onChange={(event) => setReason(student.id, { reason: event.target.value })}
                        placeholder={entry.reasonCode === NO_REASON_CODE && !hasReason(entry) ? "In their own words — needed when no reason is chosen" : "In their own words (optional)"}
                        aria-label={`In their own words — ${student.name}`}
                        className="h-[42px] w-full rounded-[10px] border bg-white px-[10px] text-[13px]"
                        style={{ borderColor: "#DEE8E2" }}
                      />
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
          {!shown.length ? (
            <li className="border-t px-[18px] py-[24px] text-center text-[13px]" style={{ borderColor: "#F0F5F2", color: MUTED }}>
              {total ? "Nobody matches that." : "Nobody is on this arm’s roll, so there is no register to take."}
            </li>
          ) : null}
        </ul>

        <div className="sticky bottom-0 z-[30] mx-[-18px] -mb-[12px] mt-[12px] rounded-t-[22px] bg-white px-[14px] pb-[12px] pt-[10px] md:hidden" style={{ boxShadow: "0 -12px 30px -22px rgba(13,35,21,0.45)" }}>
          <div className="mb-[8px] flex items-center justify-between px-[4px] text-[13px] font-bold">
            <span style={{ color: counts.unmarked ? "#8A6410" : "#17714F" }}>{counts.unmarked ? `${counts.unmarked} still unmarked` : "Every child is marked"}</span>
            <span style={{ color: MUTED }}>{total - counts.unmarked} / {total}</span>
          </div>
          <div className="flex gap-[10px]">
            <button type="button" disabled={locked} onClick={restPresent} className="h-[52px] flex-none rounded-[16px] px-[18px] text-[15px] font-extrabold disabled:opacity-50" style={{ background: "#EEF4F0", color: INK }}>Rest present</button>
            <button type="button" disabled={locked} onClick={review} className="h-[52px] min-w-0 flex-1 rounded-[16px] text-[15px] font-extrabold text-white disabled:opacity-50" style={{ background: INK }}>
              {done ? (submitted ? "Review & save" : "Review & submit") : "Review & submit"}
            </button>
          </div>
        </div>

        <div className="mx-[-18px] hidden overflow-x-auto md:block">
          <table ref={tableRef} className="w-full min-w-[760px] border-collapse text-left">
            <thead>
              <tr style={{ background: "#F7FAF8" }}>
                {["Roll", "Child", "Admission no", "Mark", "Status", "Reason", "Term %"].map((head) => (
                  <th key={head} className="px-[18px] py-[8px] text-[11px] font-bold uppercase tracking-[0.06em] first:pl-[18px]" style={{ color: MUTED }}>{head}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((student) => {
                const entry = marks[student.id];
                const status = entry?.status ?? null;
                const needs = status === "ABSENT" && !hasReason(entry);
                const pill = toneOf(status ? CHOICES.find((choice) => choice.value === status)?.tone : "neutral");
                return (
                  <tr key={student.id} className="border-t" style={{ borderColor: "#F0F5F2" }}>
                    <td className="px-[18px] py-[8px] font-mono text-[11px]" style={{ color: MUTED }}>{String(student.roll).padStart(2, "0")}</td>
                    <td className="px-[18px] py-[8px]">
                      <p className="text-[12px] font-semibold" style={{ color: INK }}>{student.name}</p>
                      <p className="text-[11px]" style={{ color: MUTED }}>{panel.arm}</p>
                      {student.noticed ? <p className="text-[11px] font-bold" style={{ color: "#12796A" }}>Notice given by the family</p> : null}
                    </td>
                    <td className="px-[18px] py-[8px] font-mono text-[11px]" style={{ color: "#435048" }}>{student.adm}</td>
                    <td className="px-[18px] py-[8px]">
                      <div className="flex gap-[5px]" role="group" aria-label={`Mark for ${student.name}`}>
                        {CHOICES.map((choice) => {
                          const on = status === choice.value;
                          const swatch = toneOf(choice.tone);
                          return (
                            <button
                              key={choice.value}
                              type="button"
                              disabled={locked}
                              aria-pressed={on}
                              aria-label={`${choice.label} — ${student.name}`}
                              title={choice.label}
                              onClick={() => set(student.id, choice.value)}
                              className="flex min-w-[28px] items-center justify-center rounded-[7px] border px-[8px] py-[5px] text-[11px] font-bold disabled:cursor-not-allowed"
                              style={{ borderColor: on ? swatch.dot : "#DEE8E2", background: on ? swatch.dot : "#fff", color: on ? "#fff" : "#5E6D64" }}
                            >
                              {choice.short}
                            </button>
                          );
                        })}
                      </div>
                    </td>
                    <td className="px-[18px] py-[8px]">
                      <span className="inline-flex items-center gap-[5px] rounded-full border px-[8px] py-[2px] text-[11px] font-semibold" style={{ background: pill.bg, color: pill.fg, borderColor: pill.bd }}>
                        <span className="h-[5px] w-[5px] rounded-full" style={{ background: pill.dot }} />
                        {status ? LABEL[status] : "Unmarked"}
                      </span>
                    </td>
                    <td className="px-[18px] py-[8px]">
                      {status === "ABSENT" || status === "EXCUSED" || status === "LATE" ? (
                        <div className="grid gap-[4px]">
                          <select
                            disabled={locked}
                            value={entry.reasonCode}
                            aria-label={`Reason — ${student.name}`}
                            onChange={(event) => setReason(student.id, { reasonCode: event.target.value, reason: "" })}
                            className="w-full max-w-[210px] rounded-[8px] border bg-white px-[8px] py-[5px] text-[11px]"
                            style={{ borderColor: needs ? "#E8B4B4" : "#DEE8E2", color: entry.reasonCode ? "#435048" : needs ? "#B23B3B" : "#12796A" }}
                          >
                            <option value="">{needs ? "Add a reason" : "No reason yet"}</option>
                            {reasonsFor(panel.reasons, student, entry.reasonCode).map((reason) => (
                              <option key={reason} value={reason}>{reason}</option>
                            ))}
                          </select>
                          {entry.reasonCode ? (
                            <input
                              disabled={locked}
                              value={entry.reason}
                              onChange={(event) => setReason(student.id, { reason: event.target.value })}
                              placeholder={entry.reasonCode === NO_REASON_CODE && !hasReason(entry) ? "In their own words — needed when no reason is chosen" : "In their own words (optional)"}
                              aria-label={`In their own words — ${student.name}`}
                              className="w-full max-w-[210px] rounded-[8px] border bg-white px-[8px] py-[5px] text-[11px]"
                              style={{ borderColor: "#DEE8E2" }}
                            />
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-[11px]" style={{ color: MUTED }}>—</span>
                      )}
                    </td>
                    <td className="px-[18px] py-[8px] font-mono text-[11px]" style={{ color: student.termRate !== null && student.termRate < 75 ? "#B23B3B" : "#435048" }}>
                      {student.termRate === null ? "—" : `${student.termRate}%`}
                    </td>
                  </tr>
                );
              })}
              {!shown.length ? (
                <tr><td colSpan={7} className="px-[18px] py-[24px] text-center text-[12px]" style={{ color: MUTED }}>{total ? "Nobody matches that." : "Nobody is on this arm's roll, so there is no register to take."}</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>

        <div className="mx-[-18px] mb-[-12px] flex flex-wrap items-center justify-between gap-[10px] border-t px-[18px] py-[10px] max-md:hidden" style={{ borderColor: "#EDF3EF", background: "#F7FAF8" }}>
          <p className="text-[11px] leading-normal" style={{ color: MUTED }}>
            P present · A absent · L late · E excused. An unmarked child is not present — the register will not submit until every one is set, on every page.
          </p>
          <div className="flex items-center gap-[6px]">
            {pages > 1 ? (
              <>
                <button type="button" disabled={current === 0} onClick={() => setPage(current - 1)} className="rounded-[7px] border bg-white px-[9px] py-[4px] text-[11px] font-semibold disabled:opacity-40" style={{ borderColor: "#DEE8E2" }}>Previous</button>
                <span className="text-[11px]" style={{ color: MUTED }}>Page {current + 1} of {pages}</span>
                <button type="button" disabled={current >= pages - 1} onClick={() => setPage(current + 1)} className="rounded-[7px] border bg-white px-[9px] py-[4px] text-[11px] font-semibold disabled:opacity-40" style={{ borderColor: "#DEE8E2" }}>Next</button>
              </>
            ) : null}
            <button type="button" disabled={locked} onClick={restPresent} className="rounded-[8px] border bg-white px-[10px] py-[6px] text-[11px] font-semibold disabled:opacity-50" style={{ borderColor: "#DEE8E2", color: "#435048" }}>Mark the rest present</button>
            <button type="button" disabled={locked} onClick={review} className="rounded-[8px] px-[11px] py-[6.5px] text-[11px] font-semibold text-white disabled:opacity-50" style={{ background: INK }}>
              {done ? (submitted ? "Review and save the corrections" : "Review and submit the register") : `Review and submit · ${counts.unmarked} unmarked`}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
