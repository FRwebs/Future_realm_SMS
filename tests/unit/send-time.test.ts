import { describe, expect, it } from "vitest";

import { sendTime, watMoment } from "../../backend/src/common/send-time";

const window = { opens: "07:00", closes: "19:00" };
// 10 Dec 2026, 22:00 UTC is 23:00 in West Africa: the window is closed.
const night = new Date("2026-12-10T22:00:00Z");

describe("when a message goes", () => {
  it("waits for the date and time typed, read as West Africa Time", () => {
    expect(sendTime({ sendWhen: "Schedule a date and time", sendOn: "2026-12-12", sendAt: "09:30", channel: "IN_APP" }, window, night)?.toISOString()).toBe("2026-12-12T08:30:00.000Z");
  });

  it("refuses a scheduled send with no time, or one already past", () => {
    expect(() => sendTime({ sendWhen: "Schedule a date and time", sendOn: "2026-12-12", channel: "SMS" }, window, night)).toThrow("date and the time");
    expect(() => sendTime({ sendWhen: "Schedule a date and time", sendOn: "2026-12-10", sendAt: "08:00", channel: "SMS" }, window, night)).toThrow("already passed");
  });

  it("holds a text sent out of hours until the window next opens", () => {
    const choice = { sendWhen: "Inside the contact window · 07:00–19:00 WAT", channel: "SMS" };
    expect(sendTime(choice, window, night)?.toISOString()).toBe("2026-12-11T06:00:00.000Z");
    expect(sendTime(choice, window, new Date("2026-12-11T04:00:00Z"))?.toISOString()).toBe("2026-12-11T06:00:00.000Z");
    expect(sendTime(choice, window, new Date("2026-12-11T10:00:00Z"))).toBeNull();
  });

  it("sends at once when asked to, and never holds email or in-app for the window", () => {
    expect(sendTime({ sendWhen: "Immediately, ignoring the window", channel: "SMS" }, window, night)).toBeNull();
    expect(sendTime({ sendWhen: "Inside the contact window · 07:00–19:00 WAT", channel: "EMAIL" }, window, night)).toBeNull();
    expect(sendTime({ channel: "SMS" }, window, night)).toBeNull();
  });

  it("says the moment in words", () => {
    expect(watMoment(new Date("2026-12-11T06:00:00Z"))).toBe("Fri 11 Dec, 07:00 WAT");
  });
});
