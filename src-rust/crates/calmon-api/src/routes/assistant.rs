//! Domínio `assistant` (`server/routes/assistantRouter.ts` + `assistantAutomationRoutes.ts`)
//! — Lote S da Fase 4.
//!
//! ## Enumeração das 46 rotas
//!
//! | # | Rota | Auth | Estado / banco / IA / SO | Situação |
//! |---|---|---|---|---|
//! | 1 | `GET /assistant/playbooks` | sessão | constante estática | **migrada** |
//! | 2 | `GET /assistant/metrics` | sessão + admin | métricas em memória do Node | adiada (estado do Node) |
//! | 3 | `POST /assistant/command` | sessão/companion + rate limit | IA + ferramentas + memória | adiada (IA) |
//! | 4 | `POST /assistant/command/stream` | idem + gate | SSE | adiada (SSE/streaming) |
//! | 5 | `GET /assistant/sessions` | sessão | lê `assistant_sessions`/mensagens | **migrada** |
//! | 6 | `GET /assistant/sessions/:sessionId` | sessão | lê as mesmas tabelas | **migrada** |
//! | 7 | `DELETE /assistant/sessions/:sessionId` | sessão | apaga as mesmas tabelas | **migrada sob flag** |
//! | 8 | `POST /assistant/excel-dashboard` | sessão | rows JSON ou xlsx (exceljs) | adiada (binário xlsx) |
//! | 9 | `GET /assistant/governance` | sessão | lê `assistant_governance_prefs` | **migrada** |
//! | 10 | `PUT /assistant/governance` | sessão | grava prefs + auditoria | **migrada sob flag** |
//! | 11 | `GET /assistant/brain/memories` | sessão | lê `offline_semantic_cache` | **migrada** |
//! | 12 | `DELETE /assistant/brain/memories` | sessão | apaga cache + auditoria | **migrada sob flag** |
//! | 13 | `GET /assistant/brain/audit` | sessão | lê `assistant_privacy_audit` | **migrada** |
//! | 14 | `GET /assistant/brain/backup` | sessão | lê cache + SHA-256 | **migrada** |
//! | 15 | `POST /assistant/brain/restore` | sessão | valida SHA-256 e grava cache | **migrada sob flag** |
//! | 16 | `GET /assistant/offline/queue` | sessão | lê `offline_sync_queue` | **migrada** |
//! | 17 | `POST /assistant/offline/queue` | sessão | grava `offline_sync_queue` | **migrada sob flag** |
//! | 18 | `POST /assistant/offline/sync` | sessão | atualiza `offline_sync_queue` | **migrada sob flag** |
//! | 19 | `GET /assistant/meta/support` | sessão | função pura | **migrada** |
//! | 20 | `POST /assistant/connectors/home-assistant` | sessão | rede externa | adiada (rede) |
//! | 21 | `POST /assistant/connectors/youtube-search` | sessão | rede externa | adiada (rede) |
//! | 22 | `POST /assistant/system/app-check` | sessão | allowlist estática | **migrada** |
//! | 23 | `POST /assistant/system/volume-clamp` | sessão | função pura | **migrada** |
//! | 24 | `POST /assistant/system/winget-validate` | sessão | lock em memória do Node | adiada (estado do Node) |
//! | 25 | `GET /assistant/system/lock-command` | sessão | constante | **migrada** |
//! | 26 | `GET /assistant/system/diagnostics` | sessão/companion | executa diagnóstico no SO | adiada (SO) |
//! | 27 | `GET /assistant/system/winget-search` | sessão | executa winget no SO | adiada (SO) |
//! | 28 | `GET /assistant/briefing/live` | sessão | Google APIs (rede) | adiada (rede) |
//! | 29 | `POST /assistant/security/pin` | sessão | DPAPI + cofre PIN | adiada (SO + cofre) |
//! | 30 | `POST /assistant/security/pin/verify` | sessão | cofre PIN | adiada (cofre/PIN) |
//! | 31 | `GET /assistant/notifications` | sessão | lê `assistant_intent_notifications` | **migrada** |
//! | 32 | `POST /assistant/notifications/ack` | sessão | grava a mesma tabela | **migrada sob flag** |
//! | 33 | `POST /assistant/notifications/ack-all` | sessão | grava a mesma tabela | **migrada sob flag** |
//! | 34 | `POST /assistant/mobile/pair/ticket` | sessão | bilhete efêmero em memória | adiada (estado do Node) |
//! | 35 | `POST /assistant/mobile/pair/exchange` | pública + rate limit | pareamento em memória | adiada (estado do Node) |
//! | 36 | `GET /assistant/mobile/devices` | sessão | store de pareamento do Node | adiada (estado do Node) |
//! | 37 | `POST /assistant/mobile/devices/revoke` | sessão | muta o store de pareamento | adiada (estado do Node) |
//! | 38 | `POST /assistant/mobile/upload-to-folder` | sessão/companion | grava notebooks + auth companion | adiada (cross-domain + companion) |
//! | 39 | `POST /assistant/mobile/action-card` | sessão | função pura | **migrada** |
//! | 40 | `POST /assistant/automations/webhook/:id` | HMAC público | executa automação com efeitos externos | adiada (executor) |
//! | 41 | `GET /assistant/automations` | sessão | lê `assistant_automations` | **migrada** |
//! | 42 | `GET /assistant/automations/runs` | sessão | lê `assistant_automation_runs` | **migrada** |
//! | 43 | `POST /assistant/automations/:id/run` | sessão | executa automação | adiada (executor) |
//! | 44 | `GET /assistant/automations/outbox` | sessão | lê `assistant_automation_outbox` | **migrada** |
//! | 45 | `POST /assistant/automations/outbox/:id/ack` | sessão | grava o outbox | **migrada sob flag** |
//! | 46 | `POST /assistant/automations/decide` | sessão/companion | grava `assistant_automations` | **migrada sob flag** |
//!
//! ## Fronteira
//!
//! As 19 adiadas dependem de IA/SSE (`command`, `command/stream`), xlsx binário
//! (`excel-dashboard`), rede externa (`connectors/*`, `briefing/live`), execução
//! no SO (`system/*`), cofre/PIN (`security/pin*`), estado efêmero do Node
//! (`metrics`, `winget-validate`, `mobile/pair*`, `mobile/devices*`), auth de
//! companion + escrita do domínio notebooks (`upload-to-folder`) ou do executor
//! de automações com efeitos externos (`automations/webhook`, `automations/:id/run`).
//!
//! ## Escrita
//!
//! Só com `CALMON_RUST_WRITES` contendo `assistant`: lease → epoch → conexão
//! gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Sem a flag as
//! rotas de escrita não existem aqui e o Express atende como hoje.

use std::collections::HashMap;

use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use calmon_storage::{
    clamp_limit, maestro_playbooks, normalize_cache_text, normalize_session_id,
    AssistantRepository, RestoreOutcome, StorageError,
};
use serde_json::{json, Map, Value};

use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session, SessionUser};
use crate::error::ApiError;
use crate::state::AppState;

pub fn router(state: AppState) -> Router<AppState> {
    let writes_enabled = state.assistant_writer.is_some();

    let sessions_item = if writes_enabled {
        get(get_session).delete(delete_session)
    } else {
        get(get_session)
    };
    let governance = if writes_enabled {
        get(governance_get).put(governance_put)
    } else {
        get(governance_get)
    };
    let brain_memories = if writes_enabled {
        get(memories_get).delete(memories_delete)
    } else {
        get(memories_get)
    };
    let offline_queue = if writes_enabled {
        get(offline_queue_get).post(offline_queue_post)
    } else {
        get(offline_queue_get)
    };

    let mut routes = Router::new()
        .route("/api/v1/assistant/playbooks", get(playbooks))
        .route("/api/v1/assistant/sessions", get(sessions_list))
        .route("/api/v1/assistant/sessions/{sessionId}", sessions_item)
        .route("/api/v1/assistant/governance", governance)
        .route("/api/v1/assistant/brain/memories", brain_memories)
        .route("/api/v1/assistant/brain/audit", get(brain_audit))
        .route("/api/v1/assistant/brain/backup", get(brain_backup))
        .route("/api/v1/assistant/offline/queue", offline_queue)
        .route("/api/v1/assistant/meta/support", get(meta_support))
        .route("/api/v1/assistant/system/app-check", post(app_check))
        .route("/api/v1/assistant/system/volume-clamp", post(volume_clamp))
        .route("/api/v1/assistant/system/lock-command", get(lock_command))
        .route("/api/v1/assistant/mobile/action-card", post(action_card))
        .route("/api/v1/assistant/notifications", get(notifications_list))
        .route("/api/v1/assistant/automations", get(automations_list))
        .route("/api/v1/assistant/automations/runs", get(automation_runs))
        .route("/api/v1/assistant/automations/outbox", get(outbox_list));
    if writes_enabled {
        routes = routes
            .route("/api/v1/assistant/brain/restore", post(brain_restore))
            .route("/api/v1/assistant/offline/sync", post(offline_sync))
            .route("/api/v1/assistant/notifications/ack", post(notifications_ack))
            .route("/api/v1/assistant/notifications/ack-all", post(notifications_ack_all))
            .route("/api/v1/assistant/automations/outbox/{id}/ack", post(outbox_ack))
            .route("/api/v1/assistant/automations/decide", post(decide_automation));
    }

    routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session))
}

// ------------------------------------------------------------------- erros

/// Erro local do domínio: preserva as formas observáveis do Express
/// (`{error,code}`, `{detail,code}`, `{error:{code,fields}}` e o 400 de JSON).
enum AssistantError {
    Api(ApiError),
    InvalidJson,
    Validation(Map<String, Value>),
    Express { status: StatusCode, body: Value },
}

impl AssistantError {
    fn express(status: StatusCode, body: Value) -> Self {
        Self::Express { status, body }
    }

    /// `{key: message}` + o `code` que o wrapper do Express acrescenta.
    fn wrapped(status: StatusCode, key: &str, message: &str) -> Self {
        let code = match status.as_u16() {
            401 => "unauthorized",
            403 => "forbidden",
            404 => "not_found",
            429 => "rate_limited",
            value if value >= 500 => "internal_error",
            _ => "api_error",
        };
        let mut body = Map::new();
        body.insert(key.to_owned(), Value::String(message.to_owned()));
        body.insert("code".to_owned(), Value::String(code.to_owned()));
        Self::express(status, Value::Object(body))
    }
}

impl From<ApiError> for AssistantError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl IntoResponse for AssistantError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::InvalidJson => (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "error": "Bad Request",
                    "detail": "JSON inválido no corpo da requisição.",
                    "code": "invalid_json",
                    "status": 400,
                })),
            )
                .into_response(),
            Self::Validation(fields) => (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "error": { "code": "validation_error", "fields": fields } })),
            )
                .into_response(),
            Self::Express { status, body } => (status, Json(body)).into_response(),
        }
    }
}

fn storage_path(state: &AppState) -> Result<std::path::PathBuf, AssistantError> {
    state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| {
            ApiError::service_unavailable("Storage SQLite não configurado para assistant.").into()
        })
}

fn storage_error(err: StorageError) -> AssistantError {
    tracing::warn!(error = %err, "falha ao consultar assistant no SQLite");
    ApiError::internal("Falha ao consultar os dados do assistente.").into()
}

/// Lê o banco read-only numa tarefa bloqueante (`rusqlite` é síncrono).
async fn run_read<T, F>(state: &AppState, op: F) -> Result<T, AssistantError>
where
    T: Send + 'static,
    F: FnOnce(&AssistantRepository) -> Result<T, StorageError> + Send + 'static,
{
    let path = storage_path(state)?;
    tokio::task::spawn_blocking(move || {
        let repo = AssistantRepository::read_only(path)?;
        op(&repo)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura do assistant falhou: {err}")))?
    .map_err(storage_error)
}

/// Executa uma escrita sob lease (`spawn_blocking`: rusqlite é síncrono).
async fn run_write<T, F>(state: &AppState, op: F) -> Result<T, AssistantError>
where
    T: Send + 'static,
    F: FnOnce(&AssistantRepository) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.assistant_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de assistant não configurado (CALMON_RUST_WRITES=assistant).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = AssistantRepository::writable(db_path)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita do assistant falhou: {err}")))?
    .map_err(|err| AssistantError::Api(err.into_api_error(domain)))
}

// -------------------------------------------------------------- corpo JSON

/// `express.json()`: só interpreta `application/json`; JSON inválido → 400.
fn parse_json_body(headers: &HeaderMap, body: &Bytes) -> Result<Value, AssistantError> {
    let is_json = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| {
            let value = value.to_ascii_lowercase();
            value.starts_with("application/json") || value.contains("+json")
        })
        .unwrap_or(false);
    if !is_json || body.is_empty() {
        return Ok(Value::Null);
    }
    let parsed: Value = serde_json::from_slice(body).map_err(|_| AssistantError::InvalidJson)?;
    // `express.json()` é estrito: aceita só objeto ou array no topo.
    if !parsed.is_object() && !parsed.is_array() {
        return Err(AssistantError::InvalidJson);
    }
    Ok(parsed)
}

/// `String(value || fallback)`.
fn string_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if calmon_storage::js_truthy(value) => calmon_storage::js_string(value),
        _ => fallback.to_owned(),
    }
}

fn field_error(fields: &mut Map<String, Value>, key: &str, message: impl Into<String>) {
    if !fields.contains_key(key) {
        fields.insert(key.to_owned(), Value::String(message.into()));
    }
}

// ------------------------------------------------------------------ leituras

/// 1. `GET /assistant/playbooks` (constante estática, sem banco).
async fn playbooks() -> Json<Value> {
    let mut out = Map::new();
    out.insert("playbooks".to_owned(), maestro_playbooks());
    Json(Value::Object(out))
}

/// 5. `GET /assistant/sessions`.
async fn sessions_list(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<Value>, AssistantError> {
    let raw = query
        .get("limit")
        .and_then(|value| value.parse::<f64>().ok())
        .unwrap_or(f64::NAN);
    let limit = clamp_limit(raw, 100, 30);
    let owner = session.username;
    let sessions = run_read(&state, move |repo| repo.list_sessions(&owner, limit)).await?;
    let mut out = Map::new();
    out.insert("sessions".to_owned(), Value::Array(sessions));
    Ok(Json(Value::Object(out)))
}

/// 6. `GET /assistant/sessions/:sessionId`.
async fn get_session(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(session_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<Value>, AssistantError> {
    if normalize_session_id(&session_id).is_none() {
        return Err(AssistantError::wrapped(
            StatusCode::BAD_REQUEST,
            "error",
            "invalid_session_id",
        ));
    }
    let raw = query
        .get("messageLimit")
        .and_then(|value| value.parse::<f64>().ok())
        .unwrap_or(f64::NAN);
    let message_limit = clamp_limit(raw, 500, 200);
    let owner = session.username;
    let detail = run_read(&state, move |repo| {
        repo.get_session(&owner, &session_id, message_limit)
    })
    .await?;
    detail.map(Json).ok_or_else(|| {
        AssistantError::wrapped(StatusCode::NOT_FOUND, "error", "session_not_found")
    })
}

/// 9. `GET /assistant/governance`.
async fn governance_get(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AssistantError> {
    let owner = session.username;
    let prefs = run_read(&state, move |repo| repo.get_governance(&owner)).await?;
    Ok(Json(prefs))
}

/// 11. `GET /assistant/brain/memories`.
async fn memories_get(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AssistantError> {
    let owner = session.username;
    let memories = run_read(&state, move |repo| repo.list_memories(&owner)).await?;
    let mut out = Map::new();
    out.insert("memories".to_owned(), Value::Array(memories));
    Ok(Json(Value::Object(out)))
}

/// 13. `GET /assistant/brain/audit`.
async fn brain_audit(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AssistantError> {
    let owner = session.username;
    let audit = run_read(&state, move |repo| repo.list_privacy_audit(&owner, 30)).await?;
    let mut out = Map::new();
    out.insert("audit".to_owned(), Value::Array(audit));
    Ok(Json(Value::Object(out)))
}

/// 14. `GET /assistant/brain/backup`.
async fn brain_backup(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AssistantError> {
    let owner = session.username;
    let backup = run_read(&state, move |repo| repo.export_backup(&owner)).await?;
    Ok(Json(backup))
}

/// 16. `GET /assistant/offline/queue`.
async fn offline_queue_get(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AssistantError> {
    let owner = session.username;
    let items = run_read(&state, move |repo| repo.list_offline_queue(&owner, 100, 0)).await?;
    let mut out = Map::new();
    out.insert("items".to_owned(), Value::Array(items));
    Ok(Json(Value::Object(out)))
}

/// 19. `GET /assistant/meta/support`.
async fn meta_support(Query(query): Query<HashMap<String, String>>) -> Json<Value> {
    let account_type = query.get("type").cloned().unwrap_or_else(|| "pessoal".to_owned());
    Json(describe_meta_account_support(&account_type))
}

/// 22. `POST /assistant/system/app-check`.
async fn app_check(headers: HeaderMap, body: Bytes) -> Result<Json<Value>, AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let app_name = string_or(value.get("app"), "");
    Ok(Json(resolve_allowed_app_launch(&app_name)))
}

/// 23. `POST /assistant/system/volume-clamp`.
async fn volume_clamp(headers: HeaderMap, body: Bytes) -> Result<Json<Value>, AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let mut fields = Map::new();
    let object = value.as_object();
    if let Some(map) = object {
        for key in map.keys() {
            if key != "volume" {
                field_error(&mut fields, "_root", format!("Unrecognized key: \"{key}\""));
            }
        }
    } else if !value.is_null() {
        field_error(&mut fields, "_root", "Invalid input: expected object");
    }
    let volume = object.and_then(|map| map.get("volume"));
    let volume = match volume {
        Some(Value::Number(number)) => number.as_f64().unwrap_or(f64::NAN),
        Some(_) => {
            field_error(&mut fields, "volume", "Invalid input: expected number");
            f64::NAN
        }
        None => {
            field_error(
                &mut fields,
                "volume",
                "Invalid input: expected number, received undefined",
            );
            f64::NAN
        }
    };
    if volume.is_finite() && !(0.0..=100.0).contains(&volume) {
        let message = if volume > 100.0 {
            "Too big: expected number to be <=100"
        } else {
            "Too small: expected number to be >=0"
        };
        field_error(&mut fields, "volume", message);
    }
    if !fields.is_empty() {
        return Err(AssistantError::Validation(fields));
    }
    Ok(Json(json!({ "volume": clamp_system_volume(volume) })))
}

/// 25. `GET /assistant/system/lock-command`.
async fn lock_command() -> Json<Value> {
    Json(build_lock_workstation_command())
}

/// 31. `GET /assistant/notifications`.
async fn notifications_list(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<Value>, AssistantError> {
    let status = query.get("status").cloned().unwrap_or_else(|| "unread".to_owned());
    let owner = session.username;
    let notifications = run_read(&state, move |repo| {
        repo.list_notifications(&owner, &status)
    })
    .await?;
    let mut out = Map::new();
    out.insert("notifications".to_owned(), Value::Array(notifications));
    Ok(Json(Value::Object(out)))
}

/// 39. `POST /assistant/mobile/action-card`.
async fn action_card(headers: HeaderMap, body: Bytes) -> Result<Json<Value>, AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let id = string_or(value.get("id"), "");
    let id = if id.is_empty() {
        format!("act_{}", chrono_millis())
    } else {
        id
    };
    let title = string_or(value.get("title"), "Aprovação solicitada");
    let body_text = string_or(
        value.get("body"),
        "Deseja autorizar esta operação no computador?",
    );
    Ok(Json(build_actionable_mobile_notification(
        &id,
        &title,
        &body_text,
    )))
}

/// 41. `GET /assistant/automations`.
async fn automations_list(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AssistantError> {
    let owner = session.username;
    let automations = run_read(&state, move |repo| repo.list_automations(&owner)).await?;
    let mut out = Map::new();
    out.insert("automations".to_owned(), Value::Array(automations));
    Ok(Json(Value::Object(out)))
}

/// 42. `GET /assistant/automations/runs`.
async fn automation_runs(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AssistantError> {
    let owner = session.username;
    let runs = run_read(&state, move |repo| repo.list_automation_runs(&owner)).await?;
    let mut out = Map::new();
    out.insert("runs".to_owned(), Value::Array(runs));
    Ok(Json(Value::Object(out)))
}

/// 44. `GET /assistant/automations/outbox`.
async fn outbox_list(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<Value>, AssistantError> {
    let raw = query
        .get("limit")
        .and_then(|value| value.parse::<f64>().ok())
        .unwrap_or(f64::NAN);
    let limit = clamp_limit(raw, 100, 20);
    let owner = session.username;
    let actions = run_read(&state, move |repo| repo.list_outbox(&owner, limit)).await?;
    let mut out = Map::new();
    out.insert("actions".to_owned(), Value::Array(actions));
    Ok(Json(Value::Object(out)))
}

// ------------------------------------------------------------------ escritas

/// 7. `DELETE /assistant/sessions/:sessionId` (só com a flag `assistant`).
async fn delete_session(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(session_id): Path<String>,
) -> Result<Json<Value>, AssistantError> {
    let Some(normalized) = normalize_session_id(&session_id) else {
        return Err(AssistantError::wrapped(
            StatusCode::BAD_REQUEST,
            "error",
            "invalid_session_id",
        ));
    };
    let owner = session.username;
    let deleted_for = normalized.clone();
    let deleted = run_write(&state, move |repo| repo.delete_session(&owner, &deleted_for)).await?;
    if !deleted {
        return Err(AssistantError::wrapped(
            StatusCode::NOT_FOUND,
            "error",
            "session_not_found",
        ));
    }
    Ok(Json(json!({ "deleted": true, "sessionId": normalized })))
}

/// 10. `PUT /assistant/governance` (só com a flag `assistant`).
async fn governance_put(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let object = value.as_object().cloned().unwrap_or_default();
    let mut fields = Map::new();
    for key in object.keys() {
        if key != "autonomyLevel" && key != "privacyMode" {
            field_error(&mut fields, "_root", format!("Unrecognized key: \"{key}\""));
        }
    }
    let autonomy = match object.get("autonomyLevel") {
        None => None,
        Some(Value::String(value))
            if matches!(value.as_str(), "assisted" | "semi_autonomous" | "policy_autonomous") =>
        {
            Some(value.clone())
        }
        Some(_) => {
            field_error(
                &mut fields,
                "autonomyLevel",
                "Invalid option: expected one of \"assisted\"|\"semi_autonomous\"|\"policy_autonomous\"",
            );
            None
        }
    };
    let privacy = match object.get("privacyMode") {
        None => None,
        Some(Value::String(value))
            if matches!(value.as_str(), "air_gapped" | "hybrid_redacted" | "cloud_full") =>
        {
            Some(value.clone())
        }
        Some(_) => {
            field_error(
                &mut fields,
                "privacyMode",
                "Invalid option: expected one of \"air_gapped\"|\"hybrid_redacted\"|\"cloud_full\"",
            );
            None
        }
    };
    if !fields.is_empty() {
        return Err(AssistantError::Validation(fields));
    }
    let autonomy_level = autonomy.unwrap_or_else(|| "semi_autonomous".to_owned());
    let privacy_mode = privacy.unwrap_or_else(|| "hybrid_redacted".to_owned());
    let owner = session.username;
    let prefs = run_write(&state, move |repo| {
        repo.set_governance(&owner, &autonomy_level, &privacy_mode)
    })
    .await?;
    Ok(Json(prefs))
}

/// 12. `DELETE /assistant/brain/memories` (só com a flag `assistant`).
async fn memories_delete(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AssistantError> {
    let owner = session.username;
    let cleared = run_write(&state, move |repo| repo.clear_memories(&owner)).await?;
    Ok(Json(json!({ "cleared": cleared })))
}

/// 15. `POST /assistant/brain/restore` (só com a flag `assistant`).
async fn brain_restore(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let snapshot = if value.is_object() { value } else { Value::Object(Map::new()) };
    let owner = session.username;
    let outcome = run_write(&state, move |repo| repo.restore_backup(&owner, &snapshot)).await?;
    match outcome {
        RestoreOutcome::Restored { restored_count } => {
            Ok(Json(json!({ "ok": true, "restoredCount": restored_count })))
        }
        RestoreOutcome::ShaMismatch => Err(AssistantError::express(
            StatusCode::BAD_REQUEST,
            json!({
                "detail": "Falha na verificação de integridade SHA-256 do backup.",
                "code": "BACKUP_SHA256_MISMATCH",
            }),
        )),
        RestoreOutcome::InvalidPayload => Err(ApiError::internal(
            "Falha ao restaurar o backup (payload inválido).",
        )
        .into()),
    }
}

/// 17. `POST /assistant/offline/queue` (201, só com a flag `assistant`).
async fn offline_queue_post(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let entity_type = string_or(value.get("entityType"), "nota");
    let payload = match value.get("payload") {
        Some(value) if calmon_storage::js_truthy(value) => value.clone(),
        _ => Value::Object(Map::new()),
    };
    let owner = session.username;
    let item = run_write(&state, move |repo| {
        repo.enqueue_offline_action(&owner, &entity_type, &payload)
    })
    .await?;
    let mut out = Map::new();
    out.insert("item".to_owned(), item);
    Ok((StatusCode::CREATED, Json(Value::Object(out))))
}

/// 18. `POST /assistant/offline/sync`.
async fn offline_sync(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let ids: Vec<String> = match value.get("ids") {
        Some(Value::Array(items)) => items
            .iter()
            .map(calmon_storage::js_string)
            .collect(),
        _ => Vec::new(),
    };
    let owner = session.username;
    let synced = run_write(&state, move |repo| repo.mark_synced(&owner, &ids)).await?;
    Ok(Json(json!({ "synced": synced })))
}

/// 32. `POST /assistant/notifications/ack`.
async fn notifications_ack(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let id = string_or(value.get("id"), "");
    if id.is_empty() {
        return Err(AssistantError::wrapped(
            StatusCode::BAD_REQUEST,
            "detail",
            "ID da notificação é obrigatório.",
        ));
    }
    let owner = session.username;
    let acked = run_write(&state, move |repo| repo.ack_notification(&owner, &id)).await?;
    if !acked {
        return Err(AssistantError::wrapped(
            StatusCode::NOT_FOUND,
            "detail",
            "Notificação não encontrada.",
        ));
    }
    Ok(Json(json!({ "acked": true })))
}

/// 33. `POST /assistant/notifications/ack-all`.
async fn notifications_ack_all(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AssistantError> {
    let owner = session.username;
    let cleared = run_write(&state, move |repo| repo.ack_all_notifications(&owner)).await?;
    Ok(Json(json!({ "cleared": cleared })))
}

/// 45. `POST /assistant/automations/outbox/:id/ack`.
async fn outbox_ack(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let object = value.as_object().cloned().unwrap_or_default();
    let mut fields = Map::new();
    for key in object.keys() {
        if key != "status" {
            field_error(&mut fields, "_root", format!("Unrecognized key: \"{key}\""));
        }
    }
    let status = match object.get("status") {
        Some(Value::String(value))
            if matches!(value.as_str(), "delivered" | "acked" | "failed") =>
        {
            value.clone()
        }
        Some(_) => {
            field_error(
                &mut fields,
                "status",
                "Invalid option: expected one of \"delivered\"|\"acked\"|\"failed\"",
            );
            String::new()
        }
        None => {
            field_error(
                &mut fields,
                "status",
                "Invalid input: expected \"delivered\"|\"acked\"|\"failed\", received undefined",
            );
            String::new()
        }
    };
    if !fields.is_empty() {
        return Err(AssistantError::Validation(fields));
    }
    let owner = session.username;
    let acked_for = id.clone();
    let status_for = status.clone();
    let acked = run_write(&state, move |repo| {
        repo.ack_outbox_item(&owner, &acked_for, &status_for)
    })
    .await?;
    if !acked {
        return Err(AssistantError::wrapped(
            StatusCode::NOT_FOUND,
            "error",
            "outbox_item_not_found",
        ));
    }
    Ok(Json(json!({ "id": id, "status": status })))
}

/// 46. `POST /assistant/automations/decide`.
async fn decide_automation(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let id = match value.get("id") {
        Some(value) if calmon_storage::js_truthy(value) => calmon_storage::js_string(value),
        _ => format!("apr_{}", chrono_millis()),
    };
    let decision = if value.get("decision").and_then(Value::as_str) == Some("approve") {
        "approved"
    } else {
        "rejected"
    };
    let rule = value.get("rule");
    let trigger_type = string_or(rule.and_then(|rule| rule.get("triggerType")), "cron");
    let rule_text = string_or(rule.and_then(|rule| rule.get("actionPt")), "");
    let owner = session.username;

    let decide_id = id.clone();
    let decide_owner = owner.clone();
    let decide_trigger = trigger_type.clone();
    let decide_rule = rule_text.clone();
    run_write(&state, move |repo| {
        repo.decide_automation(
            &decide_id,
            decision,
            &decide_trigger,
            &decide_rule,
            &decide_owner,
        )
    })
    .await?;

    let message_pt = if decision == "approved" {
        "Ação autorizada e registrada na trilha de execução."
    } else {
        "Ação recusada com segurança. Nenhuma alteração foi feita."
    };
    Ok(Json(json!({
        "id": id,
        "status": decision,
        "messagePt": message_pt,
    })))
}

/// `Date.now()` (ms desde a época Unix).
fn chrono_millis() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

// ------------------------------------------------------- funções puras (Node)

/// `describeMetaAccountSupport(accountType)` de `domainConnectors.ts`.
pub fn describe_meta_account_support(account_type: &str) -> Value {
    let mut out = Map::new();
    if account_type == "pessoal" {
        out.insert("supported".to_owned(), Value::Bool(false));
        out.insert(
            "messagePt".to_owned(),
            Value::String(
                "A Meta bloqueia por política oficial a leitura automática de DMs/feed em contas pessoais comuns do Instagram e Facebook. Conecte uma conta Profissional/Criador ou Página para usar a Meta Graph API oficial."
                    .to_owned(),
            ),
        );
    } else {
        out.insert("supported".to_owned(), Value::Bool(true));
        out.insert(
            "messagePt".to_owned(),
            Value::String(
                "Conta Profissional/Página compatível com leitura de mensagens, comentários e métricas via Meta Graph API oficial."
                    .to_owned(),
            ),
        );
    }
    Value::Object(out)
}

/// `ALLOWED_LAUNCHER_APPS` na ordem de inserção do objeto do Node.
pub const ALLOWED_LAUNCHER_APPS: &[(&str, &str)] = &[
    ("calculadora", "calc.exe"),
    ("calc", "calc.exe"),
    ("bloco_de_notas", "notepad.exe"),
    ("notepad", "notepad.exe"),
    ("vscode", "code"),
    ("explorer", "explorer.exe"),
    ("spotify", "spotify:"),
    ("navegador", "https://www.google.com"),
];

/// `resolveAllowedAppLaunch(appQuery)` de `itTechEngine.ts`.
pub fn resolve_allowed_app_launch(app_query: &str) -> Value {
    let normalized = normalize_cache_text(app_query).replace(' ', "_");
    let mut out = Map::new();
    if let Some((_, target)) = ALLOWED_LAUNCHER_APPS
        .iter()
        .find(|(key, _)| *key == normalized)
    {
        out.insert("allowed".to_owned(), Value::Bool(true));
        out.insert("target".to_owned(), Value::String((*target).to_owned()));
        return Value::Object(out);
    }
    let space_norm = normalized.replace('_', " ");
    if space_norm.contains("vs code") || space_norm.contains("vscode") {
        out.insert("allowed".to_owned(), Value::Bool(true));
        out.insert("target".to_owned(), Value::String("code".to_owned()));
        return Value::Object(out);
    }
    for (key, target) in ALLOWED_LAUNCHER_APPS {
        if space_norm.contains(&key.replace('_', " ")) {
            out.insert("allowed".to_owned(), Value::Bool(true));
            out.insert("target".to_owned(), Value::String((*target).to_owned()));
            return Value::Object(out);
        }
    }
    out.insert("allowed".to_owned(), Value::Bool(false));
    out.insert(
        "reason".to_owned(),
        Value::String(format!(
            "Aplicativo \"{app_query}\" não está na lista de lançamento seguro."
        )),
    );
    Value::Object(out)
}

/// `clampSystemVolume(level)` de `itTechEngine.ts`.
pub fn clamp_system_volume(level: f64) -> i64 {
    if !level.is_finite() {
        return 50;
    }
    level.round().clamp(0.0, 100.0) as i64
}

/// `buildLockWorkstationCommand()` de `itTechEngine.ts`.
pub fn build_lock_workstation_command() -> Value {
    json!({ "bin": "rundll32.exe", "args": ["user32.dll,LockWorkStation"] })
}

/// `buildActionableMobileNotification(id, title, body)` de `companionPairingEngine.ts`.
pub fn build_actionable_mobile_notification(id: &str, title: &str, body: &str) -> Value {
    json!({
        "id": id,
        "title": title,
        "body": body,
        "severity": "warning",
        "actions": [
            { "id": "authorize", "label": "Autorizar" },
            { "id": "deny", "label": "Recusar" },
            { "id": "snooze_15m", "label": "Adiar 15 min" },
        ],
    })
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use tower::ServiceExt;

    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::{build_app, state::AppState};

    const SESSION: &str = "sess-ana";

    const BASE_DDL: &[&str] = &[
        "CREATE TABLE assistant_sessions (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        )",
        "CREATE TABLE assistant_session_messages (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL, user_id TEXT NOT NULL,
            role TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL
        )",
        "CREATE TABLE offline_semantic_cache (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, question_norm TEXT NOT NULL,
            answer TEXT NOT NULL, source_label TEXT NOT NULL DEFAULT 'Cérebro Local',
            updated_at TEXT NOT NULL
        )",
        "CREATE TABLE offline_sync_queue (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, entity_type TEXT NOT NULL,
            payload_json TEXT NOT NULL, payload_sha256 TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, synced_at TEXT
        )",
        "CREATE TABLE assistant_governance_prefs (
            user_id TEXT PRIMARY KEY, autonomy_level TEXT NOT NULL DEFAULT 'semi_autonomous',
            privacy_mode TEXT NOT NULL DEFAULT 'hybrid_redacted', updated_at TEXT NOT NULL
        )",
        "CREATE TABLE assistant_privacy_audit (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, event TEXT NOT NULL,
            detail TEXT NOT NULL, created_at TEXT NOT NULL
        )",
        "CREATE TABLE assistant_intent_notifications (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL,
            title TEXT NOT NULL, body TEXT NOT NULL, source_type TEXT, source_id TEXT,
            dedupe_key TEXT, status TEXT NOT NULL DEFAULT 'unread', scheduled_for TEXT,
            created_at TEXT NOT NULL, delivered_at TEXT
        )",
        "CREATE TABLE assistant_automations (
            id TEXT PRIMARY KEY, status TEXT NOT NULL, trigger_type TEXT DEFAULT 'cron',
            rule_text TEXT DEFAULT '', user_id TEXT DEFAULT 'admin', last_run_at TEXT,
            decided_at TEXT NOT NULL
        )",
        "CREATE TABLE assistant_automation_runs (
            id TEXT PRIMARY KEY, automation_id TEXT NOT NULL, rule_text TEXT NOT NULL,
            fired_at TEXT NOT NULL, user_id TEXT DEFAULT 'admin',
            status TEXT DEFAULT 'executed', action_kind TEXT DEFAULT '',
            summary_pt TEXT DEFAULT '', outbox_id TEXT
        )",
        "CREATE TABLE assistant_automation_outbox (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL,
            automation_id TEXT NOT NULL DEFAULT '', action_kind TEXT NOT NULL,
            payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        )",
    ];

    struct Response {
        status: StatusCode,
        json: Value,
    }

    async fn send(
        state: AppState,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
        body: Option<&str>,
    ) -> Response {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let request = match body {
            Some(raw) => builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(raw.to_owned()))
                .unwrap(),
            None => builder.body(Body::empty()).unwrap(),
        };
        let response = build_app(state).oneshot(request).await.unwrap();
        let status = response.status();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8(body.to_vec()).unwrap();
        Response {
            status,
            json: serde_json::from_str(&text).unwrap_or(Value::Null),
        }
    }

    async fn assistant_app() -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        for statement in BASE_DDL {
            sqlx::query(statement).execute(builder.pool()).await.unwrap();
        }
        sqlx::query(
            "INSERT INTO assistant_sessions VALUES ('s1','ana','Conversa','2026-01-01T00:00:00.000Z','2026-01-02T00:00:00.000Z')",
        )
        .execute(builder.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO assistant_session_messages VALUES ('m1','s1','ana','user','oi','2026-01-01T00:00:00.000Z'), ('m2','s1','ana','assistant','olá!','2026-01-01T00:00:01.000Z')",
        )
        .execute(builder.pool())
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO assistant_intent_notifications (id,user_id,kind,title,body,created_at) VALUES ('n1','ana','k','Título','Corpo','2026-01-01T00:00:00.000Z')",
        )
        .execute(builder.pool())
        .await
        .unwrap();
        let fixture = builder.finish().await;
        (AppState::new("4.4.0").with_storage(fixture.db.clone()), fixture)
    }

    fn assistant_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (std::sync::Arc<crate::writer::DomainWriter>, tempfile::TempDir) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "assistant",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }

    #[tokio::test]
    async fn rotas_migradas_sem_sessao_respondem_401() {
        let (state, _fixture) = assistant_app().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/assistant/playbooks"),
            (Method::GET, "/api/v1/assistant/sessions"),
            (Method::GET, "/api/v1/assistant/sessions/s1"),
            (Method::GET, "/api/v1/assistant/governance"),
            (Method::GET, "/api/v1/assistant/brain/memories"),
            (Method::GET, "/api/v1/assistant/brain/audit"),
            (Method::GET, "/api/v1/assistant/brain/backup"),
            (Method::GET, "/api/v1/assistant/offline/queue"),
            (Method::GET, "/api/v1/assistant/meta/support"),
            (Method::POST, "/api/v1/assistant/system/app-check"),
            (Method::POST, "/api/v1/assistant/system/volume-clamp"),
            (Method::GET, "/api/v1/assistant/system/lock-command"),
            (Method::POST, "/api/v1/assistant/mobile/action-card"),
            (Method::GET, "/api/v1/assistant/notifications"),
            (Method::GET, "/api/v1/assistant/automations"),
            (Method::GET, "/api/v1/assistant/automations/runs"),
            (Method::GET, "/api/v1/assistant/automations/outbox"),
        ] {
            let response = send(state.clone(), method.clone(), uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized", "{method} {uri}");
            assert!(response.json.get("error").is_none(), "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn sessoes_listam_detalham_e_erros_do_express() {
        let (state, _fixture) = assistant_app().await;
        let auth = [("x-calmon-session", SESSION)];

        let listed = send(
            state.clone(),
            Method::GET,
            "/api/v1/assistant/sessions?limit=30",
            &auth,
            None,
        )
        .await;
        assert_eq!(listed.status, StatusCode::OK);
        assert_eq!(listed.json["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(listed.json["sessions"][0]["messageCount"], 2);

        let detail = send(
            state.clone(),
            Method::GET,
            "/api/v1/assistant/sessions/s1",
            &auth,
            None,
        )
        .await;
        assert_eq!(detail.status, StatusCode::OK);
        assert_eq!(detail.json["messages"].as_array().unwrap().len(), 2);
        assert_eq!(detail.json["session"]["lastMessagePreview"], "olá!");

        let invalid = send(
            state.clone(),
            Method::GET,
            "/api/v1/assistant/sessions/a%2Fb",
            &auth,
            None,
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["error"], "invalid_session_id");
        assert_eq!(invalid.json["code"], "api_error");

        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/assistant/sessions/inexistente",
            &auth,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.json["error"], "session_not_found");
        assert_eq!(missing.json["code"], "not_found");
    }

    #[tokio::test]
    async fn rotas_puras_respondem_como_o_express() {
        let (state, _fixture) = assistant_app().await;
        let auth = [("x-calmon-session", SESSION)];

        let playbooks = send(
            state.clone(),
            Method::GET,
            "/api/v1/assistant/playbooks",
            &auth,
            None,
        )
        .await;
        assert_eq!(playbooks.status, StatusCode::OK);
        assert_eq!(playbooks.json["playbooks"].as_array().unwrap().len(), 18);

        let meta = send(
            state.clone(),
            Method::GET,
            "/api/v1/assistant/meta/support?type=pessoal",
            &auth,
            None,
        )
        .await;
        assert_eq!(meta.json["supported"], false);
        assert!(meta.json["messagePt"].as_str().unwrap().contains("Meta bloqueia"));

        let app = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/system/app-check",
            &auth,
            Some(r#"{"app":"VS Code"}"#),
        )
        .await;
        assert_eq!(app.json, json!({"allowed": true, "target": "code"}));

        let blocked = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/system/app-check",
            &auth,
            Some(r#"{"app":"cmd"}"#),
        )
        .await;
        assert_eq!(blocked.json["allowed"], false);
        assert!(blocked.json["reason"].as_str().unwrap().contains("\"cmd\""));

        let volume = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/system/volume-clamp",
            &auth,
            Some(r#"{"volume":33.6}"#),
        )
        .await;
        assert_eq!(volume.json, json!({"volume": 34}));

        let volume_invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/system/volume-clamp",
            &auth,
            Some(r#"{"volume":101}"#),
        )
        .await;
        assert_eq!(volume_invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(volume_invalid.json["error"]["code"], "validation_error");
        assert!(volume_invalid.json["error"]["fields"].get("volume").is_some());

        let lock = send(
            state.clone(),
            Method::GET,
            "/api/v1/assistant/system/lock-command",
            &auth,
            None,
        )
        .await;
        assert_eq!(lock.json, json!({"bin": "rundll32.exe", "args": ["user32.dll,LockWorkStation"]}));

        let card = send(
            state,
            Method::POST,
            "/api/v1/assistant/mobile/action-card",
            &auth,
            Some(r#"{"id":"act_1","title":"Aprovar","body":"Confirma?"}"#),
        )
        .await;
        assert_eq!(card.json["id"], "act_1");
        assert_eq!(card.json["severity"], "warning");
        assert_eq!(card.json["actions"].as_array().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn escritas_nao_sao_expostas_sem_a_flag() {
        let (state, _fixture) = assistant_app().await;
        let auth = [("x-calmon-session", SESSION)];
        for (method, uri, body, expected) in [
            (Method::DELETE, "/api/v1/assistant/sessions/s1", None, StatusCode::METHOD_NOT_ALLOWED),
            (Method::PUT, "/api/v1/assistant/governance", Some("{}"), StatusCode::METHOD_NOT_ALLOWED),
            (Method::DELETE, "/api/v1/assistant/brain/memories", None, StatusCode::METHOD_NOT_ALLOWED),
            (Method::POST, "/api/v1/assistant/brain/restore", Some("{}"), StatusCode::NOT_FOUND),
            (Method::POST, "/api/v1/assistant/offline/sync", Some("{}"), StatusCode::NOT_FOUND),
            (Method::POST, "/api/v1/assistant/notifications/ack", Some("{}"), StatusCode::NOT_FOUND),
            (Method::POST, "/api/v1/assistant/notifications/ack-all", Some("{}"), StatusCode::NOT_FOUND),
            (Method::POST, "/api/v1/assistant/automations/outbox/aout_1/ack", Some("{}"), StatusCode::NOT_FOUND),
            (Method::POST, "/api/v1/assistant/automations/decide", Some("{}"), StatusCode::NOT_FOUND),
        ] {
            let response = send(state.clone(), method.clone(), uri, &auth, body).await;
            assert_eq!(response.status, expected, "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn escritas_sob_lease_mutam_o_sqlite() {
        let (state, fixture) = assistant_app().await;
        let (writer, _lease_dir) = assistant_writer(fixture.db.path(), 500);
        let state = state.with_assistant_writer(writer);
        let auth = [("x-calmon-session", SESSION)];

        let governance = send(
            state.clone(),
            Method::PUT,
            "/api/v1/assistant/governance",
            &auth,
            Some(r#"{"autonomyLevel":"assisted"}"#),
        )
        .await;
        assert_eq!(governance.status, StatusCode::OK);
        assert_eq!(
            governance.json,
            json!({"autonomyLevel": "assisted", "privacyMode": "hybrid_redacted"})
        );

        let invalid = send(
            state.clone(),
            Method::PUT,
            "/api/v1/assistant/governance",
            &auth,
            Some(r#"{"bogus":true}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(invalid.json["error"]["fields"].get("_root").is_some());

        let ack = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/notifications/ack",
            &auth,
            Some(r#"{"id":"n1"}"#),
        )
        .await;
        assert_eq!(ack.json, json!({"acked": true}));
        let ack_again = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/notifications/ack",
            &auth,
            Some(r#"{"id":"n1"}"#),
        )
        .await;
        assert_eq!(ack_again.status, StatusCode::NOT_FOUND);

        let decide = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/automations/decide",
            &auth,
            Some(r#"{"id":"a1","decision":"approve","rule":{"triggerType":"cron","actionPt":"abrir calculadora"}}"#),
        )
        .await;
        assert_eq!(decide.status, StatusCode::OK);
        assert_eq!(decide.json["status"], "approved");
        let automations = send(
            state.clone(),
            Method::GET,
            "/api/v1/assistant/automations",
            &auth,
            None,
        )
        .await;
        assert_eq!(automations.json["automations"][0]["id"], "a1");

        let deleted = send(
            state.clone(),
            Method::DELETE,
            "/api/v1/assistant/sessions/s1",
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted.json, json!({"deleted": true, "sessionId": "s1"}));
        let deleted_again = send(
            state,
            Method::DELETE,
            "/api/v1/assistant/sessions/s1",
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted_again.status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn segundo_escritor_e_recusado_pelo_lease() {
        let (state, fixture) = assistant_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "assistant",
            fixture.db.path(),
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(150),
        );
        let state = state.with_assistant_writer(std::sync::Arc::new(writer));
        let held = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let response = send(
            state,
            Method::POST,
            "/api/v1/assistant/notifications/ack-all",
            &[("x-calmon-session", SESSION)],
            Some("{}"),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }
}
