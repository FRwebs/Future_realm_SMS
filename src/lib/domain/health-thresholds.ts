/**
 * The levels at which a platform health figure turns from healthy to a warning to critical. One table, read by the
 * Command Center, by Infrastructure › Health and by the code that raises the alerts, so a figure can never be
 * "Healthy" on one screen and "Critical" on another, and the thresholds printed beside it are the ones applied.
 */
export type HealthLevel = "HEALTHY" | "WARNING" | "CRITICAL" | "NOT_MEASURED";

export const HEALTH_THRESHOLDS = {
  /** Share of requests that did not fail on the server, in percent. Lower is worse. */
  apiUptime: { warnBelow: 99.5, criticalBelow: 99 },
  /** Average time to answer a request, in milliseconds. */
  responseMs: { warnAbove: 1500, criticalAbove: 3000 },
  /** Offline records the server refused or lost, as a share of the queue, in percent. */
  syncFailureRate: { warnAbove: 5, criticalAbove: 15 },
  /** Messages that failed, as a share of those attempted, in percent. */
  deliveryFailure: {
    EMAIL: { warnAbove: 3, criticalAbove: 10 },
    SMS: { warnAbove: 3, criticalAbove: 10 },
    WHATSAPP: { warnAbove: 5, criticalAbove: 15 }
  },
  /** Server load, in percent of its cores. */
  cpuPercent: { warnAbove: 70, criticalAbove: 85 },
  /** A round trip to the database, in milliseconds. */
  dbPingMs: { warnAbove: 250, criticalAbove: 1000 },
  /** The 75th-percentile page load on a slow connection, in milliseconds. */
  pageLoadMs: { warnAbove: 3000, criticalAbove: 6000 },
  /** Open alerts that point at Infrastructure. */
  infrastructureAlerts: { warnAtLeast: 1, criticalAtLeast: 3 }
} as const;

export function levelAbove(value: number | null | undefined, warnAbove: number, criticalAbove: number): HealthLevel {
  if (value === null || value === undefined || Number.isNaN(value)) return "NOT_MEASURED";
  return value > criticalAbove ? "CRITICAL" : value > warnAbove ? "WARNING" : "HEALTHY";
}

export function levelBelow(value: number | null | undefined, warnBelow: number, criticalBelow: number): HealthLevel {
  if (value === null || value === undefined || Number.isNaN(value)) return "NOT_MEASURED";
  return value < criticalBelow ? "CRITICAL" : value < warnBelow ? "WARNING" : "HEALTHY";
}

export const uptimeLevel = (percent: number | null | undefined) => levelBelow(percent, HEALTH_THRESHOLDS.apiUptime.warnBelow, HEALTH_THRESHOLDS.apiUptime.criticalBelow);
export const responseLevel = (ms: number | null | undefined) => levelAbove(ms, HEALTH_THRESHOLDS.responseMs.warnAbove, HEALTH_THRESHOLDS.responseMs.criticalAbove);
export const syncFailureLevel = (percent: number | null | undefined) => levelAbove(percent, HEALTH_THRESHOLDS.syncFailureRate.warnAbove, HEALTH_THRESHOLDS.syncFailureRate.criticalAbove);
export const deliveryFailureLevel = (channel: keyof typeof HEALTH_THRESHOLDS.deliveryFailure, percent: number | null | undefined) =>
  levelAbove(percent, HEALTH_THRESHOLDS.deliveryFailure[channel].warnAbove, HEALTH_THRESHOLDS.deliveryFailure[channel].criticalAbove);
export const cpuLevel = (percent: number | null | undefined) => levelAbove(percent, HEALTH_THRESHOLDS.cpuPercent.warnAbove, HEALTH_THRESHOLDS.cpuPercent.criticalAbove);
export const dbPingLevel = (ms: number | null | undefined) => levelAbove(ms, HEALTH_THRESHOLDS.dbPingMs.warnAbove, HEALTH_THRESHOLDS.dbPingMs.criticalAbove);
export const pageLoadLevel = (ms: number | null | undefined) => levelAbove(ms, HEALTH_THRESHOLDS.pageLoadMs.warnAbove, HEALTH_THRESHOLDS.pageLoadMs.criticalAbove);
export const infrastructureAlertLevel = (count: number) =>
  count >= HEALTH_THRESHOLDS.infrastructureAlerts.criticalAtLeast ? "CRITICAL" : count >= HEALTH_THRESHOLDS.infrastructureAlerts.warnAtLeast ? "WARNING" : "HEALTHY";

/** The threshold wording printed beside a figure: "warning above 1.5s, critical above 3s". */
export const seconds = (ms: number) => `${ms / 1000}s`;
