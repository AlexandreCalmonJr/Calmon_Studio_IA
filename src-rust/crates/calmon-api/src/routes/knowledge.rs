//! Domínio `knowledge` (server/routes/knowledgeRouter.ts) — Lote G da Fase 4.
//!
//! ## Enumeração das 17 rotas
//!
//! | # | Rota | Auth | Estado / banco | Situação |
//! |---|---|---|---|---|
//! | 1 | `GET /knowledge/documents` | `requireAuth` | lê `knowledge_docs` | **migrada** |
//! | 2 | `POST /knowledge/index-text` | `requireAuth` | grava `knowledge_docs` + espelho | **migrada sob flag** |
//! | 3 | `POST /knowledge/upload` | `requireAuth` | multipart/binário (5 MB) + grava | adiada (multipart) |
//! | 4 | `POST /knowledge/index-folder` | `requireAuth` | disco do processo + path guard + grava | adiada (disco do Node) |
//! | 5 | `POST /knowledge/search` | `requireAuth` | só lê `knowledge_docs` | **migrada** |
//! | 6 | `DELETE /knowledge/documents/:name` | `requireAuth` | grava `knowledge_docs` + espelho | **migrada sob flag** |
//! | 7 | `GET /brain/memories` | `requireAuth` | lê `brain_memories` + `security_flags` | **migrada** |
//! | 8 | `POST /brain/memories` | `requireAuth` | grava `brain_memories` (300) | **migrada sob flag** |
//! | 9 | `POST /brain/distill` | `requireAuth` | destilação pura + grava | **migrada sob flag** |
//! | 10 | `PUT /brain/memories/:id` | `requireAuth` | grava `brain_memories` | **migrada sob flag** |
//! | 11 | `DELETE /brain/memories/:id` | `requireAuth` | grava `brain_memories` | **migrada sob flag** |
//! | 12 | `PUT /brain/settings` | `requireAuth` | grava `security_flags` | **migrada sob flag** |
//! | 13 | `GET /assistants/federation` | `requireAuth` | lê peers/mensagens/assets/perfis do Node | **migrada** |
//! | 14 | `PUT /assistants/peers/:id` | `requireAuth` | muta só memória do Node | adiada (estado do Node) |
//! | 15 | `POST /assistants/relay` | `requireAuth` | muta memória + WS | adiada (estado do Node) |
//! | 16 | `POST /assistants/share-asset` | `requireAuth` | muta memória + WS | adiada (estado do Node) |
//! | 17 | `POST /assistants/shared-assets/:id/accept` | `requireAuth` | muta memória + WS | adiada (estado do Node) |
//!
//! Leituras rodam direto na conexão READ-ONLY (`app_state_snapshots`), sem
//! headers de estado, exceto `federation` (estado só em memória do Node, via
//! headers internos). As escritas existem só com `CALMON_RUST_WRITES`
//! contendo `knowledge`; cada uma adquire o lease, verifica o epoch, abre a
//! conexão gravável, executa em `BEGIN IMMEDIATE`, fecha e libera. Sem a flag,
//! o Express atende como hoje e o Axum não expõe as rotas.

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use calmon_contracts::{BrainMemoriesResponse, BrainMemoryCounts, BrainSettingsResponse, FederationResponse};
use calmon_storage::{
    js_number, js_string, js_truthy, parse_namespace_array, search_brain_memories,
    KnowledgeRepository, MemoryOwner, MemorySearchOptions, Param, ReadOnlyDb, StorageError,
    BRAIN_MEMORIES_NAMESPACE, LOAD_STATE_SQL, SECURITY_FLAGS_NAMESPACE,
};
use serde::Deserialize;
use serde_json::{Map, Value};
use sqlx::Row;

use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session, SessionUser};
use crate::error::ApiError;
use crate::state::AppState;
use axum::extract::Extension;

/// Estado de assistentes/mensagens/transferências (só memória do Node).
const FEDERATION_PEERS_HEADER: &str = "x-calmon-federation-peers";
const FEDERATION_MESSAGES_HEADER: &str = "x-calmon-federation-messages";
const SHARED_ASSETS_HEADER: &str = "x-calmon-shared-assets";
const USER_PROFILES_HEADER: &str = "x-calmon-user-profiles";
const HOUSEHOLD_MEMORIES_HEADER: &str = "x-calmon-household-memories";
/// Flags de segurança que o Node continua dono (o Axum só grava o snapshot).
const SECURITY_FLAGS_HEADER: &str = "x-calmon-security-flags";

pub const MAX_FEDERATION_PEERS_HEADER_BYTES: usize = 8_192;
pub const MAX_FEDERATION_MESSAGES_HEADER_BYTES: usize = 12_288;
pub const MAX_SHARED_ASSETS_HEADER_BYTES: usize = 12_288;
pub const MAX_USER_PROFILES_HEADER_BYTES: usize = 8_192;
pub const MAX_SECURITY_FLAGS_HEADER_BYTES: usize = 4_096;

pub fn router(state: AppState) -> Router<AppState> {
    // As 7 rotas de escrita só existem com o escritor habilitado
    // (`CALMON_RUST_WRITES` contendo `knowledge`).
    let writes_enabled = state.knowledge_writer.is_some();
    let mut session_routes = Router::new()
        .route("/api/v1/knowledge/documents", get(list_documents))
        .route("/api/v1/knowledge/search", post(search_documents))
        .route("/api/v1/brain/memories", get(list_memories))
        .route("/api/v1/assistants/federation", get(federation));
    if writes_enabled {
        session_routes = session_routes
            .route("/api/v1/knowledge/index-text", post(index_text))
            .route("/api/v1/knowledge/documents/{name}", delete(delete_document))
            .route("/api/v1/brain/memories", post(create_memory))
            .route("/api/v1/brain/distill", post(distill_memory))
            .route(
                "/api/v1/brain/memories/{id}",
                put(update_memory).delete(delete_memory),
            )
            .route("/api/v1/brain/settings", put(update_settings));
    }
    let session_routes = session_routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    Router::new().merge(session_routes)
}

/// Erro local: as rotas `knowledge` do Express respondem `{detail, code}` sem
/// `error` nos 400/404 de handler; o envelope padrão [`ApiError`] cobre 401,
/// 403 e as falhas internas de header/lease/SQLite.
enum KnowledgeError {
    Api(ApiError),
    Custom {
        status: StatusCode,
        detail: String,
        code: &'static str,
    },
}

impl KnowledgeError {
    fn custom(status: StatusCode, detail: impl Into<String>, code: &'static str) -> Self {
        Self::Custom {
            status,
            detail: detail.into(),
            code,
        }
    }
}

impl From<ApiError> for KnowledgeError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl axum::response::IntoResponse for KnowledgeError {
    fn into_response(self) -> axum::response::Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Custom {
                status,
                detail,
                code,
            } => (
                status,
                Json(calmon_contracts::DetailCodeError {
                    detail,
                    code: code.to_owned(),
                }),
            )
                .into_response(),
        }
    }
}

fn storage(state: &AppState) -> Result<&ReadOnlyDb, KnowledgeError> {
    state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para knowledge.").into()
    })
}

fn storage_error(err: StorageError) -> KnowledgeError {
    tracing::warn!(error = %err, "falha ao consultar knowledge no SQLite");
    ApiError::internal("Falha ao consultar os dados do conhecimento.").into()
}

fn row_error(err: sqlx::Error) -> KnowledgeError {
    tracing::warn!(error = %err, "falha ao ler estado de knowledge no SQLite");
    ApiError::internal("Falha ao ler os dados do conhecimento.").into()
}

async fn load_namespace_raw(
    storage: &ReadOnlyDb,
    namespace: &str,
) -> Result<Option<String>, KnowledgeError> {
    let row = storage
        .fetch_optional(LOAD_STATE_SQL, &[Param::Text(namespace.to_owned())])
        .await
        .map_err(storage_error)?;
    match row {
        Some(row) => Ok(row.try_get("payload_json").map_err(row_error)?),
        None => Ok(None),
    }
}

async fn load_namespace_array(
    storage: &ReadOnlyDb,
    namespace: &str,
) -> Result<Vec<Value>, KnowledgeError> {
    let raw = load_namespace_raw(storage, namespace).await?;
    Ok(parse_namespace_array(raw.as_deref()))
}

async fn load_namespace_value(
    storage: &ReadOnlyDb,
    namespace: &str,
) -> Result<Option<Value>, KnowledgeError> {
    let raw = load_namespace_raw(storage, namespace).await?;
    Ok(raw.and_then(|raw| serde_json::from_str(&raw).ok()))
}

/// Relógio do SQLite no mesmo formato de `nowIso()` (ISO-8601 UTC com ms).
async fn storage_now(state: &AppState) -> Result<String, KnowledgeError> {
    let storage = storage(state)?;
    let row = storage
        .fetch_optional(
            "SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS now",
            &[],
        )
        .await
        .map_err(storage_error)?;
    Ok(row
        .and_then(|row| row.try_get::<String, _>("now").ok())
        .unwrap_or_default())
}

// ------------------------------------------------------------------- leituras

/// 1. `GET /knowledge/documents`: devolve a lista persistida do Node.
async fn list_documents(
    State(state): State<AppState>,
) -> Result<Json<Vec<Value>>, KnowledgeError> {
    let storage = storage(&state)?;
    Ok(Json(load_namespace_array(storage, calmon_storage::KNOWLEDGE_DOCS_NAMESPACE).await?))
}

/// 5. `POST /knowledge/search`: filtra/corta/mapeia em memória, sem escrever.
async fn search_documents(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Vec<Value>>, KnowledgeError> {
    let storage = storage(&state)?;
    let docs = load_namespace_array(storage, calmon_storage::KNOWLEDGE_DOCS_NAMESPACE).await?;
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let query = match body.get("query") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => String::new(),
    }
    .to_lowercase();

    let results = calmon_storage::search_knowledge_documents(
        &docs,
        &query,
        search_limit(&body),
    );
    Ok(Json(results))
}

/// `Math.max(1, Math.min(50, Number(req.body?.limit || 10)))` seguido do
/// `slice(0, limit)`: NaN vira 0 e frações são truncadas (ToIntegerOrInfinity).
fn search_limit(body: &Value) -> usize {
    let raw = match body.get("limit") {
        Some(value) if js_truthy(value) => value.clone(),
        _ => Value::from(10),
    };
    let number = js_number(&raw);
    if number.is_nan() {
        return 0;
    }
    let clamped = 1.0_f64.max(50.0_f64.min(number));
    clamped.trunc().clamp(0.0, 9_007_199_254_740_992.0) as usize
}

#[derive(Debug, Default, Deserialize)]
struct MemoriesQuery {
    #[serde(default)]
    q: Option<String>,
    #[serde(default)]
    layer: Option<String>,
    #[serde(default)]
    agent_role: Option<String>,
    #[serde(default)]
    pinned_only: Option<String>,
}

/// 7. `GET /brain/memories`: busca semântica determinística sobre o snapshot.
async fn list_memories(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Query(query): Query<MemoriesQuery>,
) -> Result<Json<BrainMemoriesResponse>, KnowledgeError> {
    let storage = storage(&state)?;
    let memories = load_namespace_array(storage, BRAIN_MEMORIES_NAMESPACE).await?;
    let flags = load_namespace_value(storage, SECURITY_FLAGS_NAMESPACE).await?;
    let auto_distill_enabled = flags
        .as_ref()
        .and_then(|flags| flags.get("brainAutoDistill"))
        .and_then(Value::as_bool)
        .unwrap_or(true);

    let all = search_brain_memories(
        &memories,
        "",
        &MemorySearchOptions {
            username: Some(session.username.clone()),
            limit: Some(200),
            ..Default::default()
        },
    );
    let memory_of = |hit: &Value| hit.get("memory").cloned().unwrap_or(Value::Null);
    let counts = BrainMemoryCounts {
        total: all.len(),
        private: all.iter().filter(|hit| memory_of(hit)["layer"] == "private").count(),
        agent: all.iter().filter(|hit| memory_of(hit)["layer"] == "agent").count(),
        household: all.iter().filter(|hit| memory_of(hit)["layer"] == "household").count(),
        pinned: all.iter().filter(|hit| js_truthy(&memory_of(hit)["pinned"])).count(),
    };

    let memories = search_brain_memories(
        &memories,
        query.q.as_deref().unwrap_or(""),
        &MemorySearchOptions {
            layer: query.layer.clone(),
            agent_role: query.agent_role.clone(),
            username: Some(session.username),
            pinned_only: query.pinned_only.as_deref() == Some("true"),
            limit: Some(60),
        },
    );
    Ok(Json(BrainMemoriesResponse {
        memories,
        counts,
        auto_distill_enabled,
    }))
}

/// 13. `GET /assistants/federation`: estado em memória do Node via headers.
async fn federation(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
) -> Result<Json<FederationResponse>, KnowledgeError> {
    let peers: Vec<Value> = json_array_header(
        &headers,
        FEDERATION_PEERS_HEADER,
        MAX_FEDERATION_PEERS_HEADER_BYTES,
        "invalid_federation_peers_header",
    )?;
    let messages: Vec<Value> = json_array_header(
        &headers,
        FEDERATION_MESSAGES_HEADER,
        MAX_FEDERATION_MESSAGES_HEADER_BYTES,
        "invalid_federation_messages_header",
    )?;
    let shared_assets: Vec<Value> = json_array_header(
        &headers,
        SHARED_ASSETS_HEADER,
        MAX_SHARED_ASSETS_HEADER_BYTES,
        "invalid_shared_assets_header",
    )?;
    let profiles: Vec<Value> = json_array_header(
        &headers,
        USER_PROFILES_HEADER,
        MAX_USER_PROFILES_HEADER_BYTES,
        "invalid_user_profiles_header",
    )?;
    let household_raw = required_header(
        &headers,
        HOUSEHOLD_MEMORIES_HEADER,
        32,
        "invalid_household_memories_header",
    )?;
    let household_memories_count: usize = household_raw.trim().parse().map_err(|_| {
        ApiError::bad_request(
            "invalid_household_memories_header",
            format!("Header {HOUSEHOLD_MEMORIES_HEADER} deve ser um inteiro."),
        )
    })?;

    let local_name = profiles
        .iter()
        .find(|entry| entry.get(0).and_then(Value::as_str) == Some(session.username.as_str()))
        .and_then(|entry| entry.get(1))
        .and_then(|profile| profile.get("assistantName"))
        .filter(|value| js_truthy(value))
        .map(js_string)
        .unwrap_or_else(|| "Calmon IA".to_owned());

    let now = storage_now(&state).await?;
    let peers = peers
        .into_iter()
        .map(|peer| {
            if peer.get("id").and_then(Value::as_str) != Some("peer-principal") {
                return peer;
            }
            let mut map = peer.as_object().cloned().unwrap_or_default();
            map.insert("assistant_name".to_owned(), Value::String(local_name.clone()));
            map.insert("last_seen_at".to_owned(), Value::String(now.clone()));
            Value::Object(map)
        })
        .collect();

    Ok(Json(FederationResponse {
        peers,
        messages,
        shared_assets,
        household_memories_count,
    }))
}

fn required_header<'a>(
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

fn json_array_header(
    headers: &HeaderMap,
    name: &str,
    max_bytes: usize,
    invalid_code: &'static str,
) -> Result<Vec<Value>, ApiError> {
    let raw = required_header(headers, name, max_bytes, invalid_code)?;
    match serde_json::from_str::<Value>(raw) {
        Ok(Value::Array(items)) => Ok(items),
        _ => Err(ApiError::bad_request(
            invalid_code,
            format!("Header {name} deve ser o JSON de uma lista."),
        )),
    }
}

// -------------------------------------------------------------------- escrita

/// Executa uma operação de escrita sob lease (`spawn_blocking`: rusqlite é
/// síncrono e a espera pelo lease não pode bloquear o runtime).
async fn run_knowledge_write<T, F>(state: &AppState, op: F) -> Result<T, KnowledgeError>
where
    T: Send + 'static,
    F: FnOnce(&KnowledgeRepository) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.knowledge_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de knowledge não configurado (CALMON_RUST_WRITES=knowledge).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = KnowledgeRepository::writable(db_path)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| {
        ApiError::internal(format!("Tarefa de escrita de knowledge falhou: {err}"))
    })?
    .map_err(|err| KnowledgeError::Api(err.into_api_error(domain)))
}

fn body_value(body: Option<Json<Value>>) -> Value {
    body.map(|Json(value)| value).unwrap_or(Value::Null)
}

fn body_string_or(body: &Value, key: &str, fallback: &str) -> String {
    match body.get(key) {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}

/// 2. `POST /knowledge/index-text` sob lease (201).
async fn index_text(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), KnowledgeError> {
    let body = body_value(body);
    let created = run_knowledge_write(&state, move |repo| {
        let now = repo.now_iso()?;
        let doc = repo.build_indexed_document(&body, &now);
        repo.index_document(&doc, &now)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(created)))
}

/// 6. `DELETE /knowledge/documents/:name` sob lease (sempre 200).
async fn delete_document(
    State(state): State<AppState>,
    Path(name): Path<String>,
) -> Result<Json<Value>, KnowledgeError> {
    run_knowledge_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.delete_document(&name, &now)
    })
    .await?;
    Ok(Json(serde_json::json!({ "deleted": true })))
}

/// 8. `POST /brain/memories` sob lease (201; 400 antes do lease).
async fn create_memory(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), KnowledgeError> {
    let body = body_value(body);
    let title = body_string_or(&body, "title", "").trim().to_owned();
    let content = body_string_or(&body, "content", "").trim().to_owned();
    if title.is_empty() || content.is_empty() {
        return Err(KnowledgeError::custom(
            StatusCode::BAD_REQUEST,
            "Título e conteúdo são obrigatórios para salvar no Cérebro.",
            "api_error",
        ));
    }
    let username = session.username;
    let display_name = session.display_name;
    let created = run_knowledge_write(&state, move |repo| {
        let now = repo.now_iso()?;
        let id = format!("mem_{}", repo.random_hex(5)?);
        let memory = repo.build_manual_memory(
            &body,
            &MemoryOwner {
                username: &username,
                display_name: &display_name,
            },
            &id,
            &now,
        );
        repo.create_memory(&memory, &now)?;
        Ok(memory)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(created)))
}

/// 9. `POST /brain/distill` sob lease (201; 400 antes do lease).
async fn distill_memory(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), KnowledgeError> {
    let body = body_value(body);
    let prompt = body_string_or(&body, "prompt", "").trim().to_owned();
    let answer = body_string_or(&body, "answer", "").trim().to_owned();
    if prompt.is_empty() && answer.is_empty() {
        return Err(KnowledgeError::custom(
            StatusCode::BAD_REQUEST,
            "Conteúdo insuficiente para destilar.",
            "api_error",
        ));
    }
    let username = session.username;
    let display_name = session.display_name;
    let created = run_knowledge_write(&state, move |repo| {
        let now = repo.now_iso()?;
        let id = format!("mem_{}", repo.random_hex(5)?);
        let memory = repo.build_distilled_memory(
            &body,
            &MemoryOwner {
                username: &username,
                display_name: &display_name,
            },
            &id,
            &now,
        );
        repo.create_memory(&memory, &now)?;
        Ok(memory)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(created)))
}

/// 10. `PUT /brain/memories/:id` sob lease (404 quando não é do usuário).
async fn update_memory(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, KnowledgeError> {
    let body = body_value(body);
    let username = session.username;
    let updated = run_knowledge_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.update_memory(&id, &username, &body, &now)
    })
    .await?;
    match updated {
        Some(memory) => Ok(Json(memory)),
        None => Err(memory_not_found()),
    }
}

/// 11. `DELETE /brain/memories/:id` sob lease (404 quando não é do usuário).
async fn delete_memory(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, KnowledgeError> {
    let username = session.username;
    let deleted = run_knowledge_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.delete_memory(&id, &username, &now)
    })
    .await?;
    if !deleted {
        return Err(memory_not_found());
    }
    Ok(Json(serde_json::json!({ "deleted": true })))
}

fn memory_not_found() -> KnowledgeError {
    KnowledgeError::custom(StatusCode::NOT_FOUND, "Memória não encontrada.", "not_found")
}

/// 12. `PUT /brain/settings` sob lease (flags do Node via header interno).
async fn update_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<BrainSettingsResponse>, KnowledgeError> {
    let raw = required_header(
        &headers,
        SECURITY_FLAGS_HEADER,
        MAX_SECURITY_FLAGS_HEADER_BYTES,
        "invalid_security_flags_header",
    )?;
    let incoming: Value = serde_json::from_str(raw).map_err(|_| {
        ApiError::bad_request(
            "invalid_security_flags_header",
            format!("Header {SECURITY_FLAGS_HEADER} deve ser o JSON das flags de segurança."),
        )
    })?;
    let auto_distill_enabled = body_value(body)
        .get("auto_distill_enabled")
        .map(js_truthy)
        .unwrap_or(false);
    let flags = security_flags_payload(&incoming, auto_distill_enabled);

    run_knowledge_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.save_settings(&flags, &now)
    })
    .await?;
    Ok(Json(BrainSettingsResponse {
        auto_distill_enabled,
    }))
}

/// Mesma ordem do objeto literal de `knowledgeRouter.ts` em `persistStateNamespace`.
fn security_flags_payload(incoming: &Value, auto_distill_enabled: bool) -> Value {
    let boolean = |key: &str| incoming.get(key).cloned().unwrap_or(Value::Bool(false));
    let mut map = Map::new();
    map.insert("networkIsolated".to_owned(), boolean("networkIsolated"));
    map.insert("killSwitchActive".to_owned(), boolean("killSwitchActive"));
    map.insert("vaultLocked".to_owned(), boolean("vaultLocked"));
    map.insert("piiShieldEnabled".to_owned(), boolean("piiShieldEnabled"));
    map.insert(
        "quarantinedAgents".to_owned(),
        incoming
            .get("quarantinedAgents")
            .cloned()
            .unwrap_or(Value::Array(Vec::new())),
    );
    map.insert("onboardingCompleted".to_owned(), boolean("onboardingCompleted"));
    map.insert("brainAutoDistill".to_owned(), Value::Bool(auto_distill_enabled));
    Value::Object(map)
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
        "CREATE TABLE app_state_snapshots (
            namespace TEXT PRIMARY KEY,
            payload_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )",
        "CREATE TABLE knowledge_documents (
            name TEXT PRIMARY KEY,
            category TEXT NOT NULL DEFAULT 'geral',
            file_type TEXT NOT NULL DEFAULT 'md',
            content TEXT NOT NULL,
            chunks INTEGER NOT NULL DEFAULT 1,
            size_bytes INTEGER NOT NULL DEFAULT 0,
            indexed_at TEXT NOT NULL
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
        let body = String::from_utf8(body.to_vec()).unwrap();
        let json = serde_json::from_str(&body).unwrap_or(Value::Null);
        Response { status, json }
    }

    async fn seed_namespace(builder: &FixtureBuilder, namespace: &str, payload: &Value) {
        sqlx::query(
            "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
             VALUES (?1, ?2, '2026-01-01T00:00:00.000Z')",
        )
        .bind(namespace)
        .bind(payload.to_string())
        .execute(builder.pool())
        .await
        .unwrap();
    }

    async fn knowledge_app() -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        for statement in BASE_DDL {
            sqlx::query(statement).execute(builder.pool()).await.unwrap();
        }
        let docs = json!([
            {"name":"arquitetura.md","category":"projeto","chunks":2,"size_bytes":10,"file_type":"md","indexed_at":"2026-01-01T00:00:00.000Z","content":"orquestração multiagente"},
            {"name":"politica.md","category":"qa_guideline","chunks":1,"size_bytes":5,"file_type":"md","indexed_at":"2026-01-02T00:00:00.000Z","content":"aprovação humana"}
        ]);
        seed_namespace(&builder, "knowledge_docs", &docs).await;
        let memories = json!([
            {"id":"m1","title":"Receita","content":"farinha","layer":"private","owner_user_id":"ana","tags":["casa"],"pinned":true,"updated_at":"2026-01-01T00:00:00.000Z"},
            {"id":"m2","title":"Pão da casa","content":"polvilho","layer":"household","owner_user_id":"maria","tags":[],"pinned":false,"updated_at":"2026-01-02T00:00:00.000Z"},
            {"id":"m3","title":"Segredo","content":"pão","layer":"private","owner_user_id":"beto","tags":[],"pinned":false,"updated_at":"2026-01-03T00:00:00.000Z"}
        ]);
        seed_namespace(&builder, "brain_memories", &memories).await;
        seed_namespace(&builder, "security_flags", &json!({"brainAutoDistill": false})).await;
        let fixture = builder.finish().await;
        (AppState::new("4.2.1").with_storage(fixture.db.clone()), fixture)
    }

    fn knowledge_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (std::sync::Arc<crate::writer::DomainWriter>, tempfile::TempDir) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "knowledge",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }

    #[tokio::test]
    async fn leituras_sem_sessao_respondem_401() {
        let (state, _fixture) = knowledge_app().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/knowledge/documents"),
            (Method::POST, "/api/v1/knowledge/search"),
            (Method::GET, "/api/v1/brain/memories"),
            (Method::GET, "/api/v1/assistants/federation"),
        ] {
            let response = send(state.clone(), method.clone(), uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none());
        }
    }

    #[tokio::test]
    async fn documentos_e_busca_leem_o_snapshot() {
        let (state, _fixture) = knowledge_app().await;
        let documents = send(
            state.clone(),
            Method::GET,
            "/api/v1/knowledge/documents",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(documents.status, StatusCode::OK);
        assert_eq!(documents.json.as_array().unwrap().len(), 2);

        let search = send(
            state.clone(),
            Method::POST,
            "/api/v1/knowledge/search",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"query":"APROVAÇÃO","limit":1}"#),
        )
        .await;
        assert_eq!(search.status, StatusCode::OK);
        assert_eq!(search.json.as_array().unwrap().len(), 1);
        assert_eq!(search.json[0]["doc_name"], "politica.md");
        assert_eq!(search.json[0]["score"], 0.94);
        assert_eq!(search.json[0]["snippet"], "aprovação humana");

        // Sem query a lista inteira; limit inválido (string) vira 0 no slice.
        let all = send(
            state.clone(),
            Method::POST,
            "/api/v1/knowledge/search",
            &[("x-calmon-session", SESSION)],
            Some("{}"),
        )
        .await;
        assert_eq!(all.json.as_array().unwrap().len(), 2);
        let invalid = send(
            state,
            Method::POST,
            "/api/v1/knowledge/search",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"limit":"abc"}"#),
        )
        .await;
        assert_eq!(invalid.json, json!([]));
    }

    #[tokio::test]
    async fn memorias_filtram_visibilidade_e_contam() {
        let (state, _fixture) = knowledge_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/brain/memories?q=p%C3%A3o",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["counts"]["total"], 2);
        assert_eq!(response.json["counts"]["household"], 1);
        assert_eq!(response.json["counts"]["private"], 1);
        assert_eq!(response.json["counts"]["pinned"], 1);
        assert_eq!(response.json["auto_distill_enabled"], false);
        assert!(response
            .json["memories"]
            .as_array()
            .unwrap()
            .iter()
            .all(|hit| hit["memory"]["id"] != "m3"));
        assert_eq!(response.json["memories"][0]["memory"]["id"], "m2");
    }

    #[tokio::test]
    async fn federation_hidrata_peer_principal_e_valida_headers() {
        let (state, _fixture) = knowledge_app().await;
        let peers = r##"[{"id":"peer-principal","assistant_name":"Joao","owner_name":"Notebook","device_label":"PC","status":"online","shared_memory_enabled":true,"last_seen_at":"2026-01-01T00:00:00.000Z","accent_color":"#F97316"}]"##;
        let profiles = r#"[["ana",{"assistantName":"Calmon da Ana"}]]"#;
        let response = send(
            state.clone(),
            Method::GET,
            "/api/v1/assistants/federation",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Federation-Peers", peers),
                ("X-Calmon-Federation-Messages", "[]"),
                ("X-Calmon-Shared-Assets", "[]"),
                ("X-Calmon-User-Profiles", profiles),
                ("X-Calmon-Household-Memories", "3"),
            ],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["peers"][0]["assistant_name"], "Calmon da Ana");
        assert_eq!(response.json["household_memories_count"], 3);
        assert!(response.json["peers"][0]["last_seen_at"]
            .as_str()
            .unwrap()
            .ends_with('Z'));
        assert_eq!(response.json["messages"], json!([]));

        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/assistants/federation",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(missing.json["code"], "service_unavailable");

        let invalid = send(
            state,
            Method::GET,
            "/api/v1/assistants/federation",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Federation-Peers", "{nao-e-json"),
                ("X-Calmon-Federation-Messages", "[]"),
                ("X-Calmon-Shared-Assets", "[]"),
                ("X-Calmon-User-Profiles", "[]"),
                ("X-Calmon-Household-Memories", "0"),
            ],
            None,
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "invalid_federation_peers_header");
    }

    #[tokio::test]
    async fn escritas_nao_sao_expostas_sem_a_flag() {
        let (state, _fixture) = knowledge_app().await;
        let session = [("x-calmon-session", SESSION)];
        let boundary: &[(Method, &str, Option<&str>, StatusCode)] = &[
            (Method::POST, "/api/v1/knowledge/index-text", Some("{}"), StatusCode::NOT_FOUND),
            (Method::DELETE, "/api/v1/knowledge/documents/arquitetura.md", None, StatusCode::NOT_FOUND),
            (Method::POST, "/api/v1/brain/memories", Some("{}"), StatusCode::METHOD_NOT_ALLOWED),
            (Method::POST, "/api/v1/brain/distill", Some("{}"), StatusCode::NOT_FOUND),
            (Method::PUT, "/api/v1/brain/memories/m1", Some("{}"), StatusCode::NOT_FOUND),
            (Method::DELETE, "/api/v1/brain/memories/m1", None, StatusCode::NOT_FOUND),
            (Method::PUT, "/api/v1/brain/settings", Some("{}"), StatusCode::NOT_FOUND),
        ];
        for (method, uri, body, expected) in boundary {
            let response = send(state.clone(), method.clone(), uri, &session, *body).await;
            assert_eq!(response.status, *expected, "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn escritas_sob_lease_quando_o_escritor_existe() {
        let (state, fixture) = knowledge_app().await;
        let (writer, _lease_dir) = knowledge_writer(fixture.db.path(), 500);
        let state = state.with_knowledge_writer(writer);
        let auth = [("x-calmon-session", SESSION)];

        let indexed = send(
            state.clone(),
            Method::POST,
            "/api/v1/knowledge/index-text",
            &auth,
            Some(r#"{"doc_name":"nota.md","category":"anotacoes","content":"conteúdo novo"}"#),
        )
        .await;
        assert_eq!(indexed.status, StatusCode::CREATED);
        assert_eq!(indexed.json["name"], "nota.md");
        assert_eq!(indexed.json["chunks"], 1);

        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/memories",
            &auth,
            Some(r#"{"title":"  Minha nota  ","content":"  corpo  ","tags":[" a ",1],"layer":"household"}"#),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        assert_eq!(created.json["title"], "Minha nota");
        assert_eq!(created.json["owner_name"], "ana");
        assert_eq!(created.json["tags"], json!(["a", "1"]));
        assert_eq!(created.json["layer"], "household");
        let id = created.json["id"].as_str().unwrap().to_owned();
        assert!(id.starts_with("mem_"));

        let updated = send(
            state.clone(),
            Method::PUT,
            &format!("/api/v1/brain/memories/{id}"),
            &auth,
            Some(r#"{"title":"Editada","pinned":true}"#),
        )
        .await;
        assert_eq!(updated.status, StatusCode::OK);
        assert_eq!(updated.json["title"], "Editada");
        assert_eq!(updated.json["pinned"], true);

        let other_user = send(
            state.clone(),
            Method::PUT,
            &format!("/api/v1/brain/memories/{id}"),
            &[("x-calmon-session", "sess-carla")],
            Some("{}"),
        )
        .await;
        assert_eq!(other_user.status, StatusCode::NOT_FOUND);
        assert_eq!(other_user.json["detail"], "Memória não encontrada.");
        assert_eq!(other_user.json["code"], "not_found");
        assert!(other_user.json.get("error").is_none());

        let distilled = send(
            state.clone(),
            Method::POST,
            "/api/v1/brain/distill",
            &auth,
            Some(r#"{"prompt":"Como fazer pão?","answer":"Use farinha."}"#),
        )
        .await;
        assert_eq!(distilled.status, StatusCode::CREATED);
        assert_eq!(distilled.json["title"], "Como fazer pão?");

        let settings = send(
            state.clone(),
            Method::PUT,
            "/api/v1/brain/settings",
            &[
                ("x-calmon-session", SESSION),
                (
                    "X-Calmon-Security-Flags",
                    r#"{"networkIsolated":false,"killSwitchActive":true,"vaultLocked":false,"piiShieldEnabled":true,"quarantinedAgents":[],"onboardingCompleted":true}"#,
                ),
            ],
            Some(r#"{"auto_distill_enabled":true}"#),
        )
        .await;
        assert_eq!(settings.status, StatusCode::OK);
        assert_eq!(settings.json, json!({"auto_distill_enabled": true}));

        let deleted = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/brain/memories/{id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted.status, StatusCode::OK);
        assert_eq!(deleted.json, json!({"deleted": true}));

        let repo = calmon_storage::KnowledgeRepository::writable(fixture.db.path()).unwrap();
        let docs = repo.load_knowledge_docs().unwrap();
        assert_eq!(docs[0]["name"], "nota.md");
        let memories = repo.load_brain_memories().unwrap();
        assert!(!memories.iter().any(|memory| memory["id"] == id.as_str()));
        let flags = repo.load_security_flags().unwrap();
        assert_eq!(flags["brainAutoDistill"], true);
        assert_eq!(flags["killSwitchActive"], true);
    }

    #[tokio::test]
    async fn escrita_sem_sessao_responde_401() {
        let (state, fixture) = knowledge_app().await;
        let (writer, _lease_dir) = knowledge_writer(fixture.db.path(), 500);
        let state = state.with_knowledge_writer(writer);
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/memories",
            &[],
            Some(r#"{"title":"x","content":"y"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn memoria_sem_titulo_ou_conteudo_responde_400_antes_do_lease() {
        let (state, fixture) = knowledge_app().await;
        let (writer, _lease_dir) = knowledge_writer(fixture.db.path(), 500);
        let state = state.with_knowledge_writer(writer);
        let response = send(
            state,
            Method::POST,
            "/api/v1/brain/memories",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"title":"só título"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            response.json["detail"],
            "Título e conteúdo são obrigatórios para salvar no Cérebro."
        );
        assert_eq!(response.json["code"], "api_error");
    }

    #[tokio::test]
    async fn segundos_escritores_sao_recusados_pelo_lease() {
        let (state, fixture) = knowledge_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "knowledge",
            fixture.db.path(),
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(150),
        );
        let state = state.with_knowledge_writer(std::sync::Arc::new(writer));
        let held = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let response = send(
            state,
            Method::POST,
            "/api/v1/knowledge/index-text",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"doc_name":"bloqueado.md","content":"x"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }
}
