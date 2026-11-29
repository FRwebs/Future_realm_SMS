import { amountProblem, type FormField } from "@/lib/modules/panels";
import { familyFees, type Fees } from "@/lib/modules/live/parent/fees";
import type { ParentMe } from "@/lib/modules/live/parent/shared";

const field = (amount: { min?: number; max?: number; over?: string; under?: string }): FormField => ({ kind: "text", label: "Amount to pay (₦)", amount });

describe("an amount typed into a form", () => {
  const owed = field({ min: 1, max: 57_500, over: "That is more than the ₦57,500 owed.", under: "Pay at least 1." });

  it("is fine up to the balance, with the symbols and commas people type", () => {
    expect(amountProblem(owed, "57500")).toBeNull();
    expect(amountProblem(owed, "₦57,500")).toBeNull();
    expect(amountProblem(owed, "20000")).toBeNull();
  });

  it("says why when it is more than is owed — the extra zero on a phone", () => {
    expect(amountProblem(owed, "999999")).toBe("That is more than the ₦57,500 owed.");
    expect(amountProblem(owed, "575000")).toBe("That is more than the ₦57,500 owed.");
  });

  it("refuses nothing, a word, or too little", () => {
    expect(amountProblem(owed, "0")).toBe("Pay at least 1.");
    expect(amountProblem(owed, "abc")).toMatch(/as a number/);
    expect(amountProblem(owed, "")).toBeNull(); // left blank: the required check says so
  });

  it("leaves a field with no limits alone", () => {
    expect(amountProblem({ kind: "text" }, "999999")).toBeNull();
    expect(amountProblem({ kind: "area" }, "999999")).toBeNull();
  });
});

describe("the Pay form for a child", () => {
  const me = { school: "Grace Academy", name: "Mrs Adebayo" } as unknown as ParentMe;
  const data = {
    children: [{ id: "c", name: "Chidinma Eze", first: "Chidinma", arm: "Primary 1 A", invoiceNo: "INV-1", invoiceId: "i", payInvoiceId: "i", payAmount: 57_500, term: "First Term", schoolId: "s1", school: "", currency: "NGN", billed: 57_500, paid: 0, balance: 57_500, outstanding: 57_500, fromEarlier: 0, oldestDue: null, status: "Unpaid", tone: "attention" }],
    invoices: [], payments: [], plans: [], reports: [],
  } as unknown as Fees;

  it("will not take more than the balance", () => {
    const page = familyFees(data, me);
    const drawers: Array<{ fields?: FormField[] }> = [];
    const walk = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") {
        const record = value as Record<string, unknown>;
        if (Array.isArray(record.fields) && record.fields.some((f) => (f as FormField).label?.startsWith("Amount to pay"))) drawers.push(record as { fields?: FormField[] });
        Object.values(record).forEach(walk);
      }
    };
    walk(page);
    expect(drawers.length).toBeGreaterThan(0);
    const amount = drawers[0]!.fields!.find((f) => f.label.startsWith("Amount to pay"))!;
    expect(amountProblem(amount, "57500")).toBeNull();
    expect(amountProblem(amount, "999999")).toMatch(/more than the ₦57,500 owed/);
  });
});
