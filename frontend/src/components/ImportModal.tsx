import React, { useState } from "react";
import { X, Youtube } from "lucide-react";
import type { CreateJobPayload } from "../types";

interface Props {
  onSubmit: (payload: CreateJobPayload) => Promise<void>;
  onClose: () => void;
  submitting: boolean;
}

export const ImportModal: React.FC<Props> = ({ onSubmit, onClose, submitting }) => {
  const [input, setInput] = useState("");
  const [localVideoPath, setLocalVideoPath] = useState("");
  const [preferredLang, setPreferredLang] = useState("en");
  const [intervalSecs, setIntervalSecs] = useState(1);
  const [maxFrames, setMaxFrames] = useState(60);
  const [runOcr, setRunOcr] = useState(true);
  const [overwrite, setOverwrite] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim()) return;
    await onSubmit({
      input: input.trim(),
      local_video_path: localVideoPath.trim() || undefined,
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

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal-card"
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h3 style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <Youtube size={17} /> Import from YouTube
          </h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body">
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

          <div className="field">
            <label htmlFor="yt-lang-select">Caption Language</label>
            <select
              id="yt-lang-select"
              value={preferredLang}
              onChange={(e) => setPreferredLang(e.target.value)}
            >
              <option value="en">English only (en)</option>
              <option value="hinglish">Hinglish (en + hi fallback)</option>
              <option value="hi">Hindi (hi)</option>
            </select>
          </div>

          <button
            type="button"
            className="job-open-btn"
            style={{ marginBottom: showAdvanced ? 12 : 0 }}
            onClick={() => setShowAdvanced((v) => !v)}
          >
            {showAdvanced ? "Hide advanced options" : "Show advanced options"}
          </button>

          {showAdvanced && (
            <>
              <div className="field">
                <label htmlFor="yt-local-path">Local Video Path (optional override)</label>
                <input
                  id="yt-local-path"
                  type="text"
                  placeholder="Leave blank to download automatically (720p)"
                  value={localVideoPath}
                  onChange={(e) => setLocalVideoPath(e.target.value)}
                />
              </div>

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
                  />
                </div>
                <div className="field" style={{ justifyContent: "flex-end" }}>
                  <div className="check-row" style={{ flexDirection: "column", gap: 6 }}>
                    <label>
                      <input
                        type="checkbox"
                        checked={runOcr}
                        onChange={(e) => setRunOcr(e.target.checked)}
                      />
                      OCR
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        checked={overwrite}
                        onChange={(e) => setOverwrite(e.target.checked)}
                      />
                      Overwrite
                    </label>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="modal-foot">
          <button type="button" className="subtle-btn" onClick={onClose}>
            Cancel
          </button>
          <button className="accent-btn" type="submit" disabled={submitting}>
            {submitting ? "Starting..." : "Import Video"}
          </button>
        </div>
      </form>
    </div>
  );
};
