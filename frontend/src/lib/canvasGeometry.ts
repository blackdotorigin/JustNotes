import {
  GRID_SIZE,
  isLinearType,
  isShapeType,
  resolveColor,
  type AnchorSide,
  type ArrowCurveStyle,
  type ArrowheadStyle,
  type CanvasBoard,
  type CanvasElement,
  type ElementBinding,
  type Point,
  type StrokeStyle,
  type Viewport,
} from "./canvasTypes";
import { getSpriteByKey } from "./canvasSprites";

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ResizeHandle = "nw" | "ne" | "sw" | "se" | "start" | "end";

export interface SketchPaths {
  fillPath: string;
  primaryStroke: string;
  secondaryStroke: string;
}

export interface LinearGeometry {
  start: Point;
  end: Point;
  /** Direction point pointing into `end` for the arrowhead angle. */
  endTangentFrom: Point;
  /** Direction point pointing into `start` for the start arrowhead angle. */
  startTangentFrom: Point;
  /** Visual midpoint placed directly on the shaft (for labels). */
  mid: Point;
  primaryPath: string;
  secondaryPath: string;
}

/** Deterministic PRNG so sketchy hand-drawn strokes never flicker during renders. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Rough.js-inspired single hand-drawn cubic Bézier segment with subtle bowing & overshoot. */
function roughSegment(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rng: () => number,
  roughness: number,
  bowing = 1,
): string {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) return `M ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  const maxOffset = Math.min(roughness * 2.1, len / 12);
  const rand = (scale = 1) => (rng() - 0.5) * 2 * maxOffset * scale;
  const overshoot = Math.min(roughness * 1.4, len * 0.04);
  const ux = dx / len;
  const uy = dy / len;

  const sx = x1 - ux * overshoot * rng() + rand(0.45);
  const sy = y1 - uy * overshoot * rng() + rand(0.45);
  const ex = x2 + ux * overshoot * rng() + rand(0.45);
  const ey = y2 + uy * overshoot * rng() + rand(0.45);

  const bowAmt = (rng() - 0.5) * 2 * bowing * Math.min(3.4, len * 0.016) * Math.max(0.6, roughness);
  const nx = -uy;
  const ny = ux;
  const t1 = 0.25 + rng() * 0.2;
  const t2 = 0.55 + rng() * 0.2;

  const c1x = sx + (ex - sx) * t1 + nx * bowAmt + rand(0.5);
  const c1y = sy + (ey - sy) * t1 + ny * bowAmt + rand(0.5);
  const c2x = sx + (ex - sx) * t2 + nx * bowAmt * 0.75 + rand(0.5);
  const c2y = sy + (ey - sy) * t2 + ny * bowAmt * 0.75 + rand(0.5);

  return `M ${sx.toFixed(1)} ${sy.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${ex.toFixed(1)} ${ey.toFixed(1)}`;
}

function doubleRoughLine(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rng: () => number,
  roughness: number,
  bowing = 1,
): { primary: string; secondary: string } {
  const primary = roughSegment(x1, y1, x2, y2, rng, roughness, bowing);
  const secondary = roughSegment(x1, y1, x2, y2, rng, roughness * 0.85, bowing * 1.15);
  return { primary, secondary };
}

function closedSmoothPath(points: Point[]): string {
  if (points.length < 3) return "";
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const mx = (prev.x + curr.x) / 2;
    const my = (prev.y + curr.y) / 2;
    d += ` Q ${prev.x.toFixed(1)} ${prev.y.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
  }
  return `${d} Z`;
}

function roundedRectPath(x: number, y: number, w: number, h: number, r: number): string {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  return (
    `M ${(x + rad).toFixed(1)} ${y.toFixed(1)} ` +
    `L ${(x + w - rad).toFixed(1)} ${y.toFixed(1)} ` +
    `Q ${(x + w).toFixed(1)} ${y.toFixed(1)} ${(x + w).toFixed(1)} ${(y + rad).toFixed(1)} ` +
    `L ${(x + w).toFixed(1)} ${(y + h - rad).toFixed(1)} ` +
    `Q ${(x + w).toFixed(1)} ${(y + h).toFixed(1)} ${(x + w - rad).toFixed(1)} ${(y + h).toFixed(1)} ` +
    `L ${(x + rad).toFixed(1)} ${(y + h).toFixed(1)} ` +
    `Q ${x.toFixed(1)} ${(y + h).toFixed(1)} ${x.toFixed(1)} ${(y + h - rad).toFixed(1)} ` +
    `L ${x.toFixed(1)} ${(y + rad).toFixed(1)} ` +
    `Q ${x.toFixed(1)} ${y.toFixed(1)} ${(x + rad).toFixed(1)} ${y.toFixed(1)} Z`
  );
}

/** Excalidraw-style double-pass sketchy shape paths (returns primary + subtle secondary pass). */
export function getShapeSketchPaths(
  el: CanvasElement,
  boardSketchMode: boolean,
): SketchPaths {
  const { x, y, width: w, height: h, seed, type } = el;
  const rx = w >= 0 ? x : x + w;
  const ry = h >= 0 ? y : y + h;
  const aw = Math.abs(w);
  const ah = Math.abs(h);
  const r = Math.min(type === "sticky" ? 6 : 16, aw * 0.14, ah * 0.2);
  const effRough = boardSketchMode ? (el.roughness ?? 1) : 0;

  if (type === "ellipse") {
    const cx = rx + aw / 2;
    const cy = ry + ah / 2;
    const radX = Math.max(1, aw / 2);
    const radY = Math.max(1, ah / 2);
    const clean =
      `M ${(cx - radX).toFixed(1)} ${cy.toFixed(1)} ` +
      `A ${radX.toFixed(1)} ${radY.toFixed(1)} 0 1 0 ${(cx + radX).toFixed(1)} ${cy.toFixed(1)} ` +
      `A ${radX.toFixed(1)} ${radY.toFixed(1)} 0 1 0 ${(cx - radX).toFixed(1)} ${cy.toFixed(1)} Z`;
    if (effRough === 0) {
      return { fillPath: clean, primaryStroke: clean, secondaryStroke: "" };
    }
    const rng = mulberry32(seed);
    const makeLoop = (jitterScale: number, angleOffset: number): string => {
      const pts: Point[] = [];
      const steps = 16;
      for (let i = 0; i <= steps; i++) {
        const a = angleOffset + (i / steps) * Math.PI * 2;
        const j = 1 + (rng() - 0.5) * 0.045 * effRough * jitterScale;
        pts.push({
          x: cx + Math.cos(a) * radX * j + (rng() - 0.5) * effRough * 1.1,
          y: cy + Math.sin(a) * radY * j + (rng() - 0.5) * effRough * 1.1,
        });
      }
      // Subtle Excalidraw overlap past loop start
      const extra = angleOffset + 0.35;
      pts.push({
        x: cx + Math.cos(extra) * radX * (1 + (rng() - 0.5) * 0.04),
        y: cy + Math.sin(extra) * radY * (1 + (rng() - 0.5) * 0.04),
      });
      return closedSmoothPath(pts);
    };
    return {
      fillPath: clean,
      primaryStroke: makeLoop(1, 0),
      secondaryStroke: makeLoop(1.15, 0.22),
    };
  }

  if (type === "diamond") {
    const top: Point = { x: rx + aw / 2, y: ry };
    const right: Point = { x: rx + aw, y: ry + ah / 2 };
    const bottom: Point = { x: rx + aw / 2, y: ry + ah };
    const left: Point = { x: rx, y: ry + ah / 2 };
    const clean =
      `M ${top.x.toFixed(1)} ${top.y.toFixed(1)} ` +
      `L ${right.x.toFixed(1)} ${right.y.toFixed(1)} ` +
      `L ${bottom.x.toFixed(1)} ${bottom.y.toFixed(1)} ` +
      `L ${left.x.toFixed(1)} ${left.y.toFixed(1)} Z`;
    if (effRough === 0) {
      return { fillPath: clean, primaryStroke: clean, secondaryStroke: "" };
    }
    const rng = mulberry32(seed);
    const s1 = doubleRoughLine(top.x, top.y, right.x, right.y, rng, effRough, 0.9);
    const s2 = doubleRoughLine(right.x, right.y, bottom.x, bottom.y, rng, effRough, 0.9);
    const s3 = doubleRoughLine(bottom.x, bottom.y, left.x, left.y, rng, effRough, 0.9);
    const s4 = doubleRoughLine(left.x, left.y, top.x, top.y, rng, effRough, 0.9);
    return {
      fillPath: clean,
      primaryStroke: [s1.primary, s2.primary, s3.primary, s4.primary].join(" "),
      secondaryStroke: [s1.secondary, s2.secondary, s3.secondary, s4.secondary].join(" "),
    };
  }

  // rectangle or sticky
  const clean = roundedRectPath(rx, ry, aw, ah, r);
  if (effRough === 0 || type === "sticky") {
    return { fillPath: clean, primaryStroke: clean, secondaryStroke: "" };
  }
  const rng = mulberry32(seed);
  const rc = Math.min(r, aw * 0.14, ah * 0.2);
  const top = doubleRoughLine(rx + rc, ry, rx + aw - rc, ry, rng, effRough, 0.9);
  const right = doubleRoughLine(rx + aw, ry + rc, rx + aw, ry + ah - rc, rng, effRough, 0.9);
  const bottom = doubleRoughLine(rx + aw - rc, ry + ah, rx + rc, ry + ah, rng, effRough, 0.9);
  const left = doubleRoughLine(rx, ry + ah - rc, rx, ry + rc, rng, effRough, 0.9);
  const corners =
    `M ${(rx + aw - rc).toFixed(1)} ${ry.toFixed(1)} Q ${(rx + aw).toFixed(1)} ${ry.toFixed(1)} ${(rx + aw).toFixed(1)} ${(ry + rc).toFixed(1)} ` +
    `M ${(rx + aw).toFixed(1)} ${(ry + ah - rc).toFixed(1)} Q ${(rx + aw).toFixed(1)} ${(ry + ah).toFixed(1)} ${(rx + aw - rc).toFixed(1)} ${(ry + ah).toFixed(1)} ` +
    `M ${(rx + rc).toFixed(1)} ${(ry + ah).toFixed(1)} Q ${rx.toFixed(1)} ${(ry + ah).toFixed(1)} ${rx.toFixed(1)} ${(ry + ah - rc).toFixed(1)} ` +
    `M ${rx.toFixed(1)} ${(ry + rc).toFixed(1)} Q ${rx.toFixed(1)} ${ry.toFixed(1)} ${(rx + rc).toFixed(1)} ${ry.toFixed(1)}`;
  return {
    fillPath: clean,
    primaryStroke: [top.primary, right.primary, bottom.primary, left.primary, corners].join(" "),
    secondaryStroke: [top.secondary, right.secondary, bottom.secondary, left.secondary].join(" "),
  };
}

/** Backwards-compatible wrapper used by tests/helpers. */
export function getShapePath(
  el: CanvasElement,
  sketchy: boolean,
): { fillPath: string; strokePath: string } {
  const res = getShapeSketchPaths(el, sketchy);
  return {
    fillPath: res.fillPath,
    strokePath: res.secondaryStroke
      ? `${res.primaryStroke} ${res.secondaryStroke}`
      : res.primaryStroke,
  };
}

export function buildFreehandPath(el: CanvasElement): string {
  const pts = el.points ?? [];
  if (pts.length === 0) return "";
  if (pts.length === 1) {
    const px = el.x + pts[0].x;
    const py = el.y + pts[0].y;
    return `M ${px.toFixed(1)} ${py.toFixed(1)} L ${(px + 0.5).toFixed(1)} ${(py + 0.5).toFixed(1)}`;
  }
  let d = `M ${(el.x + pts[0].x).toFixed(1)} ${(el.y + pts[0].y).toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const next = pts[i + 1];
    const mx = (p.x + next.x) / 2;
    const my = (p.y + next.y) / 2;
    d += ` Q ${(el.x + p.x).toFixed(1)} ${(el.y + p.y).toFixed(1)} ${(el.x + mx).toFixed(1)} ${(el.y + my).toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${(el.x + last.x).toFixed(1)} ${(el.y + last.y).toFixed(1)}`;
  return d;
}

/** Returns true when a freehand stroke carries meaningful stylus pressure variation. */
export function hasPressureData(el: CanvasElement): boolean {
  const pts = el.points;
  if (!pts || pts.length < 2) return false;
  let minP = Infinity;
  let maxP = -Infinity;
  let count = 0;
  for (const p of pts) {
    if (typeof p.pressure === "number" && Number.isFinite(p.pressure)) {
      count++;
      if (p.pressure < minP) minP = p.pressure;
      if (p.pressure > maxP) maxP = p.pressure;
    }
  }
  return count >= 2 && maxP - minP > 0.03;
}

/**
 * Stylus pressure sensitivity boost (> 1 makes light strokes fuller without
 * clipping heavy strokes). Previously 1.4; increased another 40% to 1.96
 * (1.4 * 1.4) so light writing pressure registers noticeably fuller lines
 * without needing to press hard, while preserving the full [0, 1] range.
 */
export const STYLUS_PRESSURE_SENSITIVITY = 1.96;

/** Maps normalized stylus pressure in [0, 1] through the sensitivity curve. */
export function mapStylusPressure(pressure: number): number {
  const clamped = Math.max(0.05, Math.min(1, Number.isFinite(pressure) ? pressure : 0.5));
  return Math.max(0.05, Math.min(1, Math.pow(clamped, 1 / STYLUS_PRESSURE_SENSITIVITY)));
}

/**
 * Builds a smooth, closed variable-width ink outline SVG path from pressure-tagged
 * points. Works generically with any W3C Pointer Events graphic tablet / stylus
 * (Wacom, Huion, XP-Pen, Apple Pencil, Samsung S Pen, Surface Pen, etc.).
 */
export function buildPressureFreehandPath(el: CanvasElement): string {
  const pts = el.points ?? [];
  if (pts.length === 0) return "";
  if (pts.length === 1) {
    const p = pts[0];
    const r = Math.max(0.8, el.strokeWidth * (0.28 + mapStylusPressure(p.pressure ?? 0.5) * 0.92));
    const cx = el.x + p.x;
    const cy = el.y + p.y;
    return `M ${(cx - r).toFixed(1)} ${cy.toFixed(1)} A ${r.toFixed(1)} ${r.toFixed(1)} 0 1 0 ${(cx + r).toFixed(1)} ${cy.toFixed(1)} A ${r.toFixed(1)} ${r.toFixed(1)} 0 1 0 ${(cx - r).toFixed(1)} ${cy.toFixed(1)} Z`;
  }

  const left: Point[] = [];
  const right: Point[] = [];

  for (let i = 0; i < pts.length; i++) {
    const curr = pts[i];
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    let dx = next.x - prev.x;
    let dy = next.y - prev.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) {
      dx = 1;
      dy = 0;
    } else {
      dx /= len;
      dy /= len;
    }
    const nx = -dy;
    const ny = dx;

    const pNorm = mapStylusPressure(curr.pressure ?? 0.5);
    // Subtle start/end taper keeps pen lifts crisp.
    const edgeTaper =
      pts.length > 4
        ? i === 0 || i === pts.length - 1
          ? 0.45
          : 1
        : 1;
    const halfW = Math.max(0.55, el.strokeWidth * (0.22 + pNorm * 0.92) * edgeTaper);

    const cx = el.x + curr.x;
    const cy = el.y + curr.y;
    left.push({ x: cx + nx * halfW, y: cy + ny * halfW });
    right.push({ x: cx - nx * halfW, y: cy - ny * halfW });
  }

  const appendSmoothSide = (side: Point[], startNew: boolean): string => {
    let seg = startNew
      ? `M ${side[0].x.toFixed(1)} ${side[0].y.toFixed(1)}`
      : ` L ${side[0].x.toFixed(1)} ${side[0].y.toFixed(1)}`;
    for (let i = 1; i < side.length - 1; i++) {
      const mx = (side[i].x + side[i + 1].x) / 2;
      const my = (side[i].y + side[i + 1].y) / 2;
      seg += ` Q ${side[i].x.toFixed(1)} ${side[i].y.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
    }
    const end = side[side.length - 1];
    seg += ` L ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
    return seg;
  };

  const rightRev = [...right].reverse();
  return `${appendSmoothSide(left, true)}${appendSmoothSide(rightRev, false)} Z`;
}

export function getLinearEndpoints(el: CanvasElement): { start: Point; end: Point } {
  const pts = el.points;
  if (pts && pts.length >= 2) {
    return {
      start: { x: el.x + pts[0].x, y: el.y + pts[0].y },
      end: { x: el.x + pts[pts.length - 1].x, y: el.y + pts[pts.length - 1].y },
    };
  }
  return {
    start: { x: el.x, y: el.y },
    end: { x: el.x + el.width, y: el.y + el.height },
  };
}

function sideNormal(side: AnchorSide): Point {
  switch (side) {
    case "top":
      return { x: 0, y: -1 };
    case "right":
      return { x: 1, y: 0 };
    case "bottom":
      return { x: 0, y: 1 };
    case "left":
      return { x: -1, y: 0 };
  }
}

/** Excalidraw-authentic geometry for straight, curved, and orthogonal elbow arrows/lines. */
export function getLinearGeometry(
  el: CanvasElement,
  boardSketchMode: boolean,
): LinearGeometry {
  const raw = getLinearEndpoints(el);
  const gap = 6; // Excalidraw breathing gap outside connected shapes
  let start = raw.start;
  let end = raw.end;
  const dist = Math.hypot(end.x - start.x, end.y - start.y);

  if (dist > 26) {
    if (el.startBinding) {
      const n = sideNormal(el.startBinding.side);
      start = { x: start.x + n.x * gap, y: start.y + n.y * gap };
    }
    if (el.endBinding) {
      const n = sideNormal(el.endBinding.side);
      end = { x: end.x + n.x * gap, y: end.y + n.y * gap };
    }
  }

  const effRough = boardSketchMode ? (el.roughness ?? 1) : 0;
  const arrowStyle: ArrowCurveStyle = el.arrowStyle ?? "straight";
  const rng = mulberry32(el.seed);

  if (arrowStyle === "elbow") {
    const startH = el.startBinding
      ? el.startBinding.side === "left" || el.startBinding.side === "right"
      : Math.abs(end.x - start.x) >= Math.abs(end.y - start.y);
    const endH = el.endBinding
      ? el.endBinding.side === "left" || el.endBinding.side === "right"
      : startH;

    let waypoints: Point[];
    if (startH && endH) {
      const mx = (start.x + end.x) / 2;
      waypoints = [start, { x: mx, y: start.y }, { x: mx, y: end.y }, end];
    } else if (!startH && !endH) {
      const my = (start.y + end.y) / 2;
      waypoints = [start, { x: start.x, y: my }, { x: end.x, y: my }, end];
    } else if (startH && !endH) {
      waypoints = [start, { x: end.x, y: start.y }, end];
    } else {
      waypoints = [start, { x: start.x, y: end.y }, end];
    }

    const primSegs: string[] = [];
    const secSegs: string[] = [];
    if (effRough === 0) {
      primSegs.push(
        `M ${waypoints[0].x.toFixed(1)} ${waypoints[0].y.toFixed(1)} ` +
          waypoints
            .slice(1)
            .map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
            .join(" "),
      );
    } else {
      for (let i = 0; i < waypoints.length - 1; i++) {
        const a = waypoints[i];
        const b = waypoints[i + 1];
        const seg = doubleRoughLine(a.x, a.y, b.x, b.y, rng, effRough * 0.75, 0.55);
        primSegs.push(seg.primary);
        secSegs.push(seg.secondary);
      }
    }

    const midSegIdx = Math.floor((waypoints.length - 1) / 2);
    const ma = waypoints[midSegIdx];
    const mb = waypoints[midSegIdx + 1] ?? ma;
    return {
      start,
      end,
      startTangentFrom: waypoints[1] ?? end,
      endTangentFrom: waypoints[waypoints.length - 2] ?? start,
      mid: { x: (ma.x + mb.x) / 2, y: (ma.y + mb.y) / 2 },
      primaryPath: primSegs.join(" "),
      secondaryPath: secSegs.join(" "),
    };
  }

  if (arrowStyle === "curved") {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const curveOffset = Math.min(72, Math.max(24, len * 0.22));
    const ctrl = { x: (start.x + end.x) / 2 + nx * curveOffset, y: (start.y + end.y) / 2 + ny * curveOffset };
    const mid = {
      x: 0.25 * start.x + 0.5 * ctrl.x + 0.25 * end.x,
      y: 0.25 * start.y + 0.5 * ctrl.y + 0.25 * end.y,
    };
    const primary = `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} Q ${ctrl.x.toFixed(1)} ${ctrl.y.toFixed(1)} ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
    const j = effRough * 1.4;
    const secondary =
      effRough > 0
        ? `M ${(start.x + (rng() - 0.5) * j).toFixed(1)} ${(start.y + (rng() - 0.5) * j).toFixed(1)} Q ${(ctrl.x + (rng() - 0.5) * j * 1.8).toFixed(1)} ${(ctrl.y + (rng() - 0.5) * j * 1.8).toFixed(1)} ${(end.x + (rng() - 0.5) * j).toFixed(1)} ${(end.y + (rng() - 0.5) * j).toFixed(1)}`
        : "";
    return {
      start,
      end,
      startTangentFrom: ctrl,
      endTangentFrom: ctrl,
      mid,
      primaryPath: primary,
      secondaryPath: secondary,
    };
  }

  // straight (with subtle natural Excalidraw hand-drawn bow & double pass)
  const mid = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  if (effRough === 0) {
    return {
      start,
      end,
      startTangentFrom: end,
      endTangentFrom: start,
      mid,
      primaryPath: `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} L ${end.x.toFixed(1)} ${end.y.toFixed(1)}`,
      secondaryPath: "",
    };
  }
  const seg = doubleRoughLine(start.x, start.y, end.x, end.y, rng, effRough * 0.9, 0.85);
  return {
    start,
    end,
    startTangentFrom: end,
    endTangentFrom: start,
    mid,
    primaryPath: seg.primary,
    secondaryPath: seg.secondary,
  };
}

export function getLinearPath(el: CanvasElement, sketchy: boolean): string {
  const g = getLinearGeometry(el, sketchy);
  return g.secondaryPath ? `${g.primaryPath} ${g.secondaryPath}` : g.primaryPath;
}

/** Excalidraw-authentic arrowhead rendering: flared open arrow, filled triangle, dot, or bar. */
export function getArrowheadGeometry(
  from: Point,
  to: Point,
  headStyle: ArrowheadStyle,
  strokeWidth: number,
  seed: number,
  sketchy: boolean,
): { strokePath: string; fillPath?: string; circle?: { cx: number; cy: number; r: number } } {
  if (headStyle === "none") return { strokePath: "" };
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const size = Math.max(15, 12.5 + strokeWidth * 2.4);

  if (headStyle === "dot") {
    const r = Math.max(4.5, strokeWidth * 2.2);
    return { strokePath: "", circle: { cx: to.x, cy: to.y, r } };
  }

  if (headStyle === "bar") {
    const half = size * 0.55;
    const p1 = { x: to.x + Math.cos(angle + Math.PI / 2) * half, y: to.y + Math.sin(angle + Math.PI / 2) * half };
    const p2 = { x: to.x - Math.cos(angle + Math.PI / 2) * half, y: to.y - Math.sin(angle + Math.PI / 2) * half };
    return {
      strokePath: `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} L ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`,
    };
  }

  // Excalidraw's classic arrowhead angle (~26°)
  const spread = (26 * Math.PI) / 180;
  const p1 = {
    x: to.x - size * Math.cos(angle - spread),
    y: to.y - size * Math.sin(angle - spread),
  };
  const p2 = {
    x: to.x - size * Math.cos(angle + spread),
    y: to.y - size * Math.sin(angle + spread),
  };

  if (headStyle === "triangle") {
    const tri = `M ${to.x.toFixed(1)} ${to.y.toFixed(1)} L ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} L ${p2.x.toFixed(1)} ${p2.y.toFixed(1)} Z`;
    return { strokePath: tri, fillPath: tri };
  }

  // Classic Excalidraw open flared wings (slightly bowed hand-drawn strokes)
  if (!sketchy) {
    return {
      strokePath:
        `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} L ${to.x.toFixed(1)} ${to.y.toFixed(1)} ` +
        `M ${p2.x.toFixed(1)} ${p2.y.toFixed(1)} L ${to.x.toFixed(1)} ${to.y.toFixed(1)}`,
    };
  }
  const rng = mulberry32(seed + 7919);
  const w1 = roughSegment(to.x, to.y, p1.x, p1.y, rng, 0.75, 0.65);
  const w2 = roughSegment(to.x, to.y, p2.x, p2.y, rng, 0.75, 0.65);
  const w1b = roughSegment(to.x, to.y, p1.x, p1.y, rng, 0.5, 0.45);
  const w2b = roughSegment(to.x, to.y, p2.x, p2.y, rng, 0.5, 0.45);
  return {
    strokePath: `${w1} ${w2} ${w1b} ${w2b}`,
  };
}

export function getArrowheadPoints(from: Point, to: Point, size = 17): string {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const spread = (26 * Math.PI) / 180;
  const p1 = {
    x: to.x - size * Math.cos(angle - spread),
    y: to.y - size * Math.sin(angle - spread),
  };
  const p2 = {
    x: to.x - size * Math.cos(angle + spread),
    y: to.y - size * Math.sin(angle + spread),
  };
  return `M ${p1.x.toFixed(1)} ${p1.y.toFixed(1)} L ${to.x.toFixed(1)} ${to.y.toFixed(1)} L ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
}

export function strokeDashArray(style: StrokeStyle, width: number): string | undefined {
  if (style === "dashed") return `${Math.max(10, width * 4.8)} ${Math.max(8, width * 3.4)}`;
  if (style === "dotted") return `${Math.max(1.5, width)} ${Math.max(6, width * 3)}`;
  return undefined;
}

export function getAnchorPoint(el: CanvasElement, side: AnchorSide): Point {
  const b = getElementBounds(el);
  switch (side) {
    case "top":
      return { x: b.x + b.width / 2, y: b.y };
    case "right":
      return { x: b.x + b.width, y: b.y + b.height / 2 };
    case "bottom":
      return { x: b.x + b.width / 2, y: b.y + b.height };
    case "left":
      return { x: b.x, y: b.y + b.height / 2 };
  }
}

export const ANCHOR_SIDES: AnchorSide[] = ["top", "right", "bottom", "left"];

export function getNearestAnchor(
  point: Point,
  elements: CanvasElement[],
  maxDist = 28,
  excludeIds?: Set<string>,
): { binding: ElementBinding; point: Point } | null {
  let best: { binding: ElementBinding; point: Point; dist: number } | null = null;
  for (let i = elements.length - 1; i >= 0; i--) {
    const el = elements[i];
    if (!isShapeType(el.type)) continue;
    if (excludeIds?.has(el.id)) continue;
    for (const side of ANCHOR_SIDES) {
      const ap = getAnchorPoint(el, side);
      const d = Math.hypot(point.x - ap.x, point.y - ap.y);
      if (d <= maxDist && (!best || d < best.dist)) {
        best = { binding: { elementId: el.id, side }, point: ap, dist: d };
      }
    }
    const b = getElementBounds(el);
    if (
      point.x >= b.x &&
      point.x <= b.x + b.width &&
      point.y >= b.y &&
      point.y <= b.y + b.height
    ) {
      const dists: { side: AnchorSide; d: number }[] = [
        { side: "top", d: Math.abs(point.y - b.y) },
        { side: "right", d: Math.abs(b.x + b.width - point.x) },
        { side: "bottom", d: Math.abs(b.y + b.height - point.y) },
        { side: "left", d: Math.abs(point.x - b.x) },
      ];
      dists.sort((a, c) => a.d - c.d);
      const side = dists[0].side;
      const ap = getAnchorPoint(el, side);
      if (!best || dists[0].d * 0.6 < best.dist) {
        best = { binding: { elementId: el.id, side }, point: ap, dist: dists[0].d * 0.6 };
      }
    }
  }
  return best ? { binding: best.binding, point: best.point } : null;
}

/** Keeps bound arrows/lines cleanly glued to their connected shapes when shapes move/resize. */
export function syncBindings(elements: CanvasElement[]): CanvasElement[] {
  const byId = new Map<string, CanvasElement>();
  for (const el of elements) byId.set(el.id, el);

  let changed = false;
  const next = elements.map((el) => {
    if (!isLinearType(el.type) || (!el.startBinding && !el.endBinding)) return el;
    const { start, end } = getLinearEndpoints(el);
    let newStart = start;
    let newEnd = end;

    if (el.startBinding) {
      const target = byId.get(el.startBinding.elementId);
      if (target && isShapeType(target.type)) {
        newStart = getAnchorPoint(target, el.startBinding.side);
      }
    }
    if (el.endBinding) {
      const target = byId.get(el.endBinding.elementId);
      if (target && isShapeType(target.type)) {
        newEnd = getAnchorPoint(target, el.endBinding.side);
      }
    }

    if (
      Math.abs(newStart.x - start.x) < 0.01 &&
      Math.abs(newStart.y - start.y) < 0.01 &&
      Math.abs(newEnd.x - end.x) < 0.01 &&
      Math.abs(newEnd.y - end.y) < 0.01
    ) {
      return el;
    }

    changed = true;
    return {
      ...el,
      x: newStart.x,
      y: newStart.y,
      width: newEnd.x - newStart.x,
      height: newEnd.y - newStart.y,
      points: [
        { x: 0, y: 0 },
        { x: newEnd.x - newStart.x, y: newEnd.y - newStart.y },
      ],
    };
  });

  return changed ? next : elements;
}

export function getElementBounds(el: CanvasElement): Bounds {
  if (el.type === "draw" && el.points && el.points.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of el.points) {
      const px = el.x + p.x;
      const py = el.y + p.y;
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }
    return { x: minX, y: minY, width: Math.max(4, maxX - minX), height: Math.max(4, maxY - minY) };
  }

  if (isLinearType(el.type)) {
    const { start, end } = getLinearEndpoints(el);
    const minX = Math.min(start.x, end.x);
    const minY = Math.min(start.y, end.y);
    return {
      x: minX,
      y: minY,
      width: Math.max(0, Math.abs(end.x - start.x)),
      height: Math.max(0, Math.abs(end.y - start.y)),
    };
  }

  const x = el.width >= 0 ? el.x : el.x + el.width;
  const y = el.height >= 0 ? el.y : el.y + el.height;
  return { x, y, width: Math.abs(el.width), height: Math.abs(el.height) };
}

export function getSelectionBounds(elements: CanvasElement[]): Bounds | null {
  if (elements.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of elements) {
    const b = getElementBounds(el);
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.width > maxX) maxX = b.x + b.width;
    if (b.y + b.height > maxY) maxY = b.y + b.height;
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 0.001) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function hitTestElement(el: CanvasElement, point: Point, tolerance = 8): boolean {
  if (isLinearType(el.type)) {
    const g = getLinearGeometry(el, false);
    if (distToSegment(point, g.start, g.end) <= tolerance + el.strokeWidth) return true;
    if (Math.hypot(point.x - g.mid.x, point.y - g.mid.y) <= tolerance + 16 && el.text.trim()) {
      return true;
    }
    if (el.arrowStyle === "curved") {
      if (
        distToSegment(point, g.start, g.mid) <= tolerance + el.strokeWidth ||
        distToSegment(point, g.mid, g.end) <= tolerance + el.strokeWidth
      ) {
        return true;
      }
    }
    if (el.arrowStyle === "elbow") {
      const b = getElementBounds(el);
      if (
        point.x >= b.x - tolerance &&
        point.x <= b.x + b.width + tolerance &&
        point.y >= b.y - tolerance &&
        point.y <= b.y + b.height + tolerance
      ) {
        return (
          Math.abs(point.x - g.mid.x) <= tolerance + 8 ||
          Math.abs(point.y - g.mid.y) <= tolerance + 8 ||
          Math.abs(point.y - g.start.y) <= tolerance + 8 ||
          Math.abs(point.y - g.end.y) <= tolerance + 8
        );
      }
    }
    return false;
  }

  if (el.type === "draw" && el.points && el.points.length > 0) {
    for (let i = 0; i < el.points.length - 1; i++) {
      const a = { x: el.x + el.points[i].x, y: el.y + el.points[i].y };
      const b = { x: el.x + el.points[i + 1].x, y: el.y + el.points[i + 1].y };
      if (distToSegment(point, a, b) <= tolerance + el.strokeWidth) return true;
    }
    return false;
  }

  const b = getElementBounds(el);
  if (
    point.x < b.x - tolerance ||
    point.x > b.x + b.width + tolerance ||
    point.y < b.y - tolerance ||
    point.y > b.y + b.height + tolerance
  ) {
    return false;
  }

  if (el.type === "ellipse") {
    const rx = Math.max(4, b.width / 2 + tolerance);
    const ry = Math.max(4, b.height / 2 + tolerance);
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;
    return ((point.x - cx) / rx) ** 2 + ((point.y - cy) / ry) ** 2 <= 1;
  }

  if (el.type === "diamond") {
    const rx = Math.max(4, b.width / 2 + tolerance);
    const ry = Math.max(4, b.height / 2 + tolerance);
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;
    return Math.abs(point.x - cx) / rx + Math.abs(point.y - cy) / ry <= 1;
  }

  return true;
}

export function rectsIntersect(a: Bounds, b: Bounds): boolean {
  return !(
    a.x + a.width < b.x ||
    b.x + b.width < a.x ||
    a.y + a.height < b.y ||
    b.y + b.height < a.y
  );
}

export function screenToWorld(clientX: number, clientY: number, rect: DOMRect, vp: Viewport): Point {
  return {
    x: (clientX - rect.left - vp.x) / vp.zoom,
    y: (clientY - rect.top - vp.y) / vp.zoom,
  };
}

export function snapValue(value: number, enabled: boolean): number {
  if (!enabled) return value;
  return Math.round(value / GRID_SIZE) * GRID_SIZE;
}

export function fitBoundsToViewport(
  bounds: Bounds,
  width: number,
  height: number,
  padding = 64,
): Viewport {
  const safeW = Math.max(120, width - padding * 2);
  const safeH = Math.max(120, height - padding * 2);
  const bw = Math.max(1, bounds.width);
  const bh = Math.max(1, bounds.height);
  const zoom = Math.min(1.6, Math.max(0.2, Math.min(safeW / bw, safeH / bh)));
  return {
    zoom,
    x: width / 2 - (bounds.x + bw / 2) * zoom,
    y: height / 2 - (bounds.y + bh / 2) * zoom,
  };
}

/** Exact Excalidraw font stack: Excalifont -> Virgil -> Architects Daughter -> system hand font. */
export function fontCssForFamily(family: CanvasElement["fontFamily"]): string {
  if (family === "mono") return `"JetBrains Mono", "Cascadia Code", ui-monospace, monospace`;
  if (family === "sans") return `"Inter", system-ui, -apple-system, sans-serif`;
  return `"Excalifont", "Virgil", "Architects Daughter", "Segoe Print", "Bradley Hand", cursive, sans-serif`;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function arrowheadSvg(
  from: Point,
  to: Point,
  style: ArrowheadStyle | undefined,
  strokeWidth: number,
  stroke: string,
  seed: number,
  sketchy: boolean,
): string {
  if (!style || style === "none") return "";
  const geo = getArrowheadGeometry(from, to, style, strokeWidth, seed, sketchy);
  if (geo.circle) {
    return `<circle cx="${geo.circle.cx.toFixed(1)}" cy="${geo.circle.cy.toFixed(1)}" r="${geo.circle.r.toFixed(1)}" fill="${stroke}" stroke="none"/>`;
  }
  return `<path d="${geo.strokePath}" fill="${geo.fillPath ? stroke : "none"}" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`;
}

/** Generates a standalone SVG string for exporting the entire board cleanly. */
export function exportBoardToSvgString(
  board: CanvasBoard,
  isDark: boolean,
  assetDataUrls?: Record<string, string>,
): string {
  const bounds = getSelectionBounds(board.elements) ?? { x: 0, y: 0, width: 800, height: 500 };
  const pad = 48;
  const vx = bounds.x - pad;
  const vy = bounds.y - pad;
  const vw = Math.max(240, bounds.width + pad * 2);
  const vh = Math.max(180, bounds.height + pad * 2);
  const bg = isDark ? "#151e23" : "#fcfaf6";

  const body = board.elements
    .map((el) => {
      const stroke = resolveColor(el.strokeColor, isDark);
      const fill = resolveColor(el.fillColor, isDark);
      const dash = strokeDashArray(el.strokeStyle, el.strokeWidth);
      const dashAttr = dash ? ` stroke-dasharray="${dash}"` : "";
      const opacity = ` opacity="${el.opacity}"`;
      const font = escapeXml(fontCssForFamily(el.fontFamily));

      if (el.type === "node") {
        const b = getElementBounds(el);
        const sprite = getSpriteByKey(el.spriteKey);
        const cardFill = el.fillColor === "transparent" ? (isDark ? "#1c2830" : "#fcfaf6") : fill;
        const cardStroke = sprite ? sprite.accent : stroke;
        const cx = b.x + b.width / 2;
        const iconSize = Math.min(48, Math.max(24, Math.min(b.width * 0.44, b.height * 0.48)));
        const iconX = cx - iconSize / 2;
        const iconY = b.y + Math.max(10, (b.height - iconSize - (el.text ? el.fontSize * 1.45 : 0)) / 2);
        const dataUrl = el.assetId ? assetDataUrls?.[el.assetId] : undefined;
        const iconSvg = dataUrl
          ? `<image href="${escapeXml(dataUrl)}" x="${iconX}" y="${iconY}" width="${iconSize}" height="${iconSize}" preserveAspectRatio="xMidYMid meet"/>`
          : sprite
          ? `<g transform="translate(${iconX}, ${iconY}) scale(${iconSize / 24})" color="${cardStroke}">${sprite.svgBody}</g>`
          : "";
        const labelY = b.y + b.height - Math.max(14, el.fontSize * 0.85);
        const labelSvg = el.text
          ? `<text x="${cx}" y="${labelY}" fill="${resolveColor("ink", isDark)}" font-family="${font}" font-size="${el.fontSize}" text-anchor="middle" dominant-baseline="middle">${escapeXml(el.text)}</text>`
          : "";
        return `<g${opacity}><rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="14" fill="${cardFill}" stroke="${cardStroke}" stroke-width="${el.strokeWidth}"/>${iconSvg}${labelSvg}</g>`;
      }

      if (isShapeType(el.type)) {
        const paths = getShapeSketchPaths(el, board.sketchMode);
        const b = getElementBounds(el);
        const lines = el.text ? el.text.split("\n") : [];
        const lineH = el.fontSize * 1.28;
        const startY = b.y + b.height / 2 - ((lines.length - 1) * lineH) / 2;
        const tx =
          el.textAlign === "left"
            ? b.x + 16
            : el.textAlign === "right"
            ? b.x + b.width - 16
            : b.x + b.width / 2;
        const anchor =
          el.textAlign === "left" ? "start" : el.textAlign === "right" ? "end" : "middle";
        const textSvg = lines.length
          ? `<text x="${tx}" y="${startY}" fill="${stroke}" font-family="${font}" font-size="${el.fontSize}" text-anchor="${anchor}" dominant-baseline="middle">${lines
              .map((line, i) => `<tspan x="${tx}" dy="${i === 0 ? 0 : lineH}">${escapeXml(line || " ")}</tspan>`)
              .join("")}</text>`
          : "";
        const secondary = paths.secondaryStroke
          ? `<path d="${paths.secondaryStroke}" fill="none" stroke="${stroke}" stroke-width="${Math.max(1, el.strokeWidth * 0.72)}" stroke-linecap="round" stroke-linejoin="round" opacity="0.62"${dashAttr}/>`
          : "";
        return `<g${opacity}><path d="${paths.fillPath}" fill="${fill}" stroke="none"/><path d="${paths.primaryStroke}" fill="none" stroke="${stroke}" stroke-width="${el.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${dashAttr}/>${secondary}${textSvg}</g>`;
      }

      if (isLinearType(el.type)) {
        const g = getLinearGeometry(el, board.sketchMode);
        const secondary = g.secondaryPath
          ? `<path d="${g.secondaryPath}" fill="none" stroke="${stroke}" stroke-width="${Math.max(1, el.strokeWidth * 0.7)}" stroke-linecap="round" stroke-linejoin="round" opacity="0.58"${dashAttr}/>`
          : "";
        const endHead = arrowheadSvg(g.endTangentFrom, g.end, el.arrowHeadEnd, el.strokeWidth, stroke, el.seed, board.sketchMode);
        const startHead = arrowheadSvg(g.startTangentFrom, g.start, el.arrowHeadStart, el.strokeWidth, stroke, el.seed + 37, board.sketchMode);
        const label = el.text.trim()
          ? `<rect x="${g.mid.x - el.text.length * el.fontSize * 0.34 - 10}" y="${g.mid.y - el.fontSize * 0.85}" width="${el.text.length * el.fontSize * 0.68 + 20}" height="${el.fontSize * 1.7}" rx="6" fill="${bg}"/><text x="${g.mid.x}" y="${g.mid.y}" fill="${stroke}" font-family="${font}" font-size="${el.fontSize}" text-anchor="middle" dominant-baseline="middle">${escapeXml(el.text)}</text>`
          : "";
        return `<g${opacity}><path d="${g.primaryPath}" fill="none" stroke="${stroke}" stroke-width="${el.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${dashAttr}/>${secondary}${startHead}${endHead}${label}</g>`;
      }

      if (el.type === "draw") {
        if (hasPressureData(el) && el.strokeStyle === "solid") {
          const d = buildPressureFreehandPath(el);
          return `<path${opacity} d="${d}" fill="${stroke}" stroke="none"/>`;
        }
        const d = buildFreehandPath(el);
        return `<path${opacity} d="${d}" fill="none" stroke="${stroke}" stroke-width="${el.strokeWidth}" stroke-linecap="round" stroke-linejoin="round"${dashAttr}/>`;
      }

      const lines = (el.text || "").split("\n");
      const lineH = el.fontSize * 1.28;
      const b = getElementBounds(el);
      return `<text${opacity} x="${b.x}" y="${b.y + el.fontSize}" fill="${stroke}" font-family="${font}" font-size="${el.fontSize}">${lines
        .map((line, i) => `<tspan x="${b.x}" dy="${i === 0 ? 0 : lineH}">${escapeXml(line || " ")}</tspan>`)
        .join("")}</text>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${vw}" height="${vh}"><rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="${bg}"/>${body}</svg>`;
}

export function triggerDownload(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportBoardToPng(
  board: CanvasBoard,
  isDark: boolean,
  assetDataUrls?: Record<string, string>,
): Promise<void> {
  const svgStr = exportBoardToSvgString(board, isDark, assetDataUrls);
  const bounds = getSelectionBounds(board.elements) ?? { x: 0, y: 0, width: 800, height: 500 };
  const pad = 48;
  const w = Math.max(240, Math.round(bounds.width + pad * 2));
  const h = Math.max(180, Math.round(bounds.height + pad * 2));
  const scale = Math.min(2, Math.max(1, 2400 / Math.max(w, h)));

  const svgBlob = new Blob([svgStr], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("Could not rasterize canvas SVG."));
      i.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable.");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG export failed."))), "image/png");
    });
    const slug = board.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "canvas";
    triggerDownload(`${slug}.png`, pngBlob);
  } finally {
    URL.revokeObjectURL(url);
  }
}
