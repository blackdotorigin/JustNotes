use image::imageops::FilterType;
use image::{DynamicImage, GrayImage, Luma, RgbImage};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;

/// Result of running OCR on a captured frame.
#[derive(Debug, Clone)]
pub struct OcrResult {
    pub text: String,
    pub confidence_note: Option<String>,
}

/// Extracts visible text from an image using `tesseract` CLI with RGB background-distance
/// contrast normalization and 2x upscaling so colored syntax and diagrams stay sharp.
pub async fn run_ocr(image_path: &Path, enabled: bool) -> OcrResult {
    if !enabled {
        return OcrResult {
            text: String::new(),
            confidence_note: Some("OCR disabled by configuration.".to_string()),
        };
    }

    let temp_pre = preprocess_for_ocr(image_path);
    let ocr_target = temp_pre.as_deref().unwrap_or(image_path);

    let fut = Command::new("tesseract")
        .env("OMP_THREAD_LIMIT", "1")
        .arg(ocr_target)
        .arg("stdout")
        .args(["--psm", "6"])
        .output();

    let output = tokio::time::timeout(Duration::from_secs(15), fut).await;

    if let Some(ref tmp) = temp_pre {
        let _ = std::fs::remove_file(tmp);
    }

    let output = match output {
        Ok(res) => res,
        Err(_) => {
            return OcrResult {
                text: String::new(),
                confidence_note: Some(
                    "OCR timed out after 15s; rely on original screenshot.".to_string(),
                ),
            };
        }
    };

    match output {
        Ok(out) if out.status.success() => {
            let raw = String::from_utf8_lossy(&out.stdout);
            let cleaned = clean_ocr_text(&raw);
            let note = assess_ocr_quality(&cleaned);
            OcrResult {
                text: cleaned,
                confidence_note: note,
            }
        }
        Ok(out) => OcrResult {
            text: String::new(),
            confidence_note: Some(format!(
                "tesseract exited with status {}: {}",
                out.status,
                String::from_utf8_lossy(&out.stderr).trim()
            )),
        },
        Err(err) => OcrResult {
            text: String::new(),
            confidence_note: Some(format!(
                "OCR skipped (`tesseract` unavailable: {err}). Install `tesseract-ocr` to extract labels/code."
            )),
        },
    }
}

fn preprocess_for_ocr(image_path: &Path) -> Option<PathBuf> {
    let img = image::open(image_path).ok()?;
    let preprocessed = prepare_ocr_image(&img);

    let stem = image_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("frame");
    let tmp_path =
        std::env::temp_dir().join(format!("justnotes_ocr_{stem}_{}.png", std::process::id()));
    preprocessed.save(&tmp_path).ok()?;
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
/// while preserving valid code syntax like `{`, `}`, `};`, `);`.
pub fn clean_ocr_text(raw: &str) -> String {
    raw.lines()
        .map(str::trim)
        .filter(|line| !is_noise_line(line))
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

    let alnum = line.chars().filter(|c| c.is_ascii_alphanumeric()).count();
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

fn assess_ocr_quality(text: &str) -> Option<String> {
    if text.is_empty() {
        return Some("No readable text detected by OCR.".to_string());
    }
    let total_chars = text.chars().count();
    let alnum = text.chars().filter(|c| c.is_ascii_alphanumeric()).count();
    if total_chars > 12 && (alnum as f64 / total_chars as f64) < 0.45 {
        return Some("Low alphanumeric ratio; OCR labels may contain noise.".to_string());
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    #[test]
    fn cleans_icon_noise_while_keeping_code_structure() {
        let raw = "  public class Main {\n@\n®\n© #\n   int x = 1;\n}\n";
        let cleaned = clean_ocr_text(raw);
        assert_eq!(cleaned, "public class Main {\nint x = 1;\n}");
        assert!(assess_ocr_quality(&cleaned).is_none());
        assert!(assess_ocr_quality("### @@@ %%% $$$ *** !!!").is_some());
    }

    #[test]
    fn preserves_low_luma_purple_text_on_dark_bg_and_light_slides() {
        let mut dark = RgbImage::from_pixel(100, 100, Rgb([30, 31, 34]));
        // Low-luminance purple syntax color (like PyCharm `__init__`)
        for y in 39..=41 {
            for x in 20..50 {
                dark.put_pixel(x, y, Rgb([170, 90, 175]));
            }
        }
        let out_dark = prepare_ocr_image(&DynamicImage::ImageRgb8(dark));
        assert_eq!(out_dark.dimensions(), (200, 200));
        assert!(out_dark.get_pixel(10, 10)[0] > 240);
        assert!(out_dark.get_pixel(60, 80)[0] < 20);

        let mut light = RgbImage::from_pixel(100, 100, Rgb([248, 248, 248]));
        for y in 39..=41 {
            for x in 20..50 {
                light.put_pixel(x, y, Rgb([20, 90, 200]));
            }
        }
        let out_light = prepare_ocr_image(&DynamicImage::ImageRgb8(light));
        assert!(out_light.get_pixel(10, 10)[0] > 240);
        assert!(out_light.get_pixel(60, 80)[0] < 20);
    }
}
