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
//! | 10 | `POST /studio-projects/:id/documents` | grava documento + chunks + reindex semântico (IA) | `{document,chunks_indexed,embedding_model}`; 201/400/404 | adiada (IA/embeddings) |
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
//! | 21 | `POST /artifacts/inline-edit` | IA + grava versões | `{version,updated_content,model_used,diff}`; 200/400/502 | adiada (IA) |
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
//! - `POST /studio-projects/:id/documents` indexa chunks locais e, quando há
//!   provedor configurado, refaz o embedding por IA (Gemini/Ollama).
//! - `.../documents/upload` recebe base64, extrai texto de PDF/DOCX e indexa.
//! - `POST /artifacts/inline-edit` chama `runHybridInference` e grava versões.
//! - `POST /system/provider-diagnostics` faz probes HTTP reais e lê o cofre.
//! - `GET /prompts`: quando o owner ainda não tem prompts, o repositório Node
//!   semeia 3 modelos (escrita incidental). O Axum não escreve em leitura:
//!   responde **503** e o proxy cai no Express, que mantém o seed. Depois do
//!   seed a leitura é servida pelo Axum.
//!
//! ## Escrita
//!
//! Só com `CALMON_RUST_WRITES` contendo `studio-extensions`: lease → epoch →
//! conexão gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Sem a flag
//! as 15 rotas de escrita não existem aqui e o Express atende como hoje.

use axum::extract::{Extension, Path, State};
use axum::http::StatusCode;
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use calmon_storage::{
    js_string, js_truthy, postgres_readiness, StorageError, StudioExtensionsRepository,
    PGVECTOR_MIGRATION_SQL, PGVECTOR_SCHEMA_VERSION,
};
use serde_json::{json, Map, Value};

use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, Role, SessionUser,
};
use crate::error::ApiError;
use crate::state::AppState;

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
}
