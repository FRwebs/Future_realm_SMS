import type { Metadata } from "next";

import { AppraisalHistoryView } from "@/components/modules/staff-access-views";

export const metadata: Metadata = { title: "Staff & Access · Appraisal history", description: "Every closed appraisal cycle, for every person." };

export default function AppraisalHistoryPage() {
  return <AppraisalHistoryView />;
}
