import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  BatteryCharging,
  CheckSquare,
  ClipboardPaste,
  Clock,
  Code2,
  FileText,
  GitBranch,
  Heading1,
  Heading2,
  Heading3,
  Info,
  ImagePlus,
  Link2,
  List,
  ListOrdered,
  Mic,
  Minus,
  Paperclip,
  Quote,
  Square,
  Table2,
  Volume2,
  Youtube
} from "lucide-react";
import type { PackSummary } from "../types";
import { extractLocalDocumentMarkdown } from "../lib/localFileExtract";
import { saveLocalFile } from "../lib/localMediaStore";
import {
  ACCEPT_AUDIO,
  ACCEPT_DOCUMENTS,
  ACCEPT_IMAGES,
  classifyNoteFile,
  extractClipboardFiles,
  getFileExtension,
  isFileDragEvent,
  isMarkdownFile,
  readFromClipboardApi
} from "../lib/noteAttachments";
import { CodeBlockModal, TableBuilderModal } from "./BlockModals";

interface Props {
  noteId: string;
  value: string;
  onChange: (next: string) => void;
  allItems?: PackSummary[];
  onSaveShortcut?: () => void;
}

interface SlashCommand {
  id: string;
  label: string;
  description: string;
  icon: React.ReactNode;
  insert?: string;
  modal?: "table" | "code";
  triggerLink?: boolean;
  attachment?: "photo" | "file" | "audio";
}

const SLASH_COMMANDS: SlashCommand[] = [
  {
    id: "h1",
    label: "Heading 1",
    description: "Big colored heading",
    icon: <Heading1 size={15} />,
    insert: "# "
  },
  {
    id: "h2",
    label: "Heading 2",
    description: "Medium section heading",
    icon: <Heading2 size={15} />,
    insert: "## "
  },
  {
    id: "h3",
    label: "Heading 3",
    description: "Small sub-heading",
    icon: <Heading3 size={15} />,
    insert: "### "
  },
  {
    id: "bullet",
    label: "Bulleted list",
    description: "Simple bulleted item",
    icon: <List size={15} />,
    insert: "- "
  },
  {
    id: "numbered",
    label: "Numbered list",
    description: "Ordered list item",
    icon: <ListOrdered size={15} />,
    insert: "1. "
  },
  {
    id: "todo",
    label: "To-do checkbox",
    description: "Interactive task item",
    icon: <CheckSquare size={15} />,
    insert: "- [ ] "
  },
  {
    id: "link",
    label: "Link to note",
    description: "Insert [[wiki-link]] to another note",
    icon: <Link2 size={15} />,
    triggerLink: true
  },
  {
    id: "table",
    label: "Table",
    description: "Visual table builder",
    icon: <Table2 size={15} />,
    modal: "table"
  },
  {
    id: "code",
    label: "Code block",
    description: "Syntax block with copy button",
    icon: <Code2 size={15} />,
    modal: "code"
  },
  {
    id: "mermaid",
    label: "Mermaid flowchart",
    description: "Visual flowchart diagram rendered offline",
    icon: <GitBranch size={15} />,
    insert: "```mermaid\nflowchart TD\n  A[Start] -->|Next| B{Decision}\n  B -->|Yes| C[Done]\n  B -->|No| D[Retry]\n```\n"
  },
  {
    id: "photo",
    label: "Photo",
    description: "Add an image to this note",
    icon: <ImagePlus size={15} />,
    attachment: "photo"
  },
  {
    id: "file",
    label: "Import file",
    description: "Extract a PDF, CSV, or Excel file into this note",
    icon: <Paperclip size={15} />,
    attachment: "file"
  },
  {
    id: "callout",
    label: "Callout",
    description: "Highlighted Notion note box",
    icon: <Info size={15} />,
    insert: "> [!NOTE]\n> Write a key takeaway here.\n"
  },
  {
    id: "quote",
    label: "Quote",
    description: "Capture a quote",
    icon: <Quote size={15} />,
    insert: "> "
  },
  {
    id: "divider",
    label: "Divider",
    description: "Horizontal line",
    icon: <Minus size={15} />,
    insert: "\n---\n\n"
  },
  {
    id: "clock1",
    label: "Clock 1 (OnePlus Stacked)",
    description: "Medium OnePlus-style stacked clock (HH / MM)",
    icon: <Clock size={15} />,
    insert: "{{widget:clock1}}\n"
  },
  {
    id: "clock2",
    label: "Clock 2 (OnePlus Wide)",
    description: "Medium OnePlus-style wide clock (HH:MM)",
    icon: <Clock size={15} />,
    insert: "{{widget:clock2}}\n"
  },
  {
    id: "battery",
    label: "EV Battery",
    description: "Medium EV-style battery pack gauge",
    icon: <BatteryCharging size={15} />,
    insert: "{{widget:battery}}\n"
  },
  {
    id: "resource-pack",
    label: "Resource Pack",
    description: "CPU + RAM + Storage live dashboard ({{resource:pack}})",
    icon: <Activity size={15} />,
    insert: "{{resource:pack}}\n"
  },
  {
    id: "audio",
    label: "Audio file",
    description: "Attach audio stored locally on this device",
    icon: <Volume2 size={15} />,
    attachment: "audio"
  }
];

const MAX_LOCAL_FILE_BYTES = 50 * 1024 * 1024;

export const NotionEditor: React.FC<Props> = ({
  noteId,
  value,
  onChange,
  allItems = [],
  onSaveShortcut
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const voiceRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const fileDragDepthRef = useRef(0);
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashStartIdx, setSlashStartIdx] = useState<number>(0);
  const [linkQuery, setLinkQuery] = useState<string | null>(null);
  const [linkStartIdx, setLinkStartIdx] = useState<number>(0);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [activeModal, setActiveModal] = useState<"table" | "code" | null>(null);
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [attachmentError, setAttachmentError] = useState("");
  const [attachmentNotice, setAttachmentNotice] = useState("");
  const [voiceRecording, setVoiceRecording] = useState(false);
  const [isFileDragOver, setIsFileDragOver] = useState(false);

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

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const prevScrollY = window.scrollY;
    const scrollParent = textarea.closest(".doc-scroll, .notion-shell, main") as HTMLElement | null;
    const prevParentTop = scrollParent?.scrollTop ?? 0;

    textarea.style.height = "auto";
    const nextHeight = `${textarea.scrollHeight}px`;
    textarea.style.height = nextHeight;

    if (scrollParent && scrollParent.scrollTop !== prevParentTop) {
      scrollParent.scrollTop = prevParentTop;
    }
    if (window.scrollY !== prevScrollY) {
      window.scrollTo({ top: prevScrollY, behavior: "instant" });
    }
  }, [value]);

  const filteredCommands = useMemo(() => {
    if (slashQuery === null) return [];
    const q = slashQuery.trim().toLowerCase();
    if (!q) return SLASH_COMMANDS;
    return SLASH_COMMANDS.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        c.description.toLowerCase().includes(q) ||
        c.id.includes(q)
    );
  }, [slashQuery]);

  const filteredLinks = useMemo(() => {
    if (linkQuery === null) return [];
    const q = linkQuery.trim().toLowerCase();
    if (!q) return allItems;
    return allItems.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.video_id.toLowerCase().includes(q)
    );
  }, [linkQuery, allItems]);

  const insertAtCursor = (snippet: string, replaceFrom?: number) => {
    const el = textareaRef.current;
    if (!el) {
      onChange(value + (value.endsWith("\n") || !value ? "" : "\n") + snippet);
      return;
    }
    const start = replaceFrom !== undefined ? replaceFrom : el.selectionStart;
    const end = el.selectionEnd;
    const next = value.slice(0, start) + snippet + value.slice(end);
    onChange(next);
    const nextCaret = start + snippet.length;
    requestAnimationFrame(() => {
      el.focus({ preventScroll: true });
      el.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const applyCommand = (cmd: SlashCommand) => {
    const replaceStart = slashQuery !== null ? slashStartIdx : undefined;
    setSlashQuery(null);

    if (cmd.triggerLink) {
      insertAtCursor("[[", replaceStart);
      const startPos = replaceStart !== undefined ? replaceStart : (textareaRef.current?.selectionStart ?? value.length);
      setLinkStartIdx(startPos);
      setLinkQuery("");
      setSelectedIdx(0);
      return;
    }

    if (cmd.modal) {
      if (replaceStart !== undefined && textareaRef.current) {
        const end = textareaRef.current.selectionEnd;
        const cleaned = value.slice(0, replaceStart) + value.slice(end);
        onChange(cleaned);
        setSlashStartIdx(replaceStart);
      }
      setActiveModal(cmd.modal);
      return;
    }
    if (cmd.attachment) {
      if (replaceStart !== undefined && textareaRef.current) {
        const cleaned = value.slice(0, replaceStart) + value.slice(textareaRef.current.selectionEnd);
        onChange(cleaned);
      }
      const input =
        cmd.attachment === "photo"
          ? photoInputRef.current
          : cmd.attachment === "audio"
            ? audioInputRef.current
            : fileInputRef.current;
      input?.click();
      return;
    }
    if (cmd.insert) {
      insertAtCursor(cmd.insert, replaceStart);
    }
  };

  const insertAttachment = (markdown: string) => {
    const textarea = textareaRef.current;
    if (!textarea) {
      onChange(`${value}${value.trim() ? "\n\n" : ""}${markdown}\n`);
      return;
    }
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const prefix = before && !before.endsWith("\n\n") ? "\n\n" : "";
    const suffix = after && !after.startsWith("\n") ? "\n\n" : "\n";
    insertAtCursor(`${prefix}${markdown}${suffix}`);
  };

  const handleAttachmentFiles = async (
    files: File[],
    kind: "photo" | "file" | "voice" | "audio" | "video" | "auto"
  ) => {
    if (files.length === 0) return;
    setAttachmentBusy(true);
    setAttachmentError("");
    setAttachmentNotice("");
    const warnings: string[] = [];
    const snippets: string[] = [];

    try {
      for (const file of files) {
        if (kind === "auto" && isMarkdownFile(file)) {
          const text = await file.text();
          if (text.trim()) snippets.push(text.trim());
          continue;
        }

        const detected = classifyNoteFile(file);
        const resolvedKind = kind === "auto" ? detected : kind;
        if (!resolvedKind) {
          throw new Error(
            `${file.name} is not supported. Use PNG, JPG, GIF, WebP, PDF, CSV, XLS, XLSX, audio, video, or .md files.`
          );
        }

        const isLocalAudioKind = resolvedKind === "voice" || resolvedKind === "audio";
        const isVideo = resolvedKind === "video";

        if (file.size === 0 || (!isVideo && file.size > MAX_LOCAL_FILE_BYTES)) {
          throw new Error(
            isVideo
              ? `${file.name} is empty.`
              : `${file.name} must be a non-empty file under 50 MB.`
          );
        }
        const extension = getFileExtension(file);
        if (
          (kind === "photo" && detected !== "photo") ||
          (kind === "file" && detected !== "file") ||
          (kind === "video" && detected !== "video") ||
          ((kind === "voice" || kind === "audio") && detected !== "audio")
        ) {
          throw new Error(
            kind === "photo"
              ? "Choose a PNG, JPG, GIF, or WebP image."
              : kind === "file"
                ? "Choose a PDF, CSV, XLS, or XLSX file."
                : kind === "video"
                  ? "Choose an MP4, WebM, MOV, M4V, MKV, or OGV video."
                  : "Choose a supported audio file (MP3, M4A, WAV, OGG, WebM, AAC, FLAC, Opus)."
          );
        }

        setAttachmentNotice(
          isVideo ? `Linking ${file.name}...` : `Saving ${file.name} on this device...`
        );
        const label = file.name
          .replace(/[\r\n]/g, " ")
          .replace(/[\\[\]]/g, "\\$&");

        if (isVideo) {
          const saved = await saveLocalFile(noteId, file, "video");
          const encodedPath = saved.path.split("/").map(encodeURIComponent).join("/");
          const target = `justnotes-local-file:${encodedPath}?name=${encodeURIComponent(saved.name)}`;
          snippets.push(`![Video: ${label}](${target})`);
          if (!saved.persisted) {
            warnings.push(`${file.name}: linked for this session (too large for browser storage).`);
          }
          continue;
        }

        if (isLocalAudioKind) {
          const saved = await saveLocalFile(noteId, file, "audio");
          const encodedPath = saved.path.split("/").map(encodeURIComponent).join("/");
          const target = `justnotes-local-audio:${encodedPath}?name=${encodeURIComponent(saved.name)}`;
          snippets.push(`![Voice note: ${label}](${target})`);
          continue;
        }

        if (resolvedKind === "photo") {
          const saved = await saveLocalFile(noteId, file, "image");
          const encodedPath = saved.path.split("/").map(encodeURIComponent).join("/");
          const target = `justnotes-local-file:${encodedPath}?name=${encodeURIComponent(saved.name)}`;
          snippets.push(`![${label}](${target})`);
          continue;
        }

        // Document (CSV, XLSX, XLS, PDF): save original locally + extract CSV/XLSX preview client-side.
        const saved = await saveLocalFile(noteId, file, "file");
        const encodedPath = saved.path.split("/").map(encodeURIComponent).join("/");
        const target = `justnotes-local-file:${encodedPath}?name=${encodeURIComponent(saved.name)}`;
        const extracted = await extractLocalDocumentMarkdown(file, extension);
        const body = extracted.markdown.trim();
        const block =
          extension === "pdf" || file.type.toLowerCase() === "application/pdf"
            ? `### ${label}\n\n![PDF: ${label}](${target})`
            : `### ${label}\n\n${body || "_No readable text was found in this file._"}`;
        snippets.push(block);
        if (extracted.warning) warnings.push(`${file.name}: ${extracted.warning}`);
      }
      if (snippets.length > 0) {
        insertAttachment(snippets.join("\n\n"));
      }
      setAttachmentNotice(
        warnings.length
          ? warnings.join(" ")
          : "Saved on this device (path only stored in note)."
      );
    } catch (error) {
      setAttachmentError(error instanceof Error ? error.message : "Could not add attachment.");
      setAttachmentNotice("");
    } finally {
      setAttachmentBusy(false);
    }
  };

  const handleTextareaPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = extractClipboardFiles(e.clipboardData);
    if (files.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    void handleAttachmentFiles(files, "auto");
  };

  const handlePasteFromButton = async () => {
    if (attachmentBusy) return;
    setAttachmentError("");
    setAttachmentNotice("Reading clipboard...");
    try {
      const result = await readFromClipboardApi();
      if (result.unsupported) {
        setAttachmentNotice("");
        setAttachmentError("Clipboard button is unavailable here. Press Ctrl+V / Cmd+V to paste.");
        return;
      }
      if (result.files.length > 0) {
        await handleAttachmentFiles(result.files, "auto");
        return;
      }
      if (result.text) {
        insertAtCursor(result.text);
        setAttachmentNotice("Pasted text from clipboard.");
        return;
      }
      setAttachmentNotice("Clipboard is empty. Copy a screenshot or text, then paste.");
    } catch {
      setAttachmentNotice("");
      setAttachmentError("Clipboard access denied. Press Ctrl+V / Cmd+V inside the editor.");
    }
  };

  const handleShellDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isFileDragEvent(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    fileDragDepthRef.current += 1;
    setIsFileDragOver(true);
  };

  const handleShellDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isFileDragEvent(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
    if (!isFileDragOver) setIsFileDragOver(true);
  };

  const handleShellDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isFileDragEvent(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1);
    if (fileDragDepthRef.current === 0) {
      setIsFileDragOver(false);
    }
  };

  const handleShellDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!isFileDragEvent(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    fileDragDepthRef.current = 0;
    setIsFileDragOver(false);
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length === 0) return;
    void handleAttachmentFiles(files, "auto");
  };

  const startVoiceRecording = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setAttachmentError("Voice recording is not supported by this browser.");
      return;
    }

    setAttachmentError("");
    setAttachmentNotice("Requesting microphone access...");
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
        setAttachmentError("Voice recording stopped unexpectedly.");
        setAttachmentNotice("");
        setVoiceRecording(false);
        stream?.getTracks().forEach((track) => track.stop());
        recordingStreamRef.current = null;
        voiceRecorderRef.current = null;
      };
      recorder.onstop = () => {
        const recordedBlob = new Blob(audioChunksRef.current, {
          type: recorder.mimeType || "audio/webm"
        });
        audioChunksRef.current = [];
        stream?.getTracks().forEach((track) => track.stop());
        recordingStreamRef.current = null;
        voiceRecorderRef.current = null;
        setVoiceRecording(false);
        if (recordedBlob.size === 0) {
          setAttachmentError("No audio was captured. Please try recording again.");
          setAttachmentNotice("");
          return;
        }

        const recordedType = (recordedBlob.type || recorder.mimeType).toLowerCase();
        const extension = recordedType.includes("mp4")
          ? "m4a"
          : recordedType.includes("ogg")
            ? "ogg"
            : recordedType.includes("aac")
              ? "aac"
              : "webm";
        const file = new File([recordedBlob], `voice-note-${Date.now()}.${extension}`, {
          type: recordedBlob.type || recorder.mimeType
        });
        void handleAttachmentFiles([file], "voice");
      };
      recorder.start();
      setVoiceRecording(true);
      setAttachmentNotice("Recording... Select Stop when finished.");
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      recordingStreamRef.current = null;
      voiceRecorderRef.current = null;
      setVoiceRecording(false);
      setAttachmentError(
        error instanceof Error
          ? `Microphone access failed: ${error.message}`
          : "Microphone access failed."
      );
      setAttachmentNotice("");
    }
  };

  const toggleVoiceRecording = () => {
    const recorder = voiceRecorderRef.current;
    if (recorder?.state === "recording") {
      setAttachmentNotice("Saving voice note...");
      recorder.stop();
      return;
    }
    if (!attachmentBusy) void startVoiceRecording();
  };

  const handleFileInputChange = (
    event: React.ChangeEvent<HTMLInputElement>,
    kind: "photo" | "file" | "audio"
  ) => {
    const files = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    void handleAttachmentFiles(files, kind);
  };

  const applyWikiLink = (title: string, linkedVideoId?: string) => {
    const start = linkQuery !== null ? linkStartIdx : undefined;
    setLinkQuery(null);
    insertAtCursor(
      linkedVideoId ? `[[${linkedVideoId}|${title}]]` : `[[${title}]]`,
      start
    );
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const next = e.target.value;
    const caret = e.target.selectionStart;
    onChange(next);

    // 1. Detect `[[query` anywhere before caret for wiki-link autocomplete.
    const beforeAll = next.slice(0, caret);
    const linkMatch = beforeAll.match(/\[\[([^\]\n]*)$/);
    if (linkMatch) {
      setLinkQuery(linkMatch[1]);
      setLinkStartIdx(caret - linkMatch[0].length);
      setSlashQuery(null);
      setSelectedIdx(0);
      return;
    }
    setLinkQuery(null);

    // 2. Detect `/command` at start of current line.
    const lineStart = next.lastIndexOf("\n", caret - 1) + 1;
    const beforeCaret = next.slice(lineStart, caret);
    const slashMatch = beforeCaret.match(/^\/([a-z0-9]*)$/i);
    if (slashMatch) {
      setSlashQuery(slashMatch[1]);
      setSlashStartIdx(lineStart);
      setSelectedIdx(0);
    } else {
      setSlashQuery(null);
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

    if (slashQuery !== null && filteredCommands.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIdx((i) => (i + 1) % filteredCommands.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((i) => (i - 1 + filteredCommands.length) % filteredCommands.length);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        applyCommand(filteredCommands[selectedIdx]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setSlashQuery(null);
        return;
      }
    }

    if (e.key === "Tab") {
      e.preventDefault();
      insertAtCursor("  ");
    }
  };

  const toolbarButtons: { label: string; icon: React.ReactNode; cmd: SlashCommand }[] = [
    { label: "H1", icon: <Heading1 size={14} />, cmd: SLASH_COMMANDS[0] },
    { label: "H2", icon: <Heading2 size={14} />, cmd: SLASH_COMMANDS[1] },
    { label: "H3", icon: <Heading3 size={14} />, cmd: SLASH_COMMANDS[2] },
    { label: "List", icon: <List size={14} />, cmd: SLASH_COMMANDS[3] },
    { label: "Todo", icon: <CheckSquare size={14} />, cmd: SLASH_COMMANDS[5] },
    { label: "Link", icon: <Link2 size={14} />, cmd: SLASH_COMMANDS[6] },
    { label: "Table", icon: <Table2 size={14} />, cmd: SLASH_COMMANDS[7] },
    { label: "Code", icon: <Code2 size={14} />, cmd: SLASH_COMMANDS[8] },
    { label: "Photo", icon: <ImagePlus size={14} />, cmd: SLASH_COMMANDS[9] },
    { label: "File", icon: <Paperclip size={14} />, cmd: SLASH_COMMANDS[10] },
    { label: "Callout", icon: <Info size={14} />, cmd: SLASH_COMMANDS[11] },
    { label: "Line", icon: <Minus size={14} />, cmd: SLASH_COMMANDS[13] }
  ];

  return (
    <div
      className={`editor-shell ${isFileDragOver ? "is-file-drag-over" : ""}`}
      onDragEnter={handleShellDragEnter}
      onDragOver={handleShellDragOver}
      onDragLeave={handleShellDragLeave}
      onDrop={handleShellDrop}
    >
      {isFileDragOver && (
        <div className="editor-drop-banner" aria-hidden="true">
          <strong>Drop files to insert into this note</strong>
          <span>Images (PNG, JPG, GIF, WebP), PDF, CSV, Excel, audio, video, or .md</span>
        </div>
      )}
      <div className="editor-toolbar">
        {toolbarButtons.map((b, i) => (
          <React.Fragment key={b.cmd.id}>
            {(i === 3 || i === 5 || i === 8 || i === 10) && <span className="tb-divider" />}
            <button
              type="button"
              className="tb-btn"
              disabled={attachmentBusy && Boolean(b.cmd.attachment)}
              onClick={() => {
                setSlashQuery(null);
                setLinkQuery(null);
                if (b.cmd.triggerLink) {
                  const pos = textareaRef.current?.selectionStart ?? value.length;
                  insertAtCursor("[[");
                  setLinkStartIdx(pos);
                  setLinkQuery("");
                  setSelectedIdx(0);
                } else if (b.cmd.modal) {
                  setActiveModal(b.cmd.modal);
                } else if (b.cmd.attachment) {
                  const input =
                    b.cmd.attachment === "photo"
                      ? photoInputRef.current
                      : b.cmd.attachment === "audio"
                        ? audioInputRef.current
                        : fileInputRef.current;
                  input?.click();
                } else if (b.cmd.insert) {
                  insertAtCursor(b.cmd.insert);
                }
              }}
              title={b.cmd.description}
            >
              {b.icon}
              <span>{b.label}</span>
            </button>
          </React.Fragment>
        ))}
        <button
          type="button"
          className="tb-btn"
          disabled={attachmentBusy}
          onClick={() => void handlePasteFromButton()}
          title="Paste screenshot, image, or text from clipboard (Ctrl+V)"
        >
          <ClipboardPaste size={14} />
          <span>Paste</span>
        </button>
        <button
          type="button"
          className={`tb-btn ${voiceRecording ? "recording" : ""}`}
          disabled={attachmentBusy && !voiceRecording}
          onClick={toggleVoiceRecording}
          title={voiceRecording ? "Stop and save voice note" : "Record a voice note"}
        >
          {voiceRecording ? <Square size={14} /> : <Mic size={14} />}
          <span>{voiceRecording ? "Stop" : "Voice"}</span>
        </button>
      </div>

      {linkQuery !== null && (
        <div className="slash-menu" role="listbox">
          <div className="slash-menu-label">Link to note</div>
          {filteredLinks.length === 0 ? (
            <button
              type="button"
              className="slash-item selected"
              onClick={() => applyWikiLink(linkQuery.trim() || "New Note")}
            >
              <span className="slash-icon">
                <Link2 size={14} />
              </span>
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

      {slashQuery !== null && filteredCommands.length > 0 && (
        <div className="slash-menu" role="listbox">
          <div className="slash-menu-label">Insert block</div>
          {filteredCommands.map((cmd, idx) => (
            <button
              key={cmd.id}
              type="button"
              className={`slash-item ${idx === selectedIdx ? "selected" : ""}`}
              onMouseEnter={() => setSelectedIdx(idx)}
              onClick={() => applyCommand(cmd)}
            >
              <span className="slash-icon">{cmd.icon}</span>
              <span className="slash-text">
                <strong>{cmd.label}</strong>
                <small>{cmd.description}</small>
              </span>
            </button>
          ))}
        </div>
      )}

      <textarea
        ref={textareaRef}
        className="editor-textarea"
        value={value}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onPaste={handleTextareaPaste}
        placeholder="Type '/' for blocks, '[[' to link, paste a screenshot, or drop files..."
        spellCheck={false}
      />
      <input
        ref={photoInputRef}
        type="file"
        accept={ACCEPT_IMAGES}
        multiple
        hidden
        onChange={(event) => handleFileInputChange(event, "photo")}
      />
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPT_DOCUMENTS}
        multiple
        hidden
        onChange={(event) => handleFileInputChange(event, "file")}
      />
      <input
        ref={audioInputRef}
        type="file"
        accept={ACCEPT_AUDIO}
        multiple
        hidden
        onChange={(event) => handleFileInputChange(event, "audio")}
      />

      <div className="editor-hint">
        <span>
          <code>/</code> blocks · <code>[[</code> link note · <code>Ctrl+V</code> paste image · drop files
        </span>
        <span>
          <code>Ctrl+S</code> save
        </span>
      </div>
      <div
        className={`editor-attachment-status ${attachmentError ? "error" : ""}`}
        role={attachmentError ? "alert" : "status"}
        aria-live="polite"
      >
        {attachmentBusy
          ? attachmentNotice
          : attachmentError || attachmentNotice || "\u00A0"}
      </div>

      {activeModal === "table" && (
        <TableBuilderModal
          onInsert={(md) => insertAtCursor(`\n${md}\n`)}
          onClose={() => setActiveModal(null)}
        />
      )}

      {activeModal === "code" && (
        <CodeBlockModal
          onInsert={(md) => insertAtCursor(`\n${md}\n`)}
          onClose={() => setActiveModal(null)}
        />
      )}
    </div>
  );
};
