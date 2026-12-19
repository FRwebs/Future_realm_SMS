"use client";

import { useState } from "react";

const types = [
  { value: "ACCESS", label: "See what you hold about me" },
  { value: "EXPORT", label: "Give me a copy" },
  { value: "RECTIFICATION", label: "Correct something" },
  { value: "ERASURE", label: "Delete my data" },
  { value: "GRIEVANCE", label: "Make a complaint" }
];

export function DataRequestForm() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ reference: string; routed: boolean } | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/v1/public/data-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requesterName: form.get("name"),
          requesterEmail: form.get("email"),
          type: form.get("type"),
          schoolName: form.get("school") || undefined,
          details: form.get("details")
        })
      });
      const body = (await response.json()) as { ok?: boolean; error?: string; message?: string; data?: { reference: string; routed: boolean } };
      if (!response.ok || body.ok === false || !body.data) {
        setError(body.error ?? body.message ?? "We could not record your request. Please try again.");
        return;
      }
      setDone(body.data);
    } catch {
      setError("We could not reach the server. Please try again.");
    } finally {
      setPending(false);
    }
  }

  if (done) {
    return (
      <div className="rounded-[14px] border border-[#cfe7d7] bg-[#f2fbf5] p-5" role="status">
        <h2 className="font-(--font-heading) text-[19px] font-bold">Request received</h2>
        <p className="mt-2 text-[14px] leading-6 text-[#435048]">
          Your reference is <strong>{done.reference}</strong>. Keep it and quote it if you write to us. We will answer at the email address you gave, within 30 days.{" "}
          {done.routed ? "We have passed it to the school." : "We are finding the school that holds your data and will pass it on."}
        </p>
      </div>
    );
  }

  const field = "mt-1 w-full rounded-[10px] border border-[#dee8e2] px-3 py-2.5 text-[14px]";
  return (
    <form onSubmit={submit} className="grid gap-4">
      <label className="text-[13px] font-semibold">Your name<input name="name" required minLength={2} className={field} /></label>
      <label className="text-[13px] font-semibold">Your email<input name="email" type="email" required className={field} /></label>
      <label className="text-[13px] font-semibold">What do you want?
        <select name="type" required className={field}>{types.map((type) => <option key={type.value} value={type.value}>{type.label}</option>)}</select>
      </label>
      <label className="text-[13px] font-semibold">School name (if you know it)<input name="school" className={field} /></label>
      <label className="text-[13px] font-semibold">Tell us more<textarea name="details" required minLength={10} rows={5} className={field} /></label>
      {error ? <p className="text-[13px] font-semibold text-[#b3261e]" role="alert">{error}</p> : null}
      <button type="submit" disabled={pending} className="rounded-[10px] bg-[#0d2315] px-4 py-3 text-[14px] font-bold text-white disabled:opacity-60">{pending ? "Sending…" : "Send request"}</button>
    </form>
  );
}
