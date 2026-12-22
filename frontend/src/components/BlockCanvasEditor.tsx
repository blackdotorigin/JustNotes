import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  BatteryCharging,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Clock,
  Code2,
  Copy,
  FileText,
  Film,
  GitBranch,
  GripVertical,
  Heading1,
  Heading2,
  Heading3,
  ImagePlus,
  Info,
  Link2,
  List,
  ListOrdered,
  Mic,
  Minus,
  MoreHorizontal,
  Paperclip,
  Plus,
  Quote,
  RefreshCw,
  Square,
  Table2,
  Trash2,
  Type,
  Volume2,
  X,
  Youtube
} from "lucide-react";
import type { PackSummary } from "../types";
import { extractLocalDocumentMarkdown } from "../lib/localFileExtract";
import { saveLocalFile } from "../lib/localMediaStore";
import {
  ACCEPT_AUDIO,
  ACCEPT_DOCUMENTS,
  ACCEPT_IMAGES,
  ACCEPT_VIDEO,
  classifyNoteFile,
  extractClipboardFiles,
  getFileExtension,
  isFileDragEvent,
  isMarkdownFile,
  readFromClipboardApi
} from "../lib/noteAttachments";
import {
  classifyBlock,
  createBlock,
  extractWidgetName,
  isStandaloneRichBlock,
  parseMarkdownBlocks,
  serializeMarkdownBlocks,
  type NoteBlock
} from "../lib/markdownBlocks";
import { CodeBlockModal, TableBuilderModal } from "./BlockModals";
import { MarkdownRenderer } from "./MarkdownRenderer";

interface Props {
  noteId: string;
  value: string;
  noteTitle?: string;
  hideDuplicateTitle?: boolean;
  isCustomNote?: boolean;
  allItems?: PackSummary[];
  onChange: (next: string) => void;
  onNavigateNote?: (videoId: string) => void;
  onCreateLinkedNote?: (title: string) => void;
  onSaveShortcut?: () => void;
}

interface BlockOption {
  id: string;
  label: string;
  description: string;
  icon: React.ReactNode;
  insert?: string;
  editAfter?: boolean;
  modal?: "table" | "code";
  attachment?: "photo" | "file" | "audio" | "voice" | "video";
  triggerLink?: boolean;
}

const BLOCK_OPTIONS: BlockOption[] = [
  { id: "text", label: "Text", description: "Plain paragraph block", icon: <Type size={15} />, insert: "", editAfter: true },
  { id: "h1", label: "Heading 1", description: "Large section heading", icon: <Heading1 size={15} />, insert: "# ", editAfter: true },
  { id: "h2", label: "Heading 2", description: "Medium section heading", icon: <Heading2 size={15} />, insert: "## ", editAfter: true },
  { id: "h3", label: "Heading 3", description: "Small sub-heading", icon: <Heading3 size={15} />, insert: "### ", editAfter: true },
  { id: "bullet", label: "Bulleted list", description: "Simple bulleted item", icon: <List size={15} />, insert: "- ", editAfter: true },
  { id: "numbered", label: "Numbered list", description: "Ordered list item", icon: <ListOrdered size={15} />, insert: "1. ", editAfter: true },
  { id: "todo", label: "To-do checkbox", description: "Interactive task item", icon: <CheckSquare size={15} />, insert: "- [ ] ", editAfter: true },
  { id: "callout", label: "Callout", description: "Highlighted note box", icon: <Info size={15} />, insert: "> [!NOTE]\n> Write a key takeaway here.", editAfter: true },
  { id: "quote", label: "Quote", description: "Capture a quote", icon: <Quote size={15} />, insert: "> ", editAfter: true },
  { id: "table", label: "Table", description: "Visual table builder", icon: <Table2 size={15} />, modal: "table" },
  { id: "code", label: "Code block", description: "Syntax block with copy", icon: <Code2 size={15} />, modal: "code" },
  {
    id: "mermaid",
    label: "Mermaid flowchart",
    description: "Visual flowchart diagram rendered offline",
    icon: <GitBranch size={15} />,
    insert: "```mermaid\nflowchart TD\n  A[Start] -->|Next| B{Decision}\n  B -->|Yes| C[Done]\n  B -->|No| D[Retry]\n```"
  },
  { id: "photo", label: "Photo", description: "Add image stored on this device", icon: <ImagePlus size={15} />, attachment: "photo" },
  { id: "video", label: "Video file", description: "Embed local video player (MP4, WebM, MOV)", icon: <Film size={15} />, attachment: "video" },
  { id: "audio", label: "Audio file", description: "Add audio stored on this device", icon: <Volume2 size={15} />, attachment: "audio" },
  { id: "voice", label: "Voice note", description: "Record audio on this device", icon: <Mic size={15} />, attachment: "voice" },
  { id: "file", label: "PDF / CSV / Excel", description: "Add local PDF, CSV, or Excel file", icon: <Paperclip size={15} />, attachment: "file" },
  { id: "clock1", label: "Clock 1 (OnePlus Stacked)", description: "Medium OnePlus-style stacked clock (HH / MM)", icon: <Clock size={15} />, insert: "{{widget:clock1}}" },
  { id: "clock2", label: "Clock 2 (OnePlus Wide)", description: "Medium OnePlus-style wide clock (HH:MM)", icon: <Clock size={15} />, insert: "{{widget:clock2}}" },
  { id: "battery", label: "EV Battery", description: "Medium EV-style battery pack gauge", icon: <BatteryCharging size={15} />, insert: "{{widget:battery}}" },
  { id: "resource-pack", label: "Resource Pack", description: "CPU + RAM + Storage live dashboard ({{resource:pack}})", icon: <Activity size={15} />, insert: "{{resource:pack}}" },
  { id: "link", label: "Link to note", description: "Insert [[wiki-link]] to another note", icon: <Link2 size={15} />, triggerLink: true },
  { id: "divider", label: "Divider", description: "Horizontal separator line", icon: <Minus size={15} />, insert: "---" }
];

const MAX_LOCAL_FILE_BYTES = 50 * 1024 * 1024;

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest(
      "button, a, input, textarea, select, iframe, audio, img, .audio-player-card, .pdf-viewer-card, .note-widget, .wiki-link, .copy-mini-btn"
    )
  );
}

function isDuplicateTitleBlock(block: NoteBlock, title: string): boolean {
  if (!title.trim() || block.kind !== "heading") return false;
  const match = block.markdown.trim().match(/^#\s+(.+?)\s*#*\s*$/);
  return Boolean(match && match[1].trim().toLowerCase() === title.trim().toLowerCase());
}

const InlineBlockTextarea: React.FC<{
  value: string;
  blockKind: NoteBlock["kind"];
  initialCaret?: "start" | "end";
  placeholder?: string;
  onChange: (next: string) => void;
  onDone: () => void;
  onSplitBlock: (before: string, after: string) => void;
  onAddBelow: () => void;
  onDeleteEmpty: () => void;
  onSaveShortcut?: () => void;
  onOpenSlash: () => void;
  allItems: PackSummary[];
}> = ({
  value,
  blockKind,
  initialCaret = "end",
  placeholder,
  onChange,
  onDone,
  onSplitBlock,
  onAddBelow,
  onDeleteEmpty,
  onSaveShortcut,
  onOpenSlash,
  allItems
}) => {
  const ref = useRef<HTMLTextAreaElement>(null);
  const skipBlurRef = useRef(false);
  const [linkQuery, setLinkQuery] = useState<string | null>(null);
  const [linkStartIdx, setLinkStartIdx] = useState(0);
  const [selectedIdx, setSelectedIdx] = useState(0);

  const filteredLinks = useMemo(() => {
    if (linkQuery === null) return [];
    const q = linkQuery.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter(
      (item) => item.title.toLowerCase().includes(q) || item.video_id.toLowerCase().includes(q)
    );
  }, [linkQuery, allItems]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const pos = initialCaret === "start" ? 0 : el.value.length;
    el.setSelectionRange(pos, pos);
  }, [initialCaret]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const prevScrollY = window.scrollY;
    const scrollParent = el.closest(".doc-scroll, .notion-shell, main") as HTMLElement | null;
    const prevTop = scrollParent?.scrollTop ?? 0;

    el.style.height = "auto";
    el.style.height = `${Math.max(36, el.scrollHeight)}px`;

    if (scrollParent && scrollParent.scrollTop !== prevTop) {
      scrollParent.scrollTop = prevTop;
    }
    if (window.scrollY !== prevScrollY) {
      window.scrollTo({ top: prevScrollY, behavior: "instant" });
    }
  }, [value]);

  const applyWikiLink = (title: string, linkedVideoId?: string) => {
    const el = ref.current;
    const caret = el?.selectionStart ?? value.length;
    const snippet = linkedVideoId ? `[[${linkedVideoId}|${title}]]` : `[[${title}]]`;
    const next = value.slice(0, linkStartIdx) + snippet + value.slice(caret);
    setLinkQuery(null);
    onChange(next);
    const nextCaret = linkStartIdx + snippet.length;
    requestAnimationFrame(() => {
      el?.focus({ preventScroll: true });
      el?.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const next = e.target.value;
    const caret = e.target.selectionStart;
    if (next === "/") {
      skipBlurRef.current = true;
      onChange("");
      onOpenSlash();
      return;
    }
    onChange(next);

    const beforeCaret = next.slice(0, caret);
    const linkMatch = beforeCaret.match(/\[\[([^\]\n]*)$/);
    if (linkMatch) {
      setLinkQuery(linkMatch[1]);
      setLinkStartIdx(caret - linkMatch[0].length);
      setSelectedIdx(0);
    } else {
      setLinkQuery(null);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      onSaveShortcut?.();
      return;
    }

    if (linkQuery !== null && filteredLinks.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIdx((i) => (i + 1) % filteredLinks.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((i) => (i - 1 + filteredLinks.length) % filteredLinks.length);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const item = filteredLinks[selectedIdx];
        applyWikiLink(item.title, item.video_id);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setLinkQuery(null);
        return;
      }
    }

    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      skipBlurRef.current = true;
      onDone();
      return;
    }
    if ((e.metaKey || e.ctrlKey || e.shiftKey) && e.key === "Enter") {
      e.preventDefault();
      skipBlurRef.current = true;
      onAddBelow();
      return;
    }
    if (e.key === "Backspace" && value === "") {
      e.preventDefault();
      skipBlurRef.current = true;
      onDeleteEmpty();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const el = ref.current;
      if (!el) return;
      const start = el.selectionStart;
      const end = el.selectionEnd;

      // Heading & paragraph: Enter creates/splits a new block; Shift+Enter inserts newline inside the block.
      if (blockKind === "paragraph" || blockKind === "heading") {
        e.preventDefault();
        skipBlurRef.current = true;
        const before = value.slice(0, start);
        const after = value.slice(end);
        onSplitBlock(before, after);
        return;
      }

      // List / checklist / quote: Enter continues marker, or exits into a new block on an empty item line.
      if (blockKind === "list" || blockKind === "checklist" || blockKind === "quote" || blockKind === "callout") {
        const lineStart = value.lastIndexOf("\n", start - 1) + 1;
        const lineBeforeCaret = value.slice(lineStart, start);
        const emptyListMatch = lineBeforeCaret.match(/^\s*(?:[-*+]\s+\[[ xX]\]|[-*+]|\d+\.|>)\s*$/);
        if (emptyListMatch) {
          e.preventDefault();
          skipBlurRef.current = true;
          const before = value.slice(0, lineStart).replace(/\n$/, "");
          const after = value.slice(end);
          onSplitBlock(before, after);
          return;
        }
        const checklistMatch = lineBeforeCaret.match(/^(\s*[-*+]\s+\[)[ xX](\]\s*)/);
        if (checklistMatch) {
          e.preventDefault();
          const prefix = `\n${checklistMatch[1]} ${checklistMatch[2]}`;
          const next = value.slice(0, start) + prefix + value.slice(end);
          onChange(next);
          const caret = start + prefix.length;
          requestAnimationFrame(() => el.setSelectionRange(caret, caret));
          return;
        }
        const bulletMatch = lineBeforeCaret.match(/^(\s*[-*+]\s+)/);
        if (bulletMatch) {
          e.preventDefault();
          const prefix = `\n${bulletMatch[1]}`;
          const next = value.slice(0, start) + prefix + value.slice(end);
          onChange(next);
          const caret = start + prefix.length;
          requestAnimationFrame(() => el.setSelectionRange(caret, caret));
          return;
        }
        const numMatch = lineBeforeCaret.match(/^(\s*)(\d+)(\.\s+)/);
        if (numMatch) {
          e.preventDefault();
          const prefix = `\n${numMatch[1]}${Number.parseInt(numMatch[2], 10) + 1}${numMatch[3]}`;
          const next = value.slice(0, start) + prefix + value.slice(end);
          onChange(next);
          const caret = start + prefix.length;
          requestAnimationFrame(() => el.setSelectionRange(caret, caret));
          return;
        }
      }
      // Code & table: plain Enter inserts a newline normally (use Ctrl+Enter to jump to a new block).
    }
    if (e.key === "Tab") {
      e.preventDefault();
      const el = ref.current;
      if (!el) return;
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const next = value.slice(0, start) + "  " + value.slice(end);
      onChange(next);
      requestAnimationFrame(() => {
        el.setSelectionRange(start + 2, start + 2);
      });
    }
  };

  return (
    <div className="block-inline-editor">
      <textarea
        ref={ref}
        className="block-inline-textarea"
        value={value}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onBlur={(e) => {
          if (skipBlurRef.current) {
            skipBlurRef.current = false;
            return;
          }
          // Keep open when selecting an item inside the wiki-link popover.
          if (e.relatedTarget instanceof Element && e.relatedTarget.closest(".block-link-menu")) {
            return;
          }
          onDone();
        }}
        placeholder={
          placeholder ??
          (blockKind === "code" || blockKind === "table"
            ? "Edit Markdown… Shift+Enter for new block, Esc when done"
            : "Write Markdown… Shift+Enter or Enter for new block")
        }
        rows={1}
        spellCheck={false}
      />

      {linkQuery !== null && (
        <div className="slash-menu block-link-menu" role="listbox">
          <div className="slash-menu-label">Link to note</div>
          {filteredLinks.length === 0 ? (
            <button
              type="button"
              className="slash-item selected"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applyWikiLink(linkQuery.trim() || "New Note")}
            >
              <span className="slash-icon"><Link2 size={14} /></span>
              <span className="slash-text">
                <strong>Create [[{linkQuery.trim() || "New Note"}]]</strong>
                <small>Creates a new note when clicked</small>
              </span>
            </button>
          ) : (
            filteredLinks.map((item, idx) => (
              <button
                key={item.video_id}
                type="button"
                className={`slash-item ${idx === selectedIdx ? "selected" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => applyWikiLink(item.title, item.video_id)}
              >
                <span className="slash-icon">
                  {item.is_custom_note ? <FileText size={14} /> : <Youtube size={14} />}
                </span>
                <span className="slash-text">
                  <strong>{item.title}</strong>
                  <small>{item.is_custom_note ? "Markdown note" : "Video pack"}</small>
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
};

export const BlockCanvasEditor: React.FC<Props> = ({
  noteId,
  value,
  noteTitle = "",
  hideDuplicateTitle = false,
  isCustomNote = false,
  allItems = [],
  onChange,
  onNavigateNote,
  onCreateLinkedNote,
  onSaveShortcut
}) => {
  const [blocks, setBlocks] = useState<NoteBlock[]>(() => parseMarkdownBlocks(value));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingCaret, setEditingCaret] = useState<"start" | "end">("end");
  const [composerText, setComposerText] = useState("");
  const [openMenuBlockId, setOpenMenuBlockId] = useState<string | null>(null);
  const [pickerAfterIdx, setPickerAfterIdx] = useState<number | null>(null);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerSelectedIdx, setPickerSelectedIdx] = useState(0);
  const [activeModal, setActiveModal] = useState<{ kind: "table" | "code"; afterIdx: number } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; pos: "before" | "after" } | null>(null);
  const [isFileDragOver, setIsFileDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [statusError, setStatusError] = useState("");
  const [recording, setRecording] = useState(false);

  const blocksRef = useRef<NoteBlock[]>(blocks);
  blocksRef.current = blocks;
  const lastEmittedRef = useRef<string>(value);
  const pendingInsertIdxRef = useRef<number>(blocks.length - 1);
  const fileDragDepthRef = useRef(0);
  const editingIdRef = useRef<string | null>(editingId);
  editingIdRef.current = editingId;
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pickerInputRef = useRef<HTMLInputElement>(null);
  const voiceRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  // Sync only when value changes externally (switching notes/tabs, AI regen, returning from Source).
  useEffect(() => {
    if (value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;
    const parsed = parseMarkdownBlocks(value);
    blocksRef.current = parsed;
    setBlocks(parsed);
    setEditingId(null);
    setPickerAfterIdx(null);
    setComposerText("");
  }, [value]);

  useLayoutEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    const prevScrollY = window.scrollY;
    const scrollParent = el.closest(".doc-scroll, .notion-shell, main") as HTMLElement | null;
    const prevTop = scrollParent?.scrollTop ?? 0;

    el.style.height = "auto";
    el.style.height = `${Math.max(40, el.scrollHeight)}px`;

    if (scrollParent && scrollParent.scrollTop !== prevTop) {
      scrollParent.scrollTop = prevTop;
    }
    if (window.scrollY !== prevScrollY) {
      window.scrollTo({ top: prevScrollY, behavior: "instant" });
    }
  }, [composerText]);

  useEffect(() => {
    if (pickerAfterIdx !== null) {
      requestAnimationFrame(() => pickerInputRef.current?.focus({ preventScroll: true }));
    }
  }, [pickerAfterIdx]);

  useEffect(() => {
    return () => {
      const recorder = voiceRecorderRef.current;
      if (recorder) {
        recorder.onstop = null;
        recorder.ondataavailable = null;
        if (recorder.state !== "inactive") recorder.stop();
      }
      recordingStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const commitBlocks = (next: NoteBlock[]) => {
    blocksRef.current = next;
    setBlocks(next);
    const serialized = serializeMarkdownBlocks(next);
    lastEmittedRef.current = serialized;
    onChange(serialized);
  };

  const commitComposer = () => {
    const trimmed = composerText.replace(/\s+$/, "");
    if (!trimmed.trim()) return;
    const newBlocks = parseMarkdownBlocks(trimmed);
    const next = [...blocksRef.current, ...(newBlocks.length ? newBlocks : [createBlock(trimmed)])];
    setComposerText("");
    commitBlocks(next);
  };

  const insertBlocksAfter = (
    afterIdx: number,
    newBlocks: NoteBlock[],
    editFirst = false,
    caret: "start" | "end" = "end"
  ) => {
    if (newBlocks.length === 0) return;
    const curr = blocksRef.current;
    const insertAt = Math.max(0, Math.min(curr.length, afterIdx + 1));
    const next = [...curr.slice(0, insertAt), ...newBlocks, ...curr.slice(insertAt)];
    commitBlocks(next);
    if (editFirst) {
      setEditingCaret(caret);
      setEditingId(newBlocks[0].id);
    }
  };

  const splitBlockAt = (blockId: string, before: string, after: string) => {
    const curr = blocksRef.current;
    const idx = curr.findIndex((b) => b.id === blockId);
    if (idx < 0) return;
    const current = curr[idx];
    const newBlock = createBlock(after, after.trim() ? undefined : "paragraph");
    const next = [...curr];
    if (before.trim() === "") {
      // Remove empty left side (e.g. exiting an empty list item).
      next.splice(idx, 1, newBlock);
    } else {
      next[idx] = { ...current, markdown: before, kind: classifyBlock(before) };
      next.splice(idx + 1, 0, newBlock);
    }
    commitBlocks(next);
    setEditingCaret("start");
    setEditingId(newBlock.id);
  };

  const addBlockBelowFromEditor = (blockId: string, afterIdx: number) => {
    const curr = blocksRef.current;
    const target = curr.find((b) => b.id === blockId);
    const cleaned =
      target && target.markdown.trim() === ""
        ? curr.filter((b) => b.id !== blockId)
        : curr;
    const insertAt =
      target && target.markdown.trim() === ""
        ? Math.max(0, Math.min(cleaned.length, afterIdx))
        : Math.max(0, Math.min(cleaned.length, afterIdx + 1));
    const newBlock = createBlock("", "paragraph");
    const next = [...cleaned.slice(0, insertAt), newBlock, ...cleaned.slice(insertAt)];
    commitBlocks(next);
    setEditingCaret("start");
    setEditingId(newBlock.id);
  };

  const deleteEmptyAndFocusPrev = (blockId: string) => {
    const curr = blocksRef.current;
    const idx = curr.findIndex((b) => b.id === blockId);
    if (idx < 0) return;
    const prevEditable = [...curr.slice(0, idx)]
      .reverse()
      .find((b) => !isStandaloneRichBlock(b.kind));
    const next = curr.filter((b) => b.id !== blockId);
    commitBlocks(next);
    if (prevEditable) {
      setEditingCaret("end");
      setEditingId(prevEditable.id);
    } else {
      setEditingId(null);
      requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }));
    }
  };

  const updateBlockMarkdown = (id: string, markdown: string) => {
    const next = blocksRef.current.map((b) =>
      b.id === id ? { ...b, markdown, kind: classifyBlock(markdown) } : b
    );
    commitBlocks(next);
  };

  const finishEditingBlock = (id: string) => {
    setEditingId((curr) => (curr === id ? null : curr));
    const currBlocks = blocksRef.current;
    const target = currBlocks.find((b) => b.id === id);
    if (target && target.markdown.trim() === "") {
      commitBlocks(currBlocks.filter((b) => b.id !== id));
    }
  };

  const deleteBlock = (id: string) => {
    if (editingId === id) setEditingId(null);
    commitBlocks(blocks.filter((b) => b.id !== id));
  };

  const duplicateBlock = (idx: number) => {
    const src = blocks[idx];
    if (!src) return;
    const copy = createBlock(src.markdown, src.kind);
    const next = [...blocks.slice(0, idx + 1), copy, ...blocks.slice(idx + 1)];
    commitBlocks(next);
  };

  const moveBlock = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= blocks.length || fromIdx === toIdx) return;
    const next = [...blocks];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    commitBlocks(next);
  };

  const switchClockWidget = (block: NoteBlock) => {
    const widget = extractWidgetName(block.markdown);
    if (widget !== "clock1" && widget !== "clock2") return;
    const nextWidget = widget === "clock1" ? "clock2" : "clock1";
    updateBlockMarkdown(block.id, `{{widget:${nextWidget}}}`);
  };

  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      if (editingId !== null || pickerAfterIdx !== null || activeModal !== null) return;
      const target = e.target as HTMLElement | null;
      if (target && target !== document.body && target !== document.documentElement) {
        if (
          target.closest(
            "input, textarea, select, button, a, [contenteditable='true'], .modal-backdrop, .lightbox-backdrop, .table-fullscreen-backdrop, .sidebar"
          )
        ) {
          return;
        }
      }
      e.preventDefault();
      composerRef.current?.focus({ preventScroll: false });
    };
    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, [editingId, pickerAfterIdx, activeModal]);

  const handleBlockCheckbox = (blockId: string, occIdx: number, nextChecked: boolean) => {
    let seen = 0;
    const target = blocksRef.current.find((b) => b.id === blockId);
    if (!target) return;
    const updated = target.markdown.replace(/([-*+])\s+\[([ xX])\]/g, (full, marker: string) => {
      if (seen++ === occIdx) {
        return nextChecked ? `${marker} [x]` : `${marker} [ ]`;
      }
      return full;
    });
    if (updated !== target.markdown) {
      updateBlockMarkdown(blockId, updated);
    }
  };

  const filteredOptions = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    if (!q) return BLOCK_OPTIONS;
    return BLOCK_OPTIONS.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.description.toLowerCase().includes(q) ||
        opt.id.includes(q)
    );
  }, [pickerQuery]);

  const openPickerAfter = (afterIdx: number) => {
    setPickerAfterIdx(afterIdx);
    setPickerQuery("");
    setPickerSelectedIdx(0);
  };

  const handleLocalFiles = async (
    files: File[],
    kind: "photo" | "file" | "audio" | "voice" | "video" | "auto",
    afterIdx: number
  ) => {
    if (files.length === 0) return;
    setBusy(true);
    setStatusError("");
    setStatusMsg("");
    const warnings: string[] = [];
    const created: NoteBlock[] = [];

    try {
      for (const file of files) {
        if (kind === "auto" && isMarkdownFile(file)) {
          const text = await file.text();
          const parsed = parseMarkdownBlocks(text);
          if (parsed.length > 0) {
            created.push(...parsed);
          } else if (text.trim()) {
            created.push(createBlock(text.trim(), "paragraph"));
          }
          continue;
        }

        const detected = classifyNoteFile(file);
        const resolvedKind = kind === "auto" ? detected : kind;

        if (!resolvedKind) {
          throw new Error(
            `${file.name} is not supported. Drop PNG, JPG, GIF, WebP, PDF, CSV, XLS, XLSX, audio, video, or .md files.`
          );
        }

        const ext = getFileExtension(file);
        const treatAsVideo = resolvedKind === "video";
        const isLocalAudio = resolvedKind === "audio" || resolvedKind === "voice";

        if (file.size === 0 || (!treatAsVideo && file.size > MAX_LOCAL_FILE_BYTES)) {
          throw new Error(
            treatAsVideo
              ? `${file.name} is empty.`
              : `${file.name} must be a non-empty file under 50 MB.`
          );
        }

        if (
          (kind === "photo" && detected !== "photo") ||
          (kind === "video" && detected !== "video") ||
          (kind === "file" && detected !== "file") ||
          ((kind === "audio" || kind === "voice") && detected !== "audio")
        ) {
          throw new Error(
            kind === "photo"
              ? "Choose a PNG, JPG, GIF, or WebP image."
              : kind === "video"
                ? "Choose an MP4, WebM, MOV, M4V, MKV, or OGV video."
                : kind === "file"
                  ? "Choose a PDF, CSV, XLS, or XLSX file."
                  : "Choose a supported audio file (MP3, M4A, WAV, OGG, AAC, FLAC, Opus, WebM)."
          );
        }

        const label = file.name.replace(/[\r\n]/g, " ").replace(/[\\[\]]/g, "\\$&");
        setStatusMsg(treatAsVideo ? `Linking ${file.name}…` : `Saving ${file.name} on this device…`);

        if (treatAsVideo) {
          const saved = await saveLocalFile(noteId, file, "video");
          const encodedPath = saved.path.split("/").map(encodeURIComponent).join("/");
          const target = `justnotes-local-file:${encodedPath}?name=${encodeURIComponent(saved.name)}`;
          created.push(createBlock(`![Video: ${label}](${target})`, "media"));
          if (!saved.persisted) {
            warnings.push(`${file.name} linked for this session (too large to copy into browser storage).`);
          }
          continue;
        }

        if (isLocalAudio) {
          const saved = await saveLocalFile(noteId, file, "audio");
          const encodedPath = saved.path.split("/").map(encodeURIComponent).join("/");
          const target = `justnotes-local-audio:${encodedPath}?name=${encodeURIComponent(saved.name)}`;
          created.push(createBlock(`![Voice note: ${label}](${target})`, "media"));
          continue;
        }

        if (resolvedKind === "photo") {
          const saved = await saveLocalFile(noteId, file, "image");
          const encodedPath = saved.path.split("/").map(encodeURIComponent).join("/");
          const target = `justnotes-local-file:${encodedPath}?name=${encodeURIComponent(saved.name)}`;
          created.push(createBlock(`![${label}](${target})`, "media"));
          continue;
        }

        const saved = await saveLocalFile(noteId, file, "file");
        const encodedPath = saved.path.split("/").map(encodeURIComponent).join("/");
        const target = `justnotes-local-file:${encodedPath}?name=${encodeURIComponent(saved.name)}`;
        if (ext === "pdf" || file.type.toLowerCase() === "application/pdf") {
          created.push(createBlock(`![PDF: ${label}](${target})`, "media"));
        } else {
          const extracted = await extractLocalDocumentMarkdown(file, ext);
          const body = extracted.markdown.trim();
          created.push(createBlock(`### ${label}`, "heading"));
          if (body) {
            created.push(...parseMarkdownBlocks(body));
          } else {
            created.push(createBlock("_No readable rows were found in this file._", "paragraph"));
          }
          if (extracted.warning) warnings.push(`${file.name}: ${extracted.warning}`);
        }
      }

      if (created.length > 0) {
        insertBlocksAfter(afterIdx, created, false);
      }
      setStatusMsg(
        warnings.length ? warnings.join(" ") : "Saved on this device."
      );
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : "Could not add file.");
      setStatusMsg("");
    } finally {
      setBusy(false);
    }
  };

  const handleLocalFilesRef = useRef(handleLocalFiles);
  handleLocalFilesRef.current = handleLocalFiles;

  // Support Ctrl+V / Cmd+V pasting of screenshots and files even when focus is on the page body.
  useEffect(() => {
    const onWindowPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || activeModal !== null) return;
      const target = e.target;
      if (target instanceof Element) {
        if (target.closest(".block-canvas")) return; // handled by canvas onPaste
        if (
          target.closest(
            "input, textarea, select, [contenteditable='true'], .modal-backdrop, .sidebar"
          )
        ) {
          return;
        }
      }
      const files = extractClipboardFiles(e.clipboardData);
      if (files.length === 0) return;
      e.preventDefault();
      const activeIdx = editingIdRef.current
        ? blocksRef.current.findIndex((b) => b.id === editingIdRef.current)
        : -1;
      const insertAfter = activeIdx >= 0 ? activeIdx : blocksRef.current.length - 1;
      void handleLocalFilesRef.current(files, "auto", insertAfter);
    };
    window.addEventListener("paste", onWindowPaste);
    return () => window.removeEventListener("paste", onWindowPaste);
  }, [activeModal]);

  const handleCanvasPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const files = extractClipboardFiles(e.clipboardData);
    if (files.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.target;
    let insertAfter = blocksRef.current.length - 1;
    if (target instanceof Element) {
      const blockEl = target.closest("[data-block-id]");
      const blockId = blockEl?.getAttribute("data-block-id");
      if (blockId) {
        const idx = blocksRef.current.findIndex((b) => b.id === blockId);
        if (idx >= 0) insertAfter = idx;
      }
    }
    void handleLocalFiles(files, "auto", insertAfter);
  };

  const handlePasteFromButton = async () => {
    if (busy) return;
    setStatusError("");
    setStatusMsg("Reading clipboard…");
    try {
      const result = await readFromClipboardApi();
      if (result.unsupported) {
        setStatusMsg("");
        setStatusError("Clipboard button is unavailable here. Press Ctrl+V / Cmd+V to paste.");
        return;
      }
      if (result.files.length > 0) {
        await handleLocalFiles(result.files, "auto", blocksRef.current.length - 1);
        return;
      }
      if (result.text.trim()) {
        const newBlocks = parseMarkdownBlocks(result.text.replace(/\s+$/, ""));
        insertBlocksAfter(
          blocksRef.current.length - 1,
          newBlocks.length ? newBlocks : [createBlock(result.text)],
          false
        );
        setStatusMsg("Pasted text from clipboard.");
        return;
      }
      setStatusMsg("Clipboard is empty. Copy a screenshot or text, then paste.");
    } catch {
      setStatusMsg("");
      setStatusError("Clipboard access denied. Press Ctrl+V / Cmd+V (or long-press Paste) inside the note.");
    }
  };

  const handleCanvasDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (dragId || !isFileDragEvent(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    fileDragDepthRef.current += 1;
    setIsFileDragOver(true);
  };

  const handleCanvasDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (dragId || !isFileDragEvent(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
    if (!isFileDragOver) setIsFileDragOver(true);
  };

  const handleCanvasDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (dragId || !isFileDragEvent(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1);
    if (fileDragDepthRef.current === 0) {
      setIsFileDragOver(false);
      setDropTarget(null);
    }
  };

  const handleCanvasDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (dragId || !isFileDragEvent(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    fileDragDepthRef.current = 0;
    setIsFileDragOver(false);
    setDropTarget(null);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length === 0) return;
    void handleLocalFiles(files, "auto", blocksRef.current.length - 1);
  };

  const toggleVoiceRecording = async (afterIdx: number) => {
    const activeRecorder = voiceRecorderRef.current;
    if (activeRecorder?.state === "recording") {
      setStatusMsg("Saving voice note…");
      activeRecorder.stop();
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setStatusError("Voice recording is not supported by this browser.");
      return;
    }

    setStatusError("");
    setStatusMsg("Requesting microphone access…");
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordingStreamRef.current = stream;
      audioChunksRef.current = [];
      const preferredTypes = [
        "audio/webm;codecs=opus",
        "audio/mp4",
        "audio/ogg;codecs=opus",
        "audio/webm"
      ];
      const mimeType = preferredTypes.find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      voiceRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) audioChunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        setStatusError("Voice recording stopped unexpectedly.");
        setStatusMsg("");
        setRecording(false);
        stream?.getTracks().forEach((track) => track.stop());
        recordingStreamRef.current = null;
        voiceRecorderRef.current = null;
      };
      recorder.onstop = () => {
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || "audio/webm" });
        audioChunksRef.current = [];
        stream?.getTracks().forEach((track) => track.stop());
        recordingStreamRef.current = null;
        voiceRecorderRef.current = null;
        setRecording(false);
        if (blob.size === 0) {
          setStatusError("No audio was captured.");
          setStatusMsg("");
          return;
        }
        const recordedType = (blob.type || recorder.mimeType).toLowerCase();
        const ext = recordedType.includes("mp4")
          ? "m4a"
          : recordedType.includes("ogg")
            ? "ogg"
            : recordedType.includes("aac")
              ? "aac"
              : "webm";
        const file = new File([blob], `voice-note-${Date.now()}.${ext}`, {
          type: blob.type || recorder.mimeType
        });
        void handleLocalFiles([file], "voice", afterIdx);
      };

      recorder.start();
      setRecording(true);
      setStatusMsg("Recording… tap Stop when finished.");
    } catch (err) {
      stream?.getTracks().forEach((track) => track.stop());
      recordingStreamRef.current = null;
      voiceRecorderRef.current = null;
      setRecording(false);
      setStatusError(err instanceof Error ? `Microphone error: ${err.message}` : "Microphone access failed.");
      setStatusMsg("");
    }
  };

  const applyOption = (opt: BlockOption, afterIdx: number) => {
    setPickerAfterIdx(null);
    pendingInsertIdxRef.current = afterIdx;

    if (opt.modal) {
      setActiveModal({ kind: opt.modal, afterIdx });
      return;
    }
    if (opt.attachment === "voice") {
      void toggleVoiceRecording(afterIdx);
      return;
    }
    if (opt.attachment) {
      const ref =
        opt.attachment === "photo"
          ? photoInputRef.current
          : opt.attachment === "video"
            ? videoInputRef.current
            : opt.attachment === "audio"
              ? audioInputRef.current
              : fileInputRef.current;
      ref?.click();
      return;
    }
    if (opt.triggerLink) {
      insertBlocksAfter(afterIdx, [createBlock("[[", "paragraph")], true);
      return;
    }
    const md = opt.insert ?? "";
    insertBlocksAfter(afterIdx, [createBlock(md)], Boolean(opt.editAfter));
  };

  const handleDropOnBlock = (targetId: string) => {
    if (!dragId || !dropTarget || dragId === targetId) {
      setDragId(null);
      setDropTarget(null);
      return;
    }
    const fromIdx = blocks.findIndex((b) => b.id === dragId);
    const targetIdx = blocks.findIndex((b) => b.id === targetId);
    if (fromIdx < 0 || targetIdx < 0) {
      setDragId(null);
      setDropTarget(null);
      return;
    }
    let toIdx = dropTarget.pos === "after" ? targetIdx + 1 : targetIdx;
    if (fromIdx < toIdx) toIdx -= 1;
    moveBlock(fromIdx, toIdx);
    setDragId(null);
    setDropTarget(null);
  };

  const visibleBlocks = blocks.map((block, index) => ({ block, index })).filter(
    ({ block, index }) => !(hideDuplicateTitle && index === 0 && isDuplicateTitleBlock(block, noteTitle))
  );

  return (
    <div
      className={`block-canvas ${isFileDragOver ? "is-file-drag-over" : ""}`}
      onPaste={handleCanvasPaste}
      onDragEnter={handleCanvasDragEnter}
      onDragOver={handleCanvasDragOver}
      onDragLeave={handleCanvasDragLeave}
      onDrop={handleCanvasDrop}
    >
      {isFileDragOver && (
        <div className="editor-drop-banner" aria-hidden="true">
          <strong>Drop files to insert into this note</strong>
          <span>Images (PNG, JPG, GIF, WebP), PDF, CSV, Excel, audio, video, or .md</span>
        </div>
      )}
      {visibleBlocks.map(({ block, index }) => {
        const isEditing = editingId === block.id;
        const isRich = isStandaloneRichBlock(block.kind);
        const widgetName = block.kind === "widget" ? extractWidgetName(block.markdown) : null;
        const isClockSwitchable = widgetName === "clock1" || widgetName === "clock2";
        const isDragging = dragId === block.id;
        const dropClass =
          dropTarget?.id === block.id ? `drop-${dropTarget.pos}` : "";

        return (
          <React.Fragment key={block.id}>
            <div
              data-block-id={block.id}
              className={`block-item kind-${block.kind} ${isEditing ? "editing" : ""} ${openMenuBlockId === block.id ? "menu-open" : ""} ${isDragging ? "dragging" : ""} ${dropClass}`}
              onDragOver={(e) => {
                if (dragId && dragId !== block.id) {
                  e.preventDefault();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const pos = e.clientY > rect.top + rect.height / 2 ? "after" : "before";
                  if (dropTarget?.id !== block.id || dropTarget?.pos !== pos) {
                    setDropTarget({ id: block.id, pos });
                  }
                  return;
                }
                if (!dragId && isFileDragEvent(e.dataTransfer)) {
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = "copy";
                  const rect = e.currentTarget.getBoundingClientRect();
                  const pos = e.clientY > rect.top + rect.height / 2 ? "after" : "before";
                  if (dropTarget?.id !== block.id || dropTarget?.pos !== pos) {
                    setDropTarget({ id: block.id, pos });
                  }
                  if (!isFileDragOver) setIsFileDragOver(true);
                }
              }}
              onDragLeave={() => {
                if (dropTarget?.id === block.id) setDropTarget(null);
              }}
              onDrop={(e) => {
                if (dragId) {
                  e.preventDefault();
                  handleDropOnBlock(block.id);
                  return;
                }
                if (isFileDragEvent(e.dataTransfer)) {
                  e.preventDefault();
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  const pos = e.clientY > rect.top + rect.height / 2 ? "after" : "before";
                  const insertAfter = pos === "after" ? index : index - 1;
                  fileDragDepthRef.current = 0;
                  setIsFileDragOver(false);
                  setDropTarget(null);
                  const files = Array.from(e.dataTransfer.files ?? []);
                  if (files.length > 0) {
                    void handleLocalFiles(files, "auto", insertAfter);
                  }
                }
              }}
            >
              <div className="block-rail" aria-label="Block controls">
                <button
                  type="button"
                  className="block-ctrl-btn drag-handle"
                  draggable
                  onDragStart={(e) => {
                    setDragId(block.id);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", block.id);
                  }}
                  onDragEnd={() => {
                    setDragId(null);
                    setDropTarget(null);
                  }}
                  title="Drag to reorder"
                  aria-label="Drag to reorder block"
                >
                  <GripVertical size={14} />
                </button>
                <button
                  type="button"
                  className="block-ctrl-btn"
                  onClick={() => openPickerAfter(index)}
                  title="Add block below"
                  aria-label="Add block below"
                >
                  <Plus size={14} />
                </button>
              </div>

              <div
                className="block-content"
                onClick={(e) => {
                  if (isEditing || isRich) return;
                  if (isInteractiveTarget(e.target)) return;
                  setEditingCaret("end");
                  setEditingId(block.id);
                }}
              >
                {isEditing ? (
                  <InlineBlockTextarea
                    value={block.markdown}
                    blockKind={block.kind}
                    initialCaret={editingCaret}
                    onChange={(nextMd) => updateBlockMarkdown(block.id, nextMd)}
                    onDone={() => finishEditingBlock(block.id)}
                    onSplitBlock={(before, after) => splitBlockAt(block.id, before, after)}
                    onAddBelow={() => addBlockBelowFromEditor(block.id, index)}
                    onDeleteEmpty={() => deleteEmptyAndFocusPrev(block.id)}
                    onSaveShortcut={onSaveShortcut}
                    onOpenSlash={() => {
                      const currBlocks = blocksRef.current;
                      setEditingId(null);
                      const cleaned = currBlocks.filter((b) => !(b.id === block.id && !b.markdown.trim()));
                      if (cleaned.length !== currBlocks.length) {
                        commitBlocks(cleaned);
                        openPickerAfter(Math.max(-1, index - 1));
                      } else {
                        openPickerAfter(index);
                      }
                    }}
                    allItems={allItems}
                  />
                ) : (
                  <MarkdownRenderer
                    markdown={block.markdown}
                    videoId={noteId}
                    isCustomNote={isCustomNote}
                    allItems={allItems}
                    onNavigateNote={onNavigateNote}
                    onCreateLinkedNote={onCreateLinkedNote}
                    onToggleCheckbox={(occIdx, nextChecked) =>
                      handleBlockCheckbox(block.id, occIdx, nextChecked)
                    }
                  />
                )}
              </div>

              <button
                type="button"
                className="block-mobile-trigger"
                onClick={() =>
                  setOpenMenuBlockId((curr) => (curr === block.id ? null : block.id))
                }
                aria-label={openMenuBlockId === block.id ? "Hide block actions" : "Show block actions"}
              >
                {openMenuBlockId === block.id ? <X size={14} /> : <MoreHorizontal size={15} />}
              </button>

              <div className="block-actions" aria-label="Block actions">
                <button
                  type="button"
                  className="block-ctrl-btn block-mobile-add-btn"
                  onClick={() => {
                    setOpenMenuBlockId(null);
                    openPickerAfter(index);
                  }}
                  title="Add block below"
                  aria-label="Add block below"
                >
                  <Plus size={14} />
                </button>
                {isClockSwitchable && (
                  <button
                    type="button"
                    className="block-ctrl-btn"
                    onClick={() => switchClockWidget(block)}
                    title={`Switch to ${widgetName === "clock1" ? "wide" : "stacked"} OnePlus clock`}
                    aria-label="Switch clock style"
                  >
                    <RefreshCw size={13} />
                  </button>
                )}
                <button
                  type="button"
                  className="block-ctrl-btn"
                  onClick={() => moveBlock(index, index - 1)}
                  disabled={index === 0}
                  title="Move up"
                  aria-label="Move block up"
                >
                  <ChevronUp size={14} />
                </button>
                <button
                  type="button"
                  className="block-ctrl-btn"
                  onClick={() => moveBlock(index, index + 1)}
                  disabled={index === blocks.length - 1}
                  title="Move down"
                  aria-label="Move block down"
                >
                  <ChevronDown size={14} />
                </button>
                <button
                  type="button"
                  className="block-ctrl-btn"
                  onClick={() => duplicateBlock(index)}
                  title="Duplicate block"
                  aria-label="Duplicate block"
                >
                  <Copy size={13} />
                </button>
                <button
                  type="button"
                  className="block-ctrl-btn danger"
                  onClick={() => deleteBlock(block.id)}
                  title="Delete block"
                  aria-label="Delete block"
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>

            {pickerAfterIdx === index && (
              <div className="block-picker-card" role="listbox" aria-label="Insert block">
                <div className="block-picker-head">
                  <input
                    ref={pickerInputRef}
                    className="block-picker-search"
                    value={pickerQuery}
                    onChange={(e) => {
                      setPickerQuery(e.target.value);
                      setPickerSelectedIdx(0);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowDown" && filteredOptions.length > 0) {
                        e.preventDefault();
                        setPickerSelectedIdx((i) => (i + 1) % filteredOptions.length);
                      } else if (e.key === "ArrowUp" && filteredOptions.length > 0) {
                        e.preventDefault();
                        setPickerSelectedIdx((i) => (i - 1 + filteredOptions.length) % filteredOptions.length);
                      } else if (e.key === "Enter" && filteredOptions.length > 0) {
                        e.preventDefault();
                        applyOption(filteredOptions[pickerSelectedIdx], index);
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        setPickerAfterIdx(null);
                      }
                    }}
                    placeholder="Filter blocks (clock, audio, pdf, table…)"
                  />
                  <button
                    type="button"
                    className="block-ctrl-btn"
                    onClick={() => setPickerAfterIdx(null)}
                    aria-label="Close block picker"
                  >
                    <X size={14} />
                  </button>
                </div>
                <div className="block-picker-grid">
                  {filteredOptions.map((opt, optIdx) => (
                    <button
                      key={opt.id}
                      type="button"
                      className={`slash-item ${optIdx === pickerSelectedIdx ? "selected" : ""}`}
                      onMouseEnter={() => setPickerSelectedIdx(optIdx)}
                      onClick={() => applyOption(opt, index)}
                    >
                      <span className="slash-icon">{opt.icon}</span>
                      <span className="slash-text">
                        <strong>{opt.label}</strong>
                        <small>{opt.description}</small>
                      </span>
                    </button>
                  ))}
                  {filteredOptions.length === 0 && (
                    <p className="block-picker-empty">No matching blocks.</p>
                  )}
                </div>
              </div>
            )}
          </React.Fragment>
        );
      })}

      {/* Always-open default paragraph block ready to type or press '/' */}
      <div className="block-composer-row">
        <textarea
          ref={composerRef}
          className="block-composer-input"
          value={composerText}
          rows={1}
          spellCheck={false}
          placeholder="Start writing… Enter or Shift+Enter for new block, '/' for blocks"
          onChange={(e) => {
            const next = e.target.value;
            if (next === "/") {
              setComposerText("");
              openPickerAfter(blocksRef.current.length - 1);
              return;
            }
            setComposerText(next);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
              e.preventDefault();
              commitComposer();
              onSaveShortcut?.();
              return;
            }
            if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.altKey) {
              e.preventDefault();
              if (composerText.trim()) {
                commitComposer();
              } else {
                const newBlock = createBlock("", "paragraph");
                const next = [...blocksRef.current, newBlock];
                commitBlocks(next);
                setEditingCaret("start");
                setEditingId(newBlock.id);
              }
              return;
            }
            if (e.key === "Backspace" && composerText === "") {
              const prevEditable = [...blocksRef.current]
                .reverse()
                .find((b) => !isStandaloneRichBlock(b.kind));
              if (prevEditable) {
                e.preventDefault();
                setEditingCaret("end");
                setEditingId(prevEditable.id);
              }
            }
          }}
          onBlur={commitComposer}
        />
      </div>

      {/* Bottom picker when triggered from empty note or Add block button */}
      {pickerAfterIdx === -1 && (
        <div className="block-picker-card" role="listbox" aria-label="Insert block">
          <div className="block-picker-head">
            <input
              ref={pickerInputRef}
              className="block-picker-search"
              value={pickerQuery}
              onChange={(e) => {
                setPickerQuery(e.target.value);
                setPickerSelectedIdx(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" && filteredOptions.length > 0) {
                  e.preventDefault();
                  setPickerSelectedIdx((i) => (i + 1) % filteredOptions.length);
                } else if (e.key === "ArrowUp" && filteredOptions.length > 0) {
                  e.preventDefault();
                  setPickerSelectedIdx((i) => (i - 1 + filteredOptions.length) % filteredOptions.length);
                } else if (e.key === "Enter" && filteredOptions.length > 0) {
                  e.preventDefault();
                  applyOption(filteredOptions[pickerSelectedIdx], -1);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setPickerAfterIdx(null);
                }
              }}
              placeholder="Filter blocks (clock, audio, pdf, table…)"
            />
            <button
              type="button"
              className="block-ctrl-btn"
              onClick={() => setPickerAfterIdx(null)}
              aria-label="Close block picker"
            >
              <X size={14} />
            </button>
          </div>
          <div className="block-picker-grid">
            {filteredOptions.map((opt, optIdx) => (
              <button
                key={opt.id}
                type="button"
                className={`slash-item ${optIdx === pickerSelectedIdx ? "selected" : ""}`}
                onMouseEnter={() => setPickerSelectedIdx(optIdx)}
                onClick={() => applyOption(opt, -1)}
              >
                <span className="slash-icon">{opt.icon}</span>
                <span className="slash-text">
                  <strong>{opt.label}</strong>
                  <small>{opt.description}</small>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="block-canvas-footer">
        <button
          type="button"
          className="block-add-btn"
          onClick={() => openPickerAfter(blocks.length - 1)}
        >
          <Plus size={15} />
          Add block
        </button>

        <button
          type="button"
          className={`block-quick-btn ${recording ? "recording" : ""}`}
          disabled={busy && !recording}
          onClick={() => void toggleVoiceRecording(blocks.length - 1)}
          title={recording ? "Stop and save voice note" : "Record a voice note"}
        >
          {recording ? <Square size={13} /> : <Mic size={14} />}
          {recording ? "Stop" : "Voice"}
        </button>

        <button
          type="button"
          className="block-quick-btn"
          disabled={busy}
          onClick={() => {
            pendingInsertIdxRef.current = blocks.length - 1;
            photoInputRef.current?.click();
          }}
          title="Add local photo"
        >
          <ImagePlus size={14} />
          Photo
        </button>

        <button
          type="button"
          className="block-quick-btn"
          disabled={busy}
          onClick={() => {
            pendingInsertIdxRef.current = blocks.length - 1;
            videoInputRef.current?.click();
          }}
          title="Add local video"
        >
          <Film size={14} />
          Video
        </button>

        <button
          type="button"
          className="block-quick-btn"
          disabled={busy}
          onClick={() => {
            pendingInsertIdxRef.current = blocks.length - 1;
            fileInputRef.current?.click();
          }}
          title="Add local PDF, CSV, or Excel file"
        >
          <Paperclip size={14} />
          File
        </button>

        <button
          type="button"
          className="block-quick-btn"
          disabled={busy}
          onClick={() => void handlePasteFromButton()}
          title="Paste screenshot, image, or text from clipboard (Ctrl+V)"
        >
          <ClipboardPaste size={14} />
          Paste
        </button>

        <span
          className={`block-canvas-status ${statusError ? "error" : ""}`}
          role={statusError ? "alert" : "status"}
          aria-live="polite"
        >
          {busy ? statusMsg : statusError || statusMsg || "\u00A0"}
        </span>
      </div>

      {/* Hidden device file inputs */}
      <input
        ref={photoInputRef}
        type="file"
        accept={ACCEPT_IMAGES}
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          void handleLocalFiles(files, "photo", pendingInsertIdxRef.current);
        }}
      />
      <input
        ref={audioInputRef}
        type="file"
        accept={ACCEPT_AUDIO}
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          void handleLocalFiles(files, "audio", pendingInsertIdxRef.current);
        }}
      />
      <input
        ref={videoInputRef}
        type="file"
        accept={ACCEPT_VIDEO}
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          void handleLocalFiles(files, "video", pendingInsertIdxRef.current);
        }}
      />
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPT_DOCUMENTS}
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          void handleLocalFiles(files, "file", pendingInsertIdxRef.current);
        }}
      />

      {activeModal?.kind === "table" && (
        <TableBuilderModal
          onInsert={(md) => insertBlocksAfter(activeModal.afterIdx, [createBlock(md, "table")], false)}
          onClose={() => setActiveModal(null)}
        />
      )}
      {activeModal?.kind === "code" && (
        <CodeBlockModal
          onInsert={(md) => insertBlocksAfter(activeModal.afterIdx, [createBlock(md, "code")], false)}
          onClose={() => setActiveModal(null)}
        />
      )}
    </div>
  );
};
