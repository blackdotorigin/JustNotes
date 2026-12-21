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
  Loader2,
  PanelLeftOpen,
  Pencil,
  Sparkles,
  Trash2,
  Youtube
} from "lucide-react";
import { cleanPackOcr, updatePack } from "../api";
import { savePackLocal } from "../lib/localStore";
import {
  canRunLocalInferenceForTier,
  cleanPackWithLocalAi
} from "../lib/localNotesPipeline";
import {
  readPreferLocalAi,
  readSavedModelTier
} from "../lib/modelTiers";
import type { CleanOcrStats, DocSection, PackDetail, PackSummary } from "../types";
import { MarkdownRenderer } from "./MarkdownRenderer";
import { NotionEditor } from "./NotionEditor";
import { OcrCompareView } from "./OcrCompareView";

type ViewMode = "read" | "edit" | "split";
type ActiveTab = DocSection | "compare";

interface Props {
  pack: PackDetail;
  allItems: PackSummary[];
  aiConfigured: boolean;
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  onOpenAiSettings: () => void;
  onPackUpdated: (updated: PackDetail) => void;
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

function removeDuplicateTitleHeading(markdown: string, title: string): string {
  const lines = markdown.split("\n");
  const firstContentLine = lines.findIndex((line) => line.trim().length > 0);
  if (firstContentLine < 0) return markdown;

  const heading = lines[firstContentLine].match(/^ {0,3}#\s+(.+?)\s*#*\s*$/);
  if (!heading || heading[1].trim().toLowerCase() !== title.trim().toLowerCase()) {
    return markdown;
  }

  lines.splice(firstContentLine, 1);
  while (lines[0]?.trim() === "") lines.shift();
  return lines.join("\n");
}

export const DocumentView: React.FC<Props> = ({
  pack,
  allItems,
  aiConfigured,
  sidebarOpen,
  onOpenSidebar,
  onOpenAiSettings,
  onPackUpdated,
  onNavigateNote,
  onCreateLinkedNote,
  onPackMutated,
  onDelete
}) => {
  const [section, setSection] = useState<ActiveTab>("notes");
  const [mode, setMode] = useState<ViewMode>("read");
  const [cleaning, setCleaning] = useState(false);
  const [cleanNotice, setCleanNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [drafts, setDrafts] = useState<Record<DocSection, string>>({
    notes: pack.notes_md,
    diagrams: pack.diagrams_md,
    code: pack.code_snippets_md
  });
  const [title, setTitle] = useState(pack.metadata.title);
  const [saveState, setSaveState] = useState<"idle" | "dirty" | "saving" | "saved">("idle");
  const [copiedMd, setCopiedMd] = useState(false);
  const [localAiReady, setLocalAiReady] = useState(false);
  const saveTimer = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    const preferLocal = readPreferLocalAi();
    const chosenTier = readSavedModelTier() ?? "medium";
    if (!preferLocal) {
      setLocalAiReady(false);
      return;
    }
    void canRunLocalInferenceForTier(chosenTier)
      .then((ok) => {
        if (active) setLocalAiReady(ok);
      })
      .catch(() => {
        if (active) setLocalAiReady(false);
      });
    return () => {
      active = false;
    };
  }, [pack.metadata.video_id, aiConfigured]);

  useEffect(() => {
    setSection("notes");
    setDrafts({
      notes: pack.notes_md,
      diagrams: pack.diagrams_md,
      code: pack.code_snippets_md
    });
    setTitle(pack.metadata.title);
    setSaveState("idle");
    setCleanNotice(null);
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

  const docSection: DocSection = section === "compare" ? "notes" : section;
  const currentMd = drafts[docSection];

  const handleCleanWithAi = async () => {
    const preferLocal = readPreferLocalAi();
    const chosenTier = readSavedModelTier() ?? "medium";
    const localReady = preferLocal
      ? await canRunLocalInferenceForTier(chosenTier)
      : false;

    if (!localReady && !aiConfigured) {
      onOpenAiSettings();
      return;
    }

    setCleaning(true);
    setCleanNotice(null);
    try {
      let stats: CleanOcrStats;
      let updated: PackDetail;

      if (localReady) {
        const localRes = await cleanPackWithLocalAi(pack, chosenTier);
        stats = localRes.stats;
        updated = localRes.pack;
        await savePackLocal(updated);
        // Best-effort sync of cleaned markdown sections back to the server
        await Promise.allSettled([
          updatePack(updated.metadata.video_id, {
            section: "notes",
            content: updated.notes_md,
            title: updated.metadata.title
          }),
          updatePack(updated.metadata.video_id, {
            section: "code",
            content: updated.code_snippets_md
          }),
          updatePack(updated.metadata.video_id, {
            section: "diagrams",
            content: updated.diagrams_md
          })
        ]);
      } else {
        const cloudRes: { stats: CleanOcrStats; pack: PackDetail } =
          await cleanPackOcr(pack.metadata.video_id);
        stats = cloudRes.stats;
        updated = cloudRes.pack;
      }

      onPackUpdated(updated);
      if (stats.notes_enhanced) {
        const modelLabel = stats.model_used ? ` with ${stats.model_used}` : "";
        const skippedInfo = stats.frames_skipped_unchanged
          ? ` · ${stats.frames_skipped_unchanged} duplicate frame(s) skipped`
          : "";
        setCleanNotice({
          kind: "ok",
          text: `Generated clean notes, code & diagrams${modelLabel} in 1 request (${stats.frames_processed} frames${skippedInfo}, ${stats.chars_before} → ${stats.chars_after} chars)`
        });
        setSection("notes");
      } else {
        const batchInfo = stats.batches_sent ? ` in ${stats.batches_sent} batch${stats.batches_sent === 1 ? "" : "es"}` : "";
        const skippedInfo = stats.frames_skipped_unchanged
          ? ` · ${stats.frames_skipped_unchanged} duplicate skipped`
          : "";
        const baseSummary = `Cleaned ${stats.frames_cleaned}/${stats.frames_processed} frames${batchInfo}${skippedInfo} (${stats.chars_before} → ${stats.chars_after} chars)`;
        if (stats.frames_cleaned === 0 && stats.frames_processed > 0) {
          const errSuffix = stats.last_error ? ` — ${stats.last_error}` : " — Check your AI settings.";
          setCleanNotice({ kind: "err", text: `${baseSummary}${errSuffix}` });
        } else {
          setCleanNotice({ kind: "ok", text: baseSummary });
          setSection("compare");
        }
      }
    } catch (err) {
      setCleanNotice({ kind: "err", text: err instanceof Error ? err.message : "AI cleanup failed" });
    } finally {
      setCleaning(false);
    }
  };

  const persistNow = async (nextContent: string, nextTitle: string, targetSection: DocSection) => {
    setSaveState("saving");
    try {
      const updatedLocal: PackDetail = {
        ...pack,
        metadata: { ...pack.metadata, title: nextTitle.trim() || pack.metadata.title },
        notes_md: targetSection === "notes" ? nextContent : drafts.notes,
        diagrams_md: targetSection === "diagrams" ? nextContent : drafts.diagrams,
        code_snippets_md: targetSection === "code" ? nextContent : drafts.code
      };
      void savePackLocal(updatedLocal);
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
    setDrafts((prev) => ({ ...prev, [docSection]: next }));
    scheduleSave(next, title, docSection);
  };

  const handleTitleChange = (nextTitle: string) => {
    setTitle(nextTitle);
    let updatedMd = drafts.notes;
    if (pack.is_custom_note && /^#\s+.*$/m.test(updatedMd)) {
      updatedMd = updatedMd.replace(/^#\s+.*$/m, `# ${nextTitle}`);
      setDrafts((prev) => ({ ...prev, notes: updatedMd }));
    }
    scheduleSave(
      pack.is_custom_note ? updatedMd : drafts[docSection],
      nextTitle,
      pack.is_custom_note ? "notes" : docSection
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
      setDrafts((prev) => ({ ...prev, [docSection]: updated }));
      void persistNow(updated, title, docSection);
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

  const activeSection: DocSection = pack.is_custom_note ? "notes" : docSection;
  const renderedMarkdown = removeDuplicateTitleHeading(
    drafts[activeSection],
    title,
  );
  const cleanedCount = pack.frames.filter((f) => f.ai_cleaned && f.raw_ocr_text).length;
  const isAiEnhanced = pack.metadata.status === "ai_enhanced";

  return (
    <main className="workspace-main document-main">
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
              Notes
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

          <div className="doc-toolbar-group">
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

            <div className="doc-toolbar-actions" aria-label="Note actions">
              <button
                type="button"
                className="icon-btn"
                onClick={handleCopyMd}
                title="Copy Markdown"
                aria-label="Copy Markdown"
              >
                {copiedMd ? <Check size={15} /> : <Copy size={15} />}
              </button>

              <button
                type="button"
                className="icon-btn"
                onClick={handleDownloadMd}
                title="Download Markdown"
                aria-label="Download Markdown"
              >
                <Download size={15} />
              </button>

              <button
                type="button"
                className="icon-btn danger"
                onClick={() => onDelete(pack.metadata.video_id)}
                title={pack.is_custom_note ? "Delete note" : "Delete study pack"}
                aria-label={pack.is_custom_note ? "Delete note" : "Delete study pack"}
              >
                <Trash2 size={15} />
              </button>
            </div>
          </div>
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

          {cleanNotice && (
            <div
              className="notion-callout note"
              style={{
                marginBottom: 16,
                background: cleanNotice.kind === "err" ? "var(--err-soft)" : undefined,
                color: cleanNotice.kind === "err" ? "var(--err)" : undefined,
                borderColor: cleanNotice.kind === "err" ? "var(--err)" : undefined
              }}
            >
              <Sparkles size={15} className="callout-icon" />
              <div className="notion-callout-body">{cleanNotice.text}</div>
            </div>
          )}

          {!pack.is_custom_note && (
            <div className="ai-action-banner">
              <div className="ai-banner-text">
                <Sparkles size={16} className="ai-banner-icon" />
                <div>
                  <strong>
                    {isAiEnhanced
                      ? "Clean AI Notes Ready"
                      : aiConfigured
                      ? "Generate Clean Notes with AI"
                      : "Connect AI to Generate Clean Notes"}
                  </strong>
                  <span>
                    {isAiEnhanced
                      ? "Notes, code snippets, and visual diagrams were synthesized in one single AI request."
                      : aiConfigured
                      ? "Turns raw OCR + transcript into clean textbook notes, working code, and diagrams in one single request."
                      : "Paste your API key once (model auto-detected) to automatically turn every video into clean textbook notes."}
                  </span>
                </div>
              </div>
              <div className="ai-banner-actions">
                {cleanedCount > 0 && section !== "compare" && (
                  <button
                    type="button"
                    className="subtle-btn"
                    onClick={() => setSection("compare")}
                  >
                    Compare Raw vs AI
                  </button>
                )}
                <button
                  type="button"
                  className="accent-btn"
                  onClick={() => void handleCleanWithAi()}
                  disabled={cleaning}
                >
                  {cleaning ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
                  {cleaning
                    ? "Generating..."
                    : !localAiReady && !aiConfigured
                    ? "Connect AI"
                    : isAiEnhanced
                    ? localAiReady
                      ? "Regenerate Notes (Local)"
                      : "Regenerate Notes"
                    : localAiReady
                    ? "Generate Clean Notes (Local)"
                    : "Generate Clean Notes"}
                </button>
              </div>
            </div>
          )}

          {!pack.is_custom_note && (
            <nav className="notion-tabs" aria-label="Document sections">
              {SECTION_TABS.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  className={`notion-tab ${section === t.key ? "active" : ""}`}
                  onClick={() => setSection(t.key)}
                >
                  {t.icon}
                  {t.label}
                </button>
              ))}
              {cleanedCount > 0 && (
                <button
                  type="button"
                  className={`notion-tab ${section === "compare" ? "active" : ""}`}
                  onClick={() => setSection("compare")}
                >
                  <Sparkles size={14} />
                  Compare ({cleanedCount})
                </button>
              )}
            </nav>
          )}

          {section === "compare" && !pack.is_custom_note ? (
            <OcrCompareView videoId={pack.metadata.video_id} frames={pack.frames} />
          ) : (
            <>
              {mode === "read" && (
                <MarkdownRenderer
                  markdown={renderedMarkdown}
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
                      markdown={renderedMarkdown}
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
            </>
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
