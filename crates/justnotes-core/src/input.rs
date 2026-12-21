use crate::model::{Chapter, ToolAvailability, TranscriptSource};
use anyhow::{anyhow, Context, Result};
use regex::Regex;
use serde_json::Value;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use tokio::process::Command;
use url::Url;

/// Probe result from inspecting a local video file via `ffprobe`.
#[derive(Debug, Clone)]
pub struct LocalVideoProbe {
    pub path: PathBuf,
    pub duration_secs: f64,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub title: Option<String>,
    pub channel: Option<String>,
    pub source_url: Option<String>,
    pub chapters: Vec<Chapter>,
}

/// Metadata retrieved from `yt-dlp --dump-single-json`.
#[derive(Debug, Clone)]
pub struct YtMetadata {
    pub video_id: String,
    pub title: String,
    pub channel: Option<String>,
    pub source_url: String,
    pub duration_secs: f64,
    pub chapters: Vec<Chapter>,
    pub creator_langs: Vec<String>,
    pub auto_langs: Vec<String>,
}

/// Result of attempting to retrieve captions for a video.
#[derive(Debug, Clone)]
pub struct SubtitleFetchResult {
    pub vtt_content: Option<String>,
    pub source: TranscriptSource,
    pub language: Option<String>,
    pub warnings: Vec<String>,
}

/// Checks availability of external tools used by the pipeline.
pub async fn check_tools() -> ToolAvailability {
    ToolAvailability {
        yt_dlp: tool_exists("yt-dlp", &["--version"]).await,
        ffmpeg: tool_exists("ffmpeg", &["-version"]).await,
        ffprobe: tool_exists("ffprobe", &["-version"]).await,
        tesseract: tool_exists("tesseract", &["--version"]).await,
    }
}

async fn tool_exists(bin: &str, args: &[&str]) -> bool {
    Command::new(bin)
        .kill_on_drop(true)
        .args(args)
        .output()
        .await
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// Extracts an 11-character YouTube video ID from a URL, raw ID, or local filename (`[VIDEO_ID]`).
pub fn extract_youtube_id(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if is_valid_id(trimmed) {
        return Some(trimmed.to_string());
    }

    if let Ok(url) = Url::parse(trimmed) {
        let host = url.host_str().unwrap_or_default().to_ascii_lowercase();
        if host.contains("youtu.be") {
            if let Some(seg) = url.path_segments().and_then(|mut s| s.next()) {
                if is_valid_id(seg) {
                    return Some(seg.to_string());
                }
            }
        }
        if host.contains("youtube.com") || host.contains("youtube-nocookie.com") {
            for (k, v) in url.query_pairs() {
                if k == "v" && is_valid_id(&v) {
                    return Some(v.into_owned());
                }
            }
            let segments: Vec<&str> = url
                .path_segments()
                .map(|s| s.collect())
                .unwrap_or_default();
            if segments.len() >= 2
                && matches!(segments[0], "shorts" | "embed" | "live" | "v")
                && is_valid_id(segments[1])
            {
                return Some(segments[1].to_string());
            }
        }
    }

    // Match yt-dlp bracketed IDs in local filenames, e.g. `Course [LBqE4YOvhyc].webm`
    let bracket_re = Regex::new(r"\[([A-Za-z0-9_-]{11})\]").ok()?;
    if let Some(caps) = bracket_re.captures(trimmed) {
        return Some(caps[1].to_string());
    }

    None
}

fn is_valid_id(candidate: &str) -> bool {
    candidate.len() == 11
        && candidate
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// Builds a canonical YouTube watch URL from a video ID.
pub fn canonical_youtube_url(video_id: &str) -> String {
    format!("https://www.youtube.com/watch?v={video_id}")
}

/// Converts a managed video path into a portable, OS-independent key (`_videos/<filename>`).
/// Works identically across Linux, Docker, Windows, macOS, Android, and iOS.
pub fn to_portable_video_key(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let normalized = trimmed.replace('\\', "/");
    let after_marker = if let Some(rest) = normalized.strip_prefix("_videos/") {
        rest
    } else if let Some(idx) = normalized.rfind("/_videos/") {
        &normalized[idx + "/_videos/".len()..]
    } else if !normalized.contains('/') {
        normalized.as_str()
    } else {
        return None;
    };

    let filename = after_marker.trim_matches('/');
    if filename.is_empty() || filename.contains('/') || filename.contains("..") || filename == "." {
        return None;
    }
    Some(format!("_videos/{filename}"))
}

/// Resolves a portable key (`_videos/<filename>`) OR a legacy OS-specific path
/// (e.g. `/data/_videos/foo.mp4` or `C:\...\data\_videos\foo.mp4`) dynamically against `output_root`.
pub fn resolve_managed_video_path(output_root: &Path, raw: &str) -> Option<PathBuf> {
    let key = to_portable_video_key(raw)?;
    let filename = key.strip_prefix("_videos/")?;
    Some(output_root.join("_videos").join(filename))
}

/// Resolves whether the user input is a local file path, a YouTube URL/ID, or both.
pub fn resolve_input_target(
    input: &str,
    explicit_local: Option<&Path>,
) -> Result<(Option<String>, Option<PathBuf>)> {
    let input_path = Path::new(input);
    let local_path = if let Some(p) = explicit_local {
        if !p.exists() {
            return Err(anyhow!("Local video file does not exist: {}", p.display()));
        }
        Some(p.to_path_buf())
    } else if input_path.exists() && input_path.is_file() {
        Some(input_path.to_path_buf())
    } else {
        None
    };

    let video_id = extract_youtube_id(input).or_else(|| {
        local_path
            .as_ref()
            .and_then(|p| p.to_str())
            .and_then(extract_youtube_id)
    });

    if video_id.is_none() && local_path.is_none() {
        return Err(anyhow!(
            "Input '{input}' is neither a valid YouTube URL/ID nor an existing local video file"
        ));
    }

    Ok((video_id, local_path))
}

/// Inspects a local media file with `ffprobe` for resolution, duration, tags, and description timestamps.
pub async fn probe_local_video(path: &Path) -> Result<LocalVideoProbe> {
    let output = Command::new("ffprobe")
        .kill_on_drop(true)
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            "-show_chapters",
        ])
        .arg(path)
        .output()
        .await
        .context("Failed to execute ffprobe")?;

    if !output.status.success() {
        return Err(anyhow!(
            "ffprobe failed for {}: {}",
            path.display(),
            String::from_utf8_lossy(&output.stderr)
        ));
    }

    let json: Value =
        serde_json::from_slice(&output.stdout).context("Invalid JSON returned by ffprobe")?;

    let duration_secs = json["format"]["duration"]
        .as_str()
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);

    let mut width = None;
    let mut height = None;
    if let Some(streams) = json["streams"].as_array() {
        for s in streams {
            if s["codec_type"].as_str() == Some("video") {
                width = s["width"].as_u64().map(|v| v as u32);
                height = s["height"].as_u64().map(|v| v as u32);
                break;
            }
        }
    }

    let tags = &json["format"]["tags"];
    let title = get_tag_ci(tags, "title");
    let channel = get_tag_ci(tags, "artist").or_else(|| get_tag_ci(tags, "uploader"));
    let source_url = get_tag_ci(tags, "purl").or_else(|| get_tag_ci(tags, "comment"));

    let mut chapters = parse_ffprobe_chapters(&json);
    if chapters.is_empty() {
        if let Some(desc) = get_tag_ci(tags, "description").or_else(|| get_tag_ci(tags, "synopsis"))
        {
            chapters = parse_chapters_from_description(&desc, duration_secs);
        }
    }

    Ok(LocalVideoProbe {
        path: path.to_path_buf(),
        duration_secs,
        width,
        height,
        title,
        channel,
        source_url,
        chapters,
    })
}

fn get_tag_ci(tags: &Value, key: &str) -> Option<String> {
    let obj = tags.as_object()?;
    for (k, v) in obj {
        if k.eq_ignore_ascii_case(key) {
            if let Some(s) = v.as_str() {
                let trimmed = s.trim();
                if !trimmed.is_empty() {
                    return Some(trimmed.to_string());
                }
            }
        }
    }
    None
}

fn parse_ffprobe_chapters(json: &Value) -> Vec<Chapter> {
    let Some(arr) = json["chapters"].as_array() else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|c| {
            let start = c["start_time"].as_str()?.parse::<f64>().ok()?;
            let end = c["end_time"].as_str()?.parse::<f64>().ok()?;
            let title = c["tags"]["title"].as_str()?.trim().to_string();
            Some(Chapter {
                title,
                start_secs: start,
                end_secs: end,
            })
        })
        .collect()
}

/// Extracts `MM:SS Title` or `HH:MM:SS Title` chapter lines from video description text.
pub fn parse_chapters_from_description(description: &str, total_duration: f64) -> Vec<Chapter> {
    let re = Regex::new(r"^\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s+(.+?)\s*$").unwrap();
    let mut entries: Vec<(f64, String)> = Vec::new();

    for line in description.lines() {
        if let Some(caps) = re.captures(line) {
            let hours: f64 = caps
                .get(1)
                .and_then(|m| m.as_str().parse().ok())
                .unwrap_or(0.0);
            let mins: f64 = caps[2].parse().unwrap_or(0.0);
            let secs: f64 = caps[3].parse().unwrap_or(0.0);
            let ts = hours * 3600.0 + mins * 60.0 + secs;
            let title = caps[4].trim().trim_start_matches('-').trim().to_string();
            if !title.is_empty() {
                entries.push((ts, title));
            }
        }
    }

    entries.sort_by(|a, b| a.0.total_cmp(&b.0));
    entries.dedup_by(|a, b| (a.0 - b.0).abs() < 0.5);

    let mut chapters = Vec::with_capacity(entries.len());
    for i in 0..entries.len() {
        let start = entries[i].0;
        let end = if i + 1 < entries.len() {
            entries[i + 1].0
        } else if total_duration > start {
            total_duration
        } else {
            start + 60.0
        };
        chapters.push(Chapter {
            title: entries[i].1.clone(),
            start_secs: start,
            end_secs: end,
        });
    }
    chapters
}

/// Fetches video metadata and subtitle track listings using `yt-dlp`.
pub async fn fetch_youtube_metadata(video_id: &str) -> Result<YtMetadata> {
    let url = canonical_youtube_url(video_id);
    let output = Command::new("yt-dlp")
        .kill_on_drop(true)
        .args([
            "--dump-single-json",
            "--skip-download",
            "--no-playlist",
            "--no-warnings",
        ])
        .arg(&url)
        .output()
        .await
        .context("Failed to execute yt-dlp")?;

    if !output.status.success() {
        return Err(anyhow!(
            "yt-dlp metadata fetch failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }

    let json: Value =
        serde_json::from_slice(&output.stdout).context("Invalid JSON from yt-dlp")?;

    let title = json["title"]
        .as_str()
        .unwrap_or(video_id)
        .trim()
        .to_string();
    let channel = json["channel"]
        .as_str()
        .or_else(|| json["uploader"].as_str())
        .map(|s| s.trim().to_string());
    let duration_secs = json["duration"].as_f64().unwrap_or(0.0);

    let mut chapters = Vec::new();
    if let Some(arr) = json["chapters"].as_array() {
        for c in arr {
            if let (Some(start), Some(end), Some(t)) = (
                c["start_time"].as_f64(),
                c["end_time"].as_f64(),
                c["title"].as_str(),
            ) {
                chapters.push(Chapter {
                    title: t.trim().to_string(),
                    start_secs: start,
                    end_secs: end,
                });
            }
        }
    }
    if chapters.is_empty() {
        if let Some(desc) = json["description"].as_str() {
            chapters = parse_chapters_from_description(desc, duration_secs);
        }
    }

    let creator_langs = json["subtitles"]
        .as_object()
        .map(|m| m.keys().cloned().collect())
        .unwrap_or_default();
    let auto_langs = json["automatic_captions"]
        .as_object()
        .map(|m| m.keys().cloned().collect())
        .unwrap_or_default();

    Ok(YtMetadata {
        video_id: video_id.to_string(),
        title,
        channel,
        source_url: url,
        duration_secs,
        chapters,
        creator_langs,
        auto_langs,
    })
}

/// Builds an ordered list of subtitle track candidates respecting creator-first priority.
/// When `strict_lang` is true, non-matching languages (such as `hi` or `aa`) are excluded.
pub fn subtitle_track_candidates(
    preferred_lang: &str,
    creator_langs: &[String],
    auto_langs: &[String],
    strict_lang: bool,
) -> Vec<(String, TranscriptSource)> {
    let pref = preferred_lang.trim().to_ascii_lowercase();
    let mut candidates: Vec<(String, TranscriptSource)> = Vec::new();
    let mut push_unique = |lang: String, src: TranscriptSource| {
        if !candidates.iter().any(|(l, s)| l == &lang && *s == src) {
            candidates.push((lang, src));
        }
    };

    // Explicit Hinglish mode: try English + Hindi creator/auto tracks cleanly.
    if pref == "hinglish" || pref == "hi+en" {
        if let Some(lang) = find_exact_or_region(creator_langs, "en") {
            push_unique(lang, TranscriptSource::CreatorCaptions);
        }
        if let Some(lang) = find_exact_or_region(creator_langs, "hi") {
            push_unique(lang, TranscriptSource::CreatorCaptions);
        }
        if let Some(lang) = find_exact_or_region(auto_langs, "en") {
            push_unique(lang, TranscriptSource::AutoGenerated);
        }
        if let Some(lang) = auto_langs.iter().find(|l| l.eq_ignore_ascii_case("en-hi")) {
            push_unique(lang.clone(), TranscriptSource::AutoTranslated);
        }
        if let Some(lang) = find_exact_or_region(auto_langs, "hi") {
            push_unique(lang, TranscriptSource::AutoGenerated);
        }
        return candidates;
    }

    // 1. Creator captions matching preferred language.
    if let Some(lang) = find_exact_or_region(creator_langs, &pref) {
        push_unique(lang, TranscriptSource::CreatorCaptions);
    }

    // 2. Native auto-generated captions matching preferred language (`en-orig` preferred over `en`).
    let orig_tag = format!("{pref}-orig");
    if let Some(orig) = auto_langs.iter().find(|l| l.eq_ignore_ascii_case(&orig_tag)) {
        push_unique(orig.clone(), TranscriptSource::AutoGenerated);
    }
    if let Some(lang) = find_exact_or_region(auto_langs, &pref) {
        let src = if creator_langs.is_empty() || find_exact_or_region(creator_langs, &pref).is_some() {
            TranscriptSource::AutoGenerated
        } else {
            TranscriptSource::AutoTranslated
        };
        push_unique(lang, src);
    }

    // 3. Auto-translated into preferred language (e.g. "en-hi").
    let translated_prefix = format!("{pref}-");
    if let Some(lang) = auto_langs
        .iter()
        .find(|l| l.to_ascii_lowercase().starts_with(&translated_prefix))
    {
        push_unique(lang.clone(), TranscriptSource::AutoTranslated);
    }

    if !strict_lang {
        for lang in creator_langs {
            push_unique(lang.clone(), TranscriptSource::CreatorCaptions);
        }
        if let Some(lang) = auto_langs.first() {
            push_unique(lang.clone(), TranscriptSource::AutoGenerated);
        }
    }

    candidates
}

/// Selects the top-priority subtitle track.
pub fn select_subtitle_track(
    preferred_lang: &str,
    creator_langs: &[String],
    auto_langs: &[String],
) -> Option<(String, TranscriptSource)> {
    subtitle_track_candidates(preferred_lang, creator_langs, auto_langs, false)
        .into_iter()
        .next()
}

fn find_exact_or_region(langs: &[String], pref: &str) -> Option<String> {
    if let Some(exact) = langs.iter().find(|l| l.eq_ignore_ascii_case(pref)) {
        return Some(exact.clone());
    }
    let orig_tag = format!("{pref}-orig");
    if let Some(orig) = langs.iter().find(|l| l.eq_ignore_ascii_case(&orig_tag)) {
        return Some(orig.clone());
    }
    let dash_pref = format!("{pref}-");
    // Match uppercase ISO region subtags (e.g. en-US, en-GB) without matching translations like en-hi.
    langs
        .iter()
        .find(|l| {
            if let Some(suffix) = l.strip_prefix(&dash_pref) {
                suffix.len() == 2 && suffix.chars().all(|c| c.is_ascii_uppercase())
            } else {
                false
            }
        })
        .cloned()
}

/// Downloads the YouTube video into `cache_dir` (reusing an existing local file if present).
pub async fn download_video(video_id: &str, cache_dir: &Path) -> Result<PathBuf> {
    std::fs::create_dir_all(cache_dir).context("Failed to create video cache dir")?;

    for ext in ["mp4", "webm", "mkv"] {
        let existing = cache_dir.join(format!("{video_id}.{ext}"));
        if existing.exists() && existing.metadata().map(|m| m.len() > 0).unwrap_or(false) {
            return Ok(existing);
        }
    }

    let url = canonical_youtube_url(video_id);
    let out_tmpl = cache_dir.join(format!("{video_id}.%(ext)s"));

    let output = Command::new("yt-dlp")
        .kill_on_drop(true)
        .args([
            "--no-playlist",
            "--no-warnings",
            "-N",
            "4",
            "-f",
            "bestvideo[height<=720][ext=mp4]/best[height<=720][ext=mp4]/best[height<=720]/best",
            "-o",
        ])
        .arg(&out_tmpl)
        .arg(&url)
        .output()
        .await
        .context("Failed to execute yt-dlp for video download")?;

    if !output.status.success() {
        return Err(anyhow!(
            "yt-dlp video download failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }

    for ext in ["mp4", "webm", "mkv"] {
        let candidate = cache_dir.join(format!("{video_id}.{ext}"));
        if candidate.exists() && candidate.metadata().map(|m| m.len() > 0).unwrap_or(false) {
            return Ok(candidate);
        }
    }

    Err(anyhow!(
        "yt-dlp finished downloading {video_id}, but no output video file was found in {}",
        cache_dir.display()
    ))
}

/// Downloads the best available subtitle track as WebVTT via `yt-dlp` without downloading video.
pub async fn fetch_subtitles(
    video_id: &str,
    preferred_lang: &str,
    strict_lang: bool,
    yt_meta: Option<&YtMetadata>,
    work_dir: &Path,
) -> SubtitleFetchResult {
    let mut warnings = Vec::new();

    let candidates = if let Some(meta) = yt_meta {
        let c = subtitle_track_candidates(
            preferred_lang,
            &meta.creator_langs,
            &meta.auto_langs,
            strict_lang,
        );
        if c.is_empty() {
            warnings.push(format!(
                "No '{preferred_lang}' creator or automatic subtitle tracks available for this video."
            ));
            return SubtitleFetchResult {
                vtt_content: None,
                source: TranscriptSource::Unavailable,
                language: None,
                warnings,
            };
        }
        c
    } else {
        vec![(preferred_lang.to_string(), TranscriptSource::AutoGenerated)]
    };

    let url = canonical_youtube_url(video_id);

    for (chosen_lang, source) in candidates {
        let sub_flag = match source {
            TranscriptSource::CreatorCaptions => "--write-subs",
            TranscriptSource::AutoGenerated | TranscriptSource::AutoTranslated => "--write-auto-subs",
            TranscriptSource::Unavailable => continue,
        };

        let out_tmpl = work_dir.join("sub_download.%(ext)s");
        let before: HashSet<PathBuf> = std::fs::read_dir(work_dir)
            .ok()
            .into_iter()
            .flatten()
            .filter_map(|e| e.ok().map(|x| x.path()))
            .collect();

        // Retry once with short backoff if YouTube returns HTTP 429.
        let mut last_err = None;
        for attempt in 0..2 {
            if attempt > 0 {
                tokio::time::sleep(std::time::Duration::from_secs(3)).await;
            }
            let output = Command::new("yt-dlp")
                .kill_on_drop(true)
                .args([
                    sub_flag,
                    "--sub-langs",
                    &chosen_lang,
                    "--sub-format",
                    "vtt",
                    "--skip-download",
                    "--no-playlist",
                    "--no-warnings",
                    "-o",
                ])
                .arg(&out_tmpl)
                .arg(&url)
                .output()
                .await;

            match output {
                Ok(out) if out.status.success() => {
                    let vtt_file = std::fs::read_dir(work_dir)
                        .ok()
                        .into_iter()
                        .flatten()
                        .filter_map(|e| e.ok().map(|x| x.path()))
                        .find(|p| {
                            !before.contains(p)
                                && p.extension()
                                    .and_then(|e| e.to_str())
                                    .map(|e| e.eq_ignore_ascii_case("vtt"))
                                    .unwrap_or(false)
                        });

                    if let Some(path) = vtt_file {
                        if let Ok(content) = std::fs::read_to_string(&path) {
                            if source == TranscriptSource::AutoTranslated {
                                warnings.push(format!(
                                    "Using auto-translated captions ({chosen_lang}); technical terms may be mistranslated."
                                ));
                            } else if source == TranscriptSource::AutoGenerated {
                                warnings.push(format!(
                                    "Using auto-generated captions ({chosen_lang}); punctuation and symbols may have ASR errors."
                                ));
                            }
                            return SubtitleFetchResult {
                                vtt_content: Some(content),
                                source,
                                language: Some(chosen_lang),
                                warnings,
                            };
                        }
                    }
                    last_err = Some(format!(
                        "yt-dlp completed but no .vtt file was written for '{chosen_lang}'."
                    ));
                    break;
                }
                Ok(out) => {
                    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    let is_429 = stderr.contains("429");
                    last_err = Some(format!("yt-dlp subtitle fetch failed ({chosen_lang}): {stderr}"));
                    if !is_429 {
                        break;
                    }
                }
                Err(e) => {
                    last_err = Some(format!("Failed to run yt-dlp for subtitles ({chosen_lang}): {e}"));
                    break;
                }
            }
        }
        if let Some(err) = last_err {
            warnings.push(err);
        }
    }

    SubtitleFetchResult {
        vtt_content: None,
        source: TranscriptSource::Unavailable,
        language: None,
        warnings,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_ids_from_urls_and_filenames() {
        assert_eq!(
            extract_youtube_id("https://www.youtube.com/watch?v=LBqE4YOvhyc"),
            Some("LBqE4YOvhyc".to_string())
        );
        assert_eq!(
            extract_youtube_id("https://youtu.be/LBqE4YOvhyc?t=120"),
            Some("LBqE4YOvhyc".to_string())
        );
        assert_eq!(
            extract_youtube_id("JAVA Full Course [LBqE4YOvhyc].webm"),
            Some("LBqE4YOvhyc".to_string())
        );
        assert_eq!(extract_youtube_id("not-a-valid-url"), None);
    }

    #[test]
    fn parses_chapters_from_description_lines() {
        let desc = "Timestamps:\n00:00 Intro\n02:37 Era before Java\n29:52 ByteCode & JVM\n";
        let chapters = parse_chapters_from_description(desc, 3546.0);
        assert_eq!(chapters.len(), 3);
        assert_eq!(chapters[0].title, "Intro");
        assert_eq!(chapters[1].start_secs, 157.0);
        assert_eq!(chapters[2].end_secs, 3546.0);
    }

    #[test]
    fn prefers_creator_captions_before_auto() {
        let creator = vec!["hi".to_string()];
        let auto = vec!["en-hi".to_string(), "hi".to_string()];
        let (lang, src) = select_subtitle_track("en", &creator, &auto).unwrap();
        assert_eq!(lang, "en-hi");
        assert_eq!(src, TranscriptSource::AutoTranslated);

        let strict_only_hi = subtitle_track_candidates("en", &creator, &[], true);
        assert!(strict_only_hi.is_empty());

        let (lang_hi, src_hi) = select_subtitle_track("hi", &creator, &auto).unwrap();
        assert_eq!(lang_hi, "hi");
        assert_eq!(src_hi, TranscriptSource::CreatorCaptions);
    }

    #[test]
    fn resolves_portable_and_legacy_managed_video_paths() {
        let root = Path::new("/tmp/custom-justnotes-root");
        assert_eq!(
            to_portable_video_key("_videos/lecture-1234.mp4").as_deref(),
            Some("_videos/lecture-1234.mp4")
        );
        assert_eq!(
            to_portable_video_key("/data/_videos/lecture-1234.mp4").as_deref(),
            Some("_videos/lecture-1234.mp4")
        );
        assert_eq!(
            to_portable_video_key(r"C:\Users\dev\JustNotes\data\_videos\lecture-1234.mp4").as_deref(),
            Some("_videos/lecture-1234.mp4")
        );
        assert_eq!(
            resolve_managed_video_path(root, "/data/_videos/lecture-1234.mp4"),
            Some(root.join("_videos").join("lecture-1234.mp4"))
        );
        assert_eq!(to_portable_video_key("_videos/../secret.txt"), None);
        assert_eq!(to_portable_video_key("/etc/passwd"), None);
    }
}
