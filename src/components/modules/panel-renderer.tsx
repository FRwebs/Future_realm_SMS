"use client";

import dynamic from "next/dynamic";

import { EmbeddedPanel } from "@/components/modules/embed-registry";
import { LineChart } from "@/components/modules/line-chart";
import { DevicePanel } from "@/components/modules/device-panel";
import { FlowPanelView, GridPanelView, QuotesPanelView } from "@/components/modules/panel-extras";
import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useMemo, useState, useTransition } from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Minus,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";

import { usePhoneKind } from "@/components/layout/phone-shell";
import { RetryWhenAwake } from "@/components/layout/retry-when-awake";
import { ReadOnlyFence, useBlocked, useReadOnly } from "@/components/layout/read-only";
import { writableWhileReadOnly } from "@/lib/domain/read-only";
import { useTightLine } from "@/components/modules/tight-line";
import { Field, fieldVisible, initialValue } from "@/components/modules/field";
import { buildBody } from "@/components/modules/module-drawer";
import { FIGURE_HEAD, PhoneFacts, PhoneList, PhoneNote, PhoneStats, PhoneSteps, PhoneTable } from "@/components/modules/phone-teacher-panels";
import { ModuleDrawer } from "@/components/modules/lazy-drawer";
import { ActionMenu, ActionMenuButton, ActionMenuLink } from "@/components/ui/action-menu";
import type {
  DrawerSpec,
  KpiCard,
  Panel,
  PanelAction,
  PanelChip,
  PanelFact,
  PanelRow,
  PanelTone,
  TableCellKind,
  TableFilter,
  TableRow,
  Trigger,
} from "@/lib/modules/panels";
import { readCookie, readableError } from "@/lib/modules/submit";
import { tableCsv, csvFileName } from "@/lib/modules/table-query";
import { TABLE_PAGE_SIZE, useLocalTable, useServedTable, type TableEngine } from "@/components/modules/use-table-engine";
import { assignIcons, iconPaths } from "@/lib/modules/card-icons";
import { CARD_BORDER, INK, MUTED, toneOf } from "@/lib/modules/tones";
import { useUiText } from "@/hooks/use-ui-text";
import { cn } from "@/lib/utils/cn";
import { onDevice, useHeldCounts } from "@/lib/offline/use-held";
import { useEqualGaps } from "@/lib/ui/equal-gaps";
import { columnWidths, planColumns } from "@/lib/ui/table-columns";
import { deskTrim } from "@/lib/ui/tight-copy";
import { withCallLinks } from "@/lib/ui/call-links";
import { safeCell } from "@/lib/domain/spreadsheet-safe";

/*
 * The large interactive panels only some tabs draw are fetched when a tab draws one, not with every page: a register marker or a score grid is not part of
 * what a guardians list waits for. Each still renders on the server, so the page arrives whole.
 */
const AttendanceGrid = dynamic(() => import("@/components/modules/attendance-grid").then((loaded) => loaded.AttendanceGrid));
const DayStrip = dynamic(() => import("@/components/modules/day-strip").then((loaded) => loaded.DayStrip));
const SheetEntry = dynamic(() => import("@/components/modules/sheet-entry").then((loaded) => loaded.SheetEntry));
const RegisterMarker = dynamic(() => import("@/components/modules/register-marker").then((loaded) => loaded.RegisterMarker));

const TierChange = dynamic(() => import("@/components/modules/tier-change").then((loaded) => loaded.TierChange));

/** Opens whatever a trigger points at: a route, or a drawer over this page. */
type OpenDrawer = (spec: DrawerSpec) => void;

/** The mockup's default note icon: the warning triangle. */
const NOTE_ICON = "M12 8.2v4.6M12 16h.02M12 3.6 21 19.4H3z";

/** Two letters, as the mockup's avatars carry. */
function initialsOf(value: string): string {
  return value
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
}

/** Status colours come from the mockup's own palette — see tones.ts. */
function toneTextStyle(tone: PanelTone | undefined): React.CSSProperties {
  return { color: tone ? toneOf(tone).fg : MUTED };
}

function tonePillStyle(tone: PanelTone = "neutral"): React.CSSProperties {
  const swatch = toneOf(tone);
  return { background: swatch.bg, color: swatch.fg, borderColor: swatch.bd };
}

/** The plain text of a cell, for a row's detail and for search. */
function cellPlain(cell: TableCellKind | undefined): string {
  if (!cell) return "";
  if (cell.kind === "name") return cell.name;
  if (cell.kind === "pill") return cell.label;
  if (cell.kind === "bar") return cell.label;
  if (cell.kind === "mark") return cell.ok ? "Yes" : "No";
  if (cell.kind === "node") return cell.plain ?? "";
  if (cell.kind === "action") return "";
  return cell.text;
}

/**
 * What a row opens when nobody authored anything for it: the row itself, read back
 * heading by heading. A read, never a write — so it can be offered everywhere.
 */
function rowDetailDrawer(panel: Extract<Panel, { type: "table" }>, row: TableRow): DrawerSpec | null {
  const facts: PanelFact[] = panel.head
    .map((heading, index): PanelFact | null => {
      if (!heading.trim()) return null;
      const cell = row.cells[index];
      const value = cellPlain(cell);
      if (!value) return null;
      return [heading, value, cell?.kind === "name" ? cell.sub : undefined].filter((part) => part !== undefined) as PanelFact;
    })
    .filter((fact): fact is PanelFact => fact !== null);
  if (!facts.length) return null;
  return { mode: "view", kicker: panel.title, title: facts[0][1], facts, readOnly: true, readOnlyNote: "This is the row as it stands. Use the actions on the row to change it." };
}

/** A tucked panel, read back as the reference drawer the mockup opens from the line at the foot of a page. */
export function tuckDrawer(panel: Panel): DrawerSpec {
  const facts: PanelFact[] = [];
  const push = (label: string | undefined, value: string | undefined, note?: string) => {
    if (label) facts.push([label, value && value !== "" ? value : "—", note ?? ""].filter((part, index) => index < 2 || part) as PanelFact);
  };
  if (panel.type === "facts") panel.facts.forEach((fact) => push(fact[0], fact[1], fact[2]));
  else if (panel.type === "list") panel.items.forEach((item) => push(item.label, item.pill ?? "—", item.sub));
  else if (panel.type === "note") push(panel.title, panel.body);
  else if (panel.type === "table") panel.rows.forEach((row) => push(cellPlain(row.cells[0]), cellPlain(row.cells[1]), [cellPlain(row.cells[2]), cellPlain(row.cells[3])].filter(Boolean).join(" · ")));
  const title = "title" in panel && panel.title ? panel.title : "For reference";
  const kicker = "tuckKicker" in panel && panel.tuckKicker ? panel.tuckKicker : "Reference";
  const note = "tuckNote" in panel && panel.tuckNote ? panel.tuckNote : "Nothing here needs doing now — it is the rule behind the page.";
  return { mode: "info", kicker, title, sub: "sub" in panel ? panel.sub : undefined, facts, readOnly: true, readOnlyNote: note };
}

const TUCK_ICON = "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17M12 8h.02M11.4 11.5h1.2v5h-1.2z";

function isTucked(panel: Panel): panel is Panel & { tuck: string } {
  return "tuck" in panel && Boolean((panel as { tuck?: string }).tuck);
}

/**
 * A control that does what its trigger says: follows a route, opens a drawer,
 * or — when the mockup gives it neither — stays inert rather than pretending.
 */
function TriggerControl({
  trigger,
  label,
  className,
  style,
  openDrawer,
  children,
}: {
  trigger: Trigger;
  label: string;
  className: string;
  style?: React.CSSProperties;
  openDrawer: OpenDrawer;
  children?: React.ReactNode;
}) {
  const body = children ?? label;
  const reason = useBlocked()(trigger);

  // A school that may not write is shown the action and why it cannot be used, rather than a form it would lose.
  if (reason) {
    return (
      <button type="button" disabled title={reason} aria-label={`${label} — ${reason}`} className={cn(className, "cursor-not-allowed opacity-50")} style={style}>
        {body}
      </button>
    );
  }

  if (trigger.run) {
    return (
      <button type="button" onClick={trigger.run} className={className} style={style}>
        {body}
      </button>
    );
  }

  if (trigger.href) {
    // A file is fetched by the browser, not routed to by the client router.
    return trigger.download ? (
      <a href={trigger.href} download className={className} style={style}>
        {body}
      </a>
    ) : (
      <Link href={trigger.href as Route} className={className} style={style}>
        {body}
      </Link>
    );
  }

  if (trigger.drawer) {
    const spec = trigger.drawer;
    return (
      <button
        type="button"
        onClick={() => openDrawer(spec)}
        className={className}
        style={style}
      >
        {body}
      </button>
    );
  }

  return (
    <span
      // Dimmed by colour, not opacity: faded text on white would fall below the contrast a reader needs.
      className={cn(className, "cursor-default")}
      style={{ ...style, color: "#5E6D64" }}
      title="Not wired up yet"
    >
      {body}
    </span>
  );
}

/**
 * Every panel in the mockup is the same box: white, a 1px hairline, 14px
 * corners, and its heading in a band ruled off from the body. The band and the
 * foot bleed to the box edge; the body keeps an 18px gutter.
 */
export const PANEL_SHELL =
  // `panel-card` is the hook the phone skin restyles: on a phone these float on
  // a tinted page with a soft shadow instead of sitting in a 1px box.
  "panel-card min-w-0 overflow-hidden rounded-[14px] border bg-(--color-bg-surface) px-[18px] pb-[12px]";

/** The mockup's two panel-action faces: ink for the primary, outlined otherwise. */
/** At most two acts stay on a panel's head: primaries first, then the authored order. The remainder is offered in a menu. */
export function splitActs(acts: PanelAction[] | undefined): { shown: PanelAction[]; more: PanelAction[] } {
  const all = acts ?? [];
  const own = all.filter((act) => !act.phoneOnly);
  if (own.length <= 2) return { shown: all, more: [] };
  const keep = new Set([...own.filter((act) => act.primary), ...own.filter((act) => !act.primary)].slice(0, 2));
  return { shown: all.filter((act) => act.phoneOnly || keep.has(act)), more: own.filter((act) => !keep.has(act)) };
}

function panelActClass(primary?: boolean, phoneOnly?: boolean, laptopOnly?: boolean) {
  return cn(
    "inline-flex items-center whitespace-nowrap rounded-[8px] text-[11px] font-semibold transition-[background,border-color] duration-150",
    primary
      ? "bg-[#0D2315] px-[11px] py-[6.5px] text-white hover:bg-[#1B3A28]"
      : "border border-[#DEE8E2] bg-white px-[10px] py-[5.5px] text-[#435048] hover:border-[#BFDCD1] hover:bg-[#F1F8F4]",
    // The page head carries this one on a laptop and is not drawn at all on a phone.
    phoneOnly && "md:hidden",
    // A phone draws it in the page's own quick-buttons row instead.
    laptopOnly && "max-md:hidden",
  );
}

export function PanelHeader({
  title,
  sub,
  meta,
  tag,
  tagTone = "neutral",
  acts,
  openDrawer,
  onExport,
  flush,
  joined,
}: {
  title: string;
  sub?: string;
  meta?: string;
  tag?: string;
  tagTone?: PanelTone;
  acts?: PanelAction[];
  openDrawer: OpenDrawer;
  /** Runs an act marked `export`, which only a table knows how to do. */
  onExport?: () => void;
  /** Card rows and tile grids carry no rule under their heading. */
  flush?: boolean;
  /** Ruled, but the next band (filters, table head) sits right against it. */
  joined?: boolean;
}) {
  const swatch = toneOf(tagTone);
  // Two buttons sit on a panel's head; the rest wait behind an ellipsis. A primary is never the one that is tucked away, and the
  // acts a page head repeats for the phone (`phoneOnly`) are not part of the count — they are not drawn on a laptop at all.
  const { shown, more } = splitActs(acts);
  // The copy rule: a panel heading that restates itself underneath loses the restatement rather than
  // wrapping — on a phone to its own budget, on a laptop to the wider one.
  const { node: line, hidePhone: subOffPhone } = useTightLine("bsub", sub, "sub");
  // The figure at the top right is a count, not a sentence.
  const metaLine = deskTrim("meta", meta);
  const blocked = useBlocked();

  return (
    <div
      className={cn(
        "mx-[-18px] flex flex-wrap items-start justify-between gap-[14px] px-[18px] pb-[12px] pt-[14px]",
        flush ? "mb-0" : joined ? "mb-0 border-b" : "mb-[12px] border-b",
      )}
      style={flush ? undefined : { borderColor: "#EDF3EF" }}
    >
      <div className="min-w-0 flex-[1_1_260px]">
        <div className="flex flex-wrap items-center gap-2">
          <h2
            className="panel-title text-pretty text-[13px] font-semibold leading-[1.3]"
            style={{ color: INK }}
          >
            {title}
          </h2>
          {tag ? (
            <span
              className="inline-flex items-center gap-[5px] rounded-full border px-[8px] py-[2px] text-[11px] font-semibold"
              style={tonePillStyle(tagTone)}
            >
              <span
                className="h-[5px] w-[5px] rounded-full"
                style={{ background: swatch.dot }}
              />
              {tag}
            </span>
          ) : null}
        </div>
        {line ? (
          <p
            className={cn(
              "panel-sub mt-[3.5px] text-pretty text-[11px] leading-normal",
              subOffPhone && "max-md:hidden",
            )}
            style={{ color: MUTED }}
          >
            {line}
          </p>
        ) : null}
      </div>
      {metaLine || acts?.length ? (
        <div className="flex min-w-0 flex-[0_1_auto] items-center justify-end gap-[12px] max-md:w-full max-md:flex-col max-md:items-stretch max-md:gap-[8px]">
          {metaLine ? (
            <p
              className="text-pretty text-right text-[11px] leading-[1.45] max-md:text-left"
              style={{ color: MUTED }}
            >
              {metaLine}
            </p>
          ) : null}
          {acts?.length ? (
            // `flex-none` sized this to its content, so two buttons and the ⋯ menu ran off the edge of a phone
            // instead of wrapping — 'Import from a file', 'Print all 30 cards' and the rest, on nineteen lists
            // (MO-003). Letting it shrink and wrap puts them on their own line rather than out of reach.
            <div className="flex min-w-0 flex-wrap items-center justify-end gap-[7px]">
              {shown.map((act) =>
                act.export ? (
                  <button
                    key={act.label}
                    type="button"
                    onClick={onExport}
                    className={panelActClass(act.primary, act.phoneOnly, act.laptopOnly)}
                  >
                    {act.label}
                  </button>
                ) : (
                  <TriggerControl
                    key={act.label}
                    trigger={act}
                    label={act.label}
                    openDrawer={openDrawer}
                    className={panelActClass(act.primary, act.phoneOnly, act.laptopOnly)}
                  />
                ),
              )}
              {more.length ? (
                <ActionMenu compact triggerLabel="More actions" icon="dots">
                  {more.map((act) =>
                    // What a read-only school may not do is listed switched off, whichever way it would have been done.
                    blocked(act) ? (
                      <ActionMenuButton key={act.label} blocked={blocked(act)}>{act.label}</ActionMenuButton>
                    ) : act.export ? (
                      <ActionMenuButton key={act.label} onClick={onExport}>{act.label}</ActionMenuButton>
                    ) : act.run ? (
                      <ActionMenuButton key={act.label} onClick={act.run}>{act.label}</ActionMenuButton>
                    ) : act.href && act.download ? (
                      <ActionMenuButton key={act.label} onClick={() => window.location.assign(act.href!)}>{act.label}</ActionMenuButton>
                    ) : act.href ? (
                      <ActionMenuLink key={act.label} href={act.href}>{act.label}</ActionMenuLink>
                    ) : act.drawer ? (
                      <ActionMenuButton key={act.label} onClick={() => openDrawer(act.drawer!)}>{act.label}</ActionMenuButton>
                    ) : null,
                  )}
                </ActionMenu>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function PanelFoot({
  children,
  className,
}: {
  children: string;
  className?: string;
}) {
  // A footnote is one line that qualifies what is above it. Where one has grown into a paragraph it
  // is cut back to the clause that does the qualifying, at every width.
  const line = deskTrim("foot", children);
  if (!line) return null;
  return (
    <p
      className={cn(
        "mx-[-18px] mb-[-12px] mt-[12px] border-t bg-[#F7FAF8] px-[18px] py-[9px] text-pretty text-[11px] leading-normal",
        className,
      )}
      style={{ borderColor: "#EDF3EF", color: MUTED }}
    >
      {line}
    </p>
  );
}

/**
 * The mockup lays facts out as an auto-fit grid rather than a label column, so
 * a six-fact block reads as a record card and not as a settings form. `per: 1`
 * only widens the minimum column, for facts whose value is a sentence.
 */
function FactList({ facts, per }: { facts: PanelFact[]; per?: number }) {
  return (
    <dl
      className="grid gap-x-4 gap-y-3.5"
      style={{
        gridTemplateColumns: `repeat(auto-fit, minmax(${per === 1 ? 260 : 186}px, 1fr))`,
      }}
    >
      {facts.map(([label, value, hint, tone], index) => (
        <div key={`${label}-${index}`} className="min-w-0">
          <dt className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-[#5E6D64]">
            {label}
          </dt>
          <dd className="min-w-0">
            {/* A fact that is its own state is coloured like one. */}
            <span
              className="block text-[13px] font-semibold leading-[1.35]"
              style={{ color: tone ? toneOf(tone).fg : "#0D2315" }}
            >
              {withCallLinks(value)}
            </span>
            {hint ? (
              <span className="mt-[3px] block text-[11px] leading-[1.45] text-[#6B7A71]">
                {hint}
              </span>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * A table's rows, on a phone.
 *
 * A table is a grid because a wide screen can hold one; a phone cannot, and
 * sideways-scrolling a register to find one child's mark is nobody's idea of
 * reading. Both mobile mockups answer this the same way — the same rows, as a
 * generous list: who it is on the left, the figures underneath as labelled
 * pairs, and the row's own action at the right where a thumb is.
 *
 * It is built from the very same cells the table draws, so a row cannot say one
 * thing on a laptop and another on a phone. The column headings become the
 * labels, which is why a table with good headings reads well here for free.
 */
function PhoneRows({
  rows,
  head,
  noun,
  openDrawer,
  onOpen,
  select,
}: {
  rows: TableRow[];
  head: string[];
  noun: string;
  openDrawer: (spec: DrawerSpec) => void;
  onOpen: (row: TableRow) => void;
  /** A table a person can tick keeps its tick here, or its bulk actions cannot be reached on a phone at all. */
  select?: { isSelected: (row: TableRow) => boolean; toggleRow: (row: TableRow) => void };
}) {
  const ui = useUiText();
  if (!rows.length) return null;
  return (
    <ul className="mx-[-18px] md:hidden">
      {rows.map((row, index) => {
        // What leads the row: a person if the table names one, else its first cell.
        const lead = row.cells.find((cell): cell is Extract<TableCellKind, { kind: "name" }> => cell.kind === "name") ?? null;
        const leadAt = lead ? row.cells.indexOf(lead) : -1;
        // Every action the row offers: a row that asks "give or decline" must offer both on a phone too. The first is what tapping the row does.
        // A plain list of people opens the person from the row itself, so a "Review" button beside it would only say what the chevron says.
        const actions = row.cells.filter((cell): cell is Extract<TableCellKind, { kind: "action" }> => cell.kind === "action" && Boolean(cell.href || cell.drawer) && !(row.phone && cell.label === "Review"));
        const action = actions[0] ?? null;
        // Everything else becomes a labelled pair under the title.
        const facts = row.cells
          .map((cell, at) => ({ cell, at }))
          .filter(({ cell, at }) => at !== leadAt && cell.kind !== "action")
          .filter(({ cell }) => !(cell.kind === "text" && !cell.text.trim()));
        const title = lead ? lead.name : facts[0] && facts[0].cell.kind === "text" ? facts[0].cell.text : (head[0] ?? "");
        // A plain list of people says the person, one line about them, and the one thing to look at — the rest is the desktop's grid.
        const all = row.phone ? [] : lead ? facts : facts.slice(1);
        /*
          A row is about 80px, not 280.

          Every remaining column became a labelled pair, so one child in the registry took 284px —
          seventeen screens for a class of thirty-six, with no two rows breaking in the same place
          (MO-019). What stays is what the list is about: its state, the figure it is counted in,
          and then whatever else fits. The rest is a tap away — the row already opens the record,
          where every column is set out in full.

          The order matters more than the cut. A list of payments that showed "Receipt" and "Method"
          and dropped the amount would be MO-008 all over again, so the row's state and the figure
          it is counted in are taken first, whatever column they sit in; the remaining places go to
          the columns in the order the table itself puts them.
        */
        const ON_THE_ROW = 2;
        const state = all.find(({ cell }) => cell.kind === "pill");
        const figure = all.find(({ at }) => FIGURE_HEAD.test(head[at] ?? ""));
        const first = [state, figure].filter((entry): entry is { cell: TableCellKind; at: number } => Boolean(entry));
        const rest = [...first, ...all.filter((entry) => !first.includes(entry))].slice(0, ON_THE_ROW);
        const hidden = all.length - rest.length;
        const initials = lead?.name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
        const opens = Boolean(row.href || row.drawer || action);

        return (
          <li key={index} className={cn("px-[16px]", index ? "border-t" : "")} style={index ? { borderColor: "#F2F7F4" } : undefined}>
            <div
              className={cn("flex min-h-[66px] items-start gap-[12px] py-[12px]", opens && "cursor-pointer")}
              {...(opens
                ? {
                    role: "button" as const,
                    tabIndex: 0,
                    onClick: (event: React.MouseEvent) => {
                      if ((event.target as HTMLElement).closest("a,button,input,select,textarea,label")) return;
                      onOpen(row);
                    },
                    // A row a thumb can tap is a row a keyboard can open.
                    onKeyDown: (event: React.KeyboardEvent) => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      if ((event.target as HTMLElement).closest("a,button,input,select,textarea,label")) return;
                      event.preventDefault();
                      onOpen(row);
                    },
                  }
                : {})}
            >
              {select ? (
                <input
                  type="checkbox"
                  checked={select.isSelected(row)}
                  onChange={() => select.toggleRow(row)}
                  aria-label={`Select this ${noun}`}
                  className="mt-[13px] h-[18px] w-[18px] flex-none accent-[#0d2315]"
                />
              ) : null}
              {lead && lead.avatar !== false ? (
                <span
                  className="flex h-[44px] w-[44px] flex-none items-center justify-center rounded-full font-(family-name:--font-heading) text-[14px] font-extrabold"
                  style={{ background: "#EEF4F0", color: INK }}
                >
                  {initials}
                </span>
              ) : null}
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] font-bold leading-[1.3]" style={{ color: INK }}>{title}</span>
                {row.phone || lead?.sub ? <span className="mt-[2px] block text-[13px] leading-[1.45]" style={{ color: "#5C6B62" }}>{row.phone?.sub ?? lead?.sub}</span> : null}
                {row.phone?.note ? (
                  <span className="mt-[5px] flex items-center gap-[6px] text-[12px] font-semibold" style={{ color: toneOf(row.phone.note.tone).fg }}>
                    <span aria-hidden="true" className="h-[6px] w-[6px] rounded-full" style={{ background: toneOf(row.phone.note.tone).dot }} />
                    {row.phone.note.label}
                  </span>
                ) : null}
                {rest.length ? (
                  <span className="mt-[7px] flex flex-wrap items-center gap-x-[14px] gap-y-[5px]">
                    {rest.map(({ cell, at }) => (
                      <span key={at} className="flex min-w-0 items-baseline gap-[5px] text-[12px]">
                        {head[at] ? <span style={{ color: "#8C9A92" }}>{ui(head[at]!)}</span> : null}
                        <span className="min-w-0">
                          <Cell cell={cell} openDrawer={openDrawer} />
                        </span>
                      </span>
                    ))}
                    {hidden > 0 ? (
                      <span className="text-[12px] font-semibold" style={{ color: "#8C9A92" }}>
                        {`+${hidden} more`}
                      </span>
                    ) : null}
                  </span>
                ) : null}
              </span>
              {actions.length ? (
                <span className="flex flex-none flex-col items-end gap-[6px]">
                  {actions.map((entry, at) => <Cell key={at} cell={entry} openDrawer={openDrawer} />)}
                </span>
              ) : row.phone && opens ? (
                <ChevronRight size={16} aria-hidden="true" className="mt-[14px] flex-none" style={{ color: "#8C9A92" }} />
              ) : null}
            </div>
          </li>
        );
      })}
      <li className="sr-only">{`${rows.length} ${noun}`}</li>
    </ul>
  );
}

function Cell({
  cell,
  openDrawer,
  dense,
  plain,
}: {
  cell: TableCellKind;
  openDrawer: OpenDrawer;
  dense?: boolean;
  /** The mockup's People list: the sizes of a dense table, but the person keeps their initials. */
  plain?: boolean;
}) {
  if (cell.kind === "node") return <>{cell.node}</>;

  if (cell.kind === "mark") {
    return (
      <span
        className="block text-center text-[12px] font-extrabold"
        style={{ color: cell.ok ? "#17714F" : "#C2D2C8" }}
        aria-label={cell.ok ? "Included" : "Not included"}
      >
        {cell.ok ? "\u2713" : "\u2014"}
      </span>
    );
  }

  if (cell.kind === "name") {
    const swatch = toneOf(cell.avatarTone);
    // A name cell that is also the control — the role you click to change, with a chevron saying so.
    const opens = Boolean(cell.href || cell.drawer);

    const named = (
      <div className={cn("flex min-w-0 items-center gap-[9px]", dense && !plain && "max-w-[190px]")}>
        {cell.avatar === false || (dense && !plain) ? null : (
          <span
            aria-hidden="true"
            className="flex h-[24px] w-[24px] flex-none items-center justify-center rounded-full border text-[11px] font-bold"
            style={{
              background: swatch.bg,
              color: swatch.fg,
              borderColor: swatch.bd,
            }}
          >
            {initialsOf(cell.name)}
          </span>
        )}
        <span className="min-w-0">
          <span
            className={cn("block truncate font-semibold", dense ? "text-[12px]" : "text-[13px]")}
            style={{ color: INK }}
          >
            {cell.name}
          </span>
          {/* The line under a name is a role or a reference, not a sentence about them. */}
          {deskTrim("rowsub", cell.sub) ? (
            <span
              className={cn("block truncate", dense ? "mt-[1.5px] text-[11px]" : "mt-[3px] text-[11px]")}
              style={{ color: MUTED }}
              title={cell.sub}
            >
              {deskTrim("rowsub", cell.sub)}
            </span>
          ) : null}
        </span>
        {opens ? (
          <span aria-hidden="true" className="flex-none text-[11px] font-semibold" style={{ color: MUTED }}>
            ›
          </span>
        ) : null}
      </div>
    );

    return opens ? (
      <TriggerControl trigger={cell} label={cell.name} openDrawer={openDrawer} className="cursor-pointer text-left hover:opacity-80">
        {named}
      </TriggerControl>
    ) : (
      named
    );
  }

  if (cell.kind === "pill") {
    const body = (
      <>
        <span
          className="h-[5px] w-[5px] flex-none rounded-full"
          style={{ background: toneOf(cell.tone ?? "neutral").dot }}
        />
        {cell.label}
      </>
    );
    if (cell.plain) {
      const swatch = toneOf(cell.tone ?? "neutral");
      const quiet = cell.tone === "positive" || cell.tone === "neutral" || !cell.tone;
      const bare = (
        <span className="inline-flex items-center gap-[7px] whitespace-nowrap text-[12px] font-medium" style={{ color: quiet ? "#0D2315" : swatch.fg }}>
          <span className="h-[6px] w-[6px] flex-none rounded-full" style={{ background: swatch.dot }} />
          {cell.label}
        </span>
      );
      return cell.href || cell.drawer ? (
        <TriggerControl trigger={cell} label={cell.label} openDrawer={openDrawer} className="cursor-pointer hover:opacity-80">
          {bare}
        </TriggerControl>
      ) : (
        bare
      );
    }
    const base = cn("inline-flex items-center gap-[5px] whitespace-nowrap rounded-full border px-[9px] py-[3px] text-[11px] font-semibold", dense ? "gap-[4px] px-[7px] text-[11px]" : "px-[10px] py-[3.5px] text-[11px]");
    // A pill that is also the control — the payment status you click to change.
    if (cell.href || cell.drawer) {
      return (
        <TriggerControl
          trigger={cell}
          label={cell.label}
          openDrawer={openDrawer}
          className={cn(base, "cursor-pointer hover:brightness-95")}
          style={tonePillStyle(cell.tone ?? "neutral")}
        >
          {body}
        </TriggerControl>
      );
    }
    return (
      <span className={base} style={tonePillStyle(cell.tone ?? "neutral")}>
        {body}
      </span>
    );
  }

  if (cell.kind === "bar") {
    const swatch = toneOf(cell.tone ?? "positive");
    return (
      <div className="min-w-[96px]">
        <span
          className="block text-[11px] font-semibold tabular-nums"
          style={{ color: cell.tone === "negative" ? swatch.fg : "#435048" }}
        >
          {cell.label}
        </span>
        <span
          className="mt-[4px] block h-[4px] overflow-hidden rounded-full"
          style={{ background: "#EDF3EF" }}
          aria-hidden="true"
        >
          <span
            className="block h-full rounded-full"
            style={{ width: `${Math.max(0, Math.min(100, cell.pct))}%`, background: swatch.dot }}
          />
        </span>
      </div>
    );
  }

  if (cell.kind === "action") {
    // A row's own action is a quiet outlined button, so the row reads as a name, its facts, and what can be done to it.
    return (
      <TriggerControl
        trigger={cell}
        label={cell.label}
        openDrawer={openDrawer}
        className={cn(
          "inline-flex items-center whitespace-nowrap rounded-[9px] border bg-white font-semibold transition-colors hover:bg-[#F1F8F4]",
          dense ? "px-[10px] py-[4px] text-[11px]" : "px-[14px] py-[6px] text-[12px]",
        )}
        style={{ color: INK, borderColor: "#DEE8E2" }}
      />
    );
  }

  return (
    <span
      className={cn(
        dense ? "text-[12px]" : "text-[13px]",
        // A short value is a figure or a label, never a sentence: keep it on one line.
        cell.text.length <= 24 && "whitespace-nowrap",
        cell.strong && "font-semibold",
        cell.mono && "font-semibold tabular-nums",
      )}
      style={
        cell.tone
          ? toneTextStyle(cell.tone)
          : { color: cell.mono ? INK : "#435048" }
      }
    >
      {cell.text}
    </span>
  );
}

/** Which page buttons to draw: all of them while there are few, otherwise the ends and the neighbours of the current one, with gaps. */
function pageNumbers(count: number, current: number): Array<number | null> {
  if (count <= 9) return Array.from({ length: count }, (_, index) => index);
  const wanted = new Set([0, 1, count - 2, count - 1, current - 1, current, current + 1]);
  const sorted = [...wanted].filter((index) => index >= 0 && index < count).sort((a, b) => a - b);
  const out: Array<number | null> = [];
  sorted.forEach((index, position) => {
    if (position > 0 && index - sorted[position - 1]! > 1) out.push(null);
    out.push(index);
  });
  return out;
}

/**
 * A table with the controls the mockup gives it: a search box, column filters,
 * row selection with bulk actions, and paging. Everything narrows the rows in
 * place, and the count under the table always describes what you are looking at.
 *
 * The engine under it is TanStack: Table searches, filters, pages and selects; and a long list, which arrives one page at a time, has the
 * page asked for fetched with TanStack Query (the one on screen stays until the next is ready). See `use-table-engine`.
 */
/**
 * The filter a table needs and was not given.
 *
 * A long table with a state column and no way to narrow it makes the reader page through looking
 * for the four rows they came for. Where a column is plainly a state — every cell a chip, a handful
 * of distinct words — it becomes a filter. Nothing is derived for a table short enough to read
 * whole, for one whose rows the server pages (its filters have to be the server's), or where two of
 * the values contain each other: "Paid" would narrow to "Unpaid" as well, and a filter that lies is
 * worse than no filter.
 */
function derivedFilters(panel: Extract<Panel, { type: "table" }>): TableFilter[] | undefined {
  if (panel.filters?.length || panel.window || panel.rows.length <= TABLE_PAGE_SIZE) return panel.filters;
  const out: TableFilter[] = [];
  panel.head.forEach((heading, index) => {
    if (out.length >= 2 || !heading.trim()) return;
    const cells = panel.rows.map((row) => row.cells[index]);
    if (!cells.length || !cells.every((cell) => cell?.kind === "pill")) return;
    const values = [...new Set(cells.map((cell) => (cell as Extract<TableCellKind, { kind: "pill" }>).label.trim()).filter(Boolean))];
    if (values.length < 2 || values.length > 8) return;
    const overlapping = values.some((one) => values.some((other) => one !== other && other.toLowerCase().includes(one.toLowerCase())));
    if (overlapping) return;
    out.push({ label: heading.trim(), value: "All", options: ["All", ...values.sort((a, b) => a.localeCompare(b))], column: index });
  });
  return out.length ? out : undefined;
}

/** Words that say only "this row opens" — which the row itself already says by being clickable. */
const SAYS_ONLY_OPEN = new Set(["open", "view", "see", "open it", "view it", "see it", "details", "open record", "view record"]);

/**
 * The trailing button whose whole job is to open the row.
 *
 * A row that opens something is already clickable along its whole width, so a last column holding
 * nothing but "Open" asks for a smaller target to do what the larger one does, and spends a column
 * saying it. The button goes and what it opened becomes the row's own.
 *
 * Only a bare column of bare words: the column has no heading, every row has exactly one action and
 * it is that one, and its label names no destination. "Decide", "Payslip", "Resend" and "Open the
 * map" each say something the rest of the row does not, so each stays where it was written.
 */
function withoutRepeatedOpen(panel: Extract<Panel, { type: "table" }>): Extract<Panel, { type: "table" }> {
  const last = panel.head.length - 1;
  if (last < 1 || panel.head[last]?.trim() || !panel.rows.length) return panel;
  const repeated = panel.rows.every((row) => {
    const cell = row.cells[last];
    return (
      row.cells.length === panel.head.length &&
      cell?.kind === "action" &&
      Boolean(cell.href || cell.drawer) &&
      SAYS_ONLY_OPEN.has(cell.label.trim().toLowerCase()) &&
      row.cells.filter((one) => one.kind === "action").length === 1
    );
  });
  if (!repeated) return panel;
  return {
    ...panel,
    head: panel.head.slice(0, last),
    rows: panel.rows.map((row) => {
      const cell = row.cells[last] as Extract<TableCellKind, { kind: "action" }>;
      return {
        ...row,
        cells: row.cells.slice(0, last),
        href: row.href ?? (row.drawer ? undefined : cell.href),
        drawer: row.drawer ?? (row.href ? undefined : cell.drawer),
      };
    }),
    summaryRows: panel.summaryRows?.map((cells) => (cells.length === panel.head.length ? cells.slice(0, last) : cells)),
  };
}

function TablePanel({ panel: authored, openDrawer }: { panel: Extract<Panel, { type: "table" }>; openDrawer: OpenDrawer }) {
  const opened = withoutRepeatedOpen(authored);
  const filters = derivedFilters(opened);
  const panel = filters === opened.filters ? opened : { ...opened, filters };
  return panel.window ? <ServedTablePanel panel={panel} openDrawer={openDrawer} /> : <LocalTablePanel panel={panel} openDrawer={openDrawer} />;
}

function LocalTablePanel({ panel, openDrawer }: { panel: Extract<Panel, { type: "table" }>; openDrawer: OpenDrawer }) {
  const engine = useLocalTable(panel.rows, panel.filters, panel.per, Boolean(panel.selectable));
  return <TableView panel={panel} openDrawer={openDrawer} engine={engine} />;
}

function ServedTablePanel({ panel, openDrawer }: { panel: Extract<Panel, { type: "table" }>; openDrawer: OpenDrawer }) {
  const engine = useServedTable(panel.window!, panel.rows, panel.filters, Boolean(panel.selectable));
  return <TableView panel={panel} openDrawer={openDrawer} engine={engine} />;
}

function TableView({ panel, openDrawer, engine }: { panel: Extract<Panel, { type: "table" }>; openDrawer: OpenDrawer; engine: TableEngine }) {
  const router = useRouter();
  const [switching, startSwitching] = useTransition();
  // MO-056: opening a row can take seconds on a phone, and nothing said so — the
  // person tapped again, or thought the tap had missed. One transition covers
  // both the card list and the table, and draws a bar while the page is coming.
  const [opening, startOpening] = useTransition();
  const openPage = (href: string) => startOpening(() => router.push(href as Route));

  /**
   * A filter whose choices are other pages — the sheet switchers, which swap the arm or the subject
   * rather than narrow what is on screen.
   *
   * It is still a filter to the person using it, so it must not behave like leaving the page. Inside
   * a transition React keeps the current table on screen while the next one is fetched, instead of
   * dropping to the route's loading screen; `scroll: false` leaves the page where they were reading.
   */
  const applyFilter = (filter: TableFilter, value: string) => {
    const target = filter.go?.[value];
    if (target) {
      startSwitching(() => router.push(target as Route, { scroll: false }));
      return;
    }
    engine.setFilter(filter, value);
  };
  const ui = useUiText();
  const noun = panel.noun ?? "row";
  const nounPlural = panel.nounPlural ?? `${noun}s`;
  const { query, filterValues, visible, filteredRows, perPage, pageCount, shownTotal, everyRow, turnTo } = engine;
  const safePage = engine.pageIndex;
  // Narrowing the rows and switching to another sheet both leave the table waiting, and both dim it.
  const navigating = engine.busy || switching;
  const allVisibleSelected = engine.allVisibleSelected;
  const served = panel.window ? { exportUrl: engine.exportUrl ?? panel.window.exportUrl } : null;
  const toggleRow = engine.toggleRow;
  const toggleAllVisible = engine.toggleAllVisible;
  const selectedCount = engine.selectedRows.length;
  const isSelected = engine.isSelected;
  const filtered = filteredRows;

  const hasControls = Boolean(panel.search || panel.filters?.length);
  // The filters, opened as a screen of their own on a phone.
  const [filtersOpen, setFiltersOpen] = useState(false);
  // A plain list of people shows no tick boxes on a phone until "Select" is pressed, as the mobile mockup has it.
  const [selecting, setSelecting] = useState(false);
  /** How many filters are actually narrowing the list, so the phone's button can say so. */
  const narrowed = (panel.filters ?? []).filter((filter) => (filterValues[filter.label] ?? filter.value) !== filter.value).length;

  /** The ticked rows, or every row that passes the filters when none is ticked. On a long table "every row" is the server's to say. */
  function exportRows(onlySelected: boolean) {
    if (served && !onlySelected) {
      window.location.assign(served.exportUrl);
      return;
    }
    const rows = onlySelected ? engine.selectedRows : filtered;
    const blob = new Blob([`\uFEFF${tableCsv(panel.head, rows)}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = csvFileName(panel.title);
    link.click();
    URL.revokeObjectURL(url);
  }

  /** A bulk drawer, told which rows it is about. */
  function forSelection(act: PanelAction): DrawerSpec | null {
    if (!act.drawer || !act.selection) return act.drawer ?? null;
    const rows = engine.selectedRows;
    const ids = rows.map((row) => row.id).filter((id): id is string => Boolean(id));
    const names = rows.map((row) => {
      const first = row.cells[0];
      return first?.kind === "name" ? first.name : first?.kind === "text" ? first.text : "";
    });
    const summary = `${rows.length} ${rows.length === 1 ? act.selection.noun : `${act.selection.noun}s`}`;
    const listed = names.filter(Boolean).slice(0, 4).join(", ") + (names.length > 4 ? ` and ${names.length - 4} more` : "");
    const spec = act.drawer;
    return {
      ...spec,
      sub: spec.sub ?? `${summary} selected`,
      fields: spec.fields
        ? [{ label: "Applies to", kind: "static" as const, value: summary, hint: listed, span: 2 as const }, ...spec.fields]
        : spec.fields,
      steps: spec.steps?.map((step, index) =>
        index === 0
          ? { ...step, fields: [{ label: "Applies to", kind: "static" as const, value: summary, hint: listed, span: 2 as const }, ...step.fields] }
          : step,
      ),
      submit: spec.submit
        ? { ...spec.submit, body: { ...(spec.submit.body ?? {}), [act.selection.key]: ids } }
        : spec.submit,
    };
  }

  // A column reads one way from its heading to its last row: figures and row
  // actions sit on the right, everything else on the left.
  const aligns = panel.head.map((heading, index) => {
    const sample = panel.rows[0]?.cells[index];
    if (sample?.kind === "action") return "right";
    // A cell the client draws (a mark being typed) sits under its heading, centred.
    if (sample?.kind === "node") return "center";
    if (
      sample?.kind === "text" &&
      (sample.mono || /^[-+₦$]?[\d.,]+%?$/.test(sample.text.trim()))
    )
      return "right";
    return "left";
  });
  const lastIndex = panel.head.length - 1;
  // A dense table fits its panel: cells sit closer, headings wrap, and nothing asks for a slider.
  const dense = Boolean(panel.dense);
  // Column widths, by the one rule every table in the product shares: a column holding chips,
  // ticks or figures is given its own content, and the rest divide what is left in proportion to
  // what they actually hold. Measured from every row on the page, not only the ones in view, so
  // turning a page never shifts the columns under the reader.
  const plan = planColumns(panel.head, filteredRows, { authored: panel.cols, align: aligns, selectable: panel.selectable });
  const widths = columnWidths(plan, Boolean(panel.selectable));
  // Where the panel has room to spare, every column ends the same distance after its longest cell.
  const tableRef = useEqualGaps(panel.head.join("|"), [widths.join("|"), filteredRows.length, safePage]);
  // A dense table is one asked to fit its panel, so it gives the outer edges back some of
  // their padding on a narrow screen — 18px on each end of a four-column table is a tenth
  // of a phone's width, and spending it on margin is what pushes the table into a slider.
  const edge = (index: number) =>
    cn(
      index === 0 && !panel.selectable ? (dense ? "pl-[10px] sm:pl-[18px]" : "pl-[18px]") : dense ? "pl-[5px]" : "pl-[9px]",
      index === lastIndex ? (dense ? "pr-[10px] sm:pr-[18px]" : "pr-[18px]") : dense ? "pr-[5px]" : "pr-[9px]",
    );
  // The meta line asserts a count; the pager states the truth below it. Where the two disagree the
  // line says which it is, appended — so an authored figure can never contradict the rows.
  const claimed = panel.meta?.match(/^([\d,]+)\s+(\S+)/);
  const metaLine =
    panel.meta && claimed && claimed[2].toLowerCase().replace(/[^a-z]/g, "") === nounPlural.toLowerCase().replace(/[^a-z]/g, "") && Number(claimed[1].replace(/,/g, "")) !== shownTotal
      ? `${panel.meta} · showing ${shownTotal.toLocaleString("en-NG")}`
      : panel.meta;
  const filterNote =
    shownTotal === everyRow
      ? `${everyRow.toLocaleString("en-NG")} ${everyRow === 1 ? noun : nounPlural}`
      : `${shownTotal.toLocaleString("en-NG")} of ${everyRow.toLocaleString("en-NG")} ${nounPlural}`;

  return (
    <section
      className={cn(PANEL_SHELL, "pb-0", navigating && "opacity-60 transition-opacity")}
      aria-busy={navigating}
      style={{ borderColor: CARD_BORDER }}
    >
      {panel.plain ? (
        // The page head's shortcuts, repeated for a phone, which has no head card: they sit above the list as the mobile mockup has them.
        panel.acts?.some((act) => act.phoneOnly) ? (
          <div className="mx-[-18px] flex flex-wrap gap-[8px] border-b px-[18px] py-[12px] md:hidden" style={{ borderColor: "#EDF3EF" }}>
            {panel.acts.filter((act) => act.phoneOnly).map((act) => (
              <TriggerControl
                key={act.label}
                trigger={act}
                label={act.label}
                openDrawer={openDrawer}
                className="inline-flex items-center rounded-full border bg-white px-[14px] py-[7px] text-[13px] font-semibold"
                style={{ color: INK, borderColor: "#DEE8E2" }}
              />
            ))}
          </div>
        ) : null
      ) : (
        <PanelHeader
          title={panel.title}
          sub={panel.sub}
          meta={metaLine}
          tag={panel.tag}
          tagTone={panel.tagTone}
          acts={panel.acts}
          openDrawer={openDrawer}
          onExport={() => exportRows(false)}
          joined
        />
      )}

      {hasControls ? (
        <div
          className="mx-[-18px] flex flex-wrap items-center gap-[7px] border-b px-[18px] py-[12px]"
          style={{ background: "#FCFDFC", borderColor: "#EDF3EF" }}
        >
          {panel.search ? (
            <label
              className="flex min-w-[232px] items-center gap-2 rounded-[9px] border bg-white px-[11px] py-[7px] border-[#DEE8E2] focus-within:border-[#12796A]"
            >
              <Search
                className="h-[12.5px] w-[12.5px] flex-none"
                style={{ color: "#6B7A71" }}
                aria-hidden="true"
              />
              <input
                type="search"
                value={query}
                onChange={(event) => engine.setQuery(event.target.value)}
                placeholder={ui(panel.search)}
                aria-label={ui(panel.search)}
                className="min-w-0 flex-1 border-none bg-transparent text-[12px] outline-hidden"
                style={{ color: INK }}
              />
              {query ? (
                <button
                  type="button"
                  onClick={() => engine.setQuery("")}
                  aria-label={ui("Clear search")}
                  className="flex flex-none"
                >
                  <X
                    className="h-[11.5px] w-[11.5px]"
                    style={{ color: "#6B7A71" }}
                    strokeWidth={2.2}
                  />
                </button>
              ) : null}
            </label>
          ) : null}

          {/* On a phone the filters are a screen of their own: four or five pills of a laptop's
              size wrap into a wall above the table a thumb has come to read, and each select is
              too small to aim at. The button below opens them full width instead, as the mockup
              does, and says how many are narrowing the list. */}
          {(panel.filters ?? []).length ? (
            <button
              type="button"
              onClick={() => setFiltersOpen(true)}
              className="flex min-h-[38px] flex-1 items-center justify-between gap-[8px] rounded-[9px] border bg-white px-[12px] text-[13px] font-semibold md:hidden"
              style={{ borderColor: "#DEE8E2", color: INK }}
            >
              <span className="flex items-center gap-[7px]">
                <SlidersHorizontal className="h-[14px] w-[14px]" strokeWidth={2} style={{ color: "#6B7A71" }} />
                {ui("Filters")}
              </span>
              {narrowed ? (
                <span className="flex h-[20px] min-w-[20px] items-center justify-center rounded-full px-[6px] text-[11px] font-black" style={{ background: "#0D2315", color: "#fff" }}>{narrowed}</span>
              ) : null}
            </button>
          ) : null}
          {panel.plain && panel.selectable ? (
            <button
              type="button"
              aria-pressed={selecting}
              onClick={() => setSelecting((on) => !on)}
              className="flex min-h-[38px] items-center rounded-[9px] border px-[14px] text-[13px] font-semibold md:hidden"
              style={selecting ? { background: "#0D2315", borderColor: "#0D2315", color: "#fff" } : { background: "#fff", borderColor: "#DEE8E2", color: INK }}
            >
              {selecting ? ui("Done") : ui("Select")}
            </button>
          ) : null}

          {/* A filter pill says what it is narrowing by, and shows plainly when it is narrowing
              anything: the control is a native select, because that is what a keyboard, a screen
              reader and a phone all already know how to drive, dressed as the mockup's chip. */}
          {(panel.filters ?? []).map((filter) => {
            const current = filterValues[filter.label] ?? filter.value;
            const on = current !== filter.options[0];
            return (
              <label
                key={filter.label}
                className={cn(
                  "relative hidden cursor-pointer items-center gap-[6px] whitespace-nowrap rounded-full border py-[6.5px] pl-[11px] pr-[26px] text-[11px] transition md:flex",
                  on
                    ? "border-[#0D2315] bg-[#0D2315] text-white hover:bg-[#1B3A28]"
                    : "border-[#DEE8E2] bg-white hover:border-[#BFDCD1] hover:bg-[#F7FAF8] focus-within:border-[#12796A]",
                )}
                style={on ? undefined : { color: INK }}
              >
                <span style={{ color: on ? "rgba(255,255,255,0.62)" : MUTED }}>{filter.label}</span>
                <select
                  value={current}
                  onChange={(event) => applyFilter(filter, event.target.value)}
                  aria-label={filter.label}
                  className="cursor-pointer appearance-none border-none bg-transparent font-semibold outline-hidden"
                  style={on ? { color: "#fff" } : undefined}
                >
                  {filter.options.map((option) => (
                    <option key={option} value={option} style={{ color: INK }}>
                      {option}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  className="pointer-events-none absolute right-[10px] top-1/2 h-[11px] w-[11px] -translate-y-1/2"
                  style={{ color: on ? "rgba(255,255,255,0.7)" : "#6B7A71" }}
                  strokeWidth={2.4}
                />
              </label>
            );
          })}

          {/* One control puts every filter back, rather than setting each one to All in turn. */}
          {narrowed ? (
            <button
              type="button"
              onClick={() => (panel.filters ?? []).forEach((filter) => applyFilter(filter, filter.options[0] ?? filter.value))}
              className="hidden items-center gap-[5px] rounded-full border border-transparent px-[8px] py-[6.5px] text-[11px] font-semibold transition hover:bg-[#F1F8F4] md:flex"
              style={{ color: "#12796A" }}
            >
              <X className="h-[11px] w-[11px]" strokeWidth={2.4} />
              {ui("Clear filters")}
            </button>
          ) : null}

          <span className="ml-auto text-[11px] max-md:hidden" style={{ color: MUTED }}>
            {filterNote}
          </span>
        </div>
      ) : null}

      {filtersOpen ? (
        <>
          <button type="button" aria-label={ui("Close")} onClick={() => setFiltersOpen(false)} className="fixed inset-0 z-[37] bg-[rgba(13,35,21,0.5)] md:hidden" />
          <div role="dialog" aria-label={ui("Filters")} className="fixed inset-x-0 bottom-0 z-[38] max-h-[85vh] overflow-y-auto overscroll-contain rounded-t-[26px] bg-white px-[16px] pb-[calc(18px+env(safe-area-inset-bottom))] pt-[10px] md:hidden" style={{ boxShadow: "0 -12px 30px -18px rgba(13,35,21,0.55)" }}>
            <span className="mx-auto mb-[12px] block h-[4px] w-[38px] rounded-full" style={{ background: "#DEE8E2" }} />
            <div className="mb-[4px] flex items-center justify-between">
              <h2 className="text-[19px] font-extrabold tracking-[-0.01em]" style={{ color: INK }}>{ui("Filters")}</h2>
              <button type="button" onClick={() => setFiltersOpen(false)} aria-label={ui("Close")} className="flex h-[38px] w-[38px] items-center justify-center rounded-full" style={{ background: "#F2F7F4", color: INK }}>
                <X className="h-[16px] w-[16px]" strokeWidth={2.2} />
              </button>
            </div>
            <p className="mb-[14px] text-[12px]" style={{ color: MUTED }}>{filterNote}</p>
            {(panel.filters ?? []).map((filter) => {
              const current = filterValues[filter.label] ?? filter.value;
              return (
                <div key={filter.label} className="mb-[16px]">
                  <p className="mb-[8px] text-[11px] font-bold uppercase tracking-[0.07em]" style={{ color: MUTED }}>{filter.label}</p>
                  {/* A short list is chips a thumb can hit; a long one stays a select, because
                      twenty chips is the same wall of options in a taller shape. */}
                  {filter.options.length > 8 ? (
                    <select
                      value={current}
                      onChange={(event) => applyFilter(filter, event.target.value)}
                      aria-label={filter.label}
                      className="h-[46px] w-full rounded-[11px] border bg-white px-[12px] text-[14px] font-semibold outline-hidden"
                      style={{ borderColor: "#DEE8E2", color: INK }}
                    >
                      {filter.options.map((option) => <option key={option} value={option}>{option}</option>)}
                    </select>
                  ) : (
                    <div className="flex flex-wrap gap-[8px]">
                      {filter.options.map((option) => {
                        const on = option === current;
                        return (
                          <button
                            key={option}
                            type="button"
                            aria-pressed={on}
                            onClick={() => applyFilter(filter, option)}
                            className="min-h-[40px] rounded-full border px-[14px] text-[13px] font-bold"
                            style={on ? { background: "#0D2315", borderColor: "#0D2315", color: "#fff" } : { background: "#fff", borderColor: "#DEE8E2", color: "#435048" }}
                          >
                            {option}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
            <button type="button" onClick={() => setFiltersOpen(false)} className="mt-[4px] h-[50px] w-full rounded-[14px] text-[15px] font-extrabold text-white" style={{ background: "#0D2315" }}>
              {ui("Show results")}
            </button>
          </div>
        </>
      ) : null}

      {engine.failure ? (
        <div role="alert" className="mx-[-18px] flex flex-wrap items-center gap-[10px] border-b px-[18px] py-[9px] text-[12px]" style={{ background: "#FDF3F3", borderColor: "#F3E0E0", color: "#B23B3B" }}>
          <span>{engine.failure}</span>
          <button type="button" onClick={engine.retry} className="font-semibold underline underline-offset-2">Try again</button>
        </div>
      ) : null}

      {panel.selectable && selectedCount > 0 ? (
        <div className="mx-[-18px] px-[11px] pt-[11px]">
          <div className="flex flex-wrap items-center justify-between gap-[11px] rounded-[12px] bg-[#0D2315] px-[14px] py-[10px]">
            <div className="flex items-center gap-[10px]">
              <button
                type="button"
                onClick={engine.clearSelection}
                aria-label={ui("Clear selection")}
                className="flex h-[15.5px] w-[15.5px] flex-none items-center justify-center rounded-[5px] bg-white"
              >
                <Minus
                  className="h-[10px] w-[10px]"
                  style={{ color: INK }}
                  strokeWidth={3.4}
                />
              </button>
              <span className="text-[12px] font-semibold text-white">
                {selectedCount} {selectedCount === 1 ? noun : nounPlural}{" "}
                selected
              </span>
              <button
                type="button"
                onClick={engine.clearSelection}
                className="text-[11px] text-white/60 hover:text-white"
              >
                Clear
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-[7px]">
              {(panel.bulkActs ?? []).map((act) => {
                const className = cn(
                  // A bulk action is a thumb's target on a phone and a dense chip on a laptop.
                  "inline-flex min-h-[40px] items-center whitespace-nowrap rounded-[8px] px-[13px] py-[6px] text-[12px] font-semibold transition md:min-h-0 md:px-[11px] md:text-[11px]",
                  act.primary
                    ? "bg-white text-[#0D2315] hover:bg-[#EAF3EE]"
                    : "border border-white/20 bg-white/10 text-white hover:bg-white/20",
                );
                if (act.export) {
                  return (
                    <button key={act.label} type="button" onClick={() => exportRows(true)} className={className}>
                      {act.label}
                    </button>
                  );
                }
                const spec = forSelection(act);
                // A bulk action that goes to another page carries the ticked rows with it, as the page's own query.
                const ids = engine.selectedRows.map((row) => row.id).filter((id): id is string => Boolean(id));
                const href = act.href && act.selection ? `${act.href}${act.href.includes("?") ? "&" : "?"}${act.selection.key}=${ids.map(encodeURIComponent).join(",")}` : act.href;
                return (
                  <TriggerControl
                    key={act.label}
                    trigger={{ href, drawer: spec ?? undefined }}
                    label={act.label}
                    openDrawer={openDrawer}
                    className={className}
                  />
                );
              })}
            </div>
          </div>
        </div>
      ) : null}

      {filtered.length === 0 ? (
        <div className="px-[18px] py-[32px] text-center">
          <p
            className="mb-1 text-[12px] font-semibold"
            style={{ color: "#435048" }}
          >
            {everyRow === 0
              ? ui(panel.emptyTitle ?? "Nothing here yet")
              : `No ${nounPlural} match that`}
          </p>
          <p
            className="mx-auto max-w-[420px] text-[11px] leading-[1.55]"
            style={{ color: MUTED }}
          >
            {everyRow === 0
              ? ui(panel.emptyBody ?? panel.empty ?? "Records will appear here as they are created.")
              : ui("Clear the search or widen a filter to see more.")}
          </p>
        </div>
      ) : (
        <>
        {opening ? <OpeningBar /> : null}
        <PhoneRows
          rows={visible}
          head={panel.head}
          noun={noun}
          openDrawer={openDrawer}
          select={panel.selectable && (!panel.plain || selecting) ? { isSelected, toggleRow } : undefined}
          onOpen={(row) => {
            const own = row.cells.find((cell): cell is Extract<TableCellKind, { kind: "action" }> => cell.kind === "action" && Boolean(cell.href || cell.drawer));
            const href = row.href ?? (row.drawer ? undefined : own?.href);
            const spec = row.href ? undefined : (row.drawer ?? own?.drawer ?? (panel.noRowOpen ? undefined : rowDetailDrawer(panel, row) ?? undefined));
            if (href) openPage(href);
            else if (spec) openDrawer(spec);
          }}
        />
        {/* Wide tables scroll sideways; a keyboard has to be able to reach the scrolling region to move it (axe: scrollable-region-focusable). */}
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
        <div className="mx-[-18px] hidden min-w-0 overflow-x-auto md:block" tabIndex={0} role="region" aria-label={panel.title ? `${panel.title} — scrolls sideways` : "Table — scrolls sideways"}>
          <table
            ref={tableRef}
            className={cn("w-full border-collapse", dense && "min-w-0")}
            /*
             * The floor stops a table being squashed into unreadability, but it is an estimate made
             * on the server from the text, and an estimate that lands a few pixels over its panel
             * buys a sideways scrollbar for nothing. Within 24px of fitting, the table simply fits;
             * a table genuinely wider than its panel still scrolls, as it has to.
             */
            style={dense ? { tableLayout: "fixed" } : { tableLayout: "fixed", minWidth: `min(${plan.minWidth}px, max(100%, ${Math.max(0, plan.minWidth - 24)}px))` }}
          >
            <colgroup>
              {/* `widths` already carries the tick column when the table has one. */}
              {widths.map((width, index) => <col key={index} style={{ width }} />)}
            </colgroup>
            <thead>
              <tr style={{ background: "#F7FAF8", borderBottom: "1px solid #E6EEE9" }}>
                {panel.selectable ? (
                  <th
                    scope="col"
                    className="w-[42px] py-[13px] pl-[18px] pr-[4px] text-left"
                  >
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleAllVisible}
                      aria-label={`Select every ${noun} on this page`}
                      className="h-[14.5px] w-[14.5px] accent-[#0d2315]"
                    />
                  </th>
                ) : null}
                {panel.head.map((heading, index) => (
                  <th
                    key={`${heading}-${index}`}
                    scope="col"
                    className={cn(
                      "align-middle font-semibold leading-[1.3]",
                      cn("uppercase tracking-[0.08em] text-[#67766D]", panel.plain || dense ? "py-[10px] text-[11px]" : "py-[12px] text-[11px]"),
                      aligns[index] === "right" ? "text-right" : aligns[index] === "center" ? "text-center" : "text-left",
                      edge(index),
                    )}
                  >
                    {ui(heading)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((tableRow, index) => {
                const absolute = safePage * perPage + index;
                const rowSelected = isSelected(tableRow);
                // A row opens exactly what its own first action opens; with none authored it
                // opens the row read back. A table whose cells are the controls says so.
                const ownAction = tableRow.cells.find((cell): cell is Extract<TableCellKind, { kind: "action" }> => cell.kind === "action" && Boolean(cell.href || cell.drawer));
                const rowHref = tableRow.href ?? (tableRow.drawer ? undefined : ownAction?.href);
                const rowDrawer = tableRow.href ? undefined : (tableRow.drawer ?? ownAction?.drawer ?? (panel.noRowOpen ? undefined : rowDetailDrawer(panel, tableRow) ?? undefined));
                const opens = Boolean(rowHref || rowDrawer);

                return (
                  <tr
                    key={absolute}
                    className={cn(
                      "transition-colors duration-150 hover:bg-[#F7FAF8]",
                      (rowSelected || tableRow.current) && "bg-[#F1F8F4]",
                      opens && "cursor-pointer",
                    )}
                    aria-current={tableRow.current ? "true" : undefined}
                    style={{ borderBottom: "1px solid #EDF3EF" }}
                    onClick={
                      opens
                        ? (event) => {
                            // A control inside the row keeps its own behaviour.
                            if ((event.target as HTMLElement).closest("a,button,input,select,textarea,label")) return;
                            if (rowHref) openPage(rowHref);
                            else if (rowDrawer) openDrawer(rowDrawer);
                          }
                        : undefined
                    }
                  >
                    {panel.selectable ? (
                      <td className={cn("pl-[18px] pr-[4px] align-middle", dense ? "py-[10px]" : "py-[16px]")}>
                        <input
                          type="checkbox"
                          checked={rowSelected}
                          onChange={() => toggleRow(tableRow)}
                          aria-label={`Select this ${noun}`}
                          className="h-[14.5px] w-[14.5px] accent-[#0d2315]"
                        />
                      </td>
                    ) : null}
                    {tableRow.cells.map((cell, cellIndex) => (
                      <td
                        key={cellIndex}
                        className={cn(
                          dense || panel.plain ? "py-[10px] align-middle" : "py-[16px] align-middle",
                          edge(cellIndex),
                          aligns[cellIndex] === "right" && "text-right",
                          aligns[cellIndex] === "center" && "text-center",
                        )}
                      >
                        {/*
                          * The whole row is clickable, and the cell that names the row is the control
                          * that makes it reachable without a mouse: a real link where the row goes to a
                          * page, a button where it opens a drawer. A row that opened only on click left
                          * a keyboard with no way in and took away "open in a new tab" — which is what
                          * the trailing "Open" button used to provide before it was dropped as a repeat.
                          */}
                        {cellIndex === 0 && rowHref ? (
                          <Link href={rowHref as Route} className="block w-full min-w-0 overflow-hidden text-inherit no-underline" tabIndex={0}>
                            <Cell cell={cell} openDrawer={openDrawer} dense={dense || panel.plain} plain={panel.plain} />
                          </Link>
                        ) : cellIndex === 0 && rowDrawer ? (
                          <button type="button" onClick={() => openDrawer(rowDrawer)} className="block w-full min-w-0 overflow-hidden text-left text-inherit">
                            <Cell cell={cell} openDrawer={openDrawer} dense={dense || panel.plain} plain={panel.plain} />
                          </button>
                        ) : (
                          <Cell cell={cell} openDrawer={openDrawer} dense={dense || panel.plain} plain={panel.plain} />
                        )}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
            {panel.summaryRows?.length ? (
              <tfoot>
                {panel.summaryRows.map((summary, rowIndex) => (
                  <tr key={rowIndex} style={{ background: "#F7FAF8", borderTop: "1px solid #E6EEE9" }}>
                    {panel.selectable ? <td /> : null}
                    {summary.map((cell, cellIndex) => (
                      <td
                        key={cellIndex}
                        className={cn("py-[11px] align-middle", edge(cellIndex), aligns[cellIndex] === "right" && "text-right")}
                      >
                        <Cell cell={cell} openDrawer={openDrawer} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tfoot>
            ) : null}
          </table>
        </div>
        </>
      )}

      {pageCount > 1 ? (
        // The count and the page buttons sat on one line, the buttons sized to themselves and never
        // wrapping, so with enough pages the Next arrow ended past the right edge of a phone
        // (MO-018). On a phone the buttons take their own line, and each is a thumb-sized target.
        <div
          className="mx-[-18px] flex items-center justify-between gap-3 border-t px-[18px] py-[10px] max-md:flex-col max-md:items-stretch max-md:gap-[8px]"
          style={{ background: "#FCFDFC", borderColor: "#EDF3EF" }}
        >
          <p className="min-w-0 text-[11px] max-md:text-[12px]" style={{ color: MUTED }}>
            {`Showing ${safePage * perPage + 1}–${Math.min(shownTotal, safePage * perPage + perPage)} of ${shownTotal.toLocaleString("en-NG")} ${shownTotal === 1 ? noun : nounPlural}`}
          </p>
          <div className="flex min-w-0 flex-none flex-wrap items-center gap-[5px] max-md:justify-center">
            <button
              type="button"
              onClick={() => turnTo(Math.max(0, safePage - 1))}
              disabled={safePage === 0}
              aria-label={ui("Previous page")}
              className={pagerClass(false)}
            >
              <ChevronLeft
                className="h-[11.5px] w-[11.5px]"
                strokeWidth={2.4}
              />
            </button>
            {pageNumbers(pageCount, safePage).map((number, position) =>
              number === null ? (
                <span key={`gap-${position}`} className="px-[3px] text-[11px]" style={{ color: MUTED }}>…</span>
              ) : (
                <button
                  key={number}
                  type="button"
                  onClick={() => turnTo(number)}
                  aria-current={number === safePage ? "page" : undefined}
                  className={pagerClass(number === safePage)}
                >
                  {number + 1}
                </button>
              ),
            )}
            <button
              type="button"
              onClick={() => turnTo(Math.min(pageCount - 1, safePage + 1))}
              disabled={safePage >= pageCount - 1}
              aria-label={ui("Next page")}
              className={pagerClass(false)}
            >
              <ChevronRight
                className="h-[11.5px] w-[11.5px]"
                strokeWidth={2.4}
              />
            </button>
          </div>
        </div>
      ) : null}

      {/* Nothing sits under a table. A line qualifying the rows was read after they had already been
          read, so it changed nothing; what it had to say belongs in the heading, in the panel's own
          sub-line, or on the chip at the foot of the page that opens the rule in full. */}
    </section>
  );
}

const TRACKER_STATE_TONE: Record<string, PanelTone> = {
  Complete: "positive",
  Marked: "positive",
  "In progress": "progress",
  Draft: "attention",
  Unassigned: "negative",
  "Not started": "negative",
  Resolved: "positive",
  Declined: "neutral",
  Overdue: "negative",
  New: "attention",
  Assigned: "progress",
};

/** A row is finished when nothing more is owed on it. */
const TRACKER_DONE = new Set(["Complete", "Resolved", "Declined", "Signed", "Marked", "School closed"]);

/**
 * A tracker: one row per thing that has to be true before the school can go on,
 * each naming the person who owns it and, where there is somewhere to do the work,
 * the link that takes you there. Rows can be read by issue or gathered by owner.
 */
/**
 * A link that names one item (a bell notice about a family's submission) arrives with `?open=`: that item's own sheet opens as the page
 * does. Draws nothing; it is read once, as the list opens.
 */
function OpenFromLink({ rows, openDrawer }: { rows: Array<{ drawer?: unknown }>; openDrawer: OpenDrawer }) {
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get("open")?.trim();
    if (!wanted) return;
    const hit = rows.find((row) => row.drawer && JSON.stringify(row.drawer).includes(wanted));
    if (hit?.drawer) openDrawer(hit.drawer as DrawerSpec);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

function TrackerPanel({
  panel,
  openDrawer,
}: {
  panel: Extract<Panel, { type: "tracker" }>;
  openDrawer: OpenDrawer;
}) {
  const groups = panel.groups ?? [];
  const [group, setGroup] = useState(groups[0] ?? "");
  const clear = panel.rows.filter((row) => TRACKER_DONE.has(row.state)).length;
  const outstanding = panel.rows.length - clear;
  if (panel.rows.length === 0 && panel.clear) {
    return (
      <section className={PANEL_SHELL} style={{ borderColor: CARD_BORDER }}>
        <PanelHeader title={panel.title} sub={panel.sub} meta={panel.meta} openDrawer={openDrawer} />
        <div className="rounded-[12px] border border-(--color-success) bg-(--color-success-dim) px-4 py-3.5">
          <p className="text-[13px] font-bold text-(--color-text-primary)">{panel.clear.title}</p>
          <p className="mt-1 text-[12px] leading-normal text-(--color-text-secondary)">{panel.clear.body}</p>
        </div>
      </section>
    );
  }

  const byOwner = group === "By owner";
  const own = panel.groupRows?.[group];
  const source = own ?? panel.rows;
  const ordered = byOwner ? [...source].sort((a, b) => a.owner.localeCompare(b.owner)) : source;

  return (
    <section className={PANEL_SHELL} style={{ borderColor: CARD_BORDER }}>
      <OpenFromLink rows={panel.rows} openDrawer={openDrawer} />
      <PanelHeader
        title={panel.title}
        sub={panel.sub}
        meta={panel.meta}
        tag={panel.noun ? `${clear} of ${panel.rows.length} ${panel.noun}` : undefined}
        tagTone={outstanding ? "attention" : "positive"}
        openDrawer={openDrawer}
      />
      {groups.length > 1 ? (
        <div className="mb-[10px] flex flex-wrap items-center gap-[6px]">
          {groups.map((name) => (
            <button
              key={name}
              type="button"
              onClick={() => setGroup(name)}
              className="rounded-full border px-[11px] py-[5px] text-[11px] font-semibold"
              style={
                name === group
                  ? { background: INK, color: "#fff", borderColor: INK }
                  : { background: "#fff", color: "#5F6E65", borderColor: "#DEE8E2" }
              }
            >
              {name}
            </button>
          ))}
        </div>
      ) : null}
      {own && own.length === 0 ? (
        <p className="rounded-[12px] border border-dashed px-4 py-5 text-center text-[12px] text-[#5E6D64]" style={{ borderColor: "#DEE8E2" }}>
          Nothing is outstanding when read this way.
        </p>
      ) : null}
      <ul className="grid gap-2">
        {ordered.map((trackerRow, index) => {
          const tone = TRACKER_STATE_TONE[trackerRow.state] ?? "attention";
          const showOwnerHeading = byOwner && (index === 0 || ordered[index - 1].owner !== trackerRow.owner);
          return (
            <li key={`${trackerRow.unit}-${index}`} className="list-none">
              {showOwnerHeading ? (
                <p className="mb-[5px] mt-[4px] text-[11px] font-semibold uppercase tracking-[0.06em] text-[#5E6D64]">
                  {trackerRow.owner} · {trackerRow.role}
                </p>
              ) : null}
              <div
                className={cn(
                  "flex flex-wrap items-center justify-between gap-3 rounded-[12px] border px-3.5 py-2.5",
                  trackerRow.overdue
                    ? "border-danger bg-(--color-danger-dim)"
                    : "border-(--color-border-default)",
                )}
              >
                <div className="min-w-0 flex-[1_1_260px]">
                  <p className="text-[13px] font-semibold text-(--color-text-primary)">{trackerRow.unit}</p>
                  {trackerRow.sub ? (
                    <p className="text-[12px] text-(--color-text-muted)">{trackerRow.sub}</p>
                  ) : null}
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                  {byOwner ? null : (
                    <span className="text-[12px] text-(--color-text-secondary)">
                      {trackerRow.owner}
                      <span className="text-(--color-text-muted)"> · {trackerRow.role}</span>
                    </span>
                  )}
                  <span
                    className="rounded-full border px-2.5 py-1 text-[11px] font-semibold"
                    style={tonePillStyle(tone)}
                  >
                    {trackerRow.state}
                  </span>
                  <span
                    className={cn(
                      "min-w-[52px] text-right text-[12px] tabular-nums",
                      trackerRow.overdue
                        ? "font-semibold text-danger"
                        : "text-(--color-text-muted)",
                    )}
                  >
                    {trackerRow.age}
                  </span>
                  {trackerRow.href ? (
                    <Link
                      href={trackerRow.href as Route}
                      className="text-[11px] font-semibold hover:underline max-md:inline-flex max-md:min-h-[44px] max-md:items-center"
                      style={{ color: "#12796A" }}
                    >
                      {trackerRow.state === "Complete" ? "Review" : "Open"}
                    </Link>
                  ) : null}
                  {trackerRow.drawer ? (
                    <button
                      type="button"
                      onClick={() => openDrawer(trackerRow.drawer as DrawerSpec)}
                      className="text-[11px] font-semibold hover:underline max-md:inline-flex max-md:min-h-[44px] max-md:items-center"
                      style={{ color: "#12796A" }}
                    >
                      {trackerRow.act ?? (TRACKER_DONE.has(trackerRow.state) ? "Review" : "Open")}
                    </button>
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** A thin moving bar while a row's page is on its way, so a slow open never looks like a missed tap. */
function OpeningBar() {
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[60] h-[3px] overflow-hidden bg-[#D8E7DF]" role="status" aria-label="Opening">
      <div className="h-full w-1/3 animate-[opening_1.1s_ease-in-out_infinite] rounded-full bg-[#12796A]" />
      <style>{"@keyframes opening{0%{transform:translateX(-100%)}100%{transform:translateX(300%)}}"}</style>
    </div>
  );
}

function pagerClass(active: boolean) {
  return cn(
    // 26px is the mockup's own size on a laptop; a thumb needs 44 (MO-024).
    "inline-flex h-[26px] min-w-[26px] items-center justify-center rounded-[7px] border px-[7px] text-[11px] font-semibold tabular-nums transition disabled:opacity-40 max-md:h-[44px] max-md:min-w-[44px] max-md:rounded-[10px] max-md:text-[13px]",
    active
      ? "border-[#0D2315] bg-[#0D2315] text-white"
      : "border-[#DEE8E2] bg-white text-[#435048] enabled:hover:border-[#BFDCD1] enabled:hover:bg-[#F7FAF8]",
  );
}

/**
 * Which icon each card on this screen was given.
 *
 * The rules that pick an icon look at one card at a time, so two cards that both count days, or
 * both count people, drew the same glyph — and a row of figures read as one figure repeated. The
 * page assigns them together instead, keyed by the card's label, and each tile looks its own up
 * here. A card rendered outside a page (a story, a test) finds nothing and falls back to the rules.
 */
const CardIcons = createContext<Record<string, string>>({});

/**
 * The icon tile at the head of a figure card: 28px, a soft tint and a hairline in the card's tone (a calm green when it has none),
 * and a drawn icon — the card's own, or the one its label or its figure calls for.
 */
function CardTile({ card, name }: { card: KpiCard; name?: string }) {
  const swatch = card.tone && card.tone !== "neutral" ? toneOf(card.tone) : null;
  const [outline, fill] = iconPaths(name ?? card.icon ?? "bars");
  const stroke = swatch ? swatch.fg : "#12796A";
  return (
    <span
      aria-hidden
      className="flex h-[28px] w-[28px] flex-none items-center justify-center rounded-[8px] border"
      style={{ background: swatch ? swatch.bg : "#EEF7F3", borderColor: swatch ? swatch.bd : "#D3E8DE" }}
    >
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke={stroke} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round">
        {fill ? <path d={fill} fill={stroke} fillOpacity={0.16} stroke="none" /> : null}
        <path d={outline} />
      </svg>
    </span>
  );
}

/**
 * A panel, drawn for whoever is looking. On a teacher's phone the stat cards, tables, lists and notes are the teacher mobile mockup's own
 * blocks; everywhere else, and for every other kind of panel, it is the panel the desktop reads.
 */
export function PanelView({ panel, openDrawer }: { panel: Panel; openDrawer: OpenDrawer }) {
  const teacherPhone = usePhoneKind() !== null;
  const only = "show" in panel ? panel.show : undefined;
  const phone =
    teacherPhone && (panel.type === "kpi" || panel.type === "list" || panel.type === "note" || panel.type === "facts" || (panel.type === "steps" && !panel.prevHref && !panel.nextHref) || (panel.type === "table" && !panel.window && !panel.selectable && !panel.bulkActs));
  // A page that failed because the service was asleep reads itself again once it wakes.
  const retry = panel.type === "note" && panel.awaitService ? <RetryWhenAwake /> : null;
  if (!phone) return retry ? <><PanelViewDesktop panel={panel} openDrawer={openDrawer} />{retry}</> : <PanelViewDesktop panel={panel} openDrawer={openDrawer} />;
  return (
    <>
      {only === "desktop" ? null : <div className="md:hidden">
        {panel.type === "kpi" ? <PhoneStats panel={panel} openDrawer={openDrawer} /> : null}
        {panel.type === "table" ? <PhoneTable panel={panel} openDrawer={openDrawer} /> : null}
        {panel.type === "list" ? <PhoneList panel={panel} openDrawer={openDrawer} /> : null}
        {panel.type === "note" ? <PhoneNote panel={panel} openDrawer={openDrawer} /> : null}
        {panel.type === "facts" ? <PhoneFacts panel={panel} openDrawer={openDrawer} /> : null}
        {panel.type === "steps" ? <PhoneSteps panel={panel} /> : null}
      </div>}
      {only === "phone" ? null : <div className="max-md:hidden">
        <PanelViewDesktop panel={panel} openDrawer={openDrawer} />
      </div>}
      {retry}
    </>
  );
}

/** A tile's second line, which the phone's copy rule may shorten or take away entirely. */
function TileSub({ sub }: { sub?: string }) {
  const { node, hidePhone } = useTightLine("tile", sub);
  if (!node) return null;
  return (
    <span
      className={cn("mt-[2.5px] block text-pretty text-[11px] leading-[1.45]", hidePhone && "max-md:hidden")}
      style={{ color: MUTED }}
    >
      {node}
    </span>
  );
}

function PanelViewDesktop({
  panel,
  openDrawer,
}: {
  panel: Panel;
  openDrawer: OpenDrawer;
}) {
  // A figure that belongs to this device rather than to the school — what is still waiting here.
  const held = useHeldCounts(panel.type === "kpi" && panel.cards.some((card) => card.device));
  // One glyph per card across the whole screen, decided by the page rather than card by card.
  const icons = useContext(CardIcons);
  // Whether a phone is reading this, for the slots whose copy shortens there.
  if (panel.type === "kpi") {
    // ONE card, everywhere in the product: same box, same 1px border, same label
    // scale, same numeral scale, same link affordance, same height. The state a
    // figure is in shows in the numeral colour — never in the box itself, so a
    // row of cards can never read as a row of different components. The mockup
    // is explicit that there is no dark variant here.
    const per = panel.per ?? Math.min(5, panel.cards.length) ?? 4;
    const minCol =
      per >= 6
        ? 142
        : per === 5
          ? 154
          : per === 4
            ? 176
            : per === 3
              ? 208
              : 240;

    // The row normally sits inside its own panel, headed by what it counts —
    // the School Admin mockup never lets a run of figures float loose. A page
    // that asks to be bare gets the cards alone, which is how the student's own
    // pages draw them.
    const bare = panel.bare === true;
    return (
      <section
        className={bare ? "min-w-0" : cn(PANEL_SHELL, "pb-[15px]")}
        style={bare ? undefined : { borderColor: CARD_BORDER }}
      >
        {bare ? null : (
          <PanelHeader
            title={panel.title ?? "Summary"}
            sub={panel.sub}
            openDrawer={openDrawer}
            flush
          />
        )}
        {/*
          Two across on a phone, as the mobile mockups lay them out.

          `auto-fit` with a 200-odd pixel minimum collapses to a single column
          at 375px, which turns four figures into a tall stack a thumb has to
          scroll past. The mockup pairs them instead: four figures fit on one
          screen, which is the whole point of putting them at the top.
        */}
        <div
          className="grid grid-cols-2 items-stretch gap-[10px] md:[grid-template-columns:var(--kpi-cols)]"
          style={{ "--kpi-cols": `repeat(auto-fit, minmax(${minCol}px, 1fr))` } as React.CSSProperties}
        >
          {onDevice(panel.cards, held).map((card) => {
            const swatch = card.tone ? toneOf(card.tone) : null;
            // A card that offers a link always goes somewhere: with no page or form of its own it
            // opens a plain reading of the figure, so the link is never a dead end.
            const drawerSpec: DrawerSpec | undefined =
              card.drawer ??
              (card.link && !card.href
                ? { mode: "view", kicker: panel.title ?? "Summary", title: card.label, facts: [[card.label, `${card.value}${card.unit ? ` ${card.unit}` : ""}`] as PanelFact], readOnly: true, readOnlyNote: "A figure, read as it stands." }
                : undefined);
            const linked = Boolean(card.href || drawerSpec || card.link);

            const body = (
              <>
                <div className="mb-[9px] flex items-center justify-between gap-[9px]">
                  <span
                    className="flex min-w-0 items-center gap-[6px] text-[11px] font-semibold uppercase leading-[1.35] tracking-wider"
                    style={{ color: MUTED }}
                  >
                    {card.label}
                  </span>
                  <CardTile card={card} name={icons[card.label]} />
                </div>

                <div className="flex flex-wrap items-baseline gap-[6px]">
                  <span
                    className="text-[20.5px] font-extrabold leading-none tracking-[-0.03em] tabular-nums"
                    style={{ color: swatch ? swatch.fg : INK }}
                  >
                    {card.value}
                  </span>
                  {card.unit ? (
                    <span className="text-[11px]" style={{ color: MUTED }}>
                      {card.unit}
                    </span>
                  ) : null}
                </div>

                {/* A stat is the label, the figure and the way through to it. Nothing else. */}

                {card.link ? (
                  <span
                    className="mt-auto flex items-center gap-[5px] pt-[9px] text-[11px] font-semibold"
                    style={{ color: "#12796A" }}
                  >
                    {card.link}
                    <ArrowRight
                      className="h-[11px] w-[11px]"
                      strokeWidth={2.4}
                    />
                  </span>
                ) : null}
              </>
            );

            const className = cn(
              "group/kpi flex flex-col rounded-[14px] border bg-(--color-bg-surface) px-[14px] pb-[14px] pt-[13px] transition-[transform,border-color] duration-150",
              linked && "cursor-pointer hover:-translate-y-px",
            );
            const style = {
              borderColor: CARD_BORDER,
              minHeight: linked ? 106 : 86,
            } as React.CSSProperties;

            if (card.href) {
              return (
                <Link
                  key={card.label}
                  href={card.href as Route}
                  className={cn(className, "hover:border-[#BFDCD1]")}
                  style={style}
                >
                  {body}
                </Link>
              );
            }

            if (drawerSpec) {
              const spec = drawerSpec;
              return (
                <button
                  key={card.label}
                  type="button"
                  onClick={() => openDrawer(spec)}
                  className={cn(className, "text-left hover:border-[#BFDCD1]")}
                  style={style}
                >
                  {body}
                </button>
              );
            }

            return (
              <article key={card.label} className={className} style={style}>
                {body}
              </article>
            );
          })}
        </div>
      </section>
    );
  }

  if (panel.type === "table") {
    return <TablePanel panel={panel} openDrawer={openDrawer} />;
  }

  if (panel.type === "list") {
    // The mockup's list is a tight run of rows separated by a hairline, not a
    // stack of cards: a 7px tone dot, the label and its sub, then the pill and
    // an explicit View chip — all on one line.
    return (
      <section className={PANEL_SHELL} style={{ borderColor: CARD_BORDER }}>
        <OpenFromLink rows={panel.items} openDrawer={openDrawer} />
        <PanelHeader
          title={panel.title}
          sub={panel.sub}
          meta={panel.meta}
          tag={panel.tag}
          tagTone={panel.tagTone}
          acts={panel.acts}
          openDrawer={openDrawer}
        />
        {panel.items.length === 0 && panel.empty ? <p className="py-[14px] text-[12px]" style={{ color: MUTED }}>{panel.empty}</p> : null}
        <ul>
          {panel.items.map((item, index) => {
            const swatch = toneOf(item.tone);
            const trigger = {
              href: item.href,
              run: item.run,
              drawer:
                item.drawer ??
                (item.facts?.length
                  ? {
                      title: item.label,
                      sub: item.sub,
                      facts: item.facts,
                      readOnly: panel.readOnly,
                    }
                  : undefined),
            };
            const actionable = Boolean(trigger.href || trigger.drawer || trigger.run);
            // Every row can be read: with nothing authored for it, the row opens what it says.
            const rowRead: DrawerSpec | undefined = trigger.href || trigger.run
              ? undefined
              : (trigger.drawer ??
                { mode: "view", kicker: panel.title, title: item.label, sub: item.sub, facts: [["Item", item.label, item.sub ?? ""], ["State", item.pill ?? "—", ""]].map((fact) => (fact[2] ? fact : [fact[0], fact[1]])) as PanelFact[], readOnly: true, readOnlyNote: "This is a record of what happened. It is read-only." });

            return (
              // A click anywhere on a readable row opens it for the mouse; the row's title is a button that does the same for the keyboard.
              // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
              <li
                key={`${item.label}-${index}`}
                className={cn("flex items-start gap-[10px] border-b py-[10px]", rowRead && "cursor-pointer")}
                style={{ borderColor: "#F2F7F4" }}
                onClick={rowRead ? (event) => { if ((event.target as HTMLElement).closest("a,button")) return; openDrawer(rowRead); } : undefined}
              >
                {item.lead ? (
                  <span
                    className="flex h-[38px] w-[38px] flex-none flex-col items-center justify-center rounded-[10px] border leading-none"
                    style={{ background: toneOf(item.lead.tone ?? item.tone).bg, borderColor: toneOf(item.lead.tone ?? item.tone).bd, color: toneOf(item.lead.tone ?? item.tone).fg }}
                    aria-hidden
                  >
                    {item.lead.top ? <span className="text-[11px] font-bold uppercase tracking-[0.06em]">{item.lead.top}</span> : null}
                    <span className="mt-[2px] text-[14px] font-extrabold tabular-nums">{item.lead.value}</span>
                  </span>
                ) : (
                  <span
                    className="mt-[4.5px] h-[7px] w-[7px] flex-none rounded-full"
                    style={{ background: swatch.dot }}
                  />
                )}

                <span className="min-w-0 flex-1">
                  {rowRead ? (
                    <button
                      type="button"
                      onClick={() => openDrawer(rowRead)}
                      className="block w-full text-pretty text-left text-[12px] font-semibold leading-[1.4] hover:underline"
                      style={{ color: INK }}
                    >
                      {item.label}
                    </button>
                  ) : (
                    <span
                      className="block text-pretty text-[12px] font-semibold leading-[1.4]"
                      style={{ color: INK }}
                    >
                      {item.label}
                    </span>
                  )}
                  {item.sub ? (
                    <span
                      className="mt-[2.5px] block text-pretty text-[11px] leading-normal"
                      style={{ color: MUTED }}
                    >
                      {item.sub}
                    </span>
                  ) : null}
                </span>

                {item.pill ? (
                  <span
                    className="flex flex-none items-center gap-[5px] rounded-full border px-[9px] py-[3px] text-[11px] font-semibold"
                    style={tonePillStyle(item.tone ?? "neutral")}
                  >
                    <span
                      className="h-[5px] w-[5px] rounded-full"
                      style={{ background: swatch.dot }}
                    />
                    {item.pill}
                  </span>
                ) : null}

                {actionable ? (
                  <TriggerControl
                    trigger={trigger}
                    label={item.viewLabel ?? "View"}
                    openDrawer={openDrawer}
                    className="flex flex-none items-center gap-[4px] whitespace-nowrap rounded-full border px-[9px] py-[3.5px] text-[11px] font-semibold transition hover:border-[#BFDCD1]"
                    style={{
                      color: "#12796A",
                      background: "#F2F7F4",
                      borderColor: "#E1EBE5",
                    }}
                  >
                    {item.viewLabel ?? "View"}
                    <ArrowRight
                      className="h-[9.5px] w-[9.5px]"
                      strokeWidth={2.4}
                    />
                  </TriggerControl>
                ) : null}
              </li>
            );
          })}
        </ul>
        {panel.foot ? <PanelFoot>{panel.foot}</PanelFoot> : null}
      </section>
    );
  }

  if (panel.type === "facts") {
    return (
      <section className={PANEL_SHELL} style={{ borderColor: CARD_BORDER }}>
        <PanelHeader
          title={panel.title}
          sub={panel.sub}
          meta={panel.meta}
          tag={panel.tag}
          tagTone={panel.tagTone}
          acts={panel.acts}
          openDrawer={openDrawer}
        />
        <FactList facts={panel.facts} per={panel.per} />
        {panel.foot ? <PanelFoot>{panel.foot}</PanelFoot> : null}
      </section>
    );
  }

  if (panel.type === "calendar") {
    const columns = panel.per ?? 5;
    return (
      // The shell has no top padding of its own — the panel's header supplies it. This panel hides
      // its header on a phone, so without this the row of weekday names sits against the card's
      // top edge (MO-032).
      <section className={cn(PANEL_SHELL, "max-md:pt-[14px]")} style={{ borderColor: CARD_BORDER }}>
        <div className="max-md:hidden"><PanelHeader title={panel.title} sub={panel.sub} openDrawer={openDrawer} /></div>
        {panel.acts?.length ? (
          <div className="mb-[10px] flex flex-wrap gap-[5px] max-md:hidden">
            {panel.acts.map((act) => (
              <Link
                key={act.label + act.href}
                href={act.href as Route}
                className="rounded-[8px] border px-[10px] py-[5px] text-[11px] font-semibold"
                style={act.on ? { background: INK, color: "#fff", borderColor: INK } : { background: "#fff", color: "#435048", borderColor: CARD_BORDER }}
              >
                {act.label}
              </Link>
            ))}
          </div>
        ) : null}
        {panel.dow?.length ? (
          <div className="mb-[5px] grid gap-[6px]" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0,1fr))` }}>
            {panel.dow.map((day) => (
              <span key={day} className="text-[11px] font-bold uppercase tracking-[0.07em]" style={{ color: MUTED }}>{day}</span>
            ))}
          </div>
        ) : null}
        <div className="grid gap-[6px]" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0,1fr))` }}>
          {panel.cells.map((cell, index) => {
            if (cell.blank) return <span key={`blank-${index}`} className="min-h-[62px]" />;
            const swatch = cell.tone ? toneOf(cell.tone) : null;
            const style = {
              background: swatch ? swatch.bg : "#FBFDFC",
              border: swatch ? `1px solid ${swatch.bd}` : "1px dashed #E4EDE8",
              boxShadow: cell.today ? "inset 0 0 0 1.5px #0D2315" : undefined,
            } as React.CSSProperties;
            const body = (
              <>
                <span className="text-[12px] font-bold" style={{ color: swatch ? INK : "#AAB8B0" }}>{cell.label}</span>
                {cell.note ? (
                  <span data-cal-note="" className="truncate text-[11px] font-bold" style={{ color: swatch ? swatch.fg : "#AAB8B0" }}>{cell.note}</span>
                ) : null}
                {swatch ? <span aria-hidden className="hidden h-[5px] w-[5px] rounded-full max-md:block" style={{ background: swatch.dot }} /> : null}
              </>
            );
            const className = "flex min-h-[62px] min-w-0 flex-col justify-between rounded-[10px] p-[7px] text-left";
            const flags = { "data-cal-cell": "", ...(cell.weekend ? { "data-cal-weekend": "" } : {}), ...(cell.today ? { "data-cal-today": "" } : {}) };
            const trigger = cell as Partial<Trigger>;
            if (trigger.href) return <Link key={`${cell.label}-${index}`} href={trigger.href as Route} className={className} style={style} {...flags}>{body}</Link>;
            if (trigger.drawer) {
              const spec = trigger.drawer;
              return <button key={`${cell.label}-${index}`} type="button" onClick={() => openDrawer(spec)} className={className} style={style} {...flags}>{body}</button>;
            }
            return <span key={`${cell.label}-${index}`} className={className} style={style} {...flags}>{body}</span>;
          })}
        </div>
        {panel.legend?.length ? (
          <div className="mt-[10px] flex flex-wrap items-center gap-x-[14px] gap-y-[5px]">
            {panel.legend.map((entry) => (
              <span key={entry.label} className="flex items-center gap-[5px] text-[11px] font-semibold" style={{ color: "#5F6E65" }}>
                <span className="h-[8px] w-[8px] rounded-full" style={{ background: toneOf(entry.tone).dot }} />
                {entry.label}
              </span>
            ))}
          </div>
        ) : null}
        {panel.foot ? <PanelFoot>{panel.foot}</PanelFoot> : null}
      </section>
    );
  }

  if (panel.type === "line") {
    const unit = panel.unit ?? "%";
    // An empty pair of axes says nothing. A chart with nothing on record says so.
    const plotted = panel.points.some((point) => point.v !== null);
    if (!plotted) {
      return (
        <section className={PANEL_SHELL} style={{ borderColor: CARD_BORDER }}>
          <PanelHeader title={panel.title} sub={panel.sub} openDrawer={openDrawer} />
          <p className="px-[18px] py-[28px] text-center text-[12px]" style={{ color: MUTED }}>
            {panel.empty ?? "Nothing has been recorded yet, so there is nothing to chart."}
          </p>
        </section>
      );
    }
    return (
      <section className={PANEL_SHELL} style={{ borderColor: CARD_BORDER }}>
        <PanelHeader title={panel.title} sub={panel.sub} openDrawer={openDrawer} />
        <LineChart
          points={panel.points}
          ceiling={panel.ceiling}
          target={panel.target ?? null}
          keys={panel.keys}
          format={(value) => `${Math.round(value * 10) / 10}${unit}`}
          hrefFor={(index) => panel.points[index]?.href}
        />
        {panel.foot ? <PanelFoot>{panel.foot}</PanelFoot> : null}
      </section>
    );
  }

  if (panel.type === "bars") {
    const max = Math.max(...panel.rows.map((barRow) => barRow.value), 1);

    return (
      <section className={PANEL_SHELL} style={{ borderColor: CARD_BORDER }}>
        <PanelHeader
          title={panel.title}
          sub={panel.sub}
          openDrawer={openDrawer}
        />
        <ul className="grid gap-3">
          {panel.rows.map((barRow) => (
            <li key={barRow.label}>
              <div className="mb-1.5 flex items-baseline justify-between gap-3">
                <span className="truncate text-[13px] text-(--color-text-primary)">
                  {barRow.label}
                </span>
                <span
                  className="flex-none text-[12px] font-semibold tabular-nums"
                  style={toneTextStyle(barRow.tone)}
                >
                  {barRow.display}
                </span>
              </div>
              <div
                className="h-[7px] overflow-hidden rounded-full bg-(--color-bg-subtle)"
                role="img"
                aria-label={`${barRow.label}: ${barRow.display}`}
              >
                <div
                  className="h-full rounded-full"
                  style={{
                    width: `${Math.max(2, Math.round((barRow.value / max) * 100))}%`,
                    background: toneOf(barRow.tone, "submitted").dot,
                  }}
                />
              </div>
              {barRow.sub ? (
                <p className="mt-1 text-[11px] text-(--color-text-muted)">
                  {barRow.sub}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
        {panel.foot ? <PanelFoot>{panel.foot}</PanelFoot> : null}
      </section>
    );
  }

  if (panel.type === "termFilter") {
    const swatch = toneOf(panel.statusTone, "progress");
    const chip = (entry: PanelChip) =>
      entry.disabled || !entry.href ? (
        <span
          key={entry.label}
          title={entry.disabled ? "Nothing on record for this term" : undefined}
          className="cursor-not-allowed whitespace-nowrap rounded-full border px-[12px] py-[6px] text-[11px] font-semibold"
          style={{ background: "#F4F6F5", color: "#5E6D64", borderColor: "#E4EDE8" }}
        >
          {entry.label}
        </span>
      ) : (
        <Link
          key={entry.label}
          href={entry.href as Route}
          className="whitespace-nowrap rounded-full border px-[12px] py-[6px] text-[11px] font-semibold"
          style={entry.on ? { background: INK, color: "#fff", borderColor: INK } : { background: "#fff", color: "#22332A", borderColor: CARD_BORDER }}
        >
          {entry.label}
        </Link>
      );
    /* A phone gets one scrolling row of chips, as the student mockup draws it: the term names, the session only when there is more than one. */
    const phoneChip = (entry: PanelChip) => {
      const base = "flex min-h-[40px] flex-none items-center whitespace-nowrap rounded-full border-[1.5px] px-[15px] text-[13px] font-extrabold";
      if (entry.disabled || !entry.href) return <span key={entry.label} className={base} style={{ background: "#F4F6F5", color: "#8C9A92", borderColor: "#E1E8E4" }}>{entry.label}</span>;
      return (
        <Link key={entry.label} href={entry.href as Route} className={base} style={entry.on ? { background: "#DDF0E7", color: INK, borderColor: INK } : { background: "#fff", color: "#5F6E65", borderColor: "#E1E8E4" }}>
          {entry.label}
        </Link>
      );
    };
    return (
      <>
      <nav aria-label="Pick a term" className="flex min-w-0 gap-[8px] overflow-x-auto pb-[2px] md:hidden" style={{ scrollbarWidth: "none" }}>
        {panel.sessions.length > 1 ? panel.sessions.map(phoneChip) : null}
        {panel.terms.map(phoneChip)}
        {panel.back ? <Link href={panel.back.href as Route} className="flex min-h-[40px] flex-none items-center whitespace-nowrap rounded-full px-[15px] text-[13px] font-extrabold" style={{ background: "#EEF4F0", color: INK }}>{panel.back.label}</Link> : null}
      </nav>
      <section
        className="flex min-w-0 flex-wrap items-center gap-x-[18px] gap-y-[10px] rounded-[13px] border bg-(--color-bg-surface) px-[14px] py-[11px] max-md:hidden"
        style={{ borderColor: CARD_BORDER }}
        aria-label="Pick a term"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-[9px]">
          <span className="text-[11px] font-bold uppercase tracking-[0.07em]" style={{ color: MUTED }}>Session</span>
          <div className="flex flex-wrap gap-[5px]">{panel.sessions.map(chip)}</div>
        </div>
        <span className="h-[22px] w-px flex-none" style={{ background: "#E4EDE8" }} />
        <div className="flex min-w-0 flex-wrap items-center gap-[9px]">
          <span className="text-[11px] font-bold uppercase tracking-[0.07em]" style={{ color: MUTED }}>Term</span>
          <div className="flex flex-wrap gap-[5px]">{panel.terms.map(chip)}</div>
        </div>
        {panel.hint ? <span className="text-[11px]" style={{ color: MUTED }}>{panel.hint}</span> : null}
        <div className="ml-auto flex flex-wrap items-center gap-[8px]">
          <span
            className="flex items-center gap-[5px] whitespace-nowrap rounded-full border px-[9px] py-[3px] text-[11px] font-semibold"
            style={{ background: swatch.bg, color: swatch.fg, borderColor: swatch.bd }}
          >
            <span className="h-[6px] w-[6px] rounded-full" style={{ background: swatch.dot }} />
            {panel.status}
          </span>
          {panel.back ? (
            <Link
              href={panel.back.href as Route}
              className="whitespace-nowrap rounded-[9px] border bg-white px-[11px] py-[6px] text-[11px] font-semibold"
              style={{ borderColor: CARD_BORDER, color: "#435048" }}
            >
              {panel.back.label}
            </Link>
          ) : null}
        </div>
      </section>
      </>
    );
  }

  if (panel.type === "tray") {
    const lit = panel.items.find((item) => item.on) ?? panel.items[0];
    return (
      <section className="min-w-0" aria-label={panel.eyebrow ?? "Browse by section"}>
        {panel.eyebrow ? (
          <p className="mb-[7px] text-[11px] font-bold uppercase tracking-[0.1em]" style={{ color: MUTED }}>{panel.eyebrow}</p>
        ) : null}
        <div className="min-w-0 rounded-[13px] p-[5px]" style={{ background: INK }}>
        <div className="flex gap-[3px] overflow-x-auto" style={{ scrollbarWidth: "none" }}>
          {panel.items.map((item) => (
            <TriggerControl
              key={item.label}
              trigger={item}
              label={item.label}
              openDrawer={openDrawer}
              className={`flex h-[38px] flex-[1_0_auto] items-center justify-center gap-[7px] rounded-[9px] px-[13px] transition-[background,color] duration-150 ${item.on ? "bg-white text-[#0D2315] shadow-[0_6px_16px_-8px_rgba(0,0,0,0.55)]" : "bg-transparent text-white/80 hover:bg-white/10 hover:text-white"}`}
            >
              <span className="whitespace-nowrap text-[12px] font-semibold" title={item.desc ?? item.label}>{item.label}</span>
              {item.flag ? <span className="h-[6px] w-[6px] flex-none rounded-full" style={{ background: item.flagTone === "due" ? (item.on ? "#D08A12" : "#F2B84B") : item.on ? "#1A8C78" : "#5FD6B4" }} /> : null}
              <span className={`flex-none rounded-full px-[6.5px] py-[1.5px] text-[11px] font-bold tabular-nums ${item.on ? "bg-[#0D2315] text-white" : "bg-white/10 text-white/85"}`}>{item.count}</span>
            </TriggerControl>
          ))}
        </div>
        {lit ? (
          <div className="flex flex-wrap items-center justify-between gap-x-[18px] gap-y-[8px] px-[9px] pb-[4px] pt-[9px]">
            <p className="min-w-0 flex-[1_1_260px] text-pretty text-[11px] leading-[1.45] text-white/70">
              <span className="mr-[8px] text-[12px] font-bold text-white">{lit.label}</span>
              {lit.desc}
            </p>
            <div className="flex min-w-0 flex-[0_1_auto] flex-wrap items-center gap-x-[16px] gap-y-[6px]">
              {(lit.facts ?? []).map(([name, value, due]) => (
                <span key={`${name}${value}`} className="flex items-baseline gap-[5px] whitespace-nowrap text-[11px]">
                  {name ? <span className="text-white/60">{name}</span> : null}
                  <span className="font-semibold" style={{ color: due ? "#F5C76B" : "#fff" }}>{value}</span>
                </span>
              ))}
              {lit.cta ? (
                <TriggerControl
                  trigger={lit.cta}
                  label={lit.cta.label}
                  openDrawer={openDrawer}
                  className="flex items-center gap-[6px] rounded-[8px] px-[11px] py-[6.5px] text-[11px] font-bold"
                  style={{ background: "#5FD6B4", color: INK }}
                >
                  {lit.cta.label}
                  <svg width="10.5" height="10.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h13M13 6.5l5.5 5.5L13 17.5" /></svg>
                </TriggerControl>
              ) : null}
            </div>
          </div>
        ) : null}
        </div>
      </section>
    );
  }

  if (panel.type === "tiles") {
    return (
      <section className={PANEL_SHELL} style={{ borderColor: CARD_BORDER }}>
        <PanelHeader
          title={panel.title}
          sub={panel.sub}
          meta={panel.meta}
          tag={panel.tag}
          tagTone={panel.tagTone}
          openDrawer={openDrawer}
          flush
        />
        <div
          className="tile-grid grid gap-[11px]"
          style={
            { ["--tile-per" as string]: panel.per ?? 2 } as React.CSSProperties
          }
        >
          {panel.tiles.map((tile) => {
            // Tiles default to the positive tone, as the mockup does.
            const swatch = toneOf(tile.tone, "positive");

            return (
              <TriggerControl
                key={tile.label}
                trigger={tile}
                label={tile.label}
                openDrawer={openDrawer}
                className="flex items-start gap-[11px] rounded-[13px] border bg-(--color-bg-surface) px-[14px] py-[13px] text-left transition-[transform,border-color,background] duration-150 hover:-translate-y-px hover:border-[#BFDCD1] hover:bg-[#F6FBF9]"
                style={{ borderColor: CARD_BORDER }}
              >
                <span
                  className="flex h-[30px] w-[30px] flex-none items-center justify-center rounded-[10px] border"
                  style={{ background: swatch.bg, borderColor: swatch.bd }}
                >
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke={swatch.fg}
                    strokeWidth={1.85}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d={tile.icon ?? "M5 12h13M13 6.5l5.5 5.5L13 17.5"} />
                  </svg>
                </span>
                <span className="min-w-0 flex-1">
                  <span
                    className="block text-[12px] font-semibold leading-[1.3]"
                    style={{ color: INK }}
                  >
                    {tile.label}
                  </span>
                  {/* The phone's copy rule: a tile is a button with a label, and its second line earns its place or goes. */}
                  <TileSub sub={tile.sub} />
                </span>
              </TriggerControl>
            );
          })}
        </div>
      </section>
    );
  }

  if (panel.type === "device") {
    return <DevicePanel title={panel.title} sub={panel.sub} />;
  }

  if (panel.type === "steps") {
    // The mockup draws a pipeline as one ink bar of numbered pills: what is done is ticked, where things
    // stand is lifted, and what is still to come is dimmed. A stage that opens somewhere is a link. A run of
    // children or weeks adds arrows either side and says where you are at the right — and wraps, never slides.
    const arrow = (href: string | undefined, title: string, path: string) => {
      const style = { width: 28, height: 28, borderRadius: 9, background: href ? "rgba(255,255,255,0.14)" : "rgba(255,255,255,0.05)", border: `1px solid rgba(255,255,255,${href ? 0.22 : 0.08})`, color: href ? "#fff" : "rgba(255,255,255,0.3)" };
      const body = (
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>
      );
      return href ? (
        <Link href={href as Route} title={title} aria-label={title} className="flex flex-none items-center justify-center" style={style}>{body}</Link>
      ) : (
        <span aria-hidden="true" className="flex flex-none items-center justify-center" style={style}>{body}</span>
      );
    };
    const arrows = Boolean(panel.prevHref || panel.nextHref);
    return (
      <section className="min-w-0 overflow-hidden rounded-[14px]" style={{ background: "#0D2315" }} aria-label={panel.title ?? "Stages"}>
        {panel.title || panel.sub ? (
          <div className="px-[16px] pt-[12px]">
            {panel.title ? <h2 className="text-[12px] font-semibold text-white">{panel.title}</h2> : null}
            {panel.sub ? <p className="mt-[2px] text-[11px]" style={{ color: "rgba(255,255,255,0.55)" }}>{panel.sub}</p> : null}
          </div>
        ) : null}
        <div className={arrows ? "flex items-center gap-[8px] px-[12px] py-[11px]" : "px-[16px] py-[14px]"}>
          {arrows ? arrow(panel.prevHref, panel.prevTitle ?? "Previous", "M14.5 5.5 8 12l6.5 6.5") : null}
        <ol className="flex min-w-0 flex-1 flex-wrap items-center gap-[7px]">
          {panel.steps.map((step, index) => {
            const now = step.state === "current";
            const next = step.state === "todo";
            const blocked = step.state === "blocked";
            const body = (
              <>
                <span
                  className="flex h-[18px] min-w-[18px] flex-none items-center justify-center rounded-full px-[3px] text-[11px] font-bold"
                  style={{ background: step.state === "done" ? "#fff" : blocked ? "#DB5555" : now ? "#12796A" : "rgba(255,255,255,0.12)", color: step.state === "done" ? "#0D2315" : "#fff" }}
                >
                  {step.state === "done" ? "\u2713" : (step.n ?? index + 1)}
                </span>
                <span className="whitespace-nowrap text-[11px] font-semibold">{step.label}</span>
                {step.sub ? <span className="whitespace-nowrap text-[11px]" style={{ color: "rgba(255,255,255,0.55)" }}>{step.sub}</span> : null}
              </>
            );
            const style = { color: next ? "rgba(255,255,255,0.5)" : "#fff", background: now ? "rgba(255,255,255,0.14)" : "transparent", border: `1px solid ${now ? "rgba(255,255,255,0.2)" : "transparent"}` };
            const className = "flex items-center gap-[8px] rounded-full px-[11.5px] py-[7px]";
            return (
              <li key={`${step.label}-${index}`} aria-current={now ? "step" : undefined}>
                {step.href ? (
                  <Link href={step.href as Route} className={cn(className, "transition hover:bg-white/10")} style={style}>
                    {body}
                  </Link>
                ) : (
                  <span className={className} style={style}>
                    {body}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
          {arrows ? arrow(panel.nextHref, panel.nextTitle ?? "Next", "M9.5 5.5 16 12l-6.5 6.5") : null}
          {panel.note ? <span className="hidden flex-none whitespace-nowrap pr-[4px] text-[11px] font-semibold md:block" style={{ color: "rgba(255,255,255,0.62)" }}>{panel.note}</span> : null}
        </div>
        {panel.foot ? <p className="px-[16px] pb-[12px] text-[11px]" style={{ color: "rgba(255,255,255,0.55)" }}>{panel.foot}</p> : null}
      </section>
    );
  }

  if (panel.type === "courses") {
    return (
      <section className={PANEL_SHELL} style={{ borderColor: CARD_BORDER }}>
        <PanelHeader title={panel.title} sub={panel.sub} openDrawer={openDrawer} />
        <div className="mx-[-2px] grid gap-[11px] pb-[6px]" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))" }}>
          {panel.cards.map((card) => {
            const swatch = toneOf(card.tone);
            return (
              <Link key={`${card.title}-${card.href}`} href={card.href as Route} className="flex min-w-0 flex-col gap-[9px] rounded-[13px] border bg-white px-[15px] py-[14px] transition hover:-translate-y-px hover:border-[#BFDCD1]" style={{ borderColor: CARD_BORDER }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="flex h-[30px] w-[30px] flex-none items-center justify-center rounded-[9px]" style={{ background: swatch.bg, color: swatch.fg }}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={card.icon ?? "M5 4.5h9.5A2.5 2.5 0 0 1 17 7v12.5H7.5A2.5 2.5 0 0 1 5 17zM9 8.5h5M9 12h5"} /></svg>
                  </span>
                  <span className="inline-flex items-center gap-[5px] whitespace-nowrap rounded-full border px-[9px] py-[3px] text-[11px] font-semibold" style={tonePillStyle(card.tone)}>
                    <span className="h-[5px] w-[5px] rounded-full" style={{ background: swatch.dot }} />
                    {card.pill}
                  </span>
                </div>
                <div className="min-w-0">
                  <p className="text-pretty text-[13px] font-bold leading-[1.35]" style={{ color: INK }}>{card.title}</p>
                  <p className="mt-[3px] text-[11px] leading-[1.4]" style={{ color: MUTED }}>{card.meta}</p>
                </div>
                {card.why ? (
                  <p className="text-pretty rounded-[9px] border px-[9px] py-[7px] text-[11px] leading-[1.45]" style={{ color: "#17604F", background: "#F1F8F4", borderColor: "#DCEEE5" }}>{card.why}</p>
                ) : null}
                <div className="mt-auto flex items-center justify-between gap-3 pt-[2px]">
                  <div className="min-w-0 flex-1">
                    {card.pct !== undefined ? (
                      <>
                        <div className="h-[4px] overflow-hidden rounded-full" style={{ background: "#E6EEE9" }}><div className="h-full rounded-full" style={{ width: `${card.pct}%`, background: card.pct >= 100 ? "#22A06B" : "#4A83CE" }} /></div>
                        <p className="mt-[5px] text-[11px] tabular-nums" style={{ color: MUTED }}>{card.progress}</p>
                      </>
                    ) : null}
                  </div>
                  <span className="flex-none text-[11px] font-semibold" style={{ color: "#12796A" }}>{card.cta} →</span>
                </div>
              </Link>
            );
          })}
        </div>
      </section>
    );
  }

  if (panel.type === "tracker") {
    return <TrackerPanel panel={panel} openDrawer={openDrawer} />;
  }

  if (panel.type === "blockers") {
    // Same shape as a list row: a tone dot, the thing and why, and the action
    // that clears it — never a boxed card.
    return (
      <section className={PANEL_SHELL} style={{ borderColor: CARD_BORDER }}>
        <PanelHeader
          title={panel.title}
          sub={panel.sub}
          meta={panel.meta}
          tag={panel.tag}
          tagTone={panel.tagTone}
          acts={panel.acts}
          openDrawer={openDrawer}
          onExport={() => {
            const escape = (value: string) => `"${safeCell(value).replace(/"/g, '""')}"`;
            const lines = [["Item", "Detail"].map(escape).join(","), ...panel.items.map((item) => [item.title, item.detail].map(escape).join(","))];
            const blob = new Blob([`\uFEFF${lines.join("\n")}`], { type: "text/csv;charset=utf-8" });
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = `${panel.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "list"}.csv`;
            link.click();
            URL.revokeObjectURL(url);
          }}
        />
        <ul>
          {panel.items.map((item) => (
            // The action is nowrap and sized to its words — "Compiling each class's broadsheet once
            // its scores are approved" ran 6px past a 375px screen with it beside the text. On a
            // phone it takes the line under them instead (MO-018).
            <li
              key={item.title}
              className="flex items-start gap-[11px] border-b py-[11px] max-md:flex-wrap"
              style={{ borderColor: "#F2F7F4" }}
            >
              <span
                className="mt-[4.5px] h-[7px] w-[7px] flex-none rounded-full"
                style={{ background: toneOf(item.tone, "negative").dot }}
              />
              <span className="min-w-0 flex-1">
                <span
                  className="block text-pretty text-[12px] font-semibold leading-[1.4]"
                  style={{ color: INK }}
                >
                  {item.title}
                </span>
                <span
                  className="mt-[2.5px] block text-pretty text-[11px] leading-normal"
                  style={{ color: MUTED }}
                >
                  {item.detail}
                </span>
              </span>
              <TriggerControl
                trigger={item}
                label={item.action}
                openDrawer={openDrawer}
                className="flex min-h-[44px] flex-none items-center gap-[5px] whitespace-nowrap text-[11px] font-semibold hover:underline max-md:ml-[18px] max-md:min-w-0 max-md:basis-full max-md:whitespace-normal"
                style={{ color: "#12796A" }}
              >
                {item.action}
                <ArrowRight className="h-[11px] w-[11px]" strokeWidth={2.4} />
              </TriggerControl>
            </li>
          ))}
        </ul>
      </section>
    );
  }


/* ------------------------------------------------------------------- Form */

/**
 * A form field, as the mockup draws it.
 *
 * A form is the only panel a person types into, so it shows controls rather
 * than values — a settings page rendered as a list of facts reads as a report
 * of what somebody else already decided.
 */

type SaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; message: string }
  | { kind: "failed"; message: string };

/**
 * A form panel.
 *
 * The fields' values live here rather than in each field, so the panel can
 * build one payload out of them. Only the fields named in `submit.map` travel:
 * a form may show something the endpoint does not accept — a name the school
 * sets — without quietly posting it into a request that would be refused.
 */
function FormPanel({
  panel,
  openDrawer,
}: {
  panel: Extract<Panel, { type: "form" }>;
  openDrawer: OpenDrawer;
}) {
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    Object.fromEntries(panel.fields.map((field) => [field.label, initialValue(field)])),
  );
  const router = useRouter();
  // A save that redraws the page (a new language, a new density) would otherwise take its own "Saved" with it; the word is carried across
  // the redraw in the tab's session storage and shown once on the other side.
  const savedKey = `fr:form-saved:${panel.title ?? ""}`;
  const [state, setState] = useState<SaveState>({ kind: "idle" });
  useEffect(() => {
    try {
      const carried = window.sessionStorage.getItem(savedKey);
      if (!carried) return;
      window.sessionStorage.removeItem(savedKey);
      const { message, at } = JSON.parse(carried) as { message: string; at: number };
      if (Date.now() - at < 15_000) setState({ kind: "saved", message });
    } catch {
      // Nothing carried over, or storage is blocked.
    }
  }, [savedKey]);
  const minCol = panel.per === 1 ? 300 : 210;
  const submit = panel.submit;
  // A form that saves somewhere a read-only school may not write is switched off before anything is typed into it.
  const readOnly = useReadOnly();
  const locked = Boolean(readOnly && submit && !writableWhileReadOnly(submit.endpoint));
  // Which required boxes are still empty, and whether anyone has tried to save over them yet. The
  // button is never dead: the press that cannot go through says what is stopping it.
  const [tried, setTried] = useState(false);
  /** What a costly send would do, asked for and shown before anything is sent; null until the person has asked. */
  const [confirm, setConfirm] = useState<{ facts: Array<[string, string, string]>; canSend: boolean; note: string } | null>(null);
  // A question that only applies to some answers is not drawn, or insisted on, until it does.
  const shown = panel.fields.filter((field) => fieldVisible(field, values));
  const unanswered = shown.filter((field) => {
    if (!field.required) return false;
    const value = values[field.label];
    if (Array.isArray(value)) return value.length === 0;
    return value === undefined || value === null || String(value).trim() === "";
  });

  /** Ask what the send would do — nothing is sent, nothing is charged — and show it. */
  async function review() {
    if (!submit?.preview) return;
    if (unanswered.length) {
      setTried(true);
      setState({ kind: "failed", message: `Fill in ${unanswered.map((field) => field.label).join(", ")} before sending.` });
      return;
    }
    setTried(false);
    setState({ kind: "saving" });
    try {
      const response = await fetch(submit.preview.endpoint, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", "x-csrf-token": readCookie("fr_csrf") ?? "" },
        body: JSON.stringify(buildBody(submit, panel.fields, values, "")),
      });
      const result = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string; message?: string; data?: { facts?: Array<[string, string, string]>; canSend?: boolean; note?: string } };
      if (!response.ok || result.ok === false || !result.data?.facts) throw new Error(readableError(result.error ?? result.message));
      setConfirm({ facts: result.data.facts, canSend: result.data.canSend !== false, note: result.data.note ?? "" });
      setState({ kind: "idle" });
    } catch (error) {
      setState({ kind: "failed", message: error instanceof Error ? error.message : "That could not be checked." });
    }
  }

  // The message as one recipient would read it, with their own words in the merge fields. Nothing is sent or saved.
  const [phoneShot, setPhoneShot] = useState<{ to: string; text: string } | null>(null);
  async function onPhone() {
    if (!submit?.preview) return;
    setState({ kind: "saving" });
    try {
      const response = await fetch(submit.preview.endpoint, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", "x-csrf-token": readCookie("fr_csrf") ?? "" },
        body: JSON.stringify(buildBody(submit, panel.fields, values, "")),
      });
      const result = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string; message?: string; data?: { sample?: { to: string; text: string } } };
      if (!response.ok || result.ok === false || !result.data?.sample) throw new Error(readableError(result.error ?? result.message));
      setPhoneShot(result.data.sample);
      setState({ kind: "idle" });
    } catch (error) {
      setState({ kind: "failed", message: error instanceof Error ? error.message : "The preview could not be made." });
    }
  }

  async function save(extra?: { body?: Record<string, unknown>; done?: string }) {
    if (!submit) return;
    if (unanswered.length) {
      setTried(true);
      setState({ kind: "failed", message: `Fill in ${unanswered.map((field) => field.label).join(", ")} before saving.` });
      return;
    }
    setTried(false);
    setState({ kind: "saving" });

    // The same rule a drawer's form follows, so a form on the page and the same form in a drawer
    // post the same thing: an emptied box travels as "" to clear the value, a field with no value
    // at all is left out, a hidden field never travels, and `encode`/`nest` mean what they mean there.
    // A button of its own (Save draft, Submit) adds what makes it that button — `final: false`, `final: true` — to the same fields.
    const payload = { ...buildBody(submit, panel.fields, values, ""), ...(extra?.body ?? {}) };
    const doneText = extra?.done ?? submit.done;

    try {
      const response = await fetch(submit.endpoint, {
        method: submit.method ?? "PATCH",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": readCookie("fr_csrf") ?? "",
        },
        body: JSON.stringify(payload),
      });
      const result = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
      };
      if (!response.ok || result.ok === false) {
        throw new Error(readableError(result.error ?? result.message));
      }
      if (submit.clearOnSuccess?.length) {
        setValues((current) => ({
          ...current,
          ...Object.fromEntries(submit.clearOnSuccess!.map((label) => [label, ""])),
        }));
      }
      setConfirm(null);
      setState({ kind: "saved", message: doneText });
      if (submit.refreshAfter) {
        try {
          window.sessionStorage.setItem(savedKey, JSON.stringify({ message: doneText, at: Date.now() }));
        } catch {
          // Storage can be blocked; the page still redraws, it just does not repeat the word.
        }
        router.refresh();
      }
    } catch (error) {
      setState({
        kind: "failed",
        message: error instanceof Error ? error.message : "That did not save.",
      });
    }
  }

  const note = locked
    ? readOnly!
    : state.kind === "saved"
      ? state.message
      : state.kind === "failed"
        ? state.message
        : state.kind === "saving"
          ? "Saving…"
          : (panel.formNote ?? "");
  const noteColour = locked
    ? "#7A5B0E"
    : state.kind === "saved"
      ? "#17714F"
      : state.kind === "failed" || panel.formNoteTone === "critical"
        ? "#B23B3B"
        : MUTED;

  return (
    <section className={PANEL_SHELL} style={{ borderColor: CARD_BORDER }}>
      <PanelHeader
        title={panel.title ?? ""}
        sub={panel.sub}
        meta={panel.meta}
        tag={panel.tag}
        tagTone={panel.tagTone}
        openDrawer={openDrawer}
      />
      <fieldset disabled={locked} className="contents [&_:disabled]:cursor-not-allowed [&_button:disabled]:opacity-45">
      <div
        className="grid gap-x-4 gap-y-[14px] pb-[4px]"
        style={{ gridTemplateColumns: `repeat(auto-fit, minmax(${minCol}px, 1fr))` }}
      >
        {shown.map((field, index) => (
          <Field
            key={`${field.label}-${index}`}
            field={field}
            value={values[field.label]}
            // A line that follows another answer (a cost that follows the channel) reads the form's own answers.
            values={values}
            setValue={(next) => {
              setValues((current) => ({ ...current, [field.label]: next }));
              setState({ kind: "idle" });
              // What was shown was worked out for the old words; a change means asking again.
              setConfirm(null);
            }}
            missing={tried && unanswered.includes(field)}
          />
        ))}
      </div>
      </fieldset>
      {confirm ? (
        <div className="mt-[14px] rounded-[12px] border px-[14px] py-[12px]" style={{ background: "#F7FAF8", borderColor: CARD_BORDER }} role="region" aria-label="Check before sending">
          <p className="mb-[8px] text-[12px] font-bold" style={{ color: INK }}>Check before it goes</p>
          <dl className="grid gap-x-4 gap-y-[8px]" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
            {confirm.facts.map(([label, value, hint]) => (
              <div key={label} className="min-w-0">
                <dt className="text-[11px] font-bold uppercase tracking-[0.07em]" style={{ color: MUTED }}>{label}</dt>
                <dd className="text-[13px] font-bold" style={{ color: INK }}>{value}</dd>
                {hint ? <dd className="text-[11px] leading-[1.4]" style={{ color: MUTED }}>{hint}</dd> : null}
              </div>
            ))}
          </dl>
          {confirm.note ? <p className="mt-[10px] text-[11px] font-semibold" style={{ color: confirm.canSend ? "#435048" : "#B23B3B" }}>{confirm.note}</p> : null}
        </div>
      ) : null}
      {phoneShot ? (
        <div className="mx-[18px] mb-[14px] max-w-[320px] rounded-[26px] border-[6px] border-[#0D2315] bg-[#F4F6F5] p-[12px]">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-bold text-[#435048]">As {phoneShot.to} reads it</p>
            <button type="button" onClick={() => setPhoneShot(null)} className="text-[11px] font-semibold text-[#435048] underline">Close</button>
          </div>
          <p className="mt-[10px] whitespace-pre-wrap break-words rounded-[14px] bg-white px-[12px] py-[10px] text-[13px] leading-[1.5] text-[#0D2315]">{phoneShot.text}</p>
        </div>
      ) : null}
      {note || panel.actions?.length ? (
        <div className="mt-[14px] flex flex-wrap items-center justify-between gap-3 border-t border-(--color-border-default) pt-[13px]">
          <p
            className="min-w-0 flex-[1_1_200px] text-pretty text-[11px] leading-normal"
            role={state.kind === "failed" ? "alert" : undefined}
            style={{
              color: noteColour,
              fontWeight: !locked && state.kind === "idle" && panel.formNoteTone !== "critical" ? 400 : 600,
            }}
          >
            {note}
          </p>
          {panel.actions?.length ? (
            <div className="flex min-w-0 flex-wrap gap-2 max-md:w-full">
              {panel.actions.map((act) => {
                const className = cn(
                  "inline-flex items-center whitespace-nowrap rounded-[9px] text-[12px] font-semibold transition",
                  act.primary
                    ? "bg-[#0D2315] px-[15px] py-[9px] text-white disabled:opacity-60"
                    : "border bg-white px-[14px] py-[8px] text-[#435048]",
                );

                if (act.phonePreview && submit?.preview) {
                  return (
                    <button key={act.label} type="button" onClick={() => void onPhone()} disabled={state.kind === "saving" || locked} className={className} style={{ borderColor: CARD_BORDER }}>
                      {act.label}
                    </button>
                  );
                }

                // A button that saves in its own way — Save draft beside Submit — posts the same fields with its own body.
                if (act.submitBody && submit) {
                  return (
                    <button
                      key={act.label}
                      type="button"
                      onClick={() => void save({ body: act.submitBody, done: act.submitDone })}
                      disabled={state.kind === "saving" || locked}
                      className={className}
                      style={act.primary ? undefined : { borderColor: CARD_BORDER }}
                    >
                      {state.kind === "saving" ? "Saving…" : act.label}
                    </button>
                  );
                }

                // The primary action of a wired form saves it, rather than
                // opening a drawer that describes a save that never happens.
                if (act.primary && submit) {
                  // A costly send asks first, then sends on the second press; the first press changes nothing.
                  if (submit.preview && confirm) {
                    return (
                      <span key={act.label} className="flex flex-wrap gap-2">
                        <button type="button" onClick={() => setConfirm(null)} disabled={state.kind === "saving"} className="inline-flex items-center rounded-[9px] border bg-white px-[14px] py-[8px] text-[12px] font-semibold text-[#435048]" style={{ borderColor: CARD_BORDER }}>Change something</button>
                        <button type="button" onClick={() => void save()} disabled={state.kind === "saving" || !confirm.canSend} className={className}>
                          {state.kind === "saving" ? "Sending…" : (submit.preview.confirmLabel ?? "Send it")}
                        </button>
                      </span>
                    );
                  }
                  return (
                    <button
                      key={act.label}
                      type="button"
                      onClick={submit.preview ? review : () => void save()}
                      disabled={state.kind === "saving" || locked}
                      className={cn(className, locked && "cursor-not-allowed opacity-45")}
                    >
                      {state.kind === "saving" ? (submit.preview ? "Checking…" : "Saving…") : act.label}
                    </button>
                  );
                }

                return (
                  <TriggerControl
                    key={act.label}
                    trigger={act}
                    label={act.label}
                    openDrawer={openDrawer}
                    className={className}
                    style={act.primary ? undefined : { borderColor: CARD_BORDER }}
                  />
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}


  if (panel.type === "form") {
    return <FormPanel panel={panel} openDrawer={openDrawer} />;
  }

  if (panel.type === "quote") {
    return (
      <blockquote className="surface-card border-l-[3px] border-l-(--color-accent-primary) p-4 md:p-5">
        <p className="text-[13px] leading-[1.6] text-(--color-text-primary)">
          {panel.body}
        </p>
        {panel.attribution ? (
          <footer className="mt-2 text-[12px] text-(--color-text-muted)">
            {panel.attribution}
          </footer>
        ) : null}
      </blockquote>
    );
  }

  if (panel.type === "note") {
    // A note is the one panel that carries its tone in the box itself: the tint,
    // the border, the icon stroke and the type are all the state's own colour.
    const swatch = toneOf(panel.tone);
    const icon = panel.icon ?? NOTE_ICON;

    return (
      <section
        className="flex min-w-0 items-start gap-3 rounded-[14px] border px-[17px] py-[15px]"
        style={{ background: swatch.bg, borderColor: swatch.bd }}
      >
        <span
          className="flex h-[26px] w-[26px] flex-none items-center justify-center rounded-[9px] border bg-white"
          style={{ borderColor: swatch.bd }}
          aria-hidden
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke={swatch.fg}
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d={icon} />
          </svg>
        </span>
        <div className="min-w-0 flex-1">
          {panel.title ? (
            <p
              className="text-[12px] font-bold leading-[1.35]"
              style={{ color: swatch.fg }}
            >
              {panel.title}
            </p>
          ) : null}
          <p
            className="mt-[3px] text-[11px] leading-[1.55]"
            style={{ color: swatch.fg }}
          >
            {withCallLinks(panel.body)}
          </p>
          {panel.acts?.length ? (
            <div className="mt-[11px] flex flex-wrap items-center gap-[7px]">
              {panel.acts.map((act, index) => (
                <TriggerControl
                  key={act.label}
                  trigger={act}
                  label={act.label}
                  openDrawer={openDrawer}
                  className="inline-flex items-center rounded-[8px] px-[12px] py-[6.5px] text-[11px] font-semibold transition"
                  style={
                    index === 0
                      ? { background: swatch.fg, color: "#fff" }
                      : {
                          background: "#fff",
                          border: `1px solid ${swatch.bd}`,
                          color: swatch.fg,
                        }
                  }
                />
              ))}
            </div>
          ) : null}
        </div>
      </section>
    );
  }

  if (panel.type === "roster") {
    // One register per class and day: moving to another day shows that day's own marks, never the last one's.
    return <ReadOnlyFence><AttendanceGrid key={`${panel.classId}:${panel.date}`} panel={panel} /></ReadOnlyFence>;
  }

  if (panel.type === "tierChange") {
    return <TierChange panel={panel} />;
  }

  if (panel.type === "embed") return <EmbeddedPanel component={panel.component} props={panel.props} openDrawer={openDrawer} />;
  // Marks are held in the component while they are typed, so a register or a score sheet for another class, day or subject — or one
  // that has since been submitted — is a different component, started from what is stored for it.
  if (panel.type === "marker") return <ReadOnlyFence><RegisterMarker key={`${panel.classId}:${panel.date}:${panel.mode}:${panel.markedAt ?? ""}`} panel={panel} openDrawer={openDrawer} /></ReadOnlyFence>;
  if (panel.type === "sheet") return <ReadOnlyFence><SheetEntry key={`${panel.classId}:${panel.subjectId}:${panel.saveEndpoint}`} panel={panel} openDrawer={openDrawer} /></ReadOnlyFence>;
  if (panel.type === "days") return <DayStrip panel={panel} />;

  if (panel.type === "grid") return <GridPanelView panel={panel} openDrawer={openDrawer} />;
  if (panel.type === "flow") return <FlowPanelView panel={panel} openDrawer={openDrawer} />;
  if (panel.type === "quotes") return <QuotesPanelView panel={panel} openDrawer={openDrawer} />;

  // pending
  return (
    <section className="surface-card border-dashed p-4 md:p-5">
      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-(--color-text-muted)">
        Not built yet
      </p>
      <h2 className="mt-1.5 text-[14px] font-bold text-(--color-text-primary)">
        {panel.title}
      </h2>
      <p className="mt-1.5 text-[13px] leading-[1.55] text-(--color-text-secondary)">
        {panel.body}
      </p>
      <ul className="mt-3 grid gap-1.5 border-t border-(--color-border-default) pt-3">
        {panel.contains.map((entry) => (
          <li
            key={entry}
            className="flex gap-2 text-[12px] leading-normal text-(--color-text-muted)"
          >
            <span aria-hidden="true">·</span>
            <span>{entry}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The panels themselves, driven by a drawer that someone else owns. */
export function PanelRowsWithDrawer({
  rows,
  openDrawer,
  spill,
}: {
  rows: PanelRow[];
  openDrawer: OpenDrawer;
  /**
   * Shortcuts the page's head card had no room for.
   *
   * A head carries two decisions and no more. The rest are not dropped — they are offered by the
   * first panel that has a strip of its own acts, which is where they would have taken you anyway:
   * "Create a band" belongs over the bands, not over the page.
   */
  spill?: PanelAction[];
}) {
  // A panel marked `tuck` is not on the page: it is one line at the foot of it that opens the
  // same content, so the rules a page runs on stay reachable without the page being half rules.
  const tucked: Panel[] = [];
  const kept = rows
    .map((panelRow) => {
      const panels = panelRow.panels.filter((panel) => {
        if (isTucked(panel)) {
          tucked.push(panel);
          return false;
        }
        return true;
      });
      if (!panels.length) return null;
      const cols = panels.length === panelRow.panels.length ? panelRow.cols : panels.map(() => "1fr").join(" ");
      const kept: PanelRow = { cols, panels, ...(panelRow.show ? { show: panelRow.show } : {}) };
      return kept;
    })
    .filter((row): row is PanelRow => row !== null);

  // The head's overflow, given to the first panel that can carry it.
  if (spill?.length) {
    outer: for (const panelRow of kept) {
      for (let index = 0; index < panelRow.panels.length; index += 1) {
        const panel = panelRow.panels[index]!;
        if (panel.type !== "table" && panel.type !== "list" && panel.type !== "facts") continue;
        panelRow.panels[index] = { ...panel, acts: [...spill, ...(panel.acts ?? [])] };
        break outer;
      }
    }
  }

  // Every figure card on this screen, in the order it is drawn, so each one can be given an icon
  // nothing else here is already using. A card whose label repeats across two rows — the desktop
  // row and its phone counterpart — is the same card twice and keeps the one glyph.
  const icons = useMemo(() => {
    const taken = new Set<string>();
    const map: Record<string, string> = {};
    for (const panelRow of kept) {
      for (const panel of panelRow.panels) {
        if (panel.type !== "kpi") continue;
        const fresh = panel.cards.filter((card) => !(card.label in map));
        assignIcons(fresh, taken).forEach((name, index) => { map[fresh[index]!.label] = name; });
      }
    }
    return map;
  }, [kept]);

  return (
    <CardIcons.Provider value={icons}>
    <div className="grid min-w-0 gap-4">
      {kept.map((panelRow, index) => (
        <div
          key={index}
          // One column on small screens; the mockup's ratios apply from lg up via
          // the --panel-cols custom property (see .panel-row in globals.css).
          className={cn("panel-row grid gap-4", panelRow.show === "desktop" && "max-md:hidden", panelRow.show === "phone" && "md:hidden")}
          style={
            { ["--panel-cols" as string]: panelRow.cols } as React.CSSProperties
          }
        >
          {panelRow.panels.map((panel, panelIndex) => (
            <PanelView key={panelIndex} panel={panel} openDrawer={openDrawer} />
          ))}
        </div>
      ))}
      {tucked.length ? (
        <div className="flex flex-wrap items-center gap-2 pt-[2px]">
          {tucked.map((panel, index) => (
            <button
              key={index}
              type="button"
              onClick={() => openDrawer(tuckDrawer(panel))}
              className="flex items-center gap-[7px] rounded-full border bg-white py-[7px] pl-[10px] pr-[14px] transition hover:border-[#BFDCD1] hover:bg-[#F1F8F4]"
              style={{ borderColor: "#E3ECE6" }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#12796A" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="flex-none">
                <path d={("tuckIcon" in panel && panel.tuckIcon) || TUCK_ICON} />
              </svg>
              <span className="whitespace-nowrap text-[11px] font-semibold" style={{ color: "#435048" }}>
                {(panel as { tuck: string }).tuck}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
    </CardIcons.Provider>
  );
}

/** Panels that own their own drawer — used where there is no module header. */
export function PanelRows({ rows }: { rows: PanelRow[] }) {
  const [drawer, setDrawer] = useState<DrawerSpec | null>(null);

  return (
    <>
      <ModuleDrawer spec={drawer} onClose={() => setDrawer(null)} />
      <PanelRowsWithDrawer rows={rows} openDrawer={setDrawer} />
    </>
  );
}
