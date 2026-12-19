import { timeAt, dayAt, stampAt, daysUntil } from "@/lib/school-clock";
import { canExtendTrial } from "@/lib/domain/trial-rules";
import { formatDay } from "@/lib/date-format";
import { waited } from "@/lib/modules/live/m7-format";

// The server runs on UTC; the school does not. 09:34 UTC on 20 Nov is 10:34 in Lagos.
const instant = "2026-11-20T09:34:00.000Z";

describe("the school's clock", () => {
  it("writes a time in the school's zone, not the server's", () => {
    expect(timeAt(instant)).toBe("10:34");
    expect(stampAt(instant)).toBe("20 Nov, 10:34");
    expect(stampAt(instant, { long: true })).toBe("20 November 2026, 10:34");
    expect(timeAt(instant, "UTC")).toBe("09:34");
  });

  it("reads the day in the school's zone too, so a late-evening instant is the next day", () => {
    expect(dayAt("2026-11-20T23:30:00.000Z")).toBe("2026-11-21");
    expect(dayAt("2026-11-20T22:30:00.000Z")).toBe("2026-11-20");
  });

  it("says nothing made up for a bad instant", () => {
    expect(timeAt("not a date")).toBe("—");
    expect(stampAt("not a date")).toBe("—");
  });

  it("puts a formatted time on the school's clock unless the caller names a zone", () => {
    expect(formatDay(instant, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }, "en-NG")).toMatch(/10:34/);
    expect(formatDay(instant, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "UTC" }, "en-NG")).toMatch(/9:34/);
  });
});

describe("how long something has waited", () => {
  const at = "2026-11-20T09:00:00.000Z";
  const now = (minutes: number) => new Date(at).getTime() + minutes * 60_000;
  it("never rounds a change made seconds ago up to an hour", () => {
    expect(waited({ age: 0, at }, now(0))).toBe("Under a minute");
    expect(waited({ age: 0, at }, now(1))).toBe("1 minute");
    expect(waited({ age: 0, at }, now(45))).toBe("45 minutes");
    expect(waited({ age: 0, at }, now(125))).toBe("2 hours");
    expect(waited({ age: 2, at }, now(125))).toBe("2 days");
  });
});

describe("days until a date (BA-088)", () => {
  it("counts calendar days to the end date, whatever the hour", () => {
    // 14 Dec, 09:00 Lagos, against a trial that ends late on the 19th: five days, not six.
    expect(daysUntil("2026-12-19T22:30:00+01:00", "2026-12-14T09:00:00+01:00")).toBe(5);
    expect(daysUntil("2026-12-19T00:10:00+01:00", "2026-12-14T23:50:00+01:00")).toBe(5);
    expect(daysUntil("2026-12-14T23:00:00+01:00", "2026-12-14T08:00:00+01:00")).toBe(0);
    expect(daysUntil("2026-12-12T10:00:00+01:00", "2026-12-14T08:00:00+01:00")).toBe(-2);
  });
  it("is null for a date that is not one", () => {
    expect(daysUntil("nonsense")).toBeNull();
  });
});

describe("which schools offer Extend trial (BA-070)", () => {
  it("offers it on a trial, and after one that ended unpaid, but never on a school that has paid", () => {
    expect(canExtendTrial({ status: "TRIAL" })).toBe(true);
    expect(canExtendTrial({ status: "GRACE_PERIOD", trialEndsAt: "2026-12-01T00:00:00Z", lastPaymentAt: null })).toBe(true);
    expect(canExtendTrial({ status: "GRACE_PERIOD", trialEndsAt: "2026-12-01T00:00:00Z", lastPaymentAt: "2026-12-05T00:00:00Z" })).toBe(false);
    expect(canExtendTrial({ status: "GRACE_PERIOD" })).toBe(false);
    expect(canExtendTrial({ status: "ACTIVE", trialEndsAt: "2026-12-01T00:00:00Z" })).toBe(false);
  });
});
