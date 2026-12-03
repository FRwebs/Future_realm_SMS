"use client";

import { useState } from "react";

import { sendJsonForData } from "@/lib/modules/submit";

type Plan = { channel: string; label: string; reach: number; left: number; credits: number; balance: number | null; short: boolean };
type Outcome = {
  families: number; reached: number; unreached: string[]; channels: Plan[]; smsNaira: number; sent: boolean;
  results?: Array<{ label: string; reach: number; failed: string | null }>;
};

const button = "rounded-[10px] px-[16px] py-[10px] text-[12.5px] font-semibold disabled:opacity-50";

/** Write it, see exactly who it reaches and what it costs, then send. Two steps, so one tap never texts every family. */
export function EmergencyBroadcast() {
  const [body, setBody] = useState("");
  const [check, setCheck] = useState<Outcome | null>(null);
  const [sent, setSent] = useState<Outcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(confirm: boolean) {
    setBusy(true);
    setError(null);
    try {
      const out = (await sendJsonForData("/api/v1/communication-center/emergency", "POST", { body, confirm })) as Outcome;
      if (confirm) setSent(out);
      else setCheck(out);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That could not be done.");
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <section role="status" className="rounded-[14px] border border-[#DEE8E2] bg-white p-[18px]">
        <h2 className="text-[13px] font-semibold text-[#0D2315]">Sent to {sent.reached} of {sent.families} families</h2>
        <ul className="mt-[8px] grid gap-[4px] text-[12px] text-[#435048]">
          {sent.results?.map((row) => <li key={row.label}>{row.label}: {row.failed ? `not sent — ${row.failed}` : `${row.reach} sent or queued`}</li>)}
        </ul>
        {sent.unreached.length ? <p className="mt-[8px] text-[11.5px] font-semibold text-[#A32B2B]">Reach these another way: {sent.unreached.join(", ")}.</p> : null}
      </section>
    );
  }

  return (
    <div className="grid gap-[12px]">
      <section className="rounded-[14px] border border-[#DEE8E2] bg-white p-[18px]">
        <label className="grid gap-[6px] text-[11px] font-semibold text-[#0D2315]">
          What has happened, and what should families do?
          <textarea
            value={body}
            onChange={(event) => { setBody(event.target.value); setCheck(null); }}
            rows={5}
            className="w-full rounded-[10px] border border-[#DEE8E2] px-[11px] py-[9px] text-[13px] font-normal"
          />
        </label>
        {error ? <p role="alert" className="mt-[8px] text-[11.5px] font-semibold text-[#A32B2B]">{error}</p> : null}
        <div className="mt-[10px] flex justify-end">
          <button type="button" disabled={busy || body.trim().length < 8} onClick={() => run(false)} className={`${button} bg-[#0D2315] text-white`}>
            {busy && !check ? "Counting…" : "Check who it reaches"}
          </button>
        </div>
      </section>

      {check ? (
        <section className="rounded-[14px] border border-[#F0D3D3] bg-[#FDF7F7] p-[18px]">
          <h2 className="text-[13px] font-semibold text-[#0D2315]">{check.reached} of {check.families} families can be reached</h2>
          <ul className="mt-[8px] grid gap-[4px] text-[12px] text-[#435048]">
            {check.channels.map((plan) => (
              <li key={plan.channel}>
                <strong>{plan.label}</strong>: {plan.reach} reached{plan.left ? `, ${plan.left} cannot be` : ""}
                {plan.credits ? ` · ${plan.credits} credits (balance ${plan.balance})` : ""}
                {plan.short ? " — not enough credits, so this channel will be skipped" : ""}
              </li>
            ))}
          </ul>
          {check.unreached.length ? <p className="mt-[8px] text-[11.5px] font-semibold text-[#A32B2B]">No channel reaches: {check.unreached.join(", ")}.</p> : null}
          <div className="mt-[12px] flex justify-end">
            <button type="button" disabled={busy || !check.reached} onClick={() => run(true)} className={`${button} bg-[#B23B3B] text-white`}>
              {busy ? "Sending…" : `Send to ${check.reached} families now`}
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
