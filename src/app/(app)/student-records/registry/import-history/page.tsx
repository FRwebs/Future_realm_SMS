import type { Metadata } from "next";

import { BulkImportView } from "@/components/modules/bulk-import-view";

export const metadata: Metadata = { title: "Student Records · Import past attendance and fees", description: "Bring a child's past attendance and the fee balance owed in from a file, checked and approved before anything is written." };

export default async function ImportHistoryPage({ searchParams }: { searchParams: Promise<{ batch?: string }> }) {
  return <BulkImportView area="history" batchId={(await searchParams).batch} />;
}
