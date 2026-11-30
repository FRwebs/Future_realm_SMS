import type { Metadata } from "next";

import { AppraisalHistoryView } from "@/components/modules/staff-access-views";

export const metadata: Metadata = { title: "Staff & Access · Appraisal history", description: "One person's rating, cycle after cycle." };

export default async function AppraisalPersonHistoryPage({ params }: { params: Promise<{ staffId: string }> }) {
  const { staffId } = await params;
  return <AppraisalHistoryView staffId={staffId} />;
}
