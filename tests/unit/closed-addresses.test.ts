import { describe, expect, it } from "vitest";

import { ADDRESS_HOLD_MONTHS, syncClosedAddresses } from "../../backend/src/modules/web-address-registry/closed-addresses";

/** A stand-in for the database that remembers what it was asked to write. */
function fakeClient(schools: { closed: Array<{ id: string; statusChangedAt: Date | null; updatedAt: Date }>; reopened: Array<{ id: string }> }) {
  const writes: Array<{ where: Record<string, unknown>; data: Record<string, unknown> }> = [];
  const client = {
    school: { findMany: async (args: { where: { status: { in?: string[] } } }) => (args.where.status.in ? schools.closed : schools.reopened) },
    webAddressRecord: { updateMany: async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => { writes.push(args); return { count: 1 }; } }
  };
  return { client: client as never, writes };
}

describe("addresses of closed accounts", () => {
  it("holds a closed account's address for twelve months from the day it closed", async () => {
    const closedOn = new Date("2026-03-10T09:00:00Z");
    const { client, writes } = fakeClient({ closed: [{ id: "s1", statusChangedAt: closedOn, updatedAt: new Date("2026-06-01T00:00:00Z") }], reopened: [] });
    await syncClosedAddresses(client);
    expect(ADDRESS_HOLD_MONTHS).toBe(12);
    expect(writes).toHaveLength(1);
    expect(writes[0].where).toEqual({ schoolId: "s1", state: "LIVE" });
    expect(writes[0].data).toMatchObject({ state: "HELD", retiredAt: closedOn });
    expect((writes[0].data.releaseEligibleAt as Date).toISOString()).toBe("2027-03-10T09:00:00.000Z");
  });

  it("falls back to the last change when the close date was never recorded", async () => {
    const touched = new Date("2026-05-02T00:00:00Z");
    const { client, writes } = fakeClient({ closed: [{ id: "s2", statusChangedAt: null, updatedAt: touched }], reopened: [] });
    await syncClosedAddresses(client);
    expect(writes[0].data.retiredAt).toEqual(touched);
  });

  it("gives a reopened account its address back live, with no release date", async () => {
    const { client, writes } = fakeClient({ closed: [], reopened: [{ id: "s3" }] });
    await syncClosedAddresses(client);
    expect(writes).toEqual([{ where: { schoolId: { in: ["s3"] }, state: "HELD" }, data: { state: "LIVE", retiredAt: null, releaseEligibleAt: null } }]);
  });
});
