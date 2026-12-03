import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [], get: () => undefined }),
  headers: async () => new Headers({ host: "app.test" }),
}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/api/direct", () => ({ resolveDirectApiGet: async () => null }));

import { apiGet } from "@/lib/api/server";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const html = (status: number) => new Response("Bad Gateway", { status });

/**
 * A service left idle answers its first requests with a 502 while it starts. A read is asked again before a page is told it failed,
 * and still fails, saying so, when the service never comes up.
 */
describe("a read while the service is waking", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("asks again after a 502 and uses the answer that follows", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(html(502)).mockResolvedValueOnce(json(200, { ok: true, data: { plan: "Starter" } }));
    vi.stubGlobal("fetch", fetchMock);
    const read = apiGet<{ plan: string }>("/api/v1/wake-once");
    await vi.runAllTimersAsync();
    await expect(read).resolves.toEqual({ plan: "Starter" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("asks again when the connection itself is dropped", async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("fetch failed")).mockResolvedValueOnce(json(200, { ok: true, data: { n: 1 } }));
    vi.stubGlobal("fetch", fetchMock);
    const read = apiGet<{ n: number }>("/api/v1/dropped-once");
    await vi.runAllTimersAsync();
    await expect(read).resolves.toEqual({ n: 1 });
  });

  it("gives up after three tries and says the service may be starting", async () => {
    const fetchMock = vi.fn().mockResolvedValue(html(502));
    vi.stubGlobal("fetch", fetchMock);
    const read = apiGet("/api/v1/never-up");
    const settled = expect(read).rejects.toThrow(/may be starting up/);
    await vi.runAllTimersAsync();
    await settled;
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not ask again about a refusal or a mistake", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json(400, { ok: false, error: "No." }));
    vi.stubGlobal("fetch", fetchMock);
    const read = apiGet("/api/v1/refused");
    const settled = expect(read).rejects.toThrow(/No\./);
    await vi.runAllTimersAsync();
    await settled;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
