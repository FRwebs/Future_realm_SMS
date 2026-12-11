/**
 * When a message goes. Compose offers three answers — inside the contact window, at once, or on a date and time — and this is where each
 * becomes a moment. School times are West Africa Time (+01:00), the same zone the policy's contact window is written in.
 */
const WAT = 60 * 60 * 1000;

export type SendChoice = { sendWhen?: string; sendOn?: string; sendAt?: string; channel: string };
export type ContactWindow = { opens: string; closes: string };

/** The moment a send must wait for, or null when it goes now. Throws, in words, when the choice cannot be used. */
export function sendTime(choice: SendChoice, window: ContactWindow, now = new Date()): Date | null {
  const when = choice.sendWhen ?? "";
  if (when.startsWith("Schedule")) {
    if (!choice.sendOn || !choice.sendAt) throw new Error("Say the date and the time it should go.");
    const at = new Date(`${choice.sendOn}T${choice.sendAt.slice(0, 5)}:00+01:00`);
    if (Number.isNaN(at.getTime())) throw new Error("That date and time cannot be read. Choose them again.");
    if (at.getTime() <= now.getTime()) throw new Error("That time has already passed. Choose a later one, or send it now.");
    return at;
  }
  // The window is a rule about reaching somebody's phone; a notice in the app or an email waits for nobody.
  if (!when.startsWith("Inside the contact window") || (choice.channel !== "SMS" && choice.channel !== "WHATSAPP")) return null;
  const local = new Date(now.getTime() + WAT).toISOString();
  const clock = local.slice(11, 16);
  if (clock >= window.opens && clock < window.closes) return null;
  const today = new Date(`${local.slice(0, 10)}T${window.opens}:00+01:00`);
  return clock < window.opens ? today : new Date(today.getTime() + 24 * 60 * 60 * 1000);
}

/** "Fri 11 Dec, 07:00 WAT". */
export function watMoment(at: Date): string {
  const local = new Date(at.getTime() + WAT);
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][local.getUTCDay()];
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][local.getUTCMonth()];
  return `${day} ${local.getUTCDate()} ${month}, ${local.toISOString().slice(11, 16)} WAT`;
}
