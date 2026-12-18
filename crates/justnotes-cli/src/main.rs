use anyhow::Result;
use clap::{Parser, Subcommand};
use justnotes_core::input::check_tools;
use justnotes_core::{run_pipeline, PipelineConfig, PipelineProgress};
use std::path::PathBuf;
use tokio::sync::mpsc;

#[derive(Parser, Debug)]
#[command(name = "justnotes", about = "YouTube-to-Visual-Textbook pipeline CLI")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand, Debug)]
enum Commands {
    /// Run the pipeline for a YouTube URL, video ID, or local video file.
    Run {
        /// YouTube URL, 11-char video ID, or local video path.
        input: String,
        /// Optional local video file path when `input` is a YouTube URL.
        #[arg(long)]
        video: Option<PathBuf>,
        /// Preferred subtitle language (e.g. en, hi).
        #[arg(long, default_value = "en")]
        lang: String,
        /// Output directory root.
        #[arg(long, default_value = "YouTube-Learning")]
        output: PathBuf,
        /// Frame sampling interval in seconds (1 = 1 fps streaming pass).
        #[arg(long, default_value_t = 1)]
        interval: u64,
        /// Maximum number of deduplicated visual frames to keep.
        #[arg(long, default_value_t = 60)]
        max_frames: usize,
        /// Overwrite existing output folder for this video ID.
        #[arg(long)]
        overwrite: bool,
        /// Disable tesseract OCR step.
        #[arg(long)]
        no_ocr: bool,
        /// Skip downloading the YouTube video when no local video path is supplied.
        #[arg(long)]
        no_download: bool,
        /// Allow falling back to non-English captions if preferred language is unavailable.
        #[arg(long)]
        allow_fallback_lang: bool,
    },
    /// Check availability of external prerequisites (yt-dlp, ffmpeg, ffprobe, tesseract).
    Check,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let cli = Cli::parse();
    match cli.command {
        Commands::Check => {
            let tools = check_tools().await;
            println!("{}", serde_json::to_string_pretty(&tools)?);
        }
        Commands::Run {
            input,
            video,
            lang,
            output,
            interval,
            max_frames,
            overwrite,
            no_ocr,
            no_download,
            allow_fallback_lang,
        } => {
            let config = PipelineConfig {
                input,
                local_video_path: video,
                preferred_lang: lang,
                output_root: output,
                baseline_interval_secs: interval,
                max_frames,
                overwrite,
                allow_video_download: !no_download,
                strict_lang: !allow_fallback_lang,
                run_ocr: !no_ocr,
                ..PipelineConfig::default()
            };

            let (tx, mut rx) = mpsc::unbounded_channel::<PipelineProgress>();
            let printer = tokio::spawn(async move {
                while let Some(p) = rx.recv().await {
                    println!("[{:>3}%] {}: {}", p.percent, p.stage, p.message);
                }
            });

            let pack = run_pipeline(config, Some(tx)).await?;
            let _ = printer.await;

            println!("\nStudy pack generated at: {}", pack.output_dir.display());
            println!("Title: {}", pack.metadata.title);
            println!("Transcript cues: {}", pack.cues.len());
            println!("Kept visual frames: {}", pack.frames.len());
            println!(
                "QA Status: {}",
                if pack.qa_report.passed { "PASSED" } else { "WARNINGS" }
            );
            for w in &pack.qa_report.warnings {
                println!("Warning: {w}");
            }
        }
    }

    Ok(())
}
