/**
 * Client-side video metadata & keyframe extractor.
 * Runs 100% on the user's device (browser / mobile WebView / desktop shell) using
 * `<video>` + `<canvas>`, keeping server RAM usage near zero when inspecting local files.
 */

export interface ClientVideoInfo {
  durationSecs: number;
  width: number;
  height: number;
}

export interface ClientFrame {
  timestampSecs: number;
  dhash: string;
  blob: Blob;
  width: number;
  height: number;
}

function seekVideo(video: HTMLVideoElement, timeSecs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onSeeked = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error(`Failed to seek video to ${timeSecs.toFixed(1)}s`));
    };
    const cleanup = () => {
      video.removeEventListener("seeked", onSeeked);
      video.removeEventListener("error", onError);
    };
    video.addEventListener("seeked", onSeeked);
    video.addEventListener("error", onError);
    video.currentTime = Math.max(0, Math.min(timeSecs, Math.max(0, video.duration - 0.1)));
  });
}

function loadVideo(objectUrl: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;
    const onLoaded = () => {
      video.removeEventListener("loadedmetadata", onLoaded);
      video.removeEventListener("error", onError);
      resolve(video);
    };
    const onError = () => {
      video.removeEventListener("loadedmetadata", onLoaded);
      video.removeEventListener("error", onError);
      reject(new Error("Browser could not decode this video format locally."));
    };
    video.addEventListener("loadedmetadata", onLoaded);
    video.addEventListener("error", onError);
    video.src = objectUrl;
  });
}

function computeDhashHex(ctx: CanvasRenderingContext2D, w: number, h: number): string {
  const data = ctx.getImageData(0, 0, w, h).data;
  const gray = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    gray[i] = Math.round(data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114);
  }
  let bits = "";
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const idx = y * w + x;
      bits += gray[idx] > gray[idx + 1] ? "1" : "0";
    }
  }
  let hex = "";
  for (let i = 0; i < 64; i += 4) {
    hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  }
  return hex;
}

function hammingHex(a: string, b: string): number {
  let dist = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x > 0) {
      dist += x & 1;
      x >>= 1;
    }
  }
  return dist;
}

/** Reads local video dimensions & duration directly on the client with zero upload. */
export async function probeClientVideo(file: File): Promise<ClientVideoInfo> {
  const url = URL.createObjectURL(file);
  try {
    const video = await loadVideo(url);
    return {
      durationSecs: Number.isFinite(video.duration) ? video.duration : 0,
      width: video.videoWidth || 0,
      height: video.videoHeight || 0
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Samples and deduplicates keyframes directly on the user's device as WebP/JPEG blobs.
 * Designed for instant local previews and future mobile/desktop (Tauri/Capacitor) pipelines.
 */
export async function extractClientKeyframes(
  file: File,
  options?: {
    intervalSecs?: number;
    maxFrames?: number;
    hammingThreshold?: number;
    onProgress?: (percent: number) => void;
  }
): Promise<ClientFrame[]> {
  const intervalSecs = Math.max(1, options?.intervalSecs ?? 2);
  const maxFrames = Math.max(1, options?.maxFrames ?? 40);
  const hammingThreshold = options?.hammingThreshold ?? 6;

  const url = URL.createObjectURL(file);
  try {
    const video = await loadVideo(url);
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0) {
      return [];
    }

    const outW = Math.min(1280, video.videoWidth || 1280);
    const outH = Math.round(((video.videoHeight || 720) / (video.videoWidth || 1280)) * outW);

    const frameCanvas = document.createElement("canvas");
    frameCanvas.width = outW;
    frameCanvas.height = outH;
    const frameCtx = frameCanvas.getContext("2d");

    const hashCanvas = document.createElement("canvas");
    hashCanvas.width = 9;
    hashCanvas.height = 8;
    const hashCtx = hashCanvas.getContext("2d", { willReadFrequently: true });

    if (!frameCtx || !hashCtx) {
      return [];
    }

    const totalSteps = Math.max(1, Math.floor(duration / intervalSecs));
    const results: ClientFrame[] = [];
    let prevHash: string | null = null;

    for (let step = 0; step < totalSteps && results.length < maxFrames; step++) {
      const ts = step * intervalSecs;
      await seekVideo(video, ts);
      hashCtx.drawImage(video, 0, 0, 9, 8);
      const dhash = computeDhashHex(hashCtx, 9, 8);

      if (prevHash && hammingHex(prevHash, dhash) <= hammingThreshold) {
        options?.onProgress?.(Math.round(((step + 1) / totalSteps) * 100));
        continue;
      }
      prevHash = dhash;

      frameCtx.drawImage(video, 0, 0, outW, outH);
      const blob = await new Promise<Blob | null>((resolve) =>
        frameCanvas.toBlob(resolve, "image/webp", 0.8)
      );
      if (blob) {
        results.push({ timestampSecs: ts, dhash, blob, width: outW, height: outH });
      }
      options?.onProgress?.(Math.round(((step + 1) / totalSteps) * 100));
    }

    return results;
  } finally {
    URL.revokeObjectURL(url);
  }
}
