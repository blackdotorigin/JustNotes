import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Film,
  Pause,
  Play,
  RotateCcw,
  Trash2,
  UploadCloud
} from "lucide-react";
import { abortChunkUpload } from "../api";
import {
  BackendUploadEndpointMissingError,
  buildFileFingerprint,
  clearSavedSession,
  DEFAULT_CHUNK_SIZE,
  formatBytes,
  formatDurationShort,
  loadSavedSession,
  runResumableUpload,
  type UploadProgressSnapshot
} from "../lib/chunkUploader";
import type { SavedUploadSession, UploadCompleteResponse } from "../types";

interface Props {
  referenceUrl: string;
  onReferenceUrlChange: (value: string) => void;
  onUploadComplete: (result: UploadCompleteResponse) => Promise<void>;
  onBusyChange: (busy: boolean) => void;
}

const ACCEPTED_VIDEO_EXT = /\.(mp4|webm|mkv|mov|m4v|avi)$/i;

export const VideoUploadPanel: React.FC<Props> = ({
  referenceUrl,
  onReferenceUrlChange,
  onUploadComplete,
  onBusyChange
}) => {
  const [file, setFile] = useState<File | null>(null);
  const [savedSession, setSavedSession] = useState<SavedUploadSession | null>(null);
  const [progress, setProgress] = useState<UploadProgressSnapshot | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [endpointMissing, setEndpointMissing] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const phase = progress?.phase ?? "idle";
  const isActive = phase === "checking" || phase === "uploading" || phase === "assembling";

  useEffect(() => {
    onBusyChange(isActive);
  }, [isActive, onBusyChange]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const selectFile = (candidate: File | null) => {
    if (!candidate) return;
    if (!candidate.type.startsWith("video/") && !ACCEPTED_VIDEO_EXT.test(candidate.name)) {
      setErrorMsg("Please select a video file (.mp4, .webm, .mkv, .mov, .m4v, or .avi).");
      return;
    }
    abortRef.current?.abort();
    abortRef.current = null;
    setErrorMsg(null);
    setEndpointMissing(false);
    setFile(candidate);
    const existing = loadSavedSession(candidate);
    setSavedSession(existing);

    if (existing) {
      const uploadedBytes = existing.uploaded_chunks.reduce((sum, idx) => {
        const start = idx * existing.chunk_size;
        return sum + Math.max(0, Math.min(existing.chunk_size, candidate.size - start));
      }, 0);
      setProgress({
        phase: "paused",
        uploadId: existing.upload_id,
        fileName: candidate.name,
        totalBytes: candidate.size,
        uploadedBytes,
        totalChunks: existing.total_chunks,
        uploadedChunks: existing.uploaded_chunks.length,
        currentChunk: null,
        attempt: 0,
        speedBps: 0,
        etaSecs: null,
        message: `Saved progress found (${existing.uploaded_chunks.length}/${existing.total_chunks} chunks). Click Resume to continue.`
      });
    } else {
      setProgress(null);
    }
  };

  const startUpload = async (forceRestart = false) => {
    if (!file || isActive) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setErrorMsg(null);
    setEndpointMissing(false);

    try {
      const result = await runResumableUpload({
        file,
        chunkSize: DEFAULT_CHUNK_SIZE,
        signal: controller.signal,
        forceRestart,
        onProgress: (snap) => {
          setProgress(snap);
          const refreshed = loadSavedSession(file);
          setSavedSession(refreshed);
        }
      });
      await onUploadComplete(result);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        const latest = loadSavedSession(file);
        setSavedSession(latest);
        setProgress((prev) =>
          prev
            ? {
                ...prev,
                phase: "paused",
                currentChunk: null,
                speedBps: 0,
                etaSecs: null,
                message: latest
                  ? `Paused at ${latest.uploaded_chunks.length}/${latest.total_chunks} chunks. Progress is saved.`
                  : "Upload paused."
              }
            : null
        );
        return;
      }

      if (err instanceof BackendUploadEndpointMissingError) {
        setEndpointMissing(true);
        setErrorMsg(err.message);
      } else {
        setErrorMsg(err instanceof Error ? err.message : "Upload failed.");
      }

      const latest = loadSavedSession(file);
      setSavedSession(latest);
      setProgress((prev) => ({
        phase: "error",
        uploadId: latest?.upload_id ?? prev?.uploadId ?? null,
        fileName: file.name,
        totalBytes: file.size,
        uploadedBytes: prev?.uploadedBytes ?? 0,
        totalChunks: latest?.total_chunks ?? prev?.totalChunks ?? Math.max(1, Math.ceil(file.size / DEFAULT_CHUNK_SIZE)),
        uploadedChunks: latest?.uploaded_chunks.length ?? prev?.uploadedChunks ?? 0,
        currentChunk: null,
        attempt: 0,
        speedBps: 0,
        etaSecs: null,
        message: latest
          ? `Stopped at ${latest.uploaded_chunks.length}/${latest.total_chunks} chunks. Click Resume to continue from where it failed.`
          : "Upload stopped before completing."
      }));
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  };

  const handlePause = () => {
    abortRef.current?.abort();
  };

  const handleReset = () => {
    if (!file) return;
    abortRef.current?.abort();
    abortRef.current = null;
    const existing = loadSavedSession(file);
    if (existing) {
      void abortChunkUpload(existing.upload_id);
    }
    clearSavedSession(buildFileFingerprint(file));
    setSavedSession(null);
    setProgress(null);
    setErrorMsg(null);
    setEndpointMissing(false);
  };

  const handleClearFile = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setFile(null);
    setSavedSession(null);
    setProgress(null);
    setErrorMsg(null);
    setEndpointMissing(false);
  };

  const totalChunks =
    progress?.totalChunks ??
    savedSession?.total_chunks ??
    (file ? Math.max(1, Math.ceil(file.size / DEFAULT_CHUNK_SIZE)) : 0);
  const uploadedChunks = progress?.uploadedChunks ?? savedSession?.uploaded_chunks.length ?? 0;
  const firstMissingChunk = (() => {
    if (!savedSession) return uploadedChunks + 1;
    const set = new Set(savedSession.uploaded_chunks);
    for (let i = 0; i < totalChunks; i += 1) {
      if (!set.has(i)) return i + 1;
    }
    return totalChunks;
  })();
  const percent =
    progress && progress.totalBytes > 0
      ? Math.min(100, Math.round((progress.uploadedBytes / progress.totalBytes) * 100))
      : totalChunks > 0
      ? Math.round((uploadedChunks / totalChunks) * 100)
      : 0;
  const canResume = Boolean(savedSession && uploadedChunks > 0 && uploadedChunks < totalChunks);

  return (
    <div className="upload-panel">
      <div className="upload-backup-hint">
        Use this when <code>yt-dlp</code> is blocked or rate-limited. Files upload in{" "}
        <strong>4 MB chunks</strong> and save progress after every chunk so a dropped connection
        resumes instead of restarting.
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="video/*,.mp4,.webm,.mkv,.mov,.m4v,.avi"
        hidden
        onChange={(e) => {
          const picked = e.target.files?.[0] ?? null;
          selectFile(picked);
          e.target.value = "";
        }}
      />

      {!file ? (
        <div
          className={`upload-dropzone ${dragOver ? "drag-over" : ""}`}
          role="button"
          tabIndex={0}
          onClick={() => fileInputRef.current?.click()}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const dropped = e.dataTransfer.files?.[0] ?? null;
            selectFile(dropped);
          }}
        >
          <UploadCloud size={28} />
          <div className="upload-dropzone-title">Drop a lecture video here, or click to browse</div>
          <div className="upload-dropzone-sub">MP4, WebM, MKV, MOV, M4V, AVI · Resumable 4 MB chunks</div>
        </div>
      ) : (
        <div className="upload-file-card">
          <div className="upload-file-top">
            <div className="upload-file-meta">
              <Film size={18} style={{ flexShrink: 0, color: "var(--accent)" }} />
              <div className="upload-file-text">
                <div className="upload-file-name" title={file.name}>
                  {file.name}
                </div>
                <div className="upload-file-sub">
                  {formatBytes(file.size)} · {totalChunks} chunks (4 MB each)
                </div>
              </div>
            </div>
            {!isActive && (
              <button
                type="button"
                className="icon-btn"
                onClick={handleClearFile}
                title="Choose a different file"
                aria-label="Remove file"
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>

          {(progress || savedSession) && (
            <div className="upload-progress-wrap">
              <div className="upload-progress-stats">
                <span>
                  Chunk {uploadedChunks} / {totalChunks}
                  {progress && progress.speedBps > 0
                    ? ` · ${formatBytes(progress.speedBps)}/s · ETA ${formatDurationShort(progress.etaSecs)}`
                    : ""}
                </span>
                <span className={`upload-badge ${phase}`}>{percent}%</span>
              </div>
              <div className="progress-track">
                <div
                  className={`progress-fill ${phase === "error" ? "is-error" : phase === "completed" ? "is-ok" : ""}`}
                  style={{ width: `${percent}%` }}
                />
              </div>
              {progress?.message && (
                <div className="upload-status-msg">
                  {phase === "completed" && <CheckCircle2 size={13} />}
                  {phase === "error" && <AlertCircle size={13} />}
                  <span>{progress.message}</span>
                </div>
              )}
            </div>
          )}

          <div className="upload-controls">
            {isActive ? (
              <button
                type="button"
                className="subtle-btn"
                onClick={handlePause}
                disabled={phase === "assembling"}
              >
                <Pause size={14} />
                {phase === "assembling" ? "Finalizing..." : "Pause"}
              </button>
            ) : phase === "completed" ? null : (
              <>
                <button
                  type="button"
                  className="accent-btn"
                  onClick={() => void startUpload(false)}
                >
                  <Play size={14} />
                  {canResume || phase === "paused" || phase === "error"
                    ? canResume
                      ? `Resume (from chunk ${firstMissingChunk})`
                      : "Retry upload"
                    : "Start chunked upload"}
                </button>
                {(savedSession || phase === "paused" || phase === "error") && (
                  <button type="button" className="subtle-btn" onClick={handleReset}>
                    <RotateCcw size={14} />
                    Start over
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="upload-alert">
          <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
          <div>
            <div className="upload-alert-title">{errorMsg}</div>
            {endpointMissing && (
              <div className="upload-alert-detail">
                This UI is ready for resumable uploads, but the backend routes are not added yet:
                <code>POST /api/uploads/init</code>,{" "}
                <code>GET /api/uploads/:id</code>,{" "}
                <code>PUT /api/uploads/:id/chunks/:index</code>,{" "}
                <code>POST /api/uploads/:id/complete</code>,{" "}
                <code>DELETE /api/uploads/:id</code>.
                In the meantime, you can paste the file path under{" "}
                <strong>YouTube URL → Show advanced options → Local Video Path</strong>.
              </div>
            )}
          </div>
        </div>
      )}

      <div className="field" style={{ marginTop: 14, marginBottom: 10 }}>
        <label htmlFor="upload-yt-ref">Optional YouTube URL (for title, chapters &amp; captions)</label>
        <input
          id="upload-yt-ref"
          type="text"
          placeholder="https://youtu.be/VIDEO_ID (leave blank for purely local video)"
          value={referenceUrl}
          onChange={(e) => onReferenceUrlChange(e.target.value)}
          disabled={isActive}
        />
      </div>
    </div>
  );
};
