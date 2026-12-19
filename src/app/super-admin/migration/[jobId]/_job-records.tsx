"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { sendJson } from "@/lib/modules/submit";

export type JobRecordsView = {
  job: { id: string; schoolName: string; status: string; agreementAccepted: boolean };
  files: Array<{
    id: string; kind: string; fileName: string; sizeBytes: number; uploadedAt: string; deletedAt: string | null;
    state: string; rows: number; ready: number; problems: number; duplicates: number; imported: number | null; approvedBy: string | null;
    headers: string[]; mapping: Record<string, string>; fields: Array<{ key: string; label: string; required: boolean }>;
    exceptions: Array<{ row: number; name: string; status: string; notes: string[] }>; sample: string[][];
  }>;
};

type FileRow = JobRecordsView["files"][number];

const STATE_LABEL: Record<string, string> = {
  UPLOADED: "Columns to confirm", CHECKED: "Checked", AWAITING_APPROVAL: "Waiting for the school", IMPORTING: "Being written",
  IMPORTED: "Written, not signed off", SIGNED_OFF: "Signed off by the school", ROLLED_BACK: "Taken back", DISCARDED: "Discarded"
};

const card = "rounded-[14px] border border-(--color-border-default) bg-(--color-bg-surface) p-4";
const input = "w-full rounded-[10px] border border-(--color-border-default) bg-(--color-bg-surface) px-3 py-2 text-[13px]";
const primary = "rounded-[10px] bg-[#0d2315] px-4 py-2 text-[12px] font-semibold text-white disabled:opacity-60";
const quiet = "rounded-[10px] border border-(--color-border-default) px-4 py-2 text-[12px] font-semibold text-(--color-text-primary) disabled:opacity-60";

const readFile = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("That file could not be read."));
    reader.readAsDataURL(file);
  });

export function JobRecords({ view }: { view: JobRecordsView }) {
  const router = useRouter();
  const base = `/api/super-admin/migration/jobs/${view.job.id}/records`;
  const [kind, setKind] = useState("students");
  const [chosen, setChosen] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const closed = ["SIGNED_OFF", "COMPLETED", "ROLLED_BACK"].includes(view.job.status);

  async function act(work: () => Promise<unknown>, done: string) {
    setBusy(true);
    setMessage(null);
    try {
      await work();
      setMessage({ ok: true, text: done });
      router.refresh();
    } catch (error) {
      setMessage({ ok: false, text: error instanceof Error ? error.message : "That did not work." });
    } finally {
      setBusy(false);
    }
  }

  const post = (path: string, payload: unknown = {}) => sendJson(`${base}${path}`, "POST", payload);

  return (
    <>
      {message ? (
        <p role="status" className={`rounded-[10px] border px-3 py-2 text-[12px] font-semibold ${message.ok ? "border-(--color-success) text-(--color-success)" : "border-(--color-danger) text-(--color-danger)"}`}>{message.text}</p>
      ) : null}

      <section className={card}>
        <h2 className="text-[14px] font-bold text-(--color-text-primary)">Upload a file</h2>
        <p className="mt-1 text-[12px] text-(--color-text-secondary)">Excel or CSV, up to 1.5 MB. Nothing is written until the school approves it. The file is stored encrypted and deleted 90 days after sign-off.</p>
        {!view.job.agreementAccepted ? <p className="mt-2 text-[12px] font-semibold text-(--color-warning)">This school has not accepted the data processing agreement, so records cannot be uploaded.</p> : null}
        {closed ? (
          <p className="mt-2 text-[12px] text-(--color-text-muted)">This migration is closed to new files.</p>
        ) : (
          <form
            className="mt-3 grid gap-3 md:grid-cols-[180px_1fr_auto]"
            onSubmit={(event) => {
              event.preventDefault();
              if (!chosen) return setMessage({ ok: false, text: "Choose a file first." });
              void act(async () => post("", { kind, name: chosen.name, file: await readFile(chosen) }), "File uploaded.");
            }}
          >
            <select aria-label="What the file holds" className={input} value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="students">Students</option>
              <option value="guardians">Guardians</option>
              <option value="staff">Staff</option>
              <option value="attendance">Past attendance</option>
              <option value="fees">Fee balances brought forward</option>
              <option value="results">Past results</option>
            </select>
            <input aria-label="File" type="file" accept=".xlsx,.csv" className={input} onChange={(event) => setChosen(event.target.files?.[0] ?? null)} />
            <button type="submit" className={primary} disabled={busy}>Upload</button>
          </form>
        )}
      </section>

      {view.files.length === 0 ? <p className={`${card} text-[12px] text-(--color-text-muted)`}>No files uploaded yet.</p> : null}
      {view.files.map((file) => (
        <FileCard key={file.id} file={file} base={base} busy={busy} act={act} post={post} />
      ))}
    </>
  );
}

function FileCard({ file, base, busy, act, post }: { file: FileRow; base: string; busy: boolean; act: (work: () => Promise<unknown>, done: string) => Promise<void>; post: (path: string, payload?: unknown) => Promise<unknown> }) {
  const [mapping, setMapping] = useState(file.mapping);
  const [reason, setReason] = useState("");
  const editable = file.state === "UPLOADED" || file.state === "CHECKED";

  return (
    <section className={card}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[14px] font-bold text-(--color-text-primary)">{file.fileName}</h2>
        <span className="text-[12px] font-semibold text-(--color-text-secondary)">{STATE_LABEL[file.state] ?? file.state}</span>
      </div>
      <p className="mt-1 text-[12px] text-(--color-text-secondary)">
        {file.kind} · {file.rows} rows
        {file.state !== "UPLOADED" && file.state !== "DISCARDED" ? ` · ${file.ready} ready · ${file.problems} with problems · ${file.duplicates} likely duplicates` : ""}
        {file.imported !== null ? ` · ${file.imported} written${file.approvedBy ? `, approved by ${file.approvedBy}` : ""}` : ""}
      </p>

      {editable ? (
        <details className="mt-3" open={file.state === "UPLOADED"}>
          <summary className="cursor-pointer text-[12px] font-semibold text-(--color-text-primary)">Which column holds what</summary>
          <div className="mt-2 grid gap-2 md:grid-cols-3">
            {file.fields.map((field) => (
              <label key={field.key} className="text-[11px] text-(--color-text-secondary)">
                {field.label}{field.required ? " (needed)" : ""}
                <select className={input} value={mapping[field.key] ?? ""} onChange={(event) => setMapping({ ...mapping, [field.key]: event.target.value })}>
                  <option value="">Not in the file</option>
                  {file.headers.map((header) => <option key={header} value={header}>{header}</option>)}
                </select>
              </label>
            ))}
          </div>
          <button type="button" className={`${quiet} mt-3`} disabled={busy} onClick={() => void act(() => post(`/${file.id}/check`, { mapping: Object.fromEntries(Object.entries(mapping).filter(([, header]) => header)) }), "File checked.")}>Check the file</button>
        </details>
      ) : null}

      {editable && file.sample.length ? (
        <div className="mt-3 overflow-x-auto">
          <p className="text-[11px] font-semibold text-(--color-text-muted)">First rows of the file</p>
          <table className="mt-1 text-[11px]">
            <thead><tr>{file.headers.map((header) => <th key={header} className="px-2 py-1 text-left">{header}</th>)}</tr></thead>
            <tbody>{file.sample.map((row, index) => <tr key={index}>{row.map((cell, at) => <td key={at} className="border-t border-(--color-border-default) px-2 py-1">{cell}</td>)}</tr>)}</tbody>
          </table>
        </div>
      ) : null}

      {file.state === "CHECKED" && file.exceptions.length ? (
        <ul className="mt-3 grid gap-1 text-[11px] text-(--color-text-secondary)">
          {file.exceptions.map((entry) => <li key={entry.row}>Row {entry.row}, {entry.name}: {entry.notes.join(" ")}</li>)}
        </ul>
      ) : null}

      {file.state === "IMPORTED" ? (
        <div className="mt-3 grid gap-2 md:grid-cols-[1fr_auto]">
          <input aria-label="Why the records are being taken back" className={input} placeholder="Why the records are being taken back" value={reason} onChange={(event) => setReason(event.target.value)} />
          <button type="button" className={quiet} disabled={busy} onClick={() => void act(() => post(`/${file.id}/rollback`, { reason }), "Records taken back.")}>Take back</button>
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {file.state === "CHECKED" ? <button type="button" className={primary} disabled={busy || !file.ready} onClick={() => void act(() => post(`/${file.id}/submit`), "Sent to the school. The Proprietor or Principal approves it in their app.")}>Send to the school</button> : null}
        {editable || file.state === "AWAITING_APPROVAL" ? <button type="button" className={quiet} disabled={busy} onClick={() => void act(() => post(`/${file.id}/discard`), "File discarded.")}>Discard</button> : null}
        {file.state !== "UPLOADED" && file.state !== "DISCARDED" ? <a className={quiet} href={`${base}/${file.id}/report.csv`} download>{file.imported === null ? "Exceptions report" : "Reconciliation report"}</a> : null}
        {file.deletedAt ? <span className="text-[11px] text-(--color-text-muted)">Source file deleted</span> : <a className={quiet} href={`${base}/${file.id}/file`} download>Download the file (logged)</a>}
      </div>
    </section>
  );
}
