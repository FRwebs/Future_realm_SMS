import { describe, expect, it } from "vitest";

import { reached, toldDone } from "../../backend/src/modules/guardian-management/guardians.shared";

/**
 * ST-042: accepting an absence explanation with "In-app and SMS" told the teacher the guardian had
 * been texted, while no SMS left the queue and no credit was taken.
 *
 * Writing a QUEUED row is not sending. Until the platform switches delivery on and the channel has
 * carrier keys, the message waits — and the person who acted is told so, including that their credit
 * is untouched, rather than being left to assume it went.
 */

describe("what a teacher is told after deciding", () => {
  it("does not claim an SMS went while it is still waiting on the carrier", () => {
    const body = toldDone(true, { sent: ["In-app"], waiting: ["SMS"], skipped: [] }).done.body;
    expect(body).toContain("told in their portal");
    expect(body).toContain("SMS is waiting to go out");
    expect(body).toContain("no message credit has been used");
    expect(body).not.toMatch(/told .*by SMS/);
  });

  it("says plainly when it did go", () => {
    const body = toldDone(true, { sent: ["In-app", "SMS"], waiting: [], skipped: [] }).done.body;
    expect(body).toBe("The guardian was told in their portal and by SMS.");
  });

  it("reports a waiting channel even where nothing at all reached them", () => {
    const body = toldDone(true, { sent: [], waiting: ["SMS"], skipped: ["No channel reaches them"] }).done.body;
    expect(body).toContain("could not be reached");
    expect(body).toContain("SMS is waiting to go out");
  });

  it("still says nobody was told where the school chose not to tell them", () => {
    expect(toldDone(false, { sent: ["In-app"], waiting: [], skipped: [] }).done.body).toContain("Nobody was told");
  });
});

describe("what the decision reports back as having reached the family", () => {
  it("counts a waiting channel as not told, and names why", () => {
    expect(reached({ sent: ["In-app"], waiting: ["SMS"], skipped: [] })).toEqual({
      toldBy: ["In-app"],
      notToldBy: ["SMS is waiting: sending is not switched on yet"],
    });
  });

  it("is unchanged where every channel went", () => {
    expect(reached({ sent: ["In-app", "SMS"], waiting: [], skipped: [] })).toEqual({ toldBy: ["In-app", "SMS"], notToldBy: [] });
  });

  it("keeps the old answer for a caller that reports no waiting list", () => {
    expect(reached({ sent: [], skipped: ["No guardian on record"] })).toEqual({ toldBy: [], notToldBy: ["No guardian on record"] });
  });
});
