import { admissionsTab, loadAdmissionOptions, loadBoard } from "@/lib/modules/live/m8-admissions";
import { changesTab, loadChanges, safeguardingRows } from "@/lib/modules/live/m8-changes";
import { enrolDrawer } from "@/lib/modules/live/m8-forms";
import { loadEnrolOptions, loadMoveOptions, loadRegistry, registryTab } from "@/lib/modules/live/m8-registry";
import type { TabContent } from "@/lib/modules/panels";

/**
 * M08 Student Records, read from `/api/v1/student-records`.
 *
 * Three readings of one register: the Registry (every child, and the record each one opens),
 * Admissions (who is trying to get in, and what moves them on) and Changes (what has been asked
 * of a record, what is pending and what is incomplete).
 */
export async function studentRecordsLiveTab(tabSlug: string): Promise<TabContent | undefined> {
  if (tabSlug === "registry") {
    // The arms a child can be moved to serve only the move itself: someone who may not move anyone still reads the register.
    const [data, rooms, enrol] = await Promise.all([loadRegistry(), loadMoveOptions().catch(() => []), loadEnrolOptions()]);
    return registryTab(data, rooms, enrolDrawer(enrol));
  }
  if (tabSlug === "admissions") {
    const [board, options] = await Promise.all([loadBoard(), loadAdmissionOptions()]);
    return admissionsTab(board, options);
  }
  if (tabSlug === "changes") {
    const [data, registry, concerns] = await Promise.all([loadChanges(), loadRegistry().catch(() => null), safeguardingRows()]);
    const content = changesTab(data, registry);
    // A concern waiting on someone comes before the record's housekeeping: it must not sit below a list nobody scrolls to the end of.
    return concerns.length ? { ...content, rows: [...concerns, ...content.rows] } : content;
  }
  return undefined;
}
