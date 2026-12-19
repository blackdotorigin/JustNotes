use axum::{
    extract::{Path as AxumPath, State},
    http::StatusCode,
    response::IntoResponse,
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Utc};
use clap::Parser;
use justnotes_core::input::check_tools;
use justnotes_core::{
    run_pipeline, FrameInfo, PipelineConfig, PipelineProgress, StudyPack, TranscriptSource,
    VideoMetadata,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::{mpsc, RwLock};
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::ServeDir;
use uuid::Uuid;

const STANDALONE_PREFIX: &str = "note-";

#[derive(Parser, Debug)]
#[command(name = "justnotes-server", about = "JustNotes Axum API server")]
struct Args {
    #[arg(long, default_value = "127.0.0.1:8080")]
    addr: String,
    #[arg(long, default_value = "YouTube-Learning")]
    output_root: PathBuf,
    #[arg(long, default_value = "frontend/dist")]
    frontend_dist: PathBuf,
}

#[derive(Clone)]
struct AppState {
    output_root: PathBuf,
    jobs: Arc<RwLock<HashMap<Uuid, JobRecord>>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
enum JobState {
    Running,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Serialize)]
struct JobRecord {
    id: Uuid,
    input: String,
    state: JobState,
    progress: PipelineProgress,
    video_id: Option<String>,
    error: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
struct CreateJobRequest {
    input: String,
    local_video_path: Option<String>,
    preferred_lang: Option<String>,
    baseline_interval_secs: Option<u64>,
    max_frames: Option<usize>,
    overwrite: Option<bool>,
    allow_video_download: Option<bool>,
    strict_lang: Option<bool>,
    run_ocr: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct CreateNoteRequest {
    title: String,
    content: Option<String>,
}

#[derive(Debug, Deserialize)]
struct UpdatePackRequest {
    section: Option<String>,
    content: String,
    title: Option<String>,
}

#[derive(Debug, Serialize)]
struct PackSummary {
    video_id: String,
    title: String,
    channel: Option<String>,
    duration_secs: f64,
    transcript_source: String,
    transcript_language: Option<String>,
    frame_count: usize,
    processed_at: DateTime<Utc>,
    is_custom_note: bool,
    file_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
struct BacklinkItem {
    video_id: String,
    title: String,
    is_custom_note: bool,
}

#[derive(Debug, Serialize)]
struct PackDetail {
    metadata: VideoMetadata,
    frames: Vec<FrameInfo>,
    notes_md: String,
    diagrams_md: String,
    code_snippets_md: String,
    quality_report_md: String,
    is_custom_note: bool,
    file_path: Option<String>,
    backlinks: Vec<BacklinkItem>,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let args = Args::parse();
    std::fs::create_dir_all(&args.output_root)?;
    std::fs::create_dir_all(args.output_root.join("notes"))?;

    let state = AppState {
        output_root: args.output_root.clone(),
        jobs: Arc::new(RwLock::new(HashMap::new())),
    };

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods(Any)
        .allow_headers(Any);

    let mut app = Router::new()
        .route("/api/health", get(health))
        .route("/api/tools", get(tools_status))
        .route("/api/jobs", get(list_jobs).post(create_job))
        .route("/api/jobs/{id}", get(get_job))
        .route("/api/notes", axum::routing::post(create_note))
        .route("/api/packs", get(list_packs))
        .route(
            "/api/packs/{video_id}",
            get(get_pack).put(update_pack).delete(delete_pack),
        )
        .nest_service("/assets", ServeDir::new(&args.output_root))
        .layer(cors)
        .with_state(state);

    if args.frontend_dist.exists() {
        app = app.fallback_service(ServeDir::new(&args.frontend_dist));
    }

    tracing::info!("JustNotes server listening on http://{}", args.addr);
    let listener = tokio::net::TcpListener::bind(&args.addr).await?;
    axum::serve(listener, app).await?;
    Ok(())
}

async fn health() -> impl IntoResponse {
    Json(serde_json::json!({ "status": "ok" }))
}

async fn tools_status() -> impl IntoResponse {
    let tools = check_tools().await;
    Json(tools)
}

async fn list_jobs(State(state): State<AppState>) -> impl IntoResponse {
    let guard = state.jobs.read().await;
    let mut items: Vec<JobRecord> = guard.values().cloned().collect();
    items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Json(items)
}

async fn get_job(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> impl IntoResponse {
    let guard = state.jobs.read().await;
    match guard.get(&id) {
        Some(job) => (StatusCode::OK, Json(serde_json::to_value(job).unwrap())).into_response(),
        None => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Job not found" })),
        )
            .into_response(),
    }
}

async fn create_job(
    State(state): State<AppState>,
    Json(req): Json<CreateJobRequest>,
) -> impl IntoResponse {
    if req.input.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "input is required" })),
        )
            .into_response();
    }

    let id = Uuid::new_v4();
    let now = Utc::now();
    let record = JobRecord {
        id,
        input: req.input.clone(),
        state: JobState::Running,
        progress: PipelineProgress {
            stage: "queued".to_string(),
            message: "Starting pipeline".to_string(),
            percent: 0,
        },
        video_id: None,
        error: None,
        created_at: now,
        updated_at: now,
    };
    state.jobs.write().await.insert(id, record.clone());

    let cfg = PipelineConfig {
        input: req.input,
        local_video_path: req
            .local_video_path
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from),
        preferred_lang: req.preferred_lang.unwrap_or_else(|| "en".to_string()),
        output_root: state.output_root.clone(),
        baseline_interval_secs: req.baseline_interval_secs.unwrap_or(1),
        max_frames: req.max_frames.unwrap_or(60),
        overwrite: req.overwrite.unwrap_or(true),
        allow_video_download: req.allow_video_download.unwrap_or(true),
        strict_lang: req.strict_lang.unwrap_or(true),
        run_ocr: req.run_ocr.unwrap_or(true),
        ..PipelineConfig::default()
    };

    let jobs_ref = state.jobs.clone();
    tokio::spawn(async move {
        let (tx, mut rx) = mpsc::unbounded_channel::<PipelineProgress>();
        let jobs_progress = jobs_ref.clone();
        let progress_task = tokio::spawn(async move {
            while let Some(prog) = rx.recv().await {
                if let Some(j) = jobs_progress.write().await.get_mut(&id) {
                    j.progress = prog;
                    j.updated_at = Utc::now();
                }
            }
        });

        let result: Result<StudyPack, _> = run_pipeline(cfg, Some(tx)).await;
        let _ = progress_task.await;

        if let Some(j) = jobs_ref.write().await.get_mut(&id) {
            j.updated_at = Utc::now();
            match result {
                Ok(pack) => {
                    j.state = JobState::Completed;
                    j.video_id = Some(pack.metadata.video_id);
                    j.progress = PipelineProgress {
                        stage: "done".to_string(),
                        message: "Study pack generated".to_string(),
                        percent: 100,
                    };
                }
                Err(err) => {
                    j.state = JobState::Failed;
                    j.error = Some(err.to_string());
                }
            }
        }
    });

    (StatusCode::ACCEPTED, Json(record)).into_response()
}

fn is_safe_id(id: &str) -> bool {
    !id.is_empty() && !id.contains("..") && !id.contains('/') && !id.contains('\\')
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

fn extract_md_title(content: &str, fallback: &str) -> String {
    for line in content.lines() {
        let trimmed = line.trim();
        if let Some(heading) = trimmed.strip_prefix("# ") {
            let h = heading.trim();
            if !h.is_empty() {
                return h.to_string();
            }
        }
    }
    fallback
        .replace(['-', '_'], " ")
        .split_whitespace()
        .map(|w| {
            let mut cs = w.chars();
            match cs.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), cs.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn file_modified_utc(path: &Path) -> DateTime<Utc> {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .map(DateTime::<Utc>::from)
        .unwrap_or_else(|_| Utc::now())
}

fn resolve_standalone_md_path(output_root: &Path, id: &str) -> Option<PathBuf> {
    let slug = id.strip_prefix(STANDALONE_PREFIX)?;
    if !is_safe_id(slug) {
        return None;
    }
    let in_notes = output_root.join("notes").join(format!("{slug}.md"));
    if in_notes.exists() {
        return Some(in_notes);
    }
    let in_root = output_root.join(format!("{slug}.md"));
    if in_root.exists() {
        return Some(in_root);
    }
    None
}

fn build_standalone_metadata(id: &str, title: String, path: &Path) -> VideoMetadata {
    VideoMetadata {
        video_id: id.to_string(),
        title,
        channel: Some("Local Markdown".to_string()),
        source_url: String::new(),
        local_video_path: Some(path.display().to_string()),
        duration_secs: 0.0,
        width: None,
        height: None,
        chapters: Vec::new(),
        transcript_source: TranscriptSource::Unavailable,
        transcript_language: None,
        processed_at: file_modified_utc(path),
        status: "note".to_string(),
        warnings: Vec::new(),
    }
}

async fn create_note(
    State(state): State<AppState>,
    Json(req): Json<CreateNoteRequest>,
) -> impl IntoResponse {
    let raw_title = req.title.trim();
    let title = if raw_title.is_empty() {
        "Untitled Note"
    } else {
        raw_title
    };

    let notes_dir = state.output_root.join("notes");
    if let Err(e) = std::fs::create_dir_all(&notes_dir) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Failed to create notes dir: {e}") })),
        )
            .into_response();
    }

    let base_slug = slugify(title);
    let mut slug = base_slug.clone();
    let mut counter = 2usize;
    while notes_dir.join(format!("{slug}.md")).exists() {
        slug = format!("{base_slug}-{counter}");
        counter += 1;
    }

    let file_path = notes_dir.join(format!("{slug}.md"));
    let body = req.content.unwrap_or_else(|| {
        format!(
            "# {title}\n\nStart writing here. Type `/` to insert headings, tables, code blocks, callouts, or to-do lists.\n"
        )
    });

    if let Err(e) = std::fs::write(&file_path, &body) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Failed to save note: {e}") })),
        )
            .into_response();
    }

    let id = format!("{STANDALONE_PREFIX}{slug}");
    let metadata = build_standalone_metadata(&id, title.to_string(), &file_path);
    let detail = PackDetail {
        metadata,
        frames: Vec::new(),
        notes_md: body,
        diagrams_md: String::new(),
        code_snippets_md: String::new(),
        quality_report_md: String::new(),
        is_custom_note: true,
        file_path: Some(file_path.display().to_string()),
        backlinks: Vec::new(),
    };

    (StatusCode::CREATED, Json(detail)).into_response()
}

fn scan_markdown_dir(dir: &Path, packs: &mut Vec<PackSummary>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let is_md = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("md"))
            .unwrap_or(false);
        if !is_md {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let id = format!("{STANDALONE_PREFIX}{stem}");
        if packs.iter().any(|p| p.video_id == id) {
            continue;
        }
        let content = std::fs::read_to_string(&path).unwrap_or_default();
        let title = extract_md_title(&content, stem);
        packs.push(PackSummary {
            video_id: id,
            title,
            channel: Some("Markdown Note".to_string()),
            duration_secs: 0.0,
            transcript_source: "Local .md".to_string(),
            transcript_language: None,
            frame_count: 0,
            processed_at: file_modified_utc(&path),
            is_custom_note: true,
            file_path: Some(path.display().to_string()),
        });
    }
}

async fn list_packs(State(state): State<AppState>) -> impl IntoResponse {
    let mut packs = Vec::new();

    // 1. Standalone Markdown notes inside `notes/*.md` and root `*.md`.
    scan_markdown_dir(&state.output_root.join("notes"), &mut packs);
    scan_markdown_dir(&state.output_root, &mut packs);

    // 2. Generated YouTube study packs (`<VIDEO_ID>/metadata.json`).
    if let Ok(entries) = std::fs::read_dir(&state.output_root) {
        for entry in entries.flatten() {
            let dir = entry.path();
            let dir_name = dir.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if !dir.is_dir() || dir_name.starts_with('_') || dir_name == "notes" {
                continue;
            }
            let meta_path = dir.join("metadata.json");
            let frames_path = dir.join("frames.json");
            if let Ok(raw) = std::fs::read_to_string(&meta_path) {
                if let Ok(meta) = serde_json::from_str::<VideoMetadata>(&raw) {
                    let frame_count = std::fs::read_to_string(&frames_path)
                        .ok()
                        .and_then(|f| serde_json::from_str::<Vec<FrameInfo>>(&f).ok())
                        .map(|v| v.len())
                        .unwrap_or(0);
                    packs.push(PackSummary {
                        video_id: meta.video_id,
                        title: meta.title,
                        channel: meta.channel,
                        duration_secs: meta.duration_secs,
                        transcript_source: meta.transcript_source.label().to_string(),
                        transcript_language: meta.transcript_language,
                        frame_count,
                        processed_at: meta.processed_at,
                        is_custom_note: false,
                        file_path: Some(dir.join("notes.md").display().to_string()),
                    });
                }
            }
        }
    }

    packs.sort_by(|a, b| b.processed_at.cmp(&a.processed_at));
    Json(packs)
}

fn compute_backlinks(
    output_root: &Path,
    target_id: &str,
    target_title: &str,
) -> Vec<BacklinkItem> {
    let target_slug = target_id.strip_prefix(STANDALONE_PREFIX).unwrap_or(target_id);
    let mut needles = vec![
        format!("[[{}]]", target_title.trim().to_ascii_lowercase()),
        format!("[[{}]]", target_id.to_ascii_lowercase()),
        format!("[[{}]]", target_slug.to_ascii_lowercase()),
    ];
    let prefix_title = format!("[[{}|", target_title.trim().to_ascii_lowercase());
    let prefix_id = format!("[[{}|", target_id.to_ascii_lowercase());
    needles.retain(|n| n.len() > 4);

    let matches_content = |content: &str| -> bool {
        let low = content.to_ascii_lowercase();
        needles.iter().any(|n| low.contains(n.as_str()))
            || low.contains(&prefix_title)
            || low.contains(&prefix_id)
    };

    let mut backlinks = Vec::new();

    // Scan standalone notes.
    for dir in [output_root.join("notes"), output_root.to_path_buf()] {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let is_md = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("md"))
                .unwrap_or(false);
            if !is_md {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let id = format!("{STANDALONE_PREFIX}{stem}");
            if id == target_id || backlinks.iter().any(|b: &BacklinkItem| b.video_id == id) {
                continue;
            }
            if let Ok(content) = std::fs::read_to_string(&path) {
                if matches_content(&content) {
                    backlinks.push(BacklinkItem {
                        video_id: id,
                        title: extract_md_title(&content, stem),
                        is_custom_note: true,
                    });
                }
            }
        }
    }

    // Scan YouTube pack notes.
    if let Ok(entries) = std::fs::read_dir(output_root) {
        for entry in entries.flatten() {
            let dir = entry.path();
            let dir_name = dir.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if !dir.is_dir() || dir_name.starts_with('_') || dir_name == "notes" {
                continue;
            }
            let Ok(meta_raw) = std::fs::read_to_string(dir.join("metadata.json")) else {
                continue;
            };
            let Ok(meta) = serde_json::from_str::<VideoMetadata>(&meta_raw) else {
                continue;
            };
            if meta.video_id == target_id {
                continue;
            }
            let notes = std::fs::read_to_string(dir.join("notes.md")).unwrap_or_default();
            if matches_content(&notes) {
                backlinks.push(BacklinkItem {
                    video_id: meta.video_id,
                    title: meta.title,
                    is_custom_note: false,
                });
            }
        }
    }

    backlinks
}

async fn get_pack(
    State(state): State<AppState>,
    AxumPath(video_id): AxumPath<String>,
) -> impl IntoResponse {
    if !is_safe_id(&video_id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid id" })),
        )
            .into_response();
    }

    // Check standalone `.md` note first.
    if let Some(md_path) = resolve_standalone_md_path(&state.output_root, &video_id) {
        let content = std::fs::read_to_string(&md_path).unwrap_or_default();
        let stem = md_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("note");
        let title = extract_md_title(&content, stem);
        let backlinks = compute_backlinks(&state.output_root, &video_id, &title);
        let detail = PackDetail {
            metadata: build_standalone_metadata(&video_id, title, &md_path),
            frames: Vec::new(),
            notes_md: content,
            diagrams_md: String::new(),
            code_snippets_md: String::new(),
            quality_report_md: String::new(),
            is_custom_note: true,
            file_path: Some(md_path.display().to_string()),
            backlinks,
        };
        return (StatusCode::OK, Json(detail)).into_response();
    }

    let dir = state.output_root.join(&video_id);
    let Ok(meta_raw) = std::fs::read_to_string(dir.join("metadata.json")) else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Note or study pack not found" })),
        )
            .into_response();
    };
    let Ok(metadata) = serde_json::from_str::<VideoMetadata>(&meta_raw) else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": "Corrupted metadata.json" })),
        )
            .into_response();
    };

    let frames = std::fs::read_to_string(dir.join("frames.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<FrameInfo>>(&s).ok())
        .unwrap_or_default();

    let read_or_empty = |name: &str| std::fs::read_to_string(dir.join(name)).unwrap_or_default();
    let backlinks = compute_backlinks(&state.output_root, &metadata.video_id, &metadata.title);

    let detail = PackDetail {
        metadata,
        frames,
        notes_md: read_or_empty("notes.md"),
        diagrams_md: read_or_empty("diagrams.md"),
        code_snippets_md: read_or_empty("code-snippets.md"),
        quality_report_md: read_or_empty("quality-report.md"),
        is_custom_note: false,
        file_path: Some(dir.join("notes.md").display().to_string()),
        backlinks,
    };

    (StatusCode::OK, Json(detail)).into_response()
}

async fn update_pack(
    State(state): State<AppState>,
    AxumPath(video_id): AxumPath<String>,
    Json(req): Json<UpdatePackRequest>,
) -> impl IntoResponse {
    if !is_safe_id(&video_id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid id" })),
        )
            .into_response();
    }

    if let Some(md_path) = resolve_standalone_md_path(&state.output_root, &video_id) {
        if let Err(e) = std::fs::write(&md_path, &req.content) {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Failed to save note: {e}") })),
            )
                .into_response();
        }
        let stem = md_path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("note");
        let title = req
            .title
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| extract_md_title(&req.content, stem));
        return (
            StatusCode::OK,
            Json(serde_json::json!({ "status": "saved", "title": title })),
        )
            .into_response();
    }

    let dir = state.output_root.join(&video_id);
    if !dir.exists() {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Note or study pack not found" })),
        )
            .into_response();
    }

    let filename = match req.section.as_deref().unwrap_or("notes") {
        "notes" => "notes.md",
        "diagrams" => "diagrams.md",
        "code" => "code-snippets.md",
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "Invalid section" })),
            )
                .into_response()
        }
    };

    if let Err(e) = std::fs::write(dir.join(filename), &req.content) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Failed to save {filename}: {e}") })),
        )
            .into_response();
    }

    if let Some(new_title) = req.title.filter(|t| !t.trim().is_empty()) {
        let meta_path = dir.join("metadata.json");
        if let Ok(raw) = std::fs::read_to_string(&meta_path) {
            if let Ok(mut meta) = serde_json::from_str::<VideoMetadata>(&raw) {
                meta.title = new_title;
                if let Ok(updated) = serde_json::to_string_pretty(&meta) {
                    let _ = std::fs::write(&meta_path, updated);
                }
            }
        }
    }

    (
        StatusCode::OK,
        Json(serde_json::json!({ "status": "saved", "section": filename })),
    )
        .into_response()
}

async fn delete_pack(
    State(state): State<AppState>,
    AxumPath(video_id): AxumPath<String>,
) -> impl IntoResponse {
    if !is_safe_id(&video_id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid id" })),
        )
            .into_response();
    }

    if let Some(md_path) = resolve_standalone_md_path(&state.output_root, &video_id) {
        return match std::fs::remove_file(&md_path) {
            Ok(_) => (
                StatusCode::OK,
                Json(serde_json::json!({ "status": "deleted" })),
            )
                .into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Delete failed: {e}") })),
            )
                .into_response(),
        };
    }

    let dir = state.output_root.join(&video_id);
    if !dir.exists() {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Not found" })),
        )
            .into_response();
    }

    match std::fs::remove_dir_all(&dir) {
        Ok(_) => (
            StatusCode::OK,
            Json(serde_json::json!({ "status": "deleted" })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Delete failed: {e}") })),
        )
            .into_response(),
    }
}
