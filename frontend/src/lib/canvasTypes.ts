export type CanvasTool =
  | "select"
  | "hand"
  | "rectangle"
  | "diamond"
  | "ellipse"
  | "sticky"
  | "arrow"
  | "line"
  | "draw"
  | "text"
  | "eraser"
  | "projector";

export type ShapeElementType = "rectangle" | "diamond" | "ellipse" | "sticky" | "node";
export type ElementType = ShapeElementType | "arrow" | "line" | "draw" | "text";
export type StrokeStyle = "solid" | "dashed" | "dotted";
export type FontFamily = "hand" | "sans" | "mono";
export type TextAlign = "left" | "center" | "right";
export type GridMode = "dots" | "grid" | "none";
export type AnchorSide = "top" | "right" | "bottom" | "left";
export type ArrowheadStyle = "none" | "arrow" | "triangle" | "dot" | "bar";
export type ArrowCurveStyle = "straight" | "curved" | "elbow";
export type RoughnessLevel = 0 | 1 | 2;

export interface Point {
  x: number;
  y: number;
  /** Normalized stylus/tablet pressure in [0, 1] when captured via Pointer Events. */
  pressure?: number;
}

export interface ElementBinding {
  elementId: string;
  side: AnchorSide;
}

export interface CanvasElement {
  id: string;
  type: ElementType;
  x: number;
  y: number;
  width: number;
  height: number;
  strokeColor: string;
  fillColor: string;
  strokeWidth: number;
  strokeStyle: StrokeStyle;
  opacity: number;
  roughness: RoughnessLevel;
  seed: number;
  text: string;
  fontSize: number;
  fontFamily: FontFamily;
  textAlign: TextAlign;
  /** Used by arrow, line, and freehand draw elements (stored relative to x, y). */
  points?: Point[];
  arrowHeadStart?: ArrowheadStyle;
  arrowHeadEnd?: ArrowheadStyle;
  arrowStyle?: ArrowCurveStyle;
  startBinding?: ElementBinding | null;
  endBinding?: ElementBinding | null;
  /** Built-in Eraser.io-style vector sprite key (for type: "node"). */
  spriteKey?: string;
  /** Uploaded Postgres asset ID (for type: "node"). */
  assetId?: string;
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface CanvasBoard {
  id: string;
  name: string;
  updatedAt: string;
  elements: CanvasElement[];
  viewport: Viewport;
  gridMode: GridMode;
  sketchMode: boolean;
  snapToGrid: boolean;
}

export interface CanvasStoreData {
  version: 1;
  activeBoardId: string;
  boards: CanvasBoard[];
}

export const STROKE_PALETTE: { label: string; value: string }[] = [
  { label: "Ink", value: "ink" },
  { label: "Teal", value: "#2d7a72" },
  { label: "Cobalt", value: "#2563eb" },
  { label: "Terracotta", value: "#b4532a" },
  { label: "Berry", value: "#9d174d" },
  { label: "Plum", value: "#6d28d9" },
  { label: "Forest", value: "#166534" },
  { label: "Amber", value: "#b45309" },
];

export const FILL_PALETTE: { label: string; value: string }[] = [
  { label: "None", value: "transparent" },
  { label: "Surface", value: "surface" },
  { label: "Sage", value: "#d7eae6" },
  { label: "Apricot", value: "#fbe7d9" },
  { label: "Butter", value: "#fef3c7" },
  { label: "Sky", value: "#dbeafe" },
  { label: "Lavender", value: "#ede9fe" },
  { label: "Rose", value: "#fce7f3" },
];

export const DEFAULT_TOOL_STYLE = {
  strokeColor: "ink",
  fillColor: "transparent",
  strokeWidth: 2,
  strokeStyle: "solid" as StrokeStyle,
  opacity: 1,
  roughness: 1 as RoughnessLevel,
  fontSize: 18.5,
  fontFamily: "hand" as FontFamily,
  textAlign: "center" as TextAlign,
};

export const MIN_ZOOM = 0.15;
export const MAX_ZOOM = 4;
export const GRID_SIZE = 24;

export function makeCanvasId(prefix = "el"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().slice(0, 10)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function makeSeed(): number {
  return Math.floor(Math.random() * 2_000_000_000) + 1;
}

export function isShapeType(type: string): type is ShapeElementType {
  return (
    type === "rectangle" ||
    type === "diamond" ||
    type === "ellipse" ||
    type === "sticky" ||
    type === "node"
  );
}

export function isLinearType(type: string): type is "arrow" | "line" {
  return type === "arrow" || type === "line";
}

export function resolveColor(color: string, isDark: boolean): string {
  if (color === "ink") return isDark ? "#eef2ee" : "#0e2430";
  if (color === "surface") return isDark ? "#1e2c33" : "#fcfaf6";
  return color;
}

export function createDefaultBoard(name = "Feature Flow"): CanvasBoard {
  return {
    id: makeCanvasId("board"),
    name,
    updatedAt: new Date().toISOString(),
    elements: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    gridMode: "dots",
    sketchMode: true,
    snapToGrid: false,
  };
}

export type CanvasTemplateId = "blank" | "user-flow" | "architecture" | "feature-spec";

export function createTemplateElements(template: CanvasTemplateId): CanvasElement[] {
  if (template === "blank") return [];

  const rect = (
    id: string,
    x: number,
    y: number,
    w: number,
    h: number,
    text: string,
    fillColor = "surface",
    strokeColor = "ink",
  ): CanvasElement => ({
    id,
    type: "rectangle",
    x,
    y,
    width: w,
    height: h,
    strokeColor,
    fillColor,
    strokeWidth: 2,
    strokeStyle: "solid",
    opacity: 1,
    roughness: 1,
    seed: makeSeed(),
    text,
    fontSize: 17.5,
    fontFamily: "hand",
    textAlign: "center",
  });

  const diamond = (
    id: string,
    x: number,
    y: number,
    w: number,
    h: number,
    text: string,
    fillColor = "#fef3c7",
    strokeColor = "#b45309",
  ): CanvasElement => ({
    id,
    type: "diamond",
    x,
    y,
    width: w,
    height: h,
    strokeColor,
    fillColor,
    strokeWidth: 2,
    strokeStyle: "solid",
    opacity: 1,
    roughness: 1,
    seed: makeSeed(),
    text,
    fontSize: 16,
    fontFamily: "hand",
    textAlign: "center",
  });

  const ellipse = (
    id: string,
    x: number,
    y: number,
    w: number,
    h: number,
    text: string,
    fillColor = "#d7eae6",
    strokeColor = "#2d7a72",
  ): CanvasElement => ({
    id,
    type: "ellipse",
    x,
    y,
    width: w,
    height: h,
    strokeColor,
    fillColor,
    strokeWidth: 2,
    strokeStyle: "solid",
    opacity: 1,
    roughness: 1,
    seed: makeSeed(),
    text,
    fontSize: 17.5,
    fontFamily: "hand",
    textAlign: "center",
  });

  const sticky = (
    id: string,
    x: number,
    y: number,
    w: number,
    h: number,
    text: string,
    fillColor = "#fbe7d9",
  ): CanvasElement => ({
    id,
    type: "sticky",
    x,
    y,
    width: w,
    height: h,
    strokeColor: "#b4532a",
    fillColor,
    strokeWidth: 1.5,
    strokeStyle: "solid",
    opacity: 1,
    roughness: 1,
    seed: makeSeed(),
    text,
    fontSize: 16,
    fontFamily: "hand",
    textAlign: "left",
  });

  const arrow = (
    id: string,
    startEl: CanvasElement,
    startSide: AnchorSide,
    endEl: CanvasElement,
    endSide: AnchorSide,
    text = "",
    strokeColor = "ink",
    strokeStyle: StrokeStyle = "solid",
  ): CanvasElement => {
    const pt = (el: CanvasElement, side: AnchorSide): Point => {
      switch (side) {
        case "top":
          return { x: el.x + el.width / 2, y: el.y };
        case "right":
          return { x: el.x + el.width, y: el.y + el.height / 2 };
        case "bottom":
          return { x: el.x + el.width / 2, y: el.y + el.height };
        case "left":
          return { x: el.x, y: el.y + el.height / 2 };
      }
    };
    const s = pt(startEl, startSide);
    const e = pt(endEl, endSide);
    return {
      id,
      type: "arrow",
      x: s.x,
      y: s.y,
      width: e.x - s.x,
      height: e.y - s.y,
      points: [{ x: 0, y: 0 }, { x: e.x - s.x, y: e.y - s.y }],
      strokeColor,
      fillColor: "transparent",
      strokeWidth: 2,
      strokeStyle,
      opacity: 1,
      roughness: 1,
      seed: makeSeed(),
      text,
      fontSize: 15,
      fontFamily: "hand",
      textAlign: "center",
      arrowHeadStart: "none",
      arrowHeadEnd: "arrow",
      arrowStyle: "straight",
      startBinding: { elementId: startEl.id, side: startSide },
      endBinding: { elementId: endEl.id, side: endSide },
    };
  };

  const heading = (id: string, x: number, y: number, text: string): CanvasElement => ({
    id,
    type: "text",
    x,
    y,
    width: 390,
    height: 44,
    strokeColor: "ink",
    fillColor: "transparent",
    strokeWidth: 2,
    strokeStyle: "solid",
    opacity: 0.92,
    roughness: 0,
    seed: makeSeed(),
    text,
    fontSize: 25.5,
    fontFamily: "hand",
    textAlign: "left",
  });

  if (template === "user-flow") {
    const t = heading(makeCanvasId("el"), 80, 32, "Feature Builder — User Flow");
    const start = ellipse(makeCanvasId("el"), 80, 140, 168, 86, "User opens\napp");
    const action = rect(makeCanvasId("el"), 330, 140, 198, 86, "Taps Create\nFeature", "#dbeafe", "#2563eb");
    const check = diamond(makeCanvasId("el"), 610, 110, 174, 146, "Valid\ninput?");
    const save = rect(makeCanvasId("el"), 866, 140, 200, 86, "Save & sync\nworkspace", "#d7eae6", "#2d7a72");
    const err = rect(makeCanvasId("el"), 600, 336, 196, 84, "Show inline\nerror hint", "#fce7f3", "#9d174d");
    const note = sticky(
      makeCanvasId("el"),
      80,
      310,
      250,
      126,
      "Mobile check:\n• Thumb-friendly CTA\n• Works offline",
    );
    return [
      t,
      start,
      action,
      check,
      save,
      err,
      note,
      arrow(makeCanvasId("el"), start, "right", action, "left"),
      arrow(makeCanvasId("el"), action, "right", check, "left"),
      arrow(makeCanvasId("el"), check, "right", save, "left", "Yes"),
      arrow(makeCanvasId("el"), check, "bottom", err, "top", "No", "#9d174d"),
      arrow(makeCanvasId("el"), err, "left", action, "bottom", "Retry", "#9d174d", "dashed"),
    ];
  }

  if (template === "architecture") {
    const t = heading(makeCanvasId("el"), 80, 32, "System Architecture");
    const client = rect(makeCanvasId("el"), 80, 146, 204, 102, "Web / Mobile\nReact + Capacitor", "#dbeafe", "#2563eb");
    const api = rect(makeCanvasId("el"), 378, 146, 196, 102, "API Gateway\nRust / Axum", "#d7eae6", "#2d7a72");
    const db = ellipse(makeCanvasId("el"), 668, 86, 188, 92, "Database\nSQLite / State", "#ede9fe", "#6d28d9");
    const worker = rect(makeCanvasId("el"), 666, 228, 196, 94, "Async Worker\nMedia / AI", "#fef3c7", "#b45309");
    const cache = sticky(makeCanvasId("el"), 80, 316, 204, 96, "IndexedDB +\nLocal Cache", "#fbe7d9");
    return [
      t,
      client,
      api,
      db,
      worker,
      cache,
      arrow(makeCanvasId("el"), client, "right", api, "left", "REST / JSON"),
      arrow(makeCanvasId("el"), api, "right", db, "left", "R/W"),
      arrow(makeCanvasId("el"), api, "right", worker, "left", "Queue"),
      arrow(makeCanvasId("el"), client, "bottom", cache, "top", "Offline", "#b4532a", "dashed"),
    ];
  }

  // feature-spec
  const t = heading(makeCanvasId("el"), 80, 32, "Feature Spec Map");
  const goal = sticky(makeCanvasId("el"), 80, 122, 240, 134, "Problem / Goal\nWhat are we solving\nfor the user?", "#fef3c7");
  const core = rect(makeCanvasId("el"), 402, 132, 224, 114, "Core Experience\nMVP scope & flow", "#d7eae6", "#2d7a72");
  const edges = sticky(makeCanvasId("el"), 708, 122, 240, 134, "Edge Cases\n• Empty state\n• Slow network\n• Small screens", "#fce7f3");
  const metrics = ellipse(makeCanvasId("el"), 406, 326, 216, 94, "Success Metrics\nFast, clear, reliable", "#dbeafe", "#2563eb");
  return [
    t,
    goal,
    core,
    edges,
    metrics,
    arrow(makeCanvasId("el"), goal, "right", core, "left"),
    arrow(makeCanvasId("el"), core, "right", edges, "left", "Verify"),
    arrow(makeCanvasId("el"), core, "bottom", metrics, "top", "Measure"),
  ];
}

const STORAGE_PREFIX = "justnotes-canvases-v1:";

function isValidElement(item: unknown): item is CanvasElement {
  if (!item || typeof item !== "object") return false;
  const el = item as Partial<CanvasElement>;
  return (
    typeof el.id === "string" &&
    typeof el.type === "string" &&
    typeof el.x === "number" &&
    typeof el.y === "number" &&
    typeof el.width === "number" &&
    typeof el.height === "number" &&
    Number.isFinite(el.x) &&
    Number.isFinite(el.y) &&
    Number.isFinite(el.width) &&
    Number.isFinite(el.height)
  );
}

function isValidBoard(item: unknown): item is CanvasBoard {
  if (!item || typeof item !== "object") return false;
  const b = item as Partial<CanvasBoard>;
  return (
    typeof b.id === "string" &&
    typeof b.name === "string" &&
    Array.isArray(b.elements) &&
    b.elements.every(isValidElement) &&
    Boolean(b.viewport) &&
    typeof b.viewport?.x === "number" &&
    typeof b.viewport?.y === "number" &&
    typeof b.viewport?.zoom === "number"
  );
}

export function loadCanvasStore(userId: string): CanvasStoreData {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${userId}`);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        const data = parsed as Partial<CanvasStoreData>;
        if (Array.isArray(data.boards) && data.boards.length > 0) {
          const validBoards = data.boards.filter(isValidBoard);
          if (validBoards.length > 0) {
            const activeBoardId = validBoards.some((b) => b.id === data.activeBoardId)
              ? (data.activeBoardId as string)
              : validBoards[0].id;
            return { version: 1, activeBoardId, boards: validBoards };
          }
        }
      }
    }
  } catch {
    // Fall back to fresh board if storage is corrupted or unavailable
  }
  const initial = createDefaultBoard("Feature Flow");
  return { version: 1, activeBoardId: initial.id, boards: [initial] };
}

export function saveCanvasStore(userId: string, data: CanvasStoreData): string | null {
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${userId}`, JSON.stringify(data));
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : "Could not save canvas locally.";
  }
}

export function parseImportedBoardJson(raw: string): CanvasBoard {
  const parsed: unknown = JSON.parse(raw);
  if (isValidBoard(parsed)) {
    return {
      ...parsed,
      id: makeCanvasId("board"),
      updatedAt: new Date().toISOString(),
    };
  }
  if (parsed && typeof parsed === "object") {
    const obj = parsed as { elements?: unknown; name?: unknown };
    if (Array.isArray(obj.elements) && obj.elements.every(isValidElement)) {
      return {
        ...createDefaultBoard(typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : "Imported Board"),
        elements: obj.elements,
      };
    }
  }
  throw new Error("Invalid canvas JSON file.");
}
