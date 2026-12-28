/*
 * FutureRealm service worker.
 *
 * It does five things and nothing else:
 *   1. Keeps the app's own static files (scripts, styles, fonts, images) so a repeat visit on a slow connection is instant.
 *   2. Shows a plain "you are offline" page when a page cannot be fetched, instead of the browser's error.
 *   3. Keeps the two pages a teacher has to be able to open with no connection — a register and a score sheet — after they have been
 *      opened once online on this device, so they open, and what is written on them is held by the app's own outbox until there is a
 *      connection. Nothing else signed-in is ever stored, API calls never are, a stored page is wiped at every sign-in and sign-out
 *      (so a shared phone never shows the last person's children), and it is not served once it is older than PAGE_TTL.
 *   4. Sends the work the app is holding (a register, scores, an observation) as soon as there is a connection again, even with every
 *      tab closed, where the browser offers background sync. What the school does not answer for stays held.
 *   5. Stays out of the way of everything else private: what a person sees always comes from the server.
 */
const VERSION = "v3";
const STATIC_CACHE = `fr-static-${VERSION}`;
const PAGES_CACHE = `fr-pages-${VERSION}`;
const OFFLINE_URL = "/offline.html";

/**
 * The only signed-in pages kept: marking a register, entering scores on a sheet, and the screen that
 * says what this device is still holding — which the offline page points at, and which used to land
 * back on the offline page because it was not kept (MO-007).
 */
const KEPT_PAGES = [/^\/attendance\/mark(\/|$)/, /^\/score-entry-results\/enter(\/|$)/, /^\/sync-support(\/|$)/];
/** A stored page older than this is not shown: the register it holds may long since have changed. */
const PAGE_TTL = 12 * 60 * 60 * 1000;
/** A sign-in or sign-out changes who is using this device, so what was stored for the last person goes. */
const WIPES_PAGES = new Set(["/api/v1/auth/login", "/api/v1/auth/logout"]);
const keptPage = (url) => url.origin === self.location.origin && KEPT_PAGES.some((pattern) => pattern.test(url.pathname));
const pageKey = (url) => new Request(`${url.origin}${url.pathname}${url.search}`);

/*
 * Always from the network, never from the browser's own HTTP cache: the saved offline page has to be
 * the one this release ships, and a phone that already had the app was keeping the old one (MO-007).
 */
const keepOfflinePage = async () => {
  const asked = new Request(`${self.location.origin}${OFFLINE_URL}`, { cache: "reload" });
  const cache = await caches.open(STATIC_CACHE);
  await cache.put(asked, await fetch(asked));
};

self.addEventListener("install", (event) => {
  event.waitUntil(keepOfflinePage().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("fr-") && key !== STATIC_CACHE && key !== PAGES_CACHE).map((key) => caches.delete(key))))
      .then(() => keepOfflinePage())
      .then(() => self.clients.claim()),
  );
});

/* ── held work ── the database the app writes (src/lib/offline/store.ts): keep the names in step. */
const OUTBOX_DB = "fr-offline";
const REPLAY_URL = "/api/v1/sync/replay";

const settled = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function openOutbox() {
  const opening = indexedDB.open(OUTBOX_DB, 1);
  opening.onupgradeneeded = () => {
    if (!opening.result.objectStoreNames.contains("outbox")) opening.result.createObjectStore("outbox", { keyPath: "clientId" });
    if (!opening.result.objectStoreNames.contains("meta")) opening.result.createObjectStore("meta");
  };
  return settled(opening);
}

/** The sign-in token the school asks for with a write: from the cookie where the worker can read it, else as the app last left it. */
async function sendingToken(db) {
  const cookie = self.cookieStore ? await self.cookieStore.get("fr_csrf") : null;
  if (cookie && cookie.value) return cookie.value;
  return (await settled(db.transaction("meta", "readonly").objectStore("meta").get("csrf"))) || "";
}

async function sendHeld() {
  const db = await openOutbox();
  try {
    const held = (await settled(db.transaction("outbox", "readonly").objectStore("outbox").getAll())).sort((a, b) => a.seq - b.seq);
    if (!held.length) return;
    const token = await sendingToken(db);
    let sent = 0;
    for (let at = 0; at < held.length; at += 50) {
      const response = await fetch(REPLAY_URL, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json", "x-csrf-token": token }, body: JSON.stringify({ entries: held.slice(at, at + 50) }) });
      const payload = await response.json().catch(() => ({}));
      // Not signed in, or the school is unwell: everything stays, and the failure asks the browser to try again later.
      if (!response.ok || !payload.data) throw new Error("not taken");
      await new Promise((resolve, reject) => {
        const transaction = db.transaction("outbox", "readwrite");
        for (const answer of payload.data) transaction.objectStore("outbox").delete(answer.clientId);
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
      });
      sent += payload.data.length;
    }
    if (sent) for (const client of await self.clients.matchAll({ type: "window" })) client.postMessage({ type: "fr:outbox-sent", sent });
  } finally {
    db.close();
  }
}

self.addEventListener("sync", (event) => {
  if (event.tag === "fr-outbox") event.waitUntil(sendHeld());
});

const isStaticAsset = (url) =>
  url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/images/") || url.pathname.startsWith("/fonts/");

self.addEventListener("message", (event) => {
  if (event.data === "fr:wipe-pages") event.waitUntil(caches.delete(PAGES_CACHE));
  /*
   * The app asks for this each time it loads with a connection. Install only runs when this file's own
   * bytes change, so a release that changed nothing but offline.html left every phone that already had
   * the app on the page it was first given (MO-007).
   */
  if (event.data === "fr:refresh-offline") event.waitUntil(keepOfflinePage().catch(() => undefined));
});

/** A kept page: the network first, so a person online always sees the school's own copy; the stored copy only when there is no network. */
async function keptPageResponse(request, url) {
  const key = pageKey(url);
  try {
    const response = await fetch(request);
    // Only a real page for this person is stored: not a redirect to sign-in, not an error, not anything that is not a page.
    if (response.ok && response.type === "basic" && !response.redirected && (response.headers.get("content-type") || "").includes("text/html")) {
      const headers = new Headers(response.headers);
      headers.set("x-fr-kept-at", String(Date.now()));
      const kept = new Response(await response.clone().blob(), { status: response.status, statusText: response.statusText, headers });
      const cache = await caches.open(PAGES_CACHE);
      await cache.put(key, kept);
    }
    return response;
  } catch (error) {
    const stored = await (await caches.open(PAGES_CACHE)).match(key, { ignoreVary: true });
    const keptAt = stored ? Number(stored.headers.get("x-fr-kept-at")) : 0;
    if (stored && keptAt && Date.now() - keptAt < PAGE_TTL) return stored;
    if (request.mode === "navigate") return (await caches.match(OFFLINE_URL)) || Response.error();
    throw error;
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET") {
    if (request.method === "POST" && url.origin === self.location.origin && WIPES_PAGES.has(url.pathname)) event.waitUntil(caches.delete(PAGES_CACHE));
    return;
  }

  // A register or a score sheet: opened by going to it, or asked for by the app itself (so a page reached by tapping through is kept too).
  if (keptPage(url) && (request.mode === "navigate" || request.headers.get("x-fr-keep") === "1")) {
    event.respondWith(keptPageResponse(request, url));
    return;
  }

  // Private data: straight to the network, never stored.
  if (url.origin === self.location.origin && (url.pathname.startsWith("/api/") || url.pathname === "/sw.js")) return;

  if (isStaticAsset(url)) {
    // Static files are fingerprinted, so a stored copy is always right; serve it and refresh it quietly in the background.
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const stored = await cache.match(request);
        const fresh = fetch(request)
          .then((response) => {
            if (response.ok || response.type === "opaque") cache.put(request, response.clone());
            return response;
          })
          .catch(() => stored);
        return stored || fresh;
      }),
    );
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_URL)));
  }
});
