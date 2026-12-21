use crate::auth::{AuthUser, Role};
use anyhow::Result;
use chrono::{DateTime, Utc};
use justnotes_core::llm::AiConfig;
use serde::Serialize;
use sqlx::{PgPool, Row};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize)]
pub struct AdminUserRow {
    pub id: Uuid,
    pub email: String,
    pub display_name: String,
    pub role: Role,
    pub is_pro: bool,
    pub is_active: bool,
    pub pack_count: i64,
    pub job_count: i64,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AdminStats {
    pub total_users: i64,
    pub active_users: i64,
    pub total_packs: i64,
    pub total_jobs: i64,
    pub running_jobs: i64,
    pub queued_jobs: i64,
}

#[derive(Clone)]
pub struct UserDao {
    pool: PgPool,
}

impl UserDao {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    pub async fn count_users(&self) -> Result<i64> {
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM users")
            .fetch_one(&self.pool)
            .await?;
        Ok(count)
    }

    pub async fn count_active_admins(&self) -> Result<i64> {
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM users WHERE role = 'admin' AND is_active = true",
        )
        .fetch_one(&self.pool)
        .await?;
        Ok(count)
    }

    pub async fn create(
        &self,
        email: &str,
        display_name: &str,
        password_hash: &str,
        role: Role,
    ) -> Result<AuthUser> {
        let id = Uuid::new_v4();
        let row = sqlx::query(
            r#"
            INSERT INTO users (id, email, display_name, password_hash, role, is_pro, is_active, created_at, updated_at)
            VALUES ($1, $2, $3, $4, $5, false, true, now(), now())
            RETURNING id, email, display_name, role, is_pro, is_active, created_at
            "#,
        )
        .bind(id)
        .bind(email)
        .bind(display_name)
        .bind(password_hash)
        .bind(role.as_str())
        .fetch_one(&self.pool)
        .await?;

        Ok(row_to_auth_user(&row))
    }

    /// Returns `(AuthUser, password_hash)` for credential verification.
    pub async fn find_with_password_by_email(&self, email: &str) -> Result<Option<(AuthUser, String)>> {
        let row = sqlx::query(
            r#"
            SELECT id, email, display_name, password_hash, role, is_pro, is_active, created_at
            FROM users
            WHERE email = $1
            "#,
        )
        .bind(email)
        .fetch_optional(&self.pool)
        .await?;

        Ok(row.map(|r| {
            let hash: String = r.get("password_hash");
            (row_to_auth_user(&r), hash)
        }))
    }

    pub async fn email_exists(&self, email: &str) -> Result<bool> {
        let exists: bool =
            sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM users WHERE email = $1)")
                .bind(email)
                .fetch_one(&self.pool)
                .await?;
        Ok(exists)
    }

    pub async fn is_pro(&self, user_id: Uuid) -> Result<bool> {
        let pro: Option<bool> =
            sqlx::query_scalar("SELECT is_pro FROM users WHERE id = $1")
                .bind(user_id)
                .fetch_optional(&self.pool)
                .await?;
        Ok(pro.unwrap_or(false))
    }

    #[allow(dead_code)]
    pub async fn find_by_id(&self, id: Uuid) -> Result<Option<AuthUser>> {
        let row = sqlx::query(
            "SELECT id, email, display_name, role, is_pro, is_active, created_at FROM users WHERE id = $1",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?;
        Ok(row.map(|r| row_to_auth_user(&r)))
    }

    pub async fn list_all_with_counts(&self) -> Result<Vec<AdminUserRow>> {
        let rows = sqlx::query(
            r#"
            SELECT u.id, u.email, u.display_name, u.role, u.is_pro, u.is_active, u.created_at, u.updated_at,
                   COALESCE((SELECT COUNT(*) FROM packs p WHERE p.owner_id = u.id), 0) AS pack_count,
                   COALESCE((SELECT COUNT(*) FROM jobs j WHERE j.owner_id = u.id), 0) AS job_count
            FROM users u
            ORDER BY u.created_at ASC
            "#,
        )
        .fetch_all(&self.pool)
        .await?;

        Ok(rows
            .into_iter()
            .map(|r| AdminUserRow {
                id: r.get("id"),
                email: r.get("email"),
                display_name: r.get("display_name"),
                role: Role::from_db(&r.get::<String, _>("role")),
                is_pro: r.get("is_pro"),
                is_active: r.get("is_active"),
                pack_count: r.get("pack_count"),
                job_count: r.get("job_count"),
                created_at: r.get("created_at"),
                updated_at: r.get("updated_at"),
            })
            .collect())
    }

    pub async fn update_role(&self, user_id: Uuid, role: Role) -> Result<bool> {
        let res = sqlx::query("UPDATE users SET role = $2, updated_at = now() WHERE id = $1")
            .bind(user_id)
            .bind(role.as_str())
            .execute(&self.pool)
            .await?;
        Ok(res.rows_affected() > 0)
    }

    pub async fn set_active(&self, user_id: Uuid, is_active: bool) -> Result<bool> {
        let res =
            sqlx::query("UPDATE users SET is_active = $2, updated_at = now() WHERE id = $1")
                .bind(user_id)
                .bind(is_active)
                .execute(&self.pool)
                .await?;
        Ok(res.rows_affected() > 0)
    }

    pub async fn stats(&self) -> Result<AdminStats> {
        let r = sqlx::query(
            r#"
            SELECT
                (SELECT COUNT(*) FROM users) AS total_users,
                (SELECT COUNT(*) FROM users WHERE is_active = true) AS active_users,
                (SELECT COUNT(*) FROM packs) AS total_packs,
                (SELECT COUNT(*) FROM jobs) AS total_jobs,
                (SELECT COUNT(*) FROM jobs WHERE status = 'running') AS running_jobs,
                (SELECT COUNT(*) FROM jobs WHERE status = 'queued') AS queued_jobs
            "#,
        )
        .fetch_one(&self.pool)
        .await?;

        Ok(AdminStats {
            total_users: r.get("total_users"),
            active_users: r.get("active_users"),
            total_packs: r.get("total_packs"),
            total_jobs: r.get("total_jobs"),
            running_jobs: r.get("running_jobs"),
            queued_jobs: r.get("queued_jobs"),
        })
    }
}

#[derive(Clone)]
pub struct SessionDao {
    pool: PgPool,
}

impl SessionDao {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    pub async fn create(&self, token_hash: &str, user_id: Uuid, expires_at: DateTime<Utc>) -> Result<()> {
        sqlx::query(
            "INSERT INTO auth_sessions (token_hash, user_id, expires_at, created_at) VALUES ($1, $2, $3, now())",
        )
        .bind(token_hash)
        .bind(user_id)
        .bind(expires_at)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn find_user_by_token_hash(&self, token_hash: &str) -> Result<Option<AuthUser>> {
        let row = sqlx::query(
            r#"
            SELECT u.id, u.email, u.display_name, u.role, u.is_pro, u.is_active, u.created_at
            FROM auth_sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = $1 AND s.expires_at > now()
            "#,
        )
        .bind(token_hash)
        .fetch_optional(&self.pool)
        .await?;

        Ok(row.map(|r| row_to_auth_user(&r)))
    }

    pub async fn delete_by_token_hash(&self, token_hash: &str) -> Result<()> {
        sqlx::query("DELETE FROM auth_sessions WHERE token_hash = $1")
            .bind(token_hash)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn delete_for_user(&self, user_id: Uuid) -> Result<()> {
        sqlx::query("DELETE FROM auth_sessions WHERE user_id = $1")
            .bind(user_id)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    pub async fn cleanup_expired(&self) -> Result<u64> {
        let res = sqlx::query("DELETE FROM auth_sessions WHERE expires_at <= now()")
            .execute(&self.pool)
            .await?;
        Ok(res.rows_affected())
    }
}

#[derive(Clone)]
pub struct AiSettingsDao {
    pool: PgPool,
}

impl AiSettingsDao {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }

    pub async fn get_for_user(&self, user_id: Uuid) -> Result<AiConfig> {
        let row = sqlx::query(
            "SELECT provider, base_url, model, api_key, auto_clean_on_import FROM user_ai_settings WHERE user_id = $1",
        )
        .bind(user_id)
        .fetch_optional(&self.pool)
        .await?;

        Ok(match row {
            Some(r) => AiConfig {
                provider: r.get("provider"),
                base_url: r.get("base_url"),
                model: r.get("model"),
                api_key: r.get("api_key"),
                auto_clean_on_import: r.get("auto_clean_on_import"),
            },
            None => AiConfig::default(),
        })
    }

    pub async fn upsert_for_user(&self, user_id: Uuid, cfg: &AiConfig) -> Result<()> {
        sqlx::query(
            r#"
            INSERT INTO user_ai_settings (user_id, provider, base_url, model, api_key, auto_clean_on_import, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, now())
            ON CONFLICT (user_id) DO UPDATE SET
                provider = EXCLUDED.provider,
                base_url = EXCLUDED.base_url,
                model = EXCLUDED.model,
                api_key = EXCLUDED.api_key,
                auto_clean_on_import = EXCLUDED.auto_clean_on_import,
                updated_at = now()
            "#,
        )
        .bind(user_id)
        .bind(&cfg.provider)
        .bind(&cfg.base_url)
        .bind(&cfg.model)
        .bind(&cfg.api_key)
        .bind(cfg.auto_clean_on_import)
        .execute(&self.pool)
        .await?;
        Ok(())
    }
}

fn row_to_auth_user(r: &sqlx::postgres::PgRow) -> AuthUser {
    AuthUser {
        id: r.get("id"),
        email: r.get("email"),
        display_name: r.get("display_name"),
        role: Role::from_db(&r.get::<String, _>("role")),
        is_pro: r.get("is_pro"),
        is_active: r.get("is_active"),
        created_at: r.get("created_at"),
    }
}
