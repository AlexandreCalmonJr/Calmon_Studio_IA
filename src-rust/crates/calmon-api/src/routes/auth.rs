//! Domínio `auth` (server/routes/authRouter.ts) — Lote W da Fase 4.
//!
//! ## Enumeração das 24 rotas declaradas no router
//!
//! | # | Rota | Auth / rate limit | Estado / banco | Situação |
//! |---|---|---|---|---|
//! | 1 | `GET /auth/mode` | pública | `CALMON_DEPLOYMENT_MODE` + origem loopback | **migrada** |
//! | 2 | `GET /auth/me` | lê a sessão (sem `requireAuth`) | `auth_sessions`/`auth_users` + `permissionsForRole` | **migrada** |
//! | 3 | `POST /auth/password-login` | rate limit login | scrypt `verifyPassword` + emite sessão | adiada (credencial) |
//! | 4 | `POST /auth/login` | rate limit login | token de admin + emite sessão | adiada (credencial/token) |
//! | 5 | `POST /auth/bootstrap/exchange` | rate limit bootstrap | token inicial de uso único + emite sessão | adiada (credencial/token) |
//! | 6 | `POST /auth/local` | rate limit + loopback | emite sessão; `localSecurity` | adiada (emite sessão) |
//! | 7 | `GET /auth/profiles` | pública | `users`/`userProfiles` (memória) | **migrada** |
//! | 8 | `POST /auth/register-personal` | rate limit registro | cria conta (scrypt) + persiste | adiada (credencial) |
//! | 9 | `POST /auth/firebase-session` | pública | 501 estático (verificação Firebase) | adiada (fronteira Firebase) |
//! | 10 | `POST /auth/logout` | lê a sessão | apaga sessão + `Set-Cookie` | adiada (muta sessão) |
//! | 11 | `POST /auth/change-password` | `requireAuth` | scrypt + invalida sessões | adiada (credencial) |
//! | 12 | `GET /auth/users` | `requireAuth` + admin | `users` (memória) | **migrada** |
//! | 13 | `POST /auth/users` | `requireAuth` + admin | cria conta (scrypt) + persiste | adiada (credencial) |
//! | 14 | `PUT /auth/users/:username/password` | `requireAuth` + admin | scrypt + invalida sessões | adiada (credencial) |
//! | 15 | `PATCH /auth/users/:username/status` | `requireAuth` + admin | `auth_users.is_active` + persiste | adiada (ver abaixo) |
//! | 16 | `POST /mobile/pair` | `requireAuth` | gera token de dispositivo | adiada (geração de token) |
//! | 17 | `GET /auth/local-security` | pública + loopback | `serverState.localSecurity` (hash/PIN) | adiada (cofre local) |
//! | 18 | `GET /auth/local-security/challenge` | pública + loopback | muta `challenge` + random | adiada (cofre local) |
//! | 19 | `POST /auth/local-security/setup` | `requireAuth` + admin | hash de PIN/chave WebAuthn | adiada (credencial) |
//! | 20 | `POST /auth/local-security/unlock` | rate limit + loopback | `verifyPassword`/challenge + emite sessão | adiada (credencial) |
//! | 21 | `GET /user/profile` | `requireAuth` | `userProfiles` (memória) | **migrada** |
//! | 22 | `POST /user/profile` | `requireAuth` | muta perfil + `persistAllUsersAndProfiles` | adiada (escrita) |
//! | 23 | `GET /learning/progress` | `requireAuth` | `learningProgress` (memória) | **migrada** |
//! | 24 | `POST /learning/progress` | `requireAuth` | muta progresso + `persistAllUsersAndProfiles` | adiada (escrita) |
//!
//! O briefing fala em 23 rotas; a contagem real de declarações no router é 24
//! (a documentação de domínios também registra 24).
//!
//! ## Fronteira
//!
//! Nada de credencial foi reimplementado: hashing de senha (scrypt), geração de
//! token, criptografia/cofre e verificação Firebase continuam exclusivamente no
//! Express. Todas as escritas deste router terminam em
//! `persistAllUsersAndProfiles`, que reescreve `auth_users` (inclusive
//! `salt`/`password_hash`) a partir da memória do Node; sem um contrato de
//! credenciais nenhuma escrita migra e `auth` não entra em `CALMON_RUST_WRITES`
//! neste lote. O estado em memória do Node chega às leituras migradas por
//! headers internos (`X-Calmon-Auth-Users`, `X-Calmon-Auth-Profiles`,
//! `X-Calmon-User-Profile`, `X-Calmon-Learning-Progress`): ausente → 503,
//! inválido/acima do teto → 400; o proxy omite (nunca trunca) e o Express atende.

use axum::extract::{Extension, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use calmon_contracts::DetailCodeError;
use calmon_storage::{js_slice, js_trim, js_truthy};
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Map, Value};

use crate::auth::{
    csrf_origin_guard, lookup_session, require_password_change_cleared, require_session, Role,
    SessionUser,
};
use crate::error::ApiError;
use crate::state::AppState;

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
    // Públicas: sem sessão. O Axum só é alcançável em loopback (proxy ou
    // processo local), e a disponibilidade do login local continua derivada da
    // origem, como no Express.
    let public_routes = Router::new()
        .route("/api/v1/auth/mode", get(mode))
        .route("/api/v1/auth/profiles", get(profiles));

    // `GET /auth/me` NÃO usa o `requireAuth` no Express (é ele mesmo quem lê a
    // sessão e responde "Não autenticado."/"Conta inativa."); por isso fica
    // fora da cadeia de middlewares.
    let me_route = Router::new().route("/api/v1/auth/me", get(me));

    // Demais leituras: mesma cadeia do requireAuth (sessão → CSRF → senha).
    let session_routes = Router::new()
        .route("/api/v1/auth/users", get(list_users))
        .route("/api/v1/user/profile", get(get_profile))
        .route("/api/v1/learning/progress", get(get_learning_progress))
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

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use tower::ServiceExt;

    use crate::auth::test_support::{fixture, Fixture};
    use crate::{build_app, state::AppState};

    use super::iso_from_ms;

    const SESSION: &str = "sess-ana";
    const AUDITOR: &str = "sess-carla";

    struct Reply {
        status: StatusCode,
        json: Value,
    }

    async fn send(
        state: AppState,
        uri: &str,
        headers: &[(&str, &str)],
    ) -> Reply {
        let mut builder = Request::builder().uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let response = build_app(state)
            .oneshot(builder.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        Reply {
            status,
            json: serde_json::from_slice(&body).unwrap_or(Value::Null),
        }
    }

    async fn app() -> (AppState, Fixture) {
        let fixture = fixture().await;
        let state = AppState::new("4.3.0").with_storage(fixture.db.clone());
        (state, fixture)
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

    #[test]
    fn iso_from_ms_reproduz_to_iso_string() {
        assert_eq!(iso_from_ms(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_from_ms(1_766_000_000_123), "2025-12-17T19:33:20.123Z");
        assert_eq!(iso_from_ms(1_797_000_000_000), "2026-12-11T14:40:00.000Z");
    }
}
