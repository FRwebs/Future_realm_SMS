import { Fragment, type ReactNode } from "react";

/**
 * A phone number written in the app's own text, turned into something a thumb can ring.
 *
 * Numbers reach a parent or a teacher inside ordinary sentences — "If a child is in danger now,
 * call the school on 08030000201" — and as the value of a fact on a guardian's card. On a phone
 * those were plain text: the number had to be read, remembered and typed into the dialler, which
 * is the wrong thing to ask of somebody whose child is in danger (MO-046).
 *
 * The match is deliberately narrow. A loose "run of digits" rule turns invoice references
 * (FR-INV-2026-0003), admission numbers, amounts and dates into dial links, which is worse than
 * leaving the number alone — so only the two shapes this school system actually stores are
 * recognised: a Nigerian national number (0 and ten digits) and an international one written
 * with its +. Spaces and hyphens between the groups are allowed; the href keeps only the digits
 * and the leading +, which is what `tel:` wants.
 */
const NUMBER = /(\+\d{1,3}[\s-]?\d{2,4}[\s-]?\d{3}[\s-]?\d{3,4}|\b0\d{3}[\s-]?\d{3}[\s-]?\d{4}\b)/g;

/** The href for a number as written: digits only, keeping a leading +. */
export function telHref(written: string): string {
  const kept = written.replace(/[^\d+]/g, "");
  return `tel:${kept.startsWith("+") ? `+${kept.slice(1).replace(/\+/g, "")}` : kept}`;
}

/** True when this text holds a number worth offering to call. */
export function hasCallableNumber(text: string): boolean {
  NUMBER.lastIndex = 0;
  return NUMBER.test(text);
}

/**
 * The same text, with every phone number in it a call link.
 *
 * Returns the string itself when there is no number in it, so a caller can hand this straight to
 * JSX without paying for a wrapper on the overwhelming majority of lines that hold no number.
 */
export function withCallLinks(text: string | null | undefined): ReactNode {
  if (!text) return text ?? null;
  const parts = text.split(NUMBER);
  if (parts.length === 1) return text;
  return parts.map((part, index) =>
    // split() with one capturing group puts the matches at the odd indexes.
    index % 2 === 1 ? (
      <a
        key={index}
        href={telHref(part)}
        className="font-semibold underline decoration-[#12796A]/40 underline-offset-[3px] hover:decoration-[#12796A]"
        style={{ color: "#12796A" }}
      >
        {part}
      </a>
    ) : (
      <Fragment key={index}>{part}</Fragment>
    ),
  );
}
