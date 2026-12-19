//! Domínio `agents` (server/routes/agentsRouter.ts) — Lote N da Fase 4.
//!
//! ## Enumeração das 32 rotas
//!
//! | # | Rota | Auth | Estado / banco | Situação |
//! |---|---|---|---|---|
//! | 1 | `GET /agents` | sessão | `agents_list` + provisão + semeadura | adiada (provisão/semeadura escrevem) |
//! | 2 | `GET /agents/cores` | sessão | `agent_cores` + provisão + semeadura | adiada (idem) |
//! | 3 | `GET /agents/:role/core` | sessão | `agent_cores` (semeia se ausente) | adiada (escrita incidental) |
//! | 4 | `PUT /agents/:role/core` | sessão | `agent_cores` + `agent_routes` + `agents_list` + disco | adiada (multi-namespace + disco) |
//! | 5 | `POST /agents` | sessão | `agents_list` + `skills_list` + `agent_versions` | adiada (multi-namespace) |
//! | 6 | `GET /agents/:role` | sessão | `agents_list` | **migrada** (header interno) |
//! | 7 | `PUT /agents/:role/config` | sessão | `agents_list` + `agent_versions` + rotas + core | adiada (multi-namespace) |
//! | 8 | `PUT /agents/:role/skills` | sessão | `agents_list` + `skills_list` + versões | adiada (multi-namespace) |
//! | 9 | `DELETE /agents/:role` | sessão | `agents_list` + `agent_versions` + `skills_list` | adiada (multi-namespace) |
//! | 10 | `GET /agents/:role/versions` | sessão | `agent_versions` | **migrada** (header interno) |
//! | 11 | `POST /agents/:role/rollback` | sessão | `agents_list` + `agent_versions` | adiada (multi-namespace) |
//! | 12 | `GET /agent-routes` | sessão | `agent_routes` (por dono) | **migrada** (header interno) |
//! | 13 | `PUT /agent-routes/:role` | sessão | `agent_routes` (por dono) | **migrada sob flag** |
//! | 14 | `DELETE /agent-routes/:role` | sessão | `agent_routes` (por dono) | **migrada sob flag** |
//! | 15 | `GET /agents/:role/memories` | sessão | `agent_memories` (por dono) | **migrada** (header interno) |
//! | 16 | `POST /agents/:role/memories` | sessão | `agent_memories` (por dono) | **migrada sob flag** |
//! | 17 | `DELETE /agents/:role/memories/:memoryId` | sessão | `agent_memories` (por dono) | **migrada sob flag** |
//! | 18 | `GET /agents/:role/package` | sessão | `agent_cores` + `agent_references` + blueprint (semeia) | adiada (semeadura/blueprint) |
//! | 19 | `PUT /agents/:role/package` | sessão | `agent_cores` + `agent_references` + disco | adiada (disco + blueprint + cota) |
//! | 20 | `POST /agents/:role/package/restore` | sessão | idem 19 | adiada (idem) |
//! | 21 | `GET /agents/:role/references` | sessão | `agent_references` | **migrada** (SQLite read-only) |
//! | 22 | `GET /agents/:role/references/:referencePath` | sessão | `agent_references` | **migrada** (SQLite read-only) |
//! | 23 | `PUT /agents/:role/references/:referencePath` | sessão | `agent_references` + arquivos + auditoria | adiada (disco + auditoria) |
//! | 24 | `DELETE /agents/:role/references/:referencePath` | sessão | idem 23 | adiada (idem) |
//! | 25 | `GET /agents/:role/package/export` | sessão | núcleo + referências → ZIP | adiada (binário) |
//! | 26 | `POST /agents/:role/package/import` | sessão | ZIP + núcleo + referências | adiada (binário) |
//! | 27 | `POST /agents/:role/playground` | sessão | IA + histórico | **migrada sob flag** (`CALMON_RUST_ASSISTANT_LOOP`) |
//! | 28 | `POST /agents/:role/task` | sessão | IA + histórico + `app_tasks` | **migrada sob flag** (runtime + lease `agents`) |
//! | 29 | `POST /agents/:role/stream` | sessão | IA + SSE | **migrada sob flag** (`CALMON_RUST_ASSISTANT_LOOP` + lease `agents`) |
//! | 30 | `POST /agents/apply-model-recommendations` | sessão | `agents_list` | **migrada sob flag** |
//! | 31 | `GET /agents/:role/history` | sessão | `agent_conversation_history` (por dono) | **migrada** (SQLite read-only) |
//! | 32 | `GET /tools` | sessão | constante `capabilityManifest()` | **migrada** (estática) |
//!
//! ## Estado do Node via headers internos
//!
//! `X-Calmon-Agents-List`, `X-Calmon-Agent-Versions`, `X-Calmon-Agent-Routes`,
//! `X-Calmon-Agent-Memories` e `X-Calmon-Hybrid-Config` (só na escrita de rota).
//! Ausente → 503 (o Node é a fonte da verdade); inválido ou acima do teto →
//! 400. O proxy OMITE estado acima do teto (nunca trunca) e o fallback Express
//! preserva o contrato externo.
//!
//! ## Escopo por dono
//!
//! Produto single-user (ADR-015): o catálogo é compartilhado e memórias,
//! histórico e rotas são do dono da sessão, como em `agentOwnerScope.ts`.
//!
//! ## Normalizações declaradas
//!
//! - O contrato normaliza só campos voláteis (timestamps ISO e ids `mem_<ms>`).
//! - `?session_id` repetido: o Express stringifica o array (`"a,b"`); a
//!   extração do Axum responde 400 para a chave duplicada (caso não exercitado).
//! - O corte de 64 do dono é UTF-16 (`js_slice`); um par substituto partido é
//!   descartado inteiro (o JS manteria o high surrogate).
//! - `POST /agents/:role/memories` espalha apenas corpo objeto (o Express
//!   espalharia índices de array/string; não é caso de uso da API).

use std::sync::OnceLock;

use axum::extract::{Extension, Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use calmon_storage::{
    agent_memory_key, infer_external_provider_from_model, is_gemini_model_id,
    is_valid_agent_role_slug, js_string, js_truthy, normalize_agent_role_slug,
    normalize_persisted_agent_memory_entries, normalize_reference_path, AgentReference,
    AgentsRepository, StorageError,
};
use serde::Deserialize;
use serde_json::{Map, Value};

use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, SessionUser,
};
use crate::error::ApiError;
use crate::state::AppState;

/// `serverState.agentsList` serializado pelo proxy.
const AGENTS_HEADER: &str = "x-calmon-agents-list";
/// `Array.from(serverState.agentVersions.entries())`.
const AGENT_VERSIONS_HEADER: &str = "x-calmon-agent-versions";
/// `serverState.agentRoutes`.
const AGENT_ROUTES_HEADER: &str = "x-calmon-agent-routes";
/// `Array.from(serverState.agentMemories.entries())`.
const AGENT_MEMORIES_HEADER: &str = "x-calmon-agent-memories";
/// `serverState.hybridConfig` (só `default_model` é usado).
const HYBRID_CONFIG_HEADER: &str = "x-calmon-hybrid-config";

/// Mesmo teto da lista de agentes do domínio `sync`.
pub const MAX_AGENTS_HEADER_BYTES: usize = 32_768;
/// Histórico de versões por papel (só o papel pedido é lido).
pub const MAX_AGENT_VERSIONS_HEADER_BYTES: usize = 12_288;
/// Rotas de modelo (por dono).
pub const MAX_AGENT_ROUTES_HEADER_BYTES: usize = 8_192;
/// Memórias de agente (chave composta + listas).
pub const MAX_AGENT_MEMORIES_HEADER_BYTES: usize = 32_768;
/// Configuração híbrida (mesmo teto do `sync`).
pub const MAX_HYBRID_CONFIG_HEADER_BYTES: usize = 2_048;

pub fn router(state: AppState) -> Router<AppState> {
    let mut routes = Router::new()
        .route("/api/v1/agents/{role}/versions", get(agent_versions))
        .route("/api/v1/agent-routes", get(list_agent_routes))
        .route("/api/v1/agents/{role}/memories", get(list_agent_memories))
        .route(
            "/api/v1/agents/{role}/references/{referencePath}",
            get(get_reference),
        )
        .route("/api/v1/agents/{role}/references", get(list_references))
        .route("/api/v1/agents/{role}/history", get(agent_history))
        .route("/api/v1/tools", get(tools))
        .route("/api/v1/agents/{role}", get(get_agent));

    if state.agents_writer.is_some() {
        routes = routes
            .route("/api/v1/agents/{role}/memories", post(add_agent_memory))
            .route(
                "/api/v1/agents/{role}/memories/{memoryId}",
                axum::routing::delete(delete_agent_memory),
            )
            .route("/api/v1/agent-routes/{role}", put(upsert_agent_route))
            .route(
                "/api/v1/agent-routes/{role}",
                axum::routing::delete(delete_agent_route),
            )
            .route(
                "/api/v1/agents/apply-model-recommendations",
                post(apply_model_recommendations),
            );
    }

    if state.assistant_loop.is_some() {
        routes = routes.route("/api/v1/agents/{role}/playground", post(agent_playground));
    }
    if state.agents_writer.is_some() && state.assistant_loop.is_some() {
        routes = routes
            .route("/api/v1/agents/{role}/stream", post(agent_stream))
            .route("/api/v1/agents/{role}/task", post(agent_task));
    }

    routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session))
}

/// Erros de rota do `agentsRouter`: o wrapper do Express acrescenta `code` a
/// `{detail}` (`api_error`, `not_found`, ...); auth/lease/SQLite continuam no
/// envelope padrão de [`ApiError`].
enum AgentsError {
    Api(ApiError),
    Detail { status: StatusCode, detail: String },
}

impl From<ApiError> for AgentsError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl AgentsError {
    fn detail(status: StatusCode, detail: impl Into<String>) -> Self {
        Self::Detail {
            status,
            detail: detail.into(),
        }
    }
}

fn code_for(status: StatusCode) -> &'static str {
    match status {
        StatusCode::UNAUTHORIZED => "unauthorized",
        StatusCode::FORBIDDEN => "forbidden",
        StatusCode::NOT_FOUND => "not_found",
        StatusCode::TOO_MANY_REQUESTS => "rate_limited",
        status if status.is_server_error() => "internal_error",
        _ => "api_error",
    }
}

impl IntoResponse for AgentsError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(err) => err.into_response(),
            Self::Detail { status, detail } => (
                status,
                Json(serde_json::json!({ "detail": detail, "code": code_for(status) })),
            )
                .into_response(),
        }
    }
}

fn storage_path(state: &AppState) -> Result<std::path::PathBuf, AgentsError> {
    state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| {
            ApiError::service_unavailable("Storage SQLite não configurado para agents.").into()
        })
}

fn storage_error(err: StorageError) -> AgentsError {
    tracing::warn!(error = %err, "falha ao consultar o domínio agents no SQLite");
    ApiError::internal("Falha ao consultar os dados dos especialistas.").into()
}

/// Lê o banco read-only numa tarefa bloqueante (`rusqlite` é síncrono).
async fn run_read<T, F>(state: &AppState, op: F) -> Result<T, AgentsError>
where
    T: Send + 'static,
    F: FnOnce(&AgentsRepository) -> Result<T, StorageError> + Send + 'static,
{
    let path = storage_path(state)?;
    tokio::task::spawn_blocking(move || {
        let repo = AgentsRepository::read_only(path)?;
        op(&repo)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura de agents falhou: {err}")))?
    .map_err(storage_error)
}

/// Escrita sob lease: `spawn_blocking` porque `rusqlite` é síncrono.
async fn run_write<T, F>(state: &AppState, op: F) -> Result<T, AgentsError>
where
    T: Send + 'static,
    F: FnOnce(&AgentsRepository) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.agents_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de agents não configurado (CALMON_RUST_WRITES=agents).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = AgentsRepository::writable(db_path)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de agents falhou: {err}")))?
    .map_err(|err| AgentsError::Api(err.into_api_error(domain)))
}

/// Header interno obrigatório: ausente → 503; não ASCII ou acima do teto → 400.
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

/// `readPackageRole`: normaliza e valida o papel (400 literal do Express).
fn read_package_role(role: &str) -> Result<String, AgentsError> {
    let normalized = normalize_agent_role_slug(role);
    if !is_valid_agent_role_slug(&normalized) {
        return Err(AgentsError::detail(
            StatusCode::BAD_REQUEST,
            "Identificador de agente inválido.",
        ));
    }
    Ok(normalized)
}

/// `decodeURIComponent` do Express: `%` malformado → `null` (400).
fn decode_uri_component(raw: &str) -> Option<String> {
    if !raw.contains('%') {
        return Some(raw.to_owned());
    }
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let high = bytes
                .get(index + 1)
                .and_then(|b| (*b as char).to_digit(16))?;
            let low = bytes
                .get(index + 2)
                .and_then(|b| (*b as char).to_digit(16))?;
            out.push(((high << 4) | low) as u8);
            index += 3;
            continue;
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8(out).ok()
}

/// `readReferencePathParam`: decodifica de novo e aplica o path guard.
fn read_reference_path(raw: &str) -> Result<String, AgentsError> {
    let decoded = decode_uri_component(raw).ok_or_else(|| {
        AgentsError::detail(
            StatusCode::BAD_REQUEST,
            "Caminho inválido: use references/<slug>.md.",
        )
    })?;
    normalize_reference_path(&decoded).ok_or_else(|| {
        AgentsError::detail(
            StatusCode::BAD_REQUEST,
            "Caminho inválido: use references/<slug>.md.",
        )
    })
}

// ------------------------------------------------------------------ leituras

/// 6. `GET /agents/:role` — objeto do `agents_list` do Node.
async fn get_agent(
    Path(role): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, AgentsError> {
    let agents = parse_array(
        state_header(
            &headers,
            AGENTS_HEADER,
            MAX_AGENTS_HEADER_BYTES,
            "invalid_agents_header",
        )?,
        AGENTS_HEADER,
        "invalid_agents_header",
    )
    .map_err(AgentsError::Api)?;
    agents
        .into_iter()
        .find(|agent| agent.get("role") == Some(&Value::String(role.clone())))
        .map(Json)
        .ok_or_else(|| AgentsError::detail(StatusCode::NOT_FOUND, "Especialista não encontrado."))
}

/// 10. `GET /agents/:role/versions`.
async fn agent_versions(
    Path(role): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, AgentsError> {
    let entries = parse_array(
        state_header(
            &headers,
            AGENT_VERSIONS_HEADER,
            MAX_AGENT_VERSIONS_HEADER_BYTES,
            "invalid_agent_versions_header",
        )?,
        AGENT_VERSIONS_HEADER,
        "invalid_agent_versions_header",
    )
    .map_err(AgentsError::Api)?;
    for entry in entries {
        if let Some(pair) = entry.as_array() {
            if pair.first().and_then(Value::as_str) == Some(role.as_str()) {
                return Ok(Json(
                    pair.get(1).cloned().unwrap_or(Value::Array(Vec::new())),
                ));
            }
        }
    }
    Ok(Json(Value::Array(Vec::new())))
}

/// 12. `GET /agent-routes` (só do dono).
async fn list_agent_routes(
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
) -> Result<Json<Value>, AgentsError> {
    let routes = parse_array(
        state_header(
            &headers,
            AGENT_ROUTES_HEADER,
            MAX_AGENT_ROUTES_HEADER_BYTES,
            "invalid_agent_routes_header",
        )?,
        AGENT_ROUTES_HEADER,
        "invalid_agent_routes_header",
    )
    .map_err(AgentsError::Api)?;
    let owner = calmon_storage::normalize_owner_user_id(&session.username);
    let filtered: Vec<Value> = routes
        .into_iter()
        .filter(|route| {
            let route_owner = route
                .get("owner_user_id")
                .map(js_string)
                .unwrap_or_default();
            calmon_storage::normalize_owner_user_id(&route_owner) == owner
        })
        .collect();
    let mut out = Map::new();
    out.insert("routes".to_owned(), Value::Array(filtered));
    Ok(Json(Value::Object(out)))
}

/// 15. `GET /agents/:role/memories` (chave composta dono+papel).
async fn list_agent_memories(
    Path(role): Path<String>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
) -> Result<Json<Value>, AgentsError> {
    let entries = parse_array(
        state_header(
            &headers,
            AGENT_MEMORIES_HEADER,
            MAX_AGENT_MEMORIES_HEADER_BYTES,
            "invalid_agent_memories_header",
        )?,
        AGENT_MEMORIES_HEADER,
        "invalid_agent_memories_header",
    )
    .map_err(AgentsError::Api)?;
    let normalized = normalize_persisted_agent_memory_entries(&entries);
    let key = agent_memory_key(&session.username, &role);
    let list = normalized
        .into_iter()
        .find(|(entry_key, _)| entry_key == &key)
        .map(|(_, value)| value)
        .unwrap_or_else(|| Value::Array(Vec::new()));
    Ok(Json(list))
}

/// 21. `GET /agents/:role/references`.
async fn list_references(
    State(state): State<AppState>,
    Path(role): Path<String>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AgentsError> {
    let role = read_package_role(&role)?;
    let owner = session.username;
    let role_for_read = role.clone();
    let references = run_read(&state, move |repo| {
        repo.list_references(&owner, &role_for_read)
    })
    .await?;
    let references: Vec<Value> = references
        .iter()
        .map(AgentReference::summary_json)
        .collect();
    let mut out = Map::new();
    out.insert("agent_role".to_owned(), Value::String(role));
    out.insert("total".to_owned(), Value::from(references.len()));
    out.insert("references".to_owned(), Value::Array(references));
    Ok(Json(Value::Object(out)))
}

/// 22. `GET /agents/:role/references/:referencePath`.
async fn get_reference(
    State(state): State<AppState>,
    Path((role, reference_path)): Path<(String, String)>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AgentsError> {
    let role = read_package_role(&role)?;
    let reference_path = read_reference_path(&reference_path)?;
    let owner = session.username;
    let reference = run_read(&state, move |repo| {
        repo.get_reference(&owner, &role, &reference_path)
    })
    .await?;
    reference
        .map(|reference| Json(reference.full_json()))
        .ok_or_else(|| AgentsError::detail(StatusCode::NOT_FOUND, "Referência não encontrada."))
}

#[derive(Debug, Deserialize)]
struct HistoryQuery {
    session_id: Option<String>,
}

/// 31. `GET /agents/:role/history?session_id=`.
async fn agent_history(
    State(state): State<AppState>,
    Path(role): Path<String>,
    Query(query): Query<HistoryQuery>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AgentsError> {
    let session_id = match query.session_id {
        Some(value) if !value.is_empty() => value,
        _ => "default".to_owned(),
    };
    let owner = session.username;
    let role_for_read = role.clone();
    let session_for_read = session_id.clone();
    let messages = run_read(&state, move |repo| {
        repo.list_history_messages(&owner, &role_for_read, &session_for_read)
    })
    .await?;
    let mut out = Map::new();
    out.insert("agent_role".to_owned(), Value::String(role));
    out.insert("session_id".to_owned(), Value::String(session_id));
    out.insert("messages".to_owned(), Value::Array(messages));
    Ok(Json(Value::Object(out)))
}

/// 32. `GET /tools` — legado + manifesto de capacidades gerado do Node.
async fn tools() -> Json<Value> {
    static CONTROL_PLANE: OnceLock<Vec<Value>> = OnceLock::new();
    let control_plane = CONTROL_PLANE.get_or_init(|| {
        serde_json::from_str(include_str!("agents_tools.json")).unwrap_or_default()
    });

    let legacy = [
        ("read_file", "Leitura de Arquivo", "filesystem"),
        ("list_directory", "Exploração de Pastas", "filesystem"),
        ("search_code", "Busca em Código", "filesystem"),
        ("propose_patch", "Proposta de Patch", "filesystem"),
        ("run_tests", "Execução de Testes", "execution"),
        ("run_linter", "Linter Estático", "analysis"),
        ("scan_secrets", "Varredura de Segredos", "security"),
        ("delegate_agent", "Delegação Multi-Agente", "multiagent"),
        ("request_approval", "Solicitação de Aprovação", "security"),
    ];
    let mut all: Vec<Value> = legacy
        .iter()
        .map(|(id, name, category)| {
            let mut out = Map::new();
            out.insert("id".to_owned(), Value::String((*id).to_owned()));
            out.insert("name".to_owned(), Value::String((*name).to_owned()));
            out.insert("category".to_owned(), Value::String((*category).to_owned()));
            Value::Object(out)
        })
        .collect();
    all.extend(control_plane.iter().cloned());
    Json(Value::Array(all))
}

// ------------------------------------------------------------------ escritas

/// 16. `POST /agents/:role/memories` (201).
async fn add_agent_memory(
    State(state): State<AppState>,
    Path(role): Path<String>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), AgentsError> {
    let owner = session.username;
    let body = body
        .map(|Json(value)| value)
        .unwrap_or_else(|| Value::Object(Map::new()));
    let item = run_write(&state, move |repo| {
        repo.add_agent_memory(&owner, &role, &body)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(item)))
}

/// 17. `DELETE /agents/:role/memories/:memoryId`.
async fn delete_agent_memory(
    State(state): State<AppState>,
    Path((role, memory_id)): Path<(String, String)>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AgentsError> {
    let owner = session.username;
    run_write(&state, move |repo| {
        repo.delete_agent_memory(&owner, &role, &memory_id)
    })
    .await?;
    Ok(Json(serde_json::json!({ "deleted": true })))
}

/// 13. `PUT /agent-routes/:role`.
async fn upsert_agent_route(
    State(state): State<AppState>,
    Path(role): Path<String>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, AgentsError> {
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    // `String(req.body?.model || serverState.hybridConfig.default_model)`: o
    // header só é necessário quando o corpo não traz `model`.
    let target_model = match body.get("model") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => {
            let hybrid_raw = state_header(
                &headers,
                HYBRID_CONFIG_HEADER,
                MAX_HYBRID_CONFIG_HEADER_BYTES,
                "invalid_hybrid_config_header",
            )?;
            let hybrid = parse_object_or_null(
                hybrid_raw,
                HYBRID_CONFIG_HEADER,
                "invalid_hybrid_config_header",
            )
            .map_err(AgentsError::Api)?;
            match hybrid.get("default_model") {
                Some(value) => js_string(value),
                None => "undefined".to_owned(),
            }
        }
    }
    .trim()
    .to_owned();
    let provider = infer_external_provider_from_model(&target_model)
        .map(str::to_owned)
        .unwrap_or_else(|| {
            if is_gemini_model_id(&target_model) {
                "gemini".to_owned()
            } else {
                "ollama".to_owned()
            }
        });
    let key_id = match body.get("key_id") {
        Some(value) if js_truthy(value) => js_string(value),
        _ if provider == "gemini" => "gemini-server-default".to_owned(),
        _ => "local-ollama-default".to_owned(),
    };
    let owner = calmon_storage::normalize_owner_user_id(&session.username);

    let now = run_read(&state, |repo| repo.now_iso()).await?;
    let mut entry = Map::new();
    entry.insert("owner_user_id".to_owned(), Value::String(owner.clone()));
    entry.insert("agent_role".to_owned(), Value::String(role.clone()));
    entry.insert("key_id".to_owned(), Value::String(key_id));
    entry.insert("model".to_owned(), Value::String(target_model));
    entry.insert(
        "key_label".to_owned(),
        Value::String("Roteador Híbrido".to_owned()),
    );
    entry.insert("provider".to_owned(), Value::String(provider));
    entry.insert("key_available".to_owned(), Value::Bool(true));
    entry.insert("updated_at".to_owned(), Value::String(now));
    let entry = Value::Object(entry);

    let entry_for_write = entry.clone();
    run_write(&state, move |repo| {
        repo.upsert_agent_route(&owner, &role, entry_for_write)
    })
    .await?;
    Ok(Json(entry))
}

/// 14. `DELETE /agent-routes/:role`.
async fn delete_agent_route(
    State(state): State<AppState>,
    Path(role): Path<String>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AgentsError> {
    let owner = session.username;
    run_write(&state, move |repo| repo.delete_agent_route(&owner, &role)).await?;
    Ok(Json(serde_json::json!({ "deleted": true })))
}

/// 30. `POST /agents/apply-model-recommendations`.
async fn apply_model_recommendations(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, AgentsError> {
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let mut assignments: Vec<(String, String)> = Vec::new();
    if let Some(items) = body.get("assignments").and_then(Value::as_array) {
        for item in items {
            let role = item
                .get("role")
                .map(js_string)
                .unwrap_or_default()
                .trim()
                .to_owned();
            let model = item
                .get("model")
                .map(js_string)
                .unwrap_or_default()
                .trim()
                .to_owned();
            if role.is_empty() || model.is_empty() {
                continue;
            }
            assignments.push((role, model));
        }
    }
    let updated = run_write(&state, move |repo| {
        repo.apply_model_recommendations(&assignments)
    })
    .await?;
    let updated = updated.ok_or_else(|| {
        ApiError::service_unavailable(
            "Estado indisponível: agents_list ainda não foi semeado no SQLite.",
        )
    })?;
    Ok(Json(serde_json::json!({ "updated_count": updated })))
}

/// 29. `POST /agents/:role/stream` (SSE).
///
/// Papel explícito da URL (nunca cai no primeiro agente), contenção antes do
/// SSE, eventos `start`/`thinking`/`status`/`assistant`/`final`/`error`, e o
/// turno gravado em `agent_conversation_history` + `app_tasks` sob o lease
/// `agents`. O provedor é o OpenAI-compatible injetado no runtime.
async fn agent_stream(
    State(state): State<AppState>,
    Path(role): Path<String>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Response {
    use axum::response::sse::{Event, Sse};
    use std::convert::Infallible;
    use tokio::sync::mpsc;

    let body = body
        .map(|Json(value)| value)
        .unwrap_or_else(|| Value::Object(Map::new()));
    let string_field = |key: &str| -> String {
        match body.get(key) {
            None | Some(Value::Null) => String::new(),
            Some(value) => calmon_storage::js_string(value),
        }
    };
    let prompt = string_field("prompt").trim().to_owned();
    let session_id = {
        let raw = string_field("session_id");
        let trimmed = raw.trim().to_owned();
        if trimmed.is_empty() {
            "default".to_owned()
        } else {
            trimmed
        }
    };
    let optional_field = |key: &str| -> Option<String> {
        match body.get(key) {
            Some(value) if calmon_storage::js_truthy(value) => {
                Some(calmon_storage::js_string(value))
            }
            _ => None,
        }
    };
    let project_id = optional_field("project_id");
    let mode = optional_field("mode");
    let explicit_model = optional_field("model");

    let path = match storage_path(&state) {
        Ok(path) => path,
        Err(error) => return error.into_response(),
    };
    let catalog = match tokio::task::spawn_blocking(move || {
        crate::routes::chat::load_turn_snapshots(&path, None)
    })
    .await
    {
        Ok(Ok(catalog)) => catalog,
        Ok(Err(error)) => return storage_error(error).into_response(),
        Err(error) => {
            return ApiError::internal(format!("Tarefa de snapshots do agente falhou: {error}"))
                .into_response()
        }
    };
    let Some(agent) = catalog
        .agents
        .iter()
        .find(|agent| agent.role == role)
        .cloned()
    else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({
                "error_code": "agent_not_found",
                "detail": format!("Especialista \"{role}\" nao encontrado."),
                "agent_role": role,
            })),
        )
            .into_response();
    };
    if prompt.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "detail": "Informe um comando ou pergunta para o especialista."
            })),
        )
            .into_response();
    }
    if let Err(error) = crate::routes::chat::contain(
        crate::routes::chat::ContainmentKind::AgentInference,
        &headers,
    ) {
        return error.into_response();
    }

    let owner = session.username.clone();
    let history = match run_read(&state, {
        let owner = owner.clone();
        let role = role.clone();
        let session_id = session_id.clone();
        move |repo| repo.list_history_messages(&owner, &role, &session_id)
    })
    .await
    {
        Ok(values) => values,
        Err(error) => return error.into_response(),
    };
    let history_messages: Vec<crate::control_plane::turn_context::HistoryMessage> = history
        .iter()
        .map(
            |message| crate::control_plane::turn_context::HistoryMessage {
                role: message
                    .get("role")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                content: message
                    .get("content")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
            },
        )
        .collect();

    let (sender, receiver) = mpsc::unbounded_channel::<Value>();
    let task_state = state.clone();
    let agent_for_task = agent.clone();
    tokio::spawn(async move {
        use crate::control_plane::assistant_loop::{
            run_assistant_turn, AssistantEvent, AssistantLoopOptions,
        };
        use crate::control_plane::turn_context::{build_turn_context, BuildTurnContextInput};

        let send = |payload: Value| {
            let _ = sender.send(payload);
        };
        let owner = owner;
        let now_iso = task_state.gateway.clock().now_iso();
        let turn = build_turn_context(&BuildTurnContextInput {
            agents: catalog.agents,
            agent_memories: catalog.agent_memories,
            brain_memories: catalog.brain_memories,
            context_sets: catalog.context_sets,
            workspace_projects: catalog.workspace_projects,
            project_memories: catalog.project_memories,
            skills_list: catalog.skills_list,
            agent_routes: catalog.agent_routes,
            owner_user_id: owner.clone(),
            prompt: prompt.clone(),
            agent_role: Some(agent_for_task.role.clone()),
            history_messages,
            project_id: project_id.clone(),
            requested_model: explicit_model,
            execution_mode_hint: mode,
            now_iso,
            ..BuildTurnContextInput::default()
        });
        let display_name = if agent_for_task.proper_name.is_empty() {
            agent_for_task.name.clone()
        } else {
            agent_for_task.proper_name.clone()
        };
        let requested_model = turn.runtime.resolved_model.requested_model.clone();
        let runtime = match task_state.assistant_loop.clone() {
            Some(runtime) => runtime,
            None => {
                send(serde_json::json!({
                    "type": "error",
                    "error": "Runtime do assistente não configurado."
                }));
                return;
            }
        };
        let model = if requested_model.trim().is_empty() {
            runtime.model.clone()
        } else {
            requested_model.trim().to_owned()
        };

        send(serde_json::json!({
            "type": "start",
            "agent_role": &agent_for_task.role,
            "agent_name": &display_name,
            "session_id": &session_id,
            "requested_model": &requested_model,
            "skills_used": &turn.runtime.skills_used,
        }));
        send(serde_json::json!({
            "type": "thinking",
            "iteration": 1,
            "message": format!(
                "{display_name} analisando em {requested_model}{}...",
                if turn.runtime.skills_used.is_empty() {
                    String::new()
                } else {
                    format!(" com {} habilidade(s)", turn.runtime.skills_used.len())
                }
            ),
        }));

        let (event_sender, mut event_receiver) = mpsc::unbounded_channel::<AssistantEvent>();
        let ctx = crate::routes::control_plane::tool_context(
            task_state.gateway.as_ref(),
            &session,
            None,
            Some(session_id.clone()),
            None,
        );
        let options = AssistantLoopOptions {
            model: Some(model.clone()),
            max_steps: runtime.max_steps,
            system_extra: Some(turn.runtime.system_instruction.clone()),
            ..AssistantLoopOptions::default()
        };
        let client = runtime.client.clone();
        let gateway = task_state.gateway.clone();
        let loop_prompt = prompt.clone();
        let loop_history: Vec<calmon_services::provider::ChatMessage> = turn
            .runtime
            .history
            .iter()
            .map(|item| {
                calmon_services::provider::ChatMessage::new(
                    item.role.as_str(),
                    item.content.as_str(),
                )
            })
            .collect();
        let handle = tokio::spawn(async move {
            run_assistant_turn(
                &client,
                gateway,
                ctx,
                &loop_prompt,
                &loop_history,
                &options,
                Some(event_sender),
            )
            .await
        });

        let started = std::time::Instant::now();
        let mut accumulated = String::new();
        let mut streamed_any = false;
        while let Some(event) = event_receiver.recv().await {
            match event {
                AssistantEvent::Token { chunk } => {
                    if chunk.is_empty() {
                        continue;
                    }
                    streamed_any = true;
                    accumulated.push_str(&chunk);
                    send(serde_json::json!({
                        "type": "assistant",
                        "content": &accumulated,
                        "chunk": chunk,
                    }));
                }
                AssistantEvent::ToolStart { tool } => send(serde_json::json!({
                    "type": "status",
                    "message": format!("Executando ferramenta · {tool}"),
                })),
                AssistantEvent::ToolOutput { tool, status, .. } => send(serde_json::json!({
                    "type": "status",
                    "message": format!("Ferramenta {tool}: {status}"),
                })),
                AssistantEvent::ApprovalRequired { approval } => send(serde_json::json!({
                    "type": "status",
                    "message": format!("Aprovação necessária para {}", approval.capability_id),
                })),
                AssistantEvent::Done { .. } | AssistantEvent::Error { .. } => {}
            }
        }
        let result = match handle.await {
            Ok(Ok(result)) => result,
            Ok(Err(error)) => {
                send(serde_json::json!({ "type": "error", "error": error.to_string() }));
                return;
            }
            Err(error) => {
                send(serde_json::json!({ "type": "error", "error": error.to_string() }));
                return;
            }
        };
        let latency_ms = (started.elapsed().as_millis() as i64).max(1);
        let text = result.text.clone();

        if !streamed_any {
            send(serde_json::json!({
                "type": "assistant",
                "content": &text,
                "requested_model": &requested_model,
                "model_used": &model,
                "fallback_occurred": false,
                "routing_note": "Inferência OpenAI-compatible executada pelo runtime Rust.",
                "skills_used": &turn.runtime.skills_used,
                "execution_mode": "CLOUD",
                "latency_ms": latency_ms,
            }));
        }

        let task_id = format!("tsk_{}", task_state.gateway.clock().now_ms());
        let created_at = task_state.gateway.clock().now_iso();
        let mut task_map = Map::new();
        task_map.insert("task_id".to_owned(), Value::String(task_id.clone()));
        task_map.insert("session_id".to_owned(), Value::String(session_id.clone()));
        task_map.insert("user_prompt".to_owned(), Value::String(prompt.clone()));
        task_map.insert(
            "selected_agents".to_owned(),
            serde_json::json!([&agent_for_task.role]),
        );
        task_map.insert("status".to_owned(), Value::String("completed".to_owned()));
        task_map.insert("is_completed".to_owned(), Value::Bool(true));
        task_map.insert("final_summary".to_owned(), Value::String(text.clone()));
        task_map.insert(
            "execution_mode".to_owned(),
            Value::String("CLOUD".to_owned()),
        );
        task_map.insert(
            "requested_model".to_owned(),
            Value::String(requested_model.clone()),
        );
        task_map.insert("model_used".to_owned(), Value::String(model.clone()));
        task_map.insert("fallback_occurred".to_owned(), Value::Bool(false));
        task_map.insert(
            "routing_note".to_owned(),
            Value::String("Inferência OpenAI-compatible executada pelo runtime Rust.".to_owned()),
        );
        task_map.insert(
            "skills_used".to_owned(),
            serde_json::to_value(&turn.runtime.skills_used).unwrap_or(Value::Array(Vec::new())),
        );
        task_map.insert("latency_ms".to_owned(), Value::from(latency_ms));
        task_map.insert("created_at".to_owned(), Value::String(created_at.clone()));
        let task_value = Value::Object(task_map);

        let write_owner = owner.clone();
        let write_role = agent_for_task.role.clone();
        let write_session = session_id.clone();
        let write_prompt = prompt.clone();
        let write_text = text.clone();
        let write_task = task_value.clone();
        let write_task_id = task_id.clone();
        let _ = run_write(&task_state, move |repo| {
            repo.append_history_message(
                &write_owner,
                &write_role,
                &write_session,
                "user",
                &write_prompt,
            )?;
            repo.append_history_message(
                &write_owner,
                &write_role,
                &write_session,
                "assistant",
                &write_text,
            )?;
            repo.upsert_task_record(calmon_storage::UpsertTaskRecordInput {
                task_id: &write_task_id,
                session_id: Some(&write_session),
                user_prompt: &write_prompt,
                status: "completed",
                payload: &write_task,
                created_at: Some(&created_at),
            })
        })
        .await;

        send(serde_json::json!({
            "type": "final",
            "summary": text,
            "model": model,
            "model_used": model,
            "requested_model": requested_model,
            "fallback_occurred": false,
            "routing_note": "Inferência OpenAI-compatible executada pelo runtime Rust.",
            "skills_used": turn.runtime.skills_used,
            "execution_mode": "CLOUD",
            "latency_ms": latency_ms,
            "task": task_value,
            "agent_role": agent_for_task.role,
            "session_id": session_id,
        }));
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
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-cache"),
    );
    response_headers.insert(
        axum::http::header::CONNECTION,
        axum::http::HeaderValue::from_static("keep-alive"),
    );
    response
}

/// Contexto resolvido para uma rota de agente (papel da URL + turno montado).
struct AgentTurn {
    agent: crate::control_plane::turn_context::TurnAgent,
    turn: crate::control_plane::turn_context::BuiltTurnContext,
    model: String,
    requested_model: String,
}

/// Resolve o papel da URL no snapshot `agents_list` e monta o contexto do turno.
///
/// 404 `agent_not_found` quando o papel não existe (nunca cai no primeiro
/// agente), como `findRequestedAgent` do Node.
async fn load_agent_turn(
    state: &AppState,
    owner: &str,
    role: &str,
    prompt: &str,
    project_id: Option<String>,
    mode: Option<String>,
    explicit_model: Option<String>,
    session_id: Option<String>,
) -> Result<AgentTurn, Response> {
    use crate::control_plane::turn_context::{
        build_turn_context, BuildTurnContextInput, HistoryMessage,
    };

    let path = match storage_path(state) {
        Ok(path) => path,
        Err(error) => return Err(error.into_response()),
    };
    let catalog = match tokio::task::spawn_blocking(move || {
        crate::routes::chat::load_turn_snapshots(&path, None)
    })
    .await
    {
        Ok(Ok(catalog)) => catalog,
        Ok(Err(error)) => return Err(storage_error(error).into_response()),
        Err(error) => {
            return Err(ApiError::internal(format!(
                "Tarefa de snapshots do agente falhou: {error}"
            ))
            .into_response())
        }
    };
    let Some(agent) = catalog
        .agents
        .iter()
        .find(|agent| agent.role == role)
        .cloned()
    else {
        return Err((
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({
                "error_code": "agent_not_found",
                "detail": format!("Especialista \"{role}\" nao encontrado."),
                "agent_role": role,
            })),
        )
            .into_response());
    };
    let history_session = session_id.unwrap_or_else(|| "default".to_owned());
    let history = match run_read(state, {
        let owner = owner.to_owned();
        let role = role.to_owned();
        let history_session = history_session.clone();
        move |repo| repo.list_history_messages(&owner, &role, &history_session)
    })
    .await
    {
        Ok(values) => values,
        Err(error) => return Err(error.into_response()),
    };
    let history_messages: Vec<HistoryMessage> = history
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
        .collect();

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
        owner_user_id: owner.to_owned(),
        prompt: prompt.to_owned(),
        agent_role: Some(role.to_owned()),
        history_messages,
        project_id,
        requested_model: explicit_model,
        execution_mode_hint: mode,
        now_iso,
        ..BuildTurnContextInput::default()
    });
    let requested_model = turn.runtime.resolved_model.requested_model.clone();
    let runtime = match state.assistant_loop.clone() {
        Some(runtime) => runtime,
        None => {
            return Err(
                ApiError::service_unavailable("Runtime do assistente não configurado.")
                    .into_response(),
            )
        }
    };
    let model = if requested_model.trim().is_empty() {
        runtime.model.clone()
    } else {
        requested_model.trim().to_owned()
    };
    Ok(AgentTurn {
        agent,
        turn,
        model,
        requested_model,
    })
}

/// Executa a inferência de texto do agente (com as ferramentas do registro).
async fn run_agent_inference(
    state: &AppState,
    session: &SessionUser,
    agent_turn: &AgentTurn,
    prompt: &str,
    session_id: &str,
) -> Result<crate::control_plane::assistant_loop::AssistantTurnResult, String> {
    use crate::control_plane::assistant_loop::{run_assistant_turn, AssistantLoopOptions};

    let runtime = state
        .assistant_loop
        .clone()
        .ok_or_else(|| "Runtime do assistente não configurado.".to_owned())?;
    let history: Vec<calmon_services::provider::ChatMessage> = agent_turn
        .turn
        .runtime
        .history
        .iter()
        .map(|item| {
            calmon_services::provider::ChatMessage::new(item.role.as_str(), item.content.as_str())
        })
        .collect();
    let ctx = crate::routes::control_plane::tool_context(
        state.gateway.as_ref(),
        session,
        None,
        Some(session_id.to_owned()),
        None,
    );
    let options = AssistantLoopOptions {
        model: Some(agent_turn.model.clone()),
        max_steps: runtime.max_steps,
        system_extra: Some(agent_turn.turn.runtime.system_instruction.clone()),
        ..AssistantLoopOptions::default()
    };
    run_assistant_turn(
        &runtime.client,
        state.gateway.clone(),
        ctx,
        prompt,
        &history,
        &options,
        None,
    )
    .await
    .map_err(|error| error.to_string())
}

/// `POST /agents/:role/playground`.
async fn agent_playground(
    State(state): State<AppState>,
    Path(role): Path<String>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Response {
    let body = body
        .map(|Json(value)| value)
        .unwrap_or_else(|| Value::Object(Map::new()));
    let string_field = |key: &str| -> String {
        match body.get(key) {
            None | Some(Value::Null) => String::new(),
            Some(value) => calmon_storage::js_string(value),
        }
    };
    let prompt = string_field("prompt").trim().to_owned();
    let project_id = body
        .get("project_id")
        .filter(|value| calmon_storage::js_truthy(value))
        .map(|value| calmon_storage::js_string(value));
    let session_id = body
        .get("session_id")
        .filter(|value| calmon_storage::js_truthy(value))
        .map(|value| calmon_storage::js_string(value));
    let explicit_model = body
        .get("model")
        .filter(|value| calmon_storage::js_truthy(value))
        .map(|value| calmon_storage::js_string(value));

    let agent_turn = match load_agent_turn(
        &state,
        &session.username,
        &role,
        &prompt,
        project_id,
        None,
        explicit_model,
        session_id.clone(),
    )
    .await
    {
        Ok(agent_turn) => agent_turn,
        Err(response) => return response,
    };
    if let Err(error) = crate::routes::chat::contain(
        crate::routes::chat::ContainmentKind::AgentInference,
        &headers,
    ) {
        return error.into_response();
    }

    let started = std::time::Instant::now();
    let result = match run_agent_inference(
        &state,
        &session,
        &agent_turn,
        &prompt,
        session_id.as_deref().unwrap_or("default"),
    )
    .await
    {
        Ok(result) => result,
        Err(message) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "detail": message })),
            )
                .into_response()
        }
    };
    let latency_ms = (started.elapsed().as_millis() as i64).max(1);
    let text = result.text;
    let mut out = Map::new();
    out.insert(
        "agent_role".to_owned(),
        Value::String(agent_turn.agent.role.clone()),
    );
    out.insert(
        "agent_name".to_owned(),
        Value::String(format!(
            "{} · {}",
            agent_turn.agent.proper_name, agent_turn.agent.name
        )),
    );
    out.insert("response".to_owned(), Value::String(text.clone()));
    out.insert(
        "requested_model".to_owned(),
        Value::String(agent_turn.requested_model.clone()),
    );
    out.insert(
        "model_used".to_owned(),
        Value::String(agent_turn.model.clone()),
    );
    out.insert("fallback_occurred".to_owned(), Value::Bool(false));
    out.insert(
        "routing_note".to_owned(),
        Value::String("Inferência OpenAI-compatible executada pelo runtime Rust.".to_owned()),
    );
    out.insert(
        "skills_used".to_owned(),
        serde_json::to_value(&agent_turn.turn.runtime.skills_used)
            .unwrap_or(Value::Array(Vec::new())),
    );
    out.insert(
        "execution_mode".to_owned(),
        Value::String("CLOUD".to_owned()),
    );
    out.insert("latency_ms".to_owned(), Value::from(latency_ms));
    out.insert("reasoning".to_owned(), Value::String(String::new()));
    out.insert("sources".to_owned(), Value::Array(Vec::new()));
    out.insert(
        "tokens_prompt".to_owned(),
        Value::from(i64::max(
            24,
            (calmon_storage::js_len(&prompt) as f64 / 4.0).round() as i64,
        )),
    );
    out.insert(
        "tokens_completion".to_owned(),
        Value::from(i64::max(
            40,
            (calmon_storage::js_len(&text) as f64 / 4.0).round() as i64,
        )),
    );
    Json(Value::Object(out)).into_response()
}

/// `POST /agents/:role/task`.
async fn agent_task(
    State(state): State<AppState>,
    Path(role): Path<String>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Response {
    let body = body
        .map(|Json(value)| value)
        .unwrap_or_else(|| Value::Object(Map::new()));
    let string_field = |key: &str| -> String {
        match body.get(key) {
            None | Some(Value::Null) => String::new(),
            Some(value) => calmon_storage::js_string(value),
        }
    };
    let prompt = string_field("prompt").trim().to_owned();
    let session_id = {
        let raw = string_field("session_id");
        if raw.is_empty() {
            format!("sess_{}", state.gateway.clock().now_ms())
        } else {
            raw
        }
    };
    let project_id = body
        .get("project_id")
        .filter(|value| calmon_storage::js_truthy(value))
        .map(|value| calmon_storage::js_string(value));
    let mode = body
        .get("mode")
        .filter(|value| calmon_storage::js_truthy(value))
        .map(|value| calmon_storage::js_string(value));
    let explicit_model = body
        .get("model")
        .filter(|value| calmon_storage::js_truthy(value))
        .map(|value| calmon_storage::js_string(value));

    let agent_turn = match load_agent_turn(
        &state,
        &session.username,
        &role,
        &prompt,
        project_id,
        mode,
        explicit_model,
        Some(session_id.clone()),
    )
    .await
    {
        Ok(agent_turn) => agent_turn,
        Err(response) => return response,
    };
    if let Err(error) = crate::routes::chat::contain(
        crate::routes::chat::ContainmentKind::AgentInference,
        &headers,
    ) {
        return error.into_response();
    }

    let started = std::time::Instant::now();
    let result = match run_agent_inference(&state, &session, &agent_turn, &prompt, &session_id)
        .await
    {
        Ok(result) => result,
        Err(message) => {
            let normalized = message.to_lowercase();
            let llm_unavailable = [
                "fetch failed",
                "econnrefused",
                "etimedout",
                "não foi possível executar no modelo local",
                "ollama",
            ]
            .iter()
            .any(|marker| normalized.contains(marker));
            if llm_unavailable {
                return Json(serde_json::json!({
                    "status": "degraded",
                    "degraded": true,
                    "error_code": "llm_unavailable",
                    "retryable": true,
                    "agent_role": &agent_turn.agent.role,
                    "agent_name": &agent_turn.agent.name,
                    "detail": format!("O especialista {} não pôde executar a tarefa porque nenhum modelo local (Ollama) ou remoto está online no momento. A tarefa NÃO foi registada.", agent_turn.agent.name),
                    "hint": "Verifique o provedor em /models ou tente novamente quando o Ollama estiver online.",
                }))
                .into_response();
            }
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({
                    "error_code": "agent_task_failed",
                    "detail": message,
                })),
            )
                .into_response();
        }
    };
    let latency_ms = (started.elapsed().as_millis() as i64).max(1);
    let text = result.text;
    let task_id = format!("tsk_{}", state.gateway.clock().now_ms());
    let created_at = state.gateway.clock().now_iso();
    let mut task_map = Map::new();
    task_map.insert("task_id".to_owned(), Value::String(task_id.clone()));
    task_map.insert("session_id".to_owned(), Value::String(session_id.clone()));
    task_map.insert("user_prompt".to_owned(), Value::String(prompt.clone()));
    task_map.insert(
        "selected_agents".to_owned(),
        serde_json::json!([&agent_turn.agent.role]),
    );
    task_map.insert("status".to_owned(), Value::String("completed".to_owned()));
    task_map.insert("is_completed".to_owned(), Value::Bool(true));
    task_map.insert("final_summary".to_owned(), Value::String(text.clone()));
    task_map.insert(
        "execution_mode".to_owned(),
        Value::String("CLOUD".to_owned()),
    );
    task_map.insert(
        "requested_model".to_owned(),
        Value::String(agent_turn.requested_model.clone()),
    );
    task_map.insert(
        "model_used".to_owned(),
        Value::String(agent_turn.model.clone()),
    );
    task_map.insert("fallback_occurred".to_owned(), Value::Bool(false));
    task_map.insert(
        "routing_note".to_owned(),
        Value::String("Inferência OpenAI-compatible executada pelo runtime Rust.".to_owned()),
    );
    task_map.insert(
        "skills_used".to_owned(),
        serde_json::to_value(&agent_turn.turn.runtime.skills_used)
            .unwrap_or(Value::Array(Vec::new())),
    );
    task_map.insert("latency_ms".to_owned(), Value::from(latency_ms));
    task_map.insert("created_at".to_owned(), Value::String(created_at.clone()));
    let task_value = Value::Object(task_map);

    let write_owner = session.username.clone();
    let write_role = agent_turn.agent.role.clone();
    let write_session = session_id.clone();
    let write_prompt = prompt.clone();
    let write_text = text.clone();
    let write_task = task_value.clone();
    let write_task_id = task_id.clone();
    let _ = run_write(&state, move |repo| {
        repo.append_history_message(
            &write_owner,
            &write_role,
            &write_session,
            "user",
            &write_prompt,
        )?;
        repo.append_history_message(
            &write_owner,
            &write_role,
            &write_session,
            "assistant",
            &write_text,
        )?;
        repo.upsert_task_record(calmon_storage::UpsertTaskRecordInput {
            task_id: &write_task_id,
            session_id: Some(&write_session),
            user_prompt: &write_prompt,
            status: "completed",
            payload: &write_task,
            created_at: Some(&created_at),
        })
    })
    .await;
    Json(task_value).into_response()
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use serde_json::Value;
    use tower::ServiceExt;

    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::writer::DomainWriter;
    use crate::{build_app, state::AppState};
    use std::sync::Arc;
    use std::time::Duration;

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
        body: Option<Value>,
    ) -> Response {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let body = match body {
            Some(value) => {
                builder = builder.header(header::CONTENT_TYPE, "application/json");
                Body::from(value.to_string())
            }
            None => Body::empty(),
        };
        let response = build_app(state)
            .oneshot(builder.body(body).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .map(|value| value.to_str().unwrap().to_owned());
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8_lossy(&body).into_owned();
        let json = serde_json::from_slice(&body).unwrap_or(Value::Null);
        Response {
            status,
            content_type,
            text,
            json,
        }
    }

    const AGENTS_RAW: &str = r#"[{"role":"tutor","name":"Tutor","proper_name":"Tutor","handle":"@tutor","mission":"ensinar","preferred_model":"auto","installed_skills":["s1"],"updated_at":"2026-01-01T00:00:00.000Z"},{"role":"outro","name":"Outro"}]"#;
    const ROUTES_RAW: &str = r#"[{"owner_user_id":"ana","agent_role":"tutor","model":"m1"},{"owner_user_id":"beto","agent_role":"tutor","model":"m2"},{"agent_role":"legado","model":"m3"}]"#;
    const MEMORIES_RAW: &str = r#"[["ana\u0000tutor",[{"id":"mem_1","title":"nota"}]],["beto\u0000tutor",[{"id":"mem_2"}]],["legado",[{"id":"mem_3"}]]]"#;
    const VERSIONS_RAW: &str = r#"[["tutor",[{"version":2,"summary":"v2"}]],["outro",[]]]"#;

    // ---- provedor SSE falso para a rota de stream do agente ----

    #[derive(Clone)]
    struct FakeProvider {
        scripts: Arc<std::sync::Mutex<std::collections::VecDeque<String>>>,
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
            scripts: Arc::new(std::sync::Mutex::new(scripts.into())),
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
    async fn stream_do_agente_emite_eventos_e_grava_historico() {
        let (state, fixture, _lease_dir) = agents_app_with_writer().await;
        {
            let repo = calmon_storage::AgentsRepository::writable(fixture.db.path()).unwrap();
            let mut agent = crate::control_plane::turn_context::TurnAgent::master_default(
                "2026-01-01T00:00:00.000Z",
            );
            agent.role = "tutor".to_owned();
            agent.name = "Tutor".to_owned();
            agent.proper_name = "Tutor".to_owned();
            agent.handle = "@tutor".to_owned();
            repo.save_namespace("agents_list", &serde_json::to_value(vec![agent]).unwrap())
                .unwrap();
            calmon_storage::ChatRepository::writable(fixture.db.path())
                .unwrap()
                .connection()
                .execute_batch(
                    "CREATE TABLE app_tasks (
                        task_id TEXT PRIMARY KEY,
                        session_id TEXT,
                        user_prompt TEXT NOT NULL,
                        status TEXT NOT NULL DEFAULT 'completed',
                        payload_json TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    )",
                )
                .unwrap();
        }
        let (base_url, server) = spawn_fake(vec![text_round("Resposta do tutor.")]).await;
        let client = calmon_services::provider::OpenAiClient::builder(base_url, "test")
            .build()
            .unwrap();
        let state = state.with_assistant_loop(Arc::new(
            crate::control_plane::assistant_loop::AssistantRuntime {
                client,
                model: "test-model".to_owned(),
                max_steps: 2,
            },
        ));
        let response = send(
            state,
            Method::POST,
            "/api/v1/agents/tutor/stream",
            &[("x-calmon-session", SESSION)],
            Some(serde_json::json!({ "prompt": "Explique X", "session_id": "sess-1" })),
        )
        .await;
        server.abort();

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.content_type.as_deref(), Some("text/event-stream"));
        let events: Vec<Value> = response
            .text
            .lines()
            .filter_map(|line| line.strip_prefix("data: "))
            .filter_map(|data| serde_json::from_str(data).ok())
            .collect();
        let kinds: Vec<&str> = events
            .iter()
            .filter_map(|event| event["type"].as_str())
            .collect();
        assert_eq!(&kinds[..2], &["start", "thinking"]);
        assert!(kinds.contains(&"assistant"));
        assert_eq!(kinds.last(), Some(&"final"));
        let final_event = events.last().unwrap();
        assert_eq!(final_event["summary"], "Resposta do tutor.");
        assert_eq!(final_event["agent_role"], "tutor");
        assert_eq!(final_event["task"]["status"], "completed");

        let repo = calmon_storage::AgentsRepository::writable(fixture.db.path()).unwrap();
        let messages = repo
            .list_history_messages("ana", "tutor", "sess-1")
            .unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0]["role"], "user");
        assert_eq!(messages[1]["content"], "Resposta do tutor.");
        assert_eq!(
            calmon_storage::ChatRepository::writable(fixture.db.path())
                .unwrap()
                .connection()
                .query_row("SELECT COUNT(*) FROM app_tasks", [], |row| {
                    row.get::<_, i64>(0)
                })
                .unwrap(),
            1
        );
    }

    #[tokio::test]
    async fn playground_e_task_respondem_e_persistem() {
        let (state, fixture, _lease_dir) = agents_app_with_writer().await;
        {
            let repo = calmon_storage::AgentsRepository::writable(fixture.db.path()).unwrap();
            let mut agent = crate::control_plane::turn_context::TurnAgent::master_default(
                "2026-01-01T00:00:00.000Z",
            );
            agent.role = "tutor".to_owned();
            agent.name = "Tutor".to_owned();
            agent.proper_name = "Tutor".to_owned();
            agent.handle = "@tutor".to_owned();
            repo.save_namespace("agents_list", &serde_json::to_value(vec![agent]).unwrap())
                .unwrap();
            calmon_storage::ChatRepository::writable(fixture.db.path())
                .unwrap()
                .connection()
                .execute_batch(
                    "CREATE TABLE app_tasks (
                        task_id TEXT PRIMARY KEY,
                        session_id TEXT,
                        user_prompt TEXT NOT NULL,
                        status TEXT NOT NULL DEFAULT 'completed',
                        payload_json TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    )",
                )
                .unwrap();
        }
        let (base_url, server) = spawn_fake(vec![
            text_round("Resposta do playground."),
            text_round("Resposta da tarefa."),
        ])
        .await;
        let client = calmon_services::provider::OpenAiClient::builder(base_url, "test")
            .build()
            .unwrap();
        let state = state.with_assistant_loop(Arc::new(
            crate::control_plane::assistant_loop::AssistantRuntime {
                client,
                model: "test-model".to_owned(),
                max_steps: 2,
            },
        ));
        let auth = [("x-calmon-session", SESSION)];

        let playground = send(
            state.clone(),
            Method::POST,
            "/api/v1/agents/tutor/playground",
            &auth,
            Some(serde_json::json!({ "prompt": "Teste", "session_id": "sess-p" })),
        )
        .await;
        assert_eq!(playground.status, StatusCode::OK);
        assert_eq!(playground.json["response"], "Resposta do playground.");
        assert_eq!(playground.json["agent_role"], "tutor");
        assert_eq!(playground.json["agent_name"], "Tutor · Tutor");
        assert_eq!(
            playground.json["model_used"],
            playground.json["requested_model"]
        );
        assert!(playground.json["tokens_prompt"].as_i64().unwrap() >= 24);

        let task = send(
            state.clone(),
            Method::POST,
            "/api/v1/agents/tutor/task",
            &auth,
            Some(serde_json::json!({ "prompt": "Tarefa", "session_id": "sess-t" })),
        )
        .await;
        assert_eq!(task.status, StatusCode::OK);
        assert_eq!(task.json["status"], "completed");
        assert_eq!(task.json["final_summary"], "Resposta da tarefa.");
        assert!(task.json["task_id"].as_str().unwrap().starts_with("tsk_"));

        let repo = calmon_storage::AgentsRepository::writable(fixture.db.path()).unwrap();
        assert_eq!(
            repo.list_history_messages("ana", "tutor", "sess-t")
                .unwrap()
                .len(),
            2
        );
        // Playground não grava histórico.
        assert!(repo
            .list_history_messages("ana", "tutor", "sess-p")
            .unwrap()
            .is_empty());
        server.abort();
    }

    fn state_headers() -> Vec<(&'static str, &'static str)> {
        vec![
            ("X-Calmon-Agents-List", AGENTS_RAW),
            ("X-Calmon-Agent-Versions", VERSIONS_RAW),
            ("X-Calmon-Agent-Routes", ROUTES_RAW),
            ("X-Calmon-Agent-Memories", MEMORIES_RAW),
            (
                "X-Calmon-Hybrid-Config",
                r#"{"default_model":"modelo-padrao"}"#,
            ),
        ]
    }

    fn with_auth(
        mut headers: Vec<(&'static str, &'static str)>,
    ) -> Vec<(&'static str, &'static str)> {
        headers.insert(0, ("x-calmon-session", SESSION));
        headers
    }

    async fn agents_app() -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        let pool = builder.pool();
        for statement in [
            "CREATE TABLE agent_references (
                id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, agent_role TEXT NOT NULL,
                skill_slug TEXT NOT NULL DEFAULT '', path TEXT NOT NULL,
                title TEXT NOT NULL DEFAULT '', when_to_load TEXT NOT NULL DEFAULT '',
                content_markdown TEXT NOT NULL, content_hash TEXT NOT NULL,
                size_bytes INTEGER NOT NULL DEFAULT 0, origin TEXT NOT NULL DEFAULT 'blueprint',
                created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                UNIQUE (owner_user_id, agent_role, path)
            )",
            "CREATE TABLE agent_conversation_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_user_id TEXT NOT NULL DEFAULT 'admin',
                agent_role TEXT NOT NULL, session_id TEXT NOT NULL, role TEXT NOT NULL,
                content TEXT NOT NULL, created_at TEXT NOT NULL
            )",
            "CREATE TABLE app_state_snapshots (
                namespace TEXT PRIMARY KEY, payload_json TEXT NOT NULL, updated_at TEXT NOT NULL
            )",
        ] {
            sqlx::query(statement).execute(pool).await.unwrap();
        }
        sqlx::query(
            "INSERT INTO agent_references
                (id, owner_user_id, agent_role, path, title, when_to_load, content_markdown,
                 content_hash, size_bytes, origin, created_at, updated_at)
             VALUES ('r1','ana','tutor','references/a.md','A','quando','conteudo',
                     'sha256:a', 8, 'user', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
        )
        .execute(pool)
        .await
        .unwrap();
        for (owner, role, session, content, created) in [
            ("ana", "tutor", "s1", "primeira", "2026-01-01T00:00:01.000Z"),
            ("ana", "tutor", "s1", "segunda", "2026-01-01T00:00:02.000Z"),
            (
                "beto",
                "tutor",
                "s1",
                "de outro",
                "2026-01-01T00:00:03.000Z",
            ),
        ] {
            sqlx::query(
                "INSERT INTO agent_conversation_history
                    (owner_user_id, agent_role, session_id, role, content, created_at)
                 VALUES (?1, ?2, ?3, 'user', ?4, ?5)",
            )
            .bind(owner)
            .bind(role)
            .bind(session)
            .bind(content)
            .bind(created)
            .execute(pool)
            .await
            .unwrap();
        }
        sqlx::query(
            "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
             VALUES ('agents_list', '[{\"role\":\"tutor\",\"preferred_model\":\"antigo\"}]', '2026-01-01T00:00:00.000Z')",
        )
        .execute(pool)
        .await
        .unwrap();
        let fixture = builder.finish().await;
        (
            AppState::new("4.2.1").with_storage(fixture.db.clone()),
            fixture,
        )
    }

    async fn agents_app_with_writer() -> (AppState, Fixture, tempfile::TempDir) {
        let (state, fixture) = agents_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let db_path = state.storage.as_deref().unwrap().path().to_path_buf();
        let writer = DomainWriter::new(
            "agents",
            db_path,
            Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            Duration::from_millis(200),
        );
        (
            state.with_agents_writer(Arc::new(writer)),
            fixture,
            lease_dir,
        )
    }

    #[tokio::test]
    async fn rotas_migradas_sem_sessao_respondem_401() {
        let (state, _fixture) = agents_app().await;
        for uri in [
            "/api/v1/agents/tutor",
            "/api/v1/agents/tutor/versions",
            "/api/v1/agent-routes",
            "/api/v1/agents/tutor/memories",
            "/api/v1/agents/tutor/references",
            "/api/v1/agents/tutor/references/references%2Fa.md",
            "/api/v1/agents/tutor/history",
            "/api/v1/tools",
        ] {
            let response = send(state.clone(), Method::GET, uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized", "{uri}");
            assert!(response.json.get("error").is_none(), "{uri}");
        }
    }

    #[tokio::test]
    async fn get_agent_usa_header_e_responde_404_do_express() {
        let (state, _fixture) = agents_app().await;
        let found = send(
            state.clone(),
            Method::GET,
            "/api/v1/agents/tutor",
            &with_auth(state_headers()),
            None,
        )
        .await;
        assert_eq!(found.status, StatusCode::OK);
        assert_eq!(found.json["proper_name"], "Tutor");
        assert_eq!(found.json["installed_skills"][0], "s1");

        let missing = send(
            state,
            Method::GET,
            "/api/v1/agents/inexistente",
            &with_auth(state_headers()),
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json,
            serde_json::json!({"detail":"Especialista não encontrado.","code":"not_found"})
        );
    }

    #[tokio::test]
    async fn versoes_rotas_e_memorias_escopadas_pelo_dono() {
        let (state, _fixture) = agents_app().await;
        let versions = send(
            state.clone(),
            Method::GET,
            "/api/v1/agents/tutor/versions",
            &with_auth(state_headers()),
            None,
        )
        .await;
        assert_eq!(
            versions.json,
            serde_json::json!([{"version":2,"summary":"v2"}])
        );

        let empty = send(
            state.clone(),
            Method::GET,
            "/api/v1/agents/sem-versao/versions",
            &with_auth(state_headers()),
            None,
        )
        .await;
        assert_eq!(empty.json, serde_json::json!([]));

        let routes = send(
            state.clone(),
            Method::GET,
            "/api/v1/agent-routes",
            &with_auth(state_headers()),
            None,
        )
        .await;
        assert_eq!(routes.json["routes"].as_array().unwrap().len(), 1);
        assert_eq!(routes.json["routes"][0]["owner_user_id"], "ana");

        let memories = send(
            state,
            Method::GET,
            "/api/v1/agents/tutor/memories",
            &with_auth(state_headers()),
            None,
        )
        .await;
        assert_eq!(
            memories.json,
            serde_json::json!([{"id":"mem_1","title":"nota"}])
        );
    }

    #[tokio::test]
    async fn referencias_e_historico_do_sqlite_com_path_guard() {
        let (state, _fixture) = agents_app().await;
        let list = send(
            state.clone(),
            Method::GET,
            "/api/v1/agents/tutor/references",
            &with_auth(state_headers()),
            None,
        )
        .await;
        assert_eq!(list.status, StatusCode::OK);
        assert_eq!(list.json["agent_role"], "tutor");
        assert_eq!(list.json["total"], 1);
        assert_eq!(list.json["references"][0]["path"], "references/a.md");
        assert!(list.json["references"][0].get("content_markdown").is_none());

        let one = send(
            state.clone(),
            Method::GET,
            "/api/v1/agents/tutor/references/references%2Fa.md",
            &with_auth(state_headers()),
            None,
        )
        .await;
        assert_eq!(one.status, StatusCode::OK);
        assert_eq!(one.json["content_markdown"], "conteudo");

        let invalid = send(
            state.clone(),
            Method::GET,
            "/api/v1/agents/tutor/references/..%2Fsegredo.md",
            &with_auth(state_headers()),
            None,
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "api_error");

        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/agents/tutor/references/references%2Fnao.md",
            &with_auth(state_headers()),
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);

        let history = send(
            state.clone(),
            Method::GET,
            "/api/v1/agents/tutor/history?session_id=s1",
            &with_auth(state_headers()),
            None,
        )
        .await;
        assert_eq!(history.status, StatusCode::OK);
        assert_eq!(history.json["agent_role"], "tutor");
        assert_eq!(history.json["session_id"], "s1");
        assert_eq!(history.json["messages"].as_array().unwrap().len(), 2);
        assert_eq!(history.json["messages"][0]["content"], "primeira");

        let other = send(
            state,
            Method::GET,
            "/api/v1/agents/tutor/history?session_id=sx",
            &with_auth(state_headers()),
            None,
        )
        .await;
        assert_eq!(other.json["messages"], serde_json::json!([]));
    }

    #[tokio::test]
    async fn tools_une_legado_e_manifesto_do_node() {
        let (state, _fixture) = agents_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/tools",
            &with_auth(state_headers()),
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let tools = response.json.as_array().unwrap();
        assert_eq!(
            tools[0],
            serde_json::json!({"id":"read_file","name":"Leitura de Arquivo","category":"filesystem"})
        );
        assert_eq!(tools[8]["id"], "request_approval");
        assert!(tools.len() > 9);
        assert!(tools[9].get("input_schema").is_some());
    }

    #[tokio::test]
    async fn headers_ausentes_respondem_503_e_invalidos_400() {
        let (state, _fixture) = agents_app().await;
        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/agents/tutor",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(missing.json["code"], "service_unavailable");

        let invalid = send(
            state,
            Method::GET,
            "/api/v1/agents/tutor",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Agents-List", "{nao-e-json"),
            ],
            None,
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "invalid_agents_header");
    }

    #[tokio::test]
    async fn escritas_nao_existem_sem_a_flag() {
        let (state, _fixture) = agents_app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/agents/tutor/memories",
            &[("x-calmon-session", SESSION)],
            Some(serde_json::json!({"title":"x"})),
        )
        .await;
        assert!(
            response.status == StatusCode::NOT_FOUND
                || response.status == StatusCode::METHOD_NOT_ALLOWED,
            "veio {}",
            response.status
        );
    }

    #[tokio::test]
    async fn escritas_de_memoria_e_rota_sob_lease() {
        let (state, fixture, _lease_dir) = agents_app_with_writer().await;
        let create = send(
            state.clone(),
            Method::POST,
            "/api/v1/agents/tutor/memories",
            &[("x-calmon-session", SESSION)],
            Some(serde_json::json!({"title":"nova"})),
        )
        .await;
        assert_eq!(create.status, StatusCode::CREATED);
        assert_eq!(create.json["agent_role"], "tutor");
        assert_eq!(create.json["owner_user_id"], "ana");
        assert_eq!(create.json["title"], "nova");
        let id = create.json["id"].as_str().unwrap().to_owned();

        let memories_payload = format!(r#"[["ana\u0000tutor",[{{"id":"{id}","title":"nova"}}]]]"#);
        let list = send(
            state.clone(),
            Method::GET,
            "/api/v1/agents/tutor/memories",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Agent-Memories", memories_payload.as_str()),
            ],
            None,
        )
        .await;
        assert_eq!(list.json[0]["title"], "nova");

        let delete = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/agents/tutor/memories/{id}"),
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(delete.status, StatusCode::OK);
        assert_eq!(delete.json, serde_json::json!({"deleted": true}));

        let route = send(
            state.clone(),
            Method::PUT,
            "/api/v1/agent-routes/tutor",
            &with_auth(vec![(
                "X-Calmon-Hybrid-Config",
                r#"{"default_model":"modelo-padrao"}"#,
            )]),
            Some(serde_json::json!({})),
        )
        .await;
        assert_eq!(route.status, StatusCode::OK);
        assert_eq!(route.json["provider"], "ollama");
        assert_eq!(route.json["key_id"], "local-ollama-default");

        let gemini = send(
            state.clone(),
            Method::PUT,
            "/api/v1/agent-routes/tutor",
            &with_auth(vec![(
                "X-Calmon-Hybrid-Config",
                r#"{"default_model":"gemini-2.5-flash"}"#,
            )]),
            Some(serde_json::json!({"model":"gemini-2.5-pro"})),
        )
        .await;
        assert_eq!(gemini.json["provider"], "gemini");
        assert_eq!(gemini.json["key_id"], "gemini-server-default");

        let removed = send(
            state.clone(),
            Method::DELETE,
            "/api/v1/agent-routes/tutor",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(removed.json, serde_json::json!({"deleted": true}));

        let applied = send(
            state,
            Method::POST,
            "/api/v1/agents/apply-model-recommendations",
            &[("x-calmon-session", SESSION)],
            Some(serde_json::json!({"assignments":[{"role":"tutor","model":"modelo-x"},{"role":"nada","model":"m"}]})),
        )
        .await;
        assert_eq!(applied.status, StatusCode::OK);
        assert_eq!(applied.json, serde_json::json!({"updated_count": 1}));

        let _ = fixture;
    }

    #[tokio::test]
    async fn segundo_escritor_recusa_a_escrita() {
        let (state, _fixture, lease_dir) = agents_app_with_writer().await;
        let holder = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let response = send(
            state,
            Method::POST,
            "/api/v1/agents/tutor/memories",
            &[("x-calmon-session", SESSION)],
            Some(serde_json::json!({"title":"bloqueada"})),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        holder.release().unwrap();
    }
}
