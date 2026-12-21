import {
  generateWithNativeLocalModel,
  getLocalEngineStatus,
  listLocalModels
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

const MAX_LOCAL_INPUT_CHARS = 18_000;

function formatTs(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export function buildLocalPackPrompt(pack: PackDetail): {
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
  if (userPrompt.length > MAX_LOCAL_INPUT_CHARS) {
    userPrompt = userPrompt.slice(0, MAX_LOCAL_INPUT_CHARS) + "\n...[truncated for mobile context]";
  }

  return { userPrompt, charsBefore, framesUsed, framesSkipped };
}

function parseJsonPackOutput(raw: string): {
  notes_md?: string;
  code_snippets_md?: string;
  diagrams_md?: string;
} {
  let text = raw.trim();
  // Strip <think>...</think> blocks if any model emitted them
  text = text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  // Strip ```json ... ``` fences
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence && fence[1]) {
    text = fence[1].trim();
  }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    text = text.slice(start, end + 1);
  }
  const parsed = JSON.parse(text) as Record<string, unknown>;
  return {
    notes_md: typeof parsed.notes_md === "string" ? parsed.notes_md : undefined,
    code_snippets_md:
      typeof parsed.code_snippets_md === "string" ? parsed.code_snippets_md : undefined,
    diagrams_md: typeof parsed.diagrams_md === "string" ? parsed.diagrams_md : undefined
  };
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
  const { userPrompt, charsBefore, framesUsed, framesSkipped } = buildLocalPackPrompt(pack);
  const { text, modelUsed } = await generateWithNativeLocalModel({
    tierId,
    systemPrompt: LOCAL_ONE_SHOT_SYSTEM_PROMPT,
    userPrompt,
    maxTokens: 1536,
    contextSize: tierId === "small" ? 3072 : 4096
  });

  const parsed = parseJsonPackOutput(text);
  const notesMd = parsed.notes_md?.trim() ? parsed.notes_md : pack.notes_md;
  const codeMd = parsed.code_snippets_md?.trim()
    ? parsed.code_snippets_md
    : pack.code_snippets_md;
  const diagramsMd = parsed.diagrams_md?.trim() ? parsed.diagrams_md : pack.diagrams_md;

  const updated: PackDetail = {
    ...pack,
    notes_md: notesMd,
    code_snippets_md: codeMd,
    diagrams_md: diagramsMd
  };

  const charsAfter = notesMd.length + codeMd.length + diagramsMd.length;
  const stats: CleanOcrStats = {
    frames_processed: framesUsed,
    frames_cleaned: framesUsed,
    frames_failed: 0,
    frames_skipped_unchanged: framesSkipped,
    batches_sent: 1,
    chars_before: charsBefore,
    chars_after: charsAfter,
    model_used: modelUsed,
    notes_enhanced: true
  };

  return { pack: updated, stats };
}
