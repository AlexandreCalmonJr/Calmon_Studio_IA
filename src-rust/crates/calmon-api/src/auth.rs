//! Autenticação compartilhada entre Express e Axum.
//!
//! O contrato espelha `getSessionFromReq`/`requireAuth`/`passesCsrfOriginGuard`
//! do `server/state/authSessionManager.ts`:
//!
//! - credencial explícita vence o cookie: `X-calmon-Session`, depois
//!   `Authorization: Bearer`, depois cookie `calmon_session`;
//! - a sessão precisa existir em `auth_sessions` com `expires_at` (ms) no
//!   futuro e o usuário correspondente precisa estar ativo em `auth_users`;
//! - em métodos de escrita autenticados *só* por cookie, exige double-submit
//!   (`calmon_csrf` == `X-CSRF-Token`) e valida a origem contra a allowlist;
//! - `must_change_password = 1` bloqueia tudo exceto as rotas de troca de
//!   senha/identidade liberadas pelo Express.
//!
//! Toda a leitura passa pelo [`calmon_storage::ReadOnlyDb`]: este lado nunca
//! escreve no banco.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::Json;
use calmon_storage::Param;
use sqlx::Row;

use crate::error::ApiError;
use crate::state::AppState;

/// Cookie de sessão emitido pelo Express.
pub const SESSION_COOKIE: &str = "calmon_session";
/// Header de credencial explícita (usado pelo shell Tauri/cross-origin).
pub const SESSION_HEADER: &str = "x-calmon-session";
/// Cookie do double-submit CSRF (não HttpOnly, emitido junto da sessão).
pub const CSRF_COOKIE: &str = "calmon_csrf";
/// Header que ecoa o cookie CSRF nas requisições de escrita.
pub const CSRF_HEADER: &str = "x-csrf-token";

/// Origens do shell Tauri confiáveis por padrão (mesma lista do Express).
const SHELL_ORIGINS: [&str; 2] = ["http://tauri.localhost", "tauri://localhost"];

/// Rotas liberadas enquanto `must_change_password` está pendente.
///
/// O Express compara `req.path` dentro do router montado em `/api/v1`; aqui a
/// comparação aceita o caminho completo ou o relativo ao prefixo da API.
const PASSWORD_CHANGE_EXEMPT_PATHS: [&str; 4] = [
    "/auth/me",
    "/auth/logout",
    "/auth/change-password",
    "/auth/password/change",
];

/// `expires_at` é INTEGER em milissegundos. O `LEFT JOIN` preserva a sessão
/// mesmo quando o usuário sumiu/está inativo: `/auth/me` distingue "sem sessão"
/// de "conta inativa", como o Express.
const SESSION_QUERY: &str = "\
SELECT s.session_id, s.username, s.role AS session_role, s.kind, \
       u.role AS user_role, u.display_name, u.must_change_password, u.is_active \
FROM auth_sessions s \
LEFT JOIN auth_users u ON u.username = s.username \
WHERE s.session_id = ?1 AND s.expires_at > ?2 \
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
    /// `auth_users.display_name`: usado por rotas que montam `owner_name`
    /// (ex.: memórias do Cérebro no domínio `knowledge`).
    pub display_name: String,
    /// `auth_users.must_change_password`: só as rotas de troca de senha podem
    /// ser usadas enquanto for `true`.
    pub must_change_password: bool,
}

/// Sessão resolvida no SQLite com os campos observados pelas rotas de `auth`.
///
/// `user_active` é falso quando `auth_users` não tem a linha (usuário removido)
/// ou quando `is_active = 0`; nesse caso `/auth/me` responde "Conta inativa." e o
/// `requireAuth` equivalente responde 401.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionLookup {
    pub session_id: String,
    pub username: String,
    /// Papel gravado na sessão (`auth_sessions.role`): o que o Express usa no
    /// `requireRole`.
    pub session_role: String,
    /// Papel do usuário (`auth_users.role`): o que `/auth/me` devolve.
    pub user_role: Option<String>,
    pub kind: String,
    pub display_name: Option<String>,
    pub must_change_password: bool,
    pub user_active: bool,
}

/// Resolve a credencial (header explícito → Bearer → cookie) em uma sessão
/// válida do SQLite. `Ok(None)` = sem credencial ou sessão inexistente/expirada.
pub async fn lookup_session(
    storage: &calmon_storage::ReadOnlyDb,
    headers: &HeaderMap,
) -> Result<Option<SessionLookup>, ApiError> {
    let Some(token) = session_token(headers) else {
        return Ok(None);
    };

    let row = storage
        .fetch_optional(SESSION_QUERY, &[Param::Text(token), Param::Int(now_ms())])
        .await
        .map_err(|err| {
            tracing::warn!(error = %err, "falha ao validar sessão no SQLite");
            ApiError::internal("Falha ao validar a sessão.")
        })?;

    let Some(row) = row else {
        return Ok(None);
    };
    let invalid = |err: sqlx::Error| invalid_session_data(err);
    Ok(Some(SessionLookup {
        session_id: row.try_get("session_id").map_err(invalid)?,
        username: row.try_get("username").map_err(invalid)?,
        session_role: row.try_get("session_role").map_err(invalid)?,
        user_role: row.try_get("user_role").map_err(invalid)?,
        kind: row.try_get("kind").map_err(invalid)?,
        display_name: row.try_get("display_name").map_err(invalid)?,
        must_change_password: row
            .try_get::<Option<i64>, _>("must_change_password")
            .map_err(invalid)?
            .unwrap_or(0)
            != 0,
        user_active: row
            .try_get::<Option<i64>, _>("is_active")
            .map_err(invalid)?
            == Some(1),
    }))
}

/// Middleware: exige sessão válida e injeta [`SessionUser`] nas extensões.
pub async fn require_session(
    State(state): State<AppState>,
    mut request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    // Sem credencial o 401 vem antes da checagem do banco (contrato atual do
    // requireAuth); o storage só é exigido quando há o que validar.
    if session_token(request.headers()).is_none() {
        return Err(unauthorized());
    }
    let storage = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para autenticação.")
    })?;

    let lookup = lookup_session(storage, request.headers())
        .await?
        .ok_or_else(unauthorized)?;
    // O `requireAuth` do Express trata a conta inativa como 401 (mesmo detalhe
    // genérico aqui, já documentado no contrato do domínio).
    if !lookup.user_active {
        return Err(unauthorized());
    }
    let role = Role::from_db(&lookup.session_role).ok_or_else(unauthorized)?;

    request.extensions_mut().insert(SessionUser {
        session_id: lookup.session_id,
        username: lookup.username,
        role,
        display_name: lookup.display_name.unwrap_or_default(),
        must_change_password: lookup.must_change_password,
    });

    Ok(next.run(request).await)
}

/// Middleware: guarda CSRF/Origin do Express (`passesCsrfOriginGuard`).
///
/// Só vale para métodos de escrita autenticados exclusivamente por cookie:
/// credencial explícita (`X-calmon-Session`/`Authorization`) é isenta porque
/// um site terceiro não consegue definir esses headers sem o preflight CORS.
pub async fn csrf_origin_guard(request: Request, next: Next) -> Response {
    let configured_origins = std::env::var("calmon_ALLOWED_ORIGINS").unwrap_or_default();
    let is_production = std::env::var("NODE_ENV")
        .map(|value| value.eq_ignore_ascii_case("production"))
        .unwrap_or(false);

    if !passes_csrf_origin_guard(
        request.method(),
        request.headers(),
        &configured_origins,
        is_production,
    ) {
        // Mesmo corpo observável do Express: o `requireAuth` responde só
        // `detail` e o wrapper da API acrescenta `code: "forbidden"`.
        return (
            StatusCode::FORBIDDEN,
            Json(calmon_contracts::DetailCodeError {
                detail: "Requisição bloqueada pela verificação de origem da sessão.".to_owned(),
                code: "forbidden".to_owned(),
            }),
        )
            .into_response();
    }

    next.run(request).await
}

/// Middleware: bloqueia o uso do sistema enquanto a troca de senha inicial
/// estiver pendente (`must_change_password = 1` em `auth_users`).
///
/// Precisa rodar depois de [`require_session`] (usa a extensão [`SessionUser`]).
pub async fn require_password_change_cleared(request: Request, next: Next) -> Response {
    let Some(session) = request.extensions().get::<SessionUser>().cloned() else {
        return unauthorized().into_response();
    };

    if session.must_change_password && !is_password_change_exempt(request.uri().path()) {
        // Mesmo formato/código do `requireAuth` do Express (sem `error`).
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({
                "detail": "Troca de senha inicial obrigatória antes de acessar o sistema.",
                "code": "password_change_required",
                "must_change_password": true,
            })),
        )
            .into_response();
    }

    next.run(request).await
}

/// Regra pura do guard CSRF/Origin, separada do middleware para ser testável.
pub fn passes_csrf_origin_guard(
    method: &Method,
    headers: &HeaderMap,
    configured_origins: &str,
    is_production: bool,
) -> bool {
    if !matches!(
        *method,
        Method::POST | Method::PUT | Method::PATCH | Method::DELETE
    ) {
        return true;
    }
    if !is_cookie_only_authenticated_request(headers) {
        return true;
    }

    let cookies = parse_cookies(headers);
    let cookie_csrf = cookies
        .get(CSRF_COOKIE)
        .map(|value| value.trim())
        .unwrap_or("");
    let header_csrf = header_str(headers, CSRF_HEADER).unwrap_or("").trim();
    let token_ok = constant_time_eq(cookie_csrf.as_bytes(), header_csrf.as_bytes());

    // `origin || referer` do Express: um Origin vazio cai para o Referer.
    let origin_header = ["origin", "referer"]
        .into_iter()
        .filter_map(|name| header_str(headers, name))
        .map(str::trim)
        .find(|value| !value.is_empty())
        .unwrap_or("");
    if origin_header.is_empty() {
        // Navegadores podem omitir Origin em requisições same-origin; o token
        // double-submit válido basta (mesmo comportamento do Express).
        return token_ok;
    }

    let Some(origin) = normalize_origin(origin_header) else {
        return false;
    };
    if !token_ok {
        return false;
    }
    // Origens loopback (127.0.0.1/localhost/[::1]) são inerentemente locais e
    // não podem ser forjadas por um site remoto: aceita qualquer porta, inclusive
    // a do Vite dev server (ex.: 127.0.0.1:5174), para que o chat do AI Studio
    // funcione em desenvolvimento.
    if is_loopback_origin(&origin) {
        return true;
    }
    allowed_csrf_origins(headers, configured_origins, is_production).contains(&origin)
}

/// Autenticado só por cookie: tem `calmon_session` e nenhuma credencial
/// explícita (`X-calmon-Session` ou qualquer `Authorization`).
fn is_cookie_only_authenticated_request(headers: &HeaderMap) -> bool {
    let has_cookie = parse_cookies(headers)
        .get(SESSION_COOKIE)
        .is_some_and(|value| !value.is_empty());
    let has_explicit_token = !header_str(headers, SESSION_HEADER)
        .unwrap_or("")
        .trim()
        .is_empty()
        || !header_str(headers, header::AUTHORIZATION.as_str())
            .unwrap_or("")
            .trim()
            .is_empty();
    has_cookie && !has_explicit_token
}

/// Allowlist efetiva do guard: shell Tauri + `calmon_ALLOWED_ORIGINS` +
/// same-host (`Host`/`X-Forwarded-Host`) + loopback de dev.
pub(crate) fn allowed_csrf_origins(
    headers: &HeaderMap,
    configured_origins: &str,
    is_production: bool,
) -> HashSet<String> {
    let mut allowed: HashSet<String> = SHELL_ORIGINS
        .iter()
        .filter_map(|origin| normalize_origin(origin))
        .collect();

    for entry in configured_origins.split(',') {
        if let Some(origin) = normalize_origin(entry) {
            allowed.insert(origin);
        }
    }

    for name in ["x-forwarded-host", "host"] {
        let Some(raw) = header_str(headers, name) else {
            continue;
        };
        for item in raw.split(',') {
            let host = item.trim().to_ascii_lowercase();
            if host.is_empty() {
                continue;
            }
            for scheme in ["http", "https"] {
                if let Some(origin) = normalize_origin(&format!("{scheme}://{host}")) {
                    allowed.insert(origin);
                }
            }
        }
    }

    if !is_production {
        if let Some(port) = local_port(headers) {
            for host in ["127.0.0.1", "localhost", "[::1]"] {
                if let Some(origin) = normalize_origin(&format!("http://{host}:{port}")) {
                    allowed.insert(origin);
                }
            }
        }
    }

    allowed
}

/// Porta efetiva do backend inferida dos headers de host (o equivalente ao
/// `socket.localPort` do Express, que não existe no `oneshot` dos testes).
fn local_port(headers: &HeaderMap) -> Option<u16> {
    for name in ["x-forwarded-host", "host"] {
        let Some(raw) = header_str(headers, name) else {
            continue;
        };
        let host = raw.split(',').next().unwrap_or("").trim();
        let Some((_, port)) = host.rsplit_once(':') else {
            continue;
        };
        if let Ok(port) = port.parse::<u16>() {
            return Some(port);
        }
    }
    None
}

/// Normaliza uma origem para `esquema://host[:porta]` minúsculo, como o
/// `new URL()` do Node: descarta path/query/hash e a porta padrão do esquema.
pub(crate) fn normalize_origin(raw: &str) -> Option<String> {
    let value = raw.trim();
    if value.is_empty() || value == "*" || value.eq_ignore_ascii_case("null") {
        return None;
    }

    let (scheme, rest) = value.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    let mut chars = scheme.chars();
    if !chars.next()?.is_ascii_alphabetic()
        || !scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
    {
        return None;
    }

    let authority = rest
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if authority.is_empty()
        || authority.contains('@')
        || authority
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        return None;
    }

    let (host, port) = split_authority(&authority);
    if host.is_empty() || host == "[]" {
        return None;
    }
    if let Some(port) = port {
        if !port.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let default_port = match scheme.as_str() {
            "http" => Some("80"),
            "https" => Some("443"),
            _ => None,
        };
        if default_port != Some(port) {
            return Some(format!("{scheme}://{host}:{port}"));
        }
    }

    Some(format!("{scheme}://{host}"))
}

/// Separa host e porta de uma authority, respeitando IPv6 entre `[` `]`.
fn split_authority(authority: &str) -> (String, Option<&str>) {
    if let Some(rest) = authority.strip_prefix('[') {
        return match rest.split_once(']') {
            Some((host, after)) => (
                format!("[{host}]"),
                after.strip_prefix(':').filter(|port| !port.is_empty()),
            ),
            None => (authority.to_owned(), None),
        };
    }
    match authority.rsplit_once(':') {
        Some((host, port)) => (host.to_owned(), (!port.is_empty()).then_some(port)),
        None => (authority.to_owned(), None),
    }
}

/// Indica se a origem normalizada aponta para um endereço loopback
/// (127.0.0.1/localhost/[::1]), independente da porta. Tais origens só podem
/// vir de um processo local e não são forjáveis por um site remoto.
fn is_loopback_origin(origin: &str) -> bool {
    let Some((_, rest)) = origin.split_once("://") else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("").trim();
    let (host, _) = split_authority(authority);
    let host = host.trim_matches(|c| c == '[' || c == ']');
    matches!(
        host.to_ascii_lowercase().as_str(),
        "127.0.0.1" | "localhost" | "::1"
    )
}

/// Igualdade em tempo constante com checagem de tamanho e de vazio
/// (equivalente ao `safeTokenEqual` do Express).
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.is_empty() || a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (left, right) in a.iter().zip(b) {
        diff |= left ^ right;
    }
    diff == 0
}

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name)?.to_str().ok()
}

fn is_password_change_exempt(path: &str) -> bool {
    let relative = path.strip_prefix("/api/v1").unwrap_or(path);
    PASSWORD_CHANGE_EXEMPT_PATHS.contains(&relative)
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

/// Credencial de sessão presente na requisição (mesma precedência do Express),
/// exposta para rotas que respondem 401 antes de exigir o banco (`/auth/me`).
pub(crate) fn session_credential(headers: &HeaderMap) -> Option<String> {
    session_token(headers)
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
    parse_cookies(headers)
        .get(SESSION_COOKIE)
        .filter(|value| !value.is_empty())
        .cloned()
}

/// Parser de cookie equivalente ao `parseCookies` do Node: valor percent-decoded,
/// aspas RFC 6265 removidas e a última ocorrência da chave vencendo.
fn parse_cookies(headers: &HeaderMap) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Some(header) = headers
        .get(header::COOKIE)
        .and_then(|value| value.to_str().ok())
    else {
        return out;
    };
    for part in header.split(';') {
        let Some((key, raw_value)) = part.split_once('=') else {
            continue;
        };
        let key = key.trim();
        if key.is_empty() {
            continue;
        }
        let mut value = percent_decode(raw_value.trim());
        if value.len() >= 2 && value.starts_with('"') && value.ends_with('"') {
            value = value[1..value.len() - 1].to_owned();
        }
        out.insert(key.to_owned(), value);
    }
    out
}

/// `decodeURIComponent` do Node: sequência `%` malformada mantém o valor cru.
fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let (Some(high), Some(low)) = (
                bytes.get(index + 1).copied().and_then(hex_value),
                bytes.get(index + 2).copied().and_then(hex_value),
            ) else {
                return raw.to_owned();
            };
            out.push((high << 4) | low);
            index += 3;
            continue;
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| raw.to_owned())
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Banco temporário com o schema mínimo de auth compartilhado entre os testes
/// de `auth` e das rotas protegidas (ex.: `system`).
#[cfg(test)]
pub(crate) mod test_support {
    use std::sync::Arc;

    use calmon_storage::ReadOnlyDb;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
    use sqlx::SqlitePool;

    use super::now_ms;

    pub(crate) struct Fixture {
        pub(crate) _dir: tempfile::TempDir,
        pub(crate) db: Arc<ReadOnlyDb>,
    }

    /// Banco temporário ainda gravável: os testes semeiam tabelas extras
    /// (ex.: `assistant_folders`) antes de [`FixtureBuilder::finish`] abrir a
    /// conexão somente leitura usada pela API.
    pub(crate) struct FixtureBuilder {
        dir: tempfile::TempDir,
        pool: SqlitePool,
    }

    impl FixtureBuilder {
        pub(crate) async fn new() -> Self {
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

            seed_auth(&pool).await;
            Self { dir, pool }
        }

        pub(crate) fn pool(&self) -> &SqlitePool {
            &self.pool
        }

        pub(crate) async fn finish(self) -> Fixture {
            let FixtureBuilder { dir, pool } = self;
            pool.close().await;
            Fixture {
                db: Arc::new(
                    ReadOnlyDb::connect(dir.path().join("brain.db"))
                        .await
                        .unwrap(),
                ),
                _dir: dir,
            }
        }
    }

    pub(crate) async fn fixture() -> Fixture {
        FixtureBuilder::new().await.finish().await
    }

    async fn seed_auth(pool: &SqlitePool) {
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
        .execute(pool)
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
        .execute(pool)
        .await
        .unwrap();

        let now = now_ms();
        for (username, role, active, must_change) in [
            ("ana", "admin", 1, 0),
            ("beto", "developer", 0, 0),
            ("carla", "auditor", 1, 0),
            ("dora", "developer", 1, 1),
        ] {
            sqlx::query(
                "INSERT INTO auth_users
                    (username, display_name, role, is_active, must_change_password, salt, password_hash, created_at, updated_at)
                 VALUES (?1, ?1, ?2, ?3, ?4, 'salt', 'hash', '2026-01-01', '2026-01-01')",
            )
            .bind(username)
            .bind(role)
            .bind(active)
            .bind(must_change)
            .execute(pool)
            .await
            .unwrap();
        }

        for (session_id, username, role, expires_at) in [
            ("sess-ana", "ana", "admin", now + 60_000),
            ("sess-ana-expirada", "ana", "admin", now - 1_000),
            ("sess-beto-inativo", "beto", "developer", now + 60_000),
            ("sess-carla", "carla", "auditor", now + 60_000),
            ("sess-dora-troca", "dora", "developer", now + 60_000),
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
            .execute(pool)
            .await
            .unwrap();
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use axum::body::Body;
    use axum::extract::Extension;
    use axum::http::{HeaderMap, Method, Request, StatusCode};
    use axum::middleware;
    use axum::routing::{get, post};
    use axum::{Json, Router};
    use calmon_storage::ReadOnlyDb;
    use http_body_util::BodyExt;
    use serde_json::json;
    use tower::ServiceExt;

    use super::test_support::fixture;
    use super::{
        allowed_csrf_origins, csrf_origin_guard, normalize_origin, require_password_change_cleared,
        require_session, role_guard, Role, SessionUser,
    };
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
            .route("/escrita", post(|| async { StatusCode::NO_CONTENT }))
            .route("/api/v1/auth/me", get(|| async { StatusCode::NO_CONTENT }))
            .route(
                "/api/v1/auth/logout",
                post(|| async { StatusCode::NO_CONTENT }),
            )
            .route(
                "/admin",
                get(|| async { StatusCode::NO_CONTENT })
                    .route_layer(middleware::from_fn(role_guard(&[Role::Admin]))),
            )
            // Ordem do requireAuth do Express: sessão → CSRF → senha pendente.
            // No axum o último `route_layer` aplicado é o mais externo.
            .route_layer(middleware::from_fn(require_password_change_cleared))
            .route_layer(middleware::from_fn(csrf_origin_guard))
            .route_layer(middleware::from_fn_with_state(
                state.clone(),
                require_session,
            ))
            .with_state(state)
    }

    async fn send(
        router: &Router,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
    ) -> (StatusCode, serde_json::Value) {
        let mut request = Request::builder().method(method).uri(uri);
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

    async fn send_get(
        router: &Router,
        uri: &str,
        headers: &[(&str, &str)],
    ) -> (StatusCode, serde_json::Value) {
        send(router, Method::GET, uri, headers).await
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

    // ---------- CSRF/Origin guard ----------

    const CSRF_TOKEN: &str = "csrf-token-valido";
    const CSRF_BLOCKED_DETAIL: &str = "Requisição bloqueada pela verificação de origem da sessão.";

    fn cookie_pair() -> String {
        format!("calmon_session=sess-ana; calmon_csrf={CSRF_TOKEN}")
    }

    #[tokio::test]
    async fn csrf_credencial_explicita_isenta_double_submit() {
        let fixture = fixture().await;
        let (status, _) = send(
            &app(fixture.db),
            Method::POST,
            "/escrita",
            &[("x-calmon-session", "sess-ana")],
        )
        .await;

        assert_eq!(status, StatusCode::NO_CONTENT);
    }

    #[tokio::test]
    async fn csrf_authorization_bearer_isenta_double_submit() {
        let fixture = fixture().await;
        let (status, _) = send(
            &app(fixture.db),
            Method::POST,
            "/escrita",
            &[("authorization", "Bearer sess-ana")],
        )
        .await;

        assert_eq!(status, StatusCode::NO_CONTENT);
    }

    #[tokio::test]
    async fn csrf_authorization_de_outro_esquema_tambem_isenta_como_no_express() {
        let fixture = fixture().await;
        let pair = cookie_pair();
        // A sessão ainda vem do cookie (Basic não é Bearer), mas a presença do
        // header Authorization isenta o double-submit, como no Express.
        let (status, _) = send(
            &app(fixture.db),
            Method::POST,
            "/escrita",
            &[("authorization", "Basic abc"), ("cookie", pair.as_str())],
        )
        .await;

        assert_eq!(status, StatusCode::NO_CONTENT);
    }

    #[tokio::test]
    async fn csrf_cookie_sem_header_bloqueia_no_corpo_do_express() {
        let fixture = fixture().await;
        let pair = cookie_pair();
        let (status, json) = send(
            &app(fixture.db),
            Method::POST,
            "/escrita",
            &[("cookie", pair.as_str())],
        )
        .await;

        assert_eq!(status, StatusCode::FORBIDDEN);
        // requireAuth do Express responde apenas `detail` no bloqueio CSRF.
        assert_eq!(
            json,
            json!({ "detail": CSRF_BLOCKED_DETAIL, "code": "forbidden" })
        );
    }

    #[tokio::test]
    async fn csrf_cookie_e_header_divergentes_bloqueiam() {
        let fixture = fixture().await;
        let pair = cookie_pair();
        let (status, json) = send(
            &app(fixture.db),
            Method::POST,
            "/escrita",
            &[
                ("cookie", pair.as_str()),
                ("x-csrf-token", "token-errado"),
                ("origin", "http://tauri.localhost"),
            ],
        )
        .await;

        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(
            json,
            json!({ "detail": CSRF_BLOCKED_DETAIL, "code": "forbidden" })
        );
    }

    #[tokio::test]
    async fn csrf_cookie_double_submit_valido_com_origem_tauri_passa() {
        let fixture = fixture().await;
        let pair = cookie_pair();
        let (status, _) = send(
            &app(fixture.db),
            Method::POST,
            "/escrita",
            &[
                ("cookie", pair.as_str()),
                ("x-csrf-token", CSRF_TOKEN),
                ("origin", "http://tauri.localhost"),
            ],
        )
        .await;

        assert_eq!(status, StatusCode::NO_CONTENT);
    }

    #[tokio::test]
    async fn csrf_cookie_origem_fora_da_allowlist_bloqueia() {
        let fixture = fixture().await;
        let pair = cookie_pair();
        let (status, _) = send(
            &app(fixture.db),
            Method::POST,
            "/escrita",
            &[
                ("cookie", pair.as_str()),
                ("x-csrf-token", CSRF_TOKEN),
                ("origin", "http://atacante.invalid"),
            ],
        )
        .await;

        assert_eq!(status, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn csrf_same_host_passa_com_token() {
        let fixture = fixture().await;
        let pair = cookie_pair();
        let (status, _) = send(
            &app(fixture.db),
            Method::POST,
            "/escrita",
            &[
                ("host", "127.0.0.1:3099"),
                ("cookie", pair.as_str()),
                ("x-csrf-token", CSRF_TOKEN),
                ("origin", "http://127.0.0.1:3099"),
            ],
        )
        .await;

        assert_eq!(status, StatusCode::NO_CONTENT);
    }

    #[tokio::test]
    async fn csrf_origem_ausente_aceita_apenas_token_valido() {
        let fixture = fixture().await;
        let router = app(fixture.db);
        let pair = cookie_pair();

        // Sem Origin e sem token: bloqueado (cookie-only).
        let (status, _) = send(
            &router,
            Method::POST,
            "/escrita",
            &[("cookie", pair.as_str())],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);

        // Sem Origin e com double-submit válido: aceito, como no Express.
        let (status, _) = send(
            &router,
            Method::POST,
            "/escrita",
            &[("cookie", pair.as_str()), ("x-csrf-token", CSRF_TOKEN)],
        )
        .await;
        assert_eq!(status, StatusCode::NO_CONTENT);
    }

    #[tokio::test]
    async fn csrf_referer_substitui_origin_ausente() {
        let fixture = fixture().await;
        let router = app(fixture.db);
        let pair = cookie_pair();

        let (status, _) = send(
            &router,
            Method::POST,
            "/escrita",
            &[
                ("cookie", pair.as_str()),
                ("x-csrf-token", CSRF_TOKEN),
                ("referer", "http://tauri.localhost/alguma/pagina"),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::NO_CONTENT);

        let (status, _) = send(
            &router,
            Method::POST,
            "/escrita",
            &[
                ("cookie", pair.as_str()),
                ("x-csrf-token", CSRF_TOKEN),
                ("referer", "http://atacante.invalid/pagina"),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn csrf_origem_invalida_bloqueia_mesmo_com_token() {
        let fixture = fixture().await;
        let pair = cookie_pair();
        let (status, _) = send(
            &app(fixture.db),
            Method::POST,
            "/escrita",
            &[
                ("cookie", pair.as_str()),
                ("x-csrf-token", CSRF_TOKEN),
                ("origin", "null"),
            ],
        )
        .await;

        assert_eq!(status, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn csrf_metodo_de_leitura_nao_exige_double_submit() {
        let fixture = fixture().await;
        let (status, _) = send_get(
            &app(fixture.db),
            "/protegida",
            &[("cookie", "calmon_session=sess-ana")],
        )
        .await;

        assert_eq!(status, StatusCode::OK);
    }

    #[test]
    fn allowlist_de_origem_csrf_replica_o_express() {
        let mut headers = HeaderMap::new();
        headers.insert("host", "127.0.0.1:3099".parse().unwrap());

        let allowed = allowed_csrf_origins(
            &headers,
            "https://app.example.com, *, entrada-invalida",
            false,
        );
        assert!(allowed.contains("http://tauri.localhost"));
        assert!(allowed.contains("tauri://localhost"));
        assert!(allowed.contains("http://127.0.0.1:3099"));
        assert!(allowed.contains("https://127.0.0.1:3099"));
        assert!(allowed.contains("http://localhost:3099"));
        assert!(allowed.contains("http://[::1]:3099"));
        assert!(allowed.contains("https://app.example.com"));
        assert!(!allowed.contains("*"));

        // Em produção o loopback de desenvolvimento não entra.
        let production = allowed_csrf_origins(&headers, "", true);
        assert!(!production.contains("http://localhost:3099"));
        assert!(production.contains("http://tauri.localhost"));
    }

    #[test]
    fn normaliza_origem_como_url_do_node() {
        assert_eq!(
            normalize_origin("HTTPS://Calmon.Example.com/path?x=1").as_deref(),
            Some("https://calmon.example.com")
        );
        assert_eq!(
            normalize_origin("http://host:80").as_deref(),
            Some("http://host")
        );
        assert_eq!(
            normalize_origin("https://host:443").as_deref(),
            Some("https://host")
        );
        assert_eq!(
            normalize_origin("http://host:3000").as_deref(),
            Some("http://host:3000")
        );
        assert_eq!(
            normalize_origin("http://[::1]:3099").as_deref(),
            Some("http://[::1]:3099")
        );
        assert_eq!(
            normalize_origin("tauri://localhost").as_deref(),
            Some("tauri://localhost")
        );
        assert_eq!(normalize_origin("null"), None);
        assert_eq!(normalize_origin("*"), None);
        assert_eq!(normalize_origin(""), None);
        assert_eq!(normalize_origin("http://user:pass@host"), None);
    }

    // ---------- Troca de senha pendente ----------

    #[tokio::test]
    async fn troca_de_senha_pendente_bloqueia_rota_comum_no_formato_do_express() {
        let fixture = fixture().await;
        let (status, json) = send_get(
            &app(fixture.db),
            "/protegida",
            &[("x-calmon-session", "sess-dora-troca")],
        )
        .await;

        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(
            json,
            json!({
                "detail": "Troca de senha inicial obrigatória antes de acessar o sistema.",
                "code": "password_change_required",
                "must_change_password": true,
            })
        );
        assert!(json.get("error").is_none());
    }

    #[tokio::test]
    async fn troca_de_senha_pendente_libera_rotas_de_autenticacao() {
        let fixture = fixture().await;
        let router = app(fixture.db);

        for (method, uri) in [
            (Method::GET, "/api/v1/auth/me"),
            (Method::POST, "/api/v1/auth/logout"),
        ] {
            let (status, _) = send(
                &router,
                method,
                uri,
                &[("x-calmon-session", "sess-dora-troca")],
            )
            .await;
            assert_eq!(status, StatusCode::NO_CONTENT, "{uri}");
        }
    }

    #[tokio::test]
    async fn troca_de_senha_pendente_nao_sobrepoe_sessao_invalida() {
        let fixture = fixture().await;
        let (status, json) = send_get(
            &app(fixture.db),
            "/protegida",
            &[("x-calmon-session", "sess-ana-expirada")],
        )
        .await;

        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(json["code"], "unauthorized");
    }

    #[tokio::test]
    async fn must_change_password_zero_nao_bloqueia() {
        let fixture = fixture().await;
        let (status, _) = send_get(
            &app(fixture.db),
            "/protegida",
            &[("x-calmon-session", "sess-ana")],
        )
        .await;

        assert_eq!(status, StatusCode::OK);
    }
}
