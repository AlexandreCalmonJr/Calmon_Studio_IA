//! Autenticação compartilhada entre Express e Axum.
//!
//! O contrato espelha `getSessionFromReq`/`requireAuth` do
//! `server/state/authSessionManager.ts`:
//!
//! - credencial explícita vence o cookie: `X-calmon-Session`, depois
//!   `Authorization: Bearer`, depois cookie `calmon_session`;
//! - a sessão precisa existir em `auth_sessions` com `expires_at` (ms) no
//!   futuro e o usuário correspondente precisa estar ativo em `auth_users`.
//!
//! Toda a leitura passa pelo [`calmon_storage::ReadOnlyDb`]: este lado nunca
//! escreve no banco.

use std::future::Future;
use std::pin::Pin;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Request, State};
use axum::http::{header, HeaderMap};
use axum::middleware::Next;
use axum::response::Response;
use calmon_storage::Param;
use sqlx::Row;

use crate::error::ApiError;
use crate::state::AppState;

/// Cookie de sessão emitido pelo Express.
pub const SESSION_COOKIE: &str = "calmon_session";
/// Header de credencial explícita (usado pelo shell Tauri/cross-origin).
pub const SESSION_HEADER: &str = "x-calmon-session";

/// `expires_at` é INTEGER em milissegundos; o usuário precisa estar ativo.
const SESSION_QUERY: &str = "\
SELECT s.session_id, s.username, s.role \
FROM auth_sessions s \
JOIN auth_users u ON u.username = s.username \
WHERE s.session_id = ?1 AND s.expires_at > ?2 AND u.is_active = 1 \
LIMIT 1";

/// Papéis conhecidos (mesmos valores de `auth_users.role`/`auth_sessions.role`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Admin,
    Developer,
    Auditor,
}

impl Role {
    pub fn from_db(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "admin" => Some(Self::Admin),
            "developer" => Some(Self::Developer),
            "auditor" => Some(Self::Auditor),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Admin => "admin",
            Self::Developer => "developer",
            Self::Auditor => "auditor",
        }
    }
}

/// Sessão validada, disponível como extensão tipada da requisição.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionUser {
    pub session_id: String,
    pub username: String,
    pub role: Role,
}

/// Middleware: exige sessão válida e injeta [`SessionUser`] nas extensões.
pub async fn require_session(
    State(state): State<AppState>,
    mut request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let token = session_token(request.headers()).ok_or_else(unauthorized)?;
    let storage = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para autenticação.")
    })?;

    let row = storage
        .fetch_optional(SESSION_QUERY, &[Param::Text(token), Param::Int(now_ms())])
        .await
        .map_err(|err| {
            tracing::warn!(error = %err, "falha ao validar sessão no SQLite");
            ApiError::internal("Falha ao validar a sessão.")
        })?;

    let row = row.ok_or_else(unauthorized)?;
    let session_id: String = row.try_get("session_id").map_err(invalid_session_data)?;
    let username: String = row.try_get("username").map_err(invalid_session_data)?;
    let role_raw: String = row.try_get("role").map_err(invalid_session_data)?;
    let role = Role::from_db(&role_raw).ok_or_else(unauthorized)?;

    request.extensions_mut().insert(SessionUser {
        session_id,
        username,
        role,
    });

    Ok(next.run(request).await)
}

/// Guard de papel: exige que [`require_session`] já tenha rodado.
pub async fn require_role(
    allowed: &[Role],
    request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let session = request
        .extensions()
        .get::<SessionUser>()
        .cloned()
        .ok_or_else(unauthorized)?;

    if !allowed.contains(&session.role) {
        let allowed = allowed
            .iter()
            .map(|role| role.as_str())
            .collect::<Vec<_>>()
            .join(" ou ");
        return Err(ApiError::forbidden(format!(
            "Permissão insuficiente. Esta ação requer perfil: {allowed}."
        )));
    }

    Ok(next.run(request).await)
}

type RoleGuardFuture = Pin<Box<dyn Future<Output = Result<Response, ApiError>> + Send>>;

/// Adapta [`require_role`] para `axum::middleware::from_fn`.
///
/// Uso: `.route_layer(axum::middleware::from_fn(role_guard(&[Role::Admin])))`.
pub fn role_guard(
    allowed: &'static [Role],
) -> impl Fn(Request, Next) -> RoleGuardFuture + Clone + Send + 'static {
    move |request, next| Box::pin(require_role(allowed, request, next))
}

/// Milissegundos desde a epoch, o mesmo relógio de `auth_sessions.expires_at`.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0)
}

fn unauthorized() -> ApiError {
    ApiError::unauthorized("Sessão não autenticada. Faça login para continuar.")
}

fn invalid_session_data(err: sqlx::Error) -> ApiError {
    tracing::warn!(error = %err, "sessão com dados inválidos no SQLite");
    unauthorized()
}

fn session_token(headers: &HeaderMap) -> Option<String> {
    explicit_header_token(headers)
        .or_else(|| bearer_token(headers))
        .or_else(|| cookie_token(headers))
}

fn explicit_header_token(headers: &HeaderMap) -> Option<String> {
    headers
        .get(SESSION_HEADER)?
        .to_str()
        .ok()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

fn bearer_token(headers: &HeaderMap) -> Option<String> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?.trim();
    let (scheme, token) = value.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("bearer") {
        return None;
    }
    let token = token.trim();
    (!token.is_empty()).then(|| token.to_owned())
}

fn cookie_token(headers: &HeaderMap) -> Option<String> {
    let cookie = headers.get(header::COOKIE)?.to_str().ok()?;
    parse_cookie(cookie, SESSION_COOKIE)
}

/// Parser mínimo de cookie (mesma precedência do `parseCookies` do Node).
fn parse_cookie(header: &str, name: &str) -> Option<String> {
    header.split(';').find_map(|part| {
        let (key, value) = part.split_once('=')?;
        if key.trim() != name {
            return None;
        }
        let value = value.trim();
        let value = value
            .strip_prefix('"')
            .and_then(|inner| inner.strip_suffix('"'))
            .unwrap_or(value);
        (!value.is_empty()).then(|| value.to_owned())
    })
}

/// Banco temporário com o schema mínimo de auth compartilhado entre os testes
/// de `auth` e das rotas protegidas (ex.: `system`).
#[cfg(test)]
pub(crate) mod test_support {
    use std::sync::Arc;

    use calmon_storage::ReadOnlyDb;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

    use super::now_ms;

    pub(crate) struct Fixture {
        pub(crate) _dir: tempfile::TempDir,
        pub(crate) db: Arc<ReadOnlyDb>,
    }

    pub(crate) async fn fixture() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(&path)
                    .create_if_missing(true),
            )
            .await
            .unwrap();

        sqlx::query(
            "CREATE TABLE auth_users (
                username TEXT PRIMARY KEY,
                display_name TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'developer',
                is_active INTEGER NOT NULL DEFAULT 1,
                must_change_password INTEGER NOT NULL DEFAULT 0,
                salt TEXT NOT NULL,
                password_hash TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .unwrap();

        sqlx::query(
            "CREATE TABLE auth_sessions (
                session_id TEXT PRIMARY KEY,
                username TEXT NOT NULL,
                role TEXT NOT NULL DEFAULT 'developer',
                kind TEXT NOT NULL DEFAULT 'human',
                created_at INTEGER NOT NULL,
                expires_at INTEGER NOT NULL
            )",
        )
        .execute(&pool)
        .await
        .unwrap();

        let now = now_ms();
        for (username, role, active) in [
            ("ana", "admin", 1),
            ("beto", "developer", 0),
            ("carla", "auditor", 1),
        ] {
            sqlx::query(
                "INSERT INTO auth_users
                    (username, display_name, role, is_active, salt, password_hash, created_at, updated_at)
                 VALUES (?1, ?1, ?2, ?3, 'salt', 'hash', '2026-01-01', '2026-01-01')",
            )
            .bind(username)
            .bind(role)
            .bind(active)
            .execute(&pool)
            .await
            .unwrap();
        }

        for (session_id, username, role, expires_at) in [
            ("sess-ana", "ana", "admin", now + 60_000),
            ("sess-ana-expirada", "ana", "admin", now - 1_000),
            ("sess-beto-inativo", "beto", "developer", now + 60_000),
            ("sess-carla", "carla", "auditor", now + 60_000),
        ] {
            sqlx::query(
                "INSERT INTO auth_sessions
                    (session_id, username, role, kind, created_at, expires_at)
                 VALUES (?1, ?2, ?3, 'human', ?4, ?5)",
            )
            .bind(session_id)
            .bind(username)
            .bind(role)
            .bind(now - 10)
            .bind(expires_at)
            .execute(&pool)
            .await
            .unwrap();
        }

        pool.close().await;

        Fixture {
            _dir: dir,
            db: Arc::new(ReadOnlyDb::connect(&path).await.unwrap()),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use axum::body::Body;
    use axum::extract::Extension;
    use axum::http::{Request, StatusCode};
    use axum::middleware;
    use axum::routing::get;
    use axum::{Json, Router};
    use calmon_storage::ReadOnlyDb;
    use http_body_util::BodyExt;
    use serde_json::json;
    use tower::ServiceExt;

    use super::test_support::fixture;
    use super::{require_session, role_guard, Role, SessionUser};
    use crate::state::AppState;

    async fn session_handler(
        Extension(session): Extension<SessionUser>,
    ) -> Json<serde_json::Value> {
        Json(json!({
            "session_id": session.session_id,
            "username": session.username,
            "role": session.role.as_str(),
        }))
    }

    fn app(db: Arc<ReadOnlyDb>) -> Router {
        let state = AppState::new("4.2.1").with_storage(db);
        Router::new()
            .route("/protegida", get(session_handler))
            .route(
                "/admin",
                get(|| async { StatusCode::NO_CONTENT })
                    .route_layer(middleware::from_fn(role_guard(&[Role::Admin]))),
            )
            .route_layer(middleware::from_fn_with_state(
                state.clone(),
                require_session,
            ))
            .with_state(state)
    }

    async fn send_get(
        router: &Router,
        uri: &str,
        headers: &[(&str, &str)],
    ) -> (StatusCode, serde_json::Value) {
        let mut request = Request::builder().uri(uri);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let response = router
            .clone()
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json = serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null);
        (status, json)
    }

    #[tokio::test]
    async fn aceita_header_x_calmon_session() {
        let fixture = fixture().await;
        let (status, json) = send_get(
            &app(fixture.db),
            "/protegida",
            &[("x-calmon-session", "sess-ana")],
        )
        .await;

        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            json,
            json!({"session_id": "sess-ana", "username": "ana", "role": "admin"})
        );
    }

    #[tokio::test]
    async fn aceita_authorization_bearer() {
        let fixture = fixture().await;
        let (status, json) = send_get(
            &app(fixture.db),
            "/protegida",
            &[("authorization", "Bearer sess-carla")],
        )
        .await;

        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["username"], "carla");
        assert_eq!(json["role"], "auditor");
    }

    #[tokio::test]
    async fn aceita_cookie_calmon_session() {
        let fixture = fixture().await;
        let (status, json) = send_get(
            &app(fixture.db),
            "/protegida",
            &[("cookie", "outro=1; calmon_session=sess-ana")],
        )
        .await;

        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["username"], "ana");
    }

    #[tokio::test]
    async fn sem_credencial_responde_401_no_envelope() {
        let fixture = fixture().await;
        let (status, json) = send_get(&app(fixture.db), "/protegida", &[]).await;

        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(json["code"], "unauthorized");
        assert!(json["detail"].is_string());
        // Mesma forma do requireAuth do Express: {detail, code}, sem `error`.
        assert!(json.get("error").is_none());
    }

    #[tokio::test]
    async fn sessao_desconhecida_expirada_ou_usuario_inativo_respondem_401() {
        let fixture = fixture().await;
        let router = app(fixture.db);

        for session_id in ["sess-inexistente", "sess-ana-expirada", "sess-beto-inativo"] {
            let (status, json) =
                send_get(&router, "/protegida", &[("x-calmon-session", session_id)]).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED, "{session_id}");
            assert_eq!(json["code"], "unauthorized", "{session_id}");
        }
    }

    #[tokio::test]
    async fn credencial_explicita_invalida_vence_cookie_valido() {
        let fixture = fixture().await;
        let (status, _) = send_get(
            &app(fixture.db),
            "/protegida",
            &[
                ("x-calmon-session", "invalida"),
                ("cookie", "calmon_session=sess-ana"),
            ],
        )
        .await;

        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn guard_de_papel_permite_admin_e_bloqueia_auditor() {
        let fixture = fixture().await;
        let router = app(fixture.db);

        let (status, _) = send_get(&router, "/admin", &[("x-calmon-session", "sess-ana")]).await;
        assert_eq!(status, StatusCode::NO_CONTENT);

        let (status, json) =
            send_get(&router, "/admin", &[("x-calmon-session", "sess-carla")]).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(json["code"], "forbidden");
        assert_eq!(json["detail"], json["error"]);
    }
}
