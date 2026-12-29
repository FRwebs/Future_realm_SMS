// @vitest-environment jsdom
import { render } from "@testing-library/react";

import { useShowSelected } from "@/lib/ui/show-selected";

/**
 * A sideways-scrolling strip always drew from its left edge, so a phone opening a page whose tab
 * sits fourth along showed a row in which nothing looked selected at all (MO-009).
 *
 * jsdom lays nothing out, so the geometry is supplied: the strip is 200px of a 600px scroll width
 * and each chip says where it sits, measured from the strip's own left edge and shifted by
 * whatever the strip has been scrolled to.
 */
const original = {
  rect: Element.prototype.getBoundingClientRect,
  clientWidth: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth"),
  scrollWidth: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollWidth"),
};

const STRIP = 200;

beforeAll(() => {
  Element.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const strip = this.dataset.strip !== undefined;
    const box = this.closest<HTMLElement>("[data-strip]");
    const left = strip ? 0 : Number(this.dataset.at ?? 0) - (box?.scrollLeft ?? 0);
    const width = strip ? STRIP : Number(this.dataset.w ?? 0);
    return { width, height: 40, top: 0, left, right: left + width, bottom: 40, x: left, y: 0, toJSON: () => ({}) } as DOMRect;
  };
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) { return this.dataset.strip !== undefined ? STRIP : Number(this.dataset.w ?? 0); },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) { return this.dataset.strip !== undefined ? Number(this.dataset.scrollw ?? STRIP) : 0; },
  });
  // jsdom has no scrolling at all, so scrollBy is kept by hand.
  HTMLElement.prototype.scrollBy = function (this: HTMLElement, options?: ScrollToOptions | number) {
    const by = typeof options === "number" ? options : (options?.left ?? 0);
    this.scrollLeft += by;
  };
});

afterAll(() => {
  Element.prototype.getBoundingClientRect = original.rect;
  if (original.clientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", original.clientWidth);
  if (original.scrollWidth) Object.defineProperty(HTMLElement.prototype, "scrollWidth", original.scrollWidth);
});

/** A parent's child strip: the family, then three children, 140px each. */
function Strip({ chosen, scrollWidth = 600 }: { chosen: string; scrollWidth?: number }) {
  const strip = useShowSelected<HTMLDivElement>(chosen);
  const chips = ["All", "Chidinma", "Tobi", "Amaka"];
  return (
    <div ref={strip} data-strip="" data-scrollw={scrollWidth}>
      {chips.map((name, index) => (
        <a
          key={name}
          href={`?child=${name}`}
          data-at={index * 150}
          data-w={140}
          aria-current={name === chosen ? "true" : undefined}
        >
          {name}
        </a>
      ))}
    </div>
  );
}

describe("a strip that scrolls sideways", () => {
  it("opens on the child whose page is being read, not from its left edge", () => {
    const { container } = render(<Strip chosen="Tobi" />);
    const strip = container.querySelector<HTMLElement>("[data-strip]")!;
    // Tobi sits at 300px in a 200px strip, so he was off the right-hand side entirely.
    expect(strip.scrollLeft).toBeGreaterThan(0);
    const tobi = strip.querySelector<HTMLElement>('[aria-current="true"]')!.getBoundingClientRect();
    expect(tobi.left).toBeGreaterThanOrEqual(0);
    expect(tobi.right).toBeLessThanOrEqual(STRIP);
  });

  it("leaves a selection that is already in view where it is", () => {
    const { container } = render(<Strip chosen="All" />);
    expect(container.querySelector<HTMLElement>("[data-strip]")!.scrollLeft).toBe(0);
  });

  it("does nothing to a strip that has nothing to scroll", () => {
    const { container } = render(<Strip chosen="Amaka" scrollWidth={STRIP} />);
    expect(container.querySelector<HTMLElement>("[data-strip]")!.scrollLeft).toBe(0);
  });

  it("follows the selection when it moves", () => {
    const { container, rerender } = render(<Strip chosen="All" />);
    const strip = container.querySelector<HTMLElement>("[data-strip]")!;
    expect(strip.scrollLeft).toBe(0);
    rerender(<Strip chosen="Amaka" />);
    expect(strip.scrollLeft).toBeGreaterThan(0);
  });
});
