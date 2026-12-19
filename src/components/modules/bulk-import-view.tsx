import { AccessDenied } from "@/components/feedback/access-denied";
import { ReadOnlyFence } from "@/components/layout/read-only";
import { BulkImport, type ImportBatch, type ImportList } from "@/components/modules/bulk-import";
import { ModuleWorkspace } from "@/components/modules/module-workspace";
import { apiGet } from "@/lib/api/server";

/** The import page for one area: the registry (children and their parents) or the staff directory. */
export async function BulkImportView({ area, batchId }: { area: "people" | "staff" | "history"; batchId?: string }) {
  const base = `/api/v1/school-import/${area}`;
  const list = await apiGet<ImportList>(base).catch(() => null);
  const back = area === "staff" ? { label: "Back to People", href: "/staff-access/directory" } : { label: "Back to the Registry", href: "/student-records/registry" };
  if (!list) return <AccessDenied backHref={back.href} />;
  const batch = batchId ? await apiGet<ImportBatch>(`${base}/batches/${encodeURIComponent(batchId)}`).catch(() => null) : null;
  return (
    <ModuleWorkspace
      eyebrow={area === "staff" ? "Staff & Access" : "Student Records"}
      title={area === "staff" ? "Import staff" : area === "history" ? "Import past attendance, fee balances and results" : "Import students and parents"}
      description="Bring records in from a file. You see every problem and what will land before anything is written."
      rows={[]}
      back={back}
    >
      <ReadOnlyFence><BulkImport key={batch?.id ?? "new"} area={area} list={list} batch={batch} /></ReadOnlyFence>
    </ModuleWorkspace>
  );
}
