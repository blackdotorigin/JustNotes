import {
  clearActiveLocalGenMarker,
  generateWithNativeLocalModel,
  getLocalEngineStatus,
  listLocalModels,
  saveActiveLocalGenMarker
} from "./localAi";
import { getModelTierById, type ModelTierId } from "./modelTiers";
import type { CleanOcrStats, PackDetail } from "../types";

const LOCAL_ONE_SHOT_SYSTEM_PROMPT = `You transform raw video notes + incremental OCR from a video into clean, textbook-grade English study notes.
/no_think

Return ONLY a valid JSON object with EXACTLY these 3 string keys:
{
  "notes_md": "...",
  "code_snippets_md": "...",
  "diagrams_md": "..."
}

Rules:
1. Merge incremental frames; never repeat duplicate lines or half-typed fragments.
2. Strip IDE tab bars, icons, gutter numbers, autocomplete popups, and filler text.
3. Preserve exact variable, class, function names, strings, outputs, and image paths (images/...).
4. Keep Mermaid diagrams valid (quote node labels containing parentheses/brackets).
5. Output ONLY raw JSON.`;

// Default prompt cap for mobile CPU/RAM (actual cap scales per model tier).

function formatTs(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export function buildLocalPackPrompt(
  pack: PackDetail,
  maxInputChars = 8_000
): {
  userPrompt: string;
  charsBefore: number;
  framesUsed: number;
  framesSkipped: number;
} {
  const parts: string[] = [];
  parts.push(`Title: ${pack.metadata.title}`);
  if (pack.metadata.channel) parts.push(`Channel: ${pack.metadata.channel}`);
  if (pack.metadata.source_url) parts.push(`Source: ${pack.metadata.source_url}`);
  parts.push("");

  const seen = new Set<string>();
  let framesUsed = 0;
  let framesSkipped = 0;
  let charsBefore = 0;

  const frameLines: string[] = [];
  for (const frame of pack.frames) {
    const raw = (frame.raw_ocr_text || frame.ocr_text || "").trim();
    charsBefore += raw.length;
    const dedupKey = raw.replace(/\s+/g, " ").toLowerCase();
    if (!raw || (dedupKey.length > 0 && seen.has(dedupKey))) {
      framesSkipped += 1;
      continue;
    }
    seen.add(dedupKey);
    framesUsed += 1;
    frameLines.push(
      `[${formatTs(frame.timestamp_secs)}] (${frame.kind}) ${frame.rel_path}\n${raw}`
    );
  }

  if (frameLines.length > 0) {
    parts.push("=== OCR FRAMES ===");
    parts.push(frameLines.join("\n\n"));
  } else if (pack.notes_md.trim()) {
    parts.push("=== EXISTING NOTES ===");
    parts.push(pack.notes_md);
    charsBefore = pack.notes_md.length;
  }

  let userPrompt = parts.join("\n");
  if (userPrompt.length > maxInputChars) {
    userPrompt = userPrompt.slice(0, maxInputChars) + "\n...[truncated for mobile context]";
  }

  return { userPrompt, charsBefore, framesUsed, framesSkipped };
}

function unescapeJsonStringFragment(raw: string): string {
  return raw
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\");
}

function extractStringFieldFallback(text: string, key: string): string | undefined {
  const re = new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)(?:"|$)`);
  const match = text.match(re);
  if (!match || !match[1]) return undefined;
  const decoded = unescapeJsonStringFragment(match[1]).trim();
  return decoded || undefined;
}

function parseJsonPackOutput(raw: string): {
  notes_md?: string;
  code_snippets_md?: string;
  diagrams_md?: string;
} {
  let text = raw.trim();
  // Strip <think>...</think> blocks if any model emitted them
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  if (!text) {
    throw new Error("Local model returned an empty response.");
  }

  // Strip ```json ... ``` fences
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence && fence[1] ? fence[1].trim() : text;

  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>;
      return {
        notes_md: typeof parsed.notes_md === "string" ? parsed.notes_md : undefined,
        code_snippets_md:
          typeof parsed.code_snippets_md === "string" ? parsed.code_snippets_md : undefined,
        diagrams_md: typeof parsed.diagrams_md === "string" ? parsed.diagrams_md : undefined
      };
    } catch {
      // Fall through to partial recovery below so long mobile generations are not lost.
    }
  }

  const notesFallback = extractStringFieldFallback(candidate, "notes_md");
  const codeFallback = extractStringFieldFallback(candidate, "code_snippets_md");
  const diagramsFallback = extractStringFieldFallback(candidate, "diagrams_md");
  if (notesFallback || codeFallback || diagramsFallback) {
    return {
      notes_md: notesFallback,
      code_snippets_md: codeFallback,
      diagrams_md: diagramsFallback
    };
  }

  // Last resort: if the model emitted plain Markdown instead of JSON, keep it as notes_md.
  if (!candidate.startsWith("{")) {
    return { notes_md: candidate };
  }

  throw new Error("Could not parse local model output into notes JSON.");
}

export function applyLocalGeneratedTextToPack(
  pack: PackDetail,
  rawText: string,
  modelUsed: string,
  meta?: { charsBefore?: number; framesUsed?: number; framesSkipped?: number }
): { pack: PackDetail; stats: CleanOcrStats } {
  const parsed = parseJsonPackOutput(rawText);
  const notesMd = parsed.notes_md?.trim() ? parsed.notes_md : pack.notes_md;
  const codeMd = parsed.code_snippets_md?.trim()
    ? parsed.code_snippets_md
    : pack.code_snippets_md;
  const diagramsMd = parsed.diagrams_md?.trim() ? parsed.diagrams_md : pack.diagrams_md;

  const updated: PackDetail = {
    ...pack,
    metadata: {
      ...pack.metadata,
      status: "ai_enhanced"
    },
    notes_md: notesMd,
    code_snippets_md: codeMd,
    diagrams_md: diagramsMd
  };

  const charsAfter = notesMd.length + codeMd.length + diagramsMd.length;
  const stats: CleanOcrStats = {
    frames_processed: meta?.framesUsed ?? pack.frames.length,
    frames_cleaned: meta?.framesUsed ?? pack.frames.length,
    frames_failed: 0,
    frames_skipped_unchanged: meta?.framesSkipped ?? 0,
    batches_sent: 1,
    chars_before: meta?.charsBefore ?? pack.notes_md.length,
    chars_after: charsAfter,
    model_used: modelUsed,
    notes_enhanced: true
  };

  return { pack: updated, stats };
}

export async function canRunLocalInferenceForTier(tierId: ModelTierId): Promise<boolean> {
  const status = await getLocalEngineStatus();
  if (!status.inferenceAvailable) return false;
  const tier = getModelTierById(tierId);
  const files = await listLocalModels();
  const downloaded = files[tier.fileName];
  return Boolean(downloaded && !downloaded.partial);
}

export async function cleanPackWithLocalAi(
  pack: PackDetail,
  tierId: ModelTierId
): Promise<{ pack: PackDetail; stats: CleanOcrStats }> {
  const tier = getModelTierById(tierId);
  const maxInputChars = tierId === "small" ? 5_000 : tierId === "medium" ? 8_000 : 10_000;
  const maxTokens = tierId === "small" ? 1024 : tierId === "medium" ? 1280 : 1536;
  const contextSize = tierId === "small" ? 2048 : tierId === "medium" ? 3072 : 4096;
  const { userPrompt, charsBefore, framesUsed, framesSkipped } = buildLocalPackPrompt(
    pack,
    maxInputChars
  );

  saveActiveLocalGenMarker({
    packId: pack.metadata.video_id,
    tierId,
    modelName: `${tier.modelName} (local)`,
    startedAtMs: Date.now(),
    charsBefore,
    framesUsed,
    framesSkipped
  });

  try {
    const { text, modelUsed } = await generateWithNativeLocalModel({
      tierId,
      systemPrompt: LOCAL_ONE_SHOT_SYSTEM_PROMPT,
      userPrompt,
      maxTokens,
      contextSize,
      packId: pack.metadata.video_id
    });

    const result = applyLocalGeneratedTextToPack(pack, text, modelUsed, {
      charsBefore,
      framesUsed,
      framesSkipped
    });
    clearActiveLocalGenMarker();
    return result;
  } catch (err) {
    clearActiveLocalGenMarker();
    throw err;
  }
}
