use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use justnotes_core::input::check_tools;
use justnotes_core::{run_pipeline, PipelineConfig, PipelineProgress};
use std::io::Read;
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
        /// Preferred subtitle language (e.g. en, hi, hinglish).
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
    /// Create or list standalone Markdown notes without opening the UI.
    Note {
        #[command(subcommand)]
        action: NoteAction,
    },
    /// Check availability of external prerequisites (yt-dlp, ffmpeg, ffprobe, tesseract).
    Check,
}

#[derive(Subcommand, Debug)]
enum NoteAction {
    /// Create a new standalone Markdown note inside `<output>/notes/<slug>.md`.
    New {
        /// Note title (becomes the `# Title` heading if not already in the body).
        title: String,
        /// Optional inline Markdown body (use `--file` or stdin for multi-line content).
        #[arg(long)]
        body: Option<String>,
        /// Read Markdown content from an existing file.
        #[arg(long)]
        file: Option<PathBuf>,
        /// Read Markdown content from stdin.
        #[arg(long)]
        stdin: bool,
        /// Output directory root containing `notes/`.
        #[arg(long, default_value = "YouTube-Learning")]
        output: PathBuf,
        /// Overwrite an existing note with the same slug.
        #[arg(long)]
        overwrite: bool,
    },
    /// List standalone Markdown notes in `<output>/notes/`.
    List {
        /// Output directory root containing `notes/`.
        #[arg(long, default_value = "YouTube-Learning")]
        output: PathBuf,
    },
}

fn slugify(input: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in input.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 52 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "untitled-note".to_string()
    } else {
        trimmed
    }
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
        Commands::Note { action } => match action {
            NoteAction::New {
                title,
                body,
                file,
                stdin,
                output,
                overwrite,
            } => {
                let notes_dir = output.join("notes");
                std::fs::create_dir_all(&notes_dir)?;
                let base_slug = slugify(&title);
                let mut slug = base_slug.clone();
                let mut path = notes_dir.join(format!("{slug}.md"));
                if path.exists() && !overwrite {
                    let mut n = 2usize;
                    while path.exists() {
                        slug = format!("{base_slug}-{n}");
                        path = notes_dir.join(format!("{slug}.md"));
                        n += 1;
                    }
                }

                let content = if let Some(src) = file {
                    std::fs::read_to_string(&src)
                        .with_context(|| format!("Failed to read {}", src.display()))?
                } else if stdin {
                    let mut buf = String::new();
                    std::io::stdin().read_to_string(&mut buf)?;
                    buf
                } else if let Some(inline) = body {
                    if inline.trim_start().starts_with("# ") {
                        inline
                    } else {
                        format!("# {title}\n\n{inline}\n")
                    }
                } else {
                    format!(
                        "# {title}\n\n| Topic | Notes | Status |\n| :--- | :--- | :--- |\n| | | |\n\n```text\n\n```\n"
                    )
                };

                std::fs::write(&path, &content)?;
                println!("Created note: {}", path.display());
            }
            NoteAction::List { output } => {
                let notes_dir = output.join("notes");
                if !notes_dir.exists() {
                    println!("No notes found in {}", notes_dir.display());
                    return Ok(());
                }
                let mut entries: Vec<PathBuf> = std::fs::read_dir(&notes_dir)?
                    .filter_map(|e| e.ok().map(|x| x.path()))
                    .filter(|p| {
                        p.extension()
                            .and_then(|e| e.to_str())
                            .map(|e| e.eq_ignore_ascii_case("md"))
                            .unwrap_or(false)
                    })
                    .collect();
                entries.sort();
                for p in entries {
                    println!("{}", p.display());
                }
            }
        },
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
                if pack.qa_report.passed {
                    "PASSED"
                } else {
                    "WARNINGS"
                }
            );
            for w in &pack.qa_report.warnings {
                println!("Warning: {w}");
            }
        }
    }

    Ok(())
}
