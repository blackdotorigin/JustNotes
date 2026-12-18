use crate::model::{Chapter, FrameInfo, FrameKind, FrameSource, PipelineConfig};
use crate::ocr::run_ocr;
use crate::transcript::format_filename_timestamp;
use anyhow::{anyhow, Context, Result};
use image::imageops::FilterType;
use image::{DynamicImage, GrayImage};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::process::Command;
use tokio::sync::Semaphore;

/// Intermediate extracted frame before deduplication, superset pruning, and classification.
#[derive(Debug, Clone)]
pub struct CandidateFrame {
    pub timestamp_secs: f64,
    pub source: FrameSource,
    pub path: PathBuf,
    pub dhash: u64,
    pub chapter_title: Option<String>,
}

/// Plans timestamp targets (retained for unit testing and fallback seeking).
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

    for ch in chapters {
        let ts = (ch.start_secs + 4.0).min(max_ts).max(0.0);
        targets.push((ts, FrameSource::ChapterStart));
    }

    for &ts in visual_cue_timestamps {
        let target = (ts + 1.5).min(max_ts).max(0.0);
        targets.push((target, FrameSource::VisualCue));
    }

    let interval = config.baseline_interval_secs.max(1) as f64;
    let mut t = 0.0;
    while t <= max_ts {
        targets.push((t, FrameSource::Baseline));
        t += interval;
    }

    targets.sort_by(|a, b| a.0.total_cmp(&b.0));

    let mut merged: Vec<(f64, FrameSource)> = Vec::new();
    for (ts, src) in targets {
        if let Some(last) = merged.last_mut() {
            if (ts - last.0).abs() < 0.8 {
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

/// Extracts frames in a single sequential `ffmpeg` pass (default `1 fps`), scaling to 1280px wide.
/// Immediately assigns chapter titles and computes main-canvas dHash values.
pub async fn extract_candidate_frames(
    video_path: &Path,
    _duration_secs: f64,
    chapters: &[Chapter],
    visual_cue_timestamps: &[f64],
    config: &PipelineConfig,
    work_dir: &Path,
) -> Result<Vec<CandidateFrame>> {
    std::fs::create_dir_all(work_dir).context("Failed to create frame work dir")?;

    let interval = config.baseline_interval_secs.max(1);
    let vf = format!("fps=1/{interval},scale=1280:-2");
    let pattern = work_dir.join("sec_%05d.jpg");

    let output = Command::new("ffmpeg")
        .args(["-hide_banner", "-loglevel", "error", "-y", "-i"])
        .arg(video_path)
        .args(["-vf", &vf, "-q:v", "4"])
        .arg(&pattern)
        .output()
        .await
        .context("Failed to execute ffmpeg for 1fps streaming extraction")?;

    if !output.status.success() {
        return Err(anyhow!(
            "ffmpeg frame extraction failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }

    let mut files: Vec<PathBuf> = std::fs::read_dir(work_dir)?
        .filter_map(|e| e.ok().map(|x| x.path()))
        .filter(|p| {
            p.extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("jpg"))
                .unwrap_or(false)
        })
        .collect();
    files.sort();

    let mut candidates = Vec::with_capacity(files.len());
    for (idx, path) in files.into_iter().enumerate() {
        let ts = (idx as f64) * (interval as f64);
        let dhash = match compute_dhash_main_canvas(&path) {
            Ok(h) => h,
            Err(_) => continue,
        };
        let is_cue = visual_cue_timestamps
            .iter()
            .any(|&c| (c - ts).abs() <= interval as f64);
        let is_chapter = chapters
            .iter()
            .any(|ch| (ch.start_secs - ts).abs() <= interval as f64);
        let source = if is_chapter {
            FrameSource::ChapterStart
        } else if is_cue {
            FrameSource::VisualCue
        } else {
            FrameSource::Baseline
        };

        candidates.push(CandidateFrame {
            timestamp_secs: ts,
            source,
            path,
            dhash,
            chapter_title: find_chapter_title(chapters, ts),
        });
    }

    Ok(candidates)
}

fn find_chapter_title(chapters: &[Chapter], ts: f64) -> Option<String> {
    chapters
        .iter()
        .find(|c| ts >= c.start_secs && ts <= c.end_secs)
        .map(|c| c.title.clone())
}

/// Computes a 64-bit dHash over the top 85% of the frame so changing bottom captions
/// do not create false-positive frame differences.
pub fn compute_dhash_main_canvas(image_path: &Path) -> Result<u64> {
    let img = image::open(image_path)
        .with_context(|| format!("Failed to open image for dHash: {}", image_path.display()))?;
    let w = img.width();
    let crop_h = ((img.height() as f64) * 0.85).round().max(16.0) as u32;
    let cropped = img.crop_imm(0, 0, w, crop_h.min(img.height()));
    Ok(compute_dhash_from_image(&cropped))
}

/// Computes 64-bit dHash directly from an in-memory `DynamicImage`.
pub fn compute_dhash_from_image(img: &DynamicImage) -> u64 {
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

/// Checks whether frame `curr` visually contains nearly all foreground content of `prev`
/// at the same positions plus strictly more foreground additions (e.g. progressive code/drawing).
pub fn is_visual_superset(prev: &GrayImage, curr: &GrayImage) -> bool {
    let (w, h) = prev.dimensions();
    if curr.dimensions() != (w, h) || w < 16 || h < 16 {
        return false;
    }

    // Ignore bottom 15% subtitle band during structural comparison.
    let eval_h = ((h as f64) * 0.85).round() as u32;
    let bg_prev = estimate_bg_luma(prev, w, eval_h);
    let bg_curr = estimate_bg_luma(curr, w, eval_h);

    // If background polarity/color shifted noticeably, it's a new slide/scene rather than an addition.
    if bg_prev.abs_diff(bg_curr) > 25 {
        return false;
    }

    let threshold = 24u8;
    let mut fg_prev = 0usize;
    let mut fg_curr = 0usize;
    let mut retained = 0usize;
    let mut added = 0usize;

    let is_fg = |img: &GrayImage, bg: u8, x: u32, y: u32| -> bool {
        img.get_pixel(x, y)[0].abs_diff(bg) > threshold
    };

    for y in 1..eval_h.saturating_sub(1) {
        for x in 1..w.saturating_sub(1) {
            let p_fg = is_fg(prev, bg_prev, x, y);
            let c_fg = is_fg(curr, bg_curr, x, y);
            if p_fg {
                fg_prev += 1;
                if has_fg_neighbor(curr, bg_curr, x, y, threshold) {
                    retained += 1;
                }
            }
            if c_fg {
                fg_curr += 1;
                if !has_fg_neighbor(prev, bg_prev, x, y, threshold) {
                    added += 1;
                }
            }
        }
    }

    // A nearly empty frame is trivially superseded by a populated frame on the same background.
    if fg_prev < 40 {
        return fg_curr > fg_prev + 40;
    }

    let retention_ratio = retained as f64 / fg_prev as f64;
    let min_addition = ((fg_prev as f64) * 0.04).max(35.0) as usize;
    retention_ratio >= 0.86 && fg_curr > fg_prev && added >= min_addition
}

fn has_fg_neighbor(img: &GrayImage, bg: u8, cx: u32, cy: u32, threshold: u8) -> bool {
    for dy in [-1i32, 0, 1] {
        for dx in [-1i32, 0, 1] {
            let nx = (cx as i32 + dx) as u32;
            let ny = (cy as i32 + dy) as u32;
            if img.get_pixel(nx, ny)[0].abs_diff(bg) > threshold {
                return true;
            }
        }
    }
    false
}

fn estimate_bg_luma(img: &GrayImage, w: u32, eval_h: u32) -> u8 {
    let mut bins = [0usize; 32];
    for y in (0..eval_h).step_by(2) {
        for x in (0..w).step_by(2) {
            let v = img.get_pixel(x, y)[0] >> 3;
            bins[v as usize] += 1;
        }
    }
    let best_bin = bins
        .iter()
        .enumerate()
        .max_by_key(|(_, &c)| c)
        .map(|(i, _)| i)
        .unwrap_or(0);
    ((best_bin as u8) << 3).saturating_add(4)
}

fn load_eval_gray(path: &Path) -> Option<GrayImage> {
    let img = image::open(path).ok()?;
    Some(img.resize_exact(320, 180, FilterType::Triangle).to_luma8())
}

/// Groups consecutive high-similarity frames into clusters and returns the settled
/// peak index for each cluster (the final core frame right before a sudden screen shift).
pub fn pick_cluster_peaks(candidates: &[CandidateFrame]) -> Vec<usize> {
    if candidates.is_empty() {
        return Vec::new();
    }

    let mut peaks = Vec::new();
    let mut cluster_start = 0usize;

    for i in 1..=candidates.len() {
        let cluster_closed = if i == candidates.len() {
            true
        } else {
            let prev = &candidates[i - 1];
            let curr = &candidates[i];
            let anchor = &candidates[cluster_start];
            prev.chapter_title != curr.chapter_title
                || hamming_distance(prev.dhash, curr.dhash) > 8
                || hamming_distance(anchor.dhash, curr.dhash) > 14
        };

        if cluster_closed {
            let end = i - 1;
            let len = end - cluster_start + 1;
            // Guard against 1-second transient popups/fades right before a hard scene cut.
            let peak_idx = if len >= 3
                && hamming_distance(candidates[end - 2].dhash, candidates[end - 1].dhash) <= 3
                && hamming_distance(candidates[end - 1].dhash, candidates[end].dhash) > 5
            {
                end - 1
            } else {
                end
            };
            peaks.push(peak_idx);
            cluster_start = i;
        }
    }

    peaks
}

/// Filters candidate frames using Peak-Before-Shift clustering:
/// 1. Group consecutive high-similarity frames into clusters and keep only the settled peak
///    right before each sudden shift (clear/switch/scroll).
/// 2. Deduplicate recurring slides across recent peaks and prune visual subsets.
/// 3. Run OCR and classify only the surviving peak frames, then save PNGs to `images_dir`.
pub async fn select_and_classify_frames(
    candidates: Vec<CandidateFrame>,
    config: &PipelineConfig,
    images_dir: &Path,
) -> Result<Vec<FrameInfo>> {
    std::fs::create_dir_all(images_dir).context("Failed to create images directory")?;

    let peak_indices = pick_cluster_peaks(&candidates);
    let mut peak_set: std::collections::HashSet<usize> = peak_indices.iter().copied().collect();

    let mut cluster_peaks = Vec::with_capacity(peak_indices.len());
    for (idx, cand) in candidates.into_iter().enumerate() {
        if peak_set.remove(&idx) {
            cluster_peaks.push(cand);
        } else {
            let _ = std::fs::remove_file(&cand.path);
        }
    }

    // Deduplicate across adjacent/recurring peaks (e.g. speaker toggles back to previous slide).
    let mut deduped: Vec<CandidateFrame> = Vec::new();
    for cand in cluster_peaks {
        let is_dup = deduped
            .iter()
            .rev()
            .take(3)
            .any(|kept| hamming_distance(kept.dhash, cand.dhash) <= config.dedup_hamming_threshold);
        if is_dup {
            let _ = std::fs::remove_file(&cand.path);
        } else {
            deduped.push(cand);
        }
    }

    // Prune consecutive peaks where the later peak is a visual superset within the same chapter.
    let mut pruned: Vec<(CandidateFrame, Option<GrayImage>)> = Vec::new();
    for cand in deduped {
        let curr_gray = load_eval_gray(&cand.path);
        if let (Some((prev_cand, Some(prev_gray))), Some(ref cg)) = (pruned.last(), &curr_gray) {
            let within_window = (cand.timestamp_secs - prev_cand.timestamp_secs) <= 60.0;
            let same_chapter = prev_cand.chapter_title == cand.chapter_title;
            if within_window && same_chapter && is_visual_superset(prev_gray, cg) {
                let removed = pruned.pop().unwrap();
                let _ = std::fs::remove_file(&removed.0.path);
            }
        }
        pruned.push((cand, curr_gray));
    }

    let surviving: Vec<CandidateFrame> = pruned.into_iter().map(|(c, _)| c).collect();

    // Step 3: Run OCR + visual classification concurrently on surviving frames only.
    let sem = Arc::new(Semaphore::new(4));
    let mut analyzed = Vec::with_capacity(surviving.len());
    let mut tasks = Vec::with_capacity(surviving.len());

    for cand in surviving {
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

    // Step 4: Drop low-value talking-head frames without readable text, and enforce `max_frames`.
    let mut kept_indices = Vec::new();
    for (idx, (cand, ocr, kind)) in analyzed.iter().enumerate() {
        if *kind != FrameKind::LowValue
            || !ocr.text.trim().is_empty()
            || cand.source == FrameSource::ChapterStart
        {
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
        if let Ok(img) = image::open(&cand.path) {
            img.save(&dest)
                .with_context(|| format!("Failed to save frame PNG to {}", dest.display()))?;
        }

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

    #[test]
    fn superset_detects_progressive_additions_but_keeps_scene_changes() {
        let mut a = GrayImage::from_pixel(160, 90, Luma([30]));
        let mut b = a.clone();
        // Draw existing block in both A and B.
        for x in 10..60 {
            a.put_pixel(x, 20, Luma([220]));
            b.put_pixel(x, 20, Luma([220]));
        }
        // Add extra line in B.
        for x in 10..90 {
            b.put_pixel(x, 35, Luma([220]));
        }
        assert!(is_visual_superset(&a, &b));

        // C moves the drawing elsewhere (scroll / new slide) -> NOT a superset.
        let mut c = GrayImage::from_pixel(160, 90, Luma([30]));
        for x in 70..130 {
            c.put_pixel(x, 60, Luma([220]));
        }
        assert!(!is_visual_superset(&b, &c));
    }

    #[test]
    fn cluster_peaks_captures_last_frame_before_sudden_shift() {
        let mk = |ts: f64, dhash: u64| CandidateFrame {
            timestamp_secs: ts,
            source: FrameSource::Baseline,
            path: PathBuf::from(format!("f_{ts}.jpg")),
            dhash,
            chapter_title: Some("Classes".into()),
        };
        // Cluster 1: frames 0, 1, 2 share high similarity (0, 1 bit diff).
        // Sudden shift at frame 3 (32 bits different) -> peak should be index 2!
        let cands = vec![
            mk(0.0, 0b0000_0000),
            mk(1.0, 0b0000_0001),
            mk(2.0, 0b0000_0011),
            mk(3.0, 0xFFFF_0000),
            mk(4.0, 0xFFFF_0001),
        ];
        let peaks = pick_cluster_peaks(&cands);
        assert_eq!(peaks, vec![2, 4]);
    }
}
