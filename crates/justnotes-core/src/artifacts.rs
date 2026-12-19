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
                let slide_title = extract_slide_title(&f.ocr_text)
                    .unwrap_or_else(|| ch.title.clone());
                out.push_str(&format!(
                    "#### {} — [{fts}]({furl}) (`{}`)\n\n",
                    slide_title,
                    f.kind.as_str()
                ));
                out.push_str(&format!("![{slide_title} at {fts}]({})\n\n", f.rel_path));
                if !f.ocr_text.trim().is_empty() {
                    let preview_lines: Vec<&str> = f
                        .ocr_text
                        .lines()
                        .filter(|l| l.trim().chars().filter(|c| c.is_alphanumeric()).count() >= 3)
                        .take(12)
                        .collect();
                    if !preview_lines.is_empty() {
                        out.push_str("**On-Screen Text (OCR):**\n```text\n");
                        out.push_str(&preview_lines.join("\n"));
                        out.push_str("\n```\n\n");
                    }
                }
            }
        }
    }

    out
}

fn extract_slide_title(ocr_text: &str) -> Option<String> {
    let candidates: Vec<&str> = ocr_text
        .lines()
        .map(str::trim)
        .filter(|line| {
            let alnum = line.chars().filter(|c| c.is_alphanumeric()).count();
            let has_ui_noise = line.contains('®') || line.contains('©') || line.ends_with(".png");
            let is_tab_bar = (line.contains(".py") || line.contains("mainpy")) && line.contains('x');
            alnum >= 4 && !has_ui_noise && !is_tab_bar && line.len() <= 80
        })
        .collect();

    // Prefer class/function definitions when present on code screens.
    candidates
        .iter()
        .find(|l| l.starts_with("class ") || l.starts_with("def ") || l.starts_with("public "))
        .or_else(|| candidates.first())
        .map(|s| (*s).to_string())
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

pub struct StitchedCodeBlock<'a> {
    pub chapter: Option<String>,
    pub start_secs: f64,
    pub end_secs: f64,
    pub lines: Vec<String>,
    pub frames: Vec<&'a FrameInfo>,
}

/// Merges consecutive scrolled/incremental code frames by appending only unseen lines
/// when frames share substantial code overlap.
pub fn stitch_code_frames<'a>(frames: &[&'a FrameInfo]) -> Vec<StitchedCodeBlock<'a>> {
    let mut blocks: Vec<StitchedCodeBlock<'a>> = Vec::new();

    for &f in frames {
        let raw_lines: Vec<String> = f
            .ocr_text
            .lines()
            .map(str::trim_end)
            .filter(|l| !l.trim().is_empty())
            .map(str::to_string)
            .collect();

        if let Some(last) = blocks.last_mut() {
            let same_chapter = last.chapter == f.chapter_title;
            let overlap = count_matching_lines(&last.lines, &raw_lines);

            if same_chapter && overlap >= 2 {
                append_unseen_lines(&mut last.lines, &raw_lines);
                last.end_secs = f.timestamp_secs;
                last.frames.push(f);
                continue;
            }
        }

        blocks.push(StitchedCodeBlock {
            chapter: f.chapter_title.clone(),
            start_secs: f.timestamp_secs,
            end_secs: f.timestamp_secs,
            lines: raw_lines,
            frames: vec![f],
        });
    }

    blocks
}

fn normalize_for_match(line: &str) -> String {
    // Strip leading OCR line numbers / gutter symbols (e.g. "27 ", "> ", "| ") before comparing.
    let trimmed = line.trim();
    let without_num = trimmed.trim_start_matches(|c: char| {
        c.is_ascii_digit() || matches!(c, ' ' | '|' | '>' | '°' | '•' | '~')
    });
    without_num
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

fn count_matching_lines(existing: &[String], incoming: &[String]) -> usize {
    let existing_norm: Vec<String> = existing
        .iter()
        .map(|l| normalize_for_match(l))
        .filter(|n| n.len() >= 6)
        .collect();

    incoming
        .iter()
        .map(|l| normalize_for_match(l))
        .filter(|n| n.len() >= 6 && existing_norm.iter().any(|e| e == n))
        .count()
}

fn append_unseen_lines(existing: &mut Vec<String>, incoming: &[String]) {
    let mut seen: std::collections::HashSet<String> = existing
        .iter()
        .map(|l| normalize_for_match(l))
        .filter(|n| n.len() >= 4)
        .collect();

    for line in incoming {
        let norm = normalize_for_match(line);
        if norm.len() >= 4 && !seen.contains(&norm) {
            seen.insert(norm);
            existing.push(line.clone());
        }
    }
}

fn render_code_snippets(metadata: &VideoMetadata, frames: &[FrameInfo]) -> String {
    let mut out = String::new();
    out.push_str(&format!("# Code Snippets — {}\n\n", metadata.title));
    out.push_str(
        "> [!CAUTION] Code extracted via OCR is unverified and may contain symbol misreads (`0`/`O`, `1`/`l`, braces). Always verify against the embedded original screenshots.\n\n",
    );

    let code_frames: Vec<&FrameInfo> = frames
        .iter()
        .filter(|f| f.kind == FrameKind::Code && !(f.ai_cleaned && f.ocr_text.trim().is_empty()))
        .collect();

    if code_frames.is_empty() {
        out.push_str("_No dedicated code-editor frames were detected in this video._\n");
        return out;
    }

    let blocks = stitch_code_frames(&code_frames);
    for (idx, block) in blocks.iter().enumerate() {
        let start_ts = format_timestamp(block.start_secs);
        let end_ts = format_timestamp(block.end_secs);
        let start_url = youtube_timestamp_url(&metadata.source_url, block.start_secs);
        let ch_label = block.chapter.as_deref().unwrap_or("Code Section");

        out.push_str(&format!(
            "## Code Block {} — {} ([{} – {}]({}))\n\n",
            idx + 1,
            ch_label,
            start_ts,
            end_ts,
            start_url
        ));
        out.push_str(&format!(
            "- **Verification Status**: Unverified stitched OCR ({} source frame(s))\n\n",
            block.frames.len()
        ));

        if block.lines.is_empty() {
            out.push_str("_OCR did not recover readable code text from these screenshots._\n\n");
        } else {
            out.push_str("```text\n");
            out.push_str(&block.lines.join("\n"));
            out.push_str("\n```\n\n");
        }

        out.push_str("### Reference Screenshots\n\n");
        for f in &block.frames {
            let fts = format_timestamp(f.timestamp_secs);
            let furl = youtube_timestamp_url(&metadata.source_url, f.timestamp_secs);
            out.push_str(&format!("- Screenshot at [{fts}]({furl}):\n\n"));
            out.push_str(&format!("![Code screenshot at {fts}]({})\n\n", f.rel_path));
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::FrameSource;

    #[test]
    fn stitches_scrolled_code_without_repeating_seen_lines() {
        let mk = |ts: f64, text: &str| FrameInfo {
            id: format!("f-{ts}"),
            filename: format!("f-{ts}.png"),
            rel_path: format!("images/f-{ts}.png"),
            timestamp_secs: ts,
            source: FrameSource::Baseline,
            dhash: 0,
            kind: FrameKind::Code,
            ocr_text: text.to_string(),
            raw_ocr_text: None,
            ai_cleaned: false,
            ocr_confidence_note: None,
            aligned_cues: Vec::new(),
            chapter_title: Some("Methods".into()),
        };

        let f1 = mk(10.0, "class Microwave:\n    def __init__(self):\n        self.on = False");
        let f2 = mk(25.0, "    def __init__(self):\n        self.on = False\n    def turn_on(self):\n        self.on = True");
        let refs = vec![&f1, &f2];
        let blocks = stitch_code_frames(&refs);
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].lines.len(), 5);
        assert!(blocks[0].lines.iter().any(|l| l.contains("turn_on")));
    }
}
