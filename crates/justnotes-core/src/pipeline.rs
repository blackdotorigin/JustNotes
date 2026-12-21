use crate::align::align_frames_with_transcript;
use crate::frames::{extract_candidate_frames, select_and_classify_frame_stream};
use crate::input::{
    canonical_youtube_url, check_tools, download_video, fetch_subtitles, fetch_youtube_metadata,
    probe_local_video, resolve_input_target,
};
use crate::model::{
    PipelineConfig, PipelineProgress, QaReport, StudyPack, TranscriptSource, VideoMetadata,
};
use crate::qa::run_quality_checks;
use crate::synth::{render_quality_report_md, OfflineSynthesizer, StudySynthesizer};
use crate::transcript::parse_vtt;
use anyhow::{Context, Result};
use chrono::Utc;
use std::path::PathBuf;
use thiserror::Error;
use tokio::sync::mpsc;

/// Errors returned by the pipeline orchestrator.
#[derive(Debug, Error)]
pub enum PipelineError {
    #[error("Output directory already exists and overwrite=false: {0}")]
    OutputExists(PathBuf),
    #[error("Invalid input or missing prerequisites: {0}")]
    InvalidInput(String),
    #[error(transparent)]
    Other(#[from] anyhow::Error),
}

fn emit(tx: &Option<mpsc::UnboundedSender<PipelineProgress>>, stage: &str, message: &str, percent: u8) {
    if let Some(sender) = tx {
        let _ = sender.send(PipelineProgress {
            stage: stage.to_string(),
            message: message.to_string(),
            percent,
        });
    }
}

fn should_fetch_remote_data(
    local_video_provided: bool,
    yt_dlp_available: bool,
    video_id: &str,
) -> bool {
    !local_video_provided && yt_dlp_available && video_id.len() == 11
}

struct AbortTaskOnDrop(tokio::task::AbortHandle);

impl Drop for AbortTaskOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

struct RemoveDirOnDrop(PathBuf);

impl Drop for RemoveDirOnDrop {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Runs the complete YouTube-to-Visual-Textbook pipeline with the default offline synthesizer.
pub async fn run_pipeline(
    config: PipelineConfig,
    progress_tx: Option<mpsc::UnboundedSender<PipelineProgress>>,
) -> Result<StudyPack, PipelineError> {
    run_pipeline_with_synthesizer(config, &OfflineSynthesizer, progress_tx).await
}

/// Runs the pipeline using a custom `StudySynthesizer` implementation.
pub async fn run_pipeline_with_synthesizer(
    config: PipelineConfig,
    synthesizer: &dyn StudySynthesizer,
    progress_tx: Option<mpsc::UnboundedSender<PipelineProgress>>,
) -> Result<StudyPack, PipelineError> {
    emit(&progress_tx, "validate", "Validating input and prerequisites", 5);

    let tools = check_tools().await;
    let (maybe_id, mut local_video) =
        resolve_input_target(&config.input, config.local_video_path.as_deref())
            .map_err(|e| PipelineError::InvalidInput(e.to_string()))?;

    let mut warnings = Vec::new();
    if !tools.yt_dlp && local_video.is_none() {
        warnings.push("`yt-dlp` not found; remote YouTube metadata/captions/video download disabled.".to_string());
    }
    if config.run_ocr && !tools.tesseract {
        warnings.push("`tesseract` not found; OCR text extraction skipped.".to_string());
    }

    let prelim_id = maybe_id
        .clone()
        .unwrap_or_else(|| sanitize_local_id(&config.input));

    if maybe_id.is_some() {
        let prelim_output_dir = config.output_root.join(&prelim_id);
        if prelim_output_dir.exists() && !config.overwrite {
            return Err(PipelineError::OutputExists(prelim_output_dir));
        }
    }

    // Start remote video download before metadata and subtitle retrieval so the network work overlaps.
    let download_task = if local_video.is_none()
        && config.allow_video_download
        && tools.yt_dlp
        && prelim_id.len() == 11
    {
        emit(
            &progress_tx,
            "download",
            "Downloading video locally (up to 720p)",
            10,
        );
        let cache_dir = config.output_root.join("_videos");
        let video_id = prelim_id.clone();
        Some(tokio::spawn(async move {
            download_video(&video_id, &cache_dir).await
        }))
    } else {
        None
    };
    let _download_task_guard = download_task
        .as_ref()
        .map(|task| AbortTaskOnDrop(task.abort_handle()));

    // Probe a supplied local video while the remote download is in progress.
    let mut local_probe = if let Some(ref vpath) = local_video {
        if tools.ffprobe {
            emit(&progress_tx, "probe", "Inspecting local video metadata", 16);
            match probe_local_video(vpath).await {
                Ok(p) => Some(p),
                Err(e) => {
                    warnings.push(format!("ffprobe warning: {e}"));
                    None
                }
            }
        } else {
            warnings.push("`ffprobe` not found; local video metadata limited.".to_string());
            None
        }
    } else {
        None
    };

    let video_id = maybe_id
        .or_else(|| {
            local_probe
                .as_ref()
                .and_then(|p| p.source_url.as_deref())
                .and_then(crate::input::extract_youtube_id)
        })
        .unwrap_or(prelim_id);

    let output_dir = config.output_root.join(&video_id);
    if output_dir.exists() && !config.overwrite {
        return Err(PipelineError::OutputExists(output_dir));
    }
    std::fs::create_dir_all(&output_dir)
        .with_context(|| format!("Failed to create output directory {}", output_dir.display()))?;

    let work_dir = output_dir.join(format!(".work-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&work_dir).context("Failed to create temp work directory")?;
    let _work_dir_guard = RemoveDirOnDrop(work_dir.clone());

    // Fetch remote metadata and subtitles only for URL/ID inputs, not uploaded local videos.
    let fetch_remote_data =
        should_fetch_remote_data(local_video.is_some(), tools.yt_dlp, &video_id);
    let (yt_meta, sub_result) = if fetch_remote_data {
        emit(
            &progress_tx,
            "metadata",
            "Fetching YouTube metadata and subtitle list",
            24,
        );
        let yt_meta = match fetch_youtube_metadata(&video_id).await {
            Ok(m) => Some(m),
            Err(e) => {
                warnings.push(format!(
                    "Remote YouTube metadata fetch failed (continuing offline): {e}"
                ));
                None
            }
        };

        emit(
            &progress_tx,
            "transcript",
            "Retrieving and normalizing captions",
            35,
        );
        let sub_result = fetch_subtitles(
            &video_id,
            &config.preferred_lang,
            config.strict_lang,
            yt_meta.as_ref(),
            &work_dir,
        )
        .await;
        (yt_meta, sub_result)
    } else {
        (
            None,
            crate::input::SubtitleFetchResult {
                vtt_content: None,
                source: TranscriptSource::Unavailable,
                language: None,
                warnings: vec![if local_video.is_some() {
                    "Remote metadata and subtitle retrieval skipped for local video.".to_string()
                } else {
                    "Subtitle retrieval skipped (no remote YouTube ID or yt-dlp).".to_string()
                }],
            },
        )
    };
    warnings.extend(sub_result.warnings);

    let mut downloaded_video = false;
    if let Some(task) = download_task {
        match task.await {
            Ok(Ok(path)) => {
                local_video = Some(path);
                downloaded_video = true;
            }
            Ok(Err(e)) => warnings.push(format!(
                "Video download failed (continuing without video frames): {e}"
            )),
            Err(e) => warnings.push(format!(
                "Video download task failed (continuing without video frames): {e}"
            )),
        }
    }

    // Probe the downloaded video once network metadata/captions have finished.
    if downloaded_video {
        if let Some(ref vpath) = local_video {
            if tools.ffprobe {
                emit(&progress_tx, "probe", "Inspecting local video metadata", 40);
                match probe_local_video(vpath).await {
                    Ok(p) => local_probe = Some(p),
                    Err(e) => warnings.push(format!("ffprobe warning: {e}")),
                }
            } else {
                warnings.push("`ffprobe` not found; local video metadata limited.".to_string());
            }
        }
    }
    if local_video.is_some() && !tools.ffmpeg {
        warnings.push("`ffmpeg` not found; visual frame extraction skipped.".to_string());
    }

    let cues = if let Some(ref vtt) = sub_result.vtt_content {
        std::fs::write(output_dir.join("transcript.vtt"), vtt)
            .context("Failed to write transcript.vtt")?;
        parse_vtt(vtt)
    } else {
        Vec::new()
    };

    // Merge metadata preferring remote metadata for title/chapters, local probe for resolution/duration.
    let title = yt_meta
        .as_ref()
        .map(|m| m.title.clone())
        .or_else(|| local_probe.as_ref().and_then(|p| p.title.clone()))
        .unwrap_or_else(|| video_id.clone());
    let channel = yt_meta
        .as_ref()
        .and_then(|m| m.channel.clone())
        .or_else(|| local_probe.as_ref().and_then(|p| p.channel.clone()));
    let source_url = yt_meta
        .as_ref()
        .map(|m| m.source_url.clone())
        .or_else(|| local_probe.as_ref().and_then(|p| p.source_url.clone()))
        .unwrap_or_else(|| canonical_youtube_url(&video_id));
    let duration_secs = local_probe
        .as_ref()
        .map(|p| p.duration_secs)
        .filter(|&d| d > 0.0)
        .or_else(|| yt_meta.as_ref().map(|m| m.duration_secs))
        .unwrap_or_else(|| cues.last().map(|c| c.end_secs).unwrap_or(0.0));
    let chapters = yt_meta
        .as_ref()
        .map(|m| m.chapters.clone())
        .filter(|c| !c.is_empty())
        .or_else(|| local_probe.as_ref().map(|p| p.chapters.clone()))
        .unwrap_or_default();

    // Step 3: Extract, deduplicate, OCR, and classify frames if local video + ffmpeg exist.
    let mut frames = if let (Some(ref vpath), true) = (&local_video, tools.ffmpeg) {
        let visual_cue_ts: Vec<f64> = cues
            .iter()
            .filter(|c| c.has_visual_cue)
            .map(|c| c.start_secs)
            .collect();
        let cand_dir = work_dir.join("candidates");
        let images_dir = output_dir.join("images");
        let (candidate_tx, candidate_rx) = mpsc::channel(8);
        emit(
            &progress_tx,
            "frames",
            "Extracting, deduplicating, and analyzing candidate frames",
            58,
        );
        let extract = extract_candidate_frames(
            vpath,
            duration_secs,
            &chapters,
            &visual_cue_ts,
            &config,
            &cand_dir,
            candidate_tx,
        );
        let classify = select_and_classify_frame_stream(candidate_rx, &config, &images_dir);
        let (extract_result, frames_result) = tokio::join!(extract, classify);
        extract_result?;
        frames_result?
    } else {
        if local_video.is_none() {
            warnings.push(
                "No local video file provided; ran text-only mode without visual frame extraction."
                    .to_string(),
            );
        }
        Vec::new()
    };

    // Step 4: Align frames with nearby transcript cues.
    emit(&progress_tx, "align", "Aligning frames with transcript cues", 78);
    align_frames_with_transcript(&mut frames, &cues, &chapters, 15.0);

    let metadata = VideoMetadata {
        video_id: video_id.clone(),
        title,
        channel,
        source_url,
        local_video_path: local_video.map(|p| p.display().to_string()),
        duration_secs,
        width: local_probe.as_ref().and_then(|p| p.width),
        height: local_probe.as_ref().and_then(|p| p.height),
        chapters,
        transcript_source: sub_result.source,
        transcript_language: sub_result.language,
        processed_at: Utc::now(),
        status: "completed".to_string(),
        warnings,
    };

    // Step 5: Synthesize study-pack artifacts.
    emit(&progress_tx, "synthesize", "Generating Markdown textbook artifacts", 86);
    let artifacts = synthesizer.synthesize(&metadata, &cues, &frames)?;

    let mut pack = StudyPack {
        output_dir: output_dir.clone(),
        metadata: metadata.clone(),
        cues,
        frames,
        notes_md: artifacts.notes_md,
        diagrams_md: artifacts.diagrams_md,
        code_snippets_md: artifacts.code_snippets_md,
        quality_report_md: String::new(),
        qa_report: QaReport {
            passed: false,
            checks: Vec::new(),
            warnings: Vec::new(),
        },
    };

    // Step 6: Quality assurance and persistence.
    emit(&progress_tx, "qa", "Running quality checks and saving files", 94);
    pack.qa_report = run_quality_checks(&pack);
    pack.quality_report_md = render_quality_report_md(&pack.metadata, &pack.qa_report);

    write_pack_files(&pack)?;
    drop(_work_dir_guard);

    // Delete temporary source video ONLY when owned inside `<output_root>/_videos/` or `_uploads/`.
    if let Some(ref vpath_str) = pack.metadata.local_video_path {
        cleanup_managed_source_video(&config.output_root, std::path::Path::new(vpath_str));
    }

    emit(&progress_tx, "done", "Study pack complete", 100);
    Ok(pack)
}

fn cleanup_managed_source_video(output_root: &std::path::Path, video_path: &std::path::Path) {
    let Ok(canon_video) = video_path.canonicalize() else {
        return;
    };
    let keep = std::env::var("JUSTNOTES_KEEP_SOURCE_VIDEOS")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    if keep {
        return;
    }
    for sub in ["_videos", "_uploads"] {
        if let Ok(canon_dir) = output_root.join(sub).canonicalize() {
            if canon_video.starts_with(&canon_dir) {
                let _ = std::fs::remove_file(&canon_video);
                break;
            }
        }
    }
}

fn write_pack_files(pack: &StudyPack) -> Result<()> {
    let dir = &pack.output_dir;
    std::fs::write(
        dir.join("metadata.json"),
        serde_json::to_string_pretty(&pack.metadata)?,
    )?;
    std::fs::write(
        dir.join("frames.json"),
        serde_json::to_string_pretty(&pack.frames)?,
    )?;
    std::fs::write(dir.join("notes.md"), &pack.notes_md)?;
    std::fs::write(dir.join("diagrams.md"), &pack.diagrams_md)?;
    std::fs::write(dir.join("code-snippets.md"), &pack.code_snippets_md)?;
    std::fs::write(dir.join("quality-report.md"), &pack.quality_report_md)?;
    Ok(())
}

fn sanitize_local_id(input: &str) -> String {
    let stem = std::path::Path::new(input)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("local-video");
    let slug: String = stem
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let trimmed = slug.trim_matches('-');
    if trimmed.is_empty() {
        "local-video".to_string()
    } else {
        trimmed.chars().take(48).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::should_fetch_remote_data;

    #[test]
    fn remote_lookup_is_skipped_for_local_videos_but_allowed_for_youtube_inputs() {
        assert!(!should_fetch_remote_data(true, true, "LBqE4YOvhyc"));
        assert!(should_fetch_remote_data(false, true, "LBqE4YOvhyc"));
    }
}
