import type { NextFunction, Request, Response } from "express";

import { prisma } from "../../../src/lib/db/prisma";

/**
 * What the Infrastructure page's uptime and response-time figures are made of: one row per answered request, written in batches so a
 * busy minute costs one insert, not hundreds. A failed write is dropped; measuring the platform must never be able to break it.
 */
type Row = { endpoint: string; method: string; status: number; durationMs: number };
let pending: Row[] = [];
let timer: NodeJS.Timeout | null = null;
const FLUSH_MS = 10_000;
const MAX_BUFFER = 500;

async function flush() {
  const rows = pending;
  pending = [];
  if (!rows.length) return;
  await prisma.apiUsageLog.createMany({ data: rows }).catch(() => undefined);
}

function schedule() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void flush();
  }, FLUSH_MS);
  timer.unref();
}

export function apiUsageMiddleware(request: Request, response: Response, next: NextFunction) {
  const started = process.hrtime.bigint();
  response.on("finish", () => {
    const path = request.route?.path ? `${request.baseUrl ?? ""}${request.route.path}` : (request.originalUrl ?? request.url ?? "").split("?")[0];
    // Page-load beacons and health pings are not the platform's work; counting them would flatter the figures.
    if (/\/(health|ping)\b/.test(path)) return;
    pending.push({ endpoint: path.slice(0, 200), method: request.method, status: response.statusCode, durationMs: Math.round(Number(process.hrtime.bigint() - started) / 1e6) });
    if (pending.length >= MAX_BUFFER) void flush();
    else schedule();
  });
  next();
}
