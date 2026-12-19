"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Modal } from "@/components/ui/modal";
import { COUNTRY_NAMES, geoFor } from "@/lib/onboarding/geo";
import { lgasFor } from "@/lib/onboarding/nigeria-lgas";

type Location = { address: string; city: string; country: string; state: string; lga: string };

const inputClass = "w-full rounded-[9px] border-[1.5px] border-[#dee8e2] bg-white px-[11.5px] py-[10px] text-[12px] text-[#0d2315] outline-hidden transition focus:border-[#12796a]";

function csrf() {
  return document.cookie.split("; ").find((item) => item.startsWith("fr_csrf="))?.split("=")[1] ?? "";
}

/**
 * Correcting a school's place on the map. State and LGA are a chain: a state belongs to one country and an LGA to one state, so
 * moving up the chain clears what hung below it, and where the country has a list of its own the LGA is chosen from that list
 * rather than typed, because an LGA written five ways is five different answers to a ministry return.
 */
export function EditSchoolLocation({ schoolId, current }: { schoolId: string; current: Partial<Location> }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [value, setValue] = useState<Location>({
    address: current.address ?? "",
    city: current.city ?? "",
    country: current.country || "Nigeria",
    state: current.state ?? "",
    lga: current.lga ?? "",
  });

  const geo = geoFor(value.country);
  const lgas = lgasFor(value.country, value.state);
  // A state the list does not know (an older free-text value) stays selectable so saving does not silently change it.
  const states = value.state && !geo.divisions.includes(value.state) ? [value.state, ...geo.divisions] : geo.divisions;
  const lgaChoices = value.lga && lgas.length && !lgas.includes(value.lga) ? [value.lga, ...lgas] : lgas;
  const set = (patch: Partial<Location>) => setValue((before) => ({ ...before, ...patch }));

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/super-admin/schools/${schoolId}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrf() },
        body: JSON.stringify(value),
      });
      const body = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!response.ok || body.ok === false) throw new Error(body.error ?? "The location was not saved.");
      setOpen(false);
      router.refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The location was not saved.");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="rounded-[8px] border border-[#cfddd5] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#435048] hover:bg-[#f1f8f4]">
        Edit location
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title="Edit location" subtitle="Where this school is. The LGA is chosen from the state's own list." size="report">
        <form onSubmit={save} className="grid gap-4 p-1">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-[11px] font-semibold text-[#435048]">
              <span className="mb-[6.5px] block">Country</span>
              <select
                value={value.country}
                onChange={(event) => set({ country: event.target.value, state: geoFor(event.target.value).divisions[0] ?? "", lga: "" })}
                className={inputClass}
              >
                {COUNTRY_NAMES.map((name) => <option key={name}>{name}</option>)}
              </select>
            </label>
            <label className="block text-[11px] font-semibold text-[#435048]">
              <span className="mb-[6.5px] block">{geo.level1Label}</span>
              <select value={value.state} onChange={(event) => set({ state: event.target.value, lga: "" })} className={inputClass}>
                <option value="">{`Choose a ${geo.level1Label.toLowerCase()}`}</option>
                {states.map((name) => <option key={name}>{name}</option>)}
              </select>
            </label>
            <label className="block text-[11px] font-semibold text-[#435048]">
              <span className="mb-[6.5px] block">{geo.level2Label}</span>
              {lgaChoices.length ? (
                <select value={value.lga} onChange={(event) => set({ lga: event.target.value })} className={inputClass}>
                  <option value="">{`Choose an ${geo.level2Label}`}</option>
                  {lgaChoices.map((name) => <option key={name}>{name}</option>)}
                </select>
              ) : (
                <input value={value.lga} onChange={(event) => set({ lga: event.target.value })} placeholder={geo.level2Label} className={inputClass} />
              )}
            </label>
            <label className="block text-[11px] font-semibold text-[#435048]">
              <span className="mb-[6.5px] block">City</span>
              <input value={value.city} onChange={(event) => set({ city: event.target.value })} className={inputClass} />
            </label>
            <label className="block text-[11px] font-semibold text-[#435048] sm:col-span-2">
              <span className="mb-[6.5px] block">Registered address</span>
              <input value={value.address} onChange={(event) => set({ address: event.target.value })} className={inputClass} />
            </label>
          </div>
          {message ? <p role="alert" className="rounded-[9px] bg-[#fdf3f3] px-3 py-2 text-[12px] text-[#b23b3b]">{message}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="rounded-[9px] border border-[#cfddd5] bg-white px-4 py-2 text-[12px] font-semibold text-[#435048]">Cancel</button>
            <button type="submit" disabled={pending} className="btn-primary rounded-[9px] px-4 py-2 text-[12px] disabled:opacity-60">{pending ? "Saving…" : "Save location"}</button>
          </div>
        </form>
      </Modal>
    </>
  );
}
