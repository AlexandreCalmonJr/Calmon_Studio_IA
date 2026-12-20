//! Domínio `studio-extensions` (server/routes/studioExtensionsRouter.ts) —
//! Lote M da Fase 4.
//!
//! ## Enumeração das 28 rotas (todas com `requireAuth`)
//!
//! | # | Rota | Estado Node / SQLite | Corpo/resposta | Situação |
//! |---|---|---|---|---|
//! | 1 | `GET /chat/folders` | lê `chat_folders` | `{folders}` | **migrada** |
//! | 2 | `POST /chat/folders` | grava `chat_folders` | `{folder}`; 201/400 | **migrada sob flag** |
//! | 3 | `PATCH /chat/folders/:id` | grava `chat_folders` | `{folder}`; 200/404 | **migrada sob flag** |
//! | 4 | `DELETE /chat/folders/:id` | grava `chat_folders` + `chat_sessions` | `{deleted:true}`; 200/404 | **migrada sob flag** |
//! | 5 | `GET /studio-projects` | lê `studio_projects` + contagem | `{projects}` | **migrada** |
//! | 6 | `GET /studio-projects/:id` | lê projeto + documentos | `{project}`; 200/404 | **migrada** |
//! | 7 | `POST /studio-projects` | grava `studio_projects` | `{project}`; 201/400 | **migrada sob flag** |
//! | 8 | `PATCH /studio-projects/:id` | grava `studio_projects` | `{project}`; 200/404 | **migrada sob flag** |
//! | 9 | `DELETE /studio-projects/:id` | grava `studio_projects` + `chat_sessions` | `{deleted:true}`; 200/404 | **migrada sob flag** |
//! | 10 | `POST /studio-projects/:id/documents` | grava documento + chunks + reindex semântico pelo worker | `{document,chunks_indexed,embedding_model}`; 201/400/404 | **migrada sob flag** |
//! | 11 | `POST /studio-projects/:id/documents/upload` | base64 + extração PDF/DOCX + IA + grava | idem + `extractor`; 201/400/404 | adiada (binário + IA) |
//! | 12 | `DELETE /studio-projects/:id/documents/:docId` | grava `studio_project_documents` | `{deleted:true}`; 200/404 | **migrada sob flag** |
//! | 13 | `GET /prompts` | lê `prompt_templates` (+ seed incidental) | `{prompts}` | **migrada (503 se seed pendente)** |
//! | 14 | `POST /prompts` | grava `prompt_templates` + `prompt_versions` | `{prompt}`; 201/400 | **migrada sob flag** |
//! | 15 | `PATCH /prompts/:id` | grava as duas tabelas | `{prompt}`; 200/404 | **migrada sob flag** |
//! | 16 | `DELETE /prompts/:id` | grava `prompt_templates` | `{deleted:true}`; 200/404 | **migrada sob flag** |
//! | 17 | `GET /prompts/:id/versions` | lê `prompt_versions` | `{versions}` | **migrada** |
//! | 18 | `POST /prompts/:id/use` | grava `prompt_templates` | `{updated}` | **migrada sob flag** |
//! | 19 | `GET /artifacts/:id/versions` | lê `artifact_versions` | `{versions}` | **migrada** |
//! | 20 | `POST /artifacts/:id/versions` | grava `artifact_versions` | `{version}`; 201/400 | **migrada sob flag** |
//! | 21 | `POST /artifacts/inline-edit` | IA + grava versões | `{version,updated_content,model_used,diff}`; 200/400/502 | **migrada sob flag** |
//! | 22 | `POST /system/provider-diagnostics` | probes Gemini/Ollama + cofre | `{checked_at,active_default_model,providers}` | adiada (rede/IA + cofre) |
//! | 23 | `GET /usage/quotas` | lê `user_quotas` + `usage_ledger` | `{quota,usage,evaluation,postgres,team_quotas?}` | **migrada** |
//! | 24 | `PUT /usage/quotas` | grava `user_quotas` | idem | **migrada sob flag** |
//! | 25 | `GET /usage/pgvector-schema` | nenhum (constantes) | `{version,sql,readiness}` | **migrada** |
//! | 26 | `GET /studios/preferences` | lê `studio_module_usage` | `{preferences}` | **migrada** |
//! | 27 | `POST /studios/preferences/visit` | grava `studio_module_usage` | `{preference}`; 200/400 | **migrada sob flag** |
//! | 28 | `POST /studios/preferences/favorite` | grava `studio_module_usage` | `{preference}`; 200/400 | **migrada sob flag** |
//!
//! ## Fronteira
//!
//! - `POST /studio-projects/:id/documents` grava o documento e os chunks
//!   locais (`chunkDocumentForRag` + `computeLocalHashEmbedding`) e, quando há
//!   vetorização disponível, refaz os embeddings pelo worker Python
//!   (`POST /embeddings`, até 24 chunks). Worker offline mantém o índice local,
//!   como o `catch` do Node.
//! - `.../documents/upload` recebe base64, extrai texto de PDF/DOCX e indexa.
//! - `POST /system/provider-diagnostics` faz probes HTTP reais e lê o cofre.
//! - `GET /prompts`: quando o owner ainda não tem prompts, o repositório Node
//!   semeia 3 modelos (escrita incidental). O Axum não escreve em leitura:
//!   responde **503** e o proxy cai no Express, que mantém o seed. Depois do
//!   seed a leitura é servida pelo Axum.
//!
//! ## IA
//!
//! `inline-edit` usa o `AssistantRuntime` OpenAI-compatible injetado
//! (`AppState.assistant_loop`) numa chamada única sem ferramentas, com a mesma
//! instrução de sistema e o mesmo prompt do Node. Sem runtime a rota responde
//! **502** com a mensagem do Node sem provedor; falhas do provedor viram 502
//! com a mensagem redigida (`redactSecrets`).
//!
//! ## Escrita
//!
//! Só com `CALMON_RUST_WRITES` contendo `studio-extensions`: lease → epoch →
//! conexão gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Sem a flag
//! as 17 rotas de escrita não existem aqui e o Express atende como hoje.

use axum::extract::{Extension, Path, State};
use axum::http::StatusCode;
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use calmon_services::python_worker::{PythonWorker, PythonWorkerConfig};
use calmon_storage::{
    is_js_whitespace, js_len, js_number_json, js_slice, js_slice_range, js_string, js_to_fixed,
    js_trim, js_truthy, postgres_readiness, StorageError, StudioExtensionsRepository,
    PGVECTOR_MIGRATION_SQL, PGVECTOR_SCHEMA_VERSION,
};
use serde_json::{json, Map, Value};

use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, Role, SessionUser,
};
use crate::control_plane::clock::system_now_ms;
use crate::control_plane::redaction::redact_secrets;
use crate::error::ApiError;
use crate::state::AppState;

/// Instrução de sistema do inline edit (mesma do Node).
const INLINE_EDIT_SYSTEM: &str = "Você é o editor inline do Canvas do Calmon Studio. Retorne exclusivamente o código ou texto transformado, limpo e pronto para substituição direta.";

/// Mensagem do `runHybridInference` do Node quando não há provedor de IA.
const NO_AI_PROVIDER: &str = "Nenhum provedor de IA disponível. Configure uma chave de API em Configurações > Chaves de API ou instale um modelo local no Ollama.";

/// Fallback do `catch` de `POST /artifacts/inline-edit`.
const INLINE_EDIT_FALLBACK: &str = "Não foi possível aplicar edição inline com IA.";

pub fn router(state: AppState) -> Router<AppState> {
    let writes_enabled = state.studio_extensions_writer.is_some();
    let mut routes = Router::new()
        // --- leituras migradas ---
        .route("/api/v1/chat/folders", get(list_folders))
        .route("/api/v1/studio-projects", get(list_projects))
        .route("/api/v1/studio-projects/{id}", get(get_project))
        .route("/api/v1/prompts", get(list_prompts))
        .route("/api/v1/prompts/{id}/versions", get(list_prompt_versions))
        .route(
            "/api/v1/artifacts/{id}/versions",
            get(list_artifact_versions),
        )
        .route("/api/v1/usage/quotas", get(get_quotas))
        .route("/api/v1/usage/pgvector-schema", get(pgvector_schema))
        .route("/api/v1/studios/preferences", get(list_preferences));
    if writes_enabled {
        routes = routes
            .route("/api/v1/chat/folders", post(create_folder))
            .route(
                "/api/v1/chat/folders/{id}",
                axum::routing::patch(update_folder).delete(delete_folder),
            )
            .route("/api/v1/studio-projects", post(create_project))
            .route(
                "/api/v1/studio-projects/{id}",
                axum::routing::patch(update_project).delete(delete_project),
            )
            .route(
                "/api/v1/studio-projects/{id}/documents",
                post(add_project_document),
            )
            .route(
                "/api/v1/studio-projects/{id}/documents/{doc_id}",
                axum::routing::delete(delete_project_document),
            )
            .route("/api/v1/prompts", post(create_prompt))
            .route(
                "/api/v1/prompts/{id}",
                axum::routing::patch(update_prompt).delete(delete_prompt),
            )
            .route("/api/v1/prompts/{id}/use", post(use_prompt))
            .route(
                "/api/v1/artifacts/{id}/versions",
                post(save_artifact_version),
            )
            .route("/api/v1/artifacts/inline-edit", post(inline_edit))
            .route("/api/v1/usage/quotas", put(put_quotas))
            .route("/api/v1/studios/preferences/visit", post(visit_preference))
            .route(
                "/api/v1/studios/preferences/favorite",
                post(favorite_preference),
            );
    }
    let routes = routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    Router::new().merge(routes)
}

/// Erros do domínio: `Api` cobre 401/403/503/500 no envelope
/// `{detail,error,code}`; `Detail` reproduz o `{detail, code}` do wrapper do
/// Express quando o handler responde só `{detail}`.
enum StudioExtensionsError {
    Api(ApiError),
    Detail {
        status: StatusCode,
        code: &'static str,
        detail: String,
    },
}

impl From<ApiError> for StudioExtensionsError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl IntoResponse for StudioExtensionsError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Detail {
                status,
                code,
                detail,
            } => (status, Json(json!({ "detail": detail, "code": code }))).into_response(),
        }
    }
}

fn bad_request(detail: impl Into<String>) -> StudioExtensionsError {
    StudioExtensionsError::Detail {
        status: StatusCode::BAD_REQUEST,
        code: "api_error",
        detail: detail.into(),
    }
}

fn not_found(detail: impl Into<String>) -> StudioExtensionsError {
    StudioExtensionsError::Detail {
        status: StatusCode::NOT_FOUND,
        code: "not_found",
        detail: detail.into(),
    }
}

fn bad_gateway(detail: impl Into<String>) -> StudioExtensionsError {
    StudioExtensionsError::Detail {
        status: StatusCode::BAD_GATEWAY,
        code: "api_error",
        detail: detail.into(),
    }
}

fn storage_path(state: &AppState) -> Result<std::path::PathBuf, StudioExtensionsError> {
    state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| {
            ApiError::service_unavailable("Storage SQLite não configurado para studio-extensions.")
                .into()
        })
}

fn storage_error(err: StorageError) -> StudioExtensionsError {
    tracing::warn!(error = %err, "falha ao consultar studio-extensions no SQLite");
    ApiError::internal("Falha ao consultar os dados de studio-extensions.").into()
}

fn body_value(body: Option<Json<Value>>) -> Value {
    match body {
        Some(Json(value)) => value,
        None => Value::Object(Map::new()),
    }
}

/// `String(value)` do JS (null → "null").
fn js_to_string(value: &Value) -> String {
    match value {
        Value::Null => "null".to_owned(),
        other => js_string(other),
    }
}

/// `String(value || '')`.
fn string_or_empty(value: Option<&Value>) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => String::new(),
    }
}

/// Lê o banco read-only numa tarefa bloqueante (`rusqlite` é síncrono).
async fn run_read<T, F>(state: &AppState, op: F) -> Result<T, StudioExtensionsError>
where
    T: Send + 'static,
    F: FnOnce(&StudioExtensionsRepository) -> Result<T, StorageError> + Send + 'static,
{
    let path = storage_path(state)?;
    tokio::task::spawn_blocking(move || {
        let repo = StudioExtensionsRepository::read_only(path)?;
        op(&repo)
    })
    .await
    .map_err(|err| {
        ApiError::internal(format!(
            "Tarefa de leitura de studio-extensions falhou: {err}"
        ))
    })?
    .map_err(storage_error)
}

/// Executa uma escrita sob lease (`spawn_blocking`: rusqlite é síncrono).
async fn run_write<T, F>(state: &AppState, op: F) -> Result<T, StudioExtensionsError>
where
    T: Send + 'static,
    F: FnOnce(&StudioExtensionsRepository) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.studio_extensions_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de studio-extensions não configurado (CALMON_RUST_WRITES=studio-extensions).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = StudioExtensionsRepository::writable(db_path)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| {
        ApiError::internal(format!(
            "Tarefa de escrita de studio-extensions falhou: {err}"
        ))
    })?
    .map_err(|err| StudioExtensionsError::Api(err.into_api_error(domain)))
}

// ------------------------------------------------------------------ leituras

/// 1. `GET /chat/folders`.
async fn list_folders(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let owner = user.username;
    let folders = run_read(&state, move |repo| repo.list_folders(&owner)).await?;
    Ok(Json(json!({ "folders": folders })))
}

/// 5. `GET /studio-projects`.
async fn list_projects(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let owner = user.username;
    let projects = run_read(&state, move |repo| repo.list_projects(&owner)).await?;
    Ok(Json(json!({ "projects": projects })))
}

/// 6. `GET /studio-projects/:id`.
async fn get_project(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let owner = user.username;
    let project = run_read(&state, move |repo| repo.get_project(&owner, &id, true)).await?;
    let Some(project) = project else {
        return Err(not_found("Projeto do Estúdio não encontrado."));
    };
    Ok(Json(json!({ "project": project })))
}

/// 13. `GET /prompts` (sem o seed incidental: 503 quando o seed está pendente).
async fn list_prompts(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let owner = user.username;
    let (count, prompts) = run_read(&state, move |repo| {
        Ok((repo.count_prompts(&owner)?, repo.list_prompts(&owner)?))
    })
    .await?;
    if count == 0 {
        return Err(ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "state_unavailable",
            "Biblioteca de prompts ainda não semeada: o Express cria os modelos iniciais.",
        )
        .into());
    }
    Ok(Json(json!({ "prompts": prompts })))
}

/// 17. `GET /prompts/:id/versions`.
async fn list_prompt_versions(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let owner = user.username;
    let versions = run_read(&state, move |repo| repo.list_prompt_versions(&owner, &id)).await?;
    Ok(Json(json!({ "versions": versions })))
}

/// 19. `GET /artifacts/:id/versions`.
async fn list_artifact_versions(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let owner = user.username;
    let versions = run_read(&state, move |repo| repo.list_artifact_versions(&owner, &id)).await?;
    Ok(Json(json!({ "versions": versions })))
}

/// 23. `GET /usage/quotas`.
async fn get_quotas(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let owner = user.username;
    let is_admin = user.role == Role::Admin;
    let payload = run_read(&state, move |repo| quota_payload(repo, &owner, is_admin)).await?;
    Ok(Json(payload))
}

/// 25. `GET /usage/pgvector-schema` (constantes puras).
async fn pgvector_schema() -> Json<Value> {
    Json(json!({
        "version": PGVECTOR_SCHEMA_VERSION,
        "sql": PGVECTOR_MIGRATION_SQL,
        "readiness": postgres_readiness()
    }))
}

/// 26. `GET /studios/preferences`.
async fn list_preferences(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let owner = user.username;
    let preferences = run_read(&state, move |repo| repo.list_studio_preferences(&owner)).await?;
    Ok(Json(json!({ "preferences": preferences })))
}

/// Corpo comum de `GET`/`PUT /usage/quotas`: snapshot + postgres + equipe (admin).
fn quota_payload(
    repo: &StudioExtensionsRepository,
    owner: &str,
    is_admin: bool,
) -> Result<Value, StorageError> {
    let snapshot = repo.check_user_quota(owner)?;
    let mut out = snapshot.as_object().cloned().unwrap_or_default();
    out.insert("postgres".to_owned(), postgres_readiness());
    if is_admin {
        out.insert("team_quotas".to_owned(), repo.list_all_user_quotas()?);
    }
    Ok(Value::Object(out))
}

// ------------------------------------------------------------------ escritas

/// 2. `POST /chat/folders` (201/400).
async fn create_folder(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), StudioExtensionsError> {
    let body = body_value(body);
    let name = string_or_empty(body.get("name")).trim().to_owned();
    if name.is_empty() {
        return Err(bad_request("Informe o nome da pasta."));
    }
    let mut input = Map::new();
    input.insert("name".to_owned(), Value::from(name));
    if let Some(Value::String(color)) = body.get("color") {
        input.insert("color".to_owned(), Value::from(color.clone()));
    }
    let owner = user.username;
    let input = Value::Object(input);
    let folder = run_write(&state, move |repo| repo.create_folder(&owner, &input)).await?;
    Ok((StatusCode::CREATED, Json(json!({ "folder": folder }))))
}

/// 3. `PATCH /chat/folders/:id` (200/404).
async fn update_folder(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let body = body_value(body);
    let mut patch = Map::new();
    for key in ["name", "color"] {
        if let Some(value) = body.get(key) {
            patch.insert(key.to_owned(), Value::from(js_to_string(value)));
        }
    }
    if let Some(Value::Number(position)) = body.get("position") {
        patch.insert("position".to_owned(), Value::Number(position.clone()));
    }
    let owner = user.username;
    let patch = Value::Object(patch);
    let folder = run_write(&state, move |repo| repo.update_folder(&owner, &id, &patch)).await?;
    let Some(folder) = folder else {
        return Err(not_found("Pasta não encontrada."));
    };
    Ok(Json(json!({ "folder": folder })))
}

/// 4. `DELETE /chat/folders/:id` (200/404).
async fn delete_folder(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let owner = user.username;
    let deleted = run_write(&state, move |repo| repo.delete_folder(&owner, &id)).await?;
    if !deleted {
        return Err(not_found("Pasta não encontrada."));
    }
    Ok(Json(json!({ "deleted": true })))
}

/// 7. `POST /studio-projects` (201/400).
async fn create_project(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), StudioExtensionsError> {
    let body = body_value(body);
    let name = string_or_empty(body.get("name")).trim().to_owned();
    if name.is_empty() {
        return Err(bad_request("Informe o nome do projeto."));
    }
    // Conversões do router Express (o repositório reaplica trim/slice).
    let mut input = Map::new();
    input.insert("name".to_owned(), Value::from(name));
    for key in [
        "description",
        "system_instructions",
        "default_model",
        "default_agent_role",
        "color",
    ] {
        match body.get(key) {
            Some(value) if js_truthy(value) => {
                input.insert(key.to_owned(), Value::from(js_string(value)));
            }
            _ => {
                let fallback = match key {
                    "default_agent_role" => "calmon_master",
                    "color" => "#3b82f6",
                    _ => "",
                };
                input.insert(key.to_owned(), Value::from(fallback));
            }
        }
    }
    let owner = user.username;
    let input = Value::Object(input);
    let project = run_write(&state, move |repo| repo.create_project(&owner, &input)).await?;
    Ok((StatusCode::CREATED, Json(json!({ "project": project }))))
}

/// 8. `PATCH /studio-projects/:id` (200/404).
async fn update_project(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let body = body_value(body);
    let mut patch = Map::new();
    for key in [
        "name",
        "description",
        "system_instructions",
        "default_model",
        "default_agent_role",
        "color",
    ] {
        if let Some(value) = body.get(key) {
            patch.insert(key.to_owned(), Value::from(js_to_string(value)));
        }
    }
    let owner = user.username;
    let patch = Value::Object(patch);
    let project = run_write(&state, move |repo| repo.update_project(&owner, &id, &patch)).await?;
    let Some(project) = project else {
        return Err(not_found("Projeto do Estúdio não encontrado."));
    };
    Ok(Json(json!({ "project": project })))
}

/// 9. `DELETE /studio-projects/:id` (200/404).
async fn delete_project(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let owner = user.username;
    let deleted = run_write(&state, move |repo| repo.delete_project(&owner, &id)).await?;
    if !deleted {
        return Err(not_found("Projeto do Estúdio não encontrado."));
    }
    Ok(Json(json!({ "deleted": true })))
}

// -------------------------------------------------- documentos de projeto (RAG)

/// `LOCAL_EMBEDDING_DIMS` de `projectSemanticRag.ts` (embedding híbrido local).
const LOCAL_EMBEDDING_DIMS: usize = 256;
/// `chunkDocumentForRag(text, 650, 100)`.
const DOCUMENT_CHUNK_SIZE: usize = 650;
const DOCUMENT_CHUNK_OVERLAP: usize = 100;
/// `maxRemoteChunks`: teto de chunks vetorizados pelo provedor por documento.
const MAX_REMOTE_CHUNKS: usize = 24;
/// Modelo do embedding híbrido local (`computeLocalHashEmbedding`).
const LOCAL_EMBEDDING_MODEL: &str = "local-hybrid-256";

/// Resultado da reindexação semântica (`reindexProjectDocumentSemantic`).
struct SemanticIndex {
    chunks_indexed: i64,
    embedding_model: String,
}

/// Chunk pronto para gravação em `studio_project_chunks`.
struct ChunkRow {
    content: String,
    /// Vetor já no formato JSON (array de números).
    embedding: Value,
    model: String,
}

/// `crypto.randomBytes(bytes).toString('hex')`.
fn random_hex(bytes: usize) -> String {
    let mut buffer = vec![0_u8; bytes];
    let _ = getrandom::getrandom(&mut buffer);
    buffer.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// 10. `POST /studio-projects/:id/documents` (201/400/404).
///
/// Porte fiel do handler do Node: valida título/conteúdo, grava o documento e
/// os chunks locais sob o lease e, quando há vetorização disponível, refaz os
/// embeddings pelo worker Python (`POST /embeddings`). Worker offline mantém o
/// índice local já gravado, como o `catch` do Node.
async fn add_project_document(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), StudioExtensionsError> {
    let body = body_value(body);
    let project_id = id;
    let title = js_trim(&string_or_empty(body.get("title"))).to_owned();
    let content = js_trim(&string_or_empty(body.get("content"))).to_owned();
    if title.is_empty() || content.is_empty() {
        return Err(bad_request("Informe título e conteúdo do documento."));
    }
    let source_type = match body.get("source_type") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => "markdown".to_owned(),
    };

    let owner = user.username;
    let write_owner = owner.clone();
    let write_project = project_id.clone();
    let write_content = content.clone();
    let doc = run_write(&state, move |repo| {
        insert_project_document(
            repo,
            &write_owner,
            &write_project,
            &title,
            &write_content,
            &source_type,
        )
    })
    .await?;
    let Some(doc) = doc else {
        return Err(not_found("Projeto do Estúdio não encontrado."));
    };

    // `doc.chunk_count || 0` e `doc.embedding_model || 'local-hybrid-256'`.
    let mut chunks_indexed = doc
        .get("chunk_count")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let mut embedding_model = doc
        .get("embedding_model")
        .and_then(Value::as_str)
        .unwrap_or(LOCAL_EMBEDDING_MODEL)
        .to_owned();

    if semantic_vectorization_available(&state) {
        let doc_id = doc
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        match reindex_project_document_semantic(&state, &owner, &project_id, &doc_id, &content)
            .await
        {
            Some(index) => {
                chunks_indexed = index.chunks_indexed;
                embedding_model = index.embedding_model;
            }
            None => {
                tracing::warn!(
                    "reindexação semântica indisponível; mantendo o índice vetorial local do documento"
                );
            }
        }
    }

    let mut document = doc;
    if let Some(object) = document.as_object_mut() {
        object.insert("chunk_count".to_owned(), Value::from(chunks_indexed));
        object.insert(
            "embedding_model".to_owned(),
            Value::from(embedding_model.clone()),
        );
    }
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "document": document,
            "chunks_indexed": chunks_indexed,
            "embedding_model": embedding_model,
        })),
    ))
}

/// O Node tenta a reindexação semântica quando Gemini ou Ollama estão
/// configurados. No Axum o vetorizador é o worker Python: tentamos quando ele
/// está injetado/configurado (URL) ou quando há chave Gemini no ambiente.
fn semantic_vectorization_available(state: &AppState) -> bool {
    if state.python_worker.is_some() {
        return true;
    }
    let configured = |key: &str| {
        std::env::var(key)
            .map(|value| !value.trim().is_empty())
            .unwrap_or(false)
    };
    configured("GEMINI_API_KEY")
        || configured("PYTHON_SIDECAR_URL")
        || configured("PYTHON_WORKER_URL")
}

/// `addProjectDocument(owner, projectId, {title, content, source_type})`:
/// insere o documento, atualiza o projeto e indexa os chunks locais.
///
/// O repositório de `calmon-storage` ainda não expõe métodos de escrita para
/// documentos/chunks; esta migração usa a conexão gravável aberta sob o lease
/// (mesmas consultas do repositório Node).
fn insert_project_document(
    repo: &StudioExtensionsRepository,
    owner: &str,
    project_id: &str,
    title: &str,
    content: &str,
    source_type: &str,
) -> Result<Option<Value>, StorageError> {
    let Some(project) = repo.get_project(owner, project_id, false)? else {
        return Ok(None);
    };
    let project_id = project
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or(project_id)
        .to_owned();
    let owner = js_slice(if owner.is_empty() { "admin" } else { owner }, 64);
    let id = format!("pdoc_{}", random_hex(6));
    let title = {
        let sliced = js_slice(js_trim(title), 140);
        if sliced.is_empty() {
            "Documento".to_owned()
        } else {
            sliced
        }
    };
    let source_type = js_slice(js_trim(source_type), 32);
    let content = js_slice(content, 200_000);
    let size_bytes = content.len() as i64;
    let now = repo.now_iso()?;

    let conn = repo.connection();
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO studio_project_documents \
         (id, project_id, owner_user_id, title, source_type, content, size_bytes, created_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [
            id.clone(),
            project_id.clone(),
            owner.clone(),
            title.clone(),
            source_type.clone(),
            content.clone(),
            size_bytes.to_string(),
            now.clone(),
        ],
    )?;
    tx.execute(
        "UPDATE studio_projects SET updated_at = ? WHERE id = ? AND owner_user_id = ?",
        [now.clone(), project_id.clone(), owner.clone()],
    )?;

    // `indexProjectDocumentChunksSync`: apaga e regrava os chunks locais.
    let chunks = chunk_document_for_rag(&content);
    tx.execute(
        "DELETE FROM studio_project_chunks WHERE doc_id = ? AND owner_user_id = ?",
        [id.clone(), owner.clone()],
    )?;
    {
        let mut insert = tx.prepare(
            "INSERT INTO studio_project_chunks \
             (id, doc_id, project_id, owner_user_id, chunk_index, content, embedding_json, embedding_model, created_at) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )?;
        for (index, chunk) in chunks.iter().enumerate() {
            let vector = compute_local_hash_embedding(chunk);
            insert.execute([
                format!("pchk_{}", random_hex(6)),
                id.clone(),
                project_id.clone(),
                owner.clone(),
                index.to_string(),
                chunk.clone(),
                embedding_json(&vector),
                LOCAL_EMBEDDING_MODEL.to_owned(),
                now.clone(),
            ])?;
        }
    }
    tx.commit()?;

    let mut document = Map::new();
    document.insert("id".to_owned(), Value::from(id));
    document.insert("project_id".to_owned(), Value::from(project_id));
    document.insert("owner_user_id".to_owned(), Value::from(owner));
    document.insert("title".to_owned(), Value::from(title));
    document.insert("source_type".to_owned(), Value::from(source_type));
    document.insert("content".to_owned(), Value::from(content));
    document.insert("size_bytes".to_owned(), Value::from(size_bytes));
    document.insert(
        "chunk_count".to_owned(),
        Value::from(chunks.len() as i64),
    );
    document.insert(
        "embedding_model".to_owned(),
        Value::from(LOCAL_EMBEDDING_MODEL),
    );
    document.insert("created_at".to_owned(), Value::from(now));
    Ok(Some(Value::Object(document)))
}

/// `reindexProjectDocumentSemantic`: vetoriza até 24 chunks no worker e regrava
/// todos (os demais continuam com o embedding híbrido local).
///
/// `None` reproduz o `catch` do Node: nada é alterado e o índice local fica.
async fn reindex_project_document_semantic(
    state: &AppState,
    owner: &str,
    project_id: &str,
    doc_id: &str,
    content: &str,
) -> Option<SemanticIndex> {
    let chunks = chunk_document_for_rag(content);
    if chunks.is_empty() {
        return Some(SemanticIndex {
            chunks_indexed: 0,
            embedding_model: "none".to_owned(),
        });
    }

    let remote_count = chunks.len().min(MAX_REMOTE_CHUNKS);
    let remote_texts: Vec<String> = chunks[..remote_count].to_vec();
    let config = match state.python_worker.as_deref() {
        Some(config) => config.clone(),
        None => PythonWorkerConfig::from_env(),
    };
    let response = PythonWorker::new(config)
        .embeddings(&json!({ "texts": remote_texts }))
        .await;
    // Worker offline: mesmo desfecho do Node (mantém o índice local).
    let response = response?;
    let worker_model = response
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("python-worker")
        .to_owned();
    let worker_vectors = response
        .get("vectors")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut rows: Vec<ChunkRow> = Vec::with_capacity(chunks.len());
    for (index, chunk) in chunks.iter().enumerate() {
        let remote = if index < remote_count {
            worker_vectors
                .get(index)
                .filter(|vector| vector_is_usable(vector))
                .cloned()
        } else {
            None
        };
        match remote {
            Some(vector) => rows.push(ChunkRow {
                content: chunk.clone(),
                embedding: vector,
                model: worker_model.clone(),
            }),
            None => rows.push(ChunkRow {
                content: chunk.clone(),
                embedding: local_embedding_value(chunk),
                model: LOCAL_EMBEDDING_MODEL.to_owned(),
            }),
        }
    }

    // `embeddedChunks[0]?.model || 'local-hybrid-256'`.
    let embedding_model = rows
        .first()
        .map(|row| row.model.clone())
        .unwrap_or_else(|| LOCAL_EMBEDDING_MODEL.to_owned());
    let chunks_indexed = rows.len() as i64;

    let owner = owner.to_owned();
    let project_id = project_id.to_owned();
    let doc_id = doc_id.to_owned();
    let written = run_write(state, move |repo| {
        let now = repo.now_iso()?;
        let conn = repo.connection();
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM studio_project_chunks WHERE doc_id = ? AND owner_user_id = ?",
            [doc_id.clone(), owner.clone()],
        )?;
        {
            let mut insert = tx.prepare(
                "INSERT INTO studio_project_chunks \
                 (id, doc_id, project_id, owner_user_id, chunk_index, content, embedding_json, embedding_model, created_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )?;
            for (index, row) in rows.iter().enumerate() {
                insert.execute([
                    format!("pchk_{}", random_hex(6)),
                    doc_id.clone(),
                    project_id.clone(),
                    owner.clone(),
                    index.to_string(),
                    row.content.clone(),
                    serde_json::to_string(&row.embedding).unwrap_or_else(|_| "[]".to_owned()),
                    row.model.clone(),
                    now.clone(),
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    })
    .await;
    if written.is_err() {
        return None;
    }
    Some(SemanticIndex {
        chunks_indexed,
        embedding_model,
    })
}

/// Vetor do worker só é aceito com pelo menos 64 dimensões (mesmo piso do
/// `computeSemanticEmbedding` do Node para Gemini/Ollama).
fn vector_is_usable(vector: &Value) -> bool {
    matches!(vector, Value::Array(items) if items.len() >= 64)
}

/// `chunkDocumentForRag(text, 650, 100)` de `projectSemanticRag.ts`.
fn chunk_document_for_rag(text: &str) -> Vec<String> {
    let clean = text.replace("\r\n", "\n");
    let clean = js_trim(&clean).to_owned();
    if clean.is_empty() {
        return Vec::new();
    }
    let paragraphs: Vec<&str> = split_blank_lines(&clean)
        .into_iter()
        .map(js_trim)
        .filter(|paragraph| !paragraph.is_empty())
        .collect();

    let mut chunks: Vec<String> = Vec::new();
    let mut buffer = String::new();
    for paragraph in paragraphs {
        if js_len(paragraph) > DOCUMENT_CHUNK_SIZE {
            if !js_trim(&buffer).is_empty() {
                chunks.push(js_trim(&buffer).to_owned());
                buffer.clear();
            }
            flush_long_paragraph(paragraph, &mut chunks);
            continue;
        }
        let candidate = if buffer.is_empty() {
            paragraph.to_owned()
        } else {
            format!("{buffer}\n\n{paragraph}")
        };
        if js_len(&candidate) <= DOCUMENT_CHUNK_SIZE {
            buffer = candidate;
        } else {
            if !js_trim(&buffer).is_empty() {
                chunks.push(js_trim(&buffer).to_owned());
            }
            let tail = if DOCUMENT_CHUNK_OVERLAP > 0 {
                let length = js_len(&buffer);
                let start = length.saturating_sub(DOCUMENT_CHUNK_OVERLAP);
                js_trim(&js_slice_range(&buffer, start, length)).to_owned()
            } else {
                String::new()
            };
            buffer = if tail.is_empty() {
                paragraph.to_owned()
            } else {
                format!("{tail}\n\n{paragraph}")
            };
        }
    }
    if !js_trim(&buffer).is_empty() {
        chunks.push(js_trim(&buffer).to_owned());
    }
    chunks.truncate(120);
    chunks
}

/// `clean.split(/\n{2,}/)`.
fn split_blank_lines(text: &str) -> Vec<&str> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut start = 0;
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] != b'\n' {
            index += 1;
            continue;
        }
        let run_start = index;
        while index < bytes.len() && bytes[index] == b'\n' {
            index += 1;
        }
        if index - run_start >= 2 {
            out.push(&text[start..run_start]);
            start = index;
        }
    }
    out.push(&text[start..]);
    out
}

/// `flushLong(block)`: corte de 650 com passo `max(120, 650 - 100)`.
fn flush_long_paragraph(block: &str, chunks: &mut Vec<String>) {
    let step = DOCUMENT_CHUNK_SIZE
        .saturating_sub(DOCUMENT_CHUNK_OVERLAP)
        .max(120);
    let length = js_len(block);
    let mut cursor = 0;
    while cursor < length {
        let piece = js_trim(&js_slice_range(
            block,
            cursor,
            cursor + DOCUMENT_CHUNK_SIZE,
        ))
        .to_owned();
        if !piece.is_empty() {
            chunks.push(piece);
        }
        if cursor + DOCUMENT_CHUNK_SIZE >= length {
            break;
        }
        cursor += step;
    }
}

/// `normalizeForVector(text)` de `projectSemanticRag.ts`.
fn normalize_for_vector(text: &str) -> String {
    let folded = fold_latin_diacritics(&text.to_lowercase());
    let mut cleaned = String::new();
    for character in folded.chars() {
        if character.is_ascii_lowercase()
            || character.is_ascii_digit()
            || character == '_'
            || is_js_whitespace(character)
        {
            cleaned.push(character);
        } else {
            cleaned.push(' ');
        }
    }
    // `.replace(/\s+/g, ' ').trim()`.
    let mut collapsed = String::new();
    let mut last_space = false;
    for character in cleaned.chars() {
        if is_js_whitespace(character) {
            if !last_space {
                collapsed.push(' ');
                last_space = true;
            }
        } else {
            collapsed.push(character);
            last_space = false;
        }
    }
    js_trim(&collapsed).to_owned()
}

/// `toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')` aproximado:
/// remove marcas combinantes e dobra letras latinas precompostas (mesma
/// técnica dos outros domínios, sem `unicode-normalization` no workspace).
fn fold_latin_diacritics(text: &str) -> String {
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

/// FNV-1a de 32 bits sobre unidades UTF-16 (`fnv1aHash`).
fn fnv1a_hash(text: &str) -> u32 {
    let mut hash: u32 = 2_166_136_261;
    for unit in text.encode_utf16() {
        hash ^= u32::from(unit);
        hash = hash.wrapping_mul(16_777_619);
    }
    hash
}

/// `computeLocalHashEmbedding(text, 256)`: unigramas, bigramas de palavras e
/// trigramas de caracteres em 256 dimensões, L2-normalizado e arredondado a 6
/// casas.
fn compute_local_hash_embedding(text: &str) -> Vec<f64> {
    let mut vector = vec![0.0_f64; LOCAL_EMBEDDING_DIMS];
    let normalized = normalize_for_vector(text);
    if normalized.is_empty() {
        return vector;
    }
    let tokens: Vec<&str> = normalized
        .split(' ')
        .filter(|token| js_len(token) >= 2)
        .collect();
    for (index, token) in tokens.iter().enumerate() {
        let hash = fnv1a_hash(&format!("w:{token}"));
        let sign = if hash & 1 == 0 { 1.0 } else { -1.0 };
        vector[(hash as usize) % LOCAL_EMBEDDING_DIMS] += sign * 2.0;

        if let Some(next) = tokens.get(index + 1) {
            let bigram = format!("{token}_{next}");
            let hash = fnv1a_hash(&format!("b:{bigram}"));
            let sign = if hash & 1 == 0 { 1.0 } else { -1.0 };
            vector[(hash as usize) % LOCAL_EMBEDDING_DIMS] += sign * 1.4;
        }

        let padded: Vec<char> = format!("^{token}$").chars().collect();
        if padded.len() >= 3 {
            for start in 0..=(padded.len() - 3) {
                let trigram: String = padded[start..start + 3].iter().collect();
                let hash = fnv1a_hash(&format!("c:{trigram}"));
                let sign = if hash & 1 == 0 { 1.0 } else { -1.0 };
                vector[(hash as usize) % LOCAL_EMBEDDING_DIMS] += sign * 0.45;
            }
        }
    }
    let magnitude: f64 = vector.iter().map(|value| value * value).sum();
    let factor = magnitude.sqrt();
    let factor = if factor == 0.0 { 1.0 } else { factor };
    vector
        .iter()
        .map(|value| {
            let rounded: f64 = js_to_fixed(value / factor, 6).parse().unwrap_or(0.0);
            // `JSON.stringify(-0)` do JS é `0`.
            if rounded == 0.0 {
                0.0
            } else {
                rounded
            }
        })
        .collect()
}

/// `JSON.stringify(vector)` com números no formato do JS.
fn embedding_json(vector: &[f64]) -> String {
    let value = Value::Array(vector.iter().copied().map(js_number_json).collect());
    serde_json::to_string(&value).unwrap_or_else(|_| "[]".to_owned())
}

/// Embedding local no formato JSON gravado em `embedding_json`.
fn local_embedding_value(text: &str) -> Value {
    Value::Array(
        compute_local_hash_embedding(text)
            .iter()
            .copied()
            .map(js_number_json)
            .collect(),
    )
}

/// 12. `DELETE /studio-projects/:id/documents/:docId` (200/404).
async fn delete_project_document(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Path((id, doc_id)): Path<(String, String)>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let owner = user.username;
    let deleted = run_write(&state, move |repo| {
        repo.delete_project_document(&owner, &id, &doc_id)
    })
    .await?;
    if !deleted {
        return Err(not_found("Documento não encontrado."));
    }
    Ok(Json(json!({ "deleted": true })))
}

/// 14. `POST /prompts` (201/400).
async fn create_prompt(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), StudioExtensionsError> {
    let body = body_value(body);
    let title = string_or_empty(body.get("title")).trim().to_owned();
    let content = string_or_empty(body.get("content")).trim().to_owned();
    if title.is_empty() || content.is_empty() {
        return Err(bad_request("Informe título e conteúdo do prompt."));
    }
    let mut input = Map::new();
    input.insert("title".to_owned(), Value::from(title));
    input.insert("content".to_owned(), Value::from(content));
    input.insert(
        "category".to_owned(),
        Value::from(match body.get("category") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => "Geral".to_owned(),
        }),
    );
    input.insert(
        "description".to_owned(),
        Value::from(match body.get("description") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => String::new(),
        }),
    );
    match body.get("tags") {
        Some(Value::Array(items)) => {
            input.insert(
                "tags".to_owned(),
                Value::Array(items.iter().map(js_to_string).map(Value::from).collect()),
            );
        }
        _ => {
            input.insert("tags".to_owned(), Value::Array(Vec::new()));
        }
    }
    if let Some(value) = body.get("change_note").filter(|value| js_truthy(value)) {
        input.insert("change_note".to_owned(), Value::from(js_string(value)));
    }
    let owner = user.username;
    let input = Value::Object(input);
    let prompt = run_write(&state, move |repo| repo.create_prompt(&owner, &input)).await?;
    Ok((StatusCode::CREATED, Json(json!({ "prompt": prompt }))))
}

/// 15. `PATCH /prompts/:id` (200/404).
async fn update_prompt(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let body = body_value(body);
    let mut patch = Map::new();
    for key in ["title", "category", "description", "content", "change_note"] {
        if let Some(value) = body.get(key) {
            patch.insert(key.to_owned(), Value::from(js_to_string(value)));
        }
    }
    if let Some(Value::Array(items)) = body.get("tags") {
        patch.insert(
            "tags".to_owned(),
            Value::Array(items.iter().map(js_to_string).map(Value::from).collect()),
        );
    }
    let owner = user.username;
    let patch = Value::Object(patch);
    let prompt = run_write(&state, move |repo| repo.update_prompt(&owner, &id, &patch)).await?;
    let Some(prompt) = prompt else {
        return Err(not_found("Prompt não encontrado."));
    };
    Ok(Json(json!({ "prompt": prompt })))
}

/// 16. `DELETE /prompts/:id` (200/404).
async fn delete_prompt(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let owner = user.username;
    let deleted = run_write(&state, move |repo| repo.delete_prompt(&owner, &id)).await?;
    if !deleted {
        return Err(not_found("Prompt não encontrado."));
    }
    Ok(Json(json!({ "deleted": true })))
}

/// 18. `POST /prompts/:id/use`.
async fn use_prompt(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let owner = user.username;
    let updated = run_write(&state, move |repo| repo.increment_prompt_usage(&owner, &id)).await?;
    Ok(Json(json!({ "updated": updated })))
}

/// 20. `POST /artifacts/:id/versions` (201/400).
async fn save_artifact_version(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), StudioExtensionsError> {
    let body = body_value(body);
    let content = match body.get("content") {
        None | Some(Value::Null) => String::new(),
        Some(value) => js_string(value),
    };
    if content.trim().is_empty() {
        return Err(bad_request("Conteúdo do artefato não pode estar vazio."));
    }
    let mut input = Map::new();
    input.insert("content".to_owned(), Value::from(content));
    for key in ["session_id", "title", "kind", "language", "edit_note"] {
        match body.get(key) {
            Some(value) if js_truthy(value) => {
                input.insert(key.to_owned(), Value::from(js_string(value)));
            }
            _ => {
                let fallback = match key {
                    "title" => "Artefato",
                    "kind" => "code",
                    "language" => "text",
                    "edit_note" => "Edição manual",
                    _ => "",
                };
                input.insert(key.to_owned(), Value::from(fallback));
            }
        }
    }
    let owner = user.username;
    let input = Value::Object(input);
    let version = run_write(&state, move |repo| {
        repo.save_artifact_version(&owner, &id, &input)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(json!({ "version": version }))))
}

/// 21. `POST /artifacts/inline-edit` (200/400/502).
///
/// Porte fiel do handler do Node: normaliza o corpo, monta o prompt da ação,
/// chama o modelo injetado uma vez, limpa cercas markdown, calcula o conteúdo
/// atualizado (substituindo a seleção quando ela existe no original), grava a
/// versão original (se for a primeira) e a editada, e devolve o diff LCS.
async fn inline_edit(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let body = body_value(body);

    // `String(req.body?.artifact_id || `art_${Date.now()}`).slice(0, 128)`.
    let raw_artifact_id = string_or_empty(body.get("artifact_id"));
    let raw_artifact_id = if raw_artifact_id.is_empty() {
        format!("art_{}", system_now_ms())
    } else {
        raw_artifact_id
    };
    let artifact_id = js_slice(&raw_artifact_id, 128);

    let full_content = string_or_empty(body.get("full_content"));
    let selection_text = js_trim(&string_or_empty(body.get("selection_text"))).to_owned();
    // `String(req.body?.action || 'refactor').trim().toLowerCase()`: o default
    // só vale para valor falsy; whitespace puro vira string vazia depois.
    let raw_action = match body.get("action") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => "refactor".to_owned(),
    };
    let action = js_trim(&raw_action).to_lowercase();
    let custom_instruction =
        js_slice(js_trim(&string_or_empty(body.get("custom_instruction"))), 600);
    let title = js_slice(
        &match body.get("title") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => "Artefato".to_owned(),
        },
        140,
    );
    let kind = js_slice(
        &match body.get("kind") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => "code".to_owned(),
        },
        32,
    );
    let language = js_slice(
        &match body.get("language") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => "text".to_owned(),
        },
        32,
    );
    let session_id = js_slice(&string_or_empty(body.get("session_id")), 128);

    if js_trim(&full_content).is_empty() {
        return Err(bad_request("Conteúdo do artefato está vazio."));
    }

    let instruction = match action.as_str() {
        "shorten" => {
            "Encurte e torne mais direto sem perder clareza nem funcionalidade.".to_owned()
        }
        "explain" => {
            "Adicione comentários concisos ou explicações claras diretamente onde agregam valor."
                .to_owned()
        }
        "fix" => "Corrija possíveis bugs, erros de sintaxe, casos de borda ou inconsistências."
            .to_owned(),
        "custom" if !custom_instruction.is_empty() => custom_instruction.clone(),
        "custom" => "Aprimore o trecho selecionado conforme solicitado.".to_owned(),
        // `refactor` e o fallback do mapa de ações.
        _ => {
            "Refatore para maior legibilidade, segurança e boas práticas, preservando o contrato."
                .to_owned()
        }
    };

    let target_excerpt = if selection_text.is_empty() {
        full_content.clone()
    } else {
        selection_text.clone()
    };
    let edit_prompt = if selection_text.is_empty() {
        format!(
            "Aplique a ação \"{instruction}\" no conteúdo completo abaixo (linguagem/formato: {language}).\nRetorne SOMENTE o conteúdo atualizado pronto para uso, sem cercas markdown externas nem explicações extras.\n\nCONTEÚDO:\n{full_content}"
        )
    } else {
        format!(
            "Aplique a ação \"{instruction}\" APENAS no trecho selecionado abaixo (linguagem/formato: {language}).\nRetorne SOMENTE o trecho reescrito pronto para substituir a seleção, sem cercas markdown externas nem explicações extras.\n\nTRECHO SELECIONADO:\n{target_excerpt}"
        )
    };

    let runtime = state.assistant_loop.clone().ok_or_else(|| bad_gateway(NO_AI_PROVIDER))?;
    // `req.body.model` ou o modelo padrão do runtime; `auto` delega ao runtime.
    let model = match body.get("model") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => runtime.model.clone(),
    };
    let model = match js_trim(&model) {
        "" | "auto" | "auto_hybrid" => runtime.model.clone(),
        requested => requested.to_owned(),
    };

    let text = crate::routes::chat::plain_inference(
        &runtime.client,
        &model,
        INLINE_EDIT_SYSTEM,
        &edit_prompt,
    )
    .await
    .map_err(|err| {
        let message = if err.trim().is_empty() {
            INLINE_EDIT_FALLBACK.to_owned()
        } else {
            redact_secrets(&err)
        };
        bad_gateway(message)
    })?;

    // `.replace(/^```[a-zA-Z0-9_-]*\n/, '').replace(/\n```$/, '').trim()`.
    let cleaned_output = clean_model_output(&text);
    // `selectionText && fullContent.includes(selectionText)`: troca só a
    // primeira ocorrência; senão usa a saída limpa (ou o original vazio).
    let updated_content = if !selection_text.is_empty() && full_content.contains(&selection_text) {
        js_replace_first(&full_content, &selection_text, &cleaned_output)
    } else if cleaned_output.is_empty() {
        full_content.clone()
    } else {
        cleaned_output
    };

    let owner = user.username;
    let edit_note = format!("Ajuste IA ({action}) · {model}");
    let saved_content = updated_content.clone();
    let original_content = full_content.clone();
    let version = run_write(&state, move |repo| {
        // Salva a versão anterior só quando o artefato ainda não tem nenhuma.
        let existing = repo.list_artifact_versions(&owner, &artifact_id)?;
        let has_versions = existing
            .as_array()
            .map(|items| !items.is_empty())
            .unwrap_or(false);
        if !has_versions {
            let mut original = Map::new();
            original.insert("session_id".to_owned(), Value::from(session_id.clone()));
            original.insert("title".to_owned(), Value::from(title.clone()));
            original.insert("kind".to_owned(), Value::from(kind.clone()));
            original.insert("language".to_owned(), Value::from(language.clone()));
            original.insert("content".to_owned(), Value::from(original_content));
            original.insert("edit_note".to_owned(), Value::from("Versão original"));
            repo.save_artifact_version(&owner, &artifact_id, &Value::Object(original))?;
        }
        let mut edited = Map::new();
        edited.insert("session_id".to_owned(), Value::from(session_id));
        edited.insert("title".to_owned(), Value::from(title));
        edited.insert("kind".to_owned(), Value::from(kind));
        edited.insert("language".to_owned(), Value::from(language));
        edited.insert("content".to_owned(), Value::from(saved_content));
        edited.insert("edit_note".to_owned(), Value::from(edit_note));
        repo.save_artifact_version(&owner, &artifact_id, &Value::Object(edited))
    })
    .await?;

    let diff = compute_simple_line_diff(&full_content, &updated_content);
    Ok(Json(json!({
        "version": version,
        "updated_content": updated_content,
        "model_used": model,
        "diff": diff,
    })))
}

/// `.replace(/^```[a-zA-Z0-9_-]*\n/, '').replace(/\n```$/, '').trim()`.
fn clean_model_output(text: &str) -> String {
    let mut out = text;
    if let Some(rest) = out.strip_prefix("```") {
        let marker_len = rest
            .char_indices()
            .take_while(|(_, ch)| ch.is_ascii_alphanumeric() || *ch == '_' || *ch == '-')
            .last()
            .map(|(index, ch)| index + ch.len_utf8())
            .unwrap_or(0);
        if let Some(after) = rest[marker_len..].strip_prefix('\n') {
            out = after;
        }
    }
    if let Some(without_fence) = out.strip_suffix("```") {
        if let Some(after) = without_fence.strip_suffix('\n') {
            out = after;
        }
    }
    js_trim(out).to_owned()
}

/// `String.prototype.replace(needle, replacement)` com `needle` string: só a
/// primeira ocorrência e os padrões `$$`, `$&`, `` $` `` e `$'` do JS (sem
/// grupos de captura, `$n` fica literal).
fn js_replace_first(haystack: &str, needle: &str, replacement: &str) -> String {
    let Some(index) = haystack.find(needle) else {
        return haystack.to_owned();
    };
    let before = &haystack[..index];
    let after = &haystack[index + needle.len()..];
    let mut out = String::with_capacity(haystack.len());
    out.push_str(before);
    let mut chars = replacement.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '$' {
            out.push(ch);
            continue;
        }
        match chars.peek().copied() {
            Some('$') => {
                chars.next();
                out.push('$');
            }
            Some('&') => {
                chars.next();
                out.push_str(needle);
            }
            Some('`') => {
                chars.next();
                out.push_str(before);
            }
            Some('\'') => {
                chars.next();
                out.push_str(after);
            }
            _ => out.push('$'),
        }
    }
    out.push_str(after);
    out
}

/// `computeSimpleLineDiff` do Node: LCS linha a linha com o mesmo desempate e o
/// mesmo limite de segurança (250 mil pares → tudo remove, depois tudo add).
fn compute_simple_line_diff(before_text: &str, after_text: &str) -> Value {
    let a: Vec<&str> = before_text.split('\n').collect();
    let b: Vec<&str> = after_text.split('\n').collect();
    let mut items: Vec<Value> = Vec::new();

    if a.len() * b.len() > 250_000 {
        for (index, line) in a.iter().enumerate() {
            items.push(json!({
                "type": "remove",
                "line": line,
                "lineNumberBefore": index + 1,
            }));
        }
        for (index, line) in b.iter().enumerate() {
            items.push(json!({
                "type": "add",
                "line": line,
                "lineNumberAfter": index + 1,
            }));
        }
        return Value::Array(items);
    }

    let m = a.len();
    let n = b.len();
    let mut dp = vec![vec![0usize; n + 1]; m + 1];
    for i in (0..m).rev() {
        for j in (0..n).rev() {
            dp[i][j] = if a[i] == b[j] {
                dp[i + 1][j + 1] + 1
            } else {
                dp[i + 1][j].max(dp[i][j + 1])
            };
        }
    }

    let (mut i, mut j) = (0, 0);
    while i < m && j < n {
        if a[i] == b[j] {
            items.push(json!({
                "type": "equal",
                "line": a[i],
                "lineNumberBefore": i + 1,
                "lineNumberAfter": j + 1,
            }));
            i += 1;
            j += 1;
        } else if dp[i + 1][j] >= dp[i][j + 1] {
            items.push(json!({
                "type": "remove",
                "line": a[i],
                "lineNumberBefore": i + 1,
            }));
            i += 1;
        } else {
            items.push(json!({
                "type": "add",
                "line": b[j],
                "lineNumberAfter": j + 1,
            }));
            j += 1;
        }
    }
    while i < m {
        items.push(json!({
            "type": "remove",
            "line": a[i],
            "lineNumberBefore": i + 1,
        }));
        i += 1;
    }
    while j < n {
        items.push(json!({
            "type": "add",
            "line": b[j],
            "lineNumberAfter": j + 1,
        }));
        j += 1;
    }
    Value::Array(items)
}

/// 24. `PUT /usage/quotas`.
async fn put_quotas(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let body = body_value(body);
    let requested_target = match body.get("target_user_id") {
        Some(Value::String(target)) => target.trim().to_owned(),
        _ => String::new(),
    };
    let is_admin = user.role == Role::Admin;
    let target_user_id = if !requested_target.is_empty() && is_admin {
        requested_target
    } else {
        user.username.clone()
    };
    let patch = body.clone();
    let payload = run_write(&state, move |repo| {
        repo.upsert_user_quota(&target_user_id, &patch)?;
        quota_payload(repo, &target_user_id, is_admin)
    })
    .await?;
    Ok(Json(payload))
}

/// 27. `POST /studios/preferences/visit` (200/400).
async fn visit_preference(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let body = body_value(body);
    let module_id = string_or_empty(body.get("module_id")).trim().to_owned();
    if module_id.is_empty() {
        return Err(bad_request("Informe module_id."));
    }
    let owner = user.username;
    let preference = run_write(&state, move |repo| {
        repo.record_studio_module_visit(&owner, &module_id)
    })
    .await?;
    Ok(Json(json!({ "preference": preference })))
}

/// 28. `POST /studios/preferences/favorite` (200/400).
async fn favorite_preference(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, StudioExtensionsError> {
    let body = body_value(body);
    let module_id = string_or_empty(body.get("module_id")).trim().to_owned();
    if module_id.is_empty() {
        return Err(bad_request("Informe module_id."));
    }
    let explicit = match body.get("is_favorite") {
        Some(Value::Bool(value)) => Some(*value),
        _ => None,
    };
    let owner = user.username;
    let preference = run_write(&state, move |repo| {
        repo.toggle_studio_module_favorite(&owner, &module_id, explicit)
    })
    .await?;
    Ok(Json(json!({ "preference": preference })))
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
    const SESSION_AUDITOR: &str = "sess-carla";

    const BASE_DDL: &[&str] = &[
        "CREATE TABLE chat_folders (
            id TEXT PRIMARY KEY,
            owner_user_id TEXT NOT NULL,
            name TEXT NOT NULL,
            color TEXT NOT NULL DEFAULT '#3b82f6',
            position INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )",
        "CREATE TABLE chat_sessions (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            folder_id TEXT,
            project_id TEXT
        )",
        "CREATE TABLE studio_projects (
            id TEXT PRIMARY KEY,
            owner_user_id TEXT NOT NULL,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            system_instructions TEXT NOT NULL DEFAULT '',
            default_model TEXT NOT NULL DEFAULT '',
            default_agent_role TEXT NOT NULL DEFAULT 'calmon_master',
            color TEXT NOT NULL DEFAULT '#3b82f6',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )",
        "CREATE TABLE studio_project_documents (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL REFERENCES studio_projects(id) ON DELETE CASCADE,
            owner_user_id TEXT NOT NULL,
            title TEXT NOT NULL,
            source_type TEXT NOT NULL DEFAULT 'markdown',
            content TEXT NOT NULL,
            size_bytes INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )",
        "CREATE TABLE studio_project_chunks (
            id TEXT PRIMARY KEY,
            doc_id TEXT NOT NULL REFERENCES studio_project_documents(id) ON DELETE CASCADE,
            project_id TEXT NOT NULL REFERENCES studio_projects(id) ON DELETE CASCADE,
            owner_user_id TEXT NOT NULL,
            chunk_index INTEGER NOT NULL DEFAULT 0,
            content TEXT NOT NULL,
            embedding_json TEXT NOT NULL DEFAULT '[]',
            embedding_model TEXT NOT NULL DEFAULT 'local-hybrid-256',
            created_at TEXT NOT NULL
        )",
        "CREATE TABLE prompt_templates (
            id TEXT PRIMARY KEY,
            owner_user_id TEXT NOT NULL,
            title TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT 'Geral',
            description TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL,
            variables_json TEXT NOT NULL DEFAULT '[]',
            tags_json TEXT NOT NULL DEFAULT '[]',
            version INTEGER NOT NULL DEFAULT 1,
            usage_count INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )",
        "CREATE TABLE prompt_versions (
            id TEXT PRIMARY KEY,
            prompt_id TEXT NOT NULL REFERENCES prompt_templates(id) ON DELETE CASCADE,
            version_number INTEGER NOT NULL,
            content TEXT NOT NULL,
            variables_json TEXT NOT NULL DEFAULT '[]',
            change_note TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        )",
        "CREATE TABLE artifact_versions (
            id TEXT PRIMARY KEY,
            artifact_id TEXT NOT NULL,
            owner_user_id TEXT NOT NULL,
            session_id TEXT NOT NULL DEFAULT '',
            version_number INTEGER NOT NULL,
            title TEXT NOT NULL,
            kind TEXT NOT NULL DEFAULT 'code',
            language TEXT NOT NULL DEFAULT 'text',
            content TEXT NOT NULL,
            edit_note TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        )",
        "CREATE TABLE user_quotas (
            owner_user_id TEXT PRIMARY KEY,
            daily_request_limit INTEGER NOT NULL DEFAULT 250,
            monthly_cost_limit_usd REAL NOT NULL DEFAULT 25.0,
            max_tokens_per_request INTEGER NOT NULL DEFAULT 32000,
            enforcement_mode TEXT NOT NULL DEFAULT 'enforce',
            updated_at TEXT NOT NULL
        )",
        "CREATE TABLE usage_ledger (
            id TEXT PRIMARY KEY,
            owner_user_id TEXT NOT NULL,
            provider TEXT NOT NULL DEFAULT 'gemini',
            model TEXT NOT NULL DEFAULT '',
            prompt_tokens INTEGER NOT NULL DEFAULT 0,
            completion_tokens INTEGER NOT NULL DEFAULT 0,
            total_tokens INTEGER NOT NULL DEFAULT 0,
            cost_usd REAL NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )",
        "CREATE TABLE studio_module_usage (
            owner_user_id TEXT NOT NULL,
            module_id TEXT NOT NULL,
            open_count INTEGER NOT NULL DEFAULT 0,
            is_favorite INTEGER NOT NULL DEFAULT 0,
            last_opened_at TEXT NOT NULL,
            PRIMARY KEY (owner_user_id, module_id)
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

    async fn studio_app_with(seed: &[&str]) -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        for statement in BASE_DDL {
            sqlx::query(statement)
                .execute(builder.pool())
                .await
                .unwrap();
        }
        for statement in seed {
            sqlx::query(statement)
                .execute(builder.pool())
                .await
                .unwrap();
        }
        let fixture = builder.finish().await;
        (
            AppState::new("4.3.0").with_storage(fixture.db.clone()),
            fixture,
        )
    }

    async fn studio_app() -> (AppState, Fixture) {
        studio_app_with(&[]).await
    }

    fn studio_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "studio-extensions",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }

    #[tokio::test]
    async fn rotas_sem_sessao_respondem_401() {
        let (state, _fixture) = studio_app().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/chat/folders"),
            (Method::GET, "/api/v1/studio-projects"),
            (Method::GET, "/api/v1/studio-projects/p1"),
            (Method::GET, "/api/v1/prompts"),
            (Method::GET, "/api/v1/prompts/p1/versions"),
            (Method::GET, "/api/v1/artifacts/a1/versions"),
            (Method::GET, "/api/v1/usage/quotas"),
            (Method::GET, "/api/v1/usage/pgvector-schema"),
            (Method::GET, "/api/v1/studios/preferences"),
            (Method::POST, "/api/v1/chat/folders"),
        ] {
            let response = send(state.clone(), method.clone(), uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none());
        }
    }

    #[tokio::test]
    async fn leituras_do_sqlite_espelham_o_repositorio() {
        let (state, _fixture) = studio_app_with(&[
            "INSERT INTO chat_folders (id, owner_user_id, name, color, position, created_at, updated_at)
             VALUES ('f1', 'ana', 'Pasta A', '#111111', 0, '2026-01-01', '2026-01-02')",
            "INSERT INTO chat_folders (id, owner_user_id, name, color, position, created_at, updated_at)
             VALUES ('f2', 'ana', 'Pasta B', '#222222', 1, '2026-01-03', '2026-01-04')",
            "INSERT INTO chat_folders (id, owner_user_id, name, color, position, created_at, updated_at)
             VALUES ('fx', 'carla', 'De outra dona', '#333333', 0, '2026-01-01', '2026-01-01')",
            "INSERT INTO studio_projects (id, owner_user_id, name, description, system_instructions, default_model, default_agent_role, color, created_at, updated_at)
             VALUES ('p1', 'ana', 'Projeto', 'desc', 'instruções', 'modelo', 'calmon_master', '#3b82f6', '2026-01-01', '2026-01-05')",
            "INSERT INTO studio_project_documents (id, project_id, owner_user_id, title, source_type, content, size_bytes, created_at)
             VALUES ('d1', 'p1', 'ana', 'Doc', 'markdown', 'conteúdo', 8, '2026-01-02')",
            "INSERT INTO studio_project_chunks (id, doc_id, project_id, owner_user_id, chunk_index, content, embedding_json, embedding_model, created_at)
             VALUES ('c1', 'd1', 'p1', 'ana', 0, 'conteúdo', '[1]', 'local-hybrid-256', '2026-01-02')",
            "INSERT INTO prompt_templates (id, owner_user_id, title, category, description, content, variables_json, tags_json, version, usage_count, created_at, updated_at)
             VALUES ('pr1', 'ana', 'Prompt', 'Geral', 'd', 'Olá {{nome}}', '[\"nome\"]', '[\"tag\"]', 2, 3, '2026-01-01', '2026-01-02')",
            "INSERT INTO prompt_versions (id, prompt_id, version_number, content, variables_json, change_note, created_at)
             VALUES ('prv1', 'pr1', 1, 'Olá {{nome}}', '[\"nome\"]', 'inicial', '2026-01-01')",
            "INSERT INTO artifact_versions (id, artifact_id, owner_user_id, session_id, version_number, title, kind, language, content, edit_note, created_at)
             VALUES ('av1', 'a1', 'ana', 's1', 1, 'Artefato', 'code', 'ts', 'x', 'nota', '2026-01-01')",
            "INSERT INTO studio_module_usage (owner_user_id, module_id, open_count, is_favorite, last_opened_at)
             VALUES ('ana', 'm1', 2, 1, '2026-01-02')",
        ])
        .await;
        let auth = [("x-calmon-session", SESSION)];

        let folders = send(
            state.clone(),
            Method::GET,
            "/api/v1/chat/folders",
            &auth,
            None,
        )
        .await;
        assert_eq!(folders.status, StatusCode::OK);
        assert_eq!(folders.json["folders"].as_array().unwrap().len(), 2);
        assert_eq!(folders.json["folders"][0]["id"], "f1");

        let projects = send(
            state.clone(),
            Method::GET,
            "/api/v1/studio-projects",
            &auth,
            None,
        )
        .await;
        assert_eq!(projects.json["projects"][0]["document_count"], 1);

        let project = send(
            state.clone(),
            Method::GET,
            "/api/v1/studio-projects/p1",
            &auth,
            None,
        )
        .await;
        assert_eq!(project.status, StatusCode::OK, "{:?}", project.json);
        assert_eq!(project.json["project"]["documents"][0]["chunk_count"], 1);
        assert_eq!(
            project.json["project"]["documents"][0]["embedding_model"],
            "local-hybrid-256"
        );

        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/studio-projects/nada",
            &auth,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.json["code"], "not_found");
        assert_eq!(missing.json["detail"], "Projeto do Estúdio não encontrado.");

        let prompts = send(state.clone(), Method::GET, "/api/v1/prompts", &auth, None).await;
        assert_eq!(prompts.json["prompts"][0]["variables"], json!(["nome"]));

        let versions = send(
            state.clone(),
            Method::GET,
            "/api/v1/prompts/pr1/versions",
            &auth,
            None,
        )
        .await;
        assert_eq!(versions.json["versions"].as_array().unwrap().len(), 1);
        let foreign = send(
            state.clone(),
            Method::GET,
            "/api/v1/prompts/inexistente/versions",
            &auth,
            None,
        )
        .await;
        assert_eq!(foreign.json["versions"], json!([]));

        let artifacts = send(
            state.clone(),
            Method::GET,
            "/api/v1/artifacts/a1/versions",
            &auth,
            None,
        )
        .await;
        assert_eq!(artifacts.json["versions"][0]["id"], "av1");

        let preferences = send(
            state.clone(),
            Method::GET,
            "/api/v1/studios/preferences",
            &auth,
            None,
        )
        .await;
        assert_eq!(preferences.json["preferences"][0]["is_favorite"], true);
    }

    #[tokio::test]
    async fn prompts_sem_seed_respondem_503() {
        let (state, _fixture) = studio_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/prompts",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "state_unavailable");
    }

    #[tokio::test]
    async fn cotas_incluem_equipe_so_para_admin() {
        let (state, _fixture) = studio_app_with(&[
            "INSERT INTO user_quotas (owner_user_id, daily_request_limit, monthly_cost_limit_usd, max_tokens_per_request, enforcement_mode, updated_at)
             VALUES ('ana', 10, 5.0, 1000, 'enforce', '2026-01-02')",
            "INSERT INTO user_quotas (owner_user_id, daily_request_limit, monthly_cost_limit_usd, max_tokens_per_request, enforcement_mode, updated_at)
             VALUES ('carla', 4, 1.0, 512, 'warn_only', '2026-01-01')",
            "INSERT INTO usage_ledger (id, owner_user_id, provider, model, prompt_tokens, completion_tokens, total_tokens, cost_usd, created_at)
             VALUES ('u1', 'ana', 'gemini', 'm', 10, 5, 15, 1.5, '2099-01-01T00:00:00.000Z')",
            "INSERT INTO usage_ledger (id, owner_user_id, provider, model, prompt_tokens, completion_tokens, total_tokens, cost_usd, created_at)
             VALUES ('u2', 'ana', 'gemini', 'm', 10, 5, 15, 1.5, '2099-01-02T00:00:00.000Z')",
        ])
        .await;

        let admin = send(
            state.clone(),
            Method::GET,
            "/api/v1/usage/quotas",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(admin.status, StatusCode::OK);
        assert_eq!(admin.json["quota"]["daily_request_limit"], 10);
        assert_eq!(admin.json["usage"]["requests_today"], 2);
        assert_eq!(admin.json["usage"]["tokens_today"], 30);
        assert_eq!(admin.json["usage"]["cost_month_usd"], 3.0);
        assert_eq!(admin.json["evaluation"]["requests_percent"], 20);
        assert_eq!(admin.json["evaluation"]["allowed"], true);
        assert_eq!(admin.json["team_quotas"].as_array().unwrap().len(), 2);
        assert!(admin.json["postgres"].is_object());

        let auditor = send(
            state,
            Method::GET,
            "/api/v1/usage/quotas",
            &[("x-calmon-session", SESSION_AUDITOR)],
            None,
        )
        .await;
        assert_eq!(auditor.status, StatusCode::OK);
        assert_eq!(auditor.json["quota"]["daily_request_limit"], 4);
        assert_eq!(auditor.json["evaluation"]["allowed"], true); // warn_only
        assert!(auditor.json.get("team_quotas").is_none());
    }

    #[tokio::test]
    async fn pgvector_schema_e_puro() {
        let (state, _fixture) = studio_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/usage/pgvector-schema",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["version"], "2.3.0-pgvector");
        assert!(response.json["sql"]
            .as_str()
            .unwrap()
            .starts_with("-- Calmon Studio"));
        assert_eq!(response.json["readiness"]["tables_defined"], 9);
    }

    #[tokio::test]
    async fn escritas_nao_sao_expostas_sem_a_flag() {
        let (state, _fixture) = studio_app().await;
        let auth = [("x-calmon-session", SESSION)];
        for (method, uri, body, expected) in [
            (
                Method::POST,
                "/api/v1/chat/folders",
                Some(r#"{"name":"x"}"#),
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::PATCH,
                "/api/v1/chat/folders/f1",
                Some("{}"),
                StatusCode::NOT_FOUND,
            ),
            (
                Method::DELETE,
                "/api/v1/chat/folders/f1",
                None,
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/studio-projects",
                Some(r#"{"name":"x"}"#),
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::PATCH,
                "/api/v1/studio-projects/p1",
                Some("{}"),
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::DELETE,
                "/api/v1/studio-projects/p1",
                None,
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::DELETE,
                "/api/v1/studio-projects/p1/documents/d1",
                None,
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/prompts",
                Some(r#"{"title":"t","content":"c"}"#),
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::PATCH,
                "/api/v1/prompts/pr1",
                Some("{}"),
                StatusCode::NOT_FOUND,
            ),
            (
                Method::DELETE,
                "/api/v1/prompts/pr1",
                None,
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/prompts/pr1/use",
                None,
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/artifacts/a1/versions",
                Some(r#"{"content":"x"}"#),
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::PUT,
                "/api/v1/usage/quotas",
                Some("{}"),
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::POST,
                "/api/v1/studios/preferences/visit",
                Some(r#"{"module_id":"m"}"#),
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/studios/preferences/favorite",
                Some(r#"{"module_id":"m"}"#),
                StatusCode::NOT_FOUND,
            ),
        ] {
            let response = send(state.clone(), method.clone(), uri, &auth, body).await;
            assert_eq!(response.status, expected, "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn escritas_sob_lease_gravam_e_liberam() {
        let (state, fixture) = studio_app().await;
        let (writer, _lease_dir) = studio_writer(fixture.db.path(), 500);
        let state = state.with_studio_extensions_writer(writer);
        let auth = [("x-calmon-session", SESSION)];

        // Pastas: create → list → patch → delete → 404.
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/chat/folders",
            &auth,
            Some(r##"{"name":"  Minha pasta  ","color":"#abcdef"}"##),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        assert_eq!(created.json["folder"]["name"], "Minha pasta");
        assert_eq!(created.json["folder"]["position"], 0);
        let folder_id = created.json["folder"]["id"].as_str().unwrap().to_owned();

        let listed = send(
            state.clone(),
            Method::GET,
            "/api/v1/chat/folders",
            &auth,
            None,
        )
        .await;
        assert_eq!(listed.json["folders"][0]["id"], folder_id.as_str());

        let patched = send(
            state.clone(),
            Method::PATCH,
            &format!("/api/v1/chat/folders/{folder_id}"),
            &auth,
            Some(r#"{"name":"Renomeada","position":2.9}"#),
        )
        .await;
        assert_eq!(patched.status, StatusCode::OK);
        assert_eq!(patched.json["folder"]["name"], "Renomeada");
        assert_eq!(patched.json["folder"]["position"], 2);

        let deleted = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/chat/folders/{folder_id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted.json, json!({ "deleted": true }));
        let again = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/chat/folders/{folder_id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(again.status, StatusCode::NOT_FOUND);
        assert_eq!(again.json["code"], "not_found");

        // Projetos: create → patch → delete.
        let project = send(
            state.clone(),
            Method::POST,
            "/api/v1/studio-projects",
            &auth,
            Some(r#"{"name":"Projeto X","description":"d"}"#),
        )
        .await;
        assert_eq!(project.status, StatusCode::CREATED);
        assert_eq!(project.json["project"]["color"], "#3b82f6");
        assert_eq!(project.json["project"]["documents"], json!([]));
        let project_id = project.json["project"]["id"].as_str().unwrap().to_owned();
        let updated = send(
            state.clone(),
            Method::PATCH,
            &format!("/api/v1/studio-projects/{project_id}"),
            &auth,
            Some(r#"{"name":"Projeto Y"}"#),
        )
        .await;
        assert_eq!(updated.json["project"]["name"], "Projeto Y");
        let removed = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/studio-projects/{project_id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(removed.json, json!({ "deleted": true }));

        // Prompt: create → versions → patch (nova versão) → use → delete.
        let prompt = send(
            state.clone(),
            Method::POST,
            "/api/v1/prompts",
            &auth,
            Some(r#"{"title":"Meu prompt","content":"Olá {{nome}} {{nome}} {{outro}}","tags":["a",null,1]}"#),
        )
        .await;
        assert_eq!(prompt.status, StatusCode::CREATED);
        assert_eq!(prompt.json["prompt"]["variables"], json!(["nome", "outro"]));
        assert_eq!(prompt.json["prompt"]["tags"], json!(["a", "null", "1"]));
        let prompt_id = prompt.json["prompt"]["id"].as_str().unwrap().to_owned();

        let versions = send(
            state.clone(),
            Method::GET,
            &format!("/api/v1/prompts/{prompt_id}/versions"),
            &auth,
            None,
        )
        .await;
        assert_eq!(versions.json["versions"].as_array().unwrap().len(), 1);

        let edited = send(
            state.clone(),
            Method::PATCH,
            &format!("/api/v1/prompts/{prompt_id}"),
            &auth,
            Some(r#"{"content":"Novo {{alvo}}","change_note":"ajuste"}"#),
        )
        .await;
        assert_eq!(edited.json["prompt"]["version"], 2);
        let versions = send(
            state.clone(),
            Method::GET,
            &format!("/api/v1/prompts/{prompt_id}/versions"),
            &auth,
            None,
        )
        .await;
        assert_eq!(versions.json["versions"].as_array().unwrap().len(), 2);

        let used = send(
            state.clone(),
            Method::POST,
            &format!("/api/v1/prompts/{prompt_id}/use"),
            &auth,
            None,
        )
        .await;
        assert_eq!(used.json, json!({ "updated": true }));
        let deleted_prompt = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/prompts/{prompt_id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted_prompt.json, json!({ "deleted": true }));

        // Artefatos: 2 versões.
        let first = send(
            state.clone(),
            Method::POST,
            "/api/v1/artifacts/art1/versions",
            &auth,
            Some(r#"{"content":"v1","title":"T"}"#),
        )
        .await;
        assert_eq!(first.status, StatusCode::CREATED);
        assert_eq!(first.json["version"]["version_number"], 1);
        let second = send(
            state.clone(),
            Method::POST,
            "/api/v1/artifacts/art1/versions",
            &auth,
            Some(r#"{"content":"v2"}"#),
        )
        .await;
        assert_eq!(second.json["version"]["version_number"], 2);
        let empty = send(
            state.clone(),
            Method::POST,
            "/api/v1/artifacts/art1/versions",
            &auth,
            Some(r#"{"content":"   "}"#),
        )
        .await;
        assert_eq!(empty.status, StatusCode::BAD_REQUEST);
        assert_eq!(empty.json["code"], "api_error");

        // Cotas: PUT grava e relê.
        let quotas = send(
            state.clone(),
            Method::PUT,
            "/api/v1/usage/quotas",
            &auth,
            Some(r#"{"daily_request_limit":7,"monthly_cost_limit_usd":2.5,"enforcement_mode":"warn_only"}"#),
        )
        .await;
        assert_eq!(quotas.status, StatusCode::OK);
        assert_eq!(quotas.json["quota"]["daily_request_limit"], 7);
        assert_eq!(quotas.json["quota"]["monthly_cost_limit_usd"], 2.5);
        assert_eq!(quotas.json["quota"]["enforcement_mode"], "warn_only");

        // Preferências: visit duas vezes incrementa; favorite alterna.
        for _ in 0..2 {
            send(
                state.clone(),
                Method::POST,
                "/api/v1/studios/preferences/visit",
                &auth,
                Some(r#"{"module_id":"chat"}"#),
            )
            .await;
        }
        let preferences = send(
            state.clone(),
            Method::GET,
            "/api/v1/studios/preferences",
            &auth,
            None,
        )
        .await;
        assert_eq!(preferences.json["preferences"][0]["open_count"], 2);
        let favorite = send(
            state.clone(),
            Method::POST,
            "/api/v1/studios/preferences/favorite",
            &auth,
            Some(r#"{"module_id":"chat","is_favorite":true}"#),
        )
        .await;
        assert_eq!(favorite.json["preference"]["is_favorite"], true);
        let toggled = send(
            state.clone(),
            Method::POST,
            "/api/v1/studios/preferences/favorite",
            &auth,
            Some(r#"{"module_id":"chat"}"#),
        )
        .await;
        assert_eq!(toggled.json["preference"]["is_favorite"], false);
    }

    #[tokio::test]
    async fn segundo_escritor_e_recusado_pelo_lease() {
        let (state, fixture) = studio_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "studio-extensions",
            fixture.db.path(),
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(150),
        );
        let state = state.with_studio_extensions_writer(std::sync::Arc::new(writer));
        let held = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let response = send(
            state,
            Method::POST,
            "/api/v1/chat/folders",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"name":"x"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }

    // ------------------------------------------------ inline-edit (IA)
    mod inline_edit {
        use std::collections::VecDeque;
        use std::sync::{Arc, Mutex};

        use axum::body::{Body, Bytes};
        use axum::extract::{Extension, State};
        use axum::http::{Method, StatusCode};
        use axum::response::{IntoResponse, Response as AxumResponse};
        use axum::routing::post;
        use axum::{Json, Router};
        use calmon_services::provider::OpenAiClient;
        use http_body_util::BodyExt;
        use serde_json::{json, Value};
        use tokio::net::TcpListener;

        use super::{send, studio_app, studio_writer, SESSION};
        use crate::auth::{Role, SessionUser};
        use crate::control_plane::assistant_loop::AssistantRuntime;
        use crate::routes::studio_extensions::inline_edit;

        /// Provedor SSE falso: devolve um roteiro por chamada e captura o corpo.
        #[derive(Clone)]
        struct FakeProvider {
            scripts: Arc<Mutex<VecDeque<String>>>,
            captured: Arc<Mutex<Vec<Value>>>,
        }

        async fn provider_handler(State(fake): State<FakeProvider>, body: Bytes) -> AxumResponse {
            fake.captured
                .lock()
                .map(|mut captured| {
                    captured.push(serde_json::from_slice(&body).unwrap_or(Value::Null))
                })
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
            let app = Router::new()
                .route("/v1/chat/completions", post(provider_handler))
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
            let mid = text
                .char_indices()
                .nth(text.chars().count() / 2)
                .map(|(index, _)| index)
                .unwrap_or(0);
            let (first, second) = text.split_at(mid);
            [
                sse(json!({ "choices": [{ "index": 0, "delta": { "content": first } }] })),
                sse(json!({ "choices": [{ "index": 0, "delta": { "content": second } }] })),
                sse(json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }] })),
                "data: [DONE]\n\n".to_owned(),
            ]
            .concat()
        }

        fn runtime(base_url: String) -> Arc<AssistantRuntime> {
            let client = OpenAiClient::builder(base_url, "test")
                .build()
                .expect("cliente");
            Arc::new(AssistantRuntime {
                client,
                model: "test-model".to_owned(),
                max_steps: 1,
            })
        }

        fn user() -> SessionUser {
            SessionUser {
                session_id: SESSION.to_owned(),
                username: "ana".to_owned(),
                role: Role::Admin,
                display_name: "Ana".to_owned(),
                must_change_password: false,
            }
        }

        #[tokio::test]
        async fn inline_edit_com_provedor_falso_grava_versoes_e_diff() {
            let (state, fixture) = studio_app().await;
            let (writer, _lease_dir) = studio_writer(fixture.db.path(), 500);
            let (base_url, server, captured) = spawn_fake(vec![
                text_round("```ts\nconst b = 2;\n```"),
                text_round("const c = 3;"),
            ])
            .await;
            let state = state
                .with_studio_extensions_writer(writer)
                .with_assistant_loop(runtime(base_url));
            let auth = [("x-calmon-session", SESSION)];

            // 1ª edição: sem versões → grava a original (v1) e a editada (v2).
            let first = send(
                state.clone(),
                Method::POST,
                "/api/v1/artifacts/inline-edit",
                &auth,
                Some(
                    r#"{"artifact_id":"art_edit","full_content":"const a = 1;","selection_text":"const a = 1;","action":"fix","title":"Código","kind":"code","language":"ts","session_id":"s1"}"#,
                ),
            )
            .await;
            assert_eq!(first.status, StatusCode::OK, "{:?}", first.json);
            assert_eq!(first.json["updated_content"], "const b = 2;");
            assert_eq!(first.json["model_used"], "test-model");
            assert_eq!(first.json["version"]["version_number"], 2);
            assert_eq!(first.json["version"]["edit_note"], "Ajuste IA (fix) · test-model");
            assert_eq!(
                first.json["diff"],
                json!([
                    { "type": "remove", "line": "const a = 1;", "lineNumberBefore": 1 },
                    { "type": "add", "line": "const b = 2;", "lineNumberAfter": 1 },
                ])
            );

            // 2ª edição: já há versões → grava só a editada (v3).
            let second = send(
                state.clone(),
                Method::POST,
                "/api/v1/artifacts/inline-edit",
                &auth,
                Some(
                    r#"{"artifact_id":"art_edit","full_content":"const b = 2;","selection_text":"const b = 2;","action":"custom","custom_instruction":"  deixe mais claro  "}"#,
                ),
            )
            .await;
            server.abort();
            assert_eq!(second.status, StatusCode::OK, "{:?}", second.json);
            assert_eq!(second.json["updated_content"], "const c = 3;");
            assert_eq!(second.json["version"]["version_number"], 3);

            // Versões persistidas: v3, v2 e a única original v1.
            let listed = send(
                state,
                Method::GET,
                "/api/v1/artifacts/art_edit/versions",
                &auth,
                None,
            )
            .await;
            let versions = listed.json["versions"].as_array().unwrap();
            assert_eq!(versions.len(), 3);
            assert_eq!(versions[0]["content"], "const c = 3;");
            assert_eq!(versions[1]["content"], "const b = 2;");
            assert_eq!(versions[2]["content"], "const a = 1;");
            assert_eq!(versions[2]["edit_note"], "Versão original");

            // O prompt foi o do Node: instrução de sistema exata e trecho.
            let requests = captured.lock().expect("captura").clone();
            assert_eq!(requests.len(), 2);
            let sent = &requests[0];
            assert_eq!(sent["model"], "test-model");
            assert_eq!(
                sent["messages"][0]["content"],
                "Você é o editor inline do Canvas do Calmon Studio. Retorne exclusivamente o código ou texto transformado, limpo e pronto para substituição direta."
            );
            let prompt = sent["messages"][1]["content"].as_str().expect("prompt");
            assert!(prompt.contains(
                "Corrija possíveis bugs, erros de sintaxe, casos de borda ou inconsistências."
            ));
            assert!(prompt.contains("(linguagem/formato: ts)"));
            assert!(prompt.contains("TRECHO SELECIONADO:\nconst a = 1;"));
            let second_prompt = requests[1]["messages"][1]["content"].as_str().unwrap();
            assert!(second_prompt.contains("deixe mais claro"));
            assert!(!second_prompt.contains("  deixe mais claro  "));
        }

        #[tokio::test]
        async fn inline_edit_com_corpo_invalido_responde_400() {
            let (state, fixture) = studio_app().await;
            let (writer, _lease_dir) = studio_writer(fixture.db.path(), 500);
            let state = state.with_studio_extensions_writer(writer);
            let response = send(
                state,
                Method::POST,
                "/api/v1/artifacts/inline-edit",
                &[("x-calmon-session", SESSION)],
                Some(r#"{"full_content":"   "}"#),
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST);
            assert_eq!(
                response.json["detail"],
                "Conteúdo do artefato está vazio."
            );
            assert_eq!(response.json["code"], "api_error");
        }

        #[tokio::test]
        async fn inline_edit_sem_runtime_responde_502() {
            let (state, fixture) = studio_app().await;
            let (writer, _lease_dir) = studio_writer(fixture.db.path(), 500);
            let state = state.with_studio_extensions_writer(writer);
            let response = send(
                state,
                Method::POST,
                "/api/v1/artifacts/inline-edit",
                &[("x-calmon-session", SESSION)],
                Some(r#"{"full_content":"conteúdo"}"#),
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_GATEWAY);
            assert_eq!(
                response.json["detail"],
                "Nenhum provedor de IA disponível. Configure uma chave de API em Configurações > Chaves de API ou instale um modelo local no Ollama."
            );
            assert_eq!(response.json["code"], "api_error");
        }

        #[tokio::test]
        async fn inline_edit_sem_sessao_responde_401() {
            let (state, fixture) = studio_app().await;
            let (writer, _lease_dir) = studio_writer(fixture.db.path(), 500);
            let state = state.with_studio_extensions_writer(writer);
            let response = send(
                state,
                Method::POST,
                "/api/v1/artifacts/inline-edit",
                &[],
                Some(r#"{"full_content":"x"}"#),
            )
            .await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED);
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none());
        }

        /// Sem a flag de escrita a rota não existe no Axum (404). O handler do
        /// Node não tem 404 próprio: qualquer `artifact_id` cria a primeira versão.
        #[tokio::test]
        async fn inline_edit_sem_a_flag_responde_404() {
            let (state, _fixture) = studio_app().await;
            let response = send(
                state,
                Method::POST,
                "/api/v1/artifacts/inline-edit",
                &[("x-calmon-session", SESSION)],
                Some(r#"{"full_content":"x"}"#),
            )
            .await;
            assert_eq!(response.status, StatusCode::NOT_FOUND);
        }

        /// Com IA configurada mas sem o lease `studio-extensions`, a escrita
        /// responde 503 (a rota só é registrada com writer, então o handler é
        /// chamado diretamente, como nos testes de `notebooks.rs`).
        #[tokio::test]
        async fn inline_edit_sem_writer_responde_503() {
            let (state, _fixture) = studio_app().await;
            let (base_url, server, _captured) = spawn_fake(vec![text_round("ok")]).await;
            let state = state.with_assistant_loop(runtime(base_url));

            let result = inline_edit(
                State(state),
                Extension(user()),
                Some(Json(json!({ "full_content": "x" }))),
            )
            .await;
            server.abort();
            let Err(error) = result else {
                panic!("esperava erro sem writer");
            };
            let response = error.into_response();
            assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
            let body = response.into_body().collect().await.unwrap().to_bytes();
            let json: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(json["code"], "service_unavailable");
        }
    }

    // ------------------------------------------- documentos de projeto (RAG)
    mod project_documents {
        use std::sync::{Arc, Mutex};

        use axum::body::Bytes;
        use axum::extract::{Extension, Path, State};
        use axum::http::{Method, StatusCode};
        use axum::response::IntoResponse;
        use axum::routing::post;
        use axum::{Json, Router};
        use http_body_util::BodyExt;
        use serde_json::{json, Value};
        use tokio::net::TcpListener;

        use super::{send, studio_app, studio_app_with, studio_writer, SESSION};
        use crate::auth::{Role, SessionUser};
        use crate::routes::studio_extensions::add_project_document;

        const PROJECT_P1: &str = "INSERT INTO studio_projects (id, owner_user_id, name, description, system_instructions, default_model, default_agent_role, color, created_at, updated_at)
             VALUES ('p1', 'ana', 'Projeto', 'desc', 'instruções', 'modelo', 'calmon_master', '#3b82f6', '2026-01-01', '2026-01-05')";

        /// Worker falso de embeddings: devolve um vetor de 384 dimensões por
        /// texto e captura o corpo recebido.
        #[derive(Clone)]
        struct FakeEmbeddings {
            captured: Arc<Mutex<Vec<Value>>>,
        }

        async fn embeddings_handler(State(fake): State<FakeEmbeddings>, body: Bytes) -> Json<Value> {
            let parsed: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
            fake.captured
                .lock()
                .map(|mut captured| captured.push(parsed.clone()))
                .ok();
            let texts = parsed
                .get("texts")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let vectors: Vec<Value> = texts
                .iter()
                .enumerate()
                .map(|(index, _)| {
                    Value::Array(
                        (0..384)
                            .map(|dim| json!(((index + dim + 1) as f64) / 1024.0))
                            .collect(),
                    )
                })
                .collect();
            Json(json!({ "model": "fake-embedding", "dimensions": 384, "vectors": vectors }))
        }

        async fn spawn_embeddings(
        ) -> (String, Arc<Mutex<Vec<Value>>>, tokio::task::JoinHandle<()>) {
            let listener = TcpListener::bind("127.0.0.1:0").await.expect("porta");
            let address = listener.local_addr().expect("endereço");
            let fake = FakeEmbeddings {
                captured: Arc::new(Mutex::new(Vec::new())),
            };
            let captured = fake.captured.clone();
            let app = Router::new()
                .route("/embeddings", post(embeddings_handler))
                .with_state(fake);
            let task = tokio::spawn(async move {
                let _ = axum::serve(listener, app).await;
            });
            (format!("http://{address}"), captured, task)
        }

        fn user() -> SessionUser {
            SessionUser {
                session_id: SESSION.to_owned(),
                username: "ana".to_owned(),
                role: Role::Admin,
                display_name: "Ana".to_owned(),
                must_change_password: false,
            }
        }

        /// Linhas `(embedding_model, embedding_json)` na ordem dos chunks.
        async fn stored_chunks(fixture: &super::Fixture) -> Vec<(String, String)> {
            let path = fixture.db.path().to_path_buf();
            tokio::task::spawn_blocking(move || {
                let repo = calmon_storage::StudioExtensionsRepository::writable(path).unwrap();
                let conn = repo.connection();
                let mut stmt = conn
                    .prepare(
                        "SELECT embedding_model, embedding_json FROM studio_project_chunks \
                         ORDER BY chunk_index ASC",
                    )
                    .unwrap();
                let rows = stmt
                    .query_map([], |row| {
                        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                    })
                    .unwrap();
                rows.map(Result::unwrap).collect::<Vec<_>>()
            })
            .await
            .unwrap()
        }

        #[tokio::test]
        async fn documento_feliz_com_worker_falso_indexa_semanticamente() {
            let (state, fixture) = studio_app_with(&[PROJECT_P1]).await;
            let (writer, _lease_dir) = studio_writer(fixture.db.path(), 500);
            let (base_url, captured, server) = spawn_embeddings().await;
            let state = state
                .with_studio_extensions_writer(writer)
                .with_python_worker(
                    calmon_services::python_worker::PythonWorkerConfig::new(base_url),
                );

            let response = send(
                state,
                Method::POST,
                "/api/v1/studio-projects/p1/documents",
                &[("x-calmon-session", SESSION)],
                Some(
                    r#"{"title":"  Especificação  ","content":"  Primeiro parágrafo.\n\nSegundo parágrafo.  ","source_type":" md "}"#,
                ),
            )
            .await;
            server.abort();

            assert_eq!(response.status, StatusCode::CREATED, "{:?}", response.json);
            assert_eq!(response.json["document"]["title"], "Especificação");
            assert_eq!(response.json["document"]["source_type"], "md");
            assert_eq!(
                response.json["document"]["content"],
                "Primeiro parágrafo.\n\nSegundo parágrafo."
            );
            assert_eq!(response.json["document"]["chunk_count"], 1);
            assert_eq!(response.json["chunks_indexed"], 1);
            assert_eq!(response.json["embedding_model"], "fake-embedding");

            let requests = captured.lock().expect("captura").clone();
            assert_eq!(requests.len(), 1);
            assert_eq!(
                requests[0]["texts"],
                json!(["Primeiro parágrafo.\n\nSegundo parágrafo."])
            );

            let chunks = stored_chunks(&fixture).await;
            assert_eq!(chunks.len(), 1);
            assert_eq!(chunks[0].0, "fake-embedding");
            let vector: Value = serde_json::from_str(&chunks[0].1).unwrap();
            assert_eq!(vector.as_array().unwrap().len(), 384);
        }

        #[tokio::test]
        async fn documento_de_projeto_inexistente_responde_404() {
            let (state, fixture) = studio_app().await;
            let (writer, _lease_dir) = studio_writer(fixture.db.path(), 500);
            let state = state.with_studio_extensions_writer(writer);
            let response = send(
                state,
                Method::POST,
                "/api/v1/studio-projects/nada/documents",
                &[("x-calmon-session", SESSION)],
                Some(r#"{"title":"t","content":"c"}"#),
            )
            .await;
            assert_eq!(response.status, StatusCode::NOT_FOUND);
            assert_eq!(
                response.json["detail"],
                "Projeto do Estúdio não encontrado."
            );
            assert_eq!(response.json["code"], "not_found");
        }

        #[tokio::test]
        async fn documento_com_corpo_invalido_responde_400() {
            let (state, fixture) = studio_app_with(&[PROJECT_P1]).await;
            let (writer, _lease_dir) = studio_writer(fixture.db.path(), 500);
            let state = state.with_studio_extensions_writer(writer);
            for body in [
                r#"{"title":"   ","content":"c"}"#,
                r#"{"title":"t","content":"   "}"#,
                r#"{}"#,
            ] {
                let response = send(
                    state.clone(),
                    Method::POST,
                    "/api/v1/studio-projects/p1/documents",
                    &[("x-calmon-session", SESSION)],
                    Some(body),
                )
                .await;
                assert_eq!(response.status, StatusCode::BAD_REQUEST, "{body}");
                assert_eq!(
                    response.json["detail"],
                    "Informe título e conteúdo do documento."
                );
                assert_eq!(response.json["code"], "api_error");
            }
        }

        #[tokio::test]
        async fn worker_offline_mantem_o_indice_local() {
            let (state, fixture) = studio_app_with(&[PROJECT_P1]).await;
            let (writer, _lease_dir) = studio_writer(fixture.db.path(), 500);
            let state = state
                .with_studio_extensions_writer(writer)
                .with_python_worker(
                    calmon_services::python_worker::PythonWorkerConfig::new(
                        "http://127.0.0.1:1",
                    ),
                );
            let response = send(
                state,
                Method::POST,
                "/api/v1/studio-projects/p1/documents",
                &[("x-calmon-session", SESSION)],
                Some(r#"{"title":"Doc","content":"texto para indexar"}"#),
            )
            .await;
            assert_eq!(response.status, StatusCode::CREATED, "{:?}", response.json);
            assert_eq!(response.json["chunks_indexed"], 1);
            assert_eq!(response.json["embedding_model"], "local-hybrid-256");
            let chunks = stored_chunks(&fixture).await;
            assert_eq!(chunks.len(), 1);
            assert_eq!(chunks[0].0, "local-hybrid-256");
        }

        #[tokio::test]
        async fn documento_sem_sessao_responde_401() {
            let (state, fixture) = studio_app().await;
            let (writer, _lease_dir) = studio_writer(fixture.db.path(), 500);
            let state = state.with_studio_extensions_writer(writer);
            let response = send(
                state,
                Method::POST,
                "/api/v1/studio-projects/p1/documents",
                &[],
                Some(r#"{"title":"t","content":"c"}"#),
            )
            .await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED);
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none());
        }

        /// Sem a flag de escrita a rota não é montada; o 503 defensivo do
        /// `run_write` é verificado chamando o handler diretamente.
        #[tokio::test]
        async fn documento_sem_writer_responde_503() {
            let (state, _fixture) = studio_app().await;
            let result = add_project_document(
                State(state),
                Extension(user()),
                Path("p1".to_owned()),
                Some(Json(json!({ "title": "t", "content": "c" }))),
            )
            .await;
            let Err(error) = result else {
                panic!("esperava erro sem writer");
            };
            let response = error.into_response();
            assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
            let body = response.into_body().collect().await.unwrap().to_bytes();
            let json: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(json["code"], "service_unavailable");
        }

        #[test]
        fn chunking_e_embedding_local_seguem_o_algoritmo_do_node() {
            use crate::routes::studio_extensions::{
                chunk_document_for_rag, compute_local_hash_embedding,
            };

            assert!(chunk_document_for_rag("   ").is_empty());
            let long = "a".repeat(1_400);
            let chunks = chunk_document_for_rag(&long);
            assert!(chunks.len() >= 2);
            assert!(chunks.iter().all(|chunk| chunk.len() <= 650));
            // Sobreposição: o segundo chunk começa no passo 550, então os
            // últimos 100 caracteres do primeiro repetem o início do segundo.
            assert_eq!(&chunks[0][550..650], &chunks[1][0..100]);

            let vector = compute_local_hash_embedding("busca vetorial em PostgreSQL");
            assert_eq!(vector.len(), 256);
            let norm: f64 = vector.iter().map(|value| value * value).sum::<f64>().sqrt();
            assert!((norm - 1.0).abs() < 1e-4);
            // Valores conferidos com o `computeLocalHashEmbedding` do Node.
            assert_eq!(
                vector[..10],
                [0.0, 0.0, 0.0, 0.0, 0.086051, 0.0, 0.0, 0.0, 0.267713, 0.0]
            );
            assert_eq!(
                compute_local_hash_embedding(
                    "Autenticação OAuth2, cookies HttpOnly e rotação segura de sessões."
                )[..10],
                [0.0, 0.0, 0.0, 0.0, 0.0, -0.050696, 0.0, -0.050696, 0.101391, 0.0]
            );
            assert_eq!(compute_local_hash_embedding(""), vec![0.0; 256]);

            // Mesmo corte do Node para o texto composto (parágrafos + bloco longo).
            let sample = format!(
                "Parágrafo um sobre autenticação OAuth2 e sessões.\n\nParágrafo dois, bem maior, que fala de PostgreSQL com pgvector, índices HNSW e busca vetorial rápida no dia a dia.\n\n{}",
                "x".repeat(1_400)
            );
            let chunks = chunk_document_for_rag(&sample);
            assert_eq!(chunks.len(), 4);
            assert_eq!(chunks[1].len(), 650);
            assert_eq!(chunks[2].len(), 650);
            assert_eq!(chunks[3].len(), 300);
        }
    }
}
