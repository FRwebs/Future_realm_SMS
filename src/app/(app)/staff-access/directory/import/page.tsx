import type { Metadata } from "next";

import { BulkImportView } from "@/components/modules/bulk-import-view";

export const metadata: Metadata = { title: "Staff & Access · Import", description: "Bring staff in from a file, checked and approved before anything is written." };

export default async function ImportStaffPage({ searchParams }: { searchParams: Promise<{ batch?: string }> }) {
  return <BulkImportView area="staff" batchId={(await searchParams).batch} />;
}
