import { describe, expect, it } from "vitest";
import { sentToFamily } from "../../backend/src/common/family-sent";

const at = new Date("2026-12-07T09:00:00.000Z");
const row = (channel: string, status = "QUEUED") => ({ title: "Attendance alert", body: "A child was marked absent.", sentAt: at, channel, status, userId: "parent-1" });
const signedIn = new Set(["parent-1"]);

describe("what a family was sent", () => {
  it("does not call a queued text delivered", () => {
    expect(sentToFamily([], [row("SMS")], signedIn)).toMatchObject([{ pill: "Waiting to send", how: "SMS waiting to send" }]);
  });

  it("shows one line for a message that went two ways", () => {
    expect(sentToFamily([row("IN_APP")], [row("SMS", "SENT")], signedIn)).toMatchObject([{ pill: "Delivered", how: "In-app · SMS" }]);
  });

  it("says when the carrier refused it", () => {
    expect(sentToFamily([], [row("SMS", "FAILED")], signedIn)).toMatchObject([{ pill: "Not reached" }]);
  });

  it("does not count a portal message to someone who has never signed in", () => {
    expect(sentToFamily([row("IN_APP")], [row("SMS")], new Set())).toMatchObject([{ pill: "Waiting to send", how: "In-app (never signed in) · SMS waiting to send" }]);
    expect(sentToFamily([row("IN_APP")], [], new Set())).toMatchObject([{ pill: "Waiting to be seen" }]);
  });
});
