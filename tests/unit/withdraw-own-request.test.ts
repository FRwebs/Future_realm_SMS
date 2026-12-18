import { withdrawDrawer } from "@/lib/modules/live/m13-forms";
import { itemPage } from "@/lib/modules/live/m13-queue";
import type { ItemPage } from "@/lib/modules/live/m13-types";

/**
 * SA-178: nobody could take back a request they had raised themselves.
 *
 * A withdrawal is not a decision — there is nobody to refuse it — so it asks for no reason and
 * does not travel the route. It is offered only to the person who asked, only while the request
 * is still waiting, and only where the module that holds it can really unwind it.
 */

const page = (over: Partial<ItemPage> = {}): ItemPage =>
  ({
    key: "FEE_WAIVER:w1",
    type: "FEE_WAIVER",
    typeName: "Fee waiver",
    title: "Ibrahim Salisu · waiver of ₦45,000",
    summary: "Hardship",
    requester: { id: "u1", name: "Ngozi Eze", role: "Bursar" },
    approver: "Principal",
    second: "",
    state: "Awaiting",
    step: 1,
    age: 4,
    escalatesIn: 3,
    overdue: false,
    escalated: false,
    blocking: null,
    evidence: null,
    href: "/fee-management/review",
    requestedAt: "2026-12-10T09:00:00Z",
    decided: null,
    next: null,
    position: null,
    of: 0,
    messages: [],
    route: { approver: "Principal", second: "", escalateDays: 3, escalateTo: "The Proprietor", evidence: false, why: "", bulk: false },
    context: { request: [["What", "A waiver"]], downstream: [], evidence: [], context: [], table: null },
    can: { decide: false, comment: true, withdraw: true },
    ...over,
  }) as ItemPage;

const labels = (p: ItemPage) => (itemPage(p, "request").content.launchers ?? []).map((entry) => entry.label);

describe("taking your own request back", () => {
  it("offers it to the person who asked, and to nobody else", () => {
    expect(labels(page())).toContain("Withdraw this request");
    expect(labels(page({ can: { decide: true, comment: true, withdraw: false } }))).not.toContain("Withdraw this request");
  });

  it("does not offer it once the request has been decided", () => {
    const done = page({ decided: { outcome: "Approved", by: "The Principal", at: "2026-12-12T09:00:00Z", tookDays: 2, note: null } } as Partial<ItemPage>);
    expect(labels(done)).not.toContain("Withdraw this request");
  });

  it("asks for no reason, because nobody is refusing it", () => {
    const drawer = withdrawDrawer({ key: "FEE_WAIVER:w1", title: "A waiver", typeName: "Fee waiver" });
    const note = drawer.fields?.find((field) => field.kind === "area");
    expect(note).toBeTruthy();
    expect(note?.required).toBeFalsy();
  });

  it("sends it to the withdraw endpoint, not to the one that records a decision", () => {
    const drawer = withdrawDrawer({ key: "FEE_WAIVER:w1", title: "A waiver", typeName: "Fee waiver" });
    expect(drawer.submit?.endpoint).toContain("/withdraw");
    expect(drawer.submit?.endpoint).not.toContain("/decide");
    expect(drawer.submit?.map).toEqual({ "Why you are taking it back": "note" });
  });

  it("says plainly that nothing it asked for is applied", () => {
    const drawer = withdrawDrawer({ key: "LEAVE:l1", title: "Three days", typeName: "Staff leave" });
    expect(`${drawer.sub} ${drawer.commitDoneBody}`).toContain("nothing it asked for is applied");
  });
});
