import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { PackDetail } from "../types";

type TabKey = "notes" | "diagrams" | "code";

const TABS: { key: TabKey; label: string }[] = [
  { key: "notes", label: "Notes" },
  { key: "diagrams", label: "Visual Diagrams" },
  { key: "code", label: "Code" }
];

function formatDuration(secs: number): string {
  const total = Math.max(0, Math.floor(secs));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export const StudyPackViewer: React.FC<{ pack: PackDetail }> = ({ pack }) => {
  const [activeTab, setActiveTab] = useState<TabKey>("notes");

  const rewriteImageSrc = (src?: string) => {
    if (!src) return src;
    if (src.startsWith("http://") || src.startsWith("https://") || src.startsWith("/")) {
      return src;
    }
    return `/assets/${encodeURIComponent(pack.metadata.video_id)}/${src}`;
  };

  const markdownForTab = (): string => {
    switch (activeTab) {
      case "notes":
        return pack.notes_md;
      case "diagrams":
        return pack.diagrams_md;
      case "code":
        return pack.code_snippets_md;
    }
  };

  return (
    <div className="pack-viewer card">
      <header className="pack-header">
        <div>
          <span className="badge">{pack.metadata.video_id}</span>
          <h2>{pack.metadata.title}</h2>
          <p className="meta-line">
            {pack.metadata.channel ? `${pack.metadata.channel} · ` : ""}
            {formatDuration(pack.metadata.duration_secs)} · {pack.frames.length} kept frames ·{" "}
            {pack.metadata.transcript_source}
            {pack.metadata.transcript_language ? ` (${pack.metadata.transcript_language})` : ""}
          </p>
        </div>
        <div className="header-actions">
          <a
            className="secondary-btn"
            href={pack.metadata.source_url}
            target="_blank"
            rel="noreferrer"
          >
            Watch on YouTube
          </a>
        </div>
      </header>

      <nav className="tabs">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            className={`tab-btn ${activeTab === t.key ? "active" : ""}`}
            onClick={() => setActiveTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </nav>

      <article className="markdown-body">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            img: ({ src, alt }) => (
              <img className="embedded-frame" src={rewriteImageSrc(src)} alt={alt ?? ""} />
            ),
            a: ({ href, children }) => (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            )
          }}
        >
          {markdownForTab()}
        </ReactMarkdown>
      </article>
    </div>
  );
};
