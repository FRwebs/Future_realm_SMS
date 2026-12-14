import { describe, expect, it } from "vitest";

import { looksLikeUserCode, schoolInitials } from "@/lib/auth/user-code";
import { countryFitProblem } from "@/lib/domain/country-regions";
import { termWeeks, weekOn } from "@/lib/domain/term-weeks";
import { ageFitProblem } from "@/lib/domain/usual-age";
import { smsPriceLine } from "@/lib/messaging/merge";
import { samePerson } from "@/lib/domain/same-person";
import { typedMark } from "@/lib/domain/score-typing";
import { lineAmountProblem, typedAmount } from "@/lib/domain/typed-amount";
import { amountProblem } from "@/lib/modules/panels";
import { allowanceRate } from "../../backend/src/modules/staff-access/payroll.service";
import { daysToOpen } from "../../backend/src/modules/attendance-management/attendance.shared";

describe("what a mark cell holds", () => {
  it("never turns what was typed into a different mark", () => {
    expect(typedMark("8,5", "8,")).toBe("8.5");
    expect(typedMark("−3", "")).toBe("-3");
    expect(typedMark("–3", "")).toBe("-3");
    expect(typedMark("1O", "1")).toBe("1O");
    expect(typedMark("8a", "8")).toBe("8a");
  });

  it("lets an absence be erased or written over", () => {
    expect(typedMark("a", "")).toBe("ABS");
    expect(typedMark("AB", "ABS", true)).toBe("");
    expect(typedMark("ABS7", "ABS")).toBe("7");
    expect(typedMark("7ABS", "ABS")).toBe("7");
    expect(typedMark("7", "ABS")).toBe("7");
  });
});

describe("a fee item's amount", () => {
  it("is not read as some other figure", () => {
    expect([typedAmount("₦5,000"), typedAmount("-5000"), typedAmount("8,5"), typedAmount("")]).toEqual([5000, -5000, null, null]);
    expect(lineAmountProblem("Tuition", "-5000")).toBe("“Tuition” cannot be less than ₦0.");
    expect(lineAmountProblem("Tuition", "")).toContain("has no amount");
    expect(lineAmountProblem("Tuition", "0")).toBeNull();
  });

  it("is named by the form before anything is saved", () => {
    const field = { kind: "lines", cols: [{ key: "name" }, { key: "amt", money: true }] };
    expect(amountProblem(field, [{ name: "Tuition", amt: "5000" }, { name: "Laboratory levy", amt: "" }])).toContain("Laboratory levy");
    expect(amountProblem(field, [{ name: "Tuition", amt: "5000" }])).toBeNull();
  });
});

describe("the SMS price under a message", () => {
  it("counts the parts the message runs to", () => {
    expect(smsPriceLine("Short", { credits: 6, naira: 22.8 })).toBe("6 SMS credits · ₦22.8");
    expect(smsPriceLine("x".repeat(400), { credits: 6, naira: 22.8 })).toBe("18 SMS credits · ₦68.4 · 3 parts each");
    expect(smsPriceLine("Dear {{guardian_surname}}", { credits: 6, naira: 22.8 })).toMatch(/^About 6/);
  });
});

describe("one number, one guardian", () => {
  it("knows the same person from another with the same surname", () => {
    expect(samePerson("Mrs Ngozi Eze", "ngozi eze")).toBe(true);
    expect(samePerson("Eze Ngozi", "Ngozi Adaeze Eze")).toBe(true);
    expect(samePerson("Emeka Eze", "Ngozi Eze")).toBe(false);
    expect(samePerson("Mr Eze", "Ngozi Eze")).toBe(false);
  });
});

describe("the days a register can be opened for", () => {
  it("reaches back to the first day of a long term", () => {
    const term = { id: "t", name: "First", startDate: new Date("2026-09-07"), endDate: new Date("2026-12-18"), breakStart: null, breakEnd: null, schoolDays: ["MON", "TUE", "WED", "THU", "FRI"] };
    const days = daysToOpen(term, new Date("2026-12-08"));
    expect(days.length).toBeGreaterThan(40);
    expect(days[days.length - 1]!.toISOString().slice(0, 10)).toBe("2026-09-07");
  });
});

describe("payroll allowance rates", () => {
  it("keeps what was typed, or refuses it", () => {
    expect(allowanceRate("Transport", "5,000")).toBe(5000);
    expect(allowanceRate("Housing", "7.5%")).toBe(7.5);
    expect(() => allowanceRate("Transport", "-5000")).toThrow(/less than 0/);
    expect(() => allowanceRate("Transport", "8,5")).toThrow(/as a number/);
    expect(() => allowanceRate("Transport", "")).toThrow(/no rate/);
  });
});

describe("a child's age against the class", () => {
  it("questions an age that cannot belong, and nothing else", () => {
    expect(ageFitProblem("Ada", "Nursery 1", 14)).toMatch(/Ada is 14, and children in Nursery 1 are usually 1 to 6/);
    expect(ageFitProblem("Ada", "Nursery 1", 4)).toBeNull();
    expect(ageFitProblem("Ada", "JSS 1", 13)).toBeNull();
    expect(ageFitProblem("Ada", "SSS 3", 9)).toMatch(/usually 14 to 20/);
    expect(ageFitProblem("Ada", "Reception Gold", 30)).toBeNull();
  });
});

describe("a term's weeks", () => {
  const start = new Date("2026-01-08T00:00:00Z"); // a Thursday
  const end = new Date("2026-04-30T00:00:00Z");
  it("run Monday to Friday from the week the term opens, and skip a break that covers one whole", () => {
    const weeks = termWeeks(start, end, new Date("2026-02-16T00:00:00Z"), new Date("2026-02-20T00:00:00Z"));
    expect(weeks[0]).toMatchObject({ week: 1 });
    expect(weeks[0]!.from.toISOString().slice(0, 10)).toBe("2026-01-08");
    expect(weeks[0]!.to.toISOString().slice(0, 10)).toBe("2026-01-09");
    expect(weeks[1]!.from.toISOString().slice(0, 10)).toBe("2026-01-12");
    expect(weeks.some((entry) => entry.from.toISOString().slice(0, 10) === "2026-02-16")).toBe(false);
    expect(weeks.find((entry) => entry.from.toISOString().slice(0, 10) === "2026-02-23")!.week).toBe(weeks.find((entry) => entry.from.toISOString().slice(0, 10) === "2026-02-09")!.week + 1);
  });
  it("keeps a weekend or a break with the week before it", () => {
    const weeks = termWeeks(start, end, new Date("2026-02-16T00:00:00Z"), new Date("2026-02-20T00:00:00Z"));
    expect(weekOn(weeks, new Date("2026-01-10T00:00:00Z"))).toBe(1);
    expect(weekOn(weeks, new Date("2026-02-18T00:00:00Z"))).toBe(weekOn(weeks, new Date("2026-02-13T00:00:00Z")));
  });

  it("builds a school's User ID prefix from its initials, and signs in with it", () => {
    expect(schoolInitials("Living Academy")).toBe("LA");
    expect(schoolInitials("Greenfield College B")).toBe("GCB");
    expect(schoolInitials("The Royal School of Lagos")).toBe("RSL");
    for (const id of ["LA-0001", "gcb-0012", "TC-4821", "525309"]) expect(looksLikeUserCode(id)).toBe(true);
    for (const id of ["GFC/26/0001", "08031234567", "a@b.com", "EMP-1"]) expect(looksLikeUserCode(id)).toBe(false);
  });

  it("refuses a region or regulator that belongs to another country", () => {
    expect(countryFitProblem("Ghana", "Greater Accra", "Ghana Education Service")).toBeNull();
    expect(countryFitProblem("Ghana", "Lagos", null)).toContain("not a state or region of Ghana");
    expect(countryFitProblem("Kenya", null, "FCT Secondary Education Board")).toContain("does not regulate schools in Kenya");
    expect(countryFitProblem("Chad", "Anywhere", "Anyone")).toBeNull();
    expect(countryFitProblem("Nigeria", "Lagos", "State Ministry of Education")).toBeNull();
    // The FCT board belongs to the Federal Capital Territory, and a state ministry to a state.
    expect(countryFitProblem("Nigeria", "Abia", "FCT Secondary Education Board")).toContain("not in Abia");
    expect(countryFitProblem("Nigeria", "Federal Capital Territory", "State Ministry of Education")).toContain("FCT Secondary Education Board");
    expect(countryFitProblem("Nigeria", "Federal Capital Territory", "FCT Secondary Education Board")).toBeNull();
  });
});
