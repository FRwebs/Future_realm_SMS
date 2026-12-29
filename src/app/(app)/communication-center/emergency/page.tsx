import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AccessDenied } from "@/components/feedback/access-denied";
import { EmergencyBroadcast } from "@/components/forms/emergency-broadcast";
import { getServerSession } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Emergency broadcast" };

const MAY_SEND = ["SUPER_ADMIN", "SCHOOL_OWNER", "PROPRIETOR", "PRINCIPAL"];

/** Where the red button leads: every family, on every channel that can reach them. Not the ordinary Compose, which leaves families out. */
export default async function EmergencyPage() {
  const session = await getServerSession();
  if (!session) redirect("/login");
  if (!MAY_SEND.includes(session.role)) return <AccessDenied backHref="/command-center/today" />;
  return (
    <div className="grid min-w-0 gap-[14px]">
      <Link href="/communication-center/sent" className="inline-flex w-fit items-center gap-[6px] text-[12px] font-semibold text-[#12796A] hover:underline">
        ← Back to Communication Center
      </Link>
      <section className="rounded-[15px] bg-[#7F1D1D] px-[19px] py-[15px] text-white">
        <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-white/60">Communication Center</p>
        <h1 className="mt-1 font-(family-name:--font-heading) text-[19px] font-extrabold">Emergency broadcast</h1>
        <p className="mt-1 text-[12px] text-white/75">Every family, on every channel that can reach them, at once. Notification consent and family settings do not apply. The check before it goes names the channels that will really deliver, and how many families that is. For emergencies only.</p>
      </section>
      <EmergencyBroadcast />
    </div>
  );
}
