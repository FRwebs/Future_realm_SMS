import type { Metadata } from "next";

import { LeavePersonView } from "@/components/modules/staff-access-views";

export const metadata: Metadata = { title: "Staff & Access · Leave", description: "One person's leave: what is left and what has been taken." };

export default async function LeavePersonPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <LeavePersonView id={id} />;
}
