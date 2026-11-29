import { acceptedWords, collectorUntil } from "../../backend/src/common/collectors";

const now = new Date("2026-11-26T10:00:00Z");

describe("how long an accepted collector may collect", () => {
  it("never ends for someone added for good", () => {
    expect(collectorUntil({ permanent: true }, now)).toBeNull();
    expect(collectorUntil({ permanent: true, date: "2026-12-01" }, now)).toBeNull();
  });

  it("ends with the named day for someone added for one day", () => {
    expect(collectorUntil({ date: "2026-12-01" }, now)?.toISOString()).toBe("2026-12-01T23:59:59.999Z");
  });

  it("ends tomorrow when no day was named", () => {
    expect(collectorUntil({}, now)?.toISOString()).toBe("2026-11-27T10:00:00.000Z");
  });
});

describe("what a family is told when a person is accepted", () => {
  it("says they may collect when a photograph is on file", () => {
    expect(acceptedWords({ name: "Musa Danladi", permanent: true }, true)).toBe("Musa Danladi may collect from now on.");
    expect(acceptedWords({ name: "Musa Danladi", date: "2026-12-01" }, true)).toBe("Musa Danladi may collect on 2026-12-01 only.");
  });

  it("never says they may collect when there is no photograph — the school's own rule", () => {
    const words = acceptedWords({ name: "Musa Danladi", permanent: true }, false);
    expect(words).toMatch(/only once a photograph is on file/);
    expect(words).not.toMatch(/may collect from now on/);
  });
});
