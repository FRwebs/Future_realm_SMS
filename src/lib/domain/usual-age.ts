/**
 * The age a child usually is in a class, read off the class's name, so a date of birth that cannot belong to it can be questioned. A class
 * whose name does not say (a school's own naming) has no usual age, and is never questioned.
 */
export function usualAge(level: string): number | null {
  const text = level.toLowerCase();
  const number = (pattern: RegExp) => { const found = text.match(pattern); return found ? Number(found[1]) : null; };
  const nursery = number(/nursery\s*(\d)/);
  if (nursery !== null) return 2 + nursery;
  const primary = number(/(?:primary|basic)\s*(\d)/);
  if (primary !== null) return 5 + primary;
  const junior = number(/(?:jss|js)\s*(\d)/);
  if (junior !== null) return 11 + junior;
  const senior = number(/(?:sss|ss)\s*(\d)/);
  if (senior !== null) return 14 + senior;
  return null;
}

/** The years a child may be either side of the usual age before it is worth asking: late starters and early finishers are common. */
export const AGE_MARGIN = 3;

/** Why this age does not fit this class, in words — or null when it does, or when the class does not say. */
export function ageFitProblem(name: string, level: string, age: number): string | null {
  const usual = usualAge(level);
  if (usual === null || Math.abs(age - usual) <= AGE_MARGIN) return null;
  return `${name} is ${age}, and children in ${level} are usually ${Math.max(1, usual - AGE_MARGIN)} to ${usual + AGE_MARGIN} (most start at ${usual}).`;
}
