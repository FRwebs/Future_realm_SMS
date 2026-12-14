import { describe, expect, it } from "vitest";

import { TELL_PORTAL_AND_SMS, TELL_PORTAL_ONLY } from "../../src/lib/domain/tell-guardian";
import { tellChannels, toldDone } from "../../backend/src/modules/guardian-management/guardians.shared";

describe("telling a guardian of a decision", () => {
  it("sends through the portal alone only when the teacher chose that", () => {
    expect(tellChannels(TELL_PORTAL_ONLY)).toEqual(["In-app"]);
    expect(tellChannels(TELL_PORTAL_AND_SMS)).toEqual(["In-app", "SMS"]);
    expect(tellChannels(undefined)).toEqual(["In-app", "SMS"]);
  });

  it("says nobody was told when the teacher chose not to tell", () => {
    expect(toldDone(false, null).done.body).toMatch(/^Nobody was told/);
  });

  it("names the channels that actually carried it, and says so when none did", () => {
    expect(toldDone(true, { sent: ["In-app", "SMS"], skipped: [] }).done.body).toBe("The guardian was told in their portal and by SMS.");
    expect(toldDone(true, { sent: ["In-app"], skipped: ["SMS: no number"] }).done.body).toBe("The guardian was told in their portal.");
    expect(toldDone(true, { sent: [], skipped: ["No guardian on record"] }).done.body).toMatch(/could not be reached: No guardian on record/);
  });
});
