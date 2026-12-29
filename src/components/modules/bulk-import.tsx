"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { EqualTable } from "@/components/ui/equal-table";
import { sendJsonForData } from "@/lib/modules/submit";

type Kind = "students" | "guardians" | "staff" | "attendance" | "fees" | "results";
type State = "UPLOADED" | "CHECKED" | "AWAITING_APPROVAL" | "IMPORTED" | "SIGNED_OFF" | "ROLLED_BACK";
type Finding = { row: number; name: string; status: "ready" | "problem" | "duplicate"; notes: string[] };
export type ImportBatch = {
  id: string; kind: Kind; fileName: string; state: State; headers: string[]; mapping: Record<string, string>; rowCount: number; sample: string[][];
  fields: Array<{ key: string; label: string; required?: boolean; hint: string }>;
  findings?: Finding[]; summary?: { total: number; ready: number; problem: number; duplicate: number; newGuardians: number; linkedGuardians: number };
  preview?: Array<Record<string, string>>;
  uploadedBy: string; submittedBy?: string; approvedBy?: string; approvalNote?: string; signedOffBy?: string; rolledBackBy?: string; rollbackReason?: string;
  reconciliation?: { fileRows: number; imported: number; leftOut: Finding[]; newGuardians: number; linkedGuardians: number; issued: Array<{ row: number; name: string; number: string }>; groups: Array<[string, number]> };
  mayApprove: boolean; yours: boolean;
};
export type ImportList = { kinds: Array<{ kind: Kind; label: string }>; batches: Array<{ id: string; kind: Kind; label: string; fileName: string; state: State; rows: number; imported: number | null; uploadedBy: string; uploadedAt: string }>; mayApprove: boolean };

const INK = "#0D2315";
const MUTED = "#5F6E65";
const BORDER = "#DEE8E2";
const CARD = "rounded-[14px] border bg-white p-5 max-md:rounded-[20px] max-md:border-0 max-md:p-[16px] max-md:shadow-[0_1px_2px_rgba(13,35,21,0.05),0_8px_22px_-16px_rgba(13,35,21,0.22)]";
const PRIMARY = "rounded-[10px] bg-[#0D2315] px-[16px] py-[9px] text-[12px] font-semibold text-white disabled:opacity-40 max-md:h-[52px] max-md:w-full max-md:rounded-[16px] max-md:text-[14px] max-md:font-extrabold";
const SECOND = "rounded-[10px] border px-[16px] py-[9px] text-[12px] font-semibold disabled:opacity-40 max-md:h-[48px] max-md:w-full max-md:rounded-[16px] max-md:text-[14px]";

export const STATE_WORDS: Record<State, string> = { UPLOADED: "Columns to confirm", CHECKED: "Checked", AWAITING_APPROVAL: "Waiting for approval", IMPORTED: "Imported · not signed off", SIGNED_OFF: "Signed off", ROLLED_BACK: "Taken back" };

const toBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("That file could not be read."));
    reader.readAsDataURL(file);
  });

function Section({ heading, children }: { heading: string; children: React.ReactNode }) {
  return (
    <section className={CARD} style={{ borderColor: BORDER }}>
      <h2 className="text-[12px] font-bold" style={{ color: INK }}>{heading}</h2>
      {children}
    </section>
  );
}

function Rows({ head, rows }: { head: string[]; rows: Array<Array<string | number>> }) {
  return (
    <>
    {/*
      One card per row, below laptop width.

      The last column is the reason a row was refused — a sentence — and three columns of a table
      cannot hold one on a phone, so it was cut off at exactly the point it starts to help
      (MO-018). The card gives it the width of the screen.
    */}
    <ul className="mt-3 grid max-h-[340px] gap-[8px] overflow-auto md:hidden">
      {rows.map((row, index) => (
        <li key={index} className="rounded-[10px] border px-[12px] py-[10px]" style={{ borderColor: BORDER }}>
          <p className="text-[13px] font-bold" style={{ color: INK }}>{row[1] || "—"}</p>
          <p className="mt-[2px] text-[12px]" style={{ color: MUTED }}>{head[0]} {row[0]}</p>
          {row[2] ? <p className="mt-[6px] text-pretty text-[13px] leading-[1.45]" style={{ color: INK }}>{row[2]}</p> : null}
        </li>
      ))}
      {rows.length === 0 ? <li className="rounded-[10px] border px-[12px] py-[10px] text-[13px]" style={{ borderColor: BORDER, color: MUTED }}>Nothing here.</li> : null}
    </ul>
    <div className="mt-3 max-h-[340px] overflow-auto rounded-[10px] border max-md:hidden" style={{ borderColor: BORDER }}>
      <EqualTable className="w-full text-left text-[12px]">
        <thead><tr style={{ color: MUTED }}>{head.map((label) => <th key={label} className="px-3 py-2">{label}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className="border-t align-top" style={{ borderColor: BORDER }}>
              {row.map((cell, at) => <td key={at} className="px-3 py-[6px]" style={{ color: INK }}>{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </EqualTable>
    </div>
    </>
  );
}

/**
 * Bringing a school's records in from a file. The steps follow one another on the page: take the template, choose the
 * file, say which column is which, read what is wrong and what would land, send it for approval, and sign off. Nothing is
 * written before a named officer approves, and it can be taken back until sign-off.
 */
export function BulkImport({ area, list, batch: opened }: { area: "people" | "staff" | "history"; list: ImportList; batch: ImportBatch | null }) {
  const router = useRouter();
  const base = `/api/v1/school-import/${area}`;
  const here = area === "staff" ? "/staff-access/directory/import" : area === "history" ? "/student-records/registry/import-history" : "/student-records/registry/import";
  const [kind, setKind] = useState<Kind>(opened?.kind ?? list.kinds[0]!.kind);
  const [batch, setBatch] = useState<ImportBatch | null>(opened);
  const [mapping, setMapping] = useState<Record<string, string>>(opened?.mapping ?? {});
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(work: () => Promise<void>, failure: string) {
    setBusy(true);
    setError(null);
    try {
      await work();
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : failure);
    } finally {
      setBusy(false);
    }
  }

  const show = (next: ImportBatch) => {
    setBatch(next);
    setMapping(next.mapping);
    window.history.replaceState(null, "", `${here}?batch=${encodeURIComponent(next.id)}`);
  };

  const choose = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    void run(async () => show(await sendJsonForData<ImportBatch>(`${base}/batches`, "POST", { kind, name: file.name, file: await toBase64(file) })), "That file could not be read.");
    event.target.value = "";
  };

  const step = (path: string, body: unknown, failure: string) => run(async () => show(await sendJsonForData<ImportBatch>(`${base}/batches/${batch!.id}/${path}`, "POST", body)), failure);

  const discard = () => run(async () => {
    await sendJsonForData(`${base}/batches/${batch!.id}/discard`, "POST", {});
    setBatch(null);
    window.history.replaceState(null, "", here);
  }, "It could not be discarded.");

  const summary = batch?.summary;
  const exceptions = (batch?.findings ?? []).filter((finding) => finding.status !== "ready");
  const noted = (batch?.findings ?? []).filter((finding) => finding.status === "ready" && finding.notes.length);
  const columns = batch?.preview?.length ? Object.keys(batch.preview[0]!) : [];
  const reconciliation = batch?.reconciliation;

  return (
    <div className="grid gap-[14px]">
      {error ? <p role="alert" className="rounded-[10px] border px-3 py-2 text-[12px] font-semibold" style={{ borderColor: "#E8B4B4", background: "#FDF3F3", color: "#B23B3B" }}>{error}</p> : null}

      {!batch || batch.state === "SIGNED_OFF" || batch.state === "ROLLED_BACK" ? (
        <Section heading="1 · Take the template, or use your old system’s export">
          {list.kinds.length > 1 ? (
            <label className="mt-3 block text-[12px] font-semibold" style={{ color: INK }}>
              What you are bringing in
              <select value={kind} onChange={(event) => setKind(event.target.value as Kind)} className="mt-1 block w-full max-w-[320px] rounded-[10px] border bg-white px-3 py-2 text-[13px]" style={{ borderColor: BORDER }}>
                {list.kinds.map((entry) => <option key={entry.kind} value={entry.kind}>{entry.label}</option>)}
              </select>
            </label>
          ) : null}
          <p className="mt-2 text-[12px] leading-[1.6]" style={{ color: MUTED }}>One row for each record, with the column names on the first row. Excel (.xlsx) or CSV, up to 2,000 rows. Nothing is written until the import is approved.</p>
          <a href={`${base}/template?kind=${kind}`} className={`mt-3 inline-flex items-center justify-center ${SECOND}`} style={{ borderColor: BORDER, color: INK }}>Download the template</a>
          <label className="mt-3 block text-[12px] font-semibold" style={{ color: INK }}>
            Your filled-in file
            <input type="file" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={choose} disabled={busy} className="mt-1 block w-full rounded-[16px] border-2 border-dashed p-[14px] text-[14px] file:mr-[12px] file:rounded-[12px] file:border-0 file:bg-[#EEF4F0] file:px-[14px] file:py-[10px] file:text-[14px] file:font-extrabold" />
          </label>
        </Section>
      ) : null}

      {batch && (batch.state === "UPLOADED" || batch.state === "CHECKED") ? (
        <Section heading={`2 · Say which column is which · ${batch.fileName} · ${batch.rowCount} rows`}>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            {batch.fields.map((field) => (
              <label key={field.key} className="block text-[12px] font-semibold" style={{ color: INK }}>
                {field.label}{field.required ? " *" : ""}
                <select value={mapping[field.key] ?? ""} onChange={(event) => setMapping({ ...mapping, [field.key]: event.target.value })} className="mt-1 block w-full rounded-[10px] border bg-white px-3 py-2 text-[13px] font-normal" style={{ borderColor: BORDER }}>
                  <option value="">Not in the file</option>
                  {batch.headers.map((header) => <option key={header} value={header}>{header}</option>)}
                </select>
              </label>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className={PRIMARY} disabled={busy} onClick={() => step("check", { mapping: Object.fromEntries(Object.entries(mapping).filter(([, header]) => header)) }, "The file could not be checked.")}>{busy ? "Checking…" : "Check every row"}</button>
            <button type="button" className={SECOND} style={{ borderColor: BORDER, color: INK }} disabled={busy} onClick={discard}>Discard this file</button>
          </div>
        </Section>
      ) : null}

      {batch && summary && (batch.state === "CHECKED" || batch.state === "AWAITING_APPROVAL") ? (
        <Section heading="3 · What would happen">
          <p className="mt-1 text-[12px]" style={{ color: INK }}>
            {summary.ready} of {summary.total} rows would be imported · {summary.problem} with a problem · {summary.duplicate} likely duplicate{summary.duplicate === 1 ? "" : "s"}
            {batch.kind === "students" || batch.kind === "guardians" ? ` · ${summary.newGuardians} new guardian${summary.newGuardians === 1 ? "" : "s"}, ${summary.linkedGuardians} already on record` : ""}
          </p>
          {exceptions.length ? (
            <>
              <p className="mt-3 text-[12px] font-semibold" style={{ color: "#B23B3B" }}>Left out · fix these in the file and upload it again to bring them in</p>
              <Rows head={["Row", "Name", "Why"]} rows={exceptions.slice(0, 200).map((finding) => [finding.row, finding.name, finding.notes.join(" ")])} />
            </>
          ) : null}
          {noted.length ? (
            <>
              <p className="mt-3 text-[12px] font-semibold" style={{ color: "#8A6410" }}>Worth a look before approving</p>
              <Rows head={["Row", "Name", "Note"]} rows={noted.slice(0, 100).map((finding) => [finding.row, finding.name, finding.notes.join(" ")])} />
            </>
          ) : null}
          {batch.preview?.length ? (
            <>
              <p className="mt-3 text-[12px] font-semibold" style={{ color: INK }}>What will land{summary.ready > batch.preview.length ? ` · first ${batch.preview.length}` : ""}</p>
              <Rows head={columns} rows={batch.preview.map((row) => columns.map((column) => row[column] ?? ""))} />
            </>
          ) : null}
          <div className="mt-4 flex flex-wrap gap-2">
            {batch.state === "CHECKED" ? <button type="button" className={PRIMARY} disabled={busy || !summary.ready} onClick={() => step("submit", {}, "It could not be sent for approval.")}>Send {summary.ready} for approval</button> : null}
            {batch.state === "AWAITING_APPROVAL" && batch.mayApprove ? <button type="button" className={PRIMARY} disabled={busy} onClick={() => step("approve", {}, "Nothing was imported.")}>{busy ? "Importing…" : `Approve and import ${summary.ready}`}</button> : null}
            <a href={`${base}/batches/${batch.id}/report.csv`} className={`inline-flex items-center justify-center ${SECOND}`} style={{ borderColor: BORDER, color: INK }}>Download the report</a>
            <button type="button" className={SECOND} style={{ borderColor: BORDER, color: INK }} disabled={busy} onClick={discard}>Discard</button>
          </div>
          {batch.state === "AWAITING_APPROVAL" ? <p className="mt-2 text-[12px]" style={{ color: MUTED }}>Sent by {batch.submittedBy}. {batch.mayApprove ? "Nothing has been written yet." : "The Proprietor or the Principal approves it. Nothing has been written yet."}</p> : null}
        </Section>
      ) : null}

      {batch && reconciliation && ["IMPORTED", "SIGNED_OFF", "ROLLED_BACK"].includes(batch.state) ? (
        <Section heading={`4 · Reconciliation · ${STATE_WORDS[batch.state]}`}>
          <p className="mt-1 text-[12px]" style={{ color: INK }}>
            {reconciliation.fileRows} rows in the file · {reconciliation.imported} imported · {reconciliation.leftOut.length} left out
            {batch.kind === "students" || batch.kind === "guardians" ? ` · ${reconciliation.newGuardians} guardians created, ${reconciliation.linkedGuardians} linked to ones on record` : ""}
          </p>
          <p className="mt-1 text-[12px]" style={{ color: MUTED }}>
            Approved by {batch.approvedBy}{batch.approvalNote ? ` · ${batch.approvalNote}` : ""}
            {batch.signedOffBy ? ` · signed off by ${batch.signedOffBy}` : ""}
            {batch.rolledBackBy ? ` · taken back by ${batch.rolledBackBy}: ${batch.rollbackReason}` : ""}
          </p>
          {reconciliation.groups.length ? <Rows head={[batch.kind === "staff" ? "Role" : batch.kind === "attendance" || batch.kind === "results" ? "Term" : batch.kind === "fees" ? "Total" : "Arm", "Added"]} rows={reconciliation.groups.map(([name, count]) => [name, count])} /> : null}
          {reconciliation.leftOut.length ? <Rows head={["Row left out", "Name", "Why"]} rows={reconciliation.leftOut.slice(0, 200).map((finding) => [finding.row, finding.name, finding.notes.join(" ")])} /> : null}
          <div className="mt-4 flex flex-wrap gap-2">
            {batch.state === "IMPORTED" && batch.mayApprove ? <button type="button" className={PRIMARY} disabled={busy} onClick={() => step("sign-off", {}, "It could not be signed off.")}>Sign off</button> : null}
            <a href={`${base}/batches/${batch.id}/report.csv`} className={`inline-flex items-center justify-center ${SECOND}`} style={{ borderColor: BORDER, color: INK }}>Download the reconciliation</a>
          </div>
          {batch.state === "IMPORTED" ? (
            <p className="mt-2 text-[12px] leading-[1.6]" style={{ color: MUTED }}>
              {batch.kind === "attendance" ? "These marks count towards each child's term attendance and the registers. They carry no clock time, because they were taken before the platform." : batch.kind === "results" ? "These are kept on each child's record as results from before the platform. Where a child has no result of their own for that term, a published report card is also made from the marks, and their family can read it in the portal; no message is sent. A term the platform already holds is left as it is, and nothing here changes an average or position it worked out." : batch.kind === "fees" ? "Each balance is an invoice parents can see and pay from the parent app. No message has been sent to the families." : batch.kind === "students" ? "Published fee structures bill these children when you sign off. No consent was recorded for their families: ask for it under Parents & Guardians." : batch.kind === "staff" ? "No password or invitation has been sent. Each person sets their own from the link you send them." : "No parent account has been opened and no message sent."}
            </p>
          ) : null}
          {batch.state === "IMPORTED" && batch.mayApprove ? (
            <div className="mt-4 border-t pt-3" style={{ borderColor: BORDER }}>
              <label className="block text-[12px] font-semibold" style={{ color: INK }}>
                Take the whole import back · say why
                <input value={reason} onChange={(event) => setReason(event.target.value)} className="mt-1 block w-full max-w-[420px] rounded-[10px] border px-3 py-2 text-[13px] font-normal" style={{ borderColor: BORDER }} />
              </label>
              <button type="button" className={`mt-2 ${SECOND}`} style={{ borderColor: "#E8B4B4", color: "#B23B3B" }} disabled={busy || reason.trim().length < 8} onClick={() => step("rollback", { reason }, "It could not be taken back.")}>Take it back</button>
            </div>
          ) : null}
        </Section>
      ) : null}

      {list.batches.length ? (
        <Section heading="Earlier imports">
          <ul className="mt-2 divide-y" style={{ borderColor: BORDER }}>
            {list.batches.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-[12px]" style={{ borderColor: BORDER }}>
                <span style={{ color: INK }}>{entry.label} · {entry.fileName} <span style={{ color: MUTED }}>· {entry.rows} rows · {entry.uploadedBy}</span></span>
                <a href={`${here}?batch=${encodeURIComponent(entry.id)}`} className="font-semibold underline" style={{ color: INK }}>{STATE_WORDS[entry.state]} · Open</a>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}
