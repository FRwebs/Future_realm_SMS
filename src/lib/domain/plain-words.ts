/** Turns the codes and field names the system stores into the words a person reads. Used by the Back Office logs and profiles. */

const ACRONYMS: Record<string, string> = { id: "ID", ids: "IDs", mfa: "MFA", dpa: "DPA", api: "API", sms: "SMS", ngo: "NGO", url: "URL", ip: "IP", csv: "CSV", cbt: "CBT", sso: "SSO" };

/** "StaffProfile", "staffProfiles", "id_cards" and "GRACE_PERIOD" all read as ordinary sentence-case words. */
export function plainWords(code: string): string {
  const words = code
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_.-]+/)
    .filter(Boolean)
    .map((word) => ACRONYMS[word.toLowerCase()] ?? word.toLowerCase());
  const line = words.join(" ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}

const looksLikeId = (value: string) => /^c[a-z0-9]{20,}$/.test(value) || /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(value);

/** A browser's identification string as the two things a reader wants from it. */
function browserName(agent: string): string {
  const browser = /Edg\//.test(agent) ? "Edge" : /Firefox\//.test(agent) ? "Firefox" : /Chrome\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "Browser";
  const system = /iPhone|iPad/.test(agent) ? "iOS" : /Android/.test(agent) ? "Android" : /Mac OS X/.test(agent) ? "Mac" : /Windows/.test(agent) ? "Windows" : /Linux/.test(agent) ? "Linux" : "";
  return system ? `${browser} on ${system}` : browser;
}

function plainScalar(value: unknown): string {
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value !== "string") return String(value);
  if (value.startsWith("Mozilla/")) return browserName(value);
  if (/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$|^[A-Z]{4,}$/.test(value)) return plainWords(value).toLowerCase();
  if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return value.slice(0, 10);
  return value;
}

/**
 * A stored record as one line of plain words: "Reason: duplicate · Status: grace period". Internal identifiers say nothing to a
 * reader and are left out; the whole record is still in the CSV export.
 */
export function plainRecord(value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  if (Array.isArray(value)) {
    if (!value.length) return "";
    return value.every((item) => typeof item !== "object") ? value.map(plainScalar).join(", ") : `${value.length} items`;
  }
  if (typeof value !== "object") return plainScalar(value);
  return Object.entries(value as Record<string, unknown>)
    .filter(([key, item]) => item !== null && item !== undefined && item !== "" && !/(^id$|Id$|Ids$)/.test(key) && !(typeof item === "string" && looksLikeId(item)))
    .map(([key, item]) => {
      const text = typeof item === "object" ? plainRecord(item) : plainScalar(item);
      return text ? `${plainWords(key)}: ${text}` : "";
    })
    .filter(Boolean)
    .join(" · ");
}
