import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import type { z } from "zod";
import { cache } from "react";

import { resolveDirectApiGet } from "@/lib/api/direct";
import { CTX_HEADER } from "@/lib/cache/ctx-version";
import { noteCtx } from "@/lib/cache/ttl";
import { noteRequestDateFormat } from "@/lib/date-format";
import { PREFS_COOKIE, decodeDevicePreferences } from "@/lib/preferences";
import { env } from "@/lib/utils/env";

async function getAppBaseUrl() {
  const headerStore = await headers();
  const host = headerStore.get("x-forwarded-host") ?? headerStore.get("host");
  const protocol = headerStore.get("x-forwarded-proto") ?? "http";

  return host ? `${protocol}://${host}` : env.APP_URL;
}

function toCookieHeader(entries: Array<{ name: string; value: string }>) {
  return entries.map((item) => `${item.name}=${item.value}`).join("; ");
}

/**
 * A read the API turned down, with the status it turned it down with.
 *
 * The difference between "you may not see this" and "this is broken" matters to a page: a cockpit
 * shared by every internal role has sections some of them are deliberately not allowed, and a 403
 * on one of those should cost that section, not the page. Everything else still throws loudly.
 */
export class ApiRequestError extends Error {
  constructor(message: string, readonly status: number, readonly path: string) {
    super(message);
    this.name = "ApiRequestError";
  }
}

/** Whether a failed read was a refusal rather than a fault — the caller may choose to live without it. */
export const isRefusal = (error: unknown) => error instanceof ApiRequestError && (error.status === 403 || error.status === 404);

/**
 * For a read whose absence is a real answer — a record that was deleted, or one this person may not see — and whose failure is not.
 * `.catch(orNone)` gives null for a refusal and lets anything else (a fault, a timeout) reach the page's error boundary, which says the
 * page could not be shown and offers another go. A bare `.catch(() => null)` answers both the same way, so a read that merely failed
 * was drawn as "not found" or as an empty list.
 */
export const orNone = (error: unknown): null => {
  if (isRefusal(error)) return null;
  throw error;
};

/** The API never answered, as opposed to answering with a refusal or a fault. A page that fails this way may try again by itself. */
export const NOT_ANSWERING = "ServiceNotAnswering";
const notAnswering = (message: string) => Object.assign(new Error(message), { name: NOT_ANSWERING });

export interface ApiEnvelope<T> {
  ok?: boolean;
  success?: boolean;
  message?: string;
  error?: string;
  data?: T;
  pagination?: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

/** `PERF_LOG=1` prints every server-side call to the API with how long it took, so a slow page can be traced to the call that made it slow. */
const perfLog = process.env.PERF_LOG === "1";

/** What a service that is waking or restarting answers with, and how long a read waits before each further try. */
const STARTING_UP = new Set([502, 503, 504]);
const RETRY_WAITS_MS = [600, 1800];

const cachedApiEnvelopeRequest = cache(
  async <T>(baseUrl: string, path: string, cookieHeader: string, authorization: string) => {
  const directData = await resolveDirectApiGet<T>(path);
  if (directData !== null) {
    return {
      ok: true,
      data: directData,
    } satisfies ApiEnvelope<T>;
  }

  const startedAt = perfLog ? performance.now() : 0;
  // A service that has been left idle answers its first requests with a 502 (or 503/504) while it starts, and one that is restarting does the
  // same. A read changes nothing, so it is asked again — a moment later each time — before the page is told it failed.
  let response: Response | null = null;
  let lastFault = "";
  for (let attempt = 0; attempt <= RETRY_WAITS_MS.length; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, RETRY_WAITS_MS[attempt - 1]));
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method: "GET",
        cache: "no-store",
        headers: {
          Accept: "application/json",
          Cookie: cookieHeader,
          ...(authorization ? { Authorization: authorization } : {}),
        }
      });
    } catch (cause) {
      response = null;
      lastFault = cause instanceof Error ? cause.message : "no answer";
      continue;
    }
    if (!STARTING_UP.has(response.status)) break;
    lastFault = `status ${response.status}`;
    if (attempt < RETRY_WAITS_MS.length) response = null;
  }
  if (!response) throw notAnswering(`The service did not answer for ${path} (${lastFault}). It may be starting up.`);

  // Every answer says whether who-people-are has changed since the last one; what the web server remembers about people is believed accordingly.
  noteCtx(response.headers.get(CTX_HEADER));
  let body: ApiEnvelope<T> = {};
  if (perfLog) console.info(`[api] ${path.split("?")[0]} ${response.status} ${Math.round(performance.now() - startedAt)}ms (started +${Math.round(startedAt)}ms)`);

  try {
    body = await response.json();
  } catch {
    if (STARTING_UP.has(response.status)) throw notAnswering(`The service is not answering yet (status ${response.status}) for ${path}. It may be starting up.`);
    throw new Error(`Failed to parse JSON response from ${path} (status ${response.status})`);
  }

  // A signed-out session (idle, revoked, switched off) sends the person to sign in rather than showing a failed page.
  if (response.status === 401) redirect("/login");

  if (!response.ok || body.ok === false || body.data === undefined) {
    const message = body.error ?? `Failed to fetch ${path}`;
    throw new ApiRequestError(`${message} (status ${response.status})`, response.status, path);
  }

    return body;
  },
);

export async function apiGetEnvelope<T>(path: string): Promise<ApiEnvelope<T>> {
  const [baseUrl, cookieStore, headerStore] = await Promise.all([
    getAppBaseUrl(),
    cookies(),
    headers()
  ]);

  // The page's data is built after this call, so this is the earliest the person's date format can be known and the last it is needed.
  noteRequestDateFormat(decodeDevicePreferences(cookieStore.get(PREFS_COOKIE)?.value).dateFormat);

  return cachedApiEnvelopeRequest<T>(
    baseUrl,
    path,
    toCookieHeader(cookieStore.getAll()),
    headerStore.get("authorization") ?? "",
  );
}

/**
 * A read that is checked but never refused. The shape is compared with what the API answered, a difference is reported once (in the
 * server log, where it is noticed) and the page still gets the answer: for the many reads that have no hand-written contract, noticing a
 * change is worth having and a page that stops working over a stray field is not.
 */
export type Observed<T> = { observed: z.ZodType<unknown>; type?: T };
export const observe = <T,>(schema: z.ZodType<unknown>): Observed<T> => ({ observed: schema });
const reported = new Set<string>();

/**
 * Reads from the API for a page. Given a contract, the answer is checked against it before the page uses it, so an API that changes
 * shape fails here, naming the path, instead of as an `undefined` somewhere in the page. Given an observation (`observe(Schema)`), the
 * same check is made and a difference is reported without stopping the page.
 */
export async function apiGet<T>(path: string, contract?: z.ZodType<T> | Observed<T>): Promise<T> {
  const body = await apiGetEnvelope<T>(path);
  if (!contract) return body.data as T;
  if ("observed" in contract) {
    const seen = contract.observed.safeParse(body.data);
    if (!seen.success) {
      const issue = seen.error.issues[0];
      // In a test run the difference stops the page, so a walk across the screens fails on the page whose read has drifted.
      if (process.env.CONTRACT_MODE === "strict") throw new Error(`${path.split("?")[0]} differs from its type — ${issue?.path.join(".") || "(root)"}: ${issue?.message}`);
      const key = `${path.split("?")[0]}|${issue?.path.join(".")}|${issue?.code}`;
      if (!reported.has(key)) {
        reported.add(key);
        console.warn(`[contract] ${path.split("?")[0]} differs from its type — ${issue?.path.join(".") || "(root)"}: ${issue?.message}${seen.error.issues.length > 1 ? ` (+${seen.error.issues.length - 1} more)` : ""}`);
      }
    }
    return body.data as T;
  }
  const checked = contract.safeParse(body.data);
  if (!checked.success) {
    console.error(`${path} answered in a shape the page does not expect`, checked.error.issues);
    throw new Error(`${path} answered in a shape the page does not expect`);
  }
  return checked.data;
}
