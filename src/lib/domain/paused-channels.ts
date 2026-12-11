/** One sentence for a school about the channels that cannot send for want of a provider, or null when all can. */
export function pausedChannelsNote(connected: { email: boolean; sms: boolean; whatsapp: boolean }): string | null {
  const paused = [!connected.email && "email", !connected.sms && "SMS", !connected.whatsapp && "WhatsApp"].filter((name): name is string => Boolean(name));
  if (!paused.length) return null;
  const list = paused.length === 1 ? paused[0] : `${paused.slice(0, -1).join(", ")} and ${paused[paused.length - 1]}`;
  return `${list[0].toUpperCase()}${list.slice(1)} ${paused.length === 1 ? "is" : "are"} paused for now, so messages on ${paused.length === 1 ? "that channel" : "those channels"} are not being delivered.`;
}
