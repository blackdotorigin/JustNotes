use crate::auth::AuthUser;
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Extension, Path as AxumPath, State},
    http::StatusCode,
    response::IntoResponse,
    routing::{get, post, put},
    Json, Router,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Mutex;
use uuid::Uuid;

const DEFAULT_CHUNK_SIZE: u64 = 4 * 1024 * 1024; // 4 MB
const MIN_CHUNK_SIZE: u64 = 256 * 1024; // 256 KB
const MAX_CHUNK_SIZE: u64 = 16 * 1024 * 1024; // 16 MB
const MAX_FILE_SIZE: u64 = 10 * 1024 * 1024 * 1024; // 10 GB
const ALLOWED_EXTENSIONS: &[&str] = &["mp4", "webm", "mkv", "mov", "m4v", "avi"];

#[derive(Clone)]
pub struct UploadState {
    output_root: PathBuf,
    locks: Arc<Mutex<HashMap<Uuid, Arc<Mutex<()>>>>>,
    init_lock: Arc<Mutex<()>>,
}

impl UploadState {
    pub fn new(output_root: PathBuf) -> Self {
        Self {
            output_root,
            locks: Arc::new(Mutex::new(HashMap::new())),
            init_lock: Arc::new(Mutex::new(())),
        }
    }

    fn uploads_root(&self) -> PathBuf {
        self.output_root.join("_uploads")
    }

    fn videos_root(&self) -> PathBuf {
        self.output_root.join("_videos")
    }

    fn session_dir(&self, id: Uuid) -> PathBuf {
        self.uploads_root().join(id.to_string())
    }

    fn session_file(&self, id: Uuid) -> PathBuf {
        self.session_dir(id).join("session.json")
    }

    fn chunks_dir(&self, id: Uuid) -> PathBuf {
        self.session_dir(id).join("chunks")
    }

    fn chunk_path(&self, id: Uuid, index: u64) -> PathBuf {
        self.chunks_dir(id).join(format!("{index:06}.part"))
    }

    async fn upload_lock(&self, id: Uuid) -> Arc<Mutex<()>> {
        let mut guard = self.locks.lock().await;
        guard
            .entry(id)
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct UploadSession {
    upload_id: Uuid,
    #[serde(default)]
    owner_id: Option<Uuid>,
    fingerprint: String,
    file_name: String,
    extension: String,
    file_size: u64,
    mime_type: String,
    chunk_size: u64,
    total_chunks: u64,
    completed: bool,
    local_video_path: Option<String>,
    created_at: DateTime<Utc>,
    updated_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
struct UploadInitRequest {
    fingerprint: String,
    file_name: String,
    file_size: u64,
    mime_type: Option<String>,
    chunk_size: Option<u64>,
    total_chunks: Option<u64>,
}

#[derive(Debug, Serialize)]
struct UploadInitResponse {
    upload_id: Uuid,
    chunk_size: u64,
    uploaded_chunks: Vec<u64>,
}

#[derive(Debug, Serialize)]
struct UploadStatusResponse {
    upload_id: Uuid,
    uploaded_chunks: Vec<u64>,
    total_chunks: u64,
    completed: bool,
    local_video_path: Option<String>,
}

#[derive(Debug, Serialize)]
struct UploadCompleteResponse {
    upload_id: Uuid,
    local_video_path: String,
    file_name: String,
    file_size: u64,
}

pub fn router(output_root: PathBuf) -> Router {
    let state = UploadState::new(output_root);
    Router::new()
        .route("/api/uploads/init", post(init_upload))
        .route("/api/uploads/{id}", get(get_upload).delete(delete_upload))
        .route(
            "/api/uploads/{id}/chunks/{index}",
            put(put_chunk).layer(DefaultBodyLimit::max(MAX_CHUNK_SIZE as usize)),
        )
        .route("/api/uploads/{id}/complete", post(complete_upload))
        .with_state(state)
}

fn json_error(status: StatusCode, msg: impl Into<String>) -> axum::response::Response {
    (status, Json(serde_json::json!({ "error": msg.into() }))).into_response()
}

fn sanitize_video_extension(file_name: &str) -> &'static str {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    ALLOWED_EXTENSIONS
        .iter()
        .copied()
        .find(|allowed| *allowed == ext.as_str())
        .unwrap_or("mp4")
}

fn sanitize_stem_slug(file_name: &str) -> String {
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("video");
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in stem.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 28 {
            break;
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        "video".to_string()
    } else {
        trimmed.to_string()
    }
}

fn expected_chunk_len(file_size: u64, chunk_size: u64, index: u64) -> Option<u64> {
    let start = index.checked_mul(chunk_size)?;
    if start >= file_size {
        return None;
    }
    Some((file_size - start).min(chunk_size))
}

fn compute_total_chunks(file_size: u64, chunk_size: u64) -> u64 {
    file_size.div_ceil(chunk_size)
}

async fn atomic_write_bytes(dest: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = dest.parent().unwrap_or_else(|| Path::new("."));
    let tmp = parent.join(format!(
        ".tmp-{}-{}",
        Uuid::new_v4(),
        dest.file_name().and_then(|n| n.to_str()).unwrap_or("file")
    ));
    let mut file = tokio::fs::File::create(&tmp).await?;
    if let Err(e) = file.write_all(bytes).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e);
    }
    if let Err(e) = file.sync_all().await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e);
    }
    drop(file);
    if let Err(e) = tokio::fs::rename(&tmp, dest).await {
        let _ = tokio::fs::remove_file(&tmp).await;
        return Err(e);
    }
    Ok(())
}

async fn save_session(state: &UploadState, session: &UploadSession) -> Result<(), String> {
    let json = serde_json::to_vec_pretty(session).map_err(|e| e.to_string())?;
    atomic_write_bytes(&state.session_file(session.upload_id), &json)
        .await
        .map_err(|e| format!("Failed to persist upload session: {e}"))
}

async fn load_session(state: &UploadState, id: Uuid) -> Result<Option<UploadSession>, String> {
    let path = state.session_file(id);
    match tokio::fs::read(&path).await {
        Ok(raw) => {
            let session: UploadSession =
                serde_json::from_slice(&raw).map_err(|e| format!("Corrupted upload session: {e}"))?;
            Ok(Some(session))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("Failed to read upload session: {e}")),
    }
}

async fn scan_uploaded_chunks(state: &UploadState, session: &UploadSession) -> Vec<u64> {
    let dir = state.chunks_dir(session.upload_id);
    let Ok(mut entries) = tokio::fs::read_dir(&dir).await else {
        return Vec::new();
    };
    let mut found = Vec::new();
    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name();
        let Some(name_str) = name.to_str() else {
            continue;
        };
        if !name_str.ends_with(".part") || name_str.starts_with('.') {
            continue;
        }
        let Ok(index) = name_str.trim_end_matches(".part").parse::<u64>() else {
            continue;
        };
        let Some(expected) = expected_chunk_len(session.file_size, session.chunk_size, index) else {
            continue;
        };
        if let Ok(meta) = entry.metadata().await {
            if meta.is_file() && meta.len() == expected {
                found.push(index);
            }
        }
    }
    found.sort_unstable();
    found.dedup();
    found
}

async fn find_reusable_session(
    state: &UploadState,
    owner_id: Uuid,
    fingerprint: &str,
    file_size: u64,
    chunk_size: u64,
) -> Option<UploadSession> {
    let Ok(mut entries) = tokio::fs::read_dir(state.uploads_root()).await else {
        return None;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path().join("session.json");
        let Ok(raw) = tokio::fs::read(&path).await else {
            continue;
        };
        let Ok(session) = serde_json::from_slice::<UploadSession>(&raw) else {
            continue;
        };
        if !session.completed
            && session.owner_id == Some(owner_id)
            && session.fingerprint == fingerprint
            && session.file_size == file_size
            && session.chunk_size == chunk_size
        {
            return Some(session);
        }
    }
    None
}

async fn init_upload(
    State(state): State<UploadState>,
    Extension(user): Extension<AuthUser>,
    Json(req): Json<UploadInitRequest>,
) -> impl IntoResponse {
    if req.fingerprint.trim().is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "fingerprint is required");
    }
    if req.file_name.trim().is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "file_name is required");
    }
    if req.file_size == 0 || req.file_size > MAX_FILE_SIZE {
        return json_error(
            StatusCode::BAD_REQUEST,
            format!("file_size must be between 1 and {MAX_FILE_SIZE} bytes"),
        );
    }

    let chunk_size = req.chunk_size.unwrap_or(DEFAULT_CHUNK_SIZE);
    if !(MIN_CHUNK_SIZE..=MAX_CHUNK_SIZE).contains(&chunk_size) {
        return json_error(
            StatusCode::BAD_REQUEST,
            format!("chunk_size must be between {MIN_CHUNK_SIZE} and {MAX_CHUNK_SIZE} bytes"),
        );
    }

    let total_chunks = compute_total_chunks(req.file_size, chunk_size);
    if let Some(client_total) = req.total_chunks {
        if client_total != total_chunks {
            return json_error(
                StatusCode::BAD_REQUEST,
                format!("total_chunks mismatch: expected {total_chunks}, got {client_total}"),
            );
        }
    }

    let _init_guard = state.init_lock.lock().await;

    if let Err(e) = tokio::fs::create_dir_all(state.uploads_root()).await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to create uploads dir: {e}"),
        );
    }

    // Reuse an existing incomplete upload for the exact same file fingerprint and owner.
    if let Some(existing) =
        find_reusable_session(&state, user.id, req.fingerprint.trim(), req.file_size, chunk_size)
            .await
    {
        let uploaded_chunks = scan_uploaded_chunks(&state, &existing).await;
        return (
            StatusCode::OK,
            Json(UploadInitResponse {
                upload_id: existing.upload_id,
                chunk_size: existing.chunk_size,
                uploaded_chunks,
            }),
        )
            .into_response();
    }

    let upload_id = Uuid::new_v4();
    if let Err(e) = tokio::fs::create_dir_all(state.chunks_dir(upload_id)).await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to create upload chunk dir: {e}"),
        );
    }

    let now = Utc::now();
    let session = UploadSession {
        upload_id,
        owner_id: Some(user.id),
        fingerprint: req.fingerprint.trim().to_string(),
        file_name: req.file_name.trim().to_string(),
        extension: sanitize_video_extension(&req.file_name).to_string(),
        file_size: req.file_size,
        mime_type: req
            .mime_type
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| "application/octet-stream".to_string()),
        chunk_size,
        total_chunks,
        completed: false,
        local_video_path: None,
        created_at: now,
        updated_at: now,
    };

    if let Err(e) = save_session(&state, &session).await {
        let _ = tokio::fs::remove_dir_all(state.session_dir(upload_id)).await;
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, e);
    }

    (
        StatusCode::CREATED,
        Json(UploadInitResponse {
            upload_id,
            chunk_size,
            uploaded_chunks: Vec::new(),
        }),
    )
        .into_response()
}

async fn get_upload(
    State(state): State<UploadState>,
    Extension(user): Extension<AuthUser>,
    AxumPath(id): AxumPath<Uuid>,
) -> impl IntoResponse {
    let session = match load_session(&state, id).await {
        Ok(Some(s)) if s.owner_id == Some(user.id) || user.role.is_admin() => s,
        Ok(_) => return json_error(StatusCode::NOT_FOUND, "Upload session not found"),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    // If marked completed, confirm the assembled video file still exists on disk.
    // Otherwise return 404 so clients automatically start a fresh upload instead of reusing a dead path.
    if session.completed {
        let still_exists = session
            .local_video_path
            .as_deref()
            .and_then(|raw| justnotes_core::input::resolve_managed_video_path(&state.output_root, raw))
            .is_some_and(|p| p.is_file());
        if !still_exists {
            return json_error(
                StatusCode::NOT_FOUND,
                "Previous uploaded video file is no longer on the server; please re-upload.",
            );
        }
    }

    let uploaded_chunks = if session.completed {
        (0..session.total_chunks).collect()
    } else {
        scan_uploaded_chunks(&state, &session).await
    };

    let portable_path = session.local_video_path.as_deref().map(|raw| {
        justnotes_core::input::to_portable_video_key(raw).unwrap_or_else(|| raw.to_string())
    });

    (
        StatusCode::OK,
        Json(UploadStatusResponse {
            upload_id: session.upload_id,
            uploaded_chunks,
            total_chunks: session.total_chunks,
            completed: session.completed,
            local_video_path: portable_path,
        }),
    )
        .into_response()
}

async fn put_chunk(
    State(state): State<UploadState>,
    Extension(user): Extension<AuthUser>,
    AxumPath((id, index)): AxumPath<(Uuid, u64)>,
    body: Bytes,
) -> impl IntoResponse {
    let session = match load_session(&state, id).await {
        Ok(Some(s)) if s.owner_id == Some(user.id) || user.role.is_admin() => s,
        Ok(_) => return json_error(StatusCode::NOT_FOUND, "Upload session not found"),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    if session.completed {
        return json_error(StatusCode::CONFLICT, "Upload session is already completed");
    }

    let Some(expected_len) = expected_chunk_len(session.file_size, session.chunk_size, index)
    else {
        return json_error(
            StatusCode::BAD_REQUEST,
            format!("Chunk index {index} out of range (total {})", session.total_chunks),
        );
    };

    if body.len() as u64 != expected_len {
        return json_error(
            StatusCode::BAD_REQUEST,
            format!(
                "Chunk {index} size mismatch: expected {expected_len} bytes, got {} bytes",
                body.len()
            ),
        );
    }

    if let Err(e) = tokio::fs::create_dir_all(state.chunks_dir(id)).await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to prepare chunk dir: {e}"),
        );
    }

    let dest = state.chunk_path(id, index);
    if let Err(e) = atomic_write_bytes(&dest, &body).await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to save chunk {index}: {e}"),
        );
    }

    (
        StatusCode::OK,
        Json(serde_json::json!({
            "upload_id": id,
            "index": index,
            "size": body.len(),
        })),
    )
        .into_response()
}

async fn complete_upload(
    State(state): State<UploadState>,
    Extension(user): Extension<AuthUser>,
    AxumPath(id): AxumPath<Uuid>,
) -> impl IntoResponse {
    let lock = state.upload_lock(id).await;
    let _guard = lock.lock().await;

    let mut session = match load_session(&state, id).await {
        Ok(Some(s)) if s.owner_id == Some(user.id) || user.role.is_admin() => s,
        Ok(_) => return json_error(StatusCode::NOT_FOUND, "Upload session not found"),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    };

    // Idempotent retry after completion (verify file still exists and return portable key `_videos/<filename>`).
    if session.completed {
        if let Some(ref path) = session.local_video_path {
            let exists = justnotes_core::input::resolve_managed_video_path(&state.output_root, path)
                .is_some_and(|p| p.is_file());
            if !exists {
                return json_error(
                    StatusCode::NOT_FOUND,
                    "Previous uploaded video file is no longer on the server; please re-upload.",
                );
            }
            let portable = justnotes_core::input::to_portable_video_key(path)
                .unwrap_or_else(|| path.clone());
            return (
                StatusCode::OK,
                Json(UploadCompleteResponse {
                    upload_id: session.upload_id,
                    local_video_path: portable,
                    file_name: session.file_name,
                    file_size: session.file_size,
                }),
            )
                .into_response();
        }
    }

    // Verify all chunks exist with exact expected sizes before assembling.
    let mut missing = Vec::new();
    for idx in 0..session.total_chunks {
        let Some(expected) = expected_chunk_len(session.file_size, session.chunk_size, idx) else {
            return json_error(StatusCode::INTERNAL_SERVER_ERROR, "Invalid session bounds");
        };
        let path = state.chunk_path(id, idx);
        match tokio::fs::metadata(&path).await {
            Ok(meta) if meta.is_file() && meta.len() == expected => {}
            _ => missing.push(idx),
        }
    }

    if !missing.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Cannot complete upload: {} chunk(s) missing or incomplete", missing.len()),
                "missing_chunks": missing,
            })),
        )
            .into_response();
    }

    if let Err(e) = tokio::fs::create_dir_all(state.videos_root()).await {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to create videos directory: {e}"),
        );
    }

    let slug = sanitize_stem_slug(&session.file_name);
    let short_id = &session.upload_id.simple().to_string()[..8];
    let final_path = state
        .videos_root()
        .join(format!("{slug}-{short_id}.{}", session.extension));
    let tmp_path = state
        .videos_root()
        .join(format!(".tmp-{}.{}", session.upload_id, session.extension));

    let assemble_res: Result<u64, String> = async {
        let mut out = tokio::fs::File::create(&tmp_path)
            .await
            .map_err(|e| format!("Failed to create destination video file: {e}"))?;
        let mut total_written = 0u64;
        let mut buf = vec![0u8; 256 * 1024];

        for idx in 0..session.total_chunks {
            let mut part = tokio::fs::File::open(state.chunk_path(id, idx))
                .await
                .map_err(|e| format!("Failed to open chunk {idx}: {e}"))?;
            loop {
                let n = part
                    .read(&mut buf)
                    .await
                    .map_err(|e| format!("Failed to read chunk {idx}: {e}"))?;
                if n == 0 {
                    break;
                }
                out.write_all(&buf[..n])
                    .await
                    .map_err(|e| format!("Failed to write assembled video: {e}"))?;
                total_written += n as u64;
            }
        }

        out.sync_all()
            .await
            .map_err(|e| format!("Failed to flush assembled video: {e}"))?;
        drop(out);

        if total_written != session.file_size {
            return Err(format!(
                "Assembled file size mismatch: expected {}, got {total_written}",
                session.file_size
            ));
        }

        tokio::fs::rename(&tmp_path, &final_path)
            .await
            .map_err(|e| format!("Failed to finalize video file: {e}"))?;
        Ok(total_written)
    }
    .await;

    if let Err(e) = assemble_res {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, e);
    }

    let final_path_str = final_path.display().to_string();
    let portable_key = justnotes_core::input::to_portable_video_key(&final_path_str)
        .unwrap_or_else(|| final_path_str.clone());
    session.completed = true;
    session.local_video_path = Some(portable_key.clone());
    session.updated_at = Utc::now();

    if let Err(e) = save_session(&state, &session).await {
        return json_error(StatusCode::INTERNAL_SERVER_ERROR, e);
    }

    let _ = tokio::fs::remove_dir_all(state.chunks_dir(id)).await;

    (
        StatusCode::OK,
        Json(UploadCompleteResponse {
            upload_id: session.upload_id,
            local_video_path: portable_key,
            file_name: session.file_name,
            file_size: session.file_size,
        }),
    )
        .into_response()
}

async fn delete_upload(
    State(state): State<UploadState>,
    Extension(user): Extension<AuthUser>,
    AxumPath(id): AxumPath<Uuid>,
) -> impl IntoResponse {
    let lock = state.upload_lock(id).await;
    let _guard = lock.lock().await;

    let session = match load_session(&state, id).await {
        Ok(Some(s)) if s.owner_id == Some(user.id) || user.role.is_admin() => s,
        Ok(_) => return json_error(StatusCode::NOT_FOUND, "Upload session not found"),
        Err(e) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, e),
    };
    let _ = session;

    let dir = state.session_dir(id);
    if !dir.exists() {
        return json_error(StatusCode::NOT_FOUND, "Upload session not found");
    }

    let result = tokio::fs::remove_dir_all(&dir).await;
    state.locks.lock().await.remove(&id);

    match result {
        Ok(_) => (StatusCode::OK, Json(serde_json::json!({ "status": "deleted" }))).into_response(),
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to delete upload session: {e}"),
        ),
    }
}

/// Removes abandoned incomplete uploads and stale completed upload session metadata
/// older than `max_age_secs` inside `<output_root>/_uploads/`.
pub async fn cleanup_expired_uploads(output_root: &Path, max_age_secs: u64) -> usize {
    let uploads_root = output_root.join("_uploads");
    let Ok(mut entries) = tokio::fs::read_dir(&uploads_root).await else {
        return 0;
    };
    let cutoff = Utc::now() - chrono::Duration::seconds(max_age_secs as i64);
    let mut removed = 0usize;

    while let Ok(Some(entry)) = entries.next_entry().await {
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let session_path = dir.join("session.json");
        let is_stale = match tokio::fs::read_to_string(&session_path).await {
            Ok(raw) => serde_json::from_str::<UploadSession>(&raw)
                .map(|s| s.updated_at < cutoff)
                .unwrap_or(true),
            Err(_) => tokio::fs::metadata(&dir)
                .await
                .and_then(|m| m.modified())
                .map(|mtime| DateTime::<Utc>::from(mtime) < cutoff)
                .unwrap_or(false),
        };
        if is_stale && tokio::fs::remove_dir_all(&dir).await.is_ok() {
            removed += 1;
        }
    }

    removed
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("justnotes_upload_test_{label}_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn sanitizes_extensions_and_slugs() {
        assert_eq!(sanitize_video_extension("lecture.MKV"), "mkv");
        assert_eq!(sanitize_video_extension("../../evil.exe"), "mp4");
        assert_eq!(sanitize_stem_slug("My Java Course #1!.mp4"), "my-java-course-1");
        assert_eq!(sanitize_stem_slug("..."), "video");
    }

    #[test]
    fn computes_chunk_lengths_accurately() {
        assert_eq!(compute_total_chunks(1000, 300), 4);
        assert_eq!(expected_chunk_len(1000, 300, 0), Some(300));
        assert_eq!(expected_chunk_len(1000, 300, 3), Some(100));
        assert_eq!(expected_chunk_len(1000, 300, 4), None);
    }

    #[tokio::test]
    async fn init_chunk_resume_complete_and_delete_roundtrip() {
        let root = temp_root("roundtrip");
        let state = UploadState::new(root.clone());
        let chunk_size = MIN_CHUNK_SIZE;
        let payload = vec![42u8; (chunk_size + 1234) as usize];
        let file_size = payload.len() as u64;

        let id = Uuid::new_v4();
        tokio::fs::create_dir_all(state.chunks_dir(id)).await.unwrap();
        let test_owner = Uuid::new_v4();
        let test_user = AuthUser {
            id: test_owner,
            email: "test@example.com".to_string(),
            display_name: "Test".to_string(),
            role: crate::auth::Role::User,
            is_pro: false,
            is_active: true,
            created_at: Utc::now(),
        };
        let session = UploadSession {
            upload_id: id,
            owner_id: Some(test_owner),
            fingerprint: "demo.mp4:fp".to_string(),
            file_name: "demo.mp4".to_string(),
            extension: "mp4".to_string(),
            file_size,
            mime_type: "video/mp4".to_string(),
            chunk_size,
            total_chunks: compute_total_chunks(file_size, chunk_size),
            completed: false,
            local_video_path: None,
            created_at: Utc::now(),
            updated_at: Utc::now(),
        };
        save_session(&state, &session).await.unwrap();

        // Save chunk 0 only and verify resume reports [0].
        atomic_write_bytes(&state.chunk_path(id, 0), &payload[..chunk_size as usize])
            .await
            .unwrap();
        assert_eq!(scan_uploaded_chunks(&state, &session).await, vec![0]);

        // Reusable session lookup matches fingerprint and owner.
        let reused = find_reusable_session(&state, test_owner, "demo.mp4:fp", file_size, chunk_size)
            .await
            .unwrap();
        assert_eq!(reused.upload_id, id);

        // Save chunk 1 and run assembly via complete_upload handler.
        atomic_write_bytes(&state.chunk_path(id, 1), &payload[chunk_size as usize..])
            .await
            .unwrap();
        let resp = complete_upload(State(state.clone()), Extension(test_user.clone()), AxumPath(id))
            .await
            .into_response();
        assert_eq!(resp.status(), StatusCode::OK);

        let updated = load_session(&state, id).await.unwrap().unwrap();
        assert!(updated.completed);
        let assembled_path = PathBuf::from(updated.local_video_path.unwrap());
        let assembled = tokio::fs::read(&assembled_path).await.unwrap();
        assert_eq!(assembled, payload);
        assert!(!state.chunks_dir(id).exists());

        // Cleanup works.
        let del_resp = delete_upload(State(state.clone()), Extension(test_user), AxumPath(id))
            .await
            .into_response();
        assert_eq!(del_resp.status(), StatusCode::OK);
        let _ = std::fs::remove_dir_all(&root);
    }
}
