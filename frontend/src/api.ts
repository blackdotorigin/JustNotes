import type {
  AdminStats,
  AdminUserRow,
  AiSettings,
  AuthResponse,
  AuthUser,
  CalendarDay,
  CalendarResponse,
  CleanOcrStats,
  CreateJobPayload,
  CreateNotePayload,
  JobRecord,
  NoteAttachmentResponse,
  PackDetail,
  PackSummary,
  ToolAvailability,
  UpdatePackPayload,
  UploadCompleteResponse,
  UploadInitPayload,
  UploadInitResponse,
  UploadStatusResponse,
  UserRole
} from "./types";
import type { CanvasBoard } from "./lib/canvasTypes";

const TOKEN_STORAGE_KEY = "justnotes-auth-token";
const API_BASE_STORAGE_KEY = "justnotes-api-base";
const DEFAULT_MOBILE_API_BASE = "https://justnotes-0a1s.onrender.com";

let unauthorizedHandler: (() => void) | null = null;

export function isCapacitorShell(): boolean {
  try {
    const cap = (window as Window & { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    if (cap && typeof cap.isNativePlatform === "function") {
      return Boolean(cap.isNativePlatform());
    }
    return window.location.protocol === "capacitor:";
  } catch {
    return false;
  }
}

export function normalizeApiBaseUrl(raw: string): string {
  let clean = raw.trim();
  if (!clean) return "";
  if (!/^https?:\/\//i.test(clean)) {
    const isLocalHost = /^(localhost|127\.0\.0\.1|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(
      clean
    );
    clean = `${isLocalHost ? "http" : "https"}://${clean}`;
  }
  return clean.replace(/\/+$/, "").replace(/\/api$/i, "");
}

export function getApiBaseUrl(): string {
  try {
    const stored = window.localStorage.getItem(API_BASE_STORAGE_KEY);
    if (stored && stored.trim()) {
      return normalizeApiBaseUrl(stored);
    }
  } catch {
    // Ignore storage errors
  }
  const envBase = import.meta.env.VITE_API_BASE_URL;
  if (typeof envBase === "string" && envBase.trim()) {
    return normalizeApiBaseUrl(envBase);
  }
  if (isCapacitorShell()) {
    return DEFAULT_MOBILE_API_BASE;
  }
  return "";
}

export function setApiBaseUrl(raw: string): string {
  const normalized = normalizeApiBaseUrl(raw);
  try {
    if (normalized) {
      window.localStorage.setItem(API_BASE_STORAGE_KEY, normalized);
    } else {
      window.localStorage.removeItem(API_BASE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
  return normalized;
}

export function apiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = getApiBaseUrl();
  if (!base) return path;
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

export function isCrossOriginUrl(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    return new URL(url).origin !== window.location.origin;
  } catch {
    return true;
  }
}

function encodeRelativeAssetPath(relPath: string): string {
  return relPath
    .split("/")
    .filter((seg) => seg.length > 0 && seg !== ".")
    .map((seg) => {
      try {
        return encodeURIComponent(decodeURIComponent(seg));
      } catch {
        return encodeURIComponent(seg);
      }
    })
    .join("/");
}

/**
 * Resolves a study-pack image path (e.g. `images/00-00-19.png`, `./images/...`,
 * `/assets/{id}/images/...`, or an absolute URL) into a valid API URL for both
 * web and mobile (Capacitor) shells.
 */
export function resolvePackAssetUrl(
  src: string,
  videoId?: string,
  isCustomNote?: boolean
): string {
  const trimmed = src.trim();
  if (!trimmed) return "";
  if (
    /^(?:https?:|data:|blob:)/i.test(trimmed)
  ) {
    return trimmed;
  }

  let normalized = trimmed.replace(/\\/g, "/");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }

  if (normalized.startsWith("/assets/")) {
    return apiUrl(normalized);
  }
  if (normalized.startsWith("/")) {
    return normalized;
  }
  if (normalized.startsWith("assets/")) {
    return apiUrl(`/${normalized}`);
  }

  const encodedPath = encodeRelativeAssetPath(normalized);
  if (!encodedPath) return "";
  if (videoId && !isCustomNote) {
    return apiUrl(`/assets/${encodeURIComponent(videoId)}/${encodedPath}`);
  }
  return apiUrl(`/assets/${encodedPath}`);
}

/**
 * Returns true when an asset URL targets our backend API cross-origin (e.g. the
 * Android APK talking to Render with Bearer auth instead of cookies).
 * Only those requests should attach `Authorization: Bearer <token>`.
 */
export function needsAuthAssetFetch(url: string): boolean {
  if (!url || url.startsWith("blob:") || url.startsWith("data:")) return false;
  const base = getApiBaseUrl();
  if (!base) return false;
  try {
    const targetOrigin = new URL(url, window.location.origin).origin;
    const apiOrigin = new URL(base).origin;
    return targetOrigin === apiOrigin && targetOrigin !== window.location.origin;
  } catch {
    return false;
  }
}

const packAssetUrlCache = new Map<string, string>();
const packAssetInflight = new Map<string, Promise<string>>();

export function getCachedPackAssetUrl(url: string): string | null {
  return packAssetUrlCache.get(url) ?? null;
}

export function clearPackAssetCache(): void {
  for (const objectUrl of packAssetUrlCache.values()) {
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {
      // Ignore revoke errors
    }
  }
  packAssetUrlCache.clear();
  packAssetInflight.clear();
}

/**
 * Fetches an authenticated study-pack asset (image) using Bearer headers when
 * running cross-origin (mobile app), caches the resulting `blob:` URL, and
 * deduplicates concurrent fetches.
 */
export function loadPackAssetUrl(url: string): Promise<string> {
  if (!needsAuthAssetFetch(url)) {
    return Promise.resolve(url);
  }
  const cached = packAssetUrlCache.get(url);
  if (cached) {
    return Promise.resolve(cached);
  }
  const inflight = packAssetInflight.get(url);
  if (inflight) {
    return inflight;
  }

  const promise = fetch(url, {
    credentials: "omit",
    headers: authHeaders()
  })
    .then(async (res) => {
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        if (res.status === 401) {
          setAuthToken(null);
          unauthorizedHandler?.();
        }
        throw new HttpError(res.status, parseErrorText(text, res.status));
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      packAssetUrlCache.set(url, objectUrl);
      return objectUrl;
    })
    .finally(() => {
      packAssetInflight.delete(url);
    });

  packAssetInflight.set(url, promise);
  return promise;
}

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

export function getAuthToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null): void {
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

function authHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  const token = getAuthToken();
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  return headers;
}

function parseErrorText(raw: string, status: number): string {
  if (!raw) return `HTTP ${status}`;
  if (/^\s*<(?:!doctype\s+html|html\b)/i.test(raw)) {
    return `Unexpected server response (HTTP ${status})`;
  }
  try {
    const parsed = JSON.parse(raw) as { error?: string };
    if (parsed && typeof parsed.error === "string" && parsed.error.trim()) {
      return parsed.error;
    }
  } catch {
    // Plain text fallback
  }
  return raw;
}

async function jsonFetch<T>(
  url: string,
  init?: RequestInit,
  options?: { skipAuthRedirect?: boolean }
): Promise<T> {
  const resolvedUrl = apiUrl(url);
  if (isCapacitorShell() && !getApiBaseUrl()) {
    throw new HttpError(
      0,
      "Please enter your JustNotes server URL above before signing in."
    );
  }
  const crossOrigin = isCrossOriginUrl(resolvedUrl);
  const res = await fetch(resolvedUrl, {
    ...init,
    credentials: crossOrigin ? "omit" : "include",
    headers: authHeaders(init?.headers)
  });
  if (!res.ok) {
    const text = await res.text();
    const message = parseErrorText(text, res.status);
    if (res.status === 401 && !options?.skipAuthRedirect) {
      setAuthToken(null);
      unauthorizedHandler?.();
    }
    throw new HttpError(res.status, message);
  }
  const contentType = res.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("/json") && !contentType.includes("+json")) {
    const text = await res.text();
    throw new HttpError(
      res.status,
      /^\s*<(?:!doctype\s+html|html\b)/i.test(text)
        ? isCapacitorShell()
          ? "Server returned HTML instead of JSON. Check your JustNotes Server URL."
          : `Unexpected server response (HTTP ${res.status})`
        : parseErrorText(text, res.status),
    );
  }
  return res.json() as Promise<T>;
}

/* ---------- Auth & RBAC API ---------- */

export function registerAccount(payload: {
  email: string;
  password: string;
  display_name?: string;
}): Promise<AuthResponse> {
  return jsonFetch(
    "/api/auth/register",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    },
    { skipAuthRedirect: true }
  );
}

export function loginAccount(payload: {
  email: string;
  password: string;
}): Promise<AuthResponse> {
  return jsonFetch(
    "/api/auth/login",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    },
    { skipAuthRedirect: true }
  );
}

export async function logoutAccount(): Promise<void> {
  try {
    const url = apiUrl("/api/auth/logout");
    await fetch(url, {
      method: "POST",
      credentials: isCrossOriginUrl(url) ? "omit" : "include",
      headers: authHeaders()
    });
  } catch {
    // Clear client session regardless of network failure
  }
  setAuthToken(null);
}

export function fetchCurrentUser(): Promise<{ user: AuthUser }> {
  return jsonFetch("/api/auth/me", undefined, { skipAuthRedirect: true });
}

export function fetchAdminStats(): Promise<AdminStats> {
  return jsonFetch("/api/admin/stats");
}

export function fetchAdminUsers(): Promise<AdminUserRow[]> {
  return jsonFetch("/api/admin/users");
}

export function updateAdminUserRole(
  userId: string,
  role: UserRole
): Promise<{ status: string; role: UserRole }> {
  return jsonFetch(`/api/admin/users/${encodeURIComponent(userId)}/role`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ role })
  });
}

export function updateAdminUserStatus(
  userId: string,
  is_active: boolean
): Promise<{ status: string; is_active: boolean }> {
  return jsonFetch(`/api/admin/users/${encodeURIComponent(userId)}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_active })
  });
}

/* ---------- Core Workspace API ---------- */

export function fetchTools(): Promise<ToolAvailability> {
  return jsonFetch("/api/tools");
}

export function fetchJobs(): Promise<JobRecord[]> {
  return jsonFetch("/api/jobs");
}

export function fetchPacks(): Promise<PackSummary[]> {
  return jsonFetch("/api/packs");
}

export function fetchCalendar(): Promise<CalendarResponse> {
  return jsonFetch("/api/calendar");
}

export function saveCalendarDay(date: string, day: CalendarDay): Promise<{ status: string }> {
  return jsonFetch(`/api/calendar/${encodeURIComponent(date)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(day)
  });
}

export function fetchCanvasBoards(): Promise<{ boards: CanvasBoard[] }> {
  return jsonFetch("/api/canvases");
}

export function saveCanvasBoard(board: CanvasBoard): Promise<{ status: string; updatedAt: string }> {
  return jsonFetch(`/api/canvases/${encodeURIComponent(board.id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(board)
  });
}

export function deleteCanvasBoard(boardId: string): Promise<{ status: string }> {
  return jsonFetch(`/api/canvases/${encodeURIComponent(boardId)}`, {
    method: "DELETE"
  });
}

export interface CanvasAssetMeta {
  id: string;
  name: string;
  contentType: string;
  byteSize: number;
  createdAt: string;
}

export function fetchCanvasAssets(): Promise<{ assets: CanvasAssetMeta[] }> {
  return jsonFetch("/api/canvas-assets");
}

export function uploadCanvasAsset(payload: {
  name: string;
  contentType: string;
  dataBase64: string;
}): Promise<CanvasAssetMeta> {
  return jsonFetch("/api/canvas-assets", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export function deleteCanvasAsset(assetId: string): Promise<{ status: string }> {
  return jsonFetch(`/api/canvas-assets/${encodeURIComponent(assetId)}`, {
    method: "DELETE"
  });
}

export async function fetchCanvasAssetDataUrl(assetId: string): Promise<string> {
  const token = getAuthToken();
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(apiUrl(`/api/canvas-assets/${encodeURIComponent(assetId)}`), {
    headers
  });
  if (!res.ok) throw new Error(`Asset fetch failed (${res.status})`);
  const blob = await res.blob();
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Failed to read sprite asset"));
    reader.readAsDataURL(blob);
  });
}

export function fetchPackDetail(videoId: string): Promise<PackDetail> {
  return jsonFetch(`/api/packs/${encodeURIComponent(videoId)}`);
}

export function createJob(payload: CreateJobPayload): Promise<JobRecord> {
  return jsonFetch("/api/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export function cancelJob(jobId: string): Promise<{ status: string }> {
  return jsonFetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
    method: "DELETE"
  });
}

export function createNote(payload: CreateNotePayload): Promise<PackDetail> {
  return jsonFetch("/api/notes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export function updatePack(videoId: string, payload: UpdatePackPayload): Promise<{ status: string; title?: string }> {
  return jsonFetch(`/api/packs/${encodeURIComponent(videoId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export async function uploadNoteAttachment(
  videoId: string,
  file: File
): Promise<NoteAttachmentResponse> {
  const url = apiUrl(
    `/api/packs/${encodeURIComponent(videoId)}/attachments?filename=${encodeURIComponent(file.name)}`
  );
  if (isCapacitorShell() && !getApiBaseUrl()) {
    throw new HttpError(0, "Please enter your JustNotes server URL above before signing in.");
  }
  const res = await fetch(url, {
    method: "POST",
    credentials: isCrossOriginUrl(url) ? "omit" : "include",
    headers: authHeaders({ "Content-Type": "application/octet-stream" }),
    body: file
  });
  if (!res.ok) {
    const text = await res.text();
    if (res.status === 401) {
      setAuthToken(null);
      unauthorizedHandler?.();
    }
    if (res.status === 405) {
      throw new HttpError(
        res.status,
        "This JustNotes server does not support note attachments yet. Update or redeploy the server, then try again."
      );
    }
    throw new HttpError(res.status, parseErrorText(text, res.status));
  }
  return res.json() as Promise<NoteAttachmentResponse>;
}

export async function fetchNoteAttachment(videoId: string, filename: string): Promise<Blob> {
  const url = apiUrl(
    `/assets/${encodeURIComponent(videoId)}/attachments/${encodeURIComponent(filename)}`
  );
  const res = await fetch(url, {
    credentials: isCrossOriginUrl(url) ? "omit" : "include",
    headers: authHeaders()
  });
  if (!res.ok) {
    const text = await res.text();
    if (res.status === 401) {
      setAuthToken(null);
      unauthorizedHandler?.();
    }
    throw new HttpError(res.status, parseErrorText(text, res.status));
  }
  return res.blob();
}

export function deletePack(videoId: string): Promise<{ status: string }> {
  return jsonFetch(`/api/packs/${encodeURIComponent(videoId)}`, {
    method: "DELETE"
  });
}

export function fetchAiSettings(): Promise<AiSettings> {
  return jsonFetch("/api/ai/settings");
}

export function saveAiSettings(payload: {
  provider: string;
  base_url: string;
  model: string;
  api_key?: string;
  auto_clean_on_import?: boolean;
}): Promise<AiSettings> {
  return jsonFetch("/api/ai/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export function testAiSettings(payload?: {
  provider: string;
  base_url: string;
  model: string;
  api_key?: string;
}): Promise<{ ok: boolean; reply?: string; model?: string; error?: string }> {
  return jsonFetch("/api/ai/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload ?? null)
  });
}

export function detectAiModel(payload?: {
  provider: string;
  base_url: string;
  api_key?: string;
}): Promise<{ ok: boolean; model?: string; models?: string[]; error?: string }> {
  return jsonFetch("/api/ai/detect-model", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload ?? null)
  });
}

export function cleanPackOcr(
  videoId: string,
  limit?: number
): Promise<{ stats: CleanOcrStats; pack: PackDetail }> {
  return jsonFetch(`/api/packs/${encodeURIComponent(videoId)}/clean-ocr`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ limit: limit ?? null })
  });
}

/* ---------- Resumable Chunked Video Upload API ---------- */

export function initChunkUpload(
  payload: UploadInitPayload,
  signal?: AbortSignal
): Promise<UploadInitResponse> {
  return jsonFetch("/api/uploads/init", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal
  });
}

export function getUploadStatus(
  uploadId: string,
  signal?: AbortSignal
): Promise<UploadStatusResponse> {
  return jsonFetch(`/api/uploads/${encodeURIComponent(uploadId)}`, { signal });
}

export async function uploadChunk(
  uploadId: string,
  chunkIndex: number,
  chunk: Blob,
  signal?: AbortSignal
): Promise<void> {
  const chunkUrl = apiUrl(
    `/api/uploads/${encodeURIComponent(uploadId)}/chunks/${chunkIndex}`
  );
  const res = await fetch(chunkUrl, {
    method: "PUT",
    credentials: isCrossOriginUrl(chunkUrl) ? "omit" : "include",
    headers: authHeaders({ "Content-Type": "application/octet-stream" }),
    body: chunk,
    signal
  });
  if (!res.ok) {
    const text = await res.text();
    if (res.status === 401) {
      setAuthToken(null);
      unauthorizedHandler?.();
    }
    throw new HttpError(
      res.status,
      parseErrorText(text, res.status) || `Chunk ${chunkIndex} upload failed (HTTP ${res.status})`
    );
  }
}

export function completeChunkUpload(
  uploadId: string,
  signal?: AbortSignal
): Promise<UploadCompleteResponse> {
  return jsonFetch(`/api/uploads/${encodeURIComponent(uploadId)}/complete`, {
    method: "POST",
    signal
  });
}

export async function abortChunkUpload(uploadId: string): Promise<void> {
  try {
    const url = apiUrl(`/api/uploads/${encodeURIComponent(uploadId)}`);
    await fetch(url, {
      method: "DELETE",
      credentials: isCrossOriginUrl(url) ? "omit" : "include",
      headers: authHeaders()
    });
  } catch {
    // Best-effort cleanup when user cancels an upload.
  }
}
