use crate::model::{Chapter, FrameInfo, FrameKind, FrameSource, PipelineConfig};
use crate::ocr::run_ocr;
use crate::transcript::format_filename_timestamp;
use anyhow::{Context, Result};
use image::imageops::FilterType;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::process::Command;
use tokio::sync::Semaphore;

/// Intermediate extracted frame before deduplication and classification.
#[derive(Debug, Clone)]
pub struct CandidateFrame {
    pub timestamp_secs: f64,
    pub source: FrameSource,
    pub path: PathBuf,
    pub dhash: u64,
    pub chapter_title: Option<String>,
}

/// Builds deduplicated timestamp targets combining chapters, visual cues, and baseline intervals.
pub fn plan_candidate_timestamps(
    duration_secs: f64,
    chapters: &[Chapter],
    visual_cue_timestamps: &[f64],
    config: &PipelineConfig,
) -> Vec<(f64, FrameSource)> {
    let mut targets: Vec<(f64, FrameSource)> = Vec::new();
    let max_ts = if duration_secs > 2.0 {
        duration_secs - 1.0
    } else {
        duration_secs
    };

    // 1. Chapter starts (+4s to pass fade-in transitions).
    for ch in chapters {
        let ts = (ch.start_secs + 4.0).min(max_ts).max(0.0);
        targets.push((ts, FrameSource::ChapterStart));
    }

    // 2. Visual cues from transcript (+1.5s when speaker points to screen).
    for &ts in visual_cue_timestamps {
        let target = (ts + 1.5).min(max_ts).max(0.0);
        targets.push((target, FrameSource::VisualCue));
    }

    // 3. Baseline interval grid (capped at ~240 samples so long 4K lectures stay fast).
    let interval = config.baseline_interval_secs.max(2) as f64;
    let effective_interval = if duration_secs / interval > 240.0 {
        (duration_secs / 240.0).ceil()
    } else {
        interval
    };

    let mut t = 3.0_f64.min(max_ts);
    while t <= max_ts {
        targets.push((t, FrameSource::Baseline));
        t += effective_interval;
    }

    targets.sort_by(|a, b| a.0.total_cmp(&b.0));

    // Merge targets within 2.5 seconds, preferring higher-signal sources.
    let mut merged: Vec<(f64, FrameSource)> = Vec::new();
    for (ts, src) in targets {
        if let Some(last) = merged.last_mut() {
            if (ts - last.0).abs() < 2.5 {
                if source_priority(src) > source_priority(last.1) {
                    last.1 = src;
                }
                continue;
            }
        }
        merged.push((ts, src));
    }
    merged
}

fn source_priority(src: FrameSource) -> u8 {
    match src {
        FrameSource::ChapterStart => 4,
        FrameSource::VisualCue => 3,
        FrameSource::SceneChange => 2,
        FrameSource::Baseline => 1,
    }
}

/// Extracts candidate frames from a local video file using fast `ffmpeg` seeking.
pub async fn extract_candidate_frames(
    video_path: &Path,
    duration_secs: f64,
    chapters: &[Chapter],
    visual_cue_timestamps: &[f64],
    config: &PipelineConfig,
    work_dir: &Path,
) -> Result<Vec<CandidateFrame>> {
    std::fs::create_dir_all(work_dir).context("Failed to create frame work dir")?;
    let targets = plan_candidate_timestamps(duration_secs, chapters, visual_cue_timestamps, config);

    let sem = Arc::new(Semaphore::new(4));
    let mut handles = Vec::with_capacity(targets.len());

    for (idx, (ts, source)) in targets.into_iter().enumerate() {
        let permit = sem.clone().acquire_owned().await?;
        let vpath = video_path.to_path_buf();
        let out_path = work_dir.join(format!("cand_{idx:04}.png"));
        let ch_title = find_chapter_title(chapters, ts);

        handles.push(tokio::spawn(async move {
            let _permit = permit;
            let ts_arg = format!("{ts:.3}");
            let output = Command::new("ffmpeg")
                .args(["-hide_banner", "-loglevel", "error", "-ss", &ts_arg, "-i"])
                .arg(&vpath)
                .args([
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale=1280:-2",
                    "-y",
                ])
                .arg(&out_path)
                .output()
                .await;

            match output {
                Ok(out) if out.status.success() && out_path.exists() => {
                    if let Ok(dhash) = compute_dhash(&out_path) {
                        return Some(CandidateFrame {
                            timestamp_secs: ts,
                            source,
                            path: out_path,
                            dhash,
                            chapter_title: ch_title,
                        });
                    }
                    None
                }
                _ => None,
            }
        }));
    }

    let mut candidates = Vec::new();
    for h in handles {
        if let Ok(Some(c)) = h.await {
            candidates.push(c);
        }
    }
    candidates.sort_by(|a, b| a.timestamp_secs.total_cmp(&b.timestamp_secs));
    Ok(candidates)
}

fn find_chapter_title(chapters: &[Chapter], ts: f64) -> Option<String> {
    chapters
        .iter()
        .find(|c| ts >= c.start_secs && ts <= c.end_secs)
        .map(|c| c.title.clone())
}

/// Computes a 64-bit difference hash (dHash) over a 9x8 grayscale downsample.
pub fn compute_dhash(image_path: &Path) -> Result<u64> {
    let img = image::open(image_path)
        .with_context(|| format!("Failed to open image for dHash: {}", image_path.display()))?;
    Ok(compute_dhash_from_image(&img))
}

/// Computes 64-bit dHash directly from an in-memory `DynamicImage`.
pub fn compute_dhash_from_image(img: &image::DynamicImage) -> u64 {
    let gray = img.resize_exact(9, 8, FilterType::Triangle).to_luma8();
    let mut hash: u64 = 0;
    let mut bit = 0;
    for y in 0..8 {
        for x in 0..8 {
            let left = gray.get_pixel(x, y)[0];
            let right = gray.get_pixel(x + 1, y)[0];
            if left > right {
                hash |= 1u64 << bit;
            }
            bit += 1;
        }
    }
    hash
}

/// Returns the number of differing bits between two 64-bit perceptual hashes.
pub fn hamming_distance(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

/// Deduplicates near-identical frames while retaining intermediate visual stages,
/// runs OCR, classifies frames, and saves final images to `images_dir`.
pub async fn select_and_classify_frames(
    candidates: Vec<CandidateFrame>,
    config: &PipelineConfig,
    images_dir: &Path,
) -> Result<Vec<FrameInfo>> {
    std::fs::create_dir_all(images_dir).context("Failed to create images directory")?;

    // Step 1: Perceptual-hash deduplication against the last kept frame and recent window.
    let mut deduped: Vec<CandidateFrame> = Vec::new();
    for cand in candidates {
        let is_dup = deduped
            .iter()
            .rev()
            .take(5)
            .any(|kept| hamming_distance(kept.dhash, cand.dhash) <= config.dedup_hamming_threshold);

        if !is_dup {
            deduped.push(cand);
        }
    }

    // Step 2: Run OCR + visual classification concurrently, keeping bounded load.
    let sem = Arc::new(Semaphore::new(4));
    let mut analyzed = Vec::with_capacity(deduped.len());
    let mut tasks = Vec::with_capacity(deduped.len());

    for cand in deduped {
        let permit = sem.clone().acquire_owned().await?;
        let do_ocr = config.run_ocr;
        tasks.push(tokio::spawn(async move {
            let _permit = permit;
            let ocr = run_ocr(&cand.path, do_ocr).await;
            let kind = classify_frame(&cand.path, &ocr.text);
            (cand, ocr, kind)
        }));
    }

    for t in tasks {
        if let Ok(item) = t.await {
            analyzed.push(item);
        }
    }

    // Step 3: Filter out low-value frames unless no higher-value frame exists in that chapter,
    // and enforce `config.max_frames`.
    let mut kept_indices = Vec::new();
    for (idx, (cand, ocr, kind)) in analyzed.iter().enumerate() {
        if *kind != FrameKind::LowValue || !ocr.text.trim().is_empty() || cand.source == FrameSource::ChapterStart {
            kept_indices.push(idx);
        }
    }
    if kept_indices.is_empty() {
        kept_indices = (0..analyzed.len()).collect();
    }

    if kept_indices.len() > config.max_frames {
        let step = kept_indices.len() as f64 / config.max_frames as f64;
        kept_indices = (0..config.max_frames)
            .map(|i| kept_indices[((i as f64) * step).floor() as usize])
            .collect();
    }

    let mut frames = Vec::with_capacity(kept_indices.len());
    for (seq, idx) in kept_indices.into_iter().enumerate() {
        let (cand, ocr, kind) = &analyzed[idx];
        let ts_slug = format_filename_timestamp(cand.timestamp_secs);
        let label_slug = cand
            .chapter_title
            .as_deref()
            .map(slugify)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| kind.as_str().to_string());

        let filename = format!("{ts_slug}-{}-{label_slug}.png", kind.as_str());
        let dest = images_dir.join(&filename);
        std::fs::copy(&cand.path, &dest)
            .with_context(|| format!("Failed to copy frame to {}", dest.display()))?;

        frames.push(FrameInfo {
            id: format!("frame-{seq:03}"),
            filename: filename.clone(),
            rel_path: format!("images/{filename}"),
            timestamp_secs: cand.timestamp_secs,
            source: cand.source,
            dhash: cand.dhash,
            kind: *kind,
            ocr_text: ocr.text.clone(),
            ocr_confidence_note: ocr.confidence_note.clone(),
            aligned_cues: Vec::new(),
            chapter_title: cand.chapter_title.clone(),
        });
    }

    Ok(frames)
}

/// Classifies a frame into `Code`, `Table`, `Diagram`, `Whiteboard`, `Slide`, or `LowValue`
/// using pixel statistics and OCR cues.
pub fn classify_frame(image_path: &Path, ocr_text: &str) -> FrameKind {
    let text_lower = ocr_text.to_ascii_lowercase();
    let code_signals = [
        "public class",
        "static void main",
        "system.out",
        "import ",
        "return ",
        "int ",
        "string ",
        "def ",
        "fn ",
        "const ",
        "{",
        "};",
        "()",
    ];
    let code_hits = code_signals
        .iter()
        .filter(|&&sig| text_lower.contains(sig))
        .count();
    if code_hits >= 2 {
        return FrameKind::Code;
    }

    let (bright_ratio, dark_ratio, edge_density) = sample_visual_stats(image_path);

    let line_count = ocr_text.lines().count();
    let pipe_lines = ocr_text.lines().filter(|l| l.contains('|')).count();
    if pipe_lines >= 2 && line_count >= 3 {
        return FrameKind::Table;
    }

    // Dark IDE/terminal or dark-mode digital whiteboard.
    if dark_ratio > 0.45 {
        if line_count >= 6 && ocr_text.chars().filter(|c| "{}();<>=".contains(*c)).count() >= 4 {
            return FrameKind::Code;
        }
        if edge_density >= 0.030 {
            return FrameKind::Diagram;
        }
        if edge_density >= 0.010 || line_count >= 1 {
            return FrameKind::Whiteboard;
        }
    }

    // Bright background (whiteboard or light slide) with moderate edge density.
    if bright_ratio > 0.45 {
        if edge_density > 0.06 && line_count <= 14 {
            return FrameKind::Whiteboard;
        }
        if line_count >= 2 || edge_density > 0.03 {
            return FrameKind::Slide;
        }
    }

    if edge_density > 0.07 && line_count >= 2 {
        return FrameKind::Diagram;
    }

    if line_count >= 4 {
        return FrameKind::Slide;
    }

    FrameKind::LowValue
}

fn sample_visual_stats(image_path: &Path) -> (f64, f64, f64) {
    let Ok(img) = image::open(image_path) else {
        return (0.0, 0.0, 0.0);
    };
    let small = img.resize_exact(160, 90, FilterType::Nearest).to_luma8();
    let (w, h) = small.dimensions();
    let total = (w * h) as f64;
    if total == 0.0 {
        return (0.0, 0.0, 0.0);
    }

    let mut bright = 0usize;
    let mut dark = 0usize;
    let mut edges = 0usize;

    for y in 0..h {
        for x in 0..w {
            let p = small.get_pixel(x, y)[0];
            if p > 200 {
                bright += 1;
            } else if p < 60 {
                dark += 1;
            }
            if x + 1 < w && y + 1 < h {
                let dx = p.abs_diff(small.get_pixel(x + 1, y)[0]);
                let dy = p.abs_diff(small.get_pixel(x, y + 1)[0]);
                if dx > 28 || dy > 28 {
                    edges += 1;
                }
            }
        }
    }

    (
        bright as f64 / total,
        dark as f64 / total,
        edges as f64 / total,
    )
}

fn slugify(input: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 28 {
            break;
        }
    }
    out.trim_matches('-').to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{DynamicImage, GrayImage, Luma};

    #[test]
    fn dhash_identifies_identical_and_different_images() {
        let mut g1 = GrayImage::new(64, 64);
        let mut g2 = GrayImage::new(64, 64);
        for y in 0..64 {
            for x in 0..64 {
                g1.put_pixel(x, y, Luma([(x * 4) as u8]));
                g2.put_pixel(x, y, Luma([((63 - x) * 4) as u8]));
            }
        }
        let h1 = compute_dhash_from_image(&DynamicImage::ImageLuma8(g1));
        let h2 = compute_dhash_from_image(&DynamicImage::ImageLuma8(g2));
        assert_eq!(hamming_distance(h1, h1), 0);
        assert!(hamming_distance(h1, h2) > 20);
    }

    #[test]
    fn plans_dense_samples_around_chapters_and_cues() {
        let cfg = PipelineConfig::default();
        let chapters = vec![Chapter {
            title: "Intro".into(),
            start_secs: 0.0,
            end_secs: 60.0,
        }];
        let targets = plan_candidate_timestamps(60.0, &chapters, &[22.0], &cfg);
        assert!(targets.iter().any(|(_, s)| *s == FrameSource::ChapterStart));
        assert!(targets.iter().any(|(_, s)| *s == FrameSource::VisualCue));
    }
}
