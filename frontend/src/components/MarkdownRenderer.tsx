import React, { useMemo, useRef, useState } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { AlertTriangle, Check, ChevronLeft, ChevronRight, Copy, ExternalLink, FileText, Film, Info, Lightbulb, Maximize2, Minimize2, Plus, Table2, X } from "lucide-react";
import {
  fetchNoteAttachment,
  getCachedPackAssetUrl,
  loadPackAssetUrl,
  needsAuthAssetFetch,
  resolvePackAssetUrl
} from "../api";
import { bindSessionMedia, getCachedLocalMedia, loadLocalMedia } from "../lib/localMediaStore";
import { ACCEPT_VIDEO } from "../lib/noteAttachments";
import { tokenizeCode } from "../lib/syntaxHighlight";
import { MermaidDiagram } from "./MermaidDiagram";
import type { PackSummary } from "../types";
import { AudioPlayerCard } from "./AudioPlayerCard";
import { NoteWidget } from "./NoteWidgets";

interface Props {
  markdown: string;
  videoId?: string;
  isCustomNote?: boolean;
  allItems?: PackSummary[];
  onNavigateNote?: (videoId: string) => void;
  onCreateLinkedNote?: (title: string) => void;
  onToggleCheckbox?: (occurrenceIndex: number, nextChecked: boolean) => void;
}

const WIKI_PREFIX = "#justnotes-link:";
const ATTACHMENT_PREFIX = "justnotes-attachment:";
const LOCAL_AUDIO_PREFIX = "justnotes-local-audio:";
const LOCAL_FILE_PREFIX = "justnotes-local-file:";
const WIDGET_PREFIX = "justnotes-widget:";

interface LocalMediaTarget {
  path: string;
  downloadName: string;
  isAudioPrefix: boolean;
}

function parseLocalMediaTarget(target: string): LocalMediaTarget | null {
  const isAudioPrefix = target.startsWith(LOCAL_AUDIO_PREFIX);
  const isFilePrefix = target.startsWith(LOCAL_FILE_PREFIX);
  if (!isAudioPrefix && !isFilePrefix) return null;
  const prefix = isAudioPrefix ? LOCAL_AUDIO_PREFIX : LOCAL_FILE_PREFIX;
  const [rawPath, ...queryParts] = target.slice(prefix.length).split("?");
  try {
    const path = rawPath
      .split("/")
      .map((seg) => decodeURIComponent(seg))
      .join("/");
    if (!path || path.includes("\\") || path.split("/").some((seg) => seg === "..")) {
      return null;
    }
    const params = new URLSearchParams(queryParts.join("?"));
    const requestedName = params.get("name")?.replace(/[\\/\r\n]/g, " ").trim();
    const fallbackName = path.split("/").pop() || "file";
    return {
      path,
      downloadName: requestedName || fallbackName,
      isAudioPrefix
    };
  } catch {
    return null;
  }
}

interface AttachmentTarget {
  filename: string;
  downloadName: string;
}

function parseAttachmentTarget(target: string): AttachmentTarget | null {
  if (!target.startsWith(ATTACHMENT_PREFIX)) return null;
  const [encodedFilename, ...queryParts] = target.slice(ATTACHMENT_PREFIX.length).split("?");
  try {
    const filename = decodeURIComponent(encodedFilename);
    if (!filename || filename.includes("/") || filename.includes("\\")) return null;
    const params = new URLSearchParams(queryParts.join("?"));
    const requestedName = params.get("name")?.replace(/[\\/\r\n]/g, " ").trim();
    return {
      filename,
      downloadName: requestedName || filename
    };
  } catch {
    return null;
  }
}

function isAudioAttachment(filename: string): boolean {
  return /\.(m4a|mp4|mp3|wav|ogg|oga|webm|aac)$/i.test(filename);
}

export const PackAssetImage: React.FC<{
  src: string;
  alt: string;
  className?: string;
  style?: React.CSSProperties;
  onOpen?: (src: string) => void;
}> = ({ src, alt, className = "md-embedded-img", style, onOpen }) => {
  const requiresAuthFetch = needsAuthAssetFetch(src);
  const initialSrc = requiresAuthFetch ? getCachedPackAssetUrl(src) ?? "" : src;
  const [resolvedSrc, setResolvedSrc] = useState(initialSrc);
  const [error, setError] = useState("");

  React.useEffect(() => {
    if (!requiresAuthFetch) {
      setResolvedSrc(src);
      setError("");
      return;
    }
    const cached = getCachedPackAssetUrl(src);
    if (cached) {
      setResolvedSrc(cached);
      setError("");
      return;
    }
    let active = true;
    setResolvedSrc("");
    setError("");
    loadPackAssetUrl(src)
      .then((objectUrl) => {
        if (active) setResolvedSrc(objectUrl);
      })
      .catch((reason: unknown) => {
        if (active) {
          setError(reason instanceof Error ? reason.message : "Image could not be loaded.");
        }
      });
    return () => {
      active = false;
    };
  }, [src, requiresAuthFetch]);

  if (error) return <span className="md-attachment-error">{error}</span>;
  if (!resolvedSrc) return <span className="md-media-skeleton" aria-label="Loading image" />;
  return (
    <span className="md-image-wrap">
      <img
        className={className}
        style={style}
        src={resolvedSrc}
        alt={alt}
        loading="lazy"
        decoding="async"
        onClick={onOpen ? () => onOpen(resolvedSrc) : undefined}
      />
    </span>
  );
};

const NoteAttachmentImage: React.FC<{
  videoId: string;
  filename: string;
  alt: string;
  onOpen: (src: string) => void;
}> = ({ videoId, filename, alt, onOpen }) => {
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");

  React.useEffect(() => {
    let active = true;
    let objectUrl = "";
    setSrc("");
    setError("");
    fetchNoteAttachment(videoId, filename)
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "Image could not be loaded.");
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [videoId, filename]);

  if (error) return <span className="md-attachment-error">{error}</span>;
  if (!src) return <span className="md-attachment-loading">Loading image...</span>;
  return (
    <span className="md-image-wrap">
      <img
        className="md-embedded-img"
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        onClick={() => onOpen(src)}
      />
    </span>
  );
};

const NoteAttachmentAudio: React.FC<{
  videoId: string;
  filename: string;
  label: string;
}> = ({ videoId, filename, label }) => {
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");

  React.useEffect(() => {
    let active = true;
    let objectUrl = "";
    setSrc("");
    setError("");
    fetchNoteAttachment(videoId, filename)
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "Voice note could not be loaded.");
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [videoId, filename]);

  if (error) return <span className="md-attachment-error">{error}</span>;
  if (!src) return <span className="md-attachment-loading">Loading voice note...</span>;
  return <AudioPlayerCard src={src} label={label} seed={`${videoId}:${filename}`} />;
};

const NoteAttachmentLink: React.FC<{
  videoId: string;
  target: AttachmentTarget;
  children: React.ReactNode;
}> = ({ videoId, target, children }) => {
  const [error, setError] = useState("");

  const openInTab = async (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    setError("");
    try {
      const blob = await fetchNoteAttachment(videoId, target.filename);
      const objectUrl = URL.createObjectURL(blob);
      const opened = window.open(objectUrl, "_blank", "noopener,noreferrer");
      if (!opened) {
        setError("Popup blocked — allow popups to open this file.");
      }
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Attachment could not be opened.");
    }
  };

  return (
    <>
      <a href="#" onClick={openInTab}>{children}</a>
      {error && <span className="md-attachment-error" role="alert">{error}</span>}
    </>
  );
};

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isPdfTarget(path: string, name: string): boolean {
  return /\.pdf$/i.test(name) || /\.pdf$/i.test(path);
}

function isVideoTarget(path: string, name: string): boolean {
  if (path.startsWith("video/")) return true;
  if (path.startsWith("audio/")) return false;
  return /\.(mov|m4v|ogv|mkv)$/i.test(name) || /\.(mov|m4v|ogv|mkv)$/i.test(path);
}

const LocalImage: React.FC<{
  path: string;
  alt: string;
  onOpen: (src: string) => void;
}> = ({ path, alt, onOpen }) => {
  const cached = getCachedLocalMedia(path);
  const [src, setSrc] = useState(cached?.url ?? "");
  const [error, setError] = useState("");

  React.useEffect(() => {
    const hit = getCachedLocalMedia(path);
    if (hit) {
      setSrc(hit.url);
      setError("");
      return;
    }
    let active = true;
    setError("");
    loadLocalMedia(path)
      .then((entry) => {
        if (!active) return;
        if (!entry) {
          setError(`Image not found on this device (${path}).`);
          return;
        }
        setSrc(entry.url);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "Could not load local image.");
      });
    return () => {
      active = false;
    };
  }, [path]);

  if (error) return <span className="md-attachment-error">{error}</span>;
  if (!src) return <span className="md-media-skeleton" aria-label="Loading image" />;
  return (
    <span className="md-image-wrap">
      <img
        className="md-embedded-img"
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        onClick={() => onOpen(src)}
      />
    </span>
  );
};

const LocalAudioPlayer: React.FC<{ path: string; label: string }> = ({ path, label }) => {
  const cached = getCachedLocalMedia(path);
  const [src, setSrc] = useState(cached?.url ?? "");
  const [error, setError] = useState("");

  React.useEffect(() => {
    const hit = getCachedLocalMedia(path);
    if (hit) {
      setSrc(hit.url);
      setError("");
      return;
    }
    let active = true;
    setError("");
    loadLocalMedia(path)
      .then((entry) => {
        if (!active) return;
        if (!entry) {
          setError(`Audio not found on this device (${path}).`);
          return;
        }
        setSrc(entry.url);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "Could not load local audio.");
      });
    return () => {
      active = false;
    };
  }, [path]);

  if (error) return <span className="md-attachment-error">{error}</span>;
  if (!src) return <span className="audio-player-skeleton">Loading audio...</span>;
  return <AudioPlayerCard src={src} label={label} seed={path} />;
};

const LocalPdfViewer: React.FC<{ path: string; name: string }> = ({ path, name }) => {
  const cached = getCachedLocalMedia(path);
  const [media, setMedia] = useState(cached);
  const [error, setError] = useState("");

  React.useEffect(() => {
    const hit = getCachedLocalMedia(path);
    if (hit) {
      setMedia(hit);
      setError("");
      return;
    }
    let active = true;
    setError("");
    loadLocalMedia(path)
      .then((entry) => {
        if (!active) return;
        if (!entry) {
          setError(`PDF not found on this device (${path}).`);
          return;
        }
        setMedia(entry);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : "Could not load local PDF.");
      });
    return () => {
      active = false;
    };
  }, [path]);

  const openInTab = () => {
    if (!media) return;
    const opened = window.open(media.url, "_blank", "noopener,noreferrer");
    if (!opened) {
      setError("Popup blocked — allow popups to open this PDF.");
    }
  };

  if (error && !media) return <span className="md-attachment-error">{error}</span>;

  const displayName = media?.name || name || "Document.pdf";
  const sizeLabel = media ? formatFileSize(media.size) : "";
  const iframeSrc = media ? `${media.url}#toolbar=0&navpanes=0` : "";

  return (
    <span className="pdf-viewer-card" role="group" aria-label={displayName}>
      <span className="pdf-viewer-head">
        <span className="pdf-viewer-title-wrap">
          <FileText size={15} className="pdf-viewer-icon" />
          <span className="pdf-viewer-title" title={displayName}>{displayName}</span>
          {sizeLabel && <span className="pdf-viewer-meta">{sizeLabel}</span>}
        </span>
        {media && (
          <button type="button" className="pdf-viewer-open-btn" onClick={openInTab}>
            <ExternalLink size={12} />
            Open
          </button>
        )}
      </span>
      {media ? (
        <iframe
          className="pdf-viewer-frame"
          src={iframeSrc}
          title={displayName}
          loading="lazy"
        />
      ) : (
        <span className="pdf-viewer-skeleton">Loading PDF preview...</span>
      )}
      {error && <span className="md-attachment-error pdf-viewer-err">{error}</span>}
    </span>
  );
};

const LocalVideoPlayer: React.FC<{ path: string; name: string }> = ({ path, name }) => {
  const cached = getCachedLocalMedia(path);
  const [media, setMedia] = useState(cached);
  const [missing, setMissing] = useState(false);
  const [playbackError, setPlaybackError] = useState("");
  const [loadError, setLoadError] = useState("");
  const repickRef = useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    const hit = getCachedLocalMedia(path);
    if (hit) {
      setMedia(hit);
      setMissing(false);
      setLoadError("");
      setPlaybackError("");
      return;
    }
    let active = true;
    setLoadError("");
    setPlaybackError("");
    setMissing(false);
    loadLocalMedia(path)
      .then((entry) => {
        if (!active) return;
        if (!entry) {
          setMissing(true);
          return;
        }
        setMedia(entry);
      })
      .catch((reason: unknown) => {
        if (active) setLoadError(reason instanceof Error ? reason.message : "Could not load local video.");
      });
    return () => {
      active = false;
    };
  }, [path]);

  const handleRepick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = "";
    if (!file) return;
    const entry = bindSessionMedia(path, file);
    setMedia(entry);
    setMissing(false);
    setPlaybackError("");
    setLoadError("");
  };

  const displayName = (media?.name || name || "Video").replace(/^Video:\s*/i, "");
  const sizeLabel = media ? formatFileSize(media.size) : "";
  const isMkv = /\.mkv$/i.test(displayName) || /\.mkv$/i.test(path);

  return (
    <span className="video-viewer-card" role="group" aria-label={displayName}>
      <span className="pdf-viewer-head">
        <span className="pdf-viewer-title-wrap">
          <Film size={15} className="pdf-viewer-icon" />
          <span className="pdf-viewer-title" title={displayName}>{displayName}</span>
          {sizeLabel && <span className="pdf-viewer-meta">{sizeLabel}</span>}
        </span>
        <span className="video-local-pill">{media ? "On device" : "Local"}</span>
      </span>

      {media ? (
        <>
          <video
            className="video-viewer-player"
            src={media.url}
            controls
            playsInline
            preload="metadata"
            controlsList="nodownload"
            aria-label={displayName}
            onError={() =>
              setPlaybackError(
                isMkv
                  ? "This browser cannot decode this .mkv file (common with HEVC/H.265 video or EAC3/AC3 audio). Convert to MP4 (H.264 + AAC) or play it in VLC."
                  : "This browser could not play this video format/codec."
              )
            }
          />
          {playbackError && (
            <span className="md-attachment-error pdf-viewer-err" role="alert">
              {playbackError}
            </span>
          )}
        </>
      ) : missing || loadError ? (
        <span className="video-missing-box">
          <span className="video-missing-text">
            {loadError || "Video not cached in browser storage (large videos are linked per session)."}
          </span>
          <button
            type="button"
            className="pdf-viewer-open-btn"
            onClick={() => repickRef.current?.click()}
          >
            Select video file
          </button>
          <input
            ref={repickRef}
            type="file"
            accept={ACCEPT_VIDEO}
            hidden
            onChange={handleRepick}
          />
        </span>
      ) : (
        <span className="video-viewer-skeleton">Loading video...</span>
      )}
    </span>
  );
};

const LocalFileLink: React.FC<{
  target: LocalMediaTarget;
  children: React.ReactNode;
}> = ({ target, children }) => {
  const [error, setError] = useState("");

  const handleClick = async (event: React.MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    setError("");
    const entry = await loadLocalMedia(target.path);
    if (!entry) {
      setError(`File not found on this device (${target.path}).`);
      return;
    }
    const opened = window.open(entry.url, "_blank", "noopener,noreferrer");
    if (!opened) {
      setError("Popup blocked — allow popups to open this file.");
    }
  };

  return (
    <>
      <a href="#" onClick={handleClick}>{children}</a>
      {error && <span className="md-attachment-error" role="alert">{error}</span>}
    </>
  );
};

/** Rewrites `[[Target]]` / `[[Target|Label]]` and `{{widget:name}}` outside code blocks into safe internal links. */
function transformWikiLinks(md: string): string {
  const lines = md.split("\n");
  let inFence = false;
  return lines
    .map((line) => {
      if (line.trimStart().startsWith("```")) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      // Preserve inline code spans (`...`) untouched.
      return line
        .split(/(`[^`]*`)/g)
        .map((chunk, idx) => {
          if (idx % 2 === 1) return chunk;
          return chunk
            .replace(
              /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
              (_, rawTarget, rawLabel) => {
                const target = String(rawTarget).trim();
                const label = String(rawLabel ?? rawTarget).trim();
                return `[${label}](${WIKI_PREFIX}${encodeURIComponent(target)})`;
              }
            )
            .replace(
              /\{\{\s*widget\s*:\s*([a-z0-9_-]+)\s*\}\}/gi,
              (_, rawWidget) => {
                const widget = String(rawWidget).trim().toLowerCase();
                return `[${widget}](${WIDGET_PREFIX}${encodeURIComponent(widget)})`;
              }
            )
            .replace(
              /\{\{\s*resource\s*:\s*([a-z0-9_-]+)\s*\}\}/gi,
              (_, rawResource) => {
                const resource = String(rawResource).trim().toLowerCase();
                return `[resource:${resource}](${WIDGET_PREFIX}${encodeURIComponent(`resource:${resource}`)})`;
              }
            );
        })
        .join("");
    })
    .join("\n");
}

function findLinkedItem(target: string, allItems: PackSummary[]): PackSummary | undefined {
  const low = target.trim().toLowerCase();
  const slugified = low.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return allItems.find((item) => {
    const idLow = item.video_id.toLowerCase();
    const idNoPrefix = idLow.replace(/^note-/, "");
    const titleSlug = item.title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return (
      item.title.trim().toLowerCase() === low ||
      titleSlug === slugified ||
      idLow === low ||
      idNoPrefix === low ||
      idNoPrefix === slugified
    );
  });
}

function extractText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join("");
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return "";
}

export const HighlightedCode: React.FC<{ language: string; code: string }> = ({
  language,
  code
}) => {
  const tokens = useMemo(() => tokenizeCode(code, language), [code, language]);

  return (
    <code className={language ? `language-${language}` : undefined}>
      {tokens.map((tok, idx) =>
        tok.type === "plain" ? (
          <React.Fragment key={idx}>{tok.text}</React.Fragment>
        ) : (
          <span key={idx} className={`tok tok-${tok.type}`}>
            {tok.text}
          </span>
        )
      )}
    </code>
  );
};

const CodeBlockCard: React.FC<{ language: string; code: string }> = ({ language, code }) => {
  const [copied, setCopied] = useState(false);

  if (language.trim().toLowerCase() === "mermaid") {
    return <MermaidDiagram code={code} />;
  }

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard may be restricted in non-HTTPS contexts.
    }
  };

  return (
    <div className="code-card">
      <div className="code-card-head">
        <span className="code-lang">{language || "text"}</span>
        <button type="button" className="copy-mini-btn" onClick={handleCopy}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="code-card-pre">
        <HighlightedCode language={language} code={code} />
      </pre>
    </div>
  );
};

const TableCard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const tableRef = useRef<HTMLTableElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [dims, setDims] = useState<{ rows: number; cols: number } | null>(null);
  const [scrollState, setScrollState] = useState({ left: false, right: false });

  const syncScrollState = React.useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const hasOverflow = el.scrollWidth > el.clientWidth + 2;
    setScrollState({
      left: hasOverflow && el.scrollLeft > 4,
      right: hasOverflow && el.scrollLeft + el.clientWidth < el.scrollWidth - 4
    });
  }, []);

  React.useEffect(() => {
    const tbl = tableRef.current;
    if (tbl) {
      const bodyRows = tbl.querySelectorAll("tbody tr").length;
      const headCols = tbl.querySelectorAll("thead tr:first-child th").length ||
        tbl.querySelectorAll("tr:first-child th, tr:first-child td").length;
      setDims(headCols > 0 ? { rows: bodyRows, cols: headCols } : null);
    }
    syncScrollState();
    window.addEventListener("resize", syncScrollState);
    return () => window.removeEventListener("resize", syncScrollState);
  }, [children, expanded, syncScrollState]);

  React.useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [expanded]);

  const scrollByHorizontally = (delta: number) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({ left: delta, behavior: "smooth" });
  };

  const copyCsv = async () => {
    const tbl = tableRef.current;
    if (!tbl) return;
    const rows = Array.from(tbl.querySelectorAll("tr")).map((tr) =>
      Array.from(tr.querySelectorAll("th, td"))
        .map((cell) => `"${(cell.textContent ?? "").trim().replace(/"/g, '""')}"`)
        .join(",")
    );
    try {
      await navigator.clipboard.writeText(rows.join("\n"));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore clipboard restriction
    }
  };

  const canScroll = scrollState.left || scrollState.right;

  const cardContent = (
    <div className={`table-card ${expanded ? "expanded" : ""} ${scrollState.left ? "scrolled-left" : ""} ${scrollState.right ? "scrolled-right" : ""}`}>
      <div className="table-card-head">
        <span className="table-card-title">
          <Table2 size={13} />
          <span>Table</span>
          {dims && (
            <span className="table-dims-pill">
              {dims.rows} × {dims.cols}
            </span>
          )}
        </span>
        <div className="table-card-actions">
          {canScroll && (
            <div className="table-scroll-btns" aria-label="Scroll table horizontally">
              <button
                type="button"
                className="table-nav-btn"
                disabled={!scrollState.left}
                onClick={() => scrollByHorizontally(-280)}
                title="Scroll left"
                aria-label="Scroll table left"
              >
                <ChevronLeft size={13} />
              </button>
              <button
                type="button"
                className="table-nav-btn"
                disabled={!scrollState.right}
                onClick={() => scrollByHorizontally(280)}
                title="Scroll right"
                aria-label="Scroll table right"
              >
                <ChevronRight size={13} />
              </button>
            </div>
          )}
          <button
            type="button"
            className="copy-mini-btn"
            onClick={() => setExpanded((prev) => !prev)}
            title={expanded ? "Exit fullscreen" : "Expand table"}
          >
            {expanded ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
            <span className="table-btn-label">{expanded ? "Close" : "Expand"}</span>
          </button>
          <button type="button" className="copy-mini-btn" onClick={copyCsv}>
            {copied ? <Check size={12} /> : <Copy size={12} />}
            <span className="table-btn-label">{copied ? "Copied" : "CSV"}</span>
          </button>
        </div>
      </div>
      <div className="table-scroll-wrap">
        <div
          ref={scrollRef}
          className="table-scroll"
          onScroll={syncScrollState}
        >
          <table ref={tableRef}>{children}</table>
        </div>
      </div>
    </div>
  );

  if (expanded) {
    return (
      <div className="table-fullscreen-backdrop" onClick={(e) => {
        if (e.target === e.currentTarget) setExpanded(false);
      }}>
        {cardContent}
      </div>
    );
  }

  return cardContent;
};

function detectCallout(children: React.ReactNode): {
  kind: "note" | "tip" | "warning" | "caution";
  cleaned: React.ReactNode;
} | null {
  const full = extractText(children).trim();
  const match = full.match(/^\[!(NOTE|TIP|WARNING|CAUTION)\]/i);
  if (!match) return null;

  const kind = match[1].toLowerCase() as "note" | "tip" | "warning" | "caution";
  const stripMarker = (nodes: React.ReactNode): React.ReactNode => {
    const arr = React.Children.toArray(nodes);
    let done = false;
    return arr.map((child) => {
      if (done) return child;
      if (typeof child === "string") {
        const next = child.replace(/^\s*\[!(NOTE|TIP|WARNING|CAUTION)\]\s*/i, "");
        if (next !== child) {
          done = true;
          return next;
        }
      }
      if (React.isValidElement<{ children?: React.ReactNode }>(child)) {
        const inner = stripMarker(child.props.children);
        done = true;
        return React.cloneElement(child, undefined, inner);
      }
      return child;
    });
  };

  return { kind, cleaned: stripMarker(children) };
}

export const MarkdownRenderer: React.FC<Props> = ({
  markdown,
  videoId,
  isCustomNote,
  allItems = [],
  onNavigateNote,
  onCreateLinkedNote,
  onToggleCheckbox
}) => {
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  // Keep volatile props in refs so ReactMarkdown's `components` object stays
  // referentially stable — prevents remounting local images/audio/PDFs on every keystroke.
  const videoIdRef = useRef(videoId);
  const isCustomNoteRef = useRef(isCustomNote);
  const allItemsRef = useRef(allItems);
  const onNavigateNoteRef = useRef(onNavigateNote);
  const onCreateLinkedNoteRef = useRef(onCreateLinkedNote);
  const onToggleCheckboxRef = useRef(onToggleCheckbox);

  videoIdRef.current = videoId;
  isCustomNoteRef.current = isCustomNote;
  allItemsRef.current = allItems;
  onNavigateNoteRef.current = onNavigateNote;
  onCreateLinkedNoteRef.current = onCreateLinkedNote;
  onToggleCheckboxRef.current = onToggleCheckbox;

  const processedMd = useMemo(() => transformWikiLinks(markdown), [markdown]);

  const urlTransform = useMemo(
    () => (url: string) =>
      url.startsWith(ATTACHMENT_PREFIX) ||
      url.startsWith(LOCAL_AUDIO_PREFIX) ||
      url.startsWith(LOCAL_FILE_PREFIX) ||
      url.startsWith(WIDGET_PREFIX)
        ? url
        : defaultUrlTransform(url),
    []
  );

  const components = useMemo<React.ComponentProps<typeof ReactMarkdown>["components"]>(
    () => ({
      pre: ({ children }) => {
        const first = React.Children.toArray(children)[0];
        if (React.isValidElement<{ className?: string; children?: React.ReactNode }>(first)) {
          const className = first.props.className ?? "";
          const langMatch = className.match(/language-([\w-]+)/);
          const lang = langMatch ? langMatch[1] : "";
          const codeText = extractText(first.props.children).replace(/\n$/, "");
          return <CodeBlockCard language={lang} code={codeText} />;
        }
        return <CodeBlockCard language="" code={extractText(children)} />;
      },
      table: ({ children }) => <TableCard>{children}</TableCard>,
      blockquote: ({ children }) => {
        const callout = detectCallout(children);
        if (callout) {
          const Icon =
            callout.kind === "note"
              ? Info
              : callout.kind === "tip"
                ? Lightbulb
                : AlertTriangle;
          return (
            <div className={`notion-callout ${callout.kind}`}>
              <Icon size={17} className="callout-icon" />
              <div className="notion-callout-body">{callout.cleaned}</div>
            </div>
          );
        }
        return <blockquote className="md-quote">{children}</blockquote>;
      },
      input: ({ type, checked }) => {
        if (type === "checkbox") {
          return (
            <input
              type="checkbox"
              className="md-checkbox"
              checked={Boolean(checked)}
              onChange={(e) => {
                const container = e.currentTarget.closest(".md-prose");
                const boxes = container
                  ? Array.from(container.querySelectorAll('input[type="checkbox"]'))
                  : [];
                const idx = boxes.indexOf(e.currentTarget);
                if (idx >= 0) {
                  onToggleCheckboxRef.current?.(idx, !checked);
                }
              }}
              onClick={(e) => e.stopPropagation()}
              disabled={!onToggleCheckboxRef.current}
            />
          );
        }
        return <input type={type} checked={checked} readOnly />;
      },
      img: ({ src, alt }) => {
        const localMedia = src ? parseLocalMediaTarget(src) : null;
        if (localMedia) {
          if (isVideoTarget(localMedia.path, localMedia.downloadName)) {
            return <LocalVideoPlayer path={localMedia.path} name={localMedia.downloadName} />;
          }
          if (
            localMedia.isAudioPrefix ||
            localMedia.path.startsWith("audio/") ||
            isAudioAttachment(localMedia.downloadName)
          ) {
            return <LocalAudioPlayer path={localMedia.path} label={alt ?? localMedia.downloadName} />;
          }
          if (isPdfTarget(localMedia.path, localMedia.downloadName)) {
            return <LocalPdfViewer path={localMedia.path} name={localMedia.downloadName} />;
          }
          return (
            <LocalImage
              path={localMedia.path}
              alt={alt ?? localMedia.downloadName}
              onOpen={setLightboxSrc}
            />
          );
        }
        const currentVideoId = videoIdRef.current;
        const attachment = src ? parseAttachmentTarget(src) : null;
        if (attachment && currentVideoId) {
          if (isAudioAttachment(attachment.filename)) {
            return (
              <NoteAttachmentAudio
                videoId={currentVideoId}
                filename={attachment.filename}
                label={alt ?? "Voice note"}
              />
            );
          }
          return (
            <NoteAttachmentImage
              videoId={currentVideoId}
              filename={attachment.filename}
              alt={alt ?? ""}
              onOpen={setLightboxSrc}
            />
          );
        }
        const resolved = src
          ? resolvePackAssetUrl(src, currentVideoId, isCustomNoteRef.current)
          : "";
        if (!resolved) return null;
        return (
          <PackAssetImage
            src={resolved}
            alt={alt ?? ""}
            onOpen={setLightboxSrc}
          />
        );
      },
      a: ({ href, children }) => {
        if (href?.startsWith(WIDGET_PREFIX)) {
          const widgetName = decodeURIComponent(href.slice(WIDGET_PREFIX.length));
          return <NoteWidget name={widgetName} />;
        }
        const localMedia = href ? parseLocalMediaTarget(href) : null;
        if (localMedia) {
          const linkLabel = extractText(children).trim().toLowerCase();
          if (linkLabel.startsWith("download")) return null;
          if (isPdfTarget(localMedia.path, localMedia.downloadName)) {
            return <LocalPdfViewer path={localMedia.path} name={localMedia.downloadName} />;
          }
          if (
            linkLabel.startsWith("open original:") &&
            (localMedia.path.startsWith("image/") ||
              localMedia.path.startsWith("audio/") ||
              isAudioAttachment(localMedia.downloadName))
          ) {
            return null;
          }
          return (
            <LocalFileLink target={localMedia}>
              {children}
            </LocalFileLink>
          );
        }
        const currentVideoId = videoIdRef.current;
        const attachment = href ? parseAttachmentTarget(href) : null;
        if (attachment && currentVideoId) {
          const linkLabel = extractText(children).trim().toLowerCase();
          if (linkLabel.startsWith("download")) return null;
          if (linkLabel.startsWith("open original:")) return null;
          return (
            <NoteAttachmentLink videoId={currentVideoId} target={attachment}>
              {children}
            </NoteAttachmentLink>
          );
        }
        if (href?.startsWith(WIKI_PREFIX)) {
          const target = decodeURIComponent(href.slice(WIKI_PREFIX.length));
          const match = findLinkedItem(target, allItemsRef.current);
          if (match) {
            return (
              <button
                type="button"
                className="wiki-link"
                onClick={() => onNavigateNoteRef.current?.(match.video_id)}
                title={`Open "${match.title}"`}
              >
                <FileText size={12} />
                {children}
              </button>
            );
          }
          return (
            <button
              type="button"
              className="wiki-link missing"
              onClick={() => onCreateLinkedNoteRef.current?.(target)}
              title={`Create new note "${target}"`}
            >
              <Plus size={12} />
              {children}
            </button>
          );
        }
        return (
          <a href={href} target="_blank" rel="noreferrer">
            {children}
          </a>
        );
      }
    }),
    []
  );

  return (
    <>
      <div className="md-prose">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          urlTransform={urlTransform}
          components={components}
        >
          {processedMd}
        </ReactMarkdown>
      </div>

      {lightboxSrc && (
        <div className="lightbox-backdrop" onClick={() => setLightboxSrc(null)}>
          <button
            type="button"
            className="icon-btn"
            style={{ position: "fixed", top: 18, right: 18, color: "#fff" }}
            onClick={() => setLightboxSrc(null)}
            aria-label="Close preview"
          >
            <X size={22} />
          </button>
          <img className="lightbox-img" src={lightboxSrc} alt="Expanded frame" />
        </div>
      )}
    </>
  );
};
