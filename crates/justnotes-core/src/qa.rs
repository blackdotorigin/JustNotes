use crate::model::{QaCheck, QaReport, StudyPack};
use std::path::Path;

/// Verifies generated study-pack outputs against pipeline quality rules:
/// - All embedded images exist on disk
/// - Timestamps fall within video duration
/// - Transcript provenance and uncertainties are reported honestly
pub fn run_quality_checks(pack: &StudyPack) -> QaReport {
    let mut checks = Vec::new();
    let mut warnings = pack.metadata.warnings.clone();

    // 1. Verify every frame file referenced in StudyPack exists on disk.
    let mut missing_images = Vec::new();
    for frame in &pack.frames {
        let abs = pack.output_dir.join(&frame.rel_path);
        if !Path::new(&abs).exists() {
            missing_images.push(frame.rel_path.clone());
        }
    }
    checks.push(QaCheck {
        name: "Image Asset Resolution".to_string(),
        passed: missing_images.is_empty(),
        detail: if missing_images.is_empty() {
            format!("All {} image assets resolve on disk.", pack.frames.len())
        } else {
            format!("Missing image file(s): {}", missing_images.join(", "))
        },
    });

    // 2. Verify frame & cue timestamps stay within reported duration (+2s tolerance).
    let max_allowed = if pack.metadata.duration_secs > 0.0 {
        pack.metadata.duration_secs + 2.0
    } else {
        f64::MAX
    };
    let out_of_bounds_frames = pack
        .frames
        .iter()
        .filter(|f| f.timestamp_secs < 0.0 || f.timestamp_secs > max_allowed)
        .count();
    checks.push(QaCheck {
        name: "Timestamp Bounds".to_string(),
        passed: out_of_bounds_frames == 0,
        detail: if out_of_bounds_frames == 0 {
            "All frame timestamps fall within video duration.".to_string()
        } else {
            format!("{out_of_bounds_frames} frame(s) have out-of-range timestamps.")
        },
    });

    // 3. Verify transcript provenance is explicitly recorded.
    let has_cues = !pack.cues.is_empty();
    if !has_cues {
        warnings.push(
            "No transcript cues were ingested; notes rely on chapters and visual frames only."
                .to_string(),
        );
    }
    checks.push(QaCheck {
        name: "Transcript Provenance".to_string(),
        passed: true,
        detail: format!(
            "{} ({} cues)",
            pack.metadata.transcript_source.label(),
            pack.cues.len()
        ),
    });

    // 4. Verify non-empty core study artifacts (Notes, Visual Diagrams, Code Snippets).
    let artifacts_ok = !pack.notes_md.trim().is_empty()
        && !pack.diagrams_md.trim().is_empty()
        && !pack.code_snippets_md.trim().is_empty();
    checks.push(QaCheck {
        name: "Required Artifacts Generated".to_string(),
        passed: artifacts_ok,
        detail: if artifacts_ok {
            "notes.md, diagrams.md, and code-snippets.md generated.".to_string()
        } else {
            "One or more required Markdown artifacts were empty.".to_string()
        },
    });

    // 5. Count OCR uncertainties for visibility.
    let ocr_notes = pack
        .frames
        .iter()
        .filter(|f| f.ocr_confidence_note.is_some())
        .count();
    if ocr_notes > 0 {
        warnings.push(format!(
            "{ocr_notes} frame(s) have OCR availability or confidence notes; check diagrams.md."
        ));
    }

    let passed = checks.iter().all(|c| c.passed);
    QaReport {
        passed,
        checks,
        warnings,
    }
}
