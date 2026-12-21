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

const TOKEN_STORAGE_KEY = "justnotes-auth-token";

let unauthorizedHandler: (() => void) | null = null;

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
  const res = await fetch(url, {
    ...init,
    credentials: "include",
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
        ? `Unexpected server response (HTTP ${res.status})`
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
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "include",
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
  const res = await fetch(
    `/api/uploads/${encodeURIComponent(uploadId)}/chunks/${chunkIndex}`,
    {
      method: "PUT",
      credentials: "include",
      headers: authHeaders({ "Content-Type": "application/octet-stream" }),
      body: chunk,
      signal
    }
  );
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
    await fetch(`/api/uploads/${encodeURIComponent(uploadId)}`, {
      method: "DELETE",
      credentials: "include",
      headers: authHeaders()
    });
  } catch {
    // Best-effort cleanup when user cancels an upload.
  }
}
