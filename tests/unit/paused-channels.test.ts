import { describe, expect, it } from "vitest";

import { pausedChannelsNote } from "@/lib/domain/paused-channels";

describe("paused channels", () => {
  it("says nothing when every channel can send", () => {
    expect(pausedChannelsNote({ email: true, sms: true, whatsapp: true })).toBeNull();
  });

  it("names the channels that cannot", () => {
    expect(pausedChannelsNote({ email: true, sms: false, whatsapp: true })).toBe("SMS is paused for now, so messages on that channel are not being delivered.");
    expect(pausedChannelsNote({ email: false, sms: false, whatsapp: false })).toBe("Email, SMS and WhatsApp are paused for now, so messages on those channels are not being delivered.");
  });
});
