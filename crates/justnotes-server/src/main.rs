mod auth;
mod dao;
mod db;
mod uploads;

use auth::{
    build_clear_cookie, build_session_cookie, extract_token_from_parts, generate_session_token,
    hash_password, hash_session_token, owner_prefix, validate_email, validate_password,
    verify_password, AdminUser, AuthUser, Role, SESSION_TTL_DAYS,
};
use axum::{
    body::Body,
    extract::{Path as AxumPath, Query, Request, State},
    http::{header, HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, patch, post, put},
    Json, Router,
};
use chrono::{DateTime, Duration, NaiveDate, Utc};
use clap::Parser;
use db::{Database, QueuedJobPayload};
use justnotes_core::input::check_tools;
use justnotes_core::llm::{
    detect_model, generate_clean_pack_notes, test_connection, AiConfig, CleanOcrStats,
};
use justnotes_core::transcript::parse_vtt;
use justnotes_core::{
    run_pipeline, FrameInfo, PipelineProgress, StudyPack, TranscriptSource, VideoMetadata,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::{mpsc, oneshot, RwLock, Semaphore};
use tokio::task::AbortHandle;
use tower_http::cors::{Any, CorsLayer};
use tower_http::services::{ServeDir, ServeFile};
use uuid::Uuid;

const STANDALONE_PREFIX: &str = "note-";

#[derive(Parser, Debug)]
#[command(name = "justnotes-server", about = "JustNotes Axum API server")]
struct Args {
    #[arg(long, default_value = "0.0.0.0:8080")]
    addr: String,
    #[arg(long, default_value = "data")]
    output_root: PathBuf,
    #[arg(long, default_value = "frontend/dist")]
    frontend_dist: PathBuf,
}

#[derive(Clone)]
struct AppState {
    output_root: PathBuf,
    jobs: Arc<RwLock<HashMap<Uuid, JobRecord>>>,
    job_tasks: Arc<RwLock<HashMap<Uuid, AbortHandle>>>,
    db: Option<Database>,
    job_sem: Arc<Semaphore>,
}

#[derive(Debug, Deserialize)]
struct SearchQuery {
    q: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
enum JobState {
    Running,
    Completed,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
struct JobRecord {
    id: Uuid,
    input: String,
    #[serde(skip)]
    owner_id: Option<Uuid>,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CalendarTask {
    id: String,
    text: String,
    done: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CalendarDay {
    title: String,
    markdown: String,
    tasks: Vec<CalendarTask>,
}

#[derive(Debug, Serialize)]
struct CalendarResponse {
    days: HashMap<String, CalendarDay>,
}

#[derive(Debug, Serialize)]
struct AiSettingsResponse {
    provider: String,
    base_url: String,
    model: String,
    has_api_key: bool,
    api_key_masked: String,
    auto_clean_on_import: bool,
    is_local: bool,
    using_internal_ai: bool,
    pro_ai_daily_limit: Option<i32>,
    pro_ai_remaining: Option<i32>,
}

#[derive(Debug, Deserialize)]
struct UpdateAiSettingsRequest {
    provider: String,
    base_url: String,
    #[serde(default)]
    model: String,
    api_key: Option<String>,
    auto_clean_on_import: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct CleanOcrRequest {
    #[allow(dead_code)]
    limit: Option<usize>,
}

#[derive(Debug, Serialize)]
struct CleanOcrResponse {
    stats: CleanOcrStats,
    pack: PackDetail,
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

    let mut args = Args::parse();
    if args.addr == "0.0.0.0:8080" {
        if let Ok(explicit_addr) = std::env::var("JUSTNOTES_ADDR") {
            let trimmed = explicit_addr.trim();
            if !trimmed.is_empty() {
                args.addr = trimmed.to_string();
            }
        } else if let Ok(port) = std::env::var("PORT") {
            let trimmed = port.trim();
            if !trimmed.is_empty() {
                args.addr = format!("0.0.0.0:{trimmed}");
            }
        }
    }
    if args.output_root == Path::new("data") {
        if let Ok(dir) = std::env::var("JUSTNOTES_DATA_DIR") {
            let trimmed = dir.trim();
            if !trimmed.is_empty() {
                args.output_root = PathBuf::from(trimmed);
            }
        }
    }
    if args.frontend_dist == Path::new("frontend/dist") {
        if let Ok(dist) = std::env::var("JUSTNOTES_FRONTEND_DIST") {
            let trimmed = dist.trim();
            if !trimmed.is_empty() {
                args.frontend_dist = PathBuf::from(trimmed);
            }
        }
    }
    std::fs::create_dir_all(&args.output_root)?;
    std::fs::create_dir_all(args.output_root.join("notes"))?;
    std::fs::create_dir_all(args.output_root.join("_uploads"))?;
    std::fs::create_dir_all(args.output_root.join("_videos"))?;

    let max_jobs = std::env::var("JUSTNOTES_MAX_CONCURRENT_JOBS")
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
        .filter(|&n| n >= 1 && n <= 64)
        .unwrap_or_else(justnotes_core::recommended_threads);

    let database_url = std::env::var("DATABASE_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| read_dotenv_var("DATABASE_URL"));

    let db = match database_url {
        Some(url) => match Database::connect(&url).await {
            Ok(database) => {
                if let Ok(requeued) = database.requeue_stale_running_jobs().await {
                    if requeued > 0 {
                        tracing::info!("Re-queued {requeued} stale running job(s) from prior run");
                    }
                }
                match database.backfill_from_disk(&args.output_root).await {
                    Ok(n) if n > 0 => tracing::info!("Backfilled {n} existing pack(s) into Postgres"),
                    Err(e) => tracing::warn!("Postgres backfill warning: {e}"),
                    _ => {}
                }
                tracing::info!("Connected to Postgres (worker pool: {max_jobs})");
                Some(database)
            }
            Err(e) => {
                tracing::error!("Failed to connect to Postgres: {e}");
                return Err(e);
            }
        },
        _ => {
            tracing::info!("DATABASE_URL not set; running in local file mode (worker pool: {max_jobs})");
            None
        }
    };

    let state = AppState {
        output_root: args.output_root.clone(),
        jobs: Arc::new(RwLock::new(HashMap::new())),
        job_tasks: Arc::new(RwLock::new(HashMap::new())),
        db: db.clone(),
        job_sem: Arc::new(Semaphore::new(max_jobs)),
    };

    // Spawn DB-backed job worker pool (`FOR UPDATE SKIP LOCKED`) when Postgres is active.
    if let Some(worker_db) = db.clone() {
        for worker_idx in 0..max_jobs {
            let wdb = worker_db.clone();
            let root = args.output_root.clone();
            let job_tasks = state.job_tasks.clone();
            tokio::spawn(async move {
                tracing::info!("Postgres job worker #{worker_idx} started");
                loop {
                    match wdb.claim_next_queued_job().await {
                        Ok(Some(payload)) => {
                            execute_tracked_job(
                                payload,
                                root.clone(),
                                Some(wdb.clone()),
                                None,
                                job_tasks.clone(),
                                None,
                            )
                            .await;
                        }
                        Ok(None) => {
                            tokio::time::sleep(std::time::Duration::from_millis(800)).await;
                        }
                        Err(e) => {
                            tracing::warn!("Worker #{worker_idx} queue poll error: {e}");
                            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                        }
                    }
                }
            });
        }
    }

    // Periodic cleanup for expired/abandoned upload sessions (>24h TTL) and expired auth sessions.
    {
        let cleanup_root = args.output_root.clone();
        let cleanup_db = db.clone();
        tokio::spawn(async move {
            loop {
                let disk_removed = uploads::cleanup_expired_uploads(&cleanup_root, 86_400).await;
                if disk_removed > 0 {
                    tracing::info!("Cleaned up {disk_removed} expired upload folder(s)");
                }
                if let Some(ref cdb) = cleanup_db {
                    if let Ok(rows) = cdb.cleanup_expired_upload_sessions().await {
                        if rows > 0 {
                            tracing::info!("Cleaned up {rows} expired upload_session row(s)");
                        }
                    }
                    if let Ok(srows) = cdb.sessions().cleanup_expired().await {
                        if srows > 0 {
                            tracing::info!("Cleaned up {srows} expired auth_session row(s)");
                        }
                    }
                }
                tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
            }
        });
    }

    let cors = if let Ok(origin) = std::env::var("JUSTNOTES_CORS_ORIGIN") {
        let trimmed = origin.trim();
        if !trimmed.is_empty() {
            if let Ok(hv) = HeaderValue::from_str(trimmed) {
                CorsLayer::new()
                    .allow_origin(hv)
                    .allow_credentials(true)
                    .allow_methods([
                        axum::http::Method::GET,
                        axum::http::Method::POST,
                        axum::http::Method::PUT,
                        axum::http::Method::PATCH,
                        axum::http::Method::DELETE,
                        axum::http::Method::OPTIONS,
                    ])
                    .allow_headers([header::AUTHORIZATION, header::CONTENT_TYPE, header::COOKIE])
            } else {
                CorsLayer::new().allow_origin(Any).allow_methods(Any).allow_headers(Any)
            }
        } else {
            CorsLayer::new().allow_origin(Any).allow_methods(Any).allow_headers(Any)
        }
    } else {
        CorsLayer::new().allow_origin(Any).allow_methods(Any).allow_headers(Any)
    };

    let protected_uploads = uploads::router(args.output_root.clone()).layer(
        middleware::from_fn_with_state(state.clone(), require_auth_middleware),
    );

    let mut app = Router::new()
        // Public health & auth routes
        .route("/api/health", get(health))
        .route("/api/ready", get(readiness))
        .route("/api/auth/register", post(register_handler))
        .route("/api/auth/login", post(login_handler))
        .route("/api/auth/logout", post(logout_handler))
        // Authenticated user routes (strictly owner-scoped)
        .route("/api/auth/me", get(me_handler))
        .route("/api/tools", get(tools_status))
        .route("/api/search", get(search_packs))
        .route("/api/jobs", get(list_jobs).post(create_job))
        .route("/api/jobs/{id}", get(get_job).delete(cancel_job))
        .route("/api/ai/settings", get(get_ai_settings).put(put_ai_settings))
        .route("/api/ai/test", post(test_ai_settings))
        .route("/api/ai/detect-model", post(detect_ai_model))
        .route("/api/notes", post(create_note))
        .route("/api/calendar", get(get_calendar))
        .route("/api/calendar/{date}", put(save_calendar_day))
        .route("/api/packs", get(list_packs))
        .route(
            "/api/packs/{video_id}",
            get(get_pack).put(update_pack).delete(delete_pack),
        )
        .route("/api/packs/{video_id}/clean-ocr", post(clean_pack_ocr_handler))
        // Admin-only RBAC routes
        .route("/api/admin/stats", get(admin_stats_handler))
        .route("/api/admin/users", get(admin_list_users_handler))
        .route("/api/admin/users/{id}/role", patch(admin_update_role_handler))
        .route("/api/admin/users/{id}/status", patch(admin_update_status_handler))
        // Authenticated, ownership-checked image serving (replaces open ServeDir on output_root)
        .route("/assets/{video_id}/images/{filename}", get(serve_pack_image))
        .with_state(state)
        .merge(protected_uploads)
        .layer(cors);

    if args.frontend_dist.exists() {
        let index_html = args.frontend_dist.join("index.html");
        let spa = ServeDir::new(&args.frontend_dist).not_found_service(ServeFile::new(index_html));
        app = app.fallback_service(spa);
    }

    tracing::info!("JustNotes server listening on http://{}", args.addr);
    let listener = tokio::net::TcpListener::bind(&args.addr).await?;
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    Ok(())
}

async fn shutdown_signal() {
    let _ = tokio::signal::ctrl_c().await;
    tracing::info!("Shutdown signal received, draining server...");
}

async fn health() -> impl IntoResponse {
    Json(serde_json::json!({ "status": "ok" }))
}

async fn readiness(State(state): State<AppState>) -> impl IntoResponse {
    let tools = check_tools().await;
    let (db_mode, db_ok) = match &state.db {
        Some(db) => ("postgres", db.ping().await.is_ok()),
        None => ("local_files", true),
    };
    let ok = db_ok && tools.ffmpeg && tools.tesseract;
    let code = if ok {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (
        code,
        Json(serde_json::json!({
            "ready": ok,
            "storage": db_mode,
            "db_ok": db_ok,
            "tools": tools
        })),
    )
}

#[derive(Debug, Deserialize)]
struct RegisterRequest {
    email: String,
    password: String,
    display_name: Option<String>,
}

#[derive(Debug, Deserialize)]
struct LoginRequest {
    email: String,
    password: String,
}

#[derive(Debug, Deserialize)]
struct UpdateRoleRequest {
    role: Role,
}

#[derive(Debug, Deserialize)]
struct UpdateStatusRequest {
    is_active: bool,
}

async fn require_auth_middleware(
    State(state): State<AppState>,
    mut req: Request<Body>,
    next: Next,
) -> Response {
    let Some(ref db) = state.db else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({ "error": "Authentication requires DATABASE_URL." })),
        )
            .into_response();
    };

    let (mut parts, body) = req.into_parts();
    let token = extract_token_from_parts(&parts);
    let Some(tok) = token else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "Authentication required. Please sign in." })),
        )
            .into_response();
    };

    let user = match db
        .sessions()
        .find_user_by_token_hash(&hash_session_token(&tok))
        .await
    {
        Ok(Some(u)) if u.is_active => u,
        Ok(Some(_)) => {
            return (
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({ "error": "Account has been deactivated." })),
            )
                .into_response();
        }
        Ok(None) => {
            return (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({ "error": "Session expired or invalid." })),
            )
                .into_response();
        }
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "Authentication lookup failed." })),
            )
                .into_response();
        }
    };

    parts.extensions.insert(user);
    req = Request::from_parts(parts, body);
    next.run(req).await
}

async fn issue_session_response(
    db: &Database,
    user: AuthUser,
    status: StatusCode,
) -> Response {
    let token = match generate_session_token() {
        Ok(t) => t,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": e })),
            )
                .into_response();
        }
    };
    let token_hash = hash_session_token(&token);
    let expires_at = Utc::now() + Duration::days(SESSION_TTL_DAYS);
    if let Err(e) = db.sessions().create(&token_hash, user.id, expires_at).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Failed to create session: {e}") })),
        )
            .into_response();
    }

    let mut resp = (
        status,
        Json(serde_json::json!({
            "token": token,
            "user": user,
            "expires_at": expires_at,
        })),
    )
        .into_response();
    if let Some(cookie) = build_session_cookie(&token) {
        resp.headers_mut().append(header::SET_COOKIE, cookie);
    }
    resp
}

async fn register_handler(
    State(state): State<AppState>,
    Json(req): Json<RegisterRequest>,
) -> impl IntoResponse {
    let Some(ref db) = state.db else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({ "error": "DATABASE_URL is required for accounts." })),
        )
            .into_response();
    };

    let email = match validate_email(&req.email) {
        Ok(e) => e,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    if let Err(msg) = validate_password(&req.password) {
        return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
            .into_response();
    }

    match db.users().email_exists(&email).await {
        Ok(true) => {
            return (
                StatusCode::CONFLICT,
                Json(serde_json::json!({ "error": "An account with this email already exists." })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Database error: {e}") })),
            )
                .into_response();
        }
        Ok(false) => {}
    }

    let display_name = req
        .display_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(60).collect::<String>())
        .unwrap_or_else(|| {
            email
                .split('@')
                .next()
                .unwrap_or("User")
                .to_string()
        });

    let password_hash = match hash_password(&req.password) {
        Ok(h) => h,
        Err(msg) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let user_count = db.users().count_users().await.unwrap_or(1);
    let role = if user_count == 0 {
        Role::Admin
    } else {
        Role::User
    };

    let user = match db.users().create(&email, &display_name, &password_hash, role).await {
        Ok(u) => u,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Failed to create account: {e}") })),
            )
                .into_response();
        }
    };

    // First admin claims any legacy pre-RBAC rows loaded from disk.
    if role.is_admin() {
        let _ = db.claim_unowned_for_admin(user.id).await;
    }

    issue_session_response(db, user, StatusCode::CREATED).await
}

async fn login_handler(
    State(state): State<AppState>,
    Json(req): Json<LoginRequest>,
) -> impl IntoResponse {
    let Some(ref db) = state.db else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({ "error": "DATABASE_URL is required for accounts." })),
        )
            .into_response();
    };

    let email = req.email.trim().to_ascii_lowercase();
    let Some((user, stored_hash)) = db
        .users()
        .find_with_password_by_email(&email)
        .await
        .ok()
        .flatten()
    else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "Invalid email or password." })),
        )
            .into_response();
    };

    if !verify_password(&req.password, &stored_hash) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "Invalid email or password." })),
        )
            .into_response();
    }

    if !user.is_active {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": "This account has been deactivated." })),
        )
            .into_response();
    }

    issue_session_response(db, user, StatusCode::OK).await
}

async fn logout_handler(State(state): State<AppState>, req: Request<Body>) -> impl IntoResponse {
    let (parts, _) = req.into_parts();
    if let (Some(ref db), Some(token)) = (&state.db, extract_token_from_parts(&parts)) {
        let _ = db
            .sessions()
            .delete_by_token_hash(&hash_session_token(&token))
            .await;
    }
    let mut resp = (
        StatusCode::OK,
        Json(serde_json::json!({ "status": "signed_out" })),
    )
        .into_response();
    resp.headers_mut().append(header::SET_COOKIE, build_clear_cookie());
    resp
}

async fn me_handler(user: AuthUser) -> impl IntoResponse {
    (StatusCode::OK, Json(serde_json::json!({ "user": user })))
}

async fn admin_stats_handler(
    _admin: AdminUser,
    State(state): State<AppState>,
) -> impl IntoResponse {
    let Some(ref db) = state.db else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({ "error": "DB unavailable" })),
        )
            .into_response();
    };
    match db.users().stats().await {
        Ok(stats) => (StatusCode::OK, Json(stats)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Failed to fetch stats: {e}") })),
        )
            .into_response(),
    }
}

async fn admin_list_users_handler(
    _admin: AdminUser,
    State(state): State<AppState>,
) -> impl IntoResponse {
    let Some(ref db) = state.db else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({ "error": "DB unavailable" })),
        )
            .into_response();
    };
    match db.users().list_all_with_counts().await {
        Ok(users) => (StatusCode::OK, Json(users)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Failed to list users: {e}") })),
        )
            .into_response(),
    }
}

async fn admin_update_role_handler(
    AdminUser(actor): AdminUser,
    State(state): State<AppState>,
    AxumPath(target_id): AxumPath<Uuid>,
    Json(req): Json<UpdateRoleRequest>,
) -> impl IntoResponse {
    let Some(ref db) = state.db else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({ "error": "DB unavailable" })),
        )
            .into_response();
    };

    if target_id == actor.id && !req.role.is_admin() {
        let admin_count = db.users().count_active_admins().await.unwrap_or(1);
        if admin_count <= 1 {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "Cannot demote the last active admin." })),
            )
                .into_response();
        }
    }

    match db.users().update_role(target_id, req.role).await {
        Ok(true) => (
            StatusCode::OK,
            Json(serde_json::json!({ "status": "updated", "role": req.role })),
        )
            .into_response(),
        Ok(false) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "User not found" })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Role update failed: {e}") })),
        )
            .into_response(),
    }
}

async fn admin_update_status_handler(
    AdminUser(actor): AdminUser,
    State(state): State<AppState>,
    AxumPath(target_id): AxumPath<Uuid>,
    Json(req): Json<UpdateStatusRequest>,
) -> impl IntoResponse {
    let Some(ref db) = state.db else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({ "error": "DB unavailable" })),
        )
            .into_response();
    };

    if target_id == actor.id && !req.is_active {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "You cannot deactivate your own account." })),
        )
            .into_response();
    }

    match db.users().set_active(target_id, req.is_active).await {
        Ok(true) => {
            if !req.is_active {
                let _ = db.sessions().delete_for_user(target_id).await;
            }
            (
                StatusCode::OK,
                Json(serde_json::json!({ "status": "updated", "is_active": req.is_active })),
            )
                .into_response()
        }
        Ok(false) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "User not found" })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Status update failed: {e}") })),
        )
            .into_response(),
    }
}

async fn serve_pack_image(
    user: AuthUser,
    State(state): State<AppState>,
    AxumPath((video_id, filename)): AxumPath<(String, String)>,
) -> impl IntoResponse {
    if !is_safe_id(&video_id)
        || video_id.starts_with('_')
        || !is_safe_id(&filename)
        || filename.starts_with('.')
    {
        return (StatusCode::BAD_REQUEST, "Invalid asset path").into_response();
    }

    let ext = Path::new(&filename)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    let content_type = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => return (StatusCode::FORBIDDEN, "Unsupported asset type").into_response(),
    };

    let Some(ref db) = state.db else {
        return (StatusCode::SERVICE_UNAVAILABLE, "DB unavailable").into_response();
    };

    let asset_dir = match db
        .get_pack_asset_dir(&video_id, user.id, user.role.is_admin())
        .await
    {
        Ok(Some(d)) if is_safe_id(&d) && !d.starts_with('_') => d,
        Ok(_) => return (StatusCode::NOT_FOUND, "Asset not found").into_response(),
        Err(_) => return (StatusCode::INTERNAL_SERVER_ERROR, "Asset lookup failed").into_response(),
    };

    let img_path = state.output_root.join(&asset_dir).join("images").join(&filename);
    match tokio::fs::read(&img_path).await {
        Ok(bytes) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, content_type)
            .header(header::CACHE_CONTROL, "private, max-age=604800, immutable")
            .body(Body::from(bytes))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response()),
        Err(_) => (StatusCode::NOT_FOUND, "Image not found").into_response(),
    }
}

async fn search_packs(
    user: AuthUser,
    State(state): State<AppState>,
    Query(params): Query<SearchQuery>,
) -> impl IntoResponse {
    let q = params.q.trim();
    if q.is_empty() {
        return (StatusCode::OK, Json(Vec::<PackSummary>::new())).into_response();
    }
    if let Some(ref db) = state.db {
        return match db.search_packs_for_owner(user.id, q).await {
            Ok(results) => (StatusCode::OK, Json(results)).into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Search failed: {e}") })),
            )
                .into_response(),
        };
    }

    (StatusCode::SERVICE_UNAVAILABLE, Json(serde_json::json!({ "error": "DB required" }))).into_response()
}

async fn tools_status(_user: AuthUser) -> impl IntoResponse {
    let tools = check_tools().await;
    Json(tools)
}

async fn list_jobs(
    user: AuthUser,
    State(state): State<AppState>,
) -> impl IntoResponse {
    if let Some(ref db) = state.db {
        return match db.list_jobs_for_owner(user.id).await {
            Ok(items) => (StatusCode::OK, Json(items)).into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("DB error: {e}") })),
            )
                .into_response(),
        };
    }
    let guard = state.jobs.read().await;
    let mut items: Vec<JobRecord> = guard
        .values()
        .filter(|job| job.owner_id == Some(user.id))
        .cloned()
        .collect();
    items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    (StatusCode::OK, Json(items)).into_response()
}

async fn get_job(
    user: AuthUser,
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> impl IntoResponse {
    if let Some(ref db) = state.db {
        return match db.get_job_for_owner(id, user.id).await {
            Ok(Some(job)) => (StatusCode::OK, Json(serde_json::to_value(job).unwrap())).into_response(),
            Ok(None) => (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "Job not found" })),
            )
                .into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("DB error: {e}") })),
            )
                .into_response(),
        };
    }
    let guard = state.jobs.read().await;
    match guard.get(&id) {
        Some(job) if job.owner_id == Some(user.id) => {
            (StatusCode::OK, Json(serde_json::to_value(job).unwrap())).into_response()
        }
        None => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Job not found" })),
        )
            .into_response(),
        Some(_) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Job not found" })),
        )
            .into_response(),
    }
}

async fn cancel_job(
    user: AuthUser,
    State(state): State<AppState>,
    AxumPath(id): AxumPath<Uuid>,
) -> impl IntoResponse {
    if let Some(ref db) = state.db {
        return match db.cancel_job_for_owner(id, user.id).await {
            Ok(Some(())) => {
                if let Some(task) = state.job_tasks.read().await.get(&id) {
                    task.abort();
                }
                (
                    StatusCode::OK,
                    Json(serde_json::json!({ "status": "cancelled" })),
                )
                    .into_response()
            }
            Ok(None) => match db.get_job_for_owner(id, user.id).await {
                Ok(Some(_)) => (
                    StatusCode::CONFLICT,
                    Json(serde_json::json!({ "error": "This job is no longer running." })),
                )
                    .into_response(),
                Ok(None) => (
                    StatusCode::NOT_FOUND,
                    Json(serde_json::json!({ "error": "Job not found" })),
                )
                    .into_response(),
                Err(error) => (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("DB error: {error}") })),
                )
                    .into_response(),
            },
            Err(error) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Failed to stop job: {error}") })),
            )
                .into_response(),
        };
    }

    {
        let mut jobs = state.jobs.write().await;
        let Some(job) = jobs.get_mut(&id) else {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "Job not found" })),
            )
                .into_response();
        };
        if job.owner_id != Some(user.id) {
            return (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "Job not found" })),
            )
                .into_response();
        }
        if !matches!(&job.state, JobState::Running) {
            return (
                StatusCode::CONFLICT,
                Json(serde_json::json!({ "error": "This job is no longer running." })),
            )
                .into_response();
        }
        job.state = JobState::Cancelled;
        job.progress = PipelineProgress {
            stage: "cancelled".to_string(),
            message: "Stopped by user".to_string(),
            percent: job.progress.percent,
        };
        job.updated_at = Utc::now();
    }

    if let Some(task) = state.job_tasks.read().await.get(&id) {
        task.abort();
    }
    (
        StatusCode::OK,
        Json(serde_json::json!({ "status": "cancelled" })),
    )
        .into_response()
}

async fn execute_tracked_job(
    payload: QueuedJobPayload,
    output_root: PathBuf,
    db: Option<Database>,
    mem_jobs: Option<Arc<RwLock<HashMap<Uuid, JobRecord>>>>,
    job_tasks: Arc<RwLock<HashMap<Uuid, AbortHandle>>>,
    semaphore: Option<Arc<Semaphore>>,
) {
    let id = payload.id;
    let cleanup_input = payload.input.clone();
    let cleanup_local = payload.local_video_path.clone();
    let cleanup_root = output_root.clone();
    let monitor_db = db.clone();
    let mem_check = mem_jobs.clone();
    let (start_tx, start_rx) = oneshot::channel();
    let task = tokio::spawn(async move {
        if start_rx.await.is_err() {
            return;
        }
        if let Some(ref db) = db {
            match db.is_job_running(id).await {
                Ok(false) => return,
                Ok(true) => {}
                Err(error) => {
                    tracing::warn!("Failed to verify job {id} before starting: {error}");
                }
            }
        }
        if let Some(ref jobs) = mem_check {
            let guard = jobs.read().await;
            if !guard
                .get(&id)
                .is_some_and(|job| matches!(&job.state, JobState::Running))
            {
                return;
            }
        }
        let _permit = if let Some(semaphore) = semaphore {
            match semaphore.acquire_owned().await {
                Ok(permit) => Some(permit),
                Err(error) => {
                    tracing::error!("Job {id} could not acquire a worker permit: {error}");
                    return;
                }
            }
        } else {
            None
        };
        execute_queued_job(payload, output_root, db, mem_jobs).await;
    });
    job_tasks.write().await.insert(id, task.abort_handle());
    let _ = start_tx.send(());

    if let Some(db) = monitor_db {
        let mut task = task;
        loop {
            tokio::select! {
                result = &mut task => {
                    if let Err(error) = result {
                        if !error.is_cancelled() {
                            tracing::error!("Job {id} task failed: {error}");
                        }
                    }
                    break;
                }
                _ = tokio::time::sleep(std::time::Duration::from_secs(1)) => {
                    match db.is_job_running(id).await {
                        Ok(true) => {}
                        Ok(false) => {
                            task.abort();
                            let _ = task.await;
                            cleanup_cancelled_job_artifacts(&cleanup_root, &cleanup_input, cleanup_local.as_deref());
                            break;
                        }
                        Err(error) => tracing::warn!("Failed to check cancellation for job {id}: {error}"),
                    }
                }
            }
        }
    } else if let Err(error) = task.await {
        if error.is_cancelled() {
            cleanup_cancelled_job_artifacts(&cleanup_root, &cleanup_input, cleanup_local.as_deref());
        } else {
            tracing::error!("Job {id} task failed: {error}");
        }
    }

    job_tasks.write().await.remove(&id);
}

fn cleanup_cancelled_job_artifacts(output_root: &Path, input: &str, local_video_path: Option<&str>) {
    let resolved_local = local_video_path.and_then(|raw| {
        justnotes_core::input::resolve_managed_video_path(output_root, raw)
            .or_else(|| Some(PathBuf::from(raw)))
    });
    let maybe_local = resolved_local.as_deref();
    let Ok((maybe_id, _)) = justnotes_core::input::resolve_input_target(input, maybe_local) else {
        return;
    };
    let Some(video_id) = maybe_id else {
        return;
    };
    if !is_safe_id(&video_id) {
        return;
    }

    let work_dir = output_root.join(&video_id).join(".work");
    if work_dir.exists() {
        let _ = std::fs::remove_dir_all(&work_dir);
    }

    if maybe_local.is_none() {
        let videos_dir = output_root.join("_videos");
        let prefix = format!("{video_id}.");
        if let Ok(entries) = std::fs::read_dir(&videos_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                if name.starts_with(&prefix) && (name.ends_with(".part") || name.ends_with(".ytdl")) {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
    }
}

async fn execute_queued_job(
    payload: QueuedJobPayload,
    output_root: PathBuf,
    db: Option<Database>,
    mem_jobs: Option<Arc<RwLock<HashMap<Uuid, JobRecord>>>>,
) {
    let id = payload.id;
    let owner_id = payload.owner_id;
    let cfg = payload.into_pipeline_config(&output_root);

    if let Some(ref lvp) = cfg.local_video_path {
        if !lvp.is_file() {
            let err_msg = format!(
                "Uploaded video file missing on this worker ({}). If you uploaded right before a server restart or another worker shares this database, please dismiss this job and re-upload.",
                lvp.display()
            );
            tracing::warn!("Job {id} failed preflight: {err_msg}");
            if let Some(ref d) = db {
                let _ = d.fail_job(id, &err_msg).await;
            }
            if let Some(ref m) = mem_jobs {
                if let Some(j) = m.write().await.get_mut(&id) {
                    j.state = JobState::Failed;
                    j.error = Some(err_msg);
                    j.updated_at = Utc::now();
                }
            }
            return;
        }
    }

    let (tx, mut rx) = mpsc::unbounded_channel::<PipelineProgress>();
    let db_prog = db.clone();
    let mem_prog = mem_jobs.clone();
    let progress_task = tokio::spawn(async move {
        while let Some(prog) = rx.recv().await {
            if let Some(ref d) = db_prog {
                let _ = d.update_job_progress(id, &prog).await;
            }
            if let Some(ref m) = mem_prog {
                if let Some(j) = m.write().await.get_mut(&id) {
                    if matches!(&j.state, JobState::Running) {
                        j.progress = prog;
                        j.updated_at = Utc::now();
                    }
                }
            }
        }
    });

    let result: Result<StudyPack, _> = run_pipeline(cfg, Some(tx)).await;
    let _ = progress_task.await;

    match result {
        Ok(mut pack) => {
            let asset_dir = pack.metadata.video_id.clone();
            let scoped_video_id = match owner_id {
                Some(oid) => format!("yt-{}-{asset_dir}", owner_prefix(oid)),
                None => asset_dir.clone(),
            };
            pack.metadata.video_id = scoped_video_id.clone();
            let mut done_msg = "Study pack generated".to_string();
            let dir = output_root.join(&asset_dir);

            let (ai_cfg, using_internal) = match (&db, owner_id) {
                (Some(d), Some(oid)) => resolve_ai_config_for_user(d, oid, None).await,
                _ => (load_ai_config(&output_root), false),
            };
            if ai_cfg.is_configured() && ai_cfg.auto_clean_on_import {
                if let Some(ref d) = db {
                    if matches!(d.is_job_running(id).await, Ok(false)) {
                        return;
                    }
                }
                if let Some(ref m) = mem_jobs {
                    let still_running = m
                        .read()
                        .await
                        .get(&id)
                        .is_some_and(|j| matches!(&j.state, JobState::Running));
                    if !still_running {
                        return;
                    }
                }
                let mut quota_ok = true;
                if using_internal {
                    if let (Some(d), Some(oid)) = (&db, owner_id) {
                        let limit = pro_ai_daily_limit();
                        match d.consume_pro_ai_quota(oid, limit).await {
                            Ok(Some(_)) => {}
                            Ok(None) => {
                                quota_ok = false;
                                pack.metadata.warnings.push(format!(
                                    "Daily Pro AI clean-note limit ({limit}/day) reached; kept raw notes."
                                ));
                            }
                            Err(e) => {
                                quota_ok = false;
                                tracing::warn!("Failed to check Pro AI quota for {oid}: {e}");
                            }
                        }
                    }
                }
                if quota_ok {
                    let prog = PipelineProgress {
                        stage: "ai_notes".to_string(),
                        message: "Generating clean textbook notes with AI (1 request)...".to_string(),
                        percent: 92,
                    };
                    if let Some(ref d) = db {
                        let _ = d.update_job_progress(id, &prog).await;
                    }
                    if let Some(ref m) = mem_jobs {
                        if let Some(j) = m.write().await.get_mut(&id) {
                            if matches!(&j.state, JobState::Running) {
                                j.progress = prog;
                                j.updated_at = Utc::now();
                            }
                        }
                    }

                    match generate_clean_pack_notes(
                        &ai_cfg,
                        &pack.metadata,
                        &pack.cues,
                        &pack.frames,
                    )
                    .await
                    {
                        Ok(enhanced) => {
                            backup_raw_artifacts(&dir);
                            let _ = std::fs::write(dir.join("notes.md"), &enhanced.notes_md);
                            let _ = std::fs::write(
                                dir.join("code-snippets.md"),
                                &enhanced.code_snippets_md,
                            );
                            let _ = std::fs::write(dir.join("diagrams.md"), &enhanced.diagrams_md);

                            pack.notes_md = enhanced.notes_md;
                            pack.code_snippets_md = enhanced.code_snippets_md;
                            pack.diagrams_md = enhanced.diagrams_md;
                            pack.metadata.status = "ai_enhanced".to_string();
                            if let Ok(meta_json) = serde_json::to_string_pretty(&pack.metadata) {
                                let _ = std::fs::write(dir.join("metadata.json"), meta_json);
                            }
                            done_msg = format!("Clean AI notes ready ({})", enhanced.model_used);
                        }
                        Err(e) => {
                            tracing::warn!(
                                "Auto AI enhancement failed for {scoped_video_id}, keeping raw notes: {e}"
                            );
                            pack.metadata
                                .warnings
                                .push(format!("Auto AI note cleanup failed: {e}"));
                            if let Ok(meta_json) = serde_json::to_string_pretty(&pack.metadata) {
                                let _ = std::fs::write(dir.join("metadata.json"), meta_json);
                            }
                        }
                    }
                }
            }

            if let Some(ref d) = db {
                let fp = dir.join("notes.md").display().to_string();
                if let Err(e) = d
                    .upsert_pack(
                        owner_id,
                        Some(&asset_dir),
                        &pack.metadata,
                        &pack.frames,
                        &pack.notes_md,
                        &pack.diagrams_md,
                        &pack.code_snippets_md,
                        &pack.quality_report_md,
                        false,
                        Some(&fp),
                    )
                    .await
                {
                    tracing::warn!("Failed to index pack {scoped_video_id} in Postgres: {e}");
                }
                let _ = d.complete_job(id, &scoped_video_id, &done_msg).await;
            }
            if let Some(ref m) = mem_jobs {
                if let Some(j) = m.write().await.get_mut(&id) {
                    if matches!(&j.state, JobState::Running) {
                        j.updated_at = Utc::now();
                        j.state = JobState::Completed;
                        j.video_id = Some(scoped_video_id);
                        j.progress = PipelineProgress {
                            stage: "done".to_string(),
                            message: done_msg,
                            percent: 100,
                        };
                    }
                }
            }
        }
        Err(err) => {
            let msg = format!("{err:#}");
            if let Some(ref d) = db {
                let _ = d.fail_job(id, &msg).await;
            }
            if let Some(ref m) = mem_jobs {
                if let Some(j) = m.write().await.get_mut(&id) {
                    if matches!(&j.state, JobState::Running) {
                        j.updated_at = Utc::now();
                        j.state = JobState::Failed;
                        j.error = Some(msg);
                    }
                }
            }
        }
    }
}

async fn create_job(
    user: AuthUser,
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

    // Security check: if a client supplies local_video_path, normalize it to a portable
    // `_videos/<filename>` key and restrict it strictly to the active `<output_root>/_videos/` directory.
    let safe_local_video = if let Some(raw_path) = req.local_video_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let Some(portable_key) = justnotes_core::input::to_portable_video_key(raw_path) else {
            return (
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({ "error": "Access to arbitrary server file paths is forbidden." })),
            )
                .into_response();
        };
        let Some(candidate) = justnotes_core::input::resolve_managed_video_path(&state.output_root, &portable_key) else {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "Invalid uploaded video path." })),
            )
                .into_response();
        };
        let videos_root = state.output_root.join("_videos");
        let Ok(canon_root) = std::fs::canonicalize(&videos_root) else {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "Uploaded videos directory unavailable." })),
            )
                .into_response();
        };
        let Ok(canon_target) = std::fs::canonicalize(&candidate) else {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "Uploaded video file is no longer on the server (ephemeral storage may have reset). Please re-upload the video."
                })),
            )
                .into_response();
        };
        if !canon_target.starts_with(&canon_root) {
            return (
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({ "error": "Access to arbitrary server file paths is forbidden." })),
            )
                .into_response();
        }
        Some(portable_key)
    } else {
        None
    };

    let id = Uuid::new_v4();
    let payload = QueuedJobPayload {
        id,
        owner_id: Some(user.id),
        input: req.input,
        local_video_path: safe_local_video,
        preferred_lang: req.preferred_lang.unwrap_or_else(|| "en".to_string()),
        baseline_interval_secs: req.baseline_interval_secs.unwrap_or(1),
        max_frames: req.max_frames.unwrap_or(60),
        overwrite: req.overwrite.unwrap_or(true),
        allow_video_download: req.allow_video_download.unwrap_or(true),
        strict_lang: req.strict_lang.unwrap_or(true),
        run_ocr: req.run_ocr.unwrap_or(true),
    };

    // Postgres-backed queue: workers pick up jobs via `FOR UPDATE SKIP LOCKED`.
    if let Some(ref db) = state.db {
        return match db.enqueue_job(&payload).await {
            Ok(record) => (StatusCode::ACCEPTED, Json(record)).into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Failed to enqueue job: {e}") })),
            )
                .into_response(),
        };
    }

    // Local fallback mode: bounded concurrency via process-wide semaphore.
    let now = Utc::now();
    let record = JobRecord {
        id,
        input: payload.input.clone(),
        owner_id: Some(user.id),
        state: JobState::Running,
        progress: PipelineProgress {
            stage: "queued".to_string(),
            message: "Waiting for available worker".to_string(),
            percent: 0,
        },
        video_id: None,
        error: None,
        created_at: now,
        updated_at: now,
    };
    state.jobs.write().await.insert(id, record.clone());

    let jobs_ref = state.jobs.clone();
    let root = state.output_root.clone();
    let sem = state.job_sem.clone();
    let job_tasks = state.job_tasks.clone();
    tokio::spawn(async move {
        execute_tracked_job(payload, root, None, Some(jobs_ref), job_tasks, Some(sem)).await;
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

fn read_dotenv_var(key: &str) -> Option<String> {
    let content = std::fs::read_to_string(".env").ok()?;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some((k, v)) = trimmed.split_once('=') else {
            continue;
        };
        if k.trim() == key {
            let val = v.trim().trim_matches('"').trim_matches('\'');
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }
    None
}

async fn get_calendar(
    user: AuthUser,
    State(state): State<AppState>,
) -> impl IntoResponse {
    let Some(db) = state.db.as_ref() else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({ "error": "Calendar sync requires a configured database." })),
        )
            .into_response();
    };

    match db.list_calendar_entries_for_owner(user.id).await {
        Ok(entries) => (
            StatusCode::OK,
            Json(CalendarResponse {
                days: entries.into_iter().collect(),
            }),
        )
            .into_response(),
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Failed to load calendar: {error}") })),
        )
            .into_response(),
    }
}

async fn save_calendar_day(
    user: AuthUser,
    State(state): State<AppState>,
    AxumPath(date): AxumPath<String>,
    Json(day): Json<CalendarDay>,
) -> impl IntoResponse {
    let Ok(parsed_date) = NaiveDate::parse_from_str(&date, "%Y-%m-%d") else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Date must use the YYYY-MM-DD format." })),
        )
            .into_response();
    };
    if parsed_date.to_string() != date {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Date must use the YYYY-MM-DD format." })),
        )
            .into_response();
    }
    if day.title.chars().count() > 120 || day.markdown.len() > 500_000 || day.tasks.len() > 500 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Calendar entry exceeds the allowed size." })),
        )
            .into_response();
    }
    if day.tasks.iter().any(|task| task.id.is_empty() || task.text.chars().count() > 2_000) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Calendar checklist item is invalid or too long." })),
        )
            .into_response();
    }

    let Some(db) = state.db.as_ref() else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({ "error": "Calendar sync requires a configured database." })),
        )
            .into_response();
    };

    match db.save_calendar_day(user.id, parsed_date, &day).await {
        Ok(()) => (
            StatusCode::OK,
            Json(serde_json::json!({ "status": "saved" })),
        )
            .into_response(),
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Failed to save calendar entry: {error}") })),
        )
            .into_response(),
    }
}

async fn create_note(
    user: AuthUser,
    State(state): State<AppState>,
    Json(req): Json<CreateNoteRequest>,
) -> impl IntoResponse {
    let raw_title = req.title.trim();
    let title = if raw_title.is_empty() {
        "Untitled Note"
    } else {
        raw_title
    };

    let base_slug = slugify(title);
    let body = req.content.unwrap_or_else(|| {
        format!(
            "# {title}\n\nStart writing here. Type `/` to insert headings, tables, code blocks, callouts, or to-do lists.\n"
        )
    });

    // When Postgres is configured, save standalone notes directly to the database, namespaced per user.
    if let Some(ref db) = state.db {
        let prefix = owner_prefix(user.id);
        let mut slug = base_slug.clone();
        let mut counter = 2usize;
        loop {
            let candidate_id = format!("{STANDALONE_PREFIX}{prefix}-{slug}");
            match db.pack_exists(&candidate_id).await {
                Ok(true) => {
                    slug = format!("{base_slug}-{counter}");
                    counter += 1;
                }
                Ok(false) => break,
                Err(e) => {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(serde_json::json!({ "error": format!("Database error: {e}") })),
                    )
                        .into_response();
                }
            }
        }

        let id = format!("{STANDALONE_PREFIX}{prefix}-{slug}");
        let metadata = VideoMetadata {
            video_id: id,
            title: title.to_string(),
            channel: Some(user.display_name.clone()),
            source_url: String::new(),
            local_video_path: None,
            duration_secs: 0.0,
            width: None,
            height: None,
            chapters: Vec::new(),
            transcript_source: TranscriptSource::Unavailable,
            transcript_language: None,
            processed_at: Utc::now(),
            status: "note".to_string(),
            warnings: Vec::new(),
        };

        if let Err(e) = db
            .upsert_pack(Some(user.id), None, &metadata, &[], &body, "", "", "", true, None)
            .await
        {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Failed to save note to database: {e}") })),
            )
                .into_response();
        }

        let detail = PackDetail {
            metadata,
            frames: Vec::new(),
            notes_md: body,
            diagrams_md: String::new(),
            code_snippets_md: String::new(),
            quality_report_md: String::new(),
            is_custom_note: true,
            file_path: None,
            backlinks: Vec::new(),
        };
        return (StatusCode::CREATED, Json(detail)).into_response();
    }

    // Local file fallback when DATABASE_URL is not configured.
    let notes_dir = state.output_root.join("notes");
    if let Err(e) = std::fs::create_dir_all(&notes_dir) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Failed to create notes dir: {e}") })),
        )
            .into_response();
    }

    let mut slug = base_slug.clone();
    let mut counter = 2usize;
    while notes_dir.join(format!("{slug}.md")).exists() {
        slug = format!("{base_slug}-{counter}");
        counter += 1;
    }

    let file_path = notes_dir.join(format!("{slug}.md"));
    if let Err(e) = std::fs::write(&file_path, &body) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Failed to save note: {e}") })),
        )
            .into_response();
    }

    let id = format!("{STANDALONE_PREFIX}{slug}");
    let metadata = build_standalone_metadata(&id, title.to_string(), &file_path);
    let fp = file_path.display().to_string();
    let detail = PackDetail {
        metadata,
        frames: Vec::new(),
        notes_md: body,
        diagrams_md: String::new(),
        code_snippets_md: String::new(),
        quality_report_md: String::new(),
        is_custom_note: true,
        file_path: Some(fp),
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

async fn list_packs(
    user: AuthUser,
    State(state): State<AppState>,
) -> impl IntoResponse {
    if let Some(ref db) = state.db {
        return match db.list_packs_for_owner(user.id).await {
            Ok(packs) => (StatusCode::OK, Json(packs)).into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("DB error: {e}") })),
            )
                .into_response(),
        };
    }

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
    (StatusCode::OK, Json(packs)).into_response()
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
    user: AuthUser,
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

    if let Some(ref db) = state.db {
        return match db.get_pack_for_owner(&video_id, user.id).await {
            Ok(Some(detail)) => (StatusCode::OK, Json(detail)).into_response(),
            Ok(None) => (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "Note or study pack not found" })),
            )
                .into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("DB error: {e}") })),
            )
                .into_response(),
        };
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
    user: AuthUser,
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

    // When Postgres is configured, ALL updates are strictly owner-scoped in the DB.
    if let Some(ref db) = state.db {
        let section = req.section.as_deref().unwrap_or("notes");
        if !matches!(section, "notes" | "diagrams" | "code") {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "Invalid section" })),
            )
                .into_response();
        }
        let slug = video_id.strip_prefix(STANDALONE_PREFIX).unwrap_or(&video_id);
        let title_opt = req
            .title
            .filter(|t| !t.trim().is_empty())
            .or_else(|| {
                if video_id.starts_with(STANDALONE_PREFIX) {
                    Some(extract_md_title(&req.content, slug))
                } else {
                    None
                }
            });
        return match db
            .update_pack_section_for_owner(
                user.id,
                &video_id,
                section,
                &req.content,
                title_opt.as_deref(),
            )
            .await
        {
            Ok(true) => (
                StatusCode::OK,
                Json(serde_json::json!({ "status": "saved", "title": title_opt })),
            )
                .into_response(),
            Ok(false) => (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "Note or study pack not found" })),
            )
                .into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Failed to save: {e}") })),
            )
                .into_response(),
        };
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

fn ai_settings_path(output_root: &Path) -> PathBuf {
    output_root.join("_ai_settings.json")
}

fn load_ai_config(output_root: &Path) -> AiConfig {
    std::fs::read_to_string(ai_settings_path(output_root))
        .ok()
        .and_then(|s| serde_json::from_str::<AiConfig>(&s).ok())
        .unwrap_or_default()
}

fn env_or_dotenv(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .filter(|v| !v.trim().is_empty())
        .or_else(|| read_dotenv_var(key))
}

fn load_internal_pro_ai_config() -> Option<AiConfig> {
    let api_key = env_or_dotenv("JUSTNOTES_INTERNAL_AI_API_KEY")?;
    let base_url = env_or_dotenv("JUSTNOTES_INTERNAL_AI_BASE_URL")
        .unwrap_or_else(|| "https://openrouter.ai/api/v1".to_string());
    let model = env_or_dotenv("JUSTNOTES_INTERNAL_AI_MODEL")
        .unwrap_or_else(|| "openrouter/free".to_string());
    Some(AiConfig {
        provider: "openrouter".to_string(),
        base_url,
        model,
        api_key,
        auto_clean_on_import: true,
    })
}

fn pro_ai_daily_limit() -> i32 {
    env_or_dotenv("JUSTNOTES_PRO_AI_DAILY_LIMIT")
        .and_then(|v| v.trim().parse::<i32>().ok())
        .unwrap_or(10)
}

/// Resolves the effective AI config for a user:
/// 1. User's own configured API key / local endpoint (never counts against internal quota).
/// 2. If `is_pro` is true and server-side internal OpenRouter key is configured, returns it.
/// 3. Otherwise returns the user's unconfigured default config.
async fn resolve_ai_config_for_user(
    db: &Database,
    user_id: Uuid,
    known_is_pro: Option<bool>,
) -> (AiConfig, bool) {
    let user_cfg = db.ai_settings().get_for_user(user_id).await.unwrap_or_default();
    if user_cfg.is_configured() {
        return (user_cfg, false);
    }
    let is_pro = match known_is_pro {
        Some(v) => v,
        None => db.users().is_pro(user_id).await.unwrap_or(false),
    };
    if is_pro {
        if let Some(internal) = load_internal_pro_ai_config() {
            return (internal, true);
        }
    }
    (user_cfg, false)
}

fn to_settings_response(cfg: &AiConfig) -> AiSettingsResponse {
    AiSettingsResponse {
        provider: cfg.provider.clone(),
        base_url: cfg.base_url.clone(),
        model: cfg.model.clone(),
        has_api_key: !cfg.api_key.trim().is_empty(),
        api_key_masked: cfg.masked_key(),
        auto_clean_on_import: cfg.auto_clean_on_import,
        is_local: cfg.is_local(),
        using_internal_ai: false,
        pro_ai_daily_limit: None,
        pro_ai_remaining: None,
    }
}

async fn get_ai_settings(
    user: AuthUser,
    State(state): State<AppState>,
) -> impl IntoResponse {
    if let Some(ref db) = state.db {
        return match db.ai_settings().get_for_user(user.id).await {
            Ok(cfg) => {
                let mut resp = to_settings_response(&cfg);
                if !cfg.is_configured() && user.is_pro && load_internal_pro_ai_config().is_some() {
                    let limit = pro_ai_daily_limit();
                    let used = db.get_pro_ai_usage_today(user.id).await.unwrap_or(0);
                    resp.using_internal_ai = true;
                    resp.auto_clean_on_import = true;
                    if limit > 0 {
                        resp.pro_ai_daily_limit = Some(limit);
                        resp.pro_ai_remaining = Some((limit - used).max(0));
                    }
                }
                (StatusCode::OK, Json(resp)).into_response()
            }
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Failed to load AI settings: {e}") })),
            )
                .into_response(),
        };
    }
    let cfg = load_ai_config(&state.output_root);
    (StatusCode::OK, Json(to_settings_response(&cfg))).into_response()
}

async fn put_ai_settings(
    user: AuthUser,
    State(state): State<AppState>,
    Json(req): Json<UpdateAiSettingsRequest>,
) -> impl IntoResponse {
    if let Some(ref db) = state.db {
        let mut cfg = db.ai_settings().get_for_user(user.id).await.unwrap_or_default();
        cfg.provider = req.provider.trim().to_string();
        cfg.base_url = req.base_url.trim().to_string();
        cfg.model = req.model.trim().to_string();
        if let Some(new_key) = req.api_key {
            let trimmed = new_key.trim();
            if !trimmed.is_empty() {
                cfg.api_key = trimmed.to_string();
            }
        }
        if let Some(auto) = req.auto_clean_on_import {
            cfg.auto_clean_on_import = auto;
        }
        return match db.ai_settings().upsert_for_user(user.id, &cfg).await {
            Ok(_) => (StatusCode::OK, Json(to_settings_response(&cfg))).into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Failed to save AI settings: {e}") })),
            )
                .into_response(),
        };
    }

    let mut cfg = load_ai_config(&state.output_root);
    cfg.provider = req.provider.trim().to_string();
    cfg.base_url = req.base_url.trim().to_string();
    cfg.model = req.model.trim().to_string();
    if let Some(new_key) = req.api_key {
        let trimmed = new_key.trim();
        if !trimmed.is_empty() {
            cfg.api_key = trimmed.to_string();
        }
    }
    if let Some(auto) = req.auto_clean_on_import {
        cfg.auto_clean_on_import = auto;
    }

    let path = ai_settings_path(&state.output_root);
    match serde_json::to_string_pretty(&cfg) {
        Ok(json_str) => {
            if let Err(e) = std::fs::write(&path, json_str) {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("Failed to save AI settings: {e}") })),
                )
                    .into_response();
            }
            (StatusCode::OK, Json(to_settings_response(&cfg))).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Serialization error: {e}") })),
        )
            .into_response(),
    }
}

fn backup_raw_artifacts(dir: &Path) {
    for name in ["notes", "code-snippets", "diagrams"] {
        let src = dir.join(format!("{name}.md"));
        let dst = dir.join(format!("{name}.raw.md"));
        if src.exists() && !dst.exists() {
            let _ = std::fs::copy(&src, &dst);
        }
    }
}

async fn detect_ai_model(
    user: AuthUser,
    State(state): State<AppState>,
    Json(req): Json<Option<UpdateAiSettingsRequest>>,
) -> impl IntoResponse {
    let mut cfg = match &state.db {
        Some(db) => db.ai_settings().get_for_user(user.id).await.unwrap_or_default(),
        None => load_ai_config(&state.output_root),
    };
    if let Some(r) = req {
        if !r.provider.trim().is_empty() {
            cfg.provider = r.provider.trim().to_string();
        }
        if !r.base_url.trim().is_empty() {
            cfg.base_url = r.base_url.trim().to_string();
        }
        if let Some(k) = r.api_key {
            if !k.trim().is_empty() {
                cfg.api_key = k.trim().to_string();
            }
        }
    }

    match detect_model(&cfg).await {
        Ok((best, models)) => (
            StatusCode::OK,
            Json(serde_json::json!({ "ok": true, "model": best, "models": models })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::BAD_GATEWAY,
            Json(serde_json::json!({ "ok": false, "error": err.to_string() })),
        )
            .into_response(),
    }
}

async fn test_ai_settings(
    user: AuthUser,
    State(state): State<AppState>,
    Json(req): Json<Option<UpdateAiSettingsRequest>>,
) -> impl IntoResponse {
    let mut cfg = match &state.db {
        Some(db) => db.ai_settings().get_for_user(user.id).await.unwrap_or_default(),
        None => load_ai_config(&state.output_root),
    };
    if let Some(r) = req {
        if !r.provider.trim().is_empty() {
            cfg.provider = r.provider.trim().to_string();
        }
        if !r.base_url.trim().is_empty() {
            cfg.base_url = r.base_url.trim().to_string();
        }
        cfg.model = r.model.trim().to_string();
        if let Some(k) = r.api_key {
            if !k.trim().is_empty() {
                cfg.api_key = k.trim().to_string();
            }
        }
    }

    match test_connection(&cfg).await {
        Ok((reply, model_used)) => (
            StatusCode::OK,
            Json(serde_json::json!({ "ok": true, "reply": reply, "model": model_used })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::BAD_GATEWAY,
            Json(serde_json::json!({ "ok": false, "error": err.to_string() })),
        )
            .into_response(),
    }
}

async fn clean_pack_ocr_handler(
    user: AuthUser,
    State(state): State<AppState>,
    AxumPath(video_id): AxumPath<String>,
    _req: Option<Json<CleanOcrRequest>>,
) -> impl IntoResponse {
    if !is_safe_id(&video_id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid id" })),
        )
            .into_response();
    }

    let (cfg, using_internal) = match &state.db {
        Some(db) => resolve_ai_config_for_user(db, user.id, Some(user.is_pro)).await,
        None => (load_ai_config(&state.output_root), false),
    };
    if !cfg.is_configured() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "No AI API key configured. Click 'Connect AI' in the sidebar first." })),
        )
            .into_response();
    }
    if using_internal {
        if let Some(ref db) = state.db {
            let limit = pro_ai_daily_limit();
            match db.consume_pro_ai_quota(user.id, limit).await {
                Ok(Some(_)) => {}
                Ok(None) => {
                    return (
                        StatusCode::TOO_MANY_REQUESTS,
                        Json(serde_json::json!({
                            "error": format!("Daily Pro AI clean-note limit ({limit}/day) reached. Try again tomorrow or connect your own API key.")
                        })),
                    )
                        .into_response();
                }
                Err(e) => {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(serde_json::json!({ "error": format!("Failed to check Pro AI quota: {e}") })),
                    )
                        .into_response();
                }
            }
        }
    }

    let asset_dir = if let Some(ref db) = state.db {
        match db.get_pack_asset_dir(&video_id, user.id, false).await {
            Ok(Some(d)) if is_safe_id(&d) && !d.starts_with('_') => d,
            Ok(_) => {
                return (
                    StatusCode::NOT_FOUND,
                    Json(serde_json::json!({ "error": "Study pack not found" })),
                )
                    .into_response();
            }
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("DB error: {e}") })),
                )
                    .into_response();
            }
        }
    } else {
        video_id.clone()
    };

    let dir = state.output_root.join(&asset_dir);
    let Ok(meta_raw) = std::fs::read_to_string(dir.join("metadata.json")) else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Study pack not found" })),
        )
            .into_response();
    };
    let Ok(mut metadata) = serde_json::from_str::<VideoMetadata>(&meta_raw) else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": "Corrupted metadata.json" })),
        )
            .into_response();
    };
    metadata.video_id = video_id.clone();

    let frames = std::fs::read_to_string(dir.join("frames.json"))
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<FrameInfo>>(&s).ok())
        .unwrap_or_default();

    let cues = std::fs::read_to_string(dir.join("transcript.vtt"))
        .map(|vtt| parse_vtt(&vtt))
        .unwrap_or_default();

    let enhanced = match generate_clean_pack_notes(&cfg, &metadata, &cues, &frames).await {
        Ok(e) => e,
        Err(e) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": e.to_string() })),
            )
                .into_response()
        }
    };

    backup_raw_artifacts(&dir);
    let _ = std::fs::write(dir.join("notes.md"), &enhanced.notes_md);
    let _ = std::fs::write(dir.join("code-snippets.md"), &enhanced.code_snippets_md);
    let _ = std::fs::write(dir.join("diagrams.md"), &enhanced.diagrams_md);

    metadata.status = "ai_enhanced".to_string();
    if let Ok(meta_json) = serde_json::to_string_pretty(&metadata) {
        let _ = std::fs::write(dir.join("metadata.json"), meta_json);
    }

    let qr = std::fs::read_to_string(dir.join("quality-report.md")).unwrap_or_default();
    let fp = dir.join("notes.md").display().to_string();
    if let Some(ref db) = state.db {
        let _ = db
            .upsert_pack(
                Some(user.id),
                Some(&asset_dir),
                &metadata,
                &frames,
                &enhanced.notes_md,
                &enhanced.diagrams_md,
                &enhanced.code_snippets_md,
                &qr,
                false,
                Some(&fp),
            )
            .await;
    }

    let stats = CleanOcrStats {
        frames_processed: enhanced.frames_processed,
        frames_cleaned: enhanced.frames_processed,
        frames_failed: 0,
        frames_skipped_unchanged: enhanced.frames_skipped_unchanged,
        batches_sent: 1,
        chars_before: enhanced.chars_in,
        chars_after: enhanced.chars_out,
        model_used: Some(enhanced.model_used),
        notes_enhanced: true,
        last_error: None,
    };

    let backlinks = if let Some(ref db) = state.db {
        db.get_backlinks_for_owner(user.id, &metadata.video_id, &metadata.title)
            .await
            .unwrap_or_default()
    } else {
        compute_backlinks(&state.output_root, &metadata.video_id, &metadata.title)
    };
    let detail = PackDetail {
        metadata,
        frames,
        notes_md: enhanced.notes_md,
        diagrams_md: enhanced.diagrams_md,
        code_snippets_md: enhanced.code_snippets_md,
        quality_report_md: qr,
        is_custom_note: false,
        file_path: Some(fp),
        backlinks,
    };

    (StatusCode::OK, Json(CleanOcrResponse { stats, pack: detail })).into_response()
}

async fn delete_pack(
    user: AuthUser,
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

    if let Some(ref db) = state.db {
        return match db.delete_pack_for_owner(user.id, &video_id).await {
            Ok(true) => (
                StatusCode::OK,
                Json(serde_json::json!({ "status": "deleted" })),
            )
                .into_response(),
            Ok(false) => (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "Not found" })),
            )
                .into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Failed to delete from database: {e}") })),
            )
                .into_response(),
        };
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
