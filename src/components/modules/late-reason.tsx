"use client";

/** Asked once for the sheet: why marks are going in after their window closed. It is kept in the audit log. */
export function LateReason({ closed, value, onChange }: { closed: string; value: string; onChange: (next: string) => void }) {
  return (
    <label className="block rounded-[12px] border px-[14px] py-[11px]" style={{ background: "#FDF6E7", borderColor: "#F2E4C6" }}>
      <span className="block text-[12px] font-bold" style={{ color: "#8A6410" }}>{closed}</span>
      <span className="mt-[4px] block text-[11px]" style={{ color: "#8A6410" }}>Late entry is allowed with a reason. Why are these marks late?</span>
      <input value={value} onChange={(event) => onChange(event.target.value)} className="mt-[7px] w-full rounded-[9px] border bg-white px-[11px] py-[8px] text-[12px]" style={{ borderColor: "#E3D3A8" }} />
    </label>
  );
}
