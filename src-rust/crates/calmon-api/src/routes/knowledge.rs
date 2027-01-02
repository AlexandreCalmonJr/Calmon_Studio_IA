// Domínio `knowledge` (server/routes/knowledgeRouter.ts) — Lote G da Fase 4.
// ## Enumeração das 17 rotas
// | # | Rota | Auth | Estado / banco | Situação |
// |---|---|---|---|---|
// | 1 | `GET /knowledge/documents` | `requireAuth` | lê `knowledge_docs` | **migrada** |
// | 2 | `POST /knowledge/index-text` | `requireAuth` | grava `knowledge_docs` + espelho | **migrada sob flag** |
// | 3 | `POST /knowledge/upload` | `requireAuth` | multipart/JSON (5 MB / 2 MB) + grava | **migrada sob flag** |
// | 4 | `POST /knowledge/index-folder` | `requireAuth` | disco do processo + path guard + grava | **migrada sob flag** |
// | 5 | `POST /knowledge/search` | `requireAuth` | só lê `knowledge_docs` | **migrada** |
// | 6 | `DELETE /knowledge/documents/:name` | `requireAuth` | grava `knowledge_docs` + espelho | **migrada sob flag** |
// | 7 | `GET /brain/memories` | `requireAuth` | lê `brain_memories` + `security_flags` | **migrada** |
// | 8 | `POST /brain/memories` | `requireAuth` | grava `brain_memories` (300) | **migrada sob flag** |
// | 9 | `POST /brain/distill` | `requireAuth` | destilação pura + grava | **migrada sob flag** |
// | 10 | `PUT /brain/memories/:id` | `requireAuth` | grava `brain_memories` | **migrada sob flag** |
// | 11 | `DELETE /brain/memories/:id` | `requireAuth` | grava `brain_memories` | **migrada sob flag** |
// | 12 | `PUT /brain/settings` | `requireAuth` | grava `security_flags` | **migrada sob flag** |
// | 13 | `GET /assistants/federation` | `requireAuth` | lê peers/mensagens/assets/perfis do Node | **migrada** |
// | 14 | `PUT /assistants/peers/:id` | `requireAuth` | muta só memória do Node | adiada (estado do Node) |
// | 15 | `POST /assistants/relay` | `requireAuth` | muta memória + WS | adiada (estado do Node) |
// | 16 | `POST /assistants/share-asset` | `requireAuth` | muta memória + WS | adiada (estado do Node) |
// | 17 | `POST /assistants/shared-assets/:id/accept` | `requireAuth` | muta memória + WS | adiada (estado do Node) |
// Leituras rodam direto na conexão READ-ONLY (`app_state_snapshots`), sem
// headers de estado, exceto `federation` (estado só em memória do Node, via
// headers internos). As escritas existem só com `CALMON_RUST_WRITES`
// contendo `knowledge`; cada uma adquire o lease, verifica o epoch, abre a
// conexão gravável, executa em `BEGIN IMMEDIATE`, fecha e libera. Sem a flag,
// o Express atende como hoje e o Axum não expõe as rotas.
use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, SessionUser,
};
use crate::error::ApiError;
use crate::state::AppState;
use axum::body::to_bytes;
use axum::extract::rejection::JsonRejection;
use axum::extract::Extension;
use axum::extract::{Path, Query, Request, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware;
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use calmon_contracts::{
    BrainMemoriesResponse, BrainMemoryCounts, BrainSettingsResponse, FederationResponse,
};
use calmon_storage::{
    js_len, js_number, js_slice, js_string, js_trim, js_truthy, parse_namespace_array,
    search_brain_memories, KnowledgeRepository, MemoryOwner, MemorySearchOptions, Param,
    ReadOnlyDb, StorageError, BRAIN_MEMORIES_NAMESPACE, LOAD_STATE_SQL, SECURITY_FLAGS_NAMESPACE,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::path::{Component, Path as FsPath, PathBuf};
// Estado de assistentes/mensagens/transferências (só memória do Node).
const FEDERATION_PEERS_HEADER: &str = "x-calmon-federation-peers";
const FEDERATION_MESSAGES_HEADER: &str = "x-calmon-federation-messages";
const SHARED_ASSETS_HEADER: &str = "x-calmon-shared-assets";
const USER_PROFILES_HEADER: &str = "x-calmon-user-profiles";
const HOUSEHOLD_MEMORIES_HEADER: &str = "x-calmon-household-memories";
// Flags de segurança que o Node continua dono (o Axum só grava o snapshot).
const SECURITY_FLAGS_HEADER: &str = "x-calmon-security-flags";
pub const MAX_FEDERATION_PEERS_HEADER_BYTES: usize = 8_192;
pub const MAX_FEDERATION_MESSAGES_HEADER_BYTES: usize = 12_288;
pub const MAX_SHARED_ASSETS_HEADER_BYTES: usize = 12_288;
pub const MAX_USER_PROFILES_HEADER_BYTES: usize = 8_192;
pub const MAX_SECURITY_FLAGS_HEADER_BYTES: usize = 4_096;
pub fn router(state: AppState) -> Router<AppState> {
    // As escritas (7 de dados + upload/index-folder) só existem com o
    // escritor habilitado (`CALMON_RUST_WRITES` contendo `knowledge`).
    let writes_enabled = state.knowledge_writer.is_some();
    let mut session_routes = Router::new()
        .route("/api/v1/knowledge/documents", get(list_documents))
        .route("/api/v1/knowledge/search", post(search_documents))
        // RAG Python é uma capacidade separada do índice lexical SQLite.
        // As rotas passam pelo Axum para manter o token interno fora do frontend.
        .route("/api/v1/knowledge/rag/ingest", post(rag_ingest))
        .route("/api/v1/knowledge/rag/query", post(rag_query))
        .route("/api/v1/knowledge/rag/delete", post(rag_delete))
        .route("/api/v1/brain/memories", get(list_memories))
        .route("/api/v1/assistants/federation", get(federation));
    if writes_enabled {
        session_routes = session_routes
            .route("/api/v1/knowledge/index-text", post(index_text))
            .route("/api/v1/knowledge/upload", post(upload_document))
            .route("/api/v1/knowledge/index-folder", post(index_folder))
            .route(
                "/api/v1/knowledge/documents/{name}",
                delete(delete_document),
            )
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
// RAG Python HTTP — cada proprietário recebe um namespace isolado.
// "admin" conserva o namespace legado para não esconder dados já indexados.
fn rag_workspace_for_owner(owner_user_id: &str) -> String {
    let owner = owner_user_id.trim();
    if owner.is_empty() || owner.eq_ignore_ascii_case("admin") {
        return "default".to_owned();
    }
    let digest = Sha256::digest(owner.as_bytes());
    let suffix: String = digest
        .iter()
        .take(16)
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("u_{suffix}")
}

async fn rag_ingest(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, ApiError> {
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let content = body.get("content").and_then(Value::as_str).unwrap_or("");
    let category = body
        .get("category")
        .and_then(Value::as_str)
        .unwrap_or("geral");
    if name.is_empty() || content.trim().is_empty() {
        return Err(ApiError::bad_request(
            "invalid_rag_document",
            "Nome e conteúdo são obrigatórios para indexar no RAG Python.",
        ));
    }
    if content.chars().count() > 200_000 {
        return Err(ApiError::bad_request(
            "rag_document_too_large",
            "O conteúdo excede o limite de 200.000 caracteres do RAG Python.",
        ));
    }
    if state.knowledge_writer.is_some() {
        let owner = session.username.clone();
        let name = name.to_owned();
        let category = category.to_owned();
        let content = content.to_owned();
        let name_for_write = name.clone();
        run_knowledge_write(&state, move |repo| {
            let now = repo.now_iso()?;
            let doc = build_upload_document(&name_for_write, &category, &content, &now);
            let event = rag_upsert_event(&owner, &doc);
            repo.index_document_with_rag(&doc, &event, &now)?;
            Ok(())
        })
        .await
        .map_err(|error| match error {
            KnowledgeError::Api(api) => api,
            _ => ApiError::internal("Não foi possível registrar a operação RAG no SQLite."),
        })?;
        let pending = flush_rag_outbox(&state, 50).await.map_err(|_| {
            ApiError::service_unavailable(
                "Documento salvo, mas a fila RAG não pôde ser consultada.",
            )
        })?;
        let workspace = rag_workspace_for_owner(&session.username);
        let still_pending = pending.iter().any(|event| {
            event.get("workspace_slug").and_then(Value::as_str) == Some(workspace.as_str())
                && event.get("source_ref").and_then(Value::as_str) == Some(name.as_str())
        });
        return Ok(Json(json!({
            "queued": true,
            "rag_indexed": !still_pending,
            "vector_sync_pending": still_pending,
            "source_ref": name,
        })));
    }

    Err(ApiError::service_unavailable(
        "RAG indisponível: o escritor Knowledge não está habilitado. A ingestão exige persistência durável antes da indexação vetorial.",
    ))
}

async fn rag_delete(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, ApiError> {
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let name = body
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if name.is_empty() {
        return Err(ApiError::bad_request(
            "invalid_rag_document",
            "Nome do documento é obrigatório para removê-lo do RAG Python.",
        ));
    }
    if state.knowledge_writer.is_some() {
        let owner = session.username.clone();
        let name_owned = name.to_owned();
        run_knowledge_write(&state, move |repo| {
            let now = repo.now_iso()?;
            let event = rag_delete_event(&owner, &name_owned);
            repo.delete_document_with_rag(&name_owned, &event, &now)
        })
        .await
        .map_err(|error| match error {
            KnowledgeError::Api(api) => api,
            _ => ApiError::internal("Não foi possível registrar a exclusão RAG no SQLite."),
        })?;
        let workspace = rag_workspace_for_owner(&session.username);
        let pending = flush_rag_outbox(&state, 50).await.unwrap_or_else(|_| {
            vec![json!({ "workspace_slug": workspace.clone(), "source_ref": name })]
        });
        let still_pending = pending.iter().any(|event| {
            event.get("workspace_slug").and_then(Value::as_str) == Some(workspace.as_str())
                && event.get("source_ref").and_then(Value::as_str) == Some(name)
        });
        return Ok(Json(json!({
            "deleted": true,
            "rag_deleted": !still_pending,
            "vector_sync_pending": still_pending,
        })));
    }

    Err(ApiError::service_unavailable(
        "RAG indisponível: o escritor Knowledge não está habilitado. A exclusão exige registro durável antes da atualização vetorial.",
    ))
}

async fn rag_query(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, ApiError> {
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let query = body
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if query.is_empty() {
        return Err(ApiError::bad_request(
            "empty_rag_query",
            "Informe uma pergunta para a busca RAG.",
        ));
    }
    let limit = body
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(8)
        .clamp(1, 20);
    let workspace = rag_workspace_for_owner(&session.username);
    if state.knowledge_writer.is_none() {
        return Err(ApiError::service_unavailable(
            "RAG indisponível: a consulta exige o catálogo Knowledge e a verificação da outbox durável.",
        ));
    }

    let pending = flush_rag_outbox(&state, 100).await.map_err(|_| {
        ApiError::service_unavailable("Não foi possível verificar a consistência da fila RAG.")
    })?;
    if pending.iter().any(|event| {
        event.get("workspace_slug").and_then(Value::as_str) == Some(workspace.as_str())
    }) {
        return Err(ApiError::service_unavailable(
            "A indexação RAG deste usuário está pendente; a consulta foi bloqueada para evitar resultados desatualizados.",
        ));
    }
    let payload = json!({
        "workspace_slug": workspace,
        "query": query,
        "top_k": limit,
    });
    let config = state
        .python_worker
        .as_deref()
        .cloned()
        .unwrap_or_else(calmon_services::python_worker::PythonWorkerConfig::from_env);
    let result = calmon_services::python_worker::call_worker_route(
        &config,
        "/rag/query",
        "POST",
        Some(&payload),
        Some(calmon_services::python_worker::LONG_TIMEOUT_MS),
    )
    .await
    .ok_or_else(|| {
        ApiError::service_unavailable("Worker Python indisponível ou recusou a consulta RAG.")
    })?;
    Ok(Json(result))
}

// Erro local: as rotas `knowledge` do Express respondem `{detail, code}` sem
// `error` nos 400/404 de handler; o envelope padrão [`ApiError`] cobre 401,
// 403 e as falhas internas de header/lease/SQLite.
#[derive(Debug)]
enum KnowledgeError {
    Api(ApiError),
    Custom {
        status: StatusCode,
        detail: String,
        code: &'static str,
    },
    /// `{detail}` literal do handler; o wrapper da API Express acrescenta
    /// `code` pelo status (o proxy do Axum responde o objeto já final).
    Detail {
        status: StatusCode,
        detail: String,
    },
    /// Corpo JSON final (erros do parser de corpo, com `error`/`status`).
    Raw {
        status: StatusCode,
        body: Value,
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
    fn detail(status: StatusCode, detail: impl Into<String>) -> Self {
        Self::Detail {
            status,
            detail: detail.into(),
        }
    }
    fn raw(status: StatusCode, body: Value) -> Self {
        Self::Raw { status, body }
    }
    /// `payloadErrorHandler` para `entity.too.large`.
    fn payload_too_large() -> Self {
        Self::raw(
            StatusCode::PAYLOAD_TOO_LARGE,
            json!({
                "error": "Payload Too Large",
                "detail": "Corpo da requisição excede o limite desta rota.",
                "code": "payload_too_large",
                "status": 413,
            }),
        )
    }
    /// `payloadErrorHandler` para `entity.parse.failed`.
    fn invalid_json() -> Self {
        Self::raw(
            StatusCode::BAD_REQUEST,
            json!({
                "error": "Bad Request",
                "detail": "JSON inválido no corpo da requisição.",
                "code": "invalid_json",
                "status": 400,
            }),
        )
    }
    /// 413 do parser manual de multipart (5 MB).
    fn upload_too_large() -> Self {
        Self::detail(
            StatusCode::PAYLOAD_TOO_LARGE,
            "Arquivo excede o limite máximo de 5 MB.",
        )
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
            Self::Detail { status, detail } => {
                let code = match status.as_u16() {
                    401 => "unauthorized",
                    403 => "forbidden",
                    404 => "not_found",
                    429 => "rate_limited",
                    code if code >= 500 => "internal_error",
                    _ => "api_error",
                };
                (
                    status,
                    Json(calmon_contracts::DetailCodeError {
                        detail,
                        code: code.to_owned(),
                    }),
                )
                    .into_response()
            }
            Self::Raw { status, body } => (status, Json(body)).into_response(),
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
// Relógio do SQLite no mesmo formato de `nowIso()` (ISO-8601 UTC com ms).
async fn storage_now(state: &AppState) -> Result<String, KnowledgeError> {
    let storage = storage(state)?;
    let row = storage
        .fetch_optional("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS now", &[])
        .await
        .map_err(storage_error)?;
    Ok(row
        .and_then(|row| row.try_get::<String, _>("now").ok())
        .unwrap_or_default())
}
// ------------------------------------------------------------------- leituras
// 1. `GET /knowledge/documents`: devolve a lista persistida do Node.
async fn list_documents(State(state): State<AppState>) -> Result<Json<Vec<Value>>, KnowledgeError> {
    let storage = storage(&state)?;
    Ok(Json(
        load_namespace_array(storage, calmon_storage::KNOWLEDGE_DOCS_NAMESPACE).await?,
    ))
}
// 5. `POST /knowledge/search`: filtra/corta/mapeia em memória, sem escrever.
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
    let results = calmon_storage::search_knowledge_documents(&docs, &query, search_limit(&body));
    Ok(Json(results))
}
// `Math.max(1, Math.min(50, Number(req.body?.limit || 10)))` seguido do
// `slice(0, limit)`: NaN vira 0 e frações são truncadas (ToIntegerOrInfinity).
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
// 7. `GET /brain/memories`: busca semântica determinística sobre o snapshot.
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
        private: all
            .iter()
            .filter(|hit| memory_of(hit)["layer"] == "private")
            .count(),
        agent: all
            .iter()
            .filter(|hit| memory_of(hit)["layer"] == "agent")
            .count(),
        household: all
            .iter()
            .filter(|hit| memory_of(hit)["layer"] == "household")
            .count(),
        pinned: all
            .iter()
            .filter(|hit| js_truthy(&memory_of(hit)["pinned"]))
            .count(),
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
// 13. `GET /assistants/federation`: estado em memória do Node via headers.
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
            map.insert(
                "assistant_name".to_owned(),
                Value::String(local_name.clone()),
            );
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
// Executa uma operação de escrita sob lease (`spawn_blocking`: rusqlite é
// síncrono e a espera pelo lease não pode bloquear o runtime).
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
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de knowledge falhou: {err}")))?
    .map_err(|err| KnowledgeError::Api(err.into_api_error(domain)))
}

/// Lê a fila de projeção RAG do mesmo SQLite canônico, sem depender do Worker.
async fn read_rag_outbox(state: &AppState) -> Result<Vec<Value>, KnowledgeError> {
    let Some(writer) = state.knowledge_writer.as_ref() else {
        return Ok(Vec::new());
    };
    let path = writer.db_path().to_path_buf();
    tokio::task::spawn_blocking(move || KnowledgeRepository::read_only(path)?.load_rag_outbox())
        .await
        .map_err(|err| ApiError::internal(format!("Leitura da fila RAG falhou: {err}")))?
        .map_err(storage_error)
}

/// Entrega operações pendentes ao Worker e confirma cada uma sob o lease
/// Knowledge. Falha de rede conserva a operação para uma próxima tentativa.
/// Inicia a reconciliação contínua da outbox RAG no processo dono do Worker.
/// A fila é durável no SQLite; falhas de rede/Worker não removem eventos e
/// serão tentadas novamente no próximo ciclo. A execução é best-effort e nunca
/// bloqueia o startup da API.
pub fn autostart_rag_outbox(state: &AppState) {
    if state.knowledge_writer.is_none() {
        return;
    }
    let state = state.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        loop {
            match flush_rag_outbox(&state, 50).await {
                Ok(pending) if !pending.is_empty() => {
                    tracing::debug!(
                        pending = pending.len(),
                        "Outbox RAG ainda possui operações pendentes"
                    );
                }
                Ok(_) => {}
                Err(error) => {
                    tracing::warn!(error = ?error, "Reconciliação automática da outbox RAG falhou; nova tentativa será realizada");
                }
            }
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
        }
    });
}

async fn flush_rag_outbox(state: &AppState, limit: usize) -> Result<Vec<Value>, KnowledgeError> {
    if state.knowledge_writer.is_none() {
        return Ok(Vec::new());
    }
    let pending = read_rag_outbox(state).await?;
    if pending.is_empty() {
        return Ok(pending);
    }
    let config = state
        .python_worker
        .as_deref()
        .cloned()
        .unwrap_or_else(calmon_services::python_worker::PythonWorkerConfig::from_env);
    for event in pending.iter().take(limit.max(1).min(100)) {
        let id = event
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        let operation = event.get("operation").and_then(Value::as_str).unwrap_or("");
        let workspace_slug = event
            .get("workspace_slug")
            .and_then(Value::as_str)
            .unwrap_or("");
        let source_ref = event
            .get("source_ref")
            .and_then(Value::as_str)
            .unwrap_or("");
        let endpoint = match operation {
            "upsert" => "/rag/ingest",
            "delete" => "/rag/delete",
            _ => "",
        };
        let payload = if operation == "upsert" {
            json!({
                "workspace_slug": workspace_slug,
                "source_ref": source_ref,
                "content": event.get("content").and_then(Value::as_str).unwrap_or(""),
                "metadata": event.get("metadata").cloned().unwrap_or_else(|| json!({})),
            })
        } else {
            json!({
                "workspace_slug": workspace_slug,
                "source_ref": source_ref,
            })
        };
        let invalid = id.is_empty()
            || workspace_slug.is_empty()
            || source_ref.is_empty()
            || endpoint.is_empty()
            || (operation == "upsert"
                && payload
                    .get("content")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .is_empty());
        if invalid {
            let event_id = id.clone();
            let _ = run_knowledge_write(state, move |repo| {
                let now = repo.now_iso()?;
                repo.mark_rag_outbox_event_failed(
                    &event_id,
                    "Evento RAG inválido; operação preservada.",
                    &now,
                )?;
                Ok(())
            })
            .await;
            break;
        }
        let delivered = calmon_services::python_worker::call_worker_route(
            &config,
            endpoint,
            "POST",
            Some(&payload),
            Some(calmon_services::python_worker::LONG_TIMEOUT_MS),
        )
        .await
        .is_some();
        let event_id = id.clone();
        if delivered {
            let event_id_for_ack = event_id.clone();
            if let Err(error) = run_knowledge_write(state, move |repo| {
                let now = repo.now_iso()?;
                repo.ack_rag_outbox_event(&event_id_for_ack, &now)?;
                Ok(())
            })
            .await
            {
                tracing::warn!(event_id, error = ?error, "Worker aceitou evento RAG, mas o ACK SQLite falhou; a entrega será repetida idempotentemente");
                break;
            }
        } else {
            let event_id = id;
            let _ = run_knowledge_write(state, move |repo| {
                let now = repo.now_iso()?;
                repo.mark_rag_outbox_event_failed(
                    &event_id,
                    "Worker Python indisponível ou rejeitou a operação.",
                    &now,
                )?;
                Ok(())
            })
            .await;
            break;
        }
    }
    read_rag_outbox(state).await
}

fn rag_upsert_event(owner: &str, doc: &Value) -> Value {
    json!({
        "operation": "upsert",
        "workspace_slug": rag_workspace_for_owner(owner),
        "source_ref": doc.get("name").and_then(Value::as_str).unwrap_or(""),
        "content": doc.get("content").and_then(Value::as_str).unwrap_or(""),
        "metadata": {
            "category": doc.get("category").and_then(Value::as_str).unwrap_or("geral"),
            "owner_user_id": owner,
        },
    })
}

fn rag_delete_event(owner: &str, source_ref: &str) -> Value {
    json!({
        "operation": "delete",
        "workspace_slug": rag_workspace_for_owner(owner),
        "source_ref": source_ref,
    })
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
// 2. `POST /knowledge/index-text` sob lease (201), com outbox RAG atômica.
async fn index_text(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), KnowledgeError> {
    let body = body_value(body);
    let owner = session.username.clone();
    let created = run_knowledge_write(&state, move |repo| {
        let now = repo.now_iso()?;
        let doc = repo.build_indexed_document(&body, &now);
        let event = rag_upsert_event(&owner, &doc);
        repo.index_document_with_rag(&doc, &event, &now)
    })
    .await?;
    let name = created.get("name").and_then(Value::as_str).unwrap_or("");
    let workspace = rag_workspace_for_owner(&session.username);
    let pending = flush_rag_outbox(&state, 50).await.unwrap_or_else(|_| {
        vec![json!({ "workspace_slug": workspace.clone(), "source_ref": name })]
    });
    let still_pending = pending.iter().any(|event| {
        event.get("workspace_slug").and_then(Value::as_str) == Some(workspace.as_str())
            && event.get("source_ref").and_then(Value::as_str) == Some(name)
    });
    let mut response = created;
    if let Some(map) = response.as_object_mut() {
        map.insert("rag_indexed".to_owned(), Value::Bool(!still_pending));
        map.insert("vector_sync_pending".to_owned(), Value::Bool(still_pending));
    }
    Ok((StatusCode::CREATED, Json(response)))
}
// 6. `DELETE /knowledge/documents/:name` sob lease, com exclusão vetorial durável.
async fn delete_document(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(name): Path<String>,
) -> Result<Json<Value>, KnowledgeError> {
    let owner = session.username.clone();
    let name_for_write = name.clone();
    run_knowledge_write(&state, move |repo| {
        let now = repo.now_iso()?;
        let event = rag_delete_event(&owner, &name_for_write);
        repo.delete_document_with_rag(&name_for_write, &event, &now)
    })
    .await?;
    let workspace = rag_workspace_for_owner(&session.username);
    let pending = flush_rag_outbox(&state, 50).await.unwrap_or_else(|_| {
        vec![json!({ "workspace_slug": workspace.clone(), "source_ref": name })]
    });
    let still_pending = pending.iter().any(|event| {
        event.get("workspace_slug").and_then(Value::as_str) == Some(workspace.as_str())
            && event.get("source_ref").and_then(Value::as_str) == Some(name.as_str())
    });
    Ok(Json(
        json!({ "deleted": true, "rag_deleted": !still_pending, "vector_sync_pending": still_pending }),
    ))
}
// 8. `POST /brain/memories` sob lease (201; 400 antes do lease).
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
// 9. `POST /brain/distill` sob lease (201; 400 antes do lease).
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
// 10. `PUT /brain/memories/:id` sob lease (404 quando não é do usuário).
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
// 11. `DELETE /brain/memories/:id` sob lease (404 quando não é do usuário).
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
    KnowledgeError::custom(
        StatusCode::NOT_FOUND,
        "Memória não encontrada.",
        "not_found",
    )
}
// ------------------------------------------------- upload / index-folder (disco)
// Teto do corpo multipart de `POST /knowledge/upload` (mesmo 5 MB do Express).
pub const MAX_UPLOAD_BODY_BYTES: usize = 5 * 1024 * 1024;
// Teto do JSON da API (`DEFAULT_JSON_LIMIT = '2mb'` em bodyLimits.ts).
pub const MAX_JSON_BODY_BYTES: usize = 2 * 1024 * 1024;
// `POST /knowledge/upload` persiste no máximo 120 000 unidades do conteúdo.
pub const MAX_UPLOAD_CONTENT_UNITS: usize = 120_000;
// `index-folder` lê no máximo 25 entradas.
pub const MAX_FOLDER_ENTRIES: usize = 25;
// `index-folder` pula arquivos maiores que 150 000 bytes.
pub const MAX_FOLDER_FILE_BYTES: u64 = 150_000;
// Extensões aceitas por `index-folder` (o Express compara com o ponto).
pub const FOLDER_ALLOWED_EXTENSIONS: [&str; 8] =
    [".md", ".txt", ".ts", ".tsx", ".js", ".json", ".py", ".sql"];
fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}
// `String(value || fallback)`.
fn string_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}
// `path.basename` (no Windows `/` e `\` são separadores, como no Node).
pub fn js_basename(text: &str) -> String {
    let cut = text
        .char_indices()
        .filter(|(_, ch)| *ch == '/' || (cfg!(windows) && *ch == '\\'))
        .map(|(index, _)| index)
        .last();
    match cut {
        Some(index) => text[index + 1..].to_owned(),
        None => text.to_owned(),
    }
}
// `path.extname` para os nomes de arquivo das rotas (algoritmo do Node).
pub fn js_extname(text: &str) -> String {
    let base = js_basename(text);
    match base.rfind('.') {
        Some(0) | None => String::new(),
        Some(index) => base[index..].to_owned(),
    }
}
fn is_length_limit(err: &axum::Error) -> bool {
    use std::error::Error as StdError;
    err.source()
        .and_then(|source| source.downcast_ref::<http_body_util::LengthLimitError>())
        .is_some()
}
// Lê o corpo até `limit`, traduzindo o estouro no erro da rota.
async fn read_body(
    request: Request,
    limit: usize,
    too_large: fn() -> KnowledgeError,
) -> Result<axum::body::Bytes, KnowledgeError> {
    match to_bytes(request.into_body(), limit).await {
        Ok(bytes) => Ok(bytes),
        Err(err) if is_length_limit(&err) => Err(too_large()),
        Err(_) => Err(KnowledgeError::detail(
            StatusCode::BAD_REQUEST,
            "Falha ao ler o corpo da requisição.",
        )),
    }
}
// `boundary=([^\s;]+)` do Content-Type, com as quotes externas removidas.
pub fn multipart_boundary(content_type: &str) -> Option<String> {
    let lower = content_type.to_ascii_lowercase();
    let index = lower.find("boundary=")?;
    let rest = &content_type[index + "boundary=".len()..];
    let raw: String = rest
        .chars()
        .take_while(|ch| !ch.is_whitespace() && *ch != ';')
        .collect();
    let value = raw.trim_matches('"');
    (!value.is_empty()).then(|| value.to_owned())
}
fn find_bytes(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() || from > haystack.len() {
        return None;
    }
    haystack[from..]
        .windows(needle.len())
        .position(|window| window == needle)
        .map(|position| position + from)
}
fn remove_one_trailing_newline(mut text: String) -> String {
    if text.ends_with("\r\n") {
        text.truncate(text.len() - 2);
    } else if text.ends_with('\n') {
        text.truncate(text.len() - 1);
    }
    text
}
// Parsing multipart do `knowledgeRouter.ts` (naive, igual ao do Express):
// delimita por `--boundary`, aceita a última parte com `filename="..."` como
// arquivo e `name="category"` como categoria. Os bytes da parte perdem um
// CRLF/LF final, como `replace(/\r?\n$/, '')`.
pub fn parse_multipart_body(
    raw: &[u8],
    boundary: &str,
) -> (Option<String>, Option<String>, Option<String>) {
    let delimiter = format!("--{boundary}").into_bytes();
    let mut filename: Option<String> = None;
    let mut category: Option<String> = None;
    let mut content: Option<String> = None;
    let mut offset = find_bytes(raw, &delimiter, 0);
    while let Some(start) = offset {
        let after = start + delimiter.len();
        let Some(next) = find_bytes(raw, &delimiter, after) else {
            break;
        };
        let part = &raw[after..next];
        if let Some(header_end) = find_bytes(part, b"\r\n\r\n", 0) {
            let header_text = String::from_utf8_lossy(&part[..header_end]);
            let body = String::from_utf8_lossy(&part[header_end + 4..]).into_owned();
            let trimmed = remove_one_trailing_newline(body);
            let lower = header_text.to_ascii_lowercase();
            if let Some(index) = lower.find("filename=\"") {
                let start = index + "filename=\"".len();
                let value = &header_text[start..];
                if let Some(end) = value.find('"') {
                    filename = Some(js_basename(&value[..end]));
                    content = Some(trimmed);
                }
            } else if lower.contains("name=\"category\"") {
                category = Some(js_slice(js_trim(&trimmed), 60));
            }
        }
        offset = Some(next);
    }
    (filename, category, content)
}
// Documento de `POST /knowledge/upload` (mesmos defaults, trims e cortes).
pub fn build_upload_document(file_name: &str, category: &str, content: &str, now: &str) -> Value {
    let extension = {
        let raw = js_extname(file_name);
        let stripped = raw.strip_prefix('.').unwrap_or(&raw).to_lowercase();
        if stripped.is_empty() {
            "txt".to_owned()
        } else {
            stripped
        }
    };
    let mut map = Map::new();
    map.insert("name".to_owned(), Value::String(js_slice(file_name, 140)));
    map.insert(
        "category".to_owned(),
        Value::String(if category.is_empty() {
            "geral".to_owned()
        } else {
            category.to_owned()
        }),
    );
    map.insert(
        "chunks".to_owned(),
        Value::from((js_len(content) as f64 / 650.0).ceil().max(1.0) as i64),
    );
    map.insert("size_bytes".to_owned(), Value::from(content.len() as i64));
    map.insert("file_type".to_owned(), Value::String(extension));
    map.insert("indexed_at".to_owned(), Value::String(now.to_owned()));
    map.insert(
        "content".to_owned(),
        Value::String(js_slice(content, MAX_UPLOAD_CONTENT_UNITS)),
    );
    Value::Object(map)
}
// Resposta 201 de `POST /knowledge/upload`: `{status, document, ...doc}`.
pub fn upload_response(doc: &Value) -> Value {
    let mut out = Map::new();
    out.insert("status".to_owned(), Value::String("indexed".to_owned()));
    out.insert("document".to_owned(), doc.clone());
    if let Some(object) = doc.as_object() {
        for (key, value) in object {
            out.insert(key.clone(), value.clone());
        }
    }
    Value::Object(out)
}
// Entrada de `index-folder` já lida do disco (sem tocar no SQLite).
#[derive(Debug, Clone)]
pub struct FolderFile {
    pub rel_name: String,
    pub category: String,
    pub content: String,
    pub size_bytes: i64,
    pub file_type: String,
}
// `path.resolve` lexical do Node (normaliza `.`/`..` sem tocar no disco).
pub fn normalize_path(path: &FsPath) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => out.push(prefix.as_os_str()),
            Component::RootDir => out.push(std::path::MAIN_SEPARATOR.to_string()),
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            Component::Normal(part) => out.push(part),
        }
    }
    out
}
// `resolveSafeProjectFilePath` de `server/security/serverHardening.ts`.
pub fn resolve_safe_project_path(base_dir: &FsPath, relative: &str) -> Result<PathBuf, String> {
    let cleaned = relative.replace('\\', "/");
    let cleaned = cleaned.trim_start_matches('/');
    let cleaned = js_trim(&cleaned);
    if cleaned.is_empty() || cleaned.contains('\0') {
        return Err("Caminho de arquivo inválido.".to_owned());
    }
    let lower = cleaned.to_ascii_lowercase();
    if lower.split('/').any(|segment| segment == ".git") {
        return Err("Acesso direto ao diretório interno .git não é permitido.".to_owned());
    }
    let base = normalize_path(base_dir);
    let raw = FsPath::new(cleaned);
    let target = if raw.is_absolute() {
        normalize_path(raw)
    } else {
        normalize_path(&base.join(raw))
    };
    if target != base && !target.starts_with(&base) {
        return Err("Caminho fora do diretório permitido do projeto.".to_owned());
    }
    Ok(target)
}
// Lê a pasta segura e monta as entradas que o Express indexaria.
fn scan_knowledge_folder(
    base_dir: &FsPath,
    raw_folder: &str,
    category: &str,
) -> Result<Vec<FolderFile>, KnowledgeError> {
    let target = resolve_safe_project_path(base_dir, raw_folder)
        .map_err(|message| KnowledgeError::detail(StatusCode::BAD_REQUEST, message))?;
    let metadata = std::fs::metadata(&target).map_err(|_| {
        KnowledgeError::detail(
            StatusCode::NOT_FOUND,
            "Pasta não encontrada dentro do workspace.",
        )
    })?;
    if !metadata.is_dir() {
        return Err(KnowledgeError::detail(
            StatusCode::NOT_FOUND,
            "Pasta não encontrada dentro do workspace.",
        ));
    }
    let entries = std::fs::read_dir(&target)
        .map_err(|_| ApiError::internal("Falha ao ler a pasta do workspace."))?;
    let mut files = Vec::new();
    for entry in entries.take(MAX_FOLDER_ENTRIES) {
        let Ok(entry) = entry else { continue };
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let extension = js_extname(&name).to_lowercase();
        if !FOLDER_ALLOWED_EXTENSIONS.contains(&extension.as_str()) {
            continue;
        }
        let full = entry.path();
        let Ok(stat) = std::fs::metadata(&full) else {
            continue;
        };
        if stat.len() > MAX_FOLDER_FILE_BYTES {
            continue;
        }
        let bytes = std::fs::read(&full)
            .map_err(|_| ApiError::internal("Falha ao ler arquivo da pasta do workspace."))?;
        files.push(FolderFile {
            rel_name: format!("{}/{}", raw_folder.trim_end_matches('/'), name),
            category: category.to_owned(),
            content: String::from_utf8_lossy(&bytes).into_owned(),
            size_bytes: stat.len() as i64,
            file_type: extension[1..].to_owned(),
        });
    }
    Ok(files)
}
// Documento de uma entrada de `index-folder` (sem corte do conteúdo).
pub fn build_folder_document(file: &FolderFile, now: &str) -> Value {
    let mut map = Map::new();
    map.insert(
        "name".to_owned(),
        Value::String(js_slice(&file.rel_name, 140)),
    );
    map.insert("category".to_owned(), Value::String(file.category.clone()));
    map.insert(
        "chunks".to_owned(),
        Value::from((js_len(&file.content) as f64 / 650.0).ceil().max(1.0) as i64),
    );
    map.insert("size_bytes".to_owned(), Value::from(file.size_bytes));
    map.insert(
        "file_type".to_owned(),
        Value::String(file.file_type.clone()),
    );
    map.insert("indexed_at".to_owned(), Value::String(now.to_owned()));
    map.insert("content".to_owned(), Value::String(file.content.clone()));
    Value::Object(map)
}
// Corpo JSON da API: `MissingJsonContentType` vira corpo vazio (o Express não
// parseia e o handler usa os defaults); estouro de limite e sintaxe viram os
// envelopes do `payloadErrorHandler`.
fn json_body(body: Result<Json<Value>, JsonRejection>) -> Result<Value, KnowledgeError> {
    match body {
        Ok(Json(value)) => Ok(value),
        Err(JsonRejection::MissingJsonContentType(_)) => Ok(Value::Null),
        Err(JsonRejection::JsonSyntaxError(_)) | Err(JsonRejection::JsonDataError(_)) => {
            Err(KnowledgeError::invalid_json())
        }
        Err(rejection) if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE => {
            Err(KnowledgeError::payload_too_large())
        }
        Err(rejection) => Err(KnowledgeError::detail(
            rejection.status(),
            rejection.body_text(),
        )),
    }
}
// 3. `POST /knowledge/upload` sob lease (multipart 5 MB ou JSON 2 MB).
async fn upload_document(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    request: Request,
) -> Result<(StatusCode, Json<Value>), KnowledgeError> {
    let content_type = request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let is_multipart = content_type.to_lowercase().contains("multipart/form-data");
    let mime = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase();
    let is_json = mime == "application/json" || mime.ends_with("+json");
    let mut file_name = format!("documento-{}.txt", now_ms());
    let mut category = "geral".to_owned();
    let mut content = String::new();
    if is_multipart {
        // O boundary é validado ANTES de ler o corpo, como no Express.
        let boundary = multipart_boundary(&content_type).ok_or_else(|| {
            KnowledgeError::detail(StatusCode::BAD_REQUEST, "Boundary multipart ausente.")
        })?;
        let bytes = read_body(
            request,
            MAX_UPLOAD_BODY_BYTES,
            KnowledgeError::upload_too_large,
        )
        .await?;
        let (name, cat, body) = parse_multipart_body(&bytes, &boundary);
        if let Some(name) = name {
            file_name = name;
        }
        if let Some(cat) = cat {
            category = cat;
        }
        if let Some(body) = body {
            content = body;
        }
    } else if is_json {
        let bytes = read_body(
            request,
            MAX_JSON_BODY_BYTES,
            KnowledgeError::payload_too_large,
        )
        .await?;
        let body: Value = if bytes.is_empty() {
            Value::Object(Map::new())
        } else {
            serde_json::from_slice(&bytes).map_err(|_| KnowledgeError::invalid_json())?
        };
        let name = body
            .get("name")
            .filter(|value| js_truthy(value))
            .or_else(|| body.get("doc_name").filter(|value| js_truthy(value)));
        if let Some(name) = name {
            file_name = js_trim(&js_string(name)).to_owned();
        }
        category = js_slice(&js_trim(&string_or(body.get("category"), "geral")), 60);
        if let Some(Value::String(value)) = body.get("content") {
            content = value.clone();
        }
    }
    if js_trim(&content).is_empty() {
        return Err(KnowledgeError::detail(
            StatusCode::BAD_REQUEST,
            "Arquivo vazio ou formato de texto não legível para indexação.",
        ));
    }
    let owner = session.username.clone();
    let created = run_knowledge_write(&state, move |repo| {
        let now = repo.now_iso()?;
        let doc = build_upload_document(&file_name, &category, &content, &now);
        let event = rag_upsert_event(&owner, &doc);
        repo.index_document_with_rag(&doc, &event, &now)
    })
    .await?;
    let name = created.get("name").and_then(Value::as_str).unwrap_or("");
    let workspace = rag_workspace_for_owner(&session.username);
    let pending = flush_rag_outbox(&state, 50).await.unwrap_or_else(|_| {
        vec![json!({ "workspace_slug": workspace.clone(), "source_ref": name })]
    });
    let still_pending = pending.iter().any(|event| {
        event.get("workspace_slug").and_then(Value::as_str) == Some(workspace.as_str())
            && event.get("source_ref").and_then(Value::as_str) == Some(name)
    });
    let mut response = upload_response(&created);
    if let Some(map) = response.as_object_mut() {
        map.insert("rag_indexed".to_owned(), Value::Bool(!still_pending));
        map.insert("vector_sync_pending".to_owned(), Value::Bool(still_pending));
    }
    Ok((StatusCode::CREATED, Json(response)))
}
// 4. `POST /knowledge/index-folder` sob lease (disco + path guard).
async fn index_folder(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<Json<Value>, KnowledgeError> {
    let body = json_body(body)?;
    let raw_folder = js_trim(&string_or(body.get("folder_path"), "")).to_owned();
    let category = js_slice(&js_trim(&string_or(body.get("category"), "projeto")), 60);
    if raw_folder.is_empty() {
        return Err(KnowledgeError::detail(
            StatusCode::BAD_REQUEST,
            "Informe o caminho relativo da pasta dentro do workspace.",
        ));
    }
    let base = std::env::current_dir()
        .map_err(|_| ApiError::internal("Falha ao resolver o diretório do workspace."))?;
    // Leitura de disco é bloqueante: fora do runtime assíncrono.
    let scan_folder = raw_folder.clone();
    let scan_category = category.clone();
    let files = tokio::task::spawn_blocking(move || {
        scan_knowledge_folder(&base, &scan_folder, &scan_category)
    })
    .await
    .map_err(|_| ApiError::internal("Tarefa de leitura da pasta falhou."))??;
    let indexed_count = files.len();
    let owner = session.username.clone();
    let file_refs = run_knowledge_write(&state, move |repo| {
        let now = repo.now_iso()?;
        let docs: Vec<Value> = files
            .iter()
            .map(|file| build_folder_document(file, &now))
            .collect();
        let rag_events: Vec<Value> = docs
            .iter()
            .map(|doc| rag_upsert_event(&owner, doc))
            .collect();
        let refs = docs
            .iter()
            .filter_map(|doc| doc.get("name").and_then(Value::as_str).map(str::to_owned))
            .collect::<Vec<_>>();
        repo.replace_documents_with_rag(&docs, &rag_events, &now)?;
        Ok(refs)
    })
    .await?;

    // A outbox é gravada junto com os documentos. Se o Worker estiver offline,
    // a operação permanece no SQLite e será retomada na próxima chamada RAG.
    let workspace = rag_workspace_for_owner(&session.username);
    let pending = flush_rag_outbox(&state, 100).await.unwrap_or_else(|_| {
        file_refs
            .iter()
            .map(|name| {
                json!({
                    "workspace_slug": workspace.clone(),
                    "source_ref": name,
                })
            })
            .collect()
    });
    let rag_failed_count = pending
        .iter()
        .filter(|event| {
            event.get("workspace_slug").and_then(Value::as_str) == Some(workspace.as_str())
                && event
                    .get("source_ref")
                    .and_then(Value::as_str)
                    .is_some_and(|source| file_refs.iter().any(|name| name == source))
        })
        .count();
    let rag_indexed_count = indexed_count.saturating_sub(rag_failed_count);
    Ok(Json(json!({
        "status": "indexed",
        "folder": raw_folder,
        "indexed_count": indexed_count,
        "rag_indexed": rag_failed_count == 0,
        "rag_indexed_count": rag_indexed_count,
        "rag_failed_count": rag_failed_count,
    })))
}
// 12. `PUT /brain/settings` sob lease (flags do Node via header interno).
async fn update_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<BrainSettingsResponse>, KnowledgeError> {
    // O header interno do proxy traz as flags atuais na topologia Fase 4. No
    // frontdoor ele não vem: as flags existentes são lidas do próprio SQLite
    // para não zerar/divergir o restante do objeto.
    let incoming: Option<Value> = match headers.get(SECURITY_FLAGS_HEADER) {
        Some(_) => {
            let raw = required_header(
                &headers,
                SECURITY_FLAGS_HEADER,
                MAX_SECURITY_FLAGS_HEADER_BYTES,
                "invalid_security_flags_header",
            )?;
            Some(serde_json::from_str(raw).map_err(|_| {
                ApiError::bad_request(
                    "invalid_security_flags_header",
                    format!(
                        "Header {SECURITY_FLAGS_HEADER} deve ser o JSON das flags de segurança."
                    ),
                )
            })?)
        }
        None => None,
    };
    let auto_distill_enabled = body_value(body)
        .get("auto_distill_enabled")
        .map(js_truthy)
        .unwrap_or(false);
    run_knowledge_write(&state, move |repo| {
        let now = repo.now_iso()?;
        let current = match incoming {
            Some(flags) => flags,
            None => repo.load_security_flags()?,
        };
        let flags = security_flags_payload(&current, auto_distill_enabled);
        repo.save_settings(&flags, &now)
    })
    .await?;
    Ok(Json(BrainSettingsResponse {
        auto_distill_enabled,
    }))
}
// Mesma ordem do objeto literal de `knowledgeRouter.ts` em `persistStateNamespace`.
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
    map.insert(
        "onboardingCompleted".to_owned(),
        boolean("onboardingCompleted"),
    );
    map.insert(
        "brainAutoDistill".to_owned(),
        Value::Bool(auto_distill_enabled),
    );
    Value::Object(map)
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
            sqlx::query(statement)
                .execute(builder.pool())
                .await
                .unwrap();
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
        seed_namespace(
            &builder,
            "security_flags",
            &json!({"brainAutoDistill": false}),
        )
        .await;
        let fixture = builder.finish().await;
        (
            AppState::new("4.2.1").with_storage(fixture.db.clone()),
            fixture,
        )
    }
    fn knowledge_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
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
        assert!(response.json["memories"]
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
            (
                Method::POST,
                "/api/v1/knowledge/index-text",
                Some("{}"),
                StatusCode::NOT_FOUND,
            ),
            (
                Method::DELETE,
                "/api/v1/knowledge/documents/arquitetura.md",
                None,
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/brain/memories",
                Some("{}"),
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::POST,
                "/api/v1/brain/distill",
                Some("{}"),
                StatusCode::NOT_FOUND,
            ),
            (
                Method::PUT,
                "/api/v1/brain/memories/m1",
                Some("{}"),
                StatusCode::NOT_FOUND,
            ),
            (
                Method::DELETE,
                "/api/v1/brain/memories/m1",
                None,
                StatusCode::NOT_FOUND,
            ),
            (
                Method::PUT,
                "/api/v1/brain/settings",
                Some("{}"),
                StatusCode::NOT_FOUND,
            ),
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
    async fn send_raw(
        state: AppState,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
        content_type: &str,
        body: Vec<u8>,
    ) -> Response {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let request = builder
            .header(header::CONTENT_TYPE, content_type)
            .body(Body::from(body))
            .unwrap();
        let response = build_app(state).oneshot(request).await.unwrap();
        let status = response.status();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let body = String::from_utf8_lossy(&body).into_owned();
        let json = serde_json::from_str(&body).unwrap_or(Value::Null);
        Response { status, json }
    }
    #[test]
    fn basename_e_extensao_seguem_o_algoritmo_do_node() {
        // `path.basename` do Node só trata `\` como separador no Windows.
        let windows_path = r"C:\pasta\arquivo.md";
        if cfg!(windows) {
            assert_eq!(super::js_basename(windows_path), "arquivo.md");
        } else {
            assert_eq!(super::js_basename(windows_path), windows_path);
        }
        assert_eq!(super::js_basename("a/b/c.tar.gz"), "c.tar.gz");
        assert_eq!(super::js_extname("a/b/c.tar.gz"), ".gz");
        assert_eq!(super::js_extname(".bashrc"), "");
        assert_eq!(super::js_extname("arquivo."), ".");
        assert_eq!(super::js_extname("sem_extensao"), "");
    }
    #[test]
    fn boundary_multipart_e_o_mesmo_do_express() {
        assert_eq!(
            super::multipart_boundary("multipart/form-data; boundary=----abc123"),
            Some("----abc123".to_owned())
        );
        assert_eq!(
            super::multipart_boundary("multipart/form-data; boundary=\"quoted\"; charset=utf-8"),
            Some("quoted".to_owned())
        );
        assert_eq!(super::multipart_boundary("multipart/form-data"), None);
    }
    #[test]
    fn parse_multipart_pega_ultimo_arquivo_e_categoria() {
        let raw = concat!(
            "--b\r\n",
            "Content-Disposition: form-data; name=\"category\"\r\n\r\n",
            " projeto \r\n",
            "--b\r\n",
            "Content-Disposition: form-data; name=\"file\"; filename=\"dir/nota.md\"\r\n",
            "Content-Type: text/markdown\r\n\r\n",
            "conteúdo do arquivo\r\n",
            "--b\r\n",
            "Content-Disposition: form-data; name=\"file\"; filename=\"outro.txt\"\r\n\r\n",
            "último vence\r\n",
            "--b--\r\n"
        );
        let (name, category, content) = super::parse_multipart_body(raw.as_bytes(), "b");
        assert_eq!(name.as_deref(), Some("outro.txt"));
        assert_eq!(category.as_deref(), Some("projeto"));
        assert_eq!(content.as_deref(), Some("último vence"));
    }
    #[test]
    fn path_guard_aceita_dentro_e_recusa_fora_git_e_nul() {
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path();
        let inside = super::resolve_safe_project_path(base, "sub/pasta").unwrap();
        assert!(inside.starts_with(base));
        assert!(super::resolve_safe_project_path(base, "../fora").is_err());
        assert!(super::resolve_safe_project_path(base, "a/.git/config").is_err());
        assert!(super::resolve_safe_project_path(base, "a\0b").is_err());
        assert!(super::resolve_safe_project_path(base, "  ").is_err());
        #[cfg(windows)]
        assert!(super::resolve_safe_project_path(base, "C:/Windows").is_err());
    }
    #[test]
    fn scan_folder_filtra_extensao_e_tamanho_como_o_express() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("docs");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("a.md"), "primeiro").unwrap();
        std::fs::write(folder.join("b.json"), "{\"x\":1}").unwrap();
        std::fs::write(folder.join("ignorado.bin"), "nope").unwrap();
        std::fs::write(folder.join("grande.txt"), vec![b'x'; 150_001]).unwrap();
        let mut files = super::scan_knowledge_folder(dir.path(), "docs", "projeto").unwrap();
        files.sort_by(|a, b| a.rel_name.cmp(&b.rel_name));
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].rel_name, "docs/a.md");
        assert_eq!(files[0].file_type, "md");
        assert_eq!(files[0].size_bytes, 8);
        assert_eq!(files[1].rel_name, "docs/b.json");
        assert!(super::scan_knowledge_folder(dir.path(), "nao-existe", "x").is_err());
        assert!(super::scan_knowledge_folder(dir.path(), "../fora", "x").is_err());
    }
    #[tokio::test]
    async fn upload_multipart_grava_sob_lease() {
        let (state, fixture) = knowledge_app().await;
        let (writer, _lease_dir) = knowledge_writer(fixture.db.path(), 500);
        let state = state.with_knowledge_writer(writer);
        let raw = concat!(
            "--b\r\n",
            "Content-Disposition: form-data; name=\"category\"\r\n\r\n",
            "projeto\r\n",
            "--b\r\n",
            "Content-Disposition: form-data; name=\"file\"; filename=\"guia/nota.md\"\r\n\r\n",
            "linha ção\r\n",
            "--b--\r\n"
        );
        let response = send_raw(
            state,
            Method::POST,
            "/api/v1/knowledge/upload",
            &[("x-calmon-session", SESSION)],
            "multipart/form-data; boundary=b",
            raw.as_bytes().to_vec(),
        )
        .await;
        assert_eq!(response.status, StatusCode::CREATED, "{:?}", response.json);
        assert_eq!(response.json["status"], "indexed");
        assert_eq!(response.json["name"], "nota.md");
        assert_eq!(response.json["category"], "projeto");
        assert_eq!(response.json["content"], "linha ção");
        assert_eq!(response.json["size_bytes"], "linha ção".len());
        let repo = calmon_storage::KnowledgeRepository::writable(fixture.db.path()).unwrap();
        let docs = repo.load_knowledge_docs().unwrap();
        assert_eq!(docs[0]["name"], "nota.md");
    }
    #[tokio::test]
    async fn upload_json_e_400_vazio_e_413_acima_de_5mb() {
        let (state, fixture) = knowledge_app().await;
        let (writer, _lease_dir) = knowledge_writer(fixture.db.path(), 500);
        let state = state.with_knowledge_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let json = send_raw(
            state.clone(),
            Method::POST,
            "/api/v1/knowledge/upload",
            &auth,
            "application/json",
            br#"{"name":"  nota.txt  ","content":"abc"}"#.to_vec(),
        )
        .await;
        assert_eq!(json.status, StatusCode::CREATED);
        assert_eq!(json.json["name"], "nota.txt");
        assert_eq!(json.json["file_type"], "txt");
        let empty = send_raw(
            state.clone(),
            Method::POST,
            "/api/v1/knowledge/upload",
            &auth,
            "multipart/form-data; boundary=b",
            b"--b\r\nContent-Disposition: form-data; name=\"x\"\r\n\r\n\r\n--b--\r\n".to_vec(),
        )
        .await;
        assert_eq!(empty.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            empty.json,
            json!({
                "detail": "Arquivo vazio ou formato de texto não legível para indexação.",
                "code": "api_error",
            })
        );
        let mut oversized = Vec::from(&b"--b\r\n\r\n"[..]);
        oversized.extend(vec![b'x'; 5 * 1024 * 1024]);
        let too_large = send_raw(
            state,
            Method::POST,
            "/api/v1/knowledge/upload",
            &auth,
            "multipart/form-data; boundary=b",
            oversized,
        )
        .await;
        assert_eq!(too_large.status, StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(
            too_large.json,
            json!({
                "detail": "Arquivo excede o limite máximo de 5 MB.",
                "code": "api_error",
            })
        );
    }
    #[tokio::test]
    async fn upload_e_index_folder_sem_sessao_respondem_401() {
        let (state, fixture) = knowledge_app().await;
        let (writer, _lease_dir) = knowledge_writer(fixture.db.path(), 500);
        let state = state.with_knowledge_writer(writer);
        for (method, uri) in [
            (Method::POST, "/api/v1/knowledge/upload"),
            (Method::POST, "/api/v1/knowledge/index-folder"),
        ] {
            let response = send(state.clone(), method.clone(), uri, &[], Some("{}")).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
        }
    }
    #[tokio::test]
    async fn index_folder_valida_caminho_e_corpo_json() {
        let (state, fixture) = knowledge_app().await;
        let (writer, _lease_dir) = knowledge_writer(fixture.db.path(), 500);
        let state = state.with_knowledge_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let empty = send(
            state.clone(),
            Method::POST,
            "/api/v1/knowledge/index-folder",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(empty.status, StatusCode::BAD_REQUEST);
        assert_eq!(empty.json["code"], "api_error");
        let escape = send(
            state.clone(),
            Method::POST,
            "/api/v1/knowledge/index-folder",
            &auth,
            Some(r#"{"folder_path":"../fora"}"#),
        )
        .await;
        assert_eq!(escape.status, StatusCode::BAD_REQUEST);
        let missing = send(
            state,
            Method::POST,
            "/api/v1/knowledge/index-folder",
            &auth,
            Some(r#"{"folder_path":"nao-existe-contrato"}"#),
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.json["code"], "not_found");
    }
}

#[cfg(test)]
mod rag_workspace_scope_tests {
    use super::rag_workspace_for_owner;

    #[test]
    fn rag_workspace_is_stable_and_separates_owners() {
        assert_eq!(rag_workspace_for_owner("admin"), "default");
        assert_eq!(rag_workspace_for_owner(""), "default");
        assert_eq!(
            rag_workspace_for_owner("ana"),
            rag_workspace_for_owner("ana")
        );
        assert_ne!(
            rag_workspace_for_owner("ana"),
            rag_workspace_for_owner("maria")
        );
        assert!(rag_workspace_for_owner("ana").len() <= 64);
    }
}
