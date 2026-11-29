/**
 * Children who share a name. A full name is not an identity — Muhammad Sani or Aisha Ibrahim can sit in the same class — so wherever a
 * mark is entered against a name, the admission number is shown and a namesake is flagged, so a mark cannot land on the wrong child unseen.
 */
const key = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

/** The names (normalised) that more than one child on the list carries. */
export function namesakesOf(names: string[]): Set<string> {
  const seen = new Set<string>();
  const twins = new Set<string>();
  for (const name of names) {
    const k = key(name);
    if (seen.has(k)) twins.add(k);
    seen.add(k);
  }
  return twins;
}

export const isNamesake = (twins: Set<string>, name: string) => twins.has(key(name));
