import type { PackDetail, PackSummary } from "../types";

const DB_NAME = "justnotes-workspace-v1";
const DB_VERSION = 1;
const STORE_PACKS = "packs";
const STORE_META = "meta";
const SUMMARIES_KEY = "summaries";

interface StoredPackRecord {
  video_id: string;
  cached_at: number;
  detail: PackDetail;
}

interface StoredMetaRecord<T = unknown> {
  key: string;
  updated_at: number;
  value: T;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PACKS)) {
        db.createObjectStore(STORE_PACKS, { keyPath: "video_id" });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error("Failed to open local IndexedDB store"));
    };
  });
  return dbPromise;
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/** Saves a lightweight pack/note summary list locally for instant sidebar rendering. */
export async function saveSummariesLocal(summaries: PackSummary[]): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_META, "readwrite");
    const rec: StoredMetaRecord<PackSummary[]> = {
      key: SUMMARIES_KEY,
      updated_at: Date.now(),
      value: summaries
    };
    tx.objectStore(STORE_META).put(rec);
    await txDone(tx);
  } catch {
    // Graceful degradation in restricted/private browsing contexts.
  }
}

/** Reads the cached summary list from IndexedDB for instant startup rendering. */
export async function getSummariesLocal(): Promise<PackSummary[] | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_META, "readonly");
      const req = tx.objectStore(STORE_META).get(SUMMARIES_KEY);
      req.onsuccess = () => {
        const rec = req.result as StoredMetaRecord<PackSummary[]> | undefined;
        resolve(rec?.value ?? null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

/** Persists a full note/study-pack document in the client's local IndexedDB store. */
export async function savePackLocal(detail: PackDetail): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_PACKS, "readwrite");
    const rec: StoredPackRecord = {
      video_id: detail.metadata.video_id,
      cached_at: Date.now(),
      detail
    };
    tx.objectStore(STORE_PACKS).put(rec);
    await txDone(tx);
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

/** Reads a cached document directly from client storage (0 server round trips / RAM). */
export async function getPackLocal(videoId: string): Promise<PackDetail | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_PACKS, "readonly");
      const req = tx.objectStore(STORE_PACKS).get(videoId);
      req.onsuccess = () => {
        const rec = req.result as StoredPackRecord | undefined;
        resolve(rec?.detail ?? null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

/** Removes a deleted note/pack from client-side cache. */
export async function deletePackLocal(videoId: string): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction(STORE_PACKS, "readwrite");
    tx.objectStore(STORE_PACKS).delete(videoId);
    await txDone(tx);
  } catch {
    // ignore
  }
}

/** Clears all cached documents & summaries (called on sign-out to isolate accounts). */
export async function clearLocalStore(): Promise<void> {
  try {
    const db = await openDb();
    const tx = db.transaction([STORE_PACKS, STORE_META], "readwrite");
    tx.objectStore(STORE_PACKS).clear();
    tx.objectStore(STORE_META).clear();
    await txDone(tx);
  } catch {
    // ignore
  }
}

/** Returns count and approximate byte usage of cached client documents. */
export async function getLocalCacheStats(): Promise<{ count: number; approxBytes: number }> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE_PACKS, "readonly");
      const req = tx.objectStore(STORE_PACKS).getAll();
      req.onsuccess = () => {
        const records = (req.result as StoredPackRecord[]) ?? [];
        const approxBytes = records.reduce((sum, r) => {
          return (
            sum +
            (r.detail.notes_md?.length ?? 0) +
            (r.detail.code_snippets_md?.length ?? 0) +
            (r.detail.diagrams_md?.length ?? 0)
          );
        }, 0);
        resolve({ count: records.length, approxBytes });
      };
      req.onerror = () => resolve({ count: 0, approxBytes: 0 });
    });
  } catch {
    return { count: 0, approxBytes: 0 };
  }
}
