import React, { useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { AlertTriangle, Check, Copy, FileText, Info, Lightbulb, Plus, Table2, X } from "lucide-react";
import { apiUrl } from "../api";
import type { PackSummary } from "../types";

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

/** Rewrites `[[Target]]` / `[[Target|Label]]` outside code blocks into safe internal links. */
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
          return chunk.replace(
            /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
            (_, rawTarget, rawLabel) => {
              const target = String(rawTarget).trim();
              const label = String(rawLabel ?? rawTarget).trim();
              return `[${label}](${WIKI_PREFIX}${encodeURIComponent(target)})`;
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
    return (
      item.title.trim().toLowerCase() === low ||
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

const CodeBlockCard: React.FC<{ language: string; code: string }> = ({ language, code }) => {
  const [copied, setCopied] = useState(false);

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
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
};

const TableCard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const tableRef = useRef<HTMLTableElement>(null);
  const [copied, setCopied] = useState(false);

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

  return (
    <div className="table-card">
      <div className="table-card-head">
        <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
          <Table2 size={12} /> Table
        </span>
        <button type="button" className="copy-mini-btn" onClick={copyCsv}>
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? "Copied CSV" : "Copy CSV"}
        </button>
      </div>
      <div className="table-scroll">
        <table ref={tableRef}>{children}</table>
      </div>
    </div>
  );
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
  let checkboxCounter = 0;

  const processedMd = useMemo(() => transformWikiLinks(markdown), [markdown]);

  const rewriteImageSrc = useMemo(() => {
    return (src?: string) => {
      if (!src) return src;
      if (src.startsWith("http://") || src.startsWith("https://") || src.startsWith("/")) {
        return src;
      }
      if (videoId && !isCustomNote) {
        return apiUrl(`/assets/${encodeURIComponent(videoId)}/${src}`);
      }
      return apiUrl(`/assets/${src}`);
    };
  }, [videoId, isCustomNote]);

  return (
    <>
      <div className="md-prose">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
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
                const idx = checkboxCounter++;
                return (
                  <input
                    type="checkbox"
                    className="md-checkbox"
                    checked={Boolean(checked)}
                    onChange={() => onToggleCheckbox?.(idx, !checked)}
                    disabled={!onToggleCheckbox}
                  />
                );
              }
              return <input type={type} checked={checked} readOnly />;
            },
            img: ({ src, alt }) => {
              const resolved = rewriteImageSrc(src);
              if (!resolved) return null;
              return (
                <span className="md-image-wrap">
                  <img
                    className="md-embedded-img"
                    src={resolved}
                    alt={alt ?? ""}
                    loading="lazy"
                    decoding="async"
                    onClick={() => setLightboxSrc(resolved)}
                  />
                </span>
              );
            },
            a: ({ href, children }) => {
              if (href?.startsWith(WIKI_PREFIX)) {
                const target = decodeURIComponent(href.slice(WIKI_PREFIX.length));
                const match = findLinkedItem(target, allItems);
                if (match) {
                  return (
                    <button
                      type="button"
                      className="wiki-link"
                      onClick={() => onNavigateNote?.(match.video_id)}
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
                    onClick={() => onCreateLinkedNote?.(target)}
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
          }}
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
