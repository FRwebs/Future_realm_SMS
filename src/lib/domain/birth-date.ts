/** Why a date of birth cannot be right, in words — a day in the future, or an age outside what the form accepts. */
export function birthDateProblem(value: string, age: { min: number; max: number }, now = new Date()): string | null {
  if (!value) return null;
  const born = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(born.getTime())) return "Give a real date of birth.";
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (born.getTime() > day.getTime()) return "A date of birth cannot be in the future.";
  let years = day.getUTCFullYear() - born.getUTCFullYear();
  if (day.getUTCMonth() < born.getUTCMonth() || (day.getUTCMonth() === born.getUTCMonth() && day.getUTCDate() < born.getUTCDate())) years -= 1;
  if (years < age.min) return `That makes the child under ${age.min} — check the date of birth.`;
  if (years > age.max) return `That makes the child over ${age.max} — check the date of birth.`;
  return null;
}
