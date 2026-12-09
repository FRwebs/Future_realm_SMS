import { describe, expect, it } from "vitest";

import { smsPriceLine } from "@/lib/messaging/merge";
import { samePerson } from "@/lib/domain/same-person";
import { typedMark } from "@/lib/domain/score-typing";
import { lineAmountProblem, typedAmount } from "@/lib/domain/typed-amount";
import { amountProblem } from "@/lib/modules/panels";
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
