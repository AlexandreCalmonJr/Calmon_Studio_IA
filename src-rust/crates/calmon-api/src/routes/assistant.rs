// Domínio `assistant` (`server/routes/assistantRouter.ts` + `assistantAutomationRoutes.ts`)
// — Lote S da Fase 4.
// ## Enumeração das 46 rotas
// | # | Rota | Auth | Estado / banco / IA / SO | Situação |
// |---|---|---|---|---|
// | 1 | `GET /assistant/playbooks` | sessão | constante estática | **migrada** |
// | 2 | `GET /assistant/metrics` | sessão + admin | métricas em memória (`AssistantMetrics` no `AppState`) | **migrada** |
// | 3 | `POST /assistant/command` | sessão/companion + rate limit | IA + ferramentas + memória | **migrada sob flag** (`CALMON_RUST_ASSISTANT_LOOP`) |
// | 4 | `POST /assistant/command/stream` | idem + gate | SSE | **migrada sob flag** (eventos `token`/`tool`/`final`/`error`) |
// | 5 | `GET /assistant/sessions` | sessão | lê `assistant_sessions`/mensagens | **migrada** |
// | 6 | `GET /assistant/sessions/:sessionId` | sessão | lê as mesmas tabelas | **migrada** |
// | 7 | `DELETE /assistant/sessions/:sessionId` | sessão | apaga as mesmas tabelas | **migrada sob flag** |
// | 8 | `POST /assistant/excel-dashboard` | sessão | rows JSON ou xlsx (exceljs) | adiada (binário xlsx) |
// | 9 | `GET /assistant/governance` | sessão | lê `assistant_governance_prefs` | **migrada** |
// | 10 | `PUT /assistant/governance` | sessão | grava prefs + auditoria | **migrada sob flag** |
// | 11 | `GET /assistant/brain/memories` | sessão | lê `offline_semantic_cache` | **migrada** |
// | 12 | `DELETE /assistant/brain/memories` | sessão | apaga cache + auditoria | **migrada sob flag** |
// | 13 | `GET /assistant/brain/audit` | sessão | lê `assistant_privacy_audit` | **migrada** |
// | 14 | `GET /assistant/brain/backup` | sessão | lê cache + SHA-256 | **migrada** |
// | 15 | `POST /assistant/brain/restore` | sessão | valida SHA-256 e grava cache | **migrada sob flag** |
// | 16 | `GET /assistant/offline/queue` | sessão | lê `offline_sync_queue` | **migrada** |
// | 17 | `POST /assistant/offline/queue` | sessão | grava `offline_sync_queue` | **migrada sob flag** |
// | 18 | `POST /assistant/offline/sync` | sessão | atualiza `offline_sync_queue` | **migrada sob flag** |
// | 19 | `GET /assistant/meta/support` | sessão | função pura | **migrada** |
// | 20 | `POST /assistant/connectors/home-assistant` | sessão | rede externa | adiada (rede) |
// | 21 | `POST /assistant/connectors/youtube-search` | sessão | rede externa | adiada (rede) |
// | 22 | `POST /assistant/system/app-check` | sessão | allowlist estática | **migrada** |
// | 23 | `POST /assistant/system/volume-clamp` | sessão | função pura | **migrada** |
// | 24 | `POST /assistant/system/winget-validate` | sessão | lock em memória do Node | adiada (estado do Node) |
// | 25 | `GET /assistant/system/lock-command` | sessão | constante | **migrada** |
// | 26 | `GET /assistant/system/diagnostics` | sessão/companion | executa diagnóstico no SO | adiada (SO) |
// | 27 | `GET /assistant/system/winget-search` | sessão | executa winget no SO | adiada (SO) |
// | 28 | `GET /assistant/briefing/live` | sessão | Google APIs (rede) | adiada (rede) |
// | 29 | `POST /assistant/security/pin` | sessão | `assistant_pin_vault` (scrypt + DPAPI opcional) | **migrada sob flag** (`security`) |
// | 30 | `POST /assistant/security/pin/verify` | sessão | lê `assistant_pin_vault` | **migrada sob flag** (`security`) |
// | 31 | `GET /assistant/notifications` | sessão | lê `assistant_intent_notifications` | **migrada** |
// | 32 | `POST /assistant/notifications/ack` | sessão | grava a mesma tabela | **migrada sob flag** |
// | 33 | `POST /assistant/notifications/ack-all` | sessão | grava a mesma tabela | **migrada sob flag** |
// | 34 | `POST /assistant/mobile/pair/ticket` | sessão | bilhete efêmero em memória | adiada (estado do Node) |
// | 35 | `POST /assistant/mobile/pair/exchange` | pública + rate limit | pareamento em memória | adiada (estado do Node) |
// | 36 | `GET /assistant/mobile/devices` | sessão | store de pareamento do Node | adiada (estado do Node) |
// | 37 | `POST /assistant/mobile/devices/revoke` | sessão | muta o store de pareamento | adiada (estado do Node) |
// | 38 | `POST /assistant/mobile/upload-to-folder` | sessão/companion | grava notebooks + auth companion | adiada (cross-domain + companion) |
// | 39 | `POST /assistant/mobile/action-card` | sessão | função pura | **migrada** |
// | 40 | `POST /assistant/automations/webhook/:id` | HMAC público | executa automação com efeitos externos | **migrada** |
// | 41 | `GET /assistant/automations` | sessão | lê `assistant_automations` | **migrada** |
// | 42 | `GET /assistant/automations/runs` | sessão | lê `assistant_automation_runs` | **migrada** |
// | 43 | `POST /assistant/automations/:id/run` | sessão | executa automação | **migrada sob flag** |
// | 44 | `GET /assistant/automations/outbox` | sessão | lê `assistant_automation_outbox` | **migrada** |
// | 45 | `POST /assistant/automations/outbox/:id/ack` | sessão | grava o outbox | **migrada sob flag** |
// | 46 | `POST /assistant/automations/decide` | sessão/companion | grava `assistant_automations` | **migrada sob flag** |
// ## Fronteira
// As 12 adiadas dependem de xlsx binário (`excel-dashboard`), rede externa
// (`connectors/*`, `briefing/live`), execução no SO (`system/*`), estado
// efêmero do Node (`winget-validate`, `mobile/pair*`, `mobile/devices*`) ou
// auth de companion + escrita do domínio notebooks (`upload-to-folder`).
// ## Cofre PIN
// `security/pin` e `security/pin/verify` entram JUNTAS só com o lease
// `security` (`CALMON_RUST_WRITES` contendo `security`); sem a flag o Express
// atende as duas como hoje. O PIN é selado com scrypt nos mesmos parâmetros do
// `crypto.scryptSync` do Node (`N=16384`, `r=8`, `p=1`, 32 bytes; o salt é o
// texto UTF-8 dos 32 caracteres hex, não os bytes decodificados) e, no
// Windows, o blob DPAPI do PIN acompanha a linha (`dpapi_blob`); fora do
// Windows `dpapiProtected` é `false`, como o `{ok:false}` do Node. A escrita
// garante `assistant_pin_vault` (mesma DDL e o mesmo `ALTER` tolerante do
// Node) e faz o upsert por `user_id` em `BEGIN IMMEDIATE`; a verificação lê
// `hash`/`salt` do dono e responde `{unlocked}` ou 404 `PIN_NOT_SET`.
// As mensagens de 422 reproduzem o zod por aproximação (mesma forma
// `{error:{code,fields}}`), como nas demais rotas deste arquivo.
// O webhook de automação é público (HMAC opcional via `CALMON_WEBHOOK_SECRET`,
// header `x-calmon-signature`) e por isso é registrado fora das camadas de
// sessão/CSRF; a execução manual `/automations/:id/run` segue protegida e só
// existe com a flag de escrita `assistant`.
// ## Escrita
// Só com `CALMON_RUST_WRITES` contendo `assistant`: lease → epoch → conexão
// gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Sem a flag as
// rotas de escrita não existem aqui e o Express atende como hoje. O cofre PIN
// grava uma tabela de segurança e por isso usa o lease `security`, com a
// mesma sequência.
use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, Role, SessionUser,
};
use crate::control_plane::automation_executor::{
    execute_automation_rule, AutomationActionKind, AutomationExecutionResult,
    AutomationExecutorDeps, AutomationExecutorError, AutomationRunStatus, ExecuteAutomationInput,
    OfflineEntityType, OutboxAckStatus, OutboxInsert,
};
use crate::control_plane::clock::{format_iso_ms, system_now_ms, FixedClock};
use crate::error::ApiError;
use crate::event_bridge::{RealtimeEvent, RealtimeTarget};
use crate::state::AppState;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use calmon_storage::{
    clamp_limit, js_trim, maestro_playbooks, normalize_cache_text, normalize_session_id,
    AssistantRepository, RestoreOutcome, StorageError,
};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
pub fn router(state: AppState) -> Router<AppState> {
    let writes_enabled = state.assistant_writer.is_some();
    let security_writes_enabled = state.security_writer.is_some();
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
        .route("/api/v1/assistant/metrics", get(metrics))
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
        .route("/api/v1/assistant/timers", get(timers_list))
        .route("/api/v1/assistant/timers", post(timer_create))
        .route(
            "/api/v1/assistant/timers/{id}",
            axum::routing::delete(timer_cancel),
        )
        .route("/api/v1/assistant/timers/dispatch", post(timer_dispatch))
        .route("/api/v1/assistant/automations", get(automations_list))
        .route("/api/v1/assistant/automations/runs", get(automation_runs))
        .route("/api/v1/assistant/automations/outbox", get(outbox_list));
    if writes_enabled {
        routes = routes
            .route("/api/v1/assistant/brain/restore", post(brain_restore))
            .route("/api/v1/assistant/offline/sync", post(offline_sync))
            .route(
                "/api/v1/assistant/notifications/ack",
                post(notifications_ack),
            )
            .route(
                "/api/v1/assistant/notifications/ack-all",
                post(notifications_ack_all),
            )
            .route(
                "/api/v1/assistant/automations/outbox/{id}/ack",
                post(outbox_ack),
            )
            .route(
                "/api/v1/assistant/automations/decide",
                post(decide_automation),
            )
            .route(
                "/api/v1/assistant/automations/{id}/run",
                post(run_automation_manual),
            );
    }
    // O par do cofre PIN entra junto com o lease `security` (tabela de
    // segurança): sem a flag o Express atende as duas rotas.
    if security_writes_enabled {
        routes = routes
            .route("/api/v1/assistant/security/pin", post(pin_set))
            .route("/api/v1/assistant/security/pin/verify", post(pin_verify));
    }
    if state.assistant_loop.is_some() || state.storage.is_some() {
        routes = routes
            .route("/api/v1/assistant/command", post(assistant_command))
            .route(
                "/api/v1/assistant/command/stream",
                post(assistant_command_stream),
            );
    }
    let protected = routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));
    // Webhook público (HMAC próprio): registrado depois das camadas de sessão,
    // CSRF e senha para não herdá-las, como o `router.post` público do Express.
    protected.route(
        "/api/v1/assistant/automations/webhook/{id}",
        post(automation_webhook),
    )
}
/// Inicia o disparador de timers persistidos. Só roda quando o processo
/// possui o lease de escrita do domínio assistant.
pub fn autostart_timer_daemon(state: &AppState) {
    if state.assistant_writer.is_none() {
        tracing::info!("timer daemon aguardando CALMON_RUST_WRITES=assistant");
        return;
    }
    let state = state.clone();
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(std::time::Duration::from_secs(1));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            ticker.tick().await;
            let now_iso = format_iso_ms(system_now_ms());
            let timer_now_iso = now_iso.clone();
            let due =
                match run_write(&state, move |repo| repo.claim_due_timers(&timer_now_iso)).await {
                    Ok(items) => items,
                    Err(error) => {
                        tracing::warn!(error = %error, "falha ao verificar timers vencidos");
                        continue;
                    }
                };
            for timer in due {
                let owner = timer
                    .get("userId")
                    .and_then(Value::as_str)
                    .unwrap_or("admin")
                    .to_owned();
                let payload = json!({
                    "id": timer.get("id").cloned().unwrap_or(Value::Null),
                    "kind": "timer",
                    "title": timer.get("title").cloned().unwrap_or(Value::String("Timer concluído".to_owned())),
                    "body": timer.get("body").cloned().unwrap_or(Value::String("Seu timer terminou.".to_owned())),
                    "scheduled_for": timer.get("scheduled_for").cloned().unwrap_or(Value::Null),
                });
                let event = RealtimeEvent::targeted(
                    "assistant_notification",
                    payload,
                    RealtimeTarget::user(owner),
                );
                if let Err(error) = state.emit_realtime(event).await {
                    tracing::warn!(error = %error, "falha ao publicar notificação de timer");
                }
            }

            let due_reminders =
                match run_write(&state, move |repo| repo.claim_due_reminders(&now_iso)).await {
                    Ok(items) => items,
                    Err(error) => {
                        tracing::warn!(error = %error, "falha ao verificar lembretes vencidos");
                        continue;
                    }
                };
            for reminder in due_reminders {
                let owner = reminder
                    .get("userId")
                    .and_then(Value::as_str)
                    .unwrap_or("admin")
                    .to_owned();
                let payload = json!({
                    "id": reminder.get("id").cloned().unwrap_or(Value::Null),
                    "kind": "reminder",
                    "title": reminder.get("title").cloned().unwrap_or(Value::String("Lembrete".to_owned())),
                    "body": reminder.get("body").cloned().unwrap_or(Value::String("Seu lembrete chegou.".to_owned())),
                    "scheduled_for": reminder.get("scheduled_for").cloned().unwrap_or(Value::Null),
                });
                let event = RealtimeEvent::targeted(
                    "assistant_notification",
                    payload,
                    RealtimeTarget::user(owner),
                );
                if let Err(error) = state.emit_realtime(event).await {
                    tracing::warn!(error = %error, "falha ao publicar notificação de lembrete");
                }
            }
        }
    });
}

// ------------------------------------------------------------------- erros
// Erro local do domínio: preserva as formas observáveis do Express
// (`{error,code}`, `{detail,code}`, `{error:{code,fields}}` e o 400 de JSON).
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
impl std::fmt::Display for AssistantError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Api(error) => write!(formatter, "{}", error.detail),
            Self::InvalidJson => formatter.write_str("JSON inválido."),
            Self::Validation(fields) => write!(
                formatter,
                "Validação inválida: {}",
                Value::Object(fields.clone())
            ),
            Self::Express { status, body } => write!(formatter, "HTTP {status}: {body}"),
        }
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
// Lê o banco read-only numa tarefa bloqueante (`rusqlite` é síncrono).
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
// Executa uma escrita sob lease (`spawn_blocking`: rusqlite é síncrono).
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
// `express.json()`: só interpreta `application/json`; JSON inválido → 400.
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
// `String(value || fallback)`.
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
// 1. `GET /assistant/playbooks` (constante estática, sem banco).
async fn playbooks() -> Json<Value> {
    let mut out = Map::new();
    out.insert("playbooks".to_owned(), maestro_playbooks());
    Json(Value::Object(out))
}
// 2. `GET /assistant/metrics` (sessão + admin): snapshot do Node com o texto
// Prometheus anexado (`{...snapshot, prometheus}`).
async fn metrics(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AssistantError> {
    if session.role != Role::Admin {
        return Err(AssistantError::express(
            StatusCode::FORBIDDEN,
            json!({
                "detail": "Permissão insuficiente. Esta ação requer perfil: admin.",
                "code": "forbidden",
            }),
        ));
    }
    let metrics = state.assistant_metrics.as_ref();
    let mut out = match metrics.snapshot() {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    out.insert(
        "prometheus".to_owned(),
        Value::String(metrics.render_prometheus()),
    );
    out.insert("providerTelemetry".to_owned(), metrics.provider_snapshot());
    Ok(Json(Value::Object(out)))
}
// 5. `GET /assistant/sessions`.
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
// 6. `GET /assistant/sessions/:sessionId`.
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
    detail
        .map(Json)
        .ok_or_else(|| AssistantError::wrapped(StatusCode::NOT_FOUND, "error", "session_not_found"))
}
// 9. `GET /assistant/governance`.
async fn governance_get(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AssistantError> {
    let owner = session.username;
    let prefs = run_read(&state, move |repo| repo.get_governance(&owner)).await?;
    Ok(Json(prefs))
}
// 11. `GET /assistant/brain/memories`.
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
// 13. `GET /assistant/brain/audit`.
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
// 14. `GET /assistant/brain/backup`.
async fn brain_backup(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AssistantError> {
    let owner = session.username;
    let backup = run_read(&state, move |repo| repo.export_backup(&owner)).await?;
    Ok(Json(backup))
}
// 16. `GET /assistant/offline/queue`.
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
// 19. `GET /assistant/meta/support`.
async fn meta_support(Query(query): Query<HashMap<String, String>>) -> Json<Value> {
    let account_type = query
        .get("type")
        .cloned()
        .unwrap_or_else(|| "pessoal".to_owned());
    Json(describe_meta_account_support(&account_type))
}
// 22. `POST /assistant/system/app-check`.
async fn app_check(headers: HeaderMap, body: Bytes) -> Result<Json<Value>, AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let app_name = string_or(value.get("app"), "");
    Ok(Json(resolve_allowed_app_launch(&app_name)))
}
// 23. `POST /assistant/system/volume-clamp`.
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
// 25. `GET /assistant/system/lock-command`.
async fn lock_command() -> Json<Value> {
    Json(build_lock_workstation_command())
}
fn parse_timer_duration_seconds(prompt: &str, fallback_minutes: i64) -> i64 {
    static MINUTES: std::sync::OnceLock<Option<regex::Regex>> = std::sync::OnceLock::new();
    static SECONDS: std::sync::OnceLock<Option<regex::Regex>> = std::sync::OnceLock::new();
    let minutes_re =
        MINUTES.get_or_init(|| regex::Regex::new(r"(\d{1,3})\s*(?:min|minuto|minutos|m\b)").ok());
    let seconds_re =
        SECONDS.get_or_init(|| regex::Regex::new(r"(\d{1,5})\s*(?:seg|segundo|segundos|s\b)").ok());
    let normalized = prompt.to_lowercase();
    let minutes = minutes_re
        .as_ref()
        .and_then(|regex| regex.captures(&normalized))
        .and_then(|captures| captures.get(1))
        .and_then(|matched| matched.as_str().parse::<i64>().ok());
    let seconds = seconds_re
        .as_ref()
        .and_then(|regex| regex.captures(&normalized))
        .and_then(|captures| captures.get(1))
        .and_then(|matched| matched.as_str().parse::<i64>().ok());
    if minutes.is_none() && seconds.is_none() {
        return fallback_minutes.clamp(1, 180).saturating_mul(60);
    }
    let total = minutes
        .unwrap_or(0)
        .saturating_mul(60)
        .saturating_add(seconds.unwrap_or(0));
    if total == 0 && minutes.is_some() {
        60
    } else {
        total.clamp(1, 10_800)
    }
}

fn format_timer_duration(seconds: i64) -> String {
    if seconds < 60 {
        format!("{seconds} segundos")
    } else if seconds % 60 == 0 {
        format!("{} minutos", seconds / 60)
    } else {
        format!("{} min e {} s", seconds / 60, seconds % 60)
    }
}

// Resolve comandos de timer pelo Maestro e grava somente no domínio assistant.
async fn create_timer_from_prompt(
    state: &AppState,
    session: &SessionUser,
    prompt: &str,
) -> Result<Option<Value>, String> {
    use crate::control_plane::maestro_engine::{route_maestro_command, MaestroActionKind};
    let route = route_maestro_command(prompt);
    if route.action_kind != MaestroActionKind::AlexaTimer {
        return Ok(None);
    }
    let minutes = route.timer_minutes.unwrap_or(25).clamp(1, 180);
    let duration_seconds = parse_timer_duration_seconds(prompt, minutes);
    if state.assistant_writer.is_none() {
        return Err(
            "O armazenamento de timers ainda está bloqueado até a validação e ativação segura do escritor SQLite."
                .to_owned(),
        );
    }
    let now_ms = system_now_ms();
    let created_at = format_iso_ms(now_ms);
    let scheduled_for =
        format_iso_ms(now_ms.saturating_add(duration_seconds.saturating_mul(1_000)));
    let owner = session.username.clone();
    let timer = run_write(state, move |repo| {
        repo.create_timer(&owner, duration_seconds, &scheduled_for, &created_at)
    })
    .await
    .map_err(|error| error.to_string())?;
    Ok(Some(json!({
        "handled": true,
        "reply": format!("Timer de {minutes} minutos iniciado. Avisarei quando terminar."),
        "timer": timer,
        "route": serde_json::to_value(route).unwrap_or(Value::Null),
    })))
}

async fn timer_dispatch(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let prompt = value
        .get("prompt")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if prompt.trim().is_empty() || prompt.len() > 8_000 {
        return Err(AssistantError::wrapped(
            StatusCode::BAD_REQUEST,
            "error",
            "invalid_timer_prompt",
        ));
    }
    match create_timer_from_prompt(&state, &session, prompt).await {
        Ok(Some(result)) => Ok(Json(result)),
        Ok(None) => Ok(Json(json!({ "handled": false }))),
        Err(message) => Err(AssistantError::wrapped(
            StatusCode::SERVICE_UNAVAILABLE,
            "error",
            &message,
        )),
    }
}

// Timers persistidos em assistant_intent_notifications.
async fn timers_list(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AssistantError> {
    let owner = session.username;
    let timers = run_read(&state, move |repo| repo.list_timers(&owner)).await?;
    Ok(Json(json!({ "timers": timers })))
}

async fn timer_create(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let duration_seconds = value
        .get("seconds")
        .and_then(Value::as_i64)
        .or_else(|| {
            value
                .get("minutes")
                .and_then(Value::as_i64)
                .map(|minutes| minutes.saturating_mul(60))
        })
        .unwrap_or(0);
    if !(1..=10_800).contains(&duration_seconds) {
        return Err(AssistantError::wrapped(
            StatusCode::BAD_REQUEST,
            "error",
            "timer_duration_must_be_between_1_and_10800_seconds",
        ));
    }
    let now_ms = system_now_ms();
    let created_at = format_iso_ms(now_ms);
    let scheduled_for =
        format_iso_ms(now_ms.saturating_add(duration_seconds.saturating_mul(1_000)));
    let owner = session.username;
    let timer = run_write(&state, move |repo| {
        repo.create_timer(&owner, duration_seconds, &scheduled_for, &created_at)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(json!({ "timer": timer }))))
}

async fn timer_cancel(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AssistantError> {
    if id.len() > 128 || !id.starts_with("timer_") {
        return Err(AssistantError::wrapped(
            StatusCode::BAD_REQUEST,
            "error",
            "invalid_timer_id",
        ));
    }
    let owner = session.username;
    let cancelled = run_write(&state, move |repo| repo.cancel_timer(&owner, &id)).await?;
    if !cancelled {
        return Err(AssistantError::wrapped(
            StatusCode::NOT_FOUND,
            "error",
            "timer_not_found_or_already_fired",
        ));
    }
    Ok(Json(json!({ "cancelled": true })))
}

// 31. `GET /assistant/notifications`.
async fn notifications_list(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Json<Value>, AssistantError> {
    let status = query
        .get("status")
        .cloned()
        .unwrap_or_else(|| "unread".to_owned());
    let owner = session.username;
    let notifications =
        run_read(&state, move |repo| repo.list_notifications(&owner, &status)).await?;
    let mut out = Map::new();
    out.insert("notifications".to_owned(), Value::Array(notifications));
    Ok(Json(Value::Object(out)))
}
// 39. `POST /assistant/mobile/action-card`.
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
        &id, &title, &body_text,
    )))
}
// 41. `GET /assistant/automations`.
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
// 42. `GET /assistant/automations/runs`.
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
// 44. `GET /assistant/automations/outbox`.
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
// 7. `DELETE /assistant/sessions/:sessionId` (só com a flag `assistant`).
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
    let deleted = run_write(&state, move |repo| {
        repo.delete_session(&owner, &deleted_for)
    })
    .await?;
    if !deleted {
        return Err(AssistantError::wrapped(
            StatusCode::NOT_FOUND,
            "error",
            "session_not_found",
        ));
    }
    Ok(Json(json!({ "deleted": true, "sessionId": normalized })))
}
// 10. `PUT /assistant/governance` (só com a flag `assistant`).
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
            if matches!(
                value.as_str(),
                "assisted" | "semi_autonomous" | "policy_autonomous"
            ) =>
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
            if matches!(
                value.as_str(),
                "air_gapped" | "hybrid_redacted" | "cloud_full"
            ) =>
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
// 12. `DELETE /assistant/brain/memories` (só com a flag `assistant`).
async fn memories_delete(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AssistantError> {
    let owner = session.username;
    let cleared = run_write(&state, move |repo| repo.clear_memories(&owner)).await?;
    Ok(Json(json!({ "cleared": cleared })))
}
// 15. `POST /assistant/brain/restore` (só com a flag `assistant`).
async fn brain_restore(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let snapshot = if value.is_object() {
        value
    } else {
        Value::Object(Map::new())
    };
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
        RestoreOutcome::InvalidPayload => {
            Err(ApiError::internal("Falha ao restaurar o backup (payload inválido).").into())
        }
    }
}
// 17. `POST /assistant/offline/queue` (201, só com a flag `assistant`).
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
// 18. `POST /assistant/offline/sync`.
async fn offline_sync(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let ids: Vec<String> = match value.get("ids") {
        Some(Value::Array(items)) => items.iter().map(calmon_storage::js_string).collect(),
        _ => Vec::new(),
    };
    let owner = session.username;
    let synced = run_write(&state, move |repo| repo.mark_synced(&owner, &ids)).await?;
    Ok(Json(json!({ "synced": synced })))
}
// 32. `POST /assistant/notifications/ack`.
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
// 33. `POST /assistant/notifications/ack-all`.
async fn notifications_ack_all(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AssistantError> {
    let owner = session.username;
    let cleared = run_write(&state, move |repo| repo.ack_all_notifications(&owner)).await?;
    Ok(Json(json!({ "cleared": cleared })))
}
// 45. `POST /assistant/automations/outbox/:id/ack`.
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
// 46. `POST /assistant/automations/decide`.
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
// 40. `POST /assistant/automations/webhook/:id` (público; HMAC opcional).
///
// Sem `CALMON_WEBHOOK_SECRET` não há assinatura (como no `if (secret)` do
// Node). Com o segredo, o HMAC-SHA256 do corpo JSON compacto precisa bater com
// o header `x-calmon-signature` em tempo constante.
async fn automation_webhook(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AssistantError> {
    let secret = std::env::var("CALMON_WEBHOOK_SECRET").unwrap_or_default();
    if !secret.is_empty() {
        let value = parse_json_body(&headers, &body)?;
        // `JSON.stringify(req.body || {})`: corpo ausente vira `{}`.
        let signed = if value.is_null() { json!({}) } else { value };
        let canonical = serde_json::to_string(&signed).unwrap_or_else(|_| "{}".to_owned());
        let expected = hmac_sha256_hex(secret.as_bytes(), canonical.as_bytes());
        let received = headers
            .get("x-calmon-signature")
            .and_then(|value| value.to_str().ok())
            .unwrap_or("");
        if !constant_time_eq(received.as_bytes(), expected.as_bytes()) {
            return Err(AssistantError::express(
                StatusCode::UNAUTHORIZED,
                json!({ "detail": "Assinatura HMAC de webhook inválida." }),
            ));
        }
    }
    let lookup_id = id.clone();
    let row = run_read(&state, move |repo| repo.get_automation(&lookup_id, None)).await?;
    let Some(row) = row else {
        return Err(automation_not_authorized());
    };
    if row.get("status").and_then(Value::as_str) != Some("approved") {
        return Err(automation_not_authorized());
    }
    let owner = string_or(row.get("user_id"), "admin");
    let rule_text = string_or(row.get("rule_text"), "");
    let now_ms = i64::try_from(chrono_millis()).unwrap_or(i64::MAX);
    let now_iso = format_iso_ms(now_ms);
    let execution =
        run_automation(&state, &id, &owner, &rule_text, now_ms, now_iso.clone()).await?;
    Ok(Json(json!({
        "triggered": true,
        "id": id,
        "receivedAt": now_iso,
        "execution": execution,
    })))
}
// 43. `POST /assistant/automations/:id/run` (sessão; só com a flag `assistant`).
async fn run_automation_manual(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, AssistantError> {
    if !valid_automation_id(&id) {
        return Err(AssistantError::express(
            StatusCode::BAD_REQUEST,
            json!({ "error": "invalid_automation_id" }),
        ));
    }
    let owner = session.username;
    let lookup_id = id.clone();
    let lookup_owner = owner.clone();
    let row = run_read(&state, move |repo| {
        repo.get_automation(&lookup_id, Some(&lookup_owner))
    })
    .await?;
    let Some(row) = row else {
        return Err(AssistantError::express(
            StatusCode::NOT_FOUND,
            json!({ "error": "automation_not_found" }),
        ));
    };
    if row.get("status").and_then(Value::as_str) != Some("approved") {
        return Err(AssistantError::express(
            StatusCode::CONFLICT,
            json!({ "error": "automation_not_approved" }),
        ));
    }
    let rule_text = string_or(row.get("rule_text"), "");
    let now_ms = i64::try_from(chrono_millis()).unwrap_or(i64::MAX);
    let now_iso = format_iso_ms(now_ms);
    let execution =
        run_automation(&state, &id, &owner, &rule_text, now_ms, now_iso.clone()).await?;
    Ok(Json(json!({
        "id": id,
        "executedAt": now_iso,
        "execution": execution,
    })))
}
// Executa a regra sob o lease e grava `last_run_at` + `assistant_automation_runs`.
///
// O `catch` do Node fica aqui: erro do executor vira `failed` com a mensagem
// cortada em 180 caracteres, e as duas escritas seguintes continuam.
async fn run_automation(
    state: &AppState,
    automation_id: &str,
    owner: &str,
    rule_text: &str,
    now_ms: i64,
    now_iso: String,
) -> Result<AutomationExecutionResult, AssistantError> {
    let automation_id = automation_id.to_owned();
    let owner = owner.to_owned();
    let rule_text = rule_text.to_owned();
    run_write(state, move |repo| {
        let clock = FixedClock::new(now_ms);
        let mut deps = SqliteAutomationDeps { repo };
        let execution = execute_automation_rule(
            &mut deps,
            &clock,
            ExecuteAutomationInput {
                automation_id: &automation_id,
                user_id: &owner,
                rule_text: &rule_text,
                now_ms: Some(now_ms),
            },
        )
        .unwrap_or_else(|err| failed_execution(err.message()));
        repo.mark_automation_run(&automation_id, &now_iso)?;
        repo.insert_automation_run(
            &automation_id,
            &rule_text,
            &now_iso,
            &owner,
            execution.status.as_str(),
            execution.action_kind.as_str(),
            &execution.summary_pt,
            execution.outbox_id.as_deref(),
        )?;
        Ok(execution)
    })
    .await
}
// 403 do webhook: automação ausente ou não aprovada.
fn automation_not_authorized() -> AssistantError {
    AssistantError::express(
        StatusCode::FORBIDDEN,
        json!({ "detail": "Automação não encontrada ou não autorizada." }),
    )
}
// `{status:'failed', actionKind:'desconhecida', summaryPt:'Falha ao executar: ...'}`
// do `catch` da rota do Node (mensagem cortada em 180 unidades UTF-16).
fn failed_execution(message: &str) -> AutomationExecutionResult {
    AutomationExecutionResult {
        status: AutomationRunStatus::Failed,
        action_kind: AutomationActionKind::Desconhecida,
        summary_pt: format!(
            "Falha ao executar: {}",
            calmon_storage::js_slice(message, 180)
        ),
        outbox_id: None,
        payload: None,
    }
}
// `^[A-Za-z0-9_.:-]{1,128}$` sobre o id da automação.
fn valid_automation_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '_' | '.' | ':' | '-')
        })
}
// Adapter da trait do executor sobre o repositório SQLite já aberto sob lease.
///
// O `INSERT` do outbox e os `COUNT` do resumo vivem em
// `calmon_storage::AssistantRepository`; a fila offline é o
// `enqueue_offline_action` do mesmo repositório.
struct SqliteAutomationDeps<'a> {
    repo: &'a AssistantRepository,
}
impl AutomationExecutorDeps for SqliteAutomationDeps<'_> {
    fn enqueue_offline_action(
        &mut self,
        user_id: &str,
        entity_type: OfflineEntityType,
        payload: &Value,
    ) -> Result<(), AutomationExecutorError> {
        self.repo
            .enqueue_offline_action(user_id, entity_type.as_str(), payload)
            .map(|_| ())
            .map_err(executor_storage_error)
    }
    fn insert_outbox_item(
        &mut self,
        item: OutboxInsert<'_>,
    ) -> Result<String, AutomationExecutorError> {
        let payload_json = serde_json::to_string(item.payload).map_err(|err| {
            AutomationExecutorError::new(format!("payload do outbox inválido: {err}"))
        })?;
        self.repo
            .insert_outbox_item(
                item.user_id,
                item.automation_id,
                item.action_kind.as_str(),
                &payload_json,
                item.now_iso,
            )
            .map_err(executor_storage_error)
    }
    fn count_approved_automations(&self, user_id: &str) -> Result<u64, AutomationExecutorError> {
        self.repo
            .count_approved_automations(user_id)
            .map_err(executor_storage_error)
    }
    fn count_pending_outbox(&self, user_id: &str) -> Result<u64, AutomationExecutorError> {
        self.repo
            .count_pending_outbox(user_id)
            .map_err(executor_storage_error)
    }
    fn count_pending_offline_queue(&self, user_id: &str) -> Result<u64, AutomationExecutorError> {
        self.repo
            .count_pending_offline_queue(user_id)
            .map_err(executor_storage_error)
    }
    fn ack_outbox_item(
        &mut self,
        user_id: &str,
        id: &str,
        status: OutboxAckStatus,
        _now_iso: &str,
    ) -> Result<bool, AutomationExecutorError> {
        // O repositório grava `updated_at` pelo próprio SQLite; o instante
        // injetado pelo executor fica só como contrato da trait.
        self.repo
            .ack_outbox_item(user_id, id, status.as_str())
            .map_err(executor_storage_error)
    }
}
fn executor_storage_error(error: StorageError) -> AutomationExecutorError {
    AutomationExecutorError::new(error.to_string())
}
// `HMAC-SHA256(secret, message)` em hexadecimal minúsculo.
///
// Implementação direta do RFC 2104 com o `Sha256` já usado no crate.
fn hmac_sha256_hex(secret: &[u8], message: &[u8]) -> String {
    const BLOCK_SIZE: usize = 64;
    let mut key = [0u8; BLOCK_SIZE];
    if secret.len() > BLOCK_SIZE {
        let digest = Sha256::digest(secret);
        key[..digest.len()].copy_from_slice(&digest);
    } else {
        key[..secret.len()].copy_from_slice(secret);
    }
    let mut inner = Sha256::new();
    let mut outer = Sha256::new();
    for byte in key {
        inner.update([byte ^ 0x36]);
        outer.update([byte ^ 0x5c]);
    }
    inner.update(message);
    let inner_digest = inner.finalize();
    outer.update(inner_digest);
    hex_lower(&outer.finalize())
}
fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}
// Comparação em tempo constante (`crypto.timingSafeEqual` do Node).
///
// Comprimentos diferentes devolvem `false` imediatamente, como o Node checa
// antes de chamar o `timingSafeEqual`.
fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}
// `Date.now()` (ms desde a época Unix).
fn chrono_millis() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}
// ---------------------------------------------------------------- cofre PIN
// `assistant_pin_vault`: tabela de segurança criada pelo Node no boot do
// router do assistant e gravada aqui sob o lease `security`.
const PIN_VAULT_UPSERT_SQL: &str = "INSERT INTO assistant_pin_vault \
     (user_id, hash, salt, dpapi_blob, updated_at) VALUES (?1, ?2, ?3, ?4, ?5) \
     ON CONFLICT(user_id) DO UPDATE SET hash = excluded.hash, salt = excluded.salt, \
     dpapi_blob = excluded.dpapi_blob, updated_at = excluded.updated_at";
// Parâmetros padrão do `crypto.scryptSync` do Node (`N=16384, r=8, p=1`).
const PIN_SCRYPT_N: u32 = 16_384;
const PIN_SCRYPT_R: u32 = 8;
const PIN_SCRYPT_P: u32 = 1;
// `scryptSync(..., 32)`: hash do PIN em bytes.
const PIN_HASH_LEN: usize = 32;
// `{saltHex, hashHex}` de `sealCalmonVaultPin`.
struct SealedPinRecord {
    salt_hex: String,
    hash_hex: String,
}
// `/^\d{4,12}$/`: só dígitos ASCII, 4 a 12.
fn pin_digits_ok(text: &str) -> bool {
    (4..=12).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_digit())
}
// `sealCalmonVaultPin(pin)`: salt de 16 bytes em hex (32 caracteres) e
// `scryptSync(clean, saltHex, 32)`.
fn seal_calmon_vault_pin(pin: &str) -> Result<SealedPinRecord, String> {
    use crate::control_plane::password_hash::scrypt;
    let clean = js_trim(pin);
    if !pin_digits_ok(clean) {
        return Err("O PIN deve conter de 4 a 12 dígitos numéricos.".to_owned());
    }
    let mut salt = [0u8; 16];
    getrandom::getrandom(&mut salt)
        .map_err(|err| format!("Entropia indisponível para o salt do PIN: {err}"))?;
    let salt_hex = hex_lower(&salt);
    let hash = scrypt(
        clean.as_bytes(),
        salt_hex.as_bytes(),
        PIN_SCRYPT_N,
        PIN_SCRYPT_R,
        PIN_SCRYPT_P,
        PIN_HASH_LEN,
    )
    .map_err(|err| err.to_string())?;
    Ok(SealedPinRecord {
        salt_hex,
        hash_hex: hex_lower(&hash),
    })
}
// `verifyCalmonVaultPin(pin, record)`: mesmo scrypt e comparação em tempo
// constante; hash armazenado é lido como `Buffer.from(hex, 'hex')`.
fn verify_calmon_vault_pin(pin: &str, salt_hex: &str, hash_hex: &str) -> bool {
    use crate::control_plane::password_hash::scrypt;
    let clean = js_trim(pin);
    if !pin_digits_ok(clean) {
        return false;
    }
    let Ok(candidate) = scrypt(
        clean.as_bytes(),
        salt_hex.as_bytes(),
        PIN_SCRYPT_N,
        PIN_SCRYPT_R,
        PIN_SCRYPT_P,
        PIN_HASH_LEN,
    ) else {
        return false;
    };
    let stored = hex_decode_lenient(hash_hex);
    candidate.len() == stored.len() && constant_time_eq(&candidate, &stored)
}
// `Buffer.from(text, 'hex')`: para no primeiro par inválido e descarta o
// nibble ímpar final.
fn hex_decode_lenient(text: &str) -> Vec<u8> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    let mut index = 0;
    while index + 1 < bytes.len() {
        let (Some(high), Some(low)) = (hex_nibble(bytes[index]), hex_nibble(bytes[index + 1]))
        else {
            break;
        };
        out.push((high << 4) | low);
        index += 2;
    }
    out
}
fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}
// `AssistantPinSchema`: `{pin: string().trim().regex(/^\d{4,12}$/)}` estrito.
fn validate_pin_body(value: &Value) -> Result<String, AssistantError> {
    let empty = Map::new();
    let object = match value {
        // `parseBody` valida `req.body ?? {}`.
        Value::Null => &empty,
        Value::Object(map) => map,
        other => {
            let mut fields = Map::new();
            field_error(
                &mut fields,
                "_root",
                format!(
                    "Invalid input: expected object, received {}",
                    crate::routes::chat::json_type_name(other)
                ),
            );
            return Err(AssistantError::Validation(fields));
        }
    };
    let mut fields = Map::new();
    for key in object.keys() {
        if key != "pin" {
            field_error(&mut fields, "_root", format!("Unrecognized key: \"{key}\""));
        }
    }
    let mut pin = String::new();
    match object.get("pin") {
        None => field_error(
            &mut fields,
            "pin",
            "Invalid input: expected string, received undefined",
        ),
        Some(Value::String(raw)) => {
            let trimmed = js_trim(raw);
            if pin_digits_ok(trimmed) {
                pin = trimmed.to_owned();
            } else {
                field_error(&mut fields, "pin", "Use de 4 a 12 dígitos numéricos.");
            }
        }
        Some(other) => field_error(
            &mut fields,
            "pin",
            format!(
                "Invalid input: expected string, received {}",
                crate::routes::chat::json_type_name(other)
            ),
        ),
    }
    if !fields.is_empty() {
        return Err(AssistantError::Validation(fields));
    }
    Ok(pin)
}
// `AssistantPinVerifySchema`: aceita PIN legado, `min(4).max(32)`.
fn validate_pin_verify_body(value: &Value) -> Result<String, AssistantError> {
    let empty = Map::new();
    let object = match value {
        Value::Null => &empty,
        Value::Object(map) => map,
        other => {
            let mut fields = Map::new();
            field_error(
                &mut fields,
                "_root",
                format!(
                    "Invalid input: expected object, received {}",
                    crate::routes::chat::json_type_name(other)
                ),
            );
            return Err(AssistantError::Validation(fields));
        }
    };
    let mut fields = Map::new();
    for key in object.keys() {
        if key != "pin" {
            field_error(&mut fields, "_root", format!("Unrecognized key: \"{key}\""));
        }
    }
    let mut pin = String::new();
    match object.get("pin") {
        None => field_error(
            &mut fields,
            "pin",
            "Invalid input: expected string, received undefined",
        ),
        Some(Value::String(raw)) => {
            let trimmed = js_trim(raw);
            // O `.length` do zod conta unidades UTF-16.
            let length = trimmed.encode_utf16().count();
            if length < 4 {
                field_error(
                    &mut fields,
                    "pin",
                    "Too small: expected string to have >=4 characters",
                );
            } else if length > 32 {
                field_error(
                    &mut fields,
                    "pin",
                    "Too big: expected string to have <=32 characters",
                );
            } else {
                pin = trimmed.to_owned();
            }
        }
        Some(other) => field_error(
            &mut fields,
            "pin",
            format!(
                "Invalid input: expected string, received {}",
                crate::routes::chat::json_type_name(other)
            ),
        ),
    }
    if !fields.is_empty() {
        return Err(AssistantError::Validation(fields));
    }
    Ok(pin)
}
// Garante `assistant_pin_vault` como o boot do Node: a DDL base e a coluna
// `dpapi_blob` (o `ALTER` do Node é tolerante quando a coluna já existe).
fn ensure_pin_vault(repo: &AssistantRepository) -> Result<(), StorageError> {
    let conn = repo.connection();
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS assistant_pin_vault (
            user_id TEXT PRIMARY KEY,
            hash TEXT NOT NULL,
            salt TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )",
    )?;
    let _ = conn.execute(
        "ALTER TABLE assistant_pin_vault ADD COLUMN dpapi_blob TEXT",
        (),
    );
    Ok(())
}
// `SELECT hash AS hashHex, salt AS saltHex FROM assistant_pin_vault WHERE user_id = ?`.
///
// Tabela ausente (deploy só Rust antes do primeiro PIN) equivale a linha
// ausente: o Node responderia 404 `PIN_NOT_SET` com a tabela vazia.
fn read_pin_vault_record(
    repo: &AssistantRepository,
    user_id: &str,
) -> Result<Option<(String, String)>, StorageError> {
    let conn = repo.connection();
    let table_exists: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'assistant_pin_vault'",
        (),
        |row| row.get(0),
    )?;
    if table_exists == 0 {
        return Ok(None);
    }
    let mut statement =
        conn.prepare("SELECT hash, salt FROM assistant_pin_vault WHERE user_id = ?1")?;
    let mut rows = statement.query([user_id])?;
    match rows.next()? {
        Some(row) => Ok(Some((row.get(0)?, row.get(1)?))),
        None => Ok(None),
    }
}
// Executa uma escrita sob o lease `security` (tabela de segurança do PIN).
async fn run_security_write<T, F>(state: &AppState, op: F) -> Result<T, AssistantError>
where
    T: Send + 'static,
    F: FnOnce(&AssistantRepository) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.security_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de security não configurado (CALMON_RUST_WRITES=security).",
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
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita do security falhou: {err}")))?
    .map_err(|err| AssistantError::Api(err.into_api_error(domain)))
}
// 29. `POST /assistant/security/pin` (só com o lease `security`).
async fn pin_set(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let pin = validate_pin_body(&value)?;
    // scrypt e DPAPI são síncronos e caros: fora do runtime async, como no
    // `await protectSecretWithWindowsDpapi` do Node.
    let sealed = tokio::task::spawn_blocking({
        let pin = pin.clone();
        move || seal_calmon_vault_pin(&pin)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de selagem do PIN falhou: {err}")))?
    .map_err(|message| {
        AssistantError::express(
            StatusCode::BAD_REQUEST,
            json!({ "detail": message, "code": "INVALID_PIN" }),
        )
    })?;
    let dpapi = tokio::task::spawn_blocking({
        let pin = pin.clone();
        move || crate::control_plane::dpapi::protect_secret(pin.as_bytes()).ok()
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de DPAPI do PIN falhou: {err}")))?;
    let owner = session.username;
    let updated_at = format_iso_ms(system_now_ms());
    let hash_hex = sealed.hash_hex;
    let salt_hex = sealed.salt_hex;
    let dpapi_blob = dpapi.clone();
    run_security_write(&state, move |repo| {
        let conn = repo.connection();
        conn.execute_batch("BEGIN IMMEDIATE")?;
        let outcome = (|| -> Result<(), StorageError> {
            ensure_pin_vault(repo)?;
            conn.execute(
                PIN_VAULT_UPSERT_SQL,
                (
                    owner.as_str(),
                    hash_hex.as_str(),
                    salt_hex.as_str(),
                    dpapi_blob.as_deref(),
                    updated_at.as_str(),
                ),
            )?;
            Ok(())
        })();
        match outcome {
            Ok(()) => conn.execute_batch("COMMIT")?,
            Err(err) => {
                let _ = conn.execute_batch("ROLLBACK");
                return Err(err);
            }
        }
        Ok(())
    })
    .await?;
    Ok(Json(json!({
        "configured": true,
        "dpapiProtected": dpapi.is_some(),
    })))
}
// 30. `POST /assistant/security/pin/verify` (só com o lease `security`).
async fn pin_verify(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, AssistantError> {
    let value = parse_json_body(&headers, &body)?;
    let pin = validate_pin_verify_body(&value)?;
    let owner = session.username;
    let record = run_read(&state, move |repo| read_pin_vault_record(repo, &owner)).await?;
    let Some((hash_hex, salt_hex)) = record else {
        return Err(AssistantError::express(
            StatusCode::NOT_FOUND,
            json!({ "detail": "PIN ainda não configurado.", "code": "PIN_NOT_SET" }),
        ));
    };
    let unlocked = verify_calmon_vault_pin(&pin, &salt_hex, &hash_hex);
    Ok(Json(json!({ "unlocked": unlocked })))
}
// ------------------------------------------------------- funções puras (Node)
// `describeMetaAccountSupport(accountType)` de `domainConnectors.ts`.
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
// `ALLOWED_LAUNCHER_APPS` na ordem de inserção do objeto do Node.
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
// `resolveAllowedAppLaunch(appQuery)` de `itTechEngine.ts`.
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
// `clampSystemVolume(level)` de `itTechEngine.ts`.
pub fn clamp_system_volume(level: f64) -> i64 {
    if !level.is_finite() {
        return 50;
    }
    level.round().clamp(0.0, 100.0) as i64
}
// `buildLockWorkstationCommand()` de `itTechEngine.ts`.
pub fn build_lock_workstation_command() -> Value {
    json!({ "bin": "rundll32.exe", "args": ["user32.dll,LockWorkStation"] })
}
// `buildActionableMobileNotification(id, title, body)` de `companionPairingEngine.ts`.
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
// ------------------------------------------------------- comando do assistente
use crate::routes::chat::ChatError;
use axum::response::sse::{Event, Sse};
use calmon_services::provider::ChatMessage;
use std::convert::Infallible;
use std::time::Instant;
use tokio::sync::mpsc;
// Entrada validada do `AssistantCommandSchema`.
#[derive(Debug, Clone)]
pub(crate) struct AssistantCommandInput {
    prompt: String,
    /// Linhas tabulares do comando (validadas, ainda sem uso nesta fatia).
    #[allow(dead_code)]
    rows: Option<Value>,
    /// Token do Spotify (validação apenas).
    #[allow(dead_code)]
    spotify_token: Option<String>,
    history: Option<Value>,
    session_id: Option<String>,
    assistant_name: Option<String>,
}
// Valida o corpo estrito do `AssistantCommandSchema`.
fn validate_assistant_command(body: &Value) -> Result<AssistantCommandInput, ChatError> {
    use crate::routes::chat::{
        json_type_name, optional_string, required_trimmed_string, strict_object, validation_error,
    };
    let object = strict_object(
        body,
        &[
            "prompt",
            "rows",
            "spotifyToken",
            "history",
            "sessionId",
            "assistantName",
        ],
    )?;
    let prompt = required_trimmed_string(&object, "prompt", 32_000)?;
    let rows = match object.get("rows") {
        None => None,
        Some(Value::Array(items)) => {
            if items.len() > 50 {
                return Err(validation_error(
                    "rows",
                    "Too big: expected array to have <= 50 items",
                ));
            }
            for item in items {
                if !item.is_object() {
                    return Err(validation_error(
                        "rows",
                        format!(
                            "Invalid input: expected record, received {}",
                            json_type_name(item)
                        ),
                    ));
                }
            }
            Some(Value::Array(items.clone()))
        }
        Some(other) => {
            return Err(validation_error(
                "rows",
                format!(
                    "Invalid input: expected array, received {}",
                    json_type_name(other)
                ),
            ))
        }
    };
    let spotify_token = optional_string(&object, "spotifyToken", 512, false)?.flatten();
    let history = match object.get("history") {
        None => None,
        Some(Value::Array(items)) if items.len() <= 50 => Some(Value::Array(items.clone())),
        Some(Value::Array(_)) => {
            return Err(validation_error(
                "history",
                "Too big: expected array to have <= 50 items",
            ))
        }
        Some(other) => {
            return Err(validation_error(
                "history",
                format!(
                    "Invalid input: expected array, received {}",
                    json_type_name(other)
                ),
            ))
        }
    };
    let session_id = optional_string(&object, "sessionId", 128, false)?.flatten();
    let assistant_name = optional_string(&object, "assistantName", 80, false)?.flatten();
    Ok(AssistantCommandInput {
        prompt,
        rows,
        spotify_token,
        history,
        session_id,
        assistant_name,
    })
}
// Resposta do comando do assistente (o mesmo payload no JSON e no evento `final`).
pub(crate) struct AssistantCommandOutcome {
    route: Value,
    cascade_tier: String,
    orchestration: Value,
    reply: String,
    llm: Value,
    timer_seconds: Option<i64>,
}
fn try_local_deterministic_dispatch(
    prompt: &str,
    stream_events: Option<&mpsc::UnboundedSender<Value>>,
) -> Option<AssistantCommandOutcome> {
    use crate::control_plane::maestro_engine::{
        evaluate_quick_math_or_conversion, route_maestro_command, select_cascade_tier,
        MaestroActionKind,
    };

    let route = route_maestro_command(prompt);
    if route.action_kind != MaestroActionKind::AlexaCalculo {
        return None;
    }
    let reply = evaluate_quick_math_or_conversion(prompt)?;
    if let Some(sender) = stream_events {
        let _ = sender.send(serde_json::json!({"type":"token","chunk":reply}));
    }
    Some(AssistantCommandOutcome {
        route: serde_json::to_value(route).unwrap_or(Value::Null),
        cascade_tier: serde_json::to_value(select_cascade_tier(prompt))
            .ok()
            .and_then(|value| value.as_str().map(str::to_owned))
            .unwrap_or_else(|| "local_fast".to_owned()),
        orchestration: serde_json::json!({
            "mode": "single",
            "summary": "Intenção matemática resolvida localmente pelo Maestro.",
            "agents": [],
            "steps": ["Avaliar cálculo ou conversão no motor determinístico local."],
            "deliverable": null,
        }),
        reply,
        timer_seconds: None,
        llm: serde_json::json!({
            "provider": "local_deterministic",
            "model": "maestro-engine",
            "latencyMs": 0,
            "toolsEnabled": false,
            "toolsUnavailableReason": "deterministic_local_dispatch",
            "toolCalls": null,
        }),
    })
}

/// Despachador determinístico compartilhado pelo IA Studio e pelo Modo Live.
/// Toda intenção que ainda não possui executor nativo retorna None e segue para
/// a orquestração do assistente, sem declarar sucesso artificialmente.
async fn dispatch_local_maestro_intent(
    state: &AppState,
    session: &SessionUser,
    prompt: &str,
    stream_events: Option<&mpsc::UnboundedSender<Value>>,
) -> Result<Option<AssistantCommandOutcome>, String> {
    use crate::control_plane::maestro_engine::{route_maestro_command, MaestroActionKind};

    if let Some(outcome) = try_local_deterministic_dispatch(prompt, stream_events) {
        return Ok(Some(outcome));
    }

    let route = route_maestro_command(prompt);
    if route.action_kind == MaestroActionKind::AlexaLista {
        let normalized = prompt.to_lowercase();
        let is_list_item = normalized.contains("lista de compras")
            || normalized.contains("adicionar na lista")
            || normalized.contains("adicionar à lista")
            || normalized.contains("adicionar a lista");
        let kind = if is_list_item {
            "list_item"
        } else {
            "reminder"
        };
        let content_re = regex::Regex::new(
            r"(?i)(?:me\s+lembra(?:r)?\s+de|lembre-me\s+de|lembra-me\s+de|anotar|lista\s+de\s+compras|adicionar\s+(?:na|à|a)\s+lista(?:\s+de\s+compras)?)\s+(.+)$"
        ).map_err(|error| error.to_string())?;
        let body = content_re
            .captures(prompt)
            .and_then(|captures| captures.get(1))
            .map(|matched| matched.as_str().trim())
            .filter(|value| !value.is_empty())
            .unwrap_or(prompt.trim());
        if body.chars().count() > 2_000 {
            return Err("O conteúdo do lembrete/lista excede 2.000 caracteres.".to_owned());
        }

        let schedule_re = regex::Regex::new(
            r"(?i)\b(?:em|daqui a)\s+(\d{1,4})\s*(segundos?|s|minutos?|min|horas?|h)\b",
        )
        .map_err(|error| error.to_string())?;
        let delay_seconds = schedule_re.captures(prompt).and_then(|captures| {
            let amount = captures.get(1)?.as_str().parse::<i64>().ok()?;
            let unit = captures.get(2)?.as_str().to_lowercase();
            let multiplier = if unit.starts_with('h') {
                3_600
            } else if unit.starts_with('m') {
                60
            } else {
                1
            };
            Some(amount.saturating_mul(multiplier).clamp(1, 2_592_000))
        });
        let body = if delay_seconds.is_some() {
            schedule_re
                .replace(body, "")
                .trim()
                .trim_end_matches(|character: char| matches!(character, ',' | '.' | ';' | ' '))
                .to_owned()
        } else {
            body.to_owned()
        };
        if body.is_empty() {
            return Err("Informe o conteúdo do lembrete/lista.".to_owned());
        }
        let now_ms = system_now_ms();
        let created_at = format_iso_ms(now_ms);
        let scheduled_for = delay_seconds
            .map(|seconds| format_iso_ms(now_ms.saturating_add(seconds.saturating_mul(1_000))));
        let owner = session.username.clone();
        let title = if is_list_item {
            "Item da lista"
        } else {
            "Lembrete"
        }
        .to_owned();
        let kind = kind.to_owned();
        let body_for_reply = body.clone();
        let item = run_write(state, move |repo| {
            repo.create_assistant_item(
                &owner,
                &kind,
                &title,
                &body,
                scheduled_for.as_deref(),
                &created_at,
            )
        })
        .await
        .map_err(|error| error.to_string())?;
        let reply = if is_list_item {
            format!("Adicionei à sua lista: {body_for_reply}")
        } else if let Some(seconds) = delay_seconds {
            format!(
                "Lembrete agendado para daqui a {}.",
                format_timer_duration(seconds)
            )
        } else {
            format!("Lembrete salvo: {body_for_reply}")
        };
        if let Some(sender) = stream_events {
            let _ = sender.send(json!({"type":"token","chunk":reply}));
        }
        return Ok(Some(AssistantCommandOutcome {
            route: serde_json::to_value(route).unwrap_or(Value::Null),
            cascade_tier: "local_fast".to_owned(),
            orchestration: json!({
                "mode": "single",
                "summary": if is_list_item { "Item salvo na lista local." } else { "Lembrete salvo localmente." },
                "agents": [],
                "steps": ["Validar conteúdo e persistir item vinculado ao usuário no SQLite."],
                "deliverable": item,
            }),
            reply,
            llm: json!({
                "provider": "local_deterministic",
                "model": "assistant-reminders",
                "latencyMs": 0,
                "toolsEnabled": false,
                "toolsUnavailableReason": "deterministic_local_dispatch",
                "toolCalls": null,
            }),
            timer_seconds: None,
        }));
    }
    if route.action_kind == MaestroActionKind::AlexaVolume
        || route.action_kind == MaestroActionKind::AlexaApp
        || route.action_kind == MaestroActionKind::AlexaMidia
    {
        let normalized = prompt.to_lowercase();
        let action = if route.action_kind == MaestroActionKind::AlexaVolume {
            let direction = if ["silenciar", "silencie", "mutar", "mudo", "mute"]
                .iter()
                .any(|term| normalized.contains(term))
            {
                "mute"
            } else if [
                "abaixar", "abaixe", "diminuir", "diminua", "baixar", "reduzir",
            ]
            .iter()
            .any(|term| normalized.contains(term))
            {
                "down"
            } else if ["aumentar", "aumente", "subir", "mais alto", "volume alto"]
                .iter()
                .any(|term| normalized.contains(term))
            {
                "up"
            } else {
                return Err(
                    "Informe se deseja aumentar, diminuir ou silenciar o volume.".to_owned(),
                );
            };
            json!({"type": "volume", "direction": direction})
        } else if route.action_kind == MaestroActionKind::AlexaApp {
            let target = if normalized.contains("calculadora") {
                "calc.exe"
            } else if normalized.contains("bloco de notas") || normalized.contains("notepad") {
                "notepad.exe"
            } else if normalized.contains("explorador") || normalized.contains("explorer") {
                "explorer.exe"
            } else if normalized.contains("vscode") || normalized.contains("visual studio code") {
                "code"
            } else if normalized.contains("spotify") {
                "spotify:"
            } else if normalized.contains("google") || normalized.contains("navegador") {
                "https://www.google.com"
            } else {
                return Err("Aplicativo não reconhecido. Posso abrir Calculadora, Bloco de Notas, Explorador, VS Code, Spotify ou Google.".to_owned());
            };
            json!({"type": "openApp", "target": target})
        } else {
            let key = if [
                "proxima musica",
                "próxima música",
                "proxima faixa",
                "próxima faixa",
                "pular musica",
                "pular música",
                "pular faixa",
                "avancar musica",
                "avançar música",
                "faixa seguinte",
            ]
            .iter()
            .any(|term| normalized.contains(term))
            {
                "next"
            } else if [
                "musica anterior",
                "música anterior",
                "faixa anterior",
                "voltar musica",
                "voltar música",
                "voltar faixa",
            ]
            .iter()
            .any(|term| normalized.contains(term))
            {
                "prev"
            } else if [
                "pausar",
                "pausa",
                "continuar",
                "retomar",
                "play pause",
                "play/pause",
                "parar musica",
                "parar música",
            ]
            .iter()
            .any(|term| normalized.contains(term))
            {
                "play_pause"
            } else {
                // Pedidos como "tocar música X" precisam de integração com
                // catálogo/serviço de streaming; não devem virar play/pause.
                return Ok(None);
            };
            json!({"type": "mediaKey", "key": key})
        };

        if !state.native_ws && state.event_bridge.is_none() {
            return Err("Canal seguro de comunicação com o desktop indisponível.".to_owned());
        }
        let event = RealtimeEvent::targeted(
            "assistant_desktop_action",
            json!({"action": action}),
            RealtimeTarget::user(session.username.clone()),
        );
        if state.native_ws {
            let delivered = state.publish_realtime(&event);
            if delivered == 0 {
                return Err("Nenhum cliente desktop está conectado ao canal realtime.".to_owned());
            }
        } else {
            state.emit_realtime(event).await.map_err(|error| {
                format!("Não foi possível encaminhar a ação ao desktop: {error}")
            })?;
        }

        let reply = if action["type"] == "volume" {
            let direction = action["direction"].as_str().unwrap_or_default();
            let label = match direction {
                "up" => "aumentar",
                "down" => "diminuir",
                _ => "silenciar",
            };
            format!("Comando para {label} o volume encaminhado ao desktop.")
        } else if action["type"] == "mediaKey" {
            let key = action["key"].as_str().unwrap_or_default();
            let label = match key {
                "next" => "avançar para a próxima faixa",
                "prev" => "voltar para a faixa anterior",
                _ => "reproduzir/pausar",
            };
            format!("Comando para {label} encaminhado ao desktop.")
        } else {
            format!(
                "Comando para abrir {} encaminhado ao desktop.",
                action["target"].as_str().unwrap_or("o aplicativo")
            )
        };
        if let Some(sender) = stream_events {
            let _ = sender.send(json!({"type":"token","chunk":reply}));
        }
        return Ok(Some(AssistantCommandOutcome {
            route: serde_json::to_value(route).unwrap_or(Value::Null),
            cascade_tier: "local_fast".to_owned(),
            orchestration: json!({
                "mode": "single",
                "summary": "Ação desktop encaminhada ao cliente Tauri por evento realtime direcionado ao usuário.",
                "agents": [],
                "steps": ["Validar intent e allowlist no Rust.", "Encaminhar comando estruturado ao Tauri; sem shell ou argumentos livres."],
                "deliverable": action,
            }),
            reply,
            llm: json!({
                "provider": "local_deterministic",
                "model": "tauri-desktop-bridge",
                "latencyMs": 0,
                "toolsEnabled": false,
                "toolsUnavailableReason": "deterministic_local_dispatch",
                "toolCalls": null,
            }),
            timer_seconds: None,
        }));
    }

    if route.action_kind != MaestroActionKind::AlexaTimer {
        return Ok(None);
    }

    let minutes = route.timer_minutes.unwrap_or(25).clamp(1, 180);
    let duration_seconds = parse_timer_duration_seconds(prompt, minutes);
    if state.assistant_writer.is_none() {
        return Err(
            "Timer persistente indisponível: o escritor SQLite do domínio assistant ainda não foi habilitado após a validação das migrações."
                .to_owned(),
        );
    }

    let now_ms = system_now_ms();
    let created_at = format_iso_ms(now_ms);
    let scheduled_for =
        format_iso_ms(now_ms.saturating_add(duration_seconds.saturating_mul(1_000)));
    let owner = session.username.clone();
    let timer = run_write(state, move |repo| {
        repo.create_timer(&owner, duration_seconds, &scheduled_for, &created_at)
    })
    .await
    .map_err(|error| error.to_string())?;

    let reply = format!(
        "Timer de {} iniciado. Avisarei quando terminar.",
        format_timer_duration(duration_seconds)
    );
    if let Some(sender) = stream_events {
        let _ = sender.send(json!({"type":"token","chunk":reply}));
    }

    Ok(Some(AssistantCommandOutcome {
        route: serde_json::to_value(route).unwrap_or(Value::Null),
        cascade_tier: "local_fast".to_owned(),
        orchestration: json!({
            "mode": "single",
            "summary": "Timer persistido localmente pelo Maestro.",
            "agents": [],
            "steps": ["Gravar prazo UTC no SQLite sob lease do domínio assistant."],
            "deliverable": null,
        }),
        reply,
        llm: json!({
            "provider": "local_deterministic",
            "model": "persistent-timer",
            "latencyMs": 0,
            "toolsEnabled": false,
            "toolsUnavailableReason": "deterministic_local_dispatch",
            "toolCalls": null,
            "timerId": timer.get("id").cloned().unwrap_or(Value::Null),
            "scheduledFor": timer.get("scheduled_for").cloned().unwrap_or(Value::Null),
        }),
        timer_seconds: Some(duration_seconds),
    }))
}

impl AssistantCommandOutcome {
    /// Objeto da resposta, na ordem do Node (`route`, `cascadeTier`, `reply`, ...).
    fn payload(&self) -> Map<String, Value> {
        let mut map = Map::new();
        map.insert("route".to_owned(), self.route.clone());
        map.insert(
            "cascadeTier".to_owned(),
            Value::String(self.cascade_tier.clone()),
        );
        map.insert("reply".to_owned(), Value::String(self.reply.clone()));
        map.insert("orchestration".to_owned(), self.orchestration.clone());
        map.insert("llm".to_owned(), self.llm.clone());
        if let Some(seconds) = self.timer_seconds {
            map.insert("timerSeconds".to_owned(), Value::from(seconds));
        }
        map
    }
}
// Núcleo compartilhado do IA Studio e do Modo Live: despacho determinístico,
// contexto multiagente, política de privacidade, HybridRouter e gateway.
pub(crate) async fn run_assistant_command(
    state: &AppState,
    session: &SessionUser,
    input: &AssistantCommandInput,
    stream_events: Option<mpsc::UnboundedSender<Value>>,
) -> Result<AssistantCommandOutcome, String> {
    use crate::control_plane::assistant_llm::{
        generate_assistant_reply, GenerateAssistantReplyInput, ToolStepEvent, ToolStepPhase,
    };
    use crate::control_plane::assistant_loop::{OrchestrationAgent, OrchestrationSummary};
    use crate::control_plane::orchestration::{
        is_maestro_owned_intent, plan_multi_agent_execution, resolve_session_agent,
        PlanMultiAgentOptions, DEFAULT_ASSISTANT_NAME,
    };
    use crate::control_plane::turn_context::{
        build_turn_context, BuildTurnContextInput, HistoryMessage,
    };

    if let Some(outcome) =
        dispatch_local_maestro_intent(state, session, &input.prompt, stream_events.as_ref()).await?
    {
        return Ok(outcome);
    }

    let owner = session.username.clone();
    let governance = run_read(state, move |repo| repo.get_governance(&owner))
        .await
        .map_err(|error| error.to_string())?;
    let privacy_mode = governance
        .get("privacyMode")
        .and_then(Value::as_str)
        .unwrap_or("hybrid_redacted");
    let path = state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| "Storage SQLite não configurado.".to_owned())?;
    let catalog =
        tokio::task::spawn_blocking(move || crate::routes::chat::load_turn_snapshots(&path, None))
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())?;
    let assistant_name = input
        .assistant_name
        .clone()
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| DEFAULT_ASSISTANT_NAME.to_owned());
    let session_id = input.session_id.clone().unwrap_or_default();
    let plan = plan_multi_agent_execution(
        &input.prompt,
        &catalog.agents,
        &assistant_name,
        &PlanMultiAgentOptions {
            active_agent: resolve_session_agent(&session_id, &catalog.agents),
            maestro_owned_intent: is_maestro_owned_intent(&input.prompt),
        },
    );
    let mut orchestration = serde_json::json!({
        "mode": plan.mode.as_str(),
        "summary": &plan.summary,
        "agents": plan.invoked_agents.iter().map(|agent| {
            let display = agent
                .proper_name
                .clone()
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| agent.name.clone());
            serde_json::json!({
                "role": &agent.role,
                "name": display,
                "handle": &agent.handle,
            })
        }).collect::<Vec<_>>(),
        "steps": &plan.steps,
        "deliverable": plan.deliverable.map(|kind| kind.as_str()),
    });
    let orchestration_summary = OrchestrationSummary {
        mode: plan.mode.as_str().to_owned(),
        invoked_agents: plan
            .invoked_agents
            .iter()
            .map(|agent| OrchestrationAgent {
                role: agent.role.clone(),
                name: agent.name.clone(),
                proper_name: agent.proper_name.clone(),
                handle: agent.handle.clone(),
            })
            .collect(),
        steps: plan.steps.clone(),
        summary: plan.summary.clone(),
    };
    let history_value = input.history.clone().unwrap_or(Value::Array(Vec::new()));
    let history_messages: Vec<HistoryMessage> = history_value
        .as_array()
        .map(|items| {
            items
                .iter()
                .map(|item| HistoryMessage {
                    role: item.get("role").and_then(Value::as_str).map(str::to_owned),
                    content: item
                        .get("content")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                })
                .collect()
        })
        .unwrap_or_default();
    let now_iso = state.gateway.clock().now_iso();
    let turn = build_turn_context(&BuildTurnContextInput {
        agents: catalog.agents,
        agent_memories: catalog.agent_memories,
        brain_memories: catalog.brain_memories,
        context_sets: catalog.context_sets,
        workspace_projects: catalog.workspace_projects,
        project_memories: catalog.project_memories,
        skills_list: catalog.skills_list,
        agent_routes: catalog.agent_routes,
        owner_user_id: session.username.clone(),
        prompt: input.prompt.clone(),
        agent_role: plan.invoked_agents.first().map(|agent| agent.role.clone()),
        history_messages,
        requested_model: None,
        now_iso,
        ..BuildTurnContextInput::default()
    });
    let primary_agent = turn.agent.clone();
    let primary_role = primary_agent.role.as_str();
    // O IA Studio e o Modo Live resolvem o runtime pelo mesmo HybridRouter
    // usado pelo chat: cofre por usuário, capacidade, papel e política de custo.
    let requested_model = turn.runtime.resolved_model.requested_model.trim();
    let configured_runtime = crate::routes::models::resolve_chat_runtime(
        state,
        &session.username,
        Some(requested_model),
        Some(primary_role),
        privacy_mode == "air_gapped",
    )
    .await
    .filter(|runtime| privacy_mode != "air_gapped" || runtime.is_local)
    .or_else(|| {
        state
            .assistant_loop
            .clone()
            .filter(|runtime| privacy_mode != "air_gapped" || runtime.is_local)
    })
    .ok_or_else(|| format!("Nenhum provedor elegível para o agente {primary_role}."))?;
    let runtime = configured_runtime.as_ref().clone();
    let model = runtime.model.clone();
    let mut ctx = crate::routes::control_plane::tool_context(
        state.gateway.as_ref(),
        session,
        None,
        input.session_id.clone(),
        None,
    );
    // O catálogo define a allowlist/autonomia do agente primário. Se o
    // registro não existir, a política fecha ferramentas por padrão.
    let agent_policy_source =
        crate::control_plane::agent_tool_policy::AgentToolPolicySource::from(&primary_agent);
    let mut search_tool_grants =
        crate::control_plane::agent_tool_policy::active_skill_allowed_tools(
            &turn.runtime.skills_used,
        );
    if matches!(
        primary_role,
        "calmon_master"
            | "maestro"
            | "research"
            | "researcher"
            | "research_analyst"
            | "news_analyst"
    ) {
        search_tool_grants.push("web_search".to_owned());
    }
    let agent_tool_policy = crate::control_plane::agent_tool_policy::build_agent_tool_policy(
        &agent_policy_source,
        Some(ctx.role),
        &search_tool_grants,
    );
    ctx.autonomy = agent_tool_policy.autonomy.clone();
    ctx.scopes = agent_tool_policy.gateway_scopes();
    let secondary_specs = crate::control_plane::orchestration::select_secondary_agents(
        &plan,
        primary_role,
        crate::control_plane::orchestration::DEFAULT_SECONDARY_AGENT_LIMIT,
    );
    let mut multi_agent_notes = Vec::new();
    let mut agent_outputs = Vec::new();
    if !secondary_specs.is_empty() {
        multi_agent_notes.push(format!(
            "Plano de Multi-Orquestração ({}):\n{}",
            plan.mode.as_str(),
            plan.steps
                .iter()
                .map(|step| format!("- {step}"))
                .collect::<Vec<_>>()
                .join("\n")
        ));
        for spec in &secondary_specs {
            let display = spec
                .proper_name
                .clone()
                .filter(|name| !name.is_empty())
                .unwrap_or_else(|| spec.name.clone());
            let mission = spec
                .mission
                .clone()
                .filter(|mission| !mission.is_empty())
                .unwrap_or_else(|| spec.role.clone());
            if let Some(sender) = stream_events.as_ref() {
                let _ = sender.send(json!({
                    "type": "status",
                    "message": format!("Maestro delegando para {display} ({mission})..."),
                }));
            }
            let specialist_ctx = crate::routes::control_plane::tool_context(
                state.gateway.as_ref(),
                session,
                None,
                input.session_id.clone(),
                None,
            );
            // Cada especialista recebe sua própria seleção automática pelo papel.
            // Se não houver conexão elegível, reutiliza o runtime primário autorizado.
            let specialist_runtime = crate::routes::models::resolve_chat_runtime(
                state,
                &session.username,
                None,
                Some(&spec.role),
                privacy_mode == "air_gapped",
            )
            .await
            .filter(|runtime| privacy_mode != "air_gapped" || runtime.is_local)
            .unwrap_or_else(|| std::sync::Arc::new(runtime.clone()));
            let specialist_model = specialist_runtime.model.clone();
            match crate::control_plane::assistant_loop::run_secondary_agent_consultation(
                &specialist_runtime.client,
                &specialist_runtime.fallback_clients,
                state.gateway.clone(),
                specialist_ctx,
                &input.prompt,
                &specialist_model,
                spec,
                plan.mode.as_str(),
            )
            .await
            {
                Ok(summary) => {
                    if !summary.unavailable_models.is_empty() {
                        crate::routes::models::record_unavailable_chat_models(
                            state,
                            &session.username,
                            &summary.unavailable_models,
                        )
                        .await;
                    }
                    state.assistant_metrics.record_inference(
                        &summary.model_used,
                        summary.latency_ms,
                        true,
                        summary.fallback_occurred,
                    );
                    multi_agent_notes.push(format!(
                        "Parecer real de {display} (modelo {}):\\n{}",
                        summary.model_used,
                        calmon_storage::js_slice(&summary.text, 750)
                    ));
                    agent_outputs.push(json!({
                        "agent_role": &spec.role,
                        "agent_name": &display,
                        "objective": &mission,
                        "summary": &summary.text,
                        "requested_model": &specialist_model,
                        "model_used": &summary.model_used,
                        "fallback_occurred": summary.fallback_occurred,
                    }));
                }
                Err(error) => {
                    agent_outputs.push(json!({
                        "agent_role": &spec.role,
                        "agent_name": &display,
                        "objective": &mission,
                        "summary": format!("Especialista indisponível neste turno: {error}"),
                        "requested_model": &model,
                        "model_used": "indisponível",
                        "fallback_occurred": true,
                    }));
                }
            }
        }
        if let Some(object) = orchestration.as_object_mut() {
            object.insert("agent_outputs".to_owned(), Value::Array(agent_outputs));
        }
    }
    let history = Value::Array(turn.runtime.history.iter().map(|item| {
        serde_json::json!({"role": item.role.as_str(), "content": item.content.as_str()})
    }).collect());
    let mut system_extra = turn.runtime.system_instruction.clone();
    if !multi_agent_notes.is_empty() {
        system_extra.push_str("\n\n");
        system_extra.push_str(&multi_agent_notes.join("\n\n"));
    }
    let metrics = state.assistant_metrics.clone();
    let token_sender = stream_events.clone();
    let on_token = std::sync::Arc::new(move |chunk: &str| {
        metrics.record_tokens(1);
        if let Some(sender) = &token_sender {
            let _ = sender.send(serde_json::json!({"type":"token","chunk":chunk}));
        }
    });
    let metrics = state.assistant_metrics.clone();
    let tool_sender = stream_events.clone();
    let on_tool_step = std::sync::Arc::new(move |event: ToolStepEvent| {
        match event.phase {
            ToolStepPhase::Start => metrics.record_tool_call(&event.tool),
            ToolStepPhase::Done => {}
        }
        if let Some(sender) = &tool_sender {
            let phase = match event.phase {
                ToolStepPhase::Start => "start",
                ToolStepPhase::Done => "done",
            };
            let _ = sender.send(serde_json::json!({
                "type":"tool",
                "tool":event.tool,
                "phase":phase,
                "summary":event.summary,
            }));
        }
    });
    let result = generate_assistant_reply(GenerateAssistantReplyInput {
        runtime: Some(&runtime),
        gateway: Some(state.gateway.clone()),
        ctx,
        prompt: &input.prompt,
        history: Some(&history),
        turn_context: None,
        assistant_name: Some(&assistant_name),
        specialist_label_pt: plan.invoked_agents.first().map(|agent| agent.name.as_str()),
        orchestration: Some(&orchestration_summary),
        memory_summary: None,
        system_prompt_extra: Some(&system_extra),
        privacy_mode: Some(privacy_mode),
        timeout_ms: None,
        cancel: None,
        enable_tools: true,
        agent_tool_policy: Some(&agent_tool_policy),
        // Tool-calling pelo provedor só é habilitado explicitamente.
        // Ausente/desligada, o modelo não recebe ferramentas do Gateway.
        external_tools_enabled: std::env::var("ASSISTANT_EXTERNAL_TOOLS")
            .ok()
            .is_some_and(|value| {
                matches!(
                    value.trim().to_ascii_lowercase().as_str(),
                    "1" | "true" | "yes" | "on"
                )
            }),
        provider_tool_capable: true,
        provider_label: Some("openai_compatible"),
        on_token: Some(on_token),
        on_tool_step: Some(on_tool_step),
    })
    .await
    .ok_or_else(|| {
        if privacy_mode == "air_gapped" {
            "Modo air_gapped exige um runtime local elegível (modelo Ollama); nenhum fallback externo foi permitido.".to_owned()
        } else {
            "O provedor não retornou uma resposta válida (falha, timeout ou resposta vazia).".to_owned()
        }
    })?;

    state.assistant_metrics.record_inference(
        &result.model_used,
        result.latency_ms as f64,
        true,
        result.fallback_occurred,
    );
    let llm = serde_json::json!({
        "provider": result.provider,
        "model": result.model_used,
        "fallbackOccurred": result.fallback_occurred,
        "latencyMs": result.latency_ms,
        "toolsEnabled": result.tools_enabled,
        "toolsUnavailableReason": result.tools_unavailable_reason,
        "toolCalls": result.tool_calls,
    });
    let route = crate::control_plane::maestro_engine::route_maestro_command(&input.prompt);
    let cascade_tier = serde_json::to_value(
        crate::control_plane::maestro_engine::select_cascade_tier(&input.prompt),
    )
    .ok()
    .and_then(|value| value.as_str().map(str::to_owned))
    .unwrap_or_else(|| "hybrid_specialist".to_owned());
    Ok(AssistantCommandOutcome {
        route: serde_json::to_value(route).unwrap_or(Value::Null),
        cascade_tier,
        orchestration,
        reply: result.text,
        llm,
        timer_seconds: None,
    })
}
// Executa um turno de `live.text` no núcleo do comando do assistente.
///
// É o mesmo caminho do `POST /assistant/command` ([`run_assistant_command`]),
// com a sessão Live como `sessionId` e o usuário da sessão WS como ator. O
// Node devolve também `control`, `disambiguation`, `pendingApproval` e `card`;
// o núcleo Rust simplificado não os produz, então ficam ausentes (o
// `undefined` do `JSON.stringify`).
pub(crate) async fn live_assistant_reply(
    state: &AppState,
    session: &SessionUser,
    prompt: &str,
    session_id: &str,
    history: &[Value],
) -> Result<crate::control_plane::live_transport::LiveAssistantReply, String> {
    // IA Studio e Live usam o mesmo pipeline Rust: despacho determinístico,
    // política de privacidade, contexto, HybridRouter e gateway de ferramentas.
    // O Live nunca consulta um upstream Express/Node.
    let input = AssistantCommandInput {
        prompt: prompt.to_owned(),
        rows: None,
        spotify_token: None,
        history: Some(Value::Array(history.to_vec())),
        session_id: Some(session_id.to_owned()),
        assistant_name: None,
    };
    let outcome = run_assistant_command(state, session, &input, None).await?;
    // O envelope Live mantém os campos opcionais do contrato comum. Só
    // encaminha valores que o resultado do Maestro realmente forneceu; não
    // sintetiza cards, controles ou aprovações a partir de texto livre.
    let route_field = |name: &str| {
        outcome
            .route
            .get(name)
            .filter(|value| !value.is_null())
            .cloned()
    };
    Ok(crate::control_plane::live_transport::LiveAssistantReply {
        reply: outcome.reply,
        control: route_field("control"),
        disambiguation: route_field("disambiguation"),
        pending_approval: route_field("pendingApproval")
            .or_else(|| route_field("pending_approval")),
        card: route_field("card"),
        orchestration: Some(outcome.orchestration),
    })
}
// Duração em ms inteiros, como `Date.now() - start` do Node.
fn elapsed_ms(started: Instant) -> f64 {
    started.elapsed().as_millis() as f64
}
// Registra a requisição no formato do middleware de métricas do Node
// (`status` HTTP → `ok`/`error`/`rate_limited` + duração) e guarda um erro
// interno por rota/status para as respostas >= 400.
fn record_assistant_request(state: &AppState, route: &str, started: Instant, status: StatusCode) {
    let label = crate::control_plane::assistant_metrics::status_label(status.as_u16());
    state
        .assistant_metrics
        .record_command(label, elapsed_ms(started));
    if status.as_u16() >= 400 {
        state
            .assistant_metrics
            .record_error(&format!("{route}:{label}"));
    }
}
// `POST /assistant/command`.
///
// Mede a resposta inteira como o `measureAssistantCommand` do Node: conta por
// status HTTP e guarda a duração mesmo em 422/423/502.
async fn assistant_command(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Response {
    let started = Instant::now();
    let response = assistant_command_response(&state, &session, headers, body).await;
    record_assistant_request(&state, "assistant/command", started, response.status());
    response
}
// Corpo de `POST /assistant/command` (sem a medição).
async fn assistant_command_response(
    state: &AppState,
    session: &SessionUser,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Response {
    use crate::routes::chat::{contain, ContainmentKind};
    if let Err(error) = contain(ContainmentKind::ChatInference, &headers) {
        return error.into_response();
    }
    let body = body
        .map(|Json(value)| value)
        .unwrap_or(Value::Object(Map::new()));
    let input = match validate_assistant_command(&body) {
        Ok(input) => input,
        Err(error) => return error.into_response(),
    };
    match run_assistant_command(state, session, &input, None).await {
        Ok(outcome) => Json(Value::Object(outcome.payload())).into_response(),
        Err(message) => (
            StatusCode::BAD_GATEWAY,
            Json(serde_json::json!({ "detail": message })),
        )
            .into_response(),
    }
}
// `POST /assistant/command/stream` (SSE `token`/`tool`/`final`/`error`).
async fn assistant_command_stream(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Response {
    use crate::routes::chat::{contain, ContainmentKind};
    let started = Instant::now();
    if let Err(error) = contain(ContainmentKind::ChatInference, &headers) {
        let response = error.into_response();
        record_assistant_request(
            &state,
            "assistant/command/stream",
            started,
            response.status(),
        );
        return response;
    }
    let body = body
        .map(|Json(value)| value)
        .unwrap_or(Value::Object(Map::new()));
    let input = match validate_assistant_command(&body) {
        Ok(input) => input,
        Err(error) => {
            let response = error.into_response();
            record_assistant_request(
                &state,
                "assistant/command/stream",
                started,
                response.status(),
            );
            return response;
        }
    };
    // Como o portão de streams do Node: o gauge fica ativo enquanto a resposta
    // SSE existir e a métrica da rota fecha junto com o stream.
    let metrics = state.assistant_metrics.clone();
    metrics.stream_started();
    let (sender, receiver) = mpsc::unbounded_channel::<Value>();
    tokio::spawn(async move {
        let (events_sender, mut events_receiver) = mpsc::unbounded_channel::<Value>();
        let run = tokio::spawn(async move {
            run_assistant_command(&state, &session, &input, Some(events_sender)).await
        });
        while let Some(event) = events_receiver.recv().await {
            let _ = sender.send(event);
        }
        match run.await {
            Ok(Ok(outcome)) => {
                let mut payload = Map::new();
                payload.insert("type".to_owned(), Value::String("final".to_owned()));
                payload.extend(outcome.payload());
                let _ = sender.send(Value::Object(payload));
            }
            Ok(Err(_)) | Err(_) => {
                metrics.record_error("assistant/command/stream");
                let _ = sender.send(serde_json::json!({
                    "type": "error",
                    "detail": "Falha ao processar o comando.",
                }));
            }
        }
        // A resposta SSE sempre termina 200 (erros viram evento `error`), como
        // o middleware do Node mediria no `finish`.
        metrics.record_command("ok", elapsed_ms(started));
        metrics.stream_ended();
    });
    let stream = futures_util::stream::unfold(receiver, |mut receiver| async move {
        receiver.recv().await.map(|event| {
            let data = serde_json::to_string(&event).unwrap_or_else(|_| "{}".to_owned());
            (Ok::<_, Infallible>(Event::default().data(data)), receiver)
        })
    });
    let mut response = Sse::new(stream).into_response();
    let response_headers = response.headers_mut();
    response_headers.insert(
        header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-cache, no-transform"),
    );
    response_headers.insert(
        header::CONNECTION,
        axum::http::HeaderValue::from_static("keep-alive"),
    );
    response_headers.insert(
        axum::http::HeaderName::from_static("x-accel-buffering"),
        axum::http::HeaderValue::from_static("no"),
    );
    response
}
#[cfg(test)]
mod tests {
    use super::{
        live_assistant_reply, parse_timer_duration_seconds, try_local_deterministic_dispatch,
    };
    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::auth::{Role, SessionUser};
    use crate::{build_app, state::AppState};
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use tower::ServiceExt;
    #[test]
    fn maestro_resolve_calculo_sem_runtime_llm() {
        let outcome = try_local_deterministic_dispatch("quanto é 20% de 50", None)
            .expect("cálculo determinístico");
        assert_eq!(outcome.reply, "20% de 50 é 10.");
        assert_eq!(outcome.llm["provider"], "local_deterministic");
        assert_eq!(outcome.llm["toolsEnabled"], false);
        assert_eq!(outcome.cascade_tier, "local_fast");
        assert_eq!(outcome.route["actionKind"], "alexa_calculo");
    }

    #[test]
    fn maestro_nao_intercepta_calculo_que_nao_consegue_resolver() {
        assert!(try_local_deterministic_dispatch("calcule uma coisa impossível", None).is_none());
    }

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
        body: String,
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
        let text = String::from_utf8_lossy(&body).into_owned();
        Response {
            status,
            json: serde_json::from_str(&text).unwrap_or(Value::Null),
            body: text,
        }
    }
    // ---- provedor SSE falso para as rotas de comando ----
    #[derive(Clone)]
    struct FakeProvider {
        scripts: std::sync::Arc<std::sync::Mutex<std::collections::VecDeque<String>>>,
    }
    async fn provider_handler(
        axum::extract::State(fake): axum::extract::State<FakeProvider>,
        _body: axum::body::Bytes,
    ) -> axum::response::Response {
        let script = fake
            .scripts
            .lock()
            .ok()
            .and_then(|mut scripts| scripts.pop_front())
            .unwrap_or_default();
        axum::response::Response::builder()
            .status(StatusCode::OK)
            .header("content-type", "text/event-stream")
            .body(Body::from(script))
            .unwrap_or_default()
    }
    async fn spawn_fake(scripts: Vec<String>) -> (String, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("porta");
        let address = listener.local_addr().expect("endereço");
        let fake = FakeProvider {
            scripts: std::sync::Arc::new(std::sync::Mutex::new(scripts.into())),
        };
        let app = axum::Router::new()
            .route(
                "/v1/chat/completions",
                axum::routing::post(provider_handler),
            )
            .with_state(fake);
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}/v1"), task)
    }
    fn sse(payload: Value) -> String {
        format!(
            "data: {}\n\n",
            serde_json::to_string(&payload).unwrap_or_default()
        )
    }
    fn text_round(text: &str) -> String {
        [
            sse(serde_json::json!({ "choices": [{ "index": 0, "delta": { "content": text } }] })),
            sse(serde_json::json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }] })),
            "data: [DONE]\n\n".to_owned(),
        ]
        .concat()
    }
    #[tokio::test]
    async fn comando_do_assistente_responde_e_streama() {
        let (state, _fixture) = assistant_app().await;
        let (base_url, server) = spawn_fake(vec![
            text_round("Olá do assistente."),
            text_round("Stream do assistente."),
        ])
        .await;
        let client = calmon_services::provider::OpenAiClient::builder(base_url, "test")
            .build()
            .unwrap();
        let state = state.with_assistant_loop(std::sync::Arc::new(
            crate::control_plane::assistant_loop::AssistantRuntime {
                client,
                model: "test-model".to_owned(),
                max_steps: 2,
                fallback_clients: Vec::new(),
                is_local: false,
            },
        ));
        let auth = [("x-calmon-session", "sess-ana")];
        let response = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/command",
            &auth,
            Some(r#"{"prompt":"Oi","sessionId":"s1"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.json);
        assert_eq!(response.json["reply"], "Olá do assistente.");
        assert_eq!(response.json["llm"]["provider"], "openai_compatible");
        assert_eq!(response.json["orchestration"]["mode"], "single");
        assert_eq!(response.json["route"]["actionKind"], "chat");
        assert!(response.json["llm"]["latencyMs"].as_i64().unwrap() >= 1);
        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/command",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            invalid.json["error"]["fields"]["prompt"],
            "Invalid input: expected string, received undefined"
        );
        let contained = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/command",
            &[
                ("x-calmon-session", "sess-ana"),
                ("x-calmon-kill-switch", "1"),
            ],
            Some(r#"{"prompt":"Oi"}"#),
        )
        .await;
        assert_eq!(contained.status, StatusCode::LOCKED);
        assert_eq!(contained.json["code"], "kill_switch_active");
        let stream = send(
            state,
            Method::POST,
            "/api/v1/assistant/command/stream",
            &auth,
            Some(r#"{"prompt":"Oi de novo"}"#),
        )
        .await;
        server.abort();
        assert_eq!(stream.status, StatusCode::OK);
        let events: Vec<Value> = stream
            .body
            .lines()
            .filter_map(|line| line.strip_prefix("data: "))
            .filter_map(|data| serde_json::from_str(data).ok())
            .collect();
        let kinds: Vec<&str> = events
            .iter()
            .filter_map(|event| event["type"].as_str())
            .collect();
        assert_eq!(kinds.first(), Some(&"token"));
        assert_eq!(kinds.last(), Some(&"final"));
        assert_eq!(events.last().unwrap()["reply"], "Stream do assistente.");
    }
    #[tokio::test]
    async fn live_reply_usa_o_nucleo_do_comando() {
        let (state, _fixture) = assistant_app().await;
        let (base_url, server) = spawn_fake(vec![text_round("Resposta live.")]).await;
        let client = calmon_services::provider::OpenAiClient::builder(base_url, "test")
            .build()
            .unwrap();
        let state = state.with_assistant_loop(std::sync::Arc::new(
            crate::control_plane::assistant_loop::AssistantRuntime {
                client,
                model: "test-model".to_owned(),
                max_steps: 2,
                fallback_clients: Vec::new(),
                is_local: false,
            },
        ));
        let session = SessionUser {
            session_id: "sess-ana".to_owned(),
            username: "ana".to_owned(),
            role: Role::Admin,
            display_name: String::new(),
            must_change_password: false,
        };
        let reply = live_assistant_reply(&state, &session, "Oi", "live_1", &[])
            .await
            .expect("resposta do núcleo");
        server.abort();
        assert_eq!(reply.reply, "Resposta live.");
        // O núcleo simplificado não produz os campos do pipeline completo.
        assert!(reply.control.is_none());
        assert!(reply.disambiguation.is_none());
        assert!(reply.pending_approval.is_none());
        assert!(reply.card.is_none());
    }
    #[tokio::test]
    async fn metricas_incrementam_apos_command_e_stream() {
        let (state, _fixture) = assistant_app().await;
        let (base_url, server) = spawn_fake(vec![text_round("Um."), text_round("Dois.")]).await;
        let client = calmon_services::provider::OpenAiClient::builder(base_url, "test")
            .build()
            .unwrap();
        let state = state.with_assistant_loop(std::sync::Arc::new(
            crate::control_plane::assistant_loop::AssistantRuntime {
                client,
                model: "test-model".to_owned(),
                max_steps: 2,
                fallback_clients: Vec::new(),
                is_local: false,
            },
        ));
        let auth = [("x-calmon-session", SESSION)];
        let command = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/command",
            &auth,
            Some(r#"{"prompt":"Oi"}"#),
        )
        .await;
        assert_eq!(command.status, StatusCode::OK, "{}", command.body);
        let stream = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/command/stream",
            &auth,
            Some(r#"{"prompt":"Oi de novo"}"#),
        )
        .await;
        server.abort();
        assert_eq!(stream.status, StatusCode::OK);
        // A validação (422) também é medida, como no middleware do Node.
        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/command",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        let snapshot = state.assistant_metrics.snapshot();
        assert_eq!(snapshot["commandTotal"]["ok"], 2);
        assert_eq!(snapshot["commandTotal"]["error"], 1);
        assert_eq!(snapshot["commandDurationMs"]["count"], 3);
        assert_eq!(
            snapshot["streamActive"], 0,
            "stream termina e libera o gauge"
        );
        assert!(state.assistant_metrics.tokens_total() >= 2);
        assert!(state.assistant_metrics.tool_calls_total().is_empty());
        let prometheus = state.assistant_metrics.render_prometheus();
        assert!(prometheus.contains("assistant_command_total{status=\"ok\"} 2"));
        assert!(prometheus.contains("assistant_command_total{status=\"error\"} 1"));
        assert!(prometheus.contains("assistant_stream_active 0"));
    }
    #[tokio::test]
    async fn metricas_respondem_snapshot_e_prometheus_do_node() {
        let (state, _fixture) = assistant_app().await;
        let metrics = state.assistant_metrics.clone();
        metrics.record_command("ok", 12.0);
        metrics.record_command("ok", 30.0);
        metrics.record_command("error", 500.0);
        metrics.record_rate_limited("assistant/command");
        metrics.record_inference("test-model", 125.0, true, true);
        metrics.stream_started();
        let response = send(
            state,
            Method::GET,
            "/api/v1/assistant/metrics",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        let keys = response
            .json
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect::<Vec<_>>();
        assert_eq!(
            keys,
            [
                "commandTotal",
                "commandDurationMs",
                "rateLimitedTotal",
                "streamActive",
                "prometheus",
                "providerTelemetry",
            ]
        );
        assert_eq!(response.json["commandTotal"], json!({"ok": 2, "error": 1}));
        assert_eq!(
            response.json["commandDurationMs"],
            json!({"count": 3, "p50": 30, "p95": 500})
        );
        assert_eq!(
            response.json["rateLimitedTotal"],
            json!({"assistant/command": 1})
        );
        assert_eq!(response.json["streamActive"], 1);
        assert_eq!(response.json["providerTelemetry"]["sample_count"], 1);
        assert_eq!(response.json["providerTelemetry"]["fallback_total"], 1);
        assert_eq!(
            response.json["providerTelemetry"]["models"]["test-model"]["requests"],
            1
        );
        assert_eq!(
            response.json["prometheus"],
            concat!(
                "assistant_command_total{status=\"ok\"} 2\n",
                "assistant_command_total{status=\"error\"} 1\n",
                "assistant_command_duration_ms{quantile=\"0.5\"} 30\n",
                "assistant_command_duration_ms{quantile=\"0.95\"} 500\n",
                "assistant_rate_limited_total{route=\"assistant_command\"} 1\n",
                "assistant_stream_active 1\n",
            )
        );
    }
    #[tokio::test]
    async fn metricas_exigem_sessao_e_perfil_admin() {
        let (state, _fixture) = assistant_app().await;
        let uri = "/api/v1/assistant/metrics";
        let anonymous = send(state.clone(), Method::GET, uri, &[], None).await;
        assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);
        assert_eq!(anonymous.json["code"], "unauthorized");
        let forbidden = send(
            state.clone(),
            Method::GET,
            uri,
            &[("x-calmon-session", "sess-carla")],
            None,
        )
        .await;
        assert_eq!(forbidden.status, StatusCode::FORBIDDEN);
        assert_eq!(
            forbidden.json,
            json!({
                "detail": "Permissão insuficiente. Esta ação requer perfil: admin.",
                "code": "forbidden",
            })
        );
        let allowed = send(
            state,
            Method::GET,
            uri,
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(allowed.status, StatusCode::OK);
        assert_eq!(
            allowed.json["commandDurationMs"],
            json!({"count": 0, "p50": 0, "p95": 0})
        );
        assert_eq!(
            allowed.json["prometheus"],
            concat!(
                "assistant_command_duration_ms{quantile=\"0.5\"} 0\n",
                "assistant_command_duration_ms{quantile=\"0.95\"} 0\n",
                "assistant_stream_active 0\n",
            )
        );
    }
    #[test]
    fn timer_parser_respeita_minutos_segundos_e_duracao_mista() {
        assert_eq!(parse_timer_duration_seconds("timer de 30 segundos", 25), 30);
        assert_eq!(
            parse_timer_duration_seconds("timer de 1 minuto e 30 segundos", 25),
            90
        );
        assert_eq!(
            parse_timer_duration_seconds("temporizador de 2 minutos", 25),
            120
        );
        assert_eq!(parse_timer_duration_seconds("timer", 25), 1_500);
        assert_eq!(
            parse_timer_duration_seconds("timer de 500 minutos", 25),
            10_800
        );
    }

    #[tokio::test]
    async fn timer_dispatch_informa_bloqueio_quando_writer_nao_esta_habilitado() {
        let (state, _fixture) = assistant_app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/assistant/timers/dispatch",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"prompt":"iniciar timer de 1 minuto"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert!(response.body.contains("bloqueado"));
    }

    #[tokio::test]
    async fn timer_dispatch_persiste_com_writer_do_dominio_assistant() {
        let (state, fixture) = assistant_app().await;
        let (writer, _lease_dir) = assistant_writer(fixture.db.path(), 500);
        let state = state.with_assistant_writer(writer);
        let response = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/timers/dispatch",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"prompt":"iniciar timer de 1 minuto"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["handled"], json!(true));
        assert_eq!(response.json["timer"]["kind"], json!("timer"));

        let listed = send(
            state,
            Method::GET,
            "/api/v1/assistant/timers",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(listed.status, StatusCode::OK);
        assert_eq!(listed.json["timers"].as_array().unwrap().len(), 1);
    }

    async fn assistant_app() -> (AppState, Fixture) {
        assistant_app_seeded(&[]).await
    }
    /// Fixture do assistant com linhas extras semeadas antes de abrir a conexão
    /// somente leitura da API.
    async fn assistant_app_seeded(extra_sql: &[&str]) -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        for statement in BASE_DDL {
            sqlx::query(statement)
                .execute(builder.pool())
                .await
                .unwrap();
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
        for statement in extra_sql {
            sqlx::query(statement)
                .execute(builder.pool())
                .await
                .unwrap();
        }
        let fixture = builder.finish().await;
        (
            AppState::new("4.4.0").with_storage(fixture.db.clone()),
            fixture,
        )
    }
    fn assistant_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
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
        assert!(meta.json["messagePt"]
            .as_str()
            .unwrap()
            .contains("Meta bloqueia"));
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
        assert!(volume_invalid.json["error"]["fields"]
            .get("volume")
            .is_some());
        let lock = send(
            state.clone(),
            Method::GET,
            "/api/v1/assistant/system/lock-command",
            &auth,
            None,
        )
        .await;
        assert_eq!(
            lock.json,
            json!({"bin": "rundll32.exe", "args": ["user32.dll,LockWorkStation"]})
        );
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
            (
                Method::DELETE,
                "/api/v1/assistant/sessions/s1",
                None,
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::PUT,
                "/api/v1/assistant/governance",
                Some("{}"),
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::DELETE,
                "/api/v1/assistant/brain/memories",
                None,
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::POST,
                "/api/v1/assistant/brain/restore",
                Some("{}"),
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/assistant/offline/sync",
                Some("{}"),
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/assistant/notifications/ack",
                Some("{}"),
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/assistant/notifications/ack-all",
                Some("{}"),
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/assistant/automations/outbox/aout_1/ack",
                Some("{}"),
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/assistant/automations/decide",
                Some("{}"),
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/assistant/automations/a1/run",
                Some("{}"),
                StatusCode::NOT_FOUND,
            ),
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
    /// Serializa os testes que leem `CALMON_WEBHOOK_SECRET` do processo.
    static WEBHOOK_SECRET: std::sync::Mutex<()> = std::sync::Mutex::new(());
    /// Trava a variável de ambiente do webhook e a limpa no início e no fim.
    struct WebhookSecretGuard {
        _lock: std::sync::MutexGuard<'static, ()>,
    }
    impl WebhookSecretGuard {
        fn new() -> Self {
            let lock = WEBHOOK_SECRET
                .lock()
                .unwrap_or_else(|poison| poison.into_inner());
            std::env::remove_var("CALMON_WEBHOOK_SECRET");
            Self { _lock: lock }
        }
        fn set(&self, secret: &str) {
            std::env::set_var("CALMON_WEBHOOK_SECRET", secret);
        }
        fn clear(&self) {
            std::env::remove_var("CALMON_WEBHOOK_SECRET");
        }
    }
    impl Drop for WebhookSecretGuard {
        fn drop(&mut self) {
            std::env::remove_var("CALMON_WEBHOOK_SECRET");
        }
    }
    #[test]
    fn hmac_sha256_bate_com_vetores_conhecidos() {
        assert_eq!(
            super::hmac_sha256_hex(b"key", b"The quick brown fox jumps over the lazy dog"),
            "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8"
        );
        // RFC 4231, caso 1.
        assert_eq!(
            super::hmac_sha256_hex(&[0x0b; 20], b"Hi There"),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );
    }
    #[tokio::test]
    async fn webhook_executa_com_e_sem_assinatura_hmac() {
        let secret = WebhookSecretGuard::new();
        let (state, fixture) = assistant_app_seeded(&[
            "INSERT INTO assistant_automations (id,status,trigger_type,rule_text,user_id,decided_at) VALUES ('auto_ok','approved','cron','lembrar de beber água','ana','2026-01-01T00:00:00.000Z')",
            "INSERT INTO assistant_automations (id,status,trigger_type,rule_text,user_id,decided_at) VALUES ('auto_rejected','rejected','cron','abrir calculadora','ana','2026-01-01T00:00:00.000Z')",
        ])
        .await;
        let (writer, _lease_dir) = assistant_writer(fixture.db.path(), 500);
        let state = state.with_assistant_writer(writer);
        // Sem segredo configurado o webhook é público, como o `if (secret)` do Node.
        let response = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/automations/webhook/auto_ok",
            &[],
            Some("{}"),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["triggered"], true);
        assert_eq!(response.json["id"], "auto_ok");
        assert_eq!(response.json["execution"]["status"], "executed");
        assert_eq!(response.json["execution"]["actionKind"], "lembrete");
        assert!(response.json["receivedAt"].as_str().unwrap().ends_with('Z'));
        // Ausente ou não aprovada → 403 com o detail do Express.
        for id in ["auto_rejected", "auto_missing"] {
            let forbidden = send(
                state.clone(),
                Method::POST,
                &format!("/api/v1/assistant/automations/webhook/{id}"),
                &[],
                Some("{}"),
            )
            .await;
            assert_eq!(forbidden.status, StatusCode::FORBIDDEN, "{id}");
            assert_eq!(
                forbidden.json,
                json!({"detail": "Automação não encontrada ou não autorizada."})
            );
        }
        // Com segredo: sem assinatura e assinatura errada → 401; correta → 200.
        secret.set("segredo-de-teste");
        let unsigned = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/automations/webhook/auto_ok",
            &[],
            Some("{}"),
        )
        .await;
        assert_eq!(unsigned.status, StatusCode::UNAUTHORIZED);
        assert_eq!(
            unsigned.json,
            json!({"detail": "Assinatura HMAC de webhook inválida."})
        );
        let wrong = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/automations/webhook/auto_ok",
            &[("x-calmon-signature", "00")],
            Some("{}"),
        )
        .await;
        assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);
        let signature = super::hmac_sha256_hex(b"segredo-de-teste", b"{}");
        let signed = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/automations/webhook/auto_ok",
            &[("x-calmon-signature", signature.as_str())],
            Some("{}"),
        )
        .await;
        assert_eq!(signed.status, StatusCode::OK, "{}", signed.body);
        secret.clear();
        // As duas execuções gravaram run e `last_run_at`.
        let auth = [("x-calmon-session", SESSION)];
        let runs = send(
            state.clone(),
            Method::GET,
            "/api/v1/assistant/automations/runs",
            &auth,
            None,
        )
        .await;
        assert_eq!(runs.json["runs"].as_array().unwrap().len(), 2);
        let automations = send(
            state,
            Method::GET,
            "/api/v1/assistant/automations",
            &auth,
            None,
        )
        .await;
        let row = automations.json["automations"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == "auto_ok")
            .unwrap();
        assert!(row["last_run_at"].is_string());
    }
    #[tokio::test]
    async fn execucao_manual_grava_run_last_run_e_outbox() {
        let (state, fixture) = assistant_app_seeded(&[
            "INSERT INTO assistant_automations (id,status,trigger_type,rule_text,user_id,decided_at) VALUES ('auto_vol','approved','cron','abaixar o volume','ana','2026-01-01T00:00:00.000Z')",
            "INSERT INTO assistant_automations (id,status,trigger_type,rule_text,user_id,decided_at) VALUES ('auto_bia','approved','cron','anotar','bia','2026-01-01T00:00:00.000Z')",
            "INSERT INTO assistant_automations (id,status,trigger_type,rule_text,user_id,decided_at) VALUES ('auto_pending','pending','cron','anotar','ana','2026-01-01T00:00:00.000Z')",
        ])
        .await;
        let (writer, _lease_dir) = assistant_writer(fixture.db.path(), 500);
        let state = state.with_assistant_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let unauthorized = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/automations/auto_vol/run",
            &[],
            Some("{}"),
        )
        .await;
        assert_eq!(unauthorized.status, StatusCode::UNAUTHORIZED);
        let ok = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/automations/auto_vol/run",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(ok.status, StatusCode::OK, "{}", ok.body);
        assert_eq!(ok.json["id"], "auto_vol");
        assert_eq!(ok.json["execution"]["status"], "queued_for_client");
        assert_eq!(ok.json["execution"]["actionKind"], "volume");
        assert_eq!(
            ok.json["execution"]["payload"],
            json!({"type": "volume", "direction": "down"})
        );
        let outbox_id = ok.json["execution"]["outboxId"].as_str().unwrap();
        assert!(outbox_id.starts_with("aout_"));
        assert!(ok.json["executedAt"].as_str().unwrap().ends_with('Z'));
        let outbox = send(
            state.clone(),
            Method::GET,
            "/api/v1/assistant/automations/outbox",
            &auth,
            None,
        )
        .await;
        assert_eq!(outbox.json["actions"][0]["id"], outbox_id);
        assert_eq!(outbox.json["actions"][0]["actionKind"], "volume");
        let runs = send(
            state.clone(),
            Method::GET,
            "/api/v1/assistant/automations/runs",
            &auth,
            None,
        )
        .await;
        assert_eq!(runs.json["runs"][0]["automation_id"], "auto_vol");
        assert_eq!(runs.json["runs"][0]["outbox_id"], outbox_id);
        assert_eq!(runs.json["runs"][0]["status"], "queued_for_client");
        let automations = send(
            state.clone(),
            Method::GET,
            "/api/v1/assistant/automations",
            &auth,
            None,
        )
        .await;
        let row = automations.json["automations"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == "auto_vol")
            .unwrap();
        assert!(row["last_run_at"].is_string());
        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/automations/a%2Fb/run",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json, json!({"error": "invalid_automation_id"}));
        let other_owner = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/automations/auto_bia/run",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(other_owner.status, StatusCode::NOT_FOUND);
        assert_eq!(other_owner.json, json!({"error": "automation_not_found"}));
        let not_approved = send(
            state,
            Method::POST,
            "/api/v1/assistant/automations/auto_pending/run",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(not_approved.status, StatusCode::CONFLICT);
        assert_eq!(
            not_approved.json,
            json!({"error": "automation_not_approved"})
        );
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
    // ---- cofre PIN (`security/pin`, `security/pin/verify`) ----
    fn security_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "security",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }
    #[test]
    fn scrypt_do_pin_bate_com_o_vetor_do_node() {
        // Node 26: crypto.scryptSync('1234', 'abcdef0123456789abcdef0123456789', 32).toString('hex')
        let salt = "abcdef0123456789abcdef0123456789";
        let hash = "35d5eec2fe550b9f712969686d680af2c3a1c7171b451b037f62b48e181c582f";
        assert!(super::verify_calmon_vault_pin("1234", salt, hash));
        assert!(!super::verify_calmon_vault_pin("1235", salt, hash));
        // Fora do 4–12 dígitos nunca verifica, mesmo com hash válido.
        assert!(!super::verify_calmon_vault_pin("123", salt, hash));
        let sealed = super::seal_calmon_vault_pin("9876").unwrap();
        assert_eq!(sealed.salt_hex.len(), 32, "salt de 16 bytes em hex");
        assert_eq!(sealed.hash_hex.len(), 64, "hash de 32 bytes em hex");
        assert!(super::verify_calmon_vault_pin(
            "9876",
            &sealed.salt_hex,
            &sealed.hash_hex
        ));
        assert!(!super::verify_calmon_vault_pin(
            "9877",
            &sealed.salt_hex,
            &sealed.hash_hex
        ));
    }
    #[tokio::test]
    async fn pin_sela_verifica_e_troca() {
        let (state, fixture) = assistant_app().await;
        let (writer, _lease_dir) = security_writer(fixture.db.path(), 500);
        let state = state.with_security_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let configured = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/security/pin",
            &auth,
            Some(r#"{"pin":"1234"}"#),
        )
        .await;
        assert_eq!(configured.status, StatusCode::OK, "{}", configured.body);
        assert_eq!(configured.json["configured"], true);
        assert!(configured.json["dpapiProtected"].is_boolean());
        let unlocked = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/security/pin/verify",
            &auth,
            Some(r#"{"pin":"1234"}"#),
        )
        .await;
        assert_eq!(unlocked.status, StatusCode::OK, "{}", unlocked.body);
        assert_eq!(unlocked.json, json!({"unlocked": true}));
        let wrong = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/security/pin/verify",
            &auth,
            Some(r#"{"pin":"9999"}"#),
        )
        .await;
        assert_eq!(wrong.json, json!({"unlocked": false}));
        // O schema apara espaços e o upsert troca o PIN do dono.
        let changed = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/security/pin",
            &auth,
            Some(r#"{"pin":" 9876 "}"#),
        )
        .await;
        assert_eq!(changed.status, StatusCode::OK, "{}", changed.body);
        let old = send(
            state.clone(),
            Method::POST,
            "/api/v1/assistant/security/pin/verify",
            &auth,
            Some(r#"{"pin":"1234"}"#),
        )
        .await;
        assert_eq!(old.json, json!({"unlocked": false}));
        let new = send(
            state,
            Method::POST,
            "/api/v1/assistant/security/pin/verify",
            &auth,
            Some(r#"{"pin":"9876"}"#),
        )
        .await;
        assert_eq!(new.json, json!({"unlocked": true}));
    }
    #[tokio::test]
    async fn pin_valida_o_corpo_como_o_zod() {
        let (state, fixture) = assistant_app().await;
        let (writer, _lease_dir) = security_writer(fixture.db.path(), 500);
        let state = state.with_security_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let pin_uri = "/api/v1/assistant/security/pin";
        let verify_uri = "/api/v1/assistant/security/pin/verify";
        let too_long = format!(r#"{{"pin":"{}"}}"#, "1".repeat(33));
        for (uri, body, key, message) in [
            (
                pin_uri,
                "{}".to_owned(),
                "pin",
                "Invalid input: expected string, received undefined",
            ),
            (
                pin_uri,
                r#"{"pin":1234}"#.to_owned(),
                "pin",
                "Invalid input: expected string, received number",
            ),
            (
                pin_uri,
                r#"{"pin":"123"}"#.to_owned(),
                "pin",
                "Use de 4 a 12 dígitos numéricos.",
            ),
            (
                pin_uri,
                r#"{"pin":"abcd"}"#.to_owned(),
                "pin",
                "Use de 4 a 12 dígitos numéricos.",
            ),
            (
                pin_uri,
                r#"{"pin":"1234","extra":1}"#.to_owned(),
                "_root",
                "Unrecognized key: \"extra\"",
            ),
            (
                pin_uri,
                "[1]".to_owned(),
                "_root",
                "Invalid input: expected object, received array",
            ),
            (
                verify_uri,
                r#"{"pin":"123"}"#.to_owned(),
                "pin",
                "Too small: expected string to have >=4 characters",
            ),
            (
                verify_uri,
                too_long,
                "pin",
                "Too big: expected string to have <=32 characters",
            ),
        ] {
            let response = send(state.clone(), Method::POST, uri, &auth, Some(body.as_str())).await;
            assert_eq!(
                response.status,
                StatusCode::UNPROCESSABLE_ENTITY,
                "{uri} {body}"
            );
            assert_eq!(response.json["error"]["code"], "validation_error");
            assert_eq!(
                response.json["error"]["fields"][key], message,
                "{uri} {body}"
            );
        }
    }
    #[tokio::test]
    async fn pin_sem_sessao_responde_401() {
        let (state, fixture) = assistant_app().await;
        let (writer, _lease_dir) = security_writer(fixture.db.path(), 500);
        let state = state.with_security_writer(writer);
        for uri in [
            "/api/v1/assistant/security/pin",
            "/api/v1/assistant/security/pin/verify",
        ] {
            let response = send(state.clone(), Method::POST, uri, &[], Some("{}")).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized", "{uri}");
        }
    }
    #[tokio::test]
    async fn pin_sem_o_escritor_security_nao_e_exposto() {
        let (state, _fixture) = assistant_app().await;
        for uri in [
            "/api/v1/assistant/security/pin",
            "/api/v1/assistant/security/pin/verify",
        ] {
            let response = send(
                state.clone(),
                Method::POST,
                uri,
                &[("x-calmon-session", SESSION)],
                Some("{}"),
            )
            .await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{uri}");
        }
    }
    #[tokio::test]
    async fn pin_verify_sem_cofre_responde_404() {
        let (state, fixture) = assistant_app().await;
        let (writer, _lease_dir) = security_writer(fixture.db.path(), 500);
        let state = state.with_security_writer(writer);
        let response = send(
            state,
            Method::POST,
            "/api/v1/assistant/security/pin/verify",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"pin":"1234"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::NOT_FOUND);
        assert_eq!(
            response.json,
            json!({"detail": "PIN ainda não configurado.", "code": "PIN_NOT_SET"})
        );
    }
    #[tokio::test]
    async fn pin_recusa_escrita_com_o_lease_ocupado() {
        let (state, fixture) = assistant_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "security",
            fixture.db.path(),
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(150),
        );
        let state = state.with_security_writer(std::sync::Arc::new(writer));
        let held = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let response = send(
            state,
            Method::POST,
            "/api/v1/assistant/security/pin",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"pin":"1234"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }
}
