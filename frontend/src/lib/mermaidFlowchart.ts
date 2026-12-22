export type FlowchartDirection = "TD" | "TB" | "BT" | "LR" | "RL";

export type NodeShape =
  | "rect"
  | "round"
  | "stadium"
  | "subroutine"
  | "circle"
  | "diamond"
  | "hexagon"
  | "cylinder"
  | "flag";

export type EdgeStyle = "solid" | "dotted" | "thick";

export interface MermaidNode {
  id: string;
  label: string;
  shape: NodeShape;
  subgraphId?: string;
}

export interface MermaidEdge {
  from: string;
  to: string;
  label?: string;
  style: EdgeStyle;
  hasArrow: boolean;
}

export interface MermaidSubgraph {
  id: string;
  title: string;
  nodeIds: string[];
}

export interface ParsedFlowchart {
  direction: FlowchartDirection;
  nodes: MermaidNode[];
  edges: MermaidEdge[];
  subgraphs: MermaidSubgraph[];
}

export interface LayoutNode extends MermaidNode {
  x: number;
  y: number;
  width: number;
  height: number;
  lines: string[];
  layer: number;
}

export interface LayoutEdge extends MermaidEdge {
  path: string;
  labelX: number;
  labelY: number;
}

export interface LayoutSubgraph {
  id: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlowchartLayout {
  direction: FlowchartDirection;
  width: number;
  height: number;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  subgraphs: LayoutSubgraph[];
}

const HEADER_RE = /^(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)\s*;?\s*$/i;
const SUBGRAPH_RE = /^subgraph\s+(?:([A-Za-z0-9_-]+)\s*\[(.+?)\]|(.+?))\s*$/i;

function unquote(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function cleanLabel(raw: string): string {
  return unquote(raw)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/\\n/g, "\n")
    .trim();
}

function parseNodeToken(
  rawToken: string
): { id: string; label?: string; shape?: NodeShape } | null {
  const token = rawToken.trim();
  if (!token) return null;

  // Match id followed by one of Mermaid's standard shape delimiters (longest first)
  const patterns: [RegExp, NodeShape][] = [
    [/^([A-Za-z0-9_][A-Za-z0-9_-]*)\(\[([\s\S]*)\]\)$/, "stadium"],
    [/^([A-Za-z0-9_][A-Za-z0-9_-]*)\[\(([\s\S]*)\)\]$/, "cylinder"],
    [/^([A-Za-z0-9_][A-Za-z0-9_-]*)\[\[([\s\S]*)\]\]$/, "subroutine"],
    [/^([A-Za-z0-9_][A-Za-z0-9_-]*)\(\(([\s\S]*)\)\)$/, "circle"],
    [/^([A-Za-z0-9_][A-Za-z0-9_-]*)\{\{([\s\S]*)\}\}$/, "hexagon"],
    [/^([A-Za-z0-9_][A-Za-z0-9_-]*)\[([\s\S]*)\]$/, "rect"],
    [/^([A-Za-z0-9_][A-Za-z0-9_-]*)\(([\s\S]*)\)$/, "round"],
    [/^([A-Za-z0-9_][A-Za-z0-9_-]*)\{([\s\S]*)\}$/, "diamond"],
    [/^([A-Za-z0-9_][A-Za-z0-9_-]*)>([\s\S]*)\]$/, "flag"]
  ];

  for (const [re, shape] of patterns) {
    const m = token.match(re);
    if (m) {
      return { id: m[1], label: cleanLabel(m[2]), shape };
    }
  }

  // Bare node ID
  if (/^[A-Za-z0-9_][A-Za-z0-9_-]*$/.test(token)) {
    return { id: token };
  }

  return null;
}

interface ParsedConnector {
  style: EdgeStyle;
  hasArrow: boolean;
  label?: string;
  endIndex: number;
}

/** Scans from `start` for a Mermaid arrow/edge connector outside quotes/brackets. */
function matchConnectorAt(line: string, start: number): ParsedConnector | null {
  const rest = line.slice(start);

  // 1. Pipe-labeled connectors: -->|label|, -.->|label|, ==>|label|, ---|label|
  const pipeMatch = rest.match(
    /^(-\.+->|-\.+-|==+>|==+|--+>|---+)\s*\|([^|]*)\|/
  );
  if (pipeMatch) {
    const op = pipeMatch[1];
    return {
      style: op.includes(".") ? "dotted" : op.includes("=") ? "thick" : "solid",
      hasArrow: op.endsWith(">"),
      label: cleanLabel(pipeMatch[2]),
      endIndex: start + pipeMatch[0].length
    };
  }

  // 2. Inline-labeled connectors: -- label -->, -. label .->, == label ==>
  const inlineSolid = rest.match(/^--\s+(.+?)\s+(-->|---)/);
  if (inlineSolid) {
    return {
      style: "solid",
      hasArrow: inlineSolid[2].endsWith(">"),
      label: cleanLabel(inlineSolid[1]),
      endIndex: start + inlineSolid[0].length
    };
  }
  const inlineDotted = rest.match(/^-\.\s+(.+?)\s+(\.->|\.-)/);
  if (inlineDotted) {
    return {
      style: "dotted",
      hasArrow: inlineDotted[2].endsWith(">"),
      label: cleanLabel(inlineDotted[1]),
      endIndex: start + inlineDotted[0].length
    };
  }
  const inlineThick = rest.match(/^==\s+(.+?)\s+(==>|===)/);
  if (inlineThick) {
    return {
      style: "thick",
      hasArrow: inlineThick[2].endsWith(">"),
      label: cleanLabel(inlineThick[1]),
      endIndex: start + inlineThick[0].length
    };
  }

  // 3. Plain connectors: -->, ---, -.->, -.-, ==>, ===
  const plainMatch = rest.match(/^(-\.+->|-\.+-|==+>|==+|--+>|---+)/);
  if (plainMatch) {
    const op = plainMatch[1];
    return {
      style: op.includes(".") ? "dotted" : op.includes("=") ? "thick" : "solid",
      hasArrow: op.endsWith(">"),
      endIndex: start + plainMatch[0].length
    };
  }

  return null;
}

interface LineSegment {
  nodesRaw: string;
  connector?: ParsedConnector;
}

/** Splits a flowchart statement line into node-group segments connected by edges. */
function splitEdgeChain(line: string): LineSegment[] {
  const segments: LineSegment[] = [];
  let bufStart = 0;
  let i = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let inQuote: string | null = null;

  while (i < line.length) {
    const ch = line[i];

    if (inQuote) {
      if (ch === "\\" && i + 1 < line.length) {
        i += 2;
        continue;
      }
      if (ch === inQuote) inQuote = null;
      i++;
      continue;
    }

    if (ch === '"' || ch === "'") {
      inQuote = ch;
      i++;
      continue;
    }

    if (ch === "(") parenDepth++;
    else if (ch === ")" && parenDepth > 0) parenDepth--;
    else if (ch === "[") bracketDepth++;
    else if (ch === "]" && bracketDepth > 0) bracketDepth--;
    else if (ch === "{") braceDepth++;
    else if (ch === "}" && braceDepth > 0) braceDepth--;

    if (parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
      const conn = matchConnectorAt(line, i);
      if (conn) {
        const before = line.slice(bufStart, i).trim();
        if (before) {
          segments.push({ nodesRaw: before, connector: conn });
          i = conn.endIndex;
          bufStart = i;
          continue;
        }
      }
    }

    i++;
  }

  const tail = line.slice(bufStart).trim();
  if (tail) {
    segments.push({ nodesRaw: tail });
  }

  return segments;
}

/** Splits `A[x] & B[y]` outside brackets/quotes. */
function splitAmpersand(raw: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let quote: string | null = null;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === "\\" && i + 1 < raw.length) {
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "(") paren++;
    else if (ch === ")" && paren > 0) paren--;
    else if (ch === "[") bracket++;
    else if (ch === "]" && bracket > 0) bracket--;
    else if (ch === "{") brace++;
    else if (ch === "}" && brace > 0) brace--;
    else if (ch === "&" && paren === 0 && bracket === 0 && brace === 0) {
      const part = raw.slice(start, i).trim();
      if (part) parts.push(part);
      start = i + 1;
    }
  }

  const last = raw.slice(start).trim();
  if (last) parts.push(last);
  return parts;
}

/** Parses a Mermaid flowchart/graph definition. Returns null for unsupported syntax. */
export function parseMermaidFlowchart(source: string): ParsedFlowchart | null {
  const rawLines = source.replace(/\r\n/g, "\n").split("\n");
  let direction: FlowchartDirection | null = null;
  const nodeMap = new Map<string, MermaidNode>();
  const edges: MermaidEdge[] = [];
  const subgraphs: MermaidSubgraph[] = [];
  const subgraphStack: MermaidSubgraph[] = [];

  const ensureNode = (rawToken: string): MermaidNode | null => {
    const parsed = parseNodeToken(rawToken);
    if (!parsed) return null;

    const existing = nodeMap.get(parsed.id);
    if (existing) {
      if (parsed.label !== undefined) existing.label = parsed.label;
      if (parsed.shape !== undefined) existing.shape = parsed.shape;
      if (!existing.subgraphId && subgraphStack.length > 0) {
        existing.subgraphId = subgraphStack[subgraphStack.length - 1].id;
      }
    } else {
      const node: MermaidNode = {
        id: parsed.id,
        label: parsed.label ?? parsed.id,
        shape: parsed.shape ?? "rect",
        subgraphId: subgraphStack[subgraphStack.length - 1]?.id
      };
      nodeMap.set(parsed.id, node);
    }

    const activeSg = subgraphStack[subgraphStack.length - 1];
    if (activeSg && !activeSg.nodeIds.includes(parsed.id)) {
      activeSg.nodeIds.push(parsed.id);
    }

    return nodeMap.get(parsed.id) ?? null;
  };

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("%%")) continue;

    if (!direction) {
      const header = trimmed.match(HEADER_RE);
      if (!header) return null;
      direction = header[1].toUpperCase() as FlowchartDirection;
      continue;
    }

    // Ignore styling directives cleanly without failing the diagram.
    if (/^(?:classDef|class|style|linkStyle|click|accTitle|accDescr)\b/i.test(trimmed)) {
      continue;
    }

    if (/^end\s*;?$/i.test(trimmed)) {
      subgraphStack.pop();
      continue;
    }

    const sgMatch = trimmed.match(SUBGRAPH_RE);
    if (sgMatch) {
      const id = sgMatch[1] || `sg-${subgraphs.length + 1}`;
      const title = cleanLabel(sgMatch[2] || sgMatch[3] || id);
      const sg: MermaidSubgraph = { id, title, nodeIds: [] };
      subgraphs.push(sg);
      subgraphStack.push(sg);
      continue;
    }

    const statement = trimmed.replace(/;\s*$/, "");
    const segments = splitEdgeChain(statement);
    if (segments.length === 0) continue;

    const groupNodes: MermaidNode[][] = [];
    for (const seg of segments) {
      const group: MermaidNode[] = [];
      for (const token of splitAmpersand(seg.nodesRaw)) {
        const node = ensureNode(token);
        if (node) group.push(node);
      }
      groupNodes.push(group);
    }

    for (let s = 0; s < segments.length - 1; s++) {
      const conn = segments[s].connector;
      if (!conn) continue;
      for (const fromNode of groupNodes[s]) {
        for (const toNode of groupNodes[s + 1]) {
          edges.push({
            from: fromNode.id,
            to: toNode.id,
            label: conn.label,
            style: conn.style,
            hasArrow: conn.hasArrow
          });
        }
      }
    }
  }

  if (!direction || nodeMap.size === 0) return null;

  return {
    direction,
    nodes: Array.from(nodeMap.values()),
    edges,
    subgraphs: subgraphs.filter((sg) => sg.nodeIds.length > 0)
  };
}

function wrapLabel(text: string, maxChars = 22): string[] {
  const result: string[] = [];
  for (const para of text.split("\n")) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    if (trimmed.length <= maxChars) {
      result.push(trimmed);
      continue;
    }
    const words = trimmed.split(/\s+/);
    let line = "";
    for (const w of words) {
      if (!line) {
        line = w;
      } else if (line.length + 1 + w.length <= maxChars) {
        line += ` ${w}`;
      } else {
        result.push(line);
        line = w;
      }
    }
    if (line) result.push(line);
  }
  return result.length > 0 ? result : [""];
}

function measureNode(node: MermaidNode): { width: number; height: number; lines: string[] } {
  const lines = wrapLabel(node.label, node.shape === "diamond" ? 16 : 24);
  const longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
  const textW = Math.max(44, longest * 7.8);
  const textH = lines.length * 19;

  if (node.shape === "diamond") {
    const side = Math.max(92, textW + 44, textH + 44);
    return { width: Math.round(side * 1.28), height: Math.round(side * 0.88), lines };
  }
  if (node.shape === "circle") {
    const d = Math.max(66, Math.hypot(textW, textH) + 26);
    return { width: Math.round(d), height: Math.round(d), lines };
  }
  if (node.shape === "stadium") {
    return { width: Math.round(textW + 42), height: Math.max(42, Math.round(textH + 22)), lines };
  }
  if (node.shape === "hexagon") {
    return { width: Math.round(textW + 52), height: Math.max(44, Math.round(textH + 22)), lines };
  }
  if (node.shape === "cylinder") {
    return { width: Math.round(textW + 38), height: Math.max(52, Math.round(textH + 34)), lines };
  }
  return { width: Math.round(textW + 34), height: Math.max(42, Math.round(textH + 22)), lines };
}

/** Computes a clean layered SVG layout for a parsed Mermaid flowchart. */
export function layoutFlowchart(parsed: ParsedFlowchart): FlowchartLayout {
  const isHorizontal = parsed.direction === "LR" || parsed.direction === "RL";
  const isReversed = parsed.direction === "BT" || parsed.direction === "RL";

  const nodeIds = parsed.nodes.map((n) => n.id);
  const outAdj = new Map<string, string[]>();
  const inAdj = new Map<string, string[]>();
  for (const id of nodeIds) {
    outAdj.set(id, []);
    inAdj.set(id, []);
  }
  for (const e of parsed.edges) {
    if (e.from !== e.to) {
      outAdj.get(e.from)?.push(e.to);
      inAdj.get(e.to)?.push(e.from);
    }
  }

  // Detect back-edges so cyclic graphs never loop forever.
  const backEdges = new Set<string>();
  const state = new Map<string, 0 | 1 | 2>(); // 0 unvisited, 1 visiting, 2 done
  const dfs = (u: string) => {
    state.set(u, 1);
    for (const v of outAdj.get(u) ?? []) {
      const st = state.get(v) ?? 0;
      if (st === 1) {
        backEdges.add(`${u}->${v}`);
      } else if (st === 0) {
        dfs(v);
      }
    }
    state.set(u, 2);
  };
  for (const id of nodeIds) {
    if ((state.get(id) ?? 0) === 0) dfs(id);
  }

  // Longest-path layering on DAG (ignoring back-edges).
  const layerMap = new Map<string, number>();
  const computeLayer = (u: string): number => {
    const cached = layerMap.get(u);
    if (cached !== undefined) return cached;
    let maxParent = -1;
    for (const p of inAdj.get(u) ?? []) {
      if (backEdges.has(`${p}->${u}`)) continue;
      maxParent = Math.max(maxParent, computeLayer(p));
    }
    const layer = maxParent + 1;
    layerMap.set(u, layer);
    return layer;
  };
  for (const id of nodeIds) computeLayer(id);

  let maxLayer = 0;
  for (const l of layerMap.values()) maxLayer = Math.max(maxLayer, l);

  const layers: string[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const id of nodeIds) {
    layers[layerMap.get(id) ?? 0].push(id);
  }

  // Order nodes within each layer using parent barycenter (reduces edge crossings).
  const posInLayer = new Map<string, number>();
  layers[0].forEach((id, idx) => posInLayer.set(id, idx));

  for (let l = 1; l <= maxLayer; l++) {
    layers[l].sort((a, b) => {
      const avgParent = (id: string) => {
        const parents = (inAdj.get(id) ?? []).filter((p) => (layerMap.get(p) ?? 0) < l);
        if (parents.length === 0) return Number.MAX_SAFE_INTEGER;
        return parents.reduce((sum, p) => sum + (posInLayer.get(p) ?? 0), 0) / parents.length;
      };
      const diff = avgParent(a) - avgParent(b);
      if (diff !== 0) return diff;
      return nodeIds.indexOf(a) - nodeIds.indexOf(b);
    });
    layers[l].forEach((id, idx) => posInLayer.set(id, idx));
  }

  // Measure every node.
  const metrics = new Map<string, { width: number; height: number; lines: string[] }>();
  for (const node of parsed.nodes) {
    metrics.set(node.id, measureNode(node));
  }

  const PAD = 32;
  const LAYER_GAP = isHorizontal ? 86 : 74;
  const SIBLING_GAP = isHorizontal ? 34 : 38;

  // Size each layer along primary (depth) and secondary (breadth) axes.
  const layerDepths = layers.map((group) =>
    group.reduce((max, id) => {
      const m = metrics.get(id)!;
      return Math.max(max, isHorizontal ? m.width : m.height);
    }, 0)
  );
  const layerBreadths = layers.map((group) => {
    const sum = group.reduce((acc, id) => {
      const m = metrics.get(id)!;
      return acc + (isHorizontal ? m.height : m.width);
    }, 0);
    return sum + Math.max(0, group.length - 1) * SIBLING_GAP;
  });

  const totalBreadth = layerBreadths.reduce((m, b) => Math.max(m, b), 0);
  const totalDepth =
    layerDepths.reduce((a, b) => a + b, 0) + Math.max(0, layers.length - 1) * LAYER_GAP;

  const width = Math.round((isHorizontal ? totalDepth : totalBreadth) + PAD * 2);
  const height = Math.round((isHorizontal ? totalBreadth : totalDepth) + PAD * 2);

  const layoutNodeMap = new Map<string, LayoutNode>();
  const nodeById = new Map(parsed.nodes.map((n) => [n.id, n]));

  let cursorDepth = PAD;
  for (let l = 0; l < layers.length; l++) {
    const layerIdx = isReversed ? layers.length - 1 - l : l;
    const group = layers[layerIdx];
    const depth = layerDepths[layerIdx];
    const breadth = layerBreadths[layerIdx];
    let cursorBreadth = PAD + (totalBreadth - breadth) / 2;

    for (const id of group) {
      const m = metrics.get(id)!;
      const node = nodeById.get(id)!;
      const nDepth = isHorizontal ? m.width : m.height;
      const nBreadth = isHorizontal ? m.height : m.width;

      const x = isHorizontal
        ? cursorDepth + (depth - nDepth) / 2
        : cursorBreadth;
      const y = isHorizontal
        ? cursorBreadth
        : cursorDepth + (depth - nDepth) / 2;

      layoutNodeMap.set(id, {
        ...node,
        x: Math.round(x),
        y: Math.round(y),
        width: m.width,
        height: m.height,
        lines: m.lines,
        layer: layerIdx
      });

      cursorBreadth += nBreadth + SIBLING_GAP;
    }

    cursorDepth += depth + LAYER_GAP;
  }

  // Compute subgraph bounding boxes.
  const subgraphs: LayoutSubgraph[] = [];
  for (const sg of parsed.subgraphs) {
    const members = sg.nodeIds
      .map((id) => layoutNodeMap.get(id))
      .filter((n): n is LayoutNode => Boolean(n));
    if (members.length === 0) continue;
    const minX = Math.min(...members.map((n) => n.x)) - 18;
    const minY = Math.min(...members.map((n) => n.y)) - 34;
    const maxX = Math.max(...members.map((n) => n.x + n.width)) + 18;
    const maxY = Math.max(...members.map((n) => n.y + n.height)) + 18;
    subgraphs.push({
      id: sg.id,
      title: sg.title,
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY
    });
  }

  // Compute smooth Bézier edge paths + midpoint label positions.
  const edges: LayoutEdge[] = [];
  for (const edge of parsed.edges) {
    const from = layoutNodeMap.get(edge.from);
    const to = layoutNodeMap.get(edge.to);
    if (!from || !to) continue;

    if (from.id === to.id) {
      const sx = from.x + from.width;
      const sy = from.y + from.height * 0.35;
      const ex = from.x + from.width;
      const ey = from.y + from.height * 0.65;
      const path = `M ${sx} ${sy} C ${sx + 44} ${sy - 20}, ${ex + 44} ${ey + 20}, ${ex} ${ey}`;
      edges.push({ ...edge, path, labelX: sx + 44, labelY: from.y + from.height / 2 });
      continue;
    }

    const fromCx = from.x + from.width / 2;
    const fromCy = from.y + from.height / 2;
    const toCx = to.x + to.width / 2;
    const toCy = to.y + to.height / 2;

    let sx: number;
    let sy: number;
    let ex: number;
    let ey: number;
    let path: string;
    let labelX: number;
    let labelY: number;

    if (isHorizontal) {
      const forward = isReversed ? toCx <= fromCx : toCx >= fromCx;
      sx = forward ? (isReversed ? from.x : from.x + from.width) : isReversed ? from.x + from.width : from.x;
      sy = fromCy;
      ex = forward ? (isReversed ? to.x + to.width : to.x) : isReversed ? to.x : to.x + to.width;
      ey = toCy;
      const dx = Math.max(36, Math.abs(ex - sx) * 0.5);
      const c1x = sx + (sx <= ex ? dx : -dx);
      const c2x = ex + (ex >= sx ? -dx : dx);
      if (!forward && Math.abs(fromCy - toCy) < 20) {
        const arcY = Math.min(from.y, to.y) - 38;
        path = `M ${sx} ${sy} C ${sx} ${arcY}, ${ex} ${arcY}, ${ex} ${ey}`;
        labelX = (sx + ex) / 2;
        labelY = arcY - 6;
      } else {
        path = `M ${sx} ${sy} C ${c1x} ${sy}, ${c2x} ${ey}, ${ex} ${ey}`;
        labelX = 0.125 * sx + 0.375 * c1x + 0.375 * c2x + 0.125 * ex;
        labelY = (sy + ey) / 2;
      }
    } else {
      const forward = isReversed ? toCy <= fromCy : toCy >= fromCy;
      sx = fromCx;
      sy = forward ? (isReversed ? from.y : from.y + from.height) : isReversed ? from.y + from.height : from.y;
      ex = toCx;
      ey = forward ? (isReversed ? to.y + to.height : to.y) : isReversed ? to.y : to.y + to.height;
      const dy = Math.max(34, Math.abs(ey - sy) * 0.5);
      const c1y = sy + (sy <= ey ? dy : -dy);
      const c2y = ey + (ey >= sy ? -dy : dy);
      if (!forward) {
        const sideX = Math.max(from.x + from.width, to.x + to.width) + 46;
        path = `M ${from.x + from.width} ${fromCy} C ${sideX} ${fromCy}, ${sideX} ${toCy}, ${to.x + to.width} ${toCy}`;
        labelX = sideX - 4;
        labelY = (fromCy + toCy) / 2;
      } else {
        path = `M ${sx} ${sy} C ${sx} ${c1y}, ${ex} ${c2y}, ${ex} ${ey}`;
        labelX = (sx + ex) / 2;
        labelY = 0.125 * sy + 0.375 * c1y + 0.375 * c2y + 0.125 * ey;
      }
    }

    edges.push({ ...edge, path, labelX, labelY });
  }

  // Expand canvas bounds if any subgraph header or side-loop curve extends beyond padding.
  let minX = 0;
  let minY = 0;
  let maxX = width;
  let maxY = height;
  for (const sg of subgraphs) {
    minX = Math.min(minX, sg.x - 12);
    minY = Math.min(minY, sg.y - 12);
    maxX = Math.max(maxX, sg.x + sg.width + 12);
    maxY = Math.max(maxY, sg.y + sg.height + 12);
  }
  for (const e of edges) {
    maxX = Math.max(maxX, e.labelX + 48);
    minY = Math.min(minY, e.labelY - 24);
  }

  if (minX < 0 || minY < 0) {
    const shiftX = minX < 0 ? -minX : 0;
    const shiftY = minY < 0 ? -minY : 0;
    for (const n of layoutNodeMap.values()) {
      n.x += shiftX;
      n.y += shiftY;
    }
    for (const sg of subgraphs) {
      sg.x += shiftX;
      sg.y += shiftY;
    }
    for (const e of edges) {
      e.labelX += shiftX;
      e.labelY += shiftY;
      e.path = e.path.replace(
        /(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g,
        (_, xs: string, ys: string) =>
          `${Math.round((parseFloat(xs) + shiftX) * 10) / 10} ${Math.round((parseFloat(ys) + shiftY) * 10) / 10}`
      );
    }
    maxX += shiftX;
    maxY += shiftY;
  }

  return {
    direction: parsed.direction,
    width: Math.ceil(maxX),
    height: Math.ceil(maxY),
    nodes: Array.from(layoutNodeMap.values()),
    edges,
    subgraphs
  };
}
