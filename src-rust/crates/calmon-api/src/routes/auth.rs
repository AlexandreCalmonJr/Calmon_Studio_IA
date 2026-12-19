//! Domínio `auth` (server/routes/authRouter.ts) — Lote W da Fase 4.
//!
//! ## Enumeração das 24 rotas declaradas no router
//!
//! | # | Rota | Auth / rate limit | Estado / banco | Situação |
//! |---|---|---|---|---|
//! | 1 | `GET /auth/mode` | pública | `CALMON_DEPLOYMENT_MODE` + origem loopback | **migrada** |
//! | 2 | `GET /auth/me` | lê a sessão (sem `requireAuth`) | `auth_sessions`/`auth_users` + `permissionsForRole` | **migrada** |
//! | 3 | `POST /auth/password-login` | rate limit login | scrypt `verifyPassword` + emite sessão | **migrada sob flag** (`auth`, lease) |
//! | 4 | `POST /auth/login` | rate limit login | token de admin (`calmon_ADMIN_TOKEN`) + emite sessão | **migrada sob flag** (`auth`) |
//! | 5 | `POST /auth/bootstrap/exchange` | rate limit bootstrap | token inicial de env + emite sessão | **migrada sob flag** (`auth`; token gerado no boot não é compartilhado) |
//! | 6 | `POST /auth/local` | rate limit + loopback | emite sessão; snapshot `local_security` | **migrada sob flag** (`auth`) |
//! | 7 | `GET /auth/profiles` | pública | `users`/`userProfiles` (memória) | **migrada** |
//! | 8 | `POST /auth/register-personal` | rate limit registro | cria conta (scrypt) + `userProfiles` + persistência | adiada (perfil em memória do Node) |
//! | 9 | `POST /auth/firebase-session` | pública | 501 estático (verificação Firebase) | **migrada** |
//! | 10 | `POST /auth/logout` | lê a sessão | apaga sessão + `Set-Cookie` | **migrada sob flag** (`auth`) |
//! | 11 | `POST /auth/change-password` | `requireAuth` | scrypt + invalida sessões | **migrada sob flag** (`auth`) |
//! | 12 | `GET /auth/users` | `requireAuth` + admin | `users` (memória) | **migrada** |
//! | 13 | `POST /auth/users` | `requireAuth` + admin | cria conta (scrypt) + persiste | **migrada sob flag** (`auth`) |
//! | 14 | `PUT /auth/users/:username/password` | `requireAuth` + admin | scrypt + invalida sessões | **migrada sob flag** (`auth`) |
//! | 15 | `PATCH /auth/users/:username/status` | `requireAuth` + admin | `auth_users.is_active` + persiste | **migrada sob flag** (`auth`) |
//! | 16 | `POST /mobile/pair` | `requireAuth` | gera token de dispositivo (sem banco) | **migrada** |
//! | 17 | `GET /auth/local-security` | pública + loopback | `serverState.localSecurity` (hash/PIN) | adiada (estado em memória) |
//! | 18 | `GET /auth/local-security/challenge` | pública + loopback | muta `challenge` + random | adiada (estado em memória) |
//! | 19 | `POST /auth/local-security/setup` | `requireAuth` + admin | hash de PIN/chave WebAuthn | adiada (estado em memória) |
//! | 20 | `POST /auth/local-security/unlock` | rate limit + loopback | `verifyPassword`/challenge + emite sessão | adiada (estado em memória) |
//! | 21 | `GET /user/profile` | `requireAuth` | `userProfiles` (memória) | **migrada** |
//! | 22 | `POST /user/profile` | `requireAuth` | muta perfil + `persistAllUsersAndProfiles` | adiada (memória + persistência) |
//! | 23 | `GET /learning/progress` | `requireAuth` | `learningProgress` (memória) | **migrada** |
//! | 24 | `POST /learning/progress` | `requireAuth` | muta progresso + `persistAllUsersAndProfiles` | adiada (memória + persistência) |
//!
//! O briefing fala em 23 rotas; a contagem real de declarações no router é 24
//! (a documentação de domínios também registra 24).
//!
//! ## Escrita sob flag (`CALMON_RUST_WRITES=auth`)
//!
//! As rotas marcadas **sob flag** só são registradas quando `AppState.auth_writer`
//! existe; cada uma executa inteiramente sob o lease do domínio `auth`
//! (`DomainWriter::with_lease_domain`): abre o pool gravável no caminho do banco,
//! monta um [`AuthSessionManager`] hidratado do SQLite, executa a operação e
//! fecha o pool antes de liberar o lease. O gerenciador é por requisição (o
//! processo Axum não mantém estado global), com senhas de boot estáveis por
//! processo quando `ADMIN_PASSWORD`/`DEV_PASSWORD` não estão definidas, para não
//! reescrever credenciais a cada request. Sem o escritor as rotas continuam no
//! Express (não registradas aqui), como nos demais domínios.
//!
//! ## Fronteira
//!
//! `POST /auth/register-personal`, as rotas de `local-security`, `POST
//! /user/profile` e `POST /learning/progress` continuam no Express porque
//! dependem do estado em memória do Node (`userProfiles`, `learningProgress`,
//! `serverState.localSecurity` e o challenge) e da persistência desse estado por
//! `persistAllUsersAndProfiles`/`persistStateNamespace`. O token de bootstrap
//! gerado no boot do Node (`console.log` em `authSessionManager.ts`) também
//! permanece lá: o processo Axum não o recebe, então `/auth/bootstrap/exchange`
//! no Axum aceita apenas os tokens de `calmon_BOOTSTRAP_TOKEN` (com a lista de
//! env o gerenciador não gera token, e um token gerado do Axum não é conhecido
//! por ninguém). O estado em memória do Node chega às leituras migradas por
//! headers internos (`X-Calmon-Auth-Users`, `X-Calmon-Auth-Profiles`,
//! `X-Calmon-User-Profile`, `X-Calmon-Learning-Progress`): ausente → 503,
//! inválido/acima do teto → 400; o proxy omite (nunca trunca) e o Express atende.

use std::future::Future;
use std::sync::{Arc, OnceLock};

use axum::extract::{Extension, Path, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use calmon_contracts::DetailCodeError;
use calmon_storage::{js_slice, js_to_string, js_trim, js_truthy};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::SqlitePool;

use crate::auth::{
    csrf_origin_guard, lookup_session, require_password_change_cleared, require_session, Role,
    SessionUser,
};
use crate::control_plane::auth_sessions::{
    is_https_request, AuthSessionConfig, AuthSessionError, AuthSessionManager, BootstrapFailure,
    SqliteAuthRepository,
};
use crate::control_plane::clock::{IdSource, OsIdSource, SystemClock};
use crate::error::ApiError;
use crate::state::AppState;
use crate::writer::DomainWriteError;

/// Header interno com a projeção da `users` Map do Node (ordem de inserção).
const AUTH_USERS_HEADER: &str = "x-calmon-auth-users";
/// Header interno com `[username, {displayName, assistantName, experienceMode, avatarIcon}]`.
const AUTH_PROFILES_HEADER: &str = "x-calmon-auth-profiles";
/// Perfil do usuário da sessão (`null` quando não existe entrada na Map).
const USER_PROFILE_HEADER: &str = "x-calmon-user-profile";
/// Progresso do usuário da sessão (`null` quando não existe entrada na Map).
const LEARNING_PROGRESS_HEADER: &str = "x-calmon-learning-progress";
/// `1`/`0` = `isBootstrapRequestFromLoopback(req)` calculado pelo Express.
const LOOPBACK_HEADER: &str = "x-calmon-loopback";
/// `local`/`server` = `getDeploymentMode()` do Express (o Node é a fonte da
/// verdade no caminho proxiado; sem o header o Axum lê a própria env).
const DEPLOYMENT_MODE_HEADER: &str = "x-calmon-deployment-mode";

/// Mesmos tetos dos outros domínios (o proxy omite acima disto, nunca trunca).
const MAX_AUTH_USERS_BYTES: usize = 8_192;
const MAX_AUTH_PROFILES_BYTES: usize = 8_192;
const MAX_USER_PROFILE_BYTES: usize = 8_192;
const MAX_LEARNING_PROGRESS_BYTES: usize = 4_096;

pub fn router(state: AppState) -> Router<AppState> {
    let writes_enabled = state.auth_writer.is_some();

    // Públicas: sem sessão. O Axum só é alcançável em loopback (proxy ou
    // processo local), e a disponibilidade do login local continua derivada da
    // origem, como no Express. As escritas públicas (login/bootstrap/local/
    // logout) só existem com o escritor do domínio `auth`; sem ele o Express
    // continua dono dessas rotas.
    let mut public_routes = Router::new()
        .route("/api/v1/auth/mode", get(mode))
        .route("/api/v1/auth/profiles", get(profiles))
        // 501 estático: não depende de estado, banco nem credencial.
        .route("/api/v1/auth/firebase-session", post(firebase_session));
    if writes_enabled {
        public_routes = public_routes
            .route("/api/v1/auth/password-login", post(password_login))
            .route("/api/v1/auth/login", post(admin_token_login))
            .route("/api/v1/auth/bootstrap/exchange", post(bootstrap_exchange))
            .route("/api/v1/auth/local", post(local_login))
            .route("/api/v1/auth/logout", post(logout));
    }

    // `GET /auth/me` NÃO usa o `requireAuth` no Express (é ele mesmo quem lê a
    // sessão e responde "Não autenticado."/"Conta inativa."); por isso fica
    // fora da cadeia de middlewares.
    let me_route = Router::new().route("/api/v1/auth/me", get(me));

    // Cadeia do requireAuth (sessão → CSRF → senha) para as demais rotas.
    let users_route = if writes_enabled {
        get(list_users).post(create_user)
    } else {
        get(list_users)
    };
    let mut session_routes = Router::new()
        .route("/api/v1/auth/users", users_route)
        .route("/api/v1/user/profile", get(get_profile))
        .route("/api/v1/learning/progress", get(get_learning_progress))
        // Pareamento móvel: só gera um token efêmero e lê headers, sem banco.
        .route("/api/v1/mobile/pair", post(mobile_pair));
    if writes_enabled {
        session_routes = session_routes
            .route("/api/v1/auth/change-password", post(change_password))
            .route(
                "/api/v1/auth/users/{username}/password",
                put(reset_user_password),
            )
            .route("/api/v1/auth/users/{username}/status", patch(set_user_status));
    }
    let session_routes = session_routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    Router::new()
        .merge(public_routes)
        .merge(me_route)
        .merge(session_routes)
}

/// Erro local do domínio: `Detail` reproduz o corpo `{detail, code}` do wrapper
/// do Express para 400/403/404 de handler; [`ApiError`] cobre 401/403 de
/// middleware e os 400/503 de header interno.
enum AuthRouteError {
    Api(ApiError),
    Detail {
        status: StatusCode,
        detail: String,
        code: &'static str,
    },
}

impl From<ApiError> for AuthRouteError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl IntoResponse for AuthRouteError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Detail {
                status,
                detail,
                code,
            } => (
                status,
                Json(DetailCodeError {
                    detail,
                    code: code.to_owned(),
                }),
            )
                .into_response(),
        }
    }
}

fn role_denied(detail: &str) -> AuthRouteError {
    AuthRouteError::Detail {
        status: StatusCode::FORBIDDEN,
        detail: detail.to_owned(),
        code: "forbidden",
    }
}

// ------------------------------------------------------------------ helpers

/// Header interno obrigatório: ausente → 503 (o Node é a fonte da verdade e o
/// proxy cai no Express), não ASCII/acima do teto/JSON inválido → 400.
fn required_json_header<T: DeserializeOwned>(
    headers: &HeaderMap,
    name: &str,
    invalid_code: &'static str,
    max_bytes: usize,
) -> Result<T, ApiError> {
    let value = headers.get(name).ok_or_else(|| {
        ApiError::service_unavailable(format!(
            "Estado indisponível: header interno {name} ausente. O Node é a fonte da verdade nesta fase."
        ))
    })?;
    let raw = value.to_str().map_err(|_| {
        ApiError::bad_request(invalid_code, format!("Header {name} inválido (não ASCII)."))
    })?;
    if raw.len() > max_bytes {
        return Err(ApiError::bad_request(
            invalid_code,
            format!("Header {name} excede {max_bytes} bytes."),
        ));
    }
    serde_json::from_str(raw).map_err(|_| {
        ApiError::bad_request(
            invalid_code,
            format!("Header {name} deve ser o JSON do estado esperado."),
        )
    })
}

/// Linha da `users` Map projetada pelo proxy (`UserAccount` sem credenciais).
#[derive(Debug, Clone, Deserialize)]
struct AuthUserState {
    username: String,
    display_name: String,
    role: String,
    is_active: bool,
    #[serde(default)]
    created_at: String,
}

/// Projeção de um perfil: só os campos lidos pelo router de auth. Valores são
/// `Value` porque `POST /user/profile` mistura o corpo arbitrário na Map.
#[derive(Debug, Clone, Default, Deserialize)]
struct AuthProfileState {
    #[serde(default, rename = "displayName")]
    display_name: Option<Value>,
    #[serde(default, rename = "assistantName")]
    assistant_name: Option<Value>,
    #[serde(default, rename = "experienceMode")]
    experience_mode: Option<Value>,
    #[serde(default, rename = "avatarIcon")]
    avatar_icon: Option<Value>,
}

fn map_truthy(value: &Option<Value>) -> Option<String> {
    value
        .as_ref()
        .filter(|value| js_truthy(value))
        .map(calmon_storage::js_string)
}

/// `permissionsForRole` de `authSessionManager.ts` (arrays literais).
pub fn permissions_for_role(role: &str) -> Vec<&'static str> {
    if role == "admin" {
        return vec!["*"];
    }
    if role == "developer" {
        return vec![
            "chat:read",
            "chat:write",
            "system:read",
            "approvals:read",
            "approvals:write",
            "studios:read",
            "studios:write",
            "agents:read",
            "agents:write",
            "workspace:read",
            "workspace:write",
            "models:read",
            "models:write",
            "coding:read",
            "coding:write",
            "knowledge:read",
            "knowledge:write",
            "tasks:read",
            "tasks:write",
            "skills:read",
            "skills:write",
            "security:read",
            "profile:read",
            "profile:write",
        ];
    }
    vec![
        "chat:read",
        "system:read",
        "approvals:read",
        "agents:read",
        "workspace:read",
        "models:read",
        "knowledge:read",
        "tasks:read",
        "skills:read",
        "security:read",
        "profile:read",
    ]
}

/// `new Date().toISOString()` em UTC com milissegundos.
pub fn now_iso() -> String {
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0);
    iso_from_ms(ms)
}

/// Converte milissegundos desde a epoch para `YYYY-MM-DDTHH:mm:ss.sssZ`.
pub fn iso_from_ms(ms: i64) -> String {
    let seconds = ms.div_euclid(1_000);
    let millis = ms.rem_euclid(1_000);
    let days = seconds.div_euclid(86_400);
    let second_of_day = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z",
        second_of_day / 3_600,
        (second_of_day % 3_600) / 60,
        second_of_day % 60,
    )
}

/// Algoritmo civil de Howard Hinnant (`days` desde 1970-01-01).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = (z - era * 146_097) as u64; // [0, 146096]
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era as i64 + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let mp = (5 * day_of_year + 2) / 153;
    let day = (day_of_year - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if month <= 2 { year + 1 } else { year }, month, day)
}

// ------------------------------------------------------------------ escrita sob lease

/// Senhas de boot geradas uma única vez por processo (equivalentes às senhas
/// aleatórias criadas no boot do Node). Sem isso, cada requisição criaria um
/// `AuthSessionManager` novo com senhas diferentes e a hidratação reescreveria
/// as credenciais de `admin`/`dev` no SQLite a cada request. Nunca são
/// impressas nem devolvidas.
static BOOT_ADMIN_PASSWORD: OnceLock<String> = OnceLock::new();
static BOOT_DEV_PASSWORD: OnceLock<String> = OnceLock::new();

fn boot_password(env_name: &str, slot: &'static OnceLock<String>) -> String {
    match std::env::var(env_name) {
        Ok(value) if !value.trim().is_empty() => value,
        _ => slot.get_or_init(|| OsIdSource.random_hex(18)).clone(),
    }
}

/// Config de boot do gerenciador: as mesmas variáveis lidas por
/// `authSessionManager.ts` (`ADMIN_PASSWORD`, `DEV_PASSWORD`,
/// `calmon_ADMIN_TOKEN` e `calmon_BOOTSTRAP_TOKEN`).
fn auth_session_config() -> AuthSessionConfig {
    AuthSessionConfig {
        admin_password: Some(boot_password("ADMIN_PASSWORD", &BOOT_ADMIN_PASSWORD)),
        dev_password: Some(boot_password("DEV_PASSWORD", &BOOT_DEV_PASSWORD)),
        admin_token_list: std::env::var("calmon_ADMIN_TOKEN").ok(),
        bootstrap_token_list: std::env::var("calmon_BOOTSTRAP_TOKEN").ok(),
    }
}

/// Gerenciador por requisição: as Maps do Node viram estado local hidratado do
/// SQLite (a fonte durável) antes de cada operação sob lease.
async fn new_auth_manager(pool: SqlitePool) -> Result<AuthSessionManager, AuthRouteError> {
    let manager = AuthSessionManager::new(
        auth_session_config(),
        Arc::new(SystemClock),
        Arc::new(OsIdSource),
        Some(SqliteAuthRepository::new(pool)),
    )
    .map_err(|err| {
        tracing::warn!(error = %err, "falha ao inicializar o gerenciador de auth");
        AuthRouteError::Api(ApiError::internal("Falha ao inicializar a autenticação."))
    })?;
    manager.hydrate_from_store().await.map_err(|err| {
        tracing::warn!(error = %err, "falha ao hidratar o gerenciador de auth do SQLite");
        AuthRouteError::Api(ApiError::internal(
            "Falha ao carregar a autenticação do SQLite.",
        ))
    })?;
    Ok(manager)
}

/// Executa uma operação de auth inteira sob o lease do domínio `auth`.
///
/// O pool gravável é aberto DEPOIS da aquisição do lease e fechado ANTES de
/// liberá-lo. Como o lease é síncrono (`DomainWriter`) e o repositório de auth é
/// assíncrono (sqlx), a operação roda num runtime local de thread única dentro
/// da tarefa bloqueante.
async fn run_auth_write<T, F, Fut>(state: &AppState, op: F) -> Result<T, AuthRouteError>
where
    T: Send + 'static,
    F: FnOnce(AuthSessionManager) -> Fut + Send + 'static,
    Fut: Future<Output = Result<T, AuthRouteError>>,
{
    let writer = state.auth_writer.clone().ok_or_else(|| {
        AuthRouteError::Api(ApiError::service_unavailable(
            "Escritor Rust de auth não configurado (CALMON_RUST_WRITES=auth).",
        ))
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(|db_path| {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|err| {
                    AuthRouteError::Api(ApiError::internal(format!(
                        "Falha ao iniciar o runtime de escrita de auth: {err}"
                    )))
                })?;
            runtime.block_on(async {
                let pool = SqlitePoolOptions::new()
                    .max_connections(1)
                    .connect_with(
                        SqliteConnectOptions::new()
                            .filename(db_path)
                            .busy_timeout(std::time::Duration::from_millis(5_000)),
                    )
                    .await
                    .map_err(|err| {
                        AuthRouteError::Api(ApiError::internal(format!(
                            "Falha ao abrir o SQLite de auth para escrita: {err}"
                        )))
                    })?;
                let manager = new_auth_manager(pool.clone()).await?;
                let result = op(manager).await;
                pool.close().await;
                result
            })
        })
    })
    .await
    .map_err(|err| {
        AuthRouteError::Api(ApiError::internal(format!(
            "Tarefa de escrita de auth falhou: {err}"
        )))
    })?
    .map_err(|err| match err {
        DomainWriteError::Write(write) => AuthRouteError::Api(write.into_api_error(domain)),
        DomainWriteError::Domain(domain_err) => domain_err,
    })
}

/// Resposta JSON do Express com os `Set-Cookie` opcionais (sessão e CSRF, na
/// mesma ordem do Node).
struct AuthResponse {
    status: StatusCode,
    body: Value,
    cookies: Vec<String>,
}

impl AuthResponse {
    fn ok(body: Value) -> Self {
        Self {
            status: StatusCode::OK,
            body,
            cookies: Vec::new(),
        }
    }

    fn created(body: Value) -> Self {
        Self {
            status: StatusCode::CREATED,
            ..Self::ok(body)
        }
    }

    fn with_cookies(mut self, cookies: Vec<String>) -> Self {
        self.cookies = cookies;
        self
    }
}

impl IntoResponse for AuthResponse {
    fn into_response(self) -> Response {
        let mut headers = HeaderMap::new();
        for cookie in &self.cookies {
            match HeaderValue::from_str(cookie) {
                Ok(value) => {
                    headers.append(header::SET_COOKIE, value);
                }
                Err(_) => tracing::warn!("cookie de sessão inválido ignorado"),
            }
        }
        (self.status, headers, Json(self.body)).into_response()
    }
}

fn detail_error(
    status: StatusCode,
    code: &'static str,
    detail: impl Into<String>,
) -> AuthRouteError {
    AuthRouteError::Detail {
        status,
        detail: detail.into(),
        code,
    }
}

/// Código que o wrapper do Express acrescenta quando o handler não define um.
fn node_code_for(status: StatusCode) -> &'static str {
    match status {
        StatusCode::UNAUTHORIZED => "unauthorized",
        StatusCode::FORBIDDEN => "forbidden",
        StatusCode::NOT_FOUND => "not_found",
        StatusCode::TOO_MANY_REQUESTS => "rate_limited",
        status if status.is_server_error() => "internal_error",
        _ => "api_error",
    }
}

/// `{detail, code}` com o código padrão do status (o wrapper do Express).
fn plain_error(status: StatusCode, detail: impl Into<String>) -> AuthRouteError {
    detail_error(status, node_code_for(status), detail)
}

/// Falha inesperada de um fluxo de auth: 500 sem vazar senha/hash no corpo.
fn unexpected_auth_error(err: AuthSessionError) -> AuthRouteError {
    tracing::warn!(error = %err, "falha inesperada no fluxo de auth");
    AuthRouteError::Api(ApiError::internal("Falha ao processar a autenticação."))
}

/// `Math.ceil(ms / 1000)` do Node.
fn retry_seconds(retry_after_ms: u64) -> u64 {
    retry_after_ms.div_ceil(1000)
}

/// IP do cliente como `getClientIp`: o socket do Axum é o proxy loopback, então
/// vale o primeiro item do `X-Forwarded-For`; sem ele, o próprio loopback.
fn client_ip(headers: &HeaderMap) -> String {
    headers
        .get("x-forwarded-for")
        .and_then(|value| value.to_str().ok())
        .and_then(|raw| raw.split(',').map(str::trim).find(|item| !item.is_empty()))
        .map(str::to_owned)
        .unwrap_or_else(|| "127.0.0.1".to_owned())
}

/// `req.secure || forwardedProto.includes('https')` do Express: fora dele a
/// informação de TLS vem só do `X-Forwarded-Proto`.
fn is_https(headers: &HeaderMap) -> bool {
    is_https_request(headers)
}

fn body_value(body: Option<Json<Value>>) -> Value {
    body.map(|Json(value)| value).unwrap_or(Value::Null)
}

/// `String(body?.key || '')`.
fn body_string(body: &Value, key: &str) -> String {
    match body.get(key) {
        Some(value) if js_truthy(value) => js_to_string(value),
        _ => String::new(),
    }
}

/// `String(body?.a || body?.b || ... || '')`.
fn body_string_first(body: &Value, keys: &[&str]) -> String {
    for key in keys {
        let value = body_string(body, key);
        if !value.is_empty() {
            return value;
        }
    }
    String::new()
}

/// `serverState.localSecurity?.enabled` lido do snapshot persistido por
/// `persistStateNamespace(store, 'local_security', ls)`. Tabela/linha ausente ou
/// JSON inválido = desabilitado, como o `?.` do Node sobre o objeto indefinido;
/// falha de leitura com a tabela presente fecha o acesso (503), nunca libera o
/// auto-login por engano.
async fn local_security_enabled(pool: Option<&SqlitePool>) -> Result<bool, AuthRouteError> {
    let Some(pool) = pool else {
        return Ok(false);
    };
    let payload: Option<String> = match sqlx::query_scalar(
        "SELECT payload_json FROM app_state_snapshots WHERE namespace = 'local_security'",
    )
    .fetch_optional(pool)
    .await
    {
        Ok(payload) => payload,
        // Banco sem a tabela de snapshots = nada configurado.
        Err(err) if err.to_string().contains("no such table") => None,
        Err(err) => {
            tracing::warn!(error = %err, "falha ao ler o estado de segurança local");
            return Err(AuthRouteError::Api(ApiError::internal(
                "Falha ao ler a segurança local.",
            )));
        }
    };
    let Some(payload) = payload else {
        return Ok(false);
    };
    let value: Value = serde_json::from_str(&payload).unwrap_or(Value::Null);
    Ok(value.get("enabled").is_some_and(js_truthy))
}

// ------------------------------------------------------------------ públicas

/// 1. `GET /auth/mode`.
async fn mode(headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let local_login_available = match headers.get(LOOPBACK_HEADER) {
        Some(value) => match value.to_str() {
            Ok("1") => true,
            Ok("0") => false,
            _ => {
                return Err(ApiError::bad_request(
                    "invalid_loopback_header",
                    format!("Header {LOOPBACK_HEADER} deve ser \"1\" ou \"0\"."),
                ))
            }
        },
        // Acesso direto ao Axum (sem proxy): o listener só existe em
        // loopback, então o socket é loopback por construção e a regra
        // restante é a do Express sobre o X-Forwarded-For.
        None => request_is_loopback(&headers),
    };
    let mode = match headers.get(DEPLOYMENT_MODE_HEADER) {
        Some(value) => match value.to_str() {
            Ok("local") => "local",
            Ok("server") => "server",
            _ => {
                return Err(ApiError::bad_request(
                    "invalid_deployment_mode_header",
                    format!("Header {DEPLOYMENT_MODE_HEADER} deve ser \"local\" ou \"server\"."),
                ))
            }
        },
        None => deployment_mode(),
    };
    Ok(Json(json!({
        "mode": mode,
        "local_login_available": local_login_available,
    })))
}

/// `getDeploymentMode()`: env em tempo de request, valor inválido → `local`.
fn deployment_mode() -> &'static str {
    match std::env::var("CALMON_DEPLOYMENT_MODE") {
        Ok(raw) => match raw.trim().to_ascii_lowercase().as_str() {
            "server" => "server",
            "local" | "" => "local",
            other => {
                tracing::warn!(
                    value = other,
                    "CALMON_DEPLOYMENT_MODE inválido; assumindo local"
                );
                "local"
            }
        },
        Err(_) => "local",
    }
}

fn is_loopback_ip(ip: &str) -> bool {
    let normalized = ip.trim().to_ascii_lowercase();
    if normalized == "::1" || normalized == "::ffff:127.0.0.1" {
        return true;
    }
    normalized.starts_with("127.")
}

/// Porta de `isBootstrapRequestFromLoopback` para o listener do Axum: o socket
/// é sempre loopback (o processo escuta só em 127.0.0.1), restando a regra do
/// `X-Forwarded-For` confiado quando o socket é proxy conhecido.
fn request_is_loopback(headers: &HeaderMap) -> bool {
    match headers.get("x-forwarded-for").and_then(|value| value.to_str().ok()) {
        Some(forwarded) => {
            let candidate = forwarded.split(',').next().unwrap_or("").trim();
            // XFF vazio não define o IP do cliente (getClientIp cai no socket).
            if candidate.is_empty() {
                return true;
            }
            is_loopback_ip(candidate)
        }
        None => true,
    }
}

/// 7. `GET /auth/profiles` (seletor público, sem credenciais).
async fn profiles(headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let users: Vec<AuthUserState> = required_json_header(
        &headers,
        AUTH_USERS_HEADER,
        "invalid_auth_users_header",
        MAX_AUTH_USERS_BYTES,
    )?;
    let profiles: Vec<(String, AuthProfileState)> = required_json_header(
        &headers,
        AUTH_PROFILES_HEADER,
        "invalid_auth_profiles_header",
        MAX_AUTH_PROFILES_BYTES,
    )?;
    let profiles: std::collections::HashMap<String, AuthProfileState> =
        profiles.into_iter().collect();

    let mut seen = std::collections::HashSet::new();
    let mut cards = Vec::new();
    for user in users {
        if !user.is_active || user.username.starts_with("fb_") {
            continue;
        }
        let profile = profiles.get(&user.username);
        let display_name = profile
            .and_then(|profile| map_truthy(&profile.display_name))
            .unwrap_or_else(|| user.display_name.clone());
        let assistant_name = profile
            .and_then(|profile| map_truthy(&profile.assistant_name))
            .unwrap_or_else(|| "Calmon IA".to_owned());
        let experience_mode = match profile.and_then(|profile| profile.experience_mode.as_ref()) {
            Some(Value::String(value)) if value == "simple" => "simple",
            _ => "engineering",
        };
        let avatar_icon = profile
            .and_then(|profile| map_truthy(&profile.avatar_icon))
            .unwrap_or_else(|| js_slice(&user.display_name, 1).to_uppercase());

        // Dedupe do Express: nome de exibição normalizado + papel.
        let key = format!("{}::{}", js_trim(&display_name).to_lowercase(), user.role);
        if !seen.insert(key) {
            continue;
        }
        cards.push(json!({
            "username": user.username,
            "display_name": display_name,
            "assistant_name": assistant_name,
            "experience_mode": experience_mode,
            "role": user.role,
            "avatar_icon": avatar_icon,
        }));
    }

    Ok(Json(json!({ "profiles": cards })))
}

// ------------------------------------------------------------------ sessão

/// 2. `GET /auth/me`.
async fn me(State(state): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    if crate::auth::session_credential(&headers).is_none() {
        return Err(ApiError::unauthorized("Não autenticado."));
    }
    let storage = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para autenticação.")
    })?;
    let Some(session) = lookup_session(storage, &headers).await? else {
        return Err(ApiError::unauthorized("Não autenticado."));
    };
    if !session.user_active {
        return Err(ApiError::unauthorized("Conta inativa."));
    }
    let role = session
        .user_role
        .clone()
        .unwrap_or_else(|| session.session_role.clone());
    let permissions = permissions_for_role(&role);
    Ok(Json(json!({
        "user_id": &session.username,
        "subject_id": &session.username,
        "username": &session.username,
        "display_name": session.display_name.unwrap_or_default(),
        "role": role,
        "kind": session.kind,
        "permissions": permissions,
        "must_change_password": session.must_change_password,
    })))
}

/// 12. `GET /auth/users` (admin).
async fn list_users(
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
) -> Result<Json<Value>, AuthRouteError> {
    if session.role != Role::Admin {
        return Err(role_denied("Apenas administradores podem gerir contas."));
    }
    let users: Vec<AuthUserState> = required_json_header(
        &headers,
        AUTH_USERS_HEADER,
        "invalid_auth_users_header",
        MAX_AUTH_USERS_BYTES,
    )?;
    let list: Vec<Value> = users
        .into_iter()
        .map(|user| {
            json!({
                "username": user.username,
                "display_name": user.display_name,
                "role": user.role,
                "is_active": user.is_active,
                "created_at": user.created_at,
            })
        })
        .collect();
    Ok(Json(json!({ "users": list })))
}

/// 21. `GET /user/profile`.
async fn get_profile(
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
) -> Result<Json<Value>, AuthRouteError> {
    let stored: Value = required_json_header(
        &headers,
        USER_PROFILE_HEADER,
        "invalid_user_profile_header",
        MAX_USER_PROFILE_BYTES,
    )?;
    if stored.is_null() {
        return Ok(Json(default_profile(&session)));
    }
    Ok(Json(stored))
}

/// Fallback do Express quando a Map não tem perfil para o usuário.
fn default_profile(session: &SessionUser) -> Value {
    let is_admin = session.role == Role::Admin;
    let mut out = Map::new();
    out.insert("displayName".to_owned(), Value::from(session.display_name.clone()));
    out.insert(
        "avatarIcon".to_owned(),
        Value::from(js_slice(&session.display_name, 1).to_uppercase()),
    );
    out.insert(
        "developerRole".to_owned(),
        Value::from(if is_admin {
            "Administrador"
        } else {
            "Uso Pessoal & Estudos"
        }),
    );
    out.insert("seniorityLevel".to_owned(), Value::from("senior"));
    out.insert("responseStyle".to_owned(), Value::from("detailed"));
    out.insert("customInstructions".to_owned(), Value::from(""));
    out.insert("assistantName".to_owned(), Value::from("Calmon IA"));
    out.insert("assistantGreeting".to_owned(), Value::from(""));
    out.insert(
        "experienceMode".to_owned(),
        Value::from(if is_admin { "engineering" } else { "simple" }),
    );
    Value::Object(out)
}

/// 23. `GET /learning/progress`.
async fn get_learning_progress(
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
) -> Result<Json<Value>, AuthRouteError> {
    let stored: Value = required_json_header(
        &headers,
        LEARNING_PROGRESS_HEADER,
        "invalid_learning_progress_header",
        MAX_LEARNING_PROGRESS_BYTES,
    )?;
    // `learningProgress.get(user) || {completed_modules: [], updated_at: nowIso()}`
    if !js_truthy(&stored) {
        return Ok(Json(json!({
            "completed_modules": [],
            "updated_at": now_iso(),
        })));
    }
    // O header é por usuário da sessão, mas um objeto de outro dono nunca é
    // servido: a chave username é reconferida quando presente.
    if let Some(username) = stored.get("username").and_then(Value::as_str) {
        if username != session.username {
            return Ok(Json(json!({
                "completed_modules": [],
                "updated_at": now_iso(),
            })));
        }
    }
    Ok(Json(stored))
}

// ------------------------------------------------------------------ escritas

/// 9. `POST /auth/firebase-session`: 501 estático, sem estado.
async fn firebase_session() -> AuthResponse {
    AuthResponse {
        status: StatusCode::NOT_IMPLEMENTED,
        body: json!({
            "detail": "Autenticação Firebase desabilitada: verificação server-side de ID token (firebase-admin verifyIdToken) não está configurada.",
            "code": "firebase_auth_disabled",
        }),
        cookies: Vec::new(),
    }
}

/// 429 dos handlers de login com a mensagem e o envelope do Express.
fn rate_limited(detail: String) -> AuthRouteError {
    plain_error(StatusCode::TOO_MANY_REQUESTS, detail)
}

/// 3. `POST /auth/password-login`.
async fn password_login(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<AuthResponse, AuthRouteError> {
    let decision = state
        .rate_limiter
        .check("auth/login", &client_ip(&headers), 10, 60_000);
    if !decision.allowed {
        return Err(rate_limited(format!(
            "Muitas tentativas de login. Tente novamente em {}s.",
            retry_seconds(decision.retry_after_ms)
        )));
    }
    let body = body_value(body);
    let username = js_trim(&body_string(&body, "username")).to_lowercase();
    let password = body_string(&body, "password");
    let is_https = is_https(&headers);
    run_auth_write(&state, move |manager| async move {
        let login = manager
            .login_with_password(&username, &password, is_https)
            .await
            .map_err(|err| match err {
                AuthSessionError::InvalidCredentials => plain_error(
                    StatusCode::UNAUTHORIZED,
                    "Utilizador ou palavra-passe inválidos.",
                ),
                other => unexpected_auth_error(other),
            })?;
        Ok(AuthResponse::ok(json!({
            "status": login.status,
            "user_id": login.user_id,
            "role": login.role.as_str(),
            "display_name": login.display_name,
            "session_token": login.session_token,
        }))
        .with_cookies(login.set_cookie))
    })
    .await
}

/// 4. `POST /auth/login`: token de administrador (`calmon_ADMIN_TOKEN`).
async fn admin_token_login(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<AuthResponse, AuthRouteError> {
    let decision = state
        .rate_limiter
        .check("auth/login", &client_ip(&headers), 10, 60_000);
    if !decision.allowed {
        return Err(rate_limited(format!(
            "Muitas tentativas de login. Tente novamente em {}s.",
            retry_seconds(decision.retry_after_ms)
        )));
    }
    let token = js_trim(&body_string(&body_value(body), "token")).to_owned();
    let is_https = is_https(&headers);
    run_auth_write(&state, move |manager| async move {
        let login = manager
            .login_with_admin_token(&token, is_https)
            .await
            .map_err(|err| match err {
                AuthSessionError::AdminTokenDisabled => detail_error(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "admin_token_disabled",
                    "Login por token de administrador desativado: configure calmon_ADMIN_TOKEN para habilitar.",
                ),
                AuthSessionError::InvalidAdminToken => {
                    plain_error(StatusCode::UNAUTHORIZED, "Token de administrador inválido.")
                }
                AuthSessionError::LocalAccountUnavailable => {
                    plain_error(StatusCode::SERVICE_UNAVAILABLE, "Conta local indisponível.")
                }
                other => unexpected_auth_error(other),
            })?;
        Ok(AuthResponse::ok(json!({
            "status": login.status,
            "user_id": login.user_id,
            "role": login.role.as_str(),
            "session_token": login.session_token,
        }))
        .with_cookies(login.set_cookie))
    })
    .await
}

/// Corpo de erro do `POST /auth/bootstrap/exchange` por motivo.
fn bootstrap_error(failure: BootstrapFailure) -> AuthRouteError {
    match failure {
        BootstrapFailure::Disabled => detail_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "bootstrap_token_disabled",
            "Bootstrap desativado: nenhum token configurado ou gerado.",
        ),
        BootstrapFailure::Expired => detail_error(
            StatusCode::UNAUTHORIZED,
            "bootstrap_token_invalid",
            "Token inicial expirado.",
        ),
        BootstrapFailure::Used => detail_error(
            StatusCode::UNAUTHORIZED,
            "bootstrap_token_invalid",
            "Token inicial já utilizado.",
        ),
        BootstrapFailure::Invalid => detail_error(
            StatusCode::UNAUTHORIZED,
            "bootstrap_token_invalid",
            "Token inicial inválido ou expirado.",
        ),
        BootstrapFailure::LoopbackRequired => detail_error(
            StatusCode::FORBIDDEN,
            "bootstrap_loopback_required",
            "O token inicial gerado automaticamente só pode ser usado a partir de loopback (127.0.0.1/::1).",
        ),
        BootstrapFailure::Consumed => detail_error(
            StatusCode::UNAUTHORIZED,
            "bootstrap_token_invalid",
            "Token inicial inválido, expirado ou já utilizado.",
        ),
    }
}

/// 5. `POST /auth/bootstrap/exchange`.
async fn bootstrap_exchange(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<AuthResponse, AuthRouteError> {
    let ip = client_ip(&headers);
    let decision = state
        .rate_limiter
        .check("auth/bootstrap", &ip, 5, 60_000);
    if !decision.allowed {
        return Err(rate_limited(format!(
            "Muitas tentativas de bootstrap. Tente novamente em {}s.",
            retry_seconds(decision.retry_after_ms)
        )));
    }
    let token = js_trim(&body_string(&body_value(body), "token")).to_owned();
    let is_https = is_https(&headers);
    run_auth_write(&state, move |manager| async move {
        // O listener do Axum só existe em loopback (proxy ou processo local).
        let login = manager
            .exchange_bootstrap_token(&token, "127.0.0.1", &ip, is_https)
            .await
            .map_err(|err| match err {
                AuthSessionError::Bootstrap(failure) => bootstrap_error(failure),
                other => unexpected_auth_error(other),
            })?;
        Ok(AuthResponse::ok(json!({
            "status": login.status,
            "user_id": login.user_id,
            "role": login.role.as_str(),
            "session_token": login.session_token,
        }))
        .with_cookies(login.set_cookie))
    })
    .await
}

/// 6. `POST /auth/local`: auto-login do admin apenas em loopback.
async fn local_login(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<AuthResponse, AuthRouteError> {
    let decision = state
        .rate_limiter
        .check("auth/local", &client_ip(&headers), 10, 60_000);
    if !decision.allowed {
        return Err(rate_limited(format!(
            "Muitas tentativas. Tente novamente em {}s.",
            retry_seconds(decision.retry_after_ms)
        )));
    }
    if !request_is_loopback(&headers) {
        return Err(plain_error(
            StatusCode::FORBIDDEN,
            "Acesso local disponível apenas em localhost.",
        ));
    }
    let is_https = is_https(&headers);
    run_auth_write(&state, move |manager| async move {
        if local_security_enabled(manager.store().map(SqliteAuthRepository::pool)).await? {
            return Err(detail_error(
                StatusCode::FORBIDDEN,
                "local_security_enabled",
                "Segurança local habilitada. Use o desbloqueio.",
            ));
        }
        let admin = manager
            .user("admin")
            .filter(|user| user.is_active)
            .ok_or_else(|| {
                plain_error(StatusCode::SERVICE_UNAVAILABLE, "Conta local indisponível.")
            })?;
        let created = manager.create_session_for_user(&admin, is_https).await;
        Ok(AuthResponse::ok(json!({
            "status": "authenticated",
            "user_id": admin.username,
            "role": admin.role.as_str(),
            "session_token": created.session.session_id,
        }))
        .with_cookies(created.set_cookie))
    })
    .await
}

/// 10. `POST /auth/logout`: sem `requireAuth`; sempre limpa os cookies.
async fn logout(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<AuthResponse, AuthRouteError> {
    let is_https = is_https(&headers);
    let session_id = crate::auth::session_credential(&headers);
    run_auth_write(&state, move |manager| async move {
        let cookies = manager.logout(session_id.as_deref(), is_https).await;
        Ok(AuthResponse::ok(json!({ "status": "logged_out" })).with_cookies(cookies))
    })
    .await
}

/// Erros do `POST /auth/change-password` na ordem/forma do Node.
fn change_password_error(err: AuthSessionError) -> AuthRouteError {
    match err {
        e @ AuthSessionError::NewPasswordTooShort => {
            plain_error(StatusCode::BAD_REQUEST, e.to_string())
        }
        e @ AuthSessionError::CurrentPasswordRequired => {
            detail_error(StatusCode::BAD_REQUEST, "current_password_required", e.to_string())
        }
        e @ AuthSessionError::InvalidCurrentPassword => detail_error(
            StatusCode::UNAUTHORIZED,
            "invalid_current_password",
            e.to_string(),
        ),
        e @ AuthSessionError::PasswordUnchanged => {
            detail_error(StatusCode::BAD_REQUEST, "password_unchanged", e.to_string())
        }
        AuthSessionError::NotAuthenticated => plain_error(
            StatusCode::UNAUTHORIZED,
            "Sessão não autenticada. Faça login para continuar.",
        ),
        other => unexpected_auth_error(other),
    }
}

/// 11. `POST /auth/change-password`.
async fn change_password(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<AuthResponse, AuthRouteError> {
    let body = body_value(body);
    let current = body_string_first(
        &body,
        &["current_password", "currentPassword", "old_password"],
    );
    let new = body_string_first(&body, &["new_password", "password"]);
    run_auth_write(&state, move |manager| async move {
        manager
            .change_password(&session, &current, &new)
            .await
            .map_err(change_password_error)?;
        Ok(AuthResponse::ok(json!({ "status": "updated" })))
    })
    .await
}

/// 13. `POST /auth/users` (admin).
async fn create_user(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<AuthResponse, AuthRouteError> {
    if session.role != Role::Admin {
        return Err(plain_error(
            StatusCode::FORBIDDEN,
            "Apenas administradores podem criar contas.",
        ));
    }
    let body = body_value(body);
    let username = js_trim(&body_string(&body, "username")).to_lowercase();
    let display_name = js_trim(&body_string(&body, "display_name")).to_owned();
    let password = body_string(&body, "password");
    let role_raw = body_string(&body, "role");
    let role = if role_raw.is_empty() {
        Role::Developer
    } else {
        Role::from_db(&role_raw).ok_or_else(|| {
            plain_error(
                StatusCode::BAD_REQUEST,
                "Papel inválido: use admin, developer ou auditor.",
            )
        })?
    };
    run_auth_write(&state, move |manager| async move {
        let user = manager
            .create_user(&session, &username, &display_name, &password, role)
            .await
            .map_err(|err| match err {
                e @ AuthSessionError::AdminOnly(_) => {
                    plain_error(StatusCode::FORBIDDEN, e.to_string())
                }
                e @ AuthSessionError::InvalidUserFields => {
                    plain_error(StatusCode::BAD_REQUEST, e.to_string())
                }
                e @ AuthSessionError::UserExists(_) => {
                    plain_error(StatusCode::CONFLICT, e.to_string())
                }
                other => unexpected_auth_error(other),
            })?;
        Ok(AuthResponse::created(json!({
            "status": "created",
            "username": user.username,
        })))
    })
    .await
}

/// 14. `PUT /auth/users/:username/password` (admin).
async fn reset_user_password(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(username): Path<String>,
    body: Option<Json<Value>>,
) -> Result<AuthResponse, AuthRouteError> {
    if session.role != Role::Admin {
        return Err(plain_error(
            StatusCode::FORBIDDEN,
            "Apenas administradores podem redefinir senhas.",
        ));
    }
    let password = body_string(&body_value(body), "password");
    run_auth_write(&state, move |manager| async move {
        manager
            .reset_user_password(&session, &username, &password)
            .await
            .map_err(|err| match err {
                e @ AuthSessionError::AdminOnly(_) => {
                    plain_error(StatusCode::FORBIDDEN, e.to_string())
                }
                e @ AuthSessionError::UserNotFound => {
                    plain_error(StatusCode::NOT_FOUND, e.to_string())
                }
                e @ AuthSessionError::PasswordTooShort => {
                    plain_error(StatusCode::BAD_REQUEST, e.to_string())
                }
                other => unexpected_auth_error(other),
            })?;
        Ok(AuthResponse::ok(json!({ "status": "password_updated" })))
    })
    .await
}

/// 15. `PATCH /auth/users/:username/status` (admin).
async fn set_user_status(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(username): Path<String>,
    body: Option<Json<Value>>,
) -> Result<AuthResponse, AuthRouteError> {
    if session.role != Role::Admin {
        return Err(plain_error(
            StatusCode::FORBIDDEN,
            "Apenas administradores podem alterar estados de contas.",
        ));
    }
    let body = body_value(body);
    // `Boolean(req.body?.is_active)`: ausente = false.
    let is_active = body.get("is_active").is_some_and(js_truthy);
    run_auth_write(&state, move |manager| async move {
        let target = manager
            .set_user_active(&session, &username, is_active)
            .await
            .map_err(|err| match err {
                e @ AuthSessionError::AdminOnly(_) => {
                    plain_error(StatusCode::FORBIDDEN, e.to_string())
                }
                e @ AuthSessionError::UserNotFound => {
                    plain_error(StatusCode::NOT_FOUND, e.to_string())
                }
                e @ AuthSessionError::CannotDeactivateSelf => {
                    plain_error(StatusCode::BAD_REQUEST, e.to_string())
                }
                other => unexpected_auth_error(other),
            })?;
        Ok(AuthResponse::ok(json!({
            "status": "updated",
            "is_active": target.is_active,
        })))
    })
    .await
}

/// 16. `POST /mobile/pair`: token efêmero de dispositivo (nada é persistido).
async fn mobile_pair(
    Extension(_session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> AuthResponse {
    let body = body_value(body);
    let raw = body_string(&body, "device_name");
    let raw = if raw.is_empty() {
        "Meu Android".to_owned()
    } else {
        raw
    };
    let device_name = js_trim(&raw).to_owned();
    let device_token = format!("jrv_dev_{}", OsIdSource.random_hex(20));
    let proto = headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned)
        .unwrap_or_else(|| "http".to_owned());
    let host = headers
        .get("host")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    let origin = format!("{proto}://{host}");
    let pairing_payload = json!({
        "hub": "calmon-hub",
        "v": "3.0.1",
        "url": &origin,
        "token": &device_token,
        "device_name": &device_name,
    })
    .to_string();
    AuthResponse::ok(json!({
        "device_name": device_name,
        "device_token": device_token,
        "server_url": origin,
        "pairing_payload": pairing_payload,
    }))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use sqlx::Row;
    use tower::ServiceExt;

    use crate::auth::test_support::{fixture, Fixture, FixtureBuilder};
    use crate::control_plane::password_hash::{hash_password, STORED_SEPARATOR};
    use crate::writer::DomainWriter;
    use crate::{build_app, state::AppState};
    use calmon_storage::WriterCoordinator;

    use super::{iso_from_ms, run_auth_write, AuthRouteError};

    const SESSION: &str = "sess-ana";
    const AUDITOR: &str = "sess-carla";
    const ADMIN_PASSWORD: &str = "AdminSenha@2026!";

    struct Reply {
        status: StatusCode,
        json: Value,
        set_cookie: Vec<String>,
    }

    async fn send_full(
        state: AppState,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
        body: Option<&str>,
    ) -> Reply {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let body = match body {
            Some(text) => Body::from(text.to_owned()),
            None => Body::empty(),
        };
        let response = build_app(state)
            .oneshot(builder.body(body).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let set_cookie = response
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .map(|value| value.to_str().unwrap().to_owned())
            .collect();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        Reply {
            status,
            json: serde_json::from_slice(&body).unwrap_or(Value::Null),
            set_cookie,
        }
    }

    async fn send(
        state: AppState,
        uri: &str,
        headers: &[(&str, &str)],
    ) -> Reply {
        send_full(state, Method::GET, uri, headers, None).await
    }

    async fn app() -> (AppState, Fixture) {
        let fixture = fixture().await;
        let state = AppState::new("4.3.0").with_storage(fixture.db.clone());
        (state, fixture)
    }

    /// Banco gravável com credenciais reais (scrypt) para a ana admin, uma
    /// segunda sessão dela (revogada na troca de senha) e um escritor de lease
    /// `auth` apontando para o mesmo arquivo.
    async fn writable_app_with(
        local_security: Option<&str>,
    ) -> (AppState, Fixture, tempfile::TempDir) {
        let builder = FixtureBuilder::new().await;
        let stored = hash_password(ADMIN_PASSWORD).unwrap();
        let (salt, hash) = stored.split_once(STORED_SEPARATOR).unwrap();
        sqlx::query("UPDATE auth_users SET salt = ?1, password_hash = ?2 WHERE username = 'ana'")
            .bind(salt)
            .bind(hash)
            .execute(builder.pool())
            .await
            .unwrap();
        let now = crate::auth::now_ms();
        sqlx::query(
            "INSERT INTO auth_sessions (session_id, username, role, kind, created_at, expires_at)
             VALUES ('sess-ana-2', 'ana', 'admin', 'human', ?1, ?2)",
        )
        .bind(now - 10)
        .bind(now + 60_000)
        .execute(builder.pool())
        .await
        .unwrap();
        sqlx::query(
            "CREATE TABLE IF NOT EXISTS app_state_snapshots (
                namespace TEXT PRIMARY KEY,
                payload_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
             )",
        )
        .execute(builder.pool())
        .await
        .unwrap();
        if let Some(payload) = local_security {
            sqlx::query(
                "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
                 VALUES ('local_security', ?1, '2026-01-01T00:00:00.000Z')",
            )
            .bind(payload)
            .execute(builder.pool())
            .await
            .unwrap();
        }
        let fixture = builder.finish().await;
        let state = AppState::new("4.3.0").with_storage(fixture.db.clone());
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = DomainWriter::new(
            "auth",
            fixture.db.path(),
            Arc::new(WriterCoordinator::new(lease_dir.path())),
            Duration::from_millis(2_000),
        );
        (
            state.with_auth_writer(Arc::new(writer)),
            fixture,
            lease_dir,
        )
    }

    async fn writable_app() -> (AppState, Fixture, tempfile::TempDir) {
        writable_app_with(None).await
    }

    fn json_body_headers(session: Option<&'static str>) -> Vec<(&'static str, &'static str)> {
        let mut headers = vec![("content-type", "application/json")];
        if let Some(session) = session {
            headers.push(("x-calmon-session", session));
        }
        headers
    }

    fn users_header() -> String {
        json!([
            {"username": "admin", "display_name": "Administrador", "role": "admin", "is_active": true, "created_at": "2026-01-01T00:00:00.000Z"},
            {"username": "ana", "display_name": "Ana", "role": "admin", "is_active": true, "created_at": "2026-01-02T00:00:00.000Z"},
            {"username": "beto", "display_name": "Beto", "role": "developer", "is_active": false, "created_at": "2026-01-03T00:00:00.000Z"},
            {"username": "fb_google", "display_name": "Firebase", "role": "developer", "is_active": true, "created_at": "2026-01-04T00:00:00.000Z"}
        ])
        .to_string()
    }

    fn profiles_header() -> String {
        json!([
            ["admin", {"displayName": "Administrador", "assistantName": "Calmon IA", "experienceMode": "engineering", "avatarIcon": "J"}],
            ["ana", {"displayName": "Ana", "assistantName": "Ana IA", "experienceMode": "simple", "avatarIcon": ""}],
            ["beto", {"displayName": "Beto", "assistantName": "Beto IA", "experienceMode": "simple", "avatarIcon": "B"}]
        ])
        .to_string()
    }

    #[tokio::test]
    async fn auth_mode_usa_header_de_loopback_do_proxy() {
        let (state, _fixture) = app().await;
        let reply = send(
            state,
            "/api/v1/auth/mode",
            &[("X-Calmon-Loopback", "1")],
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(
            reply.json,
            json!({"mode": "local", "local_login_available": true})
        );
    }

    #[tokio::test]
    async fn auth_mode_sem_proxy_usa_a_conexao_real() {
        let (state, _fixture) = app().await;
        // Sem proxy o listener do Axum só existe em loopback: a origem é local.
        let reply = send(state, "/api/v1/auth/mode", &[]).await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json["local_login_available"], true);
    }

    #[tokio::test]
    async fn auth_mode_com_xff_nao_loopback_nao_disponibiliza_login_local() {
        let (state, _fixture) = app().await;
        let reply = send(
            state,
            "/api/v1/auth/mode",
            &[("X-Forwarded-For", "203.0.113.10")],
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json["local_login_available"], false);
    }

    #[tokio::test]
    async fn auth_mode_prefere_o_header_de_modo_do_proxy() {
        let (state, _fixture) = app().await;
        let reply = send(
            state,
            "/api/v1/auth/mode",
            &[
                ("X-Calmon-Loopback", "1"),
                ("X-Calmon-Deployment-Mode", "server"),
            ],
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(
            reply.json,
            json!({"mode": "server", "local_login_available": true})
        );
    }

    #[tokio::test]
    async fn auth_mode_com_header_invalido_responde_400() {
        let (state, _fixture) = app().await;
        let reply = send(state, "/api/v1/auth/mode", &[("X-Calmon-Loopback", "talvez")]).await;
        assert_eq!(reply.status, StatusCode::BAD_REQUEST);
        assert_eq!(reply.json["code"], "invalid_loopback_header");
    }

    #[tokio::test]
    async fn auth_me_sem_sessao_responde_o_corpo_do_express() {
        let (state, _fixture) = app().await;
        let reply = send(state, "/api/v1/auth/me", &[]).await;
        assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
        assert_eq!(
            reply.json,
            json!({"detail": "Não autenticado.", "code": "unauthorized"})
        );
    }

    #[tokio::test]
    async fn auth_me_devolve_usuario_kind_e_permissoes() {
        let (state, _fixture) = app().await;
        let reply = send(
            state,
            "/api/v1/auth/me",
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(
            reply.json,
            json!({
                "user_id": "ana",
                "subject_id": "ana",
                "username": "ana",
                "display_name": "ana",
                "role": "admin",
                "kind": "human",
                "permissions": ["*"],
                "must_change_password": false,
            })
        );
    }

    #[tokio::test]
    async fn auth_me_com_troca_de_senha_pendente_responde_200() {
        let (state, _fixture) = app().await;
        let reply = send(
            state,
            "/api/v1/auth/me",
            &[("x-calmon-session", "sess-dora-troca")],
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json["username"], "dora");
        assert_eq!(reply.json["must_change_password"], true);
        assert!(reply.json["permissions"].as_array().unwrap().contains(&json!("profile:read")));
    }

    #[tokio::test]
    async fn auth_me_de_conta_inativa_responde_conta_inativa() {
        let (state, _fixture) = app().await;
        let reply = send(
            state,
            "/api/v1/auth/me",
            &[("x-calmon-session", "sess-beto-inativo")],
        )
        .await;
        assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
        assert_eq!(
            reply.json,
            json!({"detail": "Conta inativa.", "code": "unauthorized"})
        );
    }

    #[tokio::test]
    async fn auth_me_sessao_expirada_responde_nao_autenticado() {
        let (state, _fixture) = app().await;
        let reply = send(
            state,
            "/api/v1/auth/me",
            &[("x-calmon-session", "sess-ana-expirada")],
        )
        .await;
        assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
        assert_eq!(reply.json["detail"], "Não autenticado.");
    }

    #[tokio::test]
    async fn auth_profiles_filtra_inativos_e_firebase_e_deduplica() {
        let (state, _fixture) = app().await;
        let users = users_header().to_string();
        let profiles = profiles_header();
        let reply = send(
            state,
            "/api/v1/auth/profiles",
            &[
                ("X-Calmon-Auth-Users", &users),
                ("X-Calmon-Auth-Profiles", &profiles),
            ],
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(
            reply.json,
            json!({"profiles": [
                {"username": "admin", "display_name": "Administrador", "assistant_name": "Calmon IA", "experience_mode": "engineering", "role": "admin", "avatar_icon": "J"},
                {"username": "ana", "display_name": "Ana", "assistant_name": "Ana IA", "experience_mode": "simple", "role": "admin", "avatar_icon": "A"}
            ]})
        );
    }

    #[tokio::test]
    async fn auth_profiles_sem_estado_responde_503() {
        let (state, _fixture) = app().await;
        let reply = send(state, "/api/v1/auth/profiles", &[]).await;
        assert_eq!(reply.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(reply.json["code"], "service_unavailable");
    }

    #[tokio::test]
    async fn auth_users_exige_admin() {
        let (state, _fixture) = app().await;
        let users = users_header().to_string();
        let reply = send(
            state,
            "/api/v1/auth/users",
            &[("x-calmon-session", AUDITOR), ("X-Calmon-Auth-Users", &users)],
        )
        .await;
        assert_eq!(reply.status, StatusCode::FORBIDDEN);
        assert_eq!(
            reply.json,
            json!({"detail": "Apenas administradores podem gerir contas.", "code": "forbidden"})
        );
    }

    #[tokio::test]
    async fn auth_users_lista_o_estado_do_node() {
        let (state, _fixture) = app().await;
        let users = users_header();
        let reply = send(
            state,
            "/api/v1/auth/users",
            &[("x-calmon-session", SESSION), ("X-Calmon-Auth-Users", &users)],
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json["users"].as_array().unwrap().len(), 4);
        assert_eq!(reply.json["users"][1]["username"], "ana");
        assert_eq!(reply.json["users"][1]["created_at"], "2026-01-02T00:00:00.000Z");
    }

    #[tokio::test]
    async fn user_profile_ecoa_o_perfil_da_memoria() {
        let (state, _fixture) = app().await;
        let profile = r#"{"displayName":"Ana","assistantName":"Ana IA","experienceMode":"simple"}"#;
        let reply = send(
            state,
            "/api/v1/user/profile",
            &[("x-calmon-session", SESSION), ("X-Calmon-User-Profile", profile)],
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(
            reply.json,
            json!({"displayName": "Ana", "assistantName": "Ana IA", "experienceMode": "simple"})
        );
    }

    #[tokio::test]
    async fn user_profile_sem_entrada_usa_o_default_do_express() {
        let (state, _fixture) = app().await;
        let reply = send(
            state,
            "/api/v1/user/profile",
            &[("x-calmon-session", SESSION), ("X-Calmon-User-Profile", "null")],
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(
            reply.json,
            json!({
                "displayName": "ana",
                "avatarIcon": "A",
                "developerRole": "Administrador",
                "seniorityLevel": "senior",
                "responseStyle": "detailed",
                "customInstructions": "",
                "assistantName": "Calmon IA",
                "assistantGreeting": "",
                "experienceMode": "engineering",
            })
        );
    }

    #[tokio::test]
    async fn learning_progress_sem_entrada_usa_o_default() {
        let (state, _fixture) = app().await;
        let reply = send(
            state,
            "/api/v1/learning/progress",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Learning-Progress", "null"),
            ],
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json["completed_modules"], json!([]));
        assert!(reply.json["updated_at"].as_str().unwrap().ends_with('Z'));
    }

    #[tokio::test]
    async fn learning_progress_ecoa_a_entrada() {
        let (state, _fixture) = app().await;
        let entry = r#"{"completed_modules":["m1","m2"],"updated_at":"2026-01-01T00:00:00.000Z"}"#;
        let reply = send(
            state,
            "/api/v1/learning/progress",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Learning-Progress", entry),
            ],
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(
            reply.json,
            json!({"completed_modules": ["m1", "m2"], "updated_at": "2026-01-01T00:00:00.000Z"})
        );
    }

    #[tokio::test]
    async fn learning_progress_nao_serve_entrada_de_outro_usuario() {
        let (state, _fixture) = app().await;
        let entry = r#"{"username":"carla","completed_modules":["m1"],"updated_at":"2026-01-01T00:00:00.000Z"}"#;
        let reply = send(
            state,
            "/api/v1/learning/progress",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Learning-Progress", entry),
            ],
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json["completed_modules"], json!([]));
    }

    // ---------- escritas sob lease (`auth`) ----------

    #[tokio::test]
    async fn login_por_senha_correto_emite_cookies_e_persiste_sessao() {
        let (state, fixture, _lease) = writable_app().await;
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/auth/password-login",
            &json_body_headers(None),
            Some(r#"{"username":" ANA ","password":"AdminSenha@2026!"}"#),
        )
        .await;

        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json["status"], "authenticated");
        assert_eq!(reply.json["user_id"], "ana");
        assert_eq!(reply.json["role"], "admin");
        assert_eq!(reply.json["display_name"], "ana");
        let token = reply.json["session_token"].as_str().unwrap();
        assert_eq!(reply.set_cookie.len(), 2);
        assert_eq!(
            reply.set_cookie[0],
            format!("calmon_session={token}; Path=/; HttpOnly; Max-Age=86400; SameSite=Lax")
        );
        assert!(reply.set_cookie[1].starts_with("calmon_csrf="));

        let rows = fixture
            .db
            .fetch_all(
                "SELECT username FROM auth_sessions WHERE session_id = ?1",
                &[calmon_storage::Param::Text(token.to_owned())],
            )
            .await
            .unwrap();
        assert_eq!(rows.len(), 1);
    }

    #[tokio::test]
    async fn login_por_senha_errado_responde_401_do_express() {
        let (state, _fixture, _lease) = writable_app().await;
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/auth/password-login",
            &json_body_headers(None),
            Some(r#"{"username":"ana","password":"senha-errada"}"#),
        )
        .await;

        assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
        assert_eq!(
            reply.json,
            json!({"detail": "Utilizador ou palavra-passe inválidos.", "code": "unauthorized"})
        );
        assert!(reply.set_cookie.is_empty());
    }

    #[tokio::test]
    async fn login_acima_do_limite_responde_429_do_express() {
        let (state, _fixture, _lease) = writable_app().await;
        // Esgota o bucket compartilhado de `auth/login` sem pagar 10 logins.
        for _ in 0..10 {
            state
                .rate_limiter
                .check("auth/login", "127.0.0.1", 10, 60_000);
        }
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/auth/password-login",
            &json_body_headers(None),
            Some(r#"{"username":"ana","password":"x"}"#),
        )
        .await;

        assert_eq!(reply.status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(reply.json["code"], "rate_limited");
        assert!(reply.json["detail"]
            .as_str()
            .unwrap()
            .starts_with("Muitas tentativas de login."));
    }

    #[tokio::test]
    async fn logout_apaga_a_sessao_e_limpa_os_cookies() {
        let (state, fixture, _lease) = writable_app().await;
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/auth/logout",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;

        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json, json!({"status": "logged_out"}));
        assert_eq!(
            reply.set_cookie,
            vec![
                "calmon_session=; Path=/; HttpOnly; Max-Age=0; SameSite=Lax".to_owned(),
                "calmon_csrf=; Path=/; Max-Age=0; SameSite=Lax".to_owned(),
            ]
        );
        let rows = fixture
            .db
            .fetch_all("SELECT session_id FROM auth_sessions WHERE session_id = 'sess-ana'", &[])
            .await
            .unwrap();
        assert!(rows.is_empty());
    }

    #[tokio::test]
    async fn troca_de_senha_atualiza_credenciais_e_revoga_outras_sessoes() {
        let (state, fixture, _lease) = writable_app().await;
        let reply = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/change-password",
            &json_body_headers(Some(SESSION)),
            Some(
                r#"{"current_password":"AdminSenha@2026!","new_password":"NovaSenha@2026!Ok"}"#,
            ),
        )
        .await;

        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json, json!({"status": "updated"}));
        // A sessão que trocou a senha fica; as demais do usuário saem.
        for (session_id, expected) in [("sess-ana", 1), ("sess-ana-2", 0)] {
            let rows = fixture
                .db
                .fetch_all(
                    "SELECT session_id FROM auth_sessions WHERE session_id = ?1",
                    &[calmon_storage::Param::Text(session_id.to_owned())],
                )
                .await
                .unwrap();
            assert_eq!(rows.len(), expected, "{session_id}");
        }

        let old = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/password-login",
            &json_body_headers(None),
            Some(r#"{"username":"ana","password":"AdminSenha@2026!"}"#),
        )
        .await;
        assert_eq!(old.status, StatusCode::UNAUTHORIZED);

        let new = send_full(
            state,
            Method::POST,
            "/api/v1/auth/password-login",
            &json_body_headers(None),
            Some(r#"{"username":"ana","password":"NovaSenha@2026!Ok"}"#),
        )
        .await;
        assert_eq!(new.status, StatusCode::OK);
    }

    #[tokio::test]
    async fn troca_de_senha_curta_responde_400() {
        let (state, _fixture, _lease) = writable_app().await;
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/auth/change-password",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"current_password":"AdminSenha@2026!","new_password":"curta"}"#),
        )
        .await;

        assert_eq!(reply.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            reply.json,
            json!({
                "detail": "A nova palavra-passe deve ter pelo menos 12 caracteres.",
                "code": "api_error",
            })
        );
    }

    #[tokio::test]
    async fn admin_cria_redefine_e_desativa_contas() {
        let (state, fixture, _lease) = writable_app().await;
        let created = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/users",
            &json_body_headers(Some(SESSION)),
            Some(
                r#"{"username":"Zara","display_name":"Zara","password":"ZaraSenha@2026!","role":"developer"}"#,
            ),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        assert_eq!(created.json, json!({"status": "created", "username": "zara"}));

        let duplicated = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/users",
            &json_body_headers(Some(SESSION)),
            Some(
                r#"{"username":"zara","display_name":"Zara","password":"ZaraSenha@2026!"}"#,
            ),
        )
        .await;
        assert_eq!(duplicated.status, StatusCode::CONFLICT);
        assert_eq!(
            duplicated.json,
            json!({"detail": "O utilizador @zara já existe.", "code": "api_error"})
        );

        let reset = send_full(
            state.clone(),
            Method::PUT,
            "/api/v1/auth/users/zara/password",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"password":"OutraSenha@2026!"}"#),
        )
        .await;
        assert_eq!(reset.status, StatusCode::OK);
        assert_eq!(reset.json, json!({"status": "password_updated"}));

        let status = send_full(
            state.clone(),
            Method::PATCH,
            "/api/v1/auth/users/zara/status",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"is_active":false}"#),
        )
        .await;
        assert_eq!(status.status, StatusCode::OK);
        assert_eq!(status.json, json!({"status": "updated", "is_active": false}));

        let rows = fixture
            .db
            .fetch_all(
                "SELECT is_active FROM auth_users WHERE username = 'zara'",
                &[],
            )
            .await
            .unwrap();
        assert_eq!(
            rows[0].get::<i64, _>("is_active"),
            0,
            "o status precisa ser persistido"
        );

        // Não é possível desativar a própria conta.
        let own = send_full(
            state,
            Method::PATCH,
            "/api/v1/auth/users/ana/status",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"is_active":false}"#),
        )
        .await;
        assert_eq!(own.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            own.json,
            json!({"detail": "Não é possível desativar a própria conta ativa.", "code": "api_error"})
        );
    }

    #[tokio::test]
    async fn contas_admin_recusam_nao_admin_e_validam_campos() {
        let (state, _fixture, _lease) = writable_app().await;
        let denied = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/users",
            &json_body_headers(Some(AUDITOR)),
            Some(r#"{"username":"x","display_name":"X","password":"XSenha@2026!Ok"}"#),
        )
        .await;
        assert_eq!(denied.status, StatusCode::FORBIDDEN);
        assert_eq!(
            denied.json,
            json!({"detail": "Apenas administradores podem criar contas.", "code": "forbidden"})
        );

        let invalid = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/users",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"username":"curto","display_name":"Curto","password":"123"}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            invalid.json,
            json!({
                "detail": "Preencha utilizador, nome apresentado e senha (mínimo 12 caracteres).",
                "code": "api_error",
            })
        );

        let missing = send_full(
            state,
            Method::PUT,
            "/api/v1/auth/users/ninguem/password",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"password":"OutraSenha@2026!"}"#),
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json,
            json!({"detail": "Utilizador não encontrado.", "code": "not_found"})
        );
    }

    #[tokio::test]
    async fn escritas_protegidas_sem_sessao_respondem_401() {
        let (state, _fixture, _lease) = writable_app().await;
        for (method, uri) in [
            (Method::POST, "/api/v1/auth/users"),
            (Method::PUT, "/api/v1/auth/users/zara/password"),
            (Method::PATCH, "/api/v1/auth/users/zara/status"),
            (Method::POST, "/api/v1/auth/change-password"),
        ] {
            let reply = send_full(
                state.clone(),
                method.clone(),
                uri,
                &[("content-type", "application/json")],
                Some("{}"),
            )
            .await;
            assert_eq!(reply.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(reply.json["code"], "unauthorized", "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn escrita_por_cookie_sem_csrf_responde_403() {
        let (state, _fixture, _lease) = writable_app().await;
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/auth/change-password",
            &[
                ("cookie", "calmon_session=sess-ana; calmon_csrf=token"),
                ("content-type", "application/json"),
            ],
            Some("{}"),
        )
        .await;

        assert_eq!(reply.status, StatusCode::FORBIDDEN);
        assert_eq!(
            reply.json,
            json!({
                "detail": "Requisição bloqueada pela verificação de origem da sessão.",
                "code": "forbidden",
            })
        );
    }

    #[tokio::test]
    async fn escrita_de_auth_sem_escritor_responde_503() {
        let (state, _fixture) = app().await;
        let error = run_auth_write(&state, |_manager| async { Ok::<_, AuthRouteError>(()) })
            .await
            .unwrap_err();
        match error {
            AuthRouteError::Api(api) => {
                assert_eq!(api.status, StatusCode::SERVICE_UNAVAILABLE);
                assert_eq!(api.code, "service_unavailable");
                assert!(api.detail.contains("CALMON_RUST_WRITES=auth"));
            }
            _ => panic!("esperado erro de API"),
        }
    }

    #[tokio::test]
    async fn sem_escritor_as_rotas_de_escrita_nao_sao_expostas() {
        let (state, _fixture) = app().await;
        let reply = send_full(state, Method::POST, "/api/v1/auth/logout", &[], None).await;
        assert_eq!(reply.status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn firebase_session_responde_501_estatico() {
        let (state, _fixture) = app().await;
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/auth/firebase-session",
            &[],
            None,
        )
        .await;

        assert_eq!(reply.status, StatusCode::NOT_IMPLEMENTED);
        assert_eq!(
            reply.json,
            json!({
                "detail": "Autenticação Firebase desabilitada: verificação server-side de ID token (firebase-admin verifyIdToken) não está configurada.",
                "code": "firebase_auth_disabled",
            })
        );
    }

    #[tokio::test]
    async fn login_local_cria_sessao_do_admin_em_loopback() {
        let (state, _fixture, _lease) = writable_app().await;
        let reply = send_full(state, Method::POST, "/api/v1/auth/local", &[], None).await;

        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json["status"], "authenticated");
        assert_eq!(reply.json["user_id"], "admin");
        assert_eq!(reply.json["role"], "admin");
        assert!(reply.json["session_token"].is_string());
        assert_eq!(reply.set_cookie.len(), 2);
    }

    #[tokio::test]
    async fn login_local_com_seguranca_local_habilitada_responde_403() {
        let (state, _fixture, _lease) =
            writable_app_with(Some(r#"{"enabled":true,"method":"password"}"#)).await;
        let reply = send_full(state, Method::POST, "/api/v1/auth/local", &[], None).await;

        assert_eq!(reply.status, StatusCode::FORBIDDEN);
        assert_eq!(
            reply.json,
            json!({
                "detail": "Segurança local habilitada. Use o desbloqueio.",
                "code": "local_security_enabled",
            })
        );
        assert!(reply.set_cookie.is_empty());
    }

    #[tokio::test]
    async fn login_local_fora_de_loopback_responde_403() {
        let (state, _fixture, _lease) = writable_app().await;
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/auth/local",
            &[("x-forwarded-for", "203.0.113.10")],
            None,
        )
        .await;

        assert_eq!(reply.status, StatusCode::FORBIDDEN);
        assert_eq!(
            reply.json,
            json!({"detail": "Acesso local disponível apenas em localhost.", "code": "forbidden"})
        );
    }

    #[tokio::test]
    async fn mobile_pair_devolve_payload_com_origem_dos_headers() {
        let (state, _fixture) = app().await;
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/mobile/pair",
            &[
                ("x-calmon-session", SESSION),
                ("x-forwarded-proto", "https"),
                ("host", "calmon.example:8443"),
                ("content-type", "application/json"),
            ],
            Some(r#"{"device_name":"Pixel"}"#),
        )
        .await;

        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json["device_name"], "Pixel");
        assert_eq!(reply.json["server_url"], "https://calmon.example:8443");
        let token = reply.json["device_token"].as_str().unwrap();
        assert!(token.starts_with("jrv_dev_"));
        let payload: Value =
            serde_json::from_str(reply.json["pairing_payload"].as_str().unwrap()).unwrap();
        assert_eq!(payload["hub"], "calmon-hub");
        assert_eq!(payload["url"], "https://calmon.example:8443");
        assert_eq!(payload["token"], token);
        assert_eq!(payload["device_name"], "Pixel");
    }

    #[test]
    fn iso_from_ms_reproduz_to_iso_string() {
        assert_eq!(iso_from_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_from_ms(1_766_000_000_123), "2025-12-17T19:33:20.123Z");
        assert_eq!(iso_from_ms(1_797_000_000_000), "2026-12-11T14:40:00.000Z");
    }
}
