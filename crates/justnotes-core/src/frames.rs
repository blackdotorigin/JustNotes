use crate::model::{Chapter, FrameInfo, FrameKind, FrameSource, PipelineConfig};
use crate::ocr::{preprocess_for_ocr, run_ocr_with_preprocessed};
use crate::transcript::format_filename_timestamp;
use anyhow::{anyhow, Context, Result};
use image::imageops::FilterType;
use image::{DynamicImage, GrayImage};
use regex::Regex;
use std::collections::BTreeMap;
use std::io::SeekFrom;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::{mpsc, Semaphore};
use tokio::task::JoinSet;

const LOWRES_W: u32 = 320;
const LOWRES_H: u32 = 180;
const LOWRES_BYTES: usize = (LOWRES_W * LOWRES_H) as usize;
const SCENE_DETECTION_INTERVAL_SECS: f64 = 1.0 / 30.0;

static FFMPEG_SEM: OnceLock<Arc<Semaphore>> = OnceLock::new();

/// Process-wide semaphore limiting concurrent `ffmpeg` processes across all jobs.
pub fn global_ffmpeg_semaphore() -> Arc<Semaphore> {
    FFMPEG_SEM
        .get_or_init(|| {
            let max = std::env::var("JUSTNOTES_FFMPEG_CONCURRENCY")
                .ok()
                .and_then(|v| v.parse::<usize>().ok())
                .filter(|&n| n >= 1 && n <= 64)
                .unwrap_or_else(crate::recommended_threads);
            Arc::new(Semaphore::new(max))
        })
        .clone()
}

/// Low-resolution 0.5s frame sample computed in memory from a single sequential decode pass.
/// `gray` is populated only for shortlisted candidate indices from the decode spool right before
/// deduplication, keeping RAM usage minimal (~32 bytes/sample instead of ~58 KB/sample).
#[derive(Debug, Clone)]
pub struct LowResSample {
    pub timestamp_secs: f64,
    pub dhash: u64,
    pub fg_score: usize,
    pub diff_from_prev: f64,
    pub gray: Option<GrayImage>,
}

/// Intermediate extracted high-resolution frame before OCR and classification.
#[derive(Debug, Clone)]
pub struct CandidateFrame {
    pub timestamp_secs: f64,
    pub source: FrameSource,
    pub path: PathBuf,
    pub dhash: u64,
    pub fg_score: usize,
    pub chapter_title: Option<String>,
}

struct LowResSpoolGuard(PathBuf);

impl Drop for LowResSpoolGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Plans target timestamps for chapters, visual cues, and baseline sampling.
pub fn plan_candidate_timestamps(
    duration_secs: f64,
    chapters: &[Chapter],
    visual_cue_timestamps: &[f64],
    config: &PipelineConfig,
) -> Vec<(f64, FrameSource)> {
    let mut targets: Vec<(f64, FrameSource)> = Vec::new();
    let max_ts = if duration_secs > 1.0 {
        duration_secs - 0.5
    } else {
        duration_secs
    };

    for ch in chapters {
        let ts = ch.start_secs.min(max_ts).max(0.0);
        targets.push((ts, FrameSource::ChapterStart));
    }

    for &ts in visual_cue_timestamps {
        let target = ts.min(max_ts).max(0.0);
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
            if (ts - last.0).abs() < 0.5 {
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

/// Runs a single sequential low-res decode (`2 fps`, `320x180` gray) and detects scene changes
/// at up to 30 fps, then selects settled + complete peaks and re-extracts chosen timestamps at
/// full `1280px` resolution using the global FFmpeg semaphore.
pub async fn extract_candidate_frames(
    video_path: &Path,
    duration_secs: f64,
    chapters: &[Chapter],
    visual_cue_timestamps: &[f64],
    config: &PipelineConfig,
    work_dir: &Path,
    candidate_tx: mpsc::Sender<CandidateFrame>,
) -> Result<()> {
    std::fs::create_dir_all(work_dir).context("Failed to create frame work dir")?;

    let spool_path = work_dir.join(format!("lowres_frames_{}.raw", uuid::Uuid::new_v4()));
    let _spool_guard = LowResSpoolGuard(spool_path.clone());
    let (mut samples, scene_ts) =
        decode_lowres_stream(video_path, config.scene_threshold, &spool_path).await?;
    if samples.is_empty() {
        return Ok(());
    }

    // 1. Collect Peak-Before-Shift cluster peaks across the 0.5s timeline.
    let mut chosen: BTreeMap<usize, FrameSource> = BTreeMap::new();
    for idx in pick_cluster_peaks(&samples) {
        chosen.insert(idx, FrameSource::Baseline);
    }

    // 2. Settled-frame search around Chapter starts (window [start, start + 8s]).
    for ch in chapters {
        if let Some(idx) = find_settled_frame_in_window(&samples, ch.start_secs, ch.start_secs + 8.0)
        {
            chosen
                .entry(idx)
                .and_modify(|s| {
                    if source_priority(FrameSource::ChapterStart) > source_priority(*s) {
                        *s = FrameSource::ChapterStart;
                    }
                })
                .or_insert(FrameSource::ChapterStart);
        }
    }

    // 3. Settled-frame search around Visual Cue timestamps (window [ts - 1s, ts + 5s]).
    for &ts in visual_cue_timestamps {
        if let Some(idx) = find_settled_frame_in_window(&samples, (ts - 1.0).max(0.0), ts + 5.0) {
            chosen
                .entry(idx)
                .and_modify(|s| {
                    if source_priority(FrameSource::VisualCue) > source_priority(*s) {
                        *s = FrameSource::VisualCue;
                    }
                })
                .or_insert(FrameSource::VisualCue);
        }
    }

    // 4. Settled frames right BEFORE each FFmpeg scene cut (window [cut - 2.0s, cut - 0.2s]).
    for cut_ts in scene_ts {
        if cut_ts > 0.5 && cut_ts <= duration_secs.max(1.0) {
            if let Some(idx) =
                find_settled_frame_in_window(&samples, (cut_ts - 2.0).max(0.0), cut_ts - 0.2)
            {
                chosen
                    .entry(idx)
                    .and_modify(|s| {
                        if source_priority(FrameSource::SceneChange) > source_priority(*s) {
                            *s = FrameSource::SceneChange;
                        }
                    })
                    .or_insert(FrameSource::SceneChange);
            }
        }
    }

    // 5. Read low-res gray buffers from the sequential decode spool ONLY for shortlisted indices,
    // then deduplicate via dHash + exact pixel-diff + superset check.
    let chosen_indices: Vec<usize> = chosen.keys().copied().collect();
    populate_chosen_grays(&spool_path, &mut samples, &chosen_indices).await?;

    let kept_indices = deduplicate_keeping_most_complete(
        &samples,
        &chosen,
        config.dedup_hamming_threshold,
        config.max_frames,
    );

    // 6. Targeted HD re-extraction ONLY for the chosen timestamps (global FFmpeg semaphore).
    let sem = global_ffmpeg_semaphore();
    let mut handles = JoinSet::new();

    for (idx, src) in kept_indices {
        let sample = &samples[idx];
        let ts = sample.timestamp_secs;
        let dhash = sample.dhash;
        let fg_score = sample.fg_score;
        let ch_title = find_chapter_title(chapters, ts);

        let permit = sem.clone().acquire_owned().await?;
        let vpath = video_path.to_path_buf();
        let ts_ms = (ts * 1000.0).round() as u64;
        let out_path = work_dir.join(format!("hd_{ts_ms:08}.png"));
        let tx = candidate_tx.clone();

        handles.spawn(async move {
            let ts_arg = format!("{ts:.3}");
            let output = Command::new("ffmpeg")
                .kill_on_drop(true)
                .args(["-hide_banner", "-loglevel", "error", "-threads", "1", "-ss", &ts_arg, "-i"])
                .arg(&vpath)
                .args(["-frames:v", "1", "-vf", "scale=1280:-2", "-y"])
                .arg(&out_path)
                .output()
                .await;
            drop(permit);

            if let Ok(out) = output {
                if out.status.success() && out_path.exists() {
                    tx.send(CandidateFrame {
                        timestamp_secs: ts,
                        source: src,
                        path: out_path,
                        dhash,
                        fg_score,
                        chapter_title: ch_title,
                    })
                    .await
                    .context("Frame classifier stopped before extraction finished")?;
                }
            }
            Ok::<(), anyhow::Error>(())
        });
    }
    drop(candidate_tx);

    while let Some(result) = handles.join_next().await {
        match result {
            Ok(Ok(())) => {}
            Ok(Err(error)) => return Err(error),
            Err(error) => return Err(anyhow!("HD frame extraction task failed: {error}")),
        }
    }
    Ok(())
}

/// Reads 320×180 grayscale buffers for shortlisted indices from the sequential decode spool.
async fn populate_chosen_grays(
    spool_path: &Path,
    samples: &mut [LowResSample],
    indices: &[usize],
) -> Result<()> {
    let mut spool = tokio::fs::File::open(spool_path).await.with_context(|| {
        format!(
            "Failed to open low-res frame spool {}",
            spool_path.display()
        )
    })?;

    for &idx in indices {
        let sample = samples
            .get_mut(idx)
            .ok_or_else(|| anyhow!("Low-res frame index {idx} is out of bounds"))?;
        let offset = u64::try_from(idx)
            .ok()
            .and_then(|i| i.checked_mul(LOWRES_BYTES as u64))
            .ok_or_else(|| anyhow!("Low-res frame offset overflow for index {idx}"))?;
        spool
            .seek(SeekFrom::Start(offset))
            .await
            .with_context(|| format!("Failed to seek to low-res frame {idx}"))?;

        let mut raw = vec![0; LOWRES_BYTES];
        spool
            .read_exact(&mut raw)
            .await
            .with_context(|| format!("Failed to read low-res frame {idx}"))?;
        sample.gray = Some(
            GrayImage::from_raw(LOWRES_W, LOWRES_H, raw)
                .ok_or_else(|| anyhow!("Invalid low-res gray buffer for frame {idx}"))?,
        );
    }

    Ok(())
}

/// Decodes video once at `2 fps` (`320x180` grayscale) while detecting scene changes at up to
/// 30 fps.
/// Low-res frames are piped directly into memory and written to a spool; only the previous
/// frame's `GrayImage` is retained while computing samples (>95% less memory for long videos).
async fn decode_lowres_stream(
    video_path: &Path,
    scene_threshold: f64,
    spool_path: &Path,
) -> Result<(Vec<LowResSample>, Vec<f64>)> {
    let _permit = global_ffmpeg_semaphore().acquire_owned().await?;
    let mut spool = tokio::fs::File::create(spool_path).await.with_context(|| {
        format!(
            "Failed to create low-res frame spool {}",
            spool_path.display()
        )
    })?;
    let scene_detection_interval = SCENE_DETECTION_INTERVAL_SECS;
    let filter_complex = format!(
        "[0:v]split=2[lowres_in][scene_in];\
         [lowres_in]fps=2,scale=320:180,format=gray[lowres];\
         [scene_in]select='isnan(prev_selected_t)+gte(t-prev_selected_t,{scene_detection_interval:.8})',\
         scale=320:-2,select='gt(scene,{scene_threshold:.2})',showinfo[scene]"
    );
    let decode_threads = crate::recommended_threads().to_string();
    let mut child = Command::new("ffmpeg")
        .kill_on_drop(true)
        .args(["-hide_banner", "-loglevel", "info", "-threads", &decode_threads, "-i"])
        .arg(video_path)
        .args([
            "-filter_complex",
            &filter_complex,
            "-map",
            "[lowres]",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "gray",
            "pipe:1",
            "-map",
            "[scene]",
            "-f",
            "null",
            "-",
        ])
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .context("Failed to spawn ffmpeg for low-res and scene-detection pass")?;

    let mut stdout = child
        .stdout
        .take()
        .ok_or_else(|| anyhow!("Failed to capture ffmpeg stdout"))?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or_else(|| anyhow!("Failed to capture ffmpeg stderr"))?;
    let stderr_task = tokio::spawn(async move {
        let mut output = Vec::new();
        stderr.read_to_end(&mut output).await?;
        Ok::<_, std::io::Error>(output)
    });

    let mut samples = Vec::new();
    let mut prev_gray: Option<GrayImage> = None;
    let mut buf = vec![0u8; LOWRES_BYTES];
    let mut idx = 0usize;

    loop {
        let mut read_total = 0;
        while read_total < LOWRES_BYTES {
            let n = stdout.read(&mut buf[read_total..]).await?;
            if n == 0 {
                break;
            }
            read_total += n;
        }
        if read_total < LOWRES_BYTES {
            break;
        }

        spool
            .write_all(&buf)
            .await
            .context("Failed to write low-res frame spool")?;
        let gray = GrayImage::from_raw(LOWRES_W, LOWRES_H, buf.clone())
            .ok_or_else(|| anyhow!("Invalid low-res gray buffer"))?;
        let dhash = compute_dhash_main_canvas_gray(&gray);
        let fg_score = count_foreground_and_edges(&gray);
        let diff_from_prev = prev_gray
            .as_ref()
            .map(|p| pixel_diff_ratio(p, &gray))
            .unwrap_or(0.0);

        samples.push(LowResSample {
            timestamp_secs: (idx as f64) * 0.5,
            dhash,
            fg_score,
            diff_from_prev,
            gray: None,
        });
        prev_gray = Some(gray);
        idx += 1;
    }

    let status = child.wait().await?;
    spool
        .flush()
        .await
        .context("Failed to flush low-res frame spool")?;
    drop(spool);
    if !status.success() && samples.is_empty() {
        return Err(anyhow!("ffmpeg low-res stream exited with status {status}"));
    }

    let stderr = stderr_task.await??;
    let scene_timestamps = parse_showinfo_timestamps(&String::from_utf8_lossy(&stderr));
    Ok((samples, scene_timestamps))
}

/// Parses `pts_time:<seconds>` entries emitted by FFmpeg's `showinfo` filter.
pub fn parse_showinfo_timestamps(stderr: &str) -> Vec<f64> {
    let re = Regex::new(r"pts_time:([0-9]+(?:\.[0-9]+)?)").unwrap();
    re.captures_iter(stderr)
        .filter_map(|c| c[1].parse::<f64>().ok())
        .collect()
}

/// Searches `[win_start, win_end]` at 0.5s granularity for the last settled frame
/// before the next big change, prioritizing stability (`diff_from_prev < 0.035`) and completeness.
pub fn find_settled_frame_in_window(
    samples: &[LowResSample],
    win_start: f64,
    win_end: f64,
) -> Option<usize> {
    let indices: Vec<usize> = samples
        .iter()
        .enumerate()
        .filter(|(_, s)| s.timestamp_secs >= win_start && s.timestamp_secs <= win_end)
        .map(|(i, _)| i)
        .collect();

    if indices.is_empty() {
        return None;
    }

    // Prefer frames that have settled (low change vs previous 0.5s) and don't immediately precede a cut.
    let settled: Vec<usize> = indices
        .iter()
        .copied()
        .filter(|&i| samples[i].diff_from_prev < 0.035)
        .collect();

    let pool = if settled.is_empty() {
        &indices
    } else {
        &settled
    };

    // Pick the most complete settled frame; on near-ties (within 5% fg_score), pick the latest one.
    let max_fg = pool
        .iter()
        .map(|&i| samples[i].fg_score)
        .max()
        .unwrap_or(0);
    let min_good_fg = ((max_fg as f64) * 0.95) as usize;

    pool.iter()
        .copied()
        .rev()
        .find(|&i| samples[i].fg_score >= min_good_fg)
        .or_else(|| pool.last().copied())
}

/// Deduplicates candidate indices using both `dHash` Hamming distance and `pixel_diff_ratio`,
/// keeping the most complete frame in each cluster rather than the first half-built one.
pub fn deduplicate_keeping_most_complete(
    samples: &[LowResSample],
    chosen: &BTreeMap<usize, FrameSource>,
    hamming_thresh: u32,
    max_frames: usize,
) -> Vec<(usize, FrameSource)> {
    let mut clusters: Vec<Vec<(usize, FrameSource)>> = Vec::new();

    for (&idx, &src) in chosen {
        let s = &samples[idx];
        let matches_prev = clusters
            .last()
            .and_then(|c| c.last())
            .map(|&(prev_idx, _)| {
                let p = &samples[prev_idx];
                let d_match = hamming_distance(p.dhash, s.dhash) <= hamming_thresh;
                let p_match = match (p.gray.as_ref(), s.gray.as_ref()) {
                    (Some(pg), Some(sg)) => pixel_diff_ratio(pg, sg) < 0.025,
                    _ => false,
                };
                d_match || p_match
            })
            .unwrap_or(false);

        if matches_prev {
            clusters.last_mut().unwrap().push((idx, src));
        } else {
            clusters.push(vec![(idx, src)]);
        }
    }

    let mut kept: Vec<(usize, FrameSource)> = clusters
        .into_iter()
        .map(|cluster| {
            // Keep the highest-priority source label, and the most complete frame (ties -> latest).
            let best_src = cluster
                .iter()
                .map(|(_, s)| *s)
                .max_by_key(|s| source_priority(*s))
                .unwrap_or(FrameSource::Baseline);
            let best_idx = cluster
                .iter()
                .map(|(i, _)| *i)
                .max_by(|&a, &b| {
                    samples[a]
                        .fg_score
                        .cmp(&samples[b].fg_score)
                        .then_with(|| a.cmp(&b))
                })
                .unwrap();
            (best_idx, best_src)
        })
        .collect();

    // Also run visual-superset pruning across adjacent surviving peaks within 60s.
    let mut pruned: Vec<(usize, FrameSource)> = Vec::new();
    for (idx, src) in kept.drain(..) {
        if let Some(&(prev_idx, _)) = pruned.last() {
            let dt = samples[idx].timestamp_secs - samples[prev_idx].timestamp_secs;
            let superset = match (samples[prev_idx].gray.as_ref(), samples[idx].gray.as_ref()) {
                (Some(pg), Some(cg)) => is_visual_superset(pg, cg),
                _ => false,
            };
            if dt <= 60.0 && superset {
                pruned.pop();
            }
        }
        pruned.push((idx, src));
    }

    if pruned.len() > max_frames {
        let step = pruned.len() as f64 / max_frames as f64;
        pruned = (0..max_frames)
            .map(|i| pruned[((i as f64) * step).floor() as usize])
            .collect();
    }

    pruned
}

/// Groups consecutive high-similarity 0.5s samples into clusters and returns the settled
/// peak index for each cluster right before a sudden shift.
pub fn pick_cluster_peaks(samples: &[LowResSample]) -> Vec<usize> {
    if samples.is_empty() {
        return Vec::new();
    }

    let mut peaks = Vec::new();
    let mut cluster_start = 0usize;

    for i in 1..=samples.len() {
        let cluster_closed = if i == samples.len() {
            true
        } else {
            let prev = &samples[i - 1];
            let curr = &samples[i];
            let anchor = &samples[cluster_start];
            hamming_distance(prev.dhash, curr.dhash) > 8
                || hamming_distance(anchor.dhash, curr.dhash) > 14
        };

        if cluster_closed {
            let end = i - 1;
            let len = end - cluster_start + 1;
            let peak_idx = if len >= 3
                && hamming_distance(samples[end - 2].dhash, samples[end - 1].dhash) <= 3
                && hamming_distance(samples[end - 1].dhash, samples[end].dhash) > 5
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

fn find_chapter_title(chapters: &[Chapter], ts: f64) -> Option<String> {
    chapters
        .iter()
        .find(|c| ts >= c.start_secs && ts <= c.end_secs)
        .map(|c| c.title.clone())
}

/// Computes a 64-bit dHash over the top 85% of an in-memory grayscale image.
fn compute_dhash_main_canvas_gray(gray: &GrayImage) -> u64 {
    let (w, h) = gray.dimensions();
    let crop_h = ((h as f64) * 0.85).round().max(16.0) as u32;
    let dyn_img = DynamicImage::ImageLuma8(gray.clone()).crop_imm(0, 0, w, crop_h.min(h));
    compute_dhash_from_image(&dyn_img)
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

/// Fraction of main-canvas pixels that differ by >18 luma levels between two aligned frames.
pub fn pixel_diff_ratio(a: &GrayImage, b: &GrayImage) -> f64 {
    let (w, h) = a.dimensions();
    if b.dimensions() != (w, h) || w == 0 || h == 0 {
        return 1.0;
    }
    let eval_h = ((h as f64) * 0.85).round() as u32;
    let mut changed = 0usize;
    let mut total = 0usize;
    for y in 0..eval_h {
        for x in 0..w {
            total += 1;
            if a.get_pixel(x, y)[0].abs_diff(b.get_pixel(x, y)[0]) > 18 {
                changed += 1;
            }
        }
    }
    if total == 0 {
        0.0
    } else {
        changed as f64 / total as f64
    }
}

fn count_foreground_and_edges(gray: &GrayImage) -> usize {
    let (w, h) = gray.dimensions();
    let eval_h = ((h as f64) * 0.85).round() as u32;
    let bg = estimate_bg_luma(gray, w, eval_h);
    let mut count = 0usize;
    for y in 0..eval_h.saturating_sub(1) {
        for x in 0..w.saturating_sub(1) {
            let p = gray.get_pixel(x, y)[0];
            if p.abs_diff(bg) > 22 {
                count += 1;
            }
        }
    }
    count
}

/// Checks whether frame `curr` visually contains nearly all foreground content of `prev`
/// at the same positions plus strictly more foreground additions.
pub fn is_visual_superset(prev: &GrayImage, curr: &GrayImage) -> bool {
    let (w, h) = prev.dimensions();
    if curr.dimensions() != (w, h) || w < 16 || h < 16 {
        return false;
    }

    let eval_h = ((h as f64) * 0.85).round() as u32;
    let bg_prev = estimate_bg_luma(prev, w, eval_h);
    let bg_curr = estimate_bg_luma(curr, w, eval_h);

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

/// Runs OCR (dual-PSM TSV using `floor(75% CPU cores)`) and classifies the selected HD frames,
/// keeping the most complete frame when two frames share identical OCR text.
pub async fn select_and_classify_frames(
    candidates: Vec<CandidateFrame>,
    config: &PipelineConfig,
    images_dir: &Path,
) -> Result<Vec<FrameInfo>> {
    let (candidate_tx, candidate_rx) = mpsc::channel(candidates.len().max(1));
    for candidate in candidates {
        candidate_tx
            .send(candidate)
            .await
            .map_err(|_| anyhow!("Failed to queue candidate frame for classification"))?;
    }
    drop(candidate_tx);
    select_and_classify_frame_stream(candidate_rx, config, images_dir).await
}

/// Runs OCR and classification as each extracted HD frame becomes available.
pub async fn select_and_classify_frame_stream(
    mut candidate_rx: mpsc::Receiver<CandidateFrame>,
    config: &PipelineConfig,
    images_dir: &Path,
) -> Result<Vec<FrameInfo>> {
    std::fs::create_dir_all(images_dir).context("Failed to create images directory")?;

    let sem = Arc::new(Semaphore::new(crate::recommended_threads()));
    let mut analyzed = Vec::new();
    let mut tasks = JoinSet::new();

    while let Some(cand) = candidate_rx.recv().await {
        let permit = sem.clone().acquire_owned().await?;
        let do_ocr = config.run_ocr;
        tasks.spawn(async move {
            let _permit = permit;
            let prep_path = cand.path.clone();
            let (temp_pre, visual_stats) = tokio::task::spawn_blocking(move || {
                let image = image::open(&prep_path).ok();
                let temp_pre = if do_ocr {
                    image
                        .as_ref()
                        .and_then(|img| preprocess_for_ocr(&prep_path, img))
                } else {
                    None
                };
                let visual_stats = image.as_ref().map(sample_visual_stats);
                (temp_pre, visual_stats)
            })
            .await
            .unwrap_or((None, None));
            let ocr = run_ocr_with_preprocessed(&cand.path, temp_pre, do_ocr).await;
            let kind =
                classify_frame_with_stats(visual_stats.unwrap_or((0.0, 0.0, 0.0)), &ocr.text);
            (cand, ocr, kind)
        });
    }

    while let Some(result) = tasks.join_next().await {
        match result {
            Ok(item) => analyzed.push(item),
            Err(error) => return Err(anyhow!("Frame OCR/classification task failed: {error}")),
        }
    }
    analyzed.sort_by(|a, b| a.0.timestamp_secs.total_cmp(&b.0.timestamp_secs));

    let mut kept_indices = Vec::new();
    for (idx, (cand, ocr, kind)) in analyzed.iter().enumerate() {
        if *kind != FrameKind::LowValue
            || !ocr.text.trim().is_empty()
            || cand.source == FrameSource::ChapterStart
            || cand.source == FrameSource::SceneChange
        {
            kept_indices.push(idx);
        }
    }
    if kept_indices.is_empty() {
        kept_indices = (0..analyzed.len()).collect();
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
        if std::fs::rename(&cand.path, &dest).is_err() {
            std::fs::copy(&cand.path, &dest).with_context(|| {
                format!(
                    "Failed to save frame PNG from {} to {}",
                    cand.path.display(),
                    dest.display()
                )
            })?;
            let _ = std::fs::remove_file(&cand.path);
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
            raw_ocr_text: None,
            ai_cleaned: false,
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
    let Ok(img) = image::open(image_path) else {
        return classify_frame_with_stats((0.0, 0.0, 0.0), ocr_text);
    };
    classify_frame_with_image(&img, ocr_text)
}

fn classify_frame_with_image(img: &DynamicImage, ocr_text: &str) -> FrameKind {
    classify_frame_with_stats(sample_visual_stats(img), ocr_text)
}

fn classify_frame_with_stats(
    (bright_ratio, dark_ratio, edge_density): (f64, f64, f64),
    ocr_text: &str,
) -> FrameKind {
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

    let line_count = ocr_text.lines().count();
    let pipe_lines = ocr_text.lines().filter(|l| l.contains('|')).count();
    if pipe_lines >= 2 && line_count >= 3 {
        return FrameKind::Table;
    }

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

fn sample_visual_stats(img: &DynamicImage) -> (f64, f64, f64) {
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
    fn settled_window_picks_most_complete_stable_frame() {
        let blank = GrayImage::from_pixel(64, 36, Luma([30]));
        let samples = vec![
            LowResSample {
                timestamp_secs: 0.0,
                dhash: 0,
                fg_score: 10,
                diff_from_prev: 0.10,
                gray: Some(blank.clone()),
            },
            LowResSample {
                timestamp_secs: 0.5,
                dhash: 1,
                fg_score: 120,
                diff_from_prev: 0.01,
                gray: Some(blank.clone()),
            },
            LowResSample {
                timestamp_secs: 1.0,
                dhash: 1,
                fg_score: 122,
                diff_from_prev: 0.01,
                gray: Some(blank),
            },
        ];
        assert_eq!(find_settled_frame_in_window(&samples, 0.0, 2.0), Some(2));
    }

    #[test]
    fn dedup_keeps_most_complete_frame_over_half_built_first_frame() {
        let blank = GrayImage::from_pixel(64, 36, Luma([30]));
        let samples = vec![
            LowResSample {
                timestamp_secs: 1.0,
                dhash: 0b0001,
                fg_score: 50,
                diff_from_prev: 0.01,
                gray: Some(blank.clone()),
            },
            LowResSample {
                timestamp_secs: 2.0,
                dhash: 0b0011,
                fg_score: 200,
                diff_from_prev: 0.01,
                gray: Some(blank),
            },
        ];
        let mut chosen = BTreeMap::new();
        chosen.insert(0, FrameSource::Baseline);
        chosen.insert(1, FrameSource::Baseline);
        let kept = deduplicate_keeping_most_complete(&samples, &chosen, 6, 50);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].0, 1);
    }

    #[test]
    fn parses_ffmpeg_showinfo_scene_timestamps() {
        let log = "[Parsed_showinfo_2 @ 0x1] n:0 pts:120 pts_time:12.500 pos:123\n\
                   [Parsed_showinfo_2 @ 0x1] n:1 pts:450 pts_time:45.250 pos:456\n";
        assert_eq!(parse_showinfo_timestamps(log), vec![12.5, 45.25]);
    }

    #[tokio::test]
    async fn populates_chosen_grays_from_spool_offsets() {
        let spool_path = std::env::temp_dir().join(format!(
            "justnotes-lowres-test-{}.raw",
            uuid::Uuid::new_v4()
        ));
        let _spool_guard = LowResSpoolGuard(spool_path.clone());

        let mut spool = vec![7; LOWRES_BYTES];
        spool.extend(vec![42; LOWRES_BYTES]);
        std::fs::write(&spool_path, spool).unwrap();

        let mut samples = vec![
            LowResSample {
                timestamp_secs: 0.0,
                dhash: 0,
                fg_score: 0,
                diff_from_prev: 0.0,
                gray: None,
            },
            LowResSample {
                timestamp_secs: 0.5,
                dhash: 0,
                fg_score: 0,
                diff_from_prev: 0.0,
                gray: None,
            },
        ];

        populate_chosen_grays(&spool_path, &mut samples, &[1])
            .await
            .unwrap();

        assert!(samples[0].gray.is_none());
        assert_eq!(samples[1].gray.as_ref().unwrap().get_pixel(0, 0).0, [42]);
    }
}
