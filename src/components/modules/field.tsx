"use client";

import { useEffect } from "react";

import { AddableChecks, LinesField, MatrixField, PickerField } from "@/components/modules/field-extras";
import { smsPriceLine } from "@/lib/messaging/merge";
import type { FormField } from "@/lib/modules/panels";
import { CARD_BORDER, MUTED } from "@/lib/modules/tones";
import { usePhoneKind } from "@/components/layout/phone-shell";
import { tightFor } from "@/lib/ui/tight-copy";
import { useNarrow, useTightLine } from "@/components/modules/tight-line";

/*
  One input.

  The phone sizes are not decoration. Safari on iOS zooms the whole page in whenever a box with
  text under 16px is tapped, and then leaves it zoomed — so a 12px box turns every tap into a
  pinch back out. 44px is the smallest target a thumb hits reliably, and what the mobile design
  asks for; a 38px box misses (MO-024). The laptop keeps its own compact sizes.
*/
const CONTROL =
  "w-full min-w-0 rounded-[10px] border-[1.5px] px-[11.5px] py-[10px] text-[12px] font-medium leading-normal text-[#0D2315] outline-hidden min-h-[38px] box-border focus:border-[#12796A] max-md:min-h-[46px] max-md:rounded-[12px] max-md:px-[13px] max-md:text-[16px]";

/** Words in a label that say what a box holds, and so which keypad the phone should open for it. */
const ASKS_FOR_A_NUMBER = /\b(amount|amounts|price|fee|fees|cost|charge|balance|total|naira|₦|quantity|qty|marks?|score|percent|percentage|%|days?|weeks?|minutes?|periods?|capacity|limit|count|number of)\b/i;
const ASKS_FOR_A_PHONE = /\b(phone|mobile|telephone|whatsapp|msisdn)\b/i;
const ASKS_FOR_AN_EMAIL = /\b(e-?mail)\b/i;

/**
 * The keypad a phone should open for a box, and what the browser may offer to fill it with.
 *
 * Amounts, marks, phone numbers and email addresses were all plain text, so every one of them
 * opened the letter keyboard — a parent entering what they paid had to find the number row, and
 * an "@" was three taps away (MO-024). An explicit `type` on the field always wins; otherwise the
 * box is read from what it is for. A phone number stays `type="tel"` rather than `number`, which
 * would strip a leading zero and refuse a "+".
 */
function keypadFor(field: Extract<FormField, { kind: "text" }>): { type: string; inputMode?: "numeric" | "decimal" | "tel" | "email"; autoComplete?: string } {
  if (field.type) return { type: field.type };
  const label = field.label;
  if (ASKS_FOR_A_PHONE.test(label)) return { type: "tel", inputMode: "tel", autoComplete: "tel" };
  if (ASKS_FOR_AN_EMAIL.test(label)) return { type: "email", inputMode: "email", autoComplete: "email" };
  // A box with a figure's limits on it holds a figure, whatever it is called.
  if (field.amount || ASKS_FOR_A_NUMBER.test(label)) return { type: "text", inputMode: "decimal" };
  return { type: "text" };
}

import { cn } from "@/lib/utils/cn";

/**
 * One input, and the value it starts from.
 *
 * Extracted from panel-renderer so the drawer can use it too. The drawer is
 * imported *by* panel-renderer, so importing it back would be circular — and
 * an "Edit …" drawer that cannot render an input is the whole reason this
 * needed to move.
 */
export type AssetValue = { choice: string; data?: string; name?: string };
export type FileValue = { name: string; data: string; size: number };

/** What an asset field says about itself in a review, in words. */
export function assetSummary(value: unknown): string {
  const asset = value as AssetValue | undefined;
  if (!asset) return "";
  return asset.data && asset.name ? `${asset.choice} \u00b7 ${asset.name}` : asset.choice;
}

/** Shrinks an image to fit `edge` pixels on its longer side and returns it as a data URL. */
async function shrinkImage(file: File, edge = 320): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot prepare that image.");
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const png = canvas.toDataURL("image/png");
  // A photographed signature is large as a PNG and small as a JPEG; a logo is the reverse.
  const result = png.length > 60_000 ? canvas.toDataURL("image/jpeg", 0.82) : png;
  if (result.length > 90_000) throw new Error("That image is too detailed to keep. Use a simpler or smaller one.");
  return result;
}

/**
 * A photo, made small enough to attach as proof.
 *
 * Proof of a payment, a hospital card behind an absence, a letter behind a leave request: these
 * are photographed, and a phone photograph is 2–5 MB where the form accepts 1.5 (MO-052). Nobody
 * carries a resizing app to school, so the app does it: the picture is scaled to 1,600px on its
 * longer side and written back out as a JPEG, which is plenty to read a bank slip or a stamp by
 * and lands comfortably inside the limit.
 *
 * iPhones save as HEIC, which no browser will upload as an image the server can read. Decoding it
 * is the operating system's job, and Safari on an iPhone can — so the same canvas pass that
 * shrinks a photo also converts one. Where the browser cannot decode it (Chrome on Android, a
 * laptop opening an AirDropped file) this says so rather than sending bytes nothing can open.
 *
 * Returns null when the file is not an image at all, so a PDF goes through untouched.
 */
async function photoWithin(file: File, limitKb: number): Promise<{ name: string; data: string; size: number } | null> {
  const heic = /\.(heic|heif)$/i.test(file.name) || /^image\/(heic|heif)/i.test(file.type);
  const image = file.type.startsWith("image/") || heic;
  if (!image) return null;
  // A small JPEG or PNG is already fine; only a photo that is too big, or one nothing can read, is reworked.
  if (!heic && file.size <= limitKb * 1024) return null;

  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) {
    throw new Error(
      heic
        ? "This browser cannot read an iPhone HEIC photo. On the iPhone open Settings › Camera › Formats and choose “Most Compatible”, or share the photo as a JPEG."
        : "That image could not be read.",
    );
  }

  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot prepare that image.");

  // Each pass halves the quality floor, so a very large photograph still lands inside the limit.
  for (const [edge, quality] of [[1600, 0.82], [1280, 0.72], [1024, 0.62]] as const) {
    const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL("image/jpeg", quality);
    // A data URL is base64: three bytes become four characters.
    const bytes = Math.round((data.length - (data.indexOf(",") + 1)) * 0.75);
    if (bytes <= limitKb * 1024) {
      bitmap.close?.();
      return { name: file.name.replace(/\.(heic|heif|png|webp)$/i, ".jpg"), data, size: bytes };
    }
  }
  bitmap.close?.();
  throw new Error("That photo is too large even after shrinking. Take it again from further back, or send a PDF.");
}

export function initialValue(field: FormField): unknown {
  if (field.kind === "toggle") return field.on ?? false;
  if (field.kind === "checks") return field.checked ?? [];
  if (field.kind === "static") return field.value;
  if (field.kind === "picker") return field.checked ?? [];
  if (field.kind === "matrix") return field.checked ?? [];
  if (field.kind === "lines") return (field.rows ?? []).map((row) => ({ ...row }));
  if (field.kind === "asset") return { choice: field.options[0] } satisfies AssetValue;
  // A select with no value renders its first option as selected, so starting
  // its state empty would save a blank for a field the screen says is answered.
  if (field.kind === "select") return field.value ?? field.options[0] ?? "";
  return "value" in field ? (field.value ?? "") : "";
}

/** The options a select or a tick list offers right now: its own list, or the one its governing field picks. */
export function shownOptions(field: FormField, values?: Record<string, unknown>): string[] {
  if (field.kind === "checks") {
    const governed = field.optionsBy;
    return governed ? governed.options[String(values?.[governed.field] ?? "")] ?? field.options : field.options;
  }
  if (field.kind !== "select") return [];
  const by = field.optionsBy;
  if (!by) return field.options;
  return by.options[String(values?.[by.field] ?? "")] ?? field.options;
}

/** Is a field offered right now, given what the other fields hold? */
export function fieldVisible(field: FormField, values: Record<string, unknown>): boolean {
  const rule = field.when;
  if (!rule) return true;
  const current = values[rule.field];
  if (rule.equals !== undefined) {
    const wanted = Array.isArray(rule.equals) ? rule.equals : [rule.equals];
    if (!wanted.includes(String(current ?? ""))) return false;
  }
  if (rule.includes !== undefined && !(Array.isArray(current) && current.includes(rule.includes))) return false;
  if (rule.excludes !== undefined && Array.isArray(current) && current.includes(rule.excludes)) return false;
  return true;
}

/**
 * A field's hint, under the phone's copy rule.
 *
 * Its own component because the rule is a hook, and a hint has to be drawn from more than one place.
 * Kept for the two places a hint is the field's whole content — a read-only value and a group of
 * options, where there is no single box for a tooltip to hang off.
 */
function Hint({ text }: { text?: string }) {
  const { node, hidePhone } = useTightLine("hint", text);
  if (!node) return null;
  return <p className={cn("mt-[5px] text-[11px] leading-[1.45] text-[#6B7A71]", hidePhone && "max-md:hidden")}>{node}</p>;
}

/**
 * A field's guidance, moved off the form and onto a mark beside its label.
 *
 * A hint under every box turned a form of eight fields into a page of prose, and the longest
 * sentences in the product live in forms. The guidance has not gone: it is one tap or one hover
 * away, it is read out by a screen reader through `aria-describedby`, and the browser's own
 * tooltip carries it for anyone who finds the mark without either.
 */
function FieldHelp({ text, id }: { text: string; id: string }) {
  return (
    // Not positioned itself: the tooltip is anchored to the label row instead (see below).
    <span className="group/hint inline-flex">
      <button
        type="button"
        aria-label={`What to put here: ${text}`}
        title={text}
        aria-describedby={id}
        /*
          The mark stays 13px, which is what the design draws; what a thumb has to hit is the
          invisible 45px square around it. Growing the mark itself would put a bauble beside every
          label, and 13px was unhittable on a phone (MO-024).
        */
        className="relative flex h-[13px] w-[13px] items-center justify-center rounded-full border border-[#CFE0D6] text-[11px] font-bold text-[#6B7A71] transition before:absolute before:-inset-[16px] before:content-[''] hover:border-[#12796A] hover:text-[#12796A] focus-visible:border-[#12796A] focus-visible:text-[#12796A] focus-visible:outline-hidden"
      >
        ?
      </button>
      <span
        id={id}
        role="tooltip"
        /*
          Anchored to the label row, not to the mark.

          Hung off the mark, a 220px tooltip started wherever the mark happened to sit — so on a
          phone a mark near the end of a label put most of it past the right edge of the screen
          (MO-018). The label row spans the field, so a tooltip that fills it is inside the screen
          wherever the mark is, and it reads on one width rather than two.
        */
        className="pointer-events-none absolute inset-x-0 bottom-[calc(100%+6px)] z-30 rounded-[8px] px-[9px] py-[7px] text-[11px] font-normal leading-[1.45] text-white opacity-0 shadow-[0_10px_24px_-12px_rgba(13,35,21,0.9)] transition-opacity duration-100 md:left-[-6px] md:right-auto md:w-[220px] group-hover/hint:opacity-100 group-focus-within/hint:opacity-100"
        style={{ background: "#0D2315" }}
      >
        {text}
      </span>
    </span>
  );
}

/** What a switch says it is set to, in the shorter words a phone has room for. */
function ToggleLabel({ text }: { text: string }) {
  const { node } = useTightLine("toggle", text);
  return <>{node}</>;
}

export function Field({
  field,
  value,
  setValue,
  values,
  missing,
  problem,
}: {
  field: FormField;
  value: unknown;
  setValue: (next: unknown) => void;
  /** Every field's value, for the fields that depend on another. */
  values?: Record<string, unknown>;
  /** Set once someone has tried to go on without answering this one. */
  missing?: boolean;
  /** Why what has been typed cannot be used, shown under the box as it is typed. */
  problem?: string | null;
}) {
  const slug = field.label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  const label = (
    // `relative` so a field's help tooltip can span this row rather than hang off its own mark.
    <div className="relative mb-[7px] flex flex-wrap items-baseline gap-x-[6px]">
      <span className="text-[11px] font-semibold leading-[1.4] text-[#435048]">{field.label}</span>
      {/* Required is a mark, not a word: a column of red "Required" labels says nothing a reader
          cannot see from the one field that is blank. The word appears on the field that stopped
          them, and only once they have tried to go on. */}
      {field.required ? (
        missing
          ? <span className="text-[11px] font-semibold text-[#B23B3B]">Required</span>
          : <span aria-label="Required" title="Required" className="text-[12px] leading-none text-[#B23B3B]">*</span>
      ) : null}
      {field.optional ? <span className="text-[11px] text-[#8B9A91]">Optional</span> : null}
      {field.unit ? <span className="text-[11px] text-[#8B9A91]">{field.unit}</span> : null}
      {field.hint ? <FieldHelp text={field.hint} id={`hint-${slug}`} /> : null}
    </div>
  );

  // The guidance now hangs off the label as a tooltip; the two kinds of field that have no single
  // box of their own keep it underneath, where there is nothing for a mark to point at.
  const hint = null;
  // A placeholder cannot be written twice and hidden one way or the other, so this one slot asks the
  // browser how wide it is instead of leaving the choice to CSS. Both are read every render: a hook
  // behind a short-circuit is not a hook.
  const inPortal = usePhoneKind() !== null;
  const narrow = useNarrow();
  const phoneWidth = inPortal && narrow;
  // A select whose list follows another field: when the other field changes and the answer is no longer on the list, it moves to the list's first option rather than keep one the screen no longer offers.
  useEffect(() => {
    if (field.kind !== "select" || !field.optionsBy) return;
    const listed = shownOptions(field, values);
    if (listed.length && !listed.includes(String(value ?? ""))) setValue(listed[0]);
  }, [field, values, value, setValue]);

  // A tick list whose options follow another field: ticks that are no longer offered are let go, so nothing unseen is sent.
  useEffect(() => {
    if (field.kind !== "checks" || !field.optionsBy || !Array.isArray(value)) return;
    const listed = shownOptions(field, values);
    const kept = (value as string[]).filter((item) => listed.includes(item));
    if (kept.length !== (value as string[]).length) setValue(kept);
  }, [field, values, value, setValue]);

  const wrap = cn("min-w-0", field.span === 2 && "col-span-full");

  if (field.kind === "static") {
    const first = field.by ? String(values?.[field.by.field] ?? "") : "";
    const second = field.by?.and ? `|${values?.[field.by.and] === false ? "off" : "on"}` : "";
    const picked = field.by ? field.by.cases[`${first}${second}`] ?? field.by.cases[first] : undefined;
    // A field that is the product of two others is worked out on every keystroke, so the answer is
    // never one input behind what has been typed.
    const product = field.times
      ? (() => {
          const read = (name: string) => Number(String(values?.[name] ?? "").replace(/[^0-9.-]/g, ""));
          const [one, two] = field.times.fields.map(read);
          if (!Number.isFinite(one) || !Number.isFinite(two) || !one || !two) return field.times.empty ?? field.value;
          const total = one * two;
          return field.times.money ? `₦${Math.round(total).toLocaleString("en-NG")}` : String(total);
        })()
      : undefined;
    if (field.echo) {
      const sentences = field.echo.map((line) => {
        const raw = values?.[line.field];
        const said = line.as === "switch"
          ? (raw === true ? line.yes : line.no) ?? ""
          : Array.isArray(raw)
            ? raw.length ? raw.join(", ") : line.empty ?? "nothing chosen"
            : String(raw ?? "").trim() || (line.empty ?? "not chosen");
        return `${line.lead} ${said}${line.suffix ?? ""}`.trim();
      });
      return (
        <div className={wrap}>
          {label}
          <ul className="grid gap-[5px] pt-[3px]">
            {sentences.map((sentence) => (
              <li key={sentence} className="text-pretty text-[12px] leading-normal text-[#0D2315]">{sentence}</li>
            ))}
          </ul>
        </div>
      );
    }
    return (
      <div className={wrap}>
        {label}
        <p className="whitespace-pre-line text-pretty pt-[2px] text-[12px] font-semibold leading-normal text-[#0D2315]">
          {product ?? (picked?.perPart ? smsPriceLine(String(values?.[picked.perPart.field] ?? ""), picked.perPart) : picked?.value) ?? field.value}
        </p>
        {/* A value that changes with another field carries its own note; the field's general
            guidance is already on the label as a tooltip. */}
        <Hint text={picked?.hint && picked.hint !== field.hint ? picked.hint : undefined} />
      </div>
    );
  }

  if (field.kind === "picker") {
    return (
      <div className={wrap}>
        {label}
        <PickerField field={field} value={(value as string[]) ?? []} setValue={setValue} />
        {hint}
      </div>
    );
  }

  if (field.kind === "matrix") {
    // Rows that belong to a module appear only while the module is ticked above.
    const ticked = field.groupFrom ? (values?.[field.groupFrom] as string[] | undefined) : undefined;
    return (
      <div className={wrap}>
        {label}
        <MatrixField field={field} value={(value as string[]) ?? []} setValue={setValue} visibleGroups={ticked} />
        {hint}
      </div>
    );
  }

  if (field.kind === "lines") {
    return (
      <div className={wrap}>
        {label}
        <LinesField field={field} value={(value as Array<Record<string, string>>) ?? []} setValue={setValue} />
        {hint}
      </div>
    );
  }

  if (field.kind === "file") {
    const file = value && typeof value === "object" ? (value as FileValue) : null;
    const limit = field.maxKb ?? 1500;
    return (
      <div className={wrap}>
        {label}
        <div className="flex flex-wrap items-center gap-[10px]">
          <input
            type="file"
            // iPhone photographs arrive as HEIC, so they are offered and converted rather than refused.
            accept={field.accept ?? "application/pdf,image/png,image/jpeg,image/webp,image/heic,image/heif,.heic,.heif"}
            aria-label={`${field.label} file`}
            className="max-w-full text-[12px] text-[#435048] file:mr-[10px] file:min-h-[44px] file:cursor-pointer file:rounded-[8px] file:border file:border-[#CFDDD5] file:bg-white file:px-[13px] file:py-[6px] file:text-[12px] file:font-semibold file:text-[#435048] max-md:text-[13px] max-md:file:text-[13px]"
            onChange={async (event) => {
              const chosen = event.target.files?.[0];
              if (!chosen) { setValue(""); return; }

              // A photograph that is too big, or that no server can open, is shrunk and converted
              // here rather than being handed back to somebody standing in a school car park.
              const photo = await photoWithin(chosen, limit).catch((error: Error) => error);
              if (photo instanceof Error) {
                setValue("");
                event.target.value = "";
                window.alert(photo.message);
                return;
              }
              if (photo) { setValue(photo satisfies FileValue); return; }

              if (chosen.size > limit * 1024) {
                setValue("");
                event.target.value = "";
                window.alert(`That file is ${Math.round(chosen.size / 1024)} KB. Keep it under ${limit >= 1024 ? `${Math.round((limit / 1024) * 10) / 10} MB` : `${limit} KB`} — a clear photo of the paper is enough.`);
                return;
              }
              const data = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result));
                reader.onerror = () => reject(new Error("That file could not be read."));
                reader.readAsDataURL(chosen);
              }).catch(() => "");
              if (!data) { setValue(""); window.alert("That file could not be read."); return; }
              setValue({ name: chosen.name, data, size: chosen.size } satisfies FileValue);
            }}
          />
          {file ? <span className="text-[11px] text-[#435048]">{file.name} · {Math.max(1, Math.round(file.size / 1024))} KB</span> : <span className="text-[11px] text-[#8B9A91]">Nothing chosen yet</span>}
        </div>
        {hint}
      </div>
    );
  }

  if (field.kind === "asset") {
    const asset = (value as AssetValue) ?? { choice: field.options[0] };
    const [keep, upload] = field.options;
    return (
      <div className={wrap}>
        {label}
        <div className="flex flex-wrap gap-[7px]">
          {field.options.map((option) => {
            const on = asset.choice === option;
            return (
              <button
                key={option}
                type="button"
                onClick={() => setValue(option === keep ? { choice: option } : { ...asset, choice: option })}
                aria-pressed={on}
                className="flex min-h-[38px] max-w-full items-center justify-center rounded-[10px] border-[1.5px] px-[13px] py-[9px] text-[12px] font-medium max-md:min-h-[44px] max-md:text-pretty sm:whitespace-nowrap"
                style={{
                  borderColor: on ? "#0D2315" : CARD_BORDER,
                  background: on ? "#F7FAF8" : "#fff",
                  color: on ? "#0D2315" : MUTED,
                }}
              >
                {option}
              </button>
            );
          })}
        </div>
        {asset.choice === upload ? (
          <div className="mt-[9px] flex flex-wrap items-center gap-[10px]">
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/svg+xml"
              aria-label={`${field.label} file`}
              className="max-w-full text-[11px] text-[#435048] file:mr-[10px] file:cursor-pointer file:rounded-[8px] file:border file:border-[#CFDDD5] file:bg-white file:px-[11px] file:py-[6px] file:text-[11px] file:font-semibold file:text-[#435048]"
              onChange={async (event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                try {
                  const data = await shrinkImage(file);
                  setValue({ choice: upload, data, name: file.name });
                } catch (cause) {
                  setValue({ choice: upload });
                  event.target.value = "";
                  window.alert(cause instanceof Error ? cause.message : "That file could not be read.");
                }
              }}
            />
            {asset.data ? (
              <img src={asset.data} alt="" className="h-[38px] max-w-[96px] rounded-[7px] border border-[#E6EEE9] object-contain" />
            ) : (
              <span className="text-[11px] text-[#8B9A91]">Nothing chosen yet</span>
            )}
          </div>
        ) : null}
        {hint}
      </div>
    );
  }

  if (field.kind === "toggle") {
    const on = value as boolean;
    return (
      <div className={wrap}>
        {label}
        <button
          type="button"
          onClick={() => setValue(!on)}
          aria-pressed={on}
          className="flex items-center gap-[9px] pt-[2px]"
        >
          <span
            className="relative h-[19px] w-[34px] flex-none rounded-full transition-colors"
            style={{ background: on ? "#12796A" : "#D5E0DA" }}
          >
            <span
              className="absolute top-[2.5px] h-[14px] w-[14px] rounded-full bg-white transition-[left] shadow-[0_1px_2px_rgba(13,35,21,0.25)]"
              style={{ left: on ? 17.5 : 2.5 }}
            />
          </span>
          <span
            className="text-[12px] font-semibold"
            style={{ color: on ? "#12796A" : MUTED }}
          >
            <ToggleLabel text={on ? (field.onLabel ?? "On") : (field.offLabel ?? "Off")} />
          </span>
        </button>
        {hint}
      </div>
    );
  }

  if (field.kind === "choice") {
    return (
      <div className={wrap}>
        {label}
        <div className="flex flex-wrap gap-[7px]">
          {field.options.map((option) => {
            const on = value === option;
            // Shown, so the person sees it exists and why it is out, but not pickable.
            const why = field.unavailable?.[option];
            return (
              <button
                key={option}
                type="button"
                onClick={() => setValue(option)}
                disabled={Boolean(why)}
                title={why}
                aria-pressed={on}
                aria-disabled={why ? true : undefined}
                className="flex min-h-[38px] min-w-0 max-w-full items-center justify-center gap-[6px] rounded-[10px] border-[1.5px] px-[13px] py-[9px] text-[12px] font-medium disabled:cursor-not-allowed max-md:min-h-[44px] max-md:text-pretty sm:whitespace-nowrap"
                style={{
                  borderColor: why ? "#E8EFEB" : on ? "#0D2315" : CARD_BORDER,
                  background: why ? "#F4F7F5" : on ? "#F7FAF8" : "#fff",
                  color: why ? "#8C9A92" : on ? "#0D2315" : MUTED,
                }}
              >
                <span className={why ? "line-through" : undefined}>{option}</span>
                {why ? <span className="text-[11px] font-semibold not-italic" style={{ color: "#8A6410" }}>{why}</span> : null}
              </button>
            );
          })}
        </div>
        {hint}
      </div>
    );
  }

  if (field.kind === "checks" && field.addable) {
    return (
      <div className={wrap}>
        {label}
        <AddableChecks field={field} value={(value as string[]) ?? []} setValue={setValue} />
        {hint}
      </div>
    );
  }

  if (field.kind === "checks") {
    const checked = value as string[];
    // Short options lay out as one wrapping line rather than a tall column that
    // leaves the space beside it dead.
    const rowWise =
      field.row === true ||
      (field.options.length > 4 && field.options.every((option) => option.length <= 5));

    return (
      <div className={wrap}>
        {label}
        <div className={rowWise ? "flex flex-wrap items-center gap-[7px]" : "flex flex-col gap-[2px]"}>
          {shownOptions(field, values).map((option) => {
            const on = checked.includes(option);
            return (
              <button
                key={option}
                type="button"
                role="checkbox"
                aria-checked={on}
                onClick={() =>
                  setValue(on ? checked.filter((item) => item !== option) : [...checked, option])
                }
                className={
                  rowWise
                    ? "inline-flex max-w-full items-center gap-[7px] rounded-full border py-[6px] pl-[9px] pr-[11px] max-md:min-h-[44px] max-md:text-pretty sm:whitespace-nowrap"
                    : "flex min-h-[32px] items-center gap-[9px] text-left"
                }
                style={
                  rowWise
                    ? { borderColor: on ? "#0D2315" : CARD_BORDER, background: on ? "#F1F8F4" : "#fff" }
                    : undefined
                }
              >
                <span
                  className="flex h-[15px] w-[15px] flex-none items-center justify-center rounded-[4.5px] border-[1.5px] text-[11px] font-extrabold text-white"
                  style={{
                    background: on ? "#0D2315" : "#fff",
                    borderColor: on ? "#0D2315" : "#C2D2C8",
                  }}
                  aria-hidden
                >
                  {on ? "\u2713" : ""}
                </span>
                <span
                  className="text-[12px]"
                  style={{ color: on ? "#0D2315" : "#435048", fontWeight: on ? 600 : 400 }}
                >
                  {option}
                </span>
              </button>
            );
          })}
        </div>
        {hint}
      </div>
    );
  }

  if (field.kind === "select") {
    const listed = shownOptions(field, values);
    return (
      <div className={wrap}>
        {label}
        <select
          value={value as string}
          onChange={(event) => setValue(event.target.value)}
          aria-label={field.label}
          className={cn(CONTROL, "cursor-pointer bg-white")}
          style={{ borderColor: CARD_BORDER }}
        >
          {listed.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
        {hint}
      </div>
    );
  }

  if (field.kind === "area") {
    return (
      <div className={wrap}>
        {label}
        <textarea
          value={value as string}
          onChange={(event) => setValue(event.target.value)}
          placeholder={tightFor(phoneWidth, "ph", field.placeholder)}
          aria-label={field.label}
          className={cn(CONTROL, "min-h-[80px] resize-y bg-white leading-[1.55]")}
          style={{ borderColor: CARD_BORDER }}
        />
        {hint}
      </div>
    );
  }

  if (field.kind !== "text") return null;

  return (
    <div className={wrap}>
      {label}
      <input
        {...keypadFor(field)}
        min={field.notBefore?.day}
        max={field.notAfter?.day}
        value={value as string}
        onChange={(event) => setValue(event.target.value)}
        placeholder={tightFor(phoneWidth, "ph", field.placeholder)}
        readOnly={field.readOnly}
        aria-label={field.label}
        aria-invalid={problem ? true : undefined}
        className={CONTROL}
        style={{ borderColor: problem ? "#B23B3B" : CARD_BORDER, background: field.readOnly ? "#F7FAF8" : "#fff" }}
      />
      {problem ? <p role="alert" className="mt-[5px] text-pretty text-[11px] font-semibold leading-[1.4] text-[#B23B3B]">{problem}</p> : null}
      {hint}
    </div>
  );
}
