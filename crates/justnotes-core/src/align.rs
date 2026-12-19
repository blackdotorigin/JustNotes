use crate::model::{Chapter, FrameInfo, TranscriptCue};

/// Aligns every selected frame with transcript segments within `±window_secs`
/// and resolves its containing chapter title.
pub fn align_frames_with_transcript(
    frames: &mut [FrameInfo],
    cues: &[TranscriptCue],
    chapters: &[Chapter],
    window_secs: f64,
) {
    for frame in frames.iter_mut() {
        let ts = frame.timestamp_secs;
        let mut nearby: Vec<TranscriptCue> = cues
            .iter()
            .filter(|c| c.end_secs >= ts - window_secs && c.start_secs <= ts + window_secs)
            .cloned()
            .collect();

        // Fallback to the single nearest cue if no cue falls directly in the window.
        if nearby.is_empty() && !cues.is_empty() {
            if let Some(nearest) = cues.iter().min_by(|a, b| {
                let da = (a.start_secs - ts).abs();
                let db = (b.start_secs - ts).abs();
                da.total_cmp(&db)
            }) {
                nearby.push(nearest.clone());
            }
        }

        frame.aligned_cues = nearby;
        if frame.chapter_title.is_none() {
            frame.chapter_title = chapters
                .iter()
                .find(|ch| ts >= ch.start_secs && ts <= ch.end_secs)
                .map(|ch| ch.title.clone());
        }
    }
}

/// Groups transcript cues under chapters, or creates fixed time-slice sections when
/// the video has no chapter metadata.
pub fn section_cues<'a>(
    cues: &'a [TranscriptCue],
    chapters: &[Chapter],
    duration_secs: f64,
) -> Vec<(Chapter, Vec<&'a TranscriptCue>)> {
    let effective_chapters = if chapters.is_empty() {
        build_fallback_sections(duration_secs)
    } else {
        chapters.to_vec()
    };

    effective_chapters
        .into_iter()
        .map(|ch| {
            let section_cues = cues
                .iter()
                .filter(|c| c.start_secs >= ch.start_secs && c.start_secs < ch.end_secs)
                .collect();
            (ch, section_cues)
        })
        .collect()
}

fn build_fallback_sections(duration_secs: f64) -> Vec<Chapter> {
    let total = duration_secs.max(60.0);
    let block = 300.0; // 5-minute study blocks when chapters are absent
    let mut sections = Vec::new();
    let mut start = 0.0;
    let mut idx = 1;
    while start < total {
        let end = (start + block).min(total);
        sections.push(Chapter {
            title: format!("Section {idx}"),
            start_secs: start,
            end_secs: end,
        });
        start = end;
        idx += 1;
    }
    sections
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{FrameKind, FrameSource};

    #[test]
    fn aligns_nearest_cue_within_window() {
        let cues = vec![
            TranscriptCue {
                index: 0,
                start_secs: 10.0,
                end_secs: 14.0,
                text: "First point".into(),
                has_visual_cue: false,
                visual_cue_phrase: None,
            },
            TranscriptCue {
                index: 1,
                start_secs: 50.0,
                end_secs: 55.0,
                text: "Look at this JVM diagram".into(),
                has_visual_cue: true,
                visual_cue_phrase: Some("look at this".into()),
            },
        ];
        let mut frames = vec![FrameInfo {
            id: "frame-000".into(),
            filename: "00-00-52-diagram.png".into(),
            rel_path: "images/00-00-52-diagram.png".into(),
            timestamp_secs: 52.0,
            source: FrameSource::VisualCue,
            dhash: 0,
            kind: FrameKind::Diagram,
            ocr_text: "JVM".into(),
            raw_ocr_text: None,
            ai_cleaned: false,
            ocr_confidence_note: None,
            aligned_cues: Vec::new(),
            chapter_title: None,
        }];
        align_frames_with_transcript(&mut frames, &cues, &[], 12.0);
        assert_eq!(frames[0].aligned_cues.len(), 1);
        assert_eq!(frames[0].aligned_cues[0].index, 1);
    }
}
