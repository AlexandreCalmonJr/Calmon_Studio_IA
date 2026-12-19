//! Domínio `notebooks` (server/routes/notebooksRouter.ts) — Fase 5.
//!
//! ## Enumeração das 11 rotas
//!
//! | Rota | Situação | Motivo |
//! |---|---|---|
//! | `GET /notebooks/folders` | **migrada** | `SELECT` read-only em `assistant_folders` |
//! | `GET /notebooks/folders/:id/sources` | **migrada** | `SELECT` read-only em `assistant_folder_sources` |
//! | `POST /notebooks/folders/:id/query` | **migrada** | só lê as fontes; ranking híbrido é puro (sem escrita) |
//! | `GET /notebooks/folders/:id/deliverables` | **migrada** | `SELECT` read-only em `assistant_folder_deliverables` |
//! | `POST /notebooks/folders` | **migrada sob flag** | `INSERT` em `assistant_folders` (lease `notebooks`) |
//! | `DELETE /notebooks/folders/:id` | **migrada sob flag** | `DELETE` em `assistant_folders` (cascata de FK) |
//! | `POST /notebooks/folders/:id/sources` | **migrada sob flag** | valida a URL e faz `INSERT` da fonte + `UPDATE` da pasta; o fetch HTTP do link fica no proxy Express |
//! | `POST /notebooks/folders/:id/sources/upload` | **migrada sob flag** | `INSERT` da fonte; extração completa (.xlsx, transcrição de áudio) fica no proxy Express, com subset local para chamadas diretas |
//! | `PATCH /notebooks/folders/:id/sources/:sourceId` | **migrada sob flag** | `UPDATE` de `selected` |
//! | `DELETE /notebooks/folders/:id/sources/:sourceId` | **migrada sob flag** | `DELETE` da fonte |
//! | `POST /notebooks/folders/:id/deliverables` | **migrada sob flag** | `INSERT` da entrega |
//!
//! Por padrão o Node é o **único escritor**: as 7 rotas de escrita ficam no
//! Express e o Axum nem as expõe (o teste de fronteira garante 404/405). Com
//! `CALMON_RUST_WRITES` contendo `notebooks` (porta G9), as mesmas 7 rotas
//! existem aqui e cada escrita roda sob o lease do
//! [`crate::writer::DomainWriter`] com uma conexão gravável de vida curta e
//! `BEGIN IMMEDIATE`; o proxy do Express não cai no handler Express. As 4
//! leituras usam a conexão READ-ONLY de `calmon-storage` com o `username` da
//! sessão validada, exatamente como `resolveUserId` no Express
//! (`calmonUser.username`).
//!
//! O que continua no Node mesmo com a flag: a busca HTTP da fonte `link`
//! (fetch de 7 s + limpeza do HTML) e a extração completa do upload
//! (`.xlsx` via exceljs e transcrição de áudio via OpenAI). O proxy envia o
//! `content` já pronto; o Axum valida a URL (`isSafePublicWebUrl`) antes de
//! persistir e, em chamadas diretas, extrai o subset local de
//! texto/PDF/DOCX.

use axum::extract::{Extension, Path, State};
use axum::http::StatusCode;
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, patch, post};
use axum::{Json, Router};
use calmon_contracts::{
    AssistantFolder, AssistantFolderDeliverable, AssistantFolderSource, DetailCodeError,
    FolderCitationHit, NotebookDeliverablesResponse, NotebookFoldersResponse,
    NotebookQueryResponse, NotebookSourcesResponse,
};
use calmon_storage::{
    AddSourceInput, CreateDeliverableInput, CreateFolderInput, NotebooksRepository, Param,
    ReadOnlyDb, StorageError,
};
use serde_json::{json, Value};
use sqlx::sqlite::SqliteRow;
use sqlx::Row;

use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, SessionUser,
};
use crate::error::ApiError;
use crate::state::AppState;

const FOLDERS_QUERY: &str = "\
SELECT id, user_id, name, color_hex, icon, description, created_at, updated_at \
FROM assistant_folders WHERE user_id = ?1 ORDER BY updated_at DESC";

const SOURCES_QUERY: &str = "\
SELECT id, folder_id, user_id, title, source_type, content, selected, created_at \
FROM assistant_folder_sources WHERE folder_id = ?1 AND user_id = ?2 ORDER BY created_at ASC";

const DELIVERABLES_QUERY: &str = "\
SELECT id, folder_id, user_id, kind, title, content, created_at \
FROM assistant_folder_deliverables WHERE folder_id = ?1 AND user_id = ?2 ORDER BY created_at DESC";

/// `queryFolderWithCitations` pede 4 citações ao ranking híbrido.
const QUERY_LIMIT: usize = 4;
/// Constante `k` do Reciprocal Rank Fusion do `NotebookEngine`.
const RRF_K: f64 = 60.0;

pub fn router(state: AppState) -> Router<AppState> {
    // As 7 rotas de escrita só existem com o escritor habilitado
    // (`CALMON_RUST_WRITES` contendo `notebooks`). Flag desligada = fronteira
    // da Fase 4 (404/405 no Axum, Express atende).
    let writes_enabled = state.notebooks_writer.is_some();
    // Mesma ordem do requireAuth do Express: sessão → CSRF/Origin → senha.
    let mut session_routes = Router::new()
        .route("/api/v1/notebooks/folders", get(list_folders))
        .route("/api/v1/notebooks/folders/{id}/sources", get(list_sources))
        .route(
            "/api/v1/notebooks/folders/{id}/deliverables",
            get(list_deliverables),
        )
        .route("/api/v1/notebooks/folders/{id}/query", post(query_folder));
    if writes_enabled {
        session_routes = session_routes
            .route("/api/v1/notebooks/folders", post(create_folder))
            .route("/api/v1/notebooks/folders/{id}", delete(delete_folder))
            .route("/api/v1/notebooks/folders/{id}/sources", post(add_source))
            .route(
                "/api/v1/notebooks/folders/{id}/sources/upload",
                post(upload_source),
            )
            .route(
                "/api/v1/notebooks/folders/{id}/sources/{source_id}",
                patch(toggle_source).delete(delete_source),
            )
            .route(
                "/api/v1/notebooks/folders/{id}/deliverables",
                post(create_deliverable),
            );
    }
    let session_routes = session_routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    Router::new().merge(session_routes)
}

/// Erro local: as rotas `notebooks` do Express respondem `{detail, code}` sem
/// `error`, forma que o envelope padrão [`ApiError`] não reproduz.
enum NotebookError {
    Api(ApiError),
    Custom {
        status: StatusCode,
        detail: String,
        code: &'static str,
    },
}

impl NotebookError {
    fn custom(status: StatusCode, detail: impl Into<String>, code: &'static str) -> Self {
        Self::Custom {
            status,
            detail: detail.into(),
            code,
        }
    }
}

impl From<ApiError> for NotebookError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl IntoResponse for NotebookError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Custom {
                status,
                detail,
                code,
            } => (
                status,
                Json(DetailCodeError {
                    detail,
                    code: code.to_owned(),
                }),
            )
                .into_response(),
        }
    }
}

fn storage(state: &AppState) -> Result<&ReadOnlyDb, NotebookError> {
    state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para notebooks.").into()
    })
}

fn row_error(err: sqlx::Error) -> NotebookError {
    tracing::warn!(error = %err, "falha ao ler linha de notebook no SQLite");
    ApiError::internal("Falha ao ler os dados do notebook.").into()
}

fn storage_error(err: calmon_storage::StorageError) -> NotebookError {
    tracing::warn!(error = %err, "falha ao consultar notebooks no SQLite");
    ApiError::internal("Falha ao consultar os dados do notebook.").into()
}

fn folder_from_row(row: &SqliteRow) -> Result<AssistantFolder, NotebookError> {
    Ok(AssistantFolder {
        id: row.try_get("id").map_err(row_error)?,
        user_id: row.try_get("user_id").map_err(row_error)?,
        name: row.try_get("name").map_err(row_error)?,
        color_hex: row.try_get("color_hex").map_err(row_error)?,
        icon: row.try_get("icon").map_err(row_error)?,
        description: row.try_get("description").map_err(row_error)?,
        created_at: row.try_get("created_at").map_err(row_error)?,
        updated_at: row.try_get("updated_at").map_err(row_error)?,
    })
}

fn source_from_row(row: &SqliteRow) -> Result<AssistantFolderSource, NotebookError> {
    let selected: i64 = row.try_get("selected").map_err(row_error)?;
    Ok(AssistantFolderSource {
        id: row.try_get("id").map_err(row_error)?,
        folder_id: row.try_get("folder_id").map_err(row_error)?,
        user_id: row.try_get("user_id").map_err(row_error)?,
        title: row.try_get("title").map_err(row_error)?,
        source_type: row.try_get("source_type").map_err(row_error)?,
        content: row.try_get("content").map_err(row_error)?,
        selected: selected == 1,
        created_at: row.try_get("created_at").map_err(row_error)?,
    })
}

fn deliverable_from_row(row: &SqliteRow) -> Result<AssistantFolderDeliverable, NotebookError> {
    Ok(AssistantFolderDeliverable {
        id: row.try_get("id").map_err(row_error)?,
        folder_id: row.try_get("folder_id").map_err(row_error)?,
        user_id: row.try_get("user_id").map_err(row_error)?,
        kind: row.try_get("kind").map_err(row_error)?,
        title: row.try_get("title").map_err(row_error)?,
        content: row.try_get("content").map_err(row_error)?,
        created_at: row.try_get("created_at").map_err(row_error)?,
    })
}

/// Espelha `GET /notebooks/folders`.
async fn list_folders(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<NotebookFoldersResponse>, NotebookError> {
    let storage = storage(&state)?;
    let rows = storage
        .fetch_all(FOLDERS_QUERY, &[Param::Text(session.username)])
        .await
        .map_err(storage_error)?;
    let folders = rows
        .iter()
        .map(folder_from_row)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Json(NotebookFoldersResponse { folders }))
}

async fn load_sources(
    storage: &ReadOnlyDb,
    user_id: &str,
    folder_id: &str,
) -> Result<Vec<AssistantFolderSource>, NotebookError> {
    let rows = storage
        .fetch_all(
            SOURCES_QUERY,
            &[
                Param::Text(folder_id.to_owned()),
                Param::Text(user_id.to_owned()),
            ],
        )
        .await
        .map_err(storage_error)?;
    rows.iter()
        .map(source_from_row)
        .collect::<Result<Vec<_>, _>>()
}

/// Espelha `GET /notebooks/folders/:id/sources`.
async fn list_sources(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(folder_id): Path<String>,
) -> Result<Json<NotebookSourcesResponse>, NotebookError> {
    let storage = storage(&state)?;
    let sources = load_sources(storage, &session.username, &folder_id).await?;
    Ok(Json(NotebookSourcesResponse { sources }))
}

/// Espelha `GET /notebooks/folders/:id/deliverables`.
async fn list_deliverables(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(folder_id): Path<String>,
) -> Result<Json<NotebookDeliverablesResponse>, NotebookError> {
    let storage = storage(&state)?;
    let rows = storage
        .fetch_all(
            DELIVERABLES_QUERY,
            &[Param::Text(folder_id), Param::Text(session.username)],
        )
        .await
        .map_err(storage_error)?;
    let deliverables = rows
        .iter()
        .map(deliverable_from_row)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Json(NotebookDeliverablesResponse { deliverables }))
}

/// Espelha `POST /notebooks/folders/:id/query`: lê as fontes e ranqueia em
/// memória, sem tocar em estado mutável do Node nem escrever no SQLite.
async fn query_folder(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(folder_id): Path<String>,
    body: Option<Json<serde_json::Value>>,
) -> Result<Json<NotebookQueryResponse>, NotebookError> {
    let storage = storage(&state)?;
    let question = question_from_body(body.map(|Json(value)| value));
    if question.is_empty() {
        return Err(NotebookError::custom(
            StatusCode::BAD_REQUEST,
            "Pergunta obrigatória.",
            "NOTEBOOK_EMPTY_QUERY",
        ));
    }
    let sources = load_sources(storage, &session.username, &folder_id).await?;
    Ok(Json(query_folder_response(&sources, &question)))
}

// ------------------------------------------------------------- escrita (G9)

/// Executa uma operação de escrita do repositório de notebooks sob lease.
///
/// `spawn_blocking`: o repositório é `rusqlite` síncrono e a espera pelo lease
/// não pode bloquear uma worker thread do runtime.
async fn run_notebook_write<T, F>(state: &AppState, op: F) -> Result<T, NotebookError>
where
    T: Send + 'static,
    F: FnOnce(&NotebooksRepository) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.notebooks_writer.clone().ok_or_else(|| {
        NotebookError::Api(ApiError::service_unavailable(
            "Escritor Rust de notebooks não configurado (CALMON_RUST_WRITES=notebooks).",
        ))
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = NotebooksRepository::writable(db_path)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| {
        NotebookError::Api(ApiError::internal(format!(
            "Tarefa de escrita de notebooks falhou: {err}"
        )))
    })?
    .map_err(|err| NotebookError::Api(err.into_api_error(domain)))
}

fn body_value(body: Option<Json<Value>>) -> Value {
    body.map(|Json(value)| value).unwrap_or(Value::Null)
}

/// `String(value || default)` para campos opcionais do corpo.
fn body_string(body: &Value, key: &str) -> Option<String> {
    match body.get(key) {
        Some(value) if js_truthy(value) => Some(js_string(value)),
        _ => None,
    }
}

/// `Boolean(value)` para `selected` (só `false` literal desliga).
fn body_selected(body: &Value, key: &str) -> Option<bool> {
    match body.get(key) {
        Some(Value::Bool(false)) => Some(false),
        Some(_) => None,
        None => None,
    }
}

/// `^https?://` case-insensitive, como o regex do Express.
fn starts_with_http_url(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.starts_with("http://") || lower.starts_with("https://")
}

/// `isSafePublicWebUrl` do `notebookEngine`: só http(s) e host público.
///
/// A checagem é textual sobre a autoridade (mesmas listas do Node). O parser
/// de URL do Node normaliza IPv4 não canônico e IPv6; aqui os colchetes do
/// IPv6 são removidos antes da comparação (mais restritivo que o Node). O
/// fetch do link roda no proxy Express, que valida com a função original.
fn is_safe_public_web_url(raw_url: &str) -> bool {
    let trimmed = raw_url.trim();
    let Some((scheme, rest)) = trimmed.split_once("://") else {
        return false;
    };
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return false;
    }
    // Autoridade até '/', '?' ou '#'; o último '@' separa o userinfo e o
    // primeiro ':' (fora de colchetes IPv6) separa a porta.
    let authority = rest
        .split(|character| matches!(character, '/' | '?' | '#'))
        .next()
        .unwrap_or_default();
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    let host = if let Some(inner) = host_port.strip_prefix('[') {
        inner.split(']').next().unwrap_or_default()
    } else {
        host_port.split(':').next().unwrap_or_default()
    };
    let host = host.to_ascii_lowercase();
    if host.is_empty() {
        return false;
    }
    if matches!(host.as_str(), "localhost" | "127.0.0.1" | "0.0.0.0" | "::1")
        || host.starts_with("10.")
        || host.starts_with("192.168.")
        || host.ends_with(".local")
    {
        return false;
    }
    // `/^172\.(1[6-9]|2\d|3[01])\./`: exige o ponto depois do 2º octeto.
    let mut octets = host.split('.');
    if octets.next() == Some("172") {
        if let Some(second) = octets.next().and_then(|part| part.parse::<u32>().ok()) {
            if (16..=31).contains(&second) && octets.next().is_some() {
                return false;
            }
        }
    }
    true
}

/// `POST /notebooks/folders` sob lease (201).
async fn create_folder(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), NotebookError> {
    let body = body_value(body);
    let folder = run_notebook_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.create_folder(
            &session.username,
            &CreateFolderInput {
                id: None,
                name: body_string(&body, "name").unwrap_or_default(),
                color_hex: body_string(&body, "color_hex"),
                icon: body_string(&body, "icon"),
                description: body_string(&body, "description"),
                now,
            },
        )
    })
    .await?;
    Ok((StatusCode::CREATED, Json(json!({ "folder": folder }))))
}

/// `DELETE /notebooks/folders/:id` sob lease (404 quando não é do usuário).
async fn delete_folder(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(folder_id): Path<String>,
) -> Result<Json<Value>, NotebookError> {
    let deleted = run_notebook_write(&state, move |repo| {
        repo.delete_folder(&session.username, &folder_id)
    })
    .await?;
    if !deleted {
        return Err(NotebookError::custom(
            StatusCode::NOT_FOUND,
            "Pasta não encontrada.",
            "NOTEBOOK_FOLDER_NOT_FOUND",
        ));
    }
    Ok(Json(json!({ "deleted": true })))
}

/// `POST /notebooks/folders/:id/sources` sob lease (201/404).
///
/// O fetch HTTP da fonte `link` fica no proxy Express (sem cliente HTTP no
/// workspace Rust). Aqui rodam a validação pura da URL
/// ([`is_safe_public_web_url`], a mesma de `isSafePublicWebUrl`) e a
/// persistência.
async fn add_source(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(folder_id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), NotebookError> {
    let body = body_value(body);
    // `let finalContent = String(body.content || '').trim()` do Express.
    let content = body_string(&body, "content")
        .unwrap_or_default()
        .trim()
        .to_owned();
    let source_type = body_string(&body, "source_type");
    // `body.source_type === 'link' && /^https?:\/\//i.test(finalContent)`.
    // Comparação estrita com a string: outros tipos não casam, como no Node.
    let is_link = body.get("source_type").and_then(Value::as_str) == Some("link");
    if is_link && starts_with_http_url(&content) && !is_safe_public_web_url(&content) {
        return Err(NotebookError::custom(
            StatusCode::BAD_REQUEST,
            "URL bloqueada pela política de segurança.",
            "UNSAFE_URL",
        ));
    }
    let source = run_notebook_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.add_source(
            &session.username,
            &folder_id,
            &AddSourceInput {
                id: None,
                title: body_string(&body, "title").unwrap_or_default(),
                source_type,
                content,
                selected: body_selected(&body, "selected"),
                now,
            },
        )
    })
    .await?;
    match source {
        Some(source) => Ok((StatusCode::CREATED, Json(json!({ "source": source })))),
        None => Err(NotebookError::custom(
            StatusCode::NOT_FOUND,
            "Pasta não encontrada ou sem permissão.",
            "NOTEBOOK_FOLDER_NOT_FOUND",
        )),
    }
}

/// `POST /notebooks/folders/:id/sources/upload` sob lease.
///
/// Aceita o corpo normalizado pelo proxy (`content` já extraído pelo Node) ou
/// `{filename, base64}` para chamadas diretas, com extração local dos formatos
/// que não exigem dependências externas. Qualquer falha vira 400
/// `NOTEBOOK_UPLOAD_FAILED`, como o `try/catch` do Express.
async fn upload_source(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(folder_id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), NotebookError> {
    let body = body_value(body);
    let (title, source_type, content) = match body.get("content") {
        // Caminho do proxy: o Node já extraiu o texto (exceljs, áudio, links).
        Some(Value::String(content)) => (
            body_string(&body, "title").unwrap_or_else(|| "arquivo.txt".to_owned()),
            body_string(&body, "source_type"),
            content.clone(),
        ),
        _ => {
            let filename = body_string(&body, "filename")
                .unwrap_or_else(|| "arquivo.txt".to_owned())
                .trim()
                .to_owned();
            let raw = body_string(&body, "base64").unwrap_or_default();
            let raw = raw.trim();
            if raw.is_empty() {
                return Err(NotebookError::custom(
                    StatusCode::BAD_REQUEST,
                    "Arquivo vazio.",
                    "NOTEBOOK_EMPTY_UPLOAD",
                ));
            }
            let bytes = decode_base64(raw);
            let (source_type, content) = extract_text_from_uploaded_file(&filename, &bytes)
                .map_err(|detail| {
                    NotebookError::custom(StatusCode::BAD_REQUEST, detail, "NOTEBOOK_UPLOAD_FAILED")
                })?;
            (filename, Some(source_type), content)
        }
    };

    let source = run_notebook_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.add_source(
            &session.username,
            &folder_id,
            &AddSourceInput {
                id: None,
                title,
                source_type,
                content,
                selected: Some(true),
                now,
            },
        )
    })
    .await?;
    match source {
        Some(source) => Ok((StatusCode::CREATED, Json(json!({ "source": source })))),
        None => Err(NotebookError::custom(
            StatusCode::BAD_REQUEST,
            "Pasta não encontrada ou sem permissão.",
            "NOTEBOOK_UPLOAD_FAILED",
        )),
    }
}

/// `PATCH /notebooks/folders/:id/sources/:sourceId` sob lease.
async fn toggle_source(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path((folder_id, source_id)): Path<(String, String)>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, NotebookError> {
    let selected = body_value(body)
        .get("selected")
        .map(js_truthy)
        .unwrap_or(false);
    let updated = run_notebook_write(&state, move |repo| {
        repo.toggle_source_selected(&session.username, &folder_id, &source_id, selected)
    })
    .await?;
    if !updated {
        return Err(NotebookError::custom(
            StatusCode::NOT_FOUND,
            "Fonte não encontrada.",
            "NOTEBOOK_SOURCE_NOT_FOUND",
        ));
    }
    Ok(Json(json!({ "updated": true, "selected": selected })))
}

/// `DELETE /notebooks/folders/:id/sources/:sourceId` sob lease.
async fn delete_source(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path((folder_id, source_id)): Path<(String, String)>,
) -> Result<Json<Value>, NotebookError> {
    let deleted = run_notebook_write(&state, move |repo| {
        repo.delete_source(&session.username, &folder_id, &source_id)
    })
    .await?;
    if !deleted {
        return Err(NotebookError::custom(
            StatusCode::NOT_FOUND,
            "Fonte não encontrada.",
            "NOTEBOOK_SOURCE_NOT_FOUND",
        ));
    }
    Ok(Json(json!({ "deleted": true })))
}

/// `POST /notebooks/folders/:id/deliverables` sob lease (201).
///
/// Como no Node, a pasta não é checada antes: pasta inexistente viola a FK e
/// vira 500.
async fn create_deliverable(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(folder_id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), NotebookError> {
    let body = body_value(body);
    let deliverable = run_notebook_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.create_deliverable(
            &session.username,
            &folder_id,
            &CreateDeliverableInput {
                id: None,
                kind: body_string(&body, "kind").unwrap_or_else(|| "plano_aula".to_owned()),
                title: body.get("title").and_then(Value::as_str).map(str::to_owned),
                now,
            },
        )
    })
    .await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "deliverable": deliverable })),
    ))
}

// ---------------------------------------------------------------------------
// Extração de upload no lado Rust (formatos sem dependências externas).
//
// O caminho de produção com a flag ligada continua extraindo no Node
// (`extractTextFromUploadedFile`): o proxy envia `content` já pronto. Estas
// funções cobrem chamadas diretas ao Axum para texto/PDF/DOCX e metadados de
// áudio; .xlsx e transcrição de áudio dependem do caminho Node.
// ---------------------------------------------------------------------------

fn collapse_ws(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Decodifica base64 no estilo tolerante do `Buffer.from(raw, 'base64')`.
fn decode_base64(raw: &str) -> Vec<u8> {
    fn sextet(byte: u8) -> Option<u32> {
        match byte {
            b'A'..=b'Z' => Some(u32::from(byte - b'A')),
            b'a'..=b'z' => Some(u32::from(byte - b'a') + 26),
            b'0'..=b'9' => Some(u32::from(byte - b'0') + 52),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    }
    let mut out = Vec::new();
    let mut buffer = 0u32;
    let mut bits = 0u32;
    for byte in raw.bytes() {
        if byte == b'=' {
            break;
        }
        let Some(value) = sextet(byte) else {
            continue;
        };
        buffer = (buffer << 6) | value;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xff) as u8);
        }
    }
    out
}

fn utf8_lossy(buffer: &[u8]) -> String {
    String::from_utf8_lossy(buffer).into_owned()
}

/// `buffer.toString('latin1')`.
fn latin1(buffer: &[u8]) -> String {
    buffer.iter().map(|&byte| byte as char).collect()
}

/// `/[a-zA-ZÀ-ÿ0-9]{2,}/` presente?
fn has_two_alnum_run(text: &str) -> bool {
    let mut run = 0;
    for character in text.chars() {
        let eligible =
            character.is_ascii_alphanumeric() || ('\u{00C0}'..='\u{00FF}').contains(&character);
        if eligible {
            run += 1;
            if run >= 2 {
                return true;
            }
        } else {
            run = 0;
        }
    }
    false
}

/// `text.replace(/\\[nrt]/g, ' ')`.
fn replace_pdf_escapes(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(character) = chars.next() {
        if character == '\\' {
            if matches!(chars.clone().next(), Some('n' | 'r' | 't')) {
                chars.next();
                out.push(' ');
            } else {
                out.push(character);
            }
        } else {
            out.push(character);
        }
    }
    out
}

/// Espelho local de `extractTextFromUploadedFile` (subset sem dependências).
fn extract_text_from_uploaded_file(
    filename: &str,
    buffer: &[u8],
) -> Result<(String, String), String> {
    let lower = filename.to_lowercase();

    if lower.ends_with(".xlsx") {
        // ExcelJS não existe no workspace Rust; o proxy do Node extrai antes.
        return Err("Extração de .xlsx exige o caminho Node (proxy).".to_owned());
    }

    if lower.ends_with(".docx") {
        // Mesmo hack do Node: varre `<w:t ...>texto</w:t>` nos bytes utf8.
        let raw = utf8_lossy(buffer);
        let mut texts = Vec::new();
        let mut rest = raw.as_str();
        while let Some(start) = rest.find("<w:t") {
            let after = &rest[start..];
            let Some(open_end) = after.find('>') else {
                break;
            };
            let tail = &after[open_end + 1..];
            let inner_end = tail.find('<').unwrap_or(tail.len());
            if inner_end > 0 && tail[inner_end..].starts_with("</w:t>") {
                texts.push(tail[..inner_end].to_owned());
            }
            rest = if inner_end == 0 {
                &tail[1..]
            } else {
                &tail[inner_end..]
            };
        }
        if !texts.is_empty() {
            return Ok((
                "texto".to_owned(),
                js_slice(&collapse_ws(&texts.join(" ")), 120_000),
            ));
        }
    }

    if lower.ends_with(".pdf") {
        // Mesmo regex `\(([^()]{3,160})\)` sobre a visão latin1.
        let chars: Vec<char> = latin1(buffer).chars().collect();
        let mut parts = Vec::new();
        let mut index = 0;
        while index < chars.len() {
            if chars[index] != '(' {
                index += 1;
                continue;
            }
            let mut end = index + 1;
            while end < chars.len() && chars[end] != '(' && chars[end] != ')' {
                end += 1;
            }
            let inner_len = end.saturating_sub(index + 1);
            if end < chars.len() && chars[end] == ')' && (3..=160).contains(&inner_len) {
                let inner: String = chars[index + 1..end].iter().collect();
                let replaced = replace_pdf_escapes(&inner);
                if has_two_alnum_run(&replaced) {
                    parts.push(replaced);
                }
            }
            index = end.max(index + 1);
        }
        let extracted = collapse_ws(&parts.join(" "));
        let content = if extracted.is_empty() {
            format!(
                "Documento PDF anexado: {filename} ({} bytes).",
                buffer.len()
            )
        } else {
            extracted
        };
        return Ok(("pdf".to_owned(), js_slice(&content, 120_000)));
    }

    if [".mp3", ".wav", ".ogg", ".m4a"]
        .iter()
        .any(|extension| lower.ends_with(extension))
    {
        // Sem cliente HTTP no Axum: a transcrição OpenAI só existe no Node.
        let kb = (buffer.len() as f64 / 1024.0).round() as i64;
        return Ok((
            "audio".to_owned(),
            format!("Áudio anexado: {filename} ({kb} KB). Pronto para transcrição e resumo."),
        ));
    }

    let source_type = if lower.ends_with(".csv") {
        "planilha"
    } else if lower.ends_with(".ts") || lower.ends_with(".py") || lower.ends_with(".json") {
        "codigo"
    } else {
        "texto"
    };
    Ok((
        source_type.to_owned(),
        js_slice(&utf8_lossy(buffer), 120_000),
    ))
}

// ---------------------------------------------------------------------------
// Porte fiel do NotebookEngine (busca híbrida BM25 + trigramas + RRF).
// ---------------------------------------------------------------------------

fn query_folder_response(
    sources: &[AssistantFolderSource],
    question: &str,
) -> NotebookQueryResponse {
    let citations = search_sources_hybrid(sources, question, QUERY_LIMIT);
    if citations.is_empty() {
        return NotebookQueryResponse {
            answer: "Esta pasta ainda não possui fontes selecionadas para responder com citações. Adicione ou marque ao menos uma fonte à esquerda.".to_owned(),
            citations,
        };
    }

    let bullets = citations
        .iter()
        .map(|citation| {
            format!(
                "- {} [{}]",
                js_slice(&citation.excerpt, 180).trim(),
                citation.citation_index
            )
        })
        .collect::<Vec<_>>()
        .join("\n");

    NotebookQueryResponse {
        answer: format!(
            "Com base nas fontes selecionadas desta pasta sobre \"{question}\":\n\n{bullets}"
        ),
        citations,
    }
}

fn search_sources_hybrid(
    sources: &[AssistantFolderSource],
    query: &str,
    limit: usize,
) -> Vec<FolderCitationHit> {
    let selected: Vec<&AssistantFolderSource> =
        sources.iter().filter(|source| source.selected).collect();
    if selected.is_empty() {
        return Vec::new();
    }

    let query_tokens = tokenize(query);
    let query_vector = compute_trigram_vector(query);

    struct Chunk<'a> {
        source: &'a AssistantFolderSource,
        excerpt: String,
        bm25: f64,
        dense: f64,
    }

    let mut candidates: Vec<Chunk<'_>> = Vec::new();
    for source in &selected {
        let paragraphs: Vec<&str> = split_paragraphs(&source.content)
            .into_iter()
            .map(str::trim)
            .filter(|paragraph| !paragraph.is_empty())
            .collect();
        let chunks: Vec<String> = if paragraphs.is_empty() {
            vec![js_slice(&source.content, 600)]
        } else {
            paragraphs.into_iter().map(str::to_owned).collect()
        };

        for chunk in chunks {
            let excerpt = js_slice(&chunk, 480);
            let haystack = format!("{} {}", source.title, excerpt);
            let bm25 = compute_sparse_score(&query_tokens, &tokenize(&haystack));
            let dense = cosine_similarity(&query_vector, &compute_trigram_vector(&haystack));
            candidates.push(Chunk {
                source,
                excerpt,
                bm25,
                dense,
            });
        }
    }

    let mut by_bm25: Vec<usize> = (0..candidates.len()).collect();
    by_bm25.sort_by(|&left, &right| {
        candidates[right]
            .bm25
            .partial_cmp(&candidates[left].bm25)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut by_dense: Vec<usize> = (0..candidates.len()).collect();
    by_dense.sort_by(|&left, &right| {
        candidates[right]
            .dense
            .partial_cmp(&candidates[left].dense)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut rank_bm25 = vec![0usize; candidates.len()];
    for (position, &index) in by_bm25.iter().enumerate() {
        rank_bm25[index] = position + 1;
    }
    let mut rank_dense = vec![0usize; candidates.len()];
    for (position, &index) in by_dense.iter().enumerate() {
        rank_dense[index] = position + 1;
    }

    let mut scored: Vec<(usize, f64)> = (0..candidates.len())
        .map(|index| {
            let score =
                1.0 / (RRF_K + rank_bm25[index] as f64) + 1.0 / (RRF_K + rank_dense[index] as f64);
            (index, score)
        })
        .collect();
    scored.sort_by(|left, right| {
        right
            .1
            .partial_cmp(&left.1)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    scored.truncate(limit);

    scored
        .into_iter()
        .enumerate()
        .map(|(position, (index, score))| FolderCitationHit {
            citation_index: (position + 1) as u32,
            source_id: candidates[index].source.id.clone(),
            source_title: candidates[index].source.title.clone(),
            source_type: candidates[index].source.source_type.clone(),
            excerpt: candidates[index].excerpt.clone(),
            rrf_score: round_to_5(score),
        })
        .collect()
}

/// `text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')`.
///
/// A remoção de marcas combinantes é aproximada por uma tabela de letras
/// latinas decomponíveis (o crate `unicode-normalization` não faz parte do
/// workspace offline); scripts fora do latino caem no mesmo `[^a-z0-9]` do JS.
fn tokenize(text: &str) -> Vec<String> {
    fold_diacritics(&text.to_lowercase())
        .split(|character: char| !character.is_ascii_alphanumeric())
        .filter(|token| token.len() >= 2)
        .map(str::to_owned)
        .collect()
}

fn fold_diacritics(text: &str) -> String {
    text.chars()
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

fn compute_sparse_score(query_tokens: &[String], doc_tokens: &[String]) -> f64 {
    if query_tokens.is_empty() || doc_tokens.is_empty() {
        return 0.0;
    }

    // Map do JS preserva a ordem de inserção; o Vec ordenado replica isso e
    // mantém a mesma ordem de somas de ponto flutuante.
    let mut frequencies: Vec<(String, f64)> = Vec::new();
    for token in doc_tokens {
        match frequencies.iter_mut().find(|(key, _)| key == token) {
            Some((_, count)) => *count += 1.0,
            None => frequencies.push((token.clone(), 1.0)),
        }
    }

    let k1 = 1.5;
    let b = 0.75;
    let average_length = 120.0;
    let doc_length = doc_tokens.len() as f64;
    let mut score = 0.0;
    for query_token in query_tokens {
        let term_frequency = frequencies
            .iter()
            .find(|(key, _)| key == query_token)
            .map(|(_, count)| *count)
            .unwrap_or(0.0);
        if term_frequency > 0.0 {
            score += (term_frequency * (k1 + 1.0))
                / (term_frequency + k1 * (1.0 - b + (b * doc_length) / average_length));
        }
    }
    score
}

fn compute_trigram_vector(text: &str) -> Vec<(String, f64)> {
    let clean = format!(" {} ", collapse_whitespace(&text.to_lowercase()));
    let characters: Vec<char> = clean.chars().collect();
    let mut vector: Vec<(String, f64)> = Vec::new();
    if characters.len() < 3 {
        return vector;
    }
    for window in characters.windows(3) {
        let trigram: String = window.iter().collect();
        match vector.iter_mut().find(|(key, _)| key == &trigram) {
            Some((_, count)) => *count += 1.0,
            None => vector.push((trigram, 1.0)),
        }
    }
    vector
}

fn cosine_similarity(left: &[(String, f64)], right: &[(String, f64)]) -> f64 {
    if left.is_empty() || right.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0;
    let mut norm_left = 0.0;
    let mut norm_right = 0.0;
    for (_, value) in left {
        norm_left += value * value;
    }
    for (_, value) in right {
        norm_right += value * value;
    }
    for (key, value) in left {
        if let Some((_, other)) = right.iter().find(|(other_key, _)| other_key == key) {
            dot += value * other;
        }
    }
    let denominator = norm_left.sqrt() * norm_right.sqrt();
    if denominator == 0.0 {
        0.0
    } else {
        dot / denominator
    }
}

/// `text.replace(/\s+/g, ' ').trim()`.
fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// `content.split(/\n{2,}/)` sem cortar em `\r` isolado, como o regex do JS.
fn split_paragraphs(content: &str) -> Vec<&str> {
    let bytes = content.as_bytes();
    let mut paragraphs = Vec::new();
    let mut start = 0;
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'\n' {
            let mut end = index;
            while end < bytes.len() && bytes[end] == b'\n' {
                end += 1;
            }
            if end - index >= 2 {
                paragraphs.push(&content[start..index]);
                start = end;
            }
            index = end;
        } else {
            index += 1;
        }
    }
    paragraphs.push(&content[start..]);
    paragraphs
}

/// `String.prototype.slice` por unidades UTF-16. Um par substituto cortado ao
/// meio é descartado inteiro (o JS manteria o high surrogate isolado, que não
/// existe como `String` válida no Rust).
fn js_slice(text: &str, max_units: usize) -> String {
    let mut units = 0;
    let mut out = String::new();
    for character in text.chars() {
        let length = character.len_utf16();
        if units + length > max_units {
            break;
        }
        units += length;
        out.push(character);
    }
    out
}

/// `Number(value.toFixed(5))`.
fn round_to_5(value: f64) -> f64 {
    format!("{value:.5}").parse::<f64>().unwrap_or(value)
}

fn question_from_body(body: Option<serde_json::Value>) -> String {
    let value = body
        .and_then(|body| body.get("question").cloned())
        .unwrap_or(serde_json::Value::Null);
    if !js_truthy(&value) {
        return String::new();
    }
    js_string(&value).trim().to_owned()
}

fn js_truthy(value: &serde_json::Value) -> bool {
    match value {
        serde_json::Value::Null => false,
        serde_json::Value::Bool(boolean) => *boolean,
        serde_json::Value::Number(number) => number.as_f64().map(|v| v != 0.0).unwrap_or(true),
        serde_json::Value::String(string) => !string.is_empty(),
        serde_json::Value::Array(_) | serde_json::Value::Object(_) => true,
    }
}

/// `String(value)` para os tipos que chegam em JSON.
fn js_string(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::Null => String::new(),
        serde_json::Value::Bool(boolean) => boolean.to_string(),
        serde_json::Value::Number(number) => number.to_string(),
        serde_json::Value::String(string) => string.clone(),
        serde_json::Value::Array(items) => {
            items.iter().map(js_string).collect::<Vec<_>>().join(",")
        }
        serde_json::Value::Object(_) => "[object Object]".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use super::{js_slice, round_to_5, split_paragraphs, tokenize};
    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::{build_app, state::AppState};

    const SESSION: &str = "sess-ana";

    struct Response {
        status: StatusCode,
        content_type: Option<String>,
        body: String,
        json: serde_json::Value,
    }

    async fn request(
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
            Some(body) => builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_owned()))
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

    /// Banco com auth + schema de notebooks e conteúdo de dois usuários.
    async fn notebook_app() -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        let pool = builder.pool();

        for statement in [
            "CREATE TABLE assistant_folders (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                name TEXT NOT NULL,
                color_hex TEXT NOT NULL DEFAULT '#38bdf8',
                icon TEXT NOT NULL DEFAULT 'folder',
                description TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
            "CREATE TABLE assistant_folder_sources (
                id TEXT PRIMARY KEY,
                folder_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                title TEXT NOT NULL,
                source_type TEXT NOT NULL DEFAULT 'texto',
                content TEXT NOT NULL,
                selected INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            )",
            "CREATE TABLE assistant_folder_deliverables (
                id TEXT PRIMARY KEY,
                folder_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            )",
        ] {
            sqlx::query(statement).execute(pool).await.unwrap();
        }

        for (id, user, name, updated) in [
            (
                "fld_ana_1",
                "ana",
                "Aula de História",
                "2026-01-03T00:00:00.000Z",
            ),
            ("fld_ana_2", "ana", "Projeto", "2026-01-02T00:00:00.000Z"),
            (
                "fld_carla_1",
                "carla",
                "Pasta da Carla",
                "2026-01-04T00:00:00.000Z",
            ),
        ] {
            sqlx::query(
                "INSERT INTO assistant_folders
                    (id, user_id, name, color_hex, icon, description, created_at, updated_at)
                 VALUES (?1, ?2, ?3, '#38bdf8', 'folder', '', '2026-01-01T00:00:00.000Z', ?4)",
            )
            .bind(id)
            .bind(user)
            .bind(name)
            .bind(updated)
            .execute(pool)
            .await
            .unwrap();
        }

        for (id, folder, user, title, content, selected, created) in [
            (
                "src_ana_1",
                "fld_ana_1",
                "ana",
                "Capítulo 1",
                "O descobrimento do Brasil aconteceu em 1500. A carta de Pero Vaz de Caminha registrou o fato.",
                1,
                "2026-01-01T00:00:01.000Z",
            ),
            (
                "src_ana_2",
                "fld_ana_1",
                "ana",
                "Rascunho",
                "Fonte não marcada não entra na consulta.",
                0,
                "2026-01-01T00:00:02.000Z",
            ),
            (
                "src_carla_1",
                "fld_ana_1",
                "carla",
                "Fonte da Carla",
                "Conteúdo de outro usuário.",
                1,
                "2026-01-01T00:00:03.000Z",
            ),
        ] {
            sqlx::query(
                "INSERT INTO assistant_folder_sources
                    (id, folder_id, user_id, title, source_type, content, selected, created_at)
                 VALUES (?1, ?2, ?3, ?4, 'texto', ?5, ?6, ?7)",
            )
            .bind(id)
            .bind(folder)
            .bind(user)
            .bind(title)
            .bind(content)
            .bind(selected)
            .bind(created)
            .execute(pool)
            .await
            .unwrap();
        }

        for (id, folder, user, created) in [
            ("del_ana_1", "fld_ana_1", "ana", "2026-01-05T00:00:00.000Z"),
            (
                "del_carla_1",
                "fld_carla_1",
                "carla",
                "2026-01-06T00:00:00.000Z",
            ),
        ] {
            sqlx::query(
                "INSERT INTO assistant_folder_deliverables
                    (id, folder_id, user_id, kind, title, content, created_at)
                 VALUES (?1, ?2, ?3, 'plano_aula', 'Plano', 'Conteúdo', ?4)",
            )
            .bind(id)
            .bind(folder)
            .bind(user)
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

    #[tokio::test]
    async fn notebooks_sem_sessao_responde_401_nas_quatro_rotas() {
        let (state, _fixture) = notebook_app().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/notebooks/folders"),
            (Method::GET, "/api/v1/notebooks/folders/fld_ana_1/sources"),
            (
                Method::GET,
                "/api/v1/notebooks/folders/fld_ana_1/deliverables",
            ),
            (Method::POST, "/api/v1/notebooks/folders/fld_ana_1/query"),
        ] {
            let response = request(
                state.clone(),
                method.clone(),
                uri,
                &[],
                Some(r#"{"question":"Brasil"}"#).filter(|_| method == Method::POST),
            )
            .await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none(), "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn folders_lista_apenas_o_usuario_da_sessao_em_updated_at_desc() {
        let (state, _fixture) = notebook_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/notebooks/folders",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.content_type.as_deref(), Some("application/json"));
        assert_eq!(
            response.body,
            r##"{"folders":[{"id":"fld_ana_1","user_id":"ana","name":"Aula de História","color_hex":"#38bdf8","icon":"folder","description":"","created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-03T00:00:00.000Z"},{"id":"fld_ana_2","user_id":"ana","name":"Projeto","color_hex":"#38bdf8","icon":"folder","description":"","created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-02T00:00:00.000Z"}]}"##
        );
    }

    #[tokio::test]
    async fn sources_converte_selected_e_isola_outro_usuario() {
        let (state, _fixture) = notebook_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/notebooks/folders/fld_ana_1/sources",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        let sources = response.json["sources"].as_array().unwrap();
        assert_eq!(sources.len(), 2);
        assert_eq!(sources[0]["id"], "src_ana_1");
        assert_eq!(sources[0]["selected"], true);
        assert_eq!(sources[1]["id"], "src_ana_2");
        assert_eq!(sources[1]["selected"], false);
        assert!(sources.iter().all(|source| source["user_id"] == "ana"));
    }

    #[tokio::test]
    async fn deliverables_lista_apenas_o_usuario_da_sessao() {
        let (state, _fixture) = notebook_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/notebooks/folders/fld_ana_1/deliverables",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.body,
            r#"{"deliverables":[{"id":"del_ana_1","folder_id":"fld_ana_1","user_id":"ana","kind":"plano_aula","title":"Plano","content":"Conteúdo","created_at":"2026-01-05T00:00:00.000Z"}]}"#
        );
    }

    #[tokio::test]
    async fn query_sem_pergunta_responde_400_no_formato_do_express() {
        let (state, _fixture) = notebook_app().await;
        let response = request(
            state,
            Method::POST,
            "/api/v1/notebooks/folders/fld_ana_1/query",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"question":"   "}"#),
        )
        .await;

        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            response.body,
            r#"{"detail":"Pergunta obrigatória.","code":"NOTEBOOK_EMPTY_QUERY"}"#
        );
        assert!(response.json.get("error").is_none());
    }

    #[tokio::test]
    async fn query_rankeia_apenas_fontes_selecionadas_com_rrf_arredondado() {
        let (state, _fixture) = notebook_app().await;
        let response = request(
            state,
            Method::POST,
            "/api/v1/notebooks/folders/fld_ana_1/query",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"question":"descobrimento do Brasil"}"#),
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        let citations = response.json["citations"].as_array().unwrap();
        assert_eq!(citations.len(), 1);
        assert_eq!(citations[0]["citationIndex"], 1);
        assert_eq!(citations[0]["sourceId"], "src_ana_1");
        assert_eq!(citations[0]["sourceTitle"], "Capítulo 1");
        assert_eq!(citations[0]["sourceType"], "texto");
        // Único candidato: rank 1 em BM25 e em denso → 2/(60+1) = 0.03279.
        assert_eq!(citations[0]["rrfScore"], 0.03279);
        assert!(response.json["answer"].as_str().unwrap().starts_with(
            "Com base nas fontes selecionadas desta pasta sobre \"descobrimento do Brasil\":"
        ));
        assert!(response.json["answer"].as_str().unwrap().contains("[1]"));
    }

    #[tokio::test]
    async fn query_sem_fonte_selecionada_devolve_resposta_fixa() {
        let (state, _fixture) = notebook_app().await;
        let response = request(
            state,
            Method::POST,
            "/api/v1/notebooks/folders/fld_ana_2/query",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"question":"qualquer coisa"}"#),
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["citations"], serde_json::json!([]));
        assert_eq!(
            response.json["answer"],
            "Esta pasta ainda não possui fontes selecionadas para responder com citações. Adicione ou marque ao menos uma fonte à esquerda."
        );
    }

    #[tokio::test]
    async fn query_com_cookie_sem_csrf_responde_403_como_o_express() {
        let (state, _fixture) = notebook_app().await;
        let response = request(
            state,
            Method::POST,
            "/api/v1/notebooks/folders/fld_ana_1/query",
            &[("cookie", "calmon_session=sess-ana; calmon_csrf=token")],
            Some(r#"{"question":"Brasil"}"#),
        )
        .await;

        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(
            response.body,
            r#"{"detail":"Requisição bloqueada pela verificação de origem da sessão.","code":"forbidden"}"#
        );
    }

    #[tokio::test]
    async fn query_com_cookie_e_csrf_valido_responde_200() {
        let (state, _fixture) = notebook_app().await;
        let response = request(
            state,
            Method::POST,
            "/api/v1/notebooks/folders/fld_ana_1/query",
            &[
                ("cookie", "calmon_session=sess-ana; calmon_csrf=token"),
                ("x-csrf-token", "token"),
            ],
            Some(r#"{"question":"Brasil"}"#),
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
    }

    #[tokio::test]
    async fn query_isola_usuario_da_sessao() {
        let (state, _fixture) = notebook_app().await;
        // Ana consulta uma pasta da Carla: nenhuma fonte é visível.
        let response = request(
            state,
            Method::POST,
            "/api/v1/notebooks/folders/fld_carla_1/query",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"question":"Brasil"}"#),
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["citations"], serde_json::json!([]));
        assert_eq!(
            response.json["answer"],
            "Esta pasta ainda não possui fontes selecionadas para responder com citações. Adicione ou marque ao menos uma fonte à esquerda."
        );
    }

    /// As 7 rotas de escrita continuam no Express: o Axum não pode expô-las.
    /// Caminhos que já existem para leitura respondem 405; os demais caem no
    /// fallback 404 do envelope.
    #[tokio::test]
    async fn dominio_notebooks_adiado_nao_e_exposto_no_axum() {
        let (state, _fixture) = notebook_app().await;
        let deferred: &[(Method, &str, StatusCode)] = &[
            (
                Method::POST,
                "/api/v1/notebooks/folders",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::DELETE,
                "/api/v1/notebooks/folders/fld_ana_1",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/notebooks/folders/fld_ana_1/sources",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::POST,
                "/api/v1/notebooks/folders/fld_ana_1/sources/upload",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::PATCH,
                "/api/v1/notebooks/folders/fld_ana_1/sources/src_ana_1",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::DELETE,
                "/api/v1/notebooks/folders/fld_ana_1/sources/src_ana_1",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/notebooks/folders/fld_ana_1/deliverables",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
        ];

        for (method, uri, expected) in deferred {
            let response = request(
                state.clone(),
                method.clone(),
                uri,
                &[("x-calmon-session", SESSION)],
                Some("{}"),
            )
            .await;
            assert_eq!(response.status, *expected, "{method} {uri}");
            if *expected == StatusCode::NOT_FOUND {
                assert_eq!(response.json["code"], "not_found", "{method} {uri}");
                assert_eq!(
                    response.json["detail"], response.json["error"],
                    "{method} {uri}"
                );
            }
        }
    }

    /// Escritor de notebooks apontando para o banco do fixture, com diretório
    /// de lease próprio (mantido vivo pelo `TempDir` devolvido).
    fn notebooks_writer(
        db: &std::path::Path,
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "notebooks",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(500),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }

    #[tokio::test]
    async fn escritas_de_notebooks_sob_lease_quando_o_escritor_existe() {
        let (state, fixture) = notebook_app().await;
        let (writer, _lease_dir) = notebooks_writer(fixture.db.path());
        let state = state.with_notebooks_writer(writer);
        let auth = [("x-calmon-session", SESSION)];

        let created = request(
            state.clone(),
            Method::POST,
            "/api/v1/notebooks/folders",
            &auth,
            Some(r##"{"name":"Nova","color_hex":"#123456","icon":"book"}"##),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        assert_eq!(created.json["folder"]["name"], "Nova");
        assert_eq!(created.json["folder"]["color_hex"], "#123456");
        let folder_id = created.json["folder"]["id"].as_str().unwrap().to_owned();
        assert!(folder_id.starts_with("fld_"));

        let added = request(
            state.clone(),
            Method::POST,
            &format!("/api/v1/notebooks/folders/{folder_id}/sources"),
            &auth,
            Some(r#"{"title":"Fonte","source_type":"texto","content":"conteúdo"}"#),
        )
        .await;
        assert_eq!(added.status, StatusCode::CREATED);
        assert_eq!(added.json["source"]["selected"], true);
        let source_id = added.json["source"]["id"].as_str().unwrap().to_owned();

        // Upload: o proxy manda `content` já extraído; aqui a extração local
        // de texto cobre chamadas diretas.
        let uploaded = request(
            state.clone(),
            Method::POST,
            &format!("/api/v1/notebooks/folders/{folder_id}/sources/upload"),
            &auth,
            Some(r#"{"filename":"nota.txt","base64":"dGV4dG8="}"#),
        )
        .await;
        assert_eq!(uploaded.status, StatusCode::CREATED);
        assert_eq!(uploaded.json["source"]["title"], "nota.txt");
        assert_eq!(uploaded.json["source"]["source_type"], "texto");
        assert_eq!(uploaded.json["source"]["content"], "texto");
        assert_eq!(uploaded.json["source"]["selected"], true);
        let uploaded_id = uploaded.json["source"]["id"].as_str().unwrap().to_owned();

        let patched = request(
            state.clone(),
            Method::PATCH,
            &format!("/api/v1/notebooks/folders/{folder_id}/sources/{source_id}"),
            &auth,
            Some(r#"{"selected":false}"#),
        )
        .await;
        assert_eq!(patched.status, StatusCode::OK);
        assert_eq!(
            patched.json,
            serde_json::json!({"updated": true, "selected": false})
        );

        let deliverable = request(
            state.clone(),
            Method::POST,
            &format!("/api/v1/notebooks/folders/{folder_id}/deliverables"),
            &auth,
            Some(r#"{"kind":"quiz"}"#),
        )
        .await;
        assert_eq!(deliverable.status, StatusCode::CREATED);
        assert_eq!(deliverable.json["deliverable"]["kind"], "quiz");

        let removed_source = request(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/notebooks/folders/{folder_id}/sources/{source_id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(removed_source.status, StatusCode::OK);
        assert_eq!(removed_source.json, serde_json::json!({"deleted": true}));

        let removed_upload = request(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/notebooks/folders/{folder_id}/sources/{uploaded_id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(removed_upload.status, StatusCode::OK);
        assert_eq!(removed_upload.json, serde_json::json!({"deleted": true}));

        let removed_folder = request(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/notebooks/folders/{folder_id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(removed_folder.status, StatusCode::OK);

        let folders = request(state, Method::GET, "/api/v1/notebooks/folders", &auth, None).await;
        assert_eq!(folders.status, StatusCode::OK);
        assert!(!folders.json["folders"]
            .as_array()
            .unwrap()
            .iter()
            .any(|folder| folder["id"] == folder_id.as_str()));
    }

    #[tokio::test]
    async fn escrita_de_notebook_sem_sessao_responde_401() {
        let (state, fixture) = notebook_app().await;
        let (writer, _lease_dir) = notebooks_writer(fixture.db.path());
        let state = state.with_notebooks_writer(writer);
        let routes: &[(Method, &str, Option<&str>)] = &[
            (Method::POST, "/api/v1/notebooks/folders", Some("{}")),
            (Method::DELETE, "/api/v1/notebooks/folders/fld_ana_1", None),
            (
                Method::POST,
                "/api/v1/notebooks/folders/fld_ana_1/sources",
                Some("{}"),
            ),
            (
                Method::POST,
                "/api/v1/notebooks/folders/fld_ana_1/sources/upload",
                Some("{}"),
            ),
            (
                Method::PATCH,
                "/api/v1/notebooks/folders/fld_ana_1/sources/src_ana_1",
                Some("{}"),
            ),
            (
                Method::DELETE,
                "/api/v1/notebooks/folders/fld_ana_1/sources/src_ana_1",
                None,
            ),
            (
                Method::POST,
                "/api/v1/notebooks/folders/fld_ana_1/deliverables",
                Some("{}"),
            ),
        ];
        for (method, uri, body) in routes {
            let response = request(state.clone(), method.clone(), uri, &[], *body).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized", "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn escritas_de_notebooks_validam_url_e_upload() {
        let (state, fixture) = notebook_app().await;
        let (writer, _lease_dir) = notebooks_writer(fixture.db.path());
        let state = state.with_notebooks_writer(writer);
        let auth = [("x-calmon-session", SESSION)];

        // `isSafePublicWebUrl` reprova hosts locais/privados → 400 UNSAFE_URL.
        // Só URLs http(s) passam pela política (o regex do Node); um
        // `ftp://...` com `source_type: link` é persistido como veio.
        for url in [
            "http://localhost:3000/pagina",
            "http://10.0.0.1/",
            "http://172.20.1.2/",
            "http://192.168.0.5/",
            "http://impressora.local/",
        ] {
            let body = serde_json::json!({"source_type": "link", "content": url}).to_string();
            let response = request(
                state.clone(),
                Method::POST,
                "/api/v1/notebooks/folders/fld_ana_1/sources",
                &auth,
                Some(&body),
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{url}");
            assert_eq!(response.json["code"], "UNSAFE_URL", "{url}");
            assert_eq!(
                response.json["detail"], "URL bloqueada pela política de segurança.",
                "{url}"
            );
        }

        // URL pública passa: sem cliente HTTP no Axum, a URL é persistida como
        // veio e o fetch fica no proxy Express.
        let safe = request(
            state.clone(),
            Method::POST,
            "/api/v1/notebooks/folders/fld_ana_1/sources",
            &auth,
            Some(r#"{"source_type":"link","content":"  https://example.com/guia  "}"#),
        )
        .await;
        assert_eq!(safe.status, StatusCode::CREATED);
        assert_eq!(safe.json["source"]["content"], "https://example.com/guia");

        // Só `source_type === 'link'` dispara a validação (como no Node).
        let text = request(
            state.clone(),
            Method::POST,
            "/api/v1/notebooks/folders/fld_ana_1/sources",
            &auth,
            Some(r#"{"source_type":"texto","content":"http://localhost/x"}"#),
        )
        .await;
        assert_eq!(text.status, StatusCode::CREATED);

        // Upload vazio → 400 NOTEBOOK_EMPTY_UPLOAD.
        let empty = request(
            state.clone(),
            Method::POST,
            "/api/v1/notebooks/folders/fld_ana_1/sources/upload",
            &auth,
            Some(r#"{"filename":"nota.txt","base64":"   "}"#),
        )
        .await;
        assert_eq!(empty.status, StatusCode::BAD_REQUEST);
        assert_eq!(empty.json["code"], "NOTEBOOK_EMPTY_UPLOAD");
        assert_eq!(empty.json["detail"], "Arquivo vazio.");

        // Extração que só existe no caminho Node → 400 NOTEBOOK_UPLOAD_FAILED.
        let xlsx = request(
            state.clone(),
            Method::POST,
            "/api/v1/notebooks/folders/fld_ana_1/sources/upload",
            &auth,
            Some(r#"{"filename":"planilha.xlsx","base64":"dGV4dG8="}"#),
        )
        .await;
        assert_eq!(xlsx.status, StatusCode::BAD_REQUEST);
        assert_eq!(xlsx.json["code"], "NOTEBOOK_UPLOAD_FAILED");
        assert_eq!(
            xlsx.json["detail"],
            "Extração de .xlsx exige o caminho Node (proxy)."
        );

        // Pasta ausente no upload → 400 (o try/catch do Express) e não 404.
        let missing = request(
            state,
            Method::POST,
            "/api/v1/notebooks/folders/fld_inexistente/sources/upload",
            &auth,
            Some(r#"{"filename":"nota.txt","base64":"dGV4dG8="}"#),
        )
        .await;
        assert_eq!(missing.status, StatusCode::BAD_REQUEST);
        assert_eq!(missing.json["code"], "NOTEBOOK_UPLOAD_FAILED");
        assert_eq!(
            missing.json["detail"],
            "Pasta não encontrada ou sem permissão."
        );
    }

    #[tokio::test]
    async fn escritas_de_notebooks_de_pasta_ou_fonte_ausente_responde_404() {
        let (state, fixture) = notebook_app().await;
        let (writer, _lease_dir) = notebooks_writer(fixture.db.path());
        let state = state.with_notebooks_writer(writer);
        let auth = [("x-calmon-session", SESSION)];

        // Pasta da Carla: o filtro por user_id do Node também esconde.
        let add = request(
            state.clone(),
            Method::POST,
            "/api/v1/notebooks/folders/fld_carla_1/sources",
            &auth,
            Some(r#"{"title":"x","content":"y"}"#),
        )
        .await;
        assert_eq!(add.status, StatusCode::NOT_FOUND);
        assert_eq!(add.json["code"], "NOTEBOOK_FOLDER_NOT_FOUND");
        assert_eq!(add.json["detail"], "Pasta não encontrada ou sem permissão.");

        let delete_folder = request(
            state.clone(),
            Method::DELETE,
            "/api/v1/notebooks/folders/fld_carla_1",
            &auth,
            None,
        )
        .await;
        assert_eq!(delete_folder.status, StatusCode::NOT_FOUND);
        assert_eq!(delete_folder.json["code"], "NOTEBOOK_FOLDER_NOT_FOUND");
        assert_eq!(delete_folder.json["detail"], "Pasta não encontrada.");

        // Fonte da Carla dentro de uma pasta da Ana: some pelo user_id.
        let toggle = request(
            state.clone(),
            Method::PATCH,
            "/api/v1/notebooks/folders/fld_ana_1/sources/src_carla_1",
            &auth,
            Some(r#"{"selected":false}"#),
        )
        .await;
        assert_eq!(toggle.status, StatusCode::NOT_FOUND);
        assert_eq!(toggle.json["code"], "NOTEBOOK_SOURCE_NOT_FOUND");
        assert_eq!(toggle.json["detail"], "Fonte não encontrada.");

        let delete_source = request(
            state,
            Method::DELETE,
            "/api/v1/notebooks/folders/fld_ana_1/sources/src_carla_1",
            &auth,
            None,
        )
        .await;
        assert_eq!(delete_source.status, StatusCode::NOT_FOUND);
        assert_eq!(delete_source.json["code"], "NOTEBOOK_SOURCE_NOT_FOUND");
        assert_eq!(delete_source.json["detail"], "Fonte não encontrada.");
    }

    /// Sem escritor as rotas nem são montadas (fronteira testada acima); o 503
    /// defensivo de [`super::run_notebook_write`] é verificado nos handlers.
    #[tokio::test]
    async fn escritas_de_notebooks_sem_escritor_responde_503() {
        use axum::extract::{Extension, Path, State};
        use axum::response::IntoResponse;
        use axum::Json;

        use crate::auth::{Role, SessionUser};

        fn status_of<T>(result: Result<T, super::NotebookError>) -> StatusCode {
            match result {
                Ok(_) => StatusCode::OK,
                Err(error) => error.into_response().status(),
            }
        }

        let (state, _fixture) = notebook_app().await;
        let session = SessionUser {
            session_id: SESSION.to_owned(),
            username: "ana".to_owned(),
            role: Role::Developer,
            display_name: "Ana".to_owned(),
            must_change_password: false,
        };
        let folder = || Path("fld_ana_1".to_owned());
        let source = || Path(("fld_ana_1".to_owned(), "src_ana_1".to_owned()));

        assert_eq!(
            status_of(
                super::create_folder(State(state.clone()), Extension(session.clone()), None).await
            ),
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(
            status_of(
                super::delete_folder(State(state.clone()), Extension(session.clone()), folder())
                    .await
            ),
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(
            status_of(
                super::add_source(
                    State(state.clone()),
                    Extension(session.clone()),
                    folder(),
                    None
                )
                .await
            ),
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(
            status_of(
                super::upload_source(
                    State(state.clone()),
                    Extension(session.clone()),
                    folder(),
                    Some(Json(serde_json::json!({"content": "texto"})))
                )
                .await
            ),
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(
            status_of(
                super::toggle_source(
                    State(state.clone()),
                    Extension(session.clone()),
                    source(),
                    None
                )
                .await
            ),
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(
            status_of(
                super::delete_source(State(state.clone()), Extension(session.clone()), source())
                    .await
            ),
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(
            status_of(
                super::create_deliverable(State(state), Extension(session), folder(), None).await
            ),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }

    #[tokio::test]
    async fn escrita_de_notebooks_com_lease_ocupado_responde_503_writer_busy() {
        let (state, fixture) = notebook_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let coordinator =
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path()));
        let held = coordinator
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let writer = std::sync::Arc::new(crate::writer::DomainWriter::new(
            "notebooks",
            fixture.db.path(),
            coordinator,
            std::time::Duration::from_millis(100),
        ));
        let state = state.with_notebooks_writer(writer);
        let response = request(
            state,
            Method::POST,
            "/api/v1/notebooks/folders",
            &[("x-calmon-session", SESSION)],
            Some("{}"),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }

    #[test]
    fn utilidades_do_engine_replicam_o_js() {
        assert_eq!(
            tokenize("Descobrimento do Brasil!"),
            vec!["descobrimento", "do", "brasil"]
        );
        assert_eq!(tokenize("Ação à vista"), vec!["acao", "vista"]);
        assert_eq!(js_slice("áéíóú", 2), "áé");
        assert_eq!(
            split_paragraphs("um\n\ndois\n\n\ntres"),
            vec!["um", "dois", "tres"]
        );
        assert_eq!(split_paragraphs("um\r\ndois"), vec!["um\r\ndois"]);
        assert_eq!(round_to_5(2.0 / 61.0), 0.03279);
    }
}
