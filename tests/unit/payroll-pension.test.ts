import { describe, expect, it } from "vitest";

import { PayrollService } from "../../backend/src/modules/staff-access/payroll.service";
import { PAYROLL_SETUP_DEFAULT, isPensionable } from "@/lib/modules/staff-policy";

/** The tracker's own worked example (SA-108): Pension Reform Act 2014 s.4(1) takes 8% and 10% of at least basic, housing and transport. */
const service = Object.create(PayrollService.prototype) as PayrollService;
const band = (allowances: Array<{ name: string; rate: number; treat?: string }>) => ({
  id: "b", code: "QA", name: "QA band", covers: "", coversGroup: "", employerPension: 10, nextReview: null, isOpen: true,
  steps: [{ name: "Step 1", gross: 150000 }],
  allowances: allowances.map((item) => ({ name: item.name, who: "Everyone on the band", basis: "Flat monthly", rate: item.rate, treat: item.treat ?? "Taxable" })),
}) as unknown as Parameters<PayrollService["line"]>[0];
const line = (allowances: Array<{ name: string; rate: number; treat?: string }>) => service.line(band(allowances), 1, { roleCode: "TEACHER", formClass: false, periods: 0, startsThisMonth: null }, PAYROLL_SETUP_DEFAULT, 0, 22);

describe("pension on pensionable pay", () => {
  it("takes it from basic plus transport, and PAYE uses that pension as its relief", () => {
    expect(line([{ name: "Transport", rate: 20000 }])).toMatchObject({ pensionBase: 170000, pension: 13600, employerPension: 17000, employerCost: 17000, paye: 12898, nhf: 3750 });
  });

  it("adds housing to the base", () => {
    expect(line([{ name: "Transport", rate: 20000 }, { name: "Housing", rate: 30000 }])).toMatchObject({ pensionBase: 200000, pension: 16000, employerPension: 20000, paye: 17038 });
  });

  it("leaves other allowances out unless the school marks them pensionable", () => {
    expect(line([{ name: "Phone and data", rate: 5000 }]).pensionBase).toBe(150000);
    expect(line([{ name: "Responsibility", rate: 5000, treat: "Taxable · pensionable" }])).toMatchObject({ pensionBase: 155000, taxable: 155000 });
  });

  it("matches the allowance by its name, not by letters inside another word, and only for money actually paid", () => {
    expect(isPensionable({ name: "Parent liaison", treat: "Taxable" }, PAYROLL_SETUP_DEFAULT)).toBe(false);
    expect(isPensionable({ name: "Rent allowance", treat: "Taxable" }, PAYROLL_SETUP_DEFAULT)).toBe(true);
    expect(isPensionable({ name: "Transport", treat: "Reimbursement — not pay" }, PAYROLL_SETUP_DEFAULT)).toBe(false);
    expect(isPensionable({ name: "Transport", treat: "Taxable" }, { profile: "Ghana · PAYE, SSNIT 5.5%" })).toBe(false);
  });
});
