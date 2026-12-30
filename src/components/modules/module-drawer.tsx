"use client";

import { readOnlyView, useReadOnly, writes } from "@/components/layout/read-only";
import { ArrowLeft, X } from "lucide-react";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { DocumentModal } from "@/components/modules/document-modal";
import { amountProblem } from "@/lib/modules/panels";
import type { DrawerSpec, FormField, FormSubmit, PanelFact } from "@/lib/modules/panels";
import { Field, assetSummary, fieldVisible, initialValue, type AssetValue } from "@/components/modules/field";
import { sendJson, sendJsonForData } from "@/lib/modules/submit";
import { INK, MUTED } from "@/lib/modules/tones";
import { usePhoneKind } from "@/components/layout/phone-shell";
import { tightFor } from "@/lib/ui/tight-copy";
import { useUiText } from "@/hooks/use-ui-text";
import { focusOnMount, useFocusTrap } from "@/lib/ui/focus";
import { apiRaw } from "@/lib/api/client";
import { readDevicePreferences } from "@/lib/preferences";
import { useBackCloses } from "@/lib/ui/back-closes";
import { telHref, withCallLinks } from "@/lib/ui/call-links";

/** What a switch will do, in words, with the invoices and families of what is ticked. */
export function confirmWords(by: NonNullable<DrawerSpec["confirmBy"]>, values: Record<string, unknown>): string {
  if (values[by.toggle]) return by.on;
  const ticked = (by.ticks ? (values[by.ticks] as string[] | undefined) : undefined) ?? [];
  const held = ticked.map((name) => by.counts?.[name]).filter((entry): entry is { students: number; families: number[] } => Boolean(entry));
  const students = held.reduce((sum, entry) => sum + entry.students, 0);
  const families = new Set(held.flatMap((entry) => entry.families)).size;
  return by.off.replace("{students}", `${students} invoice${students === 1 ? "" : "s"}`).replace("{families}", `${families} ${families === 1 ? "family" : "families"}`);
}

/** A select that still reads "Select…" has not been answered. */
const PLACEHOLDER = /^(select|choose)\s*…?\.{0,3}$/i;

export function FactRows({ facts }: { facts: PanelFact[] }) {
  return (
    <div className="overflow-hidden rounded-[12px] border" style={{ borderColor: "#E6EEE9" }}>
      {facts.map(([label, value, note], index) => (
        <div
          key={`${label}-${index}`}
          className="flex items-start justify-between gap-[14px] px-[13px] py-[10px] last:border-b-0 max-md:flex-col max-md:gap-[4px]"
          style={{ borderBottom: "1px solid #F2F7F4" }}
        >
          {/*
            On a phone the label was ordered after its own value, so a read-back of a form put
            every answer above the question it answers — "Tuition", then "Fee item" (MO-032). The
            laptop keeps label and value side by side; a phone stacks them in reading order.
          */}
          <div className="min-w-0 basis-[40%] max-md:basis-auto">
            <p
              className="text-[11px] font-bold uppercase leading-[1.35] tracking-[0.06em]"
              style={{ color: MUTED }}
            >
              {label}
            </p>
            {note ? (
              <p
                className="mt-[3px] text-pretty text-[11px] leading-[1.45]"
                style={{ color: "#6B7A71" }}
              >
                {note}
              </p>
            ) : null}
          </div>
          <p
            className="min-w-0 max-w-full flex-1 whitespace-pre-line break-words text-pretty text-right text-[12px] font-semibold leading-[1.45] max-md:text-left max-md:text-[14px]"
            style={{ color: INK }}
          >
            {withCallLinks(value)}
          </p>
        </div>
      ))}
    </div>
  );
}

/**
 * The overlay a trigger opens.
 *
 * The mockup centres this rather than sliding it in from the edge: a scrim over
 * the page, a panel capped at 520px with an ink header carrying the eyebrow,
 * title and sub, the facts in a bordered block, and the decision in a footer
 * bar. Reading a record and committing a decision are the same surface — the
 * facts come first either way.
 */
/**
 * What each kind of modal announces about itself, taken from the mockup.
 *
 * A modal that says "Confirm before it runs" above the title is doing work a
 * paragraph cannot: it tells somebody whether they are reading, changing or
 * committing before they have read a word of the content.
 */
/**
 * What each kind of modal calls itself.
 *
 * The mockup uses this as the modal's eyebrow when the caller gives no kicker,
 * so a modal always says what it is — "FULL RECORD", "EDIT", "CONFIRM BEFORE IT
 * RUNS" — before the title.
 */
const DRAWER_MODES: Record<string, { label: string }> = {
  form: { label: "New record" },
  view: { label: "Full record" },
  edit: { label: "Edit" },
  decide: { label: "Decision" },
  output: { label: "Produce a document" },
  commit: { label: "Confirm before it runs" },
  info: { label: "For reference" },
  document: { label: "Document" },
};

export function ModuleDrawer({
  spec,
  onClose,
}: {
  spec: DrawerSpec | null;
  onClose: () => void;
}) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // A record opened to be read can be taken into editing: the drawer is swapped
  // for its `edit` spec rather than stacking a second one on top of it.
  const [swapped, setSwapped] = useState<{ from: DrawerSpec; to: DrawerSpec } | null>(null);
  const reason = useReadOnly();

  if (!spec || !mounted) return null;
  const chosen = swapped && swapped.from === spec ? swapped.to : spec;
  // A school that may not write is never handed a form to fill in.
  const active = chosen.load || chosen.doc ? chosen : readOnlyView(chosen, reason);
  // A document can hand the person on to another — the next child's card, the form that sends it —
  // and it does so by replacing itself, so one overlay is ever open at a time.
  const swap = (next: DrawerSpec) => setSwapped({ from: spec, to: next });
  if (active.load) return <LazyDrawer key={active.load} spec={active} onClose={onClose} onSwap={swap} />;
  if (active.doc) return <DocumentModal key={`${active.title}:doc`} spec={active} onClose={onClose} onSwap={swap} />;

  // Keyed on the record so moving from one row's drawer to another's starts
  // clean — the open panel owns its own committed/pending/error state, and
  // remounting resets it without an effect that watches `spec`.
  return (
    <DrawerPanel
      key={`${spec.title}:${active === spec ? "read" : "edit"}`}
      spec={active}
      onClose={onClose}
      onEdit={spec.edit && chosen === spec && !(reason && writes({ drawer: spec.edit })) ? () => setSwapped({ from: spec, to: spec.edit as DrawerSpec }) : undefined}
    />
  );
}

/**
 * A drawer whose body is read when it opens. It shows what it already knows — the title, the kicker —
 * and swaps itself for the full record when that arrives, or says plainly that it could not.
 */
function LazyDrawer({ spec, onClose, onSwap }: { spec: DrawerSpec; onClose: () => void; onSwap: (next: DrawerSpec) => void }) {
  const record = useQuery({
    queryKey: ["drawer", spec.load],
    queryFn: ({ signal }) => apiRaw<Partial<DrawerSpec>>(spec.load as string, signal),
    retry: false,
    // A drawer shows the record as it is now: never reuse an earlier read.
    staleTime: 0,
    gcTime: 0,
  });
  const [editing, setEditing] = useState(false);
  const ready = record.isSuccess
    ? { spec: { ...spec, ...record.data, load: undefined } as DrawerSpec, error: null as string | null }
    : record.isError
      ? { spec: null, error: record.error.message || "That record could not be read." }
      : null;
  const base: DrawerSpec = ready?.spec ?? { ...spec, load: undefined, mode: spec.mode ?? "view", readOnly: true, sub: ready?.error ?? "Reading the record…", readOnlyNote: ready?.error ? ready.error : "Reading the record…", facts: [] };
  const reason = useReadOnly();
  const shown = readOnlyView(editing && base.edit ? base.edit : base, reason);
  if (shown.doc) return <DocumentModal key={`${spec.title}:doc`} spec={shown} onClose={onClose} onSwap={onSwap} />;
  return <DrawerPanel key={`${spec.title}:${ready?.spec ? "loaded" : "wait"}:${editing ? "edit" : "read"}`} spec={shown} onClose={onClose} onEdit={base.edit && !editing && !(reason && writes({ drawer: base.edit })) ? () => setEditing(true) : undefined} />;
}

type ConfirmKind = "save" | "discard" | "delete";

/**
 * A question put to somebody before something irreversible, drawn over the modal.
 *
 * The mockup asks three: whether to write what was just reviewed, whether to throw
 * away what was typed, and whether to delete. Each says what it is about to do in
 * words, and the way out is always the first thing the eye lands on.
 */
export function ConfirmSheet({
  title,
  body,
  ok,
  cancel,
  tone,
  pending,
  onCancel,
  onConfirm,
}: {
  title: string;
  body: string;
  ok: string;
  cancel: string;
  tone: "progress" | "attention" | "critical";
  pending?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const ui = useUiText();
  const palette =
    tone === "critical"
      ? { bg: "#FDF2F2", fg: "#B23B3B", button: "#B23B3B" }
      : tone === "attention"
        ? { bg: "#FDF6E7", fg: "#8A6410", button: INK }
        : { bg: "#EBF1FA", fg: "#2A5A96", button: INK };

  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center px-6" style={{ background: "rgba(247,250,248,0.94)" }}>
      <div
        role="alertdialog"
        aria-label={title}
        className="w-full max-w-[322px] rounded-[14px] border bg-white px-[18px] pb-[14px] pt-[18px] text-center"
        style={{ borderColor: "#DEE8E2", boxShadow: "0 18px 40px -16px rgba(13,35,21,0.32)" }}
      >
        <span
          className="mx-auto mb-[11px] flex h-[34px] w-[34px] items-center justify-center rounded-[11px]"
          style={{ background: palette.bg }}
          aria-hidden
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={palette.fg} strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            {tone === "critical" ? (
              <path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10.5 10.5v6M13.5 10.5v6" />
            ) : tone === "attention" ? (
              <path d="M6 6l12 12M18 6 6 18" />
            ) : (
              <path d="M12 8.2v4.6M12 16h.02M12 3.6 21 19.4H3z" />
            )}
          </svg>
        </span>
        <p className="text-pretty text-[15px] font-extrabold leading-[1.3]" style={{ color: INK }}>
          {ui(title)}
        </p>
        <p className="mt-[6px] text-pretty text-[11px] leading-[1.55]" style={{ color: MUTED }}>
          {ui(body)}
        </p>
        <div className="mt-[15px] flex gap-2">
          <button
            type="button"
            ref={focusOnMount}
            onClick={onCancel}
            className="flex flex-1 items-center justify-center whitespace-nowrap rounded-[9px] border bg-white px-[12px] py-[9px] text-[12px] font-semibold"
            style={{ borderColor: "#DEE8E2", color: "#435048" }}
          >
            {ui(cancel)}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={pending}
            className="flex flex-1 items-center justify-center whitespace-nowrap rounded-[9px] px-[12px] py-[10px] text-[12px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60"
            style={{ background: palette.button, boxShadow: "0 7px 16px -9px rgba(13,35,21,0.6)" }}
          >
            {pending ? ui("Working…") : ui(ok)}
          </button>
        </div>
      </div>
    </div>
  );
}

/** A date input holds "2026-04-10"; a person reading it back wants "10 April 2026". */
function prettyDate(text: string): string {
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return text;
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${Number(match[3])} ${months[Number(match[2]) - 1] ?? match[2]} ${match[1]}`;
}

export const asText = (value: unknown) =>
  Array.isArray(value)
    ? value.join(", ")
    : typeof value === "boolean"
      ? value
        ? "Yes"
        : "No"
      : value && typeof value === "object" && "choice" in value
        ? assetSummary(value)
        : value && typeof value === "object" && "data" in value && "name" in value
          ? String((value as { name: string }).name)
        : prettyDate(String(value ?? ""));

/** What a grid of ticks gains and loses against the grid as it opened, in the row names and actions a person reads on it. */
export function matrixChange(field: Extract<FormField, { kind: "matrix" }>, was: unknown, now: unknown): string {
  const before = new Set(Array.isArray(was) ? (was as string[]) : []);
  const after = new Set(Array.isArray(now) ? (now as string[]) : []);
  const words = (tick: string) => {
    const [row = "", column = ""] = tick.split("|");
    return `${field.rows.find((entry) => entry.key === row)?.label ?? row} · ${column}`;
  };
  const list = (ticks: string[]) => ticks.slice(0, 6).map(words).join("; ") + (ticks.length > 6 ? ` and ${ticks.length - 6} more` : "");
  const gained = [...after].filter((tick) => !before.has(tick));
  const lost = [...before].filter((tick) => !after.has(tick));
  if (!gained.length && !lost.length) return "Nothing changes";
  return [gained.length ? `Gains ${list(gained)}` : "", lost.length ? `Loses ${list(lost)}` : ""].filter(Boolean).join(" · ");
}

/** What a field's answer reads as when it is read back before saving. */
export function describe(field: FormField, value: unknown): string {
  // A password read back for checking is never written out on the screen.
  if (field.kind === "text" && field.type === "password") return asText(value) ? "\u2022".repeat(Math.min(asText(value).length, 12)) : "";
  if (field.kind === "matrix") {
    const ticks = (value as string[] | undefined) ?? [];
    const rows = new Set(ticks.map((tick) => tick.split("|")[0]));
    return ticks.length ? `${ticks.length} actions across ${rows.size} ${rows.size === 1 ? "row" : "rows"}` : "Nothing granted";
  }
  if (field.kind === "lines") {
    const rows = (value as Array<Record<string, string>> | undefined) ?? [];
    return rows.length
      ? rows.map((row) => field.cols.map((col) => row[col.key]).filter(Boolean).join(" \u00b7 ")).join("; ")
      : "None";
  }
  if (field.kind === "picker") {
    const chosen = (value as string[] | undefined) ?? [];
    return chosen.length ? chosen.map((item) => field.options.find((option) => option.value === item)?.label ?? item).join(", ") : "Nobody";
  }
  // A switch that was labelled "Available now" / "From next term" reads back in those words, as it did on the form.
  if (field.kind === "toggle" && typeof value === "boolean") return value ? (field.onLabel ?? "Yes") : (field.offLabel ?? "No");
  // An amount typed beside a naira sign reads back as money, with its thousands marked, not as the digits that were typed.
  if (field.kind === "text" && field.unit === "₦") {
    const typed = asText(value).replace(/[,\s]/g, "");
    if (/^\d+(\.\d+)?$/.test(typed)) return `₦${Number(typed).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
  }
  return asText(value);
}

/**
 * What a form sends: only the fields named in `map` travel, so a drawer or a form panel can show a
 * value the endpoint would reject beside the ones it takes.
 *
 * One rule for both, because a form on a page and the same form in a drawer must post the same
 * thing: a descriptor chosen on the page cannot mean one payload here and another there.
 */
/**
 * Whether a field the form marks required is still unanswered.
 *
 * An asset's value is an object, so the string test at the end always passed it: a photo marked required was
 * never actually asked for, and a credential could be sent to the office for checking with nothing attached to
 * check (ST-065). An asset is answered when a file is actually on it, not when a choice has been pressed.
 */
export function stillUnanswered(field: FormField, value: unknown): boolean {
  if (!field.required) return false;
  if (field.kind === "asset") return !(value as AssetValue | undefined)?.data;
  if (Array.isArray(value)) return value.length === 0;
  if (field.kind === "select" && PLACEHOLDER.test(String(value ?? "").trim())) return true;
  return value === undefined || value === null || String(value).trim() === "";
}

export function buildBody(
  submit: NonNullable<DrawerSpec["submit"]> | FormSubmit,
  allFields: FormField[],
  values: Record<string, unknown>,
  reason: string,
): Record<string, unknown> {
  const edited: Record<string, unknown> = {};
  for (const [label, key] of Object.entries(submit.map ?? {})) {
    let value = values[label];
    if (value === undefined) continue;
    // A file the school keeps is sent as what it is: nothing at all when it
    // is being kept, an empty string when it is being removed, the image
    // itself when a new one was chosen.
    const field = allFields.find((item) => item.label === label);
    if (field && !fieldVisible(field, values)) continue;
    // A line that only informs — "None exist yet" — is not an answer, and must not travel as one.
    if (field?.kind === "static") continue;
    // A file nobody chose is not sent at all: an empty string where the school expects a file refuses the whole form.
    if (field?.kind === "file" && !(value as { data?: string } | null)?.data) continue;
    // Ticks on rows whose module is no longer ticked are not part of the answer.
    if (field?.kind === "matrix" && field.groupFrom) {
      const groups = (values[field.groupFrom] as string[] | undefined) ?? [];
      const live = new Set(field.rows.filter((row) => !row.group || groups.includes(row.group)).map((row) => row.key));
      value = (value as string[]).filter((tick) => live.has(tick.split("|")[0]));
    }
    if (field?.kind === "asset") {
      const asset = value as { choice: string; data?: string };
      if (asset.choice === field.options[0]) continue;
      if (asset.choice === field.options[2]) value = "";
      else if (asset.data) value = asset.data;
      else continue;
    }
    // A select shows a label and the endpoint stores a code; `encode` is
    // the pairing, so what travels is what the column actually holds.
    const table = submit.encode?.[label];
    const encoded = Array.isArray(value) && table
      ? value.map((item) => (typeof item === "string" && item in table ? table[item] : item))
      : table && typeof value === "string" && value in table
        ? table[value]
        : value;
    // A key written "preferences.density" lands inside a nested object, for an endpoint that keeps
    // a group of settings together.
    const path = key.split(".");
    let into = edited;
    for (const step of path.slice(0, -1)) into = (into[step] ??= {}) as Record<string, unknown>;
    into[path[path.length - 1]!] = encoded;
  }

  for (const [label, [key, entry]] of Object.entries(submit.nest ?? {})) {
    const raw = values[label];
    const field = allFields.find((item) => item.label === label);
    if (field && !fieldVisible(field, values)) continue;
    const bucket = (edited[key] as Record<string, unknown> | undefined) ?? {};
    // A file chosen for a nested field travels as the file it is, `{ name, data }`; nothing chosen sends nothing.
    if (field?.kind === "file") {
      const file = raw as { name?: string; data?: string } | null | undefined;
      if (file && typeof file === "object" && file.data) { bucket[entry] = { name: file.name ?? "", data: file.data }; edited[key] = bucket; }
      continue;
    }
    if (typeof raw !== "string") continue;
    const table = submit.encode?.[label];
    bucket[entry] = table && raw in table ? table[raw] : raw;
    edited[key] = bucket;
  }

  return {
    ...(submit.body ?? {}),
    ...edited,
    ...(reason.trim() ? { ["reasonKey" in submit && submit.reasonKey ? submit.reasonKey : "reason"]: reason.trim() } : {}),
  };
}

/** A matrix or list seeded from another field starts again whenever that field changes. */
export function withSeeds(allFields: FormField[], current: Record<string, unknown>, field: FormField, next: unknown): Record<string, unknown> {
  const updated: Record<string, unknown> = { ...current, [field.label]: next };
  for (const other of allFields) {
    if ((other.kind === "matrix" || other.kind === "checks") && other.seeds?.field === field.label) {
      const set = other.seeds.sets[String(next)];
      if (set) updated[other.label] = [...set];
    }
    if (other.kind === "select" && other.seeds?.field === field.label) {
      const value = other.seeds.sets[String(next)];
      if (value) updated[other.label] = value;
    }
    if (other.kind === "toggle" && other.seeds?.field === field.label) {
      const value = other.seeds.sets[String(next)];
      if (value !== undefined) updated[other.label] = value;
    }
  }
  return updated;
}

/**
 * What a plain save says once it is saved: a small sheet on its own, with the mark, what happened, the first answers read back, and the
 * way out. The form that was being filled in is gone by now — it has done its job.
 */
function SuccessSheet({
  title,
  body,
  lines,
  undo,
  onUndo,
  undoing,
  error,
  onDone,
}: {
  title: string;
  body?: string;
  lines?: PanelFact[];
  undo?: string;
  onUndo?: () => void;
  undoing?: boolean;
  error?: string | null;
  onDone: () => void;
}) {
  const ui = useUiText();
  const panel = useFocusTrap<HTMLDivElement>();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onDone(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onDone]);
  return createPortal(
    <div className="fixed inset-0 z-54 flex items-center justify-center p-6" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" aria-label="Close" title="Close" onClick={onDone} className="fixed inset-0 cursor-default" style={{ background: "rgba(13,35,21,0.5)" }} />
      <div
        ref={panel}
        tabIndex={-1}
        className="relative w-full max-w-[372px] rounded-[18px] bg-white px-[22px] pb-[18px] pt-[24px] text-center outline-hidden"
        style={{ boxShadow: "0 40px 80px -30px rgba(13,35,21,0.6)" }}
      >
        <span className="mx-auto mb-[13px] flex h-[44px] w-[44px] items-center justify-center rounded-full border" style={{ background: "#EAF6F0", borderColor: "#CFE4DB" }} aria-hidden>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#17714F" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="m5 12.5 4.5 4.5 9-10" />
          </svg>
        </span>
        <p className="text-pretty text-[16px] font-bold leading-[1.3]" style={{ color: INK }}>{ui(title)}</p>
        {body ? <p className="mt-[6px] text-pretty text-[12px] leading-[1.55]" style={{ color: MUTED }}>{ui(body)}</p> : null}
        {lines?.length ? (
          <div className="mt-[14px] text-left">
            <FactRows facts={lines.map(([label, value]) => [label, value])} />
          </div>
        ) : null}
        {error ? <p className="mt-[12px] text-pretty text-[12px] font-semibold leading-normal" style={{ color: "#A32B2B" }}>{error}</p> : null}
        <div className="mt-[17px] flex gap-2">
          {undo && onUndo ? (
            <button
              type="button"
              onClick={onUndo}
              disabled={undoing}
              className="flex flex-1 items-center justify-center whitespace-nowrap rounded-[9px] border bg-white px-[12px] py-[10px] text-[12px] font-semibold disabled:opacity-60"
              style={{ borderColor: "#CFDDD5", color: "#435048" }}
            >
              {undoing ? ui("Working…") : ui(undo)}
            </button>
          ) : null}
          <button
            type="button"
            ref={focusOnMount}
            onClick={onDone}
            className="flex flex-1 items-center justify-center whitespace-nowrap rounded-[9px] px-[12px] py-[10px] text-[12px] font-semibold text-white"
            style={{ background: INK, boxShadow: "0 7px 16px -9px rgba(13,35,21,0.6)" }}
          >
            {ui("Done")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export type CommitResult = { /** What actually happened, where it is not what the form expected: sent on rather than approved. */ done?: { title: string; body: string }; id?: string; queued?: boolean; links?: Array<{ name: string; link: string }>; warnings?: string[]; link?: string; name?: string; fields?: Array<[string, string]>; checkoutUrl?: string; note?: string; gateway?: string; href?: string; hrefLabel?: string };

/** What a committed form says: what happened, what the server handed back, and where to go next. */
export function CommitDone({
  spec,
  result,
  doneTitle,
  doneBody,
  doneLines,
}: {
  spec: DrawerSpec;
  result: CommitResult | null;
  doneTitle: string;
  doneBody?: string;
  /** The first few answers a person gave, repeated back; left out when there are none to show. */
  doneLines?: PanelFact[];
}) {
  return (
              <>
                <div
                  className="rounded-[12px] border px-[13px] py-[11px]"
                  style={{ background: "#EAF6F0", borderColor: "#CFE4DB" }}
                >
                  {/* The header already carries the title. This panel repeats it
                      only when there is nothing else to say, and replaces it
                      when the save has not left the device. */}
                  {result?.queued || !doneBody ? (
                    <p className="text-[12px] font-bold" style={{ color: "#17714F" }}>
                      {result?.queued ? "Saved on this device — not yet at the school" : doneTitle}
                    </p>
                  ) : null}
                  {doneBody && !result?.queued ? (
                    <p
                      className="text-pretty text-[12px] leading-[1.55]"
                      style={{ color: "#17604F" }}
                    >
                      {doneBody}
                    </p>
                  ) : null}
                </div>
                {doneLines?.length ? <FactRows facts={doneLines.map(([label, value]) => [label, value])} /> : null}
                {result?.fields?.length ? <FactRows facts={result.fields.map(([label, value]) => [label, value])} /> : null}
                {result?.note ? (
                  <p className="text-[11px] leading-[1.55]" style={{ color: MUTED }}>
                    {result.note}
                  </p>
                ) : null}
                {result?.checkoutUrl ? (
                  <div className="grid gap-[6px]">
                    <a href={result.checkoutUrl} className="inline-flex items-center justify-center rounded-[10px] px-[14px] py-[10px] text-[12px] font-semibold text-white" style={{ background: INK }}>
                      Continue to payment
                    </a>
                    <p className="text-[11px] leading-normal" style={{ color: MUTED }}>
                      {result.gateway === "test" ? "The payment provider is in test mode: no card is charged and the payment is simulated." : "Your card is entered on the payment provider's page — it never touches this school's records."}
                    </p>
                  </div>
                ) : null}
                {result?.href ? (
                  <a href={result.href} target="_blank" rel="noreferrer" className="inline-flex items-center justify-center rounded-[10px] px-[14px] py-[10px] text-[12px] font-semibold text-white" style={{ background: INK }}>
                    {result.hrefLabel ?? "Open it"}
                  </a>
                ) : null}
                {spec.next ? (
                  <a href={spec.next.href} className="inline-flex items-center justify-center rounded-[10px] border px-[14px] py-[10px] text-[12px] font-semibold" style={{ borderColor: "#CFDDD5", color: "#435048" }}>
                    {spec.next.label}
                  </a>
                ) : null}
                {result?.warnings?.length ? (
                  <div className="rounded-[12px] border px-[13px] py-[10px]" style={{ background: "#FBF6E8", borderColor: "#E7D9B4" }}>
                    <p className="text-[11px] font-semibold" style={{ color: "#8A6410" }}>
                      Created, with {result.warnings.length === 1 ? "one thing" : `${result.warnings.length} things`} to look at
                    </p>
                    <ul className="mt-[4px] grid gap-[3px]">
                      {result.warnings.map((warning) => (
                        <li key={warning} className="text-[11px] leading-normal" style={{ color: "#8A6410" }}>
                          {warning}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {(() => {
                  const links = result?.links ?? (result?.link ? [{ name: result.name ?? "Activation link", link: result.link }] : []);
                  return links.length ? (
                    <div className="grid gap-[7px]">
                      <p className="text-[11px] leading-normal" style={{ color: MUTED }}>
                        Share each link with the person it is for. It works once, and the one before it no longer does.
                      </p>
                      {links.map((item) => {
                        const full = `${typeof window === "undefined" ? "" : window.location.origin}${item.link}`;
                        return (
                          <div key={item.link} className="grid gap-[4px] rounded-[11px] border px-[12px] py-[9px]" style={{ borderColor: "#E4EDE8" }}>
                            <span className="text-[11px] font-semibold" style={{ color: INK }}>{item.name}</span>
                            <div className="flex items-center gap-[7px]">
                              <input readOnly value={full} aria-label={`Link for ${item.name}`} className="min-w-0 flex-1 rounded-[8px] border bg-[#F7FAF8] px-[9px] py-[6px] text-[11px]" style={{ borderColor: "#DEE8E2" }} onFocus={(event) => event.currentTarget.select()} />
                              <button type="button" onClick={() => navigator.clipboard?.writeText(full)} className="rounded-[8px] border border-[#CFDDD5] bg-white px-[10px] py-[6px] text-[11px] font-semibold text-[#435048]">
                                Copy
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : null;
                })()}
              </>
  );
}

/**
 * Only mounted while a drawer is actually open.
 *
 * That is what keeps `useRouter` out of the closed case: ModuleDrawer sits on
 * every module page whether or not anything is open, and calling the hook there
 * requires an app-router context that server-rendered markup and unit tests do
 * not have.
 */
/**
 * What the first of the two buttons says.
 *
 * It used to say only "Review", which is true but does not tell a reader that this is the way to
 * save: a tester filling in the school's identity looked for a Save button, found "Review", and
 * reported that there was none. Naming what the review leads to — "Review and save", "Review and
 * send" — keeps the step that exists for a reason and answers the question being asked.
 */
export function reviewStepLabel(commitLabel: string, isEdit: boolean): string {
  const verb = commitLabel.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  return /^[a-z]+$/.test(verb) && verb.length > 2 ? `Review and ${verb}` : isEdit ? "Review changes" : "Review";
}

function DrawerPanel({
  spec,
  onClose,
  onEdit,
}: {
  spec: DrawerSpec;
  onClose: () => void;
  onEdit?: () => void;
}) {
  const panel = useFocusTrap<HTMLDivElement>();
  const ui = useUiText();
  // A portal with a phone skin opens its forms as a page of their own on a phone — back arrow, title, steps, a bar of buttons — as its mockups do.
  const phoneKind = usePhoneKind();
  const phone = phoneKind !== null;
  const [committed, setCommitted] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bodyTop = (smooth = false) => bodyRef.current?.scrollTo({ top: 0, ...(smooth ? { behavior: "smooth" as const } : {}) });
  const [reason, setReason] = useState("");
  const [doneKind, setDoneKind] = useState<"saved" | "deleted">("saved");
  const [undoing, setUndoing] = useState(false);
  /** What the server handed back that the person needs to see: links to share, warnings to read. */
  const [result, setResult] = useState<CommitResult | null>(null);
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null);
  const allFields = useMemo(
    () => (spec.steps?.length ? spec.steps.flatMap((step) => step.fields) : (spec.fields ?? [])),
    [spec],
  );
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    Object.fromEntries(allFields.map((field) => [field.label, initialValue(field)])),
  );
  const [stepIndex, setStepIndex] = useState(0);
  /**
   * What the person sees when the sheet changes under them.
   *
   * On a phone the whole form does not fit, so a step that opens where the last one was scrolled to opens in
   * the middle of itself: the check step for a payment opened at "Date received", with the child and the
   * amount above the screen. And a refusal came back with its reason off the top — on a late score sheet
   * "Say why these marks are late" sat about 1,000 px above the button that had just been pressed (MO-038).
   */
  const bodyRef = useRef<HTMLDivElement | null>(null);
  /** Stage 1 of a staged form: reading back exactly what will be written. */
  const [reviewing, setReviewing] = useState(false);

  useEffect(() => {
    bodyTop();
  }, [stepIndex, reviewing, committed]);

  useEffect(() => {
    if (error) bodyTop(true);
  }, [error]);
  const [tried, setTried] = useState(false);
  /** Fields the person has been in and left: a required one left empty is marked then, not only at the end. */
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const router = useRouter();
  /** What a send would do and cost, asked for when the review step opens — before anything is written or charged. */
  const [outlook, setOutlook] = useState<{ state: "asking" | "ready" | "refused"; facts: PanelFact[]; canSend: boolean; note: string } | null>(null);

  /** Each field's value as the modal opened, so a change can name what it replaces. */
  const before = useMemo(() => {
    const map: Record<string, string> = {};
    for (const field of allFields) map[field.label] = asText(initialValue(field));
    return map;
  }, [allFields]);

  const dirty =
    reason.trim().length > 0 ||
    allFields.some((field) => asText(values[field.label]) !== before[field.label]);

  /** Closing after a record was removed takes the person off its page. */
  function finish() {
    const to = committed ? (doneKind === "deleted" ? spec.remove?.leaveTo : spec.submit?.leaveTo) : undefined;
    onClose();
    if (to) router.replace(to as Route);
    // Read the page again as the message is put away: a read asked for while it was still up may not have landed.
    else if (committed) router.refresh();
  }

  // Anything with something to lose asks before it closes.
  function requestClose() {
    if (!committed && dirty && readDevicePreferences().confirmLeave) setConfirm("discard");
    else finish();
  }

  // The key listener reads the latest requestClose (it closes over dirty/committed) from a ref, so it is bound once per open state.
  const requestCloseRef = useRef(requestClose);
  useEffect(() => { requestCloseRef.current = requestClose; });
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (confirm) setConfirm(null);
      else requestCloseRef.current();
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [confirm]);

  const modeMeta =
    DRAWER_MODES[spec.readOnly ? "view" : (spec.mode === "read" ? "view" : (spec.mode ?? "view"))] ??
    DRAWER_MODES.view;

  const hasForm = !spec.readOnly && allFields.length > 0;
  /**
   * A form and an edit are both taken in two stages, as the mockup takes them:
   * fill, then read back exactly what will be written — each changed value shown
   * against the one it replaces — and only then save. A person cannot hold the
   * before and the after in their head at once, so the modal holds it for them.
   */
  const staged = hasForm && (spec.mode === "edit" || spec.mode === "form");
  const isEdit = staged && spec.mode === "edit";
  const isCommit =
    !spec.readOnly &&
    (spec.mode === "commit" ||
      spec.mode === "form" ||
      spec.mode === "decide" ||
      spec.mode === "output" ||
      spec.mode === "edit");
  const submit = spec.submit;
  const steps = spec.steps ?? [];

  /**
   * What the phone's own Back button does here, which is what Escape does:
   * shut the question that is up, else leave the read-back, else go back one
   * step, else close — asking first where there is something to lose (MO-065).
   */
  function backOut() {
    if (confirm) {
      setConfirm(null);
      return;
    }
    if (!committed && staged && reviewing) {
      setReviewing(false);
      return;
    }
    if (!committed && steps.length && stepIndex > 0) {
      setStepIndex((at) => at - 1);
      return;
    }
    requestClose();
  }
  const backOutRef = useRef(backOut);
  useEffect(() => {
    backOutRef.current = backOut;
  });
  useBackCloses(true, () => backOutRef.current());
  const onLastStep = !steps.length || stepIndex === steps.length - 1;
  const step = steps[stepIndex] ?? null;
  const visibleFields = (step ? step.fields : (spec.fields ?? [])).filter((field) => fieldVisible(field, values));

  /** A step cannot be left until everything it marks required is answered. */
  const unanswered = visibleFields.filter((field) => stillUnanswered(field, values[field.label]));

  /**
   * The mockup sizes the modal by what is in it: 520px reads as one column of
   * prose, and anything past three fields gets 700px so the pairs sit side by
   * side instead of becoming a long scroll.
   */
  const panelMax = (step ? step.fields.length : (spec.fields?.length ?? 0)) > 3 ? 700 : 520;

  /**
   * Whether someone has tried to go on without answering everything.
   *
   * A disabled button is a dead end: it does not say which field is stopping it, and on a phone its
   * tooltip is unreachable. The button stays live, and the first press that cannot go through names
   * what is missing and marks those fields instead.
   */
  // A figure outside its limits (an amount to pay that is more than is owed) stops the step the same way, and says why.
  const outOfLimits = visibleFields.map((field) => ({ field, why: amountProblem(field, values[field.label]) })).filter((entry): entry is { field: typeof entry.field; why: string } => entry.why !== null);
  const blocked = unanswered.length > 0 || outOfLimits.length > 0;
  const stop = () => {
    setTried(true);
    setError(unanswered.length ? `Fill in ${unanswered.map((field) => field.label).join(", ")} before going on.` : outOfLimits[0]!.why);
  };

  // An edit always asks why: the reason is kept with both values, so the next
  // person to open the record can see what changed and what it was before.
  const needsReason = Boolean(submit?.reasonKey) || isEdit;
  const reasonMissing = (Boolean(submit?.reasonRequired) || isEdit) && !reason.trim();
  // A grid of ticks left as it opened has nothing to save: it is said so, instead of asking why and then writing a log entry for no change.
  const gridUntouched = isEdit && allFields.some((field) => field.kind === "matrix") && allFields.every((field) => asText(values[field.label]) === before[field.label]);

  const changeFacts: PanelFact[] = allFields
    .filter((field) => (field.kind !== "static" || Boolean(field.by?.cases[String(values[field.by.field] ?? "")])) && fieldVisible(field, values))
    .map((field) => {
      // What a choice brings with it (the areas a new role gains and loses) is read back beside the choice, as the screen showed it.
      if (field.kind === "static" && field.by) return [field.label, field.by.cases[String(values[field.by.field] ?? "")]!.value, ""];
      const now = describe(field, values[field.label]);
      // A grid of ticks is read back in the words the screen uses — what is gained and what is lost — never as the keys it is stored under.
      if (field.kind === "matrix" && isEdit) return [field.label, now || "—", matrixChange(field, initialValue(field), values[field.label])];
      const was = before[field.label] ?? "";
      return [field.label, now || "—", isEdit && was && was !== now ? `Was: ${was}` : ""];
    });

  /** What the done screen repeats back: the first few answers a person actually gave. */
  const doneLines: PanelFact[] = changeFacts.filter(([, value]) => value !== "—" && !String(value).includes("\n")).slice(0, 4);

  const noun = String(spec.remove?.noun ?? spec.title)
    .replace(/^(add|create|new|edit)\s+(an?\s+)?/i, "")
    .toLowerCase();

  const outlookEndpoint = spec.submit?.preview?.endpoint;
  useEffect(() => {
    if (!reviewing || !outlookEndpoint || !spec.submit) {
      setOutlook(null);
      return;
    }
    let cancelled = false;
    setOutlook({ state: "asking", facts: [], canSend: false, note: "Working out who this reaches and what it costs…" });
    sendJsonForData<{ facts?: PanelFact[]; canSend?: boolean; note?: string }>(outlookEndpoint, "POST", buildBody(spec.submit, allFields, values, reason))
      .then((answer) => { if (!cancelled) setOutlook({ state: "ready", facts: answer?.facts ?? [], canSend: answer?.canSend !== false, note: answer?.note ?? "" }); })
      .catch((cause) => { if (!cancelled) setOutlook({ state: "refused", facts: [], canSend: false, note: cause instanceof Error ? cause.message : "That could not be worked out." }); });
    return () => { cancelled = true; };
    // The answer is for the values the review step opened with; it is asked again only when that step is opened again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviewing, outlookEndpoint]);
  const outlookBlocks = Boolean(outlookEndpoint) && reviewing && (!outlook || outlook.state !== "ready" || !outlook.canSend);

  /**
   * Where to go the moment the write lands, instead of stopping on the done sheet.
   *
   * Held in a ref rather than passed to `commit`, because the confirmation sheet hands `commit`
   * straight to its own button and would call it with an event.
   */
  const straightOn = useRef<string | null>(null);

  async function commit() {
    setConfirm(null);
    // No endpoint means the drawer was authored as a confirmation only. It
    // still closes the loop for the reader; it just has nothing to send.
    if (!submit) {
      setCommitted(true);
      return;
    }

    setPending(true);
    setError(null);
    try {
      const answer = await sendJsonForData<typeof result>(submit.endpoint, submit.method ?? "POST", buildBody(submit, allFields, values, reason));
      setResult(answer && typeof answer === "object" ? answer : null);
      // Straight on to the next one in the run: the confirmation is the new page appearing.
      const onwards = straightOn.current;
      straightOn.current = null;
      if (onwards) {
        router.push(onwards as Route);
        onClose();
        return;
      }
      setDoneKind("saved");
      setCommitted(true);
      // The page is a server component reading live figures, so the decision
      // has to be re-read rather than patched in — the queue, the counts above
      // it and the activity list all move together. A page whose record has just gone is not re-read: it is left, once this is read.
      if (!submit.leaveTo) router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That did not go through.");
      // The answer is in the form and the sheet is closed; take them back to it.
      setReviewing(false);
    } finally {
      setPending(false);
    }
  }

  async function remove() {
    if (!spec.remove) return;
    setConfirm(null);
    setPending(true);
    setError(null);
    try {
      await sendJson(spec.remove.endpoint, "DELETE", {});
      setDoneKind("deleted");
      setCommitted(true);
      if (!spec.remove.leaveTo) router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That could not be deleted.");
    } finally {
      setPending(false);
    }
  }

  /** What both the main button and "Save & next" do: the same checks, then confirm or write. */
  function send() {
    if (blocked) { straightOn.current = null; stop(); return; }
    if (gridUntouched) { straightOn.current = null; setError("Nothing has changed, so there is nothing to save. Tick or clear something, or close this."); return; }
    if (reasonMissing) { straightOn.current = null; setTried(true); setError("Say why first: give the reason above."); return; }
    // An action that names its own question (taking a request back) is asked it, form or no form.
    if (staged || spec.confirmTitle) setConfirm("save"); else void commit();
  }

  const primaryLabel = spec.commitLabel ?? (isEdit ? "Save changes" : "Confirm");
  const askBeforeWriting = spec.confirmTitle ??
    (staged && /^(add|create|new)\s/i.test(spec.title) && !isEdit
      ? `Create this ${noun}?`
      : staged
        ? spec.commitLabel ? `${spec.commitLabel}?` : "Save these changes?"
        : "Run this now?");

  const confirmView: Record<ConfirmKind, Parameters<typeof ConfirmSheet>[0]> = {
    save: {
      title: askBeforeWriting,
      body: spec.confirmBy ? confirmWords(spec.confirmBy, values) : "Nothing is written until you confirm.",
      ok: primaryLabel,
      cancel: "Go back",
      tone: "progress",
      pending,
      onCancel: () => { straightOn.current = null; setConfirm(null); },
      onConfirm: commit,
    },
    discard: {
      title: "Discard your changes?",
      body: "What you have filled in here will be lost.",
      ok: "Discard",
      cancel: "Keep editing",
      tone: "attention",
      onCancel: () => setConfirm(null),
      onConfirm: onClose,
    },
    delete: {
      title: `Delete this ${spec.remove?.noun ?? "record"}?`,
      body:
        spec.remove?.warn ??
        `“${spec.title}” will be removed from every list and report it appears in. It is kept in the audit log.`,
      ok: "Delete permanently",
      cancel: "Keep it",
      tone: "critical",
      pending,
      onCancel: () => setConfirm(null),
      onConfirm: remove,
    },
  };

  const doneTitle =
    doneKind === "deleted" ? (spec.remove?.done ?? `${spec.title} deleted`) : (result?.done?.title ?? spec.commitDone ?? "Done");
  const doneBody =
    doneKind === "deleted"
      ? (spec.remove?.doneBody ?? "It is gone from every list. The deletion is in the audit log under your name.")
      : (result?.done?.body ?? spec.commitDoneBody);

  /**
   * A plain save — nothing to pay, nothing held on the device, nowhere to be sent on to — is told in the small sheet on its own.
   * Anything with more to say (a payment link, a queued write, a page to open) keeps the fuller panel below.
   */
  // The teacher's, the parent's and the student's phone designs tell a save their own way; everyone else gets the sheet.
  const sheetKind = phoneKind === null || phoneKind === "admin";
  const plainDone =
    committed && sheetKind && !error && !result?.queued && !result?.checkoutUrl && !result?.href && !result?.fields?.length && !result?.note &&
    !result?.links?.length && !result?.warnings?.length && !result?.link && !spec.next;
  async function undo() {
    if (!spec.undo) return;
    const target = spec.undo.endpoint.replace("{id}", encodeURIComponent(result?.id ?? ""));
    setUndoing(true);
    setError(null);
    try {
      await sendJson(target, spec.undo.method ?? "POST", {});
      router.refresh();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That could not be taken back.");
    } finally {
      setUndoing(false);
    }
  }
  if (plainDone || (committed && sheetKind && error && spec.undo)) {
    return (
      <SuccessSheet
        title={doneTitle}
        body={doneBody}
        lines={doneKind === "saved" && staged ? doneLines : undefined}
        undo={spec.undo && result?.id && doneKind === "saved" ? (spec.undo.label ?? "Undo this") : undefined}
        onUndo={undo}
        undoing={undoing}
        error={error}
        onDone={finish}
      />
    );
  }

  return createPortal(
    <div
      className={phone ? "fixed inset-0 z-42 flex items-stretch justify-center overflow-y-auto p-0 md:items-center md:px-6 md:py-8" : "fixed inset-0 z-42 flex items-center justify-center overflow-y-auto px-6 py-8"}
      data-drawer-phone={phone ? "" : undefined}
      role="dialog"
      aria-modal="true"
      aria-label={spec.title}
    >
      <button
        type="button"
        aria-label="Close" title="Close"
        onClick={requestClose}
        className="fixed inset-0 cursor-default"
        style={{ background: "rgba(13,35,21,0.5)" }}
      />

      <div
        ref={panel}
        tabIndex={-1}
        className="relative flex w-full flex-col overflow-hidden rounded-[20px] bg-white outline-hidden"
        data-drawer-panel=""
        style={{
          maxWidth: `${panelMax}px`,
          maxHeight: "calc(100vh - 64px)",
          boxShadow: "0 45px 90px -36px rgba(13,35,21,0.6)",
        }}
      >
        {phone ? (
          <header className="relative z-[1] flex-none overflow-hidden rounded-b-[26px] md:hidden" style={{ background: INK, boxShadow: "0 12px 26px -20px rgba(13,35,21,0.9)" }}>
            <span aria-hidden className="pointer-events-none absolute -right-[64px] -top-[96px] h-[190px] w-[190px] rounded-full border-[1.5px]" style={{ borderColor: "rgba(95,214,180,0.12)" }} />
            <div className="relative grid min-h-[62px] grid-cols-[52px_minmax(0,1fr)_52px] items-center px-[4px] py-[6px]">
              <button type="button" onClick={requestClose} aria-label="Back" className="flex h-[44px] w-[44px] items-center justify-center justify-self-center rounded-full text-white active:bg-white/10">
                <ArrowLeft className="h-[22px] w-[22px]" strokeWidth={2.1} />
              </button>
              <div className="min-w-0 text-center">
                <div className="line-clamp-2 text-[min(16.5px,4.8vw)] font-extrabold leading-[1.25] text-white">{committed ? doneTitle : spec.title}</div>
                {!committed && (staged || steps.length) ? (
                  <div className="truncate text-[13px] font-medium leading-[1.2]" style={{ color: "rgba(255,255,255,0.7)" }}>
                    {staged ? (reviewing ? "Check, then send" : "Next: Check and confirm") : step?.title}
                  </div>
                ) : spec.kicker ? <div className="truncate text-[13px] font-medium leading-[1.2]" style={{ color: "rgba(255,255,255,0.7)" }}>{spec.kicker}</div> : null}
              </div>
              <span />
            </div>
            {!committed && (staged || steps.length) ? (
              <div className="relative flex items-center gap-[10px] px-[18px] pb-[14px]">
                {(staged ? [0, 1] : steps.map((_, index) => index)).map((index) => {
                  const at = staged ? (reviewing ? 1 : 0) : stepIndex;
                  return <span key={index} className="h-[4px] flex-1 rounded-full" style={{ background: index <= at ? "#5FD6B4" : "rgba(255,255,255,0.16)" }} />;
                })}
                <span className="flex-none text-[13px] font-bold" style={{ color: "rgba(255,255,255,0.8)" }}>Step {(staged ? (reviewing ? 1 : 0) : stepIndex) + 1} of {staged ? 2 : steps.length}</span>
              </div>
            ) : null}
          </header>
        ) : null}
        <header
          className={`relative flex-none overflow-hidden px-[23.5px] py-[20px]${phone ? " max-md:hidden" : ""}`}
          style={{ background: INK }}
        >
          <svg
            className="pointer-events-none absolute inset-0 h-full w-full opacity-50"
            viewBox="0 0 800 200"
            preserveAspectRatio="xMidYMid slice"
            aria-hidden="true"
          >
            <circle cx="720" cy="20" r="130" stroke="rgba(255,255,255,0.07)" strokeWidth="1" fill="none" />
          </svg>

          <div className="relative flex items-start justify-between gap-[18px]">
            <div className="min-w-0">
              {/* The mockup's eyebrow: the kicker when there is one, otherwise
                  what kind of modal this is — "FULL RECORD", "EDIT". */}
              <p
                className="mb-[5.5px] text-[11px] font-bold tracking-[0.08em]"
                style={{ color: "rgba(255,255,255,0.45)" }}
              >
                {ui(spec.kicker ?? modeMeta.label).toUpperCase()}
                {isEdit && spec.kicker ? " · EDITING" : ""}
              </p>
              <h2 className="text-pretty text-[19px] font-bold leading-tight tracking-[-0.01em] text-white">
                {committed ? doneTitle : spec.title}
              </h2>
              {spec.sub && !committed ? (
                <p
                  className="mt-[4.5px] text-pretty text-[11px] leading-normal"
                  style={{ color: "rgba(255,255,255,0.6)" }}
                >
                  {withCallLinks(spec.sub)}
                </p>
              ) : null}

              {/* A staged form says which of the two stages you are on. */}
              {staged && !committed ? (
                <div className="mt-[11px] flex flex-wrap items-center gap-[7px]">
                  {[
                    { label: ui(isEdit ? "Edit the values" : "Fill in the details"), on: !reviewing, done: reviewing, mark: reviewing ? "✓" : "1" },
                    { label: ui("Check and confirm"), on: reviewing, done: false, mark: "2" },
                  ].map((pill) => (
                    <span
                      key={pill.label}
                      className="inline-flex items-center gap-[7px] whitespace-nowrap rounded-full py-[5px] pl-[6px] pr-[11px] text-[11px] font-semibold"
                      style={{
                        color: pill.on || pill.done ? "#fff" : "rgba(255,255,255,0.5)",
                        background: pill.on ? "rgba(255,255,255,0.14)" : "transparent",
                        border: `1px solid ${pill.on ? "rgba(255,255,255,0.2)" : "transparent"}`,
                      }}
                    >
                      <span
                        className="flex h-[17px] w-[17px] flex-none items-center justify-center rounded-full text-[11px] font-extrabold"
                        style={{
                          background: pill.done ? "#fff" : pill.on ? "#12796A" : "rgba(255,255,255,0.12)",
                          color: pill.done ? INK : "#fff",
                        }}
                      >
                        {pill.mark}
                      </span>
                      {pill.label}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
            <button
              type="button"
              onClick={requestClose}
              aria-label="Close" title="Close"
              className="flex h-[27px] w-[27px] flex-none items-center justify-center rounded-[9px]"
              style={{
                background: "rgba(255,255,255,0.12)",
                border: "1px solid rgba(255,255,255,0.18)",
              }}
            >
              <X className="h-[12.5px] w-[12.5px] text-white" strokeWidth={2.2} />
            </button>
          </div>
        </header>

        <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-[23.5px] py-[21.5px] max-md:px-[16px] max-md:py-[16px]">
          {/* The phone's copy rule: the sentence under a sheet's title keeps its lead, since the fields below it say the rest. */}
          {phone && tightFor(true, "shsub", spec.sub) && !committed ? <p className="mb-[12px] px-[2px] text-pretty text-[14px] leading-[1.5] md:hidden" style={{ color: MUTED }}>{withCallLinks(tightFor(true, "shsub", spec.sub))}</p> : null}
          <div className={`grid gap-[14px]${phone ? " max-md:rounded-[20px] max-md:bg-white max-md:p-[16px] max-md:shadow-[0_1px_2px_rgba(13,35,21,0.05),0_8px_22px_-16px_rgba(13,35,21,0.22)]" : ""}`}>
            {committed ? (
              <CommitDone spec={spec} result={result} doneTitle={doneTitle} doneBody={doneBody} doneLines={doneKind === "saved" && staged ? doneLines : undefined} />
            ) : null}

            {spec.readOnly ? (
              <div
                // The student's phone does not open a subject or a result with a line about records and audit: only a note the page wrote itself.
                className={`rounded-[12px] border px-[13px] py-[10px]${!spec.readOnlyNote && phoneKind === "student" ? " max-md:hidden" : ""}`}
                style={{ background: "#F7FAF8", borderColor: "#E6EEE9" }}
              >
                <p className="text-[11px] leading-normal" style={{ color: MUTED }}>
                  {spec.readOnlyNote ??
                    "This is a view only: nothing is changed from here."}
                </p>
              </div>
            ) : null}

            {error ? (
              <div
                className="rounded-[12px] border px-[13px] py-[11px]"
                style={{ background: "#FDF2F2", borderColor: "#F3D2D2" }}
              >
                <p className="text-[12px] font-semibold leading-normal" style={{ color: "#A32B2B" }}>
                  {error}
                </p>
              </div>
            ) : null}

            {/* Dial first, log second. The number is handed straight to the phone's dialler, so
                nobody has to read it off the screen and type it in (MO-046); the form underneath
                is for saying how the call went once it is over. */}
            {!committed && spec.call ? (
              <div className="grid gap-[6px]">
                <a
                  href={telHref(spec.call.number)}
                  className="inline-flex min-h-[44px] items-center justify-center gap-[8px] rounded-[12px] px-[14px] py-[10px] text-[13px] font-bold text-white transition hover:brightness-110"
                  style={{ background: "#12796A" }}
                >
                  <svg aria-hidden viewBox="0 0 24 24" className="h-[16px] w-[16px]" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />
                  </svg>
                  {spec.call.label ?? `Call ${spec.call.number}`}
                </a>
                {spec.call.note ? (
                  <p className="text-[11px] leading-[1.45]" style={{ color: MUTED }}>
                    {spec.call.note}
                  </p>
                ) : null}
              </div>
            ) : null}

            {!committed && spec.facts?.length ? <FactRows facts={spec.facts} /> : null}

            {!committed && spec.files?.length ? (
              <div className="flex flex-wrap gap-[8px]">
                {spec.files.map((file) => (
                  <a
                    key={file.href}
                    href={file.href}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-[6px] rounded-[10px] border px-[11px] py-[7px] text-[12px] font-semibold"
                    style={{ background: "#F7FAF8", borderColor: "#E6EEE9", color: INK }}
                  >
                    <svg aria-hidden viewBox="0 0 24 24" className="h-[14px] w-[14px]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M14 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7zM14 3v4h4" />
                    </svg>
                    {file.label}
                  </a>
                ))}
              </div>
            ) : null}

            {steps.length && !committed && !(staged && reviewing) ? (
              <div className="grid gap-[7px]">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-[12px] font-semibold" style={{ color: INK }}>
                    {step?.title}
                  </span>
                  <span className="text-[11px] font-semibold tabular-nums" style={{ color: MUTED }}>
                    Step {stepIndex + 1} of {steps.length}
                  </span>
                </div>
                {step?.hint ? (
                  <p className="text-[11px] leading-normal" style={{ color: MUTED }}>
                    {step.hint}
                  </p>
                ) : null}
                <div className="mt-[2px] flex gap-[4px]" aria-hidden>
                  {steps.map((_, index) => (
                    <span
                      key={index}
                      className="h-[3px] flex-1 rounded-full"
                      style={{ background: index <= stepIndex ? INK : "#E6EEE9" }}
                    />
                  ))}
                </div>
              </div>
            ) : null}

            {staged && reviewing && !committed ? (
              <>
                <div
                  className="flex items-start gap-[10px] rounded-[12px] border px-[13px] py-[12px]"
                  style={{ background: "#EBF1FA", borderColor: "#DCE7F5" }}
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#2A5A96" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className="mt-px flex-none" aria-hidden>
                    <path d="M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17M12 8h.01M11 12h1v4.5h1" />
                  </svg>
                  <p className="text-pretty text-[11px] leading-[1.5]" style={{ color: "#2A5A96" }}>
                    {spec.reviewNote ??
                      (isEdit
                        ? "These are the values that will be written. Both the previous and the new value stay on the record."
                        : "This is exactly what will be created. Go back to change anything.")}
                  </p>
                </div>
                <FactRows facts={changeFacts} />
                {outlook ? (
                  <div className="grid gap-[9px]" aria-live="polite">
                    {outlook.state === "ready" ? <FactRows facts={outlook.facts} /> : null}
                    <p
                      className="rounded-[11px] border px-[13px] py-[10px] text-pretty text-[12px] leading-[1.5]"
                      style={outlook.state === "refused" || !outlook.canSend ? { background: "#FBEFEF", borderColor: "#F0D4D4", color: "#8F2D2D" } : { background: "#F4F7F5", borderColor: "#E4EDE8", color: MUTED }}
                    >
                      {outlook.note}
                    </p>
                  </div>
                ) : null}
              </>
            ) : null}

            {visibleFields.length && !committed && !(staged && reviewing) ? (
              /*
               * One box per line on a phone, two from 640 px up. The column count used to be fixed by the
               * panel's width alone, so a two-column form stayed two columns on a 390 px screen and gave every
               * box about 155 px: an amount owed was cut off, a child's name got 93 px so two namesakes could
               * not be told apart, and a remarks box was 155 px wide (MO-005). Decided in CSS by width rather
               * than in JavaScript, so it is right before hydration and on a turned phone.
               */
              <div className={`grid grid-cols-1 items-start gap-x-[16px] gap-y-[14px]${panelMax === 700 ? " sm:grid-cols-2" : ""}`}>
                {visibleFields.map((field) => (
                  <div
                    key={field.label}
                    className={field.span === 2 ? "sm:col-span-2" : undefined}
                    onBlur={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setLeft((current) => new Set(current).add(field.label));
                    }}
                  >
                    <Field
                      field={field}
                      value={values[field.label]}
                      values={values}
                      setValue={(next) => { setError(null); setValues((current) => withSeeds(allFields, current, field, next)); }}
                      missing={(tried || left.has(field.label)) && unanswered.includes(field)}
                      problem={amountProblem(field, values[field.label])}
                    />
                  </div>
                ))}
              </div>
            ) : null}

            {isCommit && needsReason && !committed && (!staged || reviewing) ? (
              <label className="grid gap-[6px]">
                <span className="text-[11px] font-semibold" style={{ color: INK }}>
                  {/* "required" or "optional" is said once, by the line below, even where the label was written with it. */}
                  {(submit?.reasonLabel ?? (isEdit ? "Reason for this change" : "Reason")).replace(/\s*(?:[—–·-]\s*|\()(?:required|optional)\)?\s*$/i, "")}
                  {submit?.reasonRequired || isEdit ? (
                    <span style={{ color: "#B23B3B" }}> · required</span>
                  ) : (
                    <span style={{ color: MUTED }}> · optional</span>
                  )}
                </span>
                <textarea
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  rows={3}
                  className="w-full resize-y rounded-[10px] border px-[11px] py-[9px] text-[12px] leading-normal outline-hidden focus:border-[#BFDCD1]"
                  placeholder={
                    isEdit
                      ? "Say what changed and why — the next person to open this record sees it."
                      : undefined
                  }
                  style={{ borderColor: "#DEE8E2", color: INK }}
                />
                {isEdit ? (
                  <span className="text-[11px] leading-[1.45]" style={{ color: MUTED }}>
                    Kept with the before and after values, permanently.
                  </span>
                ) : null}
              </label>
            ) : null}
          </div>
        </div>

        <footer
          className={`flex flex-none flex-wrap items-center justify-between gap-x-[14.5px] gap-y-[10px] px-[23.5px] py-[14.5px] max-md:flex-col max-md:items-stretch${phone ? " max-md:rounded-t-[24px] max-md:bg-white! max-md:px-[14px] max-md:pb-[calc(12px+env(safe-area-inset-bottom))]" : ""}`}
          style={{ background: "#FBFDFC", borderTop: "1px solid #EDF3EF" }}
        >
          <div className="flex min-w-[140px] flex-1 basis-[200px] items-center gap-[12px] max-md:w-full max-md:basis-auto">
            {spec.remove && !committed && !spec.readOnly ? (
              <button
                type="button"
                onClick={() => setConfirm("delete")}
                disabled={pending}
                className="whitespace-nowrap rounded-[9px] px-[4px] py-[6px] text-[12px] font-semibold disabled:opacity-50"
                style={{ color: "#B23B3B" }}
              >
                Delete
              </button>
            ) : null}
            <p className="text-pretty text-[11px] leading-[1.4]" style={{ color: MUTED }}>
              {committed
                ? ""
                : staged && reviewing
                  ? "Confirmed on the next step"
                  : staged
                    ? (spec.commitNote ?? (isEdit ? "Logged with your name and both values" : "Nothing is written until you confirm"))
                    : (spec.commitNote ?? "")}
            </p>
          </div>

          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2 max-md:ml-0 max-md:w-full">
            {isCommit && !committed ? (
              <>
                {!(staged && reviewing) ? (
                  <button
                    type="button"
                    onClick={requestClose}
                    className="whitespace-nowrap rounded-[9px] border bg-white px-[15.5px] py-[9px] text-[12px] font-semibold"
                    style={{ borderColor: "#CFDDD5", color: "#435048" }}
                  >
                    {ui("Cancel")}
                  </button>
                ) : null}
                {steps.length && stepIndex > 0 && !(staged && reviewing) ? (
                  <button
                    type="button"
                    onClick={() => setStepIndex((current) => current - 1)}
                    className="whitespace-nowrap rounded-[9px] border bg-white px-[12px] py-[9px] text-[12px] font-semibold"
                    style={{ borderColor: "#DEE8E2", color: "#435048" }}
                  >
                    Back
                  </button>
                ) : null}
                {staged && reviewing ? (
                  <button
                    type="button"
                    onClick={() => setReviewing(false)}
                    className="whitespace-nowrap rounded-[9px] border bg-white px-[12px] py-[9px] text-[12px] font-semibold"
                    style={{ borderColor: "#DEE8E2", color: "#435048" }}
                  >
                    {ui("Back to the form")}
                  </button>
                ) : null}
                {staged && !reviewing && onLastStep ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (blocked) { stop(); return; }
                      setError(null);
                      setReviewing(true);
                    }}
                    className="whitespace-nowrap rounded-[9px] px-[17px] py-[10px] text-[12px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                    style={{ background: INK, boxShadow: "0 7px 16px -9px rgba(13,35,21,0.6)" }}
                  >
                    {ui(reviewStepLabel(primaryLabel, isEdit))}
                  </button>
                ) : null}
                {!onLastStep && !(staged && reviewing) ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (blocked) { stop(); return; }
                      setError(null);
                      setTried(false);
                      setStepIndex((current) => current + 1);
                    }}
                    className="whitespace-nowrap rounded-[9px] px-[17px] py-[10px] text-[12px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                    style={{ background: INK, boxShadow: "0 7px 16px -9px rgba(13,35,21,0.6)" }}
                  >
                    Next
                  </button>
                ) : null}
                {/*
                  Saving and moving on in one press, for a form that is one of a run — the next
                  child's remark, the next sheet. The done sheet is skipped: the new page appearing
                  is the confirmation.
                */}
                {spec.next?.inOnePress ? (
                  <button
                    type="button"
                    onClick={() => { straightOn.current = spec.next!.href; send(); }}
                    hidden={!onLastStep || (staged && !reviewing)}
                    disabled={pending || outlookBlocks}
                    className="whitespace-nowrap rounded-[9px] border bg-white px-[15.5px] py-[9px] text-[12px] font-semibold disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-[44px]"
                    style={{ borderColor: "#CFDDD5", color: "#17604F" }}
                  >
                    {spec.next.inOnePress}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => { straightOn.current = null; send(); }}
                  hidden={!onLastStep || (staged && !reviewing)}
                  disabled={pending || outlookBlocks}
                  className="whitespace-nowrap rounded-[9px] px-[17px] py-[10px] text-[12px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                  style={{
                    background: INK,
                    boxShadow: "0 7px 16px -9px rgba(13,35,21,0.6)",
                  }}
                >
                  {pending ? "Sending…" : primaryLabel}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="whitespace-nowrap rounded-[9px] border bg-white px-[15.5px] py-[9px] text-[12px] font-semibold"
                  style={{ borderColor: "#CFDDD5", color: "#435048" }}
                >
                  {ui("Close")}
                </button>
                {onEdit && !committed ? (
                  <button
                    type="button"
                    onClick={onEdit}
                    className="whitespace-nowrap rounded-[9px] px-[17px] py-[10px] text-[12px] font-semibold text-white"
                    style={{ background: INK, boxShadow: "0 7px 16px -9px rgba(13,35,21,0.6)" }}
                  >
                    {spec.editLabel ?? "Edit this record"}
                  </button>
                ) : null}
              </>
            )}
          </div>
        </footer>

        {confirm ? <ConfirmSheet {...confirmView[confirm]} /> : null}
      </div>
    </div>,
    document.body,
  );
}
