/**
 * A trial can be extended while it is running, or just after it ended and the school has not yet paid for anything (it sits in Grace
 * Period with no payment on record). A school that has paid and fallen behind is not on a trial: extending would move it back onto one
 * and undo the sale.
 */
export function canExtendTrial(school: { status: string; trialEndsAt?: Date | string | null; lastPaymentAt?: Date | string | null }): boolean {
  if (school.status === "TRIAL") return true;
  return school.status === "GRACE_PERIOD" && Boolean(school.trialEndsAt) && !school.lastPaymentAt;
}
