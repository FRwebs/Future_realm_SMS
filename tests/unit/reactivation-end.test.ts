import { reactivationEnd } from "../../backend/src/modules/super-admin/super-admin.service";

const now = new Date("2026-12-01T10:00:00.000Z");

describe("how long a reactivation lasts", () => {
  it("has no end when it is indefinite, or when nothing is chosen", () => {
    expect(reactivationEnd("Indefinitely", undefined, now)).toBeNull();
    expect(reactivationEnd(undefined, undefined, now)).toBeNull();
    expect(reactivationEnd("", undefined, now)).toBeNull();
  });

  it("ends a number of days from now", () => {
    expect(reactivationEnd("7 days", undefined, now)?.toISOString()).toBe("2026-12-08T10:00:00.000Z");
    expect(reactivationEnd("30 days", undefined, now)?.toISOString()).toBe("2026-12-31T10:00:00.000Z");
  });

  it("ends at the close of the chosen day", () => {
    expect(reactivationEnd("Until a date", "2026-12-20", now)?.toISOString()).toBe("2026-12-20T23:59:59.999Z");
  });

  it("refuses a date that is missing, past, or too far off", () => {
    expect(() => reactivationEnd("Until a date", undefined, now)).toThrow(/Choose the date/);
    expect(() => reactivationEnd("Until a date", "2026-11-30", now)).toThrow(/in the future/);
    expect(() => reactivationEnd("Until a date", "2040-01-01", now)).toThrow(/ten years/);
    expect(() => reactivationEnd("for a while", undefined, now)).toThrow(/how long/);
  });
});
