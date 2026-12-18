import React, { useState } from "react";
import type { CreateJobPayload } from "../types";

interface Props {
  onSubmit: (payload: CreateJobPayload) => Promise<void>;
  submitting: boolean;
}

export const NewJobForm: React.FC<Props> = ({ onSubmit, submitting }) => {
  const [input, setInput] = useState("");
  const [localVideoPath, setLocalVideoPath] = useState("");
  const [preferredLang, setPreferredLang] = useState("en");
  const [intervalSecs, setIntervalSecs] = useState(15);
  const [maxFrames, setMaxFrames] = useState(40);
  const [runOcr, setRunOcr] = useState(true);
  const [overwrite, setOverwrite] = useState(true);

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
      strict_lang: true,
      run_ocr: runOcr,
      overwrite
    });
  };

  return (
    <form className="card form-card" onSubmit={handleSubmit}>
      <h2>Generate Visual Study Pack</h2>
      <div className="field">
        <label htmlFor="video-input">YouTube URL, Video ID, or Local Video Path</label>
        <input
          id="video-input"
          type="text"
          placeholder="https://youtu.be/rLyYb7BFgQI"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          required
        />
      </div>

      <div className="field">
        <label htmlFor="local-video">Optional Local Video Path (auto-downloads if blank)</label>
        <input
          id="local-video"
          type="text"
          placeholder="Leave blank to download video automatically"
          value={localVideoPath}
          onChange={(e) => setLocalVideoPath(e.target.value)}
        />
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor="lang">Caption Language</label>
          <input
            id="lang"
            type="text"
            value={preferredLang}
            onChange={(e) => setPreferredLang(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="interval">Sample Interval (sec)</label>
          <input
            id="interval"
            type="number"
            min={2}
            max={120}
            value={intervalSecs}
            onChange={(e) => setIntervalSecs(Number(e.target.value))}
          />
        </div>
        <div className="field">
          <label htmlFor="max-frames">Max Frames</label>
          <input
            id="max-frames"
            type="number"
            min={5}
            max={200}
            value={maxFrames}
            onChange={(e) => setMaxFrames(Number(e.target.value))}
          />
        </div>
      </div>

      <div className="checkbox-row">
        <label>
          <input type="checkbox" checked={runOcr} onChange={(e) => setRunOcr(e.target.checked)} />
          Run Tesseract OCR
        </label>
        <label>
          <input
            type="checkbox"
            checked={overwrite}
            onChange={(e) => setOverwrite(e.target.checked)}
          />
          Overwrite existing pack
        </label>
      </div>

      <button className="primary-btn" type="submit" disabled={submitting}>
        {submitting ? "Starting pipeline..." : "Build Study Pack"}
      </button>
    </form>
  );
};
