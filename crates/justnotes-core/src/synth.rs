use crate::artifacts::render_all_artifacts;
use crate::model::{FrameInfo, QaReport, TranscriptCue, VideoMetadata};
use anyhow::Result;

/// Synthesized core learning artifacts (Notes, Visual Diagrams, Code Snippets).
#[derive(Debug, Clone)]
pub struct GeneratedArtifacts {
    pub notes_md: String,
    pub diagrams_md: String,
    pub code_snippets_md: String,
}

/// Pluggable synthesis backend (offline deterministic mode today; LLM/Vision adapters later).
pub trait StudySynthesizer: Send + Sync {
    fn synthesize(
        &self,
        metadata: &VideoMetadata,
        cues: &[TranscriptCue],
        frames: &[FrameInfo],
    ) -> Result<GeneratedArtifacts>;
}

/// Deterministic offline synthesizer grounded strictly in retrieved captions, chapters, and OCR.
#[derive(Debug, Default)]
pub struct OfflineSynthesizer;

impl StudySynthesizer for OfflineSynthesizer {
    fn synthesize(
        &self,
        metadata: &VideoMetadata,
        cues: &[TranscriptCue],
        frames: &[FrameInfo],
    ) -> Result<GeneratedArtifacts> {
        Ok(render_all_artifacts(metadata, cues, frames))
    }
}

/// Formats a complete `quality-report.md` document from `QaReport` and metadata.
pub fn render_quality_report_md(metadata: &VideoMetadata, qa: &QaReport) -> String {
    let mut out = String::new();
    out.push_str(&format!("# Quality Report — {}\n\n", metadata.title));
    out.push_str(&format!("- **Video ID**: `{}`\n", metadata.video_id));
    out.push_str(&format!(
        "- **Transcript provenance**: {} ({})\n",
        metadata.transcript_source.label(),
        metadata
            .transcript_language
            .as_deref()
            .unwrap_or("none")
    ));
    out.push_str(&format!(
        "- **Overall QA status**: {}\n\n",
        if qa.passed { "PASSED" } else { "WARNINGS / REVIEW REQUIRED" }
    ));

    out.push_str("## Verification Checks\n\n");
    out.push_str("| Check | Status | Details |\n| :--- | :--- | :--- |\n");
    for c in &qa.checks {
        let status = if c.passed { "PASS" } else { "FAIL" };
        out.push_str(&format!("| {} | {} | {} |\n", c.name, status, c.detail));
    }

    if !qa.warnings.is_empty() {
        out.push_str("\n## Warnings & Limitations\n\n");
        for w in &qa.warnings {
            out.push_str(&format!("- {w}\n"));
        }
    }

    out
}
