/**
 * Where held work lives on a device: IndexedDB, which the service worker can also read, so work is sent with every tab closed.
 * A browser without IndexedDB (or one that refuses it, as some private windows do) keeps the same entries in local storage.
 *
 * public/sw.js opens this database by the same names — keep the two in step.
 */

export const DB_NAME = "fr-offline";
export const DB_VERSION = 1;
export const ENTRIES = "outbox";
export const META = "meta";
/** The keys the first outbox used in local storage; anything still there is moved across, never dropped. */
export const LEGACY_KEYS = ["offline:attendance", "offline:scores", "offline:observations"];

export type Held = { clientId: string; seq: number };

export type OutboxStore<T extends Held> = {
  all(): Promise<T[]>;
  put(entry: T): Promise<boolean>;
  remove(clientIds: string[]): Promise<void>;
  /** The sign-in token the worker sends with, where it cannot read the cookie itself. */
  remember(key: string, value: string): Promise<void>;
};

const bySequence = <T extends Held>(entries: T[]) => [...entries].sort((a, b) => a.seq - b.seq);

function legacy<T extends Held>(): T[] {
  const out: T[] = [];
  for (const key of LEGACY_KEYS) {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
      if (Array.isArray(parsed)) out.push(...(parsed as T[]).map((entry, index) => ({ ...entry, seq: entry.seq ?? Date.parse((entry as { capturedAt?: string }).capturedAt ?? "") + index })));
    } catch {
      /* unreadable: left where it is */
    }
  }
  return out;
}

/** Local storage, one key holding everything — the fallback, and what a runner with no IndexedDB uses. */
function plainStore<T extends Held>(): OutboxStore<T> {
  const KEY = "offline:held";
  const read = (): T[] => {
    try {
      const parsed = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
      const kept = Array.isArray(parsed) ? (parsed as T[]) : [];
      const old = legacy<T>();
      if (!old.length) return kept;
      const merged = [...kept, ...old.filter((entry) => !kept.some((other) => other.clientId === entry.clientId))];
      localStorage.setItem(KEY, JSON.stringify(merged));
      for (const key of LEGACY_KEYS) localStorage.removeItem(key);
      return merged;
    } catch {
      return [];
    }
  };
  const write = (entries: T[]) => {
    try {
      if (entries.length) localStorage.setItem(KEY, JSON.stringify(entries));
      else localStorage.removeItem(KEY);
      return true;
    } catch {
      return false; // storage full or blocked: the caller is told it was not kept
    }
  };
  return {
    all: async () => bySequence(read()),
    put: async (entry) => write([...read().filter((other) => other.clientId !== entry.clientId), entry]),
    remove: async (ids) => void write(read().filter((entry) => !ids.includes(entry.clientId))),
    remember: async () => undefined,
  };
}

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(ENTRIES)) request.result.createObjectStore(ENTRIES, { keyPath: "clientId" });
      if (!request.result.objectStoreNames.contains(META)) request.result.createObjectStore(META);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<R>(store: string, mode: IDBTransactionMode, work: (target: IDBObjectStore) => IDBRequest<R> | void): Promise<R | undefined> {
  const db = await database();
  try {
    return await new Promise<R | undefined>((resolve, reject) => {
      const transaction = db.transaction(store, mode);
      const request = work(transaction.objectStore(store));
      transaction.oncomplete = () => resolve(request ? request.result : undefined);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

function indexedStore<T extends Held>(): OutboxStore<T> {
  const fallback = plainStore<T>();
  /* Anything held by the first outbox, or by the fallback, is moved in before it is read. */
  const adopt = async () => {
    const waiting = await fallback.all();
    for (const entry of waiting) await run(ENTRIES, "readwrite", (target) => target.put(entry));
    if (waiting.length) await fallback.remove(waiting.map((entry) => entry.clientId));
  };
  return {
    all: async () => {
      try {
        await adopt();
        return bySequence(((await run(ENTRIES, "readonly", (target) => target.getAll())) ?? []) as T[]);
      } catch {
        return fallback.all();
      }
    },
    put: async (entry) => {
      try {
        await run(ENTRIES, "readwrite", (target) => target.put(entry));
        return true;
      } catch {
        return fallback.put(entry);
      }
    },
    remove: async (ids) => {
      try {
        await run(ENTRIES, "readwrite", (target) => {
          for (const id of ids) target.delete(id);
        });
      } catch {
        /* nothing readable there; the fallback is cleared below */
      }
      await fallback.remove(ids);
    },
    remember: async (key, value) => {
      await run(META, "readwrite", (target) => target.put(value, key)).catch(() => undefined);
    },
  };
}

export const outboxStore = <T extends Held>(): OutboxStore<T> => (typeof indexedDB === "undefined" ? plainStore<T>() : indexedStore<T>());
