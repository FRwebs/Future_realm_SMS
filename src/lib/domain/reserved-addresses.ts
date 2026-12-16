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
