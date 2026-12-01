/**
 * How a grading band is written for a person.
 *
 * Totals carry two decimals, and a band is stored as "70 to 74.99". Printing that as "70–74" left 74.5 looking like it belonged to no
 * band. A total is graded by the highest band whose lower figure it reaches, so each band runs from its own lower figure to just under
 * the next band's, and the top band to its own upper figure.
 */
const figure = (value: number) => String(Math.round(value * 100) / 100);

export function bandSpan(band: { min: number }, all: ReadonlyArray<{ min: number }>, top: number): string {
  const above = all.map((item) => item.min).filter((min) => min > band.min);
  if (!above.length) return `${figure(band.min)} to ${figure(top)}`;
  return `${figure(band.min)} to under ${figure(Math.min(...above))}`;
}
