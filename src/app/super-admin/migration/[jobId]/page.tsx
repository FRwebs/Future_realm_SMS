import Link from "next/link";

import { apiGetEnvelope } from "@/lib/api/server";

import { JobRecords, type JobRecordsView } from "./_job-records";

/** The records of one migration: upload, check, send to the school to approve, take back, and the report. */
export default async function MigrationJobPage({ params }: { params: Promise<{ jobId: string }> }) {
  const { jobId } = await params;
  const { data } = await apiGetEnvelope<JobRecordsView>(`/api/super-admin/migration/jobs/${encodeURIComponent(jobId)}/records`);
  if (!data) return null;
  return (
    <div className="grid gap-[14px]">
      <Link href="/super-admin/migration?tab=jobs" className="justify-self-start text-[12px] font-semibold text-(--color-text-accent)">← Migration jobs</Link>
      <h1 className="text-[20px] font-bold text-(--color-text-primary)">{data.job.schoolName} · records</h1>
      <JobRecords view={data} />
    </div>
  );
}
