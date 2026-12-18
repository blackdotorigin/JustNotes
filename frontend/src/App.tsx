import React, { useCallback, useEffect, useState } from "react";
import { createJob, fetchJobs, fetchPackDetail, fetchPacks, fetchTools } from "./api";
import { NewJobForm } from "./components/NewJobForm";
import { StudyPackViewer } from "./components/StudyPackViewer";
import type { CreateJobPayload, JobRecord, PackDetail, PackSummary, ToolAvailability } from "./types";

export const App: React.FC = () => {
  const [tools, setTools] = useState<ToolAvailability | null>(null);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [packs, setPacks] = useState<PackSummary[]>([]);
  const [selectedPack, setSelectedPack] = useState<PackDetail | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshLists = useCallback(async () => {
    try {
      const [j, p] = await Promise.all([fetchJobs(), fetchPacks()]);
      setJobs(j);
      setPacks(p);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reach backend API");
    }
  }, []);

  useEffect(() => {
    fetchTools().then(setTools).catch(() => null);
    refreshLists();
  }, [refreshLists]);

  useEffect(() => {
    const hasRunning = jobs.some((j) => j.state === "running");
    if (!hasRunning) return;
    const timer = window.setInterval(refreshLists, 1500);
    return () => window.clearInterval(timer);
  }, [jobs, refreshLists]);

  const handleSelectPack = async (videoId: string) => {
    try {
      setError(null);
      const detail = await fetchPackDetail(videoId);
      setSelectedPack(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load study pack");
    }
  };

  const handleCreateJob = async (payload: CreateJobPayload) => {
    setSubmitting(true);
    setError(null);
    try {
      await createJob(payload);
      await refreshLists();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start job");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <h1>JustNotes</h1>
          <p className="subtitle">YouTube-to-Visual-Textbook Studio</p>
        </div>
        {tools && (
          <div className="tool-pills">
            {(["yt_dlp", "ffmpeg", "ffprobe", "tesseract"] as const).map((key) => (
              <span key={key} className={`pill ${tools[key] ? "ok" : "warn"}`}>
                {key}: {tools[key] ? "ready" : "missing"}
              </span>
            ))}
          </div>
        )}
      </header>

      {error && <div className="error-banner">{error}</div>}

      <div className="layout">
        <aside className="sidebar">
          <NewJobForm onSubmit={handleCreateJob} submitting={submitting} />

          <section className="card">
            <h3>Active & Recent Jobs</h3>
            {jobs.length === 0 ? (
              <p className="muted">No jobs started in this session.</p>
            ) : (
              <ul className="list">
                {jobs.map((job) => (
                  <li key={job.id} className="list-item">
                    <div className="row-between">
                      <span className={`badge ${job.state}`}>{job.state}</span>
                      <span>{job.progress.percent}%</span>
                    </div>
                    <div className="truncate">{job.input}</div>
                    <small className="muted">{job.progress.message}</small>
                    {job.error && <small className="err-text">{job.error}</small>}
                    {job.video_id && job.state === "completed" && (
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => handleSelectPack(job.video_id!)}
                      >
                        Open {job.video_id}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card">
            <h3>Saved Study Packs</h3>
            {packs.length === 0 ? (
              <p className="muted">Run a video pipeline to generate your first study pack.</p>
            ) : (
              <ul className="list">
                {packs.map((pack) => (
                  <li key={pack.video_id}>
                    <button
                      type="button"
                      className={`pack-select-btn ${
                        selectedPack?.metadata.video_id === pack.video_id ? "active" : ""
                      }`}
                      onClick={() => handleSelectPack(pack.video_id)}
                    >
                      <strong>{pack.title}</strong>
                      <small>
                        {pack.video_id} · {pack.frame_count} frames
                      </small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>

        <main className="main-content">
          {selectedPack ? (
            <StudyPackViewer pack={selectedPack} />
          ) : (
            <div className="card empty-state">
              <h2>Select or generate a Study Pack</h2>
              <p className="muted">
                Submit a YouTube URL or local lecture video on the left to extract timestamped
                captions, deduplicated diagrams/whiteboards, OCR code snippets, flashcards, and a
                practice quiz.
              </p>
            </div>
          )}
        </main>
      </div>
    </div>
  );
};
