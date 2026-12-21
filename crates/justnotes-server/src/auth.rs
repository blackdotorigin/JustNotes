use crate::AppState;
use axum::{
    extract::FromRequestParts,
    http::{header, request::Parts, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::{DateTime, Utc};
use ring::{
    digest::{digest, SHA256},
    pbkdf2,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use std::num::NonZeroU32;
use uuid::Uuid;

pub const SESSION_COOKIE_NAME: &str = "jn_session";
pub const SESSION_TTL_DAYS: i64 = 7;
const PBKDF2_ITERATIONS: u32 = 120_000;
const PBKDF2_ALGO: pbkdf2::Algorithm = pbkdf2::PBKDF2_HMAC_SHA256;
const SALT_LEN: usize = 16;
const HASH_LEN: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    Admin,
    User,
}

impl Role {
    pub fn as_str(&self) -> &'static str {
        match self {
            Role::Admin => "admin",
            Role::User => "user",
        }
    }

    pub fn from_db(s: &str) -> Self {
        if s.eq_ignore_ascii_case("admin") {
            Role::Admin
        } else {
            Role::User
        }
    }

    pub fn is_admin(&self) -> bool {
        matches!(self, Role::Admin)
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct AuthUser {
    pub id: Uuid,
    pub email: String,
    pub display_name: String,
    pub role: Role,
    pub is_pro: bool,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
}

/// Extractor that requires a valid Admin role; returns 403 Forbidden for regular users.
#[derive(Debug, Clone)]
pub struct AdminUser(pub AuthUser);

/// Hashes a plaintext password with PBKDF2-HMAC-SHA256 and a random 16-byte salt.
/// Stored format: `pbkdf2_sha256$<iterations>$<salt_b64>$<hash_b64>`.
pub fn hash_password(password: &str) -> Result<String, String> {
    let rng = SystemRandom::new();
    let mut salt = [0u8; SALT_LEN];
    rng.fill(&mut salt)
        .map_err(|_| "Failed to generate password salt".to_string())?;

    let mut out = [0u8; HASH_LEN];
    let iters = NonZeroU32::new(PBKDF2_ITERATIONS).expect("nonzero iterations");
    pbkdf2::derive(PBKDF2_ALGO, iters, &salt, password.as_bytes(), &mut out);

    Ok(format!(
        "pbkdf2_sha256${PBKDF2_ITERATIONS}${}${}",
        URL_SAFE_NO_PAD.encode(salt),
        URL_SAFE_NO_PAD.encode(out)
    ))
}

/// Verifies a plaintext password against a stored PBKDF2 hash in constant time.
pub fn verify_password(password: &str, stored: &str) -> bool {
    let mut parts = stored.split('$');
    let Some(algo) = parts.next() else {
        return false;
    };
    if algo != "pbkdf2_sha256" {
        return false;
    }
    let Some(iters_str) = parts.next() else {
        return false;
    };
    let Some(salt_b64) = parts.next() else {
        return false;
    };
    let Some(hash_b64) = parts.next() else {
        return false;
    };
    if parts.next().is_some() {
        return false;
    }

    let Ok(iters_num) = iters_str.parse::<u32>() else {
        return false;
    };
    let Some(iters) = NonZeroU32::new(iters_num) else {
        return false;
    };
    let Ok(salt) = URL_SAFE_NO_PAD.decode(salt_b64) else {
        return false;
    };
    let Ok(expected) = URL_SAFE_NO_PAD.decode(hash_b64) else {
        return false;
    };

    pbkdf2::verify(PBKDF2_ALGO, iters, &salt, password.as_bytes(), &expected).is_ok()
}

/// Generates a cryptographically secure 32-byte URL-safe random session token.
pub fn generate_session_token() -> Result<String, String> {
    let rng = SystemRandom::new();
    let mut bytes = [0u8; 32];
    rng.fill(&mut bytes)
        .map_err(|_| "Failed to generate session token".to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// Hashes a session token with SHA-256 (hex) so raw tokens are never persisted in Postgres.
pub fn hash_session_token(token: &str) -> String {
    let digest_bytes = digest(&SHA256, token.as_bytes());
    let mut hex = String::with_capacity(64);
    for b in digest_bytes.as_ref() {
        hex.push_str(&format!("{b:02x}"));
    }
    hex
}

/// Extracts session token from `Authorization: Bearer <token>` or `jn_session=<token>` cookie.
pub fn extract_token_from_parts(parts: &Parts) -> Option<String> {
    if let Some(auth_val) = parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
    {
        if let Some(token) = auth_val
            .strip_prefix("Bearer ")
            .or_else(|| auth_val.strip_prefix("bearer "))
        {
            let t = token.trim();
            if !t.is_empty() {
                return Some(t.to_string());
            }
        }
    }

    if let Some(cookie_hdr) = parts
        .headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
    {
        for pair in cookie_hdr.split(';') {
            let trimmed = pair.trim();
            if let Some((k, v)) = trimmed.split_once('=') {
                if k.trim() == SESSION_COOKIE_NAME {
                    let val = v.trim();
                    if !val.is_empty() {
                        return Some(val.to_string());
                    }
                }
            }
        }
    }

    None
}

/// Builds a `Set-Cookie` header value storing the session token in an HttpOnly cookie.
pub fn build_session_cookie(token: &str) -> Option<HeaderValue> {
    let max_age = SESSION_TTL_DAYS * 86_400;
    let secure = if std::env::var("JUSTNOTES_COOKIE_SECURE")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false)
    {
        "; Secure"
    } else {
        ""
    };
    let value = format!("{SESSION_COOKIE_NAME}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{secure}");
    HeaderValue::from_str(&value).ok()
}

/// Builds a `Set-Cookie` header value that clears the session cookie immediately.
pub fn build_clear_cookie() -> HeaderValue {
    HeaderValue::from_static("jn_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0")
}

/// Short deterministic 8-char prefix derived from a user's UUID for namespacing pack IDs.
pub fn owner_prefix(user_id: Uuid) -> String {
    user_id.simple().to_string()[..8].to_string()
}

pub fn validate_email(email: &str) -> Result<String, String> {
    let clean = email.trim().to_ascii_lowercase();
    let Some((local, domain)) = clean.split_once('@') else {
        return Err("Please enter a valid email address.".to_string());
    };
    if local.is_empty() || domain.is_empty() || !domain.contains('.') || clean.contains(' ') {
        return Err("Please enter a valid email address.".to_string());
    }
    if clean.len() > 254 {
        return Err("Email address is too long.".to_string());
    }
    Ok(clean)
}

pub fn validate_password(password: &str) -> Result<(), String> {
    if password.chars().count() < 8 {
        return Err("Password must be at least 8 characters long.".to_string());
    }
    if password.len() > 128 {
        return Err("Password is too long.".to_string());
    }
    Ok(())
}

fn auth_error(status: StatusCode, msg: &str) -> Response {
    (status, Json(serde_json::json!({ "error": msg }))).into_response()
}

impl FromRequestParts<AppState> for AuthUser {
    type Rejection = Response;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let Some(ref db) = state.db else {
            return Err(auth_error(
                StatusCode::SERVICE_UNAVAILABLE,
                "Authentication requires DATABASE_URL (Postgres) to be configured.",
            ));
        };

        let Some(token) = extract_token_from_parts(parts) else {
            return Err(auth_error(
                StatusCode::UNAUTHORIZED,
                "Authentication required. Please sign in.",
            ));
        };

        let token_hash = hash_session_token(&token);
        match db.sessions().find_user_by_token_hash(&token_hash).await {
            Ok(Some(user)) if user.is_active => Ok(user),
            Ok(Some(_)) => Err(auth_error(
                StatusCode::FORBIDDEN,
                "Account has been deactivated. Contact an administrator.",
            )),
            Ok(None) => Err(auth_error(
                StatusCode::UNAUTHORIZED,
                "Session expired or invalid. Please sign in again.",
            )),
            Err(e) => {
                tracing::warn!("Auth session lookup failed: {e}");
                Err(auth_error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Authentication check failed.",
                ))
            }
        }
    }
}

impl FromRequestParts<AppState> for AdminUser {
    type Rejection = Response;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let user = AuthUser::from_request_parts(parts, state).await?;
        if !user.role.is_admin() {
            return Err(auth_error(
                StatusCode::FORBIDDEN,
                "Admin privileges required.",
            ));
        }
        Ok(AdminUser(user))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_and_verifies_password_in_constant_time() {
        let hash = hash_password("StrongPass!123").unwrap();
        assert!(hash.starts_with("pbkdf2_sha256$"));
        assert!(verify_password("StrongPass!123", &hash));
        assert!(!verify_password("WrongPass!123", &hash));
        assert!(!verify_password("StrongPass!123", "invalid$hash"));
    }

    #[test]
    fn token_hashing_is_deterministic_hex() {
        let tok = generate_session_token().unwrap();
        let h1 = hash_session_token(&tok);
        let h2 = hash_session_token(&tok);
        assert_eq!(h1, h2);
        assert_eq!(h1.len(), 64);
    }

    #[test]
    fn validates_email_and_password_rules() {
        assert_eq!(validate_email("  Alice@Example.COM ").unwrap(), "alice@example.com");
        assert!(validate_email("not-an-email").is_err());
        assert!(validate_password("short").is_err());
        assert!(validate_password("longenough1").is_ok());
    }
}
