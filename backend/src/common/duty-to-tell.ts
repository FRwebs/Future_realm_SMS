/**
 * Where a family's notification consent stops.
 *
 * Consent governs what a school *chooses* to send a family: the announcements, reminders and campaigns that go out
 * to everybody at once. It does not govern what the school owes a family about their own child — that the child is
 * missing from school, that a safeguarding matter has been raised, that a report card is out, that money is owed,
 * that a request they made has been decided. Those go whatever the family agreed to, because the duty is the
 * school's and is not the family's to waive. A school that let a missing-child alert wait on a tick box would be
 * answering for it, not the parent.
 *
 * In code the line is drawn by which sender is used, and nothing else:
 *  - `notifyGuardian` (guardians.shared) writes to one family about their own business. It never reads consent.
 *  - `FamilyDispatchService.plan` carries the broadcasts, and takes `requireConsent` — on for every ordinary send,
 *    off only for an emergency.
 *
 * Keep it that way. If a send has to pass a consent check, it belongs in the dispatcher, not in `notifyGuardian`.
 */

/**
 * What withholding — or withdrawing — notification-channel consent actually stops, in the one wording the parent
 * reads in their portal and the school reads on its Consent tab. The consent default below carries this text, so
 * the promise made to the parent and the rule the code follows cannot drift apart.
 */
export const WITHOUT_CHANNEL_CONSENT = "School-wide announcements stop; messages about their own child still reach them";

/**
 * The wording this replaced. A school's consent list is its own, and the day it defines one the rows are copied from the
 * defaults above — so schools set up before this correction still hold the old promise, which was never true of this
 * software: an absence alert, a card, a balance all reach a family who never agreed to notifications. Where a stored row
 * still carries these exact words, the sentence above is shown instead. A school that has written its own wording keeps it.
 */
export const RETIRED_CHANNEL_BLOCKS = "Only emergency broadcasts reach them";
