import type { Metadata } from "next";

import { BulkImportView } from "@/components/modules/bulk-import-view";

export const metadata: Metadata = { title: "Student Records · Import past attendance, fees and results", description: "Bring a child's past attendance, the fee balance owed and past results in from a file, checked and approved before anything is written." };

export default async function ImportHistoryPage({ searchParams }: { searchParams: Promise<{ batch?: string }> }) {
  return <BulkImportView area="history" batchId={(await searchParams).batch} />;
}
