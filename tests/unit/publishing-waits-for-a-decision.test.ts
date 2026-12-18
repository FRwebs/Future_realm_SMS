import { describe, expect, it } from "vitest";

import { publishDrawer } from "@/lib/modules/live/m6-forms";

/**
 * Publishing a report card cannot be taken back once a family has read it, so a school may route it
 * for a decision. Where it is routed, the sheet has to say so *before* the click: the person must not
 * learn from the result that nothing went out. Where it is not routed, nothing about the old sheet
 * may change.
 */
const base = {
  label: "JSS 1 Gold",
  ready: 3,
  total: 3,
  scope: { arms: ["arm-1"] },
  reversibleMinutes: 60,
  withholdForDebt: false,
  term: "First Term",
};

const factRow = (spec: ReturnType<typeof publishDrawer>, label: string) => (spec.facts ?? []).find((fact) => fact[0] === label);

describe("publishing waits for a decision where the school routes it", () => {
  it("asks, and says who decides, when the school routes publication", () => {
    const spec = publishDrawer({ ...base, decidedBy: "Principal" });

    expect(spec.commitLabel).toBe("Send it for a decision");
    expect(spec.sub).toContain("decided by the Principal");
    expect(factRow(spec, "Decided by")?.[1]).toBe("Principal");
  });

  it("never claims a routed publication has reached a family", () => {
    const spec = publishDrawer({ ...base, decidedBy: "Proprietor" });

    expect(spec.commitDone).toBe("Sent for a decision");
    expect(spec.commitDoneBody).toContain("Nothing has been published");
    expect(spec.commitDoneBody).not.toContain("portals now");
  });

  it("publishes straight away, and says so, where no route is set", () => {
    const spec = publishDrawer({ ...base, decidedBy: null });

    expect(spec.commitLabel).toBe("Publish all 3");
    expect(spec.commitDone).toBe("3 cards published");
    expect(spec.commitDoneBody).toContain("student and guardian portals now");
    expect(factRow(spec, "Decided by")).toBeUndefined();
    expect(factRow(spec, "Goes to")?.[2]).toBe("Both at once, free, instantly");
  });

  it("reads the same as it always did when no route is passed at all", () => {
    expect(publishDrawer(base)).toEqual(publishDrawer({ ...base, decidedBy: null }));
  });

  it("still sends to the same endpoint, so the server decides what asking means", () => {
    const routed = publishDrawer({ ...base, decidedBy: "Principal" });
    const direct = publishDrawer({ ...base, decidedBy: null });

    expect(routed.submit?.endpoint).toBe(direct.submit?.endpoint);
    expect(routed.submit?.body).toEqual(direct.submit?.body);
  });
});
