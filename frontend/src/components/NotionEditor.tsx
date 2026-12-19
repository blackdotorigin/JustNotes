import React, { useMemo, useRef, useState } from "react";
import {
  CheckSquare,
  Code2,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Info,
  Link2,
  List,
  ListOrdered,
  Minus,
  Quote,
  Table2,
  Youtube
} from "lucide-react";
import type { PackSummary } from "../types";
import { CodeBlockModal, TableBuilderModal } from "./BlockModals";

interface Props {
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
  }
];

export const NotionEditor: React.FC<Props> = ({
  value,
  onChange,
  allItems = [],
  onSaveShortcut
}) => {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [slashQuery, setSlashQuery] = useState<string | null>(null);
  const [slashStartIdx, setSlashStartIdx] = useState<number>(0);
  const [linkQuery, setLinkQuery] = useState<string | null>(null);
  const [linkStartIdx, setLinkStartIdx] = useState<number>(0);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [activeModal, setActiveModal] = useState<"table" | "code" | null>(null);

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
      el.focus();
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
    if (cmd.insert) {
      insertAtCursor(cmd.insert, replaceStart);
    }
  };

  const applyWikiLink = (title: string) => {
    const start = linkQuery !== null ? linkStartIdx : undefined;
    setLinkQuery(null);
    insertAtCursor(`[[${title}]]`, start);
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
        applyWikiLink(filteredLinks[selectedIdx].title);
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
    { label: "Callout", icon: <Info size={14} />, cmd: SLASH_COMMANDS[9] },
    { label: "Line", icon: <Minus size={14} />, cmd: SLASH_COMMANDS[11] }
  ];

  return (
    <div className="editor-shell">
      <div className="editor-toolbar">
        {toolbarButtons.map((b, i) => (
          <React.Fragment key={b.cmd.id}>
            {(i === 3 || i === 5 || i === 8) && <span className="tb-divider" />}
            <button
              type="button"
              className="tb-btn"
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
                onClick={() => applyWikiLink(item.title)}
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
        placeholder="Type '/' for blocks or '[[' to link another note..."
        spellCheck={false}
      />

      <div className="editor-hint">
        <span>
          <code>/</code> blocks · <code>[[</code> link note · <code>Tab</code> indent
        </span>
        <span>
          <code>Ctrl+S</code> save
        </span>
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
