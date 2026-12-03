import type { Metadata } from "next";

import { BulkImportView } from "@/components/modules/bulk-import-view";

export const metadata: Metadata = { title: "Student Records · Import", description: "Bring students and parents in from a file, checked and approved before anything is written." };

export default async function ImportStudentsPage({ searchParams }: { searchParams: Promise<{ batch?: string }> }) {
  return <BulkImportView area="people" batchId={(await searchParams).batch} />;
}
