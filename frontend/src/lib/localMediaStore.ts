const MEDIA_DB_NAME = "justnotes-local-media-v1";
const MEDIA_DB_VERSION = 2;
const STORE_AUDIO = "audio";
const STORE_FILES = "files";

export type LocalMediaKind = "audio" | "image" | "video" | "file";

export interface LocalMediaRecord {
  path: string;
  kind: LocalMediaKind;
  noteId: string;
  name: string;
  mimeType: string;
  size: number;
  createdAt: number;
  blob: Blob;
}

export type LocalAudioRecord = LocalMediaRecord;

let mediaDbPromise: Promise<IDBDatabase> | null = null;

function openMediaDb(): Promise<IDBDatabase> {
  if (mediaDbPromise) return mediaDbPromise;
  mediaDbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("Local device storage (IndexedDB) is unavailable in this browser."));
      return;
    }
    const req = indexedDB.open(MEDIA_DB_NAME, MEDIA_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_AUDIO)) {
        db.createObjectStore(STORE_AUDIO, { keyPath: "path" });
      }
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        db.createObjectStore(STORE_FILES, { keyPath: "path" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      mediaDbPromise = null;
      reject(req.error ?? new Error("Failed to open local media storage."));
    };
  });
  return mediaDbPromise;
}

function sanitizeSegment(input: string): string {
  return input.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "note";
}

function inferExtension(file: File, kind: LocalMediaKind): string {
  const fromName = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (/^[a-z0-9]{1,8}$/.test(fromName)) {
    return fromName;
  }
  const type = file.type.toLowerCase();
  if (kind === "audio") {
    if (type.includes("mp4")) return "m4a";
    if (type.includes("mpeg") || type.includes("mp3")) return "mp3";
    if (type.includes("wav")) return "wav";
    if (type.includes("ogg") || type.includes("opus")) return "ogg";
    if (type.includes("aac")) return "aac";
    if (type.includes("flac")) return "flac";
    return "webm";
  }
  if (kind === "image") {
    if (type.includes("jpeg") || type.includes("jpg")) return "jpg";
    if (type.includes("webp")) return "webp";
    if (type.includes("gif")) return "gif";
    return "png";
  }
  if (kind === "video") {
    if (type.includes("webm")) return "webm";
    if (type.includes("quicktime")) return "mov";
    if (type.includes("ogg")) return "ogv";
    if (type.includes("x-m4v")) return "m4v";
    return "mp4";
  }
  if (type.includes("pdf")) return "pdf";
  if (type.includes("csv")) return "csv";
  if (type.includes("spreadsheetml")) return "xlsx";
  if (type.includes("ms-excel")) return "xls";
  return "bin";
}

function fallbackMimeType(ext: string, kind: LocalMediaKind): string {
  if (kind === "audio") return `audio/${ext === "mp3" ? "mpeg" : ext}`;
  if (kind === "image") return `image/${ext === "jpg" ? "jpeg" : ext}`;
  if (kind === "video") {
    if (ext === "mov") return "video/quicktime";
    if (ext === "ogv") return "video/ogg";
    return `video/${ext === "m4v" ? "mp4" : ext}`;
  }
  if (ext === "pdf") return "application/pdf";
  if (ext === "csv") return "text/csv; charset=utf-8";
  if (ext === "xlsx") return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (ext === "xls") return "application/vnd.ms-excel";
  return "application/octet-stream";
}

function shortId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().slice(0, 8);
  }
  return Math.random().toString(36).slice(2, 10);
}

function readFromStore(
  db: IDBDatabase,
  storeName: string,
  path: string
): Promise<LocalMediaRecord | null> {
  return new Promise((resolve) => {
    if (!db.objectStoreNames.contains(storeName)) {
      resolve(null);
      return;
    }
    const tx = db.transaction(storeName, "readonly");
    const req = tx.objectStore(storeName).get(path);
    req.onsuccess = () => resolve((req.result as LocalMediaRecord | undefined) ?? null);
    req.onerror = () => resolve(null);
  });
}

const MAX_PERSISTED_VIDEO_BYTES = 150 * 1024 * 1024;

/**
 * Stores a file strictly on the client device (IndexedDB).
 * Large videos (>150 MB) are linked via an instant session blob URL instead of
 * duplicating gigabytes into IndexedDB so browsers never hit quota or freeze.
 * Only the returned `path` string is saved in note markdown / Postgres.
 */
export async function saveLocalFile(
  noteId: string,
  file: File,
  kind: LocalMediaKind
): Promise<{ path: string; name: string; persisted: boolean }> {
  const ext = inferExtension(file, kind);
  const path = `${kind}/${sanitizeSegment(noteId)}/${Date.now()}-${shortId()}.${ext}`;
  const mimeType = file.type || fallbackMimeType(ext, kind);

  if (kind === "video" && file.size > MAX_PERSISTED_VIDEO_BYTES) {
    const entry: CachedLocalMedia = {
      url: URL.createObjectURL(file),
      name: file.name,
      mimeType,
      size: file.size
    };
    mediaUrlCache.set(path, entry);
    return { path, name: file.name, persisted: false };
  }

  const storeName = kind === "audio" ? STORE_AUDIO : STORE_FILES;
  const record: LocalMediaRecord = {
    path,
    kind,
    noteId,
    name: file.name,
    mimeType,
    size: file.size,
    createdAt: Date.now(),
    blob: file
  };

  const db = await openMediaDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.objectStore(storeName).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("Could not save file on this device."));
    tx.onabort = () => reject(tx.error ?? new Error("Saving file on this device was aborted."));
  });

  return { path, name: file.name, persisted: true };
}

/** Re-binds a user-selected local file to an existing path for instant playback in this session. */
export function bindSessionMedia(path: string, file: File): CachedLocalMedia {
  const existing = mediaUrlCache.get(path);
  if (existing) {
    URL.revokeObjectURL(existing.url);
  }
  const entry: CachedLocalMedia = {
    url: URL.createObjectURL(file),
    name: file.name,
    mimeType: file.type || "video/mp4",
    size: file.size
  };
  mediaUrlCache.set(path, entry);
  return entry;
}

/** Convenience wrapper for local audio/voice recordings. */
export function saveLocalAudio(
  noteId: string,
  file: File
): Promise<{ path: string; name: string }> {
  return saveLocalFile(noteId, file, "audio");
}

/** Loads a locally stored file (checking both `files` and `audio` stores). */
export async function getLocalFile(path: string): Promise<LocalMediaRecord | null> {
  try {
    const db = await openMediaDb();
    const preferred = path.startsWith("audio/") ? STORE_AUDIO : STORE_FILES;
    const secondary = preferred === STORE_AUDIO ? STORE_FILES : STORE_AUDIO;
    return (
      (await readFromStore(db, preferred, path)) ??
      (await readFromStore(db, secondary, path))
    );
  } catch {
    return null;
  }
}

/** Loads a locally stored audio blob by its client path. Returns null if not present on this device. */
export function getLocalAudio(path: string): Promise<LocalAudioRecord | null> {
  return getLocalFile(path);
}

export interface CachedLocalMedia {
  url: string;
  name: string;
  mimeType: string;
  size: number;
}

const mediaUrlCache = new Map<string, CachedLocalMedia>();
const mediaLoadInflight = new Map<string, Promise<CachedLocalMedia | null>>();

/** Synchronous cache lookup so re-renders never flash a loading state or collapse layout height. */
export function getCachedLocalMedia(path: string): CachedLocalMedia | null {
  return mediaUrlCache.get(path) ?? null;
}

/** Loads a local file once, caches its blob URL in memory, and deduplicates concurrent reads. */
export function loadLocalMedia(path: string): Promise<CachedLocalMedia | null> {
  const cached = mediaUrlCache.get(path);
  if (cached) return Promise.resolve(cached);

  const pending = mediaLoadInflight.get(path);
  if (pending) return pending;

  const promise = getLocalFile(path)
    .then((record) => {
      if (!record) return null;
      const entry: CachedLocalMedia = {
        url: URL.createObjectURL(record.blob),
        name: record.name,
        mimeType: record.mimeType,
        size: record.size
      };
      mediaUrlCache.set(path, entry);
      return entry;
    })
    .finally(() => {
      mediaLoadInflight.delete(path);
    });

  mediaLoadInflight.set(path, promise);
  return promise;
}
