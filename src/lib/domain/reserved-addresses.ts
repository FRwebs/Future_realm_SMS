/**
 * Web address words no school may hold (BRD M2.10.1): the platform's own, and each country's regulators and exam bodies.
 * The platform's words are refused anywhere inside an address, as they always have been. A regulator's initials are short,
 * so they are refused only as a whole part of an address — "tsc" is refused in "tsc-nairobi", not in "kitsch-academy".
 */
export const PLATFORM_WORDS = ["admin", "administrator", "superadmin", "api", "www", "app", "system", "support", "help", "billing", "waec", "neco", "jamb", "nabteb", "moe", "ministry", "futurerealm", "future-realm"] as const;

/** Other school-software companies' names: refused anywhere inside an address, so no school can pass as one of them (BA-075). */
export const COMPETITOR_WORDS = ["flexisaf", "edves", "sabischool"] as const;

/** Words no school address may carry. Short, so refused only as a whole part: "idiot-academy" is refused, a longer word that merely contains one is not. */
export const OFFENSIVE_WORDS = ["idiot", "stupid", "fuck", "shit", "bitch", "bastard", "asshole"] as const;

export const COUNTRY_WORDS: Record<string, readonly string[]> = {
  Nigeria: ["ubec", "subeb", "nerdc", "nuc", "trcn", "nbte"],
  Ghana: ["ges", "nacca", "ctvet", "nasia"],
  Kenya: ["knec", "kicd", "tsc", "kuccps"],
  "South Africa": ["umalusi", "sace", "dbe", "saqa"],
  Rwanda: ["reb", "nesa", "mineduc"],
  "United Kingdom": ["ofsted", "ofqual", "dfe", "estyn"]
};

/** Whether an address uses a reserved word. Without a country, every country's words are refused. */
export function usesReservedWord(address: string, country?: string | null): boolean {
  if (PLATFORM_WORDS.some((word) => address.includes(word)) || COMPETITOR_WORDS.some((word) => address.includes(word))) return true;
  const words = country && COUNTRY_WORDS[country] ? COUNTRY_WORDS[country] : Object.values(COUNTRY_WORDS).flat();
  const parts = new Set(address.split("-"));
  return [...OFFENSIVE_WORDS, ...words].some((word) => parts.has(word));
}

/** Every word as a registry entry: what it is, why it is held back, and where it applies. */
export function reservedEntries() {
  const regulators = new Set(["waec", "neco", "jamb", "nabteb", "moe", "ministry"]);
  return [
    ...PLATFORM_WORDS.map((word) => ({ address: word, state: regulators.has(word) ? "BLOCKED" : "RESERVED", countryScope: "All countries", reservedReason: regulators.has(word) ? "Exam body or education ministry" : "Used by the platform itself" })),
    ...COMPETITOR_WORDS.map((word) => ({ address: word, state: "BLOCKED", countryScope: "All countries", reservedReason: "Another school-software company's name" })),
    ...OFFENSIVE_WORDS.map((word) => ({ address: word, state: "BLOCKED", countryScope: "All countries", reservedReason: "Offensive word" })),
    ...Object.entries(COUNTRY_WORDS).flatMap(([country, words]) => words.map((word) => ({ address: word, state: "BLOCKED", countryScope: country, reservedReason: "Regulator or exam body" })))
  ];
}

/** The one rule for a school's web address, worded the same on every screen. */
export const ADDRESS_MIN = 3;
export const ADDRESS_MAX = 30;
export const ADDRESS_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const ADDRESS_RULE = `${ADDRESS_MIN} to ${ADDRESS_MAX} characters: lowercase letters, numbers and single hyphens between them.`;

/**
 * What is wrong with an address as typed, in a sentence a person can act on, or null when its shape and words are fine.
 * Whether somebody already holds it is the registry's to say.
 */
export function addressProblem(raw: string, country?: string | null): string | null {
  const address = raw.trim().toLowerCase();
  if (!address) return null;
  const odd = Array.from(new Set(address.replace(/[a-z0-9-]/g, "").split(""))).filter((c) => c.trim());
  if (odd.length) return `${odd.map((c) => `"${c}"`).join(" ")} cannot be used in a web address. ${ADDRESS_RULE}`;
  if (/\s/.test(address)) return `A web address cannot have spaces. ${ADDRESS_RULE}`;
  if (address.length < ADDRESS_MIN) return `Too short. ${ADDRESS_RULE}`;
  if (address.length > ADDRESS_MAX) return `Too long. ${ADDRESS_RULE}`;
  if (!ADDRESS_PATTERN.test(address)) return `A hyphen cannot start or end the address or be doubled. ${ADDRESS_RULE}`;
  if (usesReservedWord(address, country)) return "That word is reserved or blocked. Choose another.";
  return null;
}
