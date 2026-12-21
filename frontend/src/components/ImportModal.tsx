import React, { useState } from "react";
import { ChevronDown, UploadCloud, X, Youtube } from "lucide-react";
import type { CreateJobPayload, UploadCompleteResponse } from "../types";
import { VideoUploadPanel } from "./VideoUploadPanel";

type ImportTab = "youtube" | "upload";

interface Props {
  onSubmit: (payload: CreateJobPayload) => Promise<void>;
  onClose: () => void;
  submitting: boolean;
  initialTab?: ImportTab;
}

export const ImportModal: React.FC<Props> = ({
  onSubmit,
  onClose,
  submitting,
  initialTab = "upload"
}) => {
  const [tab, setTab] = useState<ImportTab>(initialTab);
  const [input, setInput] = useState("");
  const [preferredLang, setPreferredLang] = useState("en");
  const [intervalSecs, setIntervalSecs] = useState(1);
  const [maxFrames, setMaxFrames] = useState(60);
  const [runOcr, setRunOcr] = useState(true);
  const [overwrite, setOverwrite] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [uploadBusy, setUploadBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (tab !== "youtube" || !input.trim()) return;
    await onSubmit({
      input: input.trim(),
      preferred_lang: preferredLang.trim() || "en",
      baseline_interval_secs: intervalSecs,
      max_frames: maxFrames,
      allow_video_download: true,
      strict_lang: preferredLang.trim().toLowerCase() === "en",
      run_ocr: runOcr,
      overwrite
    });
    onClose();
  };

  const handleUploadComplete = async (result: UploadCompleteResponse) => {
    await onSubmit({
      input: result.local_video_path,
      local_video_path: result.local_video_path,
      preferred_lang: preferredLang.trim() || "en",
      baseline_interval_secs: intervalSecs,
      max_frames: maxFrames,
      allow_video_download: false,
      strict_lang: preferredLang.trim().toLowerCase() === "en",
      run_ocr: runOcr,
      overwrite
    });
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={() => !uploadBusy && onClose()}>
      <form
        className="modal-card"
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h3 style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            {tab === "youtube" ? <Youtube size={17} /> : <UploadCloud size={17} />}
            {tab === "youtube" ? "Import from YouTube" : "Upload Local Video"}
          </h3>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close"
            disabled={uploadBusy}
          >
            <X size={16} />
          </button>
        </div>

        <div className="modal-tabs" role="tablist" aria-label="Import source">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "upload"}
            className={`modal-tab ${tab === "upload" ? "active" : ""}`}
            onClick={() => setTab("upload")}
          >
            <UploadCloud size={14} />
            Upload Video
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "youtube"}
            className={`modal-tab ${tab === "youtube" ? "active" : ""}`}
            onClick={() => setTab("youtube")}
            disabled={uploadBusy}
          >
            <Youtube size={14} />
            YouTube URL
          </button>
        </div>

        <div className="modal-body">
          {tab === "youtube" ? (
            <>
              <div className="field">
                <label htmlFor="yt-url-input">YouTube URL or Video ID</label>
                <input
                  id="yt-url-input"
                  type="text"
                  placeholder="https://youtu.be/rLyYb7BFgQI"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              <div className="upload-inline-switch">
                <code>yt-dlp</code> failing or blocked?{" "}
                <button type="button" className="link-inline-btn" onClick={() => setTab("upload")}>
                  Upload a local video file instead
                </button>
                .
              </div>
            </>
          ) : (
            <VideoUploadPanel
              onUploadComplete={handleUploadComplete}
              onBusyChange={setUploadBusy}
            />
          )}

          {tab === "youtube" && (
            <div className="field">
              <label htmlFor="yt-lang-select">Caption language</label>
              <select
                id="yt-lang-select"
                value={preferredLang}
                onChange={(e) => setPreferredLang(e.target.value)}
                disabled={uploadBusy}
              >
                <option value="en">English only</option>
                <option value="hinglish">Hinglish</option>
                <option value="hi">Hindi</option>
              </select>
            </div>
          )}

          <button
            type="button"
            className="import-advanced-toggle"
            aria-expanded={showAdvanced}
            aria-controls="import-advanced-options"
            onClick={() => setShowAdvanced((v) => !v)}
          >
            <span>{showAdvanced ? "Hide options" : "Advanced options"}</span>
            <ChevronDown size={15} className={showAdvanced ? "is-open" : ""} />
          </button>

          {showAdvanced && (
            <div className="import-advanced-options" id="import-advanced-options">
              <div className="field-row">
                <div className="field">
                  <label htmlFor="yt-interval">Interval (sec)</label>
                  <input
                    id="yt-interval"
                    type="number"
                    min={1}
                    max={60}
                    value={intervalSecs}
                    onChange={(e) => setIntervalSecs(Number(e.target.value))}
                    disabled={uploadBusy}
                  />
                </div>
                <div className="field">
                  <label htmlFor="yt-max-frames">Max Frames</label>
                  <input
                    id="yt-max-frames"
                    type="number"
                    min={5}
                    max={200}
                    value={maxFrames}
                    onChange={(e) => setMaxFrames(Number(e.target.value))}
                    disabled={uploadBusy}
                  />
                </div>
                <div className="field" style={{ justifyContent: "flex-end" }}>
                  <div className="check-row" style={{ flexDirection: "column", gap: 6 }}>
                    <label>
                      <input
                        type="checkbox"
                        checked={runOcr}
                        onChange={(e) => setRunOcr(e.target.checked)}
                        disabled={uploadBusy}
                      />
                      OCR
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={overwrite}
                        onChange={(e) => setOverwrite(e.target.checked)}
                        disabled={uploadBusy}
                      />
                      Overwrite
                    </label>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="modal-foot">
          <button type="button" className="subtle-btn" onClick={onClose} disabled={uploadBusy}>
            {tab === "upload" ? "Close" : "Cancel"}
          </button>
          {tab === "youtube" && (
            <button className="accent-btn" type="submit" disabled={submitting}>
              {submitting ? "Starting..." : "Import Video"}
            </button>
          )}
        </div>
      </form>
    </div>
  );
};
