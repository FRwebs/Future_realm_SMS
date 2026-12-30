import { describe, expect, it } from "vitest";

import { scrubStudentRecord } from "@/lib/modules/live/teacher-scrub";
import type { TabContent } from "@/lib/modules/panels";

/**
 * A form master reading a child's record was offered the registry's own "Request a record change".
 * That button lists the whole school's children and posts to an endpoint a teacher has no
 * permission for, so the child showed as a raw id with "Nobody matches that", and the last step was
 * refused outright. The scrub only knew the words "change request", never the button's actual
 * label. The teacher's own version of the request is added after the scrub runs, and must survive
 * it (ST-054).
 */
const page = (launchers: Array<{ label: string }>, extra: Partial<TabContent> = {}): TabContent =>
  ({ launchers, rows: [], ...extra }) as unknown as TabContent;

const labels = (content: TabContent) => (content.launchers ?? []).map((action) => action.label);

describe("what a teacher's view of a child's record carries", () => {
  it("drops the registry's Request a record change", () => {
    const out = scrubStudentRecord(page([{ label: "Request a record change" }, { label: "Message the guardian" }]));
    expect(labels(out)).toEqual(["Message the guardian"]);
  });

  it("still drops the same thing written the other way round", () => {
    const out = scrubStudentRecord(page([{ label: "Open the change request" }, { label: "Preview the report card" }]));
    expect(labels(out)).toEqual(["Preview the report card"]);
  });

  it("drops money and discipline with it", () => {
    const out = scrubStudentRecord(page([{ label: "Record a payment" }, { label: "The discipline file" }, { label: "Open the invoice" }, { label: "Open JSS 3 B" }]));
    expect(labels(out)).toEqual(["Open JSS 3 B"]);
  });

  it("takes the primary away when it is not a teacher's to press", () => {
    const out = scrubStudentRecord(page([], { primary: { label: "Publish the report card" } } as Partial<TabContent>));
    expect(out.primary).toBeUndefined();
  });

  it("leaves a panel of facts without the fee line, and keeps the rest", () => {
    const content = page([], {
      rows: [{ cols: "1fr", panels: [{ type: "facts", title: "Identity", facts: [["Full name", "Adaobi Adeyemi"], ["Outstanding balance", "₦42,000"]] }] }],
    } as unknown as Partial<TabContent>);
    const out = scrubStudentRecord(content);
    const panel = out.rows![0].panels[0] as unknown as { facts: Array<[string, string]> };
    expect(panel.facts).toEqual([["Full name", "Adaobi Adeyemi"]]);
  });
});
