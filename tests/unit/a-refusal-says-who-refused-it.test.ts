import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * Two small places where a figure or a sentence had no name of its own.
 *
 * A declined leave request carried the decider's words as the *hint* under the "State" fact, so a
 * refusal arrived with no heading — QA read it as a reason sitting under an unlabelled STATE.
 *
 * And Compose paired the number 1 with the words "Every Primary 1 A family" on one line. Both figures
 * were right — five families in the arm, one of them reachable — and the row beneath said four were
 * left out, but the line as written contradicted itself.
 */
const employment = readFileSync("src/lib/modules/live/t18-employment.ts", "utf8");
const composer = readFileSync("src/components/modules/message-composer.tsx", "utf8");

describe("a refusal is labelled as a refusal", () => {
  it("gives the decision note a heading of its own", () => {
    expect(employment).toContain('"Why it was declined"');
  });

  it("no longer hangs the note under the state as its hint", () => {
    expect(employment).not.toContain('["State", entry.status, entry.note');
  });

  it("names the reason the person gave apart from the reason they were refused", () => {
    expect(employment).toContain('"Why you asked"');
  });
});

describe("a recipient count says what it counted out of", () => {
  it("says how many of the audience cannot be reached, where some cannot", () => {
    expect(composer).toContain("who cannot be reached");
  });

  it("still names the audience itself", () => {
    expect(composer).toContain("everyone");
    expect(composer).toContain('"Recipients"');
  });

  it("keeps the row that names who was left out and why", () => {
    expect(composer).toContain('"Left out"');
  });
});
