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
    run_pipeline, FrameInfo, PipelineConfig, PipelineProgress, StudyPack, VideoMetadata,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::{mpsc, RwLock};
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::ServeDir;
use uuid::Uuid;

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
}

#[derive(Debug, Serialize)]
struct PackDetail {
    metadata: VideoMetadata,
    frames: Vec<FrameInfo>,
    notes_md: String,
    diagrams_md: String,
    code_snippets_md: String,
    quality_report_md: String,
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
        .route("/api/packs", get(list_packs))
        .route("/api/packs/{video_id}", get(get_pack))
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
        local_video_path: req.local_video_path.filter(|s| !s.trim().is_empty()).map(PathBuf::from),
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

async fn list_packs(State(state): State<AppState>) -> impl IntoResponse {
    let mut packs = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&state.output_root) {
        for entry in entries.flatten() {
            let dir = entry.path();
            let dir_name = dir.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if !dir.is_dir() || dir_name.starts_with('_') {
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
                    });
                }
            }
        }
    }
    packs.sort_by(|a, b| b.processed_at.cmp(&a.processed_at));
    Json(packs)
}

async fn get_pack(
    State(state): State<AppState>,
    AxumPath(video_id): AxumPath<String>,
) -> impl IntoResponse {
    // Reject path traversal characters.
    if video_id.contains("..") || video_id.contains('/') || video_id.contains('\\') {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid video_id" })),
        )
            .into_response();
    }

    let dir = state.output_root.join(&video_id);
    let Ok(meta_raw) = std::fs::read_to_string(dir.join("metadata.json")) else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Study pack not found" })),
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

    let read_or_empty = |name: &str| {
        std::fs::read_to_string(dir.join(name)).unwrap_or_default()
    };

    let detail = PackDetail {
        metadata,
        frames,
        notes_md: read_or_empty("notes.md"),
        diagrams_md: read_or_empty("diagrams.md"),
        code_snippets_md: read_or_empty("code-snippets.md"),
        quality_report_md: read_or_empty("quality-report.md"),
    };

    (StatusCode::OK, Json(detail)).into_response()
}
