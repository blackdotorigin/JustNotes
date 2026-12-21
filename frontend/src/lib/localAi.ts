import { getModelTierById, type ModelTierId, type ModelTierSpec } from "./modelTiers";

export interface LocalModelFileInfo {
  fileName: string;
  path: string;
  bytes: number;
  partial: boolean;
}

export interface LocalStorageInfo {
  rootDir: string;
  modelsDir: string;
  notesDir: string;
  videosDir: string;
  cacheDir: string;
  freeBytes: number;
  totalBytes: number;
  downloading: boolean;
}

export interface LocalEngineStatus {
  platform: "android" | "ios" | "web";
  nativePluginAvailable: boolean;
  inferenceAvailable: boolean;
  engineName: string;
  reason: string;
  cpuCores?: number;
  recommendedThreads?: number;
}

export interface ModelDownloadProgress {
  tierId: string;
  fileName: string;
  bytesDownloaded: number;
  totalBytes: number;
  percent: number;
  speedBps: number;
}

interface PluginListenerHandle {
  remove: () => Promise<void>;
}

export interface LocalModelsState {
  files: Record<string, LocalModelFileInfo>;
  downloading: boolean;
  activeTierId: ModelTierId | null;
  activeFileName: string | null;
  activeProgress: ModelDownloadProgress | null;
}

export interface LocalGenerationState {
  generating: boolean;
  status: "idle" | "running" | "completed" | "error" | "cancelled";
  packId: string;
  tierId: string;
  modelName: string;
  phase: string;
  tokensGenerated: number;
  maxTokens: number;
  startedAtMs: number;
  finishedAtMs: number;
  error: string;
  resultText: string;
}

const ACTIVE_LOCAL_GEN_KEY = "justnotes-active-local-gen-v1";

export interface SavedLocalGenMarker {
  packId: string;
  tierId: ModelTierId;
  modelName: string;
  startedAtMs: number;
  charsBefore: number;
  framesUsed: number;
  framesSkipped: number;
}

export function saveActiveLocalGenMarker(marker: SavedLocalGenMarker): void {
  try {
    window.localStorage.setItem(ACTIVE_LOCAL_GEN_KEY, JSON.stringify(marker));
  } catch {
    // Ignore storage errors
  }
}

export function readActiveLocalGenMarker(): SavedLocalGenMarker | null {
  try {
    const raw = window.localStorage.getItem(ACTIVE_LOCAL_GEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedLocalGenMarker>;
    if (!parsed.packId || !parsed.tierId) return null;
    return {
      packId: parsed.packId,
      tierId: parsed.tierId,
      modelName: parsed.modelName ?? "",
      startedAtMs: typeof parsed.startedAtMs === "number" ? parsed.startedAtMs : 0,
      charsBefore: typeof parsed.charsBefore === "number" ? parsed.charsBefore : 0,
      framesUsed: typeof parsed.framesUsed === "number" ? parsed.framesUsed : 0,
      framesSkipped: typeof parsed.framesSkipped === "number" ? parsed.framesSkipped : 0
    };
  } catch {
    return null;
  }
}

export function clearActiveLocalGenMarker(): void {
  try {
    window.localStorage.removeItem(ACTIVE_LOCAL_GEN_KEY);
  } catch {
    // Ignore storage errors
  }
}

interface NativeLocalAiPlugin {
  getStorageInfo: () => Promise<LocalStorageInfo>;
  getEngineStatus: () => Promise<{
    inferenceAvailable: boolean;
    engineName: string;
    reason: string;
    cpuCores?: number;
    recommendedThreads?: number;
  }>;
  listModels: () => Promise<{
    modelsDir: string;
    files: LocalModelFileInfo[];
    downloading: boolean;
    activeTierId?: string;
    activeFileName?: string;
    activeBytesDownloaded?: number;
    activeTotalBytes?: number;
    activePercent?: number;
    activeSpeedBps?: number;
  }>;
  downloadModel: (opts: {
    tierId: string;
    fileName: string;
    url: string;
    expectedBytes: number;
  }) => Promise<{
    tierId: string;
    fileName: string;
    path: string;
    bytes: number;
    alreadyExisted: boolean;
  }>;
  cancelDownload: () => Promise<{ cancelled: boolean }>;
  deleteModel: (opts: { fileName: string }) => Promise<{ deleted: boolean; fileName: string }>;
  generateNotes: (opts: {
    modelPath: string;
    systemPrompt: string;
    userPrompt: string;
    maxTokens?: number;
    contextSize?: number;
    packId?: string;
    tierId?: string;
    modelName?: string;
  }) => Promise<{ text: string }>;
  getGenerationState?: () => Promise<LocalGenerationState>;
  clearGenerationState?: () => Promise<{ cleared: boolean }>;
  cancelGeneration?: () => Promise<{ cancelled: boolean }>;
  addListener?: (
    eventName:
      | "downloadProgress"
      | "downloadComplete"
      | "downloadError"
      | "generationProgress"
      | "generationComplete"
      | "generationError",
    listener: (event: Record<string, unknown>) => void
  ) => Promise<PluginListenerHandle>;
}

interface CapacitorWindow extends Window {
  Capacitor?: {
    getPlatform?: () => string;
    Plugins?: {
      LocalAi?: NativeLocalAiPlugin;
    };
  };
}

function getNativePlugin(): NativeLocalAiPlugin | null {
  try {
    return (window as CapacitorWindow).Capacitor?.Plugins?.LocalAi ?? null;
  } catch {
    return null;
  }
}

export function getPlatformKind(): "android" | "ios" | "web" {
  try {
    const plat = (window as CapacitorWindow).Capacitor?.getPlatform?.();
    if (plat === "android") return "android";
    if (plat === "ios") return "ios";
  } catch {
    // Ignore
  }
  return "web";
}

export function hasNativeLocalAiPlugin(): boolean {
  return getNativePlugin() !== null;
}

export async function getLocalEngineStatus(): Promise<LocalEngineStatus> {
  const platform = getPlatformKind();
  const plugin = getNativePlugin();
  if (!plugin) {
    return {
      platform,
      nativePluginAvailable: false,
      inferenceAvailable: false,
      engineName: "none",
      reason:
        "On-device GGUF download & storage run inside the Android/iOS/Desktop app. On web, use Cloud API or a local Ollama/llama-server endpoint."
    };
  }
  try {
    const status = await plugin.getEngineStatus();
    return {
      platform,
      nativePluginAvailable: true,
      inferenceAvailable: Boolean(status.inferenceAvailable),
      engineName: status.engineName || "unknown",
      reason: status.reason || "",
      cpuCores: typeof status.cpuCores === "number" ? status.cpuCores : undefined,
      recommendedThreads:
        typeof status.recommendedThreads === "number" ? status.recommendedThreads : undefined
    };
  } catch (err) {
    return {
      platform,
      nativePluginAvailable: true,
      inferenceAvailable: false,
      engineName: "error",
      reason: err instanceof Error ? err.message : "Could not check local engine status."
    };
  }
}

export async function getLocalStorageInfo(): Promise<LocalStorageInfo | null> {
  const plugin = getNativePlugin();
  if (!plugin) return null;
  try {
    return await plugin.getStorageInfo();
  } catch {
    return null;
  }
}

export async function getLocalModelsState(): Promise<LocalModelsState> {
  const plugin = getNativePlugin();
  if (!plugin) {
    return {
      files: {},
      downloading: false,
      activeTierId: null,
      activeFileName: null,
      activeProgress: null
    };
  }
  try {
    const res = await plugin.listModels();
    const map: Record<string, LocalModelFileInfo> = {};
    for (const file of res.files ?? []) {
      map[file.fileName] = file;
    }
    const rawTier = res.activeTierId;
    const activeTierId: ModelTierId | null =
      rawTier === "small" || rawTier === "medium" || rawTier === "high" ? rawTier : null;
    const activeProgress: ModelDownloadProgress | null =
      res.downloading && res.activeFileName
        ? {
            tierId: res.activeTierId ?? "",
            fileName: res.activeFileName,
            bytesDownloaded: res.activeBytesDownloaded ?? 0,
            totalBytes: res.activeTotalBytes ?? 0,
            percent: res.activePercent ?? 0,
            speedBps: res.activeSpeedBps ?? 0
          }
        : null;
    return {
      files: map,
      downloading: Boolean(res.downloading),
      activeTierId,
      activeFileName: res.activeFileName ?? null,
      activeProgress
    };
  } catch {
    return {
      files: {},
      downloading: false,
      activeTierId: null,
      activeFileName: null,
      activeProgress: null
    };
  }
}

export async function listLocalModels(): Promise<Record<string, LocalModelFileInfo>> {
  const state = await getLocalModelsState();
  return state.files;
}

export async function subscribeDownloadProgress(
  handler: (event: ModelDownloadProgress) => void,
  onComplete?: (evt: { tierId?: string; fileName?: string; bytes?: number }) => void,
  onError?: (evt: { tierId?: string; fileName?: string; error?: string }) => void
): Promise<() => void> {
  const plugin = getNativePlugin();
  if (!plugin || typeof plugin.addListener !== "function") {
    return () => undefined;
  }
  const handles: PluginListenerHandle[] = [];
  try {
    handles.push(
      await plugin.addListener("downloadProgress", (raw) => {
        handler(raw as unknown as ModelDownloadProgress);
      })
    );
    if (onComplete) {
      handles.push(
        await plugin.addListener("downloadComplete", (raw) => {
          onComplete(raw as { tierId?: string; fileName?: string; bytes?: number });
        })
      );
    }
    if (onError) {
      handles.push(
        await plugin.addListener("downloadError", (raw) => {
          onError(raw as { tierId?: string; fileName?: string; error?: string });
        })
      );
    }
  } catch {
    // Ignore unsupported event listeners
  }
  return () => {
    for (const h of handles) {
      void h.remove();
    }
  };
}

export async function downloadLocalModel(tier: ModelTierSpec): Promise<LocalModelFileInfo> {
  const plugin = getNativePlugin();
  if (!plugin) {
    throw new Error(
      "Direct GGUF downloads are only supported in the Android/iOS/Desktop app. Open JustNotes APK on your phone to download."
    );
  }
  const res = await plugin.downloadModel({
    tierId: tier.id,
    fileName: tier.fileName,
    url: tier.downloadUrl,
    expectedBytes: tier.expectedBytes
  });
  return {
    fileName: res.fileName,
    path: res.path,
    bytes: res.bytes,
    partial: false
  };
}

export async function cancelLocalModelDownload(): Promise<void> {
  const plugin = getNativePlugin();
  if (!plugin) return;
  await plugin.cancelDownload();
}

export async function deleteLocalModel(fileName: string): Promise<boolean> {
  const plugin = getNativePlugin();
  if (!plugin) return false;
  const res = await plugin.deleteModel({ fileName });
  return Boolean(res.deleted);
}

export async function getLocalGenerationState(): Promise<LocalGenerationState | null> {
  const plugin = getNativePlugin();
  if (!plugin || typeof plugin.getGenerationState !== "function") return null;
  try {
    return await plugin.getGenerationState();
  } catch {
    return null;
  }
}

export async function clearLocalGenerationState(): Promise<void> {
  const plugin = getNativePlugin();
  if (!plugin || typeof plugin.clearGenerationState !== "function") return;
  try {
    await plugin.clearGenerationState();
  } catch {
    // Ignore
  }
}

export async function cancelLocalGeneration(): Promise<boolean> {
  const plugin = getNativePlugin();
  if (!plugin || typeof plugin.cancelGeneration !== "function") return false;
  try {
    const res = await plugin.cancelGeneration();
    return Boolean(res.cancelled);
  } catch {
    return false;
  }
}

export async function subscribeGenerationEvents(handlers: {
  onProgress?: (state: LocalGenerationState) => void;
  onComplete?: (state: LocalGenerationState) => void;
  onError?: (state: LocalGenerationState) => void;
}): Promise<() => void> {
  const plugin = getNativePlugin();
  if (!plugin || typeof plugin.addListener !== "function") {
    return () => undefined;
  }
  const handles: PluginListenerHandle[] = [];
  try {
    if (handlers.onProgress) {
      handles.push(
        await plugin.addListener("generationProgress", (raw) => {
          handlers.onProgress?.(raw as unknown as LocalGenerationState);
        })
      );
    }
    if (handlers.onComplete) {
      handles.push(
        await plugin.addListener("generationComplete", (raw) => {
          handlers.onComplete?.(raw as unknown as LocalGenerationState);
        })
      );
    }
    if (handlers.onError) {
      handles.push(
        await plugin.addListener("generationError", (raw) => {
          handlers.onError?.(raw as unknown as LocalGenerationState);
        })
      );
    }
  } catch {
    // Ignore unsupported event listeners
  }
  return () => {
    for (const h of handles) {
      void h.remove();
    }
  };
}

/**
 * Generates notes using the on-device GGUF model via the native plugin (Android/iOS).
 * Throws a clear error if the model is not downloaded or native inference is unavailable.
 */
export async function generateWithNativeLocalModel(opts: {
  tierId: ModelTierId;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  contextSize?: number;
  packId?: string;
}): Promise<{ text: string; modelUsed: string }> {
  const plugin = getNativePlugin();
  if (!plugin) {
    throw new Error("Native on-device AI engine is not available on this platform.");
  }
  const status = await plugin.getEngineStatus();
  if (!status.inferenceAvailable) {
    throw new Error(
      status.reason ||
        "Offline llama.cpp inference engine is not bundled in this build yet."
    );
  }
  const tier = getModelTierById(opts.tierId);
  const files = await listLocalModels();
  const downloaded = files[tier.fileName];
  if (!downloaded || downloaded.partial) {
    throw new Error(`${tier.modelName} is not downloaded yet. Open AI & Model to download it.`);
  }
  const out = await plugin.generateNotes({
    modelPath: downloaded.path,
    systemPrompt: opts.systemPrompt,
    userPrompt: opts.userPrompt,
    maxTokens: opts.maxTokens ?? 1280,
    contextSize: opts.contextSize ?? 3072,
    packId: opts.packId,
    tierId: opts.tierId,
    modelName: `${tier.modelName} (local)`
  });
  return {
    text: out.text,
    modelUsed: `${tier.modelName} (local)`
  };
}
