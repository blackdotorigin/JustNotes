import React, { useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { HighlightedCode } from "./MarkdownRenderer";
import { MermaidDiagram } from "./MermaidDiagram";

interface TableModalProps {
  onInsert: (markdown: string) => void;
  onClose: () => void;
}

export const TableBuilderModal: React.FC<TableModalProps> = ({ onInsert, onClose }) => {
  const [headers, setHeaders] = useState<string[]>(["Column 1", "Column 2", "Column 3"]);
  const [rows, setRows] = useState<string[][]>([
    ["", "", ""],
    ["", "", ""]
  ]);

  const addColumn = () => {
    setHeaders((h) => [...h, `Column ${h.length + 1}`]);
    setRows((r) => r.map((row) => [...row, ""]));
  };

  const removeColumn = () => {
    if (headers.length <= 1) return;
    setHeaders((h) => h.slice(0, -1));
    setRows((r) => r.map((row) => row.slice(0, -1)));
  };

  const addRow = () => {
    setRows((r) => [...r, Array(headers.length).fill("")]);
  };

  const removeRow = () => {
    if (rows.length <= 1) return;
    setRows((r) => r.slice(0, -1));
  };

  const updateHeader = (idx: number, val: string) => {
    setHeaders((h) => h.map((item, i) => (i === idx ? val : item)));
  };

  const updateCell = (rIdx: number, cIdx: number, val: string) => {
    setRows((r) =>
      r.map((row, i) => (i === rIdx ? row.map((cell, j) => (j === cIdx ? val : cell)) : row))
    );
  };

  const buildMarkdown = () => {
    const clean = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ").trim();
    const head = `| ${headers.map((h) => clean(h) || " ").join(" | ")} |`;
    const sep = `| ${headers.map(() => ":---").join(" | ")} |`;
    const body = rows.map((row) => `| ${row.map((c) => clean(c) || " ").join(" | ")} |`).join("\n");
    return `${head}\n${sep}\n${body}\n`;
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>Insert Table</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="tb-grid-controls">
            <button type="button" className="subtle-btn" onClick={addColumn}>
              <Plus size={13} /> Column
            </button>
            <button
              type="button"
              className="subtle-btn"
              onClick={removeColumn}
              disabled={headers.length <= 1}
            >
              <Trash2 size={13} /> Column
            </button>
            <button type="button" className="subtle-btn" onClick={addRow}>
              <Plus size={13} /> Row
            </button>
            <button
              type="button"
              className="subtle-btn"
              onClick={removeRow}
              disabled={rows.length <= 1}
            >
              <Trash2 size={13} /> Row
            </button>
          </div>
          <div className="tb-grid-scroll">
            <table className="tb-grid">
              <thead>
                <tr>
                  {headers.map((h, i) => (
                    <th key={i}>
                      <input
                        value={h}
                        onChange={(e) => updateHeader(i, e.target.value)}
                        placeholder={`Header ${i + 1}`}
                      />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {row.map((cell, cIdx) => (
                      <td key={cIdx}>
                        <input
                          value={cell}
                          onChange={(e) => updateCell(rIdx, cIdx, e.target.value)}
                          placeholder="..."
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="subtle-btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="accent-btn"
            onClick={() => {
              onInsert(buildMarkdown());
              onClose();
            }}
          >
            Insert Table
          </button>
        </div>
      </div>
    </div>
  );
};

interface CodeModalProps {
  onInsert: (markdown: string) => void;
  onClose: () => void;
}

const LANGUAGES = [
  "python",
  "rust",
  "typescript",
  "javascript",
  "java",
  "sql",
  "bash",
  "json",
  "go",
  "cpp",
  "html",
  "css",
  "mermaid",
  "text"
];

export const CodeBlockModal: React.FC<CodeModalProps> = ({ onInsert, onClose }) => {
  const [lang, setLang] = useState("python");
  const [code, setCode] = useState("");

  const handleInsert = () => {
    const body = code.replace(/\n$/, "");
    onInsert(`\`\`\`${lang}\n${body}\n\`\`\`\n`);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>Insert Code Block</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div className="field">
            <label htmlFor="code-lang-select">Language</label>
            <select
              id="code-lang-select"
              value={lang}
              onChange={(e) => setLang(e.target.value)}
            >
              {LANGUAGES.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="code-body-input">Code</label>
            <textarea
              id="code-body-input"
              rows={8}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="Paste or type your code here..."
              style={{ fontFamily: '"JetBrains Mono", ui-monospace, monospace', fontSize: "0.84rem" }}
              autoFocus
            />
          </div>
          {code.trim().length > 0 && (
            <div className="field">
              <label>Preview</label>
              {lang === "mermaid" ? (
                <MermaidDiagram code={code.replace(/\n$/, "")} compact />
              ) : (
                <div className="code-card code-modal-preview">
                  <div className="code-card-head">
                    <span className="code-lang">{lang}</span>
                  </div>
                  <pre className="code-card-pre">
                    <HighlightedCode language={lang} code={code.replace(/\n$/, "")} />
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>
        <div className="modal-foot">
          <button type="button" className="subtle-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="accent-btn" onClick={handleInsert}>
            Insert Code Block
          </button>
        </div>
      </div>
    </div>
  );
};
