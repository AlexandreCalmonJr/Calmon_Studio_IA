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
//! | 27 | `POST /agents/:role/playground` | sessão | IA + histórico | adiada (IA) |
//! | 28 | `POST /agents/:role/task` | sessão | IA + histórico + `app_tasks` | adiada (IA) |
//! | 29 | `POST /agents/:role/stream` | sessão | IA + SSE | adiada (IA/streaming) |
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
    agent_memory_key, is_gemini_model_id, is_valid_agent_role_slug,
    infer_external_provider_from_model, js_string, js_truthy, normalize_agent_role_slug,
    normalize_persisted_agent_memory_entries, normalize_reference_path, AgentReference,
    AgentsRepository, StorageError,
};
use serde::Deserialize;
use serde_json::{Map, Value};

use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session, SessionUser};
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
            .route(
                "/api/v1/agents/{role}/memories",
                post(add_agent_memory),
            )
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
            let high = bytes.get(index + 1).and_then(|b| (*b as char).to_digit(16))?;
            let low = bytes.get(index + 2).and_then(|b| (*b as char).to_digit(16))?;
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
        .ok_or_else(|| {
            AgentsError::detail(StatusCode::NOT_FOUND, "Especialista não encontrado.")
        })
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
                return Ok(Json(pair.get(1).cloned().unwrap_or(Value::Array(Vec::new()))));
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
    let references = run_read(&state, move |repo| repo.list_references(&owner, &role_for_read)).await?;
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
    reference.map(|reference| Json(reference.full_json())).ok_or_else(|| {
        AgentsError::detail(StatusCode::NOT_FOUND, "Referência não encontrada.")
    })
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
    let body = body.map(|Json(value)| value).unwrap_or_else(|| Value::Object(Map::new()));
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
    entry.insert("key_label".to_owned(), Value::String("Roteador Híbrido".to_owned()));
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
            let role = item.get("role").map(js_string).unwrap_or_default().trim().to_owned();
            let model = item.get("model").map(js_string).unwrap_or_default().trim().to_owned();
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
        let json = serde_json::from_slice(&body).unwrap_or(Value::Null);
        Response {
            status,
            content_type,
            json,
        }
    }

    const AGENTS_RAW: &str = r#"[{"role":"tutor","name":"Tutor","proper_name":"Tutor","handle":"@tutor","mission":"ensinar","preferred_model":"auto","installed_skills":["s1"],"updated_at":"2026-01-01T00:00:00.000Z"},{"role":"outro","name":"Outro"}]"#;
    const ROUTES_RAW: &str = r#"[{"owner_user_id":"ana","agent_role":"tutor","model":"m1"},{"owner_user_id":"beto","agent_role":"tutor","model":"m2"},{"agent_role":"legado","model":"m3"}]"#;
    const MEMORIES_RAW: &str = r#"[["ana\u0000tutor",[{"id":"mem_1","title":"nota"}]],["beto\u0000tutor",[{"id":"mem_2"}]],["legado",[{"id":"mem_3"}]]]"#;
    const VERSIONS_RAW: &str = r#"[["tutor",[{"version":2,"summary":"v2"}]],["outro",[]]]"#;

    fn state_headers() -> Vec<(&'static str, &'static str)> {
        vec![
            ("X-Calmon-Agents-List", AGENTS_RAW),
            ("X-Calmon-Agent-Versions", VERSIONS_RAW),
            ("X-Calmon-Agent-Routes", ROUTES_RAW),
            ("X-Calmon-Agent-Memories", MEMORIES_RAW),
            ("X-Calmon-Hybrid-Config", r#"{"default_model":"modelo-padrao"}"#),
        ]
    }

    fn with_auth(mut headers: Vec<(&'static str, &'static str)>) -> Vec<(&'static str, &'static str)> {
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
            ("beto", "tutor", "s1", "de outro", "2026-01-01T00:00:03.000Z"),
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
        (state.with_agents_writer(Arc::new(writer)), fixture, lease_dir)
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
        assert_eq!(versions.json, serde_json::json!([{"version":2,"summary":"v2"}]));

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
        assert_eq!(memories.json, serde_json::json!([{"id":"mem_1","title":"nota"}]));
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
        assert_eq!(tools[0], serde_json::json!({"id":"read_file","name":"Leitura de Arquivo","category":"filesystem"}));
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

        let memories_payload = format!(
            r#"[["ana\u0000tutor",[{{"id":"{id}","title":"nova"}}]]]"#
        );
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
            &with_auth(vec![("X-Calmon-Hybrid-Config", r#"{"default_model":"modelo-padrao"}"#)]),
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
            &with_auth(vec![("X-Calmon-Hybrid-Config", r#"{"default_model":"gemini-2.5-flash"}"#)]),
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
