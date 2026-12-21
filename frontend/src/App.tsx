import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CalendarDays,
  FileText,
  Loader2,
  LogOut,
  MessageSquare,
  Palette,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
  UploadCloud,
  X,
  Youtube
} from "lucide-react";
import {
  createJob,
  createNote,
  cancelJob,
  deletePack,
  fetchAiSettings,
  fetchCurrentUser,
  fetchJobs,
  fetchPackDetail,
  fetchPacks,
  logoutAccount,
  setUnauthorizedHandler
} from "./api";
import {
  clearLocalStore,
  deletePackLocal,
  getPackLocal,
  getSummariesLocal,
  savePackLocal,
  saveSummariesLocal
} from "./lib/localStore";
import { AdminModal } from "./components/AdminModal";
import { AiSettingsModal } from "./components/AiSettingsModal";
import { AuthPage } from "./components/AuthPage";
import { CalendarView } from "./components/CalendarView";
import { ChatWithAiModal } from "./components/ChatWithAiModal";
import { DocumentView } from "./components/DocumentView";
import { ImportModal } from "./components/ImportModal";
import { getModelTierById, readSavedModelTier, type ModelTierId } from "./lib/modelTiers";
import type {
  AiSettings,
  AuthUser,
  CreateJobPayload,
  JobRecord,
  PackDetail,
  PackSummary,
  ThemeId
} from "./types";

const THEME_OPTIONS: { id: ThemeId; label: string; color: string }[] = [
  { id: "light", label: "Sage", color: "#EEF3EE" },
  { id: "paper", label: "Blush", color: "#FBE6D7" },
  { id: "nord", label: "Mist", color: "#E6EEF1" },
  { id: "dark", label: "Night", color: "#151D21" }
];

function extractTitleFromMarkdown(content: string, filename: string): string {
  const m = content.match(/^#\s+(.+)$/m);
  if (m && m[1].trim()) return m[1].trim();
  return filename
    .replace(/\.(md|markdown)$/i, "")
    .replace(/[-_]+/g, " ")
    .trim() || "Imported Note";
}

const DISMISSED_JOBS_KEY_PREFIX = "justnotes-dismissed-jobs-v1:";

function readDismissedJobs(userId: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(`${DISMISSED_JOBS_KEY_PREFIX}${userId}`);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((item): item is string => typeof item === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

function writeDismissedJobs(userId: string, ids: Set<string>): void {
  try {
    const list = Array.from(ids).slice(-100);
    window.localStorage.setItem(`${DISMISSED_JOBS_KEY_PREFIX}${userId}`, JSON.stringify(list));
  } catch {
    // Ignore storage errors
  }
}

function formatJobTitle(input: string): string {
  const trimmed = input.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : trimmed;
}

function isServerPath(input: string): boolean {
  return !/^https?:\/\//i.test(input.trim()) && /[\\/]/.test(input);
}

export const App: React.FC = () => {
  const [theme, setTheme] = useState<ThemeId>(() => {
    const saved = window.localStorage.getItem("justnotes-theme") as ThemeId | null;
    return saved && ["light", "paper", "nord", "dark"].includes(saved) ? saved : "light";
  });
  const [coloredHeadings, setColoredHeadings] = useState<boolean>(() => {
    const saved = window.localStorage.getItem("justnotes-colored-headings");
    return saved === null ? true : saved === "true";
  });
  const [themeOpen, setThemeOpen] = useState(false);

  const [authChecking, setAuthChecking] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [adminOpen, setAdminOpen] = useState(false);

  const [sidebarOpen, setSidebarOpen] = useState(() =>
    window.matchMedia("(min-width: 701px)").matches
  );
  const [activeView, setActiveView] = useState<"workspace" | "calendar">("workspace");
  const [search, setSearch] = useState("");
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [dismissedJobIds, setDismissedJobIds] = useState<Set<string>>(() => new Set());
  const [cancellingJobs, setCancellingJobs] = useState<Set<string>>(() => new Set());
  const [jobActionError, setJobActionError] = useState<string | null>(null);
  const [packs, setPacks] = useState<PackSummary[]>([]);
  const [selectedPack, setSelectedPack] = useState<PackDetail | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importTab, setImportTab] = useState<"youtube" | "upload">("upload");
  const [aiOpen, setAiOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [aiSettings, setAiSettings] = useState<AiSettings | null>(null);
  const [modelTier, setModelTier] = useState<ModelTierId>(() => readSavedModelTier() ?? "medium");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const dragDepth = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const closeMobileSidebar = () => {
    if (window.matchMedia("(max-width: 700px)").matches) {
      setSidebarOpen(false);
    }
  };

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    window.localStorage.setItem("justnotes-theme", theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute("data-colored-headings", String(coloredHeadings));
    window.localStorage.setItem("justnotes-colored-headings", String(coloredHeadings));
  }, [coloredHeadings]);

  const clearWorkspaceState = useCallback(() => {
    setJobs([]);
    setDismissedJobIds(new Set());
    setCancellingJobs(new Set());
    setJobActionError(null);
    setPacks([]);
    setSelectedPack(null);
    setActiveView("workspace");
    setAiSettings(null);
    setImportOpen(false);
    setAiOpen(false);
    setChatOpen(false);
    setAdminOpen(false);
    setSearch("");
    setError(null);
    void clearLocalStore();
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
      clearWorkspaceState();
    });
    return () => setUnauthorizedHandler(null);
  }, [clearWorkspaceState]);

  useEffect(() => {
    let active = true;
    fetchCurrentUser()
      .then((res) => {
        if (active) setUser(res.user);
      })
      .catch(() => {
        if (active) setUser(null);
      })
      .finally(() => {
        if (active) setAuthChecking(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const refreshLists = useCallback(async () => {
    if (!user) return;
    try {
      const [j, p] = await Promise.all([fetchJobs(), fetchPacks()]);
      setJobs(j);
      setPacks(p);
      void saveSummariesLocal(p);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reach backend API");
    }
  }, [user]);

  useEffect(() => {
    if (!user) return;
    setDismissedJobIds(readDismissedJobs(user.id));
    // Instant client-side hydration from IndexedDB before background server sync.
    void getSummariesLocal().then((cached) => {
      if (cached && cached.length > 0) {
        setPacks((prev) => (prev.length === 0 ? cached : prev));
      }
    });
    fetchAiSettings().then(setAiSettings).catch(() => null);
    void refreshLists();
  }, [user, refreshLists]);

  useEffect(() => {
    if (!user) return;
    const hasRunning = jobs.some((j) => j.state === "running");
    if (!hasRunning) return;
    const timer = window.setInterval(() => void refreshLists(), 1500);
    return () => window.clearInterval(timer);
  }, [user, jobs, refreshLists]);

  const handleLogout = async () => {
    await logoutAccount();
    setUser(null);
    clearWorkspaceState();
  };

  const handleSelectPack = async (videoId: string) => {
    setActiveView("workspace");
    closeMobileSidebar();
    setError(null);
    // Render immediately from client-side IndexedDB cache, then sync fresh copy in background.
    const cached = await getPackLocal(videoId);
    if (cached) {
      setSelectedPack(cached);
    }
    try {
      const detail = await fetchPackDetail(videoId);
      setSelectedPack(detail);
      void savePackLocal(detail);
    } catch (err) {
      if (!cached) {
        setError(err instanceof Error ? err.message : "Failed to load note");
      }
    }
  };

  const handleCreateNote = async (customTitle?: string) => {
    setActiveView("workspace");
    closeMobileSidebar();
    const noteTitle = customTitle?.trim() || "Untitled Note";
    try {
      setError(null);
      const created = await createNote({
        title: noteTitle,
        content:
          `# ${noteTitle}\n\nWrite Markdown directly, type \`/\` for tables & code blocks, or type \`[[\` to link another note.\n\n| Topic | Notes | Status |\n| :--- | :--- | :--- |\n| | | |\n`
      });
      void savePackLocal(created);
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
        void savePackLocal(lastCreated);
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

  const handleDismissJob = (jobId: string) => {
    setDismissedJobIds((current) => {
      const next = new Set(current);
      next.add(jobId);
      if (user) writeDismissedJobs(user.id, next);
      return next;
    });
  };

  const handleCancelJob = async (jobId: string) => {
    setJobActionError(null);
    setCancellingJobs((current) => new Set(current).add(jobId));
    try {
      await cancelJob(jobId);
      await refreshLists();
    } catch (err) {
      setJobActionError(err instanceof Error ? err.message : "Failed to stop processing");
      await refreshLists();
    } finally {
      setCancellingJobs((current) => {
        const next = new Set(current);
        next.delete(jobId);
        return next;
      });
    }
  };

  const handleDelete = async (id: string) => {
    try {
      setError(null);
      await deletePack(id);
      void deletePackLocal(id);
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

  const workspaceItems = [
    ...filtered.filter((item) => item.is_custom_note),
    ...filtered.filter((item) => !item.is_custom_note),
  ];
  const runningJobs = jobs.filter((job) => job.state === "running");
  const recentJobAlerts = jobs
    .filter(
      (job) =>
        (job.state === "failed" || job.state === "cancelled") &&
        !dismissedJobIds.has(job.id)
    )
    .slice(0, 3);
  const hasFailedAlert = recentJobAlerts.some((job) => job.state === "failed");

  const userInitials = user
    ? user.display_name
        .split(/\s+/)
        .map((p) => p[0]?.toUpperCase() || "")
        .join("")
        .slice(0, 2) || "U"
    : "U";

  if (authChecking) {
    return (
      <div className="auth-loading">
        <div className="auth-brand-mark">J</div>
        <span>Loading JustNotes...</span>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthPage
        theme={theme}
        onThemeChange={setTheme}
        onAuthenticated={(u) => {
          clearWorkspaceState();
          setUser(u);
        }}
      />
    );
  }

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
            className={`sidebar-action-btn ${activeView === "calendar" ? "active" : ""}`}
            onClick={() => {
              setActiveView("calendar");
              closeMobileSidebar();
            }}
          >
            <CalendarDays size={15} />
            Calendar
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
            onClick={() => {
              setImportTab("youtube");
              setImportOpen(true);
            }}
          >
            <Youtube size={15} />
            Import YouTube
          </button>
          <button
            type="button"
            className="sidebar-action-btn"
            onClick={() => {
              setImportTab("upload");
              setImportOpen(true);
            }}
          >
            <UploadCloud size={15} />
            Upload video
          </button>
          <button
            type="button"
            className="sidebar-action-btn"
            onClick={() => setAiOpen(true)}
          >
            <Sparkles size={15} />
            <span className="sidebar-action-label">
              {aiSettings && (aiSettings.has_api_key || aiSettings.is_local)
                ? `AI: ${aiSettings.provider}`
                : aiSettings?.using_internal_ai
                ? "AI: Pro"
                : "AI & Model"}
            </span>
            <span
              className="sidebar-tier-chip"
              title={`On-device model: ${getModelTierById(modelTier).modelName}`}
            >
              {getModelTierById(modelTier).label}
            </span>
          </button>
          <button
            type="button"
            className="sidebar-action-btn"
            onClick={() => {
              setChatOpen(true);
              closeMobileSidebar();
            }}
          >
            <MessageSquare size={15} />
            <span className="sidebar-action-label">Chat with AI</span>
          </button>
        </div>

        <div className="sidebar-scroll">
          <div className="nav-section">
            <div className="nav-section-label">
              <span>Notes</span>
              <span>{workspaceItems.length}</span>
            </div>
            {workspaceItems.length === 0 ? (
              <div className="nav-empty">
                {runningJobs.length > 0
                  ? "Your finished videos will appear here after processing."
                  : "Drop a .md file, create a note, or import a video."}
              </div>
            ) : (
              workspaceItems.map((item) => (
                <div
                  key={item.video_id}
                  className={`nav-item ${
                    selectedPack?.metadata.video_id === item.video_id ? "active" : ""
                  }`}
                >
                  <button
                    type="button"
                    className="nav-item-main"
                    onClick={() => void handleSelectPack(item.video_id)}
                  >
                    {item.is_custom_note
                      ? <FileText size={14} style={{ flexShrink: 0 }} />
                      : <Youtube size={14} style={{ flexShrink: 0 }} />}
                    <span className="nav-item-title">{item.title}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn danger nav-item-del"
                    onClick={() => void handleDelete(item.video_id)}
                    title={item.is_custom_note ? "Delete note" : "Delete video pack"}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))
            )}
          </div>

          {(runningJobs.length > 0 || jobActionError) && (
            <div className="jobs-tray" role="region" aria-label="Active video processing">
              <div className="jobs-tray-heading">
                <span>
                  {runningJobs.length > 0
                    ? <><Loader2 size={13} className="spin" /> Processing</>
                    : <><AlertCircle size={13} /> Processing issue</>}
                </span>
                {runningJobs.length > 0 && <span className="jobs-count">{runningJobs.length}</span>}
              </div>
              {jobActionError && <div className="job-action-error" role="alert">{jobActionError}</div>}
              {runningJobs.map((job) => {
                const jobTitle = formatJobTitle(job.input);
                const jobTooltip = isServerPath(job.input) ? jobTitle : job.input;
                const percent = Number.isFinite(job.progress.percent)
                  ? Math.min(100, Math.max(0, Math.round(job.progress.percent)))
                  : 0;
                return (
                  <div key={job.id} className="job-row">
                    <div className="job-row-top">
                      <span className="job-title" title={jobTooltip}>{jobTitle}</span>
                      <div className="job-row-actions">
                        <span className="job-percent">{percent}%</span>
                        <button
                          type="button"
                          className="job-stop-btn"
                          onClick={() => void handleCancelJob(job.id)}
                          disabled={cancellingJobs.has(job.id)}
                          title="Stop processing"
                          aria-label={`Stop processing ${jobTitle}`}
                        >
                          <Square size={12} />
                          {cancellingJobs.has(job.id) ? "Stopping" : "Stop"}
                        </button>
                      </div>
                    </div>
                    <div
                      className="progress-track"
                      role="progressbar"
                      aria-label={`Processing ${jobTitle}`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={percent}
                    >
                      <div className="progress-fill" style={{ width: `${percent}%` }} />
                    </div>
                    <div className="job-msg">{job.progress.message}</div>
                  </div>
                );
              })}
            </div>
          )}
          {recentJobAlerts.length > 0 && (
            <div
              className={`jobs-tray ${hasFailedAlert ? "jobs-failed-tray" : "jobs-cancelled-tray"}`}
              role="region"
              aria-label="Recent stopped or failed imports"
            >
              <div className="jobs-tray-heading">
                <span>
                  {hasFailedAlert
                    ? <><AlertCircle size={13} /> Needs attention</>
                    : <><Square size={12} /> Stopped</>}
                </span>
              </div>
              {recentJobAlerts.map((job) => {
                const jobTitle = formatJobTitle(job.input);
                const jobTooltip = isServerPath(job.input) ? jobTitle : job.input;
                const isCancelled = job.state === "cancelled";
                return (
                  <div
                    key={job.id}
                    className={`job-row ${isCancelled ? "cancelled" : "failed"}`}
                  >
                    <div className="job-row-top">
                      <span className="job-title" title={jobTooltip}>{jobTitle}</span>
                      <div className="job-row-actions">
                        <span className={isCancelled ? "job-cancelled-label" : "job-failed-label"}>
                          {isCancelled ? "Stopped" : "Failed"}
                        </span>
                        <button
                          type="button"
                          className="job-dismiss-btn"
                          onClick={() => handleDismissJob(job.id)}
                          title="Dismiss"
                          aria-label={`Dismiss ${jobTitle}`}
                        >
                          <X size={12} />
                        </button>
                      </div>
                    </div>
                    <div className="job-msg">
                      {isCancelled
                        ? (job.progress.message || "Stopped by user")
                        : (job.error || job.progress.message || "Video processing failed.")}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="sidebar-user-bar">
          <div className="sidebar-user-info">
            <span className="user-avatar">{userInitials}</span>
            <div className="user-meta">
              <strong title={user.email}>{user.display_name}</strong>
              <span className={`role-pill ${user.role === "admin" ? "admin" : "user"}`}>
                {user.role}
              </span>
            </div>
          </div>
          <div className="sidebar-user-actions">
            {user.role === "admin" && (
              <button
                type="button"
                className="icon-btn"
                onClick={() => setAdminOpen(true)}
                title="Admin RBAC console"
              >
                <ShieldCheck size={15} />
              </button>
            )}
            <button
              type="button"
              className="logout-pill-btn"
              onClick={() => void handleLogout()}
              title="Sign out"
            >
              <LogOut size={13} />
              <span>Logout</span>
            </button>
          </div>
        </div>
      </aside>

      {sidebarOpen && (
        <button
          type="button"
          className="sidebar-mobile-scrim"
          onClick={() => setSidebarOpen(false)}
          aria-label="Close navigation"
        />
      )}

      {activeView === "calendar" ? (
        <CalendarView
          key={user.id}
          userId={user.id}
          allItems={packs}
          sidebarOpen={sidebarOpen}
          onOpenSidebar={() => setSidebarOpen(true)}
          onNavigateNote={(id) => {
            setActiveView("workspace");
            void handleSelectPack(id);
          }}
        />
      ) : selectedPack ? (
        <DocumentView
          pack={selectedPack}
          allItems={packs}
          aiConfigured={Boolean(
            aiSettings &&
              (aiSettings.has_api_key || aiSettings.is_local || aiSettings.using_internal_ai)
          )}
          sidebarOpen={sidebarOpen}
          onOpenSidebar={() => setSidebarOpen(true)}
          onOpenAiSettings={() => setAiOpen(true)}
          onPackUpdated={(updated) => {
            setSelectedPack(updated);
            void savePackLocal(updated);
            void refreshLists();
          }}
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
              <h2>Make room for your ideas</h2>
              <p>
                Create a note, drop a <code>.md</code> file, or import a lecture to build clean
                notes, code snippets, and visual diagrams.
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
                <button
                  type="button"
                  className="subtle-btn"
                  onClick={() => {
                    setImportTab("youtube");
                    setImportOpen(true);
                  }}
                >
                  <Youtube size={15} /> Import YouTube
                </button>
                <button
                  type="button"
                  className="subtle-btn"
                  onClick={() => {
                    setImportTab("upload");
                    setImportOpen(true);
                  }}
                >
                  <UploadCloud size={15} /> Upload video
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
          <p>Added straight to your notes</p>
        </div>
      )}

      {importOpen && (
        <ImportModal
          initialTab={importTab}
          onSubmit={handleCreateJob}
          onClose={() => setImportOpen(false)}
          submitting={submitting}
        />
      )}

      {aiOpen && (
        <AiSettingsModal
          onClose={() => setAiOpen(false)}
          onSaved={(saved) => setAiSettings(saved)}
          onModelTierChange={(tier) => setModelTier(tier)}
        />
      )}

      {chatOpen && (
        <ChatWithAiModal
          modelTier={modelTier}
          activePack={selectedPack}
          onClose={() => setChatOpen(false)}
          onOpenAiSettings={() => setAiOpen(true)}
        />
      )}

      {adminOpen && (
        <AdminModal currentUser={user} onClose={() => setAdminOpen(false)} />
      )}
    </div>
  );
};
