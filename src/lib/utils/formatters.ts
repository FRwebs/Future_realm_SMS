import { formatDay } from "@/lib/date-format";
export function formatCurrency(value: number, currency = "NGN") {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency,
    maximumFractionDigits: 2
  }).format(value);
}

export function formatCompactCurrency(value: number, currency = "NGN") {
  return new Intl.NumberFormat("en-NG", {
    style: "currency",
    currency,
    notation: "compact",
    maximumFractionDigits: 1
  }).format(value);
}

export function formatDate(value: string | Date) {
  return formatDay(typeof value === "string" ? new Date(value) : value, {
    year: "numeric",
    month: "short",
    day: "numeric"
  }, "en-NG");
}

/** A day and the time on the platform's own clock (Africa/Lagos), so events on one day can be put in order. */
export function formatDateTime(value: string | Date) {
  return formatDay(typeof value === "string" ? new Date(value) : value, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }, "en-NG");
}

/** Where a request came from, as far as the address alone says: a private or loopback address is the platform's own network. */
export function addressPlace(address?: string | null): string | null {
  if (!address) return null;
  const ip = address.replace(/^::ffff:/, "");
  if (ip === "::1" || ip === "127.0.0.1" || /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip) || /^f[cd][0-9a-f]{2}:/i.test(ip)) return "Local network";
  return null;
}

export function formatPercentage(value: number) {
  return `${value.toFixed(1)}%`;
}
