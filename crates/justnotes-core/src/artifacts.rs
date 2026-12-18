use crate::align::section_cues;
use crate::model::{FrameInfo, FrameKind, TranscriptCue, VideoMetadata};
use crate::synth::GeneratedArtifacts;
use crate::transcript::{format_timestamp, group_cues_into_blocks, youtube_timestamp_url};

/// Renders the 3 core learning artifacts: `notes.md`, `diagrams.md`, and `code-snippets.md`.
pub fn render_all_artifacts(
    metadata: &VideoMetadata,
    cues: &[TranscriptCue],
    frames: &[FrameInfo],
) -> GeneratedArtifacts {
    let notes_md = render_notes(metadata, cues, frames);
    let diagrams_md = render_diagrams(metadata, frames);
    let code_snippets_md = render_code_snippets(metadata, frames);

    GeneratedArtifacts {
        notes_md,
        diagrams_md,
        code_snippets_md,
    }
}

fn render_notes(
    metadata: &VideoMetadata,
    cues: &[TranscriptCue],
    frames: &[FrameInfo],
) -> String {
    let mut out = String::new();
    out.push_str(&format!("# {}\n\n", metadata.title));
    out.push_str(&format!("- **Source**: {}\n", metadata.source_url));
    if let Some(ch) = &metadata.channel {
        out.push_str(&format!("- **Channel / Instructor**: {ch}\n"));
    }
    out.push_str(&format!(
        "- **Duration**: {}\n",
        format_timestamp(metadata.duration_secs)
    ));
    out.push_str(&format!(
        "- **Transcript Provenance**: {} ({})\n",
        metadata.transcript_source.label(),
        metadata
            .transcript_language
            .as_deref()
            .unwrap_or("unavailable")
    ));
    out.push_str(&format!(
        "- **Captured Visual Frames**: {}\n\n",
        frames.len()
    ));

    if !metadata.warnings.is_empty() {
        out.push_str("> [!WARNING] Pipeline Notices\n");
        for w in &metadata.warnings {
            out.push_str(&format!("> - {w}\n"));
        }
        out.push('\n');
    }

    let sections = section_cues(cues, &metadata.chapters, metadata.duration_secs);

    out.push_str("## Table of Contents\n\n");
    for (ch, _) in &sections {
        let ts = format_timestamp(ch.start_secs);
        let url = youtube_timestamp_url(&metadata.source_url, ch.start_secs);
        out.push_str(&format!("- [{ts}]({url}) — **{}**\n", ch.title));
    }
    out.push('\n');

    for (ch, sec_cues) in &sections {
        let start_ts = format_timestamp(ch.start_secs);
        let end_ts = format_timestamp(ch.end_secs);
        let link = youtube_timestamp_url(&metadata.source_url, ch.start_secs);

        out.push_str(&format!(
            "## {} ([{} – {}]({}))\n\n",
            ch.title, start_ts, end_ts, link
        ));

        let sec_frames: Vec<&FrameInfo> = frames
            .iter()
            .filter(|f| f.timestamp_secs >= ch.start_secs && f.timestamp_secs < ch.end_secs)
            .collect();

        out.push_str("### Observed in Video (Transcript Notes)\n\n");
        if sec_cues.is_empty() {
            out.push_str(
                "_No caption segments were retrieved for this section; review the captured visuals below._\n\n",
            );
        } else {
            let blocks = group_cues_into_blocks(sec_cues, 20.0);
            for (ts_secs, paragraph, has_vis) in blocks {
                let ts = format_timestamp(ts_secs);
                let url = youtube_timestamp_url(&metadata.source_url, ts_secs);
                let badge = if has_vis { " **[Visual Cue]**" } else { "" };
                out.push_str(&format!("- [[{ts}]({url})]{badge} {paragraph}\n"));
            }
            out.push('\n');
        }

        if !sec_frames.is_empty() {
            out.push_str("### Captured Visuals\n\n");
            for f in &sec_frames {
                let fts = format_timestamp(f.timestamp_secs);
                let furl = youtube_timestamp_url(&metadata.source_url, f.timestamp_secs);
                out.push_str(&format!(
                    "#### Frame at [{fts}]({furl}) (`{}`)\n\n",
                    f.kind.as_str()
                ));
                out.push_str(&format!("![Frame at {fts}]({})\n\n", f.rel_path));
            }
        }
    }

    out
}

fn render_diagrams(metadata: &VideoMetadata, frames: &[FrameInfo]) -> String {
    let mut out = String::new();
    out.push_str(&format!("# Visual Diagrams & Slides — {}\n\n", metadata.title));
    out.push_str(
        "> Original video frames are preserved below as primary evidence. Any Mermaid blocks are heuristic summaries and must be verified against the screenshot.\n\n",
    );

    let visual_frames: Vec<&FrameInfo> = frames
        .iter()
        .filter(|f| {
            matches!(
                f.kind,
                FrameKind::Diagram | FrameKind::Whiteboard | FrameKind::Slide | FrameKind::Table
            )
        })
        .collect();

    if visual_frames.is_empty() {
        out.push_str("_No diagram, whiteboard, table, or slide frames were classified in this run._\n");
        return out;
    }

    for (idx, f) in visual_frames.iter().enumerate() {
        let ts = format_timestamp(f.timestamp_secs);
        let url = youtube_timestamp_url(&metadata.source_url, f.timestamp_secs);
        let ch = f.chapter_title.as_deref().unwrap_or("Unassigned Chapter");
        out.push_str(&format!(
            "## {}. {} at [{ts}]({url}) (`{}`)\n\n",
            idx + 1,
            ch,
            f.kind.as_str()
        ));
        out.push_str(&format!("![{ch} at {ts}]({})\n\n", f.rel_path));

        out.push_str("**Aligned Instructor Narration:**\n");
        if f.aligned_cues.is_empty() {
            out.push_str("- _No aligned caption text available near this timestamp._\n");
        } else {
            for c in &f.aligned_cues {
                out.push_str(&format!(
                    "- [{}] {}\n",
                    format_timestamp(c.start_secs),
                    c.text
                ));
            }
        }
        out.push('\n');

        if !f.ocr_text.trim().is_empty() {
            out.push_str("**Detected Labels (OCR):**\n```text\n");
            out.push_str(&f.ocr_text);
            out.push_str("\n```\n\n");

            if f.ocr_confidence_note.is_none() {
                if let Some(mermaid) = build_heuristic_mermaid(&f.ocr_text, ch) {
                    out.push_str("**Optional Heuristic Mermaid Sketch (verify against image):**\n```mermaid\n");
                    out.push_str(&mermaid);
                    out.push_str("\n```\n\n");
                }
            }
        }

        if let Some(note) = &f.ocr_confidence_note {
            out.push_str(&format!("**Uncertainty / OCR Note:** {note}\n\n"));
        }
    }

    out
}

fn build_heuristic_mermaid(ocr_text: &str, title: &str) -> Option<String> {
    let lines: Vec<String> = ocr_text
        .lines()
        .map(str::trim)
        .filter(|l| l.len() >= 3 && l.len() <= 48)
        .take(5)
        .map(|l| l.replace('"', "'"))
        .collect();
    if lines.len() < 2 {
        return None;
    }

    let mut m = String::from("flowchart TD\n");
    let safe_title = title.replace('"', "'");
    m.push_str(&format!("    T[\"{safe_title}\"]\n"));
    for (i, line) in lines.iter().enumerate() {
        m.push_str(&format!("    N{i}[\"{line}\"]\n"));
        if i == 0 {
            m.push_str("    T --> N0\n");
        } else {
            m.push_str(&format!("    N{} --> N{i}\n", i - 1));
        }
    }
    Some(m)
}

fn render_code_snippets(metadata: &VideoMetadata, frames: &[FrameInfo]) -> String {
    let mut out = String::new();
    out.push_str(&format!("# Code Snippets — {}\n\n", metadata.title));
    out.push_str(
        "> [!CAUTION] Code extracted via OCR is unverified and may contain symbol misreads (`0`/`O`, `1`/`l`, braces). Always verify against the embedded original screenshot.\n\n",
    );

    let code_frames: Vec<&FrameInfo> = frames
        .iter()
        .filter(|f| f.kind == FrameKind::Code)
        .collect();

    if code_frames.is_empty() {
        out.push_str("_No dedicated code-editor frames were detected in this video._\n");
        return out;
    }

    let mut deduped_code: Vec<&FrameInfo> = Vec::new();
    for f in code_frames {
        let dominated = deduped_code.last().map(|prev| {
            !prev.ocr_text.is_empty() && prev.ocr_text == f.ocr_text
        }).unwrap_or(false);
        if !dominated {
            deduped_code.push(f);
        }
    }

    for (idx, f) in deduped_code.iter().enumerate() {
        let ts = format_timestamp(f.timestamp_secs);
        let url = youtube_timestamp_url(&metadata.source_url, f.timestamp_secs);
        out.push_str(&format!(
            "## Snippet {} — [{ts}]({url})\n\n",
            idx + 1
        ));
        if let Some(ch) = &f.chapter_title {
            out.push_str(&format!("- **Chapter**: {ch}\n"));
        }
        out.push_str("- **Verification Status**: Unverified OCR extraction\n\n");
        out.push_str(&format!("![Code screenshot at {ts}]({})\n\n", f.rel_path));
        if f.ocr_text.trim().is_empty() {
            out.push_str("_OCR did not recover readable code text from this screenshot._\n\n");
        } else {
            out.push_str("```text\n");
            out.push_str(&f.ocr_text);
            out.push_str("\n```\n\n");
        }
    }

    out
}
