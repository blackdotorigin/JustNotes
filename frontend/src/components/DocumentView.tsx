import React, { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  Clock,
  Code2,
  Columns2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  Image as ImageIcon,
  Link2,
  PanelLeftOpen,
  Pencil,
  Trash2,
  Youtube
} from "lucide-react";
import { updatePack } from "../api";
import type { DocSection, PackDetail, PackSummary } from "../types";
import { MarkdownRenderer } from "./MarkdownRenderer";
import { NotionEditor } from "./NotionEditor";

type ViewMode = "read" | "edit" | "split";

interface Props {
  pack: PackDetail;
  allItems: PackSummary[];
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  onNavigateNote: (videoId: string) => void;
  onCreateLinkedNote: (title: string) => void;
  onPackMutated: () => void;
  onDelete: (id: string) => void;
}

const SECTION_TABS: { key: DocSection; label: string; icon: React.ReactNode }[] = [
  { key: "notes", label: "Notes", icon: <FileText size={14} /> },
  { key: "diagrams", label: "Visual Diagrams", icon: <ImageIcon size={14} /> },
  { key: "code", label: "Code", icon: <FileCode2 size={14} /> }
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

export const DocumentView: React.FC<Props> = ({
  pack,
  allItems,
  sidebarOpen,
  onOpenSidebar,
  onNavigateNote,
  onCreateLinkedNote,
  onPackMutated,
  onDelete
}) => {
  const [section, setSection] = useState<DocSection>("notes");
  const [mode, setMode] = useState<ViewMode>("read");
  const [drafts, setDrafts] = useState<Record<DocSection, string>>({
    notes: pack.notes_md,
    diagrams: pack.diagrams_md,
    code: pack.code_snippets_md
  });
  const [title, setTitle] = useState(pack.metadata.title);
  const [saveState, setSaveState] = useState<"idle" | "dirty" | "saving" | "saved">("idle");
  const [copiedMd, setCopiedMd] = useState(false);
  const saveTimer = useRef<number | null>(null);

  useEffect(() => {
    setSection("notes");
    setDrafts({
      notes: pack.notes_md,
      diagrams: pack.diagrams_md,
      code: pack.code_snippets_md
    });
    setTitle(pack.metadata.title);
    setSaveState("idle");
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
  }, [
    pack.metadata.video_id,
    pack.notes_md,
    pack.diagrams_md,
    pack.code_snippets_md,
    pack.metadata.title
  ]);

  const currentMd = drafts[section];

  const persistNow = async (nextContent: string, nextTitle: string, targetSection: DocSection) => {
    setSaveState("saving");
    try {
      await updatePack(pack.metadata.video_id, {
        section: targetSection,
        content: nextContent,
        title: nextTitle.trim() || undefined
      });
      setSaveState("saved");
      onPackMutated();
    } catch {
      setSaveState("dirty");
    }
  };

  const scheduleSave = (nextContent: string, nextTitle: string, targetSection: DocSection) => {
    setSaveState("dirty");
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      void persistNow(nextContent, nextTitle, targetSection);
    }, 900);
  };

  const handleMdChange = (next: string) => {
    setDrafts((prev) => ({ ...prev, [section]: next }));
    scheduleSave(next, title, section);
  };

  const handleTitleChange = (nextTitle: string) => {
    setTitle(nextTitle);
    let updatedMd = drafts.notes;
    if (pack.is_custom_note && /^#\s+.*$/m.test(updatedMd)) {
      updatedMd = updatedMd.replace(/^#\s+.*$/m, `# ${nextTitle}`);
      setDrafts((prev) => ({ ...prev, notes: updatedMd }));
    }
    scheduleSave(
      pack.is_custom_note ? updatedMd : drafts[section],
      nextTitle,
      pack.is_custom_note ? "notes" : section
    );
  };

  const handleToggleCheckbox = (occurrenceIndex: number, nextChecked: boolean) => {
    let seen = 0;
    const updated = currentMd.replace(/- \[([ xX])\]/g, (full) => {
      if (seen++ === occurrenceIndex) {
        return nextChecked ? "- [x]" : "- [ ]";
      }
      return full;
    });
    if (updated !== currentMd) {
      setDrafts((prev) => ({ ...prev, [section]: updated }));
      void persistNow(updated, title, section);
    }
  };

  const handleCopyMd = async () => {
    try {
      await navigator.clipboard.writeText(currentMd);
      setCopiedMd(true);
      window.setTimeout(() => setCopiedMd(false), 1600);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleDownloadMd = () => {
    const suffix = pack.is_custom_note ? "" : `-${section}`;
    const blob = new Blob([currentMd], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${pack.metadata.video_id}${suffix}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const activeSection: DocSection = pack.is_custom_note ? "notes" : section;

  return (
    <main className="workspace-main">
      <header className="doc-topbar">
        <div className="topbar-left">
          {!sidebarOpen && (
            <button
              type="button"
              className="icon-btn"
              onClick={onOpenSidebar}
              title="Open sidebar"
            >
              <PanelLeftOpen size={17} />
            </button>
          )}
          <div className="breadcrumbs">
            <span className="breadcrumb-group">
              {pack.is_custom_note ? "Notes" : "Video Packs"}
            </span>
            <span className="breadcrumb-sep">/</span>
            <span className="breadcrumb-title">{title}</span>
          </div>
        </div>

        <div className="topbar-right">
          {saveState !== "idle" && (
            <span className={`save-indicator ${saveState}`}>
              {saveState === "saving" && "Saving..."}
              {saveState === "dirty" && "Unsaved"}
              {saveState === "saved" && (
                <>
                  <Check size={12} /> Saved
                </>
              )}
            </span>
          )}

          <div className="segmented" role="tablist" aria-label="Editor mode">
            <button
              type="button"
              className={`seg-btn ${mode === "read" ? "active" : ""}`}
              onClick={() => setMode("read")}
            >
              <Eye size={13} /> Read
            </button>
            <button
              type="button"
              className={`seg-btn ${mode === "edit" ? "active" : ""}`}
              onClick={() => setMode("edit")}
            >
              <Pencil size={13} /> Edit
            </button>
            <button
              type="button"
              className={`seg-btn ${mode === "split" ? "active" : ""}`}
              onClick={() => setMode("split")}
            >
              <Columns2 size={13} /> Split
            </button>
          </div>

          <button type="button" className="icon-btn" onClick={handleCopyMd} title="Copy Markdown">
            {copiedMd ? <Check size={15} /> : <Copy size={15} />}
          </button>

          <button type="button" className="icon-btn" onClick={handleDownloadMd} title="Download .md">
            <Download size={15} />
          </button>

          <button
            type="button"
            className="icon-btn danger"
            onClick={() => onDelete(pack.metadata.video_id)}
            title={pack.is_custom_note ? "Delete note" : "Delete study pack"}
          >
            <Trash2 size={15} />
          </button>
        </div>
      </header>

      <div className="doc-scroll">
        <div className={`doc-container ${mode === "split" ? "split-mode" : ""}`}>
          {pack.is_custom_note ? (
            <input
              className="doc-title-input"
              value={title}
              onChange={(e) => handleTitleChange(e.target.value)}
              placeholder="Untitled Note"
              aria-label="Note title"
            />
          ) : (
            <h1 className="doc-title-static">{title}</h1>
          )}

          <div className="doc-meta-row">
            {pack.is_custom_note ? (
              <>
                <span className="meta-pill">
                  <BookOpen size={12} /> Markdown Note
                </span>
                {pack.file_path && <span className="doc-path-hint">{pack.file_path}</span>}
              </>
            ) : (
              <>
                {pack.metadata.channel && <span className="meta-pill">{pack.metadata.channel}</span>}
                <span className="meta-pill">
                  <Clock size={12} /> {formatDuration(pack.metadata.duration_secs)}
                </span>
                <span className="meta-pill">
                  <Code2 size={12} /> {pack.frames.length} frames
                </span>
                {pack.metadata.transcript_language && (
                  <span className="meta-pill">{pack.metadata.transcript_language}</span>
                )}
                {pack.metadata.source_url && (
                  <a
                    className="meta-pill"
                    href={pack.metadata.source_url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    YouTube <ExternalLink size={11} />
                  </a>
                )}
              </>
            )}
          </div>

          {!pack.is_custom_note && (
            <nav className="notion-tabs" aria-label="Document sections">
              {SECTION_TABS.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  className={`notion-tab ${activeSection === t.key ? "active" : ""}`}
                  onClick={() => setSection(t.key)}
                >
                  {t.icon}
                  {t.label}
                </button>
              ))}
            </nav>
          )}

          {mode === "read" && (
            <MarkdownRenderer
              markdown={drafts[activeSection]}
              videoId={pack.metadata.video_id}
              isCustomNote={pack.is_custom_note}
              allItems={allItems}
              onNavigateNote={onNavigateNote}
              onCreateLinkedNote={onCreateLinkedNote}
              onToggleCheckbox={handleToggleCheckbox}
            />
          )}

          {mode === "edit" && (
            <NotionEditor
              value={drafts[activeSection]}
              onChange={handleMdChange}
              allItems={allItems}
              onSaveShortcut={() => void persistNow(drafts[activeSection], title, activeSection)}
            />
          )}

          {mode === "split" && (
            <div className="split-grid">
              <NotionEditor
                value={drafts[activeSection]}
                onChange={handleMdChange}
                allItems={allItems}
                onSaveShortcut={() => void persistNow(drafts[activeSection], title, activeSection)}
              />
              <div className="split-preview-pane">
                <MarkdownRenderer
                  markdown={drafts[activeSection]}
                  videoId={pack.metadata.video_id}
                  isCustomNote={pack.is_custom_note}
                  allItems={allItems}
                  onNavigateNote={onNavigateNote}
                  onCreateLinkedNote={onCreateLinkedNote}
                  onToggleCheckbox={handleToggleCheckbox}
                />
              </div>
            </div>
          )}

          {pack.backlinks && pack.backlinks.length > 0 && (
            <section className="backlinks-panel">
              <div className="backlinks-label">
                <Link2 size={13} /> Linked from {pack.backlinks.length} note
                {pack.backlinks.length === 1 ? "" : "s"}
              </div>
              <div className="backlinks-grid">
                {pack.backlinks.map((bl) => (
                  <button
                    key={bl.video_id}
                    type="button"
                    className="backlink-chip"
                    onClick={() => onNavigateNote(bl.video_id)}
                  >
                    {bl.is_custom_note ? <FileText size={13} /> : <Youtube size={13} />}
                    <span>{bl.title}</span>
                    <ArrowUpRight size={12} style={{ opacity: 0.55 }} />
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </main>
  );
};
