import { communicationCenterLiveTab } from "@/lib/modules/live/m12-communication-center";

const audiences = [
  { key: "Guardians", matched: 341, unreachable: 0, noConsent: 303, reach: 38, credits: 38, naira: 144.4, description: "Every guardian" },
  { key: "Staff", matched: 40, unreachable: 0, reach: 40, credits: 0, naira: 0, description: "All staff" },
];
vi.mock("@/lib/api/server", () => ({ apiGet: async () => audiences, observe: () => undefined }));

type Field = { label: string; kind: string; by?: { field: string; and?: string; cases: Record<string, { value: string; hint?: string }> }; value?: string };
type Panel = { type: string; title?: string; tag?: string; meta?: string; body?: string; acts?: unknown[]; fields?: Field[]; submit?: { map?: Record<string, string> } };

const compose = async (to: string) => {
  const tab = await communicationCenterLiveTab("compose", { to });
  const panels = tab!.rows.flatMap((entry) => entry.panels as unknown as Panel[]);
  return { note: panels.find((panel) => panel.type === "note")!, message: panels.find((panel) => panel.type === "form" && panel.title === "Message")!, audience: panels.find((panel) => panel.type === "form" && panel.title === "Audience")! };
};

describe("composing a message to families", () => {
  it("carries the consent switch in the form that is previewed and sent", async () => {
    const { message, audience } = await compose("Guardians");
    const toggle = message.fields!.find((field) => field.kind === "toggle");
    expect(toggle?.label).toBe("Only families who consented to notifications");
    expect(message.submit!.map).toMatchObject({ "Only families who consented to notifications": "requireConsent" });
    // It used to sit in the Audience form, which has no submit — so the choice never travelled.
    expect(audience.fields!.some((field) => field.kind === "toggle")).toBe(false);
  });

  it("shows what the send costs for the channel chosen, not always the SMS price", async () => {
    const { message } = await compose("Guardians");
    const cost = message.fields!.find((field) => field.label === "What it costs")!;
    expect(cost.by!.field).toBe("Channel");
    expect(cost.by!.cases["In-app · free"]!.value).toBe("Free — nothing is charged");
    expect(cost.by!.cases["SMS · ₦3.80 each"]!.value).toMatch(/38 SMS credits/);
    expect(cost.by!.cases.Email!.value).toBe("No SMS credits used");
  });

  it("moves the cost with the consent switch, so one screen never quotes two prices", async () => {
    const { message, audience } = await compose("Guardians");
    const cost = message.fields!.find((field) => field.label === "What it costs")!;
    expect(cost.by!.and).toBe("Only families who consented to notifications");
    // 38 families have agreed, 341 would be reached with the rule off: the credits scale with them.
    expect(cost.by!.cases["SMS · ₦3.80 each|off"]!.value).toMatch(/About 341 SMS credits/);
    expect(cost.by!.cases["SMS · ₦3.80 each|off"]!.hint).toMatch(/all 341 families/);
    expect(audience.tag).toMatch(/38 have agreed · 341 in all/);
    expect(message.meta).toMatch(/341 if consent is ignored/);
  });

  it("does not quote an SMS price in the summary line, and names what an emergency would reach", async () => {
    const { note } = await compose("Guardians");
    expect(note.title).toBe("38 people will receive this");
    expect(note.body).not.toMatch(/SMS credits ·/);
    expect(note.body).toMatch(/it would reach 341/);
    expect(JSON.stringify(note.acts)).not.toMatch(/Switch to in-app/);
  });

  it("has no consent switch for staff, who are not asked for it", async () => {
    const { message } = await compose("Staff");
    expect(message.fields!.some((field) => field.kind === "toggle")).toBe(false);
    expect(message.fields!.find((field) => field.label === "What it costs")!.value).toBe("Free — nothing is charged");
  });
});
