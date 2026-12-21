const MAX_OUTPUT_CHARS = 100_000;
const MAX_ROWS = 100;
const MAX_COLUMNS = 20;
const MAX_SHEETS = 20;
const MAX_CELL_CHARS = 500;
const MAX_XML_ENTRY_BYTES = 16 * 1024 * 1024;

export interface LocalExtractResult {
  markdown: string;
  warning?: string;
}

function escapeMarkdownCell(raw: string): string {
  const normalized = raw.replace(/\r\n|\r|\n/g, " ").replace(/\|/g, "\\|").trim();
  if (normalized.length > MAX_CELL_CHARS) {
    return `${normalized.slice(0, MAX_CELL_CHARS)}…`;
  }
  return normalized;
}

function formatTable(rows: string[][], truncatedInput: boolean): { md: string; truncated: boolean } {
  if (rows.length === 0) return { md: "", truncated: truncatedInput };

  const colCount = Math.min(
    MAX_COLUMNS,
    rows.reduce((max, r) => Math.max(max, r.length), 0)
  );
  if (colCount === 0) return { md: "", truncated: truncatedInput };

  let truncated = truncatedInput || rows.some((r) => r.length > MAX_COLUMNS);
  const header = Array.from({ length: colCount }, (_, i) => escapeMarkdownCell(rows[0][i] ?? ""));
  const sep = Array.from({ length: colCount }, () => "---");
  const lines = [`| ${header.join(" | ")} |`, `| ${sep.join(" | ")} |`];

  const dataRows = rows.slice(1);
  if (dataRows.length > MAX_ROWS) truncated = true;
  for (const row of dataRows.slice(0, MAX_ROWS)) {
    const cells = Array.from({ length: colCount }, (_, i) => escapeMarkdownCell(row[i] ?? ""));
    lines.push(`| ${cells.join(" | ")} |`);
  }

  return { md: lines.join("\n"), truncated };
}

function parseCsvRows(text: string): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let truncated = false;
  const maxStoredRows = MAX_ROWS + 2; // header + MAX_ROWS + 1 sentinel

  const pushField = () => {
    if (row.length < MAX_COLUMNS + 1) row.push(field);
    field = "";
  };

  const pushRow = () => {
    if (row.length === 1 && row[0] === "" && rows.length === 0) {
      row = [];
      return;
    }
    rows.push(row);
    row = [];
    if (rows.length >= maxStoredRows) {
      truncated = true;
    }
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      pushField();
    } else if (ch === "\n") {
      pushField();
      pushRow();
      if (truncated) break;
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      pushField();
      pushRow();
      if (truncated) break;
    } else {
      field += ch;
    }
  }

  if (!truncated && (field.length > 0 || row.length > 0)) {
    pushField();
    pushRow();
  }

  return { rows, truncated };
}

function extractCsv(text: string): LocalExtractResult {
  const cleaned = text.replace(/^\uFEFF/, "");
  const parsed = parseCsvRows(cleaned);
  const { md, truncated } = formatTable(parsed.rows, parsed.truncated);
  if (!md) {
    return {
      markdown: "",
      warning: "No readable rows were found in this CSV. The original file is saved locally."
    };
  }
  const output = finalizeOutput(md, truncated);
  return { markdown: output };
}

function finalizeOutput(md: string, truncated: boolean): string {
  const trimmed = md.trim();
  const overChars = trimmed.length > MAX_OUTPUT_CHARS;
  let out = overChars ? trimmed.slice(0, MAX_OUTPUT_CHARS) : trimmed;
  if (truncated || overChars) {
    out += "\n\n> Preview shortened. The original file is saved on this device.";
  }
  return out;
}

/* -------------------- Minimal zero-dependency XLSX reader -------------------- */

interface ZipEntry {
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function readZipCentralDirectory(bytes: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEocdOffset = Math.max(0, bytes.byteLength - 65_557);
  let eocdOffset = -1;

  for (let i = bytes.byteLength - 22; i >= minEocdOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Invalid XLSX archive (missing ZIP directory).");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  if (cdOffset === 0xffffffff) {
    throw new Error("ZIP64 spreadsheets are not supported for inline preview.");
  }

  const decoder = new TextDecoder("utf-8");
  const entries = new Map<string, ZipEntry>();
  let pos = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > bytes.byteLength || view.getUint32(pos, true) !== 0x02014b50) {
      break;
    }
    const flags = view.getUint16(pos + 8, true);
    const method = view.getUint16(pos + 10, true);
    const compressedSize = view.getUint32(pos + 20, true);
    const uncompressedSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localHeaderOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    if ((flags & 1) !== 0) continue; // skip encrypted entries
    entries.set(name, { method, compressedSize, uncompressedSize, localHeaderOffset });
  }

  return entries;
}

async function readZipEntryText(bytes: Uint8Array, entry: ZipEntry): Promise<string> {
  if (entry.uncompressedSize > MAX_XML_ENTRY_BYTES) {
    throw new Error("Spreadsheet XML is too large for inline preview.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const lh = entry.localHeaderOffset;
  if (lh + 30 > bytes.byteLength || view.getUint32(lh, true) !== 0x04034b50) {
    throw new Error("Invalid ZIP entry header.");
  }
  const nameLen = view.getUint16(lh + 26, true);
  const extraLen = view.getUint16(lh + 28, true);
  const dataStart = lh + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.byteLength) {
    throw new Error("Truncated ZIP entry.");
  }

  const slice = bytes.subarray(dataStart, dataEnd);
  let output: Uint8Array;
  if (entry.method === 0) {
    output = slice;
  } else if (entry.method === 8) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("This browser does not support inline XLSX preview.");
    }
    const stream = new Blob([new Uint8Array(slice)])
      .stream()
      .pipeThrough(new DecompressionStream("deflate-raw"));
    const buf = await new Response(stream).arrayBuffer();
    if (buf.byteLength > MAX_XML_ENTRY_BYTES) {
      throw new Error("Spreadsheet XML exceeded safe preview limit.");
    }
    output = new Uint8Array(buf);
  } else {
    throw new Error(`Unsupported ZIP compression method (${entry.method}).`);
  }

  return new TextDecoder("utf-8").decode(output);
}

function childrenByLocalName(parent: Element | Document, name: string): Element[] {
  const result: Element[] = [];
  const children = parent.children;
  for (let i = 0; i < children.length; i++) {
    const el = children[i];
    if (el.localName === name) result.push(el);
  }
  return result;
}

function firstDescendantByLocalName(parent: Element | Document, name: string): Element | null {
  const all = parent.getElementsByTagName("*");
  for (let i = 0; i < all.length; i++) {
    if (all[i].localName === name) return all[i];
  }
  return null;
}

function descendantsByLocalName(parent: Element | Document, name: string): Element[] {
  const result: Element[] = [];
  const all = parent.getElementsByTagName("*");
  for (let i = 0; i < all.length; i++) {
    if (all[i].localName === name) result.push(all[i]);
  }
  return result;
}

function columnLettersToIndex(cellRef: string): number {
  const letters = cellRef.match(/^[A-Za-z]+/)?.[0].toUpperCase() ?? "";
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function normalizeZipTarget(target: string): string {
  const cleaned = target.replace(/^\/+/, "");
  if (cleaned.startsWith("xl/")) return cleaned;
  return `xl/${cleaned}`;
}

async function extractXlsx(file: File): Promise<LocalExtractResult> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const entries = readZipCentralDirectory(bytes);
  const parser = new DOMParser();

  // Shared strings (optional)
  const sharedStrings: string[] = [];
  const ssEntry = entries.get("xl/sharedStrings.xml");
  if (ssEntry) {
    const ssXml = await readZipEntryText(bytes, ssEntry);
    const ssDoc = parser.parseFromString(ssXml, "application/xml");
    for (const si of descendantsByLocalName(ssDoc, "si")) {
      const text = descendantsByLocalName(si, "t")
        .map((t) => t.textContent ?? "")
        .join("");
      sharedStrings.push(text);
    }
  }

  // Relationships map (rId -> target path)
  const relsMap = new Map<string, string>();
  const relsEntry = entries.get("xl/_rels/workbook.xml.rels");
  if (relsEntry) {
    const relsXml = await readZipEntryText(bytes, relsEntry);
    const relsDoc = parser.parseFromString(relsXml, "application/xml");
    for (const rel of descendantsByLocalName(relsDoc, "Relationship")) {
      const id = rel.getAttribute("Id");
      const target = rel.getAttribute("Target");
      if (id && target) relsMap.set(id, normalizeZipTarget(target));
    }
  }

  // Workbook sheet list
  const wbEntry = entries.get("xl/workbook.xml");
  if (!wbEntry) {
    throw new Error("Invalid XLSX file (missing workbook.xml).");
  }
  const wbXml = await readZipEntryText(bytes, wbEntry);
  const wbDoc = parser.parseFromString(wbXml, "application/xml");
  const sheetEls = descendantsByLocalName(wbDoc, "sheet");

  const sections: string[] = [];
  let truncated = sheetEls.length > MAX_SHEETS;

  for (let s = 0; s < Math.min(sheetEls.length, MAX_SHEETS); s++) {
    const sheetEl = sheetEls[s];
    const sheetName = sheetEl.getAttribute("name") || `Sheet ${s + 1}`;
    const rid =
      sheetEl.getAttribute("r:id") ||
      sheetEl.getAttributeNS(
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
        "id"
      );
    const targetPath = (rid && relsMap.get(rid)) || `xl/worksheets/sheet${s + 1}.xml`;
    const sheetEntry = entries.get(targetPath);
    if (!sheetEntry) continue;

    const sheetXml = await readZipEntryText(bytes, sheetEntry);
    const sheetDoc = parser.parseFromString(sheetXml, "application/xml");
    const sheetData = firstDescendantByLocalName(sheetDoc, "sheetData");
    if (!sheetData) continue;

    const rowEls = childrenByLocalName(sheetData, "row");
    if (rowEls.length > MAX_ROWS + 1) truncated = true;

    const rows: string[][] = [];
    for (const rowEl of rowEls.slice(0, MAX_ROWS + 1)) {
      const rowCells: string[] = [];
      let fallbackCol = 0;
      for (const cEl of childrenByLocalName(rowEl, "c")) {
        const ref = cEl.getAttribute("r");
        const colIdx = ref ? columnLettersToIndex(ref) : fallbackCol;
        fallbackCol = colIdx + 1;
        if (colIdx >= MAX_COLUMNS) {
          truncated = true;
          continue;
        }
        const type = cEl.getAttribute("t") ?? "";
        let val = "";
        if (type === "inlineStr") {
          const isEl = firstDescendantByLocalName(cEl, "is");
          if (isEl) {
            val = descendantsByLocalName(isEl, "t")
              .map((t) => t.textContent ?? "")
              .join("");
          }
        } else {
          const vEl = firstDescendantByLocalName(cEl, "v");
          const raw = vEl?.textContent ?? "";
          if (type === "s") {
            const idx = Number.parseInt(raw, 10);
            val = Number.isFinite(idx) ? (sharedStrings[idx] ?? "") : "";
          } else if (type === "b") {
            val = raw === "1" ? "TRUE" : "FALSE";
          } else {
            val = raw;
          }
        }
        rowCells[colIdx] = val;
      }
      if (rowCells.some((cell) => (cell ?? "").trim().length > 0)) {
        rows.push(rowCells);
      }
    }

    const formatted = formatTable(rows, false);
    if (formatted.truncated) truncated = true;
    if (formatted.md) {
      sections.push(`#### ${sheetName}\n\n${formatted.md}`);
    }
  }

  if (sections.length === 0) {
    return {
      markdown: "",
      warning: "No readable cells were found in this workbook. The original file is saved locally."
    };
  }

  return { markdown: finalizeOutput(sections.join("\n\n"), truncated) };
}

/**
 * Extracts readable markdown preview purely on the client device.
 * CSV and XLSX are converted to Markdown tables locally; PDF and legacy XLS
 * are stored locally on the device without uploading to the server.
 */
export async function extractLocalDocumentMarkdown(
  file: File,
  extension: string
): Promise<LocalExtractResult> {
  try {
    if (extension === "csv") {
      return extractCsv(await file.text());
    }
    if (extension === "xlsx") {
      return await extractXlsx(file);
    }
    if (extension === "pdf") {
      return {
        markdown: "_PDF saved locally on this device._"
      };
    }
    if (extension === "xls") {
      return {
        markdown: "_Legacy .xls saved locally on this device (convert to .xlsx or .csv for inline table preview)._"
      };
    }
    return { markdown: "" };
  } catch (err) {
    return {
      markdown: "",
      warning:
        err instanceof Error
          ? `${err.message} The original file is saved locally.`
          : "Could not preview this file inline. The original file is saved locally."
    };
  }
}
