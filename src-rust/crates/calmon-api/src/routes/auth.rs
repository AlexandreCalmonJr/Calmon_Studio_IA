// Domínio `auth` (server/routes/authRouter.ts) — Lote W da Fase 4.
// ## Enumeração das 23 rotas declaradas no router
// | # | Rota | Auth / rate limit | Estado / banco | Situação |
// |---|---|---|---|---|
// | 1 | `GET /auth/mode` | pública | `CALMON_DEPLOYMENT_MODE` + origem loopback | **migrada** |
// | 2 | `GET /auth/me` | lê a sessão (sem `requireAuth`) | `auth_sessions`/`auth_users` + `permissionsForRole` | **migrada** |
// | 3 | `POST /auth/password-login` | rate limit login | scrypt `verifyPassword` + emite sessão | **migrada sob flag** (`auth`, lease) |
// | 4 | `POST /auth/login` | rate limit login | token de admin (`calmon_ADMIN_TOKEN`) + emite sessão | **migrada sob flag** (`auth`) |
// | 5 | `POST /auth/bootstrap/exchange` | rate limit bootstrap | token explícito de ambiente + emite sessão | **migrada sob flag** (`auth`; token automático desabilitado no gerenciador por requisição) |
// | 6 | `POST /auth/local` | rate limit + loopback | emite sessão; snapshot `local_security` | **migrada sob flag** (`auth`) |
// | 7 | `GET /auth/profiles` | pública | `auth_users` + snapshot `user_profiles` (SQLite) | **migrada** |
// | 8 | `POST /auth/register-personal` | rate limit registro | cria conta (scrypt) + `user_profiles`/`learning_progress` + sessão | **migrada sob flag** (`auth`) |
// | 9 | `POST /auth/logout` | lê a sessão | apaga sessão + `Set-Cookie` | **migrada sob flag** (`auth`) |
// | 10 | `POST /auth/change-password` | `requireAuth` | scrypt + invalida sessões | **migrada sob flag** (`auth`) |
// | 11 | `GET /auth/users` | `requireAuth` + admin | `auth_users` (SQLite) | **migrada** |
// | 12 | `POST /auth/users` | `requireAuth` + admin | cria conta (scrypt) + persiste | **migrada sob flag** (`auth`) |
// | 13 | `PUT /auth/users/:username/password` | `requireAuth` + admin | scrypt + invalida sessões | **migrada sob flag** (`auth`) |
// | 14 | `PATCH /auth/users/:username/status` | `requireAuth` + admin | `auth_users.is_active` + persiste | **migrada sob flag** (`auth`) |
// | 15 | `POST /mobile/pair` | `requireAuth` | gera token de dispositivo (sem banco) | **migrada** |
// | 16 | `GET /auth/local-security` | pública + loopback | `app_state_snapshots['local_security']` | **migrada** |
// | 17 | `GET /auth/local-security/challenge` | pública + loopback | desafio em memória do processo | **migrada sob flag** (`auth`) |
// | 18 | `POST /auth/local-security/setup` | `requireAuth` + admin | hash do PIN em `local_security` | **migrada sob flag** (`auth`) |
// | 19 | `POST /auth/local-security/unlock` | rate limit + loopback | `verifyPassword`/challenge + emite sessão | **migrada sob flag** (`auth`) |
// | 20 | `GET /user/profile` | `requireAuth` | snapshot `user_profiles` (SQLite) | **migrada** |
// | 21 | `POST /user/profile` | `requireAuth` | `user_profiles` + `auth_users.display_name` | **migrada sob flag** (`auth`) |
// | 22 | `GET /learning/progress` | `requireAuth` | snapshot `learning_progress` (SQLite) | **migrada** |
// | 23 | `POST /learning/progress` | `requireAuth` | `learning_progress` | **migrada sob flag** (`auth`) |
// ## Escrita sob flag (`CALMON_RUST_WRITES=auth`)
// As rotas marcadas **sob flag** só são registradas quando `AppState.auth_writer`
// existe; cada uma executa inteiramente sob o lease do domínio `auth`
// (`DomainWriter::with_lease_domain`): abre o pool gravável no caminho do banco,
// monta um [`AuthSessionManager`] hidratado do SQLite, executa a operação e
// fecha o pool antes de liberar o lease. O gerenciador é por requisição (o
// processo Axum não mantém estado global), com senhas de boot estáveis por
// processo quando `ADMIN_PASSWORD`/`DEV_PASSWORD` não estão definidas, para não
// reescrever credenciais a cada request. Sem o escritor as rotas continuam no
// Express (não registradas aqui), como nos demais domínios.
// ## Segurança local e perfis (`local_security`, `user_profiles`, `learning_progress`)
// As rotas de `local-security` e as escritas de `user/profile` e
// `learning/progress` usam os mesmos namespaces de `app_state_snapshots` que o
// Node grava por `persistStateNamespace` (`local_security`) e
// `persistAllUsersAndProfiles` (`user_profiles`, `learning_progress`, além de
// `auth_users`), sempre sob o lease `auth`. O `serverState.localSecurity` do
// Node é um objeto em memória hidratado no boot a partir de
// `app_state_snapshots['local_security']`; aqui o SQLite é a fonte durável (a
// leitura pública usa a conexão READ-ONLY) e o PIN/segredo é gravado como
// `passwordSalt`/`passwordHash` scrypt, exatamente o formato do Node (nunca em
// claro e nunca em log). O `challenge`/`challengeExpiresAt` continuam
// efêmeros: ficam num slot estático do processo (equivalente ao campo em
// memória do `serverState`, já que `AppState` não é editável nesta tarefa), de
// uso único e com validade de 5 minutos; não são persistidos no SQLite.
// ## Fronteira
// As 23 rotas declaradas existem no Axum: 8 sem escritor (leituras e `mobile/pair`)
// e 15 sob `CALMON_RUST_WRITES=auth` (login/bootstrap/registro/logout/troca de
// senha, segurança local e escritas de perfil/progresso). As leituras de usuários,
// perfis e progresso consultam `auth_users` e os snapshots SQLite READ-ONLY;
// não dependem de projeções ou headers enviados por outro processo.
use crate::auth::{
    csrf_origin_guard, lookup_session, require_password_change_cleared, require_session, Role,
    SessionUser,
};
use crate::control_plane::auth_sessions::{
    is_https_request, random_base64url, verify_account_password, AuthSessionConfig,
    AuthSessionError, AuthSessionManager, BootstrapFailure, SqliteAuthRepository,
};
use crate::control_plane::clock::{IdSource, OsIdSource, SystemClock};
use crate::control_plane::password_hash::{hash_password, STORED_SEPARATOR};
use crate::error::ApiError;
use crate::state::AppState;
use crate::writer::DomainWriteError;
use axum::extract::{Extension, Path, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use calmon_contracts::DetailCodeError;
use calmon_storage::{js_len, js_slice, js_to_string, js_trim, js_truthy, ReadOnlyDb};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};
use sqlx::{Row, SqlitePool};
use std::future::Future;
use std::sync::{Arc, Mutex, OnceLock};
// `1`/`0` = `isBootstrapRequestFromLoopback(req)` calculado pelo Express.
const LOOPBACK_HEADER: &str = "x-calmon-loopback";
// `local`/`server` = `getDeploymentMode()` do Express (o Node é a fonte da
// verdade no caminho proxiado; sem o header o Axum lê a própria env).
const DEPLOYMENT_MODE_HEADER: &str = "x-calmon-deployment-mode";
// Mesmos tetos dos outros domínios (o proxy omite acima disto, nunca trunca).
// Namespace de `serverState.localSecurity` (`persistStateNamespace`).
const LOCAL_SECURITY_NAMESPACE: &str = "local_security";
const AUTH_LOGIN_LOCKOUT_NAMESPACE: &str = "auth_login_lockouts";
const AUTH_LOGIN_MAX_FAILURES: u64 = 5;
const AUTH_LOGIN_LOCKOUT_MS: i64 = 15 * 60 * 1000;
const LOCAL_SECURITY_MAX_FAILURES: u64 = 5;
const LOCAL_SECURITY_LOCKOUT_MS: i64 = 15 * 60 * 1000;
// Namespace da Map `userProfiles` (`persistAllUsersAndProfiles`).
const USER_PROFILES_NAMESPACE: &str = "user_profiles";
// Namespace da Map `learningProgress` (`persistAllUsersAndProfiles`).
const LEARNING_PROGRESS_NAMESPACE: &str = "learning_progress";
// Validade do desafio de desbloqueio (`Date.now() + 5 * 60_000`).
const LOCAL_CHALLENGE_TTL_MS: i64 = 5 * 60_000;
// `crypto.randomBytes(32)` do desafio.
const LOCAL_CHALLENGE_BYTES: usize = 32;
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
        // Leitura do snapshot durável: não precisa do lease nem do escritor.
        .route("/api/v1/auth/local-security", get(local_security_status));
    if writes_enabled {
        public_routes = public_routes
            .route("/api/v1/auth/password-login", post(password_login))
            .route("/api/v1/auth/login", post(admin_token_login))
            .route("/api/v1/auth/bootstrap/exchange", post(bootstrap_exchange))
            .route("/api/v1/auth/local", post(local_login))
            .route("/api/v1/auth/register-personal", post(register_personal))
            // Challenge e unlock ficam no MESMO processo: o desafio é
            // memória do processo, então os dois só existem juntos.
            .route(
                "/api/v1/auth/local-security/challenge",
                get(local_security_challenge),
            )
            .route(
                "/api/v1/auth/local-security/unlock",
                post(local_security_unlock),
            )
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
    let profile_route = if writes_enabled {
        get(get_profile).post(save_profile)
    } else {
        get(get_profile)
    };
    let learning_route = if writes_enabled {
        get(get_learning_progress).post(save_learning_progress)
    } else {
        get(get_learning_progress)
    };
    let mut session_routes = Router::new()
        .route("/api/v1/auth/users", users_route)
        .route("/api/v1/user/profile", profile_route)
        .route("/api/v1/learning/progress", learning_route)
        // Pareamento móvel: só gera um token efêmero e lê headers, sem banco.
        .route("/api/v1/mobile/pair", post(mobile_pair));
    if writes_enabled {
        session_routes = session_routes
            .route("/api/v1/auth/change-password", post(change_password))
            .route(
                "/api/v1/auth/local-security/setup",
                post(local_security_setup),
            )
            .route(
                "/api/v1/auth/users/{username}/password",
                put(reset_user_password),
            )
            .route(
                "/api/v1/auth/users/{username}/status",
                patch(set_user_status),
            );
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
// Erro local do domínio: `Detail` reproduz o corpo `{detail, code}` do wrapper
// do Express para 400/403/404 de handler; [`ApiError`] cobre 401/403 de
// middleware e os 400/503 de header interno.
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
// Linha de `auth_users` lida diretamente do banco local (sem credenciais).
#[derive(Debug, Clone)]
struct AuthUserState {
    username: String,
    display_name: String,
    role: String,
    is_active: bool,
    created_at: String,
}
// Projeção de um perfil: só os campos lidos pelo router de auth. Valores são
// `Value` porque `POST /user/profile` mistura o corpo arbitrário na Map.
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
// `permissionsForRole` de `authSessionManager.ts` (arrays literais).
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
// `new Date().toISOString()` em UTC com milissegundos.
pub fn now_iso() -> String {
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0);
    iso_from_ms(ms)
}
// Converte milissegundos desde a epoch para `YYYY-MM-DDTHH:mm:ss.sssZ`.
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
// Algoritmo civil de Howard Hinnant (`days` desde 1970-01-01).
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
// Senhas de boot geradas uma única vez por processo (equivalentes às senhas
// aleatórias criadas no boot do Node). Sem isso, cada requisição criaria um
// `AuthSessionManager` novo com senhas diferentes e a hidratação reescreveria
// as credenciais de `admin`/`dev` no SQLite a cada request. Nunca são
// impressas nem devolvidas.
static BOOT_ADMIN_PASSWORD: OnceLock<String> = OnceLock::new();
static BOOT_DEV_PASSWORD: OnceLock<String> = OnceLock::new();
fn boot_password(env_name: &str, slot: &'static OnceLock<String>) -> String {
    match std::env::var(env_name) {
        Ok(value) if !value.trim().is_empty() => value,
        _ => slot.get_or_init(|| OsIdSource.random_hex(18)).clone(),
    }
}
// Config de boot do gerenciador: as mesmas variáveis lidas por
// `authSessionManager.ts` (`ADMIN_PASSWORD`, `DEV_PASSWORD`,
// `calmon_ADMIN_TOKEN` e `calmon_BOOTSTRAP_TOKEN`).
fn auth_session_config() -> AuthSessionConfig {
    AuthSessionConfig {
        admin_password: Some(boot_password("ADMIN_PASSWORD", &BOOT_ADMIN_PASSWORD)),
        dev_password: Some(boot_password("DEV_PASSWORD", &BOOT_DEV_PASSWORD)),
        admin_token_list: std::env::var("calmon_ADMIN_TOKEN").ok(),
        bootstrap_token_list: std::env::var("calmon_BOOTSTRAP_TOKEN").ok(),
    }
}
// Gerenciador por requisição: as Maps do Node viram estado local hidratado do
// SQLite (a fonte durável) antes de cada operação sob lease.
async fn new_auth_manager(pool: SqlitePool) -> Result<AuthSessionManager, AuthRouteError> {
    let manager = AuthSessionManager::new_without_generated_bootstrap_token(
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
// Executa uma operação de auth inteira sob o lease do domínio `auth`.
///
// O pool gravável é aberto DEPOIS da aquisição do lease e fechado ANTES de
// liberá-lo. Como o lease é síncrono (`DomainWriter`) e o repositório de auth é
// assíncrono (sqlx), a operação roda num runtime local de thread única dentro
// da tarefa bloqueante.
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
// Resposta JSON do Express com os `Set-Cookie` opcionais (sessão e CSRF, na
// mesma ordem do Node).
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
// Código que o wrapper do Express acrescenta quando o handler não define um.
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
// `{detail, code}` com o código padrão do status (o wrapper do Express).
fn plain_error(status: StatusCode, detail: impl Into<String>) -> AuthRouteError {
    detail_error(status, node_code_for(status), detail)
}
// Falha inesperada de um fluxo de auth: 500 sem vazar senha/hash no corpo.
fn unexpected_auth_error(err: AuthSessionError) -> AuthRouteError {
    tracing::warn!(error = %err, "falha inesperada no fluxo de auth");
    AuthRouteError::Api(ApiError::internal("Falha ao processar a autenticação."))
}
// `Math.ceil(ms / 1000)` do Node.
fn retry_seconds(retry_after_ms: u64) -> u64 {
    retry_after_ms.div_ceil(1000)
}
// IP do cliente como `getClientIp`: o socket do Axum é o proxy loopback, então
// vale o primeiro item do `X-Forwarded-For`; sem ele, o próprio loopback.
fn client_ip(headers: &HeaderMap) -> String {
    headers
        .get("x-forwarded-for")
        .and_then(|value| value.to_str().ok())
        .and_then(|raw| raw.split(',').map(str::trim).find(|item| !item.is_empty()))
        .map(str::to_owned)
        .unwrap_or_else(|| "127.0.0.1".to_owned())
}
// `req.secure || forwardedProto.includes('https')` do Express: fora dele a
// informação de TLS vem só do `X-Forwarded-Proto`.
fn is_https(headers: &HeaderMap) -> bool {
    is_https_request(headers)
}
fn body_value(body: Option<Json<Value>>) -> Value {
    body.map(|Json(value)| value).unwrap_or(Value::Null)
}
// `String(body?.key || '')`.
fn body_string(body: &Value, key: &str) -> String {
    match body.get(key) {
        Some(value) if js_truthy(value) => js_to_string(value),
        _ => String::new(),
    }
}
// `String(body?.a || body?.b || ... || '')`.
fn body_string_first(body: &Value, keys: &[&str]) -> String {
    for key in keys {
        let value = body_string(body, key);
        if !value.is_empty() {
            return value;
        }
    }
    String::new()
}
// -------------------------------------------------- estado persistido (namespaces)
// `saveStateNamespace` de `server/brain/repos/maintenanceRepo.ts`.
const SAVE_STATE_NAMESPACE_SQL: &str =
    "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at) \
     VALUES (?1, ?2, ?3) \
     ON CONFLICT(namespace) DO UPDATE SET \
       payload_json = excluded.payload_json, \
       updated_at = excluded.updated_at";
// `loadStateNamespace` do mesmo repositório.
const LOAD_STATE_NAMESPACE_SQL: &str =
    "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1";
// Lê um namespace como o `loadStateNamespace` do Node: ausente, tabela
// inexistente ou JSON inválido → `null` (o `safeJsonParse(..., null)`).
async fn load_namespace(pool: &SqlitePool, namespace: &str) -> Result<Value, AuthRouteError> {
    let payload: Option<String> = match sqlx::query_scalar(LOAD_STATE_NAMESPACE_SQL)
        .bind(namespace)
        .fetch_optional(pool)
        .await
    {
        Ok(payload) => payload,
        // Banco sem a tabela de snapshots = nada configurado.
        Err(err) if err.to_string().contains("no such table") => None,
        Err(err) => {
            tracing::warn!(error = %err, namespace, "falha ao ler o estado persistido");
            return Err(AuthRouteError::Api(ApiError::internal(
                "Falha ao ler o estado persistido.",
            )));
        }
    };
    Ok(payload
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or(Value::Null))
}
// Mesma leitura pela conexão READ-ONLY (rota pública sem lease).
async fn load_namespace_read_only(
    storage: &ReadOnlyDb,
    namespace: &str,
) -> Result<Value, AuthRouteError> {
    let row = match storage
        .fetch_optional(
            LOAD_STATE_NAMESPACE_SQL,
            &[calmon_storage::Param::Text(namespace.to_owned())],
        )
        .await
    {
        Ok(row) => row,
        Err(err) if err.to_string().contains("no such table") => None,
        Err(err) => {
            tracing::warn!(error = %err, namespace, "falha ao ler o estado persistido");
            return Err(AuthRouteError::Api(ApiError::internal(
                "Falha ao ler o estado persistido.",
            )));
        }
    };
    Ok(row
        .and_then(|row| row.try_get::<String, _>("payload_json").ok())
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or(Value::Null))
}
const LOAD_AUTH_USERS_SQL: &str =
    "SELECT username, display_name, role, is_active, created_at FROM auth_users ORDER BY rowid";

async fn load_auth_users(storage: &ReadOnlyDb) -> Result<Vec<AuthUserState>, AuthRouteError> {
    let rows = storage
        .fetch_all(LOAD_AUTH_USERS_SQL, &[])
        .await
        .map_err(|err| {
            tracing::warn!(error = %err, "falha ao ler contas locais do SQLite");
            AuthRouteError::Api(ApiError::service_unavailable(
                "Contas locais indisponíveis no SQLite.",
            ))
        })?;
    rows.into_iter()
        .map(|row| {
            let is_active: i64 = row.try_get("is_active").map_err(|err| {
                tracing::warn!(error = %err, "coluna is_active inválida em auth_users");
                AuthRouteError::Api(ApiError::internal("Schema de autenticação local inválido."))
            })?;
            Ok(AuthUserState {
                username: row.try_get("username").map_err(|err| {
                    tracing::warn!(error = %err, "coluna username inválida em auth_users");
                    AuthRouteError::Api(ApiError::internal(
                        "Schema de autenticação local inválido.",
                    ))
                })?,
                display_name: row.try_get("display_name").map_err(|err| {
                    tracing::warn!(error = %err, "coluna display_name inválida em auth_users");
                    AuthRouteError::Api(ApiError::internal(
                        "Schema de autenticação local inválido.",
                    ))
                })?,
                role: row.try_get("role").map_err(|err| {
                    tracing::warn!(error = %err, "coluna role inválida em auth_users");
                    AuthRouteError::Api(ApiError::internal(
                        "Schema de autenticação local inválido.",
                    ))
                })?,
                is_active: is_active != 0,
                created_at: row.try_get("created_at").map_err(|err| {
                    tracing::warn!(error = %err, "coluna created_at inválida em auth_users");
                    AuthRouteError::Api(ApiError::internal(
                        "Schema de autenticação local inválido.",
                    ))
                })?,
            })
        })
        .collect()
}
// `saveStateNamespace`: UPSERT do JSON com `updated_at` ISO.
async fn save_namespace(
    pool: &SqlitePool,
    namespace: &str,
    value: &Value,
) -> Result<(), AuthRouteError> {
    let payload = serde_json::to_string(value).map_err(|err| {
        AuthRouteError::Api(ApiError::internal(format!(
            "Falha ao serializar o estado de {namespace}: {err}"
        )))
    })?;
    sqlx::query(SAVE_STATE_NAMESPACE_SQL)
        .bind(namespace)
        .bind(payload)
        .bind(now_iso())
        .execute(pool)
        .await
        .map_err(|err| {
            tracing::warn!(error = %err, namespace, "falha ao gravar o estado persistido");
            AuthRouteError::Api(ApiError::internal("Falha ao gravar o estado persistido."))
        })?;
    Ok(())
}
// --------------------------------------------------------------- segurança local
// Lê o estado local de segurança com semântica fail-closed. Ausência da linha
// significa primeiro uso/desativado; tabela ausente, JSON inválido ou schema
// inesperado não podem liberar o auto-login.
async fn local_security_enabled(pool: Option<&SqlitePool>) -> Result<bool, AuthRouteError> {
    let Some(pool) = pool else {
        return Err(AuthRouteError::Api(ApiError::service_unavailable(
            "Armazenamento da segurança local indisponível.",
        )));
    };
    let payload: Option<String> = sqlx::query_scalar(LOAD_STATE_NAMESPACE_SQL)
        .bind(LOCAL_SECURITY_NAMESPACE)
        .fetch_optional(pool)
        .await
        .map_err(|err| {
            tracing::warn!(error = %err, "falha ao ler segurança local");
            AuthRouteError::Api(ApiError::service_unavailable(
                "Não foi possível verificar a segurança local.",
            ))
        })?;
    let Some(payload) = payload else {
        return Ok(false);
    };
    let value: Value = serde_json::from_str(&payload).map_err(|err| {
        tracing::warn!(error = %err, "snapshot de segurança local inválido");
        AuthRouteError::Api(ApiError::service_unavailable(
            "Configuração de segurança local inválida; auto-login bloqueado.",
        ))
    })?;
    if !value.is_object() {
        return Err(AuthRouteError::Api(ApiError::service_unavailable(
            "Configuração de segurança local inválida; auto-login bloqueado.",
        )));
    }
    value
        .get("enabled")
        .and_then(Value::as_bool)
        .ok_or_else(|| {
            AuthRouteError::Api(ApiError::service_unavailable(
                "Configuração de segurança local inválida; auto-login bloqueado.",
            ))
        })
}
async fn load_local_security_read_only(storage: &ReadOnlyDb) -> Result<Value, AuthRouteError> {
    let row = storage
        .fetch_optional(
            LOAD_STATE_NAMESPACE_SQL,
            &[calmon_storage::Param::Text(
                LOCAL_SECURITY_NAMESPACE.to_owned(),
            )],
        )
        .await
        .map_err(|err| {
            tracing::warn!(error = %err, "falha ao ler segurança local em modo read-only");
            AuthRouteError::Api(ApiError::service_unavailable(
                "Não foi possível verificar a segurança local.",
            ))
        })?;
    let Some(row) = row else {
        return Ok(json!({ "enabled": false, "method": "none" }));
    };
    let payload: String = row.try_get("payload_json").map_err(|err| {
        tracing::warn!(error = %err, "payload de segurança local inválido");
        AuthRouteError::Api(ApiError::service_unavailable(
            "Configuração de segurança local inválida.",
        ))
    })?;
    let value: Value = serde_json::from_str(&payload).map_err(|err| {
        tracing::warn!(error = %err, "JSON de segurança local inválido");
        AuthRouteError::Api(ApiError::service_unavailable(
            "Configuração de segurança local inválida.",
        ))
    })?;
    if value.get("enabled").and_then(Value::as_bool).is_none() {
        return Err(AuthRouteError::Api(ApiError::service_unavailable(
            "Configuração de segurança local inválida.",
        )));
    }
    Ok(value)
}

// Corpo de `GET /auth/local-security` a partir do snapshot (`ls || {enabled:
// false, method: 'none'}`; `||` = truthiness do JS em cada campo).
fn local_security_status_body(ls: &Value) -> Value {
    let field = |key: &str| ls.get(key);
    let method = field("method")
        .filter(|value| js_truthy(value))
        .cloned()
        .unwrap_or_else(|| Value::from("none"));
    let password_hash = field("passwordHash").filter(|value| js_truthy(value));
    let credential_id = field("webauthnCredentialId").filter(|value| js_truthy(value));
    let has_credential = if method == Value::from("password") {
        password_hash.is_some()
    } else {
        credential_id.is_some() || password_hash.is_some()
    };
    json!({
        "enabled": field("enabled").is_some_and(js_truthy),
        "method": method,
        "hasCredential": has_credential,
        "credentialId": credential_id.cloned().unwrap_or(Value::Null),
        "hasPasswordFallback": password_hash.is_some(),
    })
}
// `hashPassword` + separação em `salt`/`hash` (colunas do Node). O PIN nunca
// vai para logs nem para o corpo de erro.
fn hash_local_secret(secret: &str) -> Result<(String, String), AuthRouteError> {
    let stored = hash_password(secret).map_err(|err| {
        tracing::warn!(error = %err, "falha ao processar o segredo da segurança local");
        AuthRouteError::Api(ApiError::internal("Falha ao processar a senha."))
    })?;
    let (salt, hash) = stored
        .split_once(STORED_SEPARATOR)
        .unwrap_or(("", stored.as_str()));
    Ok((salt.to_owned(), hash.to_owned()))
}
// Campo string do snapshot para o `verifyPassword` (`ls.passwordSalt` etc.).
fn local_security_text(ls: &Value, key: &str) -> String {
    ls.get(key)
        .filter(|value| js_truthy(value))
        .map(js_to_string)
        .unwrap_or_default()
}

fn clear_local_security_lockout(ls: &mut Value) {
    if let Some(fields) = ls.as_object_mut() {
        fields.insert("failedAttempts".to_owned(), Value::from(0));
        fields.insert("lockedUntilMs".to_owned(), Value::from(0));
    }
}

async fn reject_local_security_unlock(
    pool: &SqlitePool,
    snapshot: &mut Value,
    detail: &str,
) -> Result<AuthResponse, AuthRouteError> {
    if !snapshot.is_object() {
        *snapshot = Value::Object(Map::new());
    }
    let fields = snapshot
        .as_object_mut()
        .expect("snapshot convertido em objeto");
    let attempts = fields
        .get("failedAttempts")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .saturating_add(1);
    let locked_until = if attempts >= LOCAL_SECURITY_MAX_FAILURES {
        crate::auth::now_ms().saturating_add(LOCAL_SECURITY_LOCKOUT_MS)
    } else {
        0
    };
    fields.insert(
        "failedAttempts".to_owned(),
        Value::from(if locked_until > 0 { 0 } else { attempts }),
    );
    fields.insert("lockedUntilMs".to_owned(), Value::from(locked_until));
    save_namespace(pool, LOCAL_SECURITY_NAMESPACE, snapshot).await?;
    if locked_until > 0 {
        return Err(rate_limited(format!(
            "Muitas tentativas. Tente novamente em {}s.",
            (LOCAL_SECURITY_LOCKOUT_MS + 999) / 1_000
        )));
    }
    Err(plain_error(StatusCode::UNAUTHORIZED, detail))
}
// Desafio de desbloqueio em memória do processo: os campos `challenge` e
// `challengeExpiresAt` do `serverState.localSecurity` do Node, que nunca vão
// para o SQLite. Um único desafio por processo, de uso único.
#[derive(Debug, Clone)]
struct LocalChallenge {
    value: String,
    expires_at_ms: i64,
}
fn local_challenge_slot() -> &'static Mutex<Option<LocalChallenge>> {
    static SLOT: OnceLock<Mutex<Option<LocalChallenge>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}
fn lock_challenge() -> std::sync::MutexGuard<'static, Option<LocalChallenge>> {
    local_challenge_slot()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}
// `crypto.randomBytes(32).toString('base64url')` + expiração de 5 minutos,
// sobrescrevendo o desafio anterior (o Node muta o mesmo objeto).
fn issue_local_challenge() -> String {
    let challenge = random_base64url(&OsIdSource, LOCAL_CHALLENGE_BYTES);
    *lock_challenge() = Some(LocalChallenge {
        value: challenge.clone(),
        expires_at_ms: crate::auth::now_ms().saturating_add(LOCAL_CHALLENGE_TTL_MS),
    });
    challenge
}
fn current_local_challenge() -> Option<LocalChallenge> {
    lock_challenge().clone()
}
fn clear_local_challenge() {
    *lock_challenge() = None;
}
// --------------------------------------------------- Maps do Node em namespaces
// Entradas `[chave, valor]` de uma Map do Node persistida por
// `persistAllUsersAndProfiles`, na ordem gravada. Entradas inválidas são
// descartadas como no `restoreMapFromNamespace` (`k && v`).
fn map_entries(value: &Value) -> Vec<(String, Value)> {
    let Some(items) = value.as_array() else {
        return Vec::new();
    };
    let mut entries = Vec::new();
    for item in items {
        let Some(pair) = item.as_array() else {
            continue;
        };
        let Some(key) = pair.first().and_then(Value::as_str) else {
            continue;
        };
        let Some(entry) = pair.get(1) else {
            continue;
        };
        if key.is_empty() || !js_truthy(entry) {
            continue;
        }
        entries.push((key.to_owned(), entry.clone()));
    }
    entries
}
// `Array.from(map.entries())` de volta para o namespace.
fn map_entries_value(entries: &[(String, Value)]) -> Value {
    Value::Array(
        entries
            .iter()
            .map(|(key, value)| json!([key, value]))
            .collect(),
    )
}
// Inserção na ordem de uma `Map` do JS: chave existente mantém a posição.
fn upsert_entry(entries: &mut Vec<(String, Value)>, key: &str, value: Value) {
    if let Some(slot) = entries.iter_mut().find(|(existing, _)| existing == key) {
        slot.1 = value;
    } else {
        entries.push((key.to_owned(), value));
    }
}
// ------------------------------------------------------------------ públicas
// 1. `GET /auth/mode`.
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
// `getDeploymentMode()`: env em tempo de request, valor inválido → `local`.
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
// Porta de `isBootstrapRequestFromLoopback` para o listener do Axum: o socket
// é sempre loopback (o processo escuta só em 127.0.0.1), restando a regra do
// `X-Forwarded-For` confiado quando o socket é proxy conhecido.
fn request_is_loopback(headers: &HeaderMap) -> bool {
    match headers
        .get("x-forwarded-for")
        .and_then(|value| value.to_str().ok())
    {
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
// 7. `GET /auth/profiles` (seletor público, sem credenciais).
async fn profiles(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let storage = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para autenticação.")
    })?;
    let users = load_auth_users(storage)
        .await
        .map_err(|error| match error {
            AuthRouteError::Api(api) => api,
            AuthRouteError::Detail { .. } => ApiError::internal("Falha ao ler contas locais."),
        })?;
    let profile_snapshot = load_namespace_read_only(storage, USER_PROFILES_NAMESPACE)
        .await
        .map_err(|error| match error {
            AuthRouteError::Api(api) => api,
            AuthRouteError::Detail { .. } => ApiError::internal("Falha ao ler perfis locais."),
        })?;
    let profiles: std::collections::HashMap<String, AuthProfileState> =
        map_entries(&profile_snapshot)
            .into_iter()
            .map(|(username, value)| {
                let profile = serde_json::from_value(value).unwrap_or_default();
                (username, profile)
            })
            .collect();
    let mut seen = std::collections::HashSet::new();
    let mut cards = Vec::new();
    for user in users {
        if !user.is_active {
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
// 17. `GET /auth/local-security`: estado público da segurança local.
///
// Disponível antes do login apenas em loopback (mesma regra do Express).
async fn local_security_status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, AuthRouteError> {
    if !request_is_loopback(&headers) {
        return Err(plain_error(
            StatusCode::FORBIDDEN,
            "Disponível apenas em localhost.",
        ));
    }
    let storage = state.storage.as_deref().ok_or_else(|| {
        AuthRouteError::Api(ApiError::service_unavailable(
            "Storage SQLite não configurado para autenticação.",
        ))
    })?;
    let ls = load_local_security_read_only(storage).await?;
    Ok(Json(local_security_status_body(&ls)))
}
// 18. `GET /auth/local-security/challenge`: emite o desafio de uso único.
async fn local_security_challenge(headers: HeaderMap) -> Result<Json<Value>, AuthRouteError> {
    if !request_is_loopback(&headers) {
        return Err(plain_error(
            StatusCode::FORBIDDEN,
            "Disponível apenas em localhost.",
        ));
    }
    Ok(Json(json!({ "challenge": issue_local_challenge() })))
}
// ------------------------------------------------------------------ sessão
// 2. `GET /auth/me`.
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
// 12. `GET /auth/users` (admin).
async fn list_users(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AuthRouteError> {
    if session.role != Role::Admin {
        return Err(role_denied("Apenas administradores podem gerir contas."));
    }
    let storage = state.storage.as_deref().ok_or_else(|| {
        AuthRouteError::Api(ApiError::service_unavailable(
            "Storage SQLite não configurado para autenticação.",
        ))
    })?;
    let users = load_auth_users(storage).await?;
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
// 21. `GET /user/profile`.
async fn get_profile(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AuthRouteError> {
    let storage = state.storage.as_deref().ok_or_else(|| {
        AuthRouteError::Api(ApiError::service_unavailable(
            "Storage SQLite não configurado para perfis locais.",
        ))
    })?;
    let snapshot = load_namespace_read_only(storage, USER_PROFILES_NAMESPACE).await?;
    let stored = map_entries(&snapshot)
        .into_iter()
        .find(|(username, _)| username == &session.username)
        .map(|(_, value)| value)
        .unwrap_or(Value::Null);
    if !js_truthy(&stored) {
        return Ok(Json(default_profile(&session)));
    }
    Ok(Json(stored))
}
// Fallback do Express quando a Map não tem perfil para o usuário.
fn default_profile(session: &SessionUser) -> Value {
    let is_admin = session.role == Role::Admin;
    let mut out = Map::new();
    out.insert(
        "displayName".to_owned(),
        Value::from(session.display_name.clone()),
    );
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
// 22. `POST /user/profile`: mescla o corpo no perfil, atualiza o nome do
// usuário quando `displayName` é string não vazia e persiste os dois.
async fn save_profile(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<AuthResponse, AuthRouteError> {
    let body = body_value(body);
    run_auth_write(&state, move |manager| async move {
        let pool = lease_pool(&manager)?;
        let mut entries = map_entries(&load_namespace(pool, USER_PROFILES_NAMESPACE).await?);
        let previous = entries
            .iter()
            .find(|(key, _)| key == &session.username)
            .map(|(_, value)| value.clone())
            .unwrap_or_else(|| Value::Object(Map::new()));
        let previous_fields = match &previous {
            Value::Object(fields) => fields.clone(),
            _ => Map::new(),
        };
        // `{...prev, ...req.body}`: o corpo sobrepõe chave a chave na ordem do
        // objeto original (spread de não-objeto não acrescenta nada aqui).
        let mut merged = previous_fields.clone();
        if let Value::Object(fields) = &body {
            for (key, value) in fields {
                merged.insert(key.clone(), value.clone());
            }
        }
        // assistantName: String(body || prev || 'Calmon IA').trim().slice(0, 40) || 'Calmon IA'
        let assistant_raw = body
            .get("assistantName")
            .filter(|value| js_truthy(value))
            .or_else(|| {
                previous_fields
                    .get("assistantName")
                    .filter(|value| js_truthy(value))
            })
            .map(js_to_string)
            .unwrap_or_else(|| "Calmon IA".to_owned());
        let assistant_name = js_slice(js_trim(&assistant_raw), 40);
        let assistant_name = if assistant_name.is_empty() {
            "Calmon IA".to_owned()
        } else {
            assistant_name
        };
        merged.insert("assistantName".to_owned(), Value::from(assistant_name));
        // experienceMode: só o literal 'simple' escapa do padrão.
        let experience_mode = if body.get("experienceMode") == Some(&Value::from("simple")) {
            "simple"
        } else {
            "engineering"
        };
        merged.insert("experienceMode".to_owned(), Value::from(experience_mode));
        if let Some(Value::String(display_name)) = body.get("displayName") {
            let trimmed = js_trim(display_name).to_owned();
            if !trimmed.is_empty() {
                manager
                    .update_display_name(&session.username, &js_slice(&trimmed, 80))
                    .await
                    .map_err(unexpected_auth_error)?;
            }
        }
        upsert_entry(
            &mut entries,
            &session.username,
            Value::Object(merged.clone()),
        );
        save_namespace(pool, USER_PROFILES_NAMESPACE, &map_entries_value(&entries)).await?;
        Ok(AuthResponse::ok(
            json!({ "status": "saved", "profile": merged }),
        ))
    })
    .await
}
// 23. `GET /learning/progress`.
async fn get_learning_progress(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AuthRouteError> {
    let storage = state.storage.as_deref().ok_or_else(|| {
        AuthRouteError::Api(ApiError::service_unavailable(
            "Storage SQLite não configurado para progresso local.",
        ))
    })?;
    let snapshot = load_namespace_read_only(storage, LEARNING_PROGRESS_NAMESPACE).await?;
    let stored = map_entries(&snapshot)
        .into_iter()
        .find(|(username, _)| username == &session.username)
        .map(|(_, value)| value)
        .unwrap_or(Value::Null);
    // learningProgress.get(user) || {completed_modules: [], updated_at: nowIso()}
    if !js_truthy(&stored) {
        return Ok(Json(json!({
            "completed_modules": [],
            "updated_at": now_iso(),
        })));
    }
    // Defesa adicional: um payload de outro dono nunca é servido.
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
// 24. `POST /learning/progress`: grava `{completed_modules, updated_at}`.
async fn save_learning_progress(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<AuthResponse, AuthRouteError> {
    let body = body_value(body);
    run_auth_write(&state, move |manager| async move {
        let pool = lease_pool(&manager)?;
        let mut entries = map_entries(&load_namespace(pool, LEARNING_PROGRESS_NAMESPACE).await?);
        // `Array.isArray(req.body?.completed_modules) ? ... : []`
        let completed_modules = match body.get("completed_modules") {
            Some(Value::Array(items)) => Value::Array(items.clone()),
            _ => json!([]),
        };
        let next = json!({
            "completed_modules": completed_modules,
            "updated_at": now_iso(),
        });
        upsert_entry(&mut entries, &session.username, next.clone());
        save_namespace(
            pool,
            LEARNING_PROGRESS_NAMESPACE,
            &map_entries_value(&entries),
        )
        .await?;
        Ok(AuthResponse::ok(next))
    })
    .await
}
// ------------------------------------------------------------------ escritas
// 429 dos handlers de login com a mensagem e o envelope do Express.
fn rate_limited(detail: String) -> AuthRouteError {
    plain_error(StatusCode::TOO_MANY_REQUESTS, detail)
}
async fn check_auth_login_lockout(pool: &SqlitePool, username: &str) -> Result<(), AuthRouteError> {
    let mut lockouts = load_namespace(pool, AUTH_LOGIN_LOCKOUT_NAMESPACE).await?;
    let locked_until = lockouts
        .get(username)
        .and_then(|entry| entry.get("lockedUntilMs"))
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let now = crate::auth::now_ms();
    if locked_until > now {
        return Err(rate_limited(format!(
            "Muitas tentativas de login para esta conta. Tente novamente em {}s.",
            (locked_until - now + 999) / 1_000
        )));
    }
    if locked_until > 0 {
        let removed = lockouts
            .as_object_mut()
            .is_some_and(|fields| fields.remove(username).is_some());
        if removed {
            save_namespace(pool, AUTH_LOGIN_LOCKOUT_NAMESPACE, &lockouts).await?;
        }
    }
    Ok(())
}

async fn reject_password_login(
    pool: &SqlitePool,
    username: &str,
) -> Result<AuthResponse, AuthRouteError> {
    let mut lockouts = load_namespace(pool, AUTH_LOGIN_LOCKOUT_NAMESPACE).await?;
    if !lockouts.is_object() {
        lockouts = Value::Object(Map::new());
    }
    let current = lockouts.get(username).cloned().unwrap_or_else(|| json!({}));
    let attempts = current
        .get("failedAttempts")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .saturating_add(1);
    let locked_until = if attempts >= AUTH_LOGIN_MAX_FAILURES {
        crate::auth::now_ms().saturating_add(AUTH_LOGIN_LOCKOUT_MS)
    } else {
        0
    };
    {
        let fields = lockouts
            .as_object_mut()
            .expect("lockouts convertido em objeto");
        fields.insert(
            username.to_owned(),
            json!({
                "failedAttempts": if locked_until > 0 { 0 } else { attempts },
                "lockedUntilMs": locked_until,
            }),
        );
    }
    save_namespace(pool, AUTH_LOGIN_LOCKOUT_NAMESPACE, &lockouts).await?;
    if locked_until > 0 {
        return Err(rate_limited(format!(
            "Muitas tentativas de login para esta conta. Tente novamente em {}s.",
            (AUTH_LOGIN_LOCKOUT_MS + 999) / 1_000
        )));
    }
    Err(plain_error(
        StatusCode::UNAUTHORIZED,
        "Utilizador ou palavra-passe inválidos.",
    ))
}

async fn clear_password_login_failures(
    pool: &SqlitePool,
    username: &str,
) -> Result<(), AuthRouteError> {
    let mut lockouts = load_namespace(pool, AUTH_LOGIN_LOCKOUT_NAMESPACE).await?;
    let removed = lockouts
        .as_object_mut()
        .is_some_and(|fields| fields.remove(username).is_some());
    if removed {
        save_namespace(pool, AUTH_LOGIN_LOCKOUT_NAMESPACE, &lockouts).await?;
    }
    Ok(())
}

// 3. `POST /auth/password-login`.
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
    let result = run_auth_write(&state, move |manager| async move {
        let pool = lease_pool(&manager)?;
        check_auth_login_lockout(pool, &username).await?;
        let login = match manager
            .login_with_password(&username, &password, is_https)
            .await
        {
            Ok(login) => login,
            Err(AuthSessionError::InvalidCredentials) => {
                if manager.user(&username).is_some() {
                    return reject_password_login(pool, &username).await;
                }
                return Err(plain_error(
                    StatusCode::UNAUTHORIZED,
                    "Utilizador ou palavra-passe inválidos.",
                ));
            }
            Err(other) => return Err(unexpected_auth_error(other)),
        };
        clear_password_login_failures(pool, &username).await?;
        Ok(AuthResponse::ok(json!({
            "status": login.status,
            "user_id": login.user_id,
            "role": login.role.as_str(),
            "display_name": login.display_name,
            "session_token": login.session_token,
        }))
        .with_cookies(login.set_cookie))
    })
    .await;
    let response = result?;
    ensure_agent_packages_for_auth_response(&state, &response).await;
    Ok(response)
}
// 4. `POST /auth/login`: token de administrador (`calmon_ADMIN_TOKEN`).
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
    let result = run_auth_write(&state, move |manager| async move {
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
    .await;
    let response = result?;
    ensure_agent_packages_for_auth_response(&state, &response).await;
    Ok(response)
}
// Corpo de erro do `POST /auth/bootstrap/exchange` por motivo.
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
// 5. `POST /auth/bootstrap/exchange`.
async fn bootstrap_exchange(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<AuthResponse, AuthRouteError> {
    let ip = client_ip(&headers);
    let decision = state.rate_limiter.check("auth/bootstrap", &ip, 5, 60_000);
    if !decision.allowed {
        return Err(rate_limited(format!(
            "Muitas tentativas de bootstrap. Tente novamente em {}s.",
            retry_seconds(decision.retry_after_ms)
        )));
    }
    let token = js_trim(&body_string(&body_value(body), "token")).to_owned();
    let is_https = is_https(&headers);
    let result = run_auth_write(&state, move |manager| async move {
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
    .await;
    let response = result?;
    ensure_agent_packages_for_auth_response(&state, &response).await;
    Ok(response)
}
// 6. `POST /auth/local`: auto-login do admin apenas em loopback.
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
    let result = run_auth_write(&state, move |manager| async move {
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
        let created = manager
            .create_session_for_user(&admin, is_https)
            .await
            .map_err(unexpected_auth_error)?;
        Ok(AuthResponse::ok(json!({
            "status": "authenticated",
            "user_id": admin.username,
            "role": admin.role.as_str(),
            "session_token": created.session.session_id,
        }))
        .with_cookies(created.set_cookie))
    })
    .await;
    let response = result?;
    ensure_agent_packages_for_auth_response(&state, &response).await;
    Ok(response)
}
// Garante os pacotes dos 44 agentes para o dono no primeiro acesso. Usa o
// lease do domínio `agents`; falhas não bloqueiam a sessão já criada.
async fn ensure_agent_packages_for_auth_response(state: &AppState, response: &AuthResponse) {
    let username = response
        .body
        .get("user_id")
        .or_else(|| response.body.get("username"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    if username.is_empty() {
        return;
    }
    ensure_agent_packages_for_owner(state, &username).await;
}

async fn ensure_agent_packages_for_owner(state: &AppState, username: &str) {
    let Some(writer) = state.agents_writer.clone() else {
        return;
    };
    let owner = username.to_owned();
    let result = tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(|db_path| {
            crate::routes::agents::seed_agent_blueprint_packages_for_owner(db_path, &owner)
        })
    })
    .await;
    match result {
        Ok(Ok(added)) if added > 0 => {
            tracing::info!(owner = %username, added, "Pacotes de agentes semeados para usuário");
        }
        Ok(Ok(_)) => {}
        Ok(Err(error)) => {
            tracing::warn!(owner = %username, error = ?error, "Falha no lease de agents ao semear pacotes do usuário");
        }
        Err(error) => {
            tracing::warn!(owner = %username, error = %error, "Falha ao aguardar seed de pacotes do usuário");
        }
    }
}

// Pool gravável do lease já aberto por [`run_auth_write`].
fn lease_pool(manager: &AuthSessionManager) -> Result<&SqlitePool, AuthRouteError> {
    manager
        .store()
        .map(SqliteAuthRepository::pool)
        .ok_or_else(|| {
            AuthRouteError::Api(ApiError::service_unavailable(
                "Escritor Rust de auth não configurado (CALMON_RUST_WRITES=auth).",
            ))
        })
}
// `/^[a-z0-9._-]{3,32}$/` do Express (o alfabeto é ASCII, então o comprimento
// em bytes é o mesmo em unidades UTF-16).
fn valid_personal_username(username: &str) -> bool {
    (3..=32).contains(&username.len())
        && username.chars().all(|ch| {
            ch.is_ascii_lowercase() || ch.is_ascii_digit() || matches!(ch, '.' | '_' | '-')
        })
}
// Perfil inicial de `POST /auth/register-personal`, campo a campo como o Node.
fn personal_profile(display_name: &str, assistant_name: &str, experience_mode: &str) -> Value {
    // `Array.from(display_name)[0]?.toUpperCase() || 'U'`: primeiro ponto de
    // código, não a primeira unidade UTF-16.
    let avatar_icon = display_name
        .chars()
        .next()
        .map(|ch| ch.to_uppercase().collect::<String>())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "U".to_owned());
    let simple = experience_mode == "simple";
    json!({
        "displayName": display_name,
        "avatarIcon": avatar_icon,
        "developerRole": if simple { "Uso Pessoal & Estudos" } else { "Engenharia & IA" },
        "seniorityLevel": if simple { "junior" } else { "senior" },
        "responseStyle": if simple { "educational" } else { "detailed" },
        "customInstructions": if simple {
            "Responda em português claro, acolhedor e sem jargões técnicos desnecessários."
        } else {
            "Priorize respostas técnicas claras e organizadas."
        },
        "assistantName": assistant_name,
        "assistantGreeting": "",
        "experienceMode": experience_mode,
    })
}
// 8. `POST /auth/register-personal`: registro doméstico do onboarding.
///
// Público, limitado a 5 registros por hora por IP. Cria a conta (scrypt),
// grava o perfil inicial e o progresso atual, emite a sessão e persiste tudo
// como o `persistAllUsersAndProfiles` do Node, sob o lease `auth`.
async fn register_personal(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<AuthResponse, AuthRouteError> {
    let decision =
        state
            .rate_limiter
            .check("auth/register", &client_ip(&headers), 5, 60 * 60 * 1_000);
    if !decision.allowed {
        return Err(rate_limited(format!(
            "Limite de registros atingido. Tente novamente em {} minuto(s).",
            decision.retry_after_ms.div_ceil(60_000)
        )));
    }
    let body = body_value(body);
    let username = js_trim(&body_string(&body, "username")).to_lowercase();
    let display_name = js_trim(&body_string(&body, "display_name")).to_owned();
    let password = body_string(&body, "password");
    let assistant_raw = body_string(&body, "assistant_name");
    let assistant_raw = if assistant_raw.is_empty() {
        "Calmon IA".to_owned()
    } else {
        assistant_raw
    };
    let assistant_name = js_slice(js_trim(&assistant_raw), 40);
    let assistant_name = if assistant_name.is_empty() {
        "Calmon IA".to_owned()
    } else {
        assistant_name
    };
    let experience_mode = if body.get("experience_mode") == Some(&Value::from("engineering")) {
        "engineering"
    } else {
        "simple"
    };
    if !valid_personal_username(&username) {
        return Err(plain_error(
            StatusCode::BAD_REQUEST,
            "Use entre 3 e 32 caracteres no utilizador (letras, números, ponto ou traço).",
        ));
    }
    if !(2..=80).contains(&js_len(&display_name)) {
        return Err(plain_error(
            StatusCode::BAD_REQUEST,
            "Informe o seu nome (entre 2 e 80 caracteres).",
        ));
    }
    if js_len(&password) < 8 {
        return Err(plain_error(
            StatusCode::BAD_REQUEST,
            "Escolha uma senha com pelo menos 8 caracteres.",
        ));
    }
    let is_https = is_https(&headers);
    let result = run_auth_write(&state, move |manager| async move {
        let pool = lease_pool(&manager)?;
        let (account, created) = manager
            .register_personal_user_with_session(&username, &display_name, &password, is_https)
            .await
            .map_err(|err| match err {
                AuthSessionError::UserExists(_) => plain_error(
                    StatusCode::CONFLICT,
                    format!("O utilizador @{username} já existe. Escolha outro ou faça login."),
                ),
                other => unexpected_auth_error(other),
            })?;
        // persistAllUsersAndProfiles: Map de perfis + Map de progresso (mesmo
        // que vazias, como `Array.from(map.entries())`).
        let mut profiles = map_entries(&load_namespace(pool, USER_PROFILES_NAMESPACE).await?);
        upsert_entry(
            &mut profiles,
            &username,
            personal_profile(&display_name, &assistant_name, experience_mode),
        );
        save_namespace(pool, USER_PROFILES_NAMESPACE, &map_entries_value(&profiles)).await?;
        let learning = map_entries(&load_namespace(pool, LEARNING_PROGRESS_NAMESPACE).await?);
        save_namespace(
            pool,
            LEARNING_PROGRESS_NAMESPACE,
            &map_entries_value(&learning),
        )
        .await?;
        Ok(AuthResponse::created(json!({
            "status": "authenticated",
            "user_id": account.username,
            "role": account.role.as_str(),
            "display_name": account.display_name,
            "assistant_name": assistant_name,
            "experience_mode": experience_mode,
            "session_token": created.session.session_id,
        }))
        .with_cookies(created.set_cookie))
    })
    .await;
    let response = result?;
    ensure_agent_packages_for_auth_response(&state, &response).await;
    Ok(response)
}
// 19. `POST /auth/local-security/setup` (admin): configura/desliga o PIN ou a
// credencial biométrica/facial.
///
// O snapshot é mutado como o objeto `serverState.localSecurity` do Node
// (campos preservados) e regravado inteiro. Diferença declarada: o Node muta a
// memória antes de validar a senha de fallback (um 400 deixava o objeto
// alterado até o próximo boot); aqui nada é persistido quando a validação
// falha.
async fn local_security_setup(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<AuthResponse, AuthRouteError> {
    if session.role != Role::Admin {
        return Err(plain_error(
            StatusCode::FORBIDDEN,
            "Apenas administradores podem configurar a segurança local.",
        ));
    }
    let body = body_value(body);
    let method = match body.get("method").filter(|value| js_truthy(value)) {
        Some(value) => js_to_string(value),
        None => "none".to_owned(),
    };
    run_auth_write(&state, move |manager| async move {
        let pool = lease_pool(&manager)?;
        let current = load_namespace(pool, LOCAL_SECURITY_NAMESPACE).await?;
        let mut ls = match current {
            Value::Object(fields) => fields,
            _ => Map::new(),
        };
        match method.as_str() {
            "none" => {
                ls.insert("enabled".to_owned(), Value::Bool(false));
                ls.insert("method".to_owned(), Value::from("none"));
                ls.insert("failedAttempts".to_owned(), Value::from(0));
                ls.insert("lockedUntilMs".to_owned(), Value::from(0));
                for key in [
                    "passwordSalt",
                    "passwordHash",
                    "webauthnCredentialId",
                    "webauthnPublicKey",
                ] {
                    ls.remove(key);
                }
                save_namespace(pool, LOCAL_SECURITY_NAMESPACE, &Value::Object(ls)).await?;
                Ok(AuthResponse::ok(json!({ "status": "disabled" })))
            }
            "password" => {
                let password = body_string(&body, "password");
                if js_len(&password) < 4 {
                    return Err(plain_error(
                        StatusCode::BAD_REQUEST,
                        "A senha/PIN deve ter pelo menos 4 caracteres.",
                    ));
                }
                let (salt, hash) = hash_local_secret(&password)?;
                ls.insert("enabled".to_owned(), Value::Bool(true));
                ls.insert("method".to_owned(), Value::from("password"));
                ls.insert("failedAttempts".to_owned(), Value::from(0));
                ls.insert("lockedUntilMs".to_owned(), Value::from(0));
                ls.insert("passwordSalt".to_owned(), Value::from(salt));
                ls.insert("passwordHash".to_owned(), Value::from(hash));
                ls.remove("webauthnCredentialId");
                ls.remove("webauthnPublicKey");
                save_namespace(pool, LOCAL_SECURITY_NAMESPACE, &Value::Object(ls)).await?;
                Ok(AuthResponse::ok(
                    json!({ "status": "enabled", "method": "password" }),
                ))
            }
            "biometric" | "face" => {
                let credential_id = js_trim(&body_string(&body, "credentialId")).to_owned();
                if credential_id.is_empty() {
                    return Err(plain_error(
                        StatusCode::BAD_REQUEST,
                        "Credencial biométrica/facial obrigatória.",
                    ));
                }
                let public_key = body_string(&body, "publicKey");
                let fallback = body_string(&body, "password");
                // Valida antes de mutar: o snapshot só muda com entrada válida.
                if !fallback.is_empty() && js_len(&fallback) < 4 {
                    return Err(plain_error(
                        StatusCode::BAD_REQUEST,
                        "A senha de fallback deve ter pelo menos 4 caracteres.",
                    ));
                }
                ls.insert("enabled".to_owned(), Value::Bool(true));
                ls.insert("method".to_owned(), Value::from(method.clone()));
                ls.insert("failedAttempts".to_owned(), Value::from(0));
                ls.insert("lockedUntilMs".to_owned(), Value::from(0));
                ls.insert(
                    "webauthnCredentialId".to_owned(),
                    Value::from(credential_id),
                );
                ls.insert("webauthnPublicKey".to_owned(), Value::from(public_key));
                if fallback.is_empty() {
                    ls.remove("passwordSalt");
                    ls.remove("passwordHash");
                } else {
                    let (salt, hash) = hash_local_secret(&fallback)?;
                    ls.insert("passwordSalt".to_owned(), Value::from(salt));
                    ls.insert("passwordHash".to_owned(), Value::from(hash));
                }
                save_namespace(pool, LOCAL_SECURITY_NAMESPACE, &Value::Object(ls)).await?;
                Ok(AuthResponse::ok(
                    json!({ "status": "enabled", "method": method }),
                ))
            }
            _ => Err(plain_error(
                StatusCode::BAD_REQUEST,
                "Método de segurança inválido.",
            )),
        }
    })
    .await
}
// 20. `POST /auth/local-security/unlock`: PIN/credencial local emite a sessão
// do admin.
async fn local_security_unlock(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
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
            "Desbloqueio disponível apenas em localhost.",
        ));
    }
    let body = body_value(body);
    let is_https = is_https(&headers);
    run_auth_write(&state, move |manager| async move {
        let pool = lease_pool(&manager)?;
        let mut ls = load_namespace(pool, LOCAL_SECURITY_NAMESPACE).await?;
        if !ls.get("enabled").is_some_and(js_truthy) {
            return Err(plain_error(
                StatusCode::BAD_REQUEST,
                "Segurança local não está habilitada.",
            ));
        }
        let now_ms = crate::auth::now_ms();
        let locked_until = ls.get("lockedUntilMs").and_then(Value::as_i64).unwrap_or(0);
        if locked_until > now_ms {
            return Err(rate_limited(format!(
                "Muitas tentativas. Tente novamente em {}s.",
                (locked_until - now_ms + 999) / 1_000
            )));
        }
        if locked_until > 0 {
            clear_local_security_lockout(&mut ls);
            save_namespace(pool, LOCAL_SECURITY_NAMESPACE, &ls).await?;
        }
        let password = body_string(&body, "password");
        let credential_id = js_trim(&body_string(&body, "credentialId")).to_owned();
        let password_hash = local_security_text(&ls, "passwordHash");
        if !password.is_empty() && password_hash.is_empty() {
            return Err(plain_error(
                StatusCode::BAD_REQUEST,
                "Fallback por senha não configurado.",
            ));
        }
        let challenge = body_string(&body, "challenge");
        // Fallback por senha: vale sempre que houver hash (inclusive biométrico).
        if !password.is_empty() && !password_hash.is_empty() {
            let salt = local_security_text(&ls, "passwordSalt");
            if salt.is_empty() || !verify_account_password(&password, &salt, &password_hash) {
                return reject_local_security_unlock(pool, &mut ls, "Senha/PIN inválido.").await;
            }
        } else if ls.get("method").and_then(Value::as_str) == Some("password") {
            if password.is_empty() {
                return Err(plain_error(
                    StatusCode::BAD_REQUEST,
                    "Senha/PIN obrigatório.",
                ));
            }
            let salt = local_security_text(&ls, "passwordSalt");
            if salt.is_empty()
                || password_hash.is_empty()
                || !verify_account_password(&password, &salt, &password_hash)
            {
                return reject_local_security_unlock(pool, &mut ls, "Senha/PIN inválido.").await;
            }
        } else {
            // biometric/face: credentialId + challenge (best-effort, sem
            // verificação criptográfica completa, como no Express).
            let expected = local_security_text(&ls, "webauthnCredentialId");
            if credential_id.is_empty() || credential_id != expected {
                return reject_local_security_unlock(
                    pool,
                    &mut ls,
                    "Credencial biométrica não reconhecida.",
                )
                .await;
            }
            match current_local_challenge() {
                Some(stored) if stored.value == challenge => {
                    if stored.expires_at_ms < crate::auth::now_ms() {
                        return reject_local_security_unlock(
                            pool,
                            &mut ls,
                            "Desafio de segurança expirado.",
                        )
                        .await;
                    }
                }
                _ => {
                    return reject_local_security_unlock(
                        pool,
                        &mut ls,
                        "Desafio de segurança inválido ou expirado.",
                    )
                    .await;
                }
            }
            // Uso único: consumido só depois de todas as checagens.
            clear_local_challenge();
        }
        clear_local_security_lockout(&mut ls);
        save_namespace(pool, LOCAL_SECURITY_NAMESPACE, &ls).await?;
        let admin = manager
            .user("admin")
            .filter(|user| user.is_active)
            .ok_or_else(|| {
                plain_error(StatusCode::SERVICE_UNAVAILABLE, "Conta local indisponível.")
            })?;
        let created = manager
            .create_session_for_user(&admin, is_https)
            .await
            .map_err(unexpected_auth_error)?;
        Ok(AuthResponse::ok(json!({
            "status": "unlocked",
            "user_id": admin.username,
            "role": admin.role.as_str(),
            "session_token": created.session.session_id,
        }))
        .with_cookies(created.set_cookie))
    })
    .await
}
// 10. `POST /auth/logout`: sem `requireAuth`; sempre limpa os cookies.
async fn logout(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<AuthResponse, AuthRouteError> {
    let is_https = is_https(&headers);
    let session_id = crate::auth::session_credential(&headers);
    run_auth_write(&state, move |manager| async move {
        let cookies = manager
            .logout(session_id.as_deref(), is_https)
            .await
            .map_err(unexpected_auth_error)?;
        Ok(AuthResponse::ok(json!({ "status": "logged_out" })).with_cookies(cookies))
    })
    .await
}
// Erros do `POST /auth/change-password` na ordem/forma do Node.
fn change_password_error(err: AuthSessionError) -> AuthRouteError {
    match err {
        e @ AuthSessionError::NewPasswordTooShort => {
            plain_error(StatusCode::BAD_REQUEST, e.to_string())
        }
        e @ AuthSessionError::CurrentPasswordRequired => detail_error(
            StatusCode::BAD_REQUEST,
            "current_password_required",
            e.to_string(),
        ),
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
// 11. `POST /auth/change-password`.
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
// 13. `POST /auth/users` (admin).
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
    let result = run_auth_write(&state, move |manager| async move {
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
    .await;
    let response = result?;
    ensure_agent_packages_for_auth_response(&state, &response).await;
    Ok(response)
}
// 14. `PUT /auth/users/:username/password` (admin).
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
// 15. `PATCH /auth/users/:username/status` (admin).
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
// 16. `POST /mobile/pair`: token efêmero de dispositivo (nada é persistido).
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
    use super::{iso_from_ms, local_challenge_slot, run_auth_write, AuthRouteError};
    use crate::auth::test_support::{fixture, Fixture, FixtureBuilder};
    use crate::control_plane::password_hash::{hash_password, STORED_SEPARATOR};
    use crate::writer::DomainWriter;
    use crate::{build_app, state::AppState};
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use axum::routing::post;
    use axum::Router;
    use calmon_storage::WriterCoordinator;
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use sqlx::Row;
    use std::sync::Arc;
    use std::time::Duration;
    use tower::ServiceExt;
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
    async fn send(state: AppState, uri: &str, headers: &[(&str, &str)]) -> Reply {
        send_full(state, Method::GET, uri, headers, None).await
    }
    async fn app() -> (AppState, Fixture) {
        let fixture = fixture().await;
        let state = AppState::new("4.3.0").with_storage(fixture.db.clone());
        (state, fixture)
    }
    async fn app_with_snapshots(
        snapshots: Vec<(&'static str, Value)>,
        include_prefixed_username: bool,
    ) -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        if include_prefixed_username {
            sqlx::query(
                "INSERT INTO auth_users (username, display_name, role, is_active, must_change_password, salt, password_hash, created_at, updated_at) VALUES ('fb_local', 'FB Local', 'developer', 1, 0, 'salt', 'hash', '2026-01-02', '2026-01-02')",
            )
            .execute(builder.pool())
            .await
            .unwrap();
        }
        sqlx::query(
            "CREATE TABLE app_state_snapshots (namespace TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL)",
        )
        .execute(builder.pool())
        .await
        .unwrap();
        for (namespace, payload) in snapshots {
            sqlx::query(
                "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at) VALUES (?1, ?2, '2026-01-01T00:00:00.000Z')",
            )
            .bind(namespace)
            .bind(payload.to_string())
            .execute(builder.pool())
            .await
            .unwrap();
        }
        let fixture = builder.finish().await;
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
        (state.with_auth_writer(Arc::new(writer)), fixture, lease_dir)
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
    #[tokio::test]
    async fn auth_mode_usa_header_de_loopback_do_proxy() {
        let (state, _fixture) = app().await;
        let reply = send(state, "/api/v1/auth/mode", &[("X-Calmon-Loopback", "1")]).await;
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
        let reply = send(
            state,
            "/api/v1/auth/mode",
            &[("X-Calmon-Loopback", "talvez")],
        )
        .await;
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
        let reply = send(state, "/api/v1/auth/me", &[("x-calmon-session", SESSION)]).await;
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
        assert!(reply.json["permissions"]
            .as_array()
            .unwrap()
            .contains(&json!("profile:read")));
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
    async fn auth_profiles_usa_sqlite_e_nao_filtra_prefixo_de_usuario() {
        let profile_snapshot = json!([
            ["ana", {"displayName": "Ana", "assistantName": "Ana IA", "experienceMode": "simple", "avatarIcon": ""}],
            ["fb_local", {"displayName": "FB Local", "assistantName": "Local IA", "experienceMode": "simple", "avatarIcon": "F"}]
        ]);
        let (state, _fixture) =
            app_with_snapshots(vec![("user_profiles", profile_snapshot)], true).await;
        let reply = send(state, "/api/v1/auth/profiles", &[]).await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(
            reply.json,
            json!({"profiles": [
                {"username": "ana", "display_name": "Ana", "assistant_name": "Ana IA", "experience_mode": "simple", "role": "admin", "avatar_icon": "A"},
                {"username": "carla", "display_name": "carla", "assistant_name": "Calmon IA", "experience_mode": "engineering", "role": "auditor", "avatar_icon": "C"},
                {"username": "dora", "display_name": "dora", "assistant_name": "Calmon IA", "experience_mode": "engineering", "role": "developer", "avatar_icon": "D"},
                {"username": "fb_local", "display_name": "FB Local", "assistant_name": "Local IA", "experience_mode": "simple", "role": "developer", "avatar_icon": "F"}
            ]})
        );
    }
    #[tokio::test]
    async fn auth_profiles_sem_storage_responde_503() {
        let state = AppState::new("4.3.0");
        let reply = send(state, "/api/v1/auth/profiles", &[]).await;
        assert_eq!(reply.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(reply.json["code"], "service_unavailable");
    }
    #[tokio::test]
    async fn auth_users_exige_admin() {
        let (state, _fixture) = app().await;
        let reply = send(
            state,
            "/api/v1/auth/users",
            &[("x-calmon-session", AUDITOR)],
        )
        .await;
        assert_eq!(reply.status, StatusCode::FORBIDDEN);
        assert_eq!(
            reply.json,
            json!({"detail": "Apenas administradores podem gerir contas.", "code": "forbidden"})
        );
    }
    #[tokio::test]
    async fn auth_users_lista_o_estado_do_sqlite() {
        let (state, _fixture) = app().await;
        let reply = send(
            state,
            "/api/v1/auth/users",
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json["users"].as_array().unwrap().len(), 4);
        assert_eq!(reply.json["users"][0]["username"], "ana");
        assert_eq!(reply.json["users"][1]["username"], "beto");
        assert_eq!(reply.json["users"][1]["is_active"], false);
        assert_eq!(reply.json["users"][0]["created_at"], "2026-01-01");
    }
    #[tokio::test]
    async fn user_profile_le_do_snapshot_sqlite() {
        let snapshot = json!([["ana", {"displayName": "Ana", "assistantName": "Ana IA", "experienceMode": "simple"}]]);
        let (state, _fixture) = app_with_snapshots(vec![("user_profiles", snapshot)], false).await;
        let reply = send(
            state,
            "/api/v1/user/profile",
            &[("x-calmon-session", SESSION)],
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
            &[("x-calmon-session", SESSION)],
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
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json["completed_modules"], json!([]));
        assert!(reply.json["updated_at"].as_str().unwrap().ends_with('Z'));
    }
    #[tokio::test]
    async fn learning_progress_le_do_snapshot_sqlite() {
        let snapshot = json!([["ana", {"completed_modules": ["m1", "m2"], "updated_at": "2026-01-01T00:00:00.000Z"}]]);
        let (state, _fixture) =
            app_with_snapshots(vec![("learning_progress", snapshot)], false).await;
        let reply = send(
            state,
            "/api/v1/learning/progress",
            &[("x-calmon-session", SESSION)],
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
        let snapshot = json!([["ana", {"username": "carla", "completed_modules": ["m1"], "updated_at": "2026-01-01T00:00:00.000Z"}]]);
        let (state, _fixture) =
            app_with_snapshots(vec![("learning_progress", snapshot)], false).await;
        let reply = send(
            state,
            "/api/v1/learning/progress",
            &[("x-calmon-session", SESSION)],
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
    async fn novo_usuario_recebe_pacotes_dos_44_agentes_no_primeiro_acesso() {
        let blueprints =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../agent-blueprints");
        std::env::set_var(
            "CALMON_AGENT_BLUEPRINTS_DIR",
            std::fs::canonicalize(blueprints).unwrap(),
        );
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("brain.db");
        let backups_dir = dir.path().join("backups");
        calmon_storage::migrate_product_database_at_path(&db_path, &backups_dir, 1).unwrap();
        let storage = calmon_storage::ReadOnlyDb::connect(&db_path).await.unwrap();
        let lease_dir = tempfile::tempdir().unwrap();
        let auth_writer = DomainWriter::new(
            "auth",
            &db_path,
            Arc::new(WriterCoordinator::new(lease_dir.path())),
            Duration::from_millis(2_000),
        );
        let agents_writer = DomainWriter::new(
            "agents",
            &db_path,
            Arc::new(WriterCoordinator::new(lease_dir.path())),
            Duration::from_millis(2_000),
        );
        let state = AppState::new("4.3.0")
            .with_storage(Arc::new(storage))
            .with_auth_writer(Arc::new(auth_writer))
            .with_agents_writer(Arc::new(agents_writer));
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/auth/register-personal",
            &json_body_headers(None),
            Some(
                r#"{"username":"novo.user","display_name":"Novo Usuário","password":"Senha@2026","experience_mode":"simple"}"#,
            ),
        )
        .await;
        assert_eq!(reply.status, StatusCode::CREATED);
        assert_eq!(reply.json["user_id"], "novo.user");
        let check = calmon_storage::ReadOnlyDb::connect(&db_path).await.unwrap();
        let cores = check
            .fetch_all(
                "SELECT count(*) AS total FROM agent_cores WHERE owner_user_id = ?1",
                &[calmon_storage::Param::Text("novo.user".to_owned())],
            )
            .await
            .unwrap();
        assert_eq!(cores[0].get::<i64, _>("total"), 44);
        let refs = check
            .fetch_all(
                "SELECT count(*) AS total FROM agent_references WHERE owner_user_id = ?1",
                &[calmon_storage::Param::Text("novo.user".to_owned())],
            )
            .await
            .unwrap();
        assert!(refs[0].get::<i64, _>("total") > 0);
    }

    #[tokio::test]
    async fn register_personal_cria_conta_perfil_progresso_e_sessao() {
        let (state, fixture, _lease) = writable_app().await;
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/auth/register-personal",
            &json_body_headers(None),
            Some(
                r#"{"username":"  Nova.User ","display_name":"  Nova Pessoa  ","password":"Senha@2026","assistant_name":"  Nina  ","experience_mode":"engineering"}"#,
            ),
        )
        .await;
        assert_eq!(reply.status, StatusCode::CREATED);
        assert_eq!(reply.json["status"], "authenticated");
        assert_eq!(reply.json["user_id"], "nova.user");
        assert_eq!(reply.json["role"], "developer");
        assert_eq!(reply.json["display_name"], "Nova Pessoa");
        assert_eq!(reply.json["assistant_name"], "Nina");
        assert_eq!(reply.json["experience_mode"], "engineering");
        let token = reply.json["session_token"].as_str().unwrap();
        assert_eq!(reply.set_cookie.len(), 2);
        assert!(reply.set_cookie[0].starts_with(&format!("calmon_session={token};")));
        let rows = fixture
            .db
            .fetch_all(
                "SELECT display_name, role, is_active, must_change_password \
                 FROM auth_users WHERE username = 'nova.user'",
                &[],
            )
            .await
            .unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].get::<String, _>("display_name"), "Nova Pessoa");
        assert_eq!(rows[0].get::<String, _>("role"), "developer");
        assert_eq!(rows[0].get::<i64, _>("is_active"), 1);
        assert_eq!(rows[0].get::<i64, _>("must_change_password"), 0);
        let sessions = fixture
            .db
            .fetch_all(
                "SELECT username FROM auth_sessions WHERE session_id = ?1",
                &[calmon_storage::Param::Text(token.to_owned())],
            )
            .await
            .unwrap();
        assert_eq!(sessions.len(), 1);
        let profiles = snapshot_json(&fixture, "user_profiles").await;
        assert_eq!(profiles[0][0], "nova.user");
        assert_eq!(profiles[0][1]["avatarIcon"], "N");
        assert_eq!(profiles[0][1]["developerRole"], "Engenharia & IA");
        assert_eq!(profiles[0][1]["seniorityLevel"], "senior");
        assert_eq!(profiles[0][1]["assistantName"], "Nina");
        assert_eq!(profiles[0][1]["experienceMode"], "engineering");
        // persistAllUsersAndProfiles grava o namespace, mesmo vazio.
        assert_eq!(
            snapshot_json(&fixture, "learning_progress").await,
            json!([])
        );
    }
    #[tokio::test]
    async fn register_personal_valida_campos_na_ordem_do_express() {
        let (state, _fixture, _lease) = writable_app().await;
        for (body, detail) in [
            (
                r#"{"username":"ab","display_name":"x","password":"curta"}"#,
                "Use entre 3 e 32 caracteres no utilizador (letras, números, ponto ou traço).",
            ),
            (
                r#"{"username":"valido","display_name":" x ","password":"Senha@2026"}"#,
                "Informe o seu nome (entre 2 e 80 caracteres).",
            ),
            (
                r#"{"username":"valido","display_name":"Valido","password":"curta"}"#,
                "Escolha uma senha com pelo menos 8 caracteres.",
            ),
        ] {
            let reply = send_full(
                state.clone(),
                Method::POST,
                "/api/v1/auth/register-personal",
                &json_body_headers(None),
                Some(body),
            )
            .await;
            assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(reply.json, json!({"detail": detail, "code": "api_error"}));
        }
        // Usuário existente no SQLite: conflito só depois dos campos válidos.
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/auth/register-personal",
            &json_body_headers(None),
            Some(r#"{"username":"ANA","display_name":"Ana","password":"Senha@2026"}"#),
        )
        .await;
        assert_eq!(reply.status, StatusCode::CONFLICT);
        assert_eq!(
            reply.json,
            json!({
                "detail": "O utilizador @ana já existe. Escolha outro ou faça login.",
                "code": "api_error",
            })
        );
    }
    #[tokio::test]
    async fn register_personal_acima_do_limite_responde_429() {
        let (state, _fixture, _lease) = writable_app().await;
        for _ in 0..5 {
            state
                .rate_limiter
                .check("auth/register", "127.0.0.1", 5, 60 * 60_000);
        }
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/auth/register-personal",
            &json_body_headers(None),
            Some(r#"{"username":"valido","display_name":"Valido","password":"Senha@2026"}"#),
        )
        .await;
        assert_eq!(reply.status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(reply.json["code"], "rate_limited");
        assert!(reply.json["detail"]
            .as_str()
            .unwrap()
            .starts_with("Limite de registros atingido."));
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
            .fetch_all(
                "SELECT session_id FROM auth_sessions WHERE session_id = 'sess-ana'",
                &[],
            )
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
            Some(r#"{"current_password":"AdminSenha@2026!","new_password":"NovaSenha@2026!Ok"}"#),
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
        assert_eq!(
            created.json,
            json!({"status": "created", "username": "zara"})
        );
        let duplicated = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/users",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"username":"zara","display_name":"Zara","password":"ZaraSenha@2026!"}"#),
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
        assert_eq!(
            status.json,
            json!({"status": "updated", "is_active": false})
        );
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
        let reply = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/logout",
            &[],
            None,
        )
        .await;
        assert_eq!(reply.status, StatusCode::NOT_FOUND);
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/auth/register-personal",
            &json_body_headers(None),
            Some("{}"),
        )
        .await;
        assert_eq!(reply.status, StatusCode::NOT_FOUND);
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
    // ---------- segurança local, perfil e progresso ----------
    /// O desafio fica num slot do processo (como no `serverState` do Node):
    /// os testes que o usam rodam em série para não se sobrescreverem.
    fn challenge_guard() -> std::sync::MutexGuard<'static, ()> {
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
    /// JSON gravado em `app_state_snapshots` para o namespace.
    async fn snapshot_json(fixture: &Fixture, namespace: &str) -> Value {
        let rows = fixture
            .db
            .fetch_all(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1",
                &[calmon_storage::Param::Text(namespace.to_owned())],
            )
            .await
            .unwrap();
        assert_eq!(rows.len(), 1, "namespace {namespace}");
        serde_json::from_str(&rows[0].get::<String, _>("payload_json")).unwrap()
    }
    #[tokio::test]
    async fn local_security_status_le_o_snapshot_e_o_default() {
        let (state, _fixture, _lease) = writable_app().await;
        let reply = send(state, "/api/v1/auth/local-security", &[]).await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(
            reply.json,
            json!({
                "enabled": false,
                "method": "none",
                "hasCredential": false,
                "credentialId": null,
                "hasPasswordFallback": false,
            })
        );
        let (state, _fixture, _lease) = writable_app_with(Some(
            r#"{"enabled":true,"method":"biometric","webauthnCredentialId":"cred-9","passwordHash":"h"}"#,
        ))
        .await;
        let reply = send(state, "/api/v1/auth/local-security", &[]).await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(
            reply.json,
            json!({
                "enabled": true,
                "method": "biometric",
                "hasCredential": true,
                "credentialId": "cred-9",
                "hasPasswordFallback": true,
            })
        );
    }
    #[tokio::test]
    async fn snapshot_local_security_corrompido_bloqueia_status_e_auto_login() {
        let (state, _fixture, _lease) = writable_app_with(Some("not-json")).await;
        let status = send_full(
            state.clone(),
            Method::GET,
            "/api/v1/auth/local-security",
            &[],
            None,
        )
        .await;
        assert_eq!(status.status, StatusCode::SERVICE_UNAVAILABLE);
        let login = send_full(state, Method::POST, "/api/v1/auth/local", &[], None).await;
        assert_eq!(login.status, StatusCode::SERVICE_UNAVAILABLE);
        assert!(login.set_cookie.is_empty());
    }

    #[tokio::test]
    async fn local_security_status_sem_storage_responde_503() {
        let state = AppState::new("4.3.0");
        let reply = send(state, "/api/v1/auth/local-security", &[]).await;
        assert_eq!(reply.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(reply.json["code"], "service_unavailable");
    }
    #[tokio::test]
    async fn local_security_status_e_challenge_fora_de_loopback_respondem_403() {
        let (state, _fixture, _lease) = writable_app().await;
        for uri in [
            "/api/v1/auth/local-security",
            "/api/v1/auth/local-security/challenge",
        ] {
            let reply = send(state.clone(), uri, &[("x-forwarded-for", "203.0.113.10")]).await;
            assert_eq!(reply.status, StatusCode::FORBIDDEN, "{uri}");
            assert_eq!(
                reply.json,
                json!({"detail": "Disponível apenas em localhost.", "code": "forbidden"}),
                "{uri}"
            );
        }
    }
    #[tokio::test]
    async fn local_security_challenge_emite_desafio_base64url() {
        let _guard = challenge_guard();
        let (state, _fixture, _lease) = writable_app().await;
        let reply = send(state, "/api/v1/auth/local-security/challenge", &[]).await;
        assert_eq!(reply.status, StatusCode::OK);
        let challenge = reply.json["challenge"].as_str().unwrap();
        // 32 bytes em base64url sem padding.
        assert_eq!(challenge.len(), 43);
        assert!(challenge
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    }
    #[tokio::test]
    async fn local_security_setup_password_persiste_hash_e_none_desliga() {
        let (state, fixture, _lease) = writable_app().await;
        let reply = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/local-security/setup",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"method":"password","password":"1234"}"#),
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(
            reply.json,
            json!({"status": "enabled", "method": "password"})
        );
        let status = send(state.clone(), "/api/v1/auth/local-security", &[]).await;
        assert_eq!(status.json["enabled"], true);
        assert_eq!(status.json["method"], "password");
        assert_eq!(status.json["hasPasswordFallback"], true);
        let stored = snapshot_json(&fixture, "local_security").await;
        assert_eq!(stored["enabled"], true);
        assert_eq!(stored["method"], "password");
        assert_eq!(stored["passwordSalt"].as_str().unwrap().len(), 32);
        assert_eq!(stored["passwordHash"].as_str().unwrap().len(), 128);
        // O PIN nunca aparece em claro no snapshot.
        for value in stored.as_object().unwrap().values() {
            assert_ne!(value, &json!("1234"));
        }
        // /auth/local passa a ser bloqueado enquanto a segurança local existe.
        let blocked = send_full(state.clone(), Method::POST, "/api/v1/auth/local", &[], None).await;
        assert_eq!(blocked.status, StatusCode::FORBIDDEN);
        assert_eq!(blocked.json["code"], "local_security_enabled");
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/auth/local-security/setup",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"method":"none"}"#),
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json, json!({"status": "disabled"}));
        let stored = snapshot_json(&fixture, "local_security").await;
        assert_eq!(stored["enabled"], false);
        assert_eq!(stored["method"], "none");
        assert!(stored.get("passwordHash").is_none());
        assert!(stored.get("passwordSalt").is_none());
    }
    #[tokio::test]
    async fn local_security_setup_valida_pin_metodo_e_credencial() {
        let (state, _fixture, _lease) = writable_app().await;
        for (body, detail) in [
            (
                r#"{"method":"password","password":"123"}"#,
                "A senha/PIN deve ter pelo menos 4 caracteres.",
            ),
            (
                r#"{"method":"biometric"}"#,
                "Credencial biométrica/facial obrigatória.",
            ),
            (
                r#"{"method":"biometric","credentialId":"c","password":"1"}"#,
                "A senha de fallback deve ter pelo menos 4 caracteres.",
            ),
            (r#"{"method":"magic"}"#, "Método de segurança inválido."),
        ] {
            let reply = send_full(
                state.clone(),
                Method::POST,
                "/api/v1/auth/local-security/setup",
                &json_body_headers(Some(SESSION)),
                Some(body),
            )
            .await;
            assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(
                reply.json,
                json!({"detail": detail, "code": "api_error"}),
                "{body}"
            );
        }
    }
    #[tokio::test]
    async fn local_security_setup_exige_sessao_e_admin() {
        let (state, _fixture, _lease) = writable_app().await;
        let no_session = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/local-security/setup",
            &json_body_headers(None),
            Some("{}"),
        )
        .await;
        assert_eq!(no_session.status, StatusCode::UNAUTHORIZED);
        assert_eq!(no_session.json["code"], "unauthorized");
        let denied = send_full(
            state,
            Method::POST,
            "/api/v1/auth/local-security/setup",
            &json_body_headers(Some(AUDITOR)),
            Some("{}"),
        )
        .await;
        assert_eq!(denied.status, StatusCode::FORBIDDEN);
        assert_eq!(
            denied.json,
            json!({
                "detail": "Apenas administradores podem configurar a segurança local.",
                "code": "forbidden",
            })
        );
    }
    #[tokio::test]
    async fn local_security_setup_repetido_substitui_o_pin() {
        let (state, _fixture, _lease) = writable_app().await;
        for pin in ["1234", "5678"] {
            let reply = send_full(
                state.clone(),
                Method::POST,
                "/api/v1/auth/local-security/setup",
                &json_body_headers(Some(SESSION)),
                Some(&format!(r#"{{"method":"password","password":"{pin}"}}"#)),
            )
            .await;
            assert_eq!(reply.status, StatusCode::OK, "{pin}");
        }
        let old = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/local-security/unlock",
            &json_body_headers(None),
            Some(r#"{"password":"1234"}"#),
        )
        .await;
        assert_eq!(old.status, StatusCode::UNAUTHORIZED);
        let new = send_full(
            state,
            Method::POST,
            "/api/v1/auth/local-security/unlock",
            &json_body_headers(None),
            Some(r#"{"password":"5678"}"#),
        )
        .await;
        assert_eq!(new.status, StatusCode::OK);
        assert_eq!(new.json["status"], "unlocked");
    }
    #[tokio::test]
    async fn local_security_unlock_com_pin_emite_sessao() {
        let (state, _fixture, _lease) = writable_app().await;
        let setup = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/local-security/setup",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"method":"password","password":"1234"}"#),
        )
        .await;
        assert_eq!(setup.status, StatusCode::OK);
        let reply = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/local-security/unlock",
            &json_body_headers(None),
            Some(r#"{"password":"1234"}"#),
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json["status"], "unlocked");
        assert_eq!(reply.json["user_id"], "admin");
        assert_eq!(reply.json["role"], "admin");
        assert_eq!(reply.set_cookie.len(), 2);
        let token = reply.json["session_token"].as_str().unwrap().to_owned();
        let me = send(state, "/api/v1/auth/me", &[("x-calmon-session", &token)]).await;
        assert_eq!(me.status, StatusCode::OK);
        assert_eq!(me.json["username"], "admin");
        assert_eq!(me.json["role"], "admin");
    }
    #[tokio::test]
    async fn local_security_unlock_pin_errado_e_lockout_429() {
        let (state, _fixture, _lease) = writable_app().await;
        send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/local-security/setup",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"method":"password","password":"1234"}"#),
        )
        .await;
        let wrong = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/local-security/unlock",
            &json_body_headers(None),
            Some(r#"{"password":"0000"}"#),
        )
        .await;
        assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);
        assert_eq!(
            wrong.json,
            json!({"detail": "Senha/PIN inválido.", "code": "unauthorized"})
        );
        // A tentativa acima já consumiu 1 do bucket compartilhado
        // `auth/local` (10 por minuto, como no Node).
        for _ in 0..9 {
            state
                .rate_limiter
                .check("auth/local", "127.0.0.1", 10, 60_000);
        }
        let locked = send_full(
            state,
            Method::POST,
            "/api/v1/auth/local-security/unlock",
            &json_body_headers(None),
            Some(r#"{"password":"1234"}"#),
        )
        .await;
        assert_eq!(locked.status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(locked.json["code"], "rate_limited");
        assert!(locked.json["detail"]
            .as_str()
            .unwrap()
            .starts_with("Muitas tentativas."));
    }
    #[tokio::test]
    async fn password_login_lockout_persistente_sobrevive_a_novo_app_state() {
        let (state, fixture, lease_dir) = writable_app().await;
        for attempt in 0..5 {
            let wrong = send_full(
                state.clone(),
                Method::POST,
                "/api/v1/auth/password-login",
                &json_body_headers(None),
                Some(r#"{"username":"ana","password":"senha-incorreta"}"#),
            )
            .await;
            if attempt < 4 {
                assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);
            } else {
                assert_eq!(wrong.status, StatusCode::TOO_MANY_REQUESTS);
            }
        }

        let restarted = AppState::new("4.3.0")
            .with_storage(fixture.db.clone())
            .with_auth_writer(Arc::new(DomainWriter::new(
                "auth",
                fixture.db.path(),
                Arc::new(WriterCoordinator::new(lease_dir.path())),
                Duration::from_millis(2_000),
            )));
        let correct = send_full(
            restarted,
            Method::POST,
            "/api/v1/auth/password-login",
            &json_body_headers(None),
            Some(&format!(
                r#"{{"username":"ana","password":"{ADMIN_PASSWORD}"}}"#
            )),
        )
        .await;
        assert_eq!(correct.status, StatusCode::TOO_MANY_REQUESTS);
    }

    #[tokio::test]
    async fn local_security_lockout_persistente_sobrevive_a_novo_app_state() {
        let (state, fixture, lease_dir) = writable_app().await;
        let setup = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/local-security/setup",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"method":"password","password":"1234"}"#),
        )
        .await;
        assert_eq!(setup.status, StatusCode::OK);

        for attempt in 0..5 {
            let wrong = send_full(
                state.clone(),
                Method::POST,
                "/api/v1/auth/local-security/unlock",
                &json_body_headers(None),
                Some(r#"{"password":"0000"}"#),
            )
            .await;
            if attempt < 4 {
                assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);
            } else {
                assert_eq!(wrong.status, StatusCode::TOO_MANY_REQUESTS);
            }
        }

        // Simula reinício: novo AppState e novo RateLimiter, mesmo SQLite.
        let restarted = AppState::new("4.3.0")
            .with_storage(fixture.db.clone())
            .with_auth_writer(Arc::new(DomainWriter::new(
                "auth",
                fixture.db.path(),
                Arc::new(WriterCoordinator::new(lease_dir.path())),
                Duration::from_millis(2_000),
            )));
        let blocked = send_full(
            restarted,
            Method::POST,
            "/api/v1/auth/local-security/unlock",
            &json_body_headers(None),
            Some(r#"{"password":"1234"}"#),
        )
        .await;
        assert_eq!(blocked.status, StatusCode::TOO_MANY_REQUESTS);
    }

    #[tokio::test]
    async fn local_security_unlock_fora_de_loopback_ou_desabilitada() {
        let (state, _fixture, _lease) = writable_app().await;
        let outside = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/local-security/unlock",
            &[
                ("content-type", "application/json"),
                ("x-forwarded-for", "203.0.113.10"),
            ],
            Some("{}"),
        )
        .await;
        assert_eq!(outside.status, StatusCode::FORBIDDEN);
        assert_eq!(
            outside.json,
            json!({"detail": "Desbloqueio disponível apenas em localhost.", "code": "forbidden"})
        );
        let disabled = send_full(
            state,
            Method::POST,
            "/api/v1/auth/local-security/unlock",
            &json_body_headers(None),
            Some("{}"),
        )
        .await;
        assert_eq!(disabled.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            disabled.json,
            json!({"detail": "Segurança local não está habilitada.", "code": "api_error"})
        );
    }
    #[tokio::test]
    async fn local_security_unlock_biometrico_valida_challenge_de_uso_unico() {
        let _guard = challenge_guard();
        let (state, _fixture, _lease) = writable_app().await;
        let setup = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/local-security/setup",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"method":"biometric","credentialId":"cred-1"}"#),
        )
        .await;
        assert_eq!(setup.status, StatusCode::OK);
        // Credencial errada: 401 antes de olhar o desafio.
        let wrong_credential = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/local-security/unlock",
            &json_body_headers(None),
            Some(r#"{"credentialId":"outra","challenge":"x"}"#),
        )
        .await;
        assert_eq!(wrong_credential.status, StatusCode::UNAUTHORIZED);
        assert_eq!(
            wrong_credential.json,
            json!({"detail": "Credencial biométrica não reconhecida.", "code": "unauthorized"})
        );
        let challenge = send(state.clone(), "/api/v1/auth/local-security/challenge", &[])
            .await
            .json["challenge"]
            .as_str()
            .unwrap()
            .to_owned();
        let body = json!({"credentialId": "cred-1", "challenge": challenge}).to_string();
        let ok = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/local-security/unlock",
            &json_body_headers(None),
            Some(&body),
        )
        .await;
        assert_eq!(ok.status, StatusCode::OK);
        assert_eq!(ok.json["status"], "unlocked");
        // Uso único: o mesmo desafio não vale de novo.
        let again = send_full(
            state,
            Method::POST,
            "/api/v1/auth/local-security/unlock",
            &json_body_headers(None),
            Some(&body),
        )
        .await;
        assert_eq!(again.status, StatusCode::UNAUTHORIZED);
        assert_eq!(
            again.json,
            json!({"detail": "Desafio de segurança inválido ou expirado.", "code": "unauthorized"})
        );
    }
    #[tokio::test]
    async fn local_security_unlock_biometrico_com_challenge_expirado() {
        let _guard = challenge_guard();
        let (state, _fixture, _lease) = writable_app().await;
        send_full(
            state.clone(),
            Method::POST,
            "/api/v1/auth/local-security/setup",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"method":"face","credentialId":"face-1"}"#),
        )
        .await;
        let challenge = send(state.clone(), "/api/v1/auth/local-security/challenge", &[])
            .await
            .json["challenge"]
            .as_str()
            .unwrap()
            .to_owned();
        // Expira o desafio em memória (o TTL real é de 5 minutos).
        {
            let mut slot = local_challenge_slot().lock().unwrap();
            slot.as_mut().unwrap().expires_at_ms = 0;
        }
        let body = json!({"credentialId": "face-1", "challenge": challenge}).to_string();
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/auth/local-security/unlock",
            &json_body_headers(None),
            Some(&body),
        )
        .await;
        assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
        assert_eq!(
            reply.json,
            json!({"detail": "Desafio de segurança expirado.", "code": "unauthorized"})
        );
    }
    #[tokio::test]
    async fn user_profile_post_mescla_coercoes_e_persiste() {
        let (state, fixture, _lease) = writable_app().await;
        let reply = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/user/profile",
            &json_body_headers(Some(SESSION)),
            Some(
                r#"{"displayName":"  Ana Maria  ","experienceMode":"simple","assistantName":"  Maria IA  ","customInstructions":"seja breve"}"#,
            ),
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json["status"], "saved");
        let profile = &reply.json["profile"];
        // displayName do corpo fica cru no perfil, mas é trim/cortado em auth_users.
        assert_eq!(profile["displayName"], "  Ana Maria  ");
        assert_eq!(profile["assistantName"], "Maria IA");
        assert_eq!(profile["experienceMode"], "simple");
        assert_eq!(profile["customInstructions"], "seja breve");
        let rows = fixture
            .db
            .fetch_all(
                "SELECT display_name FROM auth_users WHERE username = 'ana'",
                &[],
            )
            .await
            .unwrap();
        assert_eq!(rows[0].get::<String, _>("display_name"), "Ana Maria");
        let stored = snapshot_json(&fixture, "user_profiles").await;
        assert_eq!(stored[0][0], "ana");
        assert_eq!(stored[0][1]["assistantName"], "Maria IA");
        // Segunda chamada: assistantName vazio mantém o anterior e o modo volta
        // ao padrão `engineering`.
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/user/profile",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"assistantName":""}"#),
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json["profile"]["assistantName"], "Maria IA");
        assert_eq!(reply.json["profile"]["experienceMode"], "engineering");
        assert_eq!(reply.json["profile"]["displayName"], "  Ana Maria  ");
    }
    #[tokio::test]
    async fn user_profile_post_sem_sessao_responde_401() {
        let (state, _fixture, _lease) = writable_app().await;
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/user/profile",
            &json_body_headers(None),
            Some("{}"),
        )
        .await;
        assert_eq!(reply.status, StatusCode::UNAUTHORIZED);
        assert_eq!(reply.json["code"], "unauthorized");
    }
    #[tokio::test]
    async fn learning_progress_post_grava_ultimo_estado() {
        let (state, fixture, _lease) = writable_app().await;
        let reply = send_full(
            state.clone(),
            Method::POST,
            "/api/v1/learning/progress",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"completed_modules":["m1","m2"],"updated_at":"ignorado"}"#),
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json["completed_modules"], json!(["m1", "m2"]));
        assert_ne!(reply.json["updated_at"], "ignorado");
        assert!(reply.json["updated_at"].as_str().unwrap().ends_with('Z'));
        let stored = snapshot_json(&fixture, "learning_progress").await;
        assert_eq!(stored[0][0], "ana");
        assert_eq!(stored[0][1]["completed_modules"], json!(["m1", "m2"]));
        // Não-array vira lista vazia e substitui o estado anterior.
        let reply = send_full(
            state,
            Method::POST,
            "/api/v1/learning/progress",
            &json_body_headers(Some(SESSION)),
            Some(r#"{"completed_modules":"m3"}"#),
        )
        .await;
        assert_eq!(reply.status, StatusCode::OK);
        assert_eq!(reply.json["completed_modules"], json!([]));
        let stored = snapshot_json(&fixture, "learning_progress").await;
        assert_eq!(stored.as_array().unwrap().len(), 1);
        assert_eq!(stored[0][1]["completed_modules"], json!([]));
    }
    #[tokio::test]
    async fn local_security_escritas_nao_sao_expostas_sem_escritor() {
        let builder = FixtureBuilder::new().await;
        sqlx::query(
            "CREATE TABLE app_state_snapshots (\n                namespace TEXT PRIMARY KEY,\n                payload_json TEXT NOT NULL,\n                updated_at TEXT NOT NULL\n            )",
        )
        .execute(builder.pool())
        .await
        .unwrap();
        let fixture = builder.finish().await;
        let state = AppState::new("4.3.0").with_storage(fixture.db.clone());
        for (method, uri) in [
            (Method::GET, "/api/v1/auth/local-security/challenge"),
            (Method::POST, "/api/v1/auth/local-security/unlock"),
            (Method::POST, "/api/v1/auth/local-security/setup"),
            (Method::POST, "/api/v1/user/profile"),
            (Method::POST, "/api/v1/learning/progress"),
        ] {
            let reply = send_full(state.clone(), method.clone(), uri, &[], None).await;
            // Sem escritor as rotas de escrita não existem. Nos caminhos que
            // têm GET migrado, a cadeia do requireAuth roda antes do 405:
            // sem sessão a resposta é 401.
            let expected = if matches!(uri, "/api/v1/user/profile" | "/api/v1/learning/progress") {
                StatusCode::UNAUTHORIZED
            } else {
                StatusCode::NOT_FOUND
            };
            assert_eq!(reply.status, expected, "{method} {uri}");
        }
        // A leitura da segurança local continua migrada.
        let reply = send(state, "/api/v1/auth/local-security", &[]).await;
        assert_eq!(reply.status, StatusCode::OK);
    }
    #[tokio::test]
    async fn handler_de_escrita_de_auth_sem_escritor_responde_503() {
        let (state, _fixture) = app().await;
        let router = Router::new()
            .route("/unlock", post(super::local_security_unlock))
            .with_state(state);
        let response = router
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/unlock")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["code"], "service_unavailable");
        assert!(json["detail"]
            .as_str()
            .unwrap()
            .contains("CALMON_RUST_WRITES=auth"));
    }
}
