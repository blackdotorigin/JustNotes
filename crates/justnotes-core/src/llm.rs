use crate::model::{FrameInfo, FrameKind, TranscriptCue, VideoMetadata};
use crate::transcript::{format_timestamp, group_cues_into_blocks, youtube_timestamp_url};
use anyhow::{anyhow, Context, Result};
use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::Duration;

const BATCH_SIZE: usize = 8;
const MAX_COVERED_CONTEXT_LINES: usize = 30;
const BATCH_TIMEOUT_SECS: u64 = 45;
const ONE_SHOT_TIMEOUT_SECS: u64 = 120;
const MAX_ONE_SHOT_INPUT_CHARS: usize = 110_000;
const MAX_RETRY_ATTEMPTS: usize = 2;

/// User-supplied OpenAI-compatible AI configuration for note generation & OCR cleanup.
/// Supports Gemini (`/v1beta/openai`), Groq, OpenRouter, OpenAI, and local Ollama / llama.cpp.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiConfig {
    /// Display preset name (e.g. "gemini", "groq", "openrouter", "ollama", "openai", "custom").
    #[serde(default = "default_provider")]
    pub provider: String,
    /// OpenAI-compatible base URL (without `/chat/completions` suffix).
    pub base_url: String,
    /// Optional model identifier. Leave empty or "auto" to auto-detect from `/models`.
    #[serde(default)]
    pub model: String,
    /// Optional API key (not required for local Ollama / llama.cpp).
    #[serde(default)]
    pub api_key: String,
    /// Automatically generate clean notes using AI after video processing completes.
    #[serde(default = "default_true")]
    pub auto_clean_on_import: bool,
}

fn default_provider() -> String {
    "gemini".to_string()
}

fn default_true() -> bool {
    true
}

impl Default for AiConfig {
    fn default() -> Self {
        Self {
            provider: "gemini".to_string(),
            base_url: "https://generativelanguage.googleapis.com/v1beta/openai".to_string(),
            model: String::new(),
            api_key: String::new(),
            auto_clean_on_import: true,
        }
    }
}

impl AiConfig {
    pub fn normalized_base_url(&self) -> String {
        let base = self.base_url.trim().trim_end_matches('/');
        if let Some(stripped) = base.strip_suffix("/chat/completions") {
            stripped.trim_end_matches('/').to_string()
        } else if let Some(stripped) = base.strip_suffix("/models") {
            stripped.trim_end_matches('/').to_string()
        } else {
            base.to_string()
        }
    }

    pub fn endpoint_url(&self) -> String {
        format!("{}/chat/completions", self.normalized_base_url())
    }

    pub fn models_url(&self) -> String {
        format!("{}/models", self.normalized_base_url())
    }

    pub fn is_local(&self) -> bool {
        let b = self.base_url.to_ascii_lowercase();
        b.contains("127.0.0.1") || b.contains("localhost") || b.contains("0.0.0.0")
    }

    pub fn is_configured(&self) -> bool {
        !self.base_url.trim().is_empty() && (self.is_local() || !self.api_key.trim().is_empty())
    }

    pub fn wants_auto_model(&self) -> bool {
        let m = self.model.trim();
        m.is_empty() || m.eq_ignore_ascii_case("auto")
    }

    pub fn masked_key(&self) -> String {
        let k = self.api_key.trim();
        if k.is_empty() {
            return String::new();
        }
        if k.len() <= 8 {
            return "****".to_string();
        }
        let tail = &k[k.len() - 4..];
        format!("{}...{tail}", &k[..4])
    }
}

/// Summary returned after running AI note generation / OCR cleanup on a study pack.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CleanOcrStats {
    pub frames_processed: usize,
    pub frames_cleaned: usize,
    pub frames_failed: usize,
    #[serde(default)]
    pub frames_skipped_unchanged: usize,
    #[serde(default)]
    pub batches_sent: usize,
    pub chars_before: usize,
    pub chars_after: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_used: Option<String>,
    #[serde(default)]
    pub notes_enhanced: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

/// Clean textbook-quality artifacts generated in ONE single AI request.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnhancedPackOutput {
    pub notes_md: String,
    pub code_snippets_md: String,
    pub diagrams_md: String,
    pub model_used: String,
    pub chars_in: usize,
    pub chars_out: usize,
    pub frames_processed: usize,
    pub frames_skipped_unchanged: usize,
}

const ONE_SHOT_NOTES_PROMPT: &str = "\
You transform raw video transcript + incremental Tesseract OCR from a video into clean, textbook-grade English study notes.

Return ONLY a valid JSON object with EXACTLY these 3 string keys:
{
  \"notes_md\": \"...\",
  \"code_snippets_md\": \"...\",
  \"diagrams_md\": \"...\"
}

Core Rules:
1. INCREMENTAL FRAMES: Consecutive frames are incremental by line (speaker types new code, scrolls, or opens a popup). Merge incremental steps into cohesive explanations and clean complete code — NEVER repeat the same line or half-typed fragment twice.
2. REMOVE ALL RUBBISH: Completely strip IDE tab bars ('main.py x'), window icons/glyphs (© ® @ Bo GN), gutter line numbers, usage badges ('1 usage', '2 usages'), autocomplete popups ('builtins', 'Press to insert', 'Next Tip'), filler words ('um', 'uh', 'so yeah', 'like and subscribe'), and unpunctuated run-on transcript text.
3. STAY GROUNDED: Fix obvious OCR typos using surrounding context, but NEVER invent topics, functions, or facts not supported by the video evidence. Preserve exact variable, class, function names, strings, and outputs.
4. ALWAYS write in clear, concise, well-formatted **English** Markdown.
5. Preserve exact image relative paths (`images/...`) provided in the input whenever embedding a screenshot. Never invent image paths.

Section Requirements:
- `notes_md`: Polished textbook-style notes organized by chapter/topic headings. Include:
  * Short title + brief overview + key takeaways bullet list at the top
  * Clear explanations, bullet points, bold key terms, concise inline code blocks, and comparison tables where useful
  * Helpful `[MM:SS]` timestamp references (markdown link if a source URL is provided, plain `[MM:SS]` for uploaded local videos)
  * Embed ONLY the most useful screenshots naturally (do NOT dump raw OCR blocks or raw transcript lines)
- `code_snippets_md`: Clean, properly indented, syntax-highlighted fenced code blocks (e.g. ```python, ```java, ```js) grouped logically:
  * Assemble incremental frames into meaningful working stages — NO 1-line incomplete fragments like `smeg: Microwave =`
  * Include a **Final Complete Code** section when the video builds a program step by step
  * Add a brief 1-line note explaining each block and include only key reference screenshot(s)
- `diagrams_md`: Clean visual guide referencing real diagram/whiteboard/slide/table screenshots:
  * Add clean captions and concise structured takeaways
  * Include a valid Mermaid diagram (`flowchart TD` or `classDiagram`) when it accurately captures the structure/flow (quote node labels containing special characters like parentheses/brackets)
  * If there are no diagram/slide frames, provide a concise Mermaid overview of the concepts taught in the video.

Output ONLY the raw JSON object — no commentary outside JSON.";

const SINGLE_SYSTEM_PROMPT: &str = "\
You clean raw Tesseract OCR extracted from a programming/educational video screenshot.
IMPORTANT — Incremental Frame Rule:
- Consecutive frames are INCREMENTAL by line. If ALREADY_COVERED lines are provided, do NOT repeat or re-output them unless a line materially changed.
- Focus ONLY on the new or changed lines. If nothing new remains after removing duplicates and UI noise, output an empty string.
Cleanup Rules:
1. Remove IDE/UI chrome: tab bars, window icons/glyphs, line numbers, gutter symbols, usage badges, autocomplete popups, and trailing junk.
2. Fix obvious OCR symbol/character misreads.
3. Use nearby narration ONLY to resolve OCR typos — NEVER invent new code.
4. Preserve exact indentation, variable names, strings, and terminal/program output.
5. Output ONLY the cleaned text with no markdown fences and no commentary.";

const BATCH_SYSTEM_PROMPT: &str = "\
You clean raw Tesseract OCR extracted from consecutive frames of a programming/educational video.
Consecutive frames are INCREMENTAL by line. Focus ONLY on new or changed lines and never repeat ALREADY_COVERED lines.
Return ONLY a valid JSON object mapping each frame_id string to its cleaned new/changed text string (use \"\" if nothing new).";

#[derive(Debug, Clone)]
struct HttpErrorInfo {
    status: Option<StatusCode>,
    message: String,
    retryable_body: bool,
}

impl HttpErrorInfo {
    fn is_retryable(&self) -> bool {
        self.retryable_body
            || matches!(
                self.status,
                Some(
                    StatusCode::TOO_MANY_REQUESTS
                        | StatusCode::SERVICE_UNAVAILABLE
                        | StatusCode::BAD_GATEWAY
                        | StatusCode::GATEWAY_TIMEOUT
                )
            )
    }

    fn should_try_model_fallback(&self) -> bool {
        self.retryable_body
            || matches!(self.status, Some(StatusCode::NOT_FOUND | StatusCode::BAD_REQUEST))
            || self.message.contains("Timed out")
    }
}

fn build_client(timeout_secs: u64) -> Result<Client> {
    Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .context("Failed to initialize HTTP client")
}

/// Fetches available model IDs from `{base_url}/models`.
pub async fn list_models(client: &Client, config: &AiConfig) -> Result<Vec<String>> {
    if config.base_url.trim().is_empty() {
        return Err(anyhow!("AI base_url is required"));
    }
    let url = config.models_url();
    let mut req = client.get(&url);
    let key = config.api_key.trim();
    if !key.is_empty() {
        req = req.bearer_auth(key);
    }

    let resp = req
        .send()
        .await
        .with_context(|| format!("Failed to fetch models from {url}"))?;
    let status = resp.status();
    let body_text = resp
        .text()
        .await
        .with_context(|| format!("Failed to read response body from {url} (HTTP {status})"))?;
    if !status.is_success() {
        let detail: String = body_text.chars().take(240).collect();
        return Err(anyhow!("Model discovery returned HTTP {status}: {detail}"));
    }

    let parsed: Value =
        serde_json::from_str(&body_text).context("Invalid JSON from /models endpoint")?;
    let mut ids = Vec::new();
    if let Some(arr) = parsed["data"].as_array() {
        for item in arr {
            if let Some(id) = item["id"].as_str() {
                let clean = id.strip_prefix("models/").unwrap_or(id).trim();
                if !clean.is_empty() {
                    ids.push(clean.to_string());
                }
            }
        }
    }
    Ok(ids)
}

fn is_chat_capable_model(id: &str) -> bool {
    let low = id.to_ascii_lowercase();
    const EXCLUDE: &[&str] = &[
        "tts",
        "image",
        "nano-banana",
        "embedding",
        "aqa",
        "live",
        "audio",
        "transcribe",
        "robotics",
        "computer-use",
        "lyria",
        "genie",
        "deep-research",
        "antigravity",
        "decision",
        "whisper",
        "dall-e",
        "moderation",
        "rerank",
        "bge",
        "vision-preview",
        "realtime",
        "search",
        "sora",
    ];
    !EXCLUDE.iter().any(|bad| low.contains(bad))
}

/// Picks the best fast text/chat model from a provider's `/models` list.
pub fn pick_best_model(models: &[String], provider: &str, base_url: &str) -> Option<String> {
    let candidates: Vec<&String> = models.iter().filter(|m| is_chat_capable_model(m)).collect();
    if candidates.is_empty() {
        return models.first().cloned();
    }

    let p = provider.to_ascii_lowercase();
    let url = base_url.to_ascii_lowercase();

    let preferred: &[&str] = if p == "gemini" || url.contains("googleapis") {
        &[
            "gemini-3.5-flash-lite",
            "gemini-3.1-flash-lite",
            "gemini-flash-lite-latest",
            "gemini-3.5-flash",
            "gemini-3.6-flash",
            "gemini-flash-latest",
            "gemini-2.5-flash-lite",
            "gemini-2.5-flash",
            "gemma-4-26b",
            "gemma-4-31b",
        ]
    } else if p == "groq" || url.contains("groq.com") {
        &[
            "llama-3.3-70b-versatile",
            "llama-3.1-8b-instant",
            "qwen",
            "gemma2",
        ]
    } else if p == "openai" || url.contains("api.openai.com") {
        &[
            "gpt-4.1-mini",
            "gpt-4o-mini",
            "gpt-5-mini",
            "gpt-4.1",
            "gpt-4o",
        ]
    } else if p == "openrouter" || url.contains("openrouter.ai") {
        let free_only: Vec<&String> = candidates
            .iter()
            .copied()
            .filter(|m| {
                let low = m.to_ascii_lowercase();
                low == "openrouter/free" || low.ends_with(":free")
            })
            .collect();
        let pool = if free_only.is_empty() {
            candidates
        } else {
            free_only
        };
        for pref in [
            "openrouter/free",
            "llama-3.3-70b-instruct:free",
            "gemini",
            "qwen",
            ":free",
        ] {
            if let Some(found) = pool.iter().find(|m| m.eq_ignore_ascii_case(pref)) {
                return Some((*found).clone());
            }
        }
        for pref in ["gemini", "qwen", "llama", ":free"] {
            if let Some(found) = pool
                .iter()
                .find(|m| m.to_ascii_lowercase().contains(pref))
            {
                return Some((*found).clone());
            }
        }
        return pool.first().map(|s| (*s).clone());
    } else {
        &["flash-lite", "flash", "mini", "instruct", "qwen", "llama", "gemma"]
    };

    for pref in preferred {
        if let Some(found) = candidates
            .iter()
            .find(|m| m.eq_ignore_ascii_case(pref))
        {
            return Some((*found).clone());
        }
    }
    for pref in preferred {
        if let Some(found) = candidates
            .iter()
            .find(|m| m.to_ascii_lowercase().contains(pref))
        {
            return Some((*found).clone());
        }
    }

    candidates.first().map(|s| (*s).clone())
}

/// Resolves the model to use: keeps explicit model if provided, otherwise auto-detects via `/models`.
pub async fn resolve_model(client: &Client, config: &AiConfig) -> Result<String> {
    if !config.wants_auto_model() {
        return Ok(config.model.trim().to_string());
    }
    let models = list_models(client, config).await?;
    pick_best_model(&models, &config.provider, &config.base_url)
        .ok_or_else(|| anyhow!("No usable chat model found at {}", config.models_url()))
}

/// Explicitly detects the best available model from the configured endpoint.
pub async fn detect_model(config: &AiConfig) -> Result<(String, Vec<String>)> {
    let client = build_client(20)?;
    let models = list_models(&client, config).await?;
    let chat_models: Vec<String> = models
        .iter()
        .filter(|m| is_chat_capable_model(m))
        .take(25)
        .cloned()
        .collect();
    let best = pick_best_model(&models, &config.provider, &config.base_url)
        .ok_or_else(|| anyhow!("No usable chat model found at {}", config.models_url()))?;
    Ok((best, chat_models))
}

async fn chat_completion_raw(
    client: &Client,
    config: &AiConfig,
    model: &str,
    system: &str,
    user: &str,
    max_tokens: u32,
) -> std::result::Result<String, HttpErrorInfo> {
    if config.base_url.trim().is_empty() || model.trim().is_empty() {
        return Err(HttpErrorInfo {
            status: Some(StatusCode::BAD_REQUEST),
            message: "AI base_url and model are required".to_string(),
            retryable_body: false,
        });
    }

    let url = config.endpoint_url();
    let payload = json!({
        "model": model.trim(),
        "messages": [
            { "role": "system", "content": system },
            { "role": "user", "content": user }
        ],
        "temperature": 0.15,
        "max_tokens": max_tokens
    });

    let mut req = client.post(&url).json(&payload);
    let key = config.api_key.trim();
    if !key.is_empty() {
        req = req.bearer_auth(key);
    }

    let resp = req.send().await.map_err(|e| HttpErrorInfo {
        status: e.status(),
        retryable_body: e.is_timeout() || e.is_connect(),
        message: if e.is_timeout() {
            format!("Timed out waiting for model '{}' at {url}", model.trim())
        } else {
            format!("Failed to reach AI endpoint at {url}: {e}")
        },
    })?;

    let status = resp.status();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("unknown")
        .to_string();
    let body_text = resp.text().await.map_err(|e| HttpErrorInfo {
        status: Some(status),
        retryable_body: true,
        message: if e.is_timeout() {
            format!(
                "Timed out reading response body from model '{}' at {url} (HTTP {status})",
                model.trim()
            )
        } else {
            format!(
                "Connection interrupted while reading AI response from model '{}' (HTTP {status}): {e}",
                model.trim()
            )
        },
    })?;
    if !status.is_success() {
        let detail: String = body_text.chars().take(280).collect();
        return Err(HttpErrorInfo {
            status: Some(status),
            retryable_body: false,
            message: format!("AI endpoint returned HTTP {status}: {detail}"),
        });
    }

    let trimmed_body = body_text.trim();
    if trimmed_body.is_empty() {
        return Err(HttpErrorInfo {
            status: Some(status),
            retryable_body: true,
            message: format!(
                "AI endpoint returned an empty response body (HTTP {status}, content-type={content_type}) for model '{}'",
                model.trim()
            ),
        });
    }

    let parsed: Value = serde_json::from_str(trimmed_body).map_err(|e| {
        let snippet: String = trimmed_body.chars().take(240).collect();
        HttpErrorInfo {
            status: Some(status),
            retryable_body: true,
            message: format!(
                "Invalid JSON response from AI endpoint (HTTP {status}, content-type={content_type}): {e} — body: {snippet}"
            ),
        }
    })?;
    if let Some(err_val) = parsed.get("error") {
        let err_msg = err_val["message"]
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| err_val.to_string());
        let err_code = err_val["code"].as_u64().and_then(|c| StatusCode::from_u16(c as u16).ok());
        return Err(HttpErrorInfo {
            status: err_code.or(Some(status)),
            retryable_body: true,
            message: format!("AI provider error from model '{}': {err_msg}", model.trim()),
        });
    }
    let message = &parsed["choices"][0]["message"];
    let content = extract_message_content(message).ok_or_else(|| {
        let finish_reason = parsed["choices"][0]["finish_reason"]
            .as_str()
            .unwrap_or("unknown");
        let snippet: String = trimmed_body.chars().take(240).collect();
        HttpErrorInfo {
            status: Some(status),
            retryable_body: true,
            message: format!(
                "Missing choices[0].message.content in AI response (finish_reason={finish_reason}): {snippet}"
            ),
        }
    })?;

    Ok(strip_code_fences(content.trim()))
}

async fn chat_completion_smart(
    client: &Client,
    config: &AiConfig,
    system: &str,
    user: &str,
    max_tokens: u32,
) -> Result<(String, String)> {
    let mut model = resolve_model(client, config).await?;
    let mut attempted_fallback = false;
    let mut retries = 0usize;

    loop {
        match chat_completion_raw(client, config, &model, system, user, max_tokens).await {
            Ok(out) => return Ok((out, model)),
            Err(err) => {
                if retries < MAX_RETRY_ATTEMPTS && err.is_retryable() {
                    let backoff_secs = if retries == 0 { 2 } else { 5 };
                    tokio::time::sleep(Duration::from_secs(backoff_secs)).await;
                    retries += 1;
                    continue;
                }
                // If an explicitly saved model is deprecated (404), invalid (400), or hangs,
                // automatically fall back to the best available chat model from `/models`.
                if !attempted_fallback && err.should_try_model_fallback() {
                    attempted_fallback = true;
                    if let Ok(models) = list_models(client, config).await {
                        if let Some(best) =
                            pick_best_model(&models, &config.provider, &config.base_url)
                        {
                            if best != model {
                                model = best;
                                retries = 0;
                                continue;
                            }
                        }
                    }
                }
                return Err(anyhow!(err.message));
            }
        }
    }
}

fn extract_message_content(message: &Value) -> Option<String> {
    if let Some(s) = message["content"].as_str() {
        if !s.is_empty() {
            return Some(s.to_string());
        }
    }
    if let Some(parts) = message["content"].as_array() {
        let joined: String = parts
            .iter()
            .filter_map(|p| p["text"].as_str())
            .collect::<Vec<_>>()
            .join("");
        if !joined.is_empty() {
            return Some(joined);
        }
    }
    None
}

/// Removes accidental surrounding ```lang ... ``` fences if a model still wraps output.
pub fn strip_code_fences(raw: &str) -> String {
    let trimmed = raw.trim();
    if !trimmed.starts_with("```") {
        return trimmed.to_string();
    }
    let mut lines: Vec<&str> = trimmed.lines().collect();
    if lines.len() >= 2 && lines.last().map(|l| l.trim() == "```").unwrap_or(false) {
        lines.remove(0);
        lines.pop();
        return lines.join("\n").trim().to_string();
    }
    trimmed.to_string()
}

/// Normalizes an OCR line for incremental duplicate detection across consecutive frames.
pub fn normalize_ocr_line(line: &str) -> String {
    let trimmed = line.trim();
    let without_gutter = trimmed.trim_start_matches(|c: char| {
        c.is_ascii_digit() || matches!(c, ' ' | '|' | '>' | '°' | '•' | '~')
    });
    without_gutter
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

/// Splits a frame's OCR lines into `(delta_lines, omitted_count)` relative to `seen_lines`.
pub fn compute_incremental_delta(raw: &str, seen_lines: &HashSet<String>) -> (Vec<String>, usize) {
    let mut delta = Vec::new();
    let mut omitted = 0usize;
    let mut local_seen = HashSet::new();

    for line in raw.lines() {
        let cleaned = line.trim_end();
        if cleaned.trim().is_empty() {
            continue;
        }
        let norm = normalize_ocr_line(cleaned);
        if norm.len() >= 4 && seen_lines.contains(&norm) {
            omitted += 1;
            continue;
        }
        if norm.len() >= 4 && !local_seen.insert(norm) {
            omitted += 1;
            continue;
        }
        delta.push(cleaned.to_string());
    }

    (delta, omitted)
}

fn record_seen_lines(raw: &str, seen_lines: &mut HashSet<String>) {
    for line in raw.lines() {
        let norm = normalize_ocr_line(line);
        if norm.len() >= 4 {
            seen_lines.insert(norm);
        }
    }
}

/// Parses a JSON object mapping `frame_id -> cleaned text`, tolerating surrounding fences/prose.
pub fn parse_batch_json_response(raw: &str) -> Result<HashMap<String, String>> {
    let unfenced = strip_code_fences(raw);
    let candidate = extract_json_object(&unfenced)?;

    let value: Value = serde_json::from_str(candidate)
        .context("Failed to parse JSON object returned by AI")?;
    let obj = value
        .as_object()
        .ok_or_else(|| anyhow!("Expected JSON object"))?;

    let mut out = HashMap::new();
    for (k, v) in obj {
        let text = match v {
            Value::String(s) => strip_code_fences(s).trim_end().to_string(),
            Value::Null => String::new(),
            other => other.to_string(),
        };
        out.insert(k.clone(), text);
    }
    Ok(out)
}

fn extract_json_object(raw: &str) -> Result<&str> {
    let trimmed = raw.trim();
    if trimmed.starts_with('{') && trimmed.ends_with('}') {
        return Ok(trimmed);
    }
    if let (Some(start), Some(end)) = (trimmed.find('{'), trimmed.rfind('}')) {
        if end >= start {
            return Ok(&trimmed[start..=end]);
        }
    }
    Err(anyhow!("AI response did not contain a JSON object"))
}

/// Parses the single-request enhanced study pack JSON (`notes_md`, `code_snippets_md`, `diagrams_md`).
pub fn parse_enhanced_pack_json(raw: &str) -> Result<(String, String, String)> {
    let unfenced = strip_code_fences(raw);
    let candidate = extract_json_object(&unfenced)?;
    let parsed: Value = serde_json::from_str(candidate)
        .context("Failed to parse JSON returned by one-shot notes generation")?;

    let notes_md = parsed["notes_md"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("AI response missing non-empty `notes_md` field"))?
        .to_string();
    let code_snippets_md = parsed["code_snippets_md"]
        .as_str()
        .map(str::trim)
        .unwrap_or("_No code snippets extracted from this video._")
        .to_string();
    let diagrams_md = parsed["diagrams_md"]
        .as_str()
        .map(str::trim)
        .unwrap_or("_No diagrams or slides detected in this video._")
        .to_string();

    Ok((notes_md, code_snippets_md, diagrams_md))
}

fn frame_kind_label(kind: FrameKind) -> &'static str {
    match kind {
        FrameKind::Code => "code",
        FrameKind::Diagram => "diagram",
        FrameKind::Whiteboard => "whiteboard",
        FrameKind::Table => "table",
        FrameKind::Slide => "slide",
        FrameKind::LowValue => "frame",
    }
}

/// Sends a lightweight ping (with auto model detection/fallback) to confirm endpoint & API key work.
pub async fn test_connection(config: &AiConfig) -> Result<(String, String)> {
    let client = build_client(25)?;
    chat_completion_smart(
        &client,
        config,
        "You are a connectivity test.",
        "Reply with just: OK",
        // Thinking models count reasoning tokens against max_tokens; 16 gets exhausted before output.
        512,
    )
    .await
}

/// Builds a single compact prompt containing metadata, incrementally deduplicated OCR frames,
/// and grouped transcript segments so the entire video is processed in ONE LLM call.
pub fn build_one_shot_prompt(
    metadata: &VideoMetadata,
    cues: &[TranscriptCue],
    frames: &[FrameInfo],
) -> (String, usize, usize) {
    let mut out = String::new();
    let has_web_source = metadata.source_url.starts_with("http://")
        || metadata.source_url.starts_with("https://");

    out.push_str(&format!("# Video Info\nTitle: {}\n", metadata.title));
    if let Some(ch) = &metadata.channel {
        out.push_str(&format!("Channel/Author: {ch}\n"));
    }
    out.push_str(&format!(
        "Duration: {}\n",
        format_timestamp(metadata.duration_secs)
    ));
    if has_web_source {
        out.push_str(&format!("Source URL: {}\n", metadata.source_url));
    } else {
        out.push_str("Source: Uploaded local video file (use plain [MM:SS] timestamps, no external links)\n");
    }
    if !metadata.chapters.is_empty() {
        out.push_str("Chapters:\n");
        for ch in &metadata.chapters {
            out.push_str(&format!(
                "- [{}] {}\n",
                format_timestamp(ch.start_secs),
                ch.title
            ));
        }
    }

    // 1. Incrementally deduplicated OCR from captured frames.
    out.push_str("\n# Captured Visual Frames (Incremental OCR — exact duplicate lines already removed)\n");
    let mut current_chapter: Option<String> = None;
    let mut seen_lines: HashSet<String> = HashSet::new();
    let mut frames_processed = 0usize;
    let mut frames_skipped = 0usize;

    for f in frames {
        let baseline = f.raw_ocr_text.as_deref().unwrap_or(&f.ocr_text);
        if baseline.trim().is_empty() {
            continue;
        }
        frames_processed += 1;

        let ch_key = f
            .chapter_title
            .clone()
            .unwrap_or_else(|| "General".to_string());
        if current_chapter.as_deref() != Some(ch_key.as_str()) {
            current_chapter = Some(ch_key.clone());
            seen_lines.clear();
            out.push_str(&format!("\n## Chapter: {ch_key}\n"));
        }

        let (delta_lines, omitted) = compute_incremental_delta(baseline, &seen_lines);
        record_seen_lines(baseline, &mut seen_lines);

        let ts = format_timestamp(f.timestamp_secs);
        let ts_ref = if has_web_source {
            format!("[{ts}]({})", youtube_timestamp_url(&metadata.source_url, f.timestamp_secs))
        } else {
            format!("[{ts}]")
        };

        if delta_lines.is_empty() && omitted > 0 {
            frames_skipped += 1;
            continue;
        }

        out.push_str(&format!(
            "\n### {} {} | type={} | image=`{}`",
            f.id,
            ts_ref,
            frame_kind_label(f.kind),
            f.rel_path
        ));
        if omitted > 0 {
            out.push_str(&format!(" | ({omitted} repeated line(s) omitted)"));
        }
        out.push('\n');
        out.push_str(&delta_lines.join("\n"));
        out.push('\n');
    }

    // 2. Compact grouped transcript (optional — uploaded videos may have no captions).
    if !cues.is_empty() {
        out.push_str("\n# Transcript (grouped by ~40s blocks)\n");
        let cue_refs: Vec<&TranscriptCue> = cues.iter().collect();
        let blocks = group_cues_into_blocks(&cue_refs, 40.0);
        for (ts_secs, text, _) in blocks {
            if out.len() >= MAX_ONE_SHOT_INPUT_CHARS {
                out.push_str("\n[Transcript truncated to stay within single-request budget.]\n");
                break;
            }
            let ts = format_timestamp(ts_secs);
            out.push_str(&format!("[{ts}] {text}\n"));
        }
    } else {
        out.push_str("\n# Transcript\n(No captions available — rely carefully on the visual frame OCR above.)\n");
    }

    (out, frames_processed, frames_skipped)
}

/// Generates complete, clean, textbook-grade `notes.md`, `code-snippets.md`, and `diagrams.md`
/// in **ONE single AI request** using incremental frame OCR + transcript context.
pub async fn generate_clean_pack_notes(
    config: &AiConfig,
    metadata: &VideoMetadata,
    cues: &[TranscriptCue],
    frames: &[FrameInfo],
) -> Result<EnhancedPackOutput> {
    let client = build_client(ONE_SHOT_TIMEOUT_SECS)?;
    let (user_prompt, frames_processed, frames_skipped_unchanged) =
        build_one_shot_prompt(metadata, cues, frames);
    let chars_in = user_prompt.chars().count();

    let (reply, model_used) =
        chat_completion_smart(&client, config, ONE_SHOT_NOTES_PROMPT, &user_prompt, 16384).await?;
    let (notes_md, code_snippets_md, diagrams_md) = parse_enhanced_pack_json(&reply)?;
    let chars_out =
        notes_md.chars().count() + code_snippets_md.chars().count() + diagrams_md.chars().count();

    Ok(EnhancedPackOutput {
        notes_md,
        code_snippets_md,
        diagrams_md,
        model_used,
        chars_in,
        chars_out,
        frames_processed,
        frames_skipped_unchanged,
    })
}

/// Cleans OCR text for a single frame using the user's configured personal AI.
pub async fn clean_single_frame_ocr(
    client: &Client,
    config: &AiConfig,
    frame: &FrameInfo,
    already_covered: &[String],
) -> Result<String> {
    let raw = frame.raw_ocr_text.as_deref().unwrap_or(&frame.ocr_text);
    if raw.trim().is_empty() {
        return Ok(String::new());
    }

    let chapter = frame.chapter_title.as_deref().unwrap_or("General");
    let narration = frame
        .aligned_cues
        .iter()
        .take(5)
        .map(|c| c.text.as_str())
        .collect::<Vec<_>>()
        .join(" ");

    let mut prompt = format!(
        "Frame type: {}\nChapter: {chapter}\nNearby narration: {narration}\n",
        frame_kind_label(frame.kind)
    );
    if !already_covered.is_empty() {
        prompt.push_str("\nALREADY_COVERED (do NOT repeat unless materially changed):\n");
        prompt.push_str(&already_covered.join("\n"));
        prompt.push('\n');
    }
    prompt.push_str("\nNEW_OR_CHANGED_OCR:\n");
    prompt.push_str(raw);

    let (out, _) =
        chat_completion_smart(client, config, SINGLE_SYSTEM_PROMPT, &prompt, 2048).await?;
    Ok(out)
}

struct PendingBatchItem {
    frame_idx: usize,
    frame_id: String,
    kind_label: &'static str,
    chapter: String,
    narration: String,
    baseline: String,
    delta_text: String,
    omitted_count: usize,
}

fn build_batch_user_prompt(items: &[PendingBatchItem], already_covered: &[String]) -> String {
    let mut out = String::new();
    out.push_str(
        "The frames below are ordered chronologically and are INCREMENTAL by line.\n\
         Focus ONLY on new or changed lines in each frame — do NOT repeat lines already covered.\n\
         Return a JSON object with exact keys: ",
    );
    let keys: Vec<String> = items.iter().map(|it| format!("\"{}\"", it.frame_id)).collect();
    out.push_str(&keys.join(", "));
    out.push_str(".\n");

    if !already_covered.is_empty() {
        out.push_str("\nALREADY_COVERED:\n");
        out.push_str(&already_covered.join("\n"));
        out.push('\n');
    }

    for (pos, it) in items.iter().enumerate() {
        out.push_str(&format!(
            "\n--- Frame {}/{} | id=\"{}\" | type={} | chapter={} ---\n",
            pos + 1,
            items.len(),
            it.frame_id,
            it.kind_label,
            it.chapter
        ));
        if !it.narration.is_empty() {
            out.push_str(&format!("Nearby narration: {}\n", it.narration));
        }
        if it.omitted_count > 0 {
            out.push_str(&format!(
                "(Note: {} exact duplicate line(s) omitted.)\n",
                it.omitted_count
            ));
        }
        out.push_str("NEW_OR_CHANGED_OCR:\n");
        out.push_str(&it.delta_text);
        out.push('\n');
    }

    out
}

/// Optional per-frame batch OCR cleaner (retained for side-by-side frame diff debugging).
pub async fn clean_pack_frames(
    config: &AiConfig,
    frames: &mut [FrameInfo],
    limit: Option<usize>,
) -> Result<CleanOcrStats> {
    let client = build_client(BATCH_TIMEOUT_SECS)?;
    let mut stats = CleanOcrStats {
        frames_processed: 0,
        frames_cleaned: 0,
        frames_failed: 0,
        frames_skipped_unchanged: 0,
        batches_sent: 0,
        chars_before: 0,
        chars_after: 0,
        model_used: None,
        notes_enhanced: false,
        last_error: None,
    };

    let max_count = limit.unwrap_or(frames.len()).min(frames.len());
    let mut current_chapter: Option<String> = None;
    let mut seen_raw_lines: HashSet<String> = HashSet::new();
    let mut covered_context: Vec<String> = Vec::new();
    let mut batch: Vec<PendingBatchItem> = Vec::new();
    let mut chapter_batches: Vec<Vec<PendingBatchItem>> = Vec::new();

    for (idx, frame) in frames.iter_mut().take(max_count).enumerate() {
        let baseline = frame
            .raw_ocr_text
            .clone()
            .unwrap_or_else(|| frame.ocr_text.clone());
        if baseline.trim().is_empty() {
            continue;
        }
        stats.frames_processed += 1;
        stats.chars_before += baseline.chars().count();

        let chapter_key = frame
            .chapter_title
            .clone()
            .unwrap_or_else(|| "General".to_string());
        if current_chapter.as_deref() != Some(chapter_key.as_str()) {
            if !batch.is_empty() {
                chapter_batches.push(std::mem::take(&mut batch));
            }
            current_chapter = Some(chapter_key.clone());
            seen_raw_lines.clear();
        }

        let (delta_lines, omitted_count) = compute_incremental_delta(&baseline, &seen_raw_lines);
        record_seen_lines(&baseline, &mut seen_raw_lines);

        if delta_lines.is_empty() && omitted_count > 0 {
            if frame.raw_ocr_text.is_none() {
                frame.raw_ocr_text = Some(baseline);
            }
            frame.ocr_text = String::new();
            frame.ai_cleaned = true;
            frame.ocr_confidence_note = Some("No new lines beyond previous frame(s).".to_string());
            stats.frames_skipped_unchanged += 1;
            stats.frames_cleaned += 1;
            continue;
        }

        let narration = frame
            .aligned_cues
            .iter()
            .take(4)
            .map(|c| c.text.as_str())
            .collect::<Vec<_>>()
            .join(" ");

        batch.push(PendingBatchItem {
            frame_idx: idx,
            frame_id: frame.id.clone(),
            kind_label: frame_kind_label(frame.kind),
            chapter: chapter_key,
            narration,
            baseline,
            delta_text: delta_lines.join("\n"),
            omitted_count,
        });

        if batch.len() >= BATCH_SIZE {
            chapter_batches.push(std::mem::take(&mut batch));
        }
    }
    if !batch.is_empty() {
        chapter_batches.push(batch);
    }

    let mut active_chapter: Option<String> = None;
    for items in chapter_batches {
        if let Some(first) = items.first() {
            if active_chapter.as_deref() != Some(first.chapter.as_str()) {
                active_chapter = Some(first.chapter.clone());
                covered_context.clear();
            }
        }

        let prompt = build_batch_user_prompt(&items, &covered_context);
        stats.batches_sent += 1;

        match chat_completion_smart(&client, config, BATCH_SYSTEM_PROMPT, &prompt, 8192).await {
            Ok((reply, model_used)) => {
                stats.model_used = Some(model_used);
                match parse_batch_json_response(&reply) {
                    Ok(map) => {
                        for it in items {
                            let frame = &mut frames[it.frame_idx];
                            if let Some(cleaned) = map.get(&it.frame_id) {
                                let cleaned_trimmed = cleaned.trim_end().to_string();
                                if frame.raw_ocr_text.is_none() {
                                    frame.raw_ocr_text = Some(it.baseline);
                                }
                                stats.chars_after += cleaned_trimmed.chars().count();
                                for line in cleaned_trimmed.lines() {
                                    if !line.trim().is_empty() {
                                        covered_context.push(line.to_string());
                                    }
                                }
                                frame.ocr_text = cleaned_trimmed;
                                frame.ai_cleaned = true;
                                frame.ocr_confidence_note = None;
                                stats.frames_cleaned += 1;
                            } else {
                                stats.chars_after += frame.ocr_text.chars().count();
                                stats.frames_failed += 1;
                            }
                        }
                        if covered_context.len() > MAX_COVERED_CONTEXT_LINES {
                            let drain = covered_context.len() - MAX_COVERED_CONTEXT_LINES;
                            covered_context.drain(0..drain);
                        }
                    }
                    Err(e) => {
                        stats.last_error = Some(e.to_string());
                        for it in items {
                            stats.chars_after += frames[it.frame_idx].ocr_text.chars().count();
                            stats.frames_failed += 1;
                        }
                    }
                }
            }
            Err(e) => {
                stats.last_error = Some(e.to_string());
                for it in items {
                    stats.chars_after += frames[it.frame_idx].ocr_text.chars().count();
                    stats.frames_failed += 1;
                }
                break;
            }
        }
    }

    Ok(stats)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{FrameSource, TranscriptSource};
    use chrono::Utc;

    #[test]
    fn strips_accidental_markdown_fences() {
        assert_eq!(
            strip_code_fences("```python\nclass Microwave:\n    pass\n```"),
            "class Microwave:\n    pass"
        );
        assert_eq!(strip_code_fences("plain text"), "plain text");
    }

    #[test]
    fn builds_endpoints_and_masks_keys() {
        let cfg = AiConfig {
            provider: "groq".into(),
            base_url: "https://api.groq.com/openai/v1/".into(),
            model: String::new(),
            api_key: "gsk_1234567890abcdef".into(),
            auto_clean_on_import: true,
        };
        assert_eq!(
            cfg.endpoint_url(),
            "https://api.groq.com/openai/v1/chat/completions"
        );
        assert_eq!(cfg.models_url(), "https://api.groq.com/openai/v1/models");
        assert_eq!(cfg.masked_key(), "gsk_...cdef");
        assert!(cfg.wants_auto_model());
        assert!(cfg.is_configured());
    }

    #[test]
    fn auto_picks_best_chat_model_and_skips_tts_image_embedding() {
        let models = vec![
            "gemini-2.5-flash-preview-tts".into(),
            "gemini-embedding-001".into(),
            "gemini-3-pro-image".into(),
            "gemini-3.5-flash-lite".into(),
            "gemini-4-hydrogen".into(),
        ];
        let picked = pick_best_model(
            &models,
            "gemini",
            "https://generativelanguage.googleapis.com/v1beta/openai",
        );
        assert_eq!(picked.as_deref(), Some("gemini-3.5-flash-lite"));

        let groq_models = vec!["whisper-large-v3".into(), "llama-3.1-8b-instant".into()];
        assert_eq!(
            pick_best_model(&groq_models, "groq", "https://api.groq.com/openai/v1").as_deref(),
            Some("llama-3.1-8b-instant")
        );

        let or_models = vec![
            "google/gemini-2.5-flash".into(),
            "qwen/qwen-2.5-72b-instruct".into(),
            "openrouter/free".into(),
            "meta-llama/llama-3.3-70b-instruct:free".into(),
        ];
        assert_eq!(
            pick_best_model(&or_models, "openrouter", "https://openrouter.ai/api/v1").as_deref(),
            Some("openrouter/free")
        );
        let or_free_no_router = vec![
            "google/gemini-2.5-flash".into(),
            "meta-llama/llama-3.3-70b-instruct:free".into(),
        ];
        assert_eq!(
            pick_best_model(
                &or_free_no_router,
                "openrouter",
                "https://openrouter.ai/api/v1"
            )
            .as_deref(),
            Some("meta-llama/llama-3.3-70b-instruct:free")
        );
    }

    #[test]
    fn computes_incremental_line_delta_across_frames() {
        let mut seen = HashSet::new();
        let f1 = "1 class Microwave:\n2 smeg: Microwave = Microwave()\n3 print(smeg)";
        let (d1, o1) = compute_incremental_delta(f1, &seen);
        assert_eq!(d1.len(), 3);
        assert_eq!(o1, 0);
        record_seen_lines(f1, &mut seen);

        let f2 = "1 class Microwave:\n4 def __init__(self):\n5     self.on = False\n2 smeg: Microwave = Microwave()";
        let (d2, o2) = compute_incremental_delta(f2, &seen);
        assert_eq!(o2, 2);
        assert_eq!(d2.len(), 2);
    }

    #[test]
    fn parses_one_shot_enhanced_pack_json() {
        let raw = "```json\n{\"notes_md\": \"# Clean Notes\", \"code_snippets_md\": \"```python\\npass\\n```\", \"diagrams_md\": \"# Diagrams\"}\n```";
        let (n, c, d) = parse_enhanced_pack_json(raw).unwrap();
        assert_eq!(n, "# Clean Notes");
        assert!(c.contains("pass"));
        assert_eq!(d, "# Diagrams");
    }

    #[test]
    fn builds_compact_one_shot_prompt_for_uploaded_video_without_captions() {
        let meta = VideoMetadata {
            video_id: "upload-demo".into(),
            title: "My Lecture".into(),
            channel: None,
            source_url: String::new(),
            local_video_path: Some("/tmp/demo.mp4".into()),
            duration_secs: 120.0,
            width: Some(1280),
            height: Some(720),
            chapters: Vec::new(),
            transcript_source: TranscriptSource::Unavailable,
            transcript_language: None,
            processed_at: Utc::now(),
            status: "completed".into(),
            warnings: Vec::new(),
        };
        let frames = vec![
            FrameInfo {
                id: "frame-000".into(),
                filename: "a.png".into(),
                rel_path: "images/a.png".into(),
                timestamp_secs: 10.0,
                source: FrameSource::Baseline,
                dhash: 0,
                kind: FrameKind::Code,
                ocr_text: "class Demo:\n    x = 1".into(),
                raw_ocr_text: None,
                ai_cleaned: false,
                ocr_confidence_note: None,
                aligned_cues: Vec::new(),
                chapter_title: Some("Intro".into()),
            },
            FrameInfo {
                id: "frame-001".into(),
                filename: "b.png".into(),
                rel_path: "images/b.png".into(),
                timestamp_secs: 20.0,
                source: FrameSource::Baseline,
                dhash: 1,
                kind: FrameKind::Code,
                ocr_text: "class Demo:\n    x = 1\n    y = 2".into(),
                raw_ocr_text: None,
                ai_cleaned: false,
                ocr_confidence_note: None,
                aligned_cues: Vec::new(),
                chapter_title: Some("Intro".into()),
            },
        ];

        let (prompt, processed, skipped) = build_one_shot_prompt(&meta, &[], &frames);
        assert_eq!(processed, 2);
        assert_eq!(skipped, 0);
        assert!(prompt.contains("Uploaded local video file"));
        assert!(prompt.contains("2 repeated line(s) omitted"));
        assert!(prompt.contains("y = 2"));
        assert!(prompt.contains("images/b.png"));
    }

    #[test]
    fn extracts_string_and_array_message_content() {
        let plain = json!({ "content": "OK" });
        assert_eq!(extract_message_content(&plain).as_deref(), Some("OK"));

        let parts = json!({ "content": [{ "type": "text", "text": "Hello " }, { "type": "text", "text": "world" }] });
        assert_eq!(extract_message_content(&parts).as_deref(), Some("Hello world"));

        let empty = json!({ "content": null });
        assert!(extract_message_content(&empty).is_none());
    }
}
