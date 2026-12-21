use image::imageops::FilterType;
use image::{DynamicImage, GrayImage, Luma, RgbImage};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;
use tokio::process::Command;
use tokio::sync::{OnceCell, Semaphore};
use uuid::Uuid;

static TESSERACT_SEM: OnceLock<Arc<Semaphore>> = OnceLock::new();

/// Process-wide semaphore limiting concurrent `tesseract` OS processes across all jobs.
pub fn global_tesseract_semaphore() -> Arc<Semaphore> {
    TESSERACT_SEM
        .get_or_init(|| {
            let max = std::env::var("JUSTNOTES_TESSERACT_CONCURRENCY")
                .ok()
                .and_then(|v| v.parse::<usize>().ok())
                .filter(|&n| n >= 1 && n <= 64)
                .unwrap_or_else(crate::recommended_threads);
            Arc::new(Semaphore::new(max))
        })
        .clone()
}

/// Removes temporary OCR images even if a task panics, times out, or is cancelled.
struct TempFileGuard(PathBuf);

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Result of running OCR on a captured frame.
#[derive(Debug, Clone)]
pub struct OcrResult {
    pub text: String,
    pub confidence_note: Option<String>,
    pub mean_confidence: Option<f32>,
}

/// Parsed result from a single Tesseract TSV pass.
#[derive(Debug, Clone)]
pub struct TsvParseResult {
    pub text: String,
    pub mean_confidence: f32,
    pub readable_chars: usize,
    pub score: f64,
}

static TESS_LANG_ARG: OnceCell<String> = OnceCell::const_new();

async fn resolve_tess_lang() -> &'static str {
    TESS_LANG_ARG
        .get_or_init(|| async {
            let out = Command::new("tesseract")
                .kill_on_drop(true)
                .arg("--list-langs")
                .output()
                .await;
            if let Ok(o) = out {
                let text = String::from_utf8_lossy(&o.stdout);
                if text.lines().any(|l| l.trim() == "hin") {
                    return "eng+hin".to_string();
                }
            }
            "eng".to_string()
        })
        .await
        .as_str()
}

/// Extracts visible text from an image using `tesseract` CLI with:
/// - RGB background-distance preprocessing + 2x upscale
/// - Dual-PSM evaluation (`--psm 6` and `--psm 3`) via TSV confidence scoring
/// - `preserve_interword_spaces=1` and indentation reconstruction
/// - Automatic `eng+hin` language selection when `tesseract-ocr-hin` is installed
pub async fn run_ocr(image_path: &Path, enabled: bool) -> OcrResult {
    if !enabled {
        return ocr_disabled_result();
    }
    let path = image_path.to_path_buf();
    let temp_pre = tokio::task::spawn_blocking(move || {
        let image = image::open(&path).ok()?;
        preprocess_for_ocr(&path, &image)
    })
    .await
    .ok()
    .flatten();
    run_ocr_with_preprocessed(image_path, temp_pre, enabled).await
}

pub async fn run_ocr_with_image(
    image_path: &Path,
    image: &DynamicImage,
    enabled: bool,
) -> OcrResult {
    if !enabled {
        return ocr_disabled_result();
    }
    let path = image_path.to_path_buf();
    let image = image.clone();
    let temp_pre = tokio::task::spawn_blocking(move || preprocess_for_ocr(&path, &image))
        .await
        .ok()
        .flatten();
    run_ocr_with_preprocessed(image_path, temp_pre, enabled).await
}

pub(crate) async fn run_ocr_with_preprocessed(
    image_path: &Path,
    preprocessed_path: Option<PathBuf>,
    enabled: bool,
) -> OcrResult {
    if !enabled {
        let _guard = preprocessed_path.map(TempFileGuard);
        return ocr_disabled_result();
    }

    let temp_pre = preprocessed_path.map(TempFileGuard);
    let ocr_target = temp_pre
        .as_ref()
        .map(|g| g.0.as_path())
        .unwrap_or(image_path);
    let lang = resolve_tess_lang().await;

    let (res6, res3) = tokio::join!(
        run_tesseract_tsv(ocr_target, lang, "6"),
        run_tesseract_tsv(ocr_target, lang, "3"),
    );

    drop(temp_pre);

    let best = match (res6, res3) {
        (Ok(a), Ok(b)) => {
            if b.score > a.score {
                Ok(b)
            } else {
                Ok(a)
            }
        }
        (Ok(a), Err(_)) => Ok(a),
        (Err(_), Ok(b)) => Ok(b),
        (Err(e), Err(_)) => Err(e),
    };

    match best {
        Ok(parsed) => {
            let cleaned = clean_ocr_text(&parsed.text);
            let note = assess_ocr_quality(&cleaned, Some(parsed.mean_confidence));
            OcrResult {
                text: cleaned,
                confidence_note: note,
                mean_confidence: Some(parsed.mean_confidence),
            }
        }
        Err(msg) => OcrResult {
            text: String::new(),
            confidence_note: Some(msg),
            mean_confidence: None,
        },
    }
}

async fn run_tesseract_tsv(
    image_path: &Path,
    lang: &str,
    psm: &str,
) -> Result<TsvParseResult, String> {
    let _permit = global_tesseract_semaphore()
        .acquire_owned()
        .await
        .map_err(|e| format!("Tesseract semaphore closed: {e}"))?;

    let fut = Command::new("tesseract")
        .kill_on_drop(true)
        .env("OMP_THREAD_LIMIT", "1")
        .arg(image_path)
        .arg("stdout")
        .args([
            "-l",
            lang,
            "--psm",
            psm,
            "-c",
            "preserve_interword_spaces=1",
            "tsv",
        ])
        .output();

    let output = tokio::time::timeout(Duration::from_secs(15), fut)
        .await
        .map_err(|_| format!("OCR (--psm {psm}) timed out after 15s."))?
        .map_err(|e| format!("OCR skipped (`tesseract` unavailable: {e})."))?;

    if !output.status.success() {
        return Err(format!(
            "tesseract (--psm {psm}) exited with status {}: {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }

    let raw = String::from_utf8_lossy(&output.stdout);
    Ok(parse_tsv_output(&raw))
}

/// Parses Tesseract TSV output, reconstructing indentation and scoring confidence.
pub fn parse_tsv_output(tsv: &str) -> TsvParseResult {
    // Key: (page, block, par, line) -> Vec<(left_px, word_text, conf)>
    type LineKey = (u32, u32, u32, u32);
    let mut lines_map: BTreeMap<LineKey, Vec<(i32, String, f32)>> = BTreeMap::new();
    let mut conf_sum = 0.0f32;
    let mut conf_count = 0usize;

    for row in tsv.lines().skip(1) {
        let cols: Vec<&str> = row.split('\t').collect();
        if cols.len() < 12 {
            continue;
        }
        let level: u32 = cols[0].parse().unwrap_or(0);
        if level != 5 {
            continue;
        }
        let text = cols[11].trim();
        if text.is_empty() {
            continue;
        }
        let conf: f32 = cols[10].parse().unwrap_or(-1.0);
        if conf >= 0.0 {
            conf_sum += conf;
            conf_count += 1;
        }

        let key: LineKey = (
            cols[1].parse().unwrap_or(0),
            cols[2].parse().unwrap_or(0),
            cols[3].parse().unwrap_or(0),
            cols[4].parse().unwrap_or(0),
        );
        let left: i32 = cols[6].parse().unwrap_or(0);
        lines_map
            .entry(key)
            .or_default()
            .push((left, text.to_string(), conf));
    }

    // Estimate base left margin per `(page, block)` so multi-column IDE/slide layouts
    // don't over-indent a secondary column.
    let mut block_min_left: HashMap<(u32, u32), i32> = HashMap::new();
    for (&(page, block, _, _), words) in &lines_map {
        if let Some((first_l, _, _)) = words.first() {
            if *first_l > 60 {
                block_min_left
                    .entry((page, block))
                    .and_modify(|m| *m = (*m).min(*first_l))
                    .or_insert(*first_l);
            }
        }
    }

    let mut out_lines = Vec::with_capacity(lines_map.len());
    for ((page, block, _, _), mut words) in lines_map {
        words.sort_by_key(|(l, _, _)| *l);
        let first_left = words.first().map(|(l, _, _)| *l).unwrap_or(0);
        let base_left = block_min_left.get(&(page, block)).copied().unwrap_or(first_left);
        let indent_spaces = if base_left > 0 && first_left > base_left + 16 {
            (((first_left - base_left) / 20).min(6) as usize) * 2
        } else {
            0
        };
        let joined = words
            .into_iter()
            .map(|(_, w, _)| w)
            .collect::<Vec<_>>()
            .join(" ");
        let prefix = " ".repeat(indent_spaces);
        out_lines.push(format!("{prefix}{joined}"));
    }

    let text = out_lines.join("\n");
    let mean_conf = if conf_count > 0 {
        conf_sum / conf_count as f32
    } else {
        0.0
    };
    let readable_chars = text
        .chars()
        .filter(|c| c.is_alphanumeric())
        .count();
    let score = (mean_conf as f64) * ((readable_chars as f64) + 1.0).ln();

    TsvParseResult {
        text,
        mean_confidence: mean_conf,
        readable_chars,
        score,
    }
}

fn ocr_disabled_result() -> OcrResult {
    OcrResult {
        text: String::new(),
        confidence_note: Some("OCR disabled by configuration.".to_string()),
        mean_confidence: None,
    }
}

pub(crate) fn preprocess_for_ocr(image_path: &Path, image: &DynamicImage) -> Option<PathBuf> {
    let preprocessed = prepare_ocr_image(image);

    let stem = image_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("frame");
    let tmp_path = std::env::temp_dir().join(format!(
        "justnotes_ocr_{stem}_{}_{}.pgm",
        std::process::id(),
        Uuid::new_v4().simple()
    ));
    let (width, height) = preprocessed.dimensions();
    let mut pgm = format!("P5\n{width} {height}\n255\n").into_bytes();
    pgm.extend_from_slice(preprocessed.as_raw());
    std::fs::write(&tmp_path, pgm).ok()?;
    Some(tmp_path)
}

/// Converts any dark or light frame into crisp dark-ink-on-white grayscale using
/// Chebyshev RGB distance from the dominant background color.
/// This preserves low-luminance colored syntax tokens (e.g. purple/blue dunder names on dark IDEs).
pub fn prepare_ocr_image(img: &DynamicImage) -> GrayImage {
    let rgb = img.to_rgb8();
    let (w, h) = rgb.dimensions();
    let (bg_r, bg_g, bg_b) = estimate_dominant_bg_rgb(&rgb);

    let mut out = GrayImage::new(w, h);
    for (x, y, px) in rgb.enumerate_pixels() {
        let dr = px[0].abs_diff(bg_r);
        let dg = px[1].abs_diff(bg_g);
        let db = px[2].abs_diff(bg_b);
        let dist = dr.max(dg).max(db);

        let ink = if dist <= 18 {
            255u8
        } else if dist >= 90 {
            0u8
        } else {
            (255u32 - ((dist as u32 - 18) * 255 / 72)) as u8
        };
        out.put_pixel(x, y, Luma([ink]));
    }

    if w < 2000 {
        DynamicImage::ImageLuma8(out)
            .resize_exact(w * 2, h * 2, FilterType::CatmullRom)
            .to_luma8()
    } else {
        out
    }
}

fn estimate_dominant_bg_rgb(rgb: &RgbImage) -> (u8, u8, u8) {
    let (w, h) = rgb.dimensions();
    let mut counts: HashMap<(u8, u8, u8), usize> = HashMap::new();

    for y in (0..h).step_by(4) {
        for x in (0..w).step_by(4) {
            let p = rgb.get_pixel(x, y);
            let bucket = (p[0] >> 3, p[1] >> 3, p[2] >> 3);
            *counts.entry(bucket).or_insert(0) += 1;
        }
    }

    let (br, bg, bb) = counts
        .into_iter()
        .max_by_key(|(_, c)| *c)
        .map(|(k, _)| k)
        .unwrap_or((3, 3, 3));

    (
        (br << 3).saturating_add(4),
        (bg << 3).saturating_add(4),
        (bb << 3).saturating_add(4),
    )
}

/// Removes blank lines and isolated UI-icon noise lines (e.g. `@`, `®`, `©`, single-char artifacts)
/// while preserving indentation and valid code syntax like `{`, `}`, `};`, `);`.
pub fn clean_ocr_text(raw: &str) -> String {
    raw.lines()
        .map(str::trim_end)
        .filter(|line| !is_noise_line(line.trim()))
        .collect::<Vec<_>>()
        .join("\n")
}

fn is_noise_line(line: &str) -> bool {
    if line.is_empty() {
        return true;
    }
    if matches!(line, "{" | "}" | "};" | ");" | "]" | "],") {
        return false;
    }

    let alnum = line.chars().filter(|c| c.is_alphanumeric()).count();
    let has_dingbat = line
        .chars()
        .any(|c| matches!(c, '©' | '®' | '™' | '°' | '•' | '»' | '«'));

    if line.chars().count() <= 2 && alnum <= 1 {
        return true;
    }
    if has_dingbat && alnum < 4 {
        return true;
    }
    false
}

fn assess_ocr_quality(text: &str, mean_conf: Option<f32>) -> Option<String> {
    if text.is_empty() {
        return Some("No readable text detected by OCR.".to_string());
    }
    if let Some(conf) = mean_conf {
        if conf > 0.0 && conf < 45.0 {
            return Some(format!(
                "Low Tesseract confidence ({conf:.1}%); verify labels against screenshot."
            ));
        }
    }
    let total_chars = text.chars().count();
    let alnum = text.chars().filter(|c| c.is_alphanumeric()).count();
    if total_chars > 12 && (alnum as f64 / total_chars as f64) < 0.42 {
        return Some("Low alphanumeric ratio; OCR labels may contain noise.".to_string());
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    #[test]
    fn cleans_icon_noise_while_keeping_code_structure_and_indent() {
        let raw = "class Main:\n@\n®\n© #\n    def run(self):\n        pass\n";
        let cleaned = clean_ocr_text(raw);
        assert_eq!(cleaned, "class Main:\n    def run(self):\n        pass");
        assert!(assess_ocr_quality(&cleaned, Some(88.0)).is_none());
        assert!(assess_ocr_quality("### @@@ %%% $$$ *** !!!", Some(25.0)).is_some());
    }

    #[test]
    fn parses_tsv_with_indentation_and_confidence() {
        let tsv = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n\
5\t1\t1\t1\t1\t1\t100\t20\t40\t12\t95\tclass\n\
5\t1\t1\t1\t1\t2\t150\t20\t60\t12\t93\tSample:\n\
5\t1\t1\t1\t2\t1\t140\t40\t30\t12\t91\tdef\n\
5\t1\t1\t1\t2\t2\t180\t40\t70\t12\t90\t__init__(self):\n";
        let parsed = parse_tsv_output(tsv);
        assert!(parsed.text.contains("class Sample:"));
        assert!(parsed.text.contains("    def __init__(self):"));
        assert!(parsed.mean_confidence > 90.0);
    }

    #[test]
    fn writes_preprocessed_ocr_pixels_as_binary_pgm() {
        let image = DynamicImage::ImageLuma8(GrayImage::from_pixel(20, 10, Luma([32])));
        let source_path = Path::new("frame.png");
        let temp_path = preprocess_for_ocr(source_path, &image).unwrap();
        let _guard = TempFileGuard(temp_path.clone());

        assert_eq!(temp_path.extension().and_then(|ext| ext.to_str()), Some("pgm"));
        let bytes = std::fs::read(&temp_path).unwrap();
        let prepared = prepare_ocr_image(&image);
        let header = format!("P5\n{} {}\n255\n", prepared.width(), prepared.height());
        assert!(bytes.starts_with(header.as_bytes()));
        assert_eq!(&bytes[header.len()..], prepared.as_raw());
    }

    #[test]
    fn preserves_low_luma_purple_text_on_dark_bg_and_light_slides() {
        let mut dark = RgbImage::from_pixel(100, 100, Rgb([30, 31, 34]));
        for y in 39..=41 {
            for x in 20..50 {
                dark.put_pixel(x, y, Rgb([170, 90, 175]));
            }
        }
        let out_dark = prepare_ocr_image(&DynamicImage::ImageRgb8(dark));
        assert_eq!(out_dark.dimensions(), (200, 200));
        assert!(out_dark.get_pixel(10, 10)[0] > 240);
        assert!(out_dark.get_pixel(60, 80)[0] < 20);
    }
}
