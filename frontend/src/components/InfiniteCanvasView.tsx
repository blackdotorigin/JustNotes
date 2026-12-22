import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Blocks,
  Check,
  ChevronDown,
  Circle,
  Copy,
  Diamond,
  Download,
  Eraser,
  FileJson,
  FolderOpen,
  Grid3X3,
  Hand,
  Highlighter,
  Image as ImageIcon,
  Maximize2,
  Minus,
  MoreHorizontal,
  MousePointer2,
  PanelLeftOpen,
  PenTool,
  Pencil,
  Plus,
  Pointer,
  Redo2,
  SlidersHorizontal,
  Sparkles,
  Square,
  StickyNote,
  Trash2,
  Type,
  Undo2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import {
  createDefaultBoard,
  createTemplateElements,
  DEFAULT_TOOL_STYLE,
  FILL_PALETTE,
  GRID_SIZE,
  isLinearType,
  isShapeType,
  loadCanvasStore,
  makeCanvasId,
  makeSeed,
  MAX_ZOOM,
  MIN_ZOOM,
  parseImportedBoardJson,
  resolveColor,
  saveCanvasStore,
  STROKE_PALETTE,
  type AnchorSide,
  type ArrowCurveStyle,
  type ArrowheadStyle,
  type CanvasBoard,
  type CanvasElement,
  type CanvasStoreData,
  type CanvasTemplateId,
  type CanvasTool,
  type ElementBinding,
  type FontFamily,
  type GridMode,
  type Point,
  type RoughnessLevel,
  type StrokeStyle,
  type TextAlign,
  type Viewport,
} from "../lib/canvasTypes";
import type { ThemeId } from "../types";
import {
  ANCHOR_SIDES,
  buildFreehandPath,
  buildPressureFreehandPath,
  exportBoardToPng,
  exportBoardToSvgString,
  fitBoundsToViewport,
  fontCssForFamily,
  getAnchorPoint,
  getArrowheadGeometry,
  getElementBounds,
  getLinearEndpoints,
  hasPressureData,
  getLinearGeometry,
  getNearestAnchor,
  getSelectionBounds,
  getShapeSketchPaths,
  hitTestElement,
  rectsIntersect,
  screenToWorld,
  snapValue,
  strokeDashArray,
  syncBindings,
  triggerDownload,
  type Bounds,
  type ResizeHandle,
} from "../lib/canvasGeometry";
import {
  deleteCanvasAsset,
  deleteCanvasBoard,
  fetchCanvasAssetDataUrl,
  fetchCanvasAssets,
  fetchCanvasBoards,
  saveCanvasBoard,
  uploadCanvasAsset,
  type CanvasAssetMeta,
} from "../api";
import {
  CANVAS_SPRITES,
  SPRITE_CATEGORIES,
  getSpriteByKey,
  type SpriteCategory,
} from "../lib/canvasSprites";

interface Props {
  userId: string;
  theme: ThemeId;
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
}

type ToolDef = {
  id: CanvasTool;
  label: string;
  shortcut: string;
  icon: React.FC<{ size?: number }>;
};

const TOOLS: ToolDef[] = [
  { id: "select", label: "Select", shortcut: "V", icon: MousePointer2 },
  { id: "hand", label: "Pan", shortcut: "H", icon: Hand },
  { id: "rectangle", label: "Box", shortcut: "R", icon: Square },
  { id: "diamond", label: "Decision", shortcut: "D", icon: Diamond },
  { id: "ellipse", label: "Oval", shortcut: "O", icon: Circle },
  { id: "sticky", label: "Sticky", shortcut: "N", icon: StickyNote },
  { id: "arrow", label: "Arrow", shortcut: "A", icon: ArrowRight },
  { id: "line", label: "Line", shortcut: "L", icon: Minus },
  { id: "draw", label: "Draw", shortcut: "P", icon: Pencil },
  { id: "projector", label: "Projector", shortcut: "K", icon: Highlighter },
  { id: "text", label: "Text", shortcut: "T", icon: Type },
  { id: "eraser", label: "Erase", shortcut: "E", icon: Eraser },
];

type ProjectorMode = "highlighter" | "laser";

interface CanvasProjectorStroke {
  id: number;
  mode: ProjectorMode;
  color: string;
  fadeMs: number;
  points: Point[];
  endedAt: number | null;
}

const PROJECTOR_COLORS = [
  "#ef4444",
  "#f59e0b",
  "#2d7a72",
  "#3b82f6",
  "#ec4899",
] as const;

const PROJECTOR_FADES = [
  { label: "1.5s", ms: 1500 },
  { label: "3s", ms: 3000 },
  { label: "5s", ms: 5000 },
] as const;

function projectorAlpha(elapsedMs: number, fadeMs: number): number {
  if (elapsedMs <= 0) return 1;
  if (elapsedMs >= fadeMs) return 0;
  const holdMs = fadeMs * 0.35;
  if (elapsedMs <= holdMs) return 1;
  const t = (elapsedMs - holdMs) / (fadeMs - holdMs);
  return 1 - t * t;
}

const TEMPLATES: { id: CanvasTemplateId; label: string; desc: string }[] = [
  { id: "user-flow", label: "User Flow", desc: "Start, action, decision & retry" },
  { id: "architecture", label: "System Map", desc: "Client, API, DB & worker nodes" },
  { id: "feature-spec", label: "Feature Spec", desc: "Goal, MVP scope & edge cases" },
  { id: "blank", label: "Blank Canvas", desc: "Start with an empty board" },
];

const MAX_HISTORY = 60;

type InteractionState =
  | { kind: "idle" }
  | { kind: "pan"; startClientX: number; startClientY: number; startVp: Viewport }
  | { kind: "pinch"; startDist: number; startMid: Point; startVp: Viewport }
  | { kind: "marquee"; startWorld: Point; currentWorld: Point; additive: boolean }
  | {
      kind: "move";
      startWorld: Point;
      movingIds: Set<string>;
      snapshot: CanvasElement[];
      baseElements: CanvasElement[];
      moved: boolean;
    }
  | {
      kind: "resize";
      elementId: string;
      handle: ResizeHandle;
      startWorld: Point;
      initialEl: CanvasElement;
      snapshot: CanvasElement[];
      moved: boolean;
    }
  | {
      kind: "create";
      elementId: string;
      tool: CanvasTool;
      startWorld: Point;
      startBinding: ElementBinding | null;
      snapshot: CanvasElement[];
      moved: boolean;
    }
  | {
      kind: "draw";
      elementId: string;
      snapshot: CanvasElement[];
    }
  | {
      kind: "erase";
      snapshot: CanvasElement[];
      erasedIds: Set<string>;
    }
  | {
      kind: "projector";
      strokeId: number;
    };

type EditingState = {
  elementId: string;
  value: string;
};

type StyleSettings = {
  strokeColor: string;
  fillColor: string;
  strokeWidth: number;
  strokeStyle: StrokeStyle;
  opacity: number;
  roughness: RoughnessLevel;
  fontSize: number;
  fontFamily: FontFamily;
  textAlign: TextAlign;
};

export const InfiniteCanvasView: React.FC<Props> = ({
  userId,
  theme,
  sidebarOpen,
  onOpenSidebar,
}) => {
  const isDark = theme === "dark";

  const [store, setStore] = useState<CanvasStoreData>(() => loadCanvasStore(userId));
  const [tool, setTool] = useState<CanvasTool>("select");
  const [projectorMode, setProjectorMode] = useState<ProjectorMode>("highlighter");
  const [projectorColor, setProjectorColor] = useState<string>(PROJECTOR_COLORS[1]);
  const [projectorFadeMs, setProjectorFadeMs] = useState<number>(3000);
  const projectorCanvasRef = useRef<HTMLCanvasElement>(null);
  const projectorStrokesRef = useRef<CanvasProjectorStroke[]>([]);
  const projectorActiveIdRef = useRef<number | null>(null);
  const projectorSeqRef = useRef(0);
  const projectorRafRef = useRef<number | null>(null);
  const projectorTipRef = useRef<Point | null>(null);
  const projectorModeRef = useRef(projectorMode);
  const projectorColorRef = useRef(projectorColor);
  const projectorFadeMsRef = useRef(projectorFadeMs);
  projectorModeRef.current = projectorMode;
  projectorColorRef.current = projectorColor;
  projectorFadeMsRef.current = projectorFadeMs;
  // Universal graphic tablet / stylus state (Wacom, Huion, XP-Pen, Apple Pencil, S Pen, Surface Pen, etc.)
  const activePenIdRef = useRef<number | null>(null);
  const lastPenTimeRef = useRef<number>(0);
  const lastPointerTypeRef = useRef<string>("");

  const renderProjectorFrame = useCallback(() => {
    projectorRafRef.current = null;
    const canvas = projectorCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const targetW = Math.max(1, Math.round(rect.width * dpr));
    const targetH = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    const vp = activeBoardRef.current.viewport;
    const now = performance.now();
    const alive: CanvasProjectorStroke[] = [];

    const traceSmooth = (points: Point[]) => {
      if (points.length === 0) return;
      ctx.beginPath();
      const firstX = points[0].x * vp.zoom + vp.x;
      const firstY = points[0].y * vp.zoom + vp.y;
      ctx.moveTo(firstX, firstY);
      if (points.length === 1) {
        ctx.lineTo(firstX + 0.1, firstY + 0.1);
        return;
      }
      for (let i = 1; i < points.length - 1; i++) {
        const currX = points[i].x * vp.zoom + vp.x;
        const currY = points[i].y * vp.zoom + vp.y;
        const nextX = points[i + 1].x * vp.zoom + vp.x;
        const nextY = points[i + 1].y * vp.zoom + vp.y;
        ctx.quadraticCurveTo(currX, currY, (currX + nextX) / 2, (currY + nextY) / 2);
      }
      const last = points[points.length - 1];
      ctx.lineTo(last.x * vp.zoom + vp.x, last.y * vp.zoom + vp.y);
    };

    for (const stroke of projectorStrokesRef.current) {
      const elapsed = stroke.endedAt !== null ? now - stroke.endedAt : 0;
      const alpha = projectorAlpha(elapsed, stroke.fadeMs);
      if (alpha <= 0.01) continue;
      alive.push(stroke);

      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.strokeStyle = stroke.color;

      if (stroke.mode === "highlighter") {
        ctx.globalAlpha = alpha * 0.42;
        ctx.lineWidth = Math.max(8, 22 * vp.zoom);
        traceSmooth(stroke.points);
        ctx.stroke();
      } else {
        ctx.shadowColor = stroke.color;
        ctx.shadowBlur = 20;
        ctx.globalAlpha = alpha * 0.38;
        ctx.lineWidth = Math.max(3, 5 * vp.zoom);
        traceSmooth(stroke.points);
        ctx.stroke();

        ctx.shadowBlur = 12;
        ctx.globalAlpha = alpha * 0.9;
        ctx.lineWidth = Math.max(1.4, 2.1 * vp.zoom);
        traceSmooth(stroke.points);
        ctx.stroke();

        ctx.strokeStyle = "#ffffff";
        ctx.shadowBlur = 8;
        ctx.globalAlpha = alpha * 0.85;
        ctx.lineWidth = Math.max(0.75, 0.95 * vp.zoom);
        traceSmooth(stroke.points);
        ctx.stroke();
      }
      ctx.restore();
    }

    projectorStrokesRef.current = alive;

    if (
      projectorTipRef.current &&
      projectorActiveIdRef.current !== null &&
      projectorModeRef.current === "laser"
    ) {
      const sx = projectorTipRef.current.x * vp.zoom + vp.x;
      const sy = projectorTipRef.current.y * vp.zoom + vp.y;
      ctx.save();
      ctx.shadowColor = projectorColorRef.current;
      ctx.shadowBlur = 22;
      ctx.fillStyle = projectorColorRef.current;
      ctx.beginPath();
      ctx.arc(sx, sy, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 10;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(sx, sy, 1.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (projectorStrokesRef.current.length > 0 || projectorActiveIdRef.current !== null) {
      projectorRafRef.current = window.requestAnimationFrame(renderProjectorFrame);
    }
  }, []);

  const scheduleProjectorRender = useCallback(() => {
    if (projectorRafRef.current === null) {
      projectorRafRef.current = window.requestAnimationFrame(renderProjectorFrame);
    }
  }, [renderProjectorFrame]);

  useEffect(() => {
    return () => {
      if (projectorRafRef.current !== null) {
        window.cancelAnimationFrame(projectorRafRef.current);
        projectorRafRef.current = null;
      }
    };
  }, []);
  const [style, setStyle] = useState<StyleSettings>({ ...DEFAULT_TOOL_STYLE });
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [marquee, setMarquee] = useState<Bounds | null>(null);
  const [snapTarget, setSnapTarget] = useState<{ binding: ElementBinding; point: Point } | null>(null);
  const [spacePressed, setSpacePressed] = useState(false);

  const [boardsOpen, setBoardsOpen] = useState(false);
  const [elementsOpen, setElementsOpen] = useState(false);
  const [elementSearch, setElementSearch] = useState("");
  const [elementCategory, setElementCategory] = useState<"All" | SpriteCategory | "Custom">("All");
  const [customAssets, setCustomAssets] = useState<CanvasAssetMeta[]>([]);
  const [assetsLoaded, setAssetsLoaded] = useState(false);
  const [assetsLoading, setAssetsLoading] = useState(false);
  const [assetsUploading, setAssetsUploading] = useState(false);
  const [assetUrls, setAssetUrls] = useState<Record<string, string>>({});
  const fetchingAssetIdsRef = useRef<Set<string>>(new Set());
  const spriteInputRef = useRef<HTMLInputElement>(null);
  const draggingNodeRef = useRef<{
    spriteKey?: string;
    assetId?: string;
    label: string;
    accent?: string;
    tint?: string;
  } | null>(null);
  const [nodeDragOver, setNodeDragOver] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(() =>
    typeof window !== "undefined" ? window.matchMedia("(min-width: 1025px)").matches : true
  );
  const [editingBoardName, setEditingBoardName] = useState(false);
  const [boardNameDraft, setBoardNameDraft] = useState("");
  const [saveNote, setSaveNote] = useState<{ text: string; error?: boolean }>({ text: "Saved locally" });
  const [toast, setToast] = useState<string | null>(null);
  const [viewportSize, setViewportSize] = useState({ width: 1000, height: 640 });

  const historyRef = useRef<{ past: CanvasElement[][]; future: CanvasElement[][] }>({
    past: [],
    future: [],
  });
  const [historyMeta, setHistoryMeta] = useState({ canUndo: false, canRedo: false });

  const stageRef = useRef<HTMLDivElement>(null);
  const textEditorRef = useRef<HTMLTextAreaElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const interactionRef = useRef<InteractionState>({ kind: "idle" });
  const pointersRef = useRef<Map<number, { clientX: number; clientY: number }>>(new Map());
  const lastTapRef = useRef<{ id: string; time: number } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const storeRef = useRef(store);
  const remoteTimersRef = useRef<Map<string, number>>(new Map());
  const remoteVersionsRef = useRef<Map<string, number>>(new Map());
  const remoteSavedVersionsRef = useRef<Map<string, number>>(new Map());
  const remoteSavingIdsRef = useRef<Set<string>>(new Set());
  const remoteEnabledRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    storeRef.current = store;
  }, [store]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const persistBoardRemote = useCallback(async (boardId: string) => {
    if (remoteSavingIdsRef.current.has(boardId)) return;
    remoteSavingIdsRef.current.add(boardId);
    try {
      while (
        (remoteSavedVersionsRef.current.get(boardId) ?? 0) !==
        (remoteVersionsRef.current.get(boardId) ?? 0)
      ) {
        const version = remoteVersionsRef.current.get(boardId) ?? 0;
        const board = storeRef.current.boards.find((b) => b.id === boardId);
        if (!board) {
          remoteSavedVersionsRef.current.set(boardId, version);
          break;
        }
        await saveCanvasBoard(board);
        remoteSavedVersionsRef.current.set(boardId, version);
      }
      if (mountedRef.current) {
        setSaveNote({ text: "Synced" });
      }
    } catch {
      if (mountedRef.current) {
        setSaveNote({ text: "Saved locally", error: false });
      }
    } finally {
      remoteSavingIdsRef.current.delete(boardId);
    }
  }, []);

  const scheduleRemoteSave = useCallback(
    (boardId: string) => {
      if (!remoteEnabledRef.current) return;
      const nextVersion = (remoteVersionsRef.current.get(boardId) ?? 0) + 1;
      remoteVersionsRef.current.set(boardId, nextVersion);
      if (mountedRef.current) setSaveNote({ text: "Saving..." });
      const prevTimer = remoteTimersRef.current.get(boardId);
      if (prevTimer) window.clearTimeout(prevTimer);
      const timer = window.setTimeout(() => {
        remoteTimersRef.current.delete(boardId);
        void persistBoardRemote(boardId);
      }, 650);
      remoteTimersRef.current.set(boardId, timer);
    },
    [persistBoardRemote],
  );

  // Reload local cache & sync/migrate with PostgreSQL when user changes
  useEffect(() => {
    let active = true;
    const localData = loadCanvasStore(userId);
    setStore(localData);
    setSelectedIds(new Set());
    setEditing(null);
    historyRef.current = { past: [], future: [] };
    setHistoryMeta({ canUndo: false, canRedo: false });
    remoteTimersRef.current.forEach((t) => window.clearTimeout(t));
    remoteTimersRef.current.clear();
    remoteVersionsRef.current.clear();
    remoteSavedVersionsRef.current.clear();
    remoteEnabledRef.current = false;
    setSaveNote({ text: "Syncing..." });

    void fetchCanvasBoards()
      .then(async ({ boards: remoteBoards }) => {
        if (!active) return;
        remoteEnabledRef.current = true;
        const remoteMap = new Map(remoteBoards.map((b) => [b.id, b]));
        const mergedMap = new Map<string, CanvasBoard>();
        const toPush: CanvasBoard[] = [];

        for (const rb of remoteBoards) {
          mergedMap.set(rb.id, rb);
        }

        for (const lb of localData.boards) {
          const isPlaceholder =
            lb.elements.length === 0 && lb.name === "Feature Flow" && remoteBoards.length > 0;
          if (isPlaceholder) continue;
          const rb = remoteMap.get(lb.id);
          if (!rb) {
            mergedMap.set(lb.id, lb);
            if (lb.elements.length > 0 || lb.name !== "Feature Flow") {
              toPush.push(lb);
            }
          } else {
            const localTime = Date.parse(lb.updatedAt) || 0;
            const remoteTime = Date.parse(rb.updatedAt) || 0;
            if (localTime > remoteTime + 1000) {
              mergedMap.set(lb.id, lb);
              toPush.push(lb);
            }
          }
        }

        let mergedBoards = Array.from(mergedMap.values()).sort(
          (a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0),
        );
        if (mergedBoards.length === 0) {
          mergedBoards = [createDefaultBoard("Feature Flow")];
        }

        const nextActiveId = mergedBoards.some((b) => b.id === localData.activeBoardId)
          ? localData.activeBoardId
          : mergedBoards[0].id;

        const nextStore: CanvasStoreData = {
          version: 1,
          activeBoardId: nextActiveId,
          boards: mergedBoards,
        };
        storeRef.current = nextStore;
        setStore(nextStore);
        saveCanvasStore(userId, nextStore);

        if (toPush.length > 0) {
          await Promise.all(toPush.map((b) => saveCanvasBoard(b).catch(() => null)));
        }
        if (active) setSaveNote({ text: "Synced" });
      })
      .catch(() => {
        if (!active) return;
        remoteEnabledRef.current = false;
        setSaveNote({ text: "Saved locally" });
      });

    return () => {
      active = false;
    };
  }, [userId]);

  // Always cache to account-scoped localStorage for instant reloads & offline fallback
  useEffect(() => {
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      const err = saveCanvasStore(userId, store);
      if (err && mountedRef.current) setSaveNote({ text: "Save failed", error: true });
    }, 180);
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, [store, userId]);

  // Flush unsaved local + pending remote changes on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      saveCanvasStore(userId, storeRef.current);
      remoteTimersRef.current.forEach((timer, boardId) => {
        window.clearTimeout(timer);
        if (remoteEnabledRef.current) {
          const board = storeRef.current.boards.find((b) => b.id === boardId);
          if (board) void saveCanvasBoard(board).catch(() => null);
        }
      });
      remoteTimersRef.current.clear();
    };
  }, [userId]);

  // Measure canvas stage for accurate Fit-to-View & zoom centering
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const update = () => {
      setViewportSize({ width: el.clientWidth || 1000, height: el.clientHeight || 640 });
    };
    update();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2200);
  }, []);

  const activeBoard: CanvasBoard = useMemo(() => {
    return store.boards.find((b) => b.id === store.activeBoardId) ?? store.boards[0];
  }, [store]);

  const activeBoardRef = useRef(activeBoard);
  useEffect(() => {
    activeBoardRef.current = activeBoard;
  }, [activeBoard]);

  useEffect(() => {
    if (projectorStrokesRef.current.length > 0 || projectorActiveIdRef.current !== null) {
      scheduleProjectorRender();
    }
  }, [activeBoard.viewport, viewportSize, scheduleProjectorRender]);

  const selectedElements = useMemo(
    () => activeBoard.elements.filter((el) => selectedIds.has(el.id)),
    [activeBoard.elements, selectedIds],
  );

  const selectionBounds = useMemo(
    () => getSelectionBounds(selectedElements),
    [selectedElements],
  );

  const singleSelectedShape = useMemo(() => {
    if (selectedElements.length !== 1) return null;
    return isShapeType(selectedElements[0].type) ? selectedElements[0] : null;
  }, [selectedElements]);

  const singleSelectedLinear = useMemo(() => {
    if (selectedElements.length !== 1) return null;
    return isLinearType(selectedElements[0].type) ? selectedElements[0] : null;
  }, [selectedElements]);

  const syncHistoryMeta = useCallback(() => {
    setHistoryMeta({
      canUndo: historyRef.current.past.length > 0,
      canRedo: historyRef.current.future.length > 0,
    });
  }, []);

  const pushHistory = useCallback(
    (snapshot: CanvasElement[]) => {
      historyRef.current.past.push(snapshot);
      if (historyRef.current.past.length > MAX_HISTORY) {
        historyRef.current.past.shift();
      }
      historyRef.current.future = [];
      syncHistoryMeta();
    },
    [syncHistoryMeta],
  );

  const updateActiveBoard = useCallback(
    (updater: (board: CanvasBoard) => CanvasBoard) => {
      const targetId = storeRef.current.activeBoardId;
      setStore((prev) => ({
        ...prev,
        boards: prev.boards.map((b) =>
          b.id === prev.activeBoardId
            ? { ...updater(b), updatedAt: new Date().toISOString() }
            : b,
        ),
      }));
      scheduleRemoteSave(targetId);
    },
    [scheduleRemoteSave],
  );

  const setElementsWithBindings = useCallback(
    (updater: (elements: CanvasElement[]) => CanvasElement[], recordSnapshot?: CanvasElement[]) => {
      if (recordSnapshot) pushHistory(recordSnapshot);
      updateActiveBoard((b) => ({
        ...b,
        elements: syncBindings(updater(b.elements)),
      }));
    },
    [pushHistory, updateActiveBoard],
  );

  const handleUndo = useCallback(() => {
    const past = historyRef.current.past;
    if (past.length === 0) return;
    const prevElements = past.pop()!;
    historyRef.current.future.push(activeBoardRef.current.elements);
    setEditing(null);
    updateActiveBoard((b) => ({ ...b, elements: prevElements }));
    setSelectedIds((curr) => {
      const valid = new Set(prevElements.map((e) => e.id));
      return new Set(Array.from(curr).filter((id) => valid.has(id)));
    });
    syncHistoryMeta();
  }, [syncHistoryMeta, updateActiveBoard]);

  const handleRedo = useCallback(() => {
    const future = historyRef.current.future;
    if (future.length === 0) return;
    const nextElements = future.pop()!;
    historyRef.current.past.push(activeBoardRef.current.elements);
    setEditing(null);
    updateActiveBoard((b) => ({ ...b, elements: nextElements }));
    setSelectedIds((curr) => {
      const valid = new Set(nextElements.map((e) => e.id));
      return new Set(Array.from(curr).filter((id) => valid.has(id)));
    });
    syncHistoryMeta();
  }, [syncHistoryMeta, updateActiveBoard]);

  const zoomAtPoint = useCallback(
    (nextZoom: number, clientX?: number, clientY?: number) => {
      const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoom));
      const rect = stageRef.current?.getBoundingClientRect();
      const cx = clientX !== undefined && rect ? clientX - rect.left : viewportSize.width / 2;
      const cy = clientY !== undefined && rect ? clientY - rect.top : viewportSize.height / 2;
      updateActiveBoard((b) => {
        const worldX = (cx - b.viewport.x) / b.viewport.zoom;
        const worldY = (cy - b.viewport.y) / b.viewport.zoom;
        return {
          ...b,
          viewport: {
            zoom: clamped,
            x: cx - worldX * clamped,
            y: cy - worldY * clamped,
          },
        };
      });
    },
    [updateActiveBoard, viewportSize.height, viewportSize.width],
  );

  const handleFitToView = useCallback(() => {
    const b = activeBoardRef.current;
    const bounds = getSelectionBounds(b.elements);
    if (!bounds) {
      updateActiveBoard((board) => ({
        ...board,
        viewport: { x: 0, y: 0, zoom: 1 },
      }));
      return;
    }
    const vp = fitBoundsToViewport(bounds, viewportSize.width, viewportSize.height, 64);
    updateActiveBoard((board) => ({ ...board, viewport: vp }));
  }, [updateActiveBoard, viewportSize.height, viewportSize.width]);

  const handleResetZoom = useCallback(() => {
    zoomAtPoint(1);
  }, [zoomAtPoint]);

  const handleDeleteSelected = useCallback(() => {
    if (selectedIds.size === 0) return;
    const snap = activeBoardRef.current.elements;
    setElementsWithBindings(
      (els) =>
        els
          .filter((e) => !selectedIds.has(e.id))
          .map((e) => ({
            ...e,
            startBinding:
              e.startBinding && selectedIds.has(e.startBinding.elementId)
                ? null
                : e.startBinding,
            endBinding:
              e.endBinding && selectedIds.has(e.endBinding.elementId) ? null : e.endBinding,
          })),
      snap,
    );
    setSelectedIds(new Set());
    setEditing(null);
  }, [selectedIds, setElementsWithBindings]);

  const handleDuplicateSelected = useCallback(() => {
    if (selectedElements.length === 0) return;
    const snap = activeBoardRef.current.elements;
    const idMap = new Map<string, string>();
    for (const el of selectedElements) {
      idMap.set(el.id, makeCanvasId("el"));
    }
    const copies: CanvasElement[] = selectedElements.map((el) => ({
      ...el,
      id: idMap.get(el.id)!,
      x: el.x + 28,
      y: el.y + 28,
      seed: makeSeed(),
      startBinding:
        el.startBinding && idMap.has(el.startBinding.elementId)
          ? { ...el.startBinding, elementId: idMap.get(el.startBinding.elementId)! }
          : null,
      endBinding:
        el.endBinding && idMap.has(el.endBinding.elementId)
          ? { ...el.endBinding, elementId: idMap.get(el.endBinding.elementId)! }
          : null,
    }));
    setElementsWithBindings((els) => [...els, ...copies], snap);
    setSelectedIds(new Set(copies.map((c) => c.id)));
  }, [selectedElements, setElementsWithBindings]);

  const handleLayerMove = useCallback(
    (direction: "front" | "back") => {
      if (selectedIds.size === 0) return;
      const snap = activeBoardRef.current.elements;
      setElementsWithBindings((els) => {
        const chosen = els.filter((e) => selectedIds.has(e.id));
        const rest = els.filter((e) => !selectedIds.has(e.id));
        return direction === "front" ? [...rest, ...chosen] : [...chosen, ...rest];
      }, snap);
    },
    [selectedIds, setElementsWithBindings],
  );

  const applyStylePatch = useCallback(
    (patch: Partial<StyleSettings>) => {
      setStyle((prev) => ({ ...prev, ...patch }));
      if (selectedIds.size === 0) return;
      const snap = activeBoardRef.current.elements;
      setElementsWithBindings(
        (els) =>
          els.map((el) => (selectedIds.has(el.id) ? { ...el, ...patch } : el)),
        snap,
      );
    },
    [selectedIds, setElementsWithBindings],
  );

  // Quick-add connected flowchart node from a selected shape's + port
  const handleQuickAddConnected = useCallback(
    (source: CanvasElement, side: AnchorSide) => {
      const gap = 96;
      const w = Math.max(146, Math.min(220, Math.abs(source.width) || 184));
      const h = Math.max(72, Math.min(120, Math.abs(source.height) || 88));
      const sb = getElementBounds(source);
      const nextX =
        side === "right"
          ? sb.x + sb.width + gap
          : side === "left"
          ? sb.x - gap - w
          : sb.x + sb.width / 2 - w / 2;
      const nextY =
        side === "bottom"
          ? sb.y + sb.height + gap
          : side === "top"
          ? sb.y - gap - h
          : sb.y + sb.height / 2 - h / 2;

      const opp: Record<AnchorSide, AnchorSide> = {
        top: "bottom",
        right: "left",
        bottom: "top",
        left: "right",
      };

      const newNode: CanvasElement = {
        id: makeCanvasId("el"),
        type: source.type === "diamond" ? "rectangle" : source.type,
        x: snapValue(nextX, activeBoardRef.current.snapToGrid),
        y: snapValue(nextY, activeBoardRef.current.snapToGrid),
        width: w,
        height: h,
        strokeColor: source.strokeColor,
        fillColor: source.fillColor,
        strokeWidth: source.strokeWidth,
        strokeStyle: "solid",
        opacity: 1,
        roughness: source.roughness ?? 1,
        seed: makeSeed(),
        text: "Next step",
        fontSize: source.fontSize || 17.5,
        fontFamily: source.fontFamily,
        textAlign: "center",
      };

      const startPt = getAnchorPoint(source, side);
      const endPt = getAnchorPoint(newNode, opp[side]);
      const connector: CanvasElement = {
        id: makeCanvasId("el"),
        type: "arrow",
        x: startPt.x,
        y: startPt.y,
        width: endPt.x - startPt.x,
        height: endPt.y - startPt.y,
        points: [
          { x: 0, y: 0 },
          { x: endPt.x - startPt.x, y: endPt.y - startPt.y },
        ],
        strokeColor: source.strokeColor,
        fillColor: "transparent",
        strokeWidth: 2,
        strokeStyle: "solid",
        opacity: 1,
        roughness: source.roughness ?? 1,
        seed: makeSeed(),
        text: "",
        fontSize: 15,
        fontFamily: source.fontFamily,
        textAlign: "center",
        arrowHeadStart: "none",
        arrowHeadEnd: "arrow",
        arrowStyle: "straight",
        startBinding: { elementId: source.id, side },
        endBinding: { elementId: newNode.id, side: opp[side] },
      };

      const snap = activeBoardRef.current.elements;
      setElementsWithBindings((els) => [...els, newNode, connector], snap);
      setSelectedIds(new Set([newNode.id]));
      setTool("select");
      // Immediately let user rename the spawned node
      setEditing({ elementId: newNode.id, value: newNode.text });
    },
    [setElementsWithBindings],
  );

  // Focus text editor when opened
  useEffect(() => {
    if (!editing) return;
    const id = window.requestAnimationFrame(() => {
      const ta = textEditorRef.current;
      if (ta) {
        ta.focus();
        ta.select();
      }
    });
    return () => window.cancelAnimationFrame(id);
  }, [editing?.elementId]);

  const commitEditing = useCallback(() => {
    if (!editing) return;
    const { elementId, value } = editing;
    const target = activeBoardRef.current.elements.find((e) => e.id === elementId);
    setEditing(null);
    if (!target) return;

    const trimmed = value.replace(/\r/g, "");
    if (target.type === "text" && !trimmed.trim()) {
      setElementsWithBindings(
        (els) => els.filter((e) => e.id !== elementId),
        activeBoardRef.current.elements,
      );
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(elementId);
        return next;
      });
      return;
    }

    if (trimmed === target.text) return;
    setElementsWithBindings(
      (els) =>
        els.map((e) => {
          if (e.id !== elementId) return e;
          if (e.type === "text") {
            const lines = trimmed.split("\n");
            const longest = Math.max(...lines.map((l) => l.length), 4);
            return {
              ...e,
              text: trimmed,
              width: Math.max(80, longest * e.fontSize * 0.62 + 20),
              height: Math.max(32, lines.length * e.fontSize * 1.35 + 12),
            };
          }
          return { ...e, text: trimmed };
        }),
      activeBoardRef.current.elements,
    );
  }, [editing, setElementsWithBindings]);

  // Keep inspector style synced when selecting a single element
  useEffect(() => {
    if (selectedElements.length === 1) {
      const el = selectedElements[0];
      setStyle({
        strokeColor: el.strokeColor,
        fillColor: el.fillColor,
        strokeWidth: el.strokeWidth,
        strokeStyle: el.strokeStyle,
        opacity: el.opacity,
        roughness: (el.roughness ?? 1) as RoughnessLevel,
        fontSize: el.fontSize,
        fontFamily: el.fontFamily,
        textAlign: el.textAlign,
      });
    }
  }, [selectedElements]);

  // Keyboard shortcuts
  useEffect(() => {
    const isInputFocused = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isInputFocused(e.target) || editing) return;

      if (e.code === "Space" && !e.repeat) {
        e.preventDefault();
        setSpacePressed(true);
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && key === "z") {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if (mod && key === "y") {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (mod && key === "d") {
        e.preventDefault();
        handleDuplicateSelected();
        return;
      }
      if (mod && key === "a") {
        e.preventDefault();
        setSelectedIds(new Set(activeBoardRef.current.elements.map((el) => el.id)));
        return;
      }
      if (mod && key === "0") {
        e.preventDefault();
        handleResetZoom();
        return;
      }
      if (mod && key === "1") {
        e.preventDefault();
        handleFitToView();
        return;
      }
      if (mod && (key === "=" || key === "+")) {
        e.preventDefault();
        zoomAtPoint(activeBoardRef.current.viewport.zoom * 1.15);
        return;
      }
      if (mod && key === "-") {
        e.preventDefault();
        zoomAtPoint(activeBoardRef.current.viewport.zoom / 1.15);
        return;
      }

      if (key === "escape") {
        setSelectedIds(new Set());
        setTool("select");
        setBoardsOpen(false);
        setMoreOpen(false);
        return;
      }
      if (key === "delete" || key === "backspace") {
        if (selectedIds.size > 0) {
          e.preventDefault();
          handleDeleteSelected();
        }
        return;
      }
      if (["arrowup", "arrowdown", "arrowleft", "arrowright"].includes(key) && selectedIds.size > 0) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 2;
        const dx = key === "arrowleft" ? -step : key === "arrowright" ? step : 0;
        const dy = key === "arrowup" ? -step : key === "arrowdown" ? step : 0;
        const snap = activeBoardRef.current.elements;
        setElementsWithBindings(
          (els) =>
            els.map((el) => {
              if (!selectedIds.has(el.id)) return el;
              if (
                isLinearType(el.type) &&
                ((el.startBinding && selectedIds.has(el.startBinding.elementId)) ||
                  (el.endBinding && selectedIds.has(el.endBinding.elementId)))
              ) {
                return el;
              }
              return { ...el, x: el.x + dx, y: el.y + dy };
            }),
          snap,
        );
        return;
      }

      if (!mod && !e.altKey) {
        const match = TOOLS.find((t) => t.shortcut.toLowerCase() === key);
        if (match) {
          setTool(match.id);
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpacePressed(false);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [
    editing,
    handleDeleteSelected,
    handleDuplicateSelected,
    handleFitToView,
    handleRedo,
    handleResetZoom,
    handleUndo,
    selectedIds,
    setElementsWithBindings,
    zoomAtPoint,
  ]);

  // Native wheel handler with passive:false for silky pinch-to-zoom & pan on trackpads
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const factor = e.deltaY < 0 ? 1.09 : 1 / 1.09;
        zoomAtPoint(activeBoardRef.current.viewport.zoom * factor, e.clientX, e.clientY);
      } else {
        updateActiveBoard((b) => ({
          ...b,
          viewport: {
            ...b.viewport,
            x: b.viewport.x - e.deltaX,
            y: b.viewport.y - e.deltaY,
          },
        }));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [updateActiveBoard, zoomAtPoint]);

  const getResizeHandles = (el: CanvasElement): { handle: ResizeHandle; x: number; y: number }[] => {
    if (isLinearType(el.type)) {
      const { start, end } = getLinearEndpoints(el);
      return [
        { handle: "start", x: start.x, y: start.y },
        { handle: "end", x: end.x, y: end.y },
      ];
    }
    const b = getElementBounds(el);
    return [
      { handle: "nw", x: b.x, y: b.y },
      { handle: "ne", x: b.x + b.width, y: b.y },
      { handle: "sw", x: b.x, y: b.y + b.height },
      { handle: "se", x: b.x + b.width, y: b.y + b.height },
    ];
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button === 2) return; // ignore right click

    // Universal palm rejection: ignore stray palm/touch input while a stylus is active or just lifted.
    if (e.pointerType === "pen") {
      activePenIdRef.current = e.pointerId;
      lastPenTimeRef.current = performance.now();
    } else if (
      e.pointerType === "touch" &&
      (activePenIdRef.current !== null || performance.now() - lastPenTimeRef.current < 600)
    ) {
      return;
    }
    lastPointerTypeRef.current = e.pointerType;

    if (editing) commitEditing();

    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();

    // Track multi-touch pointers for pinch-to-zoom & pan
    pointersRef.current.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
    stage.setPointerCapture(e.pointerId);

    if (pointersRef.current.size === 2) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].clientX - pts[0].clientX, pts[1].clientY - pts[0].clientY) || 1;
      const mid = {
        x: (pts[0].clientX + pts[1].clientX) / 2,
        y: (pts[0].clientY + pts[1].clientY) / 2,
      };
      // Revert any in-progress 1-finger draw/create before starting pinch
      const curr = interactionRef.current;
      if (curr.kind === "create" || curr.kind === "draw") {
        updateActiveBoard((b) => ({ ...b, elements: curr.snapshot }));
      } else if (curr.kind === "projector") {
        const stroke = projectorStrokesRef.current.find((s) => s.id === curr.strokeId);
        if (stroke) stroke.endedAt = performance.now();
        projectorActiveIdRef.current = null;
        projectorTipRef.current = null;
        scheduleProjectorRender();
      }
      setMarquee(null);
      setSnapTarget(null);
      interactionRef.current = {
        kind: "pinch",
        startDist: dist,
        startMid: mid,
        startVp: { ...activeBoardRef.current.viewport },
      };
      return;
    }

    const board = activeBoardRef.current;
    const world = screenToWorld(e.clientX, e.clientY, rect, board.viewport);
    const touchTol = e.pointerType === "touch" ? 16 / board.viewport.zoom : 9 / board.viewport.zoom;

    // Middle-click, Spacebar, or Hand tool => Pan
    if (e.button === 1 || spacePressed || tool === "hand") {
      interactionRef.current = {
        kind: "pan",
        startClientX: e.clientX,
        startClientY: e.clientY,
        startVp: { ...board.viewport },
      };
      return;
    }

    // Eraser tool — OR automatic hardware stylus eraser end / barrel eraser button
    const isPenEraser = e.pointerType === "pen" && (e.button === 5 || (e.buttons & 32) === 32);
    if (tool === "eraser" || isPenEraser) {
      const hit = [...board.elements].reverse().find((el) => hitTestElement(el, world, touchTol));
      const erasedIds = new Set<string>();
      const snapshot = board.elements;
      if (hit) {
        erasedIds.add(hit.id);
        updateActiveBoard((b) => ({
          ...b,
          elements: b.elements
            .filter((el) => el.id !== hit.id)
            .map((el) => ({
              ...el,
              startBinding: el.startBinding?.elementId === hit.id ? null : el.startBinding,
              endBinding: el.endBinding?.elementId === hit.id ? null : el.endBinding,
            })),
        }));
      }
      interactionRef.current = { kind: "erase", snapshot, erasedIds };
      return;
    }

    // Ephemeral Projector fading highlighter / laser tool (world-anchored, 120Hz canvas)
    if (tool === "projector") {
      const id = ++projectorSeqRef.current;
      const stroke: CanvasProjectorStroke = {
        id,
        mode: projectorModeRef.current,
        color: projectorColorRef.current,
        fadeMs: projectorFadeMsRef.current,
        points: [{ x: world.x, y: world.y }],
        endedAt: null,
      };
      projectorStrokesRef.current.push(stroke);
      projectorActiveIdRef.current = id;
      projectorTipRef.current = { x: world.x, y: world.y };
      interactionRef.current = { kind: "projector", strokeId: id };
      scheduleProjectorRender();
      return;
    }

    // Freehand draw tool (captures real stylus pressure for all W3C Pointer Events tablets)
    if (tool === "draw") {
      const startPressure =
        e.pointerType === "pen"
          ? Math.max(0.05, Math.min(1, e.pressure > 0 ? e.pressure : 0.35))
          : undefined;
      const newEl: CanvasElement = {
        id: makeCanvasId("el"),
        type: "draw",
        x: world.x,
        y: world.y,
        width: 0,
        height: 0,
        points: [{ x: 0, y: 0, ...(startPressure !== undefined ? { pressure: startPressure } : {}) }],
        strokeColor: style.strokeColor,
        fillColor: "transparent",
        strokeWidth: style.strokeWidth,
        strokeStyle: style.strokeStyle,
        opacity: style.opacity,
        roughness: 0,
        seed: makeSeed(),
        text: "",
        fontSize: style.fontSize,
        fontFamily: style.fontFamily,
        textAlign: "left",
      };
      const snapshot = board.elements;
      updateActiveBoard((b) => ({ ...b, elements: [...b.elements, newEl] }));
      setSelectedIds(new Set());
      interactionRef.current = { kind: "draw", elementId: newEl.id, snapshot };
      return;
    }

    // Text tool
    if (tool === "text") {
      const existingText = [...board.elements]
        .reverse()
        .find((el) => el.type === "text" && hitTestElement(el, world, touchTol));
      if (existingText) {
        setSelectedIds(new Set([existingText.id]));
        setEditing({ elementId: existingText.id, value: existingText.text });
        setTool("select");
        return;
      }
      const newEl: CanvasElement = {
        id: makeCanvasId("el"),
        type: "text",
        x: snapValue(world.x, board.snapToGrid),
        y: snapValue(world.y, board.snapToGrid),
        width: 160,
        height: 36,
        strokeColor: style.strokeColor,
        fillColor: "transparent",
        strokeWidth: style.strokeWidth,
        strokeStyle: "solid",
        opacity: style.opacity,
        roughness: 0,
        seed: makeSeed(),
        text: "",
        fontSize: style.fontSize,
        fontFamily: style.fontFamily,
        textAlign: style.textAlign === "center" ? "left" : style.textAlign,
      };
      setElementsWithBindings((els) => [...els, newEl], board.elements);
      setSelectedIds(new Set([newEl.id]));
      setEditing({ elementId: newEl.id, value: "" });
      setTool("select");
      return;
    }

    // Creation tools (shapes + arrow/line)
    if (isShapeType(tool) || isLinearType(tool)) {
      const isSticky = tool === "sticky";
      const snappedStart = {
        x: snapValue(world.x, board.snapToGrid),
        y: snapValue(world.y, board.snapToGrid),
      };
      let startBinding: ElementBinding | null = null;
      let startPt = snappedStart;
      if (isLinearType(tool)) {
        const nearest = getNearestAnchor(world, board.elements, 32 / board.viewport.zoom);
        if (nearest) {
          startBinding = nearest.binding;
          startPt = nearest.point;
        }
      }

      const newEl: CanvasElement = {
        id: makeCanvasId("el"),
        type: tool,
        x: startPt.x,
        y: startPt.y,
        width: 0,
        height: 0,
        points: isLinearType(tool) ? [{ x: 0, y: 0 }, { x: 0, y: 0 }] : undefined,
        strokeColor: isSticky && style.strokeColor === "ink" ? "#b4532a" : style.strokeColor,
        fillColor:
          isSticky && style.fillColor === "transparent"
            ? "#fef3c7"
            : style.fillColor,
        strokeWidth: isSticky ? 1.5 : style.strokeWidth,
        strokeStyle: style.strokeStyle,
        opacity: style.opacity,
        roughness: isSticky ? 0 : style.roughness,
        seed: makeSeed(),
        text: "",
        fontSize: style.fontSize,
        fontFamily: style.fontFamily,
        textAlign: isSticky ? "left" : "center",
        arrowHeadStart: "none",
        arrowHeadEnd: tool === "arrow" ? "arrow" : "none",
        arrowStyle: "straight",
        startBinding,
        endBinding: null,
      };
      const snapshot = board.elements;
      updateActiveBoard((b) => ({ ...b, elements: [...b.elements, newEl] }));
      setSelectedIds(new Set([newEl.id]));
      interactionRef.current = {
        kind: "create",
        elementId: newEl.id,
        tool,
        startWorld: startPt,
        startBinding,
        snapshot,
        moved: false,
      };
      return;
    }

    // Select tool
    // 1. Check resize/endpoint handles on currently single-selected element
    if (selectedElements.length === 1) {
      const sel = selectedElements[0];
      const handleRadius = (e.pointerType === "touch" ? 18 : 11) / board.viewport.zoom;
      for (const h of getResizeHandles(sel)) {
        if (Math.hypot(world.x - h.x, world.y - h.y) <= handleRadius) {
          interactionRef.current = {
            kind: "resize",
            elementId: sel.id,
            handle: h.handle,
            startWorld: world,
            initialEl: {
              ...sel,
              points: sel.points ? sel.points.map((p) => ({ ...p })) : undefined,
            },
            snapshot: board.elements,
            moved: false,
          };
          return;
        }
      }
    }

    // 2. Hit test elements from top to bottom
    const hit = [...board.elements].reverse().find((el) => hitTestElement(el, world, touchTol));
    if (hit) {
      // Double-tap on touch to edit label
      const now = Date.now();
      if (
        e.pointerType === "touch" &&
        lastTapRef.current &&
        lastTapRef.current.id === hit.id &&
        now - lastTapRef.current.time < 360
      ) {
        lastTapRef.current = null;
        if (hit.type !== "draw") {
          setSelectedIds(new Set([hit.id]));
          setEditing({ elementId: hit.id, value: hit.text });
          return;
        }
      }
      lastTapRef.current = { id: hit.id, time: now };

      let nextSelected = selectedIds;
      if (e.shiftKey) {
        nextSelected = new Set(selectedIds);
        if (nextSelected.has(hit.id)) nextSelected.delete(hit.id);
        else nextSelected.add(hit.id);
        setSelectedIds(nextSelected);
      } else if (!selectedIds.has(hit.id)) {
        nextSelected = new Set([hit.id]);
        setSelectedIds(nextSelected);
      }

      interactionRef.current = {
        kind: "move",
        startWorld: world,
        movingIds: nextSelected,
        snapshot: board.elements,
        baseElements: board.elements,
        moved: false,
      };
      return;
    }

    // 3. Empty canvas click/drag => Marquee selection
    if (!e.shiftKey) setSelectedIds(new Set());
    setMarquee({ x: world.x, y: world.y, width: 0, height: 0 });
    interactionRef.current = {
      kind: "marquee",
      startWorld: world,
      currentWorld: world,
      additive: e.shiftKey,
    };
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const stage = stageRef.current;
    if (!stage) return;
    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
    }

    const st = interactionRef.current;
    const rect = stage.getBoundingClientRect();
    const board = activeBoardRef.current;

    // Show subtle snap anchor hint when hovering with arrow/line tool
    if (st.kind === "idle") {
      if (isLinearType(tool) && e.pointerType !== "touch") {
        const w = screenToWorld(e.clientX, e.clientY, rect, board.viewport);
        setSnapTarget(getNearestAnchor(w, board.elements, 30 / board.viewport.zoom));
      } else if (snapTarget) {
        setSnapTarget(null);
      }
      return;
    }

    if (st.kind === "pinch" && pointersRef.current.size >= 2) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].clientX - pts[0].clientX, pts[1].clientY - pts[0].clientY) || 1;
      const mid = {
        x: (pts[0].clientX + pts[1].clientX) / 2,
        y: (pts[0].clientY + pts[1].clientY) / 2,
      };
      const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, st.startVp.zoom * (dist / st.startDist)));
      const anchorX = st.startMid.x - rect.left;
      const anchorY = st.startMid.y - rect.top;
      const worldX = (anchorX - st.startVp.x) / st.startVp.zoom;
      const worldY = (anchorY - st.startVp.y) / st.startVp.zoom;
      updateActiveBoard((b) => ({
        ...b,
        viewport: {
          zoom: nextZoom,
          x: mid.x - rect.left - worldX * nextZoom,
          y: mid.y - rect.top - worldY * nextZoom,
        },
      }));
      return;
    }

    if (st.kind === "pan") {
      const dx = e.clientX - st.startClientX;
      const dy = e.clientY - st.startClientY;
      updateActiveBoard((b) => ({
        ...b,
        viewport: {
          ...b.viewport,
          x: st.startVp.x + dx,
          y: st.startVp.y + dy,
        },
      }));
      return;
    }

    const world = screenToWorld(e.clientX, e.clientY, rect, board.viewport);

    if (st.kind === "erase") {
      const tol = (e.pointerType === "touch" ? 18 : 10) / board.viewport.zoom;
      const hit = [...board.elements].reverse().find((el) => hitTestElement(el, world, tol));
      if (hit && !st.erasedIds.has(hit.id)) {
        st.erasedIds.add(hit.id);
        updateActiveBoard((b) => ({
          ...b,
          elements: b.elements
            .filter((el) => el.id !== hit.id)
            .map((el) => ({
              ...el,
              startBinding: el.startBinding?.elementId === hit.id ? null : el.startBinding,
              endBinding: el.endBinding?.elementId === hit.id ? null : el.endBinding,
            })),
        }));
      }
      return;
    }

    if (st.kind === "projector") {
      const stroke = projectorStrokesRef.current.find((s) => s.id === st.strokeId);
      if (stroke) {
        const nativeEvt = e.nativeEvent;
        const samples =
          typeof nativeEvt.getCoalescedEvents === "function"
            ? nativeEvt.getCoalescedEvents()
            : [nativeEvt];
        const minStep = 1.6 / activeBoardRef.current.viewport.zoom;
        for (const s of samples.length > 0 ? samples : [nativeEvt]) {
          const sw = screenToWorld(s.clientX, s.clientY, rect, board.viewport);
          const last = stroke.points[stroke.points.length - 1];
          if (!last || Math.hypot(sw.x - last.x, sw.y - last.y) >= minStep) {
            stroke.points.push({ x: sw.x, y: sw.y });
          }
        }
      }
      projectorTipRef.current = { x: world.x, y: world.y };
      scheduleProjectorRender();
      return;
    }

    if (st.kind === "draw") {
      const nativeEvt = e.nativeEvent;
      const samples =
        typeof nativeEvt.getCoalescedEvents === "function"
          ? nativeEvt.getCoalescedEvents()
          : [nativeEvt];
      const sampleList = samples.length > 0 ? samples : [nativeEvt];
      const minStep = 1.6 / board.viewport.zoom;
      const isPen = e.pointerType === "pen";

      updateActiveBoard((b) => ({
        ...b,
        elements: b.elements.map((el) => {
          if (el.id !== st.elementId) return el;
          const nextPts = [...(el.points ?? [])];
          let changed = false;
          for (const s of sampleList) {
            const sw = screenToWorld(s.clientX, s.clientY, rect, board.viewport);
            const nx = sw.x - el.x;
            const ny = sw.y - el.y;
            const last = nextPts[nextPts.length - 1];
            if (last && Math.hypot(nx - last.x, ny - last.y) < minStep) continue;
            if (isPen) {
              const rawP = Math.max(0.05, Math.min(1, s.pressure > 0 ? s.pressure : 0.35));
              const prevP = last?.pressure ?? rawP;
              // Gentle EMA smoothing keeps low-end tablets buttery smooth.
              const smoothP = prevP * 0.35 + rawP * 0.65;
              nextPts.push({ x: nx, y: ny, pressure: smoothP });
            } else {
              nextPts.push({ x: nx, y: ny });
            }
            changed = true;
          }
          return changed ? { ...el, points: nextPts } : el;
        }),
      }));
      return;
    }

    if (st.kind === "create") {
      const dist = Math.hypot(world.x - st.startWorld.x, world.y - st.startWorld.y);
      if (dist > 3) st.moved = true;

      if (isLinearType(st.tool)) {
        const nearest = getNearestAnchor(world, st.snapshot, 32 / board.viewport.zoom);
        setSnapTarget(nearest);
        const endPt = nearest
          ? nearest.point
          : {
              x: snapValue(world.x, board.snapToGrid),
              y: snapValue(world.y, board.snapToGrid),
            };
        updateActiveBoard((b) => ({
          ...b,
          elements: b.elements.map((el) => {
            if (el.id !== st.elementId) return el;
            return {
              ...el,
              width: endPt.x - st.startWorld.x,
              height: endPt.y - st.startWorld.y,
              points: [
                { x: 0, y: 0 },
                { x: endPt.x - st.startWorld.x, y: endPt.y - st.startWorld.y },
              ],
              endBinding: nearest ? nearest.binding : null,
            };
          }),
        }));
        return;
      }

      const endX = snapValue(world.x, board.snapToGrid);
      const endY = snapValue(world.y, board.snapToGrid);
      updateActiveBoard((b) => ({
        ...b,
        elements: b.elements.map((el) => {
          if (el.id !== st.elementId) return el;
          return {
            ...el,
            x: Math.min(st.startWorld.x, endX),
            y: Math.min(st.startWorld.y, endY),
            width: Math.abs(endX - st.startWorld.x),
            height: Math.abs(endY - st.startWorld.y),
          };
        }),
      }));
      return;
    }

    if (st.kind === "marquee") {
      st.currentWorld = world;
      setMarquee({
        x: Math.min(st.startWorld.x, world.x),
        y: Math.min(st.startWorld.y, world.y),
        width: Math.abs(world.x - st.startWorld.x),
        height: Math.abs(world.y - st.startWorld.y),
      });
      return;
    }

    if (st.kind === "move") {
      const dx = world.x - st.startWorld.x;
      const dy = world.y - st.startWorld.y;
      if (Math.hypot(dx, dy) > 2) st.moved = true;
      const snappedDx = board.snapToGrid ? Math.round(dx / GRID_SIZE) * GRID_SIZE : dx;
      const snappedDy = board.snapToGrid ? Math.round(dy / GRID_SIZE) * GRID_SIZE : dy;
      const next = st.baseElements.map((el) => {
        if (!st.movingIds.has(el.id)) return el;
        // Don't double-move bound arrows whose connected shape is also moving
        if (
          isLinearType(el.type) &&
          ((el.startBinding && st.movingIds.has(el.startBinding.elementId)) ||
            (el.endBinding && st.movingIds.has(el.endBinding.elementId)))
        ) {
          return el;
        }
        return { ...el, x: el.x + snappedDx, y: el.y + snappedDy };
      });
      updateActiveBoard((b) => ({ ...b, elements: syncBindings(next) }));
      return;
    }

    if (st.kind === "resize") {
      st.moved = true;
      const init = st.initialEl;
      if (isLinearType(init.type)) {
        const { start, end } = getLinearEndpoints(init);
        const exclude = new Set([init.id]);
        const nearest = getNearestAnchor(world, board.elements, 32 / board.viewport.zoom, exclude);
        setSnapTarget(nearest);
        const pt = nearest
          ? nearest.point
          : { x: snapValue(world.x, board.snapToGrid), y: snapValue(world.y, board.snapToGrid) };
        const ns = st.handle === "start" ? pt : start;
        const ne = st.handle === "end" ? pt : end;
        updateActiveBoard((b) => ({
          ...b,
          elements: b.elements.map((el) =>
            el.id === init.id
              ? {
                  ...el,
                  x: ns.x,
                  y: ns.y,
                  width: ne.x - ns.x,
                  height: ne.y - ns.y,
                  points: [
                    { x: 0, y: 0 },
                    { x: ne.x - ns.x, y: ne.y - ns.y },
                  ],
                  startBinding:
                    st.handle === "start" ? (nearest ? nearest.binding : null) : el.startBinding,
                  endBinding:
                    st.handle === "end" ? (nearest ? nearest.binding : null) : el.endBinding,
                }
              : el,
          ),
        }));
        return;
      }

      const b = getElementBounds(init);
      let left = b.x;
      let right = b.x + b.width;
      let top = b.y;
      let bottom = b.y + b.height;
      const wx = snapValue(world.x, board.snapToGrid);
      const wy = snapValue(world.y, board.snapToGrid);
      if (st.handle === "nw" || st.handle === "sw") left = Math.min(wx, right - 28);
      if (st.handle === "ne" || st.handle === "se") right = Math.max(wx, left + 28);
      if (st.handle === "nw" || st.handle === "ne") top = Math.min(wy, bottom - 28);
      if (st.handle === "sw" || st.handle === "se") bottom = Math.max(wy, top + 28);

      updateActiveBoard((boardState) => ({
        ...boardState,
        elements: syncBindings(
          boardState.elements.map((el) =>
            el.id === init.id
              ? { ...el, x: left, y: top, width: right - left, height: bottom - top }
              : el,
          ),
        ),
      }));
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === "pen" && activePenIdRef.current === e.pointerId) {
      activePenIdRef.current = null;
      lastPenTimeRef.current = performance.now();
    }
    pointersRef.current.delete(e.pointerId);
    const st = interactionRef.current;
    if (st.kind === "pinch" && pointersRef.current.size < 2) {
      interactionRef.current = { kind: "idle" };
      return;
    }
    if (pointersRef.current.size > 0) return;

    interactionRef.current = { kind: "idle" };
    setSnapTarget(null);

    if (st.kind === "marquee") {
      const box: Bounds = {
        x: Math.min(st.startWorld.x, st.currentWorld.x),
        y: Math.min(st.startWorld.y, st.currentWorld.y),
        width: Math.abs(st.currentWorld.x - st.startWorld.x),
        height: Math.abs(st.currentWorld.y - st.startWorld.y),
      };
      setMarquee(null);
      if (box.width > 4 || box.height > 4) {
        const hitIds = activeBoardRef.current.elements
          .filter((el) => rectsIntersect(box, getElementBounds(el)))
          .map((el) => el.id);
        setSelectedIds((prev) => {
          const next = st.additive ? new Set(prev) : new Set<string>();
          for (const id of hitIds) next.add(id);
          return next;
        });
      }
      return;
    }

    if (st.kind === "erase") {
      if (st.erasedIds.size > 0) {
        pushHistory(st.snapshot);
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const id of st.erasedIds) next.delete(id);
          return next;
        });
      }
      return;
    }

    if (st.kind === "projector") {
      const stroke = projectorStrokesRef.current.find((s) => s.id === st.strokeId);
      if (stroke) stroke.endedAt = performance.now();
      projectorActiveIdRef.current = null;
      projectorTipRef.current = null;
      scheduleProjectorRender();
      return;
    }

    if (st.kind === "draw") {
      pushHistory(st.snapshot);
      return;
    }

    if (st.kind === "move" || st.kind === "resize") {
      if (st.moved) pushHistory(st.snapshot);
      return;
    }

    if (st.kind === "create") {
      if (!st.moved) {
        // Single click/tap spawns a nice default-sized shape/arrow for effortless mobile use
        if (isLinearType(st.tool)) {
          updateActiveBoard((b) => ({
            ...b,
            elements: b.elements.map((el) =>
              el.id === st.elementId
                ? {
                    ...el,
                    width: 168,
                    height: 0,
                    points: [{ x: 0, y: 0 }, { x: 168, y: 0 }],
                  }
                : el,
            ),
          }));
        } else {
          const dw = st.tool === "sticky" ? 216 : st.tool === "diamond" ? 172 : 196;
          const dh = st.tool === "sticky" ? 146 : st.tool === "diamond" ? 132 : 92;
          updateActiveBoard((b) => ({
            ...b,
            elements: b.elements.map((el) =>
              el.id === st.elementId
                ? {
                    ...el,
                    x: st.startWorld.x - dw / 2,
                    y: st.startWorld.y - dh / 2,
                    width: dw,
                    height: dh,
                  }
                : el,
            ),
          }));
        }
      }
      pushHistory(st.snapshot);
      // Automatically switch back to Select after placing a shape/arrow (like Excalidraw!)
      setTool("select");
    }
  };

  const handleStageDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    // Disable double-click-to-type while drawing/erasing/projecting/panning or when using a stylus
    // so rapid pen taps (e.g. dotting i's or short strokes) never open the inline text editor.
    if (
      tool === "draw" ||
      tool === "eraser" ||
      tool === "projector" ||
      tool === "hand" ||
      lastPointerTypeRef.current === "pen" ||
      activePenIdRef.current !== null ||
      (lastPenTimeRef.current > 0 && performance.now() - lastPenTimeRef.current < 1500)
    ) {
      return;
    }
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const board = activeBoardRef.current;
    const world = screenToWorld(e.clientX, e.clientY, rect, board.viewport);
    const hit = [...board.elements]
      .reverse()
      .find((el) => el.type !== "draw" && hitTestElement(el, world, 10 / board.viewport.zoom));
    if (hit) {
      setSelectedIds(new Set([hit.id]));
      setEditing({ elementId: hit.id, value: hit.text });
      return;
    }
    // Double-click empty space adds a quick text label right there
    const newEl: CanvasElement = {
      id: makeCanvasId("el"),
      type: "text",
      x: snapValue(world.x, board.snapToGrid),
      y: snapValue(world.y, board.snapToGrid),
      width: 160,
      height: 36,
      strokeColor: style.strokeColor,
      fillColor: "transparent",
      strokeWidth: style.strokeWidth,
      strokeStyle: "solid",
      opacity: style.opacity,
      roughness: 0,
      seed: makeSeed(),
      text: "",
      fontSize: style.fontSize,
      fontFamily: style.fontFamily,
      textAlign: "left",
    };
    setElementsWithBindings((els) => [...els, newEl], board.elements);
    setSelectedIds(new Set([newEl.id]));
    setEditing({ elementId: newEl.id, value: "" });
  };

  // Board management helpers
  const createBoard = (name: string, template: CanvasTemplateId = "blank") => {
    const newBoard = createDefaultBoard(name);
    newBoard.elements = createTemplateElements(template);
    if (newBoard.elements.length > 0) {
      const bounds = getSelectionBounds(newBoard.elements);
      if (bounds) {
        newBoard.viewport = fitBoundsToViewport(bounds, viewportSize.width, viewportSize.height, 64);
      }
    }
    setStore((prev) => ({
      ...prev,
      activeBoardId: newBoard.id,
      boards: [newBoard, ...prev.boards],
    }));
    if (remoteEnabledRef.current) {
      void saveCanvasBoard(newBoard)
        .then(() => { if (mountedRef.current) setSaveNote({ text: "Synced" }); })
        .catch(() => { if (mountedRef.current) setSaveNote({ text: "Saved locally" }); });
    }
    historyRef.current = { past: [], future: [] };
    syncHistoryMeta();
    setSelectedIds(new Set());
    setEditing(null);
    setBoardsOpen(false);
    showToast(`Created "${newBoard.name}"`);
  };

  const loadTemplateIntoActive = (template: CanvasTemplateId) => {
    const snap = activeBoardRef.current.elements;
    const els = createTemplateElements(template);
    pushHistory(snap);
    const bounds = getSelectionBounds(els);
    const vp = bounds
      ? fitBoundsToViewport(bounds, viewportSize.width, viewportSize.height, 64)
      : { x: 0, y: 0, zoom: 1 };
    updateActiveBoard((b) => ({ ...b, elements: els, viewport: vp }));
    setSelectedIds(new Set());
    showToast("Template loaded");
  };

  const deleteBoard = (id: string) => {
    const pendingTimer = remoteTimersRef.current.get(id);
    if (pendingTimer) {
      window.clearTimeout(pendingTimer);
      remoteTimersRef.current.delete(id);
    }
    if (remoteEnabledRef.current) {
      void deleteCanvasBoard(id).catch(() => null);
    }
    if (store.boards.length <= 1) {
      const fresh = createDefaultBoard("Feature Flow");
      setStore({ version: 1, activeBoardId: fresh.id, boards: [fresh] });
      historyRef.current = { past: [], future: [] };
      syncHistoryMeta();
      setSelectedIds(new Set());
      setBoardsOpen(false);
      return;
    }
    const remaining = store.boards.filter((b) => b.id !== id);
    const nextActive = store.activeBoardId === id ? remaining[0].id : store.activeBoardId;
    setStore({ version: 1, activeBoardId: nextActive, boards: remaining });
    if (store.activeBoardId === id) {
      historyRef.current = { past: [], future: [] };
      syncHistoryMeta();
      setSelectedIds(new Set());
    }
  };

  const switchBoard = (id: string) => {
    if (id === store.activeBoardId) {
      setBoardsOpen(false);
      return;
    }
    setStore((prev) => ({ ...prev, activeBoardId: id }));
    historyRef.current = { past: [], future: [] };
    syncHistoryMeta();
    setSelectedIds(new Set());
    setEditing(null);
    setBoardsOpen(false);
  };

  const handleExportSvg = () => {
    const svg = exportBoardToSvgString(activeBoard, isDark, assetUrls);
    const slug = activeBoard.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "canvas";
    triggerDownload(`${slug}.svg`, new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
    setMoreOpen(false);
    showToast("Exported SVG");
  };

  const handleExportPng = async () => {
    setMoreOpen(false);
    try {
      await exportBoardToPng(activeBoard, isDark, assetUrls);
      showToast("Exported PNG");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "PNG export failed");
    }
  };

  // Lazy-load custom Postgres sprite metadata only when Elements panel is opened
  useEffect(() => {
    if (!elementsOpen || assetsLoaded || assetsLoading) return;
    let active = true;
    setAssetsLoading(true);
    void fetchCanvasAssets()
      .then(({ assets }) => {
        if (!active) return;
        setCustomAssets(assets);
        setAssetsLoaded(true);
      })
      .catch(() => {
        if (!active) return;
        setAssetsLoaded(true);
      })
      .finally(() => {
        if (active) setAssetsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [elementsOpen, assetsLoaded, assetsLoading]);

  // Reset asset cache cleanly on user change
  useEffect(() => {
    setCustomAssets([]);
    setAssetsLoaded(false);
    setAssetUrls({});
    fetchingAssetIdsRef.current.clear();
  }, [userId]);

  // On-demand fetch & cache data URLs for any Postgres sprite currently visible
  useEffect(() => {
    const needed = new Set<string>();
    for (const el of activeBoard.elements) {
      if (el.type === "node" && el.assetId) needed.add(el.assetId);
    }
    if (elementsOpen && (elementCategory === "Custom" || elementCategory === "All")) {
      for (const a of customAssets) needed.add(a.id);
    }
    for (const id of needed) {
      if (assetUrls[id] || fetchingAssetIdsRef.current.has(id)) continue;
      fetchingAssetIdsRef.current.add(id);
      void fetchCanvasAssetDataUrl(id)
        .then((url) => {
          if (mountedRef.current) {
            setAssetUrls((prev) => (prev[id] ? prev : { ...prev, [id]: url }));
          }
        })
        .catch(() => {
          fetchingAssetIdsRef.current.delete(id);
        });
    }
  }, [activeBoard.elements, elementsOpen, elementCategory, customAssets, assetUrls]);

  const insertElementNode = (
    opts: {
      spriteKey?: string;
      assetId?: string;
      label: string;
      accent?: string;
      tint?: string;
    },
    worldPos?: Point,
  ) => {
    const vp = activeBoardRef.current.viewport;
    const w = 132;
    const h = 118;
    const jitter = worldPos
      ? 0
      : (activeBoardRef.current.elements.filter((e) => e.type === "node").length % 5) * 14 - 28;
    const cx = worldPos
      ? worldPos.x
      : (viewportSize.width / 2 - vp.x) / vp.zoom + jitter;
    const cy = worldPos
      ? worldPos.y
      : (viewportSize.height / 2 - vp.y) / vp.zoom + jitter;
    const node: CanvasElement = {
      id: makeCanvasId("el"),
      type: "node",
      x: snapValue(cx - w / 2, activeBoardRef.current.snapToGrid),
      y: snapValue(cy - h / 2, activeBoardRef.current.snapToGrid),
      width: w,
      height: h,
      strokeColor: opts.accent ?? "ink",
      fillColor: opts.tint ?? "surface",
      strokeWidth: 1.8,
      strokeStyle: "solid",
      opacity: 1,
      roughness: 0,
      seed: makeSeed(),
      text: opts.label,
      fontSize: 15,
      fontFamily: "sans",
      textAlign: "center",
      spriteKey: opts.spriteKey,
      assetId: opts.assetId,
    };
    setElementsWithBindings((els) => [...els, node], activeBoardRef.current.elements);
    setSelectedIds(new Set([node.id]));
    setTool("select");
    if (!worldPos && window.matchMedia("(max-width: 700px)").matches) {
      setElementsOpen(false);
    }
  };

  const handleHorizontalWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    if (el.scrollWidth <= el.clientWidth) return;
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      el.scrollLeft += e.deltaY;
      e.stopPropagation();
    }
  };

  const handleStageDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (
      draggingNodeRef.current ||
      e.dataTransfer.types.includes("application/x-justnotes-node")
    ) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      if (!nodeDragOver) setNodeDragOver(true);
    }
  };

  const handleStageDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setNodeDragOver(false);
    }
  };

  const handleStageDrop = (e: React.DragEvent<HTMLDivElement>) => {
    setNodeDragOver(false);
    let payload = draggingNodeRef.current;
    draggingNodeRef.current = null;
    if (!payload) {
      const raw = e.dataTransfer.getData("application/x-justnotes-node");
      if (!raw) return;
      try {
        payload = JSON.parse(raw) as typeof payload;
      } catch {
        return;
      }
    }
    if (!payload) return;
    e.preventDefault();
    const stage = stageRef.current;
    if (!stage) {
      insertElementNode(payload);
      return;
    }
    const rect = stage.getBoundingClientRect();
    const world = screenToWorld(e.clientX, e.clientY, rect, activeBoardRef.current.viewport);
    insertElementNode(payload, world);
  };

  const handleUploadSpriteFile = async (file: File) => {
    const allowed = ["image/png", "image/jpeg", "image/webp", "image/svg+xml", "image/gif"];
    if (!allowed.includes(file.type)) {
      showToast("Use PNG, SVG, WebP, JPEG, or GIF");
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      showToast("Sprite must be 2 MB or smaller");
      return;
    }
    setAssetsUploading(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Could not read image"));
        reader.readAsDataURL(file);
      });
      const label = file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim().slice(0, 40) || "Sprite";
      const created = await uploadCanvasAsset({
        name: label,
        contentType: file.type,
        dataBase64: dataUrl,
      });
      setCustomAssets((prev) => [created, ...prev]);
      setAssetUrls((prev) => ({ ...prev, [created.id]: dataUrl }));
      setElementCategory("Custom");
      showToast(`Uploaded "${created.name}"`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setAssetsUploading(false);
    }
  };

  const handleDeleteCustomAsset = async (assetId: string) => {
    try {
      await deleteCanvasAsset(assetId);
      setCustomAssets((prev) => prev.filter((a) => a.id !== assetId));
      setAssetUrls((prev) => {
        const next = { ...prev };
        delete next[assetId];
        return next;
      });
      showToast("Sprite deleted");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Delete failed");
    }
  };

  const filteredSprites = useMemo(() => {
    const q = elementSearch.trim().toLowerCase();
    return CANVAS_SPRITES.filter((s) => {
      if (elementCategory !== "All" && elementCategory !== "Custom" && s.category !== elementCategory) {
        return false;
      }
      if (elementCategory === "Custom") return false;
      if (!q) return true;
      return (
        s.label.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q) ||
        s.keywords.toLowerCase().includes(q)
      );
    });
  }, [elementCategory, elementSearch]);

  const filteredCustomAssets = useMemo(() => {
    if (elementCategory !== "All" && elementCategory !== "Custom") return [];
    const q = elementSearch.trim().toLowerCase();
    if (!q) return customAssets;
    return customAssets.filter((a) => a.name.toLowerCase().includes(q));
  }, [customAssets, elementCategory, elementSearch]);

  const handleExportJson = () => {
    const slug = activeBoard.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "canvas";
    triggerDownload(
      `${slug}.justnotes-canvas.json`,
      new Blob([JSON.stringify(activeBoard, null, 2)], { type: "application/json" }),
    );
    setMoreOpen(false);
    showToast("Exported JSON");
  };

  const handleImportJsonFile = async (file: File) => {
    try {
      const imported = parseImportedBoardJson(await file.text());
      const bounds = getSelectionBounds(imported.elements);
      if (bounds) {
        imported.viewport = fitBoundsToViewport(bounds, viewportSize.width, viewportSize.height, 64);
      }
      setStore((prev) => ({
        ...prev,
        activeBoardId: imported.id,
        boards: [imported, ...prev.boards],
      }));
      if (remoteEnabledRef.current) {
        void saveCanvasBoard(imported)
          .then(() => { if (mountedRef.current) setSaveNote({ text: "Synced" }); })
          .catch(() => { if (mountedRef.current) setSaveNote({ text: "Saved locally" }); });
      }
      historyRef.current = { past: [], future: [] };
      syncHistoryMeta();
      setSelectedIds(new Set());
      showToast(`Imported "${imported.name}"`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Invalid canvas JSON");
    }
  };

  const cycleGridMode = () => {
    const order: GridMode[] = ["dots", "grid", "none"];
    const next = order[(order.indexOf(activeBoard.gridMode) + 1) % order.length];
    updateActiveBoard((b) => ({ ...b, gridMode: next }));
    showToast(`Grid: ${next}`);
  };

  // Compute editing textarea overlay screen coordinates
  const editingElement = editing
    ? activeBoard.elements.find((e) => e.id === editing.elementId) ?? null
    : null;

  const editorStyle = useMemo<React.CSSProperties | null>(() => {
    if (!editingElement) return null;
    const vp = activeBoard.viewport;
    const stroke = resolveColor(editingElement.strokeColor, isDark);
    const font = fontCssForFamily(editingElement.fontFamily);

    if (isLinearType(editingElement.type)) {
      const g = getLinearGeometry(editingElement, activeBoard.sketchMode);
      const sx = g.mid.x * vp.zoom + vp.x;
      const sy = g.mid.y * vp.zoom + vp.y;
      return {
        left: sx - 88,
        top: sy - 22,
        width: 176,
        minHeight: 42,
        fontSize: Math.max(12, editingElement.fontSize * vp.zoom),
        fontFamily: font,
        color: stroke,
        textAlign: "center",
        background: isDark ? "#151e23" : "#fcfaf6",
        border: "1.5px solid var(--vn-teal)",
        borderRadius: 8,
        padding: "6px 8px",
      };
    }

    const b = getElementBounds(editingElement);
    const isText = editingElement.type === "text";
    return {
      left: b.x * vp.zoom + vp.x + (isText ? -4 : 8 * vp.zoom),
      top: b.y * vp.zoom + vp.y + (isText ? -4 : 8 * vp.zoom),
      width: Math.max(isText ? 180 : 60, b.width * vp.zoom - (isText ? -8 : 16 * vp.zoom)),
      minHeight: Math.max(36, b.height * vp.zoom - (isText ? -8 : 16 * vp.zoom)),
      fontSize: Math.max(12, editingElement.fontSize * vp.zoom),
      fontFamily: font,
      color: stroke,
      textAlign: editingElement.textAlign,
      background: isText ? "color-mix(in srgb, var(--bg-elevated) 88%, transparent)" : "transparent",
      border: isText ? "1.5px dashed var(--vn-teal)" : "none",
      borderRadius: 6,
      padding: isText ? "4px 6px" : "2px",
    };
  }, [activeBoard.viewport, editingElement, isDark]);

  // Background infinite dot / grid pattern synced to viewport
  const gridPatternStyle = useMemo<React.CSSProperties>(() => {
    const vp = activeBoard.viewport;
    if (activeBoard.gridMode === "none") return {};
    const step = GRID_SIZE * vp.zoom;
    const pos = `${vp.x}px ${vp.y}px`;
    if (activeBoard.gridMode === "dots") {
      const dotSize = Math.max(1, Math.min(2, vp.zoom * 1.3));
      const color = isDark ? "rgba(232,226,216,0.16)" : "rgba(14,36,48,0.14)";
      return {
        backgroundImage: `radial-gradient(${color} ${dotSize}px, transparent ${dotSize}px)`,
        backgroundSize: `${step}px ${step}px`,
        backgroundPosition: pos,
      };
    }
    const lineColor = isDark ? "rgba(232,226,216,0.08)" : "rgba(14,36,48,0.075)";
    return {
      backgroundImage: `linear-gradient(to right, ${lineColor} 1px, transparent 1px), linear-gradient(to bottom, ${lineColor} 1px, transparent 1px)`,
      backgroundSize: `${step}px ${step}px`,
      backgroundPosition: pos,
    };
  }, [activeBoard.gridMode, activeBoard.viewport, isDark]);

  const cursorClass = spacePressed || tool === "hand"
    ? "cursor-hand"
    : tool === "select"
    ? "cursor-select"
    : tool === "text"
    ? "cursor-text"
    : tool === "eraser"
    ? "cursor-eraser"
    : "cursor-crosshair";

  const showStyleInspector =
    inspectorOpen &&
    (selectedElements.length > 0 ||
      (tool !== "select" && tool !== "hand" && tool !== "eraser" && tool !== "projector"));

  return (
    <main className="workspace-main ic-workspace" onClick={() => { boardsOpen && setBoardsOpen(false); moreOpen && setMoreOpen(false); }}>
      <input
        ref={importInputRef}
        type="file"
        accept="application/json,.json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleImportJsonFile(f);
          e.target.value = "";
        }}
      />

      {/* Topbar matching JustNotes doc-topbar */}
      <header className="doc-topbar ic-topbar">
        <div className="topbar-left ic-topbar-left">
          {!sidebarOpen && (
            <button
              type="button"
              className="icon-btn"
              onClick={onOpenSidebar}
              title="Open sidebar"
              aria-label="Open sidebar"
            >
              <PanelLeftOpen size={17} />
            </button>
          )}
          <span className="ic-breadcrumb-label">Feature Builder</span>
          <span className="breadcrumb-sep ic-hide-mobile">/</span>
          {editingBoardName ? (
            <input
              className="ic-board-name-input"
              value={boardNameDraft}
              autoFocus
              onChange={(e) => setBoardNameDraft(e.target.value)}
              onBlur={() => {
                const next = boardNameDraft.trim();
                if (next) updateActiveBoard((b) => ({ ...b, name: next }));
                setEditingBoardName(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") setEditingBoardName(false);
              }}
            />
          ) : (
            <button
              type="button"
              className="ic-board-title-btn"
              onClick={() => {
                setBoardNameDraft(activeBoard.name);
                setEditingBoardName(true);
              }}
              title="Click to rename board"
            >
              <span>{activeBoard.name}</span>
            </button>
          )}
        </div>

        <div className="ic-topbar-actions" onClick={(e) => e.stopPropagation()}>
          <span className={`ic-save-pill ${saveNote.error ? "error" : ""}`} aria-live="polite">
            <span className="ic-save-dot" />
            <span className="ic-hide-tablet">{saveNote.text}</span>
          </span>

          <div className="ic-menu-wrap">
            <button
              type="button"
              className={`ic-top-btn ${boardsOpen ? "active" : ""}`}
              onClick={() => { setBoardsOpen((v) => !v); setMoreOpen(false); }}
              title="Manage boards"
            >
              <FolderOpen size={15} />
              <span className="ic-hide-mobile">Boards</span>
              <ChevronDown size={13} className="ic-hide-mobile" />
            </button>
            {boardsOpen && (
              <div className="ic-popover ic-boards-popover" role="dialog" aria-label="Canvas boards">
                <div className="ic-popover-head">
                  <strong>Your Boards</strong>
                  <button
                    type="button"
                    className="ic-mini-primary"
                    onClick={() => createBoard(`Flow ${store.boards.length + 1}`, "blank")}
                  >
                    <Plus size={13} /> New
                  </button>
                </div>
                <div className="ic-board-list">
                  {store.boards.map((b) => (
                    <div key={b.id} className={`ic-board-row ${b.id === activeBoard.id ? "active" : ""}`}>
                      <button type="button" className="ic-board-row-main" onClick={() => switchBoard(b.id)}>
                        <span className="ic-board-row-name">{b.name}</span>
                        <span className="ic-board-row-meta">{b.elements.length} items</span>
                      </button>
                      <button
                        type="button"
                        className="icon-btn danger"
                        title="Delete board"
                        onClick={() => deleteBoard(b.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="ic-popover-divider" />
                <div className="ic-popover-section-label">Start from template</div>
                <div className="ic-template-grid">
                  {TEMPLATES.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      className="ic-template-btn"
                      onClick={() => createBoard(tpl.label, tpl.id)}
                    >
                      <strong>{tpl.label}</strong>
                      <span>{tpl.desc}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="ic-history-group">
            <button
              type="button"
              className="icon-btn"
              onClick={handleUndo}
              disabled={!historyMeta.canUndo}
              title="Undo (Ctrl+Z)"
              aria-label="Undo"
            >
              <Undo2 size={16} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={handleRedo}
              disabled={!historyMeta.canRedo}
              title="Redo (Ctrl+Y)"
              aria-label="Redo"
            >
              <Redo2 size={16} />
            </button>
          </div>

          <button
            type="button"
            className={`icon-btn ${inspectorOpen ? "ic-btn-active" : ""}`}
            onClick={() => {
              setInspectorOpen((v) => !v);
              setElementsOpen(false);
            }}
            title="Toggle style inspector"
            aria-label="Toggle style inspector"
          >
            <SlidersHorizontal size={16} />
          </button>

          <div className="ic-menu-wrap">
            <button
              type="button"
              className={`icon-btn ${moreOpen ? "ic-btn-active" : ""}`}
              onClick={() => { setMoreOpen((v) => !v); setBoardsOpen(false); }}
              title="Canvas options & export"
              aria-label="Canvas options and export"
            >
              <MoreHorizontal size={17} />
            </button>
            {moreOpen && (
              <div className="ic-popover ic-more-popover" role="menu">
                <button type="button" className="ic-menu-item" onClick={() => void handleExportPng()}>
                  <ImageIcon size={14} /> Export PNG
                </button>
                <button type="button" className="ic-menu-item" onClick={handleExportSvg}>
                  <Download size={14} /> Export SVG
                </button>
                <button type="button" className="ic-menu-item" onClick={handleExportJson}>
                  <FileJson size={14} /> Export JSON backup
                </button>
                <button
                  type="button"
                  className="ic-menu-item"
                  onClick={() => {
                    setMoreOpen(false);
                    importInputRef.current?.click();
                  }}
                >
                  <Upload size={14} /> Import JSON board
                </button>
                <div className="ic-popover-divider" />
                <button type="button" className="ic-menu-item" onClick={cycleGridMode}>
                  <Grid3X3 size={14} />
                  <span>Grid: {activeBoard.gridMode}</span>
                </button>
                <button
                  type="button"
                  className="ic-menu-item"
                  onClick={() => updateActiveBoard((b) => ({ ...b, sketchMode: !b.sketchMode }))}
                >
                  <PenTool size={14} />
                  <span>Sketchy style</span>
                  {activeBoard.sketchMode && <Check size={14} className="ic-menu-check" />}
                </button>
                <button
                  type="button"
                  className="ic-menu-item"
                  onClick={() => updateActiveBoard((b) => ({ ...b, snapToGrid: !b.snapToGrid }))}
                >
                  <Sparkles size={14} />
                  <span>Snap to grid</span>
                  {activeBoard.snapToGrid && <Check size={14} className="ic-menu-check" />}
                </button>
                <div className="ic-popover-divider" />
                <button
                  type="button"
                  className="ic-menu-item danger"
                  onClick={() => {
                    setMoreOpen(false);
                    if (activeBoard.elements.length === 0) return;
                    pushHistory(activeBoard.elements);
                    updateActiveBoard((b) => ({ ...b, elements: [] }));
                    setSelectedIds(new Set());
                    showToast("Board cleared (Undo available)");
                  }}
                >
                  <Trash2 size={14} /> Clear canvas
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Infinite Canvas Stage */}
      <div className={`ic-stage-shell ${showStyleInspector || elementsOpen ? "has-inspector" : ""}`}>
        <div
          ref={stageRef}
          className={`ic-stage ${cursorClass} ${nodeDragOver ? "is-node-drag-over" : ""}`}
          style={gridPatternStyle}
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerUp}
          onPointerCancel={handleStagePointerUp}
          onDoubleClick={handleStageDoubleClick}
          onDragOver={handleStageDragOver}
          onDragLeave={handleStageDragLeave}
          onDrop={handleStageDrop}
        >
          <svg className="ic-svg" width="100%" height="100%">
            <g transform={`translate(${activeBoard.viewport.x}, ${activeBoard.viewport.y}) scale(${activeBoard.viewport.zoom})`}>
              {activeBoard.elements.map((el) => {
                const isSelected = selectedIds.has(el.id);
                const stroke = resolveColor(el.strokeColor, isDark);
                const fill = resolveColor(el.fillColor, isDark);
                const dash = strokeDashArray(el.strokeStyle, el.strokeWidth);
                const font = fontCssForFamily(el.fontFamily);
                const isEditingThis = editing?.elementId === el.id;

                if (el.type === "node") {
                  const b = getElementBounds(el);
                  const sprite = getSpriteByKey(el.spriteKey);
                  const accent = el.strokeColor === "ink" && sprite ? sprite.accent : stroke;
                  const cardFill = el.fillColor === "transparent"
                    ? (isDark ? "#1c2830" : "#fcfaf6")
                    : isDark && sprite && el.fillColor === sprite.tint
                    ? "rgba(255,255,255,0.06)"
                    : fill;
                  const cx = b.x + b.width / 2;
                  const iconSize = Math.min(50, Math.max(24, Math.min(b.width * 0.44, b.height * 0.48)));
                  const iconX = cx - iconSize / 2;
                  const iconY = b.y + Math.max(10, (b.height - iconSize - (el.text ? el.fontSize * 1.55 : 0)) / 2);
                  const customUrl = el.assetId ? assetUrls[el.assetId] : undefined;
                  return (
                    <g
                      key={el.id}
                      opacity={el.opacity}
                      style={{ filter: "drop-shadow(0 4px 12px rgba(14,36,48,0.08))" }}
                    >
                      <rect
                        x={b.x}
                        y={b.y}
                        width={b.width}
                        height={b.height}
                        rx={14}
                        fill={cardFill}
                        stroke={accent}
                        strokeWidth={el.strokeWidth}
                        strokeDasharray={dash}
                      />
                      {customUrl ? (
                        <image
                          href={customUrl}
                          x={iconX}
                          y={iconY}
                          width={iconSize}
                          height={iconSize}
                          preserveAspectRatio="xMidYMid meet"
                          style={{ pointerEvents: "none" }}
                        />
                      ) : sprite ? (
                        <g
                          transform={`translate(${iconX}, ${iconY}) scale(${iconSize / 24})`}
                          style={{ color: accent, pointerEvents: "none" }}
                          dangerouslySetInnerHTML={{ __html: sprite.svgBody }}
                        />
                      ) : el.assetId ? (
                        <rect
                          x={iconX + 4}
                          y={iconY + 4}
                          width={iconSize - 8}
                          height={iconSize - 8}
                          rx={8}
                          fill="rgba(14,36,48,0.08)"
                        />
                      ) : null}
                      {!isEditingThis && el.text && (
                        <foreignObject
                          x={b.x + 6}
                          y={b.y + b.height - Math.max(28, el.fontSize * 1.9)}
                          width={Math.max(16, b.width - 12)}
                          height={Math.max(24, el.fontSize * 1.7)}
                          style={{ pointerEvents: "none" }}
                        >
                          <div
                            className="ic-node-label"
                            style={{
                              color: resolveColor("ink", isDark),
                              fontFamily: font,
                              fontSize: el.fontSize,
                            }}
                          >
                            {el.text}
                          </div>
                        </foreignObject>
                      )}
                      {isSelected && (
                        <rect
                          x={b.x - 5}
                          y={b.y - 5}
                          width={b.width + 10}
                          height={b.height + 10}
                          rx={17}
                          fill="none"
                          stroke="var(--vn-teal)"
                          strokeWidth={1.4 / activeBoard.viewport.zoom}
                        />
                      )}
                    </g>
                  );
                }

                if (isShapeType(el.type)) {
                  const paths = getShapeSketchPaths(el, activeBoard.sketchMode);
                  const b = getElementBounds(el);
                  const stickyShadow =
                    el.type === "sticky"
                      ? { filter: "drop-shadow(0 6px 14px rgba(14,36,48,0.12))" }
                      : undefined;
                  return (
                    <g key={el.id} opacity={el.opacity} style={stickyShadow}>
                      <path d={paths.fillPath} fill={fill} stroke="none" />
                      <path
                        d={paths.primaryStroke}
                        fill="none"
                        stroke={stroke}
                        strokeWidth={el.strokeWidth}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeDasharray={dash}
                      />
                      {paths.secondaryStroke && (
                        <path
                          d={paths.secondaryStroke}
                          fill="none"
                          stroke={stroke}
                          strokeWidth={Math.max(1, el.strokeWidth * 0.72)}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeDasharray={dash}
                          opacity={0.6}
                        />
                      )}
                      {!isEditingThis && el.text && (
                        <foreignObject
                          x={b.x + 8}
                          y={b.y + 8}
                          width={Math.max(12, b.width - 16)}
                          height={Math.max(12, b.height - 16)}
                          style={{ pointerEvents: "none" }}
                        >
                          <div
                            className="ic-shape-text"
                            style={{
                              color: stroke,
                              fontFamily: font,
                              fontSize: el.fontSize,
                              textAlign: el.textAlign,
                              justifyContent:
                                el.textAlign === "left"
                                  ? "flex-start"
                                  : el.textAlign === "right"
                                  ? "flex-end"
                                  : "center",
                            }}
                          >
                            {el.text}
                          </div>
                        </foreignObject>
                      )}
                      {isSelected && (
                        <rect
                          x={b.x - 5}
                          y={b.y - 5}
                          width={b.width + 10}
                          height={b.height + 10}
                          rx={5}
                          fill="none"
                          stroke="var(--vn-teal)"
                          strokeWidth={1.3 / activeBoard.viewport.zoom}
                        />
                      )}
                    </g>
                  );
                }

                if (isLinearType(el.type)) {
                  const g = getLinearGeometry(el, activeBoard.sketchMode);
                  const lineStroke = isSelected ? "var(--vn-teal)" : stroke;
                  const lineW = isSelected ? el.strokeWidth + 0.6 : el.strokeWidth;
                  const endGeo = getArrowheadGeometry(
                    g.endTangentFrom,
                    g.end,
                    el.arrowHeadEnd ?? "none",
                    el.strokeWidth,
                    el.seed,
                    activeBoard.sketchMode && (el.roughness ?? 1) > 0,
                  );
                  const startGeo = getArrowheadGeometry(
                    g.startTangentFrom,
                    g.start,
                    el.arrowHeadStart ?? "none",
                    el.strokeWidth,
                    el.seed + 37,
                    activeBoard.sketchMode && (el.roughness ?? 1) > 0,
                  );
                  return (
                    <g key={el.id} opacity={el.opacity}>
                      <path
                        d={g.primaryPath}
                        fill="none"
                        stroke={lineStroke}
                        strokeWidth={lineW}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeDasharray={dash}
                      />
                      {g.secondaryPath && (
                        <path
                          d={g.secondaryPath}
                          fill="none"
                          stroke={lineStroke}
                          strokeWidth={Math.max(1, el.strokeWidth * 0.7)}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeDasharray={dash}
                          opacity={0.58}
                        />
                      )}
                      {endGeo.circle && (
                        <circle
                          cx={endGeo.circle.cx}
                          cy={endGeo.circle.cy}
                          r={endGeo.circle.r}
                          fill={lineStroke}
                        />
                      )}
                      {endGeo.strokePath && (
                        <path
                          d={endGeo.strokePath}
                          fill={endGeo.fillPath ? lineStroke : "none"}
                          stroke={lineStroke}
                          strokeWidth={lineW}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      )}
                      {startGeo.circle && (
                        <circle
                          cx={startGeo.circle.cx}
                          cy={startGeo.circle.cy}
                          r={startGeo.circle.r}
                          fill={lineStroke}
                        />
                      )}
                      {startGeo.strokePath && (
                        <path
                          d={startGeo.strokePath}
                          fill={startGeo.fillPath ? lineStroke : "none"}
                          stroke={lineStroke}
                          strokeWidth={lineW}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      )}
                      {!isEditingThis && el.text.trim() && (
                        <g transform={`translate(${g.mid.x}, ${g.mid.y})`}>
                          <rect
                            x={-(el.text.length * el.fontSize * 0.34 + 10)}
                            y={-(el.fontSize * 0.8 + 5)}
                            width={el.text.length * el.fontSize * 0.68 + 20}
                            height={el.fontSize * 1.6 + 10}
                            rx={6}
                            fill={isDark ? "#151e23" : "#fcfaf6"}
                            stroke={isSelected ? "var(--vn-teal)" : "none"}
                            strokeWidth={1 / activeBoard.viewport.zoom}
                          />
                          <text
                            fill={stroke}
                            fontFamily={font}
                            fontSize={el.fontSize}
                            textAnchor="middle"
                            dominantBaseline="middle"
                          >
                            {el.text}
                          </text>
                        </g>
                      )}
                    </g>
                  );
                }

                if (el.type === "draw") {
                  if (hasPressureData(el) && el.strokeStyle === "solid") {
                    return (
                      <path
                        key={el.id}
                        d={buildPressureFreehandPath(el)}
                        fill={isSelected ? "var(--vn-teal)" : stroke}
                        stroke={isSelected ? "var(--vn-teal)" : "none"}
                        strokeWidth={isSelected ? 1.5 : 0}
                        opacity={el.opacity}
                      />
                    );
                  }
                  return (
                    <path
                      key={el.id}
                      d={buildFreehandPath(el)}
                      fill="none"
                      stroke={isSelected ? "var(--vn-teal)" : stroke}
                      strokeWidth={isSelected ? el.strokeWidth + 1.5 : el.strokeWidth}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={dash}
                      opacity={el.opacity}
                    />
                  );
                }

                // Text element
                const b = getElementBounds(el);
                return (
                  <g key={el.id} opacity={el.opacity}>
                    {!isEditingThis && (
                      <foreignObject
                        x={b.x}
                        y={b.y}
                        width={Math.max(40, b.width + 24)}
                        height={Math.max(28, b.height + 16)}
                        style={{ pointerEvents: "none" }}
                      >
                        <div
                          className="ic-free-text"
                          style={{
                            color: stroke,
                            fontFamily: font,
                            fontSize: el.fontSize,
                            textAlign: el.textAlign,
                          }}
                        >
                          {el.text || "Text"}
                        </div>
                      </foreignObject>
                    )}
                    {isSelected && (
                      <rect
                        x={b.x - 4}
                        y={b.y - 4}
                        width={Math.max(24, b.width + 8)}
                        height={Math.max(24, b.height + 8)}
                        rx={4}
                        fill="none"
                        stroke="var(--vn-teal)"
                        strokeWidth={1.5 / activeBoard.viewport.zoom}
                        strokeDasharray={`${5 / activeBoard.viewport.zoom} ${3 / activeBoard.viewport.zoom}`}
                      />
                    )}
                  </g>
                );
              })}

              {/* Multi-selection bounding box */}
              {selectedElements.length > 1 && selectionBounds && (
                <rect
                  x={selectionBounds.x - 8}
                  y={selectionBounds.y - 8}
                  width={selectionBounds.width + 16}
                  height={selectionBounds.height + 16}
                  rx={8}
                  fill="rgba(45, 122, 114, 0.05)"
                  stroke="var(--vn-teal)"
                  strokeWidth={1.5 / activeBoard.viewport.zoom}
                  strokeDasharray={`${6 / activeBoard.viewport.zoom} ${4 / activeBoard.viewport.zoom}`}
                />
              )}

              {/* Resize / Endpoint handles for single selected element (Excalidraw rounded squares) */}
              {selectedElements.length === 1 && !editing &&
                selectedElements[0].type !== "draw" &&
                getResizeHandles(selectedElements[0]).map((h) => {
                  const s = 9 / activeBoard.viewport.zoom;
                  const isEndpoint = h.handle === "start" || h.handle === "end";
                  return isEndpoint ? (
                    <circle
                      key={h.handle}
                      cx={h.x}
                      cy={h.y}
                      r={s * 0.6}
                      fill={isDark ? "#151e23" : "#fcfaf6"}
                      stroke="var(--vn-teal)"
                      strokeWidth={1.8 / activeBoard.viewport.zoom}
                      className="ic-handle"
                    />
                  ) : (
                    <rect
                      key={h.handle}
                      x={h.x - s / 2}
                      y={h.y - s / 2}
                      width={s}
                      height={s}
                      rx={2 / activeBoard.viewport.zoom}
                      fill={isDark ? "#151e23" : "#fcfaf6"}
                      stroke="var(--vn-teal)"
                      strokeWidth={1.6 / activeBoard.viewport.zoom}
                      className="ic-handle"
                    />
                  );
                })}

              {/* Snap-to-anchor port highlight while drawing or re-attaching arrows */}
              {snapTarget && (
                <circle
                  cx={snapTarget.point.x}
                  cy={snapTarget.point.y}
                  r={8 / activeBoard.viewport.zoom}
                  fill="rgba(45, 122, 114, 0.25)"
                  stroke="var(--vn-teal)"
                  strokeWidth={2 / activeBoard.viewport.zoom}
                />
              )}

              {/* Marquee drag-selection rectangle */}
              {marquee && (marquee.width > 1 || marquee.height > 1) && (
                <rect
                  x={marquee.x}
                  y={marquee.y}
                  width={marquee.width}
                  height={marquee.height}
                  fill="rgba(45, 122, 114, 0.09)"
                  stroke="var(--vn-teal)"
                  strokeWidth={1.25 / activeBoard.viewport.zoom}
                />
              )}
            </g>
          </svg>

          {/* Ephemeral 120Hz fading highlighter / laser canvas (world-anchored) */}
          <canvas
            ref={projectorCanvasRef}
            className="ic-projector-canvas"
            aria-hidden="true"
          />

          {/* Quick-add flowchart + port buttons around a single selected shape */}
          {singleSelectedShape && !editing && tool === "select" && (
            <>
              {ANCHOR_SIDES.map((side) => {
                const pt = getAnchorPoint(singleSelectedShape, side);
                const offset = 24;
                const sx =
                  pt.x * activeBoard.viewport.zoom +
                  activeBoard.viewport.x +
                  (side === "right" ? offset : side === "left" ? -offset : 0);
                const sy =
                  pt.y * activeBoard.viewport.zoom +
                  activeBoard.viewport.y +
                  (side === "bottom" ? offset : side === "top" ? -offset : 0);
                return (
                  <button
                    key={side}
                    type="button"
                    className="ic-port-add-btn"
                    style={{ left: sx, top: sy }}
                    title={`Add connected node (${side})`}
                    aria-label={`Add connected node to the ${side}`}
                    onPointerDown={(ev) => ev.stopPropagation()}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      handleQuickAddConnected(singleSelectedShape, side);
                    }}
                  >
                    <Plus size={12} />
                  </button>
                );
              })}
            </>
          )}

          {/* Inline Text Editor overlay */}
          {editing && editingElement && editorStyle && (
            <textarea
              ref={textEditorRef}
              className="ic-inline-editor"
              style={editorStyle}
              value={editing.value}
              placeholder={isLinearType(editingElement.type) ? "Label..." : "Type here..."}
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onChange={(e) => setEditing({ ...editing, value: e.target.value })}
              onBlur={commitEditing}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  commitEditing();
                } else if (
                  e.key === "Enter" &&
                  (isLinearType(editingElement.type) || e.ctrlKey || e.metaKey)
                ) {
                  e.preventDefault();
                  commitEditing();
                }
              }}
            />
          )}

          {/* Empty state starter card */}
          {activeBoard.elements.length === 0 && !editing && (
            <div className="ic-empty-hint" onPointerDown={(e) => e.stopPropagation()}>
              <div className="ic-empty-badge">
                <Sparkles size={14} /> Infinite Canvas
              </div>
              <h2>Sketch your next feature flow.</h2>
              <p>
                Pick a shape below, drag anywhere to draw, or start with a ready-made flowchart.
              </p>
              <div className="ic-empty-actions">
                <button
                  type="button"
                  className="ic-empty-btn primary"
                  onClick={() => loadTemplateIntoActive("user-flow")}
                >
                  User Flow template
                </button>
                <button
                  type="button"
                  className="ic-empty-btn"
                  onClick={() => loadTemplateIntoActive("architecture")}
                >
                  System Map
                </button>
                <button
                  type="button"
                  className="ic-empty-btn"
                  onClick={() => {
                    const box: CanvasElement = {
                      id: makeCanvasId("el"),
                      type: "rectangle",
                      x: (viewportSize.width / 2 - activeBoard.viewport.x) / activeBoard.viewport.zoom - 102,
                      y: (viewportSize.height / 2 - activeBoard.viewport.y) / activeBoard.viewport.zoom - 47,
                      width: 204,
                      height: 94,
                      strokeColor: "ink",
                      fillColor: "#d7eae6",
                      strokeWidth: 2,
                      strokeStyle: "solid",
                      opacity: 1,
                      roughness: 1,
                      seed: makeSeed(),
                      text: "Start here",
                      fontSize: 18.5,
                      fontFamily: "hand",
                      textAlign: "center",
                    };
                    setElementsWithBindings((els) => [...els, box], activeBoard.elements);
                    setSelectedIds(new Set([box.id]));
                    setTool("select");
                  }}
                >
                  <Plus size={14} /> Add first node
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Floating Tool Dock — centered top on desktop, bottom rail on mobile */}
        <div className="ic-tool-dock" role="toolbar" aria-label="Canvas drawing tools">
          {TOOLS.map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                className={`ic-tool-btn ${tool === t.id ? "active" : ""}`}
                onClick={() => setTool(t.id)}
                title={`${t.label} (${t.shortcut})`}
                aria-label={t.label}
                aria-pressed={tool === t.id}
              >
                <Icon size={17} />
                <span className="ic-tool-label">{t.label}</span>
              </button>
            );
          })}
          <span className="ic-dock-sep" aria-hidden="true" />
          <button
            type="button"
            className={`ic-tool-btn ${elementsOpen ? "active" : ""}`}
            onClick={() => {
              setElementsOpen((v) => !v);
              setInspectorOpen(false);
            }}
            title="Architecture elements & sprites (Database, Pod, Cloud, Upload)"
            aria-label="Elements library"
            aria-pressed={elementsOpen}
          >
            <Blocks size={17} />
            <span className="ic-tool-label">Nodes</span>
          </button>
        </div>

        {/* Hidden input for uploading custom sprites directly to Postgres */}
        <input
          ref={spriteInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleUploadSpriteFile(f);
            e.target.value = "";
          }}
        />

        {/* Eraser.io-style Architecture Elements & Sprites Panel */}
        {elementsOpen && (
          <aside className="ic-elements-panel" aria-label="Architecture elements and sprites">
            <div className="ic-inspector-head">
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <Blocks size={14} /> Elements
              </span>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setElementsOpen(false)}
                aria-label="Close elements panel"
              >
                <X size={15} />
              </button>
            </div>

            <input
              type="search"
              className="ic-el-search"
              placeholder="Search database, pod, cloud..."
              value={elementSearch}
              onChange={(e) => setElementSearch(e.target.value)}
            />

            <div
              className="ic-el-cats"
              role="tablist"
              aria-label="Element categories"
              onWheel={handleHorizontalWheel}
            >
              {(["All", ...SPRITE_CATEGORIES, "Custom"] as const).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={elementCategory === cat}
                  className={`ic-el-cat ${elementCategory === cat ? "active" : ""}`}
                  onClick={() => setElementCategory(cat)}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="ic-el-hint">Drag onto canvas or click to add</div>

            <div className="ic-el-grid" onWheel={handleHorizontalWheel}>
              {filteredSprites.map((sp) => {
                const payload = {
                  spriteKey: sp.key,
                  label: sp.label,
                  accent: sp.accent,
                  tint: sp.tint,
                };
                return (
                  <button
                    key={sp.key}
                    type="button"
                    draggable
                    className="ic-el-tile"
                    onDragStart={(e) => {
                      draggingNodeRef.current = payload;
                      e.dataTransfer.setData("application/x-justnotes-node", JSON.stringify(payload));
                      e.dataTransfer.effectAllowed = "copy";
                    }}
                    onDragEnd={() => {
                      draggingNodeRef.current = null;
                      setNodeDragOver(false);
                    }}
                    onClick={() => insertElementNode(payload)}
                    title={`Drag or click to add ${sp.label}`}
                  >
                    <span
                      className="ic-el-tile-icon"
                      style={{ background: sp.tint, color: sp.accent }}
                      dangerouslySetInnerHTML={{
                        __html: `<svg viewBox="0 0 24 24" width="22" height="22">${sp.svgBody}</svg>`,
                      }}
                    />
                    <span className="ic-el-tile-label">{sp.label}</span>
                  </button>
                );
              })}

              {filteredCustomAssets.map((asset) => {
                const payload = {
                  assetId: asset.id,
                  label: asset.name,
                };
                return (
                  <div key={asset.id} className="ic-el-custom-wrap">
                    <button
                      type="button"
                      draggable
                      className="ic-el-tile"
                      onDragStart={(e) => {
                        draggingNodeRef.current = payload;
                        e.dataTransfer.setData("application/x-justnotes-node", JSON.stringify(payload));
                        e.dataTransfer.effectAllowed = "copy";
                      }}
                      onDragEnd={() => {
                        draggingNodeRef.current = null;
                        setNodeDragOver(false);
                      }}
                      onClick={() => insertElementNode(payload)}
                      title={`Drag or click to add ${asset.name}`}
                    >
                      <span className="ic-el-tile-icon is-custom">
                        {assetUrls[asset.id] ? (
                          <img src={assetUrls[asset.id]} alt="" draggable={false} />
                        ) : (
                          <ImageIcon size={18} />
                        )}
                      </span>
                      <span className="ic-el-tile-label">{asset.name}</span>
                    </button>
                    <button
                      type="button"
                      className="ic-el-del-btn"
                      title={`Delete ${asset.name}`}
                      onClick={() => void handleDeleteCustomAsset(asset.id)}
                      aria-label={`Delete ${asset.name}`}
                    >
                      <X size={11} />
                    </button>
                  </div>
                );
              })}
            </div>

            {elementCategory === "Custom" && !assetsLoading && filteredCustomAssets.length === 0 && (
              <div className="ic-el-empty">
                No uploaded sprites yet. Upload any PNG, SVG, or WebP icon (stored in Postgres).
              </div>
            )}

            <button
              type="button"
              className="ic-el-upload-btn"
              disabled={assetsUploading}
              onClick={() => spriteInputRef.current?.click()}
            >
              <Upload size={14} />
              {assetsUploading ? "Uploading..." : "Upload custom sprite"}
            </button>
          </aside>
        )}

        {/* Projector fading highlighter / laser mini controls */}
        {tool === "projector" && (
          <div className="ic-projector-bar" role="toolbar" aria-label="Projector options">
            <button
              type="button"
              className={`projector-btn ${projectorMode === "highlighter" ? "active" : ""}`}
              onClick={() => setProjectorMode("highlighter")}
              title="Fading highlighter"
              aria-pressed={projectorMode === "highlighter"}
            >
              <Highlighter size={14} />
              <span>Highlight</span>
            </button>
            <button
              type="button"
              className={`projector-btn ${projectorMode === "laser" ? "active" : ""}`}
              onClick={() => setProjectorMode("laser")}
              title="Glowing laser pointer"
              aria-pressed={projectorMode === "laser"}
            >
              <Pointer size={14} />
              <span>Laser</span>
            </button>
            <span className="projector-sep" aria-hidden="true" />
            <div className="projector-swatches" role="group" aria-label="Projector color">
              {PROJECTOR_COLORS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  className={`projector-swatch ${projectorColor === hex ? "active" : ""}`}
                  style={{ backgroundColor: hex }}
                  onClick={() => setProjectorColor(hex)}
                  aria-label={`Color ${hex}`}
                  aria-pressed={projectorColor === hex}
                />
              ))}
            </div>
            <span className="projector-sep" aria-hidden="true" />
            <div className="projector-group" role="group" aria-label="Fade duration">
              {PROJECTOR_FADES.map((opt) => (
                <button
                  key={opt.ms}
                  type="button"
                  className={`projector-fade-btn ${projectorFadeMs === opt.ms ? "active" : ""}`}
                  onClick={() => setProjectorFadeMs(opt.ms)}
                  aria-pressed={projectorFadeMs === opt.ms}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="projector-icon-btn"
              onClick={() => {
                projectorStrokesRef.current = [];
                projectorActiveIdRef.current = null;
                projectorTipRef.current = null;
                scheduleProjectorRender();
              }}
              title="Clear fading strokes"
              aria-label="Clear fading strokes"
            >
              <Eraser size={14} />
            </button>
          </div>
        )}

        {/* Context quick-action pill when items are selected (especially helpful on mobile!) */}
        {selectedElements.length > 0 && !editing && (
          <div className="ic-selection-bar" role="toolbar" aria-label="Selection actions">
            <span className="ic-sel-count">
              {selectedElements.length} selected
            </span>
            {selectedElements.length === 1 && selectedElements[0].type !== "draw" && (
              <button
                type="button"
                className="ic-sel-btn"
                onClick={() =>
                  setEditing({ elementId: selectedElements[0].id, value: selectedElements[0].text })
                }
                title="Edit text"
              >
                <Type size={14} />
                <span>Text</span>
              </button>
            )}
            <button
              type="button"
              className="ic-sel-btn"
              onClick={handleDuplicateSelected}
              title="Duplicate (Ctrl+D)"
            >
              <Copy size={14} />
              <span>Copy</span>
            </button>
            <button
              type="button"
              className="ic-sel-btn danger"
              onClick={handleDeleteSelected}
              title="Delete"
            >
              <Trash2 size={14} />
              <span>Delete</span>
            </button>
          </div>
        )}

        {/* Style Inspector (left card on desktop, slide-up sheet on mobile) */}
        {showStyleInspector && (
          <aside className="ic-inspector" aria-label="Element properties">
            <div className="ic-inspector-head">
              <span>Properties</span>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setInspectorOpen(false)}
                aria-label="Close properties"
              >
                <X size={15} />
              </button>
            </div>

            <div className="ic-insp-group">
              <div className="ic-insp-label">Stroke</div>
              <div className="ic-swatch-row">
                {STROKE_PALETTE.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    className={`ic-swatch ${style.strokeColor === c.value ? "active" : ""}`}
                    style={{ background: resolveColor(c.value, isDark) }}
                    title={c.label}
                    aria-label={`Stroke ${c.label}`}
                    onClick={() => applyStylePatch({ strokeColor: c.value })}
                  />
                ))}
              </div>
            </div>

            <div className="ic-insp-group">
              <div className="ic-insp-label">Fill</div>
              <div className="ic-swatch-row">
                {FILL_PALETTE.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    className={`ic-swatch ${c.value === "transparent" ? "is-transparent" : ""} ${
                      style.fillColor === c.value ? "active" : ""
                    }`}
                    style={
                      c.value === "transparent"
                        ? undefined
                        : { background: resolveColor(c.value, isDark) }
                    }
                    title={c.label}
                    aria-label={`Fill ${c.label}`}
                    onClick={() => applyStylePatch({ fillColor: c.value })}
                  />
                ))}
              </div>
            </div>

            <div className="ic-insp-row">
              <div className="ic-insp-group">
                <div className="ic-insp-label">Width</div>
                <div className="ic-seg-row">
                  {[1.5, 2.5, 4].map((w, i) => (
                    <button
                      key={w}
                      type="button"
                      className={`ic-seg-btn ${Math.abs(style.strokeWidth - w) < 0.6 ? "active" : ""}`}
                      onClick={() => applyStylePatch({ strokeWidth: w })}
                    >
                      {["S", "M", "L"][i]}
                    </button>
                  ))}
                </div>
              </div>

              <div className="ic-insp-group">
                <div className="ic-insp-label">Line</div>
                <div className="ic-seg-row">
                  {(["solid", "dashed", "dotted"] as StrokeStyle[]).map((s) => (
                    <button
                      key={s}
                      type="button"
                      className={`ic-seg-btn ${style.strokeStyle === s ? "active" : ""}`}
                      title={s}
                      onClick={() => applyStylePatch({ strokeStyle: s })}
                    >
                      {s === "solid" ? "—" : s === "dashed" ? "- -" : "···"}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="ic-insp-group">
              <div className="ic-insp-label">Sloppiness</div>
              <div className="ic-seg-row">
                {(
                  [
                    [0, "Clean"],
                    [1, "Sketch"],
                    [2, "Rough"],
                  ] as [RoughnessLevel, string][]
                ).map(([lvl, label]) => (
                  <button
                    key={lvl}
                    type="button"
                    className={`ic-seg-btn ${style.roughness === lvl ? "active" : ""}`}
                    onClick={() => applyStylePatch({ roughness: lvl })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {singleSelectedLinear && (
              <>
                <div className="ic-insp-group">
                  <div className="ic-insp-label">Arrow type</div>
                  <div className="ic-seg-row">
                    {(
                      [
                        ["straight", "Straight"],
                        ["curved", "Curved"],
                        ["elbow", "Elbow"],
                      ] as [ArrowCurveStyle, string][]
                    ).map(([kind, label]) => (
                      <button
                        key={kind}
                        type="button"
                        className={`ic-seg-btn ${(singleSelectedLinear.arrowStyle ?? "straight") === kind ? "active" : ""}`}
                        onClick={() =>
                          setElementsWithBindings(
                            (els) =>
                              els.map((el) =>
                                el.id === singleSelectedLinear.id ? { ...el, arrowStyle: kind } : el,
                              ),
                            activeBoard.elements,
                          )
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="ic-insp-group">
                  <div className="ic-insp-label">Arrowheads (Start)</div>
                  <div className="ic-seg-row">
                    {(
                      [
                        ["none", "—"],
                        ["arrow", "←"],
                        ["triangle", "◀"],
                        ["dot", "●"],
                        ["bar", "|"],
                      ] as [ArrowheadStyle, string][]
                    ).map(([hd, sym]) => (
                      <button
                        key={hd}
                        type="button"
                        className={`ic-seg-btn ${(singleSelectedLinear.arrowHeadStart ?? "none") === hd ? "active" : ""}`}
                        title={hd}
                        onClick={() =>
                          setElementsWithBindings(
                            (els) =>
                              els.map((el) =>
                                el.id === singleSelectedLinear.id ? { ...el, arrowHeadStart: hd } : el,
                              ),
                            activeBoard.elements,
                          )
                        }
                      >
                        {sym}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="ic-insp-group">
                  <div className="ic-insp-label">Arrowheads (End)</div>
                  <div className="ic-seg-row">
                    {(
                      [
                        ["none", "—"],
                        ["arrow", "→"],
                        ["triangle", "▶"],
                        ["dot", "●"],
                        ["bar", "|"],
                      ] as [ArrowheadStyle, string][]
                    ).map(([hd, sym]) => (
                      <button
                        key={hd}
                        type="button"
                        className={`ic-seg-btn ${(singleSelectedLinear.arrowHeadEnd ?? "none") === hd ? "active" : ""}`}
                        title={hd}
                        onClick={() =>
                          setElementsWithBindings(
                            (els) =>
                              els.map((el) =>
                                el.id === singleSelectedLinear.id ? { ...el, arrowHeadEnd: hd } : el,
                              ),
                            activeBoard.elements,
                          )
                        }
                      >
                        {sym}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}

            <div className="ic-insp-group">
              <div className="ic-insp-label">Font</div>
              <div className="ic-seg-row">
                {(
                  [
                    ["hand", "Hand"],
                    ["sans", "Sans"],
                    ["mono", "Mono"],
                  ] as [FontFamily, string][]
                ).map(([fam, label]) => (
                  <button
                    key={fam}
                    type="button"
                    className={`ic-seg-btn ${style.fontFamily === fam ? "active" : ""}`}
                    onClick={() => applyStylePatch({ fontFamily: fam })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="ic-insp-group">
              <div className="ic-insp-label">Text size</div>
              <div className="ic-seg-row">
                {[16, 18.5, 23, 29].map((sz, i) => (
                  <button
                    key={sz}
                    type="button"
                    className={`ic-seg-btn ${Math.abs(style.fontSize - sz) < 0.8 ? "active" : ""}`}
                    onClick={() => applyStylePatch({ fontSize: sz })}
                  >
                    {["S", "M", "L", "XL"][i]}
                  </button>
                ))}
              </div>
            </div>

            <div className="ic-insp-group">
              <div className="ic-insp-label">Align</div>
              <div className="ic-seg-row">
                {(
                  [
                    ["left", AlignLeft],
                    ["center", AlignCenter],
                    ["right", AlignRight],
                  ] as [TextAlign, React.FC<{ size?: number }>][]
                ).map(([al, Icon]) => (
                  <button
                    key={al}
                    type="button"
                    className={`ic-seg-btn ${style.textAlign === al ? "active" : ""}`}
                    onClick={() => applyStylePatch({ textAlign: al })}
                    aria-label={`Align ${al}`}
                  >
                    <Icon size={13} />
                  </button>
                ))}
              </div>
            </div>

            <div className="ic-insp-group">
              <div className="ic-insp-label">
                <span>Opacity</span>
                <span>{Math.round(style.opacity * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.2}
                max={1}
                step={0.05}
                value={style.opacity}
                onChange={(e) => applyStylePatch({ opacity: Number(e.target.value) })}
                className="ic-range"
              />
            </div>

            {selectedElements.length > 0 && (
              <div className="ic-insp-group">
                <div className="ic-insp-label">Layer</div>
                <div className="ic-seg-row">
                  <button
                    type="button"
                    className="ic-seg-btn"
                    onClick={() => handleLayerMove("back")}
                  >
                    <ArrowDown size={13} /> Back
                  </button>
                  <button
                    type="button"
                    className="ic-seg-btn"
                    onClick={() => handleLayerMove("front")}
                  >
                    <ArrowUp size={13} /> Front
                  </button>
                </div>
              </div>
            )}
          </aside>
        )}

        {/* Zoom Controls */}
        <div className="ic-zoom-bar" aria-label="Zoom controls">
          <button
            type="button"
            className="ic-zoom-btn"
            onClick={() => zoomAtPoint(activeBoard.viewport.zoom / 1.2)}
            title="Zoom out"
            aria-label="Zoom out"
          >
            <ZoomOut size={15} />
          </button>
          <button
            type="button"
            className="ic-zoom-pct"
            onClick={handleResetZoom}
            title="Reset zoom to 100%"
          >
            {Math.round(activeBoard.viewport.zoom * 100)}%
          </button>
          <button
            type="button"
            className="ic-zoom-btn"
            onClick={() => zoomAtPoint(activeBoard.viewport.zoom * 1.2)}
            title="Zoom in"
            aria-label="Zoom in"
          >
            <ZoomIn size={15} />
          </button>
          <span className="ic-zoom-sep" />
          <button
            type="button"
            className="ic-zoom-btn"
            onClick={handleFitToView}
            title="Fit content to screen (Ctrl+1)"
            aria-label="Fit content to screen"
          >
            <Maximize2 size={14} />
          </button>
        </div>

        {/* Toast notification */}
        {toast && <div className="ic-toast" role="status">{toast}</div>}
      </div>
    </main>
  );
};
