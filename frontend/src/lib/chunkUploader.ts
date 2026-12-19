import {
  abortChunkUpload,
  completeChunkUpload,
  getUploadStatus,
  HttpError,
  initChunkUpload,
  uploadChunk
} from "../api";
import type { SavedUploadSession, UploadCompleteResponse, UploadPhase } from "../types";

export const DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB
export const MAX_CHUNK_RETRIES = 3;
const STORAGE_PREFIX = "justnotes-upload:";

export interface UploadProgressSnapshot {
  phase: UploadPhase;
  uploadId: string | null;
  fileName: string;
  totalBytes: number;
  uploadedBytes: number;
  totalChunks: number;
  uploadedChunks: number;
  currentChunk: number | null;
  attempt: number;
  speedBps: number;
  etaSecs: number | null;
  message: string;
}

export interface RunUploadOptions {
  file: File;
  chunkSize?: number;
  signal: AbortSignal;
  onProgress: (snap: UploadProgressSnapshot) => void;
  forceRestart?: boolean;
}

export class BackendUploadEndpointMissingError extends Error {
  status: number;
  constructor(status: number, detail?: string) {
    super(
      detail?.trim() ||
        `Upload endpoint is not available yet on the backend (HTTP ${status}).`
    );
    this.name = "BackendUploadEndpointMissingError";
    this.status = status;
  }
}

export function buildFileFingerprint(file: File): string {
  const safeName = file.name.trim().toLowerCase();
  const safeType = (file.type || "video/unknown").toLowerCase();
  return `${safeName}:${file.size}:${file.lastModified}:${safeType}`;
}

function storageKey(fingerprint: string): string {
  return `${STORAGE_PREFIX}${fingerprint}`;
}

export function loadSavedSession(file: File): SavedUploadSession | null {
  try {
    const raw = window.localStorage.getItem(storageKey(buildFileFingerprint(file)));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedUploadSession;
    if (
      !parsed ||
      typeof parsed.upload_id !== "string" ||
      parsed.file_size !== file.size ||
      parsed.last_modified !== file.lastModified ||
      !Array.isArray(parsed.uploaded_chunks) ||
      typeof parsed.chunk_size !== "number" ||
      parsed.chunk_size <= 0
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveSession(session: SavedUploadSession): void {
  try {
    window.localStorage.setItem(storageKey(session.fingerprint), JSON.stringify(session));
  } catch {
    // Ignore storage quota errors; in-memory resume still works for this tab.
  }
}

export function clearSavedSession(fingerprint: string): void {
  try {
    window.localStorage.removeItem(storageKey(fingerprint));
  } catch {
    // Ignore storage errors.
  }
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatDurationShort(secs: number | null): string {
  if (secs === null || !Number.isFinite(secs) || secs < 0) return "--";
  const s = Math.round(secs);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return `${m}m ${rem}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function bytesForChunks(uploaded: Set<number>, fileSize: number, chunkSize: number): number {
  let total = 0;
  for (const idx of uploaded) {
    const start = idx * chunkSize;
    if (start >= fileSize) continue;
    total += Math.min(chunkSize, fileSize - start);
  }
  return total;
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

function isMissingEndpoint(err: unknown): err is HttpError {
  return err instanceof HttpError && (err.status === 404 || err.status === 405 || err.status === 501);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Upload paused", "AbortError"));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Upload paused", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Uploads a video file in fixed-size chunks with persistent resume support.
 * Already-uploaded chunks are tracked both in localStorage and verified with
 * GET /api/uploads/{id} so transient failures or reloads resume where they left off.
 */
export async function runResumableUpload(
  options: RunUploadOptions
): Promise<UploadCompleteResponse> {
  const { file, signal, onProgress, forceRestart = false } = options;
  const fingerprint = buildFileFingerprint(file);
  let chunkSize = options.chunkSize ?? DEFAULT_CHUNK_SIZE;
  let totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));

  if (forceRestart) {
    const previous = loadSavedSession(file);
    if (previous) {
      void abortChunkUpload(previous.upload_id);
      clearSavedSession(fingerprint);
    }
  }

  let session = forceRestart ? null : loadSavedSession(file);
  let uploaded = new Set<number>(session?.uploaded_chunks ?? []);

  onProgress({
    phase: "checking",
    uploadId: session?.upload_id ?? null,
    fileName: file.name,
    totalBytes: file.size,
    uploadedBytes: bytesForChunks(uploaded, file.size, session?.chunk_size ?? chunkSize),
    totalChunks: session?.total_chunks ?? totalChunks,
    uploadedChunks: uploaded.size,
    currentChunk: null,
    attempt: 0,
    speedBps: 0,
    etaSecs: null,
    message: session ? "Checking saved upload progress with server..." : "Initializing chunked upload..."
  });

  // 1. Try reconciling an existing saved session with the server.
  if (session) {
    chunkSize = session.chunk_size;
    totalChunks = session.total_chunks;
    try {
      const remote = await getUploadStatus(session.upload_id, signal);
      if (remote.completed && remote.local_video_path) {
        clearSavedSession(fingerprint);
        onProgress({
          phase: "completed",
          uploadId: session.upload_id,
          fileName: file.name,
          totalBytes: file.size,
          uploadedBytes: file.size,
          totalChunks,
          uploadedChunks: totalChunks,
          currentChunk: null,
          attempt: 0,
          speedBps: 0,
          etaSecs: 0,
          message: "Upload already completed on server."
        });
        return {
          upload_id: session.upload_id,
          local_video_path: remote.local_video_path,
          file_name: file.name,
          file_size: file.size
        };
      }
      uploaded = new Set<number>(
        (remote.uploaded_chunks ?? []).filter((idx) => idx >= 0 && idx < totalChunks)
      );
      session = {
        ...session,
        uploaded_chunks: Array.from(uploaded).sort((a, b) => a - b),
        updated_at: new Date().toISOString()
      };
      saveSession(session);
    } catch (err) {
      if (isAbortError(err)) throw err;
      if (err instanceof HttpError && err.status === 404) {
        // Either the upload expired OR the backend endpoint isn't implemented yet.
        // Fall through to /api/uploads/init so we get a definitive answer.
        session = null;
        uploaded = new Set<number>();
      } else if (isMissingEndpoint(err)) {
        throw new BackendUploadEndpointMissingError(err.status);
      } else {
        throw err;
      }
    }
  }

  // 2. Initialize a new upload session if none is active.
  if (!session) {
    try {
      const init = await initChunkUpload(
        {
          fingerprint,
          file_name: file.name,
          file_size: file.size,
          mime_type: file.type || "application/octet-stream",
          chunk_size: chunkSize,
          total_chunks: totalChunks
        },
        signal
      );
      if (init.chunk_size && init.chunk_size > 0) {
        chunkSize = init.chunk_size;
        totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));
      }
      uploaded = new Set<number>(
        (init.uploaded_chunks ?? []).filter((idx) => idx >= 0 && idx < totalChunks)
      );
      session = {
        upload_id: init.upload_id,
        fingerprint,
        file_name: file.name,
        file_size: file.size,
        last_modified: file.lastModified,
        mime_type: file.type || "application/octet-stream",
        chunk_size: chunkSize,
        total_chunks: totalChunks,
        uploaded_chunks: Array.from(uploaded).sort((a, b) => a - b),
        updated_at: new Date().toISOString()
      };
      saveSession(session);
    } catch (err) {
      if (isAbortError(err)) throw err;
      if (isMissingEndpoint(err)) {
        throw new BackendUploadEndpointMissingError(err.status);
      }
      throw err;
    }
  }

  // 3. Sequentially upload only missing chunks, persisting progress after each chunk.
  const runStartMs = Date.now();
  let bytesThisRun = 0;

  for (let idx = 0; idx < totalChunks; idx += 1) {
    if (uploaded.has(idx)) continue;

    const start = idx * chunkSize;
    const end = Math.min(file.size, start + chunkSize);
    const chunkBlob = file.slice(start, end);
    const chunkLen = end - start;

    let chunkDone = false;
    let lastError: unknown = null;

    for (let attempt = 1; attempt <= MAX_CHUNK_RETRIES; attempt += 1) {
      const doneBytes = bytesForChunks(uploaded, file.size, chunkSize);
      const elapsedSecs = Math.max(0.25, (Date.now() - runStartMs) / 1000);
      const speedBps = bytesThisRun > 0 ? bytesThisRun / elapsedSecs : 0;
      const remaining = Math.max(0, file.size - doneBytes);
      const etaSecs = speedBps > 0 ? remaining / speedBps : null;

      onProgress({
        phase: "uploading",
        uploadId: session.upload_id,
        fileName: file.name,
        totalBytes: file.size,
        uploadedBytes: doneBytes,
        totalChunks,
        uploadedChunks: uploaded.size,
        currentChunk: idx + 1,
        attempt,
        speedBps,
        etaSecs,
        message:
          attempt === 1
            ? `Uploading chunk ${idx + 1} of ${totalChunks}...`
            : `Retrying chunk ${idx + 1} of ${totalChunks} (attempt ${attempt}/${MAX_CHUNK_RETRIES})...`
      });

      try {
        await uploadChunk(session.upload_id, idx, chunkBlob, signal);
        uploaded.add(idx);
        bytesThisRun += chunkLen;
        session = {
          ...session,
          uploaded_chunks: Array.from(uploaded).sort((a, b) => a - b),
          updated_at: new Date().toISOString()
        };
        saveSession(session);
        chunkDone = true;
        break;
      } catch (err) {
        if (isAbortError(err)) throw err;
        if (isMissingEndpoint(err)) {
          throw new BackendUploadEndpointMissingError(err.status);
        }
        lastError = err;
        if (attempt < MAX_CHUNK_RETRIES) {
          const backoffMs = 800 * Math.pow(2, attempt - 1);
          await sleep(backoffMs, signal);
        }
      }
    }

    if (!chunkDone) {
      const msg =
        lastError instanceof Error ? lastError.message : `Failed to upload chunk ${idx + 1}`;
      throw new Error(`${msg} — progress saved at ${uploaded.size}/${totalChunks} chunks.`);
    }
  }

  // 4. Ask the server to finalize/merge chunks into a local video file.
  onProgress({
    phase: "assembling",
    uploadId: session.upload_id,
    fileName: file.name,
    totalBytes: file.size,
    uploadedBytes: file.size,
    totalChunks,
    uploadedChunks: totalChunks,
    currentChunk: null,
    attempt: 0,
    speedBps: 0,
    etaSecs: 0,
    message: "All chunks uploaded. Assembling video on server..."
  });

  const completed = await completeChunkUpload(session.upload_id, signal);
  clearSavedSession(fingerprint);

  onProgress({
    phase: "completed",
    uploadId: session.upload_id,
    fileName: file.name,
    totalBytes: file.size,
    uploadedBytes: file.size,
    totalChunks,
    uploadedChunks: totalChunks,
    currentChunk: null,
    attempt: 0,
    speedBps: 0,
    etaSecs: 0,
    message: "Upload complete. Starting study-pack pipeline..."
  });

  return completed;
}
