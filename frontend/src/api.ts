import type { CreateJobPayload, JobRecord, PackDetail, PackSummary, ToolAvailability } from "./types";

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export function fetchTools(): Promise<ToolAvailability> {
  return jsonFetch("/api/tools");
}

export function fetchJobs(): Promise<JobRecord[]> {
  return jsonFetch("/api/jobs");
}

export function fetchPacks(): Promise<PackSummary[]> {
  return jsonFetch("/api/packs");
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
