import React, { useId, useMemo, useState } from "react";
import { Check, Code2, Copy, Eye } from "lucide-react";
import {
  layoutFlowchart,
  parseMermaidFlowchart,
  type LayoutNode
} from "../lib/mermaidFlowchart";
import { tokenizeCode } from "../lib/syntaxHighlight";

interface Props {
  code: string;
  compact?: boolean;
}

function renderNodeShape(node: LayoutNode): React.ReactNode {
  const { x, y, width: w, height: h, shape } = node;
  const cx = x + w / 2;
  const cy = y + h / 2;

  switch (shape) {
    case "round":
      return <rect x={x} y={y} width={w} height={h} rx={12} ry={12} className="mermaid-shape mermaid-shape-round" />;
    case "stadium":
      return <rect x={x} y={y} width={w} height={h} rx={h / 2} ry={h / 2} className="mermaid-shape mermaid-shape-stadium" />;
    case "circle":
      return <ellipse cx={cx} cy={cy} rx={w / 2} ry={h / 2} className="mermaid-shape mermaid-shape-circle" />;
    case "diamond": {
      const pts = `${cx},${y} ${x + w},${cy} ${cx},${y + h} ${x},${cy}`;
      return <polygon points={pts} className="mermaid-shape mermaid-shape-diamond" />;
    }
    case "hexagon": {
      const inset = Math.min(20, w * 0.16);
      const pts = `${x + inset},${y} ${x + w - inset},${y} ${x + w},${cy} ${x + w - inset},${y + h} ${x + inset},${y + h} ${x},${cy}`;
      return <polygon points={pts} className="mermaid-shape mermaid-shape-hexagon" />;
    }
    case "subroutine":
      return (
        <g>
          <rect x={x} y={y} width={w} height={h} rx={6} ry={6} className="mermaid-shape" />
          <line x1={x + 8} y1={y} x2={x + 8} y2={y + h} className="mermaid-shape-inner" />
          <line x1={x + w - 8} y1={y} x2={x + w - 8} y2={y + h} className="mermaid-shape-inner" />
        </g>
      );
    case "cylinder": {
      const ry = 8;
      const bodyPath = [
        `M ${x} ${y + ry}`,
        `A ${w / 2} ${ry} 0 0 1 ${x + w} ${y + ry}`,
        `L ${x + w} ${y + h - ry}`,
        `A ${w / 2} ${ry} 0 0 1 ${x} ${y + h - ry}`,
        "Z"
      ].join(" ");
      return (
        <g>
          <path d={bodyPath} className="mermaid-shape" />
          <ellipse cx={cx} cy={y + ry} rx={w / 2} ry={ry} className="mermaid-shape mermaid-shape-cap" />
        </g>
      );
    }
    case "flag": {
      const notch = 12;
      const pts = `${x},${y} ${x + w},${y} ${x + w - notch},${cy} ${x + w},${y + h} ${x},${y + h}`;
      return <polygon points={pts} className="mermaid-shape" />;
    }
    case "rect":
    default:
      return <rect x={x} y={y} width={w} height={h} rx={8} ry={8} className="mermaid-shape" />;
  }
}

export const MermaidDiagram: React.FC<Props> = ({ code, compact = false }) => {
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const rawId = useId();
  const markerId = `mermaid-arrow-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  const layout = useMemo(() => {
    const parsed = parseMermaidFlowchart(code);
    return parsed ? layoutFlowchart(parsed) : null;
  }, [code]);

  const tokens = useMemo(
    () => (showSource || !layout ? tokenizeCode(code, "mermaid") : []),
    [code, showSource, layout]
  );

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
    <div className={`code-card mermaid-card ${compact ? "compact" : ""}`}>
      <div className="code-card-head">
        <span className="code-lang">mermaid</span>
        <div className="mermaid-head-actions">
          {layout && (
            <button
              type="button"
              className="copy-mini-btn"
              onClick={() => setShowSource((prev) => !prev)}
              title={showSource ? "Show diagram" : "Show Mermaid source"}
            >
              {showSource ? <Eye size={13} /> : <Code2 size={13} />}
              {showSource ? "Diagram" : "Code"}
            </button>
          )}
          <button type="button" className="copy-mini-btn" onClick={handleCopy}>
            {copied ? <Check size={13} /> : <Copy size={13} />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>

      {!layout ? (
        <>
          <div className="mermaid-fallback-note">
            Showing Mermaid source (built-in renderer supports <code>flowchart</code> / <code>graph</code> diagrams).
          </div>
          <pre className="code-card-pre">
            <code className="language-mermaid">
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
          </pre>
        </>
      ) : showSource ? (
        <pre className="code-card-pre">
          <code className="language-mermaid">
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
        </pre>
      ) : (
        <div className="mermaid-canvas">
          <svg
            className="mermaid-svg"
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            width={layout.width}
            height={layout.height}
            role="img"
            aria-label="Mermaid flowchart diagram"
          >
            <defs>
              <marker
                id={markerId}
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.2 L 9 5 L 0 8.8 z" className="mermaid-arrow-head" />
              </marker>
            </defs>

            {/* Subgraphs */}
            {layout.subgraphs.map((sg) => (
              <g key={sg.id} className="mermaid-subgraph">
                <rect
                  x={sg.x}
                  y={sg.y}
                  width={sg.width}
                  height={sg.height}
                  rx={12}
                  ry={12}
                  className="mermaid-subgraph-box"
                />
                <text x={sg.x + 12} y={sg.y + 19} className="mermaid-subgraph-title">
                  {sg.title}
                </text>
              </g>
            ))}

            {/* Edges */}
            {layout.edges.map((edge, idx) => (
              <g key={`edge-${idx}`}>
                <path
                  d={edge.path}
                  fill="none"
                  className={`mermaid-edge mermaid-edge-${edge.style}`}
                  markerEnd={edge.hasArrow ? `url(#${markerId})` : undefined}
                />
                {edge.label && (() => {
                  const pillW = Math.max(30, edge.label.length * 7.1 + 16);
                  const pillH = 22;
                  return (
                    <g>
                      <rect
                        x={edge.labelX - pillW / 2}
                        y={edge.labelY - pillH / 2}
                        width={pillW}
                        height={pillH}
                        rx={11}
                        ry={11}
                        className="mermaid-edge-label-bg"
                      />
                      <text
                        x={edge.labelX}
                        y={edge.labelY}
                        textAnchor="middle"
                        dominantBaseline="central"
                        className="mermaid-edge-label"
                      >
                        {edge.label}
                      </text>
                    </g>
                  );
                })()}
              </g>
            ))}

            {/* Nodes */}
            {layout.nodes.map((node) => {
              const cx = node.x + node.width / 2;
              const cy =
                node.shape === "cylinder"
                  ? node.y + node.height / 2 + 4
                  : node.y + node.height / 2;
              const lineHeight = 18;
              const startY = cy - ((node.lines.length - 1) * lineHeight) / 2;

              return (
                <g key={node.id} className="mermaid-node">
                  {renderNodeShape(node)}
                  <text
                    x={cx}
                    textAnchor="middle"
                    dominantBaseline="central"
                    className="mermaid-node-text"
                  >
                    {node.lines.map((line, lIdx) => (
                      <tspan key={lIdx} x={cx} y={startY + lIdx * lineHeight}>
                        {line}
                      </tspan>
                    ))}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
};
