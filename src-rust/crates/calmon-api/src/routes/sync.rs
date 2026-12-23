//! Domínio `sync` (server/routes/syncRouter.ts) — Lote J da Fase 4.
//!
//! ## Enumeração das 2 rotas
//!
//! | Rota | Auth | Estado / banco | Situação |
//! |---|---|---|---|
//! | `GET /api/v1/sync/delta` | `requireAuth` | lê `chat_sessions`/`chat_messages` + estado em memória do Node | **migrada** |
//! | `POST /api/v1/sync/delta` | `requireAuth` | muta `serverState.chatSessions` (memória do processo) e emite WS | **migrada** |
//!
//! ## GET (migrado)
//!
//! As sessões do usuário e as mensagens do branch ativo vêm do SQLite em modo
//! READ-ONLY ([`calmon_storage::SyncRepository`], mesma semântica de
//! `listChatSessionsForUser`/`getChatSessionMessagesRelational`). O restante do
//! estado (agentes, skills, mídia, conectividade dos provedores, configuração
//! híbrida, dispositivos pareados e o fallback de `chatSessions`) é injetado
//! pelo proxy em headers internos, com teto de tamanho: header ausente → 503
//! para o proxy cair no Express; inválido ou acima do teto → 400. O estado
//! grande é OMITIDO, nunca truncado.
//!
//! ## POST (migrado)
//!
//! O handler Express só muta `serverState.chatSessions` em memória e chama
//! `broadcastRealtimeEvent` (`sync_delta_applied` e `voice_calibration_synced`);
//! ele não grava no SQLite. No Axum o merge vive em [`crate::state::AppState`]
//! (`sync_chat`, compartilhado com o GET do processo) e os eventos saem pelo
//! hub nativo (`CALMON_RUST_WS=1`) ou pela ponte para o Express. A semântica do
//! Node é preservada: sessão nova recebe título/first_prompt cortados em
//! unidades UTF-16, e uma sessão já hidratada do SQLite só é substituída quando
//! o corpo traz MAIS mensagens (o `first_prompt` original nunca é reescrito).
//! Sem destino de eventos o POST continua respondendo 200 (o
//! `broadcastRealtimeEvent` do Node também não falha sem clientes).

use std::collections::HashMap;
use std::sync::MutexGuard;

use axum::body::Bytes;
use axum::extract::{Extension, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use calmon_contracts::{SyncCounts, SyncDeltaResponse, SyncDesktopAi, SyncSession};
use calmon_storage::{
    js_slice, js_string, js_trim, js_truthy, Param, StorageError, SyncChatSession, SyncRepository,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, SessionUser,
};
use crate::control_plane::clock::{Clock, SystemClock};
use crate::error::ApiError;
use crate::event_bridge::RealtimeEvent;
use crate::state::AppState;

/// `serverState.agentsList` serializado pelo proxy.
const AGENTS_HEADER: &str = "x-calmon-agents-list";
/// `serverState.skillsList` serializado pelo proxy.
const SKILLS_HEADER: &str = "x-calmon-skills-list";
/// `serverState.mediaAssets || serverState.generatedImages || []`.
const MEDIA_HEADER: &str = "x-calmon-media-assets";
/// `serverState.providerConnectivity` (objeto ou `null`).
const PROVIDER_CONNECTIVITY_HEADER: &str = "x-calmon-provider-connectivity";
/// `serverState.hybridConfig` (objeto ou `null`).
const HYBRID_CONFIG_HEADER: &str = "x-calmon-hybrid-config";
/// `serverState.pairedDevicesList.length`.
const PAIRED_DEVICES_HEADER: &str = "x-calmon-paired-devices";
/// Fallback de `serverState.chatSessions` (só sessões sem mensagens relacionais).
const CHAT_SESSIONS_HEADER: &str = "x-calmon-chat-sessions";
/// Marcador de que o fallback acima não coube no teto (o Axum responde 503 se
/// precisar dele; se nenhuma sessão precisar, a resposta continua 200).
const CHAT_SESSIONS_OVERFLOW_HEADER: &str = "x-calmon-chat-sessions-overflow";

/// Lista completa de agentes (31 seeds com missão e system_prompt).
pub const MAX_AGENTS_HEADER_BYTES: usize = 32_768;
/// Mesmo teto da lista de skills do domínio `skills`.
pub const MAX_SKILLS_HEADER_BYTES: usize = 12_288;
/// Galeria de mídia (assets podem carregar `data_url`; acima do teto o proxy omite).
pub const MAX_MEDIA_HEADER_BYTES: usize = 12_288;
/// Objeto pequeno de conectividade.
pub const MAX_PROVIDER_CONNECTIVITY_HEADER_BYTES: usize = 2_048;
/// Objeto pequeno de configuração híbrida.
pub const MAX_HYBRID_CONFIG_HEADER_BYTES: usize = 2_048;
/// Só o fallback de sessões sem mensagens relacionais.
pub const MAX_CHAT_SESSIONS_HEADER_BYTES: usize = 8_192;

/// Limite de sessões do `listChatSessionsForUser(owner, { limit: 60 })`.
pub const SESSIONS_LIMIT: i64 = 60;
/// Limite de mensagens por sessão (`getChatSessionMessagesRelational(id, 40)`).
pub const MESSAGES_LIMIT: i64 = 40;
/// Mesmo corte do `media.slice(0, 40)`.
pub const MEDIA_LIMIT: usize = 40;

pub fn router(state: AppState) -> Router<AppState> {
    let session_routes = Router::new()
        .route("/api/v1/sync/delta", get(sync_delta).post(sync_delta_post))
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    Router::new().merge(session_routes)
}

/// Erro do POST: o parser de corpo reproduz o envelope do `express.json`
/// (`invalid_json`); o resto é o [`ApiError`] das leituras/escritas.
enum SyncError {
    Api(ApiError),
    InvalidJson,
}

impl From<ApiError> for SyncError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl IntoResponse for SyncError {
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
        }
    }
}

#[derive(Debug, Deserialize)]
struct SyncQuery {
    since: Option<String>,
}

fn storage_error(err: StorageError) -> ApiError {
    tracing::warn!(error = %err, "falha ao consultar o domínio sync no SQLite");
    ApiError::internal("Falha ao consultar os dados de sincronização.")
}

/// Lê o banco read-only numa tarefa bloqueante (`rusqlite` é síncrono).
async fn run_read<T, F>(state: &AppState, op: F) -> Result<T, ApiError>
where
    T: Send + 'static,
    F: FnOnce(&SyncRepository) -> Result<T, StorageError> + Send + 'static,
{
    let path = state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| {
            ApiError::service_unavailable("Storage SQLite não configurado para sync.")
        })?;
    tokio::task::spawn_blocking(move || {
        let repo = SyncRepository::read_only(path)?;
        op(&repo)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura do sync falhou: {err}")))?
    .map_err(storage_error)
}

/// `GET /api/v1/sync/delta?since=<ISO>`.
async fn sync_delta(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Query(query): Query<SyncQuery>,
    headers: HeaderMap,
) -> Result<Json<SyncDeltaResponse>, ApiError> {
    let since = query.since.unwrap_or_default().trim().to_owned();
    let owner_user_id = session.username;

    let agents_raw = state_header(
        &headers,
        AGENTS_HEADER,
        MAX_AGENTS_HEADER_BYTES,
        "invalid_agents_header",
    )?;
    let skills_raw = state_header(
        &headers,
        SKILLS_HEADER,
        MAX_SKILLS_HEADER_BYTES,
        "invalid_skills_header",
    )?;
    let media_raw = state_header(
        &headers,
        MEDIA_HEADER,
        MAX_MEDIA_HEADER_BYTES,
        "invalid_media_header",
    )?;
    let provider_raw = state_header(
        &headers,
        PROVIDER_CONNECTIVITY_HEADER,
        MAX_PROVIDER_CONNECTIVITY_HEADER_BYTES,
        "invalid_provider_connectivity_header",
    )?;
    let hybrid_raw = state_header(
        &headers,
        HYBRID_CONFIG_HEADER,
        MAX_HYBRID_CONFIG_HEADER_BYTES,
        "invalid_hybrid_config_header",
    )?;
    let paired_raw = state_header(
        &headers,
        PAIRED_DEVICES_HEADER,
        32,
        "invalid_paired_devices_header",
    )?;

    let agents = map_agents(parse_array(
        agents_raw,
        AGENTS_HEADER,
        "invalid_agents_header",
    )?);
    let skills = map_skills(parse_array(
        skills_raw,
        SKILLS_HEADER,
        "invalid_skills_header",
    )?);
    let media = map_media(parse_array(
        media_raw,
        MEDIA_HEADER,
        "invalid_media_header",
    )?);

    let provider = parse_object_or_null(
        provider_raw,
        PROVIDER_CONNECTIVITY_HEADER,
        "invalid_provider_connectivity_header",
    )?;
    let hybrid = parse_object_or_null(
        hybrid_raw,
        HYBRID_CONFIG_HEADER,
        "invalid_hybrid_config_header",
    )?;
    let paired_devices: u64 = paired_raw.trim().parse().map_err(|_| {
        ApiError::bad_request(
            "invalid_paired_devices_header",
            format!("Header {PAIRED_DEVICES_HEADER} deve ser um inteiro não negativo."),
        )
    })?;

    let fallbacks = parse_chat_sessions(&headers)?;
    let fallback_unavailable = chat_sessions_overflow(&headers)?;
    // O merge do POST do processo vence o estado injetado pelo proxy: para as
    // sessões que ele já tocou a memória do Node está velha.
    let local_chat = lock_sync_chat(&state).clone();

    let since_filter = since.clone();
    let owner = owner_user_id.clone();
    let (sync_cursor, raw_sessions) = run_read(&state, move |repo| {
        let rows = repo.list_chat_sessions_for_user(&owner, SESSIONS_LIMIT)?;
        let mut collected = Vec::new();
        for row in rows {
            if !since_filter.is_empty() && row.last_activity.as_str() <= since_filter.as_str() {
                continue;
            }
            let messages =
                repo.get_chat_session_messages_relational(&row.session_id, MESSAGES_LIMIT)?;
            collected.push((row, messages));
        }
        let cursor = repo.now_iso()?;
        Ok((cursor, collected))
    })
    .await?;

    let sessions = build_sessions(raw_sessions, &fallbacks, &local_chat, fallback_unavailable)?;

    let ollama_connected = provider
        .get("ollama_connected")
        .map(js_truthy)
        .unwrap_or(false);
    let gemini_connected = provider
        .get("gemini_connected")
        .map(js_truthy)
        .unwrap_or(false);
    let default_model = match hybrid.get("default_model") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => "gemini-2.5-flash".to_owned(),
    };

    Ok(Json(SyncDeltaResponse {
        sync_cursor,
        owner_user_id,
        desktop_ai: SyncDesktopAi {
            ollama_connected,
            gemini_connected,
            default_model,
        },
        counts: SyncCounts {
            agents: agents.len(),
            sessions: sessions.len(),
            skills: skills.len(),
            media: media.len(),
        },
        agents,
        sessions,
        skills,
        media,
        paired_devices: paired_devices as usize,
        sqlite_ready: state.storage.is_some(),
    }))
}

// ------------------------------------------------------------------- POST

/// `express.json` do Node: só interpreta corpo JSON não vazio; qualquer outro
/// tipo de conteúdo vira `null` (o handler usa `req.body?.sessions`).
fn parse_json_body(headers: &HeaderMap, body: &Bytes) -> Result<Value, SyncError> {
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
    serde_json::from_slice(body).map_err(|_| SyncError::InvalidJson)
}

/// `String(value || fallback)` para campos de texto do corpo.
fn string_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}

/// `POST /api/v1/sync/delta`: mergeia as sessões recebidas no fallback em
/// memória e propaga `voice_calibration_synced`/`sync_delta_applied`.
async fn sync_delta_post(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, SyncError> {
    let value = parse_json_body(&headers, &body)?;
    let incoming = value
        .get("sessions")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    // `typeof value === 'object'` do Node aceita objeto e array (null é falsy).
    let voice_calibration = value
        .get("voice_calibration")
        .filter(|value| value.is_object() || value.is_array())
        .cloned();
    let now = SystemClock.now_iso();
    let mut merged_sessions = 0_usize;

    for session in incoming {
        // `String(s?.session_id || '').trim()`: valores falsy viram ''.
        let sid = js_trim(&string_or(session.get("session_id"), "")).to_owned();
        if sid.is_empty() {
            continue;
        }
        let messages = session
            .get("messages")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        // Sessão já hidratada do SQLite conta como existente, como no boot do
        // Node (as 120 sessões relacionais mais recentes). A trava é solta
        // antes do await (o guard não pode atravessar o ponto assíncrono).
        let from_store = {
            let store = lock_sync_chat(&state);
            store.get(&sid).cloned()
        };
        let existing = match from_store {
            Some(existing) => Some(existing),
            None => hydrate_chat_session(&state, &sid).await?,
        };
        let existing_messages = existing
            .as_ref()
            .and_then(|entry| entry.get("messages"))
            .and_then(Value::as_array)
            .map(Vec::len)
            .unwrap_or(0);
        let last_activity = string_or(session.get("last_activity"), &now);
        let entry = match existing {
            Some(mut entry) => {
                if messages.len() <= existing_messages {
                    continue;
                }
                entry["messages"] = Value::Array(messages);
                entry["last_activity"] = Value::String(last_activity);
                entry
            }
            None => {
                // `String(s.first_prompt || msgs[0]?.content || '').slice(0, 200)`.
                let first_prompt = session
                    .get("first_prompt")
                    .filter(|value| js_truthy(value))
                    .map(js_string)
                    .or_else(|| {
                        messages
                            .first()
                            .and_then(|message| message.get("content"))
                            .filter(|value| js_truthy(value))
                            .map(js_string)
                    })
                    .unwrap_or_default();
                json!({
                    "session_id": sid,
                    "title": js_slice(&string_or(session.get("title"), "Conversa Mobile"), 120),
                    "first_prompt": js_slice(&first_prompt, 200),
                    "first_intent": "mobile_sync",
                    "last_activity": last_activity,
                    "messages": messages,
                    "tasks": [],
                })
            }
        };
        lock_sync_chat(&state).insert(sid, entry);
        merged_sessions += 1;
    }

    if let Some(calibration) = voice_calibration {
        if let Err(err) = state
            .emit_realtime(RealtimeEvent::broadcast(
                "voice_calibration_synced",
                calibration,
            ))
            .await
        {
            tracing::warn!(error = %err, "destino de eventos indisponível em POST /sync/delta");
        }
    }
    if let Err(err) = state
        .emit_realtime(RealtimeEvent::broadcast(
            "sync_delta_applied",
            json!({ "merged_sessions": merged_sessions, "cursor": SystemClock.now_iso() }),
        ))
        .await
    {
        tracing::warn!(error = %err, "destino de eventos indisponível em POST /sync/delta");
    }

    Ok(Json(json!({
        "ok": true,
        "merged_sessions": merged_sessions,
        "sync_cursor": SystemClock.now_iso(),
    })))
}

/// Sessão do SQLite como o boot do Node a hidrata em `serverState.chatSessions`
/// (só o necessário para o merge decidir: existência, `messages.length` e o
/// `first_prompt` que nunca é reescrito).
async fn hydrate_chat_session(state: &AppState, sid: &str) -> Result<Option<Value>, ApiError> {
    let Some(storage) = state.storage.as_ref() else {
        return Ok(None);
    };
    let session = storage
        .fetch_optional(
            "SELECT title, mode FROM chat_sessions WHERE id = ?1 \
             AND id IN (SELECT id FROM chat_sessions ORDER BY pinned DESC, updated_at DESC LIMIT 120)",
            &[Param::Text(sid.to_owned())],
        )
        .await
        .map_err(storage_error)?;
    let Some(session) = session else {
        return Ok(None);
    };
    let title: String = session.get("title");
    let mode: String = session.get("mode");
    let total = storage
        .fetch_optional(
            "SELECT COUNT(*) AS total FROM chat_messages \
             WHERE session_id = ?1 AND is_active_branch = 1",
            &[Param::Text(sid.to_owned())],
        )
        .await
        .map_err(storage_error)?
        .map(|row| row.get::<i64, _>("total"))
        .unwrap_or(0);
    let first_user = storage
        .fetch_optional(
            "SELECT content FROM chat_messages WHERE session_id = ?1 \
             AND is_active_branch = 1 AND role = 'user' ORDER BY created_at ASC LIMIT 1",
            &[Param::Text(sid.to_owned())],
        )
        .await
        .map_err(storage_error)?
        .map(|row| row.get::<String, _>("content"))
        .unwrap_or_default();
    let messages: Vec<Value> =
        std::iter::repeat_n(Value::Null, total.clamp(0, 250) as usize).collect();
    Ok(Some(json!({
        "session_id": sid,
        "title": title,
        "first_prompt": first_user,
        "first_intent": mode,
        "last_activity": "",
        "messages": messages,
        "tasks": [],
    })))
}

/// Trava do fallback em memória do sync (um panic de outra tarefa não pode
/// derrubar o processo).
fn lock_sync_chat(state: &AppState) -> MutexGuard<'_, HashMap<String, Value>> {
    state
        .sync_chat
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Monta as sessões sincronizadas, aplicando o fallback de `chatSessions`.
///
/// `local_chat` (o merge do POST deste processo) vence `fallbacks` (a memória
/// do Node injetada pelo proxy) por sessão.
fn build_sessions(
    rows: Vec<(SyncChatSession, Vec<Value>)>,
    fallbacks: &HashMap<String, Value>,
    local_chat: &HashMap<String, Value>,
    fallback_unavailable: bool,
) -> Result<Vec<SyncSession>, ApiError> {
    let mut out = Vec::with_capacity(rows.len());
    for (row, relational) in rows {
        let cached = local_chat
            .get(&row.session_id)
            .or_else(|| fallbacks.get(&row.session_id));
        // `s.last_message_preview || fallbackCached?.first_prompt || ''`.
        let first_prompt = if !row.last_message_preview.is_empty() {
            row.last_message_preview.clone()
        } else {
            cached
                .and_then(|value| value.get("first_prompt"))
                .filter(|value| js_truthy(value))
                .map(js_string)
                .unwrap_or_default()
        };
        let messages = if !relational.is_empty() {
            relational
        } else if let Some(cached) = cached {
            // `fallbackCached?.messages.slice(-40)`.
            let messages = cached.get("messages").and_then(Value::as_array);
            match messages {
                Some(messages) => {
                    messages[messages.len().saturating_sub(MESSAGES_LIMIT as usize)..].to_vec()
                }
                None => Vec::new(),
            }
        } else if fallback_unavailable {
            return Err(ApiError::service_unavailable(format!(
                "Estado indisponível: fallback de chatSessions não coube no header interno {CHAT_SESSIONS_HEADER}."
            )));
        } else {
            Vec::new()
        };
        out.push(SyncSession {
            session_id: row.session_id,
            title: row.title,
            first_prompt,
            last_activity: row.last_activity,
            messages_count: row.message_count,
            messages,
        });
    }
    Ok(out)
}

/// Projeção de `agentsList` com os mesmos campos (e defaults) do Express.
fn map_agents(items: Vec<Value>) -> Vec<Value> {
    items
        .into_iter()
        .map(|item| {
            let object = item.as_object();
            let mut out = Map::new();
            for key in [
                "role",
                "name",
                "proper_name",
                "handle",
                "category",
                "mission",
                "preferred_model",
                "routing_policy",
            ] {
                if let Some(value) = object.and_then(|map| map.get(key)) {
                    out.insert(key.to_owned(), value.clone());
                }
            }
            // `a.installed_skills || []`.
            let installed = object
                .and_then(|map| map.get("installed_skills"))
                .filter(|value| js_truthy(value))
                .cloned()
                .unwrap_or_else(|| Value::Array(Vec::new()));
            out.insert("installed_skills".to_owned(), installed);
            if let Some(value) = object.and_then(|map| map.get("updated_at")) {
                out.insert("updated_at".to_owned(), value.clone());
            }
            Value::Object(out)
        })
        .collect()
}

/// Projeção de `skillsList` (chaves ausentes continuam ausentes, como no JS).
fn map_skills(items: Vec<Value>) -> Vec<Value> {
    items
        .into_iter()
        .map(|item| {
            let object = item.as_object();
            let mut out = Map::new();
            for key in [
                "id",
                "name",
                "domain",
                "description",
                "is_approved",
                "assigned_agents",
                "updated_at",
            ] {
                if let Some(value) = object.and_then(|map| map.get(key)) {
                    out.insert(key.to_owned(), value.clone());
                }
            }
            Value::Object(out)
        })
        .collect()
}

/// Projeção de mídia: `has_data` é `Boolean(img.data_url)` e o `data_url` fica
/// de fora da resposta (o Node também não o devolve).
fn map_media(items: Vec<Value>) -> Vec<Value> {
    items
        .into_iter()
        .take(MEDIA_LIMIT)
        .map(|item| {
            let object = item.as_object();
            let mut out = Map::new();
            for key in ["id", "prompt", "model", "mime_type", "created_at"] {
                if let Some(value) = object.and_then(|map| map.get(key)) {
                    out.insert(key.to_owned(), value.clone());
                }
            }
            let has_data = object
                .and_then(|map| map.get("data_url"))
                .map(js_truthy)
                .unwrap_or(false);
            out.insert("has_data".to_owned(), Value::Bool(has_data));
            Value::Object(out)
        })
        .collect()
}

/// Header interno obrigatório: ausente → 503 (o Node é a fonte da verdade);
/// não ASCII ou acima do teto → 400.
fn state_header<'a>(
    headers: &'a HeaderMap,
    name: &str,
    max_bytes: usize,
    invalid_code: &'static str,
) -> Result<&'a str, ApiError> {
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
    Ok(raw)
}

fn parse_array(
    raw: &str,
    header_name: &str,
    invalid_code: &'static str,
) -> Result<Vec<Value>, ApiError> {
    let value: Value = serde_json::from_str(raw).map_err(|_| {
        ApiError::bad_request(
            invalid_code,
            format!("Header {header_name} deve ser um array JSON."),
        )
    })?;
    match value {
        Value::Array(items) => Ok(items),
        _ => Err(ApiError::bad_request(
            invalid_code,
            format!("Header {header_name} deve ser um array JSON."),
        )),
    }
}

fn parse_object_or_null(
    raw: &str,
    header_name: &str,
    invalid_code: &'static str,
) -> Result<Value, ApiError> {
    let value: Value = serde_json::from_str(raw).map_err(|_| {
        ApiError::bad_request(
            invalid_code,
            format!("Header {header_name} deve ser JSON (objeto ou null)."),
        )
    })?;
    if !value.is_null() && !value.is_object() {
        return Err(ApiError::bad_request(
            invalid_code,
            format!("Header {header_name} deve ser um objeto JSON ou null."),
        ));
    }
    Ok(value)
}

/// Fallback de `chatSessions`: `{ "<session_id>": { first_prompt, messages } }`.
fn parse_chat_sessions(headers: &HeaderMap) -> Result<HashMap<String, Value>, ApiError> {
    let Some(value) = headers.get(CHAT_SESSIONS_HEADER) else {
        return Ok(HashMap::new());
    };
    let raw = value.to_str().map_err(|_| {
        ApiError::bad_request(
            "invalid_chat_sessions_header",
            format!("Header {CHAT_SESSIONS_HEADER} inválido (não ASCII)."),
        )
    })?;
    if raw.len() > MAX_CHAT_SESSIONS_HEADER_BYTES {
        return Err(ApiError::bad_request(
            "invalid_chat_sessions_header",
            format!("Header {CHAT_SESSIONS_HEADER} excede {MAX_CHAT_SESSIONS_HEADER_BYTES} bytes."),
        ));
    }
    let parsed: Value = serde_json::from_str(raw).map_err(|_| {
        ApiError::bad_request(
            "invalid_chat_sessions_header",
            format!("Header {CHAT_SESSIONS_HEADER} deve ser um objeto JSON."),
        )
    })?;
    match parsed {
        Value::Object(map) => Ok(map.into_iter().collect()),
        _ => Err(ApiError::bad_request(
            "invalid_chat_sessions_header",
            format!("Header {CHAT_SESSIONS_HEADER} deve ser um objeto JSON."),
        )),
    }
}

fn chat_sessions_overflow(headers: &HeaderMap) -> Result<bool, ApiError> {
    let Some(value) = headers.get(CHAT_SESSIONS_OVERFLOW_HEADER) else {
        return Ok(false);
    };
    let raw = value.to_str().map_err(|_| {
        ApiError::bad_request(
            "invalid_chat_sessions_overflow_header",
            format!("Header {CHAT_SESSIONS_OVERFLOW_HEADER} inválido."),
        )
    })?;
    match raw {
        "1" => Ok(true),
        "0" => Ok(false),
        _ => Err(ApiError::bad_request(
            "invalid_chat_sessions_overflow_header",
            format!("Header {CHAT_SESSIONS_OVERFLOW_HEADER} deve ser 0 ou 1."),
        )),
    }
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::{build_app, state::AppState};

    const SESSION: &str = "sess-ana";
    const T1: &str = "2026-01-01T00:00:00.000Z";
    const T2: &str = "2026-01-02T00:00:00.000Z";

    struct Response {
        status: StatusCode,
        content_type: Option<String>,
        body: String,
        json: serde_json::Value,
    }

    async fn send(
        state: AppState,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
    ) -> Response {
        send_body(state, method, uri, headers, None).await
    }

    async fn send_body(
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
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .map(|value| value.to_str().unwrap().to_owned());
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let body = String::from_utf8(body.to_vec()).unwrap();
        let json = serde_json::from_str(&body).unwrap_or(serde_json::Value::Null);
        Response {
            status,
            content_type,
            body,
            json,
        }
    }

    /// Banco de auth + tabelas de chat, com uma sessão `s1` da `ana` e duas
    /// mensagens ativas (mais uma inativa).
    async fn sync_app() -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        let pool = builder.pool();
        for statement in [
            "CREATE TABLE chat_sessions (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                title TEXT NOT NULL,
                mode TEXT NOT NULL DEFAULT 'standard',
                pinned INTEGER NOT NULL DEFAULT 0,
                folder_id TEXT,
                project_id TEXT,
                settings_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
            "CREATE TABLE chat_messages (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                agent_role TEXT,
                branch_index INTEGER NOT NULL DEFAULT 0,
                is_active_branch INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            )",
        ] {
            sqlx::query(statement).execute(pool).await.unwrap();
        }
        sqlx::query(
            "INSERT INTO chat_sessions (id, user_id, title, created_at, updated_at)
             VALUES ('s1', 'ana', 'Conversa da Ana', ?1, ?2)",
        )
        .bind(T1)
        .bind(T2)
        .execute(pool)
        .await
        .unwrap();
        for (id, role, content, active, created) in [
            (
                "m1",
                "user",
                "primeira pergunta",
                1,
                "2026-01-02T00:00:01.000Z",
            ),
            (
                "m2",
                "assistant",
                "resposta final",
                1,
                "2026-01-02T00:00:02.000Z",
            ),
            (
                "m3",
                "assistant",
                "ramo inativo",
                0,
                "2026-01-02T00:00:03.000Z",
            ),
        ] {
            sqlx::query(
                "INSERT INTO chat_messages
                    (id, session_id, user_id, role, content, is_active_branch, created_at)
                 VALUES (?1, 's1', 'ana', ?2, ?3, ?4, ?5)",
            )
            .bind(id)
            .bind(role)
            .bind(content)
            .bind(active)
            .bind(created)
            .execute(pool)
            .await
            .unwrap();
        }
        let fixture = builder.finish().await;
        (
            AppState::new("4.2.1").with_storage(fixture.db.clone()),
            fixture,
        )
    }

    const AGENTS_RAW: &str = r#"[{"role":"calmon_master","name":"Maestro","proper_name":"Maestro","handle":"@maestro","category":"orchestration","mission":"m","preferred_model":"auto","routing_policy":"auto_hybrid","installed_skills":["skill_a"],"updated_at":"2026-01-01T00:00:00.000Z","autonomy_level":"ask_approval"}]"#;
    const SKILLS_RAW: &str = r#"[{"id":"skill_a","name":"Detector","domain":"security","description":"d","is_approved":true,"assigned_agents":["sentinel_security"],"updated_at":"2026-01-01T00:00:00.000Z","extra":"fora"}]"#;
    const MEDIA_RAW: &str = r#"[{"id":"img_1","prompt":"p","model":"m","mime_type":"image/png","created_at":"2026-01-01T00:00:00.000Z","data_url":"data:image/png;base64,AA=="}]"#;

    fn state_headers() -> Vec<(&'static str, &'static str)> {
        vec![
            ("X-Calmon-Agents-List", AGENTS_RAW),
            ("X-Calmon-Skills-List", SKILLS_RAW),
            ("X-Calmon-Media-Assets", MEDIA_RAW),
            (
                "X-Calmon-Provider-Connectivity",
                r#"{"ollama_connected":true,"gemini_connected":false}"#,
            ),
            ("X-Calmon-Hybrid-Config", r#"{"default_model":"modelo-x"}"#),
            ("X-Calmon-Paired-Devices", "2"),
            ("X-Calmon-Chat-Sessions", "{}"),
        ]
    }

    fn with_auth<'a>(mut headers: Vec<(&'a str, &'a str)>) -> Vec<(&'a str, &'a str)> {
        headers.insert(0, ("x-calmon-session", SESSION));
        headers
    }

    #[tokio::test]
    async fn sync_sem_sessao_responde_401_mesmo_com_headers_de_estado() {
        let (state, _fixture) = sync_app().await;
        let response = send(state, Method::GET, "/api/v1/sync/delta", &state_headers()).await;

        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
        assert!(response.json.get("error").is_none());
    }

    #[tokio::test]
    async fn sync_com_sessao_valida_devolve_envelope_byte_a_byte() {
        let (state, _fixture) = sync_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/sync/delta",
            &with_auth(state_headers()),
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.content_type.as_deref(), Some("application/json"));
        let cursor = response.json["sync_cursor"].as_str().unwrap();
        let expected = format!(
            concat!(
                r#"{{"sync_cursor":"{0}","owner_user_id":"ana","#,
                r#""desktop_ai":{{"ollama_connected":true,"gemini_connected":false,"default_model":"modelo-x"}},"#,
                r#""counts":{{"agents":1,"sessions":1,"skills":1,"media":1}},"#,
                r#""agents":[{{"role":"calmon_master","name":"Maestro","proper_name":"Maestro","handle":"@maestro","category":"orchestration","mission":"m","preferred_model":"auto","routing_policy":"auto_hybrid","installed_skills":["skill_a"],"updated_at":"2026-01-01T00:00:00.000Z"}}],"#,
                r#""sessions":[{{"session_id":"s1","title":"Conversa da Ana","first_prompt":"resposta final","last_activity":"2026-01-02T00:00:00.000Z","messages_count":2,"messages":[{{"id":"m1","session_id":"s1","role":"user","content":"primeira pergunta","agent_role":null,"created_at":"2026-01-02T00:00:01.000Z"}},{{"id":"m2","session_id":"s1","role":"assistant","content":"resposta final","agent_role":null,"created_at":"2026-01-02T00:00:02.000Z"}}]}}],"#,
                r#""skills":[{{"id":"skill_a","name":"Detector","domain":"security","description":"d","is_approved":true,"assigned_agents":["sentinel_security"],"updated_at":"2026-01-01T00:00:00.000Z"}}],"#,
                r#""media":[{{"id":"img_1","prompt":"p","model":"m","mime_type":"image/png","created_at":"2026-01-01T00:00:00.000Z","has_data":true}}],"#,
                r#""paired_devices":2,"sqlite_ready":true}}"#
            ),
            cursor
        );
        assert_eq!(response.body, expected);
    }

    #[tokio::test]
    async fn sync_filtra_sessoes_por_since() {
        let (state, _fixture) = sync_app().await;
        let before = send(
            state.clone(),
            Method::GET,
            "/api/v1/sync/delta?since=2026-01-03T00%3A00%3A00.000Z",
            &with_auth(state_headers()),
        )
        .await;
        assert_eq!(before.status, StatusCode::OK);
        assert_eq!(before.json["sessions"], serde_json::json!([]));
        assert_eq!(before.json["counts"]["sessions"], 0);

        let after = send(
            state,
            Method::GET,
            "/api/v1/sync/delta?since=2026-01-01T00%3A00%3A00.000Z",
            &with_auth(state_headers()),
        )
        .await;
        assert_eq!(after.status, StatusCode::OK);
        assert_eq!(after.json["sessions"].as_array().unwrap().len(), 1);
    }

    /// Banco de auth + sessão `s1` da `ana` SEM mensagens (exercita o fallback
    /// de `chatSessions` e a hidratação do POST).
    async fn empty_session_app() -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        let pool = builder.pool();
        for statement in [
            "CREATE TABLE chat_sessions (
                id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL,
                mode TEXT NOT NULL DEFAULT 'standard', pinned INTEGER NOT NULL DEFAULT 0,
                folder_id TEXT, project_id TEXT, settings_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL
            )",
            "CREATE TABLE chat_messages (
                id TEXT PRIMARY KEY, session_id TEXT NOT NULL, user_id TEXT NOT NULL,
                role TEXT NOT NULL, content TEXT NOT NULL, agent_role TEXT,
                branch_index INTEGER NOT NULL DEFAULT 0,
                is_active_branch INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
            )",
        ] {
            sqlx::query(statement).execute(pool).await.unwrap();
        }
        sqlx::query(
            "INSERT INTO chat_sessions (id, user_id, title, created_at, updated_at)
             VALUES ('s1', 'ana', 'Sem mensagens no banco', ?1, ?1)",
        )
        .bind(T2)
        .execute(pool)
        .await
        .unwrap();
        let fixture = builder.finish().await;
        (
            AppState::new("4.2.1").with_storage(fixture.db.clone()),
            fixture,
        )
    }

    #[tokio::test]
    async fn sync_usa_fallback_de_chat_sessions_quando_nao_ha_mensagens_relacionais() {
        let (state, _fixture) = empty_session_app().await;

        let mut headers = state_headers();
        headers.retain(|(name, _)| *name != "X-Calmon-Chat-Sessions");
        headers.push((
            "X-Calmon-Chat-Sessions",
            r#"{"s1":{"first_prompt":"veio da mem\u00f3ria","messages":[{"id":1,"role":"user","content":"mem\u00f3ria"}]}}"#,
        ));
        let response = send(
            state,
            Method::GET,
            "/api/v1/sync/delta",
            &with_auth(headers),
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.json["sessions"][0]["first_prompt"],
            "veio da memória"
        );
        assert_eq!(response.json["sessions"][0]["messages"][0]["id"], 1);
        assert_eq!(response.json["sessions"][0]["messages_count"], 0);
    }

    #[tokio::test]
    async fn sync_com_fallback_estourado_responde_503_so_quando_precisa() {
        let (state, _fixture) = sync_app().await;
        let mut headers = state_headers();
        headers.retain(|(name, _)| *name != "X-Calmon-Chat-Sessions");
        headers.push(("X-Calmon-Chat-Sessions-Overflow", "1"));

        // s1 tem mensagens relacionais: o fallback não é necessário → 200.
        let ok = send(
            state.clone(),
            Method::GET,
            "/api/v1/sync/delta",
            &with_auth(headers.clone()),
        )
        .await;
        assert_eq!(ok.status, StatusCode::OK);

        // Sessão sem mensagens relacionais e sem fallback → 503 para o proxy
        // cair no Express.
        let (state, _fixture) = empty_session_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/sync/delta",
            &with_auth(headers),
        )
        .await;

        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "service_unavailable");
    }

    #[tokio::test]
    async fn sync_sem_header_de_estado_responde_503() {
        let (state, _fixture) = sync_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/sync/delta",
            &[("x-calmon-session", SESSION)],
        )
        .await;

        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "service_unavailable");
        assert!(response.json["detail"]
            .as_str()
            .unwrap()
            .contains("x-calmon-agents-list"));
    }

    #[tokio::test]
    async fn sync_com_header_invalido_ou_acima_do_teto_responde_400() {
        let (state, _fixture) = sync_app().await;
        let invalid = send(
            state.clone(),
            Method::GET,
            "/api/v1/sync/delta",
            &with_auth(vec![
                ("X-Calmon-Agents-List", "{nao-e-json"),
                ("X-Calmon-Skills-List", "[]"),
                ("X-Calmon-Media-Assets", "[]"),
                ("X-Calmon-Provider-Connectivity", "null"),
                ("X-Calmon-Hybrid-Config", "null"),
                ("X-Calmon-Paired-Devices", "0"),
                ("X-Calmon-Chat-Sessions", "{}"),
            ]),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "invalid_agents_header");
        assert_eq!(invalid.json["detail"], invalid.json["error"]);

        let oversized_media = format!(r#"["{}"]"#, "x".repeat(super::MAX_MEDIA_HEADER_BYTES));
        let oversized = send(
            state,
            Method::GET,
            "/api/v1/sync/delta",
            &with_auth(vec![
                ("X-Calmon-Agents-List", "[]"),
                ("X-Calmon-Skills-List", "[]"),
                ("X-Calmon-Media-Assets", oversized_media.as_str()),
                ("X-Calmon-Provider-Connectivity", "null"),
                ("X-Calmon-Hybrid-Config", "null"),
                ("X-Calmon-Paired-Devices", "0"),
                ("X-Calmon-Chat-Sessions", "{}"),
            ]),
        )
        .await;
        assert_eq!(oversized.status, StatusCode::BAD_REQUEST);
        assert_eq!(oversized.json["code"], "invalid_media_header");
    }

    #[tokio::test]
    async fn sync_com_config_ausente_usa_defaults_do_express() {
        let (state, _fixture) = sync_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/sync/delta",
            &with_auth(vec![
                ("X-Calmon-Agents-List", "[]"),
                ("X-Calmon-Skills-List", "[]"),
                ("X-Calmon-Media-Assets", "[]"),
                ("X-Calmon-Provider-Connectivity", "null"),
                ("X-Calmon-Hybrid-Config", "null"),
                ("X-Calmon-Paired-Devices", "0"),
                ("X-Calmon-Chat-Sessions", "{}"),
            ]),
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["desktop_ai"]["ollama_connected"], false);
        assert_eq!(response.json["desktop_ai"]["gemini_connected"], false);
        assert_eq!(
            response.json["desktop_ai"]["default_model"],
            "gemini-2.5-flash"
        );
    }

    #[tokio::test]
    async fn post_sync_delta_sem_sessao_responde_401() {
        let (state, _fixture) = sync_app().await;
        let response = send_body(
            state,
            Method::POST,
            "/api/v1/sync/delta",
            &[],
            Some(r#"{"sessions":[]}"#),
        )
        .await;

        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
    }

    #[tokio::test]
    async fn post_sync_delta_cria_sessao_com_os_cortes_do_express() {
        let (state, _fixture) = sync_app().await;
        let long_title = "t".repeat(300);
        let long_prompt = "p".repeat(300);
        let body = format!(
            r#"{{"sessions":[
                {{"session_id":"  nova  ","title":"{long_title}","first_prompt":"{long_prompt}",
                  "messages":[{{"id":1,"role":"user","content":"oi"}}]}},
                {{"session_id":"   ","title":"ignorada"}},
                {{"session_id":"sem-titulo","messages":[{{"id":2,"role":"user","content":"primeira"}}]}}
            ]}}"#
        );
        let response = send_body(
            state.clone(),
            Method::POST,
            "/api/v1/sync/delta",
            &[("x-calmon-session", SESSION)],
            Some(&body),
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["ok"], true);
        assert_eq!(response.json["merged_sessions"], 2);
        assert_eq!(
            response.json["sync_cursor"].as_str().unwrap().len(),
            "2026-01-01T00:00:00.000Z".len()
        );

        let store = super::lock_sync_chat(&state);
        let created = &store["nova"];
        assert_eq!(created["title"].as_str().unwrap().chars().count(), 120);
        assert_eq!(
            created["first_prompt"].as_str().unwrap().chars().count(),
            200
        );
        assert_eq!(created["first_intent"], "mobile_sync");
        assert_eq!(created["messages"][0]["content"], "oi");
        assert_eq!(created["tasks"], serde_json::json!([]));
        // Sem título, o default é "Conversa Mobile"; o first_prompt cai na
        // primeira mensagem.
        assert_eq!(store["sem-titulo"]["title"], "Conversa Mobile");
        assert_eq!(store["sem-titulo"]["first_prompt"], "primeira");
        assert!(!store.contains_key(""));
    }

    #[tokio::test]
    async fn post_sync_delta_so_substitui_quando_o_corpo_tem_mais_mensagens() {
        let (state, _fixture) = sync_app().await;
        let auth = [("x-calmon-session", SESSION)];
        let first = send_body(
            state.clone(),
            Method::POST,
            "/api/v1/sync/delta",
            &auth,
            Some(r#"{"sessions":[{"session_id":"s","messages":[1,2]}]}"#),
        )
        .await;
        assert_eq!(first.json["merged_sessions"], 1);
        let shorter = send_body(
            state.clone(),
            Method::POST,
            "/api/v1/sync/delta",
            &auth,
            Some(r#"{"sessions":[{"session_id":"s","messages":[9],"last_activity":"2026-05-05T00:00:00.000Z"}]}"#),
        )
        .await;
        assert_eq!(shorter.json["merged_sessions"], 0);
        {
            let store = super::lock_sync_chat(&state);
            assert_eq!(store["s"]["messages"], serde_json::json!([1, 2]));
        }
        let longer = send_body(
            state.clone(),
            Method::POST,
            "/api/v1/sync/delta",
            &auth,
            Some(r#"{"sessions":[{"session_id":"s","messages":[9,8,7],"last_activity":"2026-05-05T00:00:00.000Z"}]}"#),
        )
        .await;
        assert_eq!(longer.json["merged_sessions"], 1);
        let store = super::lock_sync_chat(&state);
        assert_eq!(store["s"]["messages"], serde_json::json!([9, 8, 7]));
        assert_eq!(store["s"]["last_activity"], "2026-05-05T00:00:00.000Z");
    }

    #[tokio::test]
    async fn post_sync_delta_de_sessao_hidratada_preserva_o_first_prompt() {
        let (state, _fixture) = sync_app().await;
        // `s1` existe no SQLite (hidratada no boot do Node) com 2 mensagens: o
        // corpo só substitui com MAIS mensagens e o first_prompt hidratado
        // (primeira mensagem do usuário) nunca é reescrito.
        let response = send_body(
            state.clone(),
            Method::POST,
            "/api/v1/sync/delta",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"sessions":[{"session_id":"s1","first_prompt":"não deve entrar","messages":[{"id":1},{"id":2},{"id":3}]}]}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["merged_sessions"], 1);
        let store = super::lock_sync_chat(&state);
        assert_eq!(store["s1"]["first_prompt"], "primeira pergunta");
        assert_eq!(store["s1"]["messages"].as_array().unwrap().len(), 3);
    }

    #[tokio::test]
    async fn get_apos_post_usa_o_fallback_do_processo() {
        let (state, _fixture) = empty_session_app().await;
        let auth = [("x-calmon-session", SESSION)];
        send_body(
            state.clone(),
            Method::POST,
            "/api/v1/sync/delta",
            &auth,
            Some(r#"{"sessions":[{"session_id":"s1","messages":[{"id":9,"role":"user","content":"do mobile"}]}]}"#),
        )
        .await;
        let mut headers = state_headers();
        headers.retain(|(name, _)| *name != "X-Calmon-Chat-Sessions");
        headers.push((
            "X-Calmon-Chat-Sessions",
            r#"{"s1":{"first_prompt":"velho","messages":[]}}"#,
        ));
        let response = send(
            state,
            Method::GET,
            "/api/v1/sync/delta",
            &with_auth(headers),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        // Sem mensagens relacionais, o fallback do processo vence o header e
        // mantém o first_prompt original ('').
        assert_eq!(response.json["sessions"][0]["messages"][0]["id"], 9);
        assert_eq!(response.json["sessions"][0]["first_prompt"], "");
    }

    #[tokio::test]
    async fn post_sync_delta_emite_os_eventos_no_hub_nativo() {
        let (state, _fixture) = sync_app().await;
        let state = state.with_native_ws(true);
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        state.realtime.register(None, None, tx);
        let response = send_body(
            state,
            Method::POST,
            "/api/v1/sync/delta",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"sessions":[],"voice_calibration":{"gain":0.8}}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let first: serde_json::Value = serde_json::from_str(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(first["type"], "voice_calibration_synced");
        assert_eq!(first["payload"]["gain"], 0.8);
        let second: serde_json::Value = serde_json::from_str(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(second["type"], "sync_delta_applied");
        assert_eq!(second["payload"]["merged_sessions"], 0);
    }

    #[tokio::test]
    async fn post_sync_delta_com_json_invalido_responde_o_envelope_do_express() {
        let (state, _fixture) = sync_app().await;
        let response = send_body(
            state,
            Method::POST,
            "/api/v1/sync/delta",
            &[("x-calmon-session", SESSION)],
            Some("{nao-json"),
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            response.json,
            serde_json::json!({
                "error": "Bad Request",
                "detail": "JSON inválido no corpo da requisição.",
                "code": "invalid_json",
                "status": 400,
            })
        );
    }

    #[tokio::test]
    async fn sync_com_troca_de_senha_pendente_responde_403() {
        let (state, _fixture) = sync_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/sync/delta",
            &[("x-calmon-session", "sess-dora-troca")],
        )
        .await;

        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(response.json["code"], "password_change_required");
    }
}
