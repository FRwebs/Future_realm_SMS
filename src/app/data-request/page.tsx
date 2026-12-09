import Link from "next/link";

import { DataRequestForm } from "@/components/forms/data-request-form";

export const metadata = { title: "Ask about your data — FutureRealm SMS" };

export default function DataRequestPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-white px-6 py-10 text-[#0d2315]">
      <div className="w-full max-w-[520px]">
        <Link href="/login" className="font-(--font-heading) text-lg font-extrabold">FutureRealm SMS</Link>
        <h1 className="mt-8 font-(--font-heading) text-[26px] font-bold tracking-[-0.01em]">Ask about your data</h1>
        <p className="mb-7 mt-1.5 text-[13.5px] leading-6 text-[#5f6e65]">
          You can ask to see, correct, receive a copy of or delete the information a school holds about you or your child. We write your request down, confirm it by email and pass it to the school the same working day. The school has 30 days to answer.
        </p>
        <DataRequestForm />
      </div>
    </main>
  );
}
