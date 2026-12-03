import { outboxStore } from "@/lib/offline/store";

/**
 * Work captured on this device while it had no connection.
 *
 * Only three kinds of write are held, because they are the three the product promises to take offline: a register
 * submitted, scores typed, and an early-years observation written. Everything else needs a connection and says so.
 * An observation is only ever added to a child's record, never changed, so a held one cannot disagree with the school:
 * it is simply applied when the connection returns, dated the day it was written. Each held write carries the moment it was
 * captured and an id the device made up, so the school's record can tell "changed since" from "changed by me" and a
 * retry never applies one twice.
 */

export type OutboxEntry = {
  clientId: string;
  kind: "ATTENDANCE" | "SCORE_ENTRY" | "OBSERVATION";
  /** The arm a register or a sheet belongs to. An observation is held against a child instead. */
  classId?: string;
  subjectId?: string;
  studentId?: string;
  capturedAt: string;
  /** The order it was written in on this device. */
  seq: number;
  label: string;
  deviceLabel?: string;
  body: Record<string, unknown>;
};

export const OUTBOX_KINDS = ["ATTENDANCE", "SCORE_ENTRY", "OBSERVATION"] as const;
export const REPLAY_ENDPOINT = "/api/v1/sync/replay";

const ATTENDANCE = /^\/api\/v1\/attendance-management\/mark\/([^/]+)\/submit$/;
const SCORES = /^\/api\/v1\/score-results\/enter\/([^/]+)\/([^/]+)\/save$/;
/** One child's observation. `group` and `summary` are not children, so they are not held. */
const OBSERVATION = /^\/api\/v1\/teacher-workspace\/observations\/([^/]+)$/;

/** Is this write one the device may hold? Returns what the server needs to judge it later. */
export function offlineTarget(endpoint: string, method: string): Pick<OutboxEntry, "kind" | "classId" | "subjectId" | "studentId"> | null {
  if (method.toUpperCase() !== "POST") return null;
  const register = ATTENDANCE.exec(endpoint);
  if (register) return { kind: "ATTENDANCE", classId: register[1] };
  const scores = SCORES.exec(endpoint);
  if (scores) return { kind: "SCORE_ENTRY", classId: scores[1], subjectId: scores[2] };
  const observation = OBSERVATION.exec(endpoint);
  if (observation && observation[1] !== "group" && observation[1] !== "summary") return { kind: "OBSERVATION", studentId: observation[1] };
  return null;
}

/** A failure to reach the server at all, as opposed to the server answering "no". */
export function noConnection(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  return error instanceof TypeError;
}

const store = () => outboxStore<OutboxEntry>();

/** Told whenever what this device holds changes — in this tab, another tab, or by the service worker sending it. */
const CHANGED = "fr:outbox";
const CHANNEL = "fr-outbox";

function announce() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(CHANGED));
  try {
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage("changed");
    channel.close();
  } catch {
    /* no channel in this browser: other tabs notice on their next look */
  }
}

/** Calls back now-and-whenever the held work may have changed. Returns how to stop listening. */
export function onOutboxChange(listener: () => void): () => void {
  window.addEventListener(CHANGED, listener);
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = listener;
  } catch {
    channel = null;
  }
  return () => {
    window.removeEventListener(CHANGED, listener);
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
    channel?.close();
  };
}

export function readOutbox(): Promise<OutboxEntry[]> {
  return store().all();
}

const newId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

let last = 0;
const sequence = () => (last = Math.max(Date.now(), last + 1));

function csrf() {
  return typeof document === "undefined" ? "" : document.cookie.split("; ").find((item) => item.startsWith("fr_csrf="))?.split("=")[1] ?? "";
}

/**
 * Asks the browser to send what is held as soon as there is a connection, whether or not the app is still open, and to keep this
 * site's storage rather than clear it for room. Both are asked at the moment there is something to lose. Neither is guaranteed:
 * where background sending is not offered, the work goes the next time the app is open with a connection.
 */
async function protect() {
  try {
    void globalThis.navigator?.storage?.persist?.().catch(() => undefined);
    const registration = (await globalThis.navigator?.serviceWorker?.getRegistration?.()) as (ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } }) | undefined;
    await registration?.sync?.register("fr-outbox");
  } catch {
    /* declined: the page still sends it when it next can */
  }
}

/** Hold a write. A register for the same arm and day replaces the one held before it — the later marks are the intended ones. */
export async function enqueue(target: NonNullable<ReturnType<typeof offlineTarget>>, body: Record<string, unknown>, label: string): Promise<OutboxEntry | null> {
  const entry: OutboxEntry = { clientId: newId(), seq: sequence(), ...target, capturedAt: new Date().toISOString(), label, body };
  const held = store();
  const replaced = target.kind === "ATTENDANCE" ? (await held.all()).filter((other) => other.kind === "ATTENDANCE" && other.classId === target.classId && other.body.date === body.date).map((other) => other.clientId) : [];
  if (!(await held.put(entry))) return null;
  // The earlier register goes only once the later one is safely written.
  if (replaced.length) await held.remove(replaced);
  await held.remember("csrf", csrf());
  announce();
  void protect();
  return entry;
}

export type FlushResult = { sent: number; applied: number; conflicts: number; refused: string[]; remaining: number };

/** Send everything held. What the server answered for is removed; what it could not be asked stays for next time. */
export async function flushOutbox(): Promise<FlushResult> {
  const held = await readOutbox();
  const result: FlushResult = { sent: 0, applied: 0, conflicts: 0, refused: [], remaining: held.length };
  if (!held.length || (typeof navigator !== "undefined" && navigator.onLine === false)) return result;
  for (let at = 0; at < held.length; at += 50) {
    const batch = held.slice(at, at + 50);
    let answers: Array<{ clientId: string; state: string; message: string }>;
    try {
      const response = await fetch(REPLAY_ENDPOINT, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json", "x-csrf-token": csrf() }, body: JSON.stringify({ entries: batch }) });
      const payload = (await response.json().catch(() => ({}))) as { ok?: boolean; data?: typeof answers };
      if (!response.ok || !payload.data) break; // not signed in, or the server is unwell: keep everything, try again later
      answers = payload.data;
    } catch {
      break;
    }
    await store().remove(answers.map((answer) => answer.clientId));
    for (const answer of answers) {
      result.sent += 1;
      if (answer.state === "APPLIED") result.applied += 1;
      else if (answer.state === "CONFLICT") result.conflicts += 1;
      else result.refused.push(answer.message);
    }
  }
  result.remaining = (await readOutbox()).length;
  if (result.sent) announce();
  return result;
}
