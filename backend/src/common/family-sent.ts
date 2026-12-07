/**
 * What a family was sent, one line per message whatever carried it. A copy that has not arrived says so: a queued text is not a delivered
 * one, and a portal message to somebody who has never signed in has not been seen.
 */
type Row = { title: string; body: string; sentAt: Date | null; channel: string; status?: string; userId?: string | null };

const NAMES: Record<string, string> = { IN_APP: "In-app", SMS: "SMS", EMAIL: "Email", WHATSAPP: "WhatsApp" };

export function sentToFamily(inApp: Row[], carried: Row[], signedIn: ReadonlySet<string>) {
  const messages = new Map<string, Row[]>();
  for (const row of [...inApp, ...carried]) {
    const key = `${row.title}\n${row.body}`;
    messages.set(key, [...(messages.get(key) ?? []), row]);
  }
  return Array.from(messages.values()).map((rows) => {
    const state = (row: Row) => {
      if (row.channel === "IN_APP") return signedIn.has(row.userId ?? "") ? "sent" : "unseen";
      return row.status === "SENT" || row.status === "READ" ? "sent" : row.status === "FAILED" ? "failed" : "waiting";
    };
    const SAYS = { sent: "", unseen: " (never signed in)", failed: " failed", waiting: " waiting to send" } as const;
    const how = Array.from(new Set(rows.map((row) => `${NAMES[row.channel] ?? row.channel}${SAYS[state(row)]}`))).join(" · ");
    const states = new Set(rows.map(state));
    const pill = states.has("sent") ? "Delivered" : states.has("waiting") ? "Waiting to send" : states.has("unseen") ? "Waiting to be seen" : "Not reached";
    return { title: rows[0].title, body: rows[0].body, at: rows[0].sentAt as Date, how, pill };
  });
}
