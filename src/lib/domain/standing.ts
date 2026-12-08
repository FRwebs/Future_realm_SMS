/**
 * How one child's subject total reads against the class. One band, the same distance either side, used by every screen that says it: a
 * mark or two from the average is neither above nor below.
 */
export const AROUND_BAND = 2;
export const WELL_BEYOND = 8;

export const STANDINGS = ["Well above the class", "Above the class", "Around the class", "Below the class", "Well below the class"] as const;

export function standingOf(score: number, classAverage: number): (typeof STANDINGS)[number] {
  // The average is shown to one decimal place, so the distance is read to one too: 67 against 69.0 is two marks, not 2.0000001.
  const gap = Math.round((score - classAverage) * 10) / 10;
  if (gap >= WELL_BEYOND) return "Well above the class";
  if (gap > AROUND_BAND) return "Above the class";
  if (gap >= -AROUND_BAND) return "Around the class";
  return gap > -WELL_BEYOND ? "Below the class" : "Well below the class";
}
