import { communicationCenterLiveTab } from "@/lib/modules/live/m12-communication-center";

/**
 * A channel with nothing behind it cannot be chosen.
 *
 * SMS was offered in Compose, ticked from the start and priced at ₦3.80 each, while no provider was
 * connected and nothing it sent would leave the building. An owner could write to every family,
 * press send, be charged nothing and told nothing, and believe the families had been reached
 * (MO-011). In-app is never paused: that is this system writing to its own people.
 */

const audiences = [
  { key: "Guardians", matched: 341, unreachable: 0, noConsent: 303, reach: 38, credits: 38, naira: 144.4, description: "Every guardian" },
  { key: "Staff", matched: 40, unreachable: 0, reach: 40, credits: 0, naira: 0, description: "All staff" },
];

/** What /api/v1/delivery/status says this school's channels can do. */
let status: unknown = null;

vi.mock("@/lib/api/server", () => ({
  apiGet: async (path: string) => (path.includes("/delivery/status") ? status : audiences),
  observe: () => undefined,
}));

type Field = { label: string; kind: string; value?: string; options?: string[]; unavailable?: Record<string, string> };
type Panel = { type: string; title?: string; fields?: Field[] };

const carrier = (channel: string, configured: boolean) => ({ channel, provider: "someone", configured });

async function channelField() {
  const tab = await communicationCenterLiveTab("compose", { to: "Guardians" });
  const panels = tab!.rows.flatMap((entry) => entry.panels as unknown as Panel[]);
  const message = panels.find((panel) => panel.type === "form" && panel.title === "Message")!;
  return message.fields!.find((field) => field.label === "Channel")!;
}

describe("the channel a message is sent on", () => {
  it("cannot be a channel with no provider behind it, and says why", async () => {
    status = { enabled: true, carriers: [carrier("SMS", false), carrier("EMAIL", true), carrier("WHATSAPP", false)] };
    const field = await channelField();

    // Still on the page: an owner has to see that SMS exists and why it will not go.
    expect(field.options).toContain("SMS · ₦3.80 each");
    expect(field.unavailable).toMatchObject({ "SMS · ₦3.80 each": "paused · no provider", "Rich messaging": "paused · no provider" });
    expect(field.unavailable?.Email).toBeUndefined();
    expect(field.unavailable?.["In-app · free"]).toBeUndefined();
  });

  it("does not open on a paused channel, however the page was reached", async () => {
    // It opened on SMS by default, ticked and priced, with nothing behind it.
    status = { enabled: true, carriers: [carrier("SMS", false), carrier("EMAIL", false), carrier("WHATSAPP", false)] };
    expect((await channelField()).value).toBe("In-app · free");
  });

  it("pauses every outside channel while delivery itself is switched off", async () => {
    status = { enabled: false, carriers: [carrier("SMS", true), carrier("EMAIL", true), carrier("WHATSAPP", true)] };
    const field = await channelField();
    expect(Object.keys(field.unavailable ?? {}).sort()).toEqual(["Email", "Rich messaging", "SMS · ₦3.80 each"]);
    expect(field.value).toBe("In-app · free");
  });

  it("stops nobody when the status cannot be read, which is not the same as paused", async () => {
    status = null;
    const field = await channelField();
    expect(field.unavailable).toBeUndefined();
    expect(field.value).toBe("SMS · ₦3.80 each");
  });

  it("leaves every channel open when each has a provider and delivery is on", async () => {
    status = { enabled: true, carriers: [carrier("SMS", true), carrier("EMAIL", true), carrier("WHATSAPP", true)] };
    const field = await channelField();
    expect(field.unavailable).toBeUndefined();
  });
});
