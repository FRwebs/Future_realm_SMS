import { CONSENT_DEFAULTS, loadConsentTypes } from "../../backend/src/modules/student-records/consent.shared";
import { FamilyDispatchService, NO_CONSENT, type Family } from "../../backend/src/modules/communications/family-dispatch.service";
import { RETIRED_CHANNEL_BLOCKS, WITHOUT_CHANNEL_CONSENT } from "../../backend/src/common/duty-to-tell";

/** One family on the school's books who never agreed to notifications, and no consent record of any kind. */
const guardian = { id: "g1", schoolId: "s1", userId: "u1", phone: "08030000000", email: "ngozi@x.ng", canReceiveSms: true, canReceiveEmail: true };
const written: Array<Record<string, unknown>> = [];
/** A school that defined its own consent list before the wording was corrected, so its rows were copied from the old defaults. */
const ownList: Array<Record<string, unknown>> = [];

vi.mock("../../src/lib/db/prisma", () => ({
  prisma: {
    guardian: { findFirst: async () => guardian },
    // There is no FamilyConsent row for this family. A sender that asked for one would have to read it here.
    familyConsent: { findMany: async () => [], findFirst: async () => null },
    configurationItem: { findMany: async () => ownList },
    notificationLog: { createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => { written.push(...data); return { count: data.length }; } }
  }
}));

const { notifyGuardian } = await import("../../backend/src/modules/guardian-management/guardians.shared");

describe("a missing notification consent does not silence an absence alert", () => {
  beforeEach(() => { written.length = 0; });

  it("writes the alert on the school's channel and in-app, with no consent on record", async () => {
    const result = await notifyGuardian("s1", "g1", "Attendance alert", "Chidinma Eze was marked absent in Primary 1 A on Monday.", ["SMS", "In-app"]);
    // Both rows are written whatever consent says — that is the duty-of-care rule, and it is what this pins.
    expect(written).toHaveLength(2);
    expect(written.map((row) => row.channel)).toEqual(["IN_APP", "SMS"]);
    expect(result.skipped).toEqual([]);
    // Whether a row leaves the queue is a carrier question, never a consent one. With sending switched
    // off in a test run the SMS is waiting, not sent, and nothing claims otherwise (ST-042).
    expect(result.sent).toEqual(["In-app"]);
    expect(result.waiting).toEqual(["SMS"]);
  });

  it("still honours the family's own channel choices", async () => {
    const result = await notifyGuardian("s1", "g1", "Attendance alert", "…", ["In-app"]);
    expect(result.sent).toEqual(["In-app"]);
    expect(written.every((row) => row.channel === "IN_APP")).toBe(true);
  });
});

describe("the consent line still holds for the sends it governs", () => {
  it("leaves a family who never agreed out of a school-wide send", () => {
    const family = (id: string, consented: boolean): Family => ({ id, name: id, phone: "08030000000", email: `${id}@x.ng`, canSms: true, canEmail: true, userId: id, language: "English", children: ["Ada"], arms: ["JSS 1 A"], consented });
    const plan = new FamilyDispatchService().plan("SMS", "Resumption is Monday.", [family("a", true), family("b", false)], "Resumption", { requireConsent: true });
    expect(plan.reach).toBe(1);
    expect(plan.rows.find((row) => !row.reachable)?.reason).toBe(NO_CONSENT);
  });

  it("tells the parent that much, and not that only an emergency reaches them", () => {
    const channels = CONSENT_DEFAULTS.find((type) => type.code === "channels")!;
    expect(channels.blocks).toBe(WITHOUT_CHANNEL_CONSENT);
    expect(channels.blocks).toMatch(/still reach them/);
  });
});

describe("a school that wrote its own consent list is not left holding the old promise", () => {
  const row = (blocks: string) => ({ id: "c1", code: "channels", name: "Notification channels", data: { short: "Channels", who: "Every guardian", required: true, covers: "SMS, email and WhatsApp", blocks, scope: "family" }, updatedAt: new Date("2026-06-01") });

  it("replaces the retired wording in a list copied from the old defaults", async () => {
    ownList.length = 0;
    ownList.push(row(RETIRED_CHANNEL_BLOCKS));
    const types = await loadConsentTypes("s1");
    expect(types.find((type) => type.code === "channels")!.blocks).toBe(WITHOUT_CHANNEL_CONSENT);
  });

  it("leaves wording the school wrote itself alone", async () => {
    ownList.length = 0;
    ownList.push(row("Ask the office before anything is sent"));
    const types = await loadConsentTypes("s1");
    expect(types.find((type) => type.code === "channels")!.blocks).toBe("Ask the office before anything is sent");
  });
});
