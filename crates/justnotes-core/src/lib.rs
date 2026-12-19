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
