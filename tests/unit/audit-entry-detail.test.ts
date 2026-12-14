import { entryFacts } from "@/lib/modules/live/m15-audit-security";

/**
 * SA-023. An audit entry is read by a head teacher or an auditor, not by a developer: the state a record
 * moved to is a word, the reason the person typed is the reason shown, and the row's database id is a
 * reference underneath rather than the record's name.
 */
const base = {
  id: "a1",
  action: "UPDATE",
  entityType: "Payment",
  entityId: "cmx9q1abc000z1234abcd",
  actor: "Chinelo Obi",
  actorRole: "BURSAR",
  actorEmail: "bursar@example.ng",
  ipAddress: "102.89.0.1",
  createdAt: "2026-12-12T10:04:00.000Z",
};
const value = (facts: ReturnType<typeof entryFacts>, label: string) => facts.find((fact) => fact[0] === label)?.[1];
const sub = (facts: ReturnType<typeof entryFacts>, label: string) => facts.find((fact) => fact[0] === label)?.[2];

describe("an audit entry's detail", () => {
  it("puts a stored state into words, with or without an underscore in it", () => {
    const facts = entryFacts({ ...base, metadata: {}, oldValue: { status: "ACCEPTED" }, newValue: { status: "FINANCIALLY_CLEARED" } });
    expect(value(facts, "Status")).toBe("Accepted → Financially cleared");
  });

  it("leaves a name that happens to be capitals alone", () => {
    const facts = entryFacts({ ...base, metadata: {}, oldValue: { board: "WAEC", grade: "B2" }, newValue: { board: "NECO", grade: "A1" } });
    expect(value(facts, "Board")).toBe("WAEC → NECO");
    expect(value(facts, "Grade")).toBe("B2 → A1");
  });

  it("shows the reason the person typed, where it was stored as a note", () => {
    const withNote = entryFacts({ ...base, metadata: { note: "Part payment agreed with the father" } });
    expect(value(withNote, "Why")).toBe("Part payment agreed with the father");
    const withReason = entryFacts({ ...base, metadata: { reason: "Cheque cleared late" } });
    expect(value(withReason, "Why")).toBe("Cheque cleared late");
  });

  it("names the record, and keeps its id as a reference under the line", () => {
    const named = entryFacts({ ...base, metadata: { name: "Musa Bello" } });
    expect(value(named, "Record")).toBe("Musa Bello");
    expect(sub(named, "Record")).toBe("Reference cmx9q1abc000z1234abcd");
  });

  it("never passes a database id off as the record's name", () => {
    const facts = entryFacts({ ...base, metadata: {} });
    expect(value(facts, "Record")).toBe("Not recorded by name");
    expect(value(facts, "Record")).not.toContain("cmx9q1abc");
    expect(sub(facts, "Record")).toBe("Reference cmx9q1abc000z1234abcd");
  });

  it("does not repeat the record's name further down the entry", () => {
    const facts = entryFacts({ ...base, metadata: { student: "Musa Bello", mode: "Cash" } });
    expect(value(facts, "Record")).toBe("Musa Bello");
    expect(facts.filter((fact) => fact[1] === "Musa Bello")).toHaveLength(1);
    expect(value(facts, "Mode")).toBe("Cash");
  });
});

/** SA-214. A row in the trail must say which record it was about, even where the writer stored no name. */
describe("what a row in the trail is called", () => {
  it("names the record where the entry carries a name", () => {
    const facts = entryFacts({ ...base, entityType: "MessageCampaign", metadata: { name: "Resumption notice" } });
    expect(value(facts, "Record")).toBe("Resumption notice");
  });

  it("falls back to the summary rather than leaving the row as a bare kind", () => {
    const facts = entryFacts({ ...base, entityType: "MessageCampaign", metadata: { summary: "Message scheduled · Resumption notice · 2027-01-05" } });
    expect(value(facts, "Action")).toBe("Message scheduled");
  });
});
