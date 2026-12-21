export type RamDetectionSource = "android-native" | "browser" | "estimated" | "preview";

export interface DeviceRamInfo {
  /** Marketed RAM tier in GB (e.g. 2, 3, 4, 6, 8, 12, 16). */
  tierGb: number;
  /** Raw reported total RAM in GB before tier rounding. */
  rawTotalGb: number;
  /** Available free RAM in MB when reported natively by Android. */
  availMb: number | null;
  /** Android ActivityManager.isLowRamDevice() flag when available. */
  isLowRamDevice: boolean;
  /** Where the RAM measurement came from. */
  source: RamDetectionSource;
}

interface NativeMemoryResponse {
  totalBytes?: number;
  availBytes?: number;
  totalMb?: number;
  availMb?: number;
  totalGb?: number;
  isLowRamDevice?: boolean;
}

interface CapacitorWindow extends Window {
  Capacitor?: {
    Plugins?: {
      DeviceRam?: {
        getMemoryInfo: () => Promise<NativeMemoryResponse>;
      };
    };
  };
}

interface NavigatorWithDeviceMemory extends Navigator {
  deviceMemory?: number;
}

/**
 * Android reports slightly less than the marketed RAM size because the kernel,
 * GPU, and modem carve out reserved memory (e.g. a 3 GB phone reports ~2.6-2.9 GB,
 * a 4 GB phone reports ~3.4-3.9 GB, a 6 GB phone reports ~5.2-5.9 GB).
 */
export function normalizeMarketedRamGb(rawGb: number): number {
  if (!Number.isFinite(rawGb) || rawGb <= 0) return 4;
  if (rawGb <= 2.2) return 2;
  if (rawGb <= 3.15) return 3;
  if (rawGb <= 4.5) return 4;
  if (rawGb <= 6.5) return 6;
  if (rawGb <= 8.5) return 8;
  if (rawGb <= 12.5) return 12;
  return Math.round(rawGb);
}

export function isNativeAndroidApp(): boolean {
  const cap = (window as CapacitorWindow).Capacitor;
  return Boolean(cap?.Plugins?.DeviceRam);
}

export async function detectDeviceRam(): Promise<DeviceRamInfo> {
  // 1. Prefer exact native Android ActivityManager readout inside APK
  try {
    const plugin = (window as CapacitorWindow).Capacitor?.Plugins?.DeviceRam;
    if (plugin && typeof plugin.getMemoryInfo === "function") {
      const mem = await plugin.getMemoryInfo();
      if (typeof mem.totalGb === "number" && mem.totalGb > 0) {
        return {
          tierGb: normalizeMarketedRamGb(mem.totalGb),
          rawTotalGb: mem.totalGb,
          availMb: typeof mem.availMb === "number" ? Math.round(mem.availMb) : null,
          isLowRamDevice: Boolean(mem.isLowRamDevice),
          source: "android-native"
        };
      }
    }
  } catch {
    // Fall through to browser approximation
  }

  // 2. Fallback to browser navigator.deviceMemory (Chrome / Android WebView)
  try {
    const nav = navigator as NavigatorWithDeviceMemory;
    if (typeof nav.deviceMemory === "number" && nav.deviceMemory > 0) {
      return {
        tierGb: normalizeMarketedRamGb(nav.deviceMemory),
        rawTotalGb: nav.deviceMemory,
        availMb: null,
        isLowRamDevice: nav.deviceMemory <= 3,
        source: "browser"
      };
    }
  } catch {
    // Ignore unsupported environments
  }

  // 3. Conservative safe fallback when neither API is available
  return {
    tierGb: 4,
    rawTotalGb: 4,
    availMb: null,
    isLowRamDevice: false,
    source: "estimated"
  };
}
