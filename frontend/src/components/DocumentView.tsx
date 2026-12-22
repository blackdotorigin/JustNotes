import React, { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  Clock,
  Code2,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  Highlighter,
  Image as ImageIcon,
  Link2,
  Loader2,
  PanelLeftOpen,
  Sparkles,
  Trash2,
  Youtube
} from "lucide-react";
import { cleanPackOcr, updatePack } from "../api";
import { savePackLocal } from "../lib/localStore";
import {
  applyLocalGeneratedTextToPack,
  canRunLocalInferenceForTier,
  cleanPackWithLocalAi
} from "../lib/localNotesPipeline";
import {
  cancelLocalGeneration,
  clearActiveLocalGenMarker,
  clearLocalGenerationState,
  getLocalGenerationState,
  readActiveLocalGenMarker,
  subscribeGenerationEvents,
  type LocalGenerationState
} from "../lib/localAi";
import {
  readPreferLocalAi,
  readSavedModelTier
} from "../lib/modelTiers";
import type { CleanOcrStats, DocSection, PackDetail, PackSummary } from "../types";
import { BlockCanvasEditor } from "./BlockCanvasEditor";
import { MarkdownRenderer } from "./MarkdownRenderer";
import { NotionEditor } from "./NotionEditor";
import { OcrCompareView } from "./OcrCompareView";
import { ProjectorOverlay } from "./ProjectorOverlay";

type ActiveTab = DocSection | "compare";

interface Props {
  pack: PackDetail;
  allItems: PackSummary[];
  aiConfigured: boolean;
  localModelTier?: string;
  aiModalOpen?: boolean;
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
  localModelTier,
  aiModalOpen,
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
  const [sourceMode, setSourceMode] = useState(false);
  const [projectorMode, setProjectorMode] = useState(false);
  const [localAiReady, setLocalAiReady] = useState(false);
  const [localGenProgress, setLocalGenProgress] = useState<LocalGenerationState | null>(null);
  const saveTimer = useRef<number | null>(null);
  const packRef = useRef<PackDetail>(pack);
  packRef.current = pack;
  const onPackUpdatedRef = useRef(onPackUpdated);
  onPackUpdatedRef.current = onPackUpdated;
  const localRunInFlightRef = useRef(false);

  const persistAndApplyPack = async (updated: PackDetail) => {
    await savePackLocal(updated);
    await Promise.allSettled([
      updatePack(updated.metadata.video_id, {
        section: "notes",
        content: updated.notes_md,
        title: updated.metadata.title,
        status: "ai_enhanced"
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
    onPackUpdatedRef.current(updated);
  };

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
  }, [pack.metadata.video_id, aiConfigured, localModelTier, aiModalOpen]);

  // Recover active, completed, or interrupted native local AI generation across reloads/switches.
  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | null = null;
    const packId = pack.metadata.video_id;

    const handleCompletedState = async (state: LocalGenerationState) => {
      if (!active || state.packId !== packId || !state.resultText) return;
      try {
        const marker = readActiveLocalGenMarker();
        const { pack: updated, stats } = applyLocalGeneratedTextToPack(
          packRef.current,
          state.resultText,
          state.modelName || "Local AI",
          marker && marker.packId === packId
            ? {
                charsBefore: marker.charsBefore,
                framesUsed: marker.framesUsed,
                framesSkipped: marker.framesSkipped
              }
            : undefined
        );
        await persistAndApplyPack(updated);
        if (!active) return;
        const modelLabel = stats.model_used ? ` with ${stats.model_used}` : "";
        setCleanNotice({
          kind: "ok",
          text: `Generated clean notes, code & diagrams${modelLabel} (${stats.frames_processed} frames, ${stats.chars_before} → ${stats.chars_after} chars)`
        });
        setSection("notes");
      } catch (err) {
        if (!active) return;
        setCleanNotice({
          kind: "err",
          text: err instanceof Error ? err.message : "Could not apply generated local notes."
        });
      } finally {
        clearActiveLocalGenMarker();
        void clearLocalGenerationState();
        if (active) {
          setCleaning(false);
          setLocalGenProgress(null);
        }
      }
    };

    void getLocalGenerationState().then((nativeState) => {
      if (!active) return;
      const marker = readActiveLocalGenMarker();

      if (nativeState && nativeState.generating && nativeState.packId === packId) {
        setCleaning(true);
        setLocalGenProgress(nativeState);
        return;
      }

      if (
        nativeState &&
        nativeState.status === "completed" &&
        nativeState.packId === packId &&
        nativeState.resultText
      ) {
        void handleCompletedState(nativeState);
        return;
      }

      if (
        nativeState &&
        (nativeState.status === "error" || nativeState.status === "cancelled") &&
        nativeState.packId === packId
      ) {
        setCleaning(false);
        setLocalGenProgress(null);
        setCleanNotice({
          kind: "err",
          text:
            nativeState.error ||
            "Previous local generation stopped before completing. Try the Small model tier or close background apps."
        });
        clearActiveLocalGenMarker();
        void clearLocalGenerationState();
        return;
      }

      // Fallback crash detection if the Android process died before native state updated
      if (marker && marker.packId === packId && (!nativeState || !nativeState.generating)) {
        setCleaning(false);
        setLocalGenProgress(null);
        setCleanNotice({
          kind: "err",
          text: `Previous local generation with ${marker.modelName || "local AI"} stopped unexpectedly (likely low RAM or Android closed the app). Close background apps or try the Small tier.`
        });
        clearActiveLocalGenMarker();
      }
    });

    void subscribeGenerationEvents({
      onProgress: (state) => {
        if (!active || state.packId !== packId) return;
        setCleaning(true);
        setLocalGenProgress(state);
      },
      onComplete: (state) => {
        if (!active || state.packId !== packId) return;
        if (!localRunInFlightRef.current) {
          void handleCompletedState(state);
        } else {
          setLocalGenProgress(null);
        }
      },
      onError: (state) => {
        if (!active || state.packId !== packId) return;
        if (!localRunInFlightRef.current) {
          setCleaning(false);
          setLocalGenProgress(null);
          if (state.error) {
            setCleanNotice({ kind: "err", text: state.error });
          }
          clearActiveLocalGenMarker();
          void clearLocalGenerationState();
        }
      }
    }).then((fn) => {
      if (active) unsubscribe = fn;
      else fn();
    });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [pack.metadata.video_id]);

  useEffect(() => {
    setCleanNotice(null);
    setProjectorMode(false);
  }, [pack.metadata.video_id]);

  useEffect(() => {
    setSection("notes");
    setDrafts({
      notes: pack.notes_md,
      diagrams: pack.diagrams_md,
      code: pack.code_snippets_md
    });
    setTitle(pack.metadata.title);
    setSaveState("idle");
    setSourceMode(false);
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
    setLocalGenProgress(null);
    try {
      let stats: CleanOcrStats;
      let updated: PackDetail;

      if (localReady) {
        localRunInFlightRef.current = true;
        const localRes = await cleanPackWithLocalAi(pack, chosenTier);
        stats = localRes.stats;
        updated = localRes.pack;
        await savePackLocal(updated);
        void clearLocalGenerationState();
        // Best-effort sync of cleaned markdown sections back to the server
        await Promise.allSettled([
          updatePack(updated.metadata.video_id, {
            section: "notes",
            content: updated.notes_md,
            title: updated.metadata.title,
            status: "ai_enhanced"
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
      if (localRunInFlightRef.current) {
        void clearLocalGenerationState();
      }
      setCleanNotice({ kind: "err", text: err instanceof Error ? err.message : "AI cleanup failed" });
    } finally {
      localRunInFlightRef.current = false;
      setCleaning(false);
      setLocalGenProgress(null);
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
            <div className="doc-toolbar-actions" aria-label="Note actions">
              <button
                type="button"
                className={`source-toggle-btn ${projectorMode ? "active" : ""}`}
                onClick={() => setProjectorMode((prev) => !prev)}
                title={projectorMode ? "Exit projector highlighter (Esc)" : "Projector — draw temporary fading highlights"}
                aria-pressed={projectorMode}
              >
                <Highlighter size={14} />
                <span>{projectorMode ? "Projecting" : "Projector"}</span>
              </button>

              <button
                type="button"
                className={`source-toggle-btn ${sourceMode ? "active" : ""}`}
                onClick={() => setSourceMode((prev) => !prev)}
                title={sourceMode ? "Back to block canvas" : "Edit raw Markdown source"}
                aria-pressed={sourceMode}
              >
                <Code2 size={14} />
                <span>{sourceMode ? "Blocks" : "Source"}</span>
              </button>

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
        <div className={`doc-container ${sourceMode ? "wide" : "fluid"}`}>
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
                      : localAiReady
                      ? "Generate Clean Notes Offline"
                      : aiConfigured
                      ? "Generate Clean Notes with AI"
                      : "Connect AI to Generate Clean Notes"}
                  </strong>
                  <span>
                    {isAiEnhanced
                      ? "Notes, code snippets, and visual diagrams were generated for this study pack."
                      : localAiReady
                      ? "Uses your downloaded on-device model to turn OCR into clean notes, code, and diagrams offline."
                      : aiConfigured
                      ? "Turns raw OCR + transcript into clean textbook notes, working code, and diagrams in one single request."
                      : "Download an on-device model or paste your API key once to turn every video into clean textbook notes."}
                  </span>
                </div>
              </div>
              <div className="ai-banner-actions">
                {cleaning && localGenProgress && (
                  <button
                    type="button"
                    className="subtle-btn"
                    onClick={() => void cancelLocalGeneration()}
                  >
                    Cancel
                  </button>
                )}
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
                    ? localGenProgress?.phase === "loading"
                      ? "Loading model..."
                      : localGenProgress?.phase === "prefill"
                      ? "Reading notes..."
                      : localGenProgress && localGenProgress.tokensGenerated > 0
                      ? `Generating (${localGenProgress.tokensGenerated}/${localGenProgress.maxTokens})...`
                      : "Generating..."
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
          ) : sourceMode ? (
            <div className="split-grid" aria-label="Raw Markdown source and preview">
              <section className="editor-pane" aria-label="Note source editor">
                <div className="editor-pane-label">Source</div>
                <NotionEditor
                  noteId={pack.metadata.video_id}
                  value={drafts[activeSection]}
                  onChange={handleMdChange}
                  allItems={allItems}
                  onSaveShortcut={() => void persistNow(drafts[activeSection], title, activeSection)}
                />
              </section>
              <section className="split-preview-pane" aria-label="Live preview">
                <div className="editor-pane-label">Preview</div>
                {renderedMarkdown.trim() ? (
                  <MarkdownRenderer
                    markdown={renderedMarkdown}
                    videoId={pack.metadata.video_id}
                    isCustomNote={pack.is_custom_note}
                    allItems={allItems}
                    onNavigateNote={onNavigateNote}
                    onCreateLinkedNote={onCreateLinkedNote}
                    onToggleCheckbox={handleToggleCheckbox}
                  />
                ) : (
                  <p className="editor-preview-empty">
                    Start writing, or type <code>/</code> to add a block.
                  </p>
                )}
              </section>
            </div>
          ) : (
            <BlockCanvasEditor
              noteId={pack.metadata.video_id}
              value={drafts[activeSection]}
              noteTitle={title}
              hideDuplicateTitle={activeSection === "notes"}
              isCustomNote={pack.is_custom_note}
              allItems={allItems}
              onChange={handleMdChange}
              onNavigateNote={onNavigateNote}
              onCreateLinkedNote={onCreateLinkedNote}
              onSaveShortcut={() => void persistNow(drafts[activeSection], title, activeSection)}
            />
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

      {projectorMode && (
        <ProjectorOverlay onClose={() => setProjectorMode(false)} />
      )}
    </main>
  );
};
