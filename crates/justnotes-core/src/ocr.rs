use image::imageops::FilterType;
use image::{DynamicImage, GrayImage, Luma};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;

/// Result of running OCR on a captured frame.
#[derive(Debug, Clone)]
pub struct OcrResult {
    pub text: String,
    pub confidence_note: Option<String>,
}

/// Extracts visible text from an image using `tesseract` CLI with adaptive
/// dark/light polarity normalization and 2x upscaling for crisp text/code recognition.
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

/// Builds a temporary grayscale image with adaptive polarity (inverts dark-mode frames
/// so text is always dark-on-light for Tesseract) and upscales small frames 2x.
fn preprocess_for_ocr(image_path: &Path) -> Option<PathBuf> {
    let img = image::open(image_path).ok()?;
    let preprocessed = prepare_ocr_image(&img);

    let stem = image_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("frame");
    let tmp_path = std::env::temp_dir().join(format!("justnotes_ocr_{stem}_{}.png", std::process::id()));
    preprocessed.save(&tmp_path).ok()?;
    Some(tmp_path)
}

/// Pure-Rust adaptive OCR preprocessing suitable for both light slides and dark IDEs/whiteboards.
pub fn prepare_ocr_image(img: &DynamicImage) -> GrayImage {
    let gray = img.to_luma8();
    let (w, h) = gray.dimensions();

    // Sample average luma to detect dark-mode UI/IDE/whiteboards vs light-mode slides.
    let mut sum: u64 = 0;
    let mut count: u64 = 0;
    for y in (0..h).step_by(4) {
        for x in (0..w).step_by(4) {
            sum += gray.get_pixel(x, y)[0] as u64;
            count += 1;
        }
    }
    let mean_luma = if count > 0 { sum / count } else { 128 };
    let is_dark_bg = mean_luma < 120;

    let mut adjusted = GrayImage::new(w, h);
    for (x, y, px) in gray.enumerate_pixels() {
        let mut v = px[0];
        if is_dark_bg {
            v = 255 - v;
        }
        // Mild contrast stretch to sharpen anti-aliased text on light background.
        let stretched = if v < 40 {
            0
        } else if v > 235 {
            255
        } else {
            (((v - 40) as u32 * 255) / 195) as u8
        };
        adjusted.put_pixel(x, y, Luma([stretched]));
    }

    if w < 2000 {
        let dyn_img = DynamicImage::ImageLuma8(adjusted);
        dyn_img
            .resize_exact(w * 2, h * 2, FilterType::CatmullRom)
            .to_luma8()
    } else {
        adjusted
    }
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
    // Keep common structural code closings/tokens intact.
    if matches!(line, "{" | "}" | "};" | ");" | "]" | "],") {
        return false;
    }

    let alnum = line.chars().filter(|c| c.is_ascii_alphanumeric()).count();
    let has_dingbat = line
        .chars()
        .any(|c| matches!(c, '©' | '®' | '™' | '°' | '•' | '»' | '«'));

    // Single isolated character (except digits/braces handled above) is almost always an icon misread.
    if line.chars().count() <= 2 && alnum <= 1 {
        return true;
    }
    // Dingbat symbol lines with negligible real text are toolbar/sidebar icon artifacts.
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
    use image::RgbImage;

    #[test]
    fn cleans_icon_noise_while_keeping_code_structure() {
        let raw = "  public class Main {\n@\n®\n© #\n   int x = 1;\n}\n";
        let cleaned = clean_ocr_text(raw);
        assert_eq!(cleaned, "public class Main {\nint x = 1;\n}");
        assert!(assess_ocr_quality(&cleaned).is_none());
        assert!(assess_ocr_quality("### @@@ %%% $$$ *** !!!").is_some());
    }

    #[test]
    fn inverts_dark_backgrounds_and_preserves_light_slides() {
        let dark = DynamicImage::ImageRgb8(RgbImage::from_pixel(100, 100, image::Rgb([30, 30, 30])));
        let out_dark = prepare_ocr_image(&dark);
        assert_eq!(out_dark.dimensions(), (200, 200));
        assert!(out_dark.get_pixel(10, 10)[0] > 200);

        let light = DynamicImage::ImageRgb8(RgbImage::from_pixel(100, 100, image::Rgb([245, 245, 245])));
        let out_light = prepare_ocr_image(&light);
        assert!(out_light.get_pixel(10, 10)[0] > 200);
    }
}
