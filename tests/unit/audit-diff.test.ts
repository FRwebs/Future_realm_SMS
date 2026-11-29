import { changeOf, componentSetChange, reasonOf } from "../../backend/src/common/audit-diff";

describe("what an audit entry records of a change", () => {
  it("keeps only the fields that changed, as they were and as they are", () => {
    const before = { name: "Third Term", startDate: new Date("2026-05-08T00:00:00Z"), isCurrent: false, updatedAt: new Date("2026-01-01") };
    const after = { name: "Third Term", startDate: new Date("2026-05-11T00:00:00Z"), isCurrent: false, updatedAt: new Date("2026-02-02") };
    const change = changeOf(before, after);
    expect(change?.old).toEqual({ startDate: "2026-05-08T00:00:00.000Z" });
    expect(change?.new).toEqual({ startDate: "2026-05-11T00:00:00.000Z" });
  });

  it("says nothing when nothing changed", () => {
    expect(changeOf({ a: 1, b: "x" }, { a: 1, b: "x" })).toBeNull();
  });

  it("reads a field that was empty as nothing, and tells apart a changed object", () => {
    const change = changeOf({ motto: null, flags: { a: 1 } }, { motto: "Learn", flags: { a: 2 } });
    expect(change?.old).toEqual({ motto: null, flags: { a: 1 } });
    expect(change?.new).toEqual({ motto: "Learn", flags: { a: 2 } });
  });

  it("can be limited to named fields", () => {
    expect(changeOf({ a: 1, b: 1 }, { a: 2, b: 2 }, ["b"])?.new).toEqual({ b: 2 });
  });

  it("takes the reason a person gave, trimmed, and none when they gave none", () => {
    expect(reasonOf({ reason: "  The ministry moved resumption  " })).toBe("The ministry moved resumption");
    expect(reasonOf({ reason: "   " })).toBeUndefined();
    expect(reasonOf({})).toBeUndefined();
    expect(reasonOf(null)).toBeUndefined();
  });
});

describe("what a change to the assessment set records", () => {
  const ca = { code: "CA", name: "Continuous Assessment", weight: 40, maxScore: 40, type: "CA" };
  const exam = { code: "EXAM", name: "Exam", weight: 60, maxScore: 60, type: "EXAM" };

  it("names only the component and field that changed, by the component's own name", () => {
    const change = componentSetChange([ca, exam], [{ ...ca, weight: 30, maxScore: 30 }, { ...exam, weight: 70, maxScore: 70 }]);
    expect(change.before).toEqual({ "Continuous Assessment · Weight": "40%", "Continuous Assessment · Marked out of": 40, "Exam · Weight": "60%", "Exam · Marked out of": 60 });
    expect(change.after).toEqual({ "Continuous Assessment · Weight": "30%", "Continuous Assessment · Marked out of": 30, "Exam · Weight": "70%", "Exam · Marked out of": 70 });
  });

  it("says nothing about components that stayed as they were", () => {
    expect(componentSetChange([ca, exam], [ca, { ...exam, weight: 50 }]).after).toEqual({ "Exam · Weight": "50%" });
    expect(componentSetChange([ca, exam], [ca, exam])).toEqual({ before: {}, after: {} });
  });

  it("records an added and a removed component in words", () => {
    const test = { code: "T1", name: "Test 1", weight: 10, maxScore: 10, type: "CA" };
    expect(componentSetChange([ca], [ca, test]).after).toEqual({ "Test 1": "Added · 10% of the total · marked out of 10" });
    const removed = componentSetChange([ca, test], [ca]);
    expect(removed.before).toEqual({ "Test 1": "10% of the total · marked out of 10" });
    expect(removed.after).toEqual({ "Test 1": null });
  });
});
