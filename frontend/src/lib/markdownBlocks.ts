export type BlockKind =
  | "heading"
  | "code"
  | "table"
  | "callout"
  | "quote"
  | "list"
  | "checklist"
  | "divider"
  | "widget"
  | "media"
  | "paragraph";

export interface NoteBlock {
  id: string;
  markdown: string;
  kind: BlockKind;
}

let blockCounter = 0;

export function createBlockId(): string {
  blockCounter += 1;
  return `blk-${Date.now().toString(36)}-${blockCounter.toString(36)}`;
}

const FENCE_RE = /^\s*(```|~~~)/;
const DIVIDER_RE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const HEADING_RE = /^#{1,6}\s+/;
const QUOTE_RE = /^\s*>/;
const CALLOUT_RE = /^\s*>\s*\[!(NOTE|TIP|WARNING|CAUTION)\]/i;
const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/;
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+\.)\s+/;
const CHECKLIST_ITEM_RE = /^\s*[-*+]\s+\[[ xX]\]/;
const WIDGET_LINE_RE = /^\s*\{\{\s*(?:widget|resource)\s*:\s*([a-z0-9_-]+)\s*\}\}\s*$/i;
const MEDIA_LINE_RE = /^\s*!\[[^\]]*\]\([^)]+\)\s*$/;
const LEGACY_PDF_LINK_RE = /^\s*\[Open PDF:[^\]]*\]\(justnotes-local-file:[^)]+\)\s*$/i;

export function extractWidgetName(markdown: string): string | null {
  const match = markdown.match(/^\s*\{\{\s*(widget|resource)\s*:\s*([a-z0-9_-]+)\s*\}\}\s*$/i);
  if (!match) return null;
  const ns = match[1].toLowerCase();
  const id = match[2].toLowerCase();
  return ns === "resource" ? `resource:${id}` : id;
}

export function classifyBlock(markdown: string): BlockKind {
  const trimmed = markdown.trim();
  if (!trimmed) return "paragraph";
  if (WIDGET_LINE_RE.test(trimmed)) return "widget";
  if (MEDIA_LINE_RE.test(trimmed) || LEGACY_PDF_LINK_RE.test(trimmed)) return "media";
  if (DIVIDER_RE.test(trimmed)) return "divider";
  if (FENCE_RE.test(trimmed)) return "code";
  if (HEADING_RE.test(trimmed) && !trimmed.includes("\n")) return "heading";
  if (CALLOUT_RE.test(trimmed)) return "callout";
  if (QUOTE_RE.test(trimmed)) return "quote";
  const lines = trimmed.split("\n");
  if (lines.length >= 2 && lines[0].includes("|") && TABLE_SEP_RE.test(lines[1])) {
    return "table";
  }
  if (CHECKLIST_ITEM_RE.test(lines[0])) return "checklist";
  if (LIST_ITEM_RE.test(lines[0])) return "list";
  return "paragraph";
}

export function createBlock(markdown: string, kind?: BlockKind): NoteBlock {
  return {
    id: createBlockId(),
    markdown,
    kind: kind ?? classifyBlock(markdown)
  };
}

export function isStandaloneRichBlock(kind: BlockKind): boolean {
  return kind === "widget" || kind === "media" || kind === "divider";
}

function startsSpecialBlock(lines: string[], idx: number): boolean {
  const line = lines[idx];
  const next = lines[idx + 1];
  if (FENCE_RE.test(line)) return true;
  if (DIVIDER_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (QUOTE_RE.test(line)) return true;
  if (LIST_ITEM_RE.test(line)) return true;
  if (WIDGET_LINE_RE.test(line)) return true;
  if (MEDIA_LINE_RE.test(line)) return true;
  if (LEGACY_PDF_LINK_RE.test(line)) return true;
  if (next !== undefined && line.includes("|") && TABLE_SEP_RE.test(next)) return true;
  return false;
}

/** Splits Markdown into atomic visual blocks while keeping fences, tables, lists & callouts intact. */
export function parseMarkdownBlocks(raw: string): NoteBlock[] {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.trim()) return [];

  const lines = normalized.split("\n");
  const blocks: NoteBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    // Skip blank lines
    if (lines[i].trim() === "") {
      i++;
      continue;
    }

    const line = lines[i];

    // 1. Fenced code block
    const fenceMatch = line.match(FENCE_RE);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const start = i;
      i++;
      while (i < lines.length) {
        if (lines[i].trimStart().startsWith(marker)) {
          i++;
          break;
        }
        i++;
      }
      blocks.push(createBlock(lines.slice(start, i).join("\n"), "code"));
      continue;
    }

    // 2. Standalone widget token
    if (WIDGET_LINE_RE.test(line)) {
      blocks.push(createBlock(line.trim(), "widget"));
      i++;
      continue;
    }

    // 3. Standalone image / audio / PDF embed
    if (MEDIA_LINE_RE.test(line) || LEGACY_PDF_LINK_RE.test(line)) {
      blocks.push(createBlock(line.trim(), "media"));
      i++;
      continue;
    }

    // 4. Horizontal divider
    if (DIVIDER_RE.test(line)) {
      blocks.push(createBlock(line.trim(), "divider"));
      i++;
      continue;
    }

    // 5. Heading
    if (HEADING_RE.test(line)) {
      blocks.push(createBlock(line, "heading"));
      i++;
      continue;
    }

    // 6. Blockquote / Callout
    if (QUOTE_RE.test(line)) {
      const start = i;
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        i++;
      }
      const chunk = lines.slice(start, i).join("\n");
      blocks.push(createBlock(chunk, CALLOUT_RE.test(chunk) ? "callout" : "quote"));
      continue;
    }

    // 7. Table (header + separator + rows)
    if (i + 1 < lines.length && line.includes("|") && TABLE_SEP_RE.test(lines[i + 1])) {
      const start = i;
      i += 2;
      while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) {
        i++;
      }
      blocks.push(createBlock(lines.slice(start, i).join("\n"), "table"));
      continue;
    }

    // 8. List / Checklist
    if (LIST_ITEM_RE.test(line)) {
      const start = i;
      let hasChecklist = CHECKLIST_ITEM_RE.test(line);
      i++;
      while (i < lines.length && lines[i].trim() !== "") {
        if (LIST_ITEM_RE.test(lines[i])) {
          if (CHECKLIST_ITEM_RE.test(lines[i])) hasChecklist = true;
          i++;
          continue;
        }
        // Indented continuation line belongs to current list item
        if (/^\s{2,}\S/.test(lines[i])) {
          i++;
          continue;
        }
        break;
      }
      blocks.push(createBlock(lines.slice(start, i).join("\n"), hasChecklist ? "checklist" : "list"));
      continue;
    }

    // 9. Paragraph (until blank line or next special block)
    const start = i;
    i++;
    while (i < lines.length && lines[i].trim() !== "" && !startsSpecialBlock(lines, i)) {
      i++;
    }
    blocks.push(createBlock(lines.slice(start, i).join("\n"), "paragraph"));
  }

  return blocks;
}

/** Joins blocks back into clean Markdown text for PostgreSQL storage (`notes_md`). */
export function serializeMarkdownBlocks(blocks: NoteBlock[]): string {
  return blocks
    .map((b) => b.markdown.replace(/\s+$/, ""))
    .filter((md) => md.trim().length > 0)
    .join("\n\n");
}
