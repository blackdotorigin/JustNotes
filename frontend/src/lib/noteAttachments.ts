export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp"] as const;
export const DOCUMENT_EXTENSIONS = ["pdf", "csv", "xls", "xlsx"] as const;
export const AUDIO_EXTENSIONS = [
  "mp3",
  "m4a",
  "wav",
  "ogg",
  "oga",
  "aac",
  "flac",
  "opus",
  "webm"
] as const;
export const VIDEO_EXTENSIONS = ["mp4", "webm", "mov", "m4v", "ogv", "mkv"] as const;
export const UPLOAD_VIDEO_EXTENSIONS = ["mp4", "webm", "mkv", "mov", "m4v", "avi"] as const;
export const MARKDOWN_EXTENSIONS = ["md", "markdown"] as const;

export const ACCEPT_IMAGES =
  ".png,.jpg,.jpeg,.gif,.webp,image/png,image/jpeg,image/gif,image/webp";

export const ACCEPT_DOCUMENTS =
  ".pdf,.csv,.xls,.xlsx,application/pdf,text/csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const ACCEPT_AUDIO =
  ".mp3,.m4a,.wav,.ogg,.oga,.aac,.flac,.opus,.webm,audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/x-wav,audio/ogg,audio/aac,audio/flac,audio/opus,audio/webm";

export const ACCEPT_VIDEO =
  ".mp4,.webm,.mov,.m4v,.ogv,.mkv,video/mp4,video/webm,video/quicktime,video/x-m4v,video/ogg,video/x-matroska";

export const ACCEPT_UPLOAD_VIDEO =
  ".mp4,.webm,.mkv,.mov,.m4v,.avi,video/mp4,video/webm,video/x-matroska,video/quicktime,video/x-m4v,video/x-msvideo";

export const ACCEPT_MARKDOWN = ".md,.markdown,text/markdown";

const IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp"
]);

const DOCUMENT_MIME_TYPES = new Set([
  "application/pdf",
  "text/csv",
  "application/csv",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
]);

const AUDIO_MIME_TYPES = new Set([
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/x-m4a",
  "audio/m4a",
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/ogg",
  "audio/aac",
  "audio/flac",
  "audio/x-flac",
  "audio/opus",
  "audio/webm"
]);

const VIDEO_MIME_TYPES = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/x-m4v",
  "video/ogg",
  "video/x-matroska"
]);

export type NoteAttachmentKind = "photo" | "file" | "audio" | "video";

export function getFileExtension(file: File): string {
  const parts = file.name.split(".");
  if (parts.length < 2) return "";
  return parts.pop()?.toLowerCase() ?? "";
}

function extensionFromMime(mimeType: string): string {
  const type = mimeType.toLowerCase().split(";")[0].trim();
  if (type === "image/png") return "png";
  if (type === "image/jpeg" || type === "image/jpg") return "jpg";
  if (type === "image/webp") return "webp";
  if (type === "image/gif") return "gif";
  if (type === "application/pdf") return "pdf";
  if (type === "text/csv" || type === "application/csv") return "csv";
  if (type === "application/vnd.ms-excel") return "xls";
  if (type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") return "xlsx";
  if (type === "audio/mpeg" || type === "audio/mp3") return "mp3";
  if (type === "audio/mp4" || type === "audio/x-m4a" || type === "audio/m4a") return "m4a";
  if (type === "audio/wav" || type === "audio/x-wav" || type === "audio/wave") return "wav";
  if (type === "audio/ogg") return "ogg";
  if (type === "audio/aac") return "aac";
  if (type === "audio/flac" || type === "audio/x-flac") return "flac";
  if (type === "audio/opus") return "opus";
  if (type === "audio/webm") return "webm";
  if (type === "video/mp4") return "mp4";
  if (type === "video/webm") return "webm";
  if (type === "video/quicktime") return "mov";
  if (type === "video/x-m4v") return "m4v";
  if (type === "video/ogg") return "ogv";
  if (type === "video/x-matroska") return "mkv";
  return "";
}

export function isMarkdownFile(file: File): boolean {
  const ext = getFileExtension(file);
  if ((MARKDOWN_EXTENSIONS as readonly string[]).includes(ext)) return true;
  const mime = file.type.toLowerCase().split(";")[0].trim();
  return mime === "text/markdown" || mime === "text/x-markdown";
}

export function classifyNoteFile(file: File): NoteAttachmentKind | null {
  const ext = getFileExtension(file);
  const mime = file.type.toLowerCase().split(";")[0].trim();

  if (
    (IMAGE_EXTENSIONS as readonly string[]).includes(ext) ||
    IMAGE_MIME_TYPES.has(mime)
  ) {
    return "photo";
  }

  if (
    (DOCUMENT_EXTENSIONS as readonly string[]).includes(ext) ||
    DOCUMENT_MIME_TYPES.has(mime)
  ) {
    return "file";
  }

  // Check audio MIME before video extension so audio/webm stays audio.
  if (AUDIO_MIME_TYPES.has(mime)) {
    return "audio";
  }

  if (
    (VIDEO_EXTENSIONS as readonly string[]).includes(ext) ||
    VIDEO_MIME_TYPES.has(mime)
  ) {
    return "video";
  }

  if ((AUDIO_EXTENSIONS as readonly string[]).includes(ext)) {
    return "audio";
  }

  return null;
}

function buildTimestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** Ensures pasted screenshots/blobs always get a readable, unique filename. */
export function ensureFriendlyFilename(
  file: File,
  index = 0,
  prefix = "pasted"
): File {
  const rawName = file.name.trim();
  const isGeneric =
    !rawName ||
    /^image\.(png|jpe?g|webp|gif)$/i.test(rawName) ||
    /^blob$/i.test(rawName);
  if (!isGeneric) return file;

  const ext = getFileExtension(file) || extensionFromMime(file.type) || "png";
  const mime = file.type || (ext === "jpg" ? "image/jpeg" : `image/${ext}`);
  const isImage = mime.startsWith("image/");
  const label = isImage && prefix === "pasted" ? "screenshot" : prefix;
  const suffix = index > 0 ? `-${index + 1}` : "";
  const nextName = `${label}-${buildTimestamp()}${suffix}.${ext}`;
  return new File([file], nextName, {
    type: mime,
    lastModified: file.lastModified || Date.now()
  });
}

function fileDedupeKey(file: File): string {
  return `${file.name}|${file.type}|${file.size}`;
}

/**
 * Extracts image/media/document files from a DOM `paste` event.
 * Returns an empty array for plain-text pastes (so normal text paste works untouched).
 */
export function extractClipboardFiles(data: DataTransfer | null): File[] {
  if (!data) return [];

  const collected: File[] = [];
  const seen = new Set<string>();

  const pushUnique = (file: File | null) => {
    if (!file || file.size === 0) return;
    const key = fileDedupeKey(file);
    if (seen.has(key)) return;
    seen.add(key);
    collected.push(file);
  };

  const plainText = data.getData("text/plain").trim();

  if (data.items && data.items.length > 0) {
    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i];
      if (item.kind === "file") {
        pushUnique(item.getAsFile());
      }
    }
  }

  if (data.files && data.files.length > 0) {
    for (let i = 0; i < data.files.length; i++) {
      pushUnique(data.files[i]);
    }
  }

  if (collected.length === 0) return [];

  // When copying cells from Excel/Sheets/Docs, apps often attach an image preview
  // alongside the real plain text. Keep normal text paste in that case.
  const onlyImages = collected.every((f) => f.type.toLowerCase().startsWith("image/"));
  const hasRealHtml = Boolean(data.getData("text/html").trim());
  const looksLikeCopiedFile = collected.some(
    (f) => f.name.trim() !== "" && !/^image\.(png|jpe?g|webp|gif)$/i.test(f.name.trim())
  );
  if (onlyImages && plainText && hasRealHtml && !looksLikeCopiedFile) {
    return [];
  }

  return collected.map((file, idx) => ensureFriendlyFilename(file, idx, "pasted"));
}

/** Checks if a drag DataTransfer carries OS files (not internal block drag). */
export function isFileDragEvent(data: DataTransfer | null): boolean {
  if (!data) return false;
  return Array.from(data.types).includes("Files");
}

/**
 * Reads images/files (or fallback plain text) via the Async Clipboard API.
 * Used by the explicit "Paste" button on desktop and mobile.
 */
export async function readFromClipboardApi(): Promise<{
  files: File[];
  text: string;
  unsupported?: boolean;
}> {
  const clip = navigator.clipboard;
  if (!clip) {
    return { files: [], text: "", unsupported: true };
  }

  const files: File[] = [];
  let text = "";

  if (typeof clip.read === "function") {
    try {
      const items = await clip.read();
      let fileIdx = 0;
      for (const item of items) {
        const preferredImageType = item.types.find((t) =>
          IMAGE_MIME_TYPES.has(t.toLowerCase().split(";")[0].trim())
        );
        const preferredOtherType = item.types.find((t) => {
          const base = t.toLowerCase().split(";")[0].trim();
          return (
            DOCUMENT_MIME_TYPES.has(base) ||
            AUDIO_MIME_TYPES.has(base) ||
            VIDEO_MIME_TYPES.has(base)
          );
        });
        const mediaType = preferredImageType ?? preferredOtherType;
        if (mediaType) {
          const blob = await item.getType(mediaType);
          if (blob.size > 0) {
            const ext = extensionFromMime(mediaType) || "png";
            const rawFile = new File([blob], `image.${ext}`, { type: mediaType });
            files.push(ensureFriendlyFilename(rawFile, fileIdx++, "pasted"));
          }
          continue;
        }
        if (!text && item.types.includes("text/plain")) {
          const blob = await item.getType("text/plain");
          text = await blob.text();
        }
      }
      if (files.length > 0 || text) {
        return { files, text };
      }
    } catch {
      // Fall through to readText() when clipboard.read() is blocked or empty.
    }
  }

  if (typeof clip.readText === "function") {
    text = await clip.readText();
    return { files: [], text };
  }

  return { files: [], text: "", unsupported: true };
}
