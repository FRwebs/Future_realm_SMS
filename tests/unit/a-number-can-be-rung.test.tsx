// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";

import { hasCallableNumber, telHref, withCallLinks } from "@/lib/ui/call-links";

/**
 * A phone number written in the app's own text is something to ring, not something to read off the
 * screen and type into the dialler (MO-046). The rule has to be narrow: the same pages carry
 * invoice references, admission numbers, amounts and dates, and turning one of those into a dial
 * link is worse than leaving the number alone.
 */
describe("a number in the app's own text", () => {
  it("rings the school from the safeguarding line", () => {
    render(<p>{withCallLinks("If a child is in danger now, call the school on 08030000201.")}</p>);
    const link = screen.getByRole("link", { name: "08030000201" });
    expect(link).toHaveAttribute("href", "tel:08030000201");
    // The sentence around it is kept whole.
    expect(screen.getByText(/If a child is in danger now/)).toHaveTextContent(
      "If a child is in danger now, call the school on 08030000201.",
    );
  });

  it("rings a number written in groups, and dials it without the spaces", () => {
    render(<p>{withCallLinks("Reach the bursary on 0803 000 0201 or +234 803 000 0202.")}</p>);
    expect(screen.getByRole("link", { name: "0803 000 0201" })).toHaveAttribute("href", "tel:08030000201");
    expect(screen.getByRole("link", { name: "+234 803 000 0202" })).toHaveAttribute("href", "tel:+2348030000202");
  });

  it("leaves references, amounts and dates alone", () => {
    for (const text of [
      "invoice FR-INV-2026-0003 · 30 students × ₦900 + VAT",
      "Receipt RCT-2026-001 recorded on 3 Apr",
      "GFC/25/0001",
      "₦160,000 of ₦250,000 paid",
      "Admission 2026/0184",
    ]) {
      expect(hasCallableNumber(text)).toBe(false);
      const { container, unmount } = render(<p>{withCallLinks(text)}</p>);
      expect(container.querySelectorAll("a")).toHaveLength(0);
      unmount();
    }
  });

  it("hands back the text itself when there is no number in it", () => {
    expect(withCallLinks("Contact details only.")).toBe("Contact details only.");
    expect(withCallLinks(undefined)).toBeNull();
  });

  it("keeps only the digits and a leading + in what it dials", () => {
    expect(telHref("0803-000-0201")).toBe("tel:08030000201");
    expect(telHref("+234 (803) 000 0201")).toBe("tel:+2348030000201");
  });
});
