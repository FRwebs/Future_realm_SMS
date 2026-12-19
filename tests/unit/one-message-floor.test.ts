import { describe, expect, it } from "vitest";

import { lowChannelLabel, lowChannels, walletIsLow } from "../../src/lib/domain/wallet-floor";

const wallet = (sms: number, whatsapp: number, floor = 50) => ({ smsBalance: sms, whatsappBalance: whatsapp, lowBalanceThreshold: floor });

/**
 * BA-027. Wallets counted three schools "below the message floor" while every balance was well above it, because
 * seven places each decided what "low" meant: SMS alone with `<=`, either channel with `<`, or the lowest balance
 * across every channel the school had ever used. One rule now answers all of them.
 */
describe("when a school's message wallet is running low", () => {
  it("does not count a school whose balances are above its floor", () => {
    expect(walletIsLow(wallet(196, 200))).toBe(false);
    expect(walletIsLow(wallet(200, 200))).toBe(false);
    expect(lowChannels(wallet(196, 200))).toEqual([]);
  });

  it("does not count a wallet nobody has ever sent on", () => {
    expect(walletIsLow(wallet(0, 0))).toBe(false);
    expect(lowChannels(wallet(0, 0))).toEqual([]);
  });

  it("counts a channel that has been used and run down to nothing", () => {
    expect(lowChannels(wallet(0, 0), ["SMS"])).toEqual(["SMS"]);
    expect(walletIsLow(wallet(0, 0), ["SMS"])).toBe(true);
  });

  it("counts a channel at or under the floor, not only under it", () => {
    expect(lowChannels(wallet(50, 200))).toEqual(["SMS"]);
    expect(lowChannels(wallet(51, 200))).toEqual([]);
  });

  it("names every channel that is low, so a count can be checked against the rows", () => {
    expect(lowChannels(wallet(10, 20))).toEqual(["SMS", "WHATSAPP"]);
    expect(lowChannelLabel(lowChannels(wallet(10, 20)))).toBe("SMS and WhatsApp");
    expect(lowChannelLabel(lowChannels(wallet(10, 900)))).toBe("SMS");
    expect(lowChannelLabel([])).toBe("");
  });

  it("counts nothing for a school with no wallet at all", () => {
    expect(walletIsLow(null)).toBe(false);
    expect(walletIsLow(undefined, ["SMS", "WHATSAPP"])).toBe(false);
  });

  it("reads each school's own floor, not a built-in one", () => {
    expect(walletIsLow(wallet(1500, 1500, 2000))).toBe(true);
    expect(walletIsLow(wallet(1500, 1500, 50))).toBe(false);
  });
});
