import React from "react";
import { Sparkles } from "lucide-react";
import { resolvePackAssetUrl } from "../api";
import { PackAssetImage } from "./MarkdownRenderer";
import type { FrameInfo } from "../types";

interface Props {
  videoId: string;
  frames: FrameInfo[];
}

function fmtTs(secs: number): string {
  const t = Math.max(0, Math.floor(secs));
  const m = Math.floor(t / 60);
  const s = t % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export const OcrCompareView: React.FC<Props> = ({ videoId, frames }) => {
  const compared = frames.filter((f) => f.ai_cleaned && f.raw_ocr_text);

  if (compared.length === 0) {
    return (
      <div className="notion-callout note">
        <Sparkles size={16} className="callout-icon" />
        <div className="notion-callout-body">
          No AI-cleaned frames yet. Connect your personal AI in the sidebar, then click{" "}
          <strong>Clean OCR with AI</strong> in the top bar to compare raw Tesseract vs AI output
          side-by-side.
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      {compared.map((f) => (
        <div key={f.id} className="code-card">
          <div className="code-card-head">
            <span>
              <strong>{f.chapter_title || f.kind}</strong> · {fmtTs(f.timestamp_secs)} ·{" "}
              <code>{f.kind}</code>
            </span>
            <span style={{ color: "var(--ok)", fontWeight: 600 }}>AI Cleaned</span>
          </div>
          <div style={{ padding: 12, borderBottom: "1px solid var(--border)" }}>
            <PackAssetImage
              src={resolvePackAssetUrl(f.rel_path, videoId, false)}
              alt={f.filename}
              style={{ maxWidth: "100%", maxHeight: 280, borderRadius: 6, display: "block" }}
            />
          </div>
          <div className="split-grid" style={{ padding: 12, gap: 12 }}>
            <div>
              <div style={{ fontSize: "0.73rem", fontWeight: 600, color: "var(--ink-muted)", marginBottom: 4 }}>
                RAW TESSERACT ({f.raw_ocr_text?.length ?? 0} chars)
              </div>
              <pre style={{ background: "var(--err-soft)", borderRadius: 6, padding: 10, maxHeight: 260, overflow: "auto" }}>
                <code>{f.raw_ocr_text}</code>
              </pre>
            </div>
            <div>
              <div style={{ fontSize: "0.73rem", fontWeight: 600, color: "var(--ok)", marginBottom: 4 }}>
                AI CLEANED — NEW/CHANGED ({f.ocr_text.length} chars)
              </div>
              {f.ocr_text.trim() ? (
                <pre style={{ background: "var(--ok-soft)", borderRadius: 6, padding: 10, maxHeight: 260, overflow: "auto" }}>
                  <code>{f.ocr_text}</code>
                </pre>
              ) : (
                <div
                  style={{
                    background: "var(--bg-muted, rgba(127,127,127,0.08))",
                    color: "var(--ink-muted)",
                    borderRadius: 6,
                    padding: 10,
                    fontSize: "0.82rem",
                    fontStyle: "italic"
                  }}
                >
                  {f.ocr_confidence_note || "No new unique lines (already covered in earlier frame or UI noise only)."}
                </div>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
};
