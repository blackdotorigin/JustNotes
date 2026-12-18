use crate::model::TranscriptCue;
use regex::Regex;
use std::sync::OnceLock;

const VISUAL_CUE_PHRASES: &[&str] = &[
    "look at this",
    "look here",
    "see here",
    "on the screen",
    "on screen",
    "as shown",
    "diagram",
    "flowchart",
    "architecture",
    "whiteboard",
    "sketch",
    "chart",
    "slide",
    "figure",
    "example here",
    // Hinglish visual cues
    "dekho",
    "yahan dekho",
    "idhar dekho",
    "screen pe",
    "screen par",
    "board pe",
    "board par",
    "dhyan se",
    "samjho",
];

fn visual_cue_regexes() -> &'static Vec<(&'static str, Regex)> {
    static REGEXES: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    REGEXES.get_or_init(|| {
        VISUAL_CUE_PHRASES
            .iter()
            .filter_map(|&phrase| {
                let escaped = regex::escape(phrase);
                let pattern = format!(r"(?i)\b{escaped}\b");
                Regex::new(&pattern).ok().map(|re| (phrase, re))
            })
            .collect()
    })
}

/// Parses a WebVTT string into normalized, deduplicated `TranscriptCue` entries.
pub fn parse_vtt(vtt_content: &str) -> Vec<TranscriptCue> {
    let tag_re = Regex::new(r"<[^>]+>").unwrap();
    let time_re = Regex::new(
        r"^\s*((?:\d{1,2}:)?\d{2}:\d{2}(?:\.\d{1,3})?)\s*-->\s*((?:\d{1,2}:)?\d{2}:\d{2}(?:\.\d{1,3})?)",
    )
    .unwrap();

    let mut raw_cues: Vec<(f64, f64, String)> = Vec::new();
    let mut lines = vtt_content.lines().peekable();

    while let Some(line) = lines.next() {
        let trimmed = line.trim();
        if let Some(caps) = time_re.captures(trimmed) {
            let start = parse_vtt_timestamp(&caps[1]).unwrap_or(0.0);
            let end = parse_vtt_timestamp(&caps[2]).unwrap_or(start);

            let mut text_parts = Vec::new();
            while let Some(next_line) = lines.peek() {
                if next_line.trim().is_empty() {
                    lines.next();
                    break;
                }
                let raw_line = lines.next().unwrap();
                let cleaned = clean_caption_line(raw_line, &tag_re);
                if !cleaned.is_empty() {
                    text_parts.push(cleaned);
                }
            }

            let joined = collapse_whitespace(&text_parts.join(" "));
            if !joined.is_empty() {
                raw_cues.push((start, end.max(start), joined));
            }
        }
    }

    normalize_rolling_cues(raw_cues)
}

fn clean_caption_line(line: &str, tag_re: &Regex) -> String {
    let no_tags = tag_re.replace_all(line, "");
    no_tags
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&#39;", "'")
        .replace("&quot;", "\"")
        .trim()
        .to_string()
}

fn collapse_whitespace(input: &str) -> String {
    input.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Removes rolling YouTube auto-caption duplicates and suffix-prefix overlaps
/// while preserving earliest start and latest end timestamps.
fn normalize_rolling_cues(raw: Vec<(f64, f64, String)>) -> Vec<TranscriptCue> {
    let mut out: Vec<TranscriptCue> = Vec::new();

    for (start, end, mut text) in raw {
        if let Some(prev) = out.last_mut() {
            if prev.text.eq_ignore_ascii_case(&text) {
                prev.end_secs = prev.end_secs.max(end);
                continue;
            }
            let prev_low = prev.text.to_ascii_lowercase();
            let curr_low = text.to_ascii_lowercase();
            if curr_low.starts_with(&prev_low) && text.len() > prev.text.len() {
                let suffix = text[prev.text.len()..].trim();
                if !suffix.is_empty() && (end - start) < 1.2 && (start - prev.end_secs).abs() < 0.6 {
                    prev.text = text;
                    prev.end_secs = prev.end_secs.max(end);
                    continue;
                }
            }
            if prev_low.contains(&curr_low) && (end - start) < 0.8 {
                continue;
            }

            // Strip overlapping suffix-prefix between consecutive rolling two-line VTT captions.
            let stripped = strip_word_overlap(&prev.text, &text);
            if stripped.is_empty() {
                prev.end_secs = prev.end_secs.max(end);
                continue;
            }
            text = stripped;
        }

        let (has_visual_cue, visual_cue_phrase) = find_visual_cue(&text);
        out.push(TranscriptCue {
            index: out.len(),
            start_secs: start,
            end_secs: end,
            text,
            has_visual_cue,
            visual_cue_phrase,
        });
    }

    out
}

/// Removes the longest prefix of `curr` that matches a suffix of `prev` (case-insensitive words).
fn strip_word_overlap(prev: &str, curr: &str) -> String {
    let prev_words: Vec<&str> = prev.split_whitespace().collect();
    let curr_words: Vec<&str> = curr.split_whitespace().collect();
    let max_k = prev_words.len().min(curr_words.len());

    for k in (1..=max_k).rev() {
        let p_tail = &prev_words[prev_words.len() - k..];
        let c_head = &curr_words[..k];
        if p_tail
            .iter()
            .zip(c_head.iter())
            .all(|(a, b)| a.eq_ignore_ascii_case(b))
        {
            return curr_words[k..].join(" ");
        }
    }
    curr.to_string()
}

/// Groups short transcript cues into readable ~`window_secs` blocks so notes are concise and complete.
pub fn group_cues_into_blocks(cues: &[&TranscriptCue], window_secs: f64) -> Vec<(f64, String, bool)> {
    let mut blocks: Vec<(f64, Vec<String>, bool)> = Vec::new();
    for cue in cues {
        let should_append = blocks
            .last()
            .map(|(start, _, _)| cue.start_secs - *start < window_secs)
            .unwrap_or(false);
        if should_append {
            if let Some((_, parts, has_vis)) = blocks.last_mut() {
                parts.push(cue.text.clone());
                *has_vis = *has_vis || cue.has_visual_cue;
            }
        } else {
            blocks.push((cue.start_secs, vec![cue.text.clone()], cue.has_visual_cue));
        }
    }

    blocks
        .into_iter()
        .map(|(ts, parts, has_vis)| (ts, parts.join(" "), has_vis))
        .collect()
}

fn find_visual_cue(text: &str) -> (bool, Option<String>) {
    for (phrase, re) in visual_cue_regexes() {
        if re.is_match(text) {
            return (true, Some((*phrase).to_string()));
        }
    }
    (false, None)
}

/// Parses `HH:MM:SS.mmm` or `MM:SS.mmm` into seconds.
pub fn parse_vtt_timestamp(ts: &str) -> Option<f64> {
    let parts: Vec<&str> = ts.trim().split(':').collect();
    match parts.len() {
        2 => {
            let m: f64 = parts[0].parse().ok()?;
            let s: f64 = parts[1].parse().ok()?;
            Some(m * 60.0 + s)
        }
        3 => {
            let h: f64 = parts[0].parse().ok()?;
            let m: f64 = parts[1].parse().ok()?;
            let s: f64 = parts[2].parse().ok()?;
            Some(h * 3600.0 + m * 60.0 + s)
        }
        _ => None,
    }
}

/// Formats seconds as `MM:SS` or `HH:MM:SS`.
pub fn format_timestamp(secs: f64) -> String {
    let total = secs.max(0.0).floor() as u64;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    if h > 0 {
        format!("{h:02}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

/// Formats seconds as `HH-MM-SS` for filesystem-safe image filenames.
pub fn format_filename_timestamp(secs: f64) -> String {
    let total = secs.max(0.0).floor() as u64;
    let h = total / 3600;
    let m = (total % 3600) / 60;
    let s = total % 60;
    format!("{h:02}-{m:02}-{s:02}")
}

/// Builds a clickable YouTube timestamp link (`&t=Ns`).
pub fn youtube_timestamp_url(source_url: &str, secs: f64) -> String {
    let t = secs.max(0.0).floor() as u64;
    if source_url.contains('?') {
        format!("{source_url}&t={t}s")
    } else {
        format!("{source_url}?t={t}s")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_vtt_and_dedups_rolling_captions() {
        let vtt = "\
WEBVTT
Kind: captions
Language: en

00:00:01.000 --> 00:00:03.000
Hello <00:00:01.500><c>everyone</c>

00:00:03.000 --> 00:00:03.100
Hello everyone

00:00:03.100 --> 00:00:06.000
Look at this JVM architecture diagram
";
        let cues = parse_vtt(vtt);
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].text, "Hello everyone");
        assert!(!cues[0].has_visual_cue);
        assert!(cues[1].has_visual_cue);
        assert_eq!(cues[1].visual_cue_phrase.as_deref(), Some("look at this"));
    }

    #[test]
    fn strips_word_overlap_across_rolling_lines() {
        let vtt = "\
WEBVTT

00:00:02.000 --> 00:00:04.000
this video was brought to you by Indently

00:00:04.000 --> 00:00:07.000
by Indently learning Python made simple
";
        let cues = parse_vtt(vtt);
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].text, "this video was brought to you by Indently");
        assert_eq!(cues[1].text, "learning Python made simple");
    }

    #[test]
    fn word_boundary_cues_ignore_substrings_like_decode_or_stable() {
        let vtt = "\
WEBVTT

00:00:01.000 --> 00:00:03.000
We need to decode this table-driven stable code

00:00:03.000 --> 00:00:05.000
Yahan dekho architecture diagram on screen
";
        let cues = parse_vtt(vtt);
        assert_eq!(cues.len(), 2);
        assert!(!cues[0].has_visual_cue);
        assert!(cues[1].has_visual_cue);
    }

    #[test]
    fn formats_timestamps_and_links() {
        assert_eq!(format_timestamp(65.9), "01:05");
        assert_eq!(format_timestamp(3661.0), "01:01:01");
        assert_eq!(
            youtube_timestamp_url("https://www.youtube.com/watch?v=LBqE4YOvhyc", 157.4),
            "https://www.youtube.com/watch?v=LBqE4YOvhyc&t=157s"
        );
    }
}
