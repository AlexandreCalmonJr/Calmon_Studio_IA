//! Domínio `chat` (server/routes/chatRouter.ts) — Lote O da Fase 4.
//!
//! ## Enumeração das 21 rotas
//!
//! | # | Rota | Auth | Estado / banco | Situação |
//! |---|---|---|---|---|
//! | 1 | `GET /chat/preflight` | `requireAuth` | cofre de provedores + conectividade/config do Node | adiada (cofre + estado vivo) |
//! | 2 | `POST /chat/compare` | `requireAuth` | IA (2 modelos) | adiada (IA) |
//! | 3 | `GET /chat/sessions` | `requireAuth` | lê `chat_sessions`/`chat_messages` | **migrada** |
//! | 4 | `GET /chat/sessions/:id` | `requireAuth` | lê o banco + `tasks` da memória | **migrada** |
//! | 5 | `PATCH /chat/sessions/:id` | `requireAuth` | grava `chat_sessions` | **migrada sob flag** |
//! | 6 | `DELETE /chat/sessions/:id` | `requireAuth` | grava `chat_sessions` | **migrada sob flag** |
//! | 7 | `POST /chat/sessions/:id/fork` | `requireAuth` | copia sessão + mensagens | **migrada sob flag** |
//! | 8 | `POST /chat/sessions/:id/branch` | `requireAuth` | troca o branch ativo | **migrada sob flag** |
//! | 9 | `GET /chat/search` | `requireAuth` | FTS5 + fallback LIKE | **migrada** |
//! | 10 | `GET /chat/sessions/:id/export` | `requireAuth` | lê o banco → Markdown | **migrada** |
//! | 11 | `POST /chat` | `requireAuth` | IA + persistência do turno | adiada (IA) |
//! | 12 | `POST /chat/stream` | `requireAuth` | IA/SSE | adiada (IA/SSE) |
//! | 13 | `GET /chat/runs` | `requireAuth` | motor de runs duráveis | adiada (estado do Node) |
//! | 14 | `GET /chat/runs/stats` | `requireAuth` | idem | adiada (estado do Node) |
//! | 15 | `GET /chat/runs/:runId` | `requireAuth` | idem | adiada (estado do Node) |
//! | 16 | `POST /chat/runs/:runId/sandbox` | `requireAuth` | executa comando no sandbox | adiada (sandbox) |
//! | 17 | `POST /chat/runs/:runId/resume` | `requireAuth` | IA + retomada | adiada (IA) |
//! | 18 | `GET /chat/runs/:runId/artifacts/:artifactId/download` | `requireAuth` | artefato binário | adiada (binário) |
//! | 19 | `GET /tasks` | `requireAuth` | `tasksList` do Node via header | **migrada** |
//! | 20 | `DELETE /tasks/:id` | `requireAuth` | memória + `app_tasks` | adiada (memória é a fonte do `deleted`) |
//! | 21 | `POST /tasks/purge` | `requireAuth` | memória + `app_tasks` | adiada (idem, `max(mem, db)`) |
//!
//! ## Fronteira
//!
//! As 6 rotas de IA/SSE/sandbox/binário e as 3 do motor de runs duráveis ficam
//! no Express: dependem de inferência, streaming, execução sandbox, artefatos
//! binários e do estado em memória do `DurableRunEngine`. `preflight` depende
//! do cofre de provedores e da conectividade viva do Node. As mutações de
//! `tasks` respondem a partir da memória do Node (`deleted` = memória OU banco;
//! `purged_count` = `max(mem, db)`), que o Axum não reproduz sem o estado.
//!
//! ## Leitura com estado do Node
//!
//! `GET /chat/sessions/:id` recebe `X-Calmon-Chat-Tasks` (tarefas da sessão) e
//! `GET /tasks` recebe `X-Calmon-Tasks-List`; header ausente → 503 para o
//! proxy cair no Express, inválido/acima do teto → 400. O estado grande é
//! OMITIDO pelo proxy, nunca truncado.
//!
//! ## Escrita
//!
//! Só com `CALMON_RUST_WRITES` contendo `chat`: lease → epoch → conexão
//! gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Lease ocupado →
//! 503 `writer_busy`; epoch antigo → 409 `stale_epoch`; coordenador → 503
//! `writer_lease_error`; SQLite → 500.

use std::collections::BTreeMap;

use axum::extract::{Extension, Json, Path, RawQuery, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use calmon_storage::{
    js_len, js_trim, map_tasks_list, ChatRepository, ChatSessionPatch, StorageError,
};
use serde_json::{Map, Value};

use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session, SessionUser};
use crate::error::ApiError;
use crate::state::AppState;

/// `X-Calmon-Tasks-List` (projeção de `serverState.tasksList`).
const TASKS_HEADER: &str = "x-calmon-tasks-list";
/// `X-Calmon-Chat-Tasks` (tasks da sessão pedida em `GET /chat/sessions/:id`).
const SESSION_TASKS_HEADER: &str = "x-calmon-chat-tasks";

/// Teto do estado de `tasksList`.
pub const MAX_TASKS_HEADER_BYTES: usize = 32_768;
/// Teto das tarefas de uma sessão.
pub const MAX_SESSION_TASKS_HEADER_BYTES: usize = 8_192;

pub fn router(state: AppState) -> Router<AppState> {
    let writes_enabled = state.chat_writer.is_some();
    let mut session_routes = Router::new()
        .route("/api/v1/chat/sessions", get(list_sessions))
        .route("/api/v1/chat/search", get(search))
        .route("/api/v1/chat/sessions/{id}/export", get(export_session))
        .route("/api/v1/tasks", get(list_tasks));
    let session_detail = if writes_enabled {
        get(get_session)
            .patch(patch_session)
            .delete(delete_session)
    } else {
        get(get_session)
    };
    session_routes = session_routes.route("/api/v1/chat/sessions/{id}", session_detail);
    if writes_enabled {
        session_routes = session_routes
            .route("/api/v1/chat/sessions/{id}/fork", post(fork_session))
            .route("/api/v1/chat/sessions/{id}/branch", post(branch_session));
    }
    let session_routes = session_routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));
    Router::new().merge(session_routes)
}

/// Erro local do domínio: o Express responde `{detail, code}`, 422 de validação
/// do Zod e, no export, 404 em texto puro.
enum ChatError {
    Api(ApiError),
    Detail { status: StatusCode, detail: String },
    Validation { fields: BTreeMap<String, String> },
    PlainText { status: StatusCode, body: String },
}

impl From<ApiError> for ChatError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl IntoResponse for ChatError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Detail { status, detail } => {
                let code = match status {
                    StatusCode::NOT_FOUND => "not_found",
                    StatusCode::FORBIDDEN => "forbidden",
                    _ => "api_error",
                };
                (
                    status,
                    Json(serde_json::json!({ "detail": detail, "code": code })),
                )
                    .into_response()
            }
            Self::Validation { fields } => (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(serde_json::json!({
                    "error": { "code": "validation_error", "fields": fields }
                })),
            )
                .into_response(),
            Self::PlainText { status, body } => (
                status,
                [(axum::http::header::CONTENT_TYPE, "text/plain; charset=utf-8")],
                body,
            )
                .into_response(),
        }
    }
}

fn storage_path(state: &AppState) -> Result<std::path::PathBuf, ChatError> {
    state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| ApiError::service_unavailable("Storage SQLite não configurado para chat.").into())
}

fn storage_error(err: StorageError) -> ChatError {
    tracing::warn!(error = %err, "falha ao consultar o domínio chat no SQLite");
    ApiError::internal("Falha ao consultar os dados de chat.").into()
}

/// Lê o banco read-only numa tarefa bloqueante (`rusqlite` é síncrono).
async fn run_read<T, F>(state: &AppState, op: F) -> Result<T, ChatError>
where
    T: Send + 'static,
    F: FnOnce(&ChatRepository) -> Result<T, StorageError> + Send + 'static,
{
    let path = storage_path(state)?;
    tokio::task::spawn_blocking(move || {
        let repo = ChatRepository::read_only(path)?;
        op(&repo)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura do chat falhou: {err}")))?
    .map_err(storage_error)
}

/// Executa uma escrita sob lease (`spawn_blocking`: rusqlite é síncrono).
async fn run_write<T, F>(state: &AppState, op: F) -> Result<T, ChatError>
where
    T: Send + 'static,
    F: FnOnce(&ChatRepository) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.chat_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de chat não configurado (CALMON_RUST_WRITES=chat).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = ChatRepository::writable(db_path)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita do chat falhou: {err}")))?
    .map_err(|err| ChatError::Api(err.into_api_error(domain)))
}

// ------------------------------------------------------------------ query string

/// Pares `chave=valor` decodificados na ordem original (`querystring` do Node).
fn parse_query(raw: Option<String>) -> Vec<(String, String)> {
    let Some(raw) = raw else {
        return Vec::new();
    };
    raw.split('&')
        .filter(|part| !part.is_empty())
        .map(|part| match part.split_once('=') {
            Some((key, value)) => (decode_component(key), decode_component(value)),
            None => (decode_component(part), String::new()),
        })
        .collect()
}

fn decode_component(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'+' => {
                out.push(b' ');
                index += 1;
            }
            b'%' if index + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).ok();
                match hex.and_then(|hex| u8::from_str_radix(hex, 16).ok()) {
                    Some(byte) => {
                        out.push(byte);
                        index += 3;
                    }
                    None => {
                        out.push(b'%');
                        index += 1;
                    }
                }
            }
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Valor só quando a chave aparece exatamente uma vez (array/objeto do Express
/// não é string e é ignorado pelos filtros de sessão).
fn query_single<'a>(pairs: &'a [(String, String)], key: &str) -> Option<&'a str> {
    let mut matches = pairs.iter().filter(|(name, _)| name == key);
    let first = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    Some(first.1.as_str())
}

/// `String(req.query[key] || '')`: uma ocorrência vira string; repetidas viram
/// `a,b` (o `String(array)` do JS).
fn query_js_string(pairs: &[(String, String)], key: &str) -> String {
    let values: Vec<&str> = pairs
        .iter()
        .filter(|(name, _)| name == key)
        .map(|(_, value)| value.as_str())
        .collect();
    match values.len() {
        0 => String::new(),
        1 => values[0].to_owned(),
        _ => values.join(","),
    }
}

// ------------------------------------------------------------------ headers

/// Header interno obrigatório: ausente → 503 (o Node é a fonte da verdade);
/// não ASCII ou acima do teto → 400.
fn state_header<'a>(
    headers: &'a HeaderMap,
    name: &str,
    max_bytes: usize,
    invalid_code: &'static str,
) -> Result<&'a str, ChatError> {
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
        )
        .into());
    }
    Ok(raw)
}

fn parse_tasks_header(
    raw: &str,
    name: &str,
    invalid_code: &'static str,
) -> Result<Vec<Value>, ChatError> {
    let parsed: Value = serde_json::from_str(raw).map_err(|_| {
        ApiError::bad_request(
            invalid_code,
            format!("Header {name} deve ser um array JSON."),
        )
    })?;
    match parsed {
        Value::Array(items) => Ok(items),
        _ => Err(ApiError::bad_request(
            invalid_code,
            format!("Header {name} deve ser um array JSON."),
        )
        .into()),
    }
}

// ------------------------------------------------------------------ validação de corpo

/// Valida o corpo como um objeto estrito no espírito do Zod (`parseBody`).
fn strict_object(body: &Value, allowed: &[&str]) -> Result<Map<String, Value>, ChatError> {
    let Some(object) = body.as_object() else {
        return Err(validation_error(
            "_root",
            format!(
                "Invalid input: expected object, received {}",
                json_type_name(body)
            ),
        ));
    };
    for key in object.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(validation_error(
                "_root",
                format!("Unrecognized key: \"{key}\""),
            ));
        }
    }
    Ok(object.clone())
}

fn validation_error(field: &str, message: impl Into<String>) -> ChatError {
    let mut fields = BTreeMap::new();
    fields.insert(field.to_owned(), message.into());
    ChatError::Validation { fields }
}

fn json_type_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn optional_string(
    object: &Map<String, Value>,
    key: &str,
    max_units: usize,
    nullable: bool,
) -> Result<Option<Option<String>>, ChatError> {
    let Some(value) = object.get(key) else {
        return Ok(None);
    };
    if value.is_null() && nullable {
        return Ok(Some(None));
    }
    let Some(text) = value.as_str() else {
        return Err(validation_error(
            key,
            format!("Invalid input: expected string, received {}", json_type_name(value)),
        ));
    };
    if js_len(text) > max_units {
        return Err(validation_error(
            key,
            format!("Too big: expected string to have <= {max_units} characters"),
        ));
    }
    Ok(Some(Some(text.to_owned())))
}

fn body_object(body: Option<Json<Value>>) -> Value {
    body.map(|Json(value)| value).unwrap_or_else(|| Value::Object(Map::new()))
}

// ------------------------------------------------------------------ leituras

/// 3. `GET /chat/sessions`.
async fn list_sessions(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    RawQuery(query): RawQuery,
) -> Result<Json<Value>, ChatError> {
    let pairs = parse_query(query);
    let folder = query_single(&pairs, "folder_id")
        .filter(|value| !value.is_empty())
        .map(str::to_owned);
    let project = query_single(&pairs, "project_id")
        .filter(|value| !value.is_empty())
        .map(str::to_owned);
    let pinned = matches!(query_single(&pairs, "pinned"), Some("1") | Some("true"));
    let owner = session.username;
    let rows = run_read(&state, move |repo| {
        repo.list_chat_sessions_for_user(&owner, folder.as_deref(), project.as_deref(), pinned)
    })
    .await?;

    Ok(Json(Value::Array(
        calmon_storage::chat_session_list_response(&rows),
    )))
}

/// 4. `GET /chat/sessions/:id`.
async fn get_session(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(session_id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, ChatError> {
    let owner = session.username;
    let detail = {
        let session_id = session_id.clone();
        run_read(&state, move |repo| {
            repo.get_chat_session_for_user(&session_id, &owner)
        })
        .await?
    };
    let Some(detail) = detail else {
        let has_messages = run_read(&state, {
            let session_id = session_id.clone();
            move |repo| repo.has_relational_messages(&session_id)
        })
        .await?;
        if has_messages {
            return Err(ChatError::Detail {
                status: StatusCode::NOT_FOUND,
                detail: "Sessão não encontrada.".to_owned(),
            });
        }
        return Ok(Json(serde_json::json!({
            "session_id": session_id,
            "title": "Nova conversa",
            "pinned": false,
            "folder_id": null,
            "studio_project_id": null,
            "settings": {},
            "tasks": [],
            "messages": [],
        })));
    };

    let tasks_raw = state_header(
        &headers,
        SESSION_TASKS_HEADER,
        MAX_SESSION_TASKS_HEADER_BYTES,
        "invalid_chat_tasks_header",
    )?;
    let tasks = parse_tasks_header(tasks_raw, SESSION_TASKS_HEADER, "invalid_chat_tasks_header")?;

    let mut out = Map::new();
    out.insert(
        "session_id".to_owned(),
        Value::String(detail.record.session_id),
    );
    out.insert("title".to_owned(), Value::String(detail.record.title));
    out.insert("pinned".to_owned(), Value::Bool(detail.record.pinned));
    out.insert(
        "folder_id".to_owned(),
        detail.record.folder_id.map_or(Value::Null, Value::String),
    );
    out.insert(
        "studio_project_id".to_owned(),
        detail
            .record
            .studio_project_id
            .map_or(Value::Null, Value::String),
    );
    out.insert("settings".to_owned(), detail.record.settings);
    out.insert("tasks".to_owned(), Value::Array(tasks));
    out.insert("messages".to_owned(), Value::Array(detail.messages));
    Ok(Json(Value::Object(out)))
}

/// 9. `GET /chat/search?query=`.
async fn search(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    RawQuery(query): RawQuery,
) -> Result<Json<Value>, ChatError> {
    let pairs = parse_query(query);
    let needle = js_trim(&query_js_string(&pairs, "query")).to_owned();
    if needle.is_empty() {
        return Ok(Json(Value::Array(Vec::new())));
    }
    let owner = session.username;
    let hits = run_read(&state, move |repo| {
        repo.search_chat_for_user(&owner, &needle, calmon_storage::SEARCH_LIMIT)
    })
    .await?;
    Ok(Json(Value::Array(hits)))
}

/// 10. `GET /chat/sessions/:id/export` (Markdown ou 404 texto puro).
async fn export_session(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(session_id): Path<String>,
) -> Result<Response, ChatError> {
    let owner = session.username;
    let markdown = run_read(&state, move |repo| {
        repo.export_session_markdown(&session_id, &owner)
    })
    .await?;
    match markdown {
        Some(markdown) => Ok((
            [(axum::http::header::CONTENT_TYPE, "text/markdown; charset=utf-8")],
            markdown,
        )
            .into_response()),
        None => Ok(ChatError::PlainText {
            status: StatusCode::NOT_FOUND,
            body: "Sessão não encontrada.".to_owned(),
        }
        .into_response()),
    }
}

/// 19. `GET /tasks` (projeção de `tasksList` via header interno).
async fn list_tasks(headers: HeaderMap) -> Result<Json<Value>, ChatError> {
    let raw = state_header(
        &headers,
        TASKS_HEADER,
        MAX_TASKS_HEADER_BYTES,
        "invalid_tasks_header",
    )?;
    let tasks = parse_tasks_header(raw, TASKS_HEADER, "invalid_tasks_header")?;
    Ok(Json(Value::Array(map_tasks_list(&tasks))))
}

// ------------------------------------------------------------------ escritas

/// 5. `PATCH /chat/sessions/:id`.
async fn patch_session(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(session_id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, ChatError> {
    let body = body_object(body);
    let object = strict_object(
        &body,
        &[
            "title",
            "pinned",
            "folder_id",
            "studio_project_id",
            "settings",
        ],
    )?;
    let title = optional_string(&object, "title", 200, false)?.flatten();
    let pinned = match object.get("pinned") {
        None => None,
        Some(Value::Bool(flag)) => Some(*flag),
        Some(other) => {
            return Err(validation_error(
                "pinned",
                format!(
                    "Invalid input: expected boolean, received {}",
                    json_type_name(other)
                ),
            ))
        }
    };
    let folder_id = optional_string(&object, "folder_id", 128, true)?;
    let studio_project_id = optional_string(&object, "studio_project_id", 128, true)?;
    let settings = match object.get("settings") {
        None => None,
        Some(Value::Object(map)) => Some(Value::Object(map.clone())),
        Some(other) => {
            return Err(validation_error(
                "settings",
                format!(
                    "Invalid input: expected record, received {}",
                    json_type_name(other)
                ),
            ))
        }
    };
    let patch = ChatSessionPatch {
        title,
        pinned,
        folder_id,
        studio_project_id,
        settings,
    };
    let owner = session.username;
    let updated = run_write(&state, move |repo| {
        repo.patch_chat_session_for_user(&session_id, &owner, &patch)
    })
    .await?;
    match updated {
        Some(updated) => Ok(Json(serde_json::json!({ "session": updated }))),
        None => Err(ChatError::Detail {
            status: StatusCode::NOT_FOUND,
            detail: "Sessão não encontrada.".to_owned(),
        }),
    }
}

/// 6. `DELETE /chat/sessions/:id`.
async fn delete_session(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(session_id): Path<String>,
) -> Result<Json<Value>, ChatError> {
    let owner = session.username;
    let deleted = run_write(&state, move |repo| {
        repo.delete_chat_session_for_user(&session_id, &owner)
    })
    .await?;
    if !deleted {
        return Err(ChatError::Detail {
            status: StatusCode::NOT_FOUND,
            detail: "Sessão não encontrada.".to_owned(),
        });
    }
    Ok(Json(serde_json::json!({ "deleted": true })))
}

/// 7. `POST /chat/sessions/:id/fork`.
async fn fork_session(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(session_id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), ChatError> {
    let body = body_object(body);
    let object = strict_object(&body, &["up_to_message_id", "title"])?;
    let up_to = optional_string(&object, "up_to_message_id", 128, true)?.flatten();
    let title = optional_string(&object, "title", 200, false)?.flatten();
    let owner = session.username;
    let forked = run_write(&state, move |repo| {
        repo.fork_chat_session_for_user(
            &session_id,
            &owner,
            up_to.as_deref(),
            title.as_deref(),
        )
    })
    .await?;
    match forked {
        Some(forked) => Ok((StatusCode::CREATED, Json(serde_json::json!({ "session": forked })))),
        None => Err(ChatError::Detail {
            status: StatusCode::NOT_FOUND,
            detail: "Sessão original não encontrada.".to_owned(),
        }),
    }
}

/// 8. `POST /chat/sessions/:id/branch`.
async fn branch_session(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(session_id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, ChatError> {
    let body = body_object(body);
    let object = strict_object(&body, &["message_id"])?;
    let message_id = match object.get("message_id") {
        Some(Value::String(text)) if !js_trim(text).is_empty() && js_len(text) <= 128 => {
            js_trim(text).to_owned()
        }
        Some(Value::String(text)) if js_len(text) > 128 => {
            return Err(validation_error(
                "message_id",
                "Too big: expected string to have <= 128 characters",
            ))
        }
        Some(Value::String(_)) => {
            return Err(validation_error(
                "message_id",
                "Too small: expected string to have >= 1 characters",
            ))
        }
        Some(other) => {
            return Err(validation_error(
                "message_id",
                format!(
                    "Invalid input: expected string, received {}",
                    json_type_name(other)
                ),
            ))
        }
        None => {
            return Err(validation_error(
                "message_id",
                "Invalid input: expected string, received undefined",
            ))
        }
    };
    let owner = session.username.clone();
    let target_session = session_id.clone();
    let switched = run_write(&state, move |repo| {
        repo.switch_message_branch_for_user(&target_session, &owner, &message_id)
    })
    .await?;
    if !switched {
        return Err(ChatError::Detail {
            status: StatusCode::NOT_FOUND,
            detail: "Ramo ou sessão não encontrado.".to_owned(),
        });
    }
    let owner = session.username;
    let detail = run_read(&state, move |repo| {
        repo.get_chat_session_for_user(&session_id, &owner)
    })
    .await?;
    let updated = match detail {
        Some(detail) => detail.record.to_json(&detail.messages),
        None => Value::Null,
    };
    Ok(Json(serde_json::json!({ "switched": true, "session": updated })))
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

    struct Response {
        status: StatusCode,
        content_type: Option<String>,
        text: String,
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
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .map(|value| value.to_str().unwrap().to_owned());
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8(body.to_vec()).unwrap();
        let json = serde_json::from_str(&text).unwrap_or(Value::Null);
        Response {
            status,
            content_type,
            text,
            json,
        }
    }

    const CHAT_DDL: &[&str] = &[
        "CREATE TABLE chat_sessions (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL DEFAULT 'admin',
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
            session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            agent_role TEXT,
            parent_message_id TEXT,
            branch_index INTEGER NOT NULL DEFAULT 0,
            is_active_branch INTEGER NOT NULL DEFAULT 1,
            attachments_json TEXT NOT NULL DEFAULT '[]',
            telemetry_json TEXT,
            citations_json TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL
        )",
        "CREATE VIRTUAL TABLE chat_messages_fts USING fts5(
            session_id UNINDEXED, content, content='chat_messages', content_rowid='rowid', tokenize='unicode61'
        )",
        "CREATE TRIGGER chat_messages_ai AFTER INSERT ON chat_messages BEGIN
            INSERT INTO chat_messages_fts(rowid, session_id, content) VALUES (new.rowid, new.session_id, new.content);
        END",
    ];

    async fn chat_app() -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        let pool = builder.pool();
        for statement in CHAT_DDL {
            sqlx::query(statement).execute(pool).await.unwrap();
        }
        for statement in [
            "INSERT INTO chat_sessions (id, user_id, title, pinned, created_at, updated_at)
             VALUES ('s1', 'ana', 'Primeira', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            "INSERT INTO chat_sessions (id, user_id, title, pinned, created_at, updated_at)
             VALUES ('s2', 'ana', 'Fixada', 1, '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z')",
            "INSERT INTO chat_sessions (id, user_id, title, pinned, created_at, updated_at)
             VALUES ('s3', 'carla', 'Da Carla', 0, '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z')",
            "INSERT INTO chat_messages (id, session_id, role, content, parent_message_id, is_active_branch, created_at)
             VALUES ('m1', 's1', 'user', 'pergunta antiga', NULL, 1, '2026-01-01T00:00:01.000Z')",
            "INSERT INTO chat_messages (id, session_id, role, content, parent_message_id, is_active_branch, created_at)
             VALUES ('m2', 's1', 'assistant', 'resposta antiga', 'm1', 1, '2026-01-01T00:00:02.000Z')",
            "INSERT INTO chat_messages (id, session_id, role, content, parent_message_id, is_active_branch, created_at)
             VALUES ('m3', 's1', 'assistant', 'ramo inativo', 'm1', 0, '2026-01-01T00:00:03.000Z')",
            "INSERT INTO chat_messages (id, session_id, role, content, is_active_branch, created_at)
             VALUES ('m4', 's3', 'user', 'da carla', 1, '2026-01-02T00:00:01.000Z')",
        ] {
            sqlx::query(statement).execute(pool).await.unwrap();
        }
        let fixture = builder.finish().await;
        (
            AppState::new("4.4.0").with_storage(fixture.db.clone()),
            fixture,
        )
    }

    fn chat_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (std::sync::Arc<crate::writer::DomainWriter>, tempfile::TempDir) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "chat",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }

    #[tokio::test]
    async fn sem_sessao_responde_401_nas_leituras_e_escritas() {
        let (state, fixture) = chat_app().await;
        let (writer, _lease_dir) = chat_writer(fixture.db.path(), 500);
        let state = state.with_chat_writer(writer);
        for (method, uri) in [
            (Method::GET, "/api/v1/chat/sessions"),
            (Method::GET, "/api/v1/chat/sessions/s1"),
            (Method::GET, "/api/v1/chat/search?query=x"),
            (Method::GET, "/api/v1/chat/sessions/s1/export"),
            (Method::GET, "/api/v1/tasks"),
            (Method::PATCH, "/api/v1/chat/sessions/s1"),
            (Method::DELETE, "/api/v1/chat/sessions/s1"),
            (Method::POST, "/api/v1/chat/sessions/s1/fork"),
            (Method::POST, "/api/v1/chat/sessions/s1/branch"),
        ] {
            let response = send(state.clone(), method, uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none());
        }
    }

    #[tokio::test]
    async fn lista_sessoes_do_owner_com_a_ordem_do_express() {
        let (state, _fixture) = chat_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/chat/sessions",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let sessions = response.json.as_array().unwrap();
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0]["session_id"], "s2");
        assert_eq!(sessions[1]["first_prompt"], "resposta antiga");
        assert_eq!(sessions[1]["task_count"], 2);
        assert_eq!(sessions[1]["first_intent"], "standard");
    }

    #[tokio::test]
    async fn detalhe_com_tasks_do_header_e_404_de_outro_dono() {
        let (state, _fixture) = chat_app().await;
        let response = send(
            state.clone(),
            Method::GET,
            "/api/v1/chat/sessions/s1",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Chat-Tasks", r#"[{"task_id":"t1"}]"#),
            ],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["tasks"], json!([{"task_id": "t1"}]));
        assert_eq!(response.json["messages"].as_array().unwrap().len(), 2);
        assert_eq!(response.json["messages"][1]["branch_count"], 2);

        // Sessão inexistente e sem mensagens → resposta default.
        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/chat/sessions/nada",
            &[("x-calmon-session", SESSION), ("X-Calmon-Chat-Tasks", "[]")],
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::OK);
        assert_eq!(missing.json["title"], "Nova conversa");

        // Sessão de outro dono com mensagens → 404 {detail, code}.
        let other = send(
            state,
            Method::GET,
            "/api/v1/chat/sessions/s3",
            &[("x-calmon-session", SESSION), ("X-Calmon-Chat-Tasks", "[]")],
            None,
        )
        .await;
        assert_eq!(other.status, StatusCode::NOT_FOUND);
        assert_eq!(other.json["code"], "not_found");
        assert_eq!(other.json["detail"], "Sessão não encontrada.");
    }

    #[tokio::test]
    async fn export_markdown_e_404_texto_puro() {
        let (state, _fixture) = chat_app().await;
        let response = send(
            state.clone(),
            Method::GET,
            "/api/v1/chat/sessions/s1/export",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.content_type.as_deref(), Some("text/markdown; charset=utf-8"));
        assert!(response.text.contains("### Você"));

        let missing = send(
            state,
            Method::GET,
            "/api/v1/chat/sessions/s3/export",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.text, "Sessão não encontrada.");
    }

    #[tokio::test]
    async fn busca_do_owner_e_tasks_via_header() {
        let (state, _fixture) = chat_app().await;
        let found = send(
            state.clone(),
            Method::GET,
            "/api/v1/chat/search?query=resposta",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(found.status, StatusCode::OK);
        assert_eq!(found.json.as_array().unwrap().len(), 1);
        assert_eq!(found.json[0]["session_id"], "s1");

        let empty = send(
            state.clone(),
            Method::GET,
            "/api/v1/chat/search?query=",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(empty.json, json!([]));

        let tasks = send(
            state.clone(),
            Method::GET,
            "/api/v1/tasks",
            &[
                ("x-calmon-session", SESSION),
                (
                    "X-Calmon-Tasks-List",
                    r#"[{"task_id":"t1","user_prompt":"fazer","status":"completed"}]"#,
                ),
            ],
            None,
        )
        .await;
        assert_eq!(tasks.status, StatusCode::OK);
        assert_eq!(tasks.json[0]["id"], "t1");
        assert_eq!(tasks.json[0]["is_completed"], true);

        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/tasks",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::SERVICE_UNAVAILABLE);

        let invalid = send(
            state,
            Method::GET,
            "/api/v1/tasks",
            &[("x-calmon-session", SESSION), ("X-Calmon-Tasks-List", "{nao")],
            None,
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "invalid_tasks_header");
    }

    #[tokio::test]
    async fn escritas_nao_sao_expostas_sem_a_flag() {
        let (state, _fixture) = chat_app().await;
        let auth = [("x-calmon-session", SESSION)];
        for (method, uri, expected) in [
            (Method::PATCH, "/api/v1/chat/sessions/s1", StatusCode::METHOD_NOT_ALLOWED),
            (Method::DELETE, "/api/v1/chat/sessions/s1", StatusCode::METHOD_NOT_ALLOWED),
            (Method::POST, "/api/v1/chat/sessions/s1/fork", StatusCode::NOT_FOUND),
            (Method::POST, "/api/v1/chat/sessions/s1/branch", StatusCode::NOT_FOUND),
        ] {
            let response = send(state.clone(), method, uri, &auth, Some("{}")).await;
            assert_eq!(response.status, expected, "{uri}");
        }
    }

    #[tokio::test]
    async fn escritas_de_sessao_sob_lease() {
        let (state, fixture) = chat_app().await;
        let (writer, _lease_dir) = chat_writer(fixture.db.path(), 500);
        let state = state.with_chat_writer(writer);
        let auth = [("x-calmon-session", SESSION)];

        let patched = send(
            state.clone(),
            Method::PATCH,
            "/api/v1/chat/sessions/s1",
            &auth,
            Some(r#"{"title":"Renomeada","pinned":true}"#),
        )
        .await;
        assert_eq!(patched.status, StatusCode::OK);
        assert_eq!(patched.json["session"]["title"], "Renomeada");
        assert_eq!(patched.json["session"]["pinned"], true);

        let forked = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat/sessions/s1/fork",
            &auth,
            Some(r#"{"title":"Cópia","up_to_message_id":"m1"}"#),
        )
        .await;
        assert_eq!(forked.status, StatusCode::CREATED);
        assert_eq!(forked.json["session"]["copied_messages"], 1);
        let fork_id = forked.json["session"]["session_id"].as_str().unwrap().to_owned();

        let branched = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat/sessions/s1/branch",
            &auth,
            Some(r#"{"message_id":"m3"}"#),
        )
        .await;
        assert_eq!(branched.status, StatusCode::OK);
        assert_eq!(branched.json["switched"], true);
        assert_eq!(branched.json["session"]["messages"][1]["id"], "m3");

        let deleted = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/chat/sessions/{fork_id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted.status, StatusCode::OK);
        assert_eq!(deleted.json, json!({"deleted": true}));

        let missing = send(
            state.clone(),
            Method::DELETE,
            "/api/v1/chat/sessions/s3",
            &auth,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);

        let invalid = send(
            state,
            Method::POST,
            "/api/v1/chat/sessions/s1/branch",
            &auth,
            Some(r#"{"message_id":"x","extra":1}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(invalid.json["error"]["code"], "validation_error");
    }

    #[tokio::test]
    async fn segundo_escritor_e_recusado_pelo_lease() {
        let (state, fixture) = chat_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "chat",
            fixture.db.path(),
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(150),
        );
        let state = state.with_chat_writer(std::sync::Arc::new(writer));
        let held = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let response = send(
            state,
            Method::DELETE,
            "/api/v1/chat/sessions/s1",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }
}
