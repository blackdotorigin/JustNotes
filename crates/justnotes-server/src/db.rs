use crate::dao::{AiSettingsDao, SessionDao, UserDao};
use crate::{BacklinkItem, CalendarDay, CanvasAssetMeta, CanvasBoardRecord, JobRecord, JobState, PackDetail, PackSummary};
use anyhow::{Context, Result};
use chrono::{DateTime, NaiveDate, Utc};
use justnotes_core::{FrameInfo, PipelineConfig, PipelineProgress, TranscriptSource, VideoMetadata};
use regex::Regex;
use sqlx::postgres::PgPoolOptions;
use sqlx::{PgPool, Row};
use std::collections::HashSet;
use std::path::Path;
use std::sync::OnceLock;
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct QueuedJobPayload {
    pub id: Uuid,
    pub owner_id: Option<Uuid>,
    pub input: String,
    pub local_video_path: Option<String>,
    pub preferred_lang: String,
    pub baseline_interval_secs: u64,
    pub max_frames: usize,
    pub overwrite: bool,
    pub allow_video_download: bool,
    pub strict_lang: bool,
    pub run_ocr: bool,
}

impl QueuedJobPayload {
    pub fn into_pipeline_config(self, output_root: &Path) -> PipelineConfig {
        let resolved_local = self
            .local_video_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|raw| {
                justnotes_core::input::resolve_managed_video_path(output_root, raw)
                    .unwrap_or_else(|| std::path::PathBuf::from(raw))
            });
        PipelineConfig {
            input: self.input,
            local_video_path: resolved_local,
            preferred_lang: self.preferred_lang,
            output_root: output_root.to_path_buf(),
            baseline_interval_secs: self.baseline_interval_secs,
            max_frames: self.max_frames,
            overwrite: self.overwrite,
            allow_video_download: self.allow_video_download,
            strict_lang: self.strict_lang,
            run_ocr: self.run_ocr,
            ..PipelineConfig::default()
        }
    }
}

#[derive(Clone)]
pub struct Database {
    pool: PgPool,
}

impl Database {
    pub async fn connect(database_url: &str) -> Result<Self> {
        let pool = PgPoolOptions::new()
            .max_connections(10)
            .acquire_timeout(std::time::Duration::from_secs(10))
            .connect(database_url)
            .await
            .context("Failed to connect to Postgres via DATABASE_URL")?;

        let db = Self { pool };
        db.init_schema().await?;
        Ok(db)
    }

    pub fn users(&self) -> UserDao {
        UserDao::new(self.pool.clone())
    }

    pub fn sessions(&self) -> SessionDao {
        SessionDao::new(self.pool.clone())
    }

    pub fn ai_settings(&self) -> AiSettingsDao {
        AiSettingsDao::new(self.pool.clone())
    }

    pub async fn ping(&self) -> Result<()> {
        sqlx::query("SELECT 1").execute(&self.pool).await?;
        Ok(())
    }

    async fn init_schema(&self) -> Result<()> {
        let statements = [
            // --- RBAC Users & Sessions ---
            r#"
            CREATE TABLE IF NOT EXISTS users (
                id            UUID PRIMARY KEY,
                email         TEXT NOT NULL UNIQUE,
                display_name  TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                role          TEXT NOT NULL CHECK (role IN ('admin','user')) DEFAULT 'user',
                is_pro        BOOLEAN NOT NULL DEFAULT false,
                is_active     BOOLEAN NOT NULL DEFAULT true,
                created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
                updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
            )
            "#,
            "ALTER TABLE users ADD COLUMN IF NOT EXISTS is_pro BOOLEAN NOT NULL DEFAULT false",
            r#"
            CREATE TABLE IF NOT EXISTS pro_ai_usage (
                user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                usage_date DATE NOT NULL,
                requests   INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (user_id, usage_date)
            )
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS auth_sessions (
                token_hash TEXT PRIMARY KEY,
                user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                expires_at TIMESTAMPTZ NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT now()
            )
            "#,
            "CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions (user_id)",
            "CREATE INDEX IF NOT EXISTS idx_auth_sessions_exp ON auth_sessions (expires_at)",
            r#"
            CREATE TABLE IF NOT EXISTS user_ai_settings (
                user_id              UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
                provider             TEXT NOT NULL DEFAULT 'gemini',
                base_url             TEXT NOT NULL DEFAULT 'https://generativelanguage.googleapis.com/v1beta/openai',
                model                TEXT NOT NULL DEFAULT '',
                api_key              TEXT NOT NULL DEFAULT '',
                auto_clean_on_import BOOLEAN NOT NULL DEFAULT true,
                updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
            )
            "#,
            // --- Core App Tables ---
            r#"
            CREATE TABLE IF NOT EXISTS jobs (
                id                     UUID PRIMARY KEY,
                owner_id               UUID REFERENCES users(id) ON DELETE CASCADE,
                input                  TEXT NOT NULL,
                local_path             TEXT,
                preferred_lang         TEXT NOT NULL DEFAULT 'en',
                baseline_interval_secs BIGINT NOT NULL DEFAULT 1,
                max_frames             INTEGER NOT NULL DEFAULT 60,
                overwrite              BOOLEAN NOT NULL DEFAULT true,
                allow_video_download   BOOLEAN NOT NULL DEFAULT true,
                strict_lang            BOOLEAN NOT NULL DEFAULT true,
                run_ocr                BOOLEAN NOT NULL DEFAULT true,
                status                 TEXT NOT NULL CHECK (status IN ('queued','running','completed','failed','cancelled')),
                stage                  TEXT NOT NULL DEFAULT 'queued',
                message                TEXT NOT NULL DEFAULT '',
                percent                SMALLINT NOT NULL DEFAULT 0,
                video_id               TEXT,
                error                  TEXT,
                created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
                updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
            )
            "#,
            "ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_status_check",
            "ALTER TABLE jobs ADD CONSTRAINT jobs_status_check CHECK (status IN ('queued','running','completed','failed','cancelled'))",
            "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES users(id) ON DELETE CASCADE",
            "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS preferred_lang TEXT NOT NULL DEFAULT 'en'",
            "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS baseline_interval_secs BIGINT NOT NULL DEFAULT 1",
            "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS max_frames INTEGER NOT NULL DEFAULT 60",
            "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS overwrite BOOLEAN NOT NULL DEFAULT true",
            "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS allow_video_download BOOLEAN NOT NULL DEFAULT true",
            "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS strict_lang BOOLEAN NOT NULL DEFAULT true",
            "ALTER TABLE jobs ADD COLUMN IF NOT EXISTS run_ocr BOOLEAN NOT NULL DEFAULT true",
            "CREATE INDEX IF NOT EXISTS idx_jobs_queue ON jobs (status, created_at)",
            "CREATE INDEX IF NOT EXISTS idx_jobs_owner ON jobs (owner_id, created_at DESC)",
            r#"
            CREATE TABLE IF NOT EXISTS packs (
                video_id            TEXT PRIMARY KEY,
                owner_id            UUID REFERENCES users(id) ON DELETE CASCADE,
                asset_dir           TEXT,
                title               TEXT NOT NULL,
                channel             TEXT,
                source_url          TEXT NOT NULL DEFAULT '',
                duration_secs       DOUBLE PRECISION NOT NULL DEFAULT 0,
                transcript_source   TEXT NOT NULL DEFAULT 'Unavailable (no captions retrieved)',
                transcript_language TEXT,
                status              TEXT NOT NULL DEFAULT 'completed',
                is_custom_note      BOOLEAN NOT NULL DEFAULT false,
                file_path           TEXT,
                notes_md            TEXT NOT NULL DEFAULT '',
                code_snippets_md    TEXT NOT NULL DEFAULT '',
                diagrams_md         TEXT NOT NULL DEFAULT '',
                quality_report_md   TEXT NOT NULL DEFAULT '',
                frame_count         INTEGER NOT NULL DEFAULT 0,
                metadata_json       JSONB NOT NULL DEFAULT '{}'::jsonb,
                search_vec          TSVECTOR GENERATED ALWAYS AS (
                    to_tsvector(
                        'english',
                        coalesce(title, '') || ' ' || coalesce(notes_md, '') || ' ' || coalesce(code_snippets_md, '')
                    )
                ) STORED,
                processed_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
                updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
            )
            "#,
            "ALTER TABLE packs ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES users(id) ON DELETE CASCADE",
            "ALTER TABLE packs ADD COLUMN IF NOT EXISTS asset_dir TEXT",
            "ALTER TABLE packs ADD COLUMN IF NOT EXISTS file_path TEXT",
            "ALTER TABLE packs ADD COLUMN IF NOT EXISTS quality_report_md TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE packs ADD COLUMN IF NOT EXISTS frame_count INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE packs ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ NOT NULL DEFAULT now()",
            "CREATE INDEX IF NOT EXISTS idx_packs_search ON packs USING GIN (search_vec)",
            "CREATE INDEX IF NOT EXISTS idx_packs_owner ON packs (owner_id, processed_at DESC)",
            r#"
            CREATE TABLE IF NOT EXISTS calendar_entries (
                owner_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                entry_date DATE NOT NULL,
                title      TEXT NOT NULL DEFAULT '',
                markdown   TEXT NOT NULL DEFAULT '',
                tasks      JSONB NOT NULL DEFAULT '[]'::jsonb,
                updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                PRIMARY KEY (owner_id, entry_date)
            )
            "#,
            r#"
            CREATE TABLE IF NOT EXISTS canvas_boards (
                id           TEXT NOT NULL,
                owner_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                name         TEXT NOT NULL DEFAULT 'Feature Flow',
                elements     JSONB NOT NULL DEFAULT '[]'::jsonb,
                viewport     JSONB NOT NULL DEFAULT '{"x":0,"y":0,"zoom":1}'::jsonb,
                grid_mode    TEXT NOT NULL DEFAULT 'dots',
                sketch_mode  BOOLEAN NOT NULL DEFAULT true,
                snap_to_grid BOOLEAN NOT NULL DEFAULT false,
                updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
                PRIMARY KEY (owner_id, id)
            )
            "#,
            "CREATE INDEX IF NOT EXISTS idx_canvas_boards_owner ON canvas_boards (owner_id, updated_at DESC)",
            r#"
            CREATE TABLE IF NOT EXISTS canvas_assets (
                id           TEXT NOT NULL,
                owner_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
                name         TEXT NOT NULL DEFAULT 'asset',
                content_type TEXT NOT NULL,
                byte_size    INTEGER NOT NULL,
                data         BYTEA NOT NULL,
                created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
                PRIMARY KEY (owner_id, id)
            )
            "#,
            "CREATE INDEX IF NOT EXISTS idx_canvas_assets_owner ON canvas_assets (owner_id, created_at DESC)",
            r#"
            CREATE TABLE IF NOT EXISTS frames (
                id             TEXT NOT NULL,
                pack_id        TEXT NOT NULL REFERENCES packs(video_id) ON DELETE CASCADE,
                seq            INTEGER NOT NULL DEFAULT 0,
                timestamp_secs DOUBLE PRECISION NOT NULL,
                kind           TEXT NOT NULL,
                rel_path       TEXT NOT NULL,
                raw_ocr_text   TEXT,
                ocr_text       TEXT NOT NULL DEFAULT '',
                ai_cleaned     BOOLEAN NOT NULL DEFAULT false,
                chapter_title  TEXT,
                frame_json     JSONB NOT NULL DEFAULT '{}'::jsonb,
                PRIMARY KEY (pack_id, id)
            )
            "#,
            "ALTER TABLE frames ADD COLUMN IF NOT EXISTS seq INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE frames ADD COLUMN IF NOT EXISTS frame_json JSONB NOT NULL DEFAULT '{}'::jsonb",
            "ALTER TABLE frames ALTER COLUMN raw_ocr_text DROP NOT NULL",
            r#"
            CREATE TABLE IF NOT EXISTS backlinks (
                source_pack_id TEXT NOT NULL REFERENCES packs(video_id) ON DELETE CASCADE,
                target_slug    TEXT NOT NULL,
                PRIMARY KEY (source_pack_id, target_slug)
            )
            "#,
            "CREATE INDEX IF NOT EXISTS idx_backlinks_target ON backlinks (target_slug)",
            r#"
            CREATE TABLE IF NOT EXISTS upload_sessions (
                upload_id       UUID PRIMARY KEY,
                owner_id        UUID REFERENCES users(id) ON DELETE CASCADE,
                fingerprint     TEXT NOT NULL,
                file_name       TEXT NOT NULL,
                file_size       BIGINT NOT NULL,
                chunk_size      INTEGER NOT NULL,
                total_chunks    INTEGER NOT NULL,
                uploaded_chunks INTEGER[] NOT NULL DEFAULT '{}',
                local_path      TEXT,
                status          TEXT NOT NULL DEFAULT 'uploading',
                expires_at      TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '24 hours'),
                created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
                updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
            )
            "#,
            "ALTER TABLE upload_sessions ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES users(id) ON DELETE CASCADE",
            "CREATE INDEX IF NOT EXISTS idx_uploads_fingerprint ON upload_sessions (fingerprint)",
        ];

        for stmt in statements {
            sqlx::query(stmt).execute(&self.pool).await?;
        }
        Ok(())
    }

    /// Assigns any legacy pre-RBAC rows (`owner_id IS NULL`) to the first registered Admin.
    pub async fn claim_unowned_for_admin(&self, admin_id: Uuid) -> Result<()> {
        sqlx::query("UPDATE packs SET owner_id = $1 WHERE owner_id IS NULL")
            .bind(admin_id)
            .execute(&self.pool)
            .await?;
        sqlx::query("UPDATE jobs SET owner_id = $1 WHERE owner_id IS NULL")
            .bind(admin_id)
            .execute(&self.pool)
            .await?;
        sqlx::query("UPDATE upload_sessions SET owner_id = $1 WHERE owner_id IS NULL")
            .bind(admin_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Resets jobs stranded in `running` state after an unexpected server restart.
    pub async fn requeue_stale_running_jobs(&self) -> Result<u64> {
        let res = sqlx::query(
            "UPDATE jobs SET status = 'queued', stage = 'queued', message = 'Re-queued after restart', updated_at = now() WHERE status = 'running'",
        )
        .execute(&self.pool)
        .await?;
        Ok(res.rows_affected())
    }

    pub async fn enqueue_job(&self, payload: &QueuedJobPayload) -> Result<JobRecord> {
        let now = Utc::now();
        sqlx::query(
            r#"
            INSERT INTO jobs (
                id, owner_id, input, local_path, preferred_lang, baseline_interval_secs, max_frames,
                overwrite, allow_video_download, strict_lang, run_ocr,
                status, stage, message, percent, created_at, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'queued','queued','Queued for processing',0,$12,$12)
            "#,
        )
        .bind(payload.id)
        .bind(payload.owner_id)
        .bind(&payload.input)
        .bind(&payload.local_video_path)
        .bind(&payload.preferred_lang)
        .bind(payload.baseline_interval_secs as i64)
        .bind(payload.max_frames as i32)
        .bind(payload.overwrite)
        .bind(payload.allow_video_download)
        .bind(payload.strict_lang)
        .bind(payload.run_ocr)
        .bind(now)
        .execute(&self.pool)
        .await?;

        Ok(JobRecord {
            id: payload.id,
            input: payload.input.clone(),
            owner_id: None,
            state: JobState::Running,
            progress: PipelineProgress {
                stage: "queued".to_string(),
                message: "Queued for processing".to_string(),
                percent: 0,
            },
            video_id: None,
            error: None,
            created_at: now,
            updated_at: now,
        })
    }

    /// Atomically claims the oldest queued job using `FOR UPDATE SKIP LOCKED`.
    pub async fn claim_next_queued_job(&self) -> Result<Option<QueuedJobPayload>> {
        let row = sqlx::query(
            r#"
            WITH next_job AS (
                SELECT id FROM jobs
                WHERE status = 'queued'
                ORDER BY created_at ASC
                FOR UPDATE SKIP LOCKED
                LIMIT 1
            )
            UPDATE jobs
            SET status = 'running', stage = 'starting', message = 'Starting pipeline', percent = 2, updated_at = now()
            FROM next_job
            WHERE jobs.id = next_job.id
            RETURNING jobs.id, jobs.owner_id, jobs.input, jobs.local_path, jobs.preferred_lang,
                      jobs.baseline_interval_secs, jobs.max_frames, jobs.overwrite,
                      jobs.allow_video_download, jobs.strict_lang, jobs.run_ocr
            "#,
        )
        .fetch_optional(&self.pool)
        .await?;

        Ok(row.map(|r| QueuedJobPayload {
            id: r.get("id"),
            owner_id: r.get("owner_id"),
            input: r.get("input"),
            local_video_path: r.get("local_path"),
            preferred_lang: r.get("preferred_lang"),
            baseline_interval_secs: r.get::<i64, _>("baseline_interval_secs").max(1) as u64,
            max_frames: r.get::<i32, _>("max_frames").max(1) as usize,
            overwrite: r.get("overwrite"),
            allow_video_download: r.get("allow_video_download"),
            strict_lang: r.get("strict_lang"),
            run_ocr: r.get("run_ocr"),
        }))
    }

    pub async fn update_job_progress(&self, id: Uuid, progress: &PipelineProgress) -> Result<()> {
        sqlx::query(
            "UPDATE jobs SET stage = $2, message = $3, percent = $4, updated_at = now() WHERE id = $1 AND status = 'running'",
        )
        .bind(id)
        .bind(&progress.stage)
        .bind(&progress.message)
        .bind(progress.percent as i16)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn cancel_job_for_owner(&self, id: Uuid, owner_id: Uuid) -> Result<Option<()>> {
        let row = sqlx::query(
            "UPDATE jobs SET status = 'cancelled', stage = 'cancelled', message = 'Stopped by user', error = NULL, updated_at = now() WHERE id = $1 AND owner_id = $2 AND status IN ('queued','running') RETURNING id",
        )
        .bind(id)
        .bind(owner_id)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.map(|_| ()))
    }

    pub async fn is_job_running(&self, id: Uuid) -> Result<bool> {
        let running = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM jobs WHERE id = $1 AND status = 'running')",
        )
        .bind(id)
        .fetch_one(&self.pool)
        .await?;
        Ok(running)
    }

    pub async fn complete_job(&self, id: Uuid, video_id: &str, message: &str) -> Result<()> {
        sqlx::query(
            "UPDATE jobs SET status = 'completed', stage = 'done', message = $3, percent = 100, video_id = $2, updated_at = now() WHERE id = $1 AND status = 'running'",
        )
        .bind(id)
        .bind(video_id)
        .bind(message)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn fail_job(&self, id: Uuid, error: &str) -> Result<()> {
        sqlx::query(
            "UPDATE jobs SET status = 'failed', error = $2, updated_at = now() WHERE id = $1 AND status = 'running'",
        )
        .bind(id)
        .bind(error)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn get_pro_ai_usage_today(&self, user_id: Uuid) -> Result<i32> {
        let used: i32 = sqlx::query_scalar(
            "SELECT COALESCE((SELECT requests FROM pro_ai_usage WHERE user_id = $1 AND usage_date = CURRENT_DATE), 0)",
        )
        .bind(user_id)
        .fetch_one(&self.pool)
        .await?;
        Ok(used)
    }

    /// Atomically increments today's internal Pro AI counter if below `daily_limit`.
    /// Returns `Some(remaining)` when allowed, or `None` when the daily limit is reached.
    /// If `daily_limit <= 0`, usage is still recorded without enforcing a cap.
    pub async fn consume_pro_ai_quota(&self, user_id: Uuid, daily_limit: i32) -> Result<Option<i32>> {
        if daily_limit <= 0 {
            sqlx::query(
                r#"
                INSERT INTO pro_ai_usage (user_id, usage_date, requests)
                VALUES ($1, CURRENT_DATE, 1)
                ON CONFLICT (user_id, usage_date)
                DO UPDATE SET requests = pro_ai_usage.requests + 1
                "#,
            )
            .bind(user_id)
            .execute(&self.pool)
            .await?;
            return Ok(Some(-1));
        }

        let row: Option<i32> = sqlx::query_scalar(
            r#"
            INSERT INTO pro_ai_usage (user_id, usage_date, requests)
            VALUES ($1, CURRENT_DATE, 1)
            ON CONFLICT (user_id, usage_date)
            DO UPDATE SET requests = pro_ai_usage.requests + 1
            WHERE pro_ai_usage.requests < $2
            RETURNING requests
            "#,
        )
        .bind(user_id)
        .bind(daily_limit)
        .fetch_optional(&self.pool)
        .await?;

        Ok(row.map(|used| (daily_limit - used).max(0)))
    }

    pub async fn list_jobs_for_owner(&self, owner_id: Uuid) -> Result<Vec<JobRecord>> {
        let rows = sqlx::query(
            "SELECT id, input, status, stage, message, percent, video_id, error, created_at, updated_at FROM jobs WHERE owner_id = $1 ORDER BY created_at DESC LIMIT 100",
        )
        .bind(owner_id)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows.into_iter().map(row_to_job).collect())
    }

    pub async fn get_job_for_owner(&self, id: Uuid, owner_id: Uuid) -> Result<Option<JobRecord>> {
        let row = sqlx::query(
            "SELECT id, input, status, stage, message, percent, video_id, error, created_at, updated_at FROM jobs WHERE id = $1 AND owner_id = $2",
        )
        .bind(id)
        .bind(owner_id)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.map(row_to_job))
    }

    pub async fn pack_exists(&self, video_id: &str) -> Result<bool> {
        let exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM packs WHERE video_id = $1)")
                .bind(video_id)
                .fetch_one(&self.pool)
                .await?;
        Ok(exists)
    }

    /// Returns the disk directory name (relative to `output_root`) holding images for `video_id`,
    /// strictly enforcing ownership (or admin role).
    pub async fn get_pack_asset_dir(
        &self,
        video_id: &str,
        requester_id: Uuid,
        is_admin: bool,
    ) -> Result<Option<String>> {
        let row = if is_admin {
            sqlx::query("SELECT video_id, asset_dir FROM packs WHERE video_id = $1")
                .bind(video_id)
                .fetch_optional(&self.pool)
                .await?
        } else {
            sqlx::query(
                "SELECT video_id, asset_dir FROM packs WHERE video_id = $1 AND owner_id = $2",
            )
            .bind(video_id)
            .bind(requester_id)
            .fetch_optional(&self.pool)
            .await?
        };

        Ok(row.map(|r| {
            r.get::<Option<String>, _>("asset_dir")
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| r.get::<String, _>("video_id"))
        }))
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn upsert_pack(
        &self,
        owner_id: Option<Uuid>,
        asset_dir: Option<&str>,
        metadata: &VideoMetadata,
        frames: &[FrameInfo],
        notes_md: &str,
        diagrams_md: &str,
        code_snippets_md: &str,
        quality_report_md: &str,
        is_custom_note: bool,
        file_path: Option<&str>,
    ) -> Result<()> {
        let mut tx = self.pool.begin().await?;
        let meta_json = serde_json::to_value(metadata)?;
        let transcript_source = if is_custom_note {
            "Local .md".to_string()
        } else {
            metadata.transcript_source.label().to_string()
        };

        sqlx::query(
            r#"
            INSERT INTO packs (
                video_id, owner_id, asset_dir, title, channel, source_url, duration_secs,
                transcript_source, transcript_language, status, is_custom_note,
                file_path, notes_md, code_snippets_md, diagrams_md, quality_report_md,
                frame_count, metadata_json, processed_at, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,now())
            ON CONFLICT (video_id) DO UPDATE SET
                owner_id = COALESCE(EXCLUDED.owner_id, packs.owner_id),
                asset_dir = COALESCE(EXCLUDED.asset_dir, packs.asset_dir),
                title = EXCLUDED.title,
                channel = EXCLUDED.channel,
                source_url = EXCLUDED.source_url,
                duration_secs = EXCLUDED.duration_secs,
                transcript_source = EXCLUDED.transcript_source,
                transcript_language = EXCLUDED.transcript_language,
                status = EXCLUDED.status,
                is_custom_note = EXCLUDED.is_custom_note,
                file_path = EXCLUDED.file_path,
                notes_md = EXCLUDED.notes_md,
                code_snippets_md = EXCLUDED.code_snippets_md,
                diagrams_md = EXCLUDED.diagrams_md,
                quality_report_md = EXCLUDED.quality_report_md,
                frame_count = EXCLUDED.frame_count,
                metadata_json = EXCLUDED.metadata_json,
                processed_at = EXCLUDED.processed_at,
                updated_at = now()
            "#,
        )
        .bind(&metadata.video_id)
        .bind(owner_id)
        .bind(asset_dir)
        .bind(&metadata.title)
        .bind(&metadata.channel)
        .bind(&metadata.source_url)
        .bind(metadata.duration_secs)
        .bind(transcript_source)
        .bind(&metadata.transcript_language)
        .bind(&metadata.status)
        .bind(is_custom_note)
        .bind(file_path)
        .bind(if is_custom_note { "" } else { notes_md })
        .bind(code_snippets_md)
        .bind(diagrams_md)
        .bind(quality_report_md)
        .bind(frames.len() as i32)
        .bind(meta_json)
        .bind(metadata.processed_at)
        .execute(&mut *tx)
        .await?;

        sqlx::query("DELETE FROM frames WHERE pack_id = $1")
            .bind(&metadata.video_id)
            .execute(&mut *tx)
            .await?;

        for (seq, f) in frames.iter().enumerate() {
            let frame_json = serde_json::to_value(f)?;
            sqlx::query(
                r#"
                INSERT INTO frames (
                    id, pack_id, seq, timestamp_secs, kind, rel_path,
                    raw_ocr_text, ocr_text, ai_cleaned, chapter_title, frame_json
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
                "#,
            )
            .bind(&f.id)
            .bind(&metadata.video_id)
            .bind(seq as i32)
            .bind(f.timestamp_secs)
            .bind(f.kind.as_str())
            .bind(&f.rel_path)
            .bind(&f.raw_ocr_text)
            .bind(&f.ocr_text)
            .bind(f.ai_cleaned)
            .bind(&f.chapter_title)
            .bind(frame_json)
            .execute(&mut *tx)
            .await?;
        }

        sqlx::query("DELETE FROM backlinks WHERE source_pack_id = $1")
            .bind(&metadata.video_id)
            .execute(&mut *tx)
            .await?;

        for target in extract_wiki_targets(notes_md) {
            sqlx::query(
                "INSERT INTO backlinks (source_pack_id, target_slug) VALUES ($1, $2) ON CONFLICT DO NOTHING",
            )
            .bind(&metadata.video_id)
            .bind(target)
            .execute(&mut *tx)
            .await?;
        }

        tx.commit().await?;
        Ok(())
    }

    pub async fn list_packs_for_owner(&self, owner_id: Uuid) -> Result<Vec<PackSummary>> {
        let rows = sqlx::query(
            r#"
            SELECT video_id, title, channel, duration_secs, transcript_source,
                   transcript_language, frame_count, processed_at, is_custom_note, file_path
            FROM packs
            WHERE owner_id = $1
            ORDER BY processed_at DESC
            "#,
        )
        .bind(owner_id)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows.into_iter().map(row_to_pack_summary).collect())
    }

    pub async fn list_calendar_entries_for_owner(
        &self,
        owner_id: Uuid,
    ) -> Result<Vec<(String, CalendarDay)>> {
        let rows = sqlx::query(
            r#"
            SELECT to_char(entry_date, 'YYYY-MM-DD') AS entry_date, title, markdown, tasks
            FROM calendar_entries
            WHERE owner_id = $1
            ORDER BY entry_date
            "#,
        )
        .bind(owner_id)
        .fetch_all(&self.pool)
        .await?;

        rows.into_iter()
            .map(|row| {
                let tasks = serde_json::from_value(row.try_get("tasks")?)?;
                Ok((
                    row.try_get("entry_date")?,
                    CalendarDay {
                        title: row.try_get("title")?,
                        markdown: row.try_get("markdown")?,
                        tasks,
                    },
                ))
            })
            .collect()
    }

    pub async fn save_calendar_day(
        &self,
        owner_id: Uuid,
        date: NaiveDate,
        day: &CalendarDay,
    ) -> Result<()> {
        let tasks = serde_json::to_value(&day.tasks)?;
        sqlx::query(
            r#"
            INSERT INTO calendar_entries (owner_id, entry_date, title, markdown, tasks)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (owner_id, entry_date) DO UPDATE
            SET title = EXCLUDED.title,
                markdown = EXCLUDED.markdown,
                tasks = EXCLUDED.tasks,
                updated_at = now()
            "#,
        )
        .bind(owner_id)
        .bind(date)
        .bind(&day.title)
        .bind(&day.markdown)
        .bind(tasks)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn list_canvas_boards_for_owner(
        &self,
        owner_id: Uuid,
    ) -> Result<Vec<CanvasBoardRecord>> {
        let rows = sqlx::query(
            r#"
            SELECT id, name, elements, viewport, grid_mode, sketch_mode, snap_to_grid, updated_at
            FROM canvas_boards
            WHERE owner_id = $1
            ORDER BY updated_at DESC
            "#,
        )
        .bind(owner_id)
        .fetch_all(&self.pool)
        .await?;

        rows.into_iter()
            .map(|row| {
                let updated_at: DateTime<Utc> = row.try_get("updated_at")?;
                Ok(CanvasBoardRecord {
                    id: row.try_get("id")?,
                    name: row.try_get("name")?,
                    elements: row.try_get("elements")?,
                    viewport: row.try_get("viewport")?,
                    grid_mode: row.try_get("grid_mode")?,
                    sketch_mode: row.try_get("sketch_mode")?,
                    snap_to_grid: row.try_get("snap_to_grid")?,
                    updated_at: updated_at.to_rfc3339(),
                })
            })
            .collect()
    }

    pub async fn save_canvas_board(
        &self,
        owner_id: Uuid,
        board: &CanvasBoardRecord,
    ) -> Result<DateTime<Utc>> {
        let row = sqlx::query(
            r#"
            INSERT INTO canvas_boards (owner_id, id, name, elements, viewport, grid_mode, sketch_mode, snap_to_grid, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
            ON CONFLICT (owner_id, id) DO UPDATE
            SET name = EXCLUDED.name,
                elements = EXCLUDED.elements,
                viewport = EXCLUDED.viewport,
                grid_mode = EXCLUDED.grid_mode,
                sketch_mode = EXCLUDED.sketch_mode,
                snap_to_grid = EXCLUDED.snap_to_grid,
                updated_at = now()
            RETURNING updated_at
            "#,
        )
        .bind(owner_id)
        .bind(&board.id)
        .bind(&board.name)
        .bind(&board.elements)
        .bind(&board.viewport)
        .bind(&board.grid_mode)
        .bind(board.sketch_mode)
        .bind(board.snap_to_grid)
        .fetch_one(&self.pool)
        .await?;
        let updated_at: DateTime<Utc> = row.try_get("updated_at")?;
        Ok(updated_at)
    }

    pub async fn delete_canvas_board(&self, owner_id: Uuid, board_id: &str) -> Result<bool> {
        let res = sqlx::query("DELETE FROM canvas_boards WHERE owner_id = $1 AND id = $2")
            .bind(owner_id)
            .bind(board_id)
            .execute(&self.pool)
            .await?;
        Ok(res.rows_affected() > 0)
    }

    pub async fn list_canvas_assets_for_owner(
        &self,
        owner_id: Uuid,
    ) -> Result<Vec<CanvasAssetMeta>> {
        let rows = sqlx::query(
            r#"
            SELECT id, name, content_type, byte_size, created_at
            FROM canvas_assets
            WHERE owner_id = $1
            ORDER BY created_at DESC
            "#,
        )
        .bind(owner_id)
        .fetch_all(&self.pool)
        .await?;

        rows.into_iter()
            .map(|row| {
                let created_at: DateTime<Utc> = row.try_get("created_at")?;
                Ok(CanvasAssetMeta {
                    id: row.try_get("id")?,
                    name: row.try_get("name")?,
                    content_type: row.try_get("content_type")?,
                    byte_size: row.try_get("byte_size")?,
                    created_at: created_at.to_rfc3339(),
                })
            })
            .collect()
    }

    pub async fn get_canvas_asset_for_owner(
        &self,
        owner_id: Uuid,
        asset_id: &str,
    ) -> Result<Option<(String, Vec<u8>)>> {
        let row = sqlx::query(
            "SELECT content_type, data FROM canvas_assets WHERE owner_id = $1 AND id = $2",
        )
        .bind(owner_id)
        .bind(asset_id)
        .fetch_optional(&self.pool)
        .await?;

        match row {
            Some(r) => Ok(Some((r.try_get("content_type")?, r.try_get("data")?))),
            None => Ok(None),
        }
    }

    pub async fn save_canvas_asset(
        &self,
        owner_id: Uuid,
        id: &str,
        name: &str,
        content_type: &str,
        data: &[u8],
    ) -> Result<CanvasAssetMeta> {
        let byte_size = data.len() as i32;
        let row = sqlx::query(
            r#"
            INSERT INTO canvas_assets (owner_id, id, name, content_type, byte_size, data, created_at)
            VALUES ($1, $2, $3, $4, $5, $6, now())
            ON CONFLICT (owner_id, id) DO UPDATE
            SET name = EXCLUDED.name,
                content_type = EXCLUDED.content_type,
                byte_size = EXCLUDED.byte_size,
                data = EXCLUDED.data
            RETURNING created_at
            "#,
        )
        .bind(owner_id)
        .bind(id)
        .bind(name)
        .bind(content_type)
        .bind(byte_size)
        .bind(data)
        .fetch_one(&self.pool)
        .await?;
        let created_at: DateTime<Utc> = row.try_get("created_at")?;
        Ok(CanvasAssetMeta {
            id: id.to_string(),
            name: name.to_string(),
            content_type: content_type.to_string(),
            byte_size,
            created_at: created_at.to_rfc3339(),
        })
    }

    pub async fn delete_canvas_asset(&self, owner_id: Uuid, asset_id: &str) -> Result<bool> {
        let res = sqlx::query("DELETE FROM canvas_assets WHERE owner_id = $1 AND id = $2")
            .bind(owner_id)
            .bind(asset_id)
            .execute(&self.pool)
            .await?;
        Ok(res.rows_affected() > 0)
    }

    pub async fn get_pack_for_owner(
        &self,
        video_id: &str,
        owner_id: Uuid,
    ) -> Result<Option<PackDetail>> {
        let row = sqlx::query(
            r#"
            SELECT video_id, title, channel, source_url, duration_secs,
                   transcript_language, status, is_custom_note, file_path,
                   notes_md, code_snippets_md, diagrams_md, quality_report_md,
                   metadata_json, processed_at
            FROM packs
            WHERE video_id = $1 AND owner_id = $2
            "#,
        )
        .bind(video_id)
        .bind(owner_id)
        .fetch_optional(&self.pool)
        .await?;

        let Some(r) = row else {
            return Ok(None);
        };

        let meta_val: serde_json::Value = r.get("metadata_json");
        let title: String = r.get("title");
        let is_custom_note: bool = r.get("is_custom_note");
        let file_path: Option<String> = r.get("file_path");
        let metadata: VideoMetadata = serde_json::from_value(meta_val).unwrap_or(VideoMetadata {
            video_id: r.get("video_id"),
            title: title.clone(),
            channel: r.get("channel"),
            source_url: r.get("source_url"),
            local_video_path: None,
            duration_secs: r.get("duration_secs"),
            width: None,
            height: None,
            chapters: Vec::new(),
            transcript_source: TranscriptSource::Unavailable,
            transcript_language: r.get("transcript_language"),
            processed_at: r.get("processed_at"),
            status: r.get("status"),
            warnings: Vec::new(),
        });

        let frame_rows = sqlx::query(
            "SELECT frame_json FROM frames WHERE pack_id = $1 ORDER BY seq ASC",
        )
        .bind(video_id)
        .fetch_all(&self.pool)
        .await?;
        let frames: Vec<FrameInfo> = frame_rows
            .into_iter()
            .filter_map(|fr| serde_json::from_value(fr.get("frame_json")).ok())
            .collect();

        let backlinks = self.get_backlinks_for_owner(owner_id, video_id, &title).await?;

        Ok(Some(PackDetail {
            metadata,
            frames,
            notes_md: r.get("notes_md"),
            diagrams_md: r.get("diagrams_md"),
            code_snippets_md: r.get("code_snippets_md"),
            quality_report_md: r.get("quality_report_md"),
            is_custom_note,
            file_path,
            backlinks,
        }))
    }

    pub async fn get_backlinks_for_owner(
        &self,
        owner_id: Uuid,
        target_id: &str,
        target_title: &str,
    ) -> Result<Vec<BacklinkItem>> {
        let slug = target_id.strip_prefix("note-").unwrap_or(target_id);
        let title_slug = crate::slugify(target_title);
        let keys = vec![
            target_id.to_ascii_lowercase(),
            slug.to_ascii_lowercase(),
            target_title.trim().to_ascii_lowercase(),
            title_slug,
        ];

        let rows = sqlx::query(
            r#"
            SELECT DISTINCT p.video_id, p.title, p.is_custom_note
            FROM backlinks b
            JOIN packs p ON p.video_id = b.source_pack_id
            WHERE p.owner_id = $1 AND b.target_slug = ANY($2) AND p.video_id <> $3
            ORDER BY p.title ASC
            "#,
        )
        .bind(owner_id)
        .bind(&keys)
        .bind(target_id)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows
            .into_iter()
            .map(|r| BacklinkItem {
                video_id: r.get("video_id"),
                title: r.get("title"),
                is_custom_note: r.get("is_custom_note"),
            })
            .collect())
    }

    pub async fn update_pack_section_for_owner(
        &self,
        owner_id: Uuid,
        video_id: &str,
        section: &str,
        content: &str,
        new_title: Option<&str>,
        file_path: Option<&str>,
        new_status: Option<&str>,
    ) -> Result<bool> {
        let mut tx = self.pool.begin().await?;
        let col = match section {
            "notes" => "notes_md",
            "diagrams" => "diagrams_md",
            "code" => "code_snippets_md",
            _ => return Ok(false),
        };
        let is_custom_note: bool = sqlx::query_scalar(
            "SELECT is_custom_note FROM packs WHERE video_id = $1 AND owner_id = $2",
        )
        .bind(video_id)
        .bind(owner_id)
        .fetch_optional(&mut *tx)
        .await?
        .unwrap_or(false);
        let stored_content = if section == "notes" && is_custom_note {
            ""
        } else {
            content
        };

        let q = format!(
            "UPDATE packs SET {col} = $3, file_path = COALESCE($4, file_path), updated_at = now() WHERE video_id = $1 AND owner_id = $2"
        );
        let res = sqlx::query(&q)
            .bind(video_id)
            .bind(owner_id)
            .bind(stored_content)
            .bind(file_path)
            .execute(&mut *tx)
            .await?;
        if res.rows_affected() == 0 {
            return Ok(false);
        }

        if let Some(title) = new_title.filter(|t| !t.trim().is_empty()) {
            sqlx::query(
                "UPDATE packs SET title = $3, metadata_json = jsonb_set(metadata_json, '{title}', to_jsonb($3::text)), updated_at = now() WHERE video_id = $1 AND owner_id = $2",
            )
            .bind(video_id)
            .bind(owner_id)
            .bind(title)
            .execute(&mut *tx)
            .await?;
        }

        if let Some(status) = new_status.filter(|s| matches!(*s, "ai_enhanced" | "completed")) {
            sqlx::query(
                "UPDATE packs SET status = $3, metadata_json = jsonb_set(metadata_json, '{status}', to_jsonb($3::text)), updated_at = now() WHERE video_id = $1 AND owner_id = $2",
            )
            .bind(video_id)
            .bind(owner_id)
            .bind(status)
            .execute(&mut *tx)
            .await?;
        }

        if section == "notes" {
            sqlx::query("DELETE FROM backlinks WHERE source_pack_id = $1")
                .bind(video_id)
                .execute(&mut *tx)
                .await?;
            for target in extract_wiki_targets(content) {
                sqlx::query(
                    "INSERT INTO backlinks (source_pack_id, target_slug) VALUES ($1, $2) ON CONFLICT DO NOTHING",
                )
                .bind(video_id)
                .bind(target)
                .execute(&mut *tx)
                .await?;
            }
        }

        tx.commit().await?;
        Ok(true)
    }

    pub async fn is_custom_note_for_owner(&self, owner_id: Uuid, video_id: &str) -> Result<bool> {
        let is_custom_note: Option<bool> = sqlx::query_scalar(
            "SELECT is_custom_note FROM packs WHERE video_id = $1 AND owner_id = $2",
        )
        .bind(video_id)
        .bind(owner_id)
        .fetch_optional(&self.pool)
        .await?;
        Ok(is_custom_note.unwrap_or(false))
    }

    pub async fn clear_custom_note_body_for_owner(
        &self,
        owner_id: Uuid,
        video_id: &str,
        file_path: &str,
    ) -> Result<bool> {
        let result = sqlx::query(
            "UPDATE packs SET notes_md = '', file_path = $3, updated_at = now() WHERE video_id = $1 AND owner_id = $2 AND is_custom_note = true",
        )
        .bind(video_id)
        .bind(owner_id)
        .bind(file_path)
        .execute(&self.pool)
        .await?;
        Ok(result.rows_affected() > 0)
    }

    pub async fn delete_pack_for_owner(&self, owner_id: Uuid, video_id: &str) -> Result<bool> {
        let res = sqlx::query("DELETE FROM packs WHERE video_id = $1 AND owner_id = $2")
            .bind(video_id)
            .bind(owner_id)
            .execute(&self.pool)
            .await?;
        Ok(res.rows_affected() > 0)
    }

    /// Full-text search scoped strictly to the requesting user's packs/notes.
    pub async fn search_packs_for_owner(
        &self,
        owner_id: Uuid,
        query: &str,
    ) -> Result<Vec<PackSummary>> {
        let rows = sqlx::query(
            r#"
            SELECT video_id, title, channel, duration_secs, transcript_source,
                   transcript_language, frame_count, processed_at, is_custom_note, file_path
            FROM packs
            WHERE owner_id = $1 AND search_vec @@ plainto_tsquery('english', $2)
            ORDER BY ts_rank(search_vec, plainto_tsquery('english', $2)) DESC, processed_at DESC
            LIMIT 50
            "#,
        )
        .bind(owner_id)
        .bind(query)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows.into_iter().map(row_to_pack_summary).collect())
    }

    pub async fn list_custom_notes_for_owner(&self, owner_id: Uuid) -> Result<Vec<PackSummary>> {
        let rows = sqlx::query(
            r#"
            SELECT video_id, title, channel, duration_secs, transcript_source,
                   transcript_language, frame_count, processed_at, is_custom_note, file_path
            FROM packs
            WHERE owner_id = $1 AND is_custom_note = true
            ORDER BY processed_at DESC
            "#,
        )
        .bind(owner_id)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows.into_iter().map(row_to_pack_summary).collect())
    }

    pub async fn cleanup_expired_upload_sessions(&self) -> Result<u64> {
        let res = sqlx::query("DELETE FROM upload_sessions WHERE expires_at < now()")
            .execute(&self.pool)
            .await?;
        Ok(res.rows_affected())
    }

    /// Imports existing flat-file study packs and standalone notes from `output_root` into Postgres
    /// (with `owner_id = NULL`, automatically claimed by the first registered Admin).
    pub async fn backfill_from_disk(&self, output_root: &Path) -> Result<usize> {
        let mut imported = 0usize;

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
                let id = format!("note-{stem}");
                if self.pack_exists(&id).await? {
                    continue;
                }
                let content = std::fs::read_to_string(&path).unwrap_or_default();
                let title = crate::extract_md_title(&content, stem);
                let meta = crate::build_standalone_metadata(&id, title, &path);
                let fp = path.display().to_string();
                self.upsert_pack(None, None, &meta, &[], &content, "", "", "", true, Some(&fp))
                    .await?;
                imported += 1;
            }
        }

        if let Ok(entries) = std::fs::read_dir(output_root) {
            for entry in entries.flatten() {
                let dir = entry.path();
                let name = dir.file_name().and_then(|s| s.to_str()).unwrap_or("");
                if !dir.is_dir() || name.starts_with('_') || name == "notes" {
                    continue;
                }
                let Ok(meta_raw) = std::fs::read_to_string(dir.join("metadata.json")) else {
                    continue;
                };
                let Ok(meta) = serde_json::from_str::<VideoMetadata>(&meta_raw) else {
                    continue;
                };
                if self.pack_exists(&meta.video_id).await? {
                    continue;
                }
                let frames: Vec<FrameInfo> = std::fs::read_to_string(dir.join("frames.json"))
                    .ok()
                    .and_then(|s| serde_json::from_str::<Vec<FrameInfo>>(&s).ok())
                    .unwrap_or_default();
                let read = |f: &str| std::fs::read_to_string(dir.join(f)).unwrap_or_default();
                let fp = dir.join("notes.md").display().to_string();
                self.upsert_pack(
                    None,
                    Some(name),
                    &meta,
                    &frames,
                    &read("notes.md"),
                    &read("diagrams.md"),
                    &read("code-snippets.md"),
                    &read("quality-report.md"),
                    false,
                    Some(&fp),
                )
                .await?;
                imported += 1;
            }
        }

        Ok(imported)
    }
}

fn row_to_pack_summary(r: sqlx::postgres::PgRow) -> PackSummary {
    PackSummary {
        video_id: r.get("video_id"),
        title: r.get("title"),
        channel: r.get("channel"),
        duration_secs: r.get("duration_secs"),
        transcript_source: r.get("transcript_source"),
        transcript_language: r.get("transcript_language"),
        frame_count: r.get::<i32, _>("frame_count").max(0) as usize,
        processed_at: r.get("processed_at"),
        is_custom_note: r.get("is_custom_note"),
        file_path: r.get("file_path"),
    }
}

fn row_to_job(r: sqlx::postgres::PgRow) -> JobRecord {
    let status: String = r.get("status");
    let state = match status.as_str() {
        "completed" => JobState::Completed,
        "failed" => JobState::Failed,
        "cancelled" => JobState::Cancelled,
        _ => JobState::Running,
    };
    let created_at: DateTime<Utc> = r.get("created_at");
    let updated_at: DateTime<Utc> = r.get("updated_at");
    JobRecord {
        id: r.get("id"),
        input: r.get("input"),
        owner_id: None,
        state,
        progress: PipelineProgress {
            stage: r.get("stage"),
            message: r.get("message"),
            percent: r.get::<i16, _>("percent").clamp(0, 100) as u8,
        },
        video_id: r.get("video_id"),
        error: r.get("error"),
        created_at,
        updated_at,
    }
}

/// Extracts `[[wiki-link]]` target slugs (excluding timestamp markdown links like `[[00:02](url)]`).
pub fn extract_wiki_targets(markdown: &str) -> HashSet<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"\[\[([^\]|]+)(?:\|[^\]]+)?\]\]").unwrap());
    let mut out = HashSet::new();
    for cap in re.captures_iter(markdown) {
        let raw = cap[1].trim();
        if raw.is_empty() || raw.contains("](") || raw.starts_with("http") {
            continue;
        }
        out.insert(raw.to_ascii_lowercase());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_wiki_links_and_ignores_timestamp_markdown_links() {
        let md = "See [[Python OOP]], [[yt-pack-1|Classes]], and [[note-user-topic|Topic]] at [[00:02](https://youtu.be/x)]";
        let targets = extract_wiki_targets(md);
        assert!(targets.contains("python oop"));
        assert!(targets.contains("yt-pack-1"));
        assert!(targets.contains("note-user-topic"));
        assert_eq!(targets.len(), 3);
    }
}
