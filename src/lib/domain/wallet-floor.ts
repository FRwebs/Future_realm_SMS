/**
 * When a school's message wallet is running low.
 *
 * One rule, because seven places each had their own: most compared the SMS balance alone with `<=`, the school
 * profile compared either channel with `<`, and the Wallets page took the lowest balance across every channel the
 * school had ever used. So the same school read "below the message floor" on one screen and fine on the next, and
 * the count on Wallets never matched the schools an alert had actually gone to (BA-027).
 *
 * A channel is low when the school is using it and its balance has reached the floor the school set. A channel it
 * has never used cannot be running low — there is nothing there to run out — which is why a wallet sitting at
 * 0/0 because nobody has ever sent a message is not counted.
 */

export const WALLET_CHANNELS = ["SMS", "WHATSAPP"] as const;
export type WalletChannel = (typeof WALLET_CHANNELS)[number];

export type WalletFacts = { smsBalance: number; whatsappBalance: number; lowBalanceThreshold: number };

export const balanceOf = (wallet: WalletFacts, channel: WalletChannel): number =>
  channel === "SMS" ? wallet.smsBalance : wallet.whatsappBalance;

/**
 * The channels of this wallet that are at or under the floor.
 *
 * `used` names the channels the school has sent on, where the caller knows (the Wallets page reads the credit
 * ledger for it). A channel with credits left counts as in use whether or not that history is to hand, so a
 * caller with none still gets the right answer for every school that has ever topped up.
 */
export function lowChannels(wallet: WalletFacts | null | undefined, used: readonly WalletChannel[] = []): WalletChannel[] {
  if (!wallet) return [];
  return WALLET_CHANNELS.filter((channel) => {
    const balance = balanceOf(wallet, channel);
    const inUse = balance > 0 || used.includes(channel);
    return inUse && balance <= wallet.lowBalanceThreshold;
  });
}

/** Whether this school should be counted as below its message floor at all. */
export const walletIsLow = (wallet: WalletFacts | null | undefined, used: readonly WalletChannel[] = []): boolean =>
  lowChannels(wallet, used).length > 0;

const CHANNEL_LABEL: Record<WalletChannel, string> = { SMS: "SMS", WHATSAPP: "WhatsApp" };

/** "SMS", "WhatsApp" or "SMS and WhatsApp" — which channel a row is below its floor on, so a count can be read back. */
export function lowChannelLabel(channels: readonly WalletChannel[]): string {
  const names = channels.map((channel) => CHANNEL_LABEL[channel]);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0] ?? "";
}
