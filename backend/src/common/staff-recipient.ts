/**
 * Who a message to staff goes to: an account that is active and has been taken up. An account still waiting for its owner to open the
 * activation link is not one anybody reads, so it is left out of the count and of the send, and named.
 */
export const staffCanBeSentTo = (user: { accountStatus: string; passwordResetRequired: boolean; lastLoginAt: Date | null }) =>
  user.accountStatus === "ACTIVE" && !(user.passwordResetRequired && !user.lastLoginAt);

export const whyNotSentTo = (user: { accountStatus: string }) => (user.accountStatus === "ACTIVE" ? "waiting for activation" : `account ${user.accountStatus.toLowerCase().replace(/_/g, " ")}`);

/** The same rule as a database filter, for counting. */
export const NOT_SENDABLE = { OR: [{ accountStatus: { not: "ACTIVE" as const } }, { passwordResetRequired: true, lastLoginAt: null }] };
