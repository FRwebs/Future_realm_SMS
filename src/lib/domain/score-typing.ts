/**
 * What a mark cell holds after a keystroke or a paste. Nothing typed is ever read as a different mark: a comma is a decimal point, a
 * long dash is a minus, and anything else stays in the box to be marked wrong rather than being dropped. A on its own means absent.
 */
const DASHES = /[‐-―−﹘﹣－]/g;
const COMMAS = /[,٫，]/g;

export function typedMark(raw: string, held: string, deleting = false): string {
  let text = raw.trim();
  if (held === "ABS" && text !== "ABS") {
    // ABS is one thing, not three letters: erasing any of it empties the cell, and a key typed beside it replaces it.
    if (deleting) return "";
    if (text.length > 3) text = ["a", "b", "s"].reduce((rest, letter) => rest.replace(new RegExp(letter, "i"), ""), text);
  }
  if (/^a(bs?)?$/i.test(text)) return "ABS";
  return text.replace(DASHES, "-").replace(COMMAS, ".").slice(0, 12);
}

/** Whether the change that produced this value was an erasure. */
export const isErasure = (event: { nativeEvent: Event }): boolean => String((event.nativeEvent as InputEvent).inputType ?? "").startsWith("delete");
