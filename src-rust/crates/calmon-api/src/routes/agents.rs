// Domínio `agents` (server/routes/agentsRouter.ts) — Lote N da Fase 4.
// ## Enumeração das 32 rotas
// | # | Rota | Auth | Estado / banco | Situação |
// |---|---|---|---|---|
// | 1 | `GET /agents` | sessão | `agents_list` | **migrada** (header interno) |
// | 2 | `GET /agents/cores` | sessão | `agent_cores` + provisão + semeadura | adiada (provisão/semeadura e `getAgentCore` semeia) |
// | 3 | `GET /agents/:role/core` | sessão | `agent_cores` (semeia se ausente) | adiada (semeadura do núcleo) |
// | 4 | `PUT /agents/:role/core` | sessão | `agent_cores` + `agent_routes` + `agents_list` + disco | adiada (upsert de núcleo + arquivos do workspace) |
// | 5 | `POST /agents` | sessão | `agents_list` + `skills_list` + `agent_versions` | **migrada** (lease `agents`; 503 sem escritor) |
// | 6 | `GET /agents/:role` | sessão | `agents_list` | **migrada** (header interno) |
// | 7 | `PUT /agents/:role/config` | sessão | `agents_list` + `agent_versions` | **migrada sob lease** |
// | 8 | `PUT /agents/:role/skills` | sessão | `agents_list` + `skills_list` + versões | **migrada** (lease `agents`; 503 sem escritor) |
// | 9 | `DELETE /agents/:role` | sessão | `agents_list` + `agent_versions` + `skills_list` | **migrada** (lease `agents`; 503 sem escritor) |
// | 10 | `GET /agents/:role/versions` | sessão | `agent_versions` | **migrada** (header interno) |
// | 11 | `POST /agents/:role/rollback` | sessão | `agents_list` + `agent_versions` | **migrada** (lease `agents`; 503 sem escritor) |
// | 12 | `GET /agent-routes` | sessão | `agent_routes` (por dono) | **migrada** (header interno) |
// | 13 | `PUT /agent-routes/:role` | sessão | `agent_routes` (por dono) | **migrada sob flag** |
// | 14 | `DELETE /agent-routes/:role` | sessão | `agent_routes` (por dono) | **migrada sob flag** |
// | 15 | `GET /agents/:role/memories` | sessão | `agent_memories` (por dono) | **migrada** (header interno) |
// | 16 | `POST /agents/:role/memories` | sessão | `agent_memories` (por dono) | **migrada sob flag** |
// | 17 | `DELETE /agents/:role/memories/:memoryId` | sessão | `agent_memories` (por dono) | **migrada sob flag** |
// | 18 | `GET /agents/:role/package` | sessão | `agent_cores` + `agent_references` | **migrada read-only** (sem semear blueprint) |
// | 19 | `PUT /agents/:role/package` | sessão | `agent_cores` + `agent_references` + workspace + auditoria | **migrada sob lease** |
// | 20 | `POST /agents/:role/package/restore` | sessão | blueprint + núcleo + referências + workspace + auditoria | **migrada sob lease** |
// | 21 | `GET /agents/:role/references` | sessão | `agent_references` | **migrada** (SQLite read-only) |
// | 22 | `GET /agents/:role/references/:referencePath` | sessão | `agent_references` | **migrada** (SQLite read-only) |
// | 23 | `PUT /agents/:role/references/:referencePath` | sessão | `agent_references` + workspace + auditoria | **migrada sob lease** |
// | 24 | `DELETE /agents/:role/references/:referencePath` | sessão | `agent_references` + workspace + auditoria | **migrada sob lease** |
// | 25 | `GET /agents/:role/package/export` | sessão | núcleo + referências → ZIP | **migrada** (ZIP armazenado) |
// | 26 | `POST /agents/:role/package/import` | sessão | ZIP + núcleo + referências + workspace + auditoria | **migrada sob lease** |
// | 27 | `POST /agents/:role/playground` | sessão | IA + histórico | **migrada sob flag** (`CALMON_RUST_ASSISTANT_LOOP`) |
// | 28 | `POST /agents/:role/task` | sessão | IA + histórico + `app_tasks` | **migrada sob flag** (runtime + lease `agents`) |
// | 29 | `POST /agents/:role/stream` | sessão | IA + SSE | **migrada sob flag** (`CALMON_RUST_ASSISTANT_LOOP` + lease `agents`) |
// | 30 | `POST /agents/apply-model-recommendations` | sessão | `agents_list` | **migrada sob flag** |
// | 31 | `GET /agents/:role/history` | sessão | `agent_conversation_history` (por dono) | **migrada** (SQLite read-only) |
// | 32 | `GET /tools` | sessão | constante `capabilityManifest()` | **migrada** (estática) |
// ## Estado do Node via headers internos
// `X-Calmon-Agents-List`, `X-Calmon-Agent-Versions`, `X-Calmon-Agent-Routes`,
// `X-Calmon-Agent-Memories` e `X-Calmon-Hybrid-Config` (só na escrita de rota).
// Ausente → 503 (o Node é a fonte da verdade); inválido ou acima do teto →
// 400. O proxy OMITE estado acima do teto (nunca trunca) e o fallback Express
// preserva o contrato externo.
// ## Escopo por dono
// Produto single-user (ADR-015): o catálogo é compartilhado e memórias,
// histórico e rotas são do dono da sessão, como em `agentOwnerScope.ts`.
// ## Normalizações declaradas
// - O contrato normaliza só campos voláteis (timestamps ISO e ids `mem_<ms>`).
// - `?session_id` repetido: o Express stringifica o array (`"a,b"`); a
//   extração do Axum responde 400 para a chave duplicada (caso não exercitado).
// - O corte de 64 do dono é UTF-16 (`js_slice`); um par substituto partido é
//   descartado inteiro (o JS manteria o high surrogate).
// - `POST /agents/:role/memories` espalha apenas corpo objeto (o Express
//   espalharia índices de array/string; não é caso de uso da API).
// - `POST /agents`, `PUT /agents/:role/skills`, `DELETE /agents/:role` e
//   `POST /agents/:role/rollback` gravam `agents_list`, `skills_list` e
//   `agent_versions` sob o lease `agents`; sem lease respondem 503 (o Express
//   continua atendendo). O proxy recarrega a memória do Express depois do 2xx
//   (`agents_list`); `skills_list`/`agent_versions` ficam coerentes no boot.
// - `GET /agents` só espelha o header interno: a provisão de pacotes e a
//   semeadura de pacotes do Express não rodam nesta requisição (escrevem no
//   SQLite e na memória do processo).
// - O `(valor || 1) + 1` das versões usa a semântica do `+` do JS para número
//   e texto; o resumo do rollback formata números como o `Number#toString`
//   nos casos comuns (inteiros e decimais), sem os expoentes do JS.
use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, SessionUser,
};
use crate::control_plane::zip::{read_zip, ZipError, ZipWriter};
use crate::error::ApiError;
use crate::state::AppState;
use axum::body::to_bytes;
use axum::extract::{Extension, Path, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use calmon_storage::{
    agent_memory_key, infer_external_provider_from_model, is_gemini_model_id,
    is_valid_agent_role_slug, js_len, js_number, js_slice, js_string, js_trim, js_truthy,
    normalize_agent_role_slug, normalize_owner_user_id, normalize_persisted_agent_memory_entries,
    normalize_reference_path, AgentReference, AgentsRepository, StorageError,
    AGENTS_LIST_NAMESPACE, AGENT_MEMORIES_NAMESPACE, AGENT_ROUTES_NAMESPACE,
    AGENT_VERSIONS_NAMESPACE, MAX_REFERENCE_BYTES,
};
use regex::Regex;
use serde::Deserialize;
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
// `serverState.agentsList` serializado pelo proxy.
const AGENTS_HEADER: &str = "x-calmon-agents-list";
// `Array.from(serverState.agentVersions.entries())`.
const AGENT_VERSIONS_HEADER: &str = "x-calmon-agent-versions";
// `serverState.agentRoutes`.
const AGENT_ROUTES_HEADER: &str = "x-calmon-agent-routes";
// `Array.from(serverState.agentMemories.entries())`.
const AGENT_MEMORIES_HEADER: &str = "x-calmon-agent-memories";
// `serverState.hybridConfig` (só `default_model` é usado).
const HYBRID_CONFIG_HEADER: &str = "x-calmon-hybrid-config";
// `serverState.skillsList` persistido por `persistAgentsAndSkills`
// (`app_state_snapshots`).
const SKILLS_LIST_NAMESPACE: &str = "skills_list";
// Mesmo teto da lista de agentes do domínio `sync`.
pub const MAX_AGENTS_HEADER_BYTES: usize = 32_768;
// Histórico de versões por papel (só o papel pedido é lido).
pub const MAX_AGENT_VERSIONS_HEADER_BYTES: usize = 12_288;
// Rotas de modelo (por dono).
pub const MAX_AGENT_ROUTES_HEADER_BYTES: usize = 8_192;
// Memórias de agente (chave composta + listas).
pub const MAX_AGENT_MEMORIES_HEADER_BYTES: usize = 32_768;
// Configuração híbrida (mesmo teto do `sync`).
pub const MAX_HYBRID_CONFIG_HEADER_BYTES: usize = 2_048;
// Limites do pacote do agente (`skillPackage.ts` + contrato do plano).
// `MAX_SOUL_CHARS`/`MAX_MEMORY_CHARS` do `agentsRouter.ts`.
const MAX_SOUL_CHARS: usize = 24_000;
// `MAX_MEMORY_CHARS` do `agentsRouter.ts`.
const MAX_MEMORY_CHARS: usize = 24_000;
// `MAX_SKILL_CHARS` do `agentsRouter.ts`.
const MAX_SKILL_CHARS: usize = 32_000;
// Teto do corpo `.zip` do import (8 MB, `express.raw`).
const MAX_PACKAGE_BYTES: usize = 8 * 1024 * 1024;
// Soma máxima das referências do pacote (4 MB).
const MAX_PACKAGE_REFERENCES_BYTES: usize = 4 * 1024 * 1024;
// `MAX_REFERENCES_PER_AGENT` de `skillPackage.ts`.
const MAX_PACKAGE_REFERENCES: usize = 20;
// Cota de escrita do import: 30 operações por minuto por dono.
const PACKAGE_WRITE_LIMIT: usize = 30;
// Janela da cota de escrita do import.
const PACKAGE_WRITE_WINDOW: Duration = Duration::from_secs(60);
// Formato do `manifest.json` do pacote.
const PACKAGE_MANIFEST_FORMAT: &str = "calmon-agent-package";
// Versão do `manifest.json` do pacote.
const PACKAGE_MANIFEST_VERSION: i64 = 1;
// Arquivos de núcleo aceitos no pacote.
const PACKAGE_CORE_FILES: [&str; 3] = ["SOUL.md", "MEMORY.md", "SKILL.md"];
// Limites da validação do `SKILL.md` (`skillPackage.ts`).
// `MAX_NAME_CHARS`.
const MAX_SKILL_NAME_CHARS: usize = 64;
// `MAX_DESCRIPTION_CHARS`.
const MAX_SKILL_DESCRIPTION_CHARS: usize = 1_024;
// `MAX_SKILL_BODY_LINES`.
const MAX_SKILL_BODY_LINES: usize = 250;
// `MAX_SKILL_BODY_CHARS`.
const MAX_SKILL_BODY_CHARS: usize = 32_000;
pub fn router(state: AppState) -> Router<AppState> {
    let mut routes = Router::new()
        .route("/api/v1/agents", get(list_agents))
        .route("/api/v1/agents/{role}/versions", get(agent_versions))
        .route("/api/v1/agent-routes", get(list_agent_routes))
        .route("/api/v1/agents/{role}/memories", get(list_agent_memories))
        .route(
            "/api/v1/agents/{role}/references/{referencePath}",
            get(get_reference)
                .put(save_agent_reference)
                .delete(delete_agent_reference),
        )
        .route("/api/v1/agents/{role}/references", get(list_references))
        .route("/api/v1/agents/{role}/history", get(agent_history))
        .route(
            "/api/v1/agents/{role}/package/export",
            get(export_agent_package),
        )
        // O import fica sempre registrado: sem o lease `agents` ele responde
        // 503 (o fallback Express continua sendo a rota do Node sem a flag).
        .route(
            "/api/v1/agents/{role}/package/import",
            post(import_agent_package),
        )
        .route("/api/v1/tools", get(tools))
        .route("/api/v1/agents/{role}", get(get_agent))
        // Escritas do catálogo: sempre registradas; sem o lease `agents` o
        // `run_write_agents` responde 503 e o Express continua atendendo.
        .route("/api/v1/agents", post(create_agent))
        .route("/api/v1/agents/{role}/skills", put(update_agent_skills))
        .route("/api/v1/agents/{role}/config", put(update_agent_config))
        .route(
            "/api/v1/agents/{role}/package",
            get(get_agent_package).put(save_agent_package),
        )
        .route(
            "/api/v1/agents/{role}/package/restore",
            post(restore_agent_package),
        )
        .route("/api/v1/agents/{role}", axum::routing::delete(delete_agent))
        .route("/api/v1/agents/{role}/rollback", post(rollback_agent));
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
    // O playground resolve o provedor pelo cofre do usuário, como o chat.
    routes = routes.route("/api/v1/agents/{role}/playground", post(agent_playground));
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
// Erros de rota do `agentsRouter`: o wrapper do Express acrescenta `code` a
// `{detail}` (`api_error`, `not_found`, ...); auth/lease/SQLite continuam no
// envelope padrão de [`ApiError`].
pub(crate) enum AgentsError {
    Api(ApiError),
    Detail {
        status: StatusCode,
        detail: String,
    },
    /// Resposta de erro com campos extras do Express (`errors`, `findings`).
    Body {
        status: StatusCode,
        body: Value,
    },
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
    fn body(status: StatusCode, body: Value) -> Self {
        Self::Body { status, body }
    }
    /// Mensagem de erro para consumidores que não devolvem HTTP (handlers do
    /// control plane): o `detail` do envelope ou o próprio corpo serializado.
    pub(crate) fn into_message(self) -> String {
        match self {
            Self::Api(err) => err.detail,
            Self::Detail { detail, .. } => detail,
            Self::Body { body, .. } => body
                .get("detail")
                .and_then(Value::as_str)
                .map(str::to_owned)
                .unwrap_or_else(|| body.to_string()),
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
            Self::Body { status, mut body } => {
                if let Value::Object(map) = &mut body {
                    map.entry("code".to_owned())
                        .or_insert_with(|| Value::String(code_for(status).to_owned()));
                }
                (status, Json(body)).into_response()
            }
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
// Lê o banco read-only numa tarefa bloqueante (`rusqlite` é síncrono).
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
// Escrita sob lease: `spawn_blocking` porque `rusqlite` é síncrono.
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
// Escrita sob lease que preserva o erro de domínio do handler (400/404/503
// literais do Express) em vez de esmagá-lo em [`ApiError`] de armazenamento.
async fn run_write_agents<T, F>(state: &AppState, op: F) -> Result<T, AgentsError>
where
    T: Send + 'static,
    F: FnOnce(&AgentsRepository) -> Result<T, AgentsError> + Send + 'static,
{
    use crate::writer::DomainWriteError;
    let writer = state.agents_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de agents não configurado (CALMON_RUST_WRITES=agents).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(|db_path| {
            let repo = AgentsRepository::writable(db_path).map_err(storage_error)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de agents falhou: {err}")))?
    .map_err(|err| match err {
        DomainWriteError::Write(write) => AgentsError::Api(write.into_api_error(domain)),
        DomainWriteError::Domain(error) => error,
    })
}
// Lê um namespace de lista de `app_state_snapshots` como o boot do Node
// (`restoreArrayField` exige array): ausente ou de outro tipo → 503, porque o
// Node teria o estado em memória e o Axum não inventa catálogo.
pub(crate) fn load_list_entries(
    repo: &AgentsRepository,
    namespace: &str,
) -> Result<Vec<Value>, AgentsError> {
    match repo.load_namespace::<Value>(namespace) {
        Ok(Some(Value::Array(items))) => Ok(items),
        Ok(_) => Err(AgentsError::Api(ApiError::service_unavailable(format!(
            "Estado indisponível: {namespace} ainda não foi semeado no SQLite."
        )))),
        Err(err) => Err(storage_error(err)),
    }
}

// Na criação do primeiro agente em banco limpo os namespaces de catálogo
// ainda não existem: ausência (`None`) vira lista vazia, sem inventar dados.
fn load_list_entries_or_empty(
    repo: &AgentsRepository,
    namespace: &str,
) -> Result<Vec<Value>, AgentsError> {
    match repo.load_namespace::<Value>(namespace) {
        Ok(Some(Value::Array(items))) => Ok(items),
        Ok(None) => Ok(Vec::new()),
        Ok(_) => Err(AgentsError::Api(ApiError::service_unavailable(format!(
            "Estado indisponível: {namespace} ainda não foi semeado no SQLite."
        )))),
        Err(err) => Err(storage_error(err)),
    }
}
// Lê um namespace de mapa (`agent_versions`) com a normalização do boot do
// Node (`restoreMapFromNamespace`): pares `[chave, array]`, chave não vazia;
// duplicatas mantêm a primeira posição e o último valor (semântica de `Map`).
pub(crate) fn load_map_entries(
    repo: &AgentsRepository,
    namespace: &str,
) -> Result<Vec<(String, Value)>, AgentsError> {
    let payload: Option<Value> = repo.load_namespace(namespace).map_err(storage_error)?;
    let mut out: Vec<(String, Value)> = Vec::new();
    if let Some(Value::Array(entries)) = payload {
        for entry in entries {
            let Some(pair) = entry.as_array() else {
                continue;
            };
            if pair.len() < 2 {
                continue;
            }
            let Some(key) = pair[0].as_str() else {
                continue;
            };
            if key.is_empty() || !pair[1].is_array() {
                continue;
            }
            match out.iter_mut().find(|(existing, _)| existing == key) {
                Some((_, value)) => *value = pair[1].clone(),
                None => out.push((key.to_owned(), pair[1].clone())),
            }
        }
    }
    Ok(out)
}
// `Array.from(serverState.agentVersions.entries())` de volta ao namespace.
pub(crate) fn save_versions(
    repo: &AgentsRepository,
    versions: &[(String, Value)],
) -> Result<(), AgentsError> {
    let payload = Value::Array(
        versions
            .iter()
            .map(|(key, value)| Value::Array(vec![Value::String(key.clone()), value.clone()]))
            .collect(),
    );
    repo.save_namespace(calmon_storage::AGENT_VERSIONS_NAMESPACE, &payload)
        .map_err(storage_error)
}
// `recordAgentVersion` de `serverState.ts`: insere no topo do histórico do
// papel, com o snapshot dos campos do agente, e corta em 20.
pub(crate) fn record_agent_version(
    versions: &mut Vec<(String, Value)>,
    agent: &Value,
    summary: &str,
    saved_at: &str,
) {
    let role = agent.get("role").map(js_string).unwrap_or_default();
    let index = match versions.iter().position(|(key, _)| key == &role) {
        Some(index) => index,
        None => {
            versions.push((role, Value::Array(Vec::new())));
            versions.len() - 1
        }
    };
    let mut list = match &versions[index].1 {
        Value::Array(items) => items.clone(),
        _ => Vec::new(),
    };
    let mut snapshot = Map::new();
    for key in [
        "name",
        "proper_name",
        "handle",
        "mission",
        "system_prompt",
        "preferred_model",
        "routing_policy",
        "autonomy_level",
        "is_read_only",
        "strict_focus",
        "strict_topic",
    ] {
        if let Some(value) = agent.get(key) {
            snapshot.insert(key.to_owned(), value.clone());
        }
    }
    // `[...agent.delegation_targets]`: o Node lança TypeError sem array; aqui
    // um valor solto vira lista de um item (diferença declarada).
    for key in ["delegation_targets", "allowed_tools"] {
        match agent.get(key) {
            Some(Value::Array(items)) => {
                snapshot.insert(key.to_owned(), Value::Array(items.clone()));
            }
            Some(value) => {
                snapshot.insert(key.to_owned(), Value::Array(vec![value.clone()]));
            }
            None => {}
        }
    }
    if let Some(mascot) = agent.get("mascot") {
        snapshot.insert(
            "mascot".to_owned(),
            match mascot {
                Value::Object(fields) => Value::Object(fields.clone()),
                _ => Value::Object(Map::new()),
            },
        );
    }
    let mut record = Map::new();
    if let Some(version) = agent.get("version") {
        record.insert("version".to_owned(), version.clone());
    }
    record.insert("saved_at".to_owned(), Value::String(saved_at.to_owned()));
    record.insert("summary".to_owned(), Value::String(summary.to_owned()));
    record.insert("snapshot".to_owned(), Value::Object(snapshot));
    list.insert(0, Value::Object(record));
    list.truncate(20);
    versions[index].1 = Value::Array(list);
}
// Header interno obrigatório: ausente → 503; não ASCII ou acima do teto → 400.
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
// `readPackageRole`: normaliza e valida o papel (400 literal do Express).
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
// `decodeURIComponent` do Express: `%` malformado → `null` (400).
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
// `readReferencePathParam`: decodifica de novo e aplica o path guard.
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
// `agents_list` para leitura: header interno quando o proxy o injeta (Fase 4)
// ou o snapshot do SQLite no frontdoor, onde o Express não injeta headers.
async fn agents_from_request(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<Vec<Value>, AgentsError> {
    if headers.contains_key(AGENTS_HEADER) {
        return parse_array(
            state_header(
                headers,
                AGENTS_HEADER,
                MAX_AGENTS_HEADER_BYTES,
                "invalid_agents_header",
            )?,
            AGENTS_HEADER,
            "invalid_agents_header",
        )
        .map_err(AgentsError::Api);
    }
    let storage = state.storage.as_deref().ok_or_else(|| {
        AgentsError::Api(ApiError::service_unavailable(
            "Storage SQLite não configurado para agents.",
        ))
    })?;
    let path = storage.path().to_path_buf();
    let agents = tokio::task::spawn_blocking(move || -> Result<Vec<Value>, StorageError> {
        let repo = AgentsRepository::read_only(path)?;
        Ok(repo
            .load_namespace::<Vec<Value>>(AGENTS_LIST_NAMESPACE)?
            .unwrap_or_default())
    })
    .await
    .map_err(|err| {
        AgentsError::Api(ApiError::internal(format!(
            "Tarefa de leitura de agents falhou: {err}"
        )))
    })?
    .map_err(|err| {
        AgentsError::Api(ApiError::internal(format!(
            "Falha ao ler agents_list: {err}"
        )))
    })?;
    Ok(agents)
}
async fn load_agent_projection(
    state: &AppState,
    namespace: &'static str,
) -> Result<Vec<Value>, AgentsError> {
    let storage = state.storage.as_deref().ok_or_else(|| {
        AgentsError::Api(ApiError::service_unavailable(
            "Storage SQLite não configurado para projeções de agentes.",
        ))
    })?;
    let path = storage.path().to_path_buf();
    tokio::task::spawn_blocking(move || -> Result<Vec<Value>, StorageError> {
        let repo = AgentsRepository::read_only(path)?;
        Ok(repo
            .load_namespace::<Vec<Value>>(namespace)?
            .unwrap_or_default())
    })
    .await
    .map_err(|err| {
        AgentsError::Api(ApiError::internal(format!(
            "Tarefa de leitura de projeção de agente falhou: {err}"
        )))
    })?
    .map_err(|err| {
        AgentsError::Api(ApiError::internal(format!(
            "Falha ao ler projeção de agente: {err}"
        )))
    })
}
// 1. `GET /agents` — `agents_list` do header interno ou do SQLite.
async fn list_agents(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, AgentsError> {
    let agents = agents_from_request(&state, &headers).await?;
    Ok(Json(Value::Array(agents)))
}
// 6. `GET /agents/:role` — objeto do `agents_list` (header ou SQLite).
async fn get_agent(
    State(state): State<AppState>,
    Path(role): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, AgentsError> {
    let agents = agents_from_request(&state, &headers).await?;
    agents
        .into_iter()
        .find(|agent| agent.get("role") == Some(&Value::String(role.clone())))
        .map(Json)
        .ok_or_else(|| AgentsError::detail(StatusCode::NOT_FOUND, "Especialista não encontrado."))
}
// 10. `GET /agents/:role/versions`.
async fn agent_versions(
    State(state): State<AppState>,
    Path(role): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, AgentsError> {
    let entries = match headers.get(AGENT_VERSIONS_HEADER) {
        Some(_) => parse_array(
            state_header(
                &headers,
                AGENT_VERSIONS_HEADER,
                MAX_AGENT_VERSIONS_HEADER_BYTES,
                "invalid_agent_versions_header",
            )?,
            AGENT_VERSIONS_HEADER,
            "invalid_agent_versions_header",
        )
        .map_err(AgentsError::Api)?,
        None => load_agent_projection(&state, AGENT_VERSIONS_NAMESPACE).await?,
    };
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
// 12. `GET /agent-routes` (só do dono).
async fn list_agent_routes(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
) -> Result<Json<Value>, AgentsError> {
    let routes = match headers.get(AGENT_ROUTES_HEADER) {
        Some(_) => parse_array(
            state_header(
                &headers,
                AGENT_ROUTES_HEADER,
                MAX_AGENT_ROUTES_HEADER_BYTES,
                "invalid_agent_routes_header",
            )?,
            AGENT_ROUTES_HEADER,
            "invalid_agent_routes_header",
        )
        .map_err(AgentsError::Api)?,
        None => load_agent_projection(&state, AGENT_ROUTES_NAMESPACE).await?,
    };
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
// 15. `GET /agents/:role/memories` (chave composta dono+papel).
async fn list_agent_memories(
    State(state): State<AppState>,
    Path(role): Path<String>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
) -> Result<Json<Value>, AgentsError> {
    let entries = match headers.get(AGENT_MEMORIES_HEADER) {
        Some(_) => parse_array(
            state_header(
                &headers,
                AGENT_MEMORIES_HEADER,
                MAX_AGENT_MEMORIES_HEADER_BYTES,
                "invalid_agent_memories_header",
            )?,
            AGENT_MEMORIES_HEADER,
            "invalid_agent_memories_header",
        )
        .map_err(AgentsError::Api)?,
        None => load_agent_projection(&state, AGENT_MEMORIES_NAMESPACE).await?,
    };
    let normalized = normalize_persisted_agent_memory_entries(&entries);
    let key = agent_memory_key(&session.username, &role);
    let list = normalized
        .into_iter()
        .find(|(entry_key, _)| entry_key == &key)
        .map(|(_, value)| value)
        .unwrap_or_else(|| Value::Array(Vec::new()));
    Ok(Json(list))
}
// 21. `GET /agents/:role/references`.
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
// 22. `GET /agents/:role/references/:referencePath`.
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
// 23. Persiste referência Markdown no SQLite sob escopo dono+papel.
async fn save_agent_reference(
    State(state): State<AppState>,
    Path((role, reference_path)): Path<(String, String)>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, AgentsError> {
    let role = read_package_role(&role)?;
    let reference_path = read_reference_path(&reference_path)?;
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let content = body
        .get("content_markdown")
        .and_then(Value::as_str)
        .ok_or_else(|| {
            AgentsError::detail(StatusCode::BAD_REQUEST, "content_markdown é obrigatório.")
        })?
        .to_owned();
    if content.len() > MAX_REFERENCE_BYTES as usize {
        return Err(AgentsError::detail(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Referência excede o limite de 256 KB.",
        ));
    }
    let raw_title = body
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    // Sem título explícito, deriva do primeiro `# Título` do markdown (mesmo
    // fallback da importação de pacote e do editor Express).
    let title = if raw_title.is_empty() {
        reference_title_from_markdown(&content)
    } else {
        raw_title
    };
    let raw_when_to_load = body
        .get("when_to_load")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let when_to_load = if raw_when_to_load.is_empty() {
        reference_when_to_load_from_markdown(&content)
    } else {
        raw_when_to_load
    };
    if title.chars().count() > 200 || when_to_load.chars().count() > 500 {
        return Err(AgentsError::detail(
            StatusCode::BAD_REQUEST,
            "Título ou instrução de carregamento excede o limite.",
        ));
    }
    let owner = session.username.clone();
    let actor = session.username.clone();
    let role_for_read = role.clone();
    let (core, existing) = run_read(&state, move |repo| {
        let core = repo
            .get_agent_core(&owner, &role_for_read)
            .map_err(|error| StorageError::InvalidData(error.to_string()))?;
        let refs = repo
            .list_references(&owner, &role_for_read)
            .map_err(|error| StorageError::InvalidData(error.to_string()))?;
        Ok((core, refs))
    })
    .await?;
    if core.is_null() {
        return Err(AgentsError::detail(
            StatusCode::NOT_FOUND,
            "Núcleo do especialista não encontrado.",
        ));
    }
    let was_created = !existing
        .iter()
        .any(|reference| reference.path == reference_path);
    let mut references: Vec<Value> = existing
        .iter()
        .map(|reference| reference.full_json())
        .collect();
    let new_reference = serde_json::json!({
        "path": reference_path.clone(),
        "title": title,
        "when_to_load": when_to_load,
        "content_markdown": content.clone()
    });
    if let Some(item) = references
        .iter_mut()
        .find(|item| item.get("path").and_then(Value::as_str) == Some(reference_path.as_str()))
    {
        *item = new_reference;
    } else {
        references.push(new_reference);
    }
    if references.len() > MAX_PACKAGE_REFERENCES {
        return Err(AgentsError::detail(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Limite de 20 referências por agente atingido.",
        ));
    }
    let total_bytes: usize = references
        .iter()
        .map(|item| {
            item.get("content_markdown")
                .and_then(Value::as_str)
                .unwrap_or("")
                .len()
        })
        .sum();
    if total_bytes > MAX_PACKAGE_REFERENCES_BYTES {
        return Err(AgentsError::detail(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Referências excedem o limite total de 4 MB.",
        ));
    }
    let workspace_dir = agent_package_workspace_dir(&state, &actor, &role)?;
    let digest = Sha256::digest(content.as_bytes());
    let hash: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    let action = if was_created {
        "agent_reference.created"
    } else {
        "agent_reference.updated"
    };
    let detail = audit_detail(
        action,
        &role,
        serde_json::json!({
            "path": reference_path.clone(), "sha256": hash, "bytes": content.len()
        }),
    );
    let owner_for_write = actor.clone();
    let role_for_write = role.clone();
    let path_for_read = reference_path.clone();
    let (saved_core, saved_reference) = run_write_agents(&state, move |repo| {
        let core = repo
            .import_agent_package_synced(
                &owner_for_write,
                &role_for_write,
                core.get("soul_markdown")
                    .and_then(Value::as_str)
                    .unwrap_or(""),
                core.get("memory_markdown")
                    .and_then(Value::as_str)
                    .unwrap_or(""),
                core.get("skill_markdown")
                    .and_then(Value::as_str)
                    .unwrap_or(""),
                &references,
                &workspace_dir,
                None,
                &actor,
                action,
                &detail,
            )
            .map_err(storage_error)?;
        let reference = repo
            .get_reference(&owner_for_write, &role_for_write, &path_for_read)
            .map_err(storage_error)?
            .ok_or_else(|| {
                AgentsError::detail(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "Referência salva não pôde ser relida.",
                )
            })?;
        Ok((core, reference))
    })
    .await?;
    let _ = saved_core;
    Ok(Json(saved_reference.summary_json()))
}

// 24. Remove somente a referência do usuário autenticado.
async fn delete_agent_reference(
    State(state): State<AppState>,
    Path((role, reference_path)): Path<(String, String)>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AgentsError> {
    let role = read_package_role(&role)?;
    let reference_path = read_reference_path(&reference_path)?;
    let owner = session.username.clone();
    let actor = session.username.clone();
    let role_for_read = role.clone();
    let (core, existing) = run_read(&state, move |repo| {
        let core = repo
            .get_agent_core(&owner, &role_for_read)
            .map_err(|error| StorageError::InvalidData(error.to_string()))?;
        let refs = repo
            .list_references(&owner, &role_for_read)
            .map_err(|error| StorageError::InvalidData(error.to_string()))?;
        Ok((core, refs))
    })
    .await?;
    if core.is_null() {
        return Err(AgentsError::detail(
            StatusCode::NOT_FOUND,
            "Núcleo do especialista não encontrado.",
        ));
    }
    let mut references: Vec<Value> = existing
        .iter()
        .map(|reference| reference.full_json())
        .collect();
    let before = references.len();
    references
        .retain(|item| item.get("path").and_then(Value::as_str) != Some(reference_path.as_str()));
    if references.len() == before {
        return Ok(Json(
            serde_json::json!({ "deleted": false, "path": reference_path }),
        ));
    }
    let workspace_dir = agent_package_workspace_dir(&state, &actor, &role)?;
    let detail = audit_detail(
        "agent_reference.deleted",
        &role,
        serde_json::json!({
            "path": reference_path.clone()
        }),
    );
    let owner_for_write = actor.clone();
    let role_for_write = role.clone();
    let response_path = reference_path.clone();
    run_write_agents(&state, move |repo| {
        repo.import_agent_package_synced(
            &owner_for_write,
            &role_for_write,
            core.get("soul_markdown")
                .and_then(Value::as_str)
                .unwrap_or(""),
            core.get("memory_markdown")
                .and_then(Value::as_str)
                .unwrap_or(""),
            core.get("skill_markdown")
                .and_then(Value::as_str)
                .unwrap_or(""),
            &references,
            &workspace_dir,
            None,
            &actor,
            "agent_reference.deleted",
            &detail,
        )
        .map_err(storage_error)?;
        Ok(())
    })
    .await?;
    Ok(Json(
        serde_json::json!({ "deleted": true, "path": response_path }),
    ))
}

// 25. `GET /agents/:role/package/export` — ZIP armazenado com o núcleo, as
// referências e o `manifest.json` (`sha256` e bytes por arquivo).
///
// Diferença declarada: sem o registro de blueprints do Node, o `blueprint` do
// manifesto e o `proper_name` vêm do `agents_list`/`agent_cores` do SQLite e
// não há semeadura do pacote (`hydrateInstalledPackResourcesForUser`).
async fn export_agent_package(
    State(state): State<AppState>,
    Path(role): Path<String>,
    Extension(session): Extension<SessionUser>,
) -> Result<Response, AgentsError> {
    let role = read_package_role(&role)?;
    let owner = session.username;
    let role_for_read = role.clone();
    let (core, references, agent) = run_read(&state, move |repo| {
        let core = repo.get_agent_core(&owner, &role_for_read)?;
        let references = repo.list_references(&owner, &role_for_read)?;
        let agents: Option<Value> = repo.load_namespace(AGENTS_LIST_NAMESPACE)?;
        let agent = agents.and_then(|value| match value {
            Value::Array(items) => items.into_iter().find(|item| {
                item.get("role").and_then(Value::as_str) == Some(role_for_read.as_str())
            }),
            _ => None,
        });
        Ok((core, references, agent))
    })
    .await?;
    if core.is_null() && agent.is_none() {
        return Err(AgentsError::detail(
            StatusCode::NOT_FOUND,
            "Especialista não encontrado.",
        ));
    }
    let proper_name = agent
        .as_ref()
        .and_then(|agent| agent.get("proper_name"))
        .filter(|value| js_truthy(value))
        .map(js_string)
        .unwrap_or_else(|| role.clone());
    let core_text = |key: &str| -> String {
        core.get(key)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned()
    };
    let soul = core_text("soul_markdown");
    let memory = core_text("memory_markdown");
    let skill = core_text("skill_markdown");
    let blueprint_version = core
        .get("blueprint_version")
        .and_then(Value::as_i64)
        .unwrap_or(0)
        .max(0);
    let filename_version = if blueprint_version == 0 {
        1
    } else {
        blueprint_version
    };
    let blueprint = match core.get("blueprint_id").and_then(Value::as_str) {
        Some(id) => serde_json::json!({ "id": id, "version": blueprint_version }),
        None => Value::Null,
    };
    let license = parse_skill_package(&skill)
        .frontmatter
        .license
        .unwrap_or_else(|| "não declarada".to_owned());
    let mut entries: Vec<(String, String)> = vec![
        ("SOUL.md".to_owned(), soul),
        ("MEMORY.md".to_owned(), memory),
        ("SKILL.md".to_owned(), skill),
    ];
    entries.extend(
        references
            .iter()
            .map(|reference| (reference.path.clone(), reference.content_markdown.clone())),
    );
    let files: Vec<Value> = entries
        .iter()
        .map(|(path, content)| {
            serde_json::json!({
                "path": path,
                "sha256": sha256_hex(content),
                "bytes": content.len(),
            })
        })
        .collect();
    let manifest = serde_json::json!({
        "format": PACKAGE_MANIFEST_FORMAT,
        "version": PACKAGE_MANIFEST_VERSION,
        "generated_at": state.gateway.clock().now_iso(),
        "agent": { "role": role, "proper_name": proper_name },
        "blueprint": blueprint,
        "license": license,
        "files": files,
    });
    let manifest_text = serde_json::to_string_pretty(&manifest)
        .map_err(|err| ApiError::internal(format!("Falha ao serializar o manifesto: {err}")))?;
    let modified_ms = state.gateway.clock().now_ms();
    let mut writer = ZipWriter::new();
    writer
        .add_entry("manifest.json", manifest_text.as_bytes(), modified_ms)
        .map_err(zip_write_error)?;
    for (path, content) in &entries {
        writer
            .add_entry(path, content.as_bytes(), modified_ms)
            .map_err(zip_write_error)?;
    }
    let zip = writer.finish().map_err(zip_write_error)?;
    let disposition = format!("attachment; filename=\"{role}-package-v{filename_version}.zip\"");
    let mut response = Response::new(axum::body::Body::from(zip));
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/zip"),
    );
    headers.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_str(&disposition)
            .map_err(|_| ApiError::internal("Nome do pacote inválido para o header."))?,
    );
    Ok(response)
}
fn zip_write_error(err: ZipError) -> AgentsError {
    ApiError::internal(format!("Falha ao montar o ZIP do pacote: {err}")).into()
}
#[derive(Debug, Deserialize)]
struct HistoryQuery {
    session_id: Option<String>,
}
// 31. `GET /agents/:role/history?session_id=`.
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
// 32. `GET /tools` — legado + manifesto de capacidades gerado do Node.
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
// 5. `POST /agents` (201) sob o lease `agents`.
///
// Reproduz a criação do Express sobre os snapshots de `agents_list`,
// `skills_list` e `agent_versions` (os três `persistStateNamespace` de
// `persistAgentsAndSkills`). Sem o lease responde 503 e o Express atende.
async fn create_agent(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), AgentsError> {
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let proper_name = js_trim(&body_string_or(&body, "proper_name", "")).to_owned();
    let name = js_trim(&match body.get("name") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => proper_name.clone(),
    })
    .to_owned();
    if name.is_empty() || js_len(&name) < 2 {
        return Err(AgentsError::detail(
            StatusCode::BAD_REQUEST,
            "Informe um nome válido para o especialista.",
        ));
    }
    let created = run_write_agents(&state, move |repo| {
        let mut agents = load_list_entries_or_empty(repo, AGENTS_LIST_NAMESPACE)?;
        let mut skills = load_list_entries_or_empty(repo, SKILLS_LIST_NAMESPACE)?;
        let mut versions = load_map_entries(repo, calmon_storage::AGENT_VERSIONS_NAMESPACE)?;
        let slug_source = match body.get("role") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => {
                if proper_name.is_empty() {
                    name.clone()
                } else {
                    proper_name.clone()
                }
            }
        };
        let raw_slug = create_agent_slug(&slug_source);
        let now_ms = repo.now_ms().map_err(storage_error)?.max(0) as u64;
        let role = if agents
            .iter()
            .any(|agent| agent.get("role").and_then(Value::as_str) == Some(raw_slug.as_str()))
        {
            // `Date.now().toString(36).slice(-4)` desempata papéis repetidos.
            let suffix = last_chars(&base36_digits(now_ms), 4);
            format!(
                "{}_{}",
                if raw_slug.is_empty() {
                    "agente"
                } else {
                    raw_slug.as_str()
                },
                suffix
            )
        } else if raw_slug.is_empty() {
            format!("agente_{}", base36_digits(now_ms))
        } else {
            raw_slug.clone()
        };
        let handle = {
            let clean = match body.get("handle") {
                Some(value) if js_truthy(value) => js_string(value),
                _ => format!(
                    "@{}",
                    non_alnum_lower(if proper_name.is_empty() {
                        &role
                    } else {
                        &proper_name
                    })
                ),
            };
            if clean.starts_with('@') {
                clean
            } else {
                format!("@{clean}")
            }
        };
        let now = repo.now_iso().map_err(storage_error)?;
        let mut created = Map::new();
        created.insert("role".to_owned(), Value::String(role));
        created.insert("name".to_owned(), Value::String(name.clone()));
        created.insert(
            "proper_name".to_owned(),
            Value::String(if proper_name.is_empty() {
                first_space_word(&name)
            } else {
                proper_name.clone()
            }),
        );
        created.insert("handle".to_owned(), Value::String(handle));
        created.insert(
            "category".to_owned(),
            Value::String(body_string_or(&body, "category", "studies")),
        );
        created.insert(
            "mission".to_owned(),
            Value::String(body_string_or(
                &body,
                "mission",
                "Especialista personalizado criado no seu hub.",
            )),
        );
        created.insert(
            "preferred_model".to_owned(),
            Value::String(body_string_or(&body, "preferred_model", "auto")),
        );
        created.insert(
            "routing_policy".to_owned(),
            Value::String(match body.get("routing_policy") {
                Some(Value::String(value)) if value == "local_only" || value == "online_only" => {
                    value.clone()
                }
                _ => "auto_hybrid".to_owned(),
            }),
        );
        created.insert(
            "autonomy_level".to_owned(),
            Value::String(match body.get("autonomy_level") {
                Some(Value::String(value)) if value == "read_only" || value == "autonomous" => {
                    value.clone()
                }
                _ => "ask_approval".to_owned(),
            }),
        );
        created.insert(
            "is_read_only".to_owned(),
            Value::Bool(
                matches!(body.get("autonomy_level"), Some(Value::String(value)) if value == "read_only")
                    || body.get("is_read_only").map(js_truthy).unwrap_or(false),
            ),
        );
        created.insert(
            "strict_focus".to_owned(),
            Value::Bool(body.get("strict_focus").map(js_truthy).unwrap_or(false)),
        );
        created.insert(
            "strict_topic".to_owned(),
            Value::String(body_string_or(&body, "strict_topic", "")),
        );
        created.insert(
            "delegation_targets".to_owned(),
            string_array_field(&body, "delegation_targets"),
        );
        created.insert(
            "allowed_tools".to_owned(),
            string_array_field(&body, "allowed_tools"),
        );
        created.insert(
            "system_prompt".to_owned(),
            Value::String(match body.get("system_prompt") {
                Some(value) if js_truthy(value) => js_string(value),
                _ => format!(
                    "Você é {}, especialista dedicado à missão: {}.",
                    if proper_name.is_empty() {
                        &name
                    } else {
                        &proper_name
                    },
                    body_string_or(&body, "mission", "ajudar com excelência"),
                ),
            }),
        );
        let mut mascot = Map::new();
        for (key, fallback) in [
            ("id", "maestro_slime"),
            ("color", "#f97316"),
            ("accessory", "none"),
            ("mood", "idle"),
        ] {
            mascot.insert(
                key.to_owned(),
                Value::String(match body.get("mascot").and_then(|value| value.get(key)) {
                    Some(value) if js_truthy(value) => js_string(value),
                    _ => fallback.to_owned(),
                }),
            );
        }
        created.insert("mascot".to_owned(), Value::Object(mascot));
        created.insert("is_custom".to_owned(), Value::Bool(true));
        if let Some(template_id) = body.get("template_id").filter(|value| js_truthy(value)) {
            created.insert(
                "template_id".to_owned(),
                Value::String(js_string(template_id)),
            );
        }
        if let Some(Value::Array(installed)) = body.get("installed_skills") {
            created.insert(
                "installed_skills".to_owned(),
                Value::Array(installed.iter().map(js_string).map(Value::String).collect()),
            );
        }
        created.insert("version".to_owned(), Value::from(1));
        created.insert("updated_at".to_owned(), Value::String(now));
        let mut created = Value::Object(created);
        agents.insert(0, created.clone());
        if let Some(Value::Array(installed)) = created.get("installed_skills") {
            for (index, skill_name) in installed.iter().enumerate() {
                let clean_name = js_trim(&js_string(skill_name)).to_owned();
                if clean_name.is_empty() {
                    continue;
                }
                let existing = skills.iter().position(|skill| {
                    skill.get("name").map(|name| js_string(name).to_lowercase())
                        == Some(clean_name.to_lowercase())
                });
                let created_role = created.get("role").cloned().unwrap_or(Value::Null);
                let proper_or_name = match created.get("proper_name") {
                    Some(value) if js_truthy(value) => js_string(value),
                    _ => js_string(created.get("name").unwrap_or(&Value::Null)),
                };
                match existing {
                    Some(index) => {
                        let skill = &mut skills[index];
                        let mut assigned = skill
                            .get("assigned_agents")
                            .and_then(Value::as_array)
                            .cloned()
                            .unwrap_or_default();
                        if !assigned.contains(&created_role) {
                            assigned.push(created_role);
                            set_field(skill, "assigned_agents", Value::Array(assigned));
                            set_field(
                                skill,
                                "updated_at",
                                Value::String(repo.now_iso().map_err(storage_error)?),
                            );
                        }
                    }
                    None => {
                        let slug = create_agent_slug(&clean_name);
                        let stamp = if slug.is_empty() {
                            repo.now_ms().map_err(storage_error)?.to_string()
                        } else {
                            slug
                        };
                        let allowed_tools = match created.get("allowed_tools") {
                            Some(Value::Array(items)) if !items.is_empty() => {
                                let chosen = items
                                    .get(index)
                                    .filter(|value| js_truthy(value))
                                    .cloned()
                                    .unwrap_or_else(|| items[0].clone());
                                vec![chosen]
                            }
                            _ => vec![Value::String("read_file".to_owned())],
                        };
                        let now = repo.now_iso().map_err(storage_error)?;
                        let mut skill = Map::new();
                        skill.insert(
                            "id".to_owned(),
                            Value::String(format!("skill_{stamp}_{index}")),
                        );
                        skill.insert("name".to_owned(), Value::String(clean_name.clone()));
                        skill.insert("version".to_owned(), Value::String("1.0.0".to_owned()));
                        skill.insert(
                            "origin".to_owned(),
                            Value::String("agent_template".to_owned()),
                        );
                        skill.insert("license".to_owned(), Value::String("MIT".to_owned()));
                        skill.insert(
                            "description".to_owned(),
                            Value::String(format!(
                                "Habilidade ativa instalada junto com {proper_or_name}."
                            )),
                        );
                        skill.insert(
                            "domain".to_owned(),
                            created
                                .get("category")
                                .cloned()
                                .unwrap_or_else(|| Value::String("general".to_owned())),
                        );
                        skill.insert("allowed_tools".to_owned(), Value::Array(allowed_tools));
                        skill.insert(
                            "required_permissions".to_owned(),
                            Value::Array(vec![Value::String("skills:read".to_owned())]),
                        );
                        skill.insert(
                            "assigned_agents".to_owned(),
                            Value::Array(vec![created_role]),
                        );
                        skill.insert(
                            "content_hash".to_owned(),
                            Value::String(format!("sha256:{}", random_hex(6))),
                        );
                        skill.insert("is_approved".to_owned(), Value::Bool(true));
                        skill.insert("is_revoked".to_owned(), Value::Bool(false));
                        skill.insert(
                            "instructions".to_owned(),
                            Value::String(format!(
                                "Habilidade \"{clean_name}\" vinculada ao especialista {proper_or_name}."
                            )),
                        );
                        skill.insert("created_at".to_owned(), Value::String(now.clone()));
                        skill.insert("updated_at".to_owned(), Value::String(now));
                        skills.insert(0, Value::Object(skill));
                    }
                }
            }
        }
        // Todo especialista novo recebe as skills dos estúdios, para usar as
        // ferramentas do Estúdio e publicar a mídia gerada no chat.
        let created_role_text = created
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        if !created_role_text.is_empty() {
            let now_skills = repo.now_iso().map_err(storage_error)?;
            for template in calmon_storage::studio_skills_for_role(&created_role_text, &now_skills) {
                let existing = skills.iter().position(|skill| {
                    skill.get("id").and_then(Value::as_str) == Some(template.id.as_str())
                });
                match existing {
                    Some(index) => {
                        let skill = &mut skills[index];
                        let mut assigned = skill
                            .get("assigned_agents")
                            .and_then(Value::as_array)
                            .cloned()
                            .unwrap_or_default();
                        let role_value = Value::String(created_role_text.clone());
                        if !assigned.contains(&role_value) {
                            assigned.push(role_value);
                            set_field(skill, "assigned_agents", Value::Array(assigned));
                            set_field(skill, "updated_at", Value::String(now_skills.clone()));
                        }
                    }
                    None => {
                        if let Ok(value) = serde_json::to_value(&template) {
                            skills.insert(0, value);
                        }
                    }
                }
            }
            if let Some(agent) = agents.first_mut() {
                let names: Vec<Value> = skills
                    .iter()
                    .filter(|skill| {
                        skill
                            .get("id")
                            .and_then(Value::as_str)
                            .is_some_and(|id| id.starts_with("studio_"))
                            && skill
                                .get("assigned_agents")
                                .and_then(Value::as_array)
                                .is_some_and(|list| {
                                    list.iter()
                                        .any(|item| item.as_str() == Some(created_role_text.as_str()))
                                })
                    })
                    .filter_map(|skill| skill.get("name").cloned())
                    .collect();
                let mut installed = agent
                    .get("installed_skills")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                for name in names {
                    if !installed.contains(&name) {
                        installed.push(name);
                    }
                }
                set_field(agent, "installed_skills", Value::Array(installed));
            }
            if let Some(agent) = agents.first() {
                if let Some(installed) = agent.get("installed_skills").cloned() {
                    set_field(&mut created, "installed_skills", installed);
                }
            }
        }
        let summary = match body.get("change_summary") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => "Criação do especialista".to_owned(),
        };
        let saved_at = repo.now_iso().map_err(storage_error)?;
        record_agent_version(&mut versions, &created, &summary, &saved_at);
        repo.save_namespace(AGENTS_LIST_NAMESPACE, &Value::Array(agents))
            .map_err(storage_error)?;
        repo.save_namespace(SKILLS_LIST_NAMESPACE, &Value::Array(skills))
            .map_err(storage_error)?;
        save_versions(repo, &versions)?;
        Ok(created)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(created)))
}
// 7. `PUT /agents/:role/config`: merge parcial + snapshot versionado.
async fn update_agent_config(
    State(state): State<AppState>,
    Path(role): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, AgentsError> {
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let response = run_write_agents(&state, move |repo| {
        let mut agents = load_list_entries(repo, AGENTS_LIST_NAMESPACE)?;
        let mut versions = load_map_entries(repo, calmon_storage::AGENT_VERSIONS_NAMESPACE)?;
        let index = agents
            .iter()
            .position(|agent| agent.get("role").and_then(Value::as_str) == Some(role.as_str()))
            .ok_or_else(|| {
                AgentsError::detail(StatusCode::NOT_FOUND, "Especialista não encontrado.")
            })?;

        let mut updated = agents[index].clone();
        let fields = ["name", "mission", "preferred_model", "system_prompt"];
        for field in fields {
            if let Some(value) = body.get(field) {
                if let Some(text) = value.as_str() {
                    let clean = text.trim();
                    if field == "name" && (clean.is_empty() || js_len(clean) < 2) {
                        return Err(AgentsError::detail(
                            StatusCode::BAD_REQUEST,
                            "Informe um nome válido para o especialista.",
                        ));
                    }
                    set_field(&mut updated, field, Value::String(clean.to_owned()));
                } else if !value.is_null() {
                    return Err(AgentsError::detail(
                        StatusCode::BAD_REQUEST,
                        format!("O campo {field} deve ser texto."),
                    ));
                }
            }
        }
        if let Some(value) = body.get("allowed_tools") {
            let Some(items) = value.as_array() else {
                return Err(AgentsError::detail(
                    StatusCode::BAD_REQUEST,
                    "allowed_tools deve ser uma lista.",
                ));
            };
            let mut tools = Vec::new();
            for item in items {
                let Some(raw) = item.as_str() else {
                    return Err(AgentsError::detail(
                        StatusCode::BAD_REQUEST,
                        "Cada ferramenta deve ser texto.",
                    ));
                };
                let clean = raw.trim().to_lowercase();
                if clean.is_empty() || clean.len() > 80 {
                    return Err(AgentsError::detail(
                        StatusCode::BAD_REQUEST,
                        "Nome de ferramenta inválido.",
                    ));
                }
                let normalized = clean.replace(' ', "_");
                if !tools.contains(&Value::String(normalized.clone())) {
                    tools.push(Value::String(normalized));
                }
            }
            set_field(&mut updated, "allowed_tools", Value::Array(tools));
        }

        let summary = body
            .get("change_summary")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .unwrap_or("Edição da configuração do especialista");
        let current_version = updated.get("version").and_then(Value::as_i64).unwrap_or(1);
        set_field(
            &mut updated,
            "version",
            Value::from(current_version.saturating_add(1)),
        );
        let saved_at = repo.now_iso().map_err(storage_error)?;
        set_field(&mut updated, "updated_at", Value::String(saved_at.clone()));
        record_agent_version(&mut versions, &updated, summary, &saved_at);
        agents[index] = updated.clone();
        repo.save_namespace(AGENTS_LIST_NAMESPACE, &Value::Array(agents))
            .map_err(storage_error)?;
        save_versions(repo, &versions)?;
        Ok(updated)
    })
    .await?;
    Ok(Json(response))
}
const AGENT_BLUEPRINT_VERSION: i64 = 1;

struct AgentBlueprintPackage {
    soul: String,
    memory: String,
    skill: String,
    /// Referências são validadas ao ler o blueprint; ainda não entram na
    /// restauração do pacote (só soul, memory e skill).
    #[allow(dead_code)]
    references: Vec<Value>,
}

fn agent_blueprints_root() -> Result<PathBuf, AgentsError> {
    let mut candidates = Vec::new();
    if let Ok(raw) = std::env::var("CALMON_AGENT_BLUEPRINTS_DIR") {
        if !raw.trim().is_empty() {
            candidates.push(PathBuf::from(raw));
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("agent-blueprints"));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join("agent-blueprints"));
        }
    }
    for candidate in candidates {
        if candidate.is_dir() {
            return std::fs::canonicalize(&candidate).map_err(|error| {
                ApiError::internal(format!(
                    "Não foi possível resolver a biblioteca de blueprints: {error}"
                ))
                .into()
            });
        }
    }
    Err(AgentsError::Api(ApiError::service_unavailable(
        "Biblioteca de blueprints não encontrada. Verifique CALMON_AGENT_BLUEPRINTS_DIR.",
    )))
}

fn read_blueprint_package(role: &str) -> Result<AgentBlueprintPackage, AgentsError> {
    let root = agent_blueprints_root()?;
    read_blueprint_package_from(&root, role)
}

fn read_blueprint_package_from(
    root: &std::path::Path,
    role: &str,
) -> Result<AgentBlueprintPackage, AgentsError> {
    let role = read_package_role(role)?;
    let dir = root.join(&role);
    let meta = std::fs::symlink_metadata(&dir).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            AgentsError::detail(
                StatusCode::NOT_FOUND,
                "Blueprint não encontrado para este especialista.",
            )
        } else {
            ApiError::internal(format!("Falha ao inspecionar blueprint: {error}")).into()
        }
    })?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(AgentsError::detail(
            StatusCode::NOT_FOUND,
            "Blueprint não encontrado para este especialista.",
        ));
    }
    let canonical_dir = std::fs::canonicalize(&dir)
        .map_err(|error| ApiError::internal(format!("Falha ao resolver blueprint: {error}")))?;
    if !canonical_dir.starts_with(&root) {
        return Err(AgentsError::detail(
            StatusCode::FORBIDDEN,
            "Blueprint fora da biblioteca permitida.",
        ));
    }
    let read_required = |name: &str, limit: usize| -> Result<String, AgentsError> {
        let path = canonical_dir.join(name);
        let meta = std::fs::symlink_metadata(&path).map_err(|error| {
            AgentsError::detail(
                StatusCode::NOT_FOUND,
                format!("Blueprint sem {name}: {error}"),
            )
        })?;
        if meta.file_type().is_symlink() || !meta.is_file() || meta.len() as usize > limit {
            return Err(AgentsError::detail(
                StatusCode::UNPROCESSABLE_ENTITY,
                format!("Arquivo {name} do blueprint é inválido ou excede o limite."),
            ));
        }
        let canonical = std::fs::canonicalize(&path)
            .map_err(|error| ApiError::internal(format!("Falha ao resolver {name}: {error}")))?;
        if !canonical.starts_with(&canonical_dir) {
            return Err(AgentsError::detail(
                StatusCode::FORBIDDEN,
                "Arquivo do blueprint fora da pasta permitida.",
            ));
        }
        std::fs::read_to_string(canonical).map_err(|error| {
            ApiError::internal(format!("Falha ao ler {name} do blueprint: {error}")).into()
        })
    };
    let soul = read_required("SOUL.md", MAX_SOUL_CHARS)?;
    let memory = read_required("MEMORY.md", MAX_MEMORY_CHARS)?;
    let skill = read_required("SKILL.md", MAX_SKILL_CHARS)?;
    let references_dir = canonical_dir.join("references");
    if let Ok(meta) = std::fs::symlink_metadata(&references_dir) {
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return Err(AgentsError::detail(
                StatusCode::UNPROCESSABLE_ENTITY,
                "Diretório references do blueprint é inválido.",
            ));
        }
        let resolved = std::fs::canonicalize(&references_dir).map_err(|error| {
            ApiError::internal(format!("Falha ao resolver diretório references: {error}"))
        })?;
        if !resolved.starts_with(&canonical_dir) {
            return Err(AgentsError::detail(
                StatusCode::FORBIDDEN,
                "Diretório references fora do blueprint.",
            ));
        }
    }
    let mut references = Vec::new();
    let mut total_bytes = 0usize;
    match std::fs::read_dir(&references_dir) {
        Ok(entries) => {
            for entry in entries {
                let entry = entry.map_err(|error| {
                    ApiError::internal(format!("Falha ao listar referências do blueprint: {error}"))
                })?;
                let path = entry.path();
                let file_type = entry.file_type().map_err(|error| {
                    ApiError::internal(format!(
                        "Falha ao inspecionar referência do blueprint: {error}"
                    ))
                })?;
                if file_type.is_symlink() {
                    return Err(AgentsError::detail(
                        StatusCode::UNPROCESSABLE_ENTITY,
                        "Blueprint contém referência por link simbólico.",
                    ));
                }
                if !file_type.is_file()
                    || path.extension().and_then(|value| value.to_str()) != Some("md")
                {
                    continue;
                }
                let filename = entry.file_name().to_string_lossy().into_owned();
                let relative = format!("references/{filename}");
                let Some(normalized) = normalize_reference_path(&relative) else {
                    continue;
                };
                let metadata = std::fs::metadata(&path).map_err(|error| {
                    ApiError::internal(format!("Falha ao ler metadados da referência: {error}"))
                })?;
                if metadata.len() > MAX_REFERENCE_BYTES as u64 {
                    return Err(AgentsError::detail(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        format!("Referência {filename} excede 256 KB."),
                    ));
                }
                total_bytes = total_bytes.saturating_add(metadata.len() as usize);
                if total_bytes > MAX_PACKAGE_REFERENCES_BYTES
                    || references.len() >= MAX_PACKAGE_REFERENCES
                {
                    return Err(AgentsError::detail(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "Blueprint excede o limite total de referências.",
                    ));
                }
                let canonical = std::fs::canonicalize(&path).map_err(|error| {
                    ApiError::internal(format!("Falha ao resolver referência: {error}"))
                })?;
                if !canonical.starts_with(&canonical_dir) {
                    return Err(AgentsError::detail(
                        StatusCode::FORBIDDEN,
                        "Referência do blueprint fora da pasta permitida.",
                    ));
                }
                let content = std::fs::read_to_string(canonical).map_err(|error| {
                    ApiError::internal(format!("Falha ao ler referência {filename}: {error}"))
                })?;
                references.push(serde_json::json!({
                    "path": normalized,
                    "title": reference_title_from_markdown(&content),
                    "when_to_load": reference_when_to_load_from_markdown(&content),
                    "content_markdown": content,
                }));
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(ApiError::internal(format!(
                "Falha ao abrir referências do blueprint: {error}"
            ))
            .into())
        }
    }
    references.sort_by(|left, right| left["path"].as_str().cmp(&right["path"].as_str()));
    Ok(AgentBlueprintPackage {
        soul,
        memory,
        skill,
        references,
    })
}

fn seed_capture(pattern: &str, text: &str) -> Option<String> {
    Regex::new(pattern)
        .ok()?
        .captures(text)?
        .get(1)
        .map(|value| {
            value
                .as_str()
                .trim()
                .trim_matches('"')
                .trim_matches('\'')
                .to_owned()
        })
        .filter(|value| !value.is_empty())
}

fn blueprint_seed_agent(role: &str, package: &AgentBlueprintPackage, now: &str) -> Value {
    let proper_name = seed_capture(r"(?m)^#\s+SOUL\s+[—–-]\s+(.+?)\s*$", &package.soul)
        .unwrap_or_else(|| role.to_owned());
    let handle = seed_capture(r"\(\s*(@[A-Za-z0-9_]+)\s*\)", &package.soul)
        .unwrap_or_else(|| format!("@{role}"))
        .to_lowercase();
    let mission =
        seed_capture(r"(?m)^##\s+Missão\s*\r?\n+\s*([^\r\n]+)", &package.soul).unwrap_or_default();
    let category = seed_capture(r"(?m)^\s*calmon_domain:\s*([A-Za-z0-9_-]+)", &package.skill)
        .unwrap_or_else(|| "geral".to_owned());
    serde_json::json!({
        "role": role,
        "name": proper_name,
        "proper_name": proper_name,
        "handle": handle,
        "category": category,
        "mission": mission,
        "preferred_model": "auto",
        "routing_policy": "auto_hybrid",
        "autonomy_level": "ask_approval",
        "is_read_only": false,
        "strict_focus": true,
        "strict_topic": mission,
        "delegation_targets": [],
        "allowed_tools": [],
        "system_prompt": package.soul,
        "mascot": {
            "id": "assistant_orb",
            "color": "#38bdf8",
            "accessory": "none",
            "mood": "idle"
        },
        "version": 1,
        "updated_at": now,
        "is_custom": false,
        "installed_skills": []
    })
}

fn seed_workspace_dir(db_path: &std::path::Path, owner: &str, role: &str) -> PathBuf {
    let data_root = db_path
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."));
    let digest = Sha256::digest(owner.as_bytes());
    let owner_key: String = digest[..6]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    data_root
        .join("workspaces")
        .join(format!("u_{owner_key}"))
        .join(format!("agent_{role}"))
}

fn load_blueprint_packages(
    root: &std::path::Path,
) -> Result<Vec<(String, AgentBlueprintPackage)>, String> {
    let mut roles: Vec<String> = Vec::new();
    let entries =
        std::fs::read_dir(root).map_err(|error| format!("Falha ao ler blueprints: {error}"))?;
    for entry in entries {
        let entry = entry.map_err(|error| format!("Falha ao listar blueprints: {error}"))?;
        let file_type = entry
            .file_type()
            .map_err(|error| format!("Falha ao inspecionar blueprint: {error}"))?;
        if !file_type.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('_') || name.starts_with('.') || !is_valid_agent_role_slug(&name) {
            continue;
        }
        roles.push(name);
    }
    roles.sort();
    if roles.is_empty() {
        return Err("Nenhum blueprint encontrado na biblioteca.".to_owned());
    }
    let mut blueprints = Vec::new();
    for role in &roles {
        let package = read_blueprint_package_from(root, role)
            .map_err(|error| format!("Blueprint {role} inválido: {}", error.into_message()))?;
        blueprints.push((role.clone(), package));
    }
    Ok(blueprints)
}

fn seed_owner_blueprint_packages(
    repo: &AgentsRepository,
    db_path: &std::path::Path,
    blueprints: &[(String, AgentBlueprintPackage)],
    owner: &str,
) -> Result<usize, String> {
    let mut added = 0usize;
    for (role, package) in blueprints {
        let core = repo
            .get_agent_core(owner, role)
            .map_err(|error| error.to_string())?;
        if !core.is_null() {
            continue;
        }
        let workspace_dir = seed_workspace_dir(db_path, owner, role);
        repo.import_agent_package_synced(
            owner,
            role,
            &package.soul,
            &package.memory,
            &package.skill,
            &package.references,
            &workspace_dir,
            Some((role.as_str(), 1, false)),
            "system",
            "agent_blueprint.seed",
            &audit_detail(
                "seed",
                role,
                serde_json::json!({ "source": "agent-blueprints", "owner": owner }),
            ),
        )
        .map_err(|error| format!("Falha ao semear pacote {role} de {owner}: {error}"))?;
        added += 1;
    }
    Ok(added)
}

/// Semeia os 44 blueprints versionados no SQLite (idempotente): cria apenas
/// agentes ausentes em `agents_list` e pacotes ausentes em `agent_cores`.
/// Não sobrescreve agentes nem pacotes existentes.
pub fn seed_agent_blueprints(db_path: &std::path::Path) -> Result<usize, String> {
    let root = agent_blueprints_root().map_err(AgentsError::into_message)?;
    seed_agent_blueprints_from(db_path, &root)
}

/// Semeia os pacotes ausentes dos 44 blueprints para um dono específico.
/// Chamado no primeiro acesso de usuários criados depois do boot.
pub fn seed_agent_blueprint_packages_for_owner(
    db_path: &std::path::Path,
    owner_user_id: &str,
) -> Result<usize, String> {
    let root = agent_blueprints_root().map_err(AgentsError::into_message)?;
    let blueprints = load_blueprint_packages(&root)?;
    let repo = AgentsRepository::writable(db_path).map_err(|error| error.to_string())?;
    let owner = normalize_owner_user_id(owner_user_id);
    seed_owner_blueprint_packages(&repo, db_path, &blueprints, &owner)
}

fn seed_agent_blueprints_from(
    db_path: &std::path::Path,
    root: &std::path::Path,
) -> Result<usize, String> {
    let blueprints = load_blueprint_packages(root)?;
    let repo = AgentsRepository::writable(db_path).map_err(|error| error.to_string())?;
    let now = repo.now_iso().map_err(|error| error.to_string())?;
    let mut agents: Vec<Value> = match repo
        .load_namespace::<Value>(AGENTS_LIST_NAMESPACE)
        .map_err(|error| error.to_string())?
    {
        Some(Value::Array(items)) => items,
        Some(_) => return Err("agents_list inválido no SQLite.".to_owned()),
        None => Vec::new(),
    };
    let mut existing: std::collections::HashSet<String> = agents
        .iter()
        .filter_map(|item| item.get("role").and_then(Value::as_str))
        .map(str::to_owned)
        .collect();
    let mut added = 0usize;
    for (role, package) in &blueprints {
        if existing.contains(role) {
            continue;
        }
        agents.push(blueprint_seed_agent(role, package, &now));
        existing.insert(role.clone());
        added += 1;
    }
    if added > 0 {
        repo.save_namespace(AGENTS_LIST_NAMESPACE, &Value::Array(agents))
            .map_err(|error| error.to_string())?;
    }

    let mut owners: Vec<String> = repo
        .list_active_owner_usernames()
        .unwrap_or_default()
        .into_iter()
        .map(|owner| normalize_owner_user_id(&owner))
        .collect();
    if owners.is_empty() {
        owners.push("admin".to_owned());
    }
    owners.sort();
    owners.dedup();
    for owner in &owners {
        seed_owner_blueprint_packages(&repo, db_path, &blueprints, owner)?;
    }
    Ok(added)
}

fn agent_package_workspace_dir(
    state: &AppState,
    owner: &str,
    role: &str,
) -> Result<PathBuf, AgentsError> {
    let db_path = storage_path(state)?;
    let data_dir = db_path
        .parent()
        .ok_or_else(|| ApiError::internal("Diretório de dados SQLite inválido."))?;
    let data_root = std::fs::canonicalize(data_dir)
        .map_err(|error| ApiError::internal(format!("Diretório de dados indisponível: {error}")))?;
    let normalized_owner = calmon_storage::normalize_owner_user_id(owner);
    let digest = Sha256::digest(normalized_owner.as_bytes());
    let owner_key: String = digest[..6]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    Ok(data_root
        .join("workspaces")
        .join(format!("u_{owner_key}"))
        .join(format!("agent_{}", read_package_role(role)?)))
}

fn agent_package_hash(soul: &str, memory: &str, skill: &str) -> String {
    let normalize = |value: &str| {
        calmon_storage::js_trim(&value.replace("\r\n", "\n").replace('\r', "\n")).to_owned()
    };
    let digest = Sha256::digest(
        format!(
            "{}\n---\n{}\n---\n{}",
            normalize(soul),
            normalize(memory),
            normalize(skill)
        )
        .as_bytes(),
    );
    let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("sha256:{hex}")
}

fn audit_detail(action: &str, role: &str, fields: Value) -> String {
    serde_json::json!({ "action": action, "agent_role": role, "metadata": fields }).to_string()
}

// Restaura apenas as seções solicitadas a partir do blueprint versionado no app.
async fn restore_agent_package(
    State(state): State<AppState>,
    Path(role): Path<String>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, AgentsError> {
    let role = read_package_role(&role)?;
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    if body.get("confirm").and_then(Value::as_bool) != Some(true) {
        return Err(AgentsError::detail(
            StatusCode::BAD_REQUEST,
            "Confirme a restauração do pacote.",
        ));
    }
    let raw_sections = body
        .get("sections")
        .and_then(Value::as_array)
        .ok_or_else(|| {
            AgentsError::detail(
                StatusCode::BAD_REQUEST,
                "Informe as seções que deseja restaurar.",
            )
        })?;
    let mut sections = Vec::new();
    for value in raw_sections {
        let section = value.as_str().unwrap_or("");
        if !["soul", "memory", "skill"].contains(&section) {
            return Err(AgentsError::detail(
                StatusCode::BAD_REQUEST,
                "Seção inválida. Use soul, memory ou skill.",
            ));
        }
        if !sections.iter().any(|existing| existing == section) {
            sections.push(section.to_owned());
        }
    }
    if sections.is_empty() {
        return Err(AgentsError::detail(
            StatusCode::BAD_REQUEST,
            "Selecione ao menos uma seção.",
        ));
    }
    let blueprint = read_blueprint_package(&role)?;
    let owner = session.username.clone();
    let role_for_read = role.clone();
    let (existing_core, existing_references) = run_read(&state, move |repo| {
        let core = repo
            .get_agent_core(&owner, &role_for_read)
            .map_err(|error| StorageError::InvalidData(error.to_string()))?;
        let references = repo
            .list_references(&owner, &role_for_read)
            .map_err(|error| StorageError::InvalidData(error.to_string()))?;
        Ok((core, references))
    })
    .await?;
    let current = |field: &str| {
        existing_core
            .get(field)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned()
    };
    let customized_sections: Vec<String> = sections
        .iter()
        .filter(|section| match section.as_str() {
            "soul" => current("soul_markdown") != blueprint.soul,
            "memory" => current("memory_markdown") != blueprint.memory,
            "skill" => current("skill_markdown") != blueprint.skill,
            _ => false,
        })
        .cloned()
        .collect();
    let force = body.get("force").and_then(Value::as_bool) == Some(true);
    if !customized_sections.is_empty() && !force {
        return Err(AgentsError::body(
            StatusCode::CONFLICT,
            serde_json::json!({
                "detail": "O pacote possui alterações locais. Confirme force para sobrescrever as seções selecionadas.",
                "customized_sections": customized_sections
            }),
        ));
    }
    let soul = if sections.iter().any(|section| section == "soul") {
        blueprint.soul.clone()
    } else {
        current("soul_markdown")
    };
    let memory = if sections.iter().any(|section| section == "memory") {
        blueprint.memory.clone()
    } else {
        current("memory_markdown")
    };
    let skill = if sections.iter().any(|section| section == "skill") {
        blueprint.skill.clone()
    } else {
        current("skill_markdown")
    };
    let customized_after_restore =
        soul != blueprint.soul || memory != blueprint.memory || skill != blueprint.skill;
    let references: Vec<Value> = existing_references
        .iter()
        .map(|reference| reference.full_json())
        .collect();
    let workspace_dir = agent_package_workspace_dir(&state, &session.username, &role)?;
    let detail = audit_detail(
        "agent_package.restored",
        &role,
        serde_json::json!({
            "blueprint_id": role.clone(),
            "blueprint_version": AGENT_BLUEPRINT_VERSION,
            "sections": sections.clone(),
            "references_preserved": references.len(),
            "package_hash": agent_package_hash(&soul, &memory, &skill),
            "forced": force
        }),
    );
    let owner_for_write = session.username.clone();
    let actor = session.username.clone();
    let role_for_write = role.clone();
    let (saved_core, saved_references) = run_write_agents(&state, move |repo| {
        let core = repo
            .import_agent_package_synced(
                &owner_for_write,
                &role_for_write,
                &soul,
                &memory,
                &skill,
                &references,
                &workspace_dir,
                Some((
                    &role_for_write,
                    AGENT_BLUEPRINT_VERSION,
                    customized_after_restore,
                )),
                &actor,
                "agent_package.restored",
                &detail,
            )
            .map_err(storage_error)?;
        let refs = repo
            .list_references(&owner_for_write, &role_for_write)
            .map_err(storage_error)?;
        Ok((core, refs))
    })
    .await?;
    Ok(Json(package_view(
        &role,
        None,
        &saved_core,
        &saved_references,
    )))
}

// 18. Leitura do pacote local: não semeia blueprint nem altera o banco.
async fn get_agent_package(
    State(state): State<AppState>,
    Path(role): Path<String>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AgentsError> {
    let role = read_package_role(&role)?;
    let owner = session.username;
    let role_for_read = role.clone();
    let (core, references) = run_read(&state, move |repo| {
        let core = repo
            .get_agent_core(&owner, &role_for_read)
            .map_err(|error| StorageError::InvalidData(error.to_string()))?;
        let references = repo
            .list_references(&owner, &role_for_read)
            .map_err(|error| StorageError::InvalidData(error.to_string()))?;
        Ok((core, references))
    })
    .await?;
    let mut view = package_view(&role, None, &core, &references);
    if view.get("blueprint").map(Value::is_null).unwrap_or(true)
        && read_blueprint_package(&role).is_ok()
    {
        view["blueprint"] = serde_json::json!({
            "id": role,
            "version": AGENT_BLUEPRINT_VERSION,
            "appliedVersion": 0
        });
    }
    Ok(Json(view))
}

// 19. Atualiza SQLite, espelho do workspace e auditoria sob o lease agents.
async fn save_agent_package(
    State(state): State<AppState>,
    Path(role): Path<String>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, AgentsError> {
    let role = read_package_role(&role)?;
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    for (field, limit) in [
        ("soul_markdown", MAX_SOUL_CHARS),
        ("memory_markdown", MAX_MEMORY_CHARS),
        ("skill_markdown", MAX_SKILL_CHARS),
    ] {
        if let Some(value) = body.get(field) {
            if !value.is_string() {
                return Err(AgentsError::detail(
                    StatusCode::BAD_REQUEST,
                    format!("{field} deve ser texto."),
                ));
            }
            if value.as_str().unwrap_or("").chars().count() > limit {
                return Err(AgentsError::detail(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    format!("{field} excede o limite permitido."),
                ));
            }
        }
    }
    let owner = session.username.clone();
    let actor = session.username.clone();
    let role_for_read = role.clone();
    let (existing_core, existing_references) = run_read(&state, move |repo| {
        let core = repo
            .get_agent_core(&owner, &role_for_read)
            .map_err(|error| StorageError::InvalidData(error.to_string()))?;
        let references = repo
            .list_references(&owner, &role_for_read)
            .map_err(|error| StorageError::InvalidData(error.to_string()))?;
        Ok((core, references))
    })
    .await?;
    let current = |field: &str| {
        existing_core
            .get(field)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned()
    };
    let soul = body
        .get("soul_markdown")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| current("soul_markdown"));
    let memory = body
        .get("memory_markdown")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| current("memory_markdown"));
    let skill = body
        .get("skill_markdown")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .unwrap_or_else(|| current("skill_markdown"));
    let references: Vec<Value> = existing_references
        .iter()
        .map(|reference| reference.full_json())
        .collect();
    let workspace_dir = agent_package_workspace_dir(&state, &actor, &role)?;
    let changed_sections: Vec<&str> = [
        ("soul", "soul_markdown"),
        ("memory", "memory_markdown"),
        ("skill", "skill_markdown"),
    ]
    .iter()
    .filter_map(|(section, field)| body.get(*field).map(|_| *section))
    .collect();
    let detail = audit_detail(
        "agent_package.updated",
        &role,
        serde_json::json!({
            "sections": changed_sections,
            "references_count": references.len(),
            "package_hash": agent_package_hash(&soul, &memory, &skill),
            "bytes": soul.len() + memory.len() + skill.len()
        }),
    );
    let owner_for_write = actor.clone();
    let role_for_write = role.clone();
    let (saved_core, saved_references) = run_write_agents(&state, move |repo| {
        let core = repo
            .import_agent_package_synced(
                &owner_for_write,
                &role_for_write,
                &soul,
                &memory,
                &skill,
                &references,
                &workspace_dir,
                None,
                &actor,
                "agent_package.updated",
                &detail,
            )
            .map_err(storage_error)?;
        let refs = repo
            .list_references(&owner_for_write, &role_for_write)
            .map_err(storage_error)?;
        Ok((core, refs))
    })
    .await?;
    Ok(Json(package_view(
        &role,
        None,
        &saved_core,
        &saved_references,
    )))
}
// 8. `PUT /agents/:role/skills` sob o lease `agents`.
///
// Vincula/desvincula as habilidades do papel em `skills_list`, atualiza o
// cartão em `agents_list` e registra a versão, como o Express.
async fn update_agent_skills(
    State(state): State<AppState>,
    Path(role): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, AgentsError> {
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let response = run_write_agents(&state, move |repo| {
        let mut agents = load_list_entries(repo, AGENTS_LIST_NAMESPACE)?;
        let mut skills = load_list_entries(repo, SKILLS_LIST_NAMESPACE)?;
        let index = agents
            .iter()
            .position(|agent| agent.get("role").and_then(Value::as_str) == Some(role.as_str()))
            .ok_or_else(|| {
                AgentsError::detail(StatusCode::NOT_FOUND, "Especialista não encontrado.")
            })?;
        let agent = agents[index].clone();
        let agent_role = agent.get("role").cloned().unwrap_or(Value::Null);
        // `new Set(Array.isArray(skill_ids) ? skill_ids.map(String) : [])`.
        let selected: Vec<String> = match body.get("skill_ids") {
            Some(Value::Array(items)) => {
                let mut out: Vec<String> = Vec::new();
                for item in items {
                    let value = js_string(item);
                    if !out.contains(&value) {
                        out.push(value);
                    }
                }
                out
            }
            _ => Vec::new(),
        };
        let mut attached_names: Vec<Value> = Vec::new();
        let mut attached_tools: Vec<Value> = match agent.get("allowed_tools") {
            Some(Value::Array(items)) => {
                let mut out: Vec<Value> = Vec::new();
                for item in items {
                    if !out.contains(item) {
                        out.push(item.clone());
                    }
                }
                out
            }
            _ => Vec::new(),
        };
        for skill in skills.iter_mut() {
            let has_role = skill
                .get("assigned_agents")
                .and_then(Value::as_array)
                .map(|items| items.iter().any(|item| item == &agent_role))
                .unwrap_or(false);
            let should_have = match skill.get("id") {
                Some(Value::String(id)) => selected.contains(id),
                _ => false,
            };
            if should_have {
                if !has_role {
                    let mut assigned = skill
                        .get("assigned_agents")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();
                    assigned.push(agent_role.clone());
                    set_field(skill, "assigned_agents", Value::Array(assigned));
                    set_field(
                        skill,
                        "updated_at",
                        Value::String(repo.now_iso().map_err(storage_error)?),
                    );
                }
                attached_names.push(skill.get("name").cloned().unwrap_or(Value::Null));
                if let Some(Value::Array(tools)) = skill.get("allowed_tools") {
                    for tool in tools {
                        if !attached_tools.contains(tool) {
                            attached_tools.push(tool.clone());
                        }
                    }
                }
            } else if has_role {
                let assigned: Vec<Value> = skill
                    .get("assigned_agents")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|item| item != &agent_role)
                    .collect();
                set_field(skill, "assigned_agents", Value::Array(assigned));
                set_field(
                    skill,
                    "updated_at",
                    Value::String(repo.now_iso().map_err(storage_error)?),
                );
            }
        }
        let mut updated = agent.clone();
        if let Value::Object(map) = &mut updated {
            map.insert(
                "installed_skills".to_owned(),
                Value::Array(attached_names.clone()),
            );
            map.insert("allowed_tools".to_owned(), Value::Array(attached_tools));
            map.insert(
                "version".to_owned(),
                js_version_plus_one(agent.get("version")),
            );
            map.insert(
                "updated_at".to_owned(),
                Value::String(repo.now_iso().map_err(storage_error)?),
            );
        }
        agents[index] = updated.clone();
        let mut versions = load_map_entries(repo, calmon_storage::AGENT_VERSIONS_NAMESPACE)?;
        let summary = format!(
            "Habilidades atualizadas ({} vinculadas)",
            attached_names.len()
        );
        let saved_at = repo.now_iso().map_err(storage_error)?;
        record_agent_version(&mut versions, &updated, &summary, &saved_at);
        repo.save_namespace(AGENTS_LIST_NAMESPACE, &Value::Array(agents))
            .map_err(storage_error)?;
        repo.save_namespace(SKILLS_LIST_NAMESPACE, &Value::Array(skills))
            .map_err(storage_error)?;
        save_versions(repo, &versions)?;
        let mut out = Map::new();
        out.insert("agent".to_owned(), updated);
        out.insert(
            "attached_skill_ids".to_owned(),
            Value::Array(selected.into_iter().map(Value::String).collect()),
        );
        Ok(Value::Object(out))
    })
    .await?;
    Ok(Json(response))
}
// 9. `DELETE /agents/:role` sob o lease `agents`.
///
// Remove o cartão, o histórico de versões e os vínculos de habilidade do
// papel; `calmon_master` é protegido com o 400 do Express.
async fn delete_agent(
    State(state): State<AppState>,
    Path(role): Path<String>,
) -> Result<Json<Value>, AgentsError> {
    let response = run_write_agents(&state, move |repo| {
        let mut agents = load_list_entries(repo, AGENTS_LIST_NAMESPACE)?;
        let target = agents
            .iter()
            .find(|agent| agent.get("role").and_then(Value::as_str) == Some(role.as_str()))
            .cloned()
            .ok_or_else(|| {
                AgentsError::detail(StatusCode::NOT_FOUND, "Especialista não encontrado.")
            })?;
        if target.get("role").and_then(Value::as_str) == Some("calmon_master") {
            return Err(AgentsError::detail(
                StatusCode::BAD_REQUEST,
                "O Maestro Orquestrador principal não pode ser desinstalado, pois coordena o hub.",
            ));
        }
        let target_role = target.get("role").cloned().unwrap_or(Value::Null);
        agents.retain(|agent| agent.get("role").and_then(Value::as_str) != Some(role.as_str()));
        let mut versions = load_map_entries(repo, calmon_storage::AGENT_VERSIONS_NAMESPACE)?;
        versions.retain(|(key, _)| key != &role);
        let mut skills = load_list_entries(repo, SKILLS_LIST_NAMESPACE)?;
        let now = repo.now_iso().map_err(storage_error)?;
        for skill in skills.iter_mut() {
            let has_role = skill
                .get("assigned_agents")
                .and_then(Value::as_array)
                .map(|items| items.iter().any(|item| item == &target_role))
                .unwrap_or(false);
            if has_role {
                let assigned: Vec<Value> = skill
                    .get("assigned_agents")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|item| item != &target_role)
                    .collect();
                set_field(skill, "assigned_agents", Value::Array(assigned));
                set_field(skill, "updated_at", Value::String(now.clone()));
            }
        }
        repo.save_namespace(AGENTS_LIST_NAMESPACE, &Value::Array(agents))
            .map_err(storage_error)?;
        repo.save_namespace(SKILLS_LIST_NAMESPACE, &Value::Array(skills))
            .map_err(storage_error)?;
        save_versions(repo, &versions)?;
        let mut out = Map::new();
        out.insert("deleted".to_owned(), Value::Bool(true));
        out.insert("role".to_owned(), target_role);
        match target.get("proper_name") {
            Some(value) if js_truthy(value) => {
                out.insert("name".to_owned(), value.clone());
            }
            _ => {
                if let Some(name) = target.get("name") {
                    out.insert("name".to_owned(), name.clone());
                }
            }
        }
        Ok(Value::Object(out))
    })
    .await?;
    Ok(Json(response))
}
// 11. `POST /agents/:role/rollback` sob o lease `agents`.
///
// Restaura o snapshot da versão pedida sobre o cartão atual, incrementa a
// versão e registra o rollback no histórico, como o Express.
async fn rollback_agent(
    State(state): State<AppState>,
    Path(role): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, AgentsError> {
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let restored = run_write_agents(&state, move |repo| {
        let mut agents = load_list_entries(repo, AGENTS_LIST_NAMESPACE)?;
        let index = agents
            .iter()
            .position(|agent| agent.get("role").and_then(Value::as_str) == Some(role.as_str()))
            .ok_or_else(|| {
                AgentsError::detail(StatusCode::NOT_FOUND, "Especialista não encontrado.")
            })?;
        // `Number(req.body?.version)` e `item.version === targetVersion`.
        let target_version = body.get("version").map(js_number).unwrap_or(f64::NAN);
        let mut versions = load_map_entries(repo, calmon_storage::AGENT_VERSIONS_NAMESPACE)?;
        let history = versions
            .iter()
            .find(|(key, _)| key == &role)
            .and_then(|(_, value)| value.as_array().cloned())
            .unwrap_or_default();
        let matched = history
            .iter()
            .find(|item| js_strict_number_eq(item.get("version"), target_version))
            .cloned()
            .ok_or_else(|| {
                AgentsError::detail(
                    StatusCode::NOT_FOUND,
                    "Versão solicitada não encontrada no histórico.",
                )
            })?;
        let prev = agents[index].clone();
        let mut restored = prev.clone();
        if let (Value::Object(base), Some(Value::Object(snapshot))) =
            (&mut restored, matched.get("snapshot"))
        {
            for (key, value) in snapshot {
                base.insert(key.clone(), value.clone());
            }
        }
        if let Value::Object(map) = &mut restored {
            if let Some(role_value) = prev.get("role") {
                map.insert("role".to_owned(), role_value.clone());
            }
            map.insert(
                "version".to_owned(),
                js_version_plus_one(prev.get("version")),
            );
            map.insert(
                "updated_at".to_owned(),
                Value::String(repo.now_iso().map_err(storage_error)?),
            );
        }
        agents[index] = restored.clone();
        let summary = format!("Rollback para v{}", js_number_to_string(target_version));
        let saved_at = repo.now_iso().map_err(storage_error)?;
        record_agent_version(&mut versions, &restored, &summary, &saved_at);
        repo.save_namespace(AGENTS_LIST_NAMESPACE, &Value::Array(agents))
            .map_err(storage_error)?;
        save_versions(repo, &versions)?;
        Ok(restored)
    })
    .await?;
    Ok(Json(restored))
}
// 16. `POST /agents/:role/memories` (201).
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
// 17. `DELETE /agents/:role/memories/:memoryId`.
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
// 13. `PUT /agent-routes/:role`.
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
// 14. `DELETE /agent-routes/:role`.
async fn delete_agent_route(
    State(state): State<AppState>,
    Path(role): Path<String>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, AgentsError> {
    let owner = session.username;
    run_write(&state, move |repo| repo.delete_agent_route(&owner, &role)).await?;
    Ok(Json(serde_json::json!({ "deleted": true })))
}
// 26. `POST /agents/:role/package/import` — corpo `.zip` cru
// (`application/zip` ou `application/octet-stream`), até 8 MB.
///
// O `readZipBody` do Node aceita qualquer ZIP do `jszip`; aqui só entradas
// armazenadas (método 0) são aceitas: o `jszip` comprime em DEFLATE por
// padrão e o [`read_zip`] do Rust recusa esse método até existir inflate.
// O erro lista o método e pede reexportação com compressão armazenada.
async fn import_agent_package(
    State(state): State<AppState>,
    Path(role): Path<String>,
    Extension(session): Extension<SessionUser>,
    request: Request,
) -> Result<(StatusCode, Json<Value>), AgentsError> {
    let role = read_package_role(&role)?;
    let owner = session.username;
    // 404 antes do corpo, como o `agentsRouter`: sem blueprint no Rust, o
    // papel precisa existir no núcleo ou no `agents_list` do SQLite.
    let (core, agent) = {
        let owner = owner.clone();
        let role = role.clone();
        run_read(&state, move |repo| {
            let core = repo.get_agent_core(&owner, &role)?;
            let agents: Option<Value> = repo.load_namespace(AGENTS_LIST_NAMESPACE)?;
            let agent = agents.and_then(|value| match value {
                Value::Array(items) => items
                    .into_iter()
                    .find(|item| item.get("role").and_then(Value::as_str) == Some(role.as_str())),
                _ => None,
            });
            Ok((core, agent))
        })
        .await?
    };
    if core.is_null() && agent.is_none() {
        return Err(AgentsError::detail(
            StatusCode::NOT_FOUND,
            "Especialista não encontrado.",
        ));
    }
    if package_write_budget_exceeded(&owner) {
        return Err(AgentsError::detail(
            StatusCode::TOO_MANY_REQUESTS,
            "Muitas importações. Tente novamente em 1 minuto.",
        ));
    }
    let content_type = request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let mime = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase();
    if mime != "application/zip" && mime != "application/octet-stream" {
        return Err(AgentsError::detail(
            StatusCode::BAD_REQUEST,
            "Envie o pacote .zip no corpo da requisição.",
        ));
    }
    let raw = read_package_body(request).await?;
    if raw.is_empty() {
        return Err(AgentsError::detail(
            StatusCode::BAD_REQUEST,
            "Envie o pacote .zip no corpo da requisição.",
        ));
    }
    let entries = match read_zip(&raw) {
        Ok(entries) => entries,
        Err(ZipError::UnsupportedCompression(method)) => {
            let label = if method == 8 {
                "deflate"
            } else {
                "não armazenado"
            };
            return Err(AgentsError::detail(
                StatusCode::BAD_REQUEST,
                format!(
                    "Pacote .zip com compressão {label} (método {method}) não é suportado; \
                     reexporte com compressão armazenada (stored)."
                ),
            ));
        }
        Err(_) => {
            return Err(AgentsError::detail(
                StatusCode::BAD_REQUEST,
                "Arquivo .zip inválido ou corrompido.",
            ))
        }
    };
    let mut by_name: std::collections::HashMap<&str, &[u8]> = std::collections::HashMap::new();
    let mut file_names: Vec<&str> = Vec::new();
    for entry in &entries {
        if entry.is_dir {
            continue;
        }
        by_name.insert(entry.name.as_str(), entry.data.as_slice());
        file_names.push(entry.name.as_str());
    }
    let read_text = |name: &str| -> Option<String> {
        by_name
            .get(name)
            .map(|data| String::from_utf8_lossy(data).into_owned())
    };
    for name in &file_names {
        if name.contains("..")
            || name.starts_with('/')
            || name.contains('\\')
            || !allowed_package_name(name)
        {
            return Err(AgentsError::detail(
                StatusCode::BAD_REQUEST,
                format!("Arquivo não permitido no pacote: {name}"),
            ));
        }
    }
    let manifest_text = read_text("manifest.json").filter(|text| !text.is_empty());
    let Some(manifest_text) = manifest_text else {
        return Err(AgentsError::detail(
            StatusCode::BAD_REQUEST,
            "manifest.json ausente no pacote.",
        ));
    };
    let manifest: Value = serde_json::from_str(&manifest_text)
        .map_err(|_| AgentsError::detail(StatusCode::BAD_REQUEST, "manifest.json inválido."))?;
    let format_ok =
        manifest.get("format") == Some(&Value::String(PACKAGE_MANIFEST_FORMAT.to_owned()));
    let version_ok = manifest
        .get("version")
        .map(|value| js_number(value) == PACKAGE_MANIFEST_VERSION as f64)
        .unwrap_or(false);
    if !format_ok || !version_ok {
        return Err(AgentsError::detail(
            StatusCode::BAD_REQUEST,
            "Formato de pacote não suportado.",
        ));
    }
    let Some(manifest_files) = manifest.get("files").and_then(Value::as_array) else {
        return Err(AgentsError::detail(
            StatusCode::BAD_REQUEST,
            "manifest.json sem lista de arquivos.",
        ));
    };
    for item in manifest_files {
        let path = match item.get("path") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => String::new(),
        };
        if !allowed_package_name(&path) {
            return Err(AgentsError::detail(
                StatusCode::BAD_REQUEST,
                format!(
                    "Caminho inválido no manifesto: {}",
                    if path.is_empty() {
                        "(vazio)".to_owned()
                    } else {
                        path
                    }
                ),
            ));
        }
        let Some(data) = by_name.get(path.as_str()) else {
            return Err(AgentsError::detail(
                StatusCode::BAD_REQUEST,
                format!("Arquivo do manifesto ausente no pacote: {path}"),
            ));
        };
        let expected_bytes = item.get("bytes").map(js_number).unwrap_or(f64::NAN);
        let text = String::from_utf8_lossy(data);
        if data.len() as f64 != expected_bytes
            || sha256_hex(&text) != js_string_or_empty(item.get("sha256"))
        {
            return Err(AgentsError::detail(
                StatusCode::BAD_REQUEST,
                format!("Hash ou tamanho divergente em {path}."),
            ));
        }
    }
    let soul = read_text("SOUL.md").unwrap_or_default();
    let memory = read_text("MEMORY.md").unwrap_or_default();
    let skill = read_text("SKILL.md").unwrap_or_default();
    if js_trim(&soul).is_empty() && js_trim(&memory).is_empty() && js_trim(&skill).is_empty() {
        return Err(AgentsError::detail(
            StatusCode::BAD_REQUEST,
            "Pacote sem SOUL.md, MEMORY.md ou SKILL.md.",
        ));
    }
    if js_len(&soul) > MAX_SOUL_CHARS || js_len(&memory) > MAX_MEMORY_CHARS {
        return Err(AgentsError::detail(
            StatusCode::PAYLOAD_TOO_LARGE,
            "SOUL/MEMORY excede 24.000 caracteres.",
        ));
    }
    if js_len(&skill) > MAX_SKILL_CHARS {
        return Err(AgentsError::detail(
            StatusCode::PAYLOAD_TOO_LARGE,
            "SKILL excede 32.000 caracteres.",
        ));
    }
    if !js_trim(&skill).is_empty() {
        let errors = validate_skill_markdown(&skill);
        if !errors.is_empty() {
            return Err(AgentsError::body(
                StatusCode::BAD_REQUEST,
                serde_json::json!({ "detail": "SKILL.md inválido.", "errors": errors }),
            ));
        }
    }
    let reference_names: Vec<String> = file_names
        .iter()
        .filter_map(|name| normalize_reference_path(name))
        .collect();
    let mut reference_bytes: usize = 0;
    let mut references: Vec<(String, String, String, String)> = Vec::new();
    for path in &reference_names {
        let content = read_text(path).unwrap_or_default();
        let bytes = content.len();
        if bytes > MAX_REFERENCE_BYTES as usize {
            return Err(AgentsError::detail(
                StatusCode::PAYLOAD_TOO_LARGE,
                format!("Referência acima de 256 KB: {path}"),
            ));
        }
        reference_bytes += bytes;
        references.push((
            path.clone(),
            reference_title_from_markdown(&content),
            reference_when_to_load_from_markdown(&content),
            content,
        ));
    }
    if reference_bytes > MAX_PACKAGE_REFERENCES_BYTES {
        return Err(AgentsError::detail(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Referências do pacote acima de 4 MB.",
        ));
    }
    if references.len() > MAX_PACKAGE_REFERENCES {
        return Err(AgentsError::detail(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Pacote acima de 20 referências.",
        ));
    }
    let mut secret_entries: Vec<(&str, &str)> = vec![
        ("SOUL.md", soul.as_str()),
        ("MEMORY.md", memory.as_str()),
        ("SKILL.md", skill.as_str()),
    ];
    secret_entries.extend(
        references
            .iter()
            .map(|(path, _, _, content)| (path.as_str(), content.as_str())),
    );
    let findings: Vec<String> = secret_entries
        .iter()
        .flat_map(|(label, content)| {
            detect_secrets(content)
                .into_iter()
                .map(move |secret| format!("{label}: {secret}"))
        })
        .collect();
    if !findings.is_empty() {
        return Err(AgentsError::body(
            StatusCode::UNPROCESSABLE_ENTITY,
            serde_json::json!({ "detail": "Pacote com possível segredo.", "findings": findings }),
        ));
    }
    let reference_values: Vec<Value> = references
        .iter()
        .map(|(path, title, when_to_load, content)| {
            serde_json::json!({
                "path": path,
                "title": title,
                "when_to_load": when_to_load,
                "content_markdown": content,
            })
        })
        .collect();
    let workspace_dir = agent_package_workspace_dir(&state, &owner, &role)?;
    let actor = owner.clone();
    let detail = audit_detail(
        "agent_package.imported",
        &role,
        serde_json::json!({
            "files": file_names.len(),
            "references_count": reference_values.len(),
            "package_hash": agent_package_hash(&soul, &memory, &skill),
            "bytes": soul.len() + memory.len() + skill.len()
        }),
    );
    let owner_for_write = owner.clone();
    let role_for_write = role.clone();
    let (core_after, references_after) = run_write_agents(&state, move |repo| {
        let core = repo
            .import_agent_package_synced(
                &owner_for_write,
                &role_for_write,
                &soul,
                &memory,
                &skill,
                &reference_values,
                &workspace_dir,
                None,
                &actor,
                "agent_package.imported",
                &detail,
            )
            .map_err(storage_error)?;
        let references = repo
            .list_references(&owner_for_write, &role_for_write)
            .map_err(storage_error)?;
        Ok((core, references))
    })
    .await?;
    let view = package_view(&role, agent.as_ref(), &core_after, &references_after);
    let mut out = Map::new();
    out.insert("imported".to_owned(), Value::Bool(true));
    out.insert("files".to_owned(), Value::from(file_names.len()));
    if let Value::Object(fields) = view {
        out.extend(fields);
    }
    Ok((StatusCode::CREATED, Json(Value::Object(out))))
}
// Lê o corpo do import até 8 MB, traduzindo o estouro no 413 do Express.
async fn read_package_body(request: Request) -> Result<axum::body::Bytes, AgentsError> {
    match to_bytes(request.into_body(), MAX_PACKAGE_BYTES).await {
        Ok(bytes) => Ok(bytes),
        Err(err) if is_length_limit_error(&err) => Err(AgentsError::detail(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Pacote acima de 8 MB.",
        )),
        Err(_) => Err(AgentsError::detail(
            StatusCode::BAD_REQUEST,
            "Corpo inválido: envie um arquivo .zip.",
        )),
    }
}
fn is_length_limit_error(err: &axum::Error) -> bool {
    use std::error::Error as StdError;
    err.source()
        .and_then(|source| source.downcast_ref::<http_body_util::LengthLimitError>())
        .is_some()
}
// `allowedName` do import: manifesto, núcleo ou `references/<slug>.md`.
fn allowed_package_name(name: &str) -> bool {
    name == "manifest.json"
        || PACKAGE_CORE_FILES.iter().any(|file| *file == name)
        || normalize_reference_path(name).is_some()
}
// `String(value || '')` para campos opcionais do manifesto.
fn js_string_or_empty(value: Option<&Value>) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => String::new(),
    }
}
// SHA-256 hexadecimal (mesmo hash do `sha256Hex` do Node).
fn sha256_hex(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}
// Janela deslizante do `ensureWriteBudget` (30 operações por minuto por dono).
fn package_write_budget_exceeded(owner_user_id: &str) -> bool {
    static BUCKETS: OnceLock<std::sync::Mutex<std::collections::HashMap<String, Vec<Instant>>>> =
        OnceLock::new();
    let buckets = BUCKETS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    let Ok(mut buckets) = buckets.lock() else {
        return false;
    };
    let now = Instant::now();
    let entries = buckets.entry(owner_user_id.to_owned()).or_default();
    entries.retain(|at| now.duration_since(*at) < PACKAGE_WRITE_WINDOW);
    if entries.len() >= PACKAGE_WRITE_LIMIT {
        return true;
    }
    entries.push(now);
    false
}
// `buildAgentPackageView` do Express (sem o registro de blueprints do Node).
fn package_view(
    role: &str,
    agent: Option<&Value>,
    core: &Value,
    references: &[AgentReference],
) -> Value {
    let agent_field = |key: &str| -> Option<String> {
        agent
            .and_then(|agent| agent.get(key))
            .filter(|value| js_truthy(value))
            .map(js_string)
    };
    let proper_name = agent_field("proper_name").unwrap_or_else(|| role.to_owned());
    let name = agent_field("name").unwrap_or_else(|| role.to_owned());
    let core_text = |key: &str| -> String {
        core.get(key)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned()
    };
    let references: Vec<Value> = references
        .iter()
        .map(AgentReference::summary_json)
        .collect();
    let blueprint_version = core
        .get("blueprint_version")
        .and_then(Value::as_i64)
        .unwrap_or(0)
        .max(0);
    let blueprint = match core.get("blueprint_id").and_then(Value::as_str) {
        Some(id) => serde_json::json!({
            "id": id,
            "version": blueprint_version,
            "appliedVersion": blueprint_version,
        }),
        None => Value::Null,
    };
    serde_json::json!({
        "agent": { "role": role, "proper_name": proper_name, "name": name },
        "soul_markdown": core_text("soul_markdown"),
        "memory_markdown": core_text("memory_markdown"),
        "skill_markdown": core_text("skill_markdown"),
        "references": references,
        "readiness": evaluate_agent_core_readiness(core),
        "blueprint": blueprint,
    })
}
// `evaluateAgentCoreReadiness` de `agentCoreEngine.ts`.
fn evaluate_agent_core_readiness(core: &Value) -> Value {
    let text = |key: &str| -> &str { core.get(key).and_then(Value::as_str).unwrap_or("") };
    let has_soul = js_len(js_trim(text("soul_markdown"))) >= 30;
    let has_memory = js_len(js_trim(text("memory_markdown"))) >= 20;
    let has_skill = js_len(js_trim(text("skill_markdown"))) >= 30;
    let has_fallback = !text("fallback_provider").is_empty() && !text("fallback_model").is_empty();
    let has_mcp = core
        .get("allowed_mcp_servers")
        .and_then(Value::as_array)
        .map(|items| !items.is_empty())
        .unwrap_or(false);
    let has_primary = !text("primary_provider").is_empty() && !text("primary_model").is_empty();
    let checks = [has_primary, has_soul, has_memory, has_fallback, has_mcp];
    let passed = checks.iter().filter(|check| **check).count();
    let completeness = ((passed as f64 / checks.len() as f64) * 100.0).round() as i64;
    serde_json::json!({
        "completenessPct": completeness,
        "hasSoul": has_soul,
        "hasMemory": has_memory,
        "hasSkill": has_skill,
        "hasFallback": has_fallback,
        "hasMcp": has_mcp,
        "orchestrationLabel": orchestration_mode_label(text("orchestration_mode")),
        "autonomyLabel": autonomy_policy_label(text("autonomy_policy")),
        "blueprintVersion": core.get("blueprint_version").and_then(Value::as_i64).unwrap_or(0),
        "customized": core.get("customized_at").map(js_truthy).unwrap_or(false),
    })
}
fn orchestration_mode_label(mode: &str) -> String {
    match mode {
        "direct" => "Direto (1 passo)",
        "react" => "ReAct (Pensar → Ferramenta → Observar)",
        "plan_execute_verify" => "Planejar → Executar → Verificar",
        "plan_critique_blueprint" => "Planejar → Criticar → Blueprint",
        other => other,
    }
    .to_owned()
}
fn autonomy_policy_label(policy: &str) -> String {
    match policy {
        "ask" => "Sempre pedir aprovação",
        "auto_safe" => "Autônomo em leitura/ações seguras",
        "auto" => "Autonomia completa com teto de custo",
        other => other,
    }
    .to_owned()
}
// `referenceTitleFromMarkdown`: primeiro `# Título`, até 200 unidades.
fn reference_title_from_markdown(content: &str) -> String {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    let regex = RE.get_or_init(|| Regex::new(r"(?m)^#\s+(.+)$").ok());
    match regex.as_ref().and_then(|regex| regex.captures(content)) {
        Some(captures) => js_slice(
            captures.get(1).map(|m| m.as_str()).unwrap_or("").trim(),
            200,
        ),
        None => String::new(),
    }
}
// `referenceWhenToLoadFromMarkdown`: `**Quando carregar:** ...`, até 500.
fn reference_when_to_load_from_markdown(content: &str) -> String {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    let regex = RE.get_or_init(|| Regex::new(r"(?m)\*\*Quando carregar:\*\*\s*(.+)$").ok());
    match regex.as_ref().and_then(|regex| regex.captures(content)) {
        Some(captures) => js_slice(
            captures.get(1).map(|m| m.as_str()).unwrap_or("").trim(),
            500,
        ),
        None => String::new(),
    }
}
// `String(value || fallback)` para os campos do corpo JSON.
fn body_string_or(body: &Value, key: &str, fallback: &str) -> String {
    match body.get(key) {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}
// `Array.isArray(value) ? value.map(String) : []`.
fn string_array_field(body: &Value, key: &str) -> Value {
    match body.get(key) {
        Some(Value::Array(items)) => {
            Value::Array(items.iter().map(js_string).map(Value::String).collect())
        }
        _ => Value::Array(Vec::new()),
    }
}
// `target[key] = value` num objeto JSON (no-op fora de objeto).
pub(crate) fn set_field(target: &mut Value, key: &str, value: Value) {
    if let Value::Object(map) = target {
        map.insert(key.to_owned(), value);
    }
}
// `(valor || 1) + 1` com a semântica do `+` do JS para os tipos do JSON.
pub(crate) fn js_version_plus_one(value: Option<&Value>) -> Value {
    let current = match value {
        Some(value) if js_truthy(value) => value.clone(),
        _ => Value::from(1),
    };
    match current {
        Value::Number(number) => json_number(number.as_f64().unwrap_or(0.0) + 1.0),
        Value::String(text) => Value::String(format!("{text}1")),
        Value::Array(items) => Value::String(format!("{}1", js_string(&Value::Array(items)))),
        Value::Object(_) => Value::String("[object Object]1".to_owned()),
        Value::Bool(_) | Value::Null => Value::from(2),
    }
}
// Número JSON como o `JSON.stringify` do JS: inteiros sem casa decimal.
fn json_number(value: f64) -> Value {
    if value.is_finite() && value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_992.0 {
        return Value::from(value as i64);
    }
    serde_json::Number::from_f64(value)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}
// `String(number)` do JS para os casos comuns (o `v${versão}` do rollback).
///
// Sem os expoentes do `Number#toString` (`1e-7` vira `0.0000001`), diferença
// declarada que não aparece em versões de histórico.
fn js_number_to_string(value: f64) -> String {
    if value.is_nan() {
        return "NaN".to_owned();
    }
    if value.is_infinite() {
        return if value > 0.0 {
            "Infinity".to_owned()
        } else {
            "-Infinity".to_owned()
        };
    }
    if value == 0.0 {
        return "0".to_owned();
    }
    if value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_992.0 {
        return format!("{}", value as i64);
    }
    format!("{value}")
}
// `item.version === targetVersion` do JS: só números, nunca `NaN`.
pub(crate) fn js_strict_number_eq(value: Option<&Value>, target: f64) -> bool {
    if target.is_nan() {
        return false;
    }
    match value {
        Some(Value::Number(number)) => number
            .as_f64()
            .map(|value| !value.is_nan() && value == target)
            .unwrap_or(false),
        _ => false,
    }
}
// `String(raw).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
// .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')` do `POST /agents`.
///
// Diferente de [`normalize_agent_role_slug`]: só `a-z0-9_` sobrevive (hífen
// também vira `_`) e não há corte em 64.
fn create_agent_slug(raw: &str) -> String {
    let folded = fold_latin_marks(&raw.to_lowercase());
    let mut out = String::with_capacity(folded.len());
    let mut in_invalid_run = false;
    for character in folded.chars() {
        if character.is_ascii_lowercase() || character.is_ascii_digit() {
            out.push(character);
            in_invalid_run = false;
        } else if !in_invalid_run {
            out.push('_');
            in_invalid_run = true;
        }
    }
    out.trim_matches('_').to_owned()
}
// Aproximação local do `normalize('NFD')` + remoção de marcas combinantes
// (mesma tabela de letras latinas usada no domínio notebooks; o
// `unicode-normalization` não faz parte do workspace offline).
fn fold_latin_marks(text: &str) -> String {
    text.chars()
        .filter(|character| !('\u{0300}'..='\u{036f}').contains(character))
        .map(|character| match character {
            'á' | 'à' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => 'a',
            'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' => 'c',
            'ď' => 'd',
            'é' | 'è' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => 'e',
            'ĝ' | 'ğ' | 'ġ' | 'ģ' => 'g',
            'ĥ' => 'h',
            'í' | 'ì' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' => 'i',
            'ĵ' => 'j',
            'ķ' => 'k',
            'ĺ' | 'ļ' | 'ľ' => 'l',
            'ñ' | 'ń' | 'ņ' | 'ň' => 'n',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' | 'ō' | 'ŏ' | 'ő' => 'o',
            'ŕ' | 'ŗ' | 'ř' => 'r',
            'ś' | 'ŝ' | 'ş' | 'š' => 's',
            'ţ' | 'ť' => 't',
            'ú' | 'ù' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' => 'u',
            'ŵ' => 'w',
            'ý' | 'ÿ' | 'ŷ' => 'y',
            'ź' | 'ż' | 'ž' => 'z',
            other => other,
        })
        .collect()
}
// `Number(value).toString(36)` (`Date.now()` em base 36).
fn base36_digits(mut value: u64) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if value == 0 {
        return "0".to_owned();
    }
    let mut out = Vec::new();
    while value > 0 {
        out.push(DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}
// `text.slice(-count)` para o texto ASCII do base 36.
fn last_chars(text: &str, count: usize) -> String {
    let characters: Vec<char> = text.chars().collect();
    characters[characters.len().saturating_sub(count)..]
        .iter()
        .collect()
}
// `crypto.randomBytes(bytes).toString('hex')`.
fn random_hex(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    let _ = getrandom::getrandom(&mut buffer);
    buffer.iter().map(|byte| format!("{byte:02x}")).collect()
}
// `text.toLowerCase().replace(/[^a-z0-9]/g, '')` (default do `handle`).
fn non_alnum_lower(text: &str) -> String {
    text.to_lowercase()
        .chars()
        .filter(|character| character.is_ascii_lowercase() || character.is_ascii_digit())
        .collect()
}
// `name.split(' ')[0]` de `properName || name.split(' ')[0]`.
fn first_space_word(text: &str) -> String {
    text.split(' ').next().unwrap_or("").to_owned()
}
// `SECRET_PATTERNS` de `skillPackage.ts` (só os rótulos são devolvidos).
fn secret_patterns() -> &'static Vec<(&'static str, Regex)> {
    static PATTERNS: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        [
            ("chave NVIDIA (nvapi-)", r"\bnvapi-[A-Za-z0-9_-]{16,}"),
            ("chave OpenAI (sk-)", r"\bsk-[A-Za-z0-9]{20,}"),
            (
                "token GitHub (ghp_/gho_/ghs_)",
                r"\bgh[pous]_[A-Za-z0-9]{20,}",
            ),
            ("chave AWS (AKIA)", r"\bAKIA[0-9A-Z]{16}\b"),
            ("chave Google (AIza)", r"\bAIza[0-9A-Za-z_-]{30,}"),
            ("token Slack (xox)", r"\bxox[abposr]-[A-Za-z0-9-]{10,}"),
            (
                "chave privada PEM",
                r"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----",
            ),
            (
                "JWT",
                r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b",
            ),
            (
                "senha em texto claro",
                r#"(?i)(?:password|senha|passwd)\s*[:=]\s*["']?[^\s"']{8,}"#,
            ),
        ]
        .iter()
        .filter_map(|(label, pattern)| Regex::new(pattern).ok().map(|regex| (*label, regex)))
        .collect()
    })
}
// `detectSecrets`: rótulos dos padrões presentes (nunca o valor).
fn detect_secrets(text: &str) -> Vec<String> {
    secret_patterns()
        .iter()
        .filter(|(_, pattern)| pattern.is_match(text))
        .map(|(label, _)| (*label).to_owned())
        .collect()
}
// Frontmatter do `SKILL.md` lido pelo parser reduzido de `skillPackage.ts`.
struct SkillFrontmatter {
    name: String,
    description: String,
    license: Option<String>,
}
// Resultado de `parseSkillPackage` (só os campos usados nesta rota).
struct ParsedSkill {
    frontmatter: SkillFrontmatter,
    body: String,
    frontmatter_found: bool,
}
// `parseSkillPackage` de `skillPackage.ts` (subconjunto declarado): escalares,
// strings com aspas e block scalars; listas/metadados não são lidos.
fn parse_skill_package(raw: &str) -> ParsedSkill {
    let text = raw
        .strip_prefix('\u{FEFF}')
        .unwrap_or(raw)
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let Some((block, body)) = split_skill_frontmatter(&text) else {
        return ParsedSkill {
            frontmatter: SkillFrontmatter {
                name: String::new(),
                description: String::new(),
                license: None,
            },
            body: js_trim(&text).to_owned(),
            frontmatter_found: false,
        };
    };
    let record = parse_frontmatter_block(&block);
    let scalar = |key: &str| record.get(key).cloned().unwrap_or_default();
    let license = scalar("license").trim().to_owned();
    ParsedSkill {
        frontmatter: SkillFrontmatter {
            name: scalar("name").trim().to_owned(),
            description: scalar("description").trim().to_owned(),
            license: if license.is_empty() {
                None
            } else {
                Some(license)
            },
        },
        body: body.trim_start_matches('\n').to_owned(),
        frontmatter_found: true,
    }
}
// `/^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/` sobre o texto normalizado.
fn split_skill_frontmatter(text: &str) -> Option<(String, String)> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    let regex = RE.get_or_init(|| Regex::new(r"(?s)^---\n(.*?)\n---(?:\n|$)(.*)$").ok());
    let captures = regex.as_ref()?.captures(text)?;
    Some((
        captures.get(1).map(|m| m.as_str()).unwrap_or("").to_owned(),
        captures.get(2).map(|m| m.as_str()).unwrap_or("").to_owned(),
    ))
}
// Parser YAML reduzido do frontmatter (chave → escalar/block scalar).
fn parse_frontmatter_block(block: &str) -> std::collections::HashMap<String, String> {
    let lines: Vec<&str> = block.split('\n').collect();
    let mut record = std::collections::HashMap::new();
    let mut index = 0;
    while index < lines.len() {
        let line = lines[index];
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            index += 1;
            continue;
        }
        if line.starts_with(|ch: char| ch == ' ' || ch == '\t') {
            // Linha indentada órfã: ignorada, como no parser do Node.
            index += 1;
            continue;
        }
        let Some((key, rest)) = split_frontmatter_key(line) else {
            index += 1;
            continue;
        };
        let rest = rest.trim();
        if matches!(rest, "|" | ">" | "|-" | "|+" | ">-" | ">+") {
            let (value, next) = parse_block_scalar(rest, &lines, index + 1);
            record.insert(key.to_owned(), value);
            index = next;
            continue;
        }
        if rest.is_empty() {
            // Bloco aninhado (metadata, allowed-tools...): a validação usada
            // aqui não lê esses campos, só avança as linhas indentadas.
            let mut next = index + 1;
            while next < lines.len()
                && (lines[next].trim().is_empty()
                    || lines[next].starts_with(|ch: char| ch == ' ' || ch == '\t'))
            {
                next += 1;
            }
            index = next;
            continue;
        }
        record.insert(key.to_owned(), parse_frontmatter_scalar(rest));
        index += 1;
    }
    record
}
// `/^([A-Za-z0-9_-]+):(.*)$/`.
fn split_frontmatter_key(line: &str) -> Option<(&str, &str)> {
    let colon = line.find(':')?;
    let key = &line[..colon];
    if key.is_empty()
        || !key
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
    {
        return None;
    }
    Some((key, &line[colon + 1..]))
}
// `parseScalar`: aspas duplas/simples e comentário inline precedido de espaço.
fn parse_frontmatter_scalar(raw: &str) -> String {
    let value = raw.trim();
    if value.is_empty() {
        return String::new();
    }
    if value.len() >= 2 && value.starts_with('"') && value.ends_with('"') {
        return serde_json::from_str::<String>(value)
            .unwrap_or_else(|_| value[1..value.len() - 1].to_owned());
    }
    if value.len() >= 2 && value.starts_with('\'') && value.ends_with('\'') {
        return value[1..value.len() - 1].replace("''", "'");
    }
    for (index, ch) in value.char_indices() {
        if ch == '#' && index > 0 {
            let previous = value[..index].chars().last().unwrap_or(' ');
            if previous.is_whitespace() {
                return value[..index].trim().to_owned();
            }
        }
    }
    value.to_owned()
}
// Block scalar (`|`, `>`, com chomping opcional) do frontmatter.
fn parse_block_scalar(header: &str, lines: &[&str], start: usize) -> (String, usize) {
    let folded = header.starts_with('>');
    let chomp = header.chars().nth(1).unwrap_or(' ');
    let mut raw: Vec<&str> = Vec::new();
    let mut index = start;
    while index < lines.len() {
        let line = lines[index];
        if line.trim().is_empty() {
            raw.push("");
            index += 1;
            continue;
        }
        if !line.starts_with(|ch: char| ch == ' ' || ch == '\t') {
            break;
        }
        raw.push(line);
        index += 1;
    }
    while raw.last() == Some(&"") {
        raw.pop();
    }
    let indent = raw
        .iter()
        .filter(|line| !line.is_empty())
        .map(|line| line.len() - line.trim_start().len())
        .min()
        .unwrap_or(0);
    let content: Vec<String> = raw
        .iter()
        .map(|line| {
            if line.is_empty() {
                String::new()
            } else {
                line.chars().skip(indent).collect()
            }
        })
        .collect();
    let value = if folded {
        let mut paragraphs: Vec<String> = Vec::new();
        let mut buffer: Vec<String> = Vec::new();
        for line in &content {
            if line.is_empty() {
                if !buffer.is_empty() {
                    paragraphs.push(buffer.join(" "));
                    buffer.clear();
                }
                paragraphs.push(String::new());
            } else {
                buffer.push(line.clone());
            }
        }
        if !buffer.is_empty() {
            paragraphs.push(buffer.join(" "));
        }
        paragraphs.join("\n")
    } else {
        content.join("\n")
    };
    let value = match chomp {
        '-' => value.trim_end_matches('\n').to_owned(),
        '+' => format!("{}\n", value.trim_end_matches('\n')),
        _ => {
            if value.is_empty() {
                String::new()
            } else {
                format!("{}\n", value.trim_end_matches('\n'))
            }
        }
    };
    (value, index)
}
// Erros de `validateSkillPackage(parseSkillPackage(skill))` usados no 400.
fn validate_skill_markdown(raw: &str) -> Vec<String> {
    let parsed = parse_skill_package(raw);
    let mut errors: Vec<String> = Vec::new();
    if !parsed.frontmatter_found {
        errors.push(
            "Frontmatter ausente: o arquivo deve começar com um bloco --- ... ---.".to_owned(),
        );
    }
    let name = parsed.frontmatter.name.trim();
    if name.is_empty() {
        errors.push("Campo obrigatório ausente: name.".to_owned());
    } else {
        if js_len(name) > MAX_SKILL_NAME_CHARS {
            errors.push(format!("name excede {MAX_SKILL_NAME_CHARS} caracteres."));
        }
        if !skill_name_pattern()
            .map(|pattern| pattern.is_match(name))
            .unwrap_or(true)
        {
            errors.push(
                "name deve usar apenas minúsculas, números e hífens (sem hífen duplo ou nas pontas)."
                    .to_owned(),
            );
        }
    }
    let description = parsed.frontmatter.description.trim();
    if description.is_empty() {
        errors.push("Campo obrigatório ausente: description.".to_owned());
    } else if js_len(description) > MAX_SKILL_DESCRIPTION_CHARS {
        errors.push(format!(
            "description excede {MAX_SKILL_DESCRIPTION_CHARS} caracteres."
        ));
    }
    if js_trim(&parsed.body).is_empty() {
        errors.push("Corpo do SKILL.md vazio.".to_owned());
    } else {
        let body_lines = parsed.body.split('\n').count();
        if body_lines > MAX_SKILL_BODY_LINES {
            errors.push(format!(
                "Corpo com {body_lines} linhas excede o limite de {MAX_SKILL_BODY_LINES}."
            ));
        }
        let body_len = js_len(&parsed.body);
        if body_len > MAX_SKILL_BODY_CHARS {
            errors.push(format!(
                "Corpo com {body_len} caracteres excede o limite de {MAX_SKILL_BODY_CHARS}."
            ));
        }
    }
    let all_text = format!("{description}\n{}", parsed.body);
    for secret in detect_secrets(&all_text) {
        errors.push(format!("Possível segredo detectado: {secret}."));
    }
    errors
}
// `SKILL_NAME_PATTERN` (`/^[a-z0-9]+(?:-[a-z0-9]+)*$/`).
fn skill_name_pattern() -> Option<&'static Regex> {
    static RE: OnceLock<Option<Regex>> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[a-z0-9]+(?:-[a-z0-9]+)*$").ok())
        .as_ref()
}
// 30. `POST /agents/apply-model-recommendations`.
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
// 29. `POST /agents/:role/stream` (SSE).
///
// Papel explícito da URL (nunca cai no primeiro agente), contenção antes do
// SSE, eventos `start`/`thinking`/`status`/`assistant`/`final`/`error`, e o
// turno gravado em `agent_conversation_history` + `app_tasks` sob o lease
// `agents`. O provedor é o OpenAI-compatible injetado no runtime.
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
    // `String(req.body?.prompt || '').trim()`: valor falsy vira string vazia.
    let prompt = body
        .get("prompt")
        .filter(|value| calmon_storage::js_truthy(value))
        .map(calmon_storage::js_string)
        .unwrap_or_default()
        .trim()
        .to_owned();
    // `String(req.body?.session_id || 'default').trim()`: o default só entra
    // quando o valor é falsy; `'  '` vira `''` depois do trim, como no Node.
    let session_id = match body.get("session_id") {
        Some(value) if calmon_storage::js_truthy(value) => {
            calmon_storage::js_string(value).trim().to_owned()
        }
        _ => "default".to_owned(),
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
                "detail": format!("Especialista \"{role}\" não encontrado."),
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
        let model = crate::control_plane::assistant_loop::runtime_model_for(
            &requested_model,
            &runtime.model,
        );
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
            fallback_clients: runtime.fallback_clients.clone(),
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
        let effective_model = if result.model_used.trim().is_empty() {
            model.clone()
        } else {
            result.model_used.clone()
        };
        task_state.assistant_metrics.record_inference(
            &effective_model,
            latency_ms as f64,
            true,
            result.fallback_occurred,
        );
        let text = result.text.clone();
        if !streamed_any {
            send(serde_json::json!({
                "type": "assistant",
                "content": &text,
                "requested_model": &requested_model,
                "model_used": &effective_model,
                "fallback_occurred": result.fallback_occurred,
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
        task_map.insert(
            "model_used".to_owned(),
            Value::String(effective_model.clone()),
        );
        task_map.insert(
            "fallback_occurred".to_owned(),
            Value::Bool(result.fallback_occurred),
        );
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
            "model": &effective_model,
            "model_used": &effective_model,
            "requested_model": requested_model,
            "fallback_occurred": result.fallback_occurred,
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
// Contexto resolvido para uma rota de agente (papel da URL + turno montado).
struct AgentTurn {
    agent: crate::control_plane::turn_context::TurnAgent,
    turn: crate::control_plane::turn_context::BuiltTurnContext,
    runtime: std::sync::Arc<crate::control_plane::assistant_loop::AssistantRuntime>,
    model: String,
    requested_model: String,
}
// Resolve o papel da URL no snapshot `agents_list` e monta o contexto do turno.
///
// 404 `agent_not_found` quando o papel não existe (nunca cai no primeiro
// agente), como `findRequestedAgent` do Node.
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
                "detail": format!("Especialista \"{role}\" não encontrado."),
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
        None => match crate::routes::models::resolve_chat_runtime(
            state,
            owner,
            Some(requested_model.as_str()),
            Some(role),
            false,
        )
        .await
        {
            Some(runtime) => runtime,
            None => {
                return Err((
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(serde_json::json!({
                        "code": "provider_unavailable",
                        "error": "Nenhum provedor de IA ativo foi encontrado no cofre. Configure uma conexão em Configurações > Chaves de API."
                    })),
                )
                    .into_response())
            }
        },
    };
    let model =
        crate::control_plane::assistant_loop::runtime_model_for(&requested_model, &runtime.model);
    Ok(AgentTurn {
        agent,
        turn,
        runtime,
        model,
        requested_model,
    })
}
// Executa a inferência de texto do agente (com as ferramentas do registro).
async fn run_agent_inference(
    state: &AppState,
    session: &SessionUser,
    agent_turn: &AgentTurn,
    prompt: &str,
    session_id: &str,
) -> Result<crate::control_plane::assistant_loop::AssistantTurnResult, String> {
    use crate::control_plane::assistant_loop::{run_assistant_turn, AssistantLoopOptions};
    let runtime = agent_turn.runtime.clone();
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
        fallback_clients: runtime.fallback_clients.clone(),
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
// `POST /agents/:role/playground`.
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
    if !result.unavailable_models.is_empty() {
        crate::routes::models::record_unavailable_chat_models(
            &state,
            &session.username,
            &result.unavailable_models,
        )
        .await;
    }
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
// `POST /agents/:role/task`.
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
    use super::{seed_agent_blueprints_from, AgentsRepository, AGENTS_LIST_NAMESPACE};
    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::writer::DomainWriter;
    use crate::{build_app, state::AppState};
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use serde_json::Value;
    use std::sync::Arc;
    use std::time::Duration;
    use tower::ServiceExt;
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
    /// Runtime do assistente apontando para o provedor SSE falso.
    fn stream_runtime(
        base_url: &str,
    ) -> Arc<crate::control_plane::assistant_loop::AssistantRuntime> {
        let client = calmon_services::provider::OpenAiClient::builder(base_url, "test")
            .build()
            .unwrap();
        Arc::new(crate::control_plane::assistant_loop::AssistantRuntime {
            client,
            model: "test-model".to_owned(),
            max_steps: 2,
            fallback_clients: Vec::new(),
            is_local: false,
        })
    }
    /// Semeia o agente `tutor` no `agents_list` e a tabela `app_tasks` usada
    /// pelas rotas de execução do agente.
    fn seed_stream_agent(fixture: &Fixture) {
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
    #[tokio::test]
    async fn stream_do_agente_emite_eventos_e_grava_historico() {
        let (state, fixture, _lease_dir) = agents_app_with_writer().await;
        seed_stream_agent(&fixture);
        let (base_url, server) = spawn_fake(vec![text_round("Resposta do tutor.")]).await;
        let state = state.with_assistant_loop(stream_runtime(&base_url));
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
    async fn stream_do_agente_so_existe_com_runtime_e_escritor() {
        // Só o lease de escrita, sem runtime de IA: a rota não é registrada.
        let (state, _fixture, _lease_dir) = agents_app_with_writer().await;
        let without_runtime = send(
            state,
            Method::POST,
            "/api/v1/agents/tutor/stream",
            &[("x-calmon-session", SESSION)],
            Some(serde_json::json!({ "prompt": "oi" })),
        )
        .await;
        assert!(
            matches!(
                without_runtime.status,
                StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED
            ),
            "sem runtime veio {}",
            without_runtime.status
        );
        // Só o runtime, sem o escritor: também não é registrada.
        let (state, _fixture) = agents_app().await;
        let (base_url, server) = spawn_fake(Vec::new()).await;
        let state = state.with_assistant_loop(stream_runtime(&base_url));
        let without_writer = send(
            state,
            Method::POST,
            "/api/v1/agents/tutor/stream",
            &[("x-calmon-session", SESSION)],
            Some(serde_json::json!({ "prompt": "oi" })),
        )
        .await;
        server.abort();
        assert!(
            matches!(
                without_writer.status,
                StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED
            ),
            "sem escritor veio {}",
            without_writer.status
        );
    }
    #[tokio::test]
    async fn stream_do_agente_valida_papel_prompt_e_contencao() {
        let (state, fixture, _lease_dir) = agents_app_with_writer().await;
        seed_stream_agent(&fixture);
        let (base_url, server) = spawn_fake(Vec::new()).await;
        let state = state.with_assistant_loop(stream_runtime(&base_url));
        let auth = [("x-calmon-session", SESSION)];
        // Papel inexistente → 404 do Node, antes de abrir o SSE.
        let missing = send(
            state.clone(),
            Method::POST,
            "/api/v1/agents/fantasma/stream",
            &auth,
            Some(serde_json::json!({ "prompt": "oi" })),
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json,
            serde_json::json!({
                "error_code": "agent_not_found",
                "detail": "Especialista \"fantasma\" não encontrado.",
                "agent_role": "fantasma",
            })
        );
        // Sem prompt → 400 literal do Express.
        let empty = send(
            state.clone(),
            Method::POST,
            "/api/v1/agents/tutor/stream",
            &auth,
            Some(serde_json::json!({})),
        )
        .await;
        assert_eq!(empty.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            empty.json,
            serde_json::json!({ "detail": "Informe um comando ou pergunta para o especialista." })
        );
        // Kill Switch → 423 `{detail, code}` do `respondIfContained`.
        let contained = send(
            state,
            Method::POST,
            "/api/v1/agents/tutor/stream",
            &[("x-calmon-session", SESSION), ("x-calmon-kill-switch", "1")],
            Some(serde_json::json!({ "prompt": "oi" })),
        )
        .await;
        server.abort();
        assert_eq!(contained.status, StatusCode::LOCKED);
        assert_eq!(
            contained.json,
            serde_json::json!({
                "detail": "Kill Switch Global ativo: inferência de agente está contida.",
                "code": "kill_switch_active",
            })
        );
    }
    #[tokio::test]
    async fn playground_e_task_respondem_e_persistem() {
        let (state, fixture, _lease_dir) = agents_app_with_writer().await;
        seed_stream_agent(&fixture);
        let (base_url, server) = spawn_fake(vec![
            text_round("Resposta do playground."),
            text_round("Resposta da tarefa."),
        ])
        .await;
        let state = state.with_assistant_loop(stream_runtime(&base_url));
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
        assert_eq!(playground.json["requested_model"], "auto");
        assert_eq!(playground.json["model_used"], "test-model");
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
            "CREATE TABLE audit_logs (
                id TEXT PRIMARY KEY, action TEXT NOT NULL, actor TEXT NOT NULL DEFAULT 'system',
                resource TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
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
    async fn lista_e_detalhe_de_agentes_leem_do_sqlite_sem_header() {
        let (state, _fixture) = agents_app().await;
        let list = send(
            state.clone(),
            Method::GET,
            "/api/v1/agents",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(list.status, StatusCode::OK);
        assert_eq!(list.json.as_array().map(Vec::len), Some(1));
        assert_eq!(list.json[0]["role"], "tutor");
        assert_eq!(list.json[0]["preferred_model"], "antigo");
        let detail = send(
            state,
            Method::GET,
            "/api/v1/agents/tutor",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(detail.status, StatusCode::OK);
        assert_eq!(detail.json["role"], "tutor");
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
    async fn headers_ausentes_leem_do_sqlite_e_invalidos_400() {
        let (state, _fixture) = agents_app().await;
        // Sem header (frontdoor): lê `agents_list` do SQLite.
        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/agents/tutor",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::OK);
        assert_eq!(missing.json["role"], "tutor");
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
    // ---- pacote do agente (export/import) ----
    const SOUL: &str =
        "# SOUL — Tutor\n\n## Missão\nEnsinar com clareza, rigor técnico e memória dedicada.";
    const MEMORY: &str = "# MEMORY — Tutor\n\n- Contexto persistente isolado deste núcleo.";
    const SKILL: &str = "---\nname: tutor\nlicense: MIT\ndescription: Use quando o aluno pedir ajuda.\n---\n\n## Como usar\n\nCorpo do skill.";
    const SOUL_IMPORT: &str = "# SOUL importado\n\nConteúdo atualizado pelo import do pacote.";
    const REF_B: &str = "# Referência B\n\n**Quando carregar:** sempre que o tema aparecer.";
    /// `agent_cores` com o schema do Node (só as colunas usadas pelo núcleo).
    const AGENT_CORES_DDL: &str = "CREATE TABLE agent_cores (
        owner_user_id TEXT NOT NULL,
        agent_role TEXT NOT NULL,
        workspace_slug TEXT NOT NULL,
        orchestration_mode TEXT NOT NULL DEFAULT 'plan_execute_verify',
        max_steps INTEGER NOT NULL DEFAULT 8,
        max_delegation_depth INTEGER NOT NULL DEFAULT 2,
        primary_provider TEXT NOT NULL DEFAULT 'gemini',
        primary_model TEXT NOT NULL DEFAULT 'gemini-2.5-flash',
        fallback_provider TEXT NOT NULL DEFAULT 'openai',
        fallback_model TEXT NOT NULL DEFAULT 'gpt-4.1-mini',
        autonomy_policy TEXT NOT NULL DEFAULT 'auto_safe',
        daily_budget_usd REAL NOT NULL DEFAULT 5.0,
        allowed_mcp_servers_json TEXT NOT NULL DEFAULT '[\"mcp_local_workspace\"]',
        soul_markdown TEXT NOT NULL DEFAULT '',
        memory_markdown TEXT NOT NULL DEFAULT '',
        skill_markdown TEXT NOT NULL DEFAULT '',
        blueprint_id TEXT,
        blueprint_version INTEGER NOT NULL DEFAULT 0,
        package_hash TEXT,
        customized_at TEXT,
        cron_schedule TEXT,
        pack_id TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (owner_user_id, agent_role)
    )";
    fn sql_quote(text: &str) -> String {
        format!("'{}'", text.replace('\'', "''"))
    }
    /// Resposta crua (headers e bytes) para o export binário e o import.
    struct RawResponse {
        status: StatusCode,
        headers: axum::http::HeaderMap,
        bytes: Vec<u8>,
    }
    async fn send_raw(
        state: AppState,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
        body: Vec<u8>,
    ) -> RawResponse {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let response = build_app(state)
            .oneshot(builder.body(Body::from(body)).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let bytes = response
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes()
            .to_vec();
        RawResponse {
            status,
            headers,
            bytes,
        }
    }
    async fn agents_app_with_package(com_writer: bool) -> (AppState, Fixture, tempfile::TempDir) {
        let (state, fixture, lease_dir) = if com_writer {
            agents_app_with_writer().await
        } else {
            let (state, fixture) = agents_app().await;
            (state, fixture, tempfile::tempdir().unwrap())
        };
        let path = fixture.db.path().to_path_buf();
        let connection = calmon_storage::ChatRepository::writable(&path).unwrap();
        connection
            .connection()
            .execute_batch(AGENT_CORES_DDL)
            .unwrap();
        connection
            .connection()
            .execute_batch(&format!(
                "INSERT INTO agent_cores
                    (owner_user_id, agent_role, workspace_slug, soul_markdown,
                     memory_markdown, skill_markdown, blueprint_id, blueprint_version, updated_at)
                 VALUES ('ana', 'tutor', 'agent_tutor', {}, {}, {}, 'bp_tutor', 3,
                         '2026-01-01T00:00:00.000Z')",
                sql_quote(SOUL),
                sql_quote(MEMORY),
                sql_quote(SKILL),
            ))
            .unwrap();
        (state, fixture, lease_dir)
    }
    /// ZIP armazenado com `manifest.json` calculado sobre `files`.
    fn build_package_zip(files: &[(&str, &str)]) -> Vec<u8> {
        let manifest_files: Vec<Value> = files
            .iter()
            .map(|(path, content)| {
                serde_json::json!({
                    "path": path,
                    "sha256": super::sha256_hex(content),
                    "bytes": content.len(),
                })
            })
            .collect();
        let manifest = serde_json::json!({
            "format": "calmon-agent-package",
            "version": 1,
            "generated_at": "2026-01-01T00:00:00.000Z",
            "agent": { "role": "tutor", "proper_name": "Tutor" },
            "blueprint": null,
            "license": "MIT",
            "files": manifest_files,
        });
        let manifest_text = serde_json::to_string_pretty(&manifest).unwrap();
        let mut writer = crate::control_plane::zip::ZipWriter::new();
        writer
            .add_entry("manifest.json", manifest_text.as_bytes(), 0)
            .unwrap();
        for (path, content) in files {
            writer.add_entry(path, content.as_bytes(), 0).unwrap();
        }
        writer.finish().unwrap()
    }
    /// ZIP mínimo com o método de compressão pedido (para o caso deflate).
    fn zip_cru(name: &str, data: &[u8], method: u16) -> Vec<u8> {
        fn u16le(out: &mut Vec<u8>, value: u16) {
            out.extend_from_slice(&value.to_le_bytes());
        }
        fn u32le(out: &mut Vec<u8>, value: u32) {
            out.extend_from_slice(&value.to_le_bytes());
        }
        let crc = crate::control_plane::zip::crc32(data);
        let size = data.len() as u32;
        let mut out = Vec::new();
        u32le(&mut out, 0x0403_4b50);
        u16le(&mut out, 20);
        u16le(&mut out, 0x0800);
        u16le(&mut out, method);
        u16le(&mut out, 0);
        u16le(&mut out, 0);
        u32le(&mut out, crc);
        u32le(&mut out, size);
        u32le(&mut out, size);
        u16le(&mut out, name.len() as u16);
        u16le(&mut out, 0);
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(data);
        let offset_central = out.len() as u32;
        let mut central = Vec::new();
        u32le(&mut central, 0x0201_4b50);
        u16le(&mut central, 20);
        u16le(&mut central, 20);
        u16le(&mut central, 0x0800);
        u16le(&mut central, method);
        u16le(&mut central, 0);
        u16le(&mut central, 0);
        u32le(&mut central, crc);
        u32le(&mut central, size);
        u32le(&mut central, size);
        u16le(&mut central, name.len() as u16);
        u16le(&mut central, 0);
        u16le(&mut central, 0);
        u16le(&mut central, 0);
        u16le(&mut central, 0);
        u32le(&mut central, 0);
        u32le(&mut central, 0);
        central.extend_from_slice(name.as_bytes());
        out.extend_from_slice(&central);
        u32le(&mut out, 0x0605_4b50);
        u16le(&mut out, 0);
        u16le(&mut out, 0);
        u16le(&mut out, 1);
        u16le(&mut out, 1);
        u32le(&mut out, central.len() as u32);
        u32le(&mut out, offset_central);
        u16le(&mut out, 0);
        out
    }
    #[tokio::test]
    async fn export_monta_zip_com_manifesto_e_headers() {
        let (state, _fixture, _lease_dir) = agents_app_with_package(false).await;
        let response = send_raw(
            state,
            Method::GET,
            "/api/v1/agents/tutor/package/export",
            &[("x-calmon-session", SESSION)],
            Vec::new(),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.headers.get(header::CONTENT_TYPE).unwrap(),
            "application/zip"
        );
        assert_eq!(
            response.headers.get(header::CONTENT_DISPOSITION).unwrap(),
            "attachment; filename=\"tutor-package-v3.zip\""
        );
        let entries = crate::control_plane::zip::read_zip(&response.bytes).unwrap();
        let names: Vec<&str> = entries.iter().map(|entry| entry.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "manifest.json",
                "SOUL.md",
                "MEMORY.md",
                "SKILL.md",
                "references/a.md"
            ]
        );
        assert_eq!(entries[1].data, SOUL.as_bytes());
        assert_eq!(entries[4].data, b"conteudo");
        let manifest: Value = serde_json::from_slice(&entries[0].data).unwrap();
        assert_eq!(manifest["format"], "calmon-agent-package");
        assert_eq!(manifest["version"], 1);
        assert_eq!(manifest["agent"]["role"], "tutor");
        assert_eq!(manifest["agent"]["proper_name"], "tutor");
        assert_eq!(manifest["license"], "MIT");
        assert_eq!(
            manifest["blueprint"],
            serde_json::json!({"id": "bp_tutor", "version": 3})
        );
        let files = manifest["files"].as_array().unwrap();
        assert_eq!(files.len(), 4);
        assert_eq!(files[0]["path"], "SOUL.md");
        assert_eq!(files[0]["sha256"], super::sha256_hex(SOUL));
        assert_eq!(files[0]["bytes"], SOUL.len());
        assert_eq!(files[3]["path"], "references/a.md");
    }
    #[tokio::test]
    async fn import_de_zip_armazenado_grava_nucleo_e_referencias() {
        let (state, fixture, _lease_dir) = agents_app_with_package(true).await;
        let zip = build_package_zip(&[
            ("SOUL.md", SOUL_IMPORT),
            ("MEMORY.md", MEMORY),
            ("SKILL.md", SKILL),
            ("references/b.md", REF_B),
        ]);
        let response = send_raw(
            state,
            Method::POST,
            "/api/v1/agents/tutor/package/import",
            &[
                ("x-calmon-session", SESSION),
                ("content-type", "application/zip"),
            ],
            zip,
        )
        .await;
        assert_eq!(response.status, StatusCode::CREATED);
        let json: Value = serde_json::from_slice(&response.bytes).unwrap();
        assert_eq!(json["imported"], true);
        assert_eq!(json["files"], 5);
        assert_eq!(json["agent"]["role"], "tutor");
        assert_eq!(json["soul_markdown"], SOUL_IMPORT);
        assert_eq!(json["skill_markdown"], SKILL);
        assert_eq!(json["references"].as_array().unwrap().len(), 1);
        assert_eq!(json["references"][0]["path"], "references/b.md");
        assert_eq!(json["references"][0]["title"], "Referência B");
        assert_eq!(json["readiness"]["hasSoul"], true);
        let repo = calmon_storage::AgentsRepository::writable(fixture.db.path()).unwrap();
        let core = repo.get_agent_core("ana", "tutor").unwrap();
        assert_eq!(core["soul_markdown"], SOUL_IMPORT);
        assert_eq!(core["blueprint_version"], 3);
        assert!(!core["customized_at"].is_null());
        let references = repo.list_references("ana", "tutor").unwrap();
        assert_eq!(references.len(), 1);
        assert_eq!(references[0].path, "references/b.md");
        assert_eq!(references[0].content_markdown, REF_B);
        assert!(references[0].content_hash.starts_with("sha256:"));
    }
    #[tokio::test]
    async fn import_de_zip_deflate_responde_erro_claro() {
        let (state, _fixture, _lease_dir) = agents_app_with_package(true).await;
        let response = send_raw(
            state,
            Method::POST,
            "/api/v1/agents/tutor/package/import",
            &[
                ("x-calmon-session", SESSION),
                ("content-type", "application/zip"),
            ],
            zip_cru("SOUL.md", b"comprimido", 8),
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        let json: Value = serde_json::from_slice(&response.bytes).unwrap();
        let detail = json["detail"].as_str().unwrap();
        assert!(detail.contains("deflate"), "{detail}");
        assert!(detail.contains("stored"), "{detail}");
    }
    #[tokio::test]
    async fn pacote_de_papel_inexistente_responde_404() {
        let (state, _fixture, _lease_dir) = agents_app_with_package(true).await;
        let zip = build_package_zip(&[("SOUL.md", SOUL_IMPORT)]);
        let import = send_raw(
            state.clone(),
            Method::POST,
            "/api/v1/agents/fantasma/package/import",
            &[
                ("x-calmon-session", SESSION),
                ("content-type", "application/zip"),
            ],
            zip,
        )
        .await;
        assert_eq!(import.status, StatusCode::NOT_FOUND);
        let json: Value = serde_json::from_slice(&import.bytes).unwrap();
        assert_eq!(json["detail"], "Especialista não encontrado.");
        assert_eq!(json["code"], "not_found");
        let export = send_raw(
            state,
            Method::GET,
            "/api/v1/agents/fantasma/package/export",
            &[("x-calmon-session", SESSION)],
            Vec::new(),
        )
        .await;
        assert_eq!(export.status, StatusCode::NOT_FOUND);
    }
    #[tokio::test]
    async fn import_de_corpo_invalido_responde_400() {
        let (state, _fixture, _lease_dir) = agents_app_with_package(true).await;
        let auth = [("x-calmon-session", SESSION)];
        let mut zip_headers = auth.to_vec();
        zip_headers.push(("content-type", "application/zip"));
        let not_zip = send_raw(
            state.clone(),
            Method::POST,
            "/api/v1/agents/tutor/package/import",
            &zip_headers,
            b"isto nao e um zip".to_vec(),
        )
        .await;
        assert_eq!(not_zip.status, StatusCode::BAD_REQUEST);
        let json: Value = serde_json::from_slice(&not_zip.bytes).unwrap();
        assert_eq!(json["detail"], "Arquivo .zip inválido ou corrompido.");
        let empty = send_raw(
            state.clone(),
            Method::POST,
            "/api/v1/agents/tutor/package/import",
            &zip_headers,
            Vec::new(),
        )
        .await;
        assert_eq!(empty.status, StatusCode::BAD_REQUEST);
        let json: Value = serde_json::from_slice(&empty.bytes).unwrap();
        assert_eq!(
            json["detail"],
            "Envie o pacote .zip no corpo da requisição."
        );
        let wrong_type = send_raw(
            state,
            Method::POST,
            "/api/v1/agents/tutor/package/import",
            &[
                ("x-calmon-session", SESSION),
                ("content-type", "text/plain"),
            ],
            build_package_zip(&[("SOUL.md", SOUL_IMPORT)]),
        )
        .await;
        assert_eq!(wrong_type.status, StatusCode::BAD_REQUEST);
    }
    #[tokio::test]
    async fn rotas_de_pacote_sem_sessao_respondem_401() {
        let (state, _fixture, _lease_dir) = agents_app_with_package(true).await;
        for (method, uri, content_type) in [
            (Method::GET, "/api/v1/agents/tutor/package/export", None),
            (
                Method::POST,
                "/api/v1/agents/tutor/package/import",
                Some("application/zip"),
            ),
        ] {
            let mut headers: Vec<(&str, &str)> = Vec::new();
            if let Some(content_type) = content_type {
                headers.push(("content-type", content_type));
            }
            let response = send_raw(state.clone(), method, uri, &headers, Vec::new()).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            let json: Value = serde_json::from_slice(&response.bytes).unwrap();
            assert_eq!(json["code"], "unauthorized", "{uri}");
        }
    }
    #[tokio::test]
    async fn import_sem_writer_responde_503() {
        let (state, _fixture, _lease_dir) = agents_app_with_package(false).await;
        let zip = build_package_zip(&[("SOUL.md", SOUL_IMPORT)]);
        let response = send_raw(
            state,
            Method::POST,
            "/api/v1/agents/tutor/package/import",
            &[
                ("x-calmon-session", SESSION),
                ("content-type", "application/zip"),
            ],
            zip,
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        let json: Value = serde_json::from_slice(&response.bytes).unwrap();
        assert_eq!(json["code"], "service_unavailable");
    }
    // ---- catálogo de agentes (novas rotas migradas) ----
    /// Grava um namespace direto no SQLite da fixture (como o boot do Node).
    fn seed_namespace(fixture: &Fixture, namespace: &str, value: &Value) {
        let repo = calmon_storage::AgentsRepository::writable(fixture.db.path()).unwrap();
        repo.save_namespace(namespace, value).unwrap();
    }
    /// Lê um namespace do SQLite da fixture.
    fn read_namespace(fixture: &Fixture, namespace: &str) -> Value {
        let repo = calmon_storage::AgentsRepository::read_only(fixture.db.path()).unwrap();
        repo.load_namespace::<Value>(namespace)
            .unwrap()
            .unwrap_or(Value::Null)
    }
    /// Namespaces exigidos pelas escritas do catálogo.
    fn seed_write_namespaces(fixture: &Fixture, skills: Value, versions: Value) {
        seed_namespace(fixture, "skills_list", &skills);
        seed_namespace(fixture, "agent_versions", &versions);
    }
    #[tokio::test]
    async fn get_agents_espelha_o_header_interno() {
        let (state, _fixture) = agents_app().await;
        let found = send(
            state.clone(),
            Method::GET,
            "/api/v1/agents",
            &with_auth(state_headers()),
            None,
        )
        .await;
        assert_eq!(found.status, StatusCode::OK);
        assert_eq!(found.json.as_array().unwrap().len(), 2);
        assert_eq!(found.json[0]["role"], "tutor");
        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/agents",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        // Sem header: cai para o snapshot do SQLite (1 agente semeado no fixture).
        assert_eq!(missing.status, StatusCode::OK);
        assert_eq!(missing.json.as_array().map(Vec::len), Some(1));
        assert_eq!(missing.json[0]["role"], "tutor");
        let invalid = send(
            state,
            Method::GET,
            "/api/v1/agents",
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
    async fn post_agents_cria_catalogo_habilidades_e_versao() {
        let (state, fixture, _lease_dir) = agents_app_with_writer().await;
        seed_write_namespaces(&fixture, serde_json::json!([]), serde_json::json!([]));
        let body = serde_json::json!({
            "proper_name": "Maria Teste",
            "name": "Maria Teste",
            "mission": "testar o catálogo",
            "installed_skills": ["Skill Nova"],
        });
        let response = send(
            state.clone(),
            Method::POST,
            "/api/v1/agents",
            &[("x-calmon-session", SESSION)],
            Some(body.clone()),
        )
        .await;
        assert_eq!(response.status, StatusCode::CREATED);
        assert_eq!(response.json["role"], "maria_teste");
        assert_eq!(response.json["handle"], "@mariateste");
        assert_eq!(response.json["proper_name"], "Maria Teste");
        assert_eq!(response.json["version"], 1);
        assert_eq!(response.json["is_custom"], true);
        assert_eq!(response.json["routing_policy"], "auto_hybrid");
        assert_eq!(response.json["autonomy_level"], "ask_approval");
        let agents = read_namespace(&fixture, "agents_list");
        assert_eq!(agents[0]["role"], "maria_teste");
        let skills = read_namespace(&fixture, "skills_list");
        let new_skill = skills
            .as_array()
            .unwrap()
            .iter()
            .find(|skill| skill["name"] == "Skill Nova")
            .expect("skill nova criada");
        assert_eq!(
            new_skill["assigned_agents"],
            serde_json::json!(["maria_teste"])
        );
        assert_eq!(new_skill["allowed_tools"], serde_json::json!(["read_file"]));
        let versions = read_namespace(&fixture, "agent_versions");
        assert_eq!(versions[0][0], "maria_teste");
        assert_eq!(versions[0][1][0]["version"], 1);
        assert_eq!(versions[0][1][0]["summary"], "Criação do especialista");
        assert_eq!(versions[0][1][0]["snapshot"]["proper_name"], "Maria Teste");
        // Papel repetido ganha o sufixo de 4 caracteres do Date.now() em base 36.
        let second = send(
            state.clone(),
            Method::POST,
            "/api/v1/agents",
            &[("x-calmon-session", SESSION)],
            Some(body),
        )
        .await;
        assert_eq!(second.status, StatusCode::CREATED);
        let second_role = second.json["role"].as_str().unwrap();
        assert!(second_role.starts_with("maria_teste_"), "{second_role}");
        assert_eq!(second_role.len(), "maria_teste_".len() + 4);
        // Campos de autonomia/roteamento e template do corpo.
        let custom = send(
            state,
            Method::POST,
            "/api/v1/agents",
            &[("x-calmon-session", SESSION)],
            Some(serde_json::json!({
                "name": "Agente X",
                "routing_policy": "local_only",
                "autonomy_level": "read_only",
                "is_read_only": false,
                "template_id": "pack:1",
                "change_summary": "Criação manual",
            })),
        )
        .await;
        assert_eq!(custom.status, StatusCode::CREATED);
        assert_eq!(custom.json["routing_policy"], "local_only");
        assert_eq!(custom.json["autonomy_level"], "read_only");
        assert_eq!(custom.json["is_read_only"], true);
        assert_eq!(custom.json["template_id"], "pack:1");
        let versions = read_namespace(&fixture, "agent_versions");
        assert_eq!(versions[2][1][0]["summary"], "Criação manual");
    }
    #[tokio::test]
    async fn post_agents_valida_nome() {
        let (state, fixture, _lease_dir) = agents_app_with_writer().await;
        seed_write_namespaces(&fixture, serde_json::json!([]), serde_json::json!([]));
        for body in [
            serde_json::json!({}),
            serde_json::json!({ "name": "x" }),
            serde_json::json!({ "proper_name": "  " }),
        ] {
            let response = send(
                state.clone(),
                Method::POST,
                "/api/v1/agents",
                &[("x-calmon-session", SESSION)],
                Some(body),
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST);
            assert_eq!(
                response.json,
                serde_json::json!({
                    "detail": "Informe um nome válido para o especialista.",
                    "code": "api_error",
                })
            );
        }
    }
    #[tokio::test]
    async fn put_agent_skills_vincula_e_desvincula() {
        let (state, fixture, _lease_dir) = agents_app_with_writer().await;
        seed_write_namespaces(
            &fixture,
            serde_json::json!([
                {"id":"sk1","name":"Habilidade 1","assigned_agents":[],"allowed_tools":["read_file"],"updated_at":"t0"},
                {"id":"sk2","name":"Habilidade 2","assigned_agents":["tutor"],"allowed_tools":["run_tests"],"updated_at":"t0"}
            ]),
            serde_json::json!([]),
        );
        let response = send(
            state.clone(),
            Method::PUT,
            "/api/v1/agents/tutor/skills",
            &[("x-calmon-session", SESSION)],
            Some(serde_json::json!({ "skill_ids": ["sk1", "sk1"] })),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.json["agent"]["installed_skills"],
            serde_json::json!(["Habilidade 1"])
        );
        assert_eq!(
            response.json["agent"]["allowed_tools"],
            serde_json::json!(["read_file"])
        );
        assert_eq!(response.json["agent"]["version"], 2);
        assert_eq!(
            response.json["attached_skill_ids"],
            serde_json::json!(["sk1"])
        );
        let skills = read_namespace(&fixture, "skills_list");
        assert_eq!(skills[0]["assigned_agents"], serde_json::json!(["tutor"]));
        assert_ne!(skills[0]["updated_at"], "t0");
        assert_eq!(skills[1]["assigned_agents"], serde_json::json!([]));
        let versions = read_namespace(&fixture, "agent_versions");
        assert_eq!(versions[0][0], "tutor");
        assert_eq!(
            versions[0][1][0]["summary"],
            "Habilidades atualizadas (1 vinculadas)"
        );
        let missing = send(
            state,
            Method::PUT,
            "/api/v1/agents/fantasma/skills",
            &[("x-calmon-session", SESSION)],
            Some(serde_json::json!({ "skill_ids": [] })),
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.json["detail"], "Especialista não encontrado.");
    }
    #[tokio::test]
    async fn delete_agent_remove_catalogo_versoes_e_vinculos() {
        let (state, fixture, _lease_dir) = agents_app_with_writer().await;
        seed_namespace(
            &fixture,
            "agents_list",
            &serde_json::json!([
                {"role":"tutor","name":"Tutor","proper_name":"Tutor"},
                {"role":"outro","name":"Outro"}
            ]),
        );
        seed_write_namespaces(
            &fixture,
            serde_json::json!([
                {"id":"sk1","name":"H1","assigned_agents":["tutor","outro"],"updated_at":"t0"}
            ]),
            serde_json::json!([["tutor", [{"version":1}]]]),
        );
        let response = send(
            state.clone(),
            Method::DELETE,
            "/api/v1/agents/tutor",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.json,
            serde_json::json!({"deleted": true, "role": "tutor", "name": "Tutor"})
        );
        let agents = read_namespace(&fixture, "agents_list");
        assert_eq!(agents.as_array().unwrap().len(), 1);
        assert_eq!(agents[0]["role"], "outro");
        let versions = read_namespace(&fixture, "agent_versions");
        assert_eq!(versions, serde_json::json!([]));
        let skills = read_namespace(&fixture, "skills_list");
        assert_eq!(skills[0]["assigned_agents"], serde_json::json!(["outro"]));
        assert_ne!(skills[0]["updated_at"], "t0");
        let missing = send(
            state.clone(),
            Method::DELETE,
            "/api/v1/agents/nao-existe",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.json["detail"], "Especialista não encontrado.");
        seed_namespace(
            &fixture,
            "agents_list",
            &serde_json::json!([{"role":"calmon_master","name":"Maestro"}]),
        );
        let protected = send(
            state,
            Method::DELETE,
            "/api/v1/agents/calmon_master",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(protected.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            protected.json["detail"],
            "O Maestro Orquestrador principal não pode ser desinstalado, pois coordena o hub."
        );
    }
    #[tokio::test]
    async fn rollback_restaura_snapshot_e_registra_versao() {
        let (state, fixture, _lease_dir) = agents_app_with_writer().await;
        seed_namespace(
            &fixture,
            "agents_list",
            &serde_json::json!([
                {"role":"tutor","name":"Tutor","proper_name":"Tutor","version":3,
                 "preferred_model":"m3","mascot":{"id":"x"},"delegation_targets":[],"allowed_tools":[]}
            ]),
        );
        seed_write_namespaces(
            &fixture,
            serde_json::json!([]),
            serde_json::json!([
                ["tutor", [
                    {"version":3,"saved_at":"t3","summary":"v3","snapshot":{"name":"Tutor","preferred_model":"m3"}},
                    {"version":2,"saved_at":"t2","summary":"v2","snapshot":{"name":"Tutor antigo","preferred_model":"m2"}}
                ]]
            ]),
        );
        // `Number("2")` do body chega a 2, como no JS.
        let response = send(
            state.clone(),
            Method::POST,
            "/api/v1/agents/tutor/rollback",
            &[("x-calmon-session", SESSION)],
            Some(serde_json::json!({ "version": "2" })),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["name"], "Tutor antigo");
        assert_eq!(response.json["preferred_model"], "m2");
        assert_eq!(response.json["role"], "tutor");
        assert_eq!(response.json["version"], 4);
        assert!(response.json["updated_at"].is_string());
        let agents = read_namespace(&fixture, "agents_list");
        assert_eq!(agents[0]["name"], "Tutor antigo");
        let versions = read_namespace(&fixture, "agent_versions");
        assert_eq!(versions[0][1][0]["version"], 4);
        assert_eq!(versions[0][1][0]["summary"], "Rollback para v2");
        let missing_version = send(
            state.clone(),
            Method::POST,
            "/api/v1/agents/tutor/rollback",
            &[("x-calmon-session", SESSION)],
            Some(serde_json::json!({ "version": 99 })),
        )
        .await;
        assert_eq!(missing_version.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing_version.json["detail"],
            "Versão solicitada não encontrada no histórico."
        );
        let missing_agent = send(
            state,
            Method::POST,
            "/api/v1/agents/fantasma/rollback",
            &[("x-calmon-session", SESSION)],
            Some(serde_json::json!({ "version": 1 })),
        )
        .await;
        assert_eq!(missing_agent.status, StatusCode::NOT_FOUND);
        assert_eq!(missing_agent.json["detail"], "Especialista não encontrado.");
    }
    #[tokio::test]
    async fn rotas_novas_do_catalogo_sem_sessao_respondem_401() {
        let (state, _fixture) = agents_app().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/agents"),
            (Method::POST, "/api/v1/agents"),
            (Method::PUT, "/api/v1/agents/tutor/skills"),
            (Method::DELETE, "/api/v1/agents/tutor"),
            (Method::POST, "/api/v1/agents/tutor/rollback"),
        ] {
            let response = send(state.clone(), method, uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized", "{uri}");
        }
    }
    #[tokio::test]
    async fn escritas_do_catalogo_sem_writer_respondem_503() {
        let (state, _fixture) = agents_app().await;
        for (method, uri, body) in [
            (
                Method::POST,
                "/api/v1/agents",
                Some(serde_json::json!({ "name": "Valido" })),
            ),
            (
                Method::PUT,
                "/api/v1/agents/tutor/skills",
                Some(serde_json::json!({ "skill_ids": [] })),
            ),
            (Method::DELETE, "/api/v1/agents/tutor", None),
            (
                Method::POST,
                "/api/v1/agents/tutor/rollback",
                Some(serde_json::json!({ "version": 1 })),
            ),
        ] {
            let response = send(
                state.clone(),
                method,
                uri,
                &[("x-calmon-session", SESSION)],
                body,
            )
            .await;
            assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE, "{uri}");
            assert_eq!(response.json["code"], "service_unavailable", "{uri}");
        }
    }
    #[test]
    fn seed_agent_blueprints_instala_44_e_e_idempotente() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("brain.db");
        let backups_dir = dir.path().join("backups");
        calmon_storage::migrate_product_database_at_path(&db_path, &backups_dir, 1)
            .expect("migrar banco temporário");
        let blueprints = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../..")
            .join("agent-blueprints");
        let blueprints = std::fs::canonicalize(blueprints).unwrap();
        let added = seed_agent_blueprints_from(&db_path, &blueprints).unwrap();
        assert_eq!(added, 44);
        let repo = AgentsRepository::read_only(&db_path).unwrap();
        let agents: Vec<Value> = repo.load_namespace(AGENTS_LIST_NAMESPACE).unwrap().unwrap();
        assert_eq!(agents.len(), 44);
        let nyx = agents
            .iter()
            .find(|agent| agent["role"] == "ai_security_red_team")
            .unwrap();
        assert_eq!(nyx["category"], "seguranca");
        assert!(!repo
            .get_agent_core("admin", "sentinel_security")
            .unwrap()
            .is_null());
        drop(repo);
        assert_eq!(
            seed_agent_blueprints_from(&db_path, &blueprints).unwrap(),
            0
        );
        let repo = AgentsRepository::read_only(&db_path).unwrap();
        let agents: Vec<Value> = repo.load_namespace(AGENTS_LIST_NAMESPACE).unwrap().unwrap();
        assert_eq!(agents.len(), 44);
    }

    #[tokio::test]
    async fn rotas_adiadas_continuam_fora_do_axum() {
        let (state, _fixture, _lease_dir) = agents_app_with_writer().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/agents/tutor/core"),
            (Method::PUT, "/api/v1/agents/tutor/core"),
        ] {
            let response = send(
                state.clone(),
                method,
                uri,
                &[("x-calmon-session", SESSION)],
                None,
            )
            .await;
            // 404 (rota ausente) ou 405 (caminho existe só com GET): os dois
            // significam "não migrada", como no contrato do Node.
            assert!(
                matches!(
                    response.status,
                    StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED
                ),
                "{uri}: veio {}",
                response.status
            );
        }
        // `GET /agents/cores` casa com `:role` (adiada): 404 de agente.
        let cores = send(
            state,
            Method::GET,
            "/api/v1/agents/cores",
            &with_auth(state_headers()),
            None,
        )
        .await;
        assert_eq!(cores.status, StatusCode::NOT_FOUND);
        assert_eq!(cores.json["detail"], "Especialista não encontrado.");
    }
}
