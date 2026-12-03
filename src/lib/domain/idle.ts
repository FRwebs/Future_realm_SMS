/** The idle limit a school may choose: between fifteen minutes and an hour. Anything else, or nothing, is read into that range. */
export const IDLE_CHOICES = ["15 minutes", "30 minutes", "45 minutes", "60 minutes"];
export const DEFAULT_IDLE_MINUTES = 30;

export function idleMinutesFrom(words: string | null | undefined): number {
  const said = (words ?? "").toLowerCase();
  const figure = Number.parseInt(said, 10);
  if (!Number.isFinite(figure)) return DEFAULT_IDLE_MINUTES;
  const minutes = said.includes("hour") ? figure * 60 : figure;
  return Math.min(60, Math.max(15, minutes));
}
