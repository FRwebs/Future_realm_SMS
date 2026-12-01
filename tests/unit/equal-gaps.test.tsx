// @vitest-environment jsdom
import { render } from "@testing-library/react";

import { EqualTable } from "@/components/ui/equal-table";

/**
 * jsdom draws nothing, so the geometry is supplied: each header cell says how wide it is on one line ("wide") and with its text wrapped
 * ("narrow"), each body row how tall it is, and the panel how wide it is.
 */
const original = {
  rect: Element.prototype.getBoundingClientRect,
  clientWidth: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth"),
  offsetParent: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent"),
};

beforeAll(() => {
  Element.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const table = this.closest("table");
    const narrow = table?.style.width === "1px";
    const width = this.tagName === "TH" ? Number(this.dataset[narrow ? "narrow" : "wide"] ?? 0) : 0;
    const height = this.tagName === "TR" && this.parentElement?.tagName === "TBODY" ? Number(this.dataset.h ?? 0) : 0;
    return { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  };
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get(this: HTMLElement) { return Number(this.dataset.panel ?? 0); } });
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get() { return document.body; } });
});

afterAll(() => {
  Element.prototype.getBoundingClientRect = original.rect;
  if (original.clientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", original.clientWidth);
  if (original.offsetParent) Object.defineProperty(HTMLElement.prototype, "offsetParent", original.offsetParent);
});

function table(panel: number, columns: Array<[number, number]>, rowHeights: number[]) {
  return render(
    <div data-panel={panel}>
      <EqualTable>
        <colgroup>{columns.map((_, index) => <col key={index} />)}</colgroup>
        <thead>
          <tr>{columns.map(([wide, narrow], index) => <th key={index} data-wide={wide} data-narrow={narrow}>H{index}</th>)}</tr>
        </thead>
        <tbody>
          {rowHeights.map((height, row) => (
            <tr key={row} data-h={height}>{columns.map((_, index) => <td key={index}>c</td>)}</tr>
          ))}
        </tbody>
      </EqualTable>
    </div>,
  );
}

const widthsOf = (container: HTMLElement) => Array.from(container.querySelectorAll("col")).map((col) => Number.parseFloat(col.style.width));

describe("a table's spacing", () => {
  it("shares the room left over equally, so every column ends the same distance after its content", () => {
    const { container } = table(600, [[100, 40], [200, 40], [100, 40]], [50]);
    const widths = widthsOf(container);
    expect(widths[1] - 200).toBeCloseTo(widths[0] - 100, 1);
    expect(widths[2] - 100).toBeCloseTo(widths[0] - 100, 1);
    expect(widths.reduce((sum, width) => sum + width, 0)).toBeCloseTo(600, 0);
  });

  it("wraps long text rather than cutting it when everything cannot fit on one line", () => {
    const { container } = table(300, [[200, 60], [200, 60], [100, 100]], [50]);
    const widths = widthsOf(container);
    expect(widths.reduce((sum, width) => sum + width, 0)).toBeCloseTo(300, 0);
    // The two wrappable columns give up the same share of what they could spare; the one that cannot wrap keeps its width.
    expect(widths[2]).toBeCloseTo(100, 0);
    expect(widths[0]).toBeCloseTo(widths[1], 1);
    expect(widths[0]).toBeGreaterThanOrEqual(60);
  });

  it("makes every row as tall as the usual one, so the gap after each row's content is the same", () => {
    const { container } = table(600, [[100, 40], [100, 40]], [50, 75, 75, 75, 50]);
    const heights = Array.from(container.querySelectorAll("tbody tr")).map((row) => (row as HTMLElement).style.height);
    expect(new Set(heights)).toEqual(new Set(["75px"]));
  });

  it("does not let one paragraph of a row set the height of the rest", () => {
    const { container } = table(600, [[100, 40], [100, 40]], [60, 60, 60, 60, 300]);
    const heights = Array.from(container.querySelectorAll("tbody tr")).map((row) => (row as HTMLElement).style.height);
    expect(heights.slice(0, 4)).toEqual(["60px", "60px", "60px", "60px"]);
    expect(heights[4]).toBe("");
  });
});
