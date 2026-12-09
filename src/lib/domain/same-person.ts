/** Whether two written names are plainly the same person: titles and order aside, every word of the shorter one is in the other. */
const TITLES = new Set(["mr", "mrs", "ms", "miss", "dr", "prof", "chief", "alhaji", "alhaja", "mallam", "pastor", "rev", "engr", "barr", "hon", "sir", "lady"]);

const words = (name: string) => name.toLowerCase().split(/[\s.,]+/).filter((word) => word && !TITLES.has(word));

export function samePerson(one: string, other: string): boolean {
  const [short, long] = [words(one), words(other)].sort((a, b) => a.length - b.length);
  return short!.length >= 2 && short!.every((word) => long!.includes(word));
}
