export type ModelTierId = "small" | "medium" | "high";

export interface ModelTierSpec {
  id: ModelTierId;
  label: string;
  accuracyLabel: string;
  modelName: string;
  paramsLabel: string;
  quantization: string;
  downloadSizeGb: number;
  activeRamGb: number;
  /** Minimum marketed total device RAM (in GB) required to unlock this tier. */
  minRamGb: number;
  summary: string;
  highlights: string[];
}

export const OCR_ENGINE_SPEC = {
  name: "PP-OCRv5 Mobile",
  ramLabel: "~60 MB RAM",
  languages: "English + Hindi",
  note: "Runs first, extracts frame text, then unloads completely before the LLM loads."
} as const;

export const MODEL_TIERS: ModelTierSpec[] = [
  {
    id: "small",
    label: "Small",
    accuracyLabel: "Low accuracy",
    modelName: "LFM2-1.2B",
    paramsLabel: "1.2B",
    quantization: "Q4_K_M",
    downloadSizeGb: 0.75,
    activeRamGb: 1.3,
    minRamGb: 3,
    summary: "Ultra-light hybrid model built for 3 GB phones and instant cold starts.",
    highlights: ["Safe on 3 GB RAM", "Fastest CPU speed", "Basic cleanup & bullets"]
  },
  {
    id: "medium",
    label: "Medium",
    accuracyLabel: "Good accuracy",
    modelName: "Qwen3-1.7B",
    paramsLabel: "1.7B",
    quantization: "Q4_K_M",
    downloadSizeGb: 1.28,
    activeRamGb: 1.9,
    minRamGb: 4,
    summary: "Best accuracy-to-RAM balance for clean code, JSON, and study notes.",
    highlights: ["Best for 4 GB RAM", "Non-thinking fast mode", "Strong code & Markdown"]
  },
  {
    id: "high",
    label: "High",
    accuracyLabel: "Best accuracy",
    modelName: "Qwen3-4B",
    paramsLabel: "3B–4B",
    quantization: "Q4_K_M",
    downloadSizeGb: 2.4,
    activeRamGb: 4.2,
    minRamGb: 6,
    summary: "Maximum on-device accuracy for textbook notes, code stitching, and Mermaid.",
    highlights: ["6 GB+ phones only", "Locked on 3–4 GB RAM", "Highest note quality"]
  }
];

export const MODEL_TIER_STORAGE_KEY = "justnotes-mobile-model-tier";

/** Approximate RAM reserved by Android OS + WebView before loading a local LLM. */
export const OS_OVERHEAD_GB = 1.4;

export function getModelTierById(id: ModelTierId): ModelTierSpec {
  return MODEL_TIERS.find((t) => t.id === id) ?? MODEL_TIERS[0];
}

export function isModelTierLocked(
  tier: ModelTierSpec,
  deviceRamGb: number,
  isLowRamDevice = false
): boolean {
  // Strictly lock 3B+ / High tier on <= 4 GB phones (and any OS-flagged low-RAM device)
  if (tier.id === "high" && (deviceRamGb < 6 || isLowRamDevice)) {
    return true;
  }
  // Strictly lock Medium on <= 3 GB phones (or OS-flagged low-RAM devices)
  if (tier.id === "medium" && (deviceRamGb < 4 || isLowRamDevice)) {
    return true;
  }
  return deviceRamGb < tier.minRamGb;
}

export function getLockReason(
  tier: ModelTierSpec,
  deviceRamGb: number,
  isLowRamDevice = false
): string | null {
  if (!isModelTierLocked(tier, deviceRamGb, isLowRamDevice)) return null;
  if (tier.id === "high") {
    return `Locked — 3B+ models require ${tier.minRamGb} GB+ RAM (detected ${deviceRamGb} GB) to prevent crashes.`;
  }
  return `Locked — requires ${tier.minRamGb} GB+ RAM (detected ${deviceRamGb} GB).`;
}

export function getRecommendedTierId(
  deviceRamGb: number,
  isLowRamDevice = false
): ModelTierId {
  if (!isLowRamDevice && deviceRamGb >= 6) return "high";
  if (!isLowRamDevice && deviceRamGb >= 4) return "medium";
  return "small";
}

export function resolveSafeModelTier(
  preferred: ModelTierId | null | undefined,
  deviceRamGb: number,
  isLowRamDevice = false
): ModelTierId {
  if (preferred) {
    const spec = MODEL_TIERS.find((t) => t.id === preferred);
    if (spec && !isModelTierLocked(spec, deviceRamGb, isLowRamDevice)) {
      return spec.id;
    }
  }
  return getRecommendedTierId(deviceRamGb, isLowRamDevice);
}

export function readSavedModelTier(): ModelTierId | null {
  try {
    const raw = window.localStorage.getItem(MODEL_TIER_STORAGE_KEY);
    if (raw === "small" || raw === "medium" || raw === "high") {
      return raw;
    }
  } catch {
    // Ignore storage errors
  }
  return null;
}

export function saveModelTier(tier: ModelTierId): void {
  try {
    window.localStorage.setItem(MODEL_TIER_STORAGE_KEY, tier);
  } catch {
    // Ignore storage errors
  }
}
