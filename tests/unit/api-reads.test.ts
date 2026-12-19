import { ApiRequestError, apiJson } from "@/lib/api/client";
import { addressAvailabilityContract, agreementContract, aliveContract, backOfficeSchoolSearchContract, backOfficeUserSearchContract, fieldCheckContract, partnerChoicesContract, personSearchContract, teamChoicesContract } from "@/lib/api/contracts";

describe("the reads the quick searches, heartbeat and wizards make after a page has loaded", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("accepts what the API answers (shapes taken from its live answers)", () => {
    expect(agreementContract.safeParse({ version: "4.0", body: "DATA PROCESSING AGREEMENT" }).success).toBe(true);
    expect(agreementContract.safeParse(null).success).toBe(true);
    expect(personSearchContract.safeParse([{ id: "s1", name: "Daniel Adeyemi", detail: "GFC/25/CRE-09 · Crèche A" }]).success).toBe(true);
    expect(backOfficeSchoolSearchContract.safeParse([{ id: "x", name: "Greenfield", city: null, state: "Oyo" }]).success).toBe(true);
    expect(backOfficeUserSearchContract.safeParse([{ id: "u", name: "Tunde", email: "t@x.ng", role: "PRINCIPAL", schoolName: "Greenfield" }]).success).toBe(true);
    expect(aliveContract.safeParse({ idleMinutes: 30 }).success).toBe(true);
    expect(aliveContract.safeParse({}).success).toBe(true);
    expect(fieldCheckContract.safeParse({ problem: null }).success).toBe(true);
    expect(fieldCheckContract.safeParse({ problem: "Already in use", join: true }).success).toBe(true);
    expect(addressAvailabilityContract.safeParse({ available: false, reason: "Taken", suggestions: ["a-lagos"] }).success).toBe(true);
    expect(addressAvailabilityContract.safeParse({ available: true, reason: null }).success).toBe(true);
    expect(partnerChoicesContract.safeParse([{ id: "p", name: "Partner", status: "ACTIVE" }]).success).toBe(true);
    expect(teamChoicesContract.safeParse([{ id: "t", name: "Amina", email: "a@x.sms", role: "SUPER_ADMIN", status: "ACTIVE" }]).success).toBe(true);
  });

  it("refuses a wrong shape instead of letting the page carry on with it", () => {
    expect(personSearchContract.safeParse([{ id: "s1", name: "Daniel" }]).success).toBe(false);
    expect(addressAvailabilityContract.safeParse({ available: "yes" }).success).toBe(false);
  });

  it("asks not to be answered from the browser's cache when a read says it must be fresh", async () => {
    const seen: RequestInit[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_path: string, init: RequestInit) => { seen.push(init); return new Response(JSON.stringify({ ok: true, data: { idleMinutes: 30 } }), { status: 200 }); }));
    await apiJson("/api/v1/profile/me/alive", undefined, aliveContract, { fresh: true });
    await apiJson("/api/v1/profile/me/alive", undefined, aliveContract);
    expect(seen[0]!.cache).toBe("no-store");
    expect(seen[1]!.cache).toBeUndefined();
  });

  it("tells a signed-out heartbeat apart from being offline, by the status it carries", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: false, error: "Sign in again." }), { status: 401 })));
    const error = await apiJson("/api/v1/profile/me/alive", undefined, aliveContract).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ApiRequestError);
    expect((error as ApiRequestError).status).toBe(401);
  });
});
