import React, { useCallback, useEffect, useRef, useState } from "react";
import { Eraser, Highlighter, Pointer, X } from "lucide-react";
import { mapStylusPressure } from "../lib/canvasGeometry";

type ProjectorTool = "laser" | "highlighter";

interface StrokePoint {
  docX: number;
  docY: number;
  time: number;
  pressure: number;
}

interface ProjectorStroke {
  id: number;
  tool: ProjectorTool;
  color: string;
  fadeMs: number;
  points: StrokePoint[];
  endedAt: number | null;
}

interface Props {
  onClose: () => void;
}

const COLORS = [
  { id: "red", label: "Coral red", hex: "#ef4444" },
  { id: "amber", label: "Amber", hex: "#f59e0b" },
  { id: "teal", label: "Teal", hex: "#2d7a72" },
  { id: "blue", label: "Blue", hex: "#3b82f6" },
  { id: "pink", label: "Pink", hex: "#ec4899" }
] as const;

const FADE_OPTIONS = [
  { label: "1.5s", ms: 1500 },
  { label: "3s", ms: 3000 },
  { label: "5s", ms: 5000 }
] as const;

function computeAlpha(elapsedMs: number, fadeMs: number): number {
  if (elapsedMs <= 0) return 1;
  if (elapsedMs >= fadeMs) return 0;
  // Hold full clarity for the first 35%, then ease out smoothly.
  const holdMs = fadeMs * 0.35;
  if (elapsedMs <= holdMs) return 1;
  const t = (elapsedMs - holdMs) / (fadeMs - holdMs);
  return 1 - t * t;
}

function buildSmoothPath(
  ctx: CanvasRenderingContext2D,
  points: StrokePoint[],
  scrollX: number,
  scrollY: number
): void {
  if (points.length === 0) return;
  const first = points[0];
  ctx.beginPath();
  ctx.moveTo(first.docX - scrollX, first.docY - scrollY);

  if (points.length === 1) {
    ctx.lineTo(first.docX - scrollX + 0.1, first.docY - scrollY + 0.1);
    return;
  }

  for (let i = 1; i < points.length - 1; i++) {
    const curr = points[i];
    const next = points[i + 1];
    const midX = (curr.docX + next.docX) / 2 - scrollX;
    const midY = (curr.docY + next.docY) / 2 - scrollY;
    ctx.quadraticCurveTo(curr.docX - scrollX, curr.docY - scrollY, midX, midY);
  }

  const last = points[points.length - 1];
  ctx.lineTo(last.docX - scrollX, last.docY - scrollY);
}

export const ProjectorOverlay: React.FC<Props> = ({ onClose }) => {
  const [tool, setTool] = useState<ProjectorTool>("highlighter");
  const [color, setColor] = useState<string>(COLORS[1].hex);
  const [fadeMs, setFadeMs] = useState<number>(3000);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokesRef = useRef<ProjectorStroke[]>([]);
  const activeStrokeRef = useRef<ProjectorStroke | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const activePenIdRef = useRef<number | null>(null);
  const lastPenTimeRef = useRef<number>(0);
  const strokeIdRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const tipRef = useRef<{ x: number; y: number } | null>(null);
  const toolRef = useRef(tool);
  const colorRef = useRef(color);
  const fadeMsRef = useRef(fadeMs);

  toolRef.current = tool;
  colorRef.current = color;
  fadeMsRef.current = fadeMs;

  const resizeCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }, []);

  const renderFrame = useCallback(() => {
    rafRef.current = null;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const now = performance.now();
    const scrollX = window.scrollX;
    const scrollY = window.scrollY;
    const width = window.innerWidth;
    const height = window.innerHeight;

    ctx.clearRect(0, 0, width, height);

    const alive: ProjectorStroke[] = [];
    for (const stroke of strokesRef.current) {
      const elapsed = stroke.endedAt !== null ? now - stroke.endedAt : 0;
      const strokeAlpha = computeAlpha(elapsed, stroke.fadeMs);
      if (strokeAlpha <= 0.01) continue;
      alive.push(stroke);

      if (stroke.points.length === 0) continue;
      const avgPressure =
        stroke.points.reduce((sum, p) => sum + p.pressure, 0) / stroke.points.length;

      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = stroke.color;

      if (stroke.tool === "highlighter") {
        // Wide translucent marker stroke that keeps underlying text readable.
        ctx.globalAlpha = strokeAlpha * 0.42;
        ctx.lineWidth = 20 * (0.75 + avgPressure * 0.5);
        buildSmoothPath(ctx, stroke.points, scrollX, scrollY);
        ctx.stroke();
      } else {
        // Sleek, thin glowing neon laser trail with bright hot core.
        ctx.shadowColor = stroke.color;
        ctx.shadowBlur = 20;
        ctx.globalAlpha = strokeAlpha * 0.38;
        ctx.lineWidth = 5 * (0.85 + avgPressure * 0.3);
        buildSmoothPath(ctx, stroke.points, scrollX, scrollY);
        ctx.stroke();

        ctx.shadowBlur = 12;
        ctx.globalAlpha = strokeAlpha * 0.9;
        ctx.lineWidth = 2.1 * (0.85 + avgPressure * 0.3);
        buildSmoothPath(ctx, stroke.points, scrollX, scrollY);
        ctx.stroke();

        ctx.strokeStyle = "#ffffff";
        ctx.shadowBlur = 8;
        ctx.globalAlpha = strokeAlpha * 0.85;
        ctx.lineWidth = 0.95 * (0.85 + avgPressure * 0.3);
        buildSmoothPath(ctx, stroke.points, scrollX, scrollY);
        ctx.stroke();
      }
      ctx.restore();
    }

    strokesRef.current = alive;

    // Draw crisp, compact glowing laser dot at the active pointer tip while dragging.
    if (tipRef.current && activeStrokeRef.current && toolRef.current === "laser") {
      const { x, y } = tipRef.current;
      ctx.save();
      ctx.shadowColor = colorRef.current;
      ctx.shadowBlur = 22;
      ctx.fillStyle = colorRef.current;
      ctx.beginPath();
      ctx.arc(x, y, 4.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.shadowBlur = 10;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(x, y, 1.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (strokesRef.current.length > 0 || activeStrokeRef.current) {
      rafRef.current = window.requestAnimationFrame(renderFrame);
    }
  }, []);

  const scheduleRender = useCallback(() => {
    if (rafRef.current === null) {
      rafRef.current = window.requestAnimationFrame(renderFrame);
    }
  }, [renderFrame]);

  useEffect(() => {
    resizeCanvas();
    const onResize = () => {
      resizeCanvas();
      scheduleRender();
    };
    const onScroll = () => {
      if (strokesRef.current.length > 0 || activeStrokeRef.current) {
        scheduleRender();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };

    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("keydown", onKeyDown);
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [resizeCanvas, scheduleRender, onClose]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if (e.pointerType === "pen") {
      activePenIdRef.current = e.pointerId;
      lastPenTimeRef.current = performance.now();
    } else if (
      e.pointerType === "touch" &&
      (activePenIdRef.current !== null || performance.now() - lastPenTimeRef.current < 600)
    ) {
      return;
    }
    if (activePointerIdRef.current !== null) return;

    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    activePointerIdRef.current = e.pointerId;

    const now = performance.now();
    const pressure = e.pointerType === "pen" && e.pressure > 0 ? mapStylusPressure(e.pressure) : 0.5;
    const stroke: ProjectorStroke = {
      id: ++strokeIdRef.current,
      tool: toolRef.current,
      color: colorRef.current,
      fadeMs: fadeMsRef.current,
      points: [
        {
          docX: e.clientX + window.scrollX,
          docY: e.clientY + window.scrollY,
          time: now,
          pressure
        }
      ],
      endedAt: null
    };
    activeStrokeRef.current = stroke;
    strokesRef.current.push(stroke);
    tipRef.current = { x: e.clientX, y: e.clientY };
    scheduleRender();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== e.pointerId || !activeStrokeRef.current) return;
    e.preventDefault();

    const stroke = activeStrokeRef.current;
    const nativeEvt = e.nativeEvent;
    const samples =
      typeof nativeEvt.getCoalescedEvents === "function"
        ? nativeEvt.getCoalescedEvents()
        : [nativeEvt];
    const now = performance.now();
    for (const s of samples.length > 0 ? samples : [nativeEvt]) {
      const docX = s.clientX + window.scrollX;
      const docY = s.clientY + window.scrollY;
      const prev = stroke.points[stroke.points.length - 1];
      if (prev && Math.hypot(docX - prev.docX, docY - prev.docY) < 1.5) continue;
      const pressure = s.pointerType === "pen" && s.pressure > 0 ? mapStylusPressure(s.pressure) : 0.5;
      stroke.points.push({ docX, docY, time: now, pressure });
    }
    tipRef.current = { x: e.clientX, y: e.clientY };
    scheduleRender();
  };

  const finishStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === "pen" && activePenIdRef.current === e.pointerId) {
      activePenIdRef.current = null;
      lastPenTimeRef.current = performance.now();
    }
    if (activePointerIdRef.current !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    activePointerIdRef.current = null;
    if (activeStrokeRef.current) {
      activeStrokeRef.current.endedAt = performance.now();
      activeStrokeRef.current = null;
    }
    tipRef.current = null;
    scheduleRender();
  };

  const handleClear = () => {
    strokesRef.current = [];
    activeStrokeRef.current = null;
    tipRef.current = null;
    scheduleRender();
  };

  return (
    <>
      <canvas
        ref={canvasRef}
        className={`projector-canvas tool-${tool}`}
        aria-label="Projector fading highlighter canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishStroke}
        onPointerCancel={finishStroke}
      />

      <div className="projector-dock" role="toolbar" aria-label="Projector highlighter controls">
        <div className="projector-group" role="group" aria-label="Tool">
          <button
            type="button"
            className={`projector-btn ${tool === "highlighter" ? "active" : ""}`}
            onClick={() => setTool("highlighter")}
            title="Fading highlighter"
            aria-pressed={tool === "highlighter"}
          >
            <Highlighter size={14} />
            <span>Highlight</span>
          </button>
          <button
            type="button"
            className={`projector-btn ${tool === "laser" ? "active" : ""}`}
            onClick={() => setTool("laser")}
            title="Glowing laser pointer"
            aria-pressed={tool === "laser"}
          >
            <Pointer size={14} />
            <span>Laser</span>
          </button>
        </div>

        <span className="projector-sep" aria-hidden="true" />

        <div className="projector-swatches" role="group" aria-label="Ink color">
          {COLORS.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`projector-swatch ${color === c.hex ? "active" : ""}`}
              style={{ backgroundColor: c.hex }}
              onClick={() => setColor(c.hex)}
              title={c.label}
              aria-label={c.label}
              aria-pressed={color === c.hex}
            />
          ))}
        </div>

        <span className="projector-sep" aria-hidden="true" />

        <div className="projector-group" role="group" aria-label="Fade duration">
          {FADE_OPTIONS.map((opt) => (
            <button
              key={opt.ms}
              type="button"
              className={`projector-fade-btn ${fadeMs === opt.ms ? "active" : ""}`}
              onClick={() => setFadeMs(opt.ms)}
              title={`Fade after ${opt.label}`}
              aria-pressed={fadeMs === opt.ms}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <span className="projector-sep" aria-hidden="true" />

        <button
          type="button"
          className="projector-icon-btn"
          onClick={handleClear}
          title="Clear highlights"
          aria-label="Clear highlights"
        >
          <Eraser size={14} />
        </button>

        <button
          type="button"
          className="projector-close-btn"
          onClick={onClose}
          title="Exit projector mode (Esc)"
          aria-label="Exit projector mode"
        >
          <X size={14} />
          <span>Done</span>
        </button>
      </div>
    </>
  );
};
