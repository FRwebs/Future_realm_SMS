// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { ROLE_CHOICES, rolesWithoutTemplate } from "../../backend/src/modules/staff-access/staff-access.shared";
import { leaveNoteHeading } from "@/lib/modules/live/t18-employment";
import { schoolRoleTemplates } from "@/lib/modules/school-modules";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => "/" }));

/**
 * Add staff offers every role a school can appoint; Roles described only the thirteen with a template
 * plus whichever untemplated ones somebody already held. So a school could appoint a Receptionist and
 * then find no page that said what a Receptionist can open — 13 roles against 22 on the form.
 */
describe("a role the school can give is a role it can read", () => {
  it("has more roles to give than there are templates, which is why the gap existed", () => {
    expect(Object.keys(ROLE_CHOICES).length).toBeGreaterThan(schoolRoleTemplates.length);
  });

  it("names every untemplated role the form offers, so the Roles list can list them", () => {
    const untemplated = Object.keys(ROLE_CHOICES).filter((name) => !schoolRoleTemplates.some((template) => template.name === name));

    expect(untemplated).toContain("Receptionist");
    expect(untemplated).toContain("Librarian");
    expect(untemplated.length).toBeGreaterThan(0);
  });

  it("lists only roles with no template of any kind, not ones that borrow another role's template", () => {
    const listed = rolesWithoutTemplate(schoolRoleTemplates.map((template) => template.name));

    expect(listed).toEqual(expect.arrayContaining(["Receptionist", "Librarian", "Security Officer", "Maintenance Officer", "Transport Coordinator", "Store Officer"]));
    // Each of these reads as another role's template and is counted under it, so it is not "without" one.
    for (const borrowed of ["Accountant", "Admissions Officer", "Vice Principal (Academics)", "Vice Principal (Administration)"]) expect(listed).not.toContain(borrowed);
  });

  it("keeps the role list out of the service that reads it, so the two do not import each other", () => {
    // ROLE_CHOICES lives in staff-access.shared.ts; access.service.ts reads it and is itself read by
    // staff-access.service.ts. Importing it back from the service would be a cycle.
    expect(ROLE_CHOICES.Receptionist).toBeDefined();
  });
});

/**
 * Where a build has only English switched on there is nothing to choose, and a one-option picker over a
 * hint naming three other languages read as though they could be picked and did nothing. Production has
 * the draft languages off; the machine QA tested had NEXT_PUBLIC_ENABLE_DRAFT_LOCALES=true, which is why
 * Hausa could be chosen there at all. Both builds are checked here, since the env decides which is which.
 */
const words = { language: "Language", languageSub: "The language you read the product in.", languageHint: "Yorùbá, Hausa and Igbo are not switched on yet.", saved: "Saved", save: "Save" };

async function panelWithDrafts(on: boolean) {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_ENABLE_DRAFT_LOCALES", on ? "true" : "false");
  const { languagePanel } = await import("@/lib/modules/account");
  return languagePanel({ locale: "en" }, words) as {
    fields: Array<{ kind: string; value: string; hint?: string; options?: string[] }>;
    submit?: unknown;
    actions?: unknown;
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("the language field offers a choice only where there is one", () => {
  it("states the language, with nothing to save, where only English is switched on", async () => {
    const panel = await panelWithDrafts(false);

    expect(panel.fields[0]!.kind).toBe("static");
    expect(panel.fields[0]!.value).toBe("English");
    expect(panel.submit).toBeUndefined();
    expect(panel.actions).toBeUndefined();
  });

  it("still says which languages are coming", async () => {
    const panel = await panelWithDrafts(false);

    expect(panel.fields[0]!.hint).toBe(words.languageHint);
  });

  it("offers the picker, and something to save, where the draft languages are switched on", async () => {
    const panel = await panelWithDrafts(true);

    expect(panel.fields[0]!.kind).toBe("select");
    expect(panel.fields[0]!.options).toEqual(["English", "Yorùbá", "Hausa", "Igbo"]);
    expect(panel.submit).toBeDefined();
    expect(panel.actions).toBeDefined();
  });
});

describe("a leave request's note is named after what it is", () => {
  it("says why for a refusal", () => {
    expect(leaveNoteHeading("Declined")).toBe("Why it was declined");
  });

  it("reads as a sentence for every other state, including one that has been taken", () => {
    for (const status of ["Approved", "Taken", "Waiting"]) expect(leaveNoteHeading(status)).toBe("Note from the decider");
  });
});
