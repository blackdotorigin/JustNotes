import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FileText,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
  Youtube
} from "lucide-react";
import {
  createJob,
  createNote,
  deletePack,
  fetchJobs,
  fetchPackDetail,
  fetchPacks,
  fetchTools
} from "./api";
import { DocumentView } from "./components/DocumentView";
import { ImportModal } from "./components/ImportModal";
import type {
  CreateJobPayload,
  JobRecord,
  PackDetail,
  PackSummary,
  ThemeId,
  ToolAvailability
} from "./types";

const THEME_OPTIONS: { id: ThemeId; label: string; color: string }[] = [
  { id: "light", label: "Light", color: "#ffffff" },
  { id: "paper", label: "Paper", color: "#fbf7ef" },
  { id: "nord", label: "Slate", color: "#eef2f7" },
  { id: "dark", label: "Dark", color: "#191919" }
];

function extractTitleFromMarkdown(content: string, filename: string): string {
  const m = content.match(/^#\s+(.+)$/m);
  if (m && m[1].trim()) return m[1].trim();
  return filename
    .replace(/\.(md|markdown)$/i, "")
    .replace(/[-_]+/g, " ")
    .trim() || "Imported Note";
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<ThemeId>(() => {
    const saved = window.localStorage.getItem("justnotes-theme") as ThemeId | null;
    return saved && ["light", "paper", "nord", "dark"].includes(saved) ? saved : "paper";
  });
  const [coloredHeadings, setColoredHeadings] = useState<boolean>(() => {
    const saved = window.localStorage.getItem("justnotes-colored-headings");
    return saved === null ? true : saved === "true";
  });
  const [themeOpen, setThemeOpen] = useState(false);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [search, setSearch] = useState("");
  const [tools, setTools] = useState<ToolAvailability | null>(null);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [packs, setPacks] = useState<PackSummary[]>([]);
  const [selectedPack, setSelectedPack] = useState<PackDetail | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const dragDepth = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    window.localStorage.setItem("justnotes-theme", theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute("data-colored-headings", String(coloredHeadings));
    window.localStorage.setItem("justnotes-colored-headings", String(coloredHeadings));
  }, [coloredHeadings]);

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
    void refreshLists();
  }, [refreshLists]);

  useEffect(() => {
    const hasRunning = jobs.some((j) => j.state === "running");
    if (!hasRunning) return;
    const timer = window.setInterval(() => void refreshLists(), 1500);
    return () => window.clearInterval(timer);
  }, [jobs, refreshLists]);

  const handleSelectPack = async (videoId: string) => {
    try {
      setError(null);
      const detail = await fetchPackDetail(videoId);
      setSelectedPack(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load note");
    }
  };

  const handleCreateNote = async (customTitle?: string) => {
    const noteTitle = customTitle?.trim() || "Untitled Note";
    try {
      setError(null);
      const created = await createNote({
        title: noteTitle,
        content:
          `# ${noteTitle}\n\nWrite Markdown directly, type \`/\` for tables & code blocks, or type \`[[\` to link another note.\n\n| Topic | Notes | Status |\n| :--- | :--- | :--- |\n| | | |\n`
      });
      await refreshLists();
      setSelectedPack(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create note");
    }
  };

  const importMarkdownFiles = async (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) =>
      /\.(md|markdown|txt)$/i.test(f.name) || f.type.includes("markdown") || f.type === "text/plain"
    );
    if (list.length === 0) {
      setError("Please drop a .md or .markdown file.");
      return;
    }

    setError(null);
    let lastCreated: PackDetail | null = null;
    try {
      for (const file of list) {
        const content = await file.text();
        const title = extractTitleFromMarkdown(content, file.name);
        lastCreated = await createNote({ title, content });
      }
      await refreshLists();
      if (lastCreated) {
        setSelectedPack(lastCreated);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to import Markdown file");
    }
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepth.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepth.current = 0;
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void importMarkdownFiles(e.dataTransfer.files);
    }
  };

  const handleCreateJob = async (payload: CreateJobPayload) => {
    setSubmitting(true);
    setError(null);
    try {
      await createJob(payload);
      await refreshLists();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start import");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      setError(null);
      await deletePack(id);
      if (selectedPack?.metadata.video_id === id) {
        setSelectedPack(null);
      }
      await refreshLists();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete item");
    }
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return packs;
    return packs.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.video_id.toLowerCase().includes(q) ||
        (p.channel ?? "").toLowerCase().includes(q)
    );
  }, [packs, search]);

  const customNotes = filtered.filter((p) => p.is_custom_note);
  const videoPacks = filtered.filter((p) => !p.is_custom_note);
  const allToolsReady = tools
    ? tools.yt_dlp && tools.ffmpeg && tools.ffprobe && tools.tesseract
    : false;
  const missingTools = tools
    ? (["yt_dlp", "ffmpeg", "ffprobe", "tesseract"] as const).filter((k) => !tools[k])
    : [];

  return (
    <div
      className="notion-shell"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onClick={() => themeOpen && setThemeOpen(false)}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".md,.markdown,text/markdown,text/plain"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files) {
            void importMarkdownFiles(e.target.files);
            e.target.value = "";
          }
        }}
      />

      <aside className={`sidebar ${sidebarOpen ? "" : "closed"}`}>
        <div className="sidebar-header">
          <div className="workspace-brand">
            <span className="brand-mark">J</span>
            <span>JustNotes</span>
          </div>
          <div className="sidebar-header-actions">
            <div className="theme-popover-wrap" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setThemeOpen((o) => !o)}
                title="Theme & heading colors"
              >
                <Palette size={15} />
              </button>
              {themeOpen && (
                <div className="theme-popover">
                  <div className="theme-popover-title">Background theme</div>
                  <div className="theme-swatches">
                    {THEME_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`theme-swatch-btn ${theme === opt.id ? "active" : ""}`}
                        onClick={() => setTheme(opt.id)}
                      >
                        <span className="swatch-dot" style={{ background: opt.color }} />
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <label className="theme-toggle-row">
                    <span>Colored headings</span>
                    <input
                      type="checkbox"
                      checked={coloredHeadings}
                      onChange={(e) => setColoredHeadings(e.target.checked)}
                    />
                  </label>
                </div>
              )}
            </div>

            <button
              type="button"
              className="icon-btn"
              onClick={() => setSidebarOpen(false)}
              title="Collapse sidebar"
            >
              <PanelLeftClose size={15} />
            </button>
          </div>
        </div>

        <div className="sidebar-search">
          <Search size={14} />
          <input
            type="text"
            placeholder="Search notes..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <div className="sidebar-actions">
          <button
            type="button"
            className="sidebar-action-btn primary"
            onClick={() => void handleCreateNote()}
          >
            <Plus size={15} />
            New note
          </button>
          <button
            type="button"
            className="sidebar-action-btn"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={15} />
            Import .md file
          </button>
          <button
            type="button"
            className="sidebar-action-btn"
            onClick={() => setImportOpen(true)}
          >
            <Youtube size={15} />
            Import YouTube
          </button>
        </div>

        <div className="sidebar-scroll">
          <div className="nav-section">
            <div className="nav-section-label">
              <span>Notes</span>
              <span>{customNotes.length}</span>
            </div>
            {customNotes.length === 0 ? (
              <div className="nav-empty">Drop a .md file or click New note</div>
            ) : (
              customNotes.map((note) => (
                <div
                  key={note.video_id}
                  className={`nav-item ${
                    selectedPack?.metadata.video_id === note.video_id ? "active" : ""
                  }`}
                >
                  <button
                    type="button"
                    className="nav-item-main"
                    onClick={() => void handleSelectPack(note.video_id)}
                  >
                    <FileText size={14} style={{ flexShrink: 0 }} />
                    <span className="nav-item-title">{note.title}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn danger nav-item-del"
                    onClick={() => void handleDelete(note.video_id)}
                    title="Delete note"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))
            )}
          </div>

          <div className="nav-section">
            <div className="nav-section-label">
              <span>Video Packs</span>
              <span>{videoPacks.length}</span>
            </div>
            {videoPacks.length === 0 ? (
              <div className="nav-empty">Import a YouTube lecture</div>
            ) : (
              videoPacks.map((pack) => (
                <div
                  key={pack.video_id}
                  className={`nav-item ${
                    selectedPack?.metadata.video_id === pack.video_id ? "active" : ""
                  }`}
                >
                  <button
                    type="button"
                    className="nav-item-main"
                    onClick={() => void handleSelectPack(pack.video_id)}
                  >
                    <Youtube size={14} style={{ flexShrink: 0 }} />
                    <span className="nav-item-title">{pack.title}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn danger nav-item-del"
                    onClick={() => void handleDelete(pack.video_id)}
                    title="Delete study pack"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        {jobs.length > 0 && (
          <div className="jobs-tray">
            {jobs.slice(0, 2).map((job) => (
              <div key={job.id} className="job-row">
                <div className="job-row-top">
                  <span className="job-title">{job.input}</span>
                  <span>{job.progress.percent}%</span>
                </div>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${job.progress.percent}%` }} />
                </div>
                <div className="job-msg">{job.error ? job.error : job.progress.message}</div>
                {job.video_id && job.state === "completed" && (
                  <button
                    type="button"
                    className="job-open-btn"
                    onClick={() => void handleSelectPack(job.video_id!)}
                  >
                    Open {job.video_id}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        <div
          className="sidebar-footer"
          title={
            allToolsReady
              ? "yt-dlp, ffmpeg, ffprobe, and tesseract are ready"
              : missingTools.length > 0
              ? `Missing: ${missingTools.join(", ")}`
              : "Checking tools..."
          }
        >
          <span className="tool-status-dot">
            <span className={`dot ${allToolsReady ? "" : "warn"}`} />
            {allToolsReady ? "Pipeline ready" : tools ? `${missingTools.length} missing` : "Connecting..."}
          </span>
          <span>Local .md</span>
        </div>
      </aside>

      {selectedPack ? (
        <DocumentView
          pack={selectedPack}
          allItems={packs}
          sidebarOpen={sidebarOpen}
          onOpenSidebar={() => setSidebarOpen(true)}
          onNavigateNote={(id) => void handleSelectPack(id)}
          onCreateLinkedNote={(title) => void handleCreateNote(title)}
          onPackMutated={() => void refreshLists()}
          onDelete={(id) => void handleDelete(id)}
        />
      ) : (
        <main className="workspace-main">
          <header className="doc-topbar">
            <div className="topbar-left">
              {!sidebarOpen && (
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setSidebarOpen(true)}
                  title="Open sidebar"
                >
                  <PanelLeftOpen size={17} />
                </button>
              )}
              <span className="breadcrumbs">
                <span className="breadcrumb-group">Workspace</span>
              </span>
            </div>
          </header>

          {error && (
            <div className="error-bar">
              <span>{error}</span>
              <button type="button" className="icon-btn" onClick={() => setError(null)}>
                <X size={14} />
              </button>
            </div>
          )}

          <div className="doc-scroll">
            <div className="empty-workspace">
              <div
                className="brand-mark"
                style={{ width: 42, height: 42, fontSize: "1.1rem", margin: "0 auto" }}
              >
                J
              </div>
              <h2>Your calm Markdown workspace</h2>
              <p>
                Drag &amp; drop any <code>.md</code> file onto this window, write notes with{" "}
                <code>[[wiki-links]]</code>, tables, and code blocks—or use the CLI without opening
                the UI.
              </p>
              <div className="empty-actions">
                <button type="button" className="accent-btn" onClick={() => void handleCreateNote()}>
                  <Plus size={15} /> Create a note
                </button>
                <button
                  type="button"
                  className="subtle-btn"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={15} /> Import .md file
                </button>
                <button type="button" className="subtle-btn" onClick={() => setImportOpen(true)}>
                  <Youtube size={15} /> Import YouTube
                </button>
              </div>
            </div>
          </div>
        </main>
      )}

      {isDragging && (
        <div className="drop-overlay">
          <Upload size={38} color="var(--accent)" />
          <h3>Drop your .md file to import</h3>
          <p>Added straight to YouTube-Learning/notes/ and opened in JustNotes</p>
        </div>
      )}

      {importOpen && (
        <ImportModal
          onSubmit={handleCreateJob}
          onClose={() => setImportOpen(false)}
          submitting={submitting}
        />
      )}
    </div>
  );
};
