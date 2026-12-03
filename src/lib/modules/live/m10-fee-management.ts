import { collectionsTab, formClassTab, loadCollections, loadFormClass } from "@/lib/modules/live/m10-collections";
import { historyTab, loadHistory } from "@/lib/modules/live/m10-history";
import { loadReview, reviewTab } from "@/lib/modules/live/m10-review";
import { loadStructureOptions, loadStructures, structuresTab } from "@/lib/modules/live/m10-structures";
import type { TabContent } from "@/lib/modules/panels";

/**
 * M10 Fee Management, read from `/api/v1/fee-management`.
 *
 * Four readings of one ledger: Collections (who owes, and what came in), Structures (what each
 * group of classes is charged), Review (supervising the bursary) and History (every term and
 * every receipt). A family's balance, a structure's expected figure and a receipt are each
 * derived once on the server, so a screen never contradicts the one beside it.
 */

/** What somebody who is sent no amounts is told on the tabs that are nothing but amounts. */
function amountsWithheld(title: string): TabContent {
  return {
    title,
    desc: "This tab is made of fee amounts.",
    rows: [{ cols: "1fr", panels: [{ type: "note", tone: "offline", icon: "M7 10.5V8a5 5 0 0 1 10 0v2.5M5.5 10.5h13v9h-13z", title: "Amounts are not shown to you", body: "Your role does not include fee amounts. Collections shows who has paid; the Bursar has the figures." }] }],
  };
}

const TITLES: Record<string, string> = { structures: "Fee structures", review: "Fee review", history: "Fee history" };

export async function feeManagementLiveTab(tabSlug: string): Promise<TabContent | undefined> {
  // The server says how much of the fees this person may see; the screen never decides it from their job title.
  const status = await loadFormClass().catch(() => null);
  if (status?.sight && status.sight !== "amounts") {
    if (tabSlug === "collections") return formClassTab(status);
    if (TITLES[tabSlug]) return amountsWithheld(TITLES[tabSlug]);
  }
  if (tabSlug === "collections") return collectionsTab(await loadCollections());
  if (tabSlug === "structures") {
    const [data, options] = await Promise.all([loadStructures(), loadStructureOptions()]);
    return structuresTab(data, options.terms, options.current);
  }
  if (tabSlug === "review") return reviewTab(await loadReview());
  if (tabSlug === "history") return historyTab(await loadHistory());
  return undefined;
}
