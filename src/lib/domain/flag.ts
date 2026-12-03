import { z } from "zod";

/** The words a form or an address sends for "no". Anything else that is present reads as yes, as it always has. */
const NO = new Set(["", "false", "no", "off", "0"]);

/**
 * A yes-or-no field that may arrive as text. `z.coerce.boolean()` asks only whether there is something there, so the word "false" —
 * which is what a form's "No" sends — was read as yes: a fee marked paid was saved as waived, and every concern as urgent.
 */
export const flag = () => z.preprocess((value) => (typeof value === "string" ? !NO.has(value.trim().toLowerCase()) : Boolean(value)), z.boolean());
