pub mod align;
pub mod artifacts;
pub mod frames;
pub mod input;
pub mod llm;
pub mod model;
pub mod ocr;
pub mod pipeline;
pub mod qa;
pub mod synth;
pub mod transcript;

pub use model::{
    Chapter, FrameInfo, FrameKind, FrameSource, PipelineConfig, PipelineProgress, QaCheck,
    QaReport, StudyPack, ToolAvailability, TranscriptCue, TranscriptSource, VideoMetadata,
};
pub use pipeline::{run_pipeline, PipelineError};

/// Returns `floor(75% of cores)`, clamped to at least `1`.
/// Examples: 1 -> 1, 2 -> 1, 3 -> 2, 4 -> 3, 6 -> 4, 8 -> 6, 12 -> 9.
pub fn threads_for_75_percent(cores: usize) -> usize {
    ((cores.max(1) * 3) / 4).max(1)
}

/// Dynamic thread/concurrency budget: `floor(75%)` of detected logical CPU cores (min 1).
pub fn recommended_threads() -> usize {
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(1);
    threads_for_75_percent(cores)
}

#[cfg(test)]
mod tests {
    use super::threads_for_75_percent;

    #[test]
    fn computes_75_percent_floor_with_min_one() {
        assert_eq!(threads_for_75_percent(0), 1);
        assert_eq!(threads_for_75_percent(1), 1);
        assert_eq!(threads_for_75_percent(2), 1);
        assert_eq!(threads_for_75_percent(3), 2);
        assert_eq!(threads_for_75_percent(4), 3);
        assert_eq!(threads_for_75_percent(6), 4);
        assert_eq!(threads_for_75_percent(8), 6);
        assert_eq!(threads_for_75_percent(12), 9);
        assert_eq!(threads_for_75_percent(16), 12);
    }
}
