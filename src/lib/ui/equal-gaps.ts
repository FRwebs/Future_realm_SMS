"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

/**
 * Give every table the same room after its content, across and down.
 *
 * Across: the server plans column widths from the text, in proportion to what each column holds, so when a table has room to spare the
 * wide columns take most of it and the narrow ones are left snug — a name column with a hand's width of air beside a role column with
 * none. Here the table is measured as the browser actually draws it: each column's natural width (what its widest cell needs), and the
 * leftover width of the panel is shared equally among the columns. Every column then ends the same distance after its longest cell.
 *
 * Down: a row that holds two lines (a name over its department) is taller than one that holds a single line, so a table read as a list
 * had a different gap after every other row. Every row takes the height of the usual tall row, so the spacing is the same all the way
 * down. One row that holds a paragraph does not set the height of the rest.
 *
 * Where the columns cannot all fit the panel there is no room to share, and the table's own plan stands (it truncates or scrolls).
 * Works on any table with a header row — one that draws a `<colgroup>` has its columns resized, any other has its header cells.
 */
const useLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** A column asked for more than this is held to it: a long sentence must not take the table. */
const CAP = 340;
/** A long column is never squeezed below this to save a scrollbar: it ends in an ellipsis instead. */
const SHRINK_TO = 170;
/** A table this long is measured by its first rows only; the cost of drawing the rest off-screen is not worth it. */
const MEASURE_ROWS = 60;
/** A row taller than this many times the usual row keeps its own height. */
const OUTLIER = 1.4;

type Mark = "data-equal-width";

/** The elements that carry each column's width, or null where the table cannot be planned this way. */
function columnsOf(table: HTMLTableElement): { cells: HTMLElement[]; owners: HTMLElement[]; usesCols: boolean } | null {
  const headRow = table.querySelector<HTMLTableRowElement>("thead tr");
  if (!headRow) return null;
  const cells = Array.from(headRow.children) as HTMLElement[];
  if (!cells.length || cells.some((cell) => (cell as HTMLTableCellElement).colSpan > 1)) return null;
  const firstBody = table.querySelector<HTMLTableRowElement>("tbody tr");
  if (firstBody && firstBody.children.length !== cells.length) return null;
  const cols = Array.from(table.querySelectorAll<HTMLElement>(":scope > colgroup > col"));
  if (cols.length === cells.length) return { cells, owners: cols, usesCols: true };
  return { cells, owners: cells, usesCols: false };
}

/**
 * What each column needs, drawn off-screen with the same fonts and padding.
 *
 * "wide" draws every cell on one line, so a long sentence asks for its full width. "narrow" lets the cells wrap as they would in the
 * page and gives the table no width at all, so each column collapses to the widest thing in it that cannot break: a long word, a chip, a
 * name that is set to be cut with an ellipsis.
 */
function measure(table: HTMLTableElement, mode: "wide" | "narrow"): number[] {
  const clone = table.cloneNode(true) as HTMLTableElement;
  clone.querySelector("colgroup")?.remove();
  clone.removeAttribute("id");
  Object.assign(clone.style, { position: "absolute", visibility: "hidden", pointerEvents: "none", left: "-99999px", top: "0", minWidth: "0", maxWidth: "none", tableLayout: "auto", height: "auto" });
  clone.style.width = mode === "wide" ? "auto" : "1px";
  if (mode === "wide") clone.style.whiteSpace = "nowrap";
  clone.querySelectorAll<HTMLElement>("th, td, td *").forEach((node) => {
    if (mode === "wide") {
      node.style.whiteSpace = "nowrap";
      node.style.maxWidth = "none";
    }
    if (node.tagName === "TH" || node.tagName === "TD") {
      node.style.width = "auto";
      // The room a right-hand column was given behind its content is this fit's own doing: it is not part of what the column needs.
      if (node.hasAttribute("data-equal-pad")) node.style.paddingRight = node.getAttribute("data-equal-pad") ?? "";
    }
    node.style.removeProperty("height");
  });
  // Only the first rows are drawn; the widest cell of a long table is nearly always among them.
  Array.from(clone.querySelectorAll("tbody tr")).slice(MEASURE_ROWS).forEach((row) => row.remove());
  table.parentElement?.appendChild(clone);
  const head = clone.querySelector("thead tr");
  const widths = head ? Array.from(head.children).map((cell) => (cell as HTMLElement).getBoundingClientRect().width) : [];
  clone.remove();
  return widths;
}

/** The height every body row is given: the usual tall row, not the tallest. */
function usualHeight(rows: HTMLElement[]): number {
  const heights = rows.map((row) => row.getBoundingClientRect().height).filter((height) => height > 0).sort((a, b) => a - b);
  if (!heights.length) return 0;
  const median = heights[Math.floor(heights.length / 2)];
  return Math.max(...heights.filter((height) => height <= median * OUTLIER));
}

export function useEqualGaps(signature: string, deps: ReadonlyArray<unknown>) {
  const ref = useRef<HTMLTableElement>(null);
  // The widest each column has been on any page or filter seen so far: turning a page never narrows a column under what it showed.
  const seen = useRef<{ signature: string; widths: number[] }>({ signature: "", widths: [] });

  useLayout(() => {
    const table = ref.current;
    const region = table?.parentElement;
    if (!table || !region) return;

    const mark: Mark = "data-equal-width";
    const fit = () => {
      if (!region.clientWidth || getComputedStyle(table).display === "none" || !table.offsetParent) return;
      const columns = columnsOf(table);
      if (!columns) return;
      const { cells, owners, usesCols } = columns;

      // Rows first, so the heights measured are the ones the content asks for.
      const rows = Array.from(table.querySelectorAll<HTMLElement>("tbody > tr"));
      rows.forEach((row) => row.style.removeProperty("height"));

      const wide = measure(table, "wide");
      if (wide.length !== cells.length) return;
      const narrow = measure(table, "narrow");
      if (seen.current.signature !== signature || seen.current.widths.length !== wide.length) seen.current = { signature, widths: wide.map(() => 0) };
      // The widest each column has been on any page seen so far: turning a page never narrows a column under what it showed.
      const natural = wide.map((width, index) => Math.max(width, seen.current.widths[index] ?? 0));
      seen.current.widths = natural;

      // A narrow first column of ticks keeps its own width; the rest are measured and capped.
      const selectable = Boolean(cells[0]?.querySelector("input[type=checkbox]"));
      const fixedFirst = (index: number) => selectable && index === 0;
      const wants = natural.map((width, index) => (fixedFirst(index) ? width : Math.min(CAP, Math.ceil(width))));
      const floors = narrow.map((width, index) => (fixedFirst(index) ? wants[index] : Math.min(wants[index], Math.ceil(width))));
      const total = wants.reduce((sum, width) => sum + width, 0);
      const least = floors.reduce((sum, width) => sum + width, 0);
      const room = region.clientWidth - total;

      let widths: number[];
      if (room >= 0) {
        // Room to spare: every column keeps what it needs and the rest is shared equally, so each ends the same distance after its content.
        const shared = natural.length - (selectable ? 1 : 0);
        const each = shared > 0 ? room / shared : 0;
        widths = wants.map((width, index) => (fixedFirst(index) ? width : width + each));
      } else if (least <= region.clientWidth) {
        // Not room for everything on one line: long text wraps instead of being cut, each column giving up the same share of what it
        // could do without, so nothing is clipped and the table does not scroll sideways.
        const slack = total - least;
        const keep = slack > 0 ? (region.clientWidth - least) / slack : 0;
        widths = wants.map((width, index) => floors[index] + (width - floors[index]) * keep);
      } else {
        // Even with every long text wrapped the columns are wider than the panel. The long ones — a title with its sub-line, a sentence
        // set to end in an ellipsis — give up the width above a comfortable reading column, the widest giving up most. Only if that is
        // still not enough does the table scroll sideways, by exactly as much as it has to.
        const over = least - region.clientWidth;
        const spare = floors.map((width, index) => (fixedFirst(index) ? 0 : Math.max(0, width - SHRINK_TO)));
        const spareTotal = spare.reduce((sum, value) => sum + value, 0);
        const take = spareTotal > 0 ? Math.min(1, over / spareTotal) : 0;
        widths = floors.map((width, index) => width - spare[index] * take);
      }

      // A column whose text sits against its right edge (amounts, counts) would put all of its spare room in front of its content and none after
      // it, so the gap to the next column's content differed from every other column's. Its share goes behind the content instead, as it does
      // for a column that starts at the left: every column then ends the same distance after what it holds.
      const rightHand = (index: number) => {
        const sample = [cells[index], table.querySelector<HTMLElement>(`tbody tr > :nth-child(${index + 1})`)].filter(Boolean) as HTMLElement[];
        return sample.length > 0 && sample.every((node) => ["right", "end"].includes(getComputedStyle(node).textAlign));
      };
      const spare = widths.map((width, index) => (room >= 0 && !fixedFirst(index) ? Math.max(0, width - wants[index]) : 0));
      const bodyRows = Array.from(table.querySelectorAll<HTMLElement>("tbody > tr"));
      cells.forEach((head, index) => {
        const column = [head, ...bodyRows.map((row) => row.children[index] as HTMLElement | undefined)].filter(Boolean) as HTMLElement[];
        const right = rightHand(index);
        column.forEach((node) => {
          if (!node.hasAttribute("data-equal-pad")) node.setAttribute("data-equal-pad", node.style.paddingRight);
          const original = node.getAttribute("data-equal-pad") ?? "";
          // Back to the padding the cell was drawn with, then this fit's share added to it: a fit never builds on the last one's.
          node.style.paddingRight = original;
          if (right && spare[index] > 0) node.style.paddingRight = `calc(${original || `${parseFloat(getComputedStyle(node).paddingRight) || 0}px`} + ${Math.floor(spare[index] * 100) / 100}px)`;
        });
      });

      if (!usesCols) table.style.tableLayout = "fixed";
      owners.forEach((owner, index) => {
        if (!owner.hasAttribute(mark)) owner.setAttribute(mark, owner.style.width);
        owner.style.width = `${Math.floor(widths[index] * 100) / 100}px`;
      });
      // No narrower than the columns need, and no wider than the panel unless they cannot fit it.
      table.style.minWidth = `${Math.ceil(widths.reduce((sum, width) => sum + width, 0))}px`;

      // Down the table: the same height after every row's content.
      const height = usualHeight(rows);
      if (height) rows.forEach((row) => { if (row.getBoundingClientRect().height <= height * OUTLIER) row.style.height = `${Math.ceil(height)}px`; });
    };

    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    };

    fit();
    // A browser that cannot watch the panel (or a test that has no layout at all) is measured once and left.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(later);
    observer?.observe(region);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, deps);

  return ref;
}
