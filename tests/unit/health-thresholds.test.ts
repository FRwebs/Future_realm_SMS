import { describe, expect, it } from "vitest";

import { HEALTH_THRESHOLDS, cpuLevel, dbPingLevel, deliveryFailureLevel, infrastructureAlertLevel, pageLoadLevel, responseLevel, syncFailureLevel, uptimeLevel } from "../../src/lib/domain/health-thresholds";

describe("health thresholds", () => {
  it("reads uptime against the printed 99.5% and 99% lines", () => {
    expect(uptimeLevel(99.9)).toBe("HEALTHY");
    expect(uptimeLevel(99.5)).toBe("HEALTHY");
    expect(uptimeLevel(99.4)).toBe("WARNING");
    expect(uptimeLevel(98.9)).toBe("CRITICAL");
  });

  it("says a figure nobody measured is not measured, never healthy", () => {
    for (const level of [uptimeLevel(null), responseLevel(undefined), syncFailureLevel(Number.NaN), pageLoadLevel(null), dbPingLevel(null), cpuLevel(null)]) expect(level).toBe("NOT_MEASURED");
  });

  it("reads response time, sync failures, database time, page load and CPU against their own lines", () => {
    expect(responseLevel(1500)).toBe("HEALTHY");
    expect(responseLevel(1501)).toBe("WARNING");
    expect(responseLevel(3001)).toBe("CRITICAL");
    expect(syncFailureLevel(5)).toBe("HEALTHY");
    expect(syncFailureLevel(6)).toBe("WARNING");
    expect(syncFailureLevel(16)).toBe("CRITICAL");
    expect(dbPingLevel(251)).toBe("WARNING");
    expect(pageLoadLevel(4500)).toBe("WARNING");
    expect(pageLoadLevel(6500)).toBe("CRITICAL");
    expect(cpuLevel(86)).toBe("CRITICAL");
  });

  it("holds each delivery channel to its own failure rate", () => {
    expect(deliveryFailureLevel("EMAIL", 4)).toBe("WARNING");
    expect(deliveryFailureLevel("WHATSAPP", 4)).toBe("HEALTHY");
    expect(deliveryFailureLevel("SMS", 11)).toBe("CRITICAL");
    expect(deliveryFailureLevel("WHATSAPP", 16)).toBe("CRITICAL");
  });

  it("counts infrastructure alerts from the first one", () => {
    expect(infrastructureAlertLevel(0)).toBe("HEALTHY");
    expect(infrastructureAlertLevel(HEALTH_THRESHOLDS.infrastructureAlerts.warnAtLeast)).toBe("WARNING");
    expect(infrastructureAlertLevel(HEALTH_THRESHOLDS.infrastructureAlerts.criticalAtLeast)).toBe("CRITICAL");
  });
});
