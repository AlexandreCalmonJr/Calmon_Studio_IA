// Domínio `chat` (server/routes/chatRouter.ts) — Lote O da Fase 4.
// ## Enumeração das 21 rotas
// | # | Rota | Auth | Estado / banco | Situação |
// |---|---|---|---|---|
// | 1 | `GET /chat/preflight` | `requireAuth` | cofre de provedores + conectividade/config do Node | **migrada** |
// | 2 | `POST /chat/compare` | `requireAuth` | IA (2 modelos) | **migrada** |
// | 3 | `GET /chat/sessions` | `requireAuth` | lê `chat_sessions`/`chat_messages` | **migrada** |
// | 4 | `GET /chat/sessions/:id` | `requireAuth` | lê o banco + `tasks` da memória | **migrada** |
// | 5 | `PATCH /chat/sessions/:id` | `requireAuth` | grava `chat_sessions` | **migrada sob flag** |
// | 6 | `DELETE /chat/sessions/:id` | `requireAuth` | grava `chat_sessions` | **migrada sob flag** |
// | 7 | `POST /chat/sessions/:id/fork` | `requireAuth` | copia sessão + mensagens | **migrada sob flag** |
// | 8 | `POST /chat/sessions/:id/branch` | `requireAuth` | troca o branch ativo | **migrada sob flag** |
// | 9 | `GET /chat/search` | `requireAuth` | FTS5 + fallback LIKE | **migrada** |
// | 10 | `GET /chat/sessions/:id/export` | `requireAuth` | lê o banco → Markdown | **migrada** |
// | 11 | `POST /chat` | `requireAuth` | IA + persistência do turno | **migrada sob flag** (`CALMON_RUST_ASSISTANT_LOOP`) |
// | 12 | `POST /chat/stream` | `requireAuth` | IA/SSE | **migrada sob flag** (`CALMON_RUST_ASSISTANT_LOOP`) |
// | 13 | `GET /chat/runs` | `requireAuth` | motor de runs duráveis | **migrada** |
// | 14 | `GET /chat/runs/stats` | `requireAuth` | idem | **migrada** |
// | 15 | `GET /chat/runs/:runId` | `requireAuth` | idem | **migrada** |
// | 16 | `POST /chat/runs/:runId/sandbox` | `requireAuth` | executa comando no sandbox | **migrada sob flag** |
// | 17 | `POST /chat/runs/:runId/resume` | `requireAuth` | IA + retomada | **migrada sob flag** |
// | 18 | `GET /chat/runs/:runId/artifacts/:artifactId/download` | `requireAuth` | artefato binário | **migrada** |
// | 19 | `GET /tasks` | `requireAuth` | `tasksList` do Node via header | **migrada** |
// | 20 | `DELETE /tasks/:id` | `requireAuth` | remove `app_tasks` sob lease, limitado ao dono da sessão | **migrada sob flag** |
// | 21 | `POST /tasks/purge` | `requireAuth` | memória + `app_tasks` | adiada; não há contrato de interface ativo |
// ## Fronteira
// As rotas migradas do `chatRouter.ts` estão no Axum. `POST /chat` e
// `POST /chat/stream` existem só com `CALMON_RUST_ASSISTANT_LOOP=1` e
// provedor OpenAI-compatible configurado. `GET /chat/preflight` responde com
// o que este processo conhece: Gemini/Ollama nativos são `false`, o runtime
// injetado decide `ready` e o cofre entra só como contagem informativa. As
// mutações de `tasks` respondem a partir da memória do Node (`deleted` =
// memória OU banco; `purged_count` = `max(mem, db)`), que o Axum não reproduz
// sem o estado.
// ## Diferenças declaradas do `/chat/stream`
// - A orquestração multiagente (`planMultiAgentExecution`,
//   `selectSecondaryAgents`), a detecção do agente invocado e o orçamento de
//   iterações vêm de `control_plane/orchestration.rs`: os agentes secundários
//   rodam antes da inferência principal e seus pareceres entram nas notas do
//   contexto. A geração de mídia (`resolveNaturalChatMedia`) e a busca web
//   (grounding do Gemini) seguem fora: dependem de provedores que o runtime
//   OpenAI-compatible não tem.
// - `provider` é `openai_compatible` e `execution_mode` é `CLOUD` por
//   contrato do provedor injetado; `sources`/`citations`/`reasoning` saem
//   vazios e `routing_note` descreve a execução no runtime Rust.
// - Os passos de ferramenta são gravados quando o evento do loop chega, com o
//   resumo disponível (`status`), pois o evento não carrega o texto final da
//   ferramenta.
// - A contenção cobre o Kill Switch Global (header interno
//   `X-Calmon-Kill-Switch`) e a cota/rate limit; quarentena/pausa por agente
//   depende do estado em memória do Node e permanece no Express nesta fase.
// ## Estado de tarefas
// `GET /chat/sessions/:id` e `GET /tasks` consultam `app_tasks` diretamente
// no SQLite. A consulta de sessão também valida o dono da sessão.
// ## Escrita
// Só com `CALMON_RUST_WRITES` contendo `chat`: lease → epoch → conexão
// gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Lease ocupado →
// 503 `writer_busy`; epoch antigo → 409 `stale_epoch`; coordenador → 503
// `writer_lease_error`; SQLite → 500.
use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, SessionUser,
};
use crate::control_plane::artifact_storage::LocalConfinedStorage;
use crate::control_plane::assistant_loop::{
    run_assistant_turn, AssistantEvent, AssistantLoopOptions,
};
use crate::control_plane::chat_guard::{
    check_chat_rate_and_quota, estimate_inference_telemetry, validate_multimodal_attachments,
    AttachmentsValidation, InferenceTelemetryInput,
};
use crate::control_plane::durable_runs as runs_engine;
use crate::control_plane::durable_runs::{ContinuationResult, RecordStepInput, SaveArtifactInput};
use crate::control_plane::redaction::redact_secrets;
use crate::control_plane::sandbox::{self, SandboxConfig, StdProcessRunner};
use crate::control_plane::turn_context::{
    build_turn_context, AgentMemoryRecord, AgentRoute, BrainMemory, BuildTurnContextInput,
    BuiltTurnContext, ContextSet, HistoryMessage, ProjectMemory, SkillRecord, TurnAgent,
    WorkspaceProject,
};
use crate::error::ApiError;
use crate::routes::control_plane::tool_context;
use crate::state::AppState;
use axum::extract::{Extension, Json, Path, RawQuery, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware;
use axum::response::sse::{Event, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use calmon_services::provider::{ChatMessage, ImageAttachment};
use calmon_storage::{
    js_len, js_slice, js_trim, map_tasks_list, AgentRunStep, ChatRepository, ChatSessionPatch,
    DurableRunsRepository, PersistChatTurnInput, RecordSandboxSessionInput, RecordUsageLedgerInput,
    StorageError, UpsertTaskRecordInput,
};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::convert::Infallible;
use std::path::{Path as FsPath, PathBuf};
use std::time::Instant;
use tokio::sync::mpsc;
pub fn router(state: AppState) -> Router<AppState> {
    let writes_enabled = state.chat_writer.is_some();
    let mut session_routes = Router::new()
        .route("/api/v1/chat/sessions", get(list_sessions))
        .route("/api/v1/chat/search", get(search))
        .route("/api/v1/chat/preflight", get(preflight))
        .route("/api/v1/chat/compare", post(compare_chat))
        .route("/api/v1/chat/sessions/{id}/export", get(export_session))
        .route("/api/v1/tasks", get(list_tasks))
        .route("/api/v1/chat/runs", get(list_runs))
        .route("/api/v1/chat/runs/stats", get(run_stats))
        .route("/api/v1/chat/runs/{run_id}", get(get_run))
        .route("/api/v1/chat/runs/{run_id}/sandbox", post(run_sandbox))
        .route("/api/v1/chat/runs/{run_id}/resume", post(resume_run))
        .route(
            "/api/v1/chat/runs/{run_id}/artifacts/{artifact_id}/download",
            get(download_artifact),
        );
    // O runtime é resolvido por usuário a partir do cofre criptografado;
    // as rotas não podem depender de uma chave global em variável de ambiente.
    session_routes = session_routes
        .route("/api/v1/chat/stream", post(chat_stream))
        .route("/api/v1/chat", post(chat_completion));
    let session_detail = if writes_enabled {
        get(get_session).patch(patch_session).delete(delete_session)
    } else {
        get(get_session)
    };
    session_routes = session_routes.route("/api/v1/chat/sessions/{id}", session_detail);
    if writes_enabled {
        session_routes = session_routes
            .route("/api/v1/chat/sessions/{id}/fork", post(fork_session))
            .route("/api/v1/chat/sessions/{id}/branch", post(branch_session))
            .route("/api/v1/tasks/{id}", axum::routing::delete(delete_task));
    }
    let session_routes = session_routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));
    Router::new().merge(session_routes)
}
// Erro local do domínio: o Express responde `{detail, code}`, 422 de validação
// do Zod e, no export, 404 em texto puro.
pub(crate) enum ChatError {
    Api(ApiError),
    Detail {
        status: StatusCode,
        detail: String,
    },
    /// `{detail, code}` com código explícito (contenção: `kill_switch_active`).
    Coded {
        status: StatusCode,
        detail: String,
        code: &'static str,
    },
    /// Corpo JSON arbitrário (429 de cota e 502 de inferência do `/chat`).
    Body {
        status: StatusCode,
        body: Value,
    },
    Validation {
        fields: BTreeMap<String, String>,
    },
    PlainText {
        status: StatusCode,
        body: String,
    },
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
            Self::Coded {
                status,
                detail,
                code,
            } => (
                status,
                Json(serde_json::json!({ "detail": detail, "code": code })),
            )
                .into_response(),
            Self::Body { status, body } => (status, Json(body)).into_response(),
            Self::PlainText { status, body } => (
                status,
                [(
                    axum::http::header::CONTENT_TYPE,
                    "text/plain; charset=utf-8",
                )],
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
        .ok_or_else(|| {
            ApiError::service_unavailable("Storage SQLite não configurado para chat.").into()
        })
}
fn storage_error(err: StorageError) -> ChatError {
    tracing::warn!(error = %err, "falha ao consultar o domínio chat no SQLite");
    ApiError::internal("Falha ao consultar os dados de chat.").into()
}
// Lê o banco read-only numa tarefa bloqueante (`rusqlite` é síncrono).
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
// Executa uma escrita sob lease (`spawn_blocking`: rusqlite é síncrono).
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
// Pares `chave=valor` decodificados na ordem original (`querystring` do Node).
pub(crate) fn parse_query(raw: Option<String>) -> Vec<(String, String)> {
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
// Valor só quando a chave aparece exatamente uma vez (array/objeto do Express
// não é string e é ignorado pelos filtros de sessão).
fn query_single<'a>(pairs: &'a [(String, String)], key: &str) -> Option<&'a str> {
    let mut matches = pairs.iter().filter(|(name, _)| name == key);
    let first = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    Some(first.1.as_str())
}
// `String(req.query[key] || '')`: uma ocorrência vira string; repetidas viram
// `a,b` (o `String(array)` do JS).
pub(crate) fn query_js_string(pairs: &[(String, String)], key: &str) -> String {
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
// ------------------------------------------------------------------ validação de corpo
// Valida o corpo como um objeto estrito no espírito do Zod (`parseBody`).
pub(crate) fn strict_object(
    body: &Value,
    allowed: &[&str],
) -> Result<Map<String, Value>, ChatError> {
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
pub(crate) fn validation_error(field: &str, message: impl Into<String>) -> ChatError {
    let mut fields = BTreeMap::new();
    fields.insert(field.to_owned(), message.into());
    ChatError::Validation { fields }
}
pub(crate) fn json_type_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}
pub(crate) fn optional_string(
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
            format!(
                "Invalid input: expected string, received {}",
                json_type_name(value)
            ),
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
    body.map(|Json(value)| value)
        .unwrap_or_else(|| Value::Object(Map::new()))
}
// ------------------------------------------------------------------ leituras
// 3. `GET /chat/sessions`.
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
// 4. `GET /chat/sessions/:id`.
async fn get_session(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(session_id): Path<String>,
) -> Result<Json<Value>, ChatError> {
    let owner = session.username;
    let (detail, has_messages, tasks) = run_read(&state, {
        let session_id = session_id.clone();
        let owner = owner.clone();
        move |repo| {
            let detail = repo.get_chat_session_for_user(&session_id, &owner)?;
            match detail {
                Some(detail) => {
                    let tasks = repo.list_task_payloads_for_session(&session_id, &owner, 100)?;
                    Ok((Some(detail), false, tasks))
                }
                None => {
                    let has_messages = repo.has_relational_messages(&session_id)?;
                    Ok((None, has_messages, Vec::new()))
                }
            }
        }
    })
    .await?;

    let Some(detail) = detail else {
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
// 9. `GET /chat/search?query=`.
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
// 10. `GET /chat/sessions/:id/export` (Markdown ou 404 texto puro).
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
            [(
                axum::http::header::CONTENT_TYPE,
                "text/markdown; charset=utf-8",
            )],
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
// 19. `GET /tasks`: projeção derivada diretamente do SQLite.
async fn list_tasks(State(state): State<AppState>) -> Result<Json<Value>, ChatError> {
    let tasks = run_read(&state, |repo| repo.list_task_payloads(250)).await?;
    Ok(Json(Value::Array(map_tasks_list(&tasks))))
}
// 20. `DELETE /tasks/:id`: remove somente tarefa vinculada a sessão do usuário.
async fn delete_task(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(task_id): Path<String>,
) -> Result<Json<Value>, ChatError> {
    let owner = session.username;
    let deleted = run_write(&state, move |repo| {
        repo.delete_task_for_user(&task_id, &owner)
    })
    .await?;
    Ok(Json(serde_json::json!({ "deleted": deleted })))
}
// ------------------------------------------------------------------ escritas
// 5. `PATCH /chat/sessions/:id`.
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
// 6. `DELETE /chat/sessions/:id`.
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
// 7. `POST /chat/sessions/:id/fork`.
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
        repo.fork_chat_session_for_user(&session_id, &owner, up_to.as_deref(), title.as_deref())
    })
    .await?;
    match forked {
        Some(forked) => Ok((
            StatusCode::CREATED,
            Json(serde_json::json!({ "session": forked })),
        )),
        None => Err(ChatError::Detail {
            status: StatusCode::NOT_FOUND,
            detail: "Sessão original não encontrada.".to_owned(),
        }),
    }
}
// 8. `POST /chat/sessions/:id/branch`.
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
    Ok(Json(
        serde_json::json!({ "switched": true, "session": updated }),
    ))
}
// ------------------------------------------------------------------ runs duráveis
// Lê as tabelas de runs em modo read-only (`DurableRunsRepository`).
async fn run_runs_read<T, F>(state: &AppState, op: F) -> Result<T, ChatError>
where
    T: Send + 'static,
    F: FnOnce(&DurableRunsRepository) -> Result<T, StorageError> + Send + 'static,
{
    let path = storage_path(state)?;
    tokio::task::spawn_blocking(move || {
        let repo = DurableRunsRepository::read_only(path)?;
        op(&repo)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura de runs falhou: {err}")))?
    .map_err(storage_error)
}
// Escreve nas tabelas de runs sob o lease do domínio `chat`.
async fn run_runs_write<T, F>(state: &AppState, op: F) -> Result<T, ChatError>
where
    T: Send + 'static,
    F: FnOnce(&DurableRunsRepository) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.chat_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de chat não configurado (CALMON_RUST_WRITES=chat).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = DurableRunsRepository::writable(db_path)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de runs falhou: {err}")))?
    .map_err(|err| ChatError::Api(err.into_api_error(domain)))
}
// Executa uma escrita arbitrária no caminho do banco sob o lease `chat`.
async fn run_lease_write<T, F>(state: &AppState, op: F) -> Result<T, ChatError>
where
    T: Send + 'static,
    F: FnOnce(&FsPath) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.chat_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de chat não configurado (CALMON_RUST_WRITES=chat).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || writer.with_lease(op))
        .await
        .map_err(|err| ApiError::internal(format!("Tarefa de escrita do chat falhou: {err}")))?
        .map_err(|err| ChatError::Api(err.into_api_error(domain)))
}
// Erro 503 antes de qualquer efeito quando não há escritor do chat.
fn require_chat_writer(state: &AppState) -> Result<(), ChatError> {
    if state.chat_writer.is_none() {
        return Err(ApiError::service_unavailable(
            "Escritor Rust de chat não configurado (CALMON_RUST_WRITES=chat).",
        )
        .into());
    }
    Ok(())
}
// Diretório de dados do Node (`SQLITE_DATA_DIR`): pai do `brain.db`.
fn data_dir(state: &AppState) -> Result<PathBuf, ChatError> {
    let path = storage_path(state)?;
    Ok(path
        .parent()
        .map(FsPath::to_path_buf)
        .unwrap_or_else(|| PathBuf::from(".")))
}
// Storage local confinado dos artefatos (`{dataDir}/artifacts`).
fn artifacts_storage(state: &AppState) -> Result<LocalConfinedStorage, ChatError> {
    LocalConfinedStorage::new(data_dir(state)?.join("artifacts")).map_err(storage_error)
}
// Tipo de contenção (`ContainmentKind` do `killSwitchGuard.ts`).
#[derive(Clone, Copy)]
pub(crate) enum ContainmentKind {
    ChatInference,
    AgentInference,
    Sandbox,
}
impl ContainmentKind {
    /// Rótulo em pt-BR da mensagem de contenção.
    fn label(self) -> &'static str {
        match self {
            Self::ChatInference => "inferência de chat",
            Self::AgentInference => "inferência de agente",
            Self::Sandbox => "execução no Sandbox",
        }
    }
}
const KILL_SWITCH_HEADER: &str = "x-calmon-kill-switch";
// `serverState.killSwitchActive` via header interno (`1`/`0`, ausente = false).
pub(crate) fn kill_switch(headers: &HeaderMap) -> Result<bool, ChatError> {
    match headers.get(KILL_SWITCH_HEADER) {
        None => Ok(false),
        Some(value) => match value.to_str() {
            Ok("1") => Ok(true),
            Ok("0") => Ok(false),
            _ => Err(ApiError::bad_request(
                "invalid_kill_switch_header",
                "Header X-Calmon-Kill-Switch deve ser \"1\" ou \"0\".",
            )
            .into()),
        },
    }
}
// `respondIfContained`: 423 `{detail, code}` quando o Kill Switch está ativo.
///
// Quarentena/pausa por agente depende do estado em memória do Node
// (`quarantinedAgents`, `agentsList`) e permanece no Express nesta fase.
pub(crate) fn contain(kind: ContainmentKind, headers: &HeaderMap) -> Result<(), ChatError> {
    if kill_switch(headers)? {
        return Err(ChatError::Coded {
            status: StatusCode::LOCKED,
            detail: format!("Kill Switch Global ativo: {} está contida.", kind.label()),
            code: "kill_switch_active",
        });
    }
    Ok(())
}
// `Number(text)` do JS para os valores de query string.
pub(crate) fn js_number(text: &str) -> f64 {
    let trimmed = js_trim(text);
    if trimmed.is_empty() {
        return 0.0;
    }
    if let Some(hex) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        return u64::from_str_radix(hex, 16)
            .map(|value| value as f64)
            .unwrap_or(f64::NAN);
    }
    match trimmed {
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ => trimmed.parse::<f64>().unwrap_or(f64::NAN),
    }
}
// `Math.max(1, Math.min(200, Number(limit || 40)))` do repositório Node.
fn normalize_runs_limit(raw: &str) -> i64 {
    // `req.query.limit || 25` (string vazia é falsy).
    let number = if raw.is_empty() { 25.0 } else { js_number(raw) };
    // `options.limit || 40` (0 e NaN são falsy).
    let number = if number == 0.0 || number.is_nan() {
        40.0
    } else {
        number
    };
    number.max(1.0).min(200.0) as i64
}
// `String.prototype.replace(/[^a-zA-Z0-9._-]/g,'_').slice(0,80) || 'artifact.txt'`.
///
// A regex do Node (sem flag `u`) percorre unidades UTF-16: um caractere fora
// do BMP vira dois `_`. O corte em 80 também é por unidades UTF-16.
fn safe_artifact_filename(title: &str) -> String {
    let mut cleaned = String::new();
    for character in title.chars() {
        if character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-') {
            cleaned.push(character);
        } else {
            for _ in 0..character.len_utf16() {
                cleaned.push('_');
            }
        }
    }
    let sliced = js_slice(&cleaned, 80);
    if sliced.is_empty() {
        "artifact.txt".to_owned()
    } else {
        sliced
    }
}
// `z.string().trim().min(1).max(N)` obrigatório.
pub(crate) fn required_trimmed_string(
    object: &Map<String, Value>,
    key: &str,
    max_units: usize,
) -> Result<String, ChatError> {
    match object.get(key) {
        None => Err(validation_error(
            key,
            "Invalid input: expected string, received undefined",
        )),
        Some(Value::String(text)) => {
            let trimmed = js_trim(text);
            if trimmed.is_empty() {
                return Err(validation_error(
                    key,
                    "Too small: expected string to have >= 1 characters",
                ));
            }
            if js_len(trimmed) > max_units {
                return Err(validation_error(
                    key,
                    format!("Too big: expected string to have <= {max_units} characters"),
                ));
            }
            Ok(trimmed.to_owned())
        }
        Some(other) => Err(validation_error(
            key,
            format!(
                "Invalid input: expected string, received {}",
                json_type_name(other)
            ),
        )),
    }
}
// `z.array(z.string().max(item_max)).max(max_items).optional()`.
fn optional_string_array(
    object: &Map<String, Value>,
    key: &str,
    item_max: usize,
    max_items: usize,
) -> Result<Vec<String>, ChatError> {
    match object.get(key) {
        None => Ok(Vec::new()),
        Some(Value::Array(items)) => {
            let mut out = Vec::with_capacity(items.len());
            for (index, item) in items.iter().enumerate() {
                match item {
                    Value::String(text) if js_len(text) <= item_max => out.push(text.clone()),
                    Value::String(_) => {
                        return Err(validation_error(
                            &format!("{key}.{index}"),
                            format!("Too big: expected string to have <= {item_max} characters"),
                        ))
                    }
                    other => {
                        return Err(validation_error(
                            &format!("{key}.{index}"),
                            format!(
                                "Invalid input: expected string, received {}",
                                json_type_name(other)
                            ),
                        ))
                    }
                }
            }
            if items.len() > max_items {
                return Err(validation_error(
                    key,
                    format!("Too big: expected array to have <= {max_items} items"),
                ));
            }
            Ok(out)
        }
        Some(other) => Err(validation_error(
            key,
            format!(
                "Invalid input: expected array, received {}",
                json_type_name(other)
            ),
        )),
    }
}
// `z.number().int().min(min).max(max).optional()`.
fn optional_int_in_range(
    object: &Map<String, Value>,
    key: &str,
    min: i64,
    max: i64,
) -> Result<Option<i64>, ChatError> {
    let Some(value) = object.get(key) else {
        return Ok(None);
    };
    let Some(number) = value.as_f64() else {
        return Err(validation_error(
            key,
            format!(
                "Invalid input: expected number, received {}",
                json_type_name(value)
            ),
        ));
    };
    if !number.is_finite() || number.fract() != 0.0 {
        return Err(validation_error(
            key,
            "Invalid input: expected int, received number",
        ));
    }
    let number = number as i64;
    if number < min {
        return Err(validation_error(
            key,
            format!("Too small: expected number to be >={min}"),
        ));
    }
    if number > max {
        return Err(validation_error(
            key,
            format!("Too big: expected number to be <={max}"),
        ));
    }
    Ok(Some(number))
}
// 13. `GET /chat/runs`.
async fn list_runs(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    RawQuery(query): RawQuery,
) -> Result<Json<Value>, ChatError> {
    let pairs = parse_query(query);
    let session_id = query_single(&pairs, "session_id")
        .map(js_trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);
    let limit = normalize_runs_limit(&query_js_string(&pairs, "limit"));
    let owner = session.username;
    let runs = run_runs_read(&state, {
        let owner = owner.clone();
        let session_id = session_id.clone();
        move |repo| runs_engine::list_runs(repo, &owner, session_id.as_deref(), limit)
    })
    .await?;
    let recoverable = run_runs_read(&state, move |repo| {
        repo.count_recoverable_agent_runs(Some(&owner))
    })
    .await?;
    Ok(Json(serde_json::json!({
        "runs": runs,
        "recoverable_count": recoverable,
    })))
}
// 14. `GET /chat/runs/stats` (`computeRunObservabilityStats` + drivers).
async fn run_stats(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, ChatError> {
    let owner = session.username;
    let stats = run_runs_read(&state, move |repo| {
        let runs = repo.list_agent_runs(Some(&owner), None, Some(100))?;
        let mut completed = 0_i64;
        let mut failed = 0_i64;
        let mut total_steps = 0_i64;
        let mut total_step_ms = 0_i64;
        let mut sandbox_steps = 0_i64;
        let mut mcp_steps = 0_i64;
        let mut artifacts_count = 0_i64;
        for run in &runs {
            if run.status == "completed" {
                completed += 1;
            }
            if run.status == "failed" {
                failed += 1;
            }
            let steps = repo.list_agent_run_steps(&run.id)?;
            total_steps += steps.len() as i64;
            for step in &steps {
                total_step_ms += step.duration_ms;
                match step.kind.as_str() {
                    "sandbox" => sandbox_steps += 1,
                    "mcp" => mcp_steps += 1,
                    _ => {}
                }
            }
            artifacts_count += repo.list_run_artifacts(&run.id, Some(&owner))?.len() as i64;
        }
        let recoverable = repo.count_recoverable_agent_runs(Some(&owner))?;
        let avg_step_ms = if total_steps > 0 {
            (total_step_ms as f64 / total_steps as f64).round() as i64
        } else {
            0
        };
        Ok((
            runs.len() as i64,
            completed,
            failed,
            recoverable,
            sandbox_steps,
            mcp_steps,
            artifacts_count,
            avg_step_ms,
        ))
    })
    .await?;
    let sandbox_driver = SandboxConfig::new(&data_dir(&state)?).driver;
    let queue_driver = if std::env::var("REDIS_URL")
        .map(|value| !value.trim().is_empty())
        .unwrap_or(false)
    {
        "redis_distributed"
    } else {
        "sqlite_durable"
    };
    let (total_runs, completed, failed, recoverable, sandbox_steps, mcp_steps, artifacts, avg) =
        stats;
    let mut out = Map::new();
    out.insert("total_runs".to_owned(), Value::from(total_runs));
    out.insert("completed_runs".to_owned(), Value::from(completed));
    out.insert("failed_runs".to_owned(), Value::from(failed));
    out.insert("recoverable_runs".to_owned(), Value::from(recoverable));
    out.insert("sandbox_steps".to_owned(), Value::from(sandbox_steps));
    out.insert("mcp_steps".to_owned(), Value::from(mcp_steps));
    out.insert("artifacts_count".to_owned(), Value::from(artifacts));
    out.insert("avg_step_ms".to_owned(), Value::from(avg));
    out.insert(
        "sandbox_driver".to_owned(),
        Value::String(sandbox_driver.as_str().to_owned()),
    );
    out.insert(
        "storage_driver".to_owned(),
        Value::String("local_confined".to_owned()),
    );
    out.insert(
        "queue_driver".to_owned(),
        Value::String(queue_driver.to_owned()),
    );
    Ok(Json(Value::Object(out)))
}
// 15. `GET /chat/runs/:runId`.
async fn get_run(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(run_id): Path<String>,
) -> Result<Json<Value>, ChatError> {
    let owner = session.username;
    let detail = run_runs_read(&state, move |repo| {
        runs_engine::get_run_detail(repo, &run_id, &owner)
    })
    .await?;
    match detail {
        Some(detail) => Ok(Json(serde_json::to_value(detail).map_err(|err| {
            ApiError::internal(format!("Detalhe do run inválido: {err}"))
        })?)),
        None => Err(ChatError::Detail {
            status: StatusCode::NOT_FOUND,
            detail: "Execução não encontrada ou sem permissão de acesso.".to_owned(),
        }),
    }
}
// 16. `POST /chat/runs/:runId/sandbox`.
async fn run_sandbox(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(run_id): Path<String>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, ChatError> {
    contain(ContainmentKind::Sandbox, &headers)?;
    let body = body_object(body);
    let object = strict_object(&body, &["command", "args"])?;
    let command = required_trimmed_string(&object, "command", 128)?;
    let args = optional_string_array(&object, "args", 512, 32)?;
    require_chat_writer(&state)?;
    let owner = session.username;
    let existing = run_runs_read(&state, {
        let run_id = run_id.clone();
        let owner = owner.clone();
        move |repo| runs_engine::get_run_detail(repo, &run_id, &owner)
    })
    .await?
    .ok_or_else(|| ChatError::Detail {
        status: StatusCode::NOT_FOUND,
        detail: "Execução não encontrada ou sem permissão de acesso.".to_owned(),
    })?;
    let config = SandboxConfig::new(&data_dir(&state)?);
    let exec_owner = owner.clone();
    let execution = tokio::task::spawn_blocking(move || {
        sandbox::execute_command(
            &StdProcessRunner,
            &config,
            &exec_owner,
            &command,
            &args,
            None,
        )
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa do sandbox falhou: {err}")))?
    .map_err(|err| ApiError::internal(format!("Sandbox indisponível: {err}")))?;
    let display_cmd = execution.session.command.clone();
    let chosen_output = if !execution.session.stdout_excerpt.is_empty() {
        execution.session.stdout_excerpt.clone()
    } else if !execution.session.stderr_excerpt.is_empty() {
        execution.session.stderr_excerpt.clone()
    } else if let Some(reason) = &execution.reason {
        reason.clone()
    } else {
        "(sem saída)".to_owned()
    };
    let output_text = js_trim(&chosen_output).to_owned();
    let allowed = execution.allowed;
    let reason = execution.reason.clone();
    let draft = execution.session;
    let step_index = existing.steps.len() as i64;
    let write_run_id = run_id.clone();
    let write_owner = owner.clone();
    let (session_record, step_record) = run_runs_write(&state, move |repo| {
        let session_record = repo.record_sandbox_session(RecordSandboxSessionInput {
            id: None,
            user_id: write_owner,
            run_id: Some(write_run_id.clone()),
            driver: draft.driver.clone(),
            command: draft.command.clone(),
            cwd: draft.cwd.clone(),
            status: draft.status.clone(),
            exit_code: draft.exit_code,
            stdout_excerpt: draft.stdout_excerpt.clone(),
            stderr_excerpt: draft.stderr_excerpt.clone(),
            duration_ms: draft.duration_ms,
        })?;
        let step_status = if allowed && session_record.status == "completed" {
            "completed"
        } else {
            "failed"
        };
        let step = runs_engine::record_step(
            repo,
            RecordStepInput {
                run_id: write_run_id.clone(),
                step_index,
                kind: "sandbox".to_owned(),
                title: format!("Sandbox · {}", js_slice(&display_cmd, 48)),
                status: Some(step_status.to_owned()),
                duration_ms: Some(session_record.duration_ms),
                input_summary: Some(format!("Terminal do Workspace ({})", session_record.driver)),
                output_summary: Some(js_slice(&output_text, 360)),
                checkpoint_payload: Some(serde_json::json!({
                    "tool_kind": "sandbox",
                    "driver": &session_record.driver,
                    "command": &display_cmd,
                    "allowed": allowed,
                    "exit_code": session_record.exit_code,
                    "stdout_excerpt": js_slice(&session_record.stdout_excerpt, 1800),
                    "stderr_excerpt": js_slice(&session_record.stderr_excerpt, 900),
                    "sandbox_session_id": &session_record.id,
                })),
            },
        )?;
        Ok((session_record, step))
    })
    .await?;
    let detail = run_runs_read(&state, {
        let run_id = run_id.clone();
        let owner = owner.clone();
        move |repo| runs_engine::get_run_detail(repo, &run_id, &owner)
    })
    .await?;
    let mut out = Map::new();
    out.insert("allowed".to_owned(), Value::Bool(allowed));
    if let Some(reason) = reason {
        out.insert("reason".to_owned(), Value::String(reason));
    }
    out.insert(
        "session".to_owned(),
        serde_json::to_value(session_record)
            .map_err(|err| ApiError::internal(format!("Sessão de sandbox inválida: {err}")))?,
    );
    out.insert(
        "step".to_owned(),
        serde_json::to_value(step_record)
            .map_err(|err| ApiError::internal(format!("Passo do sandbox inválido: {err}")))?,
    );
    out.insert(
        "detail".to_owned(),
        serde_json::to_value(detail)
            .map_err(|err| ApiError::internal(format!("Detalhe do run inválido: {err}")))?,
    );
    Ok(Json(Value::Object(out)))
}
// 17. `POST /chat/runs/:runId/resume`.
async fn resume_run(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(run_id): Path<String>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, ChatError> {
    contain(ContainmentKind::AgentInference, &headers)?;
    let body = body_object(body);
    let object = strict_object(&body, &["from_step_index"])?;
    let from_step_index = optional_int_in_range(&object, "from_step_index", 0, 500)?;
    require_chat_writer(&state)?;
    let owner = session.username.clone();
    let preparation = run_runs_write(&state, {
        let run_id = run_id.clone();
        let owner = owner.clone();
        move |repo| runs_engine::prepare_resume(repo, &run_id, &owner, from_step_index, true)
    })
    .await?
    .ok_or_else(|| ChatError::Detail {
        status: StatusCode::NOT_FOUND,
        detail: "Execução não encontrada para retomada.".to_owned(),
    })?;
    // A conclusão roda numa tarefa própria: se o cliente cair, o run continua
    // (o handler do Node não é cancelado pelo socket fechado).
    let task_state = state.clone();
    let task = tokio::spawn(async move {
        let started = Instant::now();
        let runtime = crate::routes::models::resolve_chat_runtime(
            &task_state,
            &session.username,
            Some(&preparation.run.model_used),
            Some(preparation.run.agent_role.as_str()),
            false,
        )
        .await;
        let continuation = match runtime {
            None => ContinuationResult {
                output: runs_engine::local_replay_output(
                    &preparation.run,
                    preparation.resume_target,
                    preparation.prior_steps.len(),
                ),
                model_used: Some("checkpoint_local_replay".to_owned()),
                execution_mode: Some("LOCAL".to_owned()),
                error: None,
                duration_ms: 0,
                artifact: None,
            },
            Some(runtime) => {
                let prompt = runs_engine::continuation_prompt(
                    &preparation.run,
                    preparation.resume_target,
                    &preparation.prior_steps,
                );
                let system = runs_engine::continuation_system_instruction(&preparation.run);
                let model = crate::control_plane::assistant_loop::runtime_model_for(
                    &preparation.run.model_used,
                    &runtime.model,
                );
                let exclude: Vec<String> = task_state
                    .gateway
                    .registry()
                    .ids()
                    .map(str::to_owned)
                    .collect();
                let ctx = tool_context(
                    task_state.gateway.as_ref(),
                    &session,
                    None,
                    Some(preparation.run.session_id.clone()),
                    None,
                );
                let history: Vec<ChatMessage> = Vec::new();
                let fallback_clients = runtime.fallback_clients.clone();
                let options = AssistantLoopOptions {
                    model: Some(model.clone()),
                    max_steps: 1,
                    exclude,
                    system_extra: Some(system),
                    fallback_clients,
                    ..AssistantLoopOptions::default()
                };
                match run_assistant_turn(
                    &runtime.client,
                    task_state.gateway.clone(),
                    ctx,
                    &prompt,
                    &history,
                    &options,
                    None,
                )
                .await
                {
                    Ok(turn) => ContinuationResult {
                        output: if turn.text.is_empty() {
                            "Retomada concluída.".to_owned()
                        } else {
                            turn.text
                        },
                        model_used: Some(model),
                        // O provedor OpenAI-compatible configurado é tratado
                        // como nuvem; o motor híbrido do Node decide LOCAL/CLOUD.
                        execution_mode: Some("CLOUD".to_owned()),
                        error: None,
                        duration_ms: 0,
                        artifact: None,
                    },
                    Err(err) => ContinuationResult {
                        output: runs_engine::local_fallback_output(
                            preparation.resume_target,
                            preparation.prior_steps.len(),
                            &err.to_string(),
                        ),
                        model_used: Some("checkpoint_local_fallback".to_owned()),
                        execution_mode: Some("LOCAL".to_owned()),
                        error: None,
                        duration_ms: 0,
                        artifact: None,
                    },
                }
            }
        };
        let mut continuation = continuation;
        continuation.duration_ms = (started.elapsed().as_millis() as i64).max(1);
        let storage = artifacts_storage(&task_state)?;
        run_runs_write(&task_state, move |repo| {
            runs_engine::finish_resume(repo, &storage, preparation, continuation)
        })
        .await
    });
    let detail = task
        .await
        .map_err(|err| ApiError::internal(format!("Retomada interrompida: {err}")))??;
    Ok(Json(serde_json::to_value(detail).map_err(|err| {
        ApiError::internal(format!("Detalhe do run inválido: {err}"))
    })?))
}
// 18. `GET /chat/runs/:runId/artifacts/:artifactId/download`.
async fn download_artifact(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path((run_id, artifact_id)): Path<(String, String)>,
) -> Result<Response, ChatError> {
    let owner = session.username;
    let detail = run_runs_read(&state, move |repo| {
        runs_engine::get_run_detail(repo, &run_id, &owner)
    })
    .await?
    .ok_or_else(|| ChatError::Detail {
        status: StatusCode::NOT_FOUND,
        detail: "Execução não encontrada.".to_owned(),
    })?;
    let artifact = detail
        .artifacts
        .into_iter()
        .find(|artifact| artifact.id == artifact_id)
        .ok_or_else(|| ChatError::Detail {
            status: StatusCode::NOT_FOUND,
            detail: "Artefato não encontrado nesta execução.".to_owned(),
        })?;
    let storage = artifacts_storage(&state)?;
    let storage_key = artifact.storage_key.clone();
    let content = tokio::task::spawn_blocking(move || storage.get_object(&storage_key))
        .await
        .map_err(|err| ApiError::internal(format!("Tarefa de leitura do artefato falhou: {err}")))?
        .map_err(|_| ChatError::Detail {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            detail: "Falha ao ler artefato do storage.".to_owned(),
        })?
        .ok_or_else(|| ChatError::Detail {
            status: StatusCode::NOT_FOUND,
            detail: "Objeto não encontrado no storage.".to_owned(),
        })?;
    let filename = safe_artifact_filename(&artifact.title);
    let mime = if artifact.mime_type.is_empty() {
        "application/octet-stream".to_owned()
    } else {
        artifact.mime_type.clone()
    };
    let mut response = Response::new(axum::body::Body::from(content));
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(&mime)
            .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream")),
    );
    response.headers_mut().insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&format!("attachment; filename=\"{filename}\""))
            .unwrap_or_else(|_| HeaderValue::from_static("attachment")),
    );
    Ok(response)
}
// ------------------------------------------------------------------ stream do chat
// Entrada validada do `POST /chat/stream` (`ChatStreamSchema` + defaults do router).
#[derive(Debug, Clone)]
struct ChatStreamInput {
    prompt: String,
    session_id: String,
    project_id: Option<String>,
    studio_project_id: Option<String>,
    parent_message_id: Option<String>,
    session_settings: Map<String, Value>,
    model: Option<String>,
    /// Aceito pelo schema; a busca web do Node ainda não tem ferramenta no Rust.
    #[allow(dead_code)]
    enable_web_search: Option<bool>,
    enable_tools: Option<bool>,
    attachments: Value,
    assistant_name: Option<String>,
}
// `z.boolean().optional()`.
fn optional_bool(object: &Map<String, Value>, key: &str) -> Result<Option<bool>, ChatError> {
    match object.get(key) {
        None => Ok(None),
        Some(Value::Bool(value)) => Ok(Some(*value)),
        Some(other) => Err(validation_error(
            key,
            format!(
                "Invalid input: expected boolean, received {}",
                json_type_name(other)
            ),
        )),
    }
}
// Valida o corpo estrito do `ChatStreamSchema` e aplica os defaults do router.
fn validate_chat_stream_body(body: &Value, now_ms: i64) -> Result<ChatStreamInput, ChatError> {
    let object = strict_object(
        body,
        &[
            "prompt",
            "session_id",
            "project_id",
            "studio_project_id",
            "parent_message_id",
            "session_settings",
            "model",
            "enable_web_search",
            "enable_tools",
            "attachments",
            "assistant_name",
        ],
    )?;
    let prompt = required_trimmed_string(&object, "prompt", 32_000)?;
    let session_id = optional_string(&object, "session_id", 128, false)?
        .flatten()
        .unwrap_or_else(|| format!("sess_{now_ms}"));
    // `project_id || undefined` (string vazia e null caem em undefined).
    let project_id = optional_string(&object, "project_id", 128, true)?
        .flatten()
        .filter(|value| !value.is_empty());
    let studio_project_id = optional_string(&object, "studio_project_id", 128, true)?
        .flatten()
        .filter(|value| !value.is_empty());
    // `parent_message_id ?? null`.
    let parent_message_id = optional_string(&object, "parent_message_id", 128, true)?.flatten();
    let session_settings = match object.get("session_settings") {
        None => Map::new(),
        Some(Value::Object(map)) => map.clone(),
        Some(other) => {
            return Err(validation_error(
                "session_settings",
                format!(
                    "Invalid input: expected record, received {}",
                    json_type_name(other)
                ),
            ))
        }
    };
    let model = optional_string(&object, "model", 128, false)?.flatten();
    let enable_web_search = optional_bool(&object, "enable_web_search")?;
    let enable_tools = optional_bool(&object, "enable_tools")?;
    let attachments = match object.get("attachments") {
        None => Value::Null,
        Some(Value::Array(items)) if items.len() <= 10 => Value::Array(items.clone()),
        Some(Value::Array(_)) => {
            return Err(validation_error(
                "attachments",
                "Too big: expected array to have <= 10 items",
            ))
        }
        Some(other) => {
            return Err(validation_error(
                "attachments",
                format!(
                    "Invalid input: expected array, received {}",
                    json_type_name(other)
                ),
            ))
        }
    };
    let assistant_name = optional_string(&object, "assistant_name", 80, false)?.flatten();
    Ok(ChatStreamInput {
        prompt,
        session_id,
        project_id,
        studio_project_id,
        parent_message_id,
        session_settings,
        model,
        enable_web_search,
        enable_tools,
        attachments,
        assistant_name,
    })
}
// Estado do Node carregado de `app_state_snapshots` para montar o contexto.
#[derive(Debug, Default)]
pub(crate) struct TurnSnapshots {
    pub(crate) agents: Vec<TurnAgent>,
    pub(crate) agent_memories: BTreeMap<String, Vec<AgentMemoryRecord>>,
    pub(crate) brain_memories: Vec<BrainMemory>,
    pub(crate) context_sets: Vec<ContextSet>,
    pub(crate) workspace_projects: Vec<WorkspaceProject>,
    pub(crate) project_memories: BTreeMap<String, Vec<ProjectMemory>>,
    pub(crate) skills_list: Vec<SkillRecord>,
    pub(crate) agent_routes: Vec<AgentRoute>,
    pub(crate) workspace_project_name: Option<String>,
}
fn load_or_default<T: serde::de::DeserializeOwned + Default>(
    repo: &calmon_storage::AgentsRepository,
    namespace: &str,
) -> T {
    repo.load_namespace::<T>(namespace)
        .ok()
        .flatten()
        .unwrap_or_default()
}
// Lê os snapshots usados pelo `buildTurnContext` (o que existir; o resto fica vazio).
pub(crate) fn load_turn_snapshots(
    path: &FsPath,
    project_id: Option<String>,
) -> Result<TurnSnapshots, StorageError> {
    let repo = calmon_storage::AgentsRepository::read_only(path)?;
    let workspace_raw: Value = load_or_default(&repo, calmon_storage::WORKSPACE_PROJECTS_NAMESPACE);
    let workspace_project_name = project_id.as_deref().and_then(|wanted| {
        workspace_raw
            .as_array()
            .and_then(|items| {
                items
                    .iter()
                    .find(|item| item.get("id").and_then(Value::as_str) == Some(wanted))
            })
            .and_then(|item| item.get("name").and_then(Value::as_str))
            .map(str::to_owned)
    });
    Ok(TurnSnapshots {
        agents: load_or_default(&repo, calmon_storage::AGENTS_LIST_NAMESPACE),
        agent_memories: load_or_default(&repo, calmon_storage::AGENT_MEMORIES_NAMESPACE),
        brain_memories: load_or_default(&repo, calmon_storage::BRAIN_MEMORIES_NAMESPACE),
        context_sets: load_or_default(&repo, calmon_storage::CONTEXT_SETS_NAMESPACE),
        workspace_projects: serde_json::from_value(workspace_raw).unwrap_or_default(),
        project_memories: load_or_default(&repo, calmon_storage::PROJECT_MEMORIES_NAMESPACE),
        // `persistStateNamespace('skills_list', serverState.skillsList)`.
        skills_list: load_or_default(&repo, "skills_list"),
        agent_routes: load_or_default(&repo, calmon_storage::AGENT_ROUTES_NAMESPACE),
        workspace_project_name,
    })
}
// Contexto já resolvido antes de abrir o SSE.
struct PreparedChatStream {
    input: ChatStreamInput,
    attachments: AttachmentsValidation,
    turn: BuiltTurnContext,
    /// Entrada que gerou o turno (reusada para reconstruí-lo com as notas da equipe).
    turn_input: BuildTurnContextInput,
    /// Plano multiagente resolvido.
    plan: crate::control_plane::orchestration::MultiAgentPlan,
    /// Papéis do primário + agentes invocados, sem repetição.
    selected_agents: Vec<String>,
    model: String,
    requested_model: String,
    assistant_name: String,
    workspace_project_name: Option<String>,
    brain_memories_count: usize,
    existing_session: Option<calmon_storage::ChatSessionDetail>,
    merged_settings: Map<String, Value>,
}
/// Aplica a configuração explícita de orquestração salva em `session_settings`.
/// Sem a chave (ou com `enabled: false`), mantém o plano automático por menções.
fn apply_orchestration_settings(
    plan: &mut crate::control_plane::orchestration::MultiAgentPlan,
    agents: &[crate::control_plane::turn_context::TurnAgent],
    active_agent: Option<&crate::control_plane::orchestration::OrchestratorAgentRef>,
    assistant_name: &str,
    settings: &Map<String, Value>,
) {
    use crate::control_plane::orchestration::{
        is_master_agent_role, resolve_master_agent, OrchestrationMode, OrchestratorAgentRef,
    };
    let Some(config) = settings.get("orchestration").and_then(Value::as_object) else {
        return;
    };
    if !config
        .get("enabled")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return;
    }
    let requested_roles: Vec<String> = config
        .get("agents")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|role| !role.is_empty() && !is_master_agent_role(Some(role)))
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let primary = active_agent
        .cloned()
        .unwrap_or_else(|| resolve_master_agent(agents, assistant_name));
    let mut invoked = vec![primary.clone()];
    for role in requested_roles.iter() {
        if role == &primary.role {
            continue;
        }
        let Some(agent) = agents.iter().find(|agent| &agent.role == role) else {
            continue;
        };
        if invoked.iter().any(|item| item.role == agent.role) {
            continue;
        }
        invoked.push(OrchestratorAgentRef::from_turn_agent(agent));
    }
    if invoked.len() < 2 {
        return;
    }
    let mode = match config
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("sequential")
    {
        "parallel" => OrchestrationMode::Parallel,
        "roundtable" => OrchestrationMode::Roundtable,
        "deep_research" => OrchestrationMode::DeepResearch,
        _ => OrchestrationMode::Sequential,
    };
    let names_list = invoked
        .iter()
        .map(OrchestratorAgentRef::display_name)
        .collect::<Vec<_>>()
        .join(", ");
    let mut steps: Vec<String> = Vec::new();
    match mode {
        OrchestrationMode::Roundtable => {
            steps.push(format!(
                "{assistant_name} convocou Mesa Redonda com: {names_list}"
            ));
            for (index, agent) in invoked.iter().enumerate() {
                steps.push(format!(
                    "Rodada {}: parecer especializado de {}",
                    index + 1,
                    agent.display_name()
                ));
            }
            steps.push(format!(
                "Veredito consolidado por {assistant_name} e registro no Segundo Cérebro"
            ));
        }
        OrchestrationMode::DeepResearch => {
            steps.push("Decomposição da pesquisa em 3 frentes investigativas".to_owned());
            steps.push(format!(
                "Varredura web verificada com citações ({names_list})"
            ));
            steps.push("Síntese estruturada e destilação automática no Segundo Cérebro".to_owned());
        }
        OrchestrationMode::Parallel | OrchestrationMode::Sequential => {
            steps.push(if mode == OrchestrationMode::Parallel {
                format!("Execução paralela acionada por {assistant_name}: {names_list}")
            } else {
                format!("Encadeamento sequencial coordenado por {assistant_name}: {names_list}")
            });
            for (index, agent) in invoked.iter().enumerate() {
                steps.push(format!(
                    "Etapa {}: {} ({})",
                    index + 1,
                    agent.display_name(),
                    agent.name
                ));
            }
        }
        OrchestrationMode::Single => {}
    }
    let summary = match mode {
        OrchestrationMode::Roundtable => format!("Mesa Redonda ({} especialistas)", invoked.len()),
        OrchestrationMode::DeepResearch => "Deep Research multi-etapas com fontes".to_owned(),
        OrchestrationMode::Parallel => format!("Multi-Orquestração Paralela ({names_list})"),
        _ => format!("Multi-Orquestração Sequencial ({names_list})"),
    };
    plan.mode = mode;
    plan.invoked_agents = invoked;
    plan.steps = steps;
    plan.summary = summary;
    if mode == OrchestrationMode::DeepResearch
        || plan
            .invoked_agents
            .iter()
            .any(|agent| agent.role == "research_analyst")
    {
        plan.enable_web_search = true;
    }
}

// Lê sessão/histórico/snapshots e monta o contexto do turno (como o Node antes do SSE).
async fn prepare_chat_stream(
    state: &AppState,
    session: &SessionUser,
    input: &ChatStreamInput,
    attachments: AttachmentsValidation,
) -> Result<PreparedChatStream, ChatError> {
    let owner = session.username.clone();
    let session_id = input.session_id.clone();
    let existing_session = run_read(state, {
        let owner = owner.clone();
        let session_id = session_id.clone();
        move |repo| repo.get_chat_session_for_user(&session_id, &owner)
    })
    .await?;
    let mut merged_settings = existing_session
        .as_ref()
        .map(|detail| detail.record.settings.clone())
        .and_then(|settings| settings.as_object().cloned())
        .unwrap_or_default();
    for (key, value) in &input.session_settings {
        merged_settings.insert(key.clone(), value.clone());
    }
    let history_messages: Vec<HistoryMessage> = existing_session
        .as_ref()
        .map(|detail| {
            detail
                .messages
                .iter()
                .map(|message| HistoryMessage {
                    role: message
                        .get("role")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                    content: message
                        .get("content")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                })
                .collect()
        })
        .unwrap_or_default();
    let path = storage_path(state)?;
    let project_id = input.project_id.clone();
    let snapshots = tokio::task::spawn_blocking(move || load_turn_snapshots(&path, project_id))
        .await
        .map_err(|err| ApiError::internal(format!("Tarefa de snapshots do turno falhou: {err}")))?
        .map_err(storage_error)?;
    let brain_memories_count = snapshots.brain_memories.len();
    let workspace_project_name = snapshots.workspace_project_name.clone();
    let assistant_name = input
        .assistant_name
        .clone()
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| crate::control_plane::orchestration::DEFAULT_ASSISTANT_NAME.to_owned());
    // Plano multiagente do turno (dono da sessão e agentes citados no pedido).
    let active_agent = crate::control_plane::orchestration::resolve_session_agent(
        &input.session_id,
        &snapshots.agents,
    );
    let mut plan = crate::control_plane::orchestration::plan_multi_agent_execution(
        &input.prompt,
        &snapshots.agents,
        &assistant_name,
        &crate::control_plane::orchestration::PlanMultiAgentOptions {
            active_agent: active_agent.clone(),
            maestro_owned_intent: crate::control_plane::orchestration::is_maestro_owned_intent(
                &input.prompt,
            ),
        },
    );
    apply_orchestration_settings(
        &mut plan,
        &snapshots.agents,
        active_agent.as_ref(),
        &assistant_name,
        &merged_settings,
    );
    let candidate_role = plan.invoked_agents.first().map(|agent| agent.role.clone());
    let mut extra_notes = Vec::new();
    if let Some(override_prompt) = merged_settings
        .get("system_prompt_override")
        .and_then(Value::as_str)
        .map(js_trim)
        .filter(|value| !value.is_empty())
    {
        extra_notes.push(format!(
            "DIRETRIZ PERSONALIZADA DESTA SESSÃO:\n{override_prompt}"
        ));
    }
    let memory_scope = merged_settings
        .get("memory_scope")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let now_iso = state.gateway.clock().now_iso();
    let turn_input = BuildTurnContextInput {
        agents: snapshots.agents,
        agent_memories: snapshots.agent_memories,
        brain_memories: snapshots.brain_memories,
        context_sets: snapshots.context_sets,
        workspace_projects: snapshots.workspace_projects,
        project_memories: snapshots.project_memories,
        skills_list: snapshots.skills_list,
        agent_routes: snapshots.agent_routes,
        owner_user_id: owner,
        prompt: input.prompt.clone(),
        history_messages,
        project_id: input.project_id.clone(),
        requested_model: input.model.clone(),
        memory_scope,
        extra_notes,
        agent_role: candidate_role,
        now_iso,
        ..BuildTurnContextInput::default()
    };
    let turn = build_turn_context(&turn_input);
    let mut selected_agents = vec![turn.agent.role.clone()];
    for agent in &plan.invoked_agents {
        if !selected_agents.contains(&agent.role) {
            selected_agents.push(agent.role.clone());
        }
    }
    // A escolha do provedor é feita por turno pelo cofre/HybridRouter.
    // Preparar contexto não pode exigir runtime global carregado por ENV.
    let requested_model = turn.runtime.resolved_model.requested_model.clone();
    let model = requested_model.clone();
    Ok(PreparedChatStream {
        input: input.clone(),
        attachments,
        turn,
        turn_input,
        plan,
        selected_agents,
        model,
        requested_model,
        assistant_name,
        workspace_project_name,
        brain_memories_count,
        existing_session,
        merged_settings,
    })
}
// Adiciona um passo ao run sob lease.
async fn append_run_step(
    state: &AppState,
    input: RecordStepInput,
) -> Result<AgentRunStep, ChatError> {
    run_runs_write(state, move |repo| runs_engine::record_step(repo, input)).await
}
// 12. `POST /chat/stream` (SSE).
async fn chat_stream(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Response {
    if let Err(error) = contain(ContainmentKind::ChatInference, &headers) {
        return error.into_response();
    }
    {
        let mut activity = state
            .chat_activity
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let gate = check_chat_rate_and_quota(
            &mut *activity,
            state.gateway.clock(),
            &session.username,
            None,
        );
        if !gate.allowed {
            let status = StatusCode::from_u16(gate.status.unwrap_or(429))
                .unwrap_or(StatusCode::TOO_MANY_REQUESTS);
            let payload = gate
                .body
                .map(|body| serde_json::to_value(body).unwrap_or(Value::Null))
                .unwrap_or(Value::Null);
            return (status, Json(payload)).into_response();
        }
    }
    let body = body_object(body);
    let input = match validate_chat_stream_body(&body, state.gateway.clock().now_ms()) {
        Ok(input) => input,
        Err(error) => return error.into_response(),
    };
    let attachments = validate_multimodal_attachments(&input.attachments);
    if !attachments.errors.is_empty() && attachments.valid.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "detail": attachments.errors.join(" ") })),
        )
            .into_response();
    }
    let prepared = match prepare_chat_stream(&state, &session, &input, attachments).await {
        Ok(prepared) => prepared,
        Err(error) => return error.into_response(),
    };
    let Some(runtime) = crate::routes::models::resolve_chat_runtime(
        &state,
        &session.username,
        Some(prepared.requested_model.as_str()),
        Some(prepared.turn.agent.role.as_str()),
        false,
    )
    .await
    else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({
                "code": "provider_unavailable",
                "error": "Nenhum provedor de IA ativo foi encontrado no cofre. Configure uma conexão em Configurações > Chaves de API."
            })),
        )
            .into_response();
    };
    let (sender, receiver) = mpsc::unbounded_channel::<Value>();
    let task_state = state.clone();
    tokio::spawn(async move {
        run_chat_stream_task(task_state, session, prepared, runtime, sender).await;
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
        HeaderValue::from_static("no-cache, no-transform"),
    );
    response_headers.insert(header::CONNECTION, HeaderValue::from_static("keep-alive"));
    response_headers.insert(
        axum::http::HeaderName::from_static("x-accel-buffering"),
        HeaderValue::from_static("no"),
    );
    response
}
// Regex de dica de erro de provedor (`/GEMINI_API_KEY|API[_ -]?KEY|não configurad|chave/i`).
fn provider_error_hint(message: &str) -> bool {
    static PATTERN: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    PATTERN
        .get_or_init(|| {
            regex::Regex::new(r"(?i)GEMINI_API_KEY|API[_ -]?KEY|não configurad|chave")
                .expect("regex de erro de provedor válida")
        })
        .is_match(message)
}
// Envia o passo de erro, falha o run e emite o evento `error` do contrato.
async fn emit_stream_failure(
    state: &AppState,
    sender: &mpsc::UnboundedSender<Value>,
    run_id: &str,
    run_started: Instant,
    message: &str,
) {
    let err_message = redact_secrets(message);
    let friendly = if provider_error_hint(&err_message) {
        "Não foi possível falar com o provedor de IA. Verifique a chave em Configurações > Chaves de API."
    } else {
        "Não foi possível concluir a resposta agora. Tente novamente em instantes."
    };
    let duration = (run_started.elapsed().as_millis() as i64).max(1);
    if let Ok(step) = append_run_step(
        state,
        RecordStepInput {
            run_id: run_id.to_owned(),
            // O Node grava o passo de erro com índice fixo 3.
            step_index: 3,
            kind: "model".to_owned(),
            title: "Inferência interrompida".to_owned(),
            status: Some("failed".to_owned()),
            duration_ms: Some(duration),
            input_summary: Some("Chamada ao provedor de modelo".to_owned()),
            output_summary: Some(js_slice(&err_message, 220)),
            checkpoint_payload: None,
        },
    )
    .await
    {
        let _ = sender.send(serde_json::json!({
            "type": "run_step",
            "run_id": run_id,
            "step": step,
        }));
    }
    let failed = run_runs_write(state, {
        let run_id = run_id.to_owned();
        let message = js_slice(&err_message, 500);
        move |repo| runs_engine::fail_run(repo, &run_id, &message)
    })
    .await;
    if let Ok(Some(run)) = failed {
        let _ = sender.send(serde_json::json!({
            "type": "run_completed",
            "run": run,
        }));
    }
    let _ = sender.send(serde_json::json!({
        "type": "error",
        "run_id": run_id,
        "code": "provider_unavailable",
        "error": friendly,
    }));
}
// Primeiro bloco de código cerca de 40+ caracteres (```lang\n...\n```).
fn extract_code_block(text: &str) -> Option<(String, String)> {
    static PATTERN: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let pattern = PATTERN.get_or_init(|| {
        regex::Regex::new(r"```([a-zA-Z0-9_-]*)\n([\s\S]{40,}?)\n```")
            .expect("regex de bloco de código válida")
    });
    pattern.captures(text).map(|captures| {
        (
            captures
                .get(1)
                .map(|m| m.as_str())
                .filter(|lang| !lang.is_empty())
                .unwrap_or("txt")
                .to_owned(),
            captures
                .get(2)
                .map(|m| m.as_str().to_owned())
                .unwrap_or_default(),
        )
    })
}
// `serverState.brainAutoDistill` (default true; `CALMON_BRAIN_AUTO_DISTILL`
// desliga com `0`/`false`/`no`/`off`).
fn brain_auto_distill_enabled() -> bool {
    match std::env::var("CALMON_BRAIN_AUTO_DISTILL") {
        Ok(value) => !matches!(
            value.trim().to_ascii_lowercase().as_str(),
            "0" | "false" | "no" | "off"
        ),
        Err(_) => true,
    }
}
// Memória destilada do turno (`distillConversationToMemory` + id/timestamps).
///
// Só roda com material suficiente, como o Node (pedido >= 10 e resposta >= 30
// unidades UTF-16).
fn distill_turn_memory(
    prompt: &str,
    answer: &str,
    owner: &str,
    owner_name: &str,
    agent_role: &str,
    agent_name: &str,
    now_iso: &str,
) -> Option<Value> {
    if js_len(prompt) < 10 || js_len(answer) < 30 {
        return None;
    }
    let distilled = calmon_storage::distill_conversation_to_memory(calmon_storage::DistillInput {
        prompt: prompt.to_owned(),
        answer: answer.to_owned(),
        owner_user_id: owner.to_owned(),
        owner_name: owner_name.to_owned(),
        agent_role: Some(agent_role.to_owned()),
        agent_name: if agent_name.is_empty() {
            None
        } else {
            Some(agent_name.to_owned())
        },
        sources: Some(Vec::new()),
        layer: None,
    });
    let mut bytes = [0_u8; 5];
    let _ = getrandom::getrandom(&mut bytes);
    let suffix: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    let mut item = distilled;
    item.insert("id".to_owned(), Value::String(format!("mem_{suffix}")));
    item.insert("created_at".to_owned(), Value::String(now_iso.to_owned()));
    item.insert("updated_at".to_owned(), Value::String(now_iso.to_owned()));
    Some(Value::Object(item))
}
// Registro de `serverState.telemetryRecords` do turno (`inf_<base36>`).
fn telemetry_record(
    task_id: &str,
    agent_role: &str,
    model: &str,
    latency_ms: i64,
    prompt: &str,
    answer: &str,
    now_iso: &str,
) -> Value {
    serde_json::json!({
        "id": format!("inf_{}", crate::control_plane::artifact_storage::base36_now()),
        "task_id": task_id,
        "agent_role": agent_role,
        "model_name": model,
        "provider": "openai_compatible",
        "status": "success",
        "duration_ms": latency_ms,
        "prompt_tokens": i64::max(1, ((js_len(prompt) as f64) / 4.0).ceil() as i64),
        "completion_tokens": i64::max(1, ((js_len(answer) as f64) / 4.0).ceil() as i64),
        "cost_usd": 0,
        "created_at": now_iso,
    })
}
// `persistStateNamespace` de `telemetry_records`/`brain_memories` (cortes 500/250).
async fn persist_turn_snapshots(
    state: &AppState,
    telemetry_record: Value,
    memory_item: Option<Value>,
) -> Result<(), ChatError> {
    run_lease_write(state, move |db_path| {
        let repo = calmon_storage::AgentsRepository::writable(db_path)?;
        let mut records: Vec<Value> = repo
            .load_namespace("telemetry_records")?
            .unwrap_or_default();
        records.insert(0, telemetry_record);
        records.truncate(500);
        repo.save_namespace("telemetry_records", &Value::Array(records))?;
        if let Some(memory) = memory_item {
            let mut memories: Vec<Value> = repo
                .load_namespace(calmon_storage::BRAIN_MEMORIES_NAMESPACE)?
                .unwrap_or_default();
            memories.insert(0, memory);
            memories.truncate(250);
            repo.save_namespace(
                calmon_storage::BRAIN_MEMORIES_NAMESPACE,
                &Value::Array(memories),
            )?;
        }
        Ok(())
    })
    .await
}
// Persiste o turno do chat (sessão, mensagens, tarefa e uso) sob o lease `chat`.
///
// Entrada toda emprestada; a cópia para a closure `'static` acontece aqui.
#[allow(clippy::too_many_arguments)]
async fn persist_turn(
    state: &AppState,
    owner: &str,
    session_id: &str,
    title: &str,
    mode: &str,
    project_id: Option<&str>,
    settings: &Map<String, Value>,
    last_activity: &str,
    user_content: &str,
    assistant_content: &str,
    agent_role: &str,
    parent_message_id: Option<&str>,
    attachments: Option<Value>,
    telemetry_value: &Value,
    usage: (i64, i64, i64, f64),
    model: &str,
    task_id: &str,
    stored_task: &Value,
) -> Result<calmon_storage::PersistedTurnIds, ChatError> {
    let owner = owner.to_owned();
    let session_id = session_id.to_owned();
    let title = title.to_owned();
    let mode = mode.to_owned();
    let project_id = project_id.map(str::to_owned);
    let settings = settings.clone();
    let last_activity = last_activity.to_owned();
    let user_content = user_content.to_owned();
    let assistant_content = assistant_content.to_owned();
    let agent_role = agent_role.to_owned();
    let parent_message_id = parent_message_id.map(str::to_owned);
    let telemetry_value = telemetry_value.clone();
    let model = model.to_owned();
    let task_id = task_id.to_owned();
    let stored_task = stored_task.clone();
    run_write(state, move |repo| {
        let ids = repo.persist_chat_turn(PersistChatTurnInput {
            session_id: &session_id,
            user_id: &owner,
            title: &title,
            mode: &mode,
            project_id: project_id.as_deref(),
            settings: Some(Value::Object(settings)),
            updated_at: &last_activity,
            user_content: &user_content,
            assistant_content: &assistant_content,
            agent_role: Some(&agent_role),
            parent_message_id: parent_message_id.as_deref(),
            attachments,
            telemetry: Some(telemetry_value),
            citations: Some(Value::Array(Vec::new())),
        })?;
        repo.record_usage_ledger(RecordUsageLedgerInput {
            owner_user_id: &owner,
            provider: Some("openai_compatible"),
            model: Some(&model),
            prompt_tokens: usage.0,
            completion_tokens: usage.1,
            total_tokens: usage.2,
            cost_usd: usage.3,
        })?;
        repo.upsert_task_record(UpsertTaskRecordInput {
            task_id: &task_id,
            session_id: Some(&session_id),
            user_prompt: &user_content,
            status: "completed",
            payload: &stored_task,
            created_at: Some(&last_activity),
        })?;
        Ok(ids)
    })
    .await
}
// Inferência de texto simples (sem ferramentas) pelo provedor injetado.
pub(crate) async fn plain_inference(
    client: &calmon_services::provider::OpenAiClient,
    model: &str,
    system: &str,
    prompt: &str,
) -> Result<String, String> {
    use calmon_services::provider::StreamEvent;
    let request = calmon_services::provider::ChatRequest::new(vec![
        ChatMessage::system(system),
        ChatMessage::user(prompt),
    ])
    .model(model);
    let mut stream = client
        .stream_chat(request)
        .await
        .map_err(|error| error.to_string())?;
    let mut text = String::new();
    while let Some(event) = stream.recv().await {
        match event {
            StreamEvent::TextDelta(delta) => text.push_str(&delta),
            StreamEvent::Failed(error) => return Err(error.to_string()),
            _ => {}
        }
    }
    Ok(text)
}
// Envia uma única vez cada aviso novo do orçamento como evento `status`.
fn flush_budget_warnings(
    budget: &mut crate::control_plane::orchestration::IterationBudget,
    accumulated: &mut Vec<String>,
    sent: &mut usize,
    sender: &mpsc::UnboundedSender<Value>,
) {
    for warning in budget.warnings() {
        if !accumulated.contains(&warning) {
            accumulated.push(warning);
        }
    }
    for warning in accumulated.iter().skip(*sent) {
        let _ = sender.send(serde_json::json!({ "type": "status", "message": warning }));
    }
    *sent = accumulated.len();
}
// Executa o turno e emite o contrato SSE do `streamOrchestrator.ts`.
async fn run_chat_stream_task(
    state: AppState,
    session: SessionUser,
    prepared: PreparedChatStream,
    runtime: std::sync::Arc<crate::control_plane::assistant_loop::AssistantRuntime>,
    sender: mpsc::UnboundedSender<Value>,
) {
    let run_started = Instant::now();
    let owner = session.username.clone();
    let PreparedChatStream {
        input,
        attachments,
        turn,
        turn_input,
        plan,
        selected_agents,
        model: _,
        requested_model,
        assistant_name,
        workspace_project_name,
        brain_memories_count,
        existing_session,
        merged_settings,
    } = prepared;
    // O runtime do cofre resolve o modelo concreto; nunca enviar `auto` ao provedor.
    let model =
        crate::control_plane::assistant_loop::runtime_model_for(&requested_model, &runtime.model);
    let agent = turn.agent.clone();
    let agent_display_name = if agent.proper_name.is_empty() {
        agent.name.clone()
    } else {
        agent.proper_name.clone()
    };
    let plan_summary = plan.summary.clone();
    let orchestration_mode = plan.mode.as_str();
    let task_id = format!("tsk_{}", state.gateway.clock().now_ms());
    let session_id = input.session_id.clone();
    let prompt = input.prompt.clone();
    // Orçamento de iterações do turno (mesmos defaults do Node).
    let mut budget = crate::control_plane::orchestration::IterationBudget::new(
        crate::control_plane::orchestration::IterationBudgetOptions {
            max_steps: Some(i64::max(8, 4 + plan.invoked_agents.len() as i64 * 2)),
            max_delegation_depth: Some(2),
            max_tokens: Some(i64::max(
                10_000,
                std::env::var("CHAT_MAX_TOKENS_PER_RUN")
                    .ok()
                    .and_then(|value| value.trim().parse::<i64>().ok())
                    .unwrap_or(160_000),
            )),
            warn_at: None,
        },
    );
    let mut budget_warnings: Vec<String> = Vec::new();
    let mut sent_budget_warnings = 0_usize;
    budget.consume(2);
    let durable_run = run_runs_write(&state, {
        let owner = owner.clone();
        let session_id = session_id.clone();
        let prompt = prompt.clone();
        let agent = agent.clone();
        let requested_model = requested_model.clone();
        let selected_agents = selected_agents.clone();
        let project_id = input.project_id.clone();
        move |repo| {
            runs_engine::start_run(
                repo,
                runs_engine::StartRunInput {
                    id: None,
                    session_id,
                    user_id: owner,
                    agent_role: agent.role,
                    agent_name: if agent.proper_name.is_empty() {
                        agent.name
                    } else {
                        agent.proper_name
                    },
                    prompt,
                    model_used: Some(requested_model),
                    execution_mode: Some(orchestration_mode.to_owned()),
                    checkpoint: Some(serde_json::json!({
                        "stage": "plan",
                        "selected_agents": selected_agents,
                        "project_id": project_id,
                    })),
                },
            )
        }
    })
    .await;
    let durable_run = match durable_run {
        Ok(run) => run,
        Err(error) => {
            let message = match &error {
                ChatError::Api(api) => api.detail.clone(),
                _ => "Falha ao iniciar a execução durável.".to_owned(),
            };
            let _ = sender.send(serde_json::json!({
                "type": "error",
                "code": "provider_unavailable",
                "error": message,
            }));
            return;
        }
    };
    let run_id = durable_run.id.clone();
    let _ = sender.send(serde_json::json!({
        "type": "run_started",
        "run": durable_run,
    }));
    let plan_step = append_run_step(
        &state,
        RecordStepInput {
            run_id: run_id.clone(),
            step_index: 0,
            kind: "plan".to_owned(),
            title: format!("Planejamento · {agent_display_name}"),
            status: Some("completed".to_owned()),
            duration_ms: Some((run_started.elapsed().as_millis() as i64).max(1)),
            input_summary: Some(js_slice(&prompt, 220)),
            output_summary: Some(format!(
                "{plan_summary} · Agentes: {}",
                selected_agents.join(", ")
            )),
            checkpoint_payload: Some(serde_json::json!({
                "mode": orchestration_mode,
                "steps": &plan.steps,
                "selected_agents": &selected_agents,
            })),
        },
    )
    .await;
    match plan_step {
        Ok(step) => {
            let _ = sender.send(serde_json::json!({
                "type": "run_step",
                "run_id": run_id,
                "step": step,
            }));
        }
        Err(error) => {
            let message = match &error {
                ChatError::Api(api) => api.detail.clone(),
                _ => "Falha ao registrar o planejamento.".to_owned(),
            };
            emit_stream_failure(&state, &sender, &run_id, run_started, &message).await;
            return;
        }
    }
    let skills_names: Vec<String> = turn
        .runtime
        .skills_used
        .iter()
        .map(|skill| skill.name.clone())
        .collect();
    let memory_step = append_run_step(
        &state,
        RecordStepInput {
            run_id: run_id.clone(),
            step_index: 1,
            kind: "memory".to_owned(),
            title: "Contexto, Memória & Habilidades".to_owned(),
            status: Some("completed".to_owned()),
            duration_ms: Some(2),
            input_summary: Some(match &workspace_project_name {
                Some(name) => format!("Projeto: {name}"),
                None => "Sessão direta".to_owned(),
            }),
            output_summary: Some(format!(
                "{brain_memories_count} memória(s) · {} skill(s) · modelo alvo {requested_model}",
                skills_names.len()
            )),
            checkpoint_payload: Some(serde_json::json!({
                "brain_memories_count": brain_memories_count,
                "skills": skills_names,
                "model_source": turn.runtime.resolved_model.source,
            })),
        },
    )
    .await;
    match memory_step {
        Ok(step) => {
            let _ = sender.send(serde_json::json!({
                "type": "run_step",
                "run_id": run_id,
                "step": step,
            }));
        }
        Err(error) => {
            let message = match &error {
                ChatError::Api(api) => api.detail.clone(),
                _ => "Falha ao registrar o contexto.".to_owned(),
            };
            emit_stream_failure(&state, &sender, &run_id, run_started, &message).await;
            return;
        }
    }
    let agent_meta = serde_json::json!({
        "role": &agent.role,
        "name": &agent.name,
        "proper_name": &agent.proper_name,
        "handle": &agent.handle,
        "mascot": &agent.mascot,
    });
    let _ = sender.send(serde_json::json!({
        "type": "meta",
        "session_id": &session_id,
        "task_id": &task_id,
        "run_id": &run_id,
        "model": &requested_model,
        "requested_model": &requested_model,
        "model_source": &turn.runtime.resolved_model.source,
        "skills_used": &turn.runtime.skills_used,
        "selected_agents": &selected_agents,
        "orchestration_mode": orchestration_mode,
        "agent_meta": &agent_meta,
    }));
    let _ = sender.send(serde_json::json!({
        "type": "status",
        "message": format!(
            "Maestro delegando para {agent_display_name} · {plan_summary} · {requested_model}..."
        ),
    }));
    // Anexos no caminho OpenAI-compatible: texto entra no prompt, PDF deixa a
    // nota e imagens viram partes `image_url`.
    let text_attachments: String = attachments
        .valid
        .iter()
        .filter(|attachment| {
            attachment.kind == crate::control_plane::chat_guard::AttachmentKind::Text
        })
        .filter_map(|attachment| {
            attachment
                .text_content
                .as_deref()
                .map(|text| format!("\n\n[Anexo: {}]\n{}", attachment.name, text))
        })
        .collect();
    let pdf_note =
        if attachments.valid.iter().any(|attachment| {
            attachment.kind == crate::control_plane::chat_guard::AttachmentKind::Pdf
        }) {
            "\n\n[Nota: PDF anexado — para análise nativa completa de PDFs, use Gemini ou Claude.]"
        } else {
            ""
        };
    let user_images: Vec<ImageAttachment> = attachments
        .valid
        .iter()
        .filter(|attachment| {
            attachment.kind == crate::control_plane::chat_guard::AttachmentKind::Image
        })
        .filter_map(|attachment| {
            attachment
                .data_base64
                .as_ref()
                .map(|data| ImageAttachment::new(attachment.mime_type.clone(), data.clone()))
        })
        .collect();
    let prompt_with_attachments = format!("{prompt}{text_attachments}{pdf_note}");
    // Agentes secundários do plano: cada parecer curto entra nas notas do
    // contexto final (como o handoff/roundtable do Node).
    let mut agent_outputs: Vec<Value> = Vec::new();
    let mut multi_agent_notes: Vec<String> = Vec::new();
    let secondary_specs = crate::control_plane::orchestration::select_secondary_agents(
        &plan,
        &agent.role,
        crate::control_plane::orchestration::DEFAULT_SECONDARY_AGENT_LIMIT,
    );
    if !secondary_specs.is_empty() {
        multi_agent_notes.push(format!(
            "Plano de Multi-Orquestração ({orchestration_mode}):\n{}",
            plan.steps
                .iter()
                .map(|step| format!("- {step}"))
                .collect::<Vec<_>>()
                .join("\n")
        ));
        let explicit_user_model = input
            .model
            .as_deref()
            .map(str::trim)
            .filter(|value| {
                !value.is_empty()
                    && !matches!(
                        value.to_ascii_lowercase().as_str(),
                        "auto" | "auto_hybrid" | "online" | "gemini"
                    )
                    && !calmon_storage::is_gemini_model_id(value)
                    && !(value.contains(':') && !value.contains('/'))
            })
            .map(str::to_owned);
        for spec in &secondary_specs {
            if !budget.enter_delegation() {
                break;
            }
            let display = spec
                .proper_name
                .clone()
                .unwrap_or_else(|| spec.name.clone());
            let spec_task = spec
                .mission
                .clone()
                .filter(|mission| !mission.is_empty())
                .unwrap_or_else(|| spec.role.clone());
            let _ = sender.send(serde_json::json!({
                "type": "status",
                "message": format!("Maestro delegando para {display} ({spec_task})..."),
            }));
            let spec_ctx = tool_context(
                state.gateway.as_ref(),
                &session,
                None,
                Some(session_id.clone()),
                None,
            );
            // Cada especialista recebe o melhor modelo para o seu papel; uma
            // escolha manual do usuário no composer continua valendo para todos.
            let specialist_runtime = if explicit_user_model.is_some() {
                runtime.clone()
            } else {
                crate::routes::models::resolve_chat_runtime(
                    &state,
                    &session.username,
                    Some("auto"),
                    Some(&spec.role),
                    false,
                )
                .await
                .unwrap_or_else(|| runtime.clone())
            };
            let specialist_model = specialist_runtime.model.clone();
            match crate::control_plane::assistant_loop::run_secondary_agent_consultation(
                &specialist_runtime.client,
                &specialist_runtime.fallback_clients,
                state.gateway.clone(),
                spec_ctx,
                &prompt,
                &specialist_model,
                spec,
                orchestration_mode,
            )
            .await
            {
                Ok(summary) => {
                    if !summary.unavailable_models.is_empty() {
                        crate::routes::models::record_unavailable_chat_models(
                            &state,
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
                    agent_outputs.push(serde_json::json!({
                        "agent_role": &spec.role,
                        "agent_name": &display,
                        "objective": &spec_task,
                        "summary": &summary.text,
                        "requested_model": &specialist_model,
                        "model_used": &summary.model_used,
                        "fallback_occurred": summary.fallback_occurred,
                        "skills_used": [],
                    }));
                    multi_agent_notes.push(format!(
                        "Parecer real de {display} ({} · modelo {}):\n{}",
                        spec.name,
                        summary.model_used,
                        js_slice(&summary.text, 750)
                    ));
                }
                Err(error) => {
                    agent_outputs.push(serde_json::json!({
                        "agent_role": &spec.role,
                        "agent_name": &display,
                        "objective": &spec_task,
                        "summary": format!("Especialista indisponível neste turno: {error}"),
                        "requested_model": &specialist_model,
                        "model_used": "indisponível",
                        "fallback_occurred": true,
                        "skills_used": [],
                    }));
                }
            }
            budget.exit_delegation();
        }
        let _ = sender.send(serde_json::json!({
            "type": "status",
            "message": format!("{agent_display_name} sintetizando os pareceres da equipe..."),
        }));
    }
    // Contexto final com as notas da equipe e a recitação de progresso.
    let mut final_turn_input = turn_input;
    final_turn_input.extra_notes.extend(multi_agent_notes);
    if plan.mode != crate::control_plane::orchestration::OrchestrationMode::Single
        || js_len(&prompt) > 600
    {
        let completed: Vec<String> = agent_outputs
            .iter()
            .map(|output| {
                format!(
                    "{}: {}",
                    output["agent_name"].as_str().unwrap_or(""),
                    js_slice(output["summary"].as_str().unwrap_or(""), 90)
                )
            })
            .collect();
        let recitation = crate::control_plane::orchestration::build_progress_recitation(
            crate::control_plane::orchestration::ProgressRecitationInput {
                objective: js_slice(&prompt, 400),
                completed,
                remaining: plan.steps.iter().take(6).cloned().collect(),
                budget_usage_percent: Some(budget.snapshot().usage_percent as f64),
            },
        );
        if !recitation.is_empty() {
            final_turn_input.extra_notes.push(recitation);
        }
    }
    let final_turn = build_turn_context(&final_turn_input);
    let history: Vec<ChatMessage> = final_turn
        .runtime
        .history
        .iter()
        .map(|item| ChatMessage::new(item.role.as_str(), item.content.as_str()))
        .collect();
    let history_chars: usize = final_turn
        .runtime
        .history
        .iter()
        .map(|item| js_len(&item.content))
        .sum();
    let base_system_instruction = final_turn.runtime.system_instruction.clone();
    let system_instruction = if crate::control_plane::orchestration::is_master_agent_role(Some(
        agent.role.as_str(),
    )) {
        base_system_instruction
    } else {
        format!(
            "Você é {agent_display_name}, o especialista {proper} ({role}) do Calmon Studio. Responda como este especialista, não como o Maestro.\n\n{base_system_instruction}",
            proper = agent.name,
            role = agent.role,
        )
    };
    let memory_summary = {
        let guard = state
            .domains
            .memory
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        guard
            .get_summary(&session.username, &session_id)
            .map(|summary| summary.summary.clone())
    };
    let exclude: Vec<String> = if input.enable_tools == Some(false) {
        state.gateway.registry().ids().map(str::to_owned).collect()
    } else {
        Vec::new()
    };
    let mut ctx = tool_context(
        state.gateway.as_ref(),
        &session,
        None,
        Some(session_id.clone()),
        None,
    );
    let policy_source =
        crate::control_plane::agent_tool_policy::AgentToolPolicySource::from(&final_turn.agent);
    let mut extra_allowed_tools =
        crate::control_plane::agent_tool_policy::active_skill_allowed_tools(
            &final_turn.runtime.skills_used,
        );
    if matches!(
        final_turn.agent.role.as_str(),
        "calmon_master"
            | "maestro"
            | "research"
            | "researcher"
            | "research_analyst"
            | "news_analyst"
    ) {
        extra_allowed_tools.push("web_search".to_owned());
    }
    let agent_tool_policy = crate::control_plane::agent_tool_policy::build_agent_tool_policy(
        &policy_source,
        Some(ctx.role),
        &extra_allowed_tools,
    );
    ctx.autonomy = agent_tool_policy.autonomy.clone();
    ctx.scopes = agent_tool_policy.gateway_scopes();
    let (assistant_sender, mut assistant_receiver) = mpsc::unbounded_channel::<AssistantEvent>();
    let client = runtime.client.clone();
    let artifact_primary_client = runtime.client.clone();
    let fallback_clients = runtime.fallback_clients.clone();
    let artifact_fallback_clients = fallback_clients.clone();
    let max_steps = runtime.max_steps;
    let gateway = state.gateway.clone();
    let loop_prompt = prompt_with_attachments.clone();
    let loop_model = model.clone();
    budget.consume_tokens(
        ((js_len(&prompt) + js_len(&system_instruction) + history_chars) as f64 / 4.0).ceil()
            as i64,
    );
    flush_budget_warnings(
        &mut budget,
        &mut budget_warnings,
        &mut sent_budget_warnings,
        &sender,
    );
    let turn_handle = tokio::spawn(async move {
        let options = AssistantLoopOptions {
            model: Some(loop_model),
            max_steps,
            exclude,
            system_extra: if system_instruction.is_empty() {
                None
            } else {
                Some(system_instruction)
            },
            memory_summary,
            user_images,
            agent_tool_policy: Some(agent_tool_policy),
            fallback_clients: runtime.fallback_clients.clone(),
            ..AssistantLoopOptions::default()
        };
        run_assistant_turn(
            &client,
            gateway,
            ctx,
            &loop_prompt,
            &history,
            &options,
            Some(assistant_sender),
        )
        .await
    });
    let mut streamed_any_chunk = false;
    let mut step_cursor = 2_i64;
    while let Some(event) = assistant_receiver.recv().await {
        match event {
            AssistantEvent::Token { chunk } => {
                if chunk.is_empty() {
                    continue;
                }
                streamed_any_chunk = true;
                let _ = sender.send(serde_json::json!({ "type": "token", "chunk": chunk }));
            }
            AssistantEvent::ToolStart { tool } => {
                let _ = sender.send(serde_json::json!({
                    "type": "status",
                    "message": format!("Ferramenta em execução · {tool}"),
                }));
            }
            AssistantEvent::ToolOutput {
                tool,
                status,
                approval_id: _,
                is_error: _,
            } => {
                if status == "pending_approval" {
                    let _ = sender.send(serde_json::json!({
                        "type": "status",
                        "message": format!("Aprovação necessária para {tool}"),
                    }));
                    continue;
                }
                budget.consume(1);
                // O gateway do control plane devolve `executed` para sucesso; o
                // Node registra o passo como `completed` (paridade).
                let step_status = if status == "completed" || status == "executed" {
                    "completed"
                } else {
                    "failed"
                };
                if let Ok(step) = append_run_step(
                    &state,
                    RecordStepInput {
                        run_id: run_id.clone(),
                        step_index: step_cursor,
                        kind: "mcp".to_owned(),
                        title: format!("Ferramenta · {tool}"),
                        status: Some(step_status.to_owned()),
                        duration_ms: Some(12),
                        input_summary: Some(tool.clone()),
                        output_summary: Some(format!("status {status}")),
                        checkpoint_payload: None,
                    },
                )
                .await
                {
                    step_cursor += 1;
                    let _ = sender.send(serde_json::json!({
                        "type": "run_step",
                        "run_id": &run_id,
                        "step": step,
                    }));
                    let _ = sender.send(serde_json::json!({
                        "type": "tool_output",
                        "run_id": &run_id,
                        "tool": &tool,
                        "status": &status,
                        "output": format!("status {status}"),
                    }));
                }
            }
            AssistantEvent::ApprovalRequired { approval } => {
                let _ = sender.send(serde_json::json!({
                    "type": "status",
                    "message": format!("Aprovação necessária para {}", approval.capability_id),
                }));
            }
            AssistantEvent::Done { .. } | AssistantEvent::Error { .. } => {}
        }
    }
    let turn_result = match turn_handle.await {
        Ok(result) => result,
        Err(join_error) => {
            emit_stream_failure(
                &state,
                &sender,
                &run_id,
                run_started,
                &join_error.to_string(),
            )
            .await;
            return;
        }
    };
    let result = match turn_result {
        Ok(result) => result,
        Err(error) => {
            state.assistant_metrics.record_inference(
                &model,
                run_started.elapsed().as_secs_f64() * 1_000.0,
                false,
                false,
            );
            emit_stream_failure(&state, &sender, &run_id, run_started, &error.to_string()).await;
            return;
        }
    };
    if !result.unavailable_models.is_empty() {
        crate::routes::models::record_unavailable_chat_models(
            &state,
            &session.username,
            &result.unavailable_models,
        )
        .await;
    }
    let effective_model = if result.model_used.trim().is_empty() {
        model.clone()
    } else {
        result.model_used.clone()
    };
    let fallback_occurred = result.fallback_occurred;
    state.assistant_metrics.record_inference(
        &effective_model,
        run_started.elapsed().as_secs_f64() * 1_000.0,
        true,
        result.fallback_occurred,
    );
    budget.consume_tokens(((js_len(&result.text) as f64) / 4.0).ceil() as i64);
    flush_budget_warnings(
        &mut budget,
        &mut budget_warnings,
        &mut sent_budget_warnings,
        &sender,
    );
    if !streamed_any_chunk && !result.text.is_empty() {
        let _ = sender.send(serde_json::json!({
            "type": "token",
            "chunk": result.text,
        }));
    }
    // O primário entra na frente dos pareceres, como no Node.
    if !agent_outputs.is_empty() {
        let objective = plan
            .invoked_agents
            .first()
            .and_then(|invoked| {
                invoked
                    .mission
                    .clone()
                    .filter(|mission| !mission.is_empty())
            })
            .unwrap_or_else(|| "Síntese e coordenação principal".to_owned());
        agent_outputs.insert(
            0,
            serde_json::json!({
                "agent_role": &agent.role,
                "agent_name": &agent_display_name,
                "objective": objective,
                "summary": js_slice(&result.text, 360),
                "requested_model": &requested_model,
                "model_used": &effective_model,
                "fallback_occurred": result.fallback_occurred,
                "skills_used": &skills_names,
            }),
        );
    }
    let artifact_client = if result.fallback_occurred {
        result
            .fallback_index
            .and_then(|index| artifact_fallback_clients.get(index))
            .map(|(candidate_client, _)| candidate_client.clone())
            .unwrap_or_else(|| artifact_primary_client.clone())
    } else {
        artifact_primary_client
    };
    let latency_ms = (run_started.elapsed().as_millis() as i64).max(1);
    let prompt_chars = js_len(&prompt) + js_len(&turn.runtime.system_instruction) + history_chars;
    let telemetry = estimate_inference_telemetry(InferenceTelemetryInput {
        model: effective_model.clone(),
        provider: Some("openai_compatible".to_owned()),
        prompt_chars,
        completion_chars: js_len(&result.text),
        latency_ms,
        ttft_ms: None,
        prompt_tokens: None,
        completion_tokens: None,
    });
    let mut telemetry_value = serde_json::to_value(&telemetry).unwrap_or(serde_json::Value::Null);
    calmon_storage::normalize_js_numbers(&mut telemetry_value);
    let model_step = append_run_step(
        &state,
        RecordStepInput {
            run_id: run_id.clone(),
            step_index: step_cursor,
            kind: "model".to_owned(),
            title: format!("Inferência · {effective_model}"),
            status: Some("completed".to_owned()),
            duration_ms: Some(latency_ms),
            input_summary: Some("Modo CLOUD (openai_compatible)".to_owned()),
            output_summary: Some(js_slice(&result.text, 320)),
            checkpoint_payload: Some(serde_json::json!({
                "model_used": &effective_model,
                "requested_model": &requested_model,
                "fallback_occurred": result.fallback_occurred,
                "provider": "openai_compatible",
                "sources_count": 0,
            })),
        },
    )
    .await;
    match model_step {
        Ok(step) => {
            step_cursor += 1;
            let _ = sender.send(serde_json::json!({
                "type": "run_step",
                "run_id": &run_id,
                "step": step,
            }));
        }
        Err(error) => {
            let message = match &error {
                ChatError::Api(api) => api.detail.clone(),
                _ => "Falha ao registrar a inferência.".to_owned(),
            };
            emit_stream_failure(&state, &sender, &run_id, run_started, &message).await;
            return;
        }
    }
    // Artefato estruturado do deliverable (PPTX/PDF/PNG) ou bloco de código.
    // A materialização binária do artefato pertence ao grupo de binários do
    // ADR-017; aqui o payload JSON é o que o run persiste, como no Node.
    let deliverable = plan.deliverable.map(|kind| kind.as_str());
    let generated_artifact =
        match deliverable.and_then(crate::control_plane::artifact_engine::ArtifactKind::parse) {
            Some(kind) => {
                let artifact_input =
                    crate::control_plane::artifact_engine::StructuredArtifactInput::new(
                        kind,
                        js_slice(&prompt, 90),
                    )
                    .context(js_slice(&result.text, 800))
                    .assistant_name(&assistant_name)
                    .now_ms(state.gateway.clock().now_ms());
                crate::control_plane::artifact_engine::generate_structured_artifact(
                    &artifact_client,
                    &effective_model,
                    artifact_input,
                )
                .await
                .ok()
            }
            None => None,
        };
    let artifact_payload_value = generated_artifact
        .as_ref()
        .and_then(|payload| serde_json::to_value(payload).ok());
    if let Some(payload) = generated_artifact.clone() {
        if let Ok(storage) = artifacts_storage(&state) {
            let kind = payload.kind.as_str().to_owned();
            let title = if payload.title.is_empty() {
                "Artefato Gerado".to_owned()
            } else {
                payload.title.clone()
            };
            let content = serde_json::to_string_pretty(&payload).unwrap_or_default();
            let artifact_input = SaveArtifactInput {
                run_id: run_id.clone(),
                session_id: session_id.clone(),
                user_id: owner.clone(),
                title,
                kind: kind.clone(),
                filename: format!("{kind}.json"),
                content: content.into_bytes(),
                mime_type: "application/json".to_owned(),
            };
            if let Ok(artifact) = run_runs_write(&state, move |repo| {
                runs_engine::save_artifact(repo, &storage, artifact_input)
            })
            .await
            {
                let _ = sender.send(serde_json::json!({
                    "type": "run_artifact",
                    "run_id": &run_id,
                    "artifact": &artifact,
                }));
                let preview = format!(
                    "{} · {} bytes · sha256:{}",
                    artifact.storage_driver,
                    artifact.size_bytes,
                    js_slice(&artifact.sha256, 12)
                );
                if let Ok(step) = append_run_step(
                    &state,
                    RecordStepInput {
                        run_id: run_id.clone(),
                        step_index: step_cursor,
                        kind: "artifact".to_owned(),
                        title: format!("Artefato salvo · {}", artifact.title),
                        status: Some("completed".to_owned()),
                        duration_ms: Some(4),
                        input_summary: None,
                        output_summary: Some(preview),
                        checkpoint_payload: Some(serde_json::json!({
                            "artifact_id": &artifact.id,
                            "storage_key": &artifact.storage_key,
                        })),
                    },
                )
                .await
                {
                    step_cursor += 1;
                    let _ = sender.send(serde_json::json!({
                        "type": "run_step",
                        "run_id": &run_id,
                        "step": step,
                    }));
                }
            }
        }
    } else if let Some((lang, code_body)) = extract_code_block(&result.text) {
        if let Ok(storage) = artifacts_storage(&state) {
            let artifact_input = SaveArtifactInput {
                run_id: run_id.clone(),
                session_id: session_id.clone(),
                user_id: owner.clone(),
                title: format!("Código gerado (.{lang})"),
                kind: "code".to_owned(),
                filename: format!("snippet.{lang}"),
                content: code_body.into_bytes(),
                mime_type: "text/plain; charset=utf-8".to_owned(),
            };
            if let Ok(artifact) = run_runs_write(&state, move |repo| {
                runs_engine::save_artifact(repo, &storage, artifact_input)
            })
            .await
            {
                let _ = sender.send(serde_json::json!({
                    "type": "run_artifact",
                    "run_id": &run_id,
                    "artifact": artifact,
                }));
            }
        }
    }
    // Persistência do turno (sessão, mensagens, tarefa e uso).
    let last_activity = state.gateway.clock().now_iso();
    let title = existing_session
        .as_ref()
        .map(|detail| detail.record.title.clone())
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| {
            let sliced = js_slice(&prompt, 48);
            if sliced.is_empty() {
                "Nova conversa".to_owned()
            } else {
                sliced
            }
        });
    let classified_intent =
        if plan.mode == crate::control_plane::orchestration::OrchestrationMode::DeepResearch {
            "deep_research".to_owned()
        } else if agent.category.is_empty() {
            "general_assistance".to_owned()
        } else {
            agent.category.clone()
        };
    let mut plan_steps: Vec<String> = plan.steps.clone();
    for tool_result in &result.tool_results {
        plan_steps.push(format!(
            "Ferramenta {}: {}",
            tool_result.call.name,
            if tool_result.outcome.is_error {
                "falhou"
            } else {
                "concluída"
            }
        ));
    }
    if !skills_names.is_empty() {
        plan_steps.push(format!(
            "Habilidades ativas injetadas: {}",
            skills_names.join(", ")
        ));
    } else {
        plan_steps.push("Executado com persona e diretivas do especialista".to_owned());
    }
    plan_steps.push(format!(
        "Execução CLOUD via {effective_model} em {latency_ms} ms"
    ));
    plan_steps.push("Resposta validada".to_owned());
    let mut task_map = Map::new();
    task_map.insert("task_id".to_owned(), Value::String(task_id.clone()));
    task_map.insert("session_id".to_owned(), Value::String(session_id.clone()));
    if let Some(project_id) = &input.project_id {
        task_map.insert("project_id".to_owned(), Value::String(project_id.clone()));
    }
    task_map.insert("user_prompt".to_owned(), Value::String(prompt.clone()));
    task_map.insert(
        "classified_intent".to_owned(),
        Value::String(classified_intent.clone()),
    );
    task_map.insert(
        "plan_steps".to_owned(),
        Value::Array(plan_steps.iter().cloned().map(Value::String).collect()),
    );
    task_map.insert(
        "selected_agents".to_owned(),
        Value::Array(selected_agents.iter().cloned().map(Value::String).collect()),
    );
    task_map.insert(
        "orchestration_mode".to_owned(),
        Value::String(orchestration_mode.to_owned()),
    );
    task_map.insert("policy_verified".to_owned(), Value::Bool(true));
    task_map.insert("policy_violations".to_owned(), Value::Array(Vec::new()));
    task_map.insert("approval_required".to_owned(), Value::Bool(false));
    task_map.insert(
        "final_summary".to_owned(),
        Value::String(result.text.clone()),
    );
    task_map.insert(
        "execution_mode".to_owned(),
        Value::String("CLOUD".to_owned()),
    );
    task_map.insert(
        "provider".to_owned(),
        Value::String("openai_compatible".to_owned()),
    );
    task_map.insert(
        "requested_model".to_owned(),
        Value::String(requested_model.clone()),
    );
    task_map.insert(
        "model_used".to_owned(),
        Value::String(effective_model.clone()),
    );
    task_map.insert(
        "model_source".to_owned(),
        Value::String(turn.runtime.resolved_model.source.clone()),
    );
    task_map.insert(
        "fallback_occurred".to_owned(),
        Value::Bool(fallback_occurred),
    );
    task_map.insert(
        "skills_used".to_owned(),
        serde_json::to_value(&turn.runtime.skills_used).unwrap_or(Value::Array(Vec::new())),
    );
    if !agent_outputs.is_empty() {
        task_map.insert(
            "agent_outputs".to_owned(),
            Value::Array(agent_outputs.clone()),
        );
    }
    task_map.insert("latency_ms".to_owned(), Value::from(latency_ms));
    task_map.insert("reasoning".to_owned(), Value::String(String::new()));
    task_map.insert(
        "routing_note".to_owned(),
        Value::String("Inferência OpenAI-compatible executada pelo runtime Rust.".to_owned()),
    );
    task_map.insert("sources".to_owned(), Value::Array(Vec::new()));
    task_map.insert(
        "agent_meta".to_owned(),
        serde_json::json!({
            "role": &agent.role,
            "name": &agent.name,
            "proper_name": &agent.proper_name,
            "handle": &agent.handle,
            "mascot": &agent.mascot,
        }),
    );
    task_map.insert("is_completed".to_owned(), Value::Bool(true));
    task_map.insert("error".to_owned(), Value::Null);
    if let Some(payload) = &artifact_payload_value {
        task_map.insert("artifact_payload".to_owned(), payload.clone());
    }
    let task_data = Value::Object(task_map.clone());
    let mut stored_task_map = task_map;
    stored_task_map.insert("status".to_owned(), Value::String("completed".to_owned()));
    stored_task_map.insert(
        "created_at".to_owned(),
        Value::String(last_activity.clone()),
    );
    let stored_task = Value::Object(stored_task_map);
    let attachments_meta = Value::Array(
        attachments
            .valid
            .iter()
            .map(|attachment| {
                serde_json::json!({
                    "name": attachment.name,
                    "mimeType": attachment.mime_type,
                    "kind": attachment.kind,
                    "sizeBytes": attachment.size_bytes,
                })
            })
            .collect(),
    );
    let project_id_for_turn = input.studio_project_id.clone().or_else(|| {
        existing_session
            .as_ref()
            .and_then(|detail| detail.record.studio_project_id.clone())
    });
    let persisted = persist_turn(
        &state,
        &owner,
        &session_id,
        &title,
        &classified_intent,
        project_id_for_turn.as_deref(),
        &merged_settings,
        &last_activity,
        &redact_secrets(&prompt),
        &redact_secrets(&result.text),
        &agent.role,
        input.parent_message_id.as_deref(),
        Some(attachments_meta),
        &telemetry_value,
        (
            telemetry.prompt_tokens,
            telemetry.completion_tokens,
            telemetry.total_tokens,
            telemetry.estimated_cost_usd,
        ),
        &effective_model,
        &task_id,
        &stored_task,
    )
    .await;
    let persisted = match persisted {
        Ok(ids) => ids,
        Err(error) => {
            let message = match &error {
                ChatError::Api(api) => api.detail.clone(),
                _ => "Falha ao persistir o turno do chat.".to_owned(),
            };
            emit_stream_failure(&state, &sender, &run_id, run_started, &message).await;
            return;
        }
    };
    // Snapshots do estado do Node: destilação de memória e telemetria.
    let owner_name = if session.display_name.is_empty() {
        assistant_name.clone()
    } else {
        session.display_name.clone()
    };
    let memory_item = if brain_auto_distill_enabled() {
        distill_turn_memory(
            &prompt,
            &result.text,
            &owner,
            &owner_name,
            &agent.role,
            &agent.proper_name,
            &last_activity,
        )
    } else {
        None
    };
    let telemetry_entry = telemetry_record(
        &task_id,
        &agent.role,
        &effective_model,
        latency_ms,
        &prompt,
        &result.text,
        &last_activity,
    );
    if let Err(error) = persist_turn_snapshots(&state, telemetry_entry, memory_item).await {
        let message = match &error {
            ChatError::Api(api) => api.detail.clone(),
            _ => "Falha ao persistir os snapshots do turno.".to_owned(),
        };
        emit_stream_failure(&state, &sender, &run_id, run_started, &message).await;
        return;
    }
    let completed_run = run_runs_write(&state, {
        let run_id = run_id.clone();
        let model = effective_model.clone();
        let text = result.text.clone();
        let task_id = task_id.clone();
        move |repo| {
            runs_engine::complete_run(
                repo,
                runs_engine::CompleteRunInput {
                    run_id,
                    model_used: Some(model.clone()),
                    execution_mode: Some("CLOUD".to_owned()),
                    final_summary: text,
                    checkpoint: Some(serde_json::json!({
                        "stage": "completed",
                        "task_id": task_id,
                        "model_used": model,
                        "total_steps": step_cursor,
                    })),
                },
            )
        }
    })
    .await;
    if let Ok(Some(run)) = completed_run {
        let _ = sender.send(serde_json::json!({
            "type": "run_completed",
            "run": run,
        }));
    }
    let plan_steps_value = task_data
        .get("plan_steps")
        .cloned()
        .unwrap_or(Value::Array(Vec::new()));
    let mut done = serde_json::json!({
        "type": "done",
        "run_id": &run_id,
        "task_data": &task_data,
        "final_summary": result.text,
        "sources": [],
        "citations": [],
        "telemetry": &telemetry_value,
        "user_message_id": persisted.user_message_id,
        "assistant_message_id": persisted.assistant_message_id,
        "execution_mode": "CLOUD",
        "provider": "openai_compatible",
        "requested_model": &requested_model,
        "model_used": &effective_model,
        "model_source": &turn.runtime.resolved_model.source,
        "fallback_occurred": fallback_occurred,
        "skills_used": &turn.runtime.skills_used,
        "orchestration_mode": orchestration_mode,
        "plan_steps": plan_steps_value,
        "selected_agents": &selected_agents,
        "classified_intent": &classified_intent,
        "latency_ms": latency_ms,
        "reasoning": "",
        "routing_note": "Inferência OpenAI-compatible executada pelo runtime Rust.",
        "agent_meta": &agent_meta,
        "is_completed": true,
        "session_id": &session_id,
        "task_id": &task_id,
    });
    if let Some(object) = done.as_object_mut() {
        if let Some(payload) = &artifact_payload_value {
            object.insert("artifact_payload".to_owned(), payload.clone());
        }
        if !agent_outputs.is_empty() {
            object.insert(
                "agent_outputs".to_owned(),
                Value::Array(agent_outputs.clone()),
            );
        }
        object.insert(
            "budget".to_owned(),
            serde_json::to_value(budget.snapshot()).unwrap_or(Value::Null),
        );
    }
    let _ = sender.send(done);
}
// Rate limit/cota do chat: 429 com o corpo do Node quando bloqueado.
fn chat_rate_gate(state: &AppState, owner: &str, message: Option<&str>) -> Result<(), ChatError> {
    let mut activity = state
        .chat_activity
        .lock()
        .unwrap_or_else(|poison| poison.into_inner());
    let gate = check_chat_rate_and_quota(&mut *activity, state.gateway.clock(), owner, message);
    if gate.allowed {
        return Ok(());
    }
    let status =
        StatusCode::from_u16(gate.status.unwrap_or(429)).unwrap_or(StatusCode::TOO_MANY_REQUESTS);
    let body = gate
        .body
        .map(|body| serde_json::to_value(body).unwrap_or(Value::Null))
        .unwrap_or(Value::Null);
    Err(ChatError::Body { status, body })
}
// 1. `GET /chat/preflight`.
///
// O processo Rust só conhece o runtime OpenAI-compatible injetado: Gemini e
// Ollama nativos respondem `false` e o cofre entra apenas como contagem
// informativa (o caminho de credencial externa ainda não foi portado).
async fn preflight(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, ChatError> {
    let owner = session.username;
    // Sem runtime Rust de IA, o preflight local não conhece o cofre nem o
    // provedor resolvido pelo Node. No frontdoor devolvemos 503 para o dispatch
    // cair no Express (que tem a chave mestra do cofre e o motor híbrido).
    if state
        .frontdoor
        .as_ref()
        .is_some_and(|frontdoor| frontdoor.upstream.is_some())
        && state.assistant_loop.is_none()
    {
        return Err(ApiError::service_unavailable(
            "Preflight de IA atendido pelo Express interno (runtime Rust desligado).",
        )
        .into());
    }
    let path = storage_path(&state)?;
    let owner_for_count = owner.clone();
    let external_providers_count = tokio::task::spawn_blocking(move || {
        let repo = calmon_storage::ModelsRepository::read_only(path)?;
        let keys = repo.list_provider_vault_keys(&owner_for_count)?;
        Ok::<usize, StorageError>(keys.iter().filter(|key| key.is_active).count())
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa do preflight falhou: {err}")))?
    .map_err(storage_error)?;
    let runtime =
        crate::routes::models::resolve_chat_runtime(&state, &owner, None, Some("maestro"), false)
            .await;
    let ready = runtime.is_some();
    let default_model = runtime
        .map(|runtime| runtime.model.clone())
        .unwrap_or_else(|| "auto".to_owned());
    let guidance = if ready {
        "Pronto para conversar.".to_owned()
    } else {
        "Nenhum provedor de IA está ativo agora. Configure sua chave de API em Configurações > Provedores ou conecte um modelo local via Ollama.".to_owned()
    };
    Ok(Json(serde_json::json!({
        "ready": ready,
        "gemini_configured": false,
        "ollama_connected": false,
        "external_providers_count": external_providers_count,
        "default_model": default_model,
        "guidance": guidance,
    })))
}
// 2. `POST /chat` (inferência síncrona).
async fn chat_completion(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, ChatError> {
    contain(ContainmentKind::ChatInference, &headers)?;
    chat_rate_gate(&state, &session.username, None)?;
    let body = body_object(body);
    let object = strict_object(
        &body,
        &[
            "prompt",
            "session_id",
            "project_id",
            "model",
            "enable_web_search",
            "assistant_name",
        ],
    )?;
    let prompt = required_trimmed_string(&object, "prompt", 32_000)?;
    let session_id = optional_string(&object, "session_id", 128, false)?
        .flatten()
        .unwrap_or_else(|| format!("sess_{}", state.gateway.clock().now_ms()));
    let project_id = optional_string(&object, "project_id", 128, true)?
        .flatten()
        .filter(|value| !value.is_empty());
    let model = optional_string(&object, "model", 128, false)?.flatten();
    let enable_web_search = optional_bool(&object, "enable_web_search")?;
    let assistant_name = optional_string(&object, "assistant_name", 80, false)?.flatten();
    let stream_input = ChatStreamInput {
        prompt: prompt.clone(),
        session_id: session_id.clone(),
        project_id: project_id.clone(),
        studio_project_id: None,
        parent_message_id: None,
        session_settings: Map::new(),
        model,
        enable_web_search,
        enable_tools: Some(false),
        attachments: Value::Null,
        assistant_name,
    };
    let prepared = prepare_chat_stream(
        &state,
        &session,
        &stream_input,
        AttachmentsValidation {
            valid: Vec::new(),
            errors: Vec::new(),
        },
    )
    .await?;
    let runtime = crate::routes::models::resolve_chat_runtime(
        &state,
        &session.username,
        Some(prepared.requested_model.as_str()),
        Some(prepared.turn.agent.role.as_str()),
        false,
    )
    .await
    .ok_or_else(|| ApiError::service_unavailable(
        "Nenhum provedor de IA ativo foi encontrado no cofre. Configure uma conexão em Configurações > Chaves de API."
    ))?;
    let agent = prepared.turn.agent.clone();
    let model = runtime.model.clone();
    let requested_model = prepared.requested_model.clone();
    let history: Vec<ChatMessage> = prepared
        .turn
        .runtime
        .history
        .iter()
        .map(|item| ChatMessage::new(item.role.as_str(), item.content.as_str()))
        .collect();
    let ctx = tool_context(
        state.gateway.as_ref(),
        &session,
        None,
        Some(session_id.clone()),
        None,
    );
    // O `/chat` do Node não declara ferramentas.
    let exclude: Vec<String> = state.gateway.registry().ids().map(str::to_owned).collect();
    let started = Instant::now();
    let options = AssistantLoopOptions {
        model: Some(model.clone()),
        max_steps: 1,
        exclude,
        system_extra: Some(prepared.turn.runtime.system_instruction.clone()),
        fallback_clients: runtime.fallback_clients.clone(),
        ..AssistantLoopOptions::default()
    };
    let text = match run_assistant_turn(
        &runtime.client,
        state.gateway.clone(),
        ctx,
        &prompt,
        &history,
        &options,
        None,
    )
    .await
    {
        Ok(result) => result.text,
        Err(error) => {
            tracing::warn!(
                error = %redact_secrets(&error.to_string()),
                "falha na inferência síncrona do chat"
            );
            return Err(ChatError::Body {
                status: StatusCode::BAD_GATEWAY,
                body: serde_json::json!({
                    "detail": "Não foi possível concluir a resposta agora. Verifique o provedor de IA em Configurações > Chaves de API e tente novamente.",
                    "code": "inference_failed",
                }),
            });
        }
    };
    let latency_ms = (started.elapsed().as_millis() as i64).max(1);
    let telemetry = estimate_inference_telemetry(InferenceTelemetryInput {
        model: model.clone(),
        provider: Some("openai_compatible".to_owned()),
        prompt_chars: js_len(&prompt) + js_len(&prepared.turn.runtime.system_instruction),
        completion_chars: js_len(&text),
        latency_ms,
        ttft_ms: None,
        prompt_tokens: None,
        completion_tokens: None,
    });
    let mut telemetry_value = serde_json::to_value(&telemetry).unwrap_or(Value::Null);
    calmon_storage::normalize_js_numbers(&mut telemetry_value);
    let task_id = format!("tsk_{}", state.gateway.clock().now_ms());
    let last_activity = state.gateway.clock().now_iso();
    let skills_names: Vec<String> = prepared
        .turn
        .runtime
        .skills_used
        .iter()
        .map(|skill| skill.name.clone())
        .collect();
    let classified_intent = if agent.category.is_empty() {
        "general_assistance".to_owned()
    } else {
        agent.category.clone()
    };
    let mut plan_steps = vec![format!(
        "Especialista selecionado: {} ({})",
        agent.proper_name, agent.name
    )];
    if skills_names.is_empty() {
        plan_steps.push("Execução com persona e núcleo do agente".to_owned());
    } else {
        plan_steps.push(format!(
            "Habilidades aplicadas: {}",
            skills_names.join(", ")
        ));
    }
    plan_steps.push(format!("Motor utilizado: CLOUD via {model}"));
    plan_steps.push("Síntese final concluída".to_owned());
    let title = prepared
        .existing_session
        .as_ref()
        .map(|detail| detail.record.title.clone())
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| {
            let sliced = js_slice(&prompt, 48);
            if sliced.is_empty() {
                "Nova conversa".to_owned()
            } else {
                sliced
            }
        });
    let mut task_map = Map::new();
    task_map.insert("task_id".to_owned(), Value::String(task_id.clone()));
    task_map.insert("session_id".to_owned(), Value::String(session_id.clone()));
    task_map.insert("user_prompt".to_owned(), Value::String(prompt.clone()));
    if let Some(project_id) = &project_id {
        task_map.insert("project_id".to_owned(), Value::String(project_id.clone()));
    }
    task_map.insert(
        "classified_intent".to_owned(),
        Value::String(classified_intent.clone()),
    );
    task_map.insert(
        "plan_steps".to_owned(),
        Value::Array(plan_steps.into_iter().map(Value::String).collect()),
    );
    task_map.insert(
        "selected_agents".to_owned(),
        serde_json::json!([&agent.role]),
    );
    task_map.insert("policy_verified".to_owned(), Value::Bool(true));
    task_map.insert("policy_violations".to_owned(), Value::Array(Vec::new()));
    task_map.insert("approval_required".to_owned(), Value::Bool(false));
    task_map.insert("final_summary".to_owned(), Value::String(text.clone()));
    task_map.insert(
        "execution_mode".to_owned(),
        Value::String("CLOUD".to_owned()),
    );
    task_map.insert(
        "provider".to_owned(),
        Value::String("openai_compatible".to_owned()),
    );
    task_map.insert(
        "requested_model".to_owned(),
        Value::String(requested_model.clone()),
    );
    task_map.insert("model_used".to_owned(), Value::String(model.clone()));
    task_map.insert(
        "model_source".to_owned(),
        Value::String(prepared.turn.runtime.resolved_model.source.clone()),
    );
    task_map.insert("fallback_occurred".to_owned(), Value::Bool(false));
    task_map.insert(
        "skills_used".to_owned(),
        serde_json::to_value(&prepared.turn.runtime.skills_used)
            .unwrap_or(Value::Array(Vec::new())),
    );
    task_map.insert("latency_ms".to_owned(), Value::from(latency_ms));
    task_map.insert("reasoning".to_owned(), Value::String(String::new()));
    task_map.insert(
        "routing_note".to_owned(),
        Value::String("Inferência OpenAI-compatible executada pelo runtime Rust.".to_owned()),
    );
    task_map.insert("sources".to_owned(), Value::Array(Vec::new()));
    task_map.insert(
        "agent_meta".to_owned(),
        serde_json::json!({
            "role": &agent.role,
            "name": &agent.name,
            "proper_name": &agent.proper_name,
            "handle": &agent.handle,
            "mascot": &agent.mascot,
        }),
    );
    task_map.insert("is_completed".to_owned(), Value::Bool(true));
    task_map.insert("error".to_owned(), Value::Null);
    let task_response = Value::Object(task_map.clone());
    let mut stored_map = task_map;
    stored_map.insert("status".to_owned(), Value::String("completed".to_owned()));
    stored_map.insert(
        "created_at".to_owned(),
        Value::String(last_activity.clone()),
    );
    let stored_task = Value::Object(stored_map);
    persist_turn(
        &state,
        &session.username,
        &session_id,
        &title,
        &classified_intent,
        prepared
            .existing_session
            .as_ref()
            .and_then(|detail| detail.record.studio_project_id.as_deref()),
        &prepared.merged_settings,
        &last_activity,
        &redact_secrets(&prompt),
        &redact_secrets(&text),
        &agent.role,
        None,
        None,
        &telemetry_value,
        (
            telemetry.prompt_tokens,
            telemetry.completion_tokens,
            telemetry.total_tokens,
            telemetry.estimated_cost_usd,
        ),
        &model,
        &task_id,
        &stored_task,
    )
    .await?;
    let telemetry_entry = telemetry_record(
        &task_id,
        &agent.role,
        &model,
        latency_ms,
        &prompt,
        &text,
        &last_activity,
    );
    persist_turn_snapshots(&state, telemetry_entry, None).await?;
    let mut response = match task_response {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    response.insert("telemetry".to_owned(), telemetry_value);
    Ok(Json(Value::Object(response)))
}
// Lado de uma comparação (`runSide`/`formatSide` do `chatCompletionService`).
struct CompareSide {
    value: Value,
    usage: Option<(String, String, i64, i64, i64, f64)>,
}
// Executa um lado da comparação com o provedor injetado.
async fn run_compare_side(
    client: &calmon_services::provider::OpenAiClient,
    model: &str,
    system: &str,
    prompt: &str,
) -> CompareSide {
    let started = Instant::now();
    match plain_inference(client, model, system, prompt).await {
        Ok(text) => {
            let latency_ms = (started.elapsed().as_millis() as i64).max(1);
            let telemetry = estimate_inference_telemetry(InferenceTelemetryInput {
                model: model.to_owned(),
                provider: Some("openai_compatible".to_owned()),
                prompt_chars: js_len(prompt) + js_len(system),
                completion_chars: js_len(&text),
                latency_ms,
                ttft_ms: None,
                prompt_tokens: None,
                completion_tokens: None,
            });
            let mut telemetry_value = serde_json::to_value(&telemetry).unwrap_or(Value::Null);
            calmon_storage::normalize_js_numbers(&mut telemetry_value);
            CompareSide {
                value: serde_json::json!({
                    "requested_model": model,
                    "model_used": model,
                    "provider": "openai_compatible",
                    "execution_mode": "CLOUD",
                    "text": text,
                    "reasoning": "",
                    "telemetry": telemetry_value,
                    "error": Value::Null,
                }),
                usage: Some((
                    "openai_compatible".to_owned(),
                    model.to_owned(),
                    telemetry.prompt_tokens,
                    telemetry.completion_tokens,
                    telemetry.total_tokens,
                    telemetry.estimated_cost_usd,
                )),
            }
        }
        Err(message) => CompareSide {
            value: serde_json::json!({
                "requested_model": model,
                "model_used": model,
                "provider": "error",
                "execution_mode": "ONLINE",
                "text": "",
                "reasoning": "",
                "telemetry": Value::Null,
                "error": redact_secrets(&message),
            }),
            usage: None,
        },
    }
}
// `POST /chat/compare`.
async fn compare_chat(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, ChatError> {
    contain(ContainmentKind::ChatInference, &headers)?;
    chat_rate_gate(
        &state,
        &session.username,
        Some("Limite de requisições atingido. Aguarde alguns segundos."),
    )?;
    let body = body_object(body);
    let object = strict_object(
        &body,
        &["prompt", "left_model", "right_model", "system_prompt"],
    )?;
    let prompt = required_trimmed_string(&object, "prompt", 32_000)?;
    let left_model =
        optional_model(&object, "left_model")?.unwrap_or_else(|| "gemini-4-hydrogen".to_owned());
    let right_model = optional_model(&object, "right_model")?
        .unwrap_or_else(|| "gemini-3.1-flash-lite".to_owned());
    let system_prompt = optional_string(&object, "system_prompt", 6_000, false)?
        .flatten()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| {
            "Responda em português do Brasil com clareza, objetividade e boa estrutura Markdown."
                .to_owned()
        });
    let system_prompt = js_slice(&system_prompt, 6_000);
    let runtime = state
        .assistant_loop
        .clone()
        .ok_or_else(|| ApiError::service_unavailable("Runtime do assistente não configurado."))?;
    let (left, right) = tokio::join!(
        run_compare_side(&runtime.client, &left_model, &system_prompt, &prompt),
        run_compare_side(&runtime.client, &right_model, &system_prompt, &prompt),
    );
    let owner = session.username;
    let sides: Vec<&CompareSide> = vec![&left, &right];
    for side in sides {
        if let Some((provider, model_used, prompt_tokens, completion_tokens, total_tokens, cost)) =
            side.usage.clone()
        {
            let owner = owner.clone();
            run_write(&state, move |repo| {
                repo.record_usage_ledger(RecordUsageLedgerInput {
                    owner_user_id: &owner,
                    provider: Some(&provider),
                    model: Some(&model_used),
                    prompt_tokens,
                    completion_tokens,
                    total_tokens,
                    cost_usd: cost,
                })
                .map(|_| ())
            })
            .await?;
        }
    }
    Ok(Json(serde_json::json!({
        "prompt": prompt,
        "left": left.value,
        "right": right.value,
    })))
}
// `z.string().trim().min(1).max(128).optional()` dos modelos do compare.
fn optional_model(object: &Map<String, Value>, key: &str) -> Result<Option<String>, ChatError> {
    match object.get(key) {
        None => Ok(None),
        Some(Value::String(text)) => {
            let trimmed = js_trim(text);
            if trimmed.is_empty() {
                return Err(validation_error(
                    key,
                    "Too small: expected string to have >= 1 characters",
                ));
            }
            if js_len(trimmed) > 128 {
                return Err(validation_error(
                    key,
                    "Too big: expected string to have <= 128 characters",
                ));
            }
            Ok(Some(trimmed.to_owned()))
        }
        Some(other) => Err(validation_error(
            key,
            format!(
                "Invalid input: expected string, received {}",
                json_type_name(other)
            ),
        )),
    }
}
#[cfg(test)]
mod tests {
    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::{build_app, state::AppState};
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use tower::ServiceExt;
    const SESSION: &str = "sess-ana";
    struct Response {
        status: StatusCode,
        content_type: Option<String>,
        content_disposition: Option<String>,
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
        let content_disposition = response
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .map(|value| value.to_str().unwrap().to_owned());
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8(body.to_vec()).unwrap();
        let json = serde_json::from_str(&text).unwrap_or(Value::Null);
        Response {
            status,
            content_type,
            content_disposition,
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
        "CREATE TABLE app_state_snapshots (
            namespace TEXT PRIMARY KEY,
            payload_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )",
        "CREATE TABLE app_tasks (
            task_id TEXT PRIMARY KEY,
            session_id TEXT,
            user_prompt TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'completed',
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL
        )",
        "CREATE TABLE usage_ledger (
            id TEXT PRIMARY KEY,
            owner_user_id TEXT NOT NULL,
            provider TEXT NOT NULL DEFAULT 'gemini',
            model TEXT NOT NULL DEFAULT '',
            prompt_tokens INTEGER NOT NULL DEFAULT 0,
            completion_tokens INTEGER NOT NULL DEFAULT 0,
            total_tokens INTEGER NOT NULL DEFAULT 0,
            cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )",
        "CREATE TABLE provider_vault_keys (
            id TEXT PRIMARY KEY,
            owner_user_id TEXT NOT NULL,
            provider TEXT NOT NULL,
            label TEXT NOT NULL,
            encrypted_api_key TEXT NOT NULL DEFAULT '',
            masked_key TEXT NOT NULL,
            base_url TEXT NOT NULL DEFAULT '',
            default_model TEXT NOT NULL DEFAULT '',
            is_active INTEGER NOT NULL DEFAULT 1,
            is_default INTEGER NOT NULL DEFAULT 0,
            last_tested_at TEXT,
            last_test_status TEXT,
            last_test_message TEXT,
            updated_at TEXT NOT NULL
        )",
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
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "chat",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }
    const RUNS_DDL: &str = "
        CREATE TABLE agent_runs (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          user_id TEXT NOT NULL DEFAULT 'admin',
          agent_role TEXT NOT NULL DEFAULT 'calmon_master',
          agent_name TEXT NOT NULL DEFAULT 'calmon',
          prompt TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'queued',
          model_used TEXT NOT NULL DEFAULT '',
          execution_mode TEXT NOT NULL DEFAULT 'hybrid',
          current_step_index INTEGER NOT NULL DEFAULT 0,
          total_steps INTEGER NOT NULL DEFAULT 0,
          final_summary TEXT NOT NULL DEFAULT '',
          checkpoint_json TEXT NOT NULL DEFAULT '{}',
          error_message TEXT,
          started_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          finished_at TEXT
        );
        CREATE TABLE agent_run_steps (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
          step_index INTEGER NOT NULL,
          kind TEXT NOT NULL,
          title TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending',
          duration_ms INTEGER NOT NULL DEFAULT 0,
          input_summary TEXT NOT NULL DEFAULT '',
          output_summary TEXT NOT NULL DEFAULT '',
          checkpoint_payload_json TEXT NOT NULL DEFAULT '{}',
          started_at TEXT NOT NULL,
          finished_at TEXT
        );
        CREATE TABLE run_artifacts (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
          session_id TEXT NOT NULL,
          user_id TEXT NOT NULL DEFAULT 'admin',
          title TEXT NOT NULL,
          kind TEXT NOT NULL DEFAULT 'markdown',
          mime_type TEXT NOT NULL DEFAULT 'text/plain',
          storage_driver TEXT NOT NULL DEFAULT 'local',
          storage_key TEXT NOT NULL,
          size_bytes INTEGER NOT NULL DEFAULT 0,
          sha256 TEXT NOT NULL DEFAULT '',
          preview_text TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE TABLE sandbox_sessions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL DEFAULT 'admin',
          run_id TEXT,
          driver TEXT NOT NULL DEFAULT 'local_confined',
          command TEXT NOT NULL,
          cwd TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'completed',
          exit_code INTEGER,
          stdout_excerpt TEXT NOT NULL DEFAULT '',
          stderr_excerpt TEXT NOT NULL DEFAULT '',
          duration_ms INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
    ";
    const RUNS_SEED: &str = "
        INSERT INTO agent_runs (id, session_id, user_id, agent_role, agent_name, prompt, status,
            model_used, execution_mode, current_step_index, total_steps, final_summary,
            checkpoint_json, error_message, started_at, updated_at, finished_at) VALUES
        ('run_a1','s1','ana','maestro','Maestro','pedido 1','completed','gpt','CLOUD',1,2,'resumo',
            '{\"stage\":\"completed\"}',NULL,'2026-01-03T00:00:00.000Z','2026-01-03T00:00:00.000Z','2026-01-03T00:00:00.000Z'),
        ('run_a2','s2','ana','maestro','Maestro','pedido 2','failed','','hybrid',0,1,'',
            '{}','falha','2026-01-04T00:00:00.000Z','2026-01-04T00:00:00.000Z',NULL),
        ('run_a3','s1','ana','maestro','Maestro','pedido 3','paused','','hybrid',0,0,'',
            '{}',NULL,'2026-01-06T00:00:00.000Z','2026-01-06T00:00:00.000Z',NULL),
        ('run_c1','s3','carla','maestro','Maestro','pedido 4','interrupted','','hybrid',0,0,'',
            '{}',NULL,'2026-01-05T00:00:00.000Z','2026-01-05T00:00:00.000Z',NULL);
        INSERT INTO agent_run_steps (id, run_id, step_index, kind, title, status, duration_ms,
            input_summary, output_summary, checkpoint_payload_json, started_at, finished_at) VALUES
        ('step_a1_0','run_a1',0,'plan','Plano','completed',10,'in','out','{}',
            '2026-01-03T00:00:01.000Z','2026-01-03T00:00:01.000Z'),
        ('step_a1_1','run_a1',1,'sandbox','Sandbox','completed',30,'in','out','{}',
            '2026-01-03T00:00:02.000Z','2026-01-03T00:00:02.000Z'),
        ('step_a2_0','run_a2',0,'mcp','MCP','failed',0,'in','out','{}',
            '2026-01-04T00:00:01.000Z','2026-01-04T00:00:01.000Z');
        INSERT INTO run_artifacts (id, run_id, session_id, user_id, title, kind, mime_type,
            storage_driver, storage_key, size_bytes, sha256, preview_text, created_at) VALUES
        ('art_a1','run_a1','s1','ana','Relatório final','markdown','text/markdown',
            'local_confined','ana/run_a1/arquivo.md',9,'sha','# conteudo','2026-01-03T00:00:03.000Z');
    ";
    /// Cria as tabelas de runs e semeia dados de dois donos no banco do fixture.
    async fn runs_app() -> (AppState, Fixture) {
        let (state, fixture) = chat_app().await;
        let repo = calmon_storage::DurableRunsRepository::writable(fixture.db.path()).unwrap();
        repo.connection().execute_batch(RUNS_DDL).unwrap();
        repo.connection().execute_batch(RUNS_SEED).unwrap();
        (state, fixture)
    }
    /// Diretório de artefatos do fixture (pai do `brain.db`).
    fn artifacts_dir(fixture: &Fixture) -> std::path::PathBuf {
        fixture.db.path().parent().unwrap().join("artifacts")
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
            (Method::GET, "/api/v1/chat/runs"),
            (Method::GET, "/api/v1/chat/runs/stats"),
            (Method::GET, "/api/v1/chat/runs/run_a1"),
            (Method::POST, "/api/v1/chat/runs/run_a1/sandbox"),
            (Method::POST, "/api/v1/chat/runs/run_a1/resume"),
            (
                Method::GET,
                "/api/v1/chat/runs/run_a1/artifacts/art_a1/download",
            ),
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
    async fn detalhe_le_tasks_do_sqlite_e_isola_dono() {
        let (state, fixture) = chat_app().await;
        let repo = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        repo.connection().execute(
            "INSERT INTO app_tasks (task_id, session_id, user_prompt, status, payload_json, created_at)
             VALUES ('t1', 's1', 'fazer', 'completed', '{\"task_id\":\"t1\"}', '2026-01-01T00:00:00.000Z')",
            [],
        ).unwrap();
        let response = send(
            state.clone(),
            Method::GET,
            "/api/v1/chat/sessions/s1",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["tasks"], json!([{"task_id":"t1"}]));
        let other = send(
            state,
            Method::GET,
            "/api/v1/chat/sessions/s3",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(other.status, StatusCode::NOT_FOUND);
        assert_eq!(other.json["code"], "not_found");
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
        assert_eq!(
            response.content_type.as_deref(),
            Some("text/markdown; charset=utf-8")
        );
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
    async fn busca_do_owner_e_lista_tasks_direto_do_sqlite() {
        let (state, fixture) = chat_app().await;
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
        let repo = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        repo.connection().execute(
            "INSERT INTO app_tasks (task_id, session_id, user_prompt, status, payload_json, created_at)
             VALUES ('t1', 's1', 'fazer', 'completed', '{\"task_id\":\"t1\",\"user_prompt\":\"fazer\",\"status\":\"completed\"}', '2026-01-01T00:00:00.000Z')",
            [],
        ).unwrap();
        let tasks = send(
            state,
            Method::GET,
            "/api/v1/tasks",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(tasks.status, StatusCode::OK);
        assert_eq!(tasks.json[0]["id"], "t1");
        assert_eq!(tasks.json[0]["is_completed"], true);
    }
    #[tokio::test]
    async fn escritas_nao_sao_expostas_sem_a_flag() {
        let (state, _fixture) = chat_app().await;
        let auth = [("x-calmon-session", SESSION)];
        for (method, uri, expected) in [
            (
                Method::PATCH,
                "/api/v1/chat/sessions/s1",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::DELETE,
                "/api/v1/chat/sessions/s1",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::POST,
                "/api/v1/chat/sessions/s1/fork",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/chat/sessions/s1/branch",
                StatusCode::NOT_FOUND,
            ),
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
        let fork_id = forked.json["session"]["session_id"]
            .as_str()
            .unwrap()
            .to_owned();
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
    #[tokio::test]
    async fn runs_lista_filtra_por_sessao_e_limita() {
        let (state, _fixture) = runs_app().await;
        let auth = [("x-calmon-session", SESSION)];
        let all = send(state.clone(), Method::GET, "/api/v1/chat/runs", &auth, None).await;
        assert_eq!(all.status, StatusCode::OK);
        let runs = all.json["runs"].as_array().unwrap();
        assert_eq!(runs.len(), 3, "só os runs da ana");
        assert_eq!(runs[0]["id"], "run_a3");
        assert_eq!(runs[2]["id"], "run_a1");
        assert_eq!(all.json["recoverable_count"], 1);
        // checkpoint_json sai como string, igual ao modelo do Node.
        assert_eq!(runs[2]["checkpoint_json"], "{\"stage\":\"completed\"}");
        let by_session = send(
            state.clone(),
            Method::GET,
            "/api/v1/chat/runs?session_id=s1",
            &auth,
            None,
        )
        .await;
        assert_eq!(by_session.json["runs"].as_array().unwrap().len(), 2);
        let limited = send(
            state.clone(),
            Method::GET,
            "/api/v1/chat/runs?limit=1",
            &auth,
            None,
        )
        .await;
        assert_eq!(limited.json["runs"].as_array().unwrap().len(), 1);
        // `limit=0` cai no default 40 do repositório (0 é falsy no Node).
        let zero = send(state, Method::GET, "/api/v1/chat/runs?limit=0", &auth, None).await;
        assert_eq!(zero.json["runs"].as_array().unwrap().len(), 3);
    }
    #[tokio::test]
    async fn runs_stats_agrega_como_o_node() {
        let (state, _fixture) = runs_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/chat/runs/stats",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["total_runs"], 3);
        assert_eq!(response.json["completed_runs"], 1);
        assert_eq!(response.json["failed_runs"], 1);
        assert_eq!(response.json["recoverable_runs"], 1);
        assert_eq!(response.json["sandbox_steps"], 1);
        assert_eq!(response.json["mcp_steps"], 1);
        assert_eq!(response.json["artifacts_count"], 1);
        // (10 + 30 + 0) / 3 = 13.33 → 13
        assert_eq!(response.json["avg_step_ms"], 13);
        assert_eq!(response.json["sandbox_driver"], "local_confined");
        assert_eq!(response.json["storage_driver"], "local_confined");
        let expected_queue = if std::env::var("REDIS_URL")
            .map(|value| !value.trim().is_empty())
            .unwrap_or(false)
        {
            "redis_distributed"
        } else {
            "sqlite_durable"
        };
        assert_eq!(response.json["queue_driver"], expected_queue);
    }
    #[tokio::test]
    async fn runs_detalhe_com_404_de_outro_dono() {
        let (state, _fixture) = runs_app().await;
        let auth = [("x-calmon-session", SESSION)];
        let response = send(
            state.clone(),
            Method::GET,
            "/api/v1/chat/runs/run_a1",
            &auth,
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["run"]["id"], "run_a1");
        assert_eq!(response.json["steps"].as_array().unwrap().len(), 2);
        assert_eq!(response.json["artifacts"][0]["id"], "art_a1");
        let other = send(state, Method::GET, "/api/v1/chat/runs/run_c1", &auth, None).await;
        assert_eq!(other.status, StatusCode::NOT_FOUND);
        assert_eq!(
            other.json["detail"],
            "Execução não encontrada ou sem permissão de acesso."
        );
    }
    #[tokio::test]
    async fn runs_sandbox_bloqueia_e_persiste_sessao_e_passo() {
        let (state, fixture) = runs_app().await;
        let (writer, _lease_dir) = chat_writer(fixture.db.path(), 500);
        let state = state.with_chat_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let blocked = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat/runs/run_a1/sandbox",
            &auth,
            Some(r#"{"command":"cat","args":["../segredo"]}"#),
        )
        .await;
        assert_eq!(blocked.status, StatusCode::OK);
        assert_eq!(blocked.json["allowed"], false);
        assert!(blocked.json["reason"]
            .as_str()
            .unwrap()
            .contains("Path traversal bloqueado"));
        assert_eq!(blocked.json["session"]["status"], "blocked");
        assert_eq!(blocked.json["session"]["duration_ms"], 0);
        assert!(blocked.json["session"]["id"]
            .as_str()
            .unwrap()
            .starts_with("sbx_"));
        assert_eq!(blocked.json["step"]["kind"], "sandbox");
        assert_eq!(blocked.json["step"]["status"], "failed");
        assert_eq!(blocked.json["step"]["title"], "Sandbox · cat ../segredo");
        assert_eq!(blocked.json["detail"]["steps"].as_array().unwrap().len(), 3);
        let repo = calmon_storage::DurableRunsRepository::writable(fixture.db.path()).unwrap();
        assert_eq!(
            repo.list_sandbox_sessions(Some("ana"), None).unwrap().len(),
            1
        );
        let kill = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat/runs/run_a1/sandbox",
            &[("x-calmon-session", SESSION), ("x-calmon-kill-switch", "1")],
            Some(r#"{"command":"ls"}"#),
        )
        .await;
        assert_eq!(kill.status, StatusCode::LOCKED);
        assert_eq!(kill.json["code"], "kill_switch_active");
        assert_eq!(
            kill.json["detail"],
            "Kill Switch Global ativo: execução no Sandbox está contida."
        );
        let missing = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat/runs/run_inexistente/sandbox",
            &auth,
            Some(r#"{"command":"ls"}"#),
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        let invalid = send(
            state,
            Method::POST,
            "/api/v1/chat/runs/run_a1/sandbox",
            &auth,
            Some(r#"{"command":"   ","args":["ok"],"extra":1}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(invalid.json["error"]["code"], "validation_error");
    }
    #[tokio::test]
    async fn runs_sandbox_sem_escritor_responde_503() {
        let (state, _fixture) = runs_app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/chat/runs/run_a1/sandbox",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"command":"ls"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "service_unavailable");
    }
    #[tokio::test]
    async fn runs_resume_sem_provedor_faz_replay_local() {
        let (state, fixture) = runs_app().await;
        let (writer, _lease_dir) = chat_writer(fixture.db.path(), 500);
        let state = state.with_chat_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let response = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat/runs/run_a2/resume",
            &auth,
            Some(r#"{"from_step_index":0}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["run"]["status"], "completed");
        assert_eq!(
            response.json["run"]["model_used"],
            "checkpoint_local_replay"
        );
        assert_eq!(response.json["run"]["execution_mode"], "LOCAL");
        assert_eq!(response.json["run"]["error_message"], Value::Null);
        assert!(response.json["run"]["final_summary"]
            .as_str()
            .unwrap()
            .contains("Checkpoint #1 restaurado"));
        let steps = response.json["steps"].as_array().unwrap();
        assert_eq!(steps.len(), 4);
        assert_eq!(steps[1]["title"], "Retomado do checkpoint #1 (MCP)");
        assert_eq!(steps[2]["kind"], "model");
        assert_eq!(steps[3]["kind"], "response");
        let missing = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat/runs/run_inexistente/resume",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json["detail"],
            "Execução não encontrada para retomada."
        );
        let invalid = send(
            state,
            Method::POST,
            "/api/v1/chat/runs/run_a2/resume",
            &auth,
            Some(r#"{"from_step_index":1.5}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            invalid.json["error"]["fields"]["from_step_index"],
            "Invalid input: expected int, received number"
        );
    }
    #[tokio::test]
    async fn runs_download_de_artefato() {
        let (state, fixture) = runs_app().await;
        let dir = artifacts_dir(&fixture).join("ana/run_a1");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("arquivo.md"), "# conteudo").unwrap();
        let auth = [("x-calmon-session", SESSION)];
        let response = send(
            state.clone(),
            Method::GET,
            "/api/v1/chat/runs/run_a1/artifacts/art_a1/download",
            &auth,
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.text, "# conteudo");
        assert_eq!(response.content_type.as_deref(), Some("text/markdown"));
        assert_eq!(
            response.content_disposition.as_deref(),
            Some("attachment; filename=\"Relat_rio_final\"")
        );
        let wrong_artifact = send(
            state.clone(),
            Method::GET,
            "/api/v1/chat/runs/run_a1/artifacts/art_x/download",
            &auth,
            None,
        )
        .await;
        assert_eq!(wrong_artifact.status, StatusCode::NOT_FOUND);
        assert_eq!(
            wrong_artifact.json["detail"],
            "Artefato não encontrado nesta execução."
        );
        let wrong_run = send(
            state.clone(),
            Method::GET,
            "/api/v1/chat/runs/run_c1/artifacts/art_a1/download",
            &auth,
            None,
        )
        .await;
        assert_eq!(wrong_run.status, StatusCode::NOT_FOUND);
        assert_eq!(wrong_run.json["detail"], "Execução não encontrada.");
        std::fs::remove_file(dir.join("arquivo.md")).unwrap();
        let missing_object = send(
            state,
            Method::GET,
            "/api/v1/chat/runs/run_a1/artifacts/art_a1/download",
            &auth,
            None,
        )
        .await;
        assert_eq!(missing_object.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing_object.json["detail"],
            "Objeto não encontrado no storage."
        );
    }
    #[test]
    fn orquestracao_explicita_aceita_mais_de_tres_especialistas() {
        use crate::control_plane::orchestration::{
            plan_multi_agent_execution, select_secondary_agents, OrchestrationMode,
            PlanMultiAgentOptions, DEFAULT_SECONDARY_AGENT_LIMIT,
        };
        let agent = |role: &str, name: &str, proper: &str, handle: &str| {
            serde_json::from_value::<crate::control_plane::turn_context::TurnAgent>(json!({
                "role": role,
                "name": name,
                "proper_name": proper,
                "handle": handle,
                "mission": "missão de teste",
                "mascot": { "id": "m", "color": "#000000", "accessory": "", "mood": "idle" }
            }))
            .expect("agente de teste")
        };
        let agents = vec![
            agent(
                "calmon_master",
                "Maestro Orquestrador",
                "Maestro",
                "@maestro",
            ),
            agent(
                "software_architect",
                "Arquiteto de Software",
                "Vega",
                "@vega",
            ),
            agent(
                "sentinel_security",
                "Segurança & Auditoria",
                "Kira",
                "@kira",
            ),
            agent("ux_ui_designer", "Designer UX/UI", "Lia", "@lia"),
            agent("research_analyst", "Pesquisa & Análise", "Atlas", "@atlas"),
            agent(
                "presentation_creator",
                "Slides & Apresentações",
                "Dante",
                "@dante",
            ),
        ];
        let mut settings = serde_json::Map::new();
        settings.insert(
            "orchestration".to_owned(),
            json!({
                "enabled": true,
                "mode": "roundtable",
                "agents": [
                    "software_architect",
                    "sentinel_security",
                    "ux_ui_designer",
                    "research_analyst",
                    "presentation_creator"
                ]
            }),
        );
        let mut plan = plan_multi_agent_execution(
            "oi",
            &agents,
            "Calmon IA",
            &PlanMultiAgentOptions::default(),
        );
        super::apply_orchestration_settings(&mut plan, &agents, None, "Calmon IA", &settings);
        assert_eq!(plan.mode, OrchestrationMode::Roundtable);
        assert_eq!(plan.invoked_agents.len(), 6);
        assert_eq!(plan.invoked_agents[0].role, "calmon_master");
        let secondary =
            select_secondary_agents(&plan, "calmon_master", DEFAULT_SECONDARY_AGENT_LIMIT);
        assert_eq!(secondary.len(), 5);
        assert_eq!(
            secondary
                .iter()
                .map(|agent| agent.role.as_str())
                .collect::<Vec<_>>(),
            vec![
                "software_architect",
                "sentinel_security",
                "ux_ui_designer",
                "research_analyst",
                "presentation_creator",
            ]
        );
    }
    // ---- `POST /chat/stream` (SSE) contra um provedor falso ----
    use crate::control_plane::assistant_loop::AssistantRuntime;
    use axum::body::Bytes;
    use axum::extract::State as AxumState;
    use axum::response::Response as AxumResponse;
    use axum::routing::post as axum_post;
    use axum::Router as AxumRouter;
    use calmon_services::provider::OpenAiClient;
    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex};
    use tokio::net::TcpListener;
    #[derive(Clone)]
    struct FakeProvider {
        scripts: Arc<Mutex<VecDeque<String>>>,
        captured: Arc<Mutex<Vec<Value>>>,
    }
    async fn provider_handler(
        AxumState(fake): AxumState<FakeProvider>,
        body: Bytes,
    ) -> AxumResponse {
        fake.captured
            .lock()
            .map(|mut captured| captured.push(serde_json::from_slice(&body).unwrap_or(Value::Null)))
            .ok();
        let script = fake
            .scripts
            .lock()
            .ok()
            .and_then(|mut scripts| scripts.pop_front())
            .unwrap_or_default();
        AxumResponse::builder()
            .status(StatusCode::OK)
            .header("content-type", "text/event-stream")
            .body(Body::from(script))
            .unwrap_or_default()
    }
    async fn spawn_fake(
        scripts: Vec<String>,
    ) -> (String, tokio::task::JoinHandle<()>, Arc<Mutex<Vec<Value>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("porta");
        let address = listener.local_addr().expect("endereço");
        let fake = FakeProvider {
            scripts: Arc::new(Mutex::new(scripts.into())),
            captured: Arc::new(Mutex::new(Vec::new())),
        };
        let captured = fake.captured.clone();
        let app = AxumRouter::new()
            .route("/v1/chat/completions", axum_post(provider_handler))
            .with_state(fake);
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}/v1"), task, captured)
    }
    fn sse(payload: Value) -> String {
        format!(
            "data: {}\n\n",
            serde_json::to_string(&payload).unwrap_or_default()
        )
    }
    fn text_round(text: &str) -> String {
        [
            sse(json!({ "choices": [{ "index": 0, "delta": { "content": text } }] })),
            sse(json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }] })),
            "data: [DONE]\n\n".to_owned(),
        ]
        .concat()
    }
    /// App com runs + provedor falso + writer do chat; `scripts` alimenta o provedor.
    async fn stream_app(
        scripts: Vec<String>,
    ) -> (
        AppState,
        Fixture,
        tempfile::TempDir,
        tokio::task::JoinHandle<()>,
    ) {
        let (state, fixture) = runs_app().await;
        let (base_url, server, _captured) = spawn_fake(scripts).await;
        let client = OpenAiClient::builder(base_url, "test")
            .build()
            .expect("cliente");
        let runtime = AssistantRuntime {
            client,
            model: "test-model".to_owned(),
            max_steps: 4,
            fallback_clients: Vec::new(),
            is_local: false,
        };
        let (writer, lease_dir) = chat_writer(fixture.db.path(), 500);
        let state = state
            .with_chat_writer(writer)
            .with_assistant_loop(Arc::new(runtime));
        (state, fixture, lease_dir, server)
    }
    fn parse_sse(text: &str) -> Vec<Value> {
        text.lines()
            .filter_map(|line| line.strip_prefix("data: "))
            .filter_map(|data| serde_json::from_str::<Value>(data).ok())
            .collect()
    }
    #[tokio::test]
    async fn stream_emite_o_contrato_e_persiste_o_turno() {
        let (state, fixture, _lease_dir, server) = stream_app(vec![text_round(
            "Tudo ótimo por aqui, obrigado por perguntar!",
        )])
        .await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/chat/stream",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"prompt":"Olá, tudo bem?","session_id":"s1"}"#),
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.content_type.as_deref(), Some("text/event-stream"));
        let events = parse_sse(&response.text);
        let kinds: Vec<&str> = events
            .iter()
            .filter_map(|event| event["type"].as_str())
            .collect();
        assert_eq!(
            &kinds[..6],
            &[
                "run_started",
                "run_step",
                "run_step",
                "meta",
                "status",
                "token"
            ]
        );
        assert!(kinds.contains(&"run_completed"));
        assert_eq!(kinds.last(), Some(&"done"));
        let meta = &events[3];
        assert_eq!(meta["session_id"], "s1");
        assert_eq!(meta["orchestration_mode"], "single");
        assert_eq!(meta["selected_agents"], json!(["calmon_master"]));
        assert!(meta["task_id"].as_str().unwrap().starts_with("tsk_"));
        assert_eq!(meta["agent_meta"]["role"], "calmon_master");
        let done = events.last().unwrap();
        assert_eq!(
            done["final_summary"],
            "Tudo ótimo por aqui, obrigado por perguntar!"
        );
        assert_eq!(done["is_completed"], true);
        assert_eq!(done["orchestration_mode"], "single");
        assert_eq!(done["selected_agents"], json!(["calmon_master"]));
        assert_eq!(done["session_id"], "s1");
        assert_eq!(done["task_id"], meta["task_id"]);
        assert_eq!(done["run_id"], meta["run_id"]);
        // O pedido segue `auto`, mas o modelo efetivo é o do runtime injetado.
        assert_eq!(done["requested_model"], "auto");
        assert_eq!(done["model_used"], "test-model");
        assert!(done["user_message_id"]
            .as_str()
            .unwrap()
            .starts_with("s1_u_"));
        assert!(done["assistant_message_id"]
            .as_str()
            .unwrap()
            .starts_with("s1_a_"));
        assert!(done["telemetry"]["total_tokens"].as_i64().unwrap() > 0);
        assert_eq!(done["task_data"]["is_completed"], true);
        assert_eq!(done["task_data"]["status"], Value::Null);
        // Run durável concluído.
        let run_id = done["run_id"].as_str().unwrap();
        let runs_repo = calmon_storage::DurableRunsRepository::writable(fixture.db.path()).unwrap();
        let run = runs_repo
            .get_agent_run(run_id, Some("ana"))
            .unwrap()
            .expect("run persistido");
        assert_eq!(run.status, "completed");
        assert_eq!(run.execution_mode, "CLOUD");
        assert!(run.checkpoint_json.contains("\"stage\":\"completed\""));
        assert_eq!(runs_repo.list_agent_run_steps(run_id).unwrap().len(), 3);
        // Turno persistido: mensagens, tarefa e uso.
        let chat_repo = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        let conn = chat_repo.connection();
        let messages: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM chat_messages WHERE session_id = 's1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        // 3 mensagens semeadas pelo fixture + as 2 do turno.
        assert_eq!(messages, 5);
        let user_content: String = conn
            .query_row(
                "SELECT content FROM chat_messages WHERE id = ?1",
                [done["user_message_id"].as_str().unwrap()],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(user_content, "Olá, tudo bem?");
        let tasks: i64 = conn
            .query_row("SELECT COUNT(*) FROM app_tasks", [], |row| row.get(0))
            .unwrap();
        assert_eq!(tasks, 1);
        let usage: i64 = conn
            .query_row("SELECT COUNT(*) FROM usage_ledger", [], |row| row.get(0))
            .unwrap();
        assert_eq!(usage, 1);
        // Snapshots do estado do Node: telemetria e memória destilada.
        let telemetry_raw: String = conn
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = 'telemetry_records'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let telemetry_records: Value = serde_json::from_str(&telemetry_raw).unwrap();
        assert_eq!(telemetry_records.as_array().unwrap().len(), 1);
        assert_eq!(telemetry_records[0]["task_id"], meta["task_id"]);
        assert_eq!(telemetry_records[0]["status"], "success");
        let memories_raw: String = conn
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = 'brain_memories'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let memories: Value = serde_json::from_str(&memories_raw).unwrap();
        assert_eq!(memories.as_array().unwrap().len(), 1);
        assert!(memories[0]["id"].as_str().unwrap().starts_with("mem_"));
        assert_eq!(memories[0]["owner_user_id"], "ana");
    }
    #[tokio::test]
    async fn stream_valida_entrada_e_gates() {
        let (state, _fixture, _lease_dir, server) = stream_app(vec![text_round("ok")]).await;
        let auth = [("x-calmon-session", SESSION)];
        let missing_prompt = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat/stream",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(missing_prompt.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            missing_prompt.json["error"]["fields"]["prompt"],
            "Invalid input: expected string, received undefined"
        );
        let extra_key = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat/stream",
            &auth,
            Some(r#"{"prompt":"oi","extra":1}"#),
        )
        .await;
        assert_eq!(extra_key.status, StatusCode::UNPROCESSABLE_ENTITY);
        let bad_attachment = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat/stream",
            &auth,
            Some(
                r#"{"prompt":"oi","attachments":[{"name":"x.zip","mimeType":"application/zip"}]}"#,
            ),
        )
        .await;
        assert_eq!(bad_attachment.status, StatusCode::BAD_REQUEST);
        assert!(bad_attachment.json["detail"]
            .as_str()
            .unwrap()
            .contains("Tipo MIME não permitido"));
        let contained = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat/stream",
            &[("x-calmon-session", SESSION), ("x-calmon-kill-switch", "1")],
            Some(r#"{"prompt":"oi"}"#),
        )
        .await;
        assert_eq!(contained.status, StatusCode::LOCKED);
        assert_eq!(contained.json["code"], "kill_switch_active");
        assert_eq!(
            contained.json["detail"],
            "Kill Switch Global ativo: inferência de chat está contida."
        );
        {
            let mut activity = state.chat_activity.lock().unwrap();
            activity.seed_rate_bucket(
                "chat",
                "ana",
                crate::control_plane::chat_guard::RateLimitBucket {
                    count: 60,
                    reset_at_ms: i64::MAX / 2,
                },
            );
        }
        let limited = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat/stream",
            &auth,
            Some(r#"{"prompt":"oi"}"#),
        )
        .await;
        assert_eq!(limited.status, StatusCode::TOO_MANY_REQUESTS);
        assert!(limited.json["detail"]
            .as_str()
            .unwrap()
            .contains("Limite de mensagens"));
        server.abort();
    }
    #[tokio::test]
    async fn stream_sem_runtime_responde_503_provider_unavailable() {
        let (state, _fixture) = runs_app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/chat/stream",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"prompt":"oi"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "provider_unavailable");
    }
    // ---- chat síncrono, comparação e preflight ----
    #[tokio::test]
    async fn preflight_reflete_runtime_e_cofre() {
        let (state, fixture) = runs_app().await;
        let chat_repo = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        chat_repo
            .connection()
            .execute(
                "INSERT INTO provider_vault_keys
                    (id, owner_user_id, provider, label, masked_key, is_active, updated_at)
                 VALUES ('k1', 'ana', 'openai', 'Chave', 'sk-***', 1, '2026-01-01T00:00:00.000Z')",
                [],
            )
            .unwrap();
        let auth = [("x-calmon-session", SESSION)];
        let sem_runtime = send(
            state.clone(),
            Method::GET,
            "/api/v1/chat/preflight",
            &auth,
            None,
        )
        .await;
        assert_eq!(sem_runtime.status, StatusCode::OK);
        assert_eq!(sem_runtime.json["ready"], false);
        assert_eq!(sem_runtime.json["gemini_configured"], false);
        assert_eq!(sem_runtime.json["ollama_connected"], false);
        assert_eq!(sem_runtime.json["external_providers_count"], 1);
        assert_eq!(sem_runtime.json["default_model"], "auto");
        assert!(sem_runtime.json["guidance"]
            .as_str()
            .unwrap()
            .contains("Nenhum provedor"));
        let runtime = AssistantRuntime {
            client: OpenAiClient::builder("http://127.0.0.1:1/v1", "test")
                .build()
                .unwrap(),
            model: "meu-modelo".to_owned(),
            max_steps: 2,
            fallback_clients: Vec::new(),
            is_local: false,
        };
        let com_runtime = send(
            state.with_assistant_loop(Arc::new(runtime)),
            Method::GET,
            "/api/v1/chat/preflight",
            &auth,
            None,
        )
        .await;
        assert_eq!(com_runtime.json["ready"], true);
        assert_eq!(com_runtime.json["default_model"], "meu-modelo");
        assert_eq!(com_runtime.json["guidance"], "Pronto para conversar.");
    }
    #[tokio::test]
    async fn chat_sincrono_responde_e_persiste() {
        let (state, fixture, _lease_dir, server) =
            stream_app(vec![text_round("Resposta síncrona do provedor.")]).await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/chat",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"prompt":"Pergunta síncrona","session_id":"s1"}"#),
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.json["final_summary"],
            "Resposta síncrona do provedor."
        );
        assert_eq!(response.json["is_completed"], true);
        assert_eq!(response.json["selected_agents"], json!(["calmon_master"]));
        assert!(response.json["task_id"]
            .as_str()
            .unwrap()
            .starts_with("tsk_"));
        assert!(response.json["telemetry"]["total_tokens"].as_i64().unwrap() > 0);
        let chat_repo = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        let conn = chat_repo.connection();
        let messages: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM chat_messages WHERE session_id = 's1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(messages, 5);
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM app_tasks", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM usage_ledger", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
    }
    #[tokio::test]
    async fn chat_sincrono_502_quando_o_provedor_falha() {
        let (state, _fixture, _lease_dir, server) = stream_app(vec![format!(
            "data: {}\n\n",
            json!({ "error": { "message": "API key inválida" } })
        )])
        .await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/chat",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"prompt":"Pergunta"}"#),
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::BAD_GATEWAY);
        assert_eq!(response.json["code"], "inference_failed");
        assert!(response.json["detail"]
            .as_str()
            .unwrap()
            .contains("Configurações > Chaves de API"));
    }
    #[tokio::test]
    async fn chat_compare_roda_dois_lados_e_registra_uso() {
        let (state, fixture, _lease_dir, server) = stream_app(vec![
            text_round("parecer igual"),
            text_round("parecer igual"),
        ])
        .await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/chat/compare",
            &[("x-calmon-session", SESSION)],
            Some(
                r#"{"prompt":"Compare os dois","left_model":"modelo-a","right_model":"modelo-b"}"#,
            ),
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["prompt"], "Compare os dois");
        assert_eq!(response.json["left"]["requested_model"], "modelo-a");
        assert_eq!(response.json["right"]["requested_model"], "modelo-b");
        assert_eq!(response.json["left"]["text"], "parecer igual");
        assert_eq!(response.json["right"]["text"], "parecer igual");
        assert_eq!(response.json["left"]["error"], Value::Null);
        assert_eq!(response.json["right"]["provider"], "openai_compatible");
        let chat_repo = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        let usage: i64 = chat_repo
            .connection()
            .query_row("SELECT COUNT(*) FROM usage_ledger", [], |row| row.get(0))
            .unwrap();
        assert_eq!(usage, 2);
    }
    #[tokio::test]
    async fn chat_sincrono_e_compare_validam_gates() {
        let (state, _fixture, _lease_dir, server) = stream_app(vec![]).await;
        let auth = [("x-calmon-session", SESSION)];
        let sem_prompt = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(sem_prompt.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            sem_prompt.json["error"]["fields"]["prompt"],
            "Invalid input: expected string, received undefined"
        );
        let extra = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat",
            &auth,
            Some(r#"{"prompt":"oi","extra":1}"#),
        )
        .await;
        assert_eq!(extra.status, StatusCode::UNPROCESSABLE_ENTITY);
        let compare_invalido = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat/compare",
            &auth,
            Some(r#"{"prompt":"oi","left_model":"  "}"#),
        )
        .await;
        assert_eq!(compare_invalido.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            compare_invalido.json["error"]["fields"]["left_model"],
            "Too small: expected string to have >= 1 characters"
        );
        let contained = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat",
            &[("x-calmon-session", SESSION), ("x-calmon-kill-switch", "1")],
            Some(r#"{"prompt":"oi"}"#),
        )
        .await;
        assert_eq!(contained.status, StatusCode::LOCKED);
        assert_eq!(contained.json["code"], "kill_switch_active");
        {
            let mut activity = state.chat_activity.lock().unwrap();
            activity.seed_rate_bucket(
                "chat",
                "ana",
                crate::control_plane::chat_guard::RateLimitBucket {
                    count: 60,
                    reset_at_ms: i64::MAX / 2,
                },
            );
        }
        let limited = send(
            state,
            Method::POST,
            "/api/v1/chat/compare",
            &auth,
            Some(r#"{"prompt":"oi"}"#),
        )
        .await;
        assert_eq!(limited.status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(
            limited.json["detail"],
            "Limite de requisições atingido. Aguarde alguns segundos."
        );
        server.abort();
    }
}
