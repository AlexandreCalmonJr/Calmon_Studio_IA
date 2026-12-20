//! Domínio `studios` (server/routes/studiosRouter.ts) — Lote L da Fase 4.
//!
//! ## Enumeração das 26 rotas registradas no router (o briefing fala em 25;
//! ## a contagem inclui `router.all(/^\/mock(\/.*)?$/)` como uma rota)
//!
//! | # | Rota | Auth | Estado Node / SQLite / disco | Corpo/resposta | WS | Situação |
//! |---|---|---|---|---|---|---|
//! | 1 | `GET /coding/tools` | sessão | lê `mcp_servers` | `{modes,tools,provider,mcp_servers}` | — | **migrada** |
//! | 2 | `POST /mcp/reload` | sessão | lê `mcp_servers` | `{servers,tools,errors,registered,status}` | — | **migrada** |
//! | 3 | `GET /coding/sessions/:id/messages` | sessão | lê `coding_session_messages` | `{messages}` | — | **migrada** |
//! | 4 | `POST /coding/sessions/:id/messages` | sessão | grava `coding_session_messages` | `{status,message}`; 201/400 | — | **migrada sob flag** |
//! | 5 | `DELETE /coding/sessions/:id/messages` | sessão | apaga `coding_session_messages` | `{deleted}` | — | **migrada sob flag** |
//! | 6 | `POST /coding/approvals/:id/decide` | sessão | muta `approvals` + persiste | `{status,id}` | — | **migrada sob flag** |
//! | 7 | `POST /coding/run/stream` | sessão | IA + SSE + grava mensagens | stream `data:` | — | **migrada sob flag** (`CALMON_RUST_ASSISTANT_LOOP`) |
//! | 8 | `GET /mock-server/endpoints` | sessão | lê `serverState.mockEndpoints` | array | — | **migrada** |
//! | 9 | `POST /mock-server/endpoints` | sessão | muta lista + persiste | registro; 201 | — | **migrada sob flag** |
//! | 10 | `DELETE /mock-server/endpoints/:id` | sessão | muta lista + persiste | `{deleted:true}` | — | **migrada sob flag** |
//! | 11 | `ALL /mock(/*)?` | sessao | le mock endpoints; latencia ate 2 s | status/corpo arbitrarios | - | **migrada** (timeout de 2 s do proxy de leitura)
//! | 12 | `GET /backend-studio/databases/:projectId` | sessão | dataDir (`.db/.sqlite/.sqlite3`) | array | — | **migrada** |
//! | 13 | `POST /backend-studio/sql/inspect` | sessão | banco escolhido (read-only) | JSON | — | **migrada** |
//! | 14 | `POST /backend-studio/sql/query` | sessão | banco escolhido (read-only) | JSON | — | **migrada** |
//! | 15 | `POST /backend-studio/sql/audit` | sessão | banco escolhido (read-only) | JSON | — | **migrada** |
//! | 27 | `POST /backend-studio/sql/apply-draft` | sessão | cópia `draft_*` no dataDir sob lease | `{draft}`; 400/404/503 | — | **nova (Rust)** |
//! | 16 | `GET /quality-studio/tests/:projectId` | sessão | nenhum | JSON estático | — | **migrada** |
//! | 17 | `POST /quality-studio/run` | sessão | nenhum | JSON estático | — | **migrada** |
//! | 18 | `POST /quality-studio/generate-playwright` | sessão | nenhum | JSON | — | **migrada** |
//! | 19 | `GET /quality-studio/chaos-edge-cases` | sessão | nenhum | array estático | — | **migrada** |
//! | 20 | `POST /design-studio/palette` | sessão | nenhum (função pura) | JSON | — | **migrada** |
//! | 21 | `POST /design-studio/audit-wcag` | sessão | nenhum (função pura) | JSON | — | **migrada** |
//! | 22 | `GET /design-studio/components/:type` | sessão | nenhum | JSON estático | — | **migrada** |
//! | 23 | `GET /apps` | sessão | `serverState.appProjectStore` (memória + ZIP) | `{presets,items}` | — | adiada (estado insubstituível) |
//! | 24 | `POST /apps/scaffold` | sessão | IA + JSZip + muta o store | JSON; 400 | — | adiada (IA + binário) |
//! | 25 | `GET /apps/:id/download` | sessão | ZIP binário do store | `application/zip`; 404 | — | adiada (binário) |
//! | 26 | `DELETE /apps/:id` | sessão | muta o store em memória | `{deleted,id}` | — | adiada (estado insubstituível) |
//!
//! ## Fronteira
//!
//! `ALL /mock` responde com a latência simulada do endpoint (até 2 s) e um
//! status/corpo arbitrários; o proxy de leitura tem timeout de 2 s, então
//! proxiá-lo tornaria o contrato não determinístico (e o caminho é curinga de
//! método). `GET /apps`, `POST /apps/scaffold`, `GET /apps/:id/download` e
//! `DELETE /apps/:id` dependem do `appProjectStore`, que é memória do processo
//! com buffers ZIP e não tem snapshot no SQLite para o Axum assumir. `POST
//! /coding/run/stream` é SSE alimentado por inferência de IA e grava mensagens
//! no meio do stream.
//!
//! ## Escrita
//!
//! Só com `CALMON_RUST_WRITES` contendo `studios`: lease → epoch → conexão
//! gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Sem a flag as 5
//! rotas de escrita não existem aqui e o Express atende como hoje.
//!
//! `POST /backend-studio/sql/apply-draft` é a exceção de registro: existe sempre
//! (com sessão) para responder 503 sem o escritor, mas só cria a cópia
//! `draft_<slug>-<hex>.db` e aplica DDL nela DENTRO do lease de `studios`. A
//! origem é aberta somente leitura (backup do SQLite) e nunca recebe DDL.

use std::path::{Path as FsPath, PathBuf};
use std::sync::OnceLock;
use std::time::Instant;

use axum::extract::{Path, State};
use axum::http::{header::HeaderName, HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use calmon_storage::{
    js_string, js_truthy, validate_studio_ddl, CodingMessageInput, StorageError, StudiosRepository,
};
use serde_json::{json, Map, Value};

use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session};
use crate::error::ApiError;
use crate::state::AppState;
use crate::writer::DomainWriteError;

/// Teto do estado `mockEndpoints` em header (o Axum valida o mesmo limite).
const MAX_MOCK_ENDPOINTS_HEADER_BYTES: usize = 12_288;
const MOCK_ENDPOINTS_HEADER: HeaderName = HeaderName::from_static("x-calmon-mock-endpoints");

pub fn router(state: AppState) -> Router<AppState> {
    let writes_enabled = state.studios_writer.is_some();
    let mut session_routes = Router::new()
        // --- leituras migradas ---
        .route("/api/v1/coding/tools", get(coding_tools))
        .route("/api/v1/coding/run/stream", post(coding_run_stream))
        .route("/api/v1/mcp/reload", post(mcp_reload))
        .route(
            "/api/v1/coding/sessions/{id}/messages",
            get(list_coding_messages),
        )
        .route("/api/v1/mock-server/endpoints", get(list_mock_endpoints))
        .route("/api/v1/mock", axum::routing::any(mock_endpoint))
        .route("/api/v1/mock/{*rest}", axum::routing::any(mock_endpoint))
        .route(
            "/api/v1/backend-studio/databases/{project_id}",
            get(backend_databases),
        )
        .route("/api/v1/backend-studio/sql/inspect", post(sql_inspect))
        .route("/api/v1/backend-studio/sql/query", post(sql_query))
        .route("/api/v1/backend-studio/sql/audit", post(sql_audit))
        // O rascunho só grava um arquivo descartável no dataDir e exige o lease
        // de `studios`; sem o escritor responde 503 (nunca toca o banco real).
        .route(
            "/api/v1/backend-studio/sql/apply-draft",
            post(apply_sql_draft),
        )
        .route(
            "/api/v1/quality-studio/tests/{project_id}",
            get(quality_tests),
        )
        .route("/api/v1/quality-studio/run", post(quality_run))
        .route(
            "/api/v1/quality-studio/generate-playwright",
            post(quality_generate_playwright),
        )
        .route(
            "/api/v1/quality-studio/chaos-edge-cases",
            get(quality_chaos_edge_cases),
        )
        .route("/api/v1/design-studio/palette", post(design_palette))
        .route("/api/v1/design-studio/audit-wcag", post(design_audit_wcag))
        .route(
            "/api/v1/design-studio/components/{component_type}",
            get(design_components),
        );
    if writes_enabled {
        session_routes = session_routes
            .route(
                "/api/v1/coding/sessions/{id}/messages",
                post(append_coding_message).delete(clear_coding_messages),
            )
            .route(
                "/api/v1/coding/approvals/{id}/decide",
                post(decide_approval),
            )
            .route("/api/v1/mock-server/endpoints", post(create_mock_endpoint))
            .route(
                "/api/v1/mock-server/endpoints/{id}",
                axum::routing::delete(delete_mock_endpoint),
            );
    }
    let session_routes = session_routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    Router::new().merge(session_routes)
}

/// Erros do domínio: `Api` cobre 401/403/503/500 no envelope
/// `{detail,error,code}`; `Detail` reproduz o `{detail, code}` do wrapper do
/// Express quando o handler responde só `{detail}`.
enum StudiosError {
    Api(ApiError),
    Detail {
        status: StatusCode,
        code: &'static str,
        detail: String,
    },
    /// Corpo literal do Express (`{error: ...}`) para rotas do Backend Studio.
    Body {
        status: StatusCode,
        body: Value,
    },
}

impl From<ApiError> for StudiosError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl IntoResponse for StudiosError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Detail {
                status,
                code,
                detail,
            } => (status, Json(json!({ "detail": detail, "code": code }))).into_response(),
            Self::Body { status, body } => (status, Json(body)).into_response(),
        }
    }
}

fn storage_path(state: &AppState) -> Result<std::path::PathBuf, StudiosError> {
    state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| {
            ApiError::service_unavailable("Storage SQLite não configurado para studios.").into()
        })
}

fn storage_error(err: StorageError) -> StudiosError {
    tracing::warn!(error = %err, "falha ao consultar studios no SQLite");
    ApiError::internal("Falha ao consultar os dados de studios.").into()
}

fn body_value(body: Option<Json<Value>>) -> Value {
    body.map(|Json(value)| value).unwrap_or(Value::Null)
}

/// `String(value || fallback)`.
fn string_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}

/// Lê o banco read-only numa tarefa bloqueante (`rusqlite` é síncrono).
async fn run_read<T, F>(state: &AppState, op: F) -> Result<T, StudiosError>
where
    T: Send + 'static,
    F: FnOnce(&StudiosRepository) -> Result<T, StorageError> + Send + 'static,
{
    let path = storage_path(state)?;
    tokio::task::spawn_blocking(move || {
        let repo = StudiosRepository::read_only(path)?;
        op(&repo)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura de studios falhou: {err}")))?
    .map_err(storage_error)
}

/// Executa uma escrita sob lease (`spawn_blocking`: rusqlite é síncrono).
async fn run_write<T, F>(state: &AppState, op: F) -> Result<T, StudiosError>
where
    T: Send + 'static,
    F: FnOnce(&StudiosRepository) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.studios_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de studios não configurado (CALMON_RUST_WRITES=studios).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = StudiosRepository::writable(db_path)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de studios falhou: {err}")))?
    .map_err(|err| StudiosError::Api(err.into_api_error(domain)))
}

/// Header de estado interno: ausente → `None`; não-ASCII/acima do teto → 400.
fn state_header(
    headers: &HeaderMap,
    name: HeaderName,
    max_bytes: usize,
) -> Result<Option<String>, StudiosError> {
    let Some(raw) = headers.get(&name) else {
        return Ok(None);
    };
    let text = raw.to_str().map_err(|_| {
        StudiosError::Api(ApiError::bad_request(
            "invalid_state_header",
            format!("Header {} inválido (não ASCII).", name.as_str()),
        ))
    })?;
    if text.len() > max_bytes {
        return Err(StudiosError::Api(ApiError::bad_request(
            "invalid_state_header",
            format!("Header {} excede {max_bytes} bytes.", name.as_str()),
        )));
    }
    Ok(Some(text.to_owned()))
}

// ------------------------------------------------------------------ leituras

/// 1. `GET /coding/tools`.
async fn coding_tools(State(state): State<AppState>) -> Result<Json<Value>, StudiosError> {
    let servers = run_read(&state, |repo| repo.list_mcp_servers()).await?;
    Ok(Json(json!({
        "modes": [
            { "id": "plan", "label": "Planejar (Somente leitura)", "description": "Analisa o repositório e propõe plano técnico sem alterar arquivos." },
            { "id": "ask", "label": "Assistido (Aprovação)", "description": "Solicita aprovação humana explícita antes de aplicar patches ou executar comandos." },
            { "id": "auto", "label": "Automático (Workspace)", "description": "Executa leitura, edição confinada ao workspace e testes automatizados." }
        ],
        "tools": [
            { "name": "read_file", "description": "Lê arquivos dentro do diretório do projeto selecionado.", "risk": "read", "requires_approval": false, "parameters": { "path": "string" } },
            { "name": "search_code", "description": "Pesquisa símbolos e padrões em todo o repositório.", "risk": "read", "requires_approval": false, "parameters": { "query": "string" } },
            { "name": "propose_patch", "description": "Gera e aplica diff auditável em arquivos do projeto.", "risk": "write", "requires_approval": true, "parameters": { "path": "string", "diff": "string" } },
            { "name": "run_tests", "description": "Executa a suíte de testes configurada para validar regressões.", "risk": "exec", "requires_approval": true, "parameters": { "command": "string" } },
            { "name": "run_linter", "description": "Verifica tipagem TypeScript e lint do projeto.", "risk": "exec", "requires_approval": false, "parameters": {} }
        ],
        "provider": { "name": "Ollama Local", "model": "qwen2.5-coder:14b", "local_first": true },
        "mcp_servers": servers
    })))
}

/// 2. `POST /mcp/reload` (sem efeito persistente; só lê e re-serializa).
async fn mcp_reload(State(state): State<AppState>) -> Result<Json<Value>, StudiosError> {
    let (servers, reloaded_at) = run_read(&state, |repo| {
        Ok((repo.list_mcp_servers()?, repo.now_iso()?))
    })
    .await?;
    let mut registered: Vec<String> = Vec::new();
    for server in &servers {
        let Some(server_name) = server.get("name").and_then(Value::as_str) else {
            continue;
        };
        let Some(tools) = server.get("tools").and_then(Value::as_array) else {
            continue;
        };
        for tool in tools {
            if let Some(tool_name) = tool.get("name").and_then(Value::as_str) {
                registered.push(format!("{server_name}:{tool_name}"));
            }
        }
    }
    Ok(Json(json!({
        "servers": servers.len(),
        "tools": registered.len(),
        "errors": {},
        "registered": registered,
        "status": { "reloaded_at": reloaded_at }
    })))
}

/// 3. `GET /coding/sessions/:id/messages`.
async fn list_coding_messages(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, StudiosError> {
    let messages = run_read(&state, move |repo| repo.list_coding_messages(&id)).await?;
    Ok(Json(json!({ "messages": messages })))
}

/// 8. `GET /mock-server/endpoints` (estado do Node via header interno).
async fn list_mock_endpoints(headers: HeaderMap) -> Result<Json<Value>, StudiosError> {
    let raw = state_header(
        &headers,
        MOCK_ENDPOINTS_HEADER,
        MAX_MOCK_ENDPOINTS_HEADER_BYTES,
    )?
    .ok_or_else(|| {
        ApiError::service_unavailable(
            "Estado de mock endpoints indisponível: o Node é a fonte da verdade nesta fase.",
        )
    })?;
    let parsed: Value = serde_json::from_str(&raw).map_err(|_| {
        ApiError::bad_request(
            "invalid_mock_endpoints_header",
            "Header X-Calmon-Mock-Endpoints não é JSON válido.",
        )
    })?;
    if !parsed.is_array() {
        return Err(ApiError::bad_request(
            "invalid_mock_endpoints_header",
            "Header X-Calmon-Mock-Endpoints deve ser um array JSON.",
        )
        .into());
    }
    Ok(Json(parsed))
}

/// 12. `GET /backend-studio/databases/:projectId`: arquivos
///     `.db/.sqlite/.sqlite3` do diretório de dados do cérebro (o `projectId` não
///     participa da listagem, como no Node). Sem storage, lista vazia.
async fn backend_databases(
    State(state): State<AppState>,
    Path(_project_id): Path<String>,
) -> Json<Value> {
    let Some(data_dir) = optional_data_dir(&state) else {
        return Json(json!([]));
    };
    let files = tokio::task::spawn_blocking(move || list_database_files(&data_dir))
        .await
        .unwrap_or_default();
    Json(Value::Array(files))
}

/// Diretório de dados do cérebro (pai do `brain.db`), quando o storage existe.
fn optional_data_dir(state: &AppState) -> Option<PathBuf> {
    state.storage.as_deref().map(|storage| {
        storage
            .path()
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .map(FsPath::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."))
    })
}

/// Nome do banco do cérebro (default do `db_path` vazio, como no Node).
fn default_db_name(state: &AppState) -> String {
    state
        .storage
        .as_deref()
        .and_then(|storage| storage.path().file_name())
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "brain.db".to_owned())
}

/// `path.resolve` lexical do Node: absoluto e sem `.`/`..`, sem tocar o disco.
fn absolute_lexical(path: &FsPath) -> PathBuf {
    let joined = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(path)
    };
    let mut normalized = PathBuf::new();
    for component in joined.components() {
        match component {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                normalized.pop();
            }
            other => normalized.push(other.as_os_str()),
        }
    }
    normalized
}

/// Porte de `resolveReadonlyDbPath`: confina o caminho ao diretório de dados e
/// exige um arquivo existente. Além da checagem lexical do Node, canonicaliza o
/// arquivo para impedir que um symlink aponte para fora do dataDir.
fn resolve_readonly_db_path(
    data_dir: &FsPath,
    requested: &str,
    default_name: &str,
) -> Option<PathBuf> {
    let base = absolute_lexical(data_dir);
    let wanted = requested.trim();
    let candidate = absolute_lexical(&base.join(if wanted.is_empty() {
        default_name
    } else {
        wanted
    }));
    if candidate != base && !candidate.starts_with(&base) {
        return None;
    }
    if !std::fs::metadata(&candidate)
        .map(|metadata| metadata.is_file())
        .unwrap_or(false)
    {
        return None;
    }
    let canonical_base = std::fs::canonicalize(&base).ok()?;
    let canonical_candidate = std::fs::canonicalize(&candidate).ok()?;
    if !canonical_candidate.starts_with(&canonical_base) {
        return None;
    }
    Some(candidate)
}

/// Resolve o `db_path` do corpo contra o dataDir do processo.
fn resolve_requested_db(state: &AppState, requested: &str) -> Option<PathBuf> {
    optional_data_dir(state).and_then(|data_dir| {
        resolve_readonly_db_path(&data_dir, requested, &default_db_name(state))
    })
}

fn list_database_files(data_dir: &FsPath) -> Vec<Value> {
    let Ok(entries) = std::fs::read_dir(data_dir) else {
        return Vec::new();
    };
    let mut files: Vec<(i64, Value)> = Vec::new();
    for entry in entries.flatten() {
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if !file_type.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let extension = FsPath::new(&name)
            .extension()
            .map(|value| value.to_string_lossy().to_ascii_lowercase());
        if !matches!(extension.as_deref(), Some("db" | "sqlite" | "sqlite3")) {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let size_kb = js_size_kb(metadata.len());
        let absolute = data_dir.join(&name);
        files.push((
            size_kb,
            json!({
                "name": name,
                "relative_path": name,
                "absolute_path": absolute.to_string_lossy(),
                "size_kb": size_kb,
            }),
        ));
    }
    // `sort((a, b) => b.size_kb - a.size_kb)`: estável, como o Array.sort do JS.
    files.sort_by_key(|entry| std::cmp::Reverse(entry.0));
    files.into_iter().map(|(_, value)| value).collect()
}

/// `Math.max(1, Math.round(bytes / 1024))`.
fn js_size_kb(bytes: u64) -> i64 {
    let rounded = (bytes as f64 / 1024.0 + 0.5).floor() as i64;
    rounded.max(1)
}

/// 13. `POST /backend-studio/sql/inspect`: schema real do banco escolhido, numa
///     conexão somente leitura.
async fn sql_inspect(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, StudiosError> {
    let body = body_value(body);
    let requested = string_or(body.get("db_path"), "");
    let path = resolve_requested_db(&state, &requested).ok_or_else(db_not_found)?;
    let payload = tokio::task::spawn_blocking(move || -> Result<Value, StorageError> {
        let repo = StudiosRepository::read_only(&path)?;
        let journal_mode = repo.journal_mode()?;
        let tables = repo.list_tables()?;
        let table_schemas = repo.table_schemas()?;
        Ok(json!({
            "db_path": path.to_string_lossy(),
            "journal_mode": journal_mode,
            "tables_count": tables.len(),
            "tables": tables,
            "table_schemas": table_schemas,
        }))
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de inspeção do banco falhou: {err}")))?
    .map_err(|err| StudiosError::Body {
        status: StatusCode::BAD_REQUEST,
        body: json!({ "error": public_storage_message(&err, "Falha ao inspecionar o banco.") }),
    })?;
    Ok(Json(payload))
}

/// 404 literal do Backend Studio (`{error}`), sem caminhos.
fn db_not_found() -> StudiosError {
    StudiosError::Body {
        status: StatusCode::NOT_FOUND,
        body: json!({ "error": "Arquivo de banco não encontrado no diretório de dados." }),
    }
}

/// Mensagem pública de erro do SQLite: a do driver não carrega caminho; as
/// demais variantes (I/O, banco ausente) caem no texto genérico.
fn public_storage_message(err: &StorageError, fallback: &str) -> String {
    match err {
        StorageError::Rusqlite(inner) => inner.to_string(),
        _ => fallback.to_owned(),
    }
}

/// 14. `POST /backend-studio/sql/query`: uma instrução SELECT/WITH/EXPLAIN na
///     conexão SOMENTE leitura do banco escolhido (nunca no banco real para escrita).
async fn sql_query(State(state): State<AppState>, body: Option<Json<Value>>) -> Json<Value> {
    let body = body_value(body);
    let requested = string_or(body.get("db_path"), "");
    let query = string_or(body.get("query"), "");
    let Some(path) = resolve_requested_db(&state, &requested) else {
        return Json(json!({
            "success": false,
            "is_select": false,
            "error": "Arquivo de banco não encontrado no diretório de dados."
        }));
    };
    let sql = match validate_studio_read_sql(&query) {
        Ok(sql) => sql,
        Err(message) => {
            return Json(json!({
                "success": false,
                "is_select": false,
                "duration_ms": 0,
                "error": message
            }))
        }
    };
    let started = Instant::now();
    let outcome = tokio::task::spawn_blocking(
        move || -> Result<calmon_storage::StudioQueryResult, StorageError> {
            let repo = StudiosRepository::read_only(&path)?;
            repo.run_query(&sql, 500)
        },
    )
    .await;
    let duration_ms = started.elapsed().as_millis() as u64;
    match outcome {
        Ok(Ok(result)) => Json(json!({
            "success": true,
            "is_select": true,
            "duration_ms": duration_ms,
            "row_count": result.rows.len(),
            "columns": result.columns,
            "rows": result.rows
        })),
        Ok(Err(err)) => Json(json!({
            "success": false,
            "is_select": false,
            "duration_ms": duration_ms,
            "error": public_storage_message(&err, "Falha ao executar a consulta.")
        })),
        Err(err) => Json(json!({
            "success": false,
            "is_select": false,
            "duration_ms": duration_ms,
            "error": format!("Tarefa de consulta falhou: {err}")
        })),
    }
}

/// `assertReadonlySql`: uma instrução SELECT/WITH/EXPLAIN, sem `;` interno.
fn validate_studio_read_sql(query: &str) -> Result<String, String> {
    let sql = query
        .trim()
        .trim_end_matches(|character: char| character == ';' || character.is_whitespace())
        .trim_end()
        .to_owned();
    if sql.is_empty() {
        return Err("Informe uma consulta SQL.".to_owned());
    }
    let first = sql.split_whitespace().next().unwrap_or("");
    let upper = first.to_ascii_uppercase();
    let allowed = ["SELECT", "WITH", "EXPLAIN"].iter().any(|keyword| {
        upper.starts_with(keyword)
            && upper[keyword.len()..]
                .chars()
                .next()
                .map(|character| !(character.is_ascii_alphanumeric() || character == '_'))
                .unwrap_or(true)
    });
    if !allowed {
        return Err(
            "Modo somente leitura ativo: apenas SELECT, WITH e EXPLAIN são permitidos.".to_owned(),
        );
    }
    if sql.contains(';') {
        return Err("Envie apenas uma instrução SQL por vez.".to_owned());
    }
    Ok(sql)
}

fn scan_regex() -> &'static regex::Regex {
    static REGEX: OnceLock<regex::Regex> = OnceLock::new();
    REGEX.get_or_init(|| regex::Regex::new(r"(?i)\bSCAN\b").expect("regex de SCAN"))
}

fn using_index_regex() -> &'static regex::Regex {
    static REGEX: OnceLock<regex::Regex> = OnceLock::new();
    REGEX.get_or_init(|| regex::Regex::new(r"(?i)USING (COVERING )?INDEX").expect("regex de INDEX"))
}

fn select_star_regex() -> &'static regex::Regex {
    static REGEX: OnceLock<regex::Regex> = OnceLock::new();
    REGEX.get_or_init(|| regex::Regex::new(r"(?i)SELECT\s+\*").expect("regex de SELECT *"))
}

/// `\bSCAN\b` sem `USING [COVERING ]INDEX` (mesma regra do Node).
fn is_table_scan_detail(detail: &str) -> bool {
    scan_regex().is_match(detail) && !using_index_regex().is_match(detail)
}

fn starts_with_explain(sql: &str) -> bool {
    let upper = sql.trim_start().to_ascii_uppercase();
    upper.starts_with("EXPLAIN")
        && upper["EXPLAIN".len()..]
            .chars()
            .next()
            .map(|character| !(character.is_ascii_alphanumeric() || character == '_'))
            .unwrap_or(true)
}

/// 15. `POST /backend-studio/sql/audit`: plano real (`EXPLAIN QUERY PLAN`) do
///     banco escolhido, na mesma conexão somente leitura da consulta.
async fn sql_audit(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, StudiosError> {
    let body = body_value(body);
    let requested = string_or(body.get("db_path"), "");
    let query = string_or(body.get("query"), "");
    let path = resolve_requested_db(&state, &requested).ok_or_else(db_not_found)?;
    let sql = validate_studio_read_sql(&query).map_err(|message| StudiosError::Body {
        status: StatusCode::BAD_REQUEST,
        body: json!({ "error": message }),
    })?;
    let explained = if starts_with_explain(&sql) {
        sql.clone()
    } else {
        format!("EXPLAIN QUERY PLAN {sql}")
    };
    let plan = tokio::task::spawn_blocking(move || -> Result<Vec<String>, StorageError> {
        let repo = StudiosRepository::read_only(&path)?;
        repo.explain_plan(&explained)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de auditoria do banco falhou: {err}")))?
    .map_err(|err| StudiosError::Body {
        status: StatusCode::BAD_REQUEST,
        body: json!({
            "error": public_storage_message(&err, "Falha ao analisar o plano da consulta.")
        }),
    })?;

    let is_table_scan = plan.iter().any(|detail| is_table_scan_detail(detail));
    let selects_star = select_star_regex().is_match(&sql);
    let mut suggestions: Vec<Value> = Vec::new();
    if is_table_scan {
        suggestions.push(json!({
            "recommendation": "O plano mostra varredura completa: crie um índice nas colunas filtradas/ordenadas.",
            "example_sql": "CREATE INDEX IF NOT EXISTS idx_tabela_coluna ON tabela (coluna); -- execute fora do modo somente leitura"
        }));
    }
    if selects_star {
        suggestions.push(json!({
            "recommendation": "Evite SELECT * para reduzir I/O e habilitar covering indexes.",
            "example_sql": "SELECT id, name, status FROM tasks WHERE status = \"in_progress\" LIMIT 50;"
        }));
    }
    Ok(Json(json!({
        "status": "ok",
        "is_table_scan": is_table_scan,
        "score": if is_table_scan { 64 } else { 96 },
        "verdict": if is_table_scan {
            "SCAN sequencial detectado no plano de execução (EXPLAIN QUERY PLAN)."
        } else {
            "Consulta otimizada com uso de índice primário/secundário."
        },
        "plan": plan,
        "suggestions": suggestions
    })))
}

// ------------------------------------------------------ apply-draft (DDL)

/// `POST /backend-studio/sql/apply-draft`: valida o DDL, copia o banco de
/// origem para um arquivo NOVO (`draft_*`) no dataDir sob o lease do domínio
/// `studios` e aplica o DDL só na cópia. A origem nunca é aberta para escrita.
async fn apply_sql_draft(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, StudiosError> {
    let body = body_value(body);
    let requested = string_or(body.get("db_path"), "");
    let ddl = string_or(body.get("ddl"), "");
    let requested_name = {
        let raw = string_or(body.get("name"), "");
        let trimmed = raw.trim().to_owned();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    };

    // 1. A origem precisa existir DENTRO do diretório de dados.
    let data_dir = optional_data_dir(&state).ok_or_else(db_not_found)?;
    let source = resolve_readonly_db_path(&data_dir, &requested, &default_db_name(&state))
        .ok_or_else(db_not_found)?;

    // 2. DDL: uma única instrução aditiva permitida.
    let sql = validate_studio_ddl(&ddl).map_err(|err| StudiosError::Body {
        status: StatusCode::BAD_REQUEST,
        body: json!({ "error": err.to_string() }),
    })?;

    // 3. Sem o escritor do domínio não há lease para criar a cópia.
    let writer = state.studios_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de studios não configurado (CALMON_RUST_WRITES=studios).",
        )
    })?;

    let source_stem = source
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_else(|| "rascunho".to_owned());
    let display_name = requested_name
        .clone()
        .unwrap_or_else(|| source_stem.clone());
    let slug = draft_slug(requested_name.as_deref().unwrap_or(&source_stem));

    // 4/5. Copiar e aplicar dentro do lease; a conexão gravável é de vida curta.
    let outcome = tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(|_brain_db| {
            create_draft_database(&data_dir, &source, &slug, &display_name, &sql)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa do rascunho falhou: {err}")))?;

    match outcome {
        Ok(draft) => Ok(Json(json!({ "draft": draft }))),
        Err(DomainWriteError::Write(err)) => Err(err.into_api_error("studios").into()),
        Err(DomainWriteError::Domain(err)) => Err(err.into()),
    }
}

/// Cria o arquivo do rascunho, copia a origem (read-only) e aplica o DDL.
fn create_draft_database(
    data_dir: &FsPath,
    source: &FsPath,
    slug: &str,
    display_name: &str,
    sql: &str,
) -> Result<Value, ApiError> {
    let (file_name, draft_path) = create_unique_draft_file(data_dir, slug).map_err(|err| {
        tracing::warn!(error = %err, "falha ao criar o arquivo de rascunho do Backend Studio");
        ApiError::internal("Falha ao criar o arquivo de rascunho.")
    })?;

    let applied = (|| -> Result<Vec<String>, ApiError> {
        calmon_storage::copy_database_readonly(source, &draft_path).map_err(|err| {
            tracing::warn!(error = %err, "falha ao copiar o banco de origem para o rascunho");
            ApiError::internal("Falha ao copiar o banco de origem para o rascunho.")
        })?;
        calmon_storage::apply_ddl_and_list_tables(&draft_path, sql).map_err(draft_ddl_error)
    })();

    match applied {
        Ok(tables) => {
            let id = FsPath::new(&file_name)
                .file_stem()
                .map(|stem| stem.to_string_lossy().into_owned())
                .unwrap_or_else(|| file_name.clone());
            Ok(json!({
                "id": id,
                "name": display_name,
                "relative_path": file_name,
                "absolute_path": draft_path.to_string_lossy(),
                "applied_sql": sql,
                "tables": tables,
            }))
        }
        Err(err) => {
            remove_draft_files(&draft_path);
            Err(err)
        }
    }
}

/// DDL com forma válida mas recusado pelo SQLite (sintaxe, objeto existente):
/// é erro do usuário (400), com a mensagem do driver (sem caminhos).
fn draft_ddl_error(err: StorageError) -> ApiError {
    match &err {
        StorageError::Rusqlite(inner) => {
            ApiError::bad_request("invalid_ddl", format!("DDL inválido: {inner}"))
        }
        _ => {
            tracing::warn!(error = %err, "falha ao aplicar o DDL na cópia do banco");
            ApiError::internal("Falha ao aplicar o DDL na cópia do banco.")
        }
    }
}

/// Cria um arquivo NOVO (nunca reaproveita existente) `draft_<slug>-<hex>.db`.
fn create_unique_draft_file(data_dir: &FsPath, slug: &str) -> std::io::Result<(String, PathBuf)> {
    for _ in 0..8 {
        let mut bytes = [0_u8; 8];
        getrandom::getrandom(&mut bytes).map_err(|err| std::io::Error::other(err.to_string()))?;
        let suffix: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
        let file_name = format!("draft_{slug}-{suffix}.db");
        let path = data_dir.join(&file_name);
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(_) => return Ok((file_name, path)),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err),
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        "colisão de nome do rascunho",
    ))
}

/// Slug ASCII do nome exibido (ou do arquivo de origem) para o nome do rascunho.
fn draft_slug(raw: &str) -> String {
    let mut slug = String::new();
    let mut last_dash = false;
    for character in raw.trim().to_lowercase().chars() {
        if character.is_ascii_alphanumeric() || character == '_' {
            slug.push(character);
            last_dash = false;
        } else if !last_dash && !slug.is_empty() {
            slug.push('-');
            last_dash = true;
        }
        if slug.len() >= 48 {
            break;
        }
    }
    let slug = slug.trim_matches('-').to_owned();
    if slug.is_empty() {
        "rascunho".to_owned()
    } else {
        slug
    }
}

/// Remove a cópia descartável (e os arquivos WAL/SHM) quando algo falha.
fn remove_draft_files(path: &FsPath) {
    let _ = std::fs::remove_file(path);
    for suffix in ["-wal", "-shm"] {
        let mut name = path.as_os_str().to_owned();
        name.push(suffix);
        let _ = std::fs::remove_file(PathBuf::from(name));
    }
}

/// 16. `GET /quality-studio/tests/:projectId`.
async fn quality_tests(Path(project_id): Path<String>) -> Json<Value> {
    Json(json!({
        "project_id": project_id,
        "test_framework": "node:test + vitest",
        "total_files": 3,
        "test_files": [
            "src/router.test.ts",
            "src/features/tasks/taskFiltering.test.ts",
            "src/services/sessionTransport.test.ts"
        ]
    }))
}

/// 17. `POST /quality-studio/run`.
async fn quality_run(body: Option<Json<Value>>) -> Json<Value> {
    let body = body_value(body);
    let project_id = string_or(body.get("project_id"), "workspace");
    let raw_output = [
        format!("> calmon-qa-runner --project={project_id}"),
        "✔ src/router.test.ts (3 tests) 18ms".to_owned(),
        "✔ src/features/tasks/taskFiltering.test.ts (5 tests) 24ms".to_owned(),
        "✔ src/services/sessionTransport.test.ts (4 tests) 19ms".to_owned(),
        String::new(),
        "Test Files  3 passed (3)".to_owned(),
        "     Tests  12 passed (12)".to_owned(),
        "  Duration  1.34s".to_owned(),
    ]
    .join("\n");
    Json(json!({
        "is_success": true,
        "status": "passed",
        "duration_seconds": 1.34,
        "summary": { "total": 12, "passed": 12, "failed": 0, "skipped": 0 },
        "raw_output": raw_output
    }))
}

/// 18. `POST /quality-studio/generate-playwright`.
async fn quality_generate_playwright(body: Option<Json<Value>>) -> Json<Value> {
    let body = body_value(body);
    let target_url = string_or(body.get("target_url"), "http://127.0.0.1:8000")
        .trim()
        .to_owned();
    let scenario_name =
        sanitize_scenario_name(&string_or(body.get("scenario_name"), "fluxo_principal"));
    let code = [
        "from playwright.sync_api import Page, expect".to_owned(),
        String::new(),
        format!("def test_{scenario_name}(page: Page):"),
        format!("    page.goto(\"{target_url}\", wait_until=\"networkidle\")"),
        "    expect(page).to_have_title(re.compile(\".+\"))".to_owned(),
        "    main = page.locator(\"main\")".to_owned(),
        "    expect(main).to_be_visible()".to_owned(),
        "    # Verifica ausência de overflow horizontal no viewport desktop".to_owned(),
        "    has_overflow = page.evaluate(\"document.documentElement.scrollWidth > document.documentElement.clientWidth\")".to_owned(),
        "    assert not has_overflow".to_owned(),
    ]
    .join("\n");
    Json(json!({ "code": code, "filename": format!("test_{scenario_name}_e2e.py") }))
}

/// `.trim().replace(/[^a-zA-Z0-9_-]/g, '_')`.
fn sanitize_scenario_name(raw: &str) -> String {
    let trimmed = raw.trim();
    trimmed
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '_' || character == '-' {
                character
            } else {
                '_'
            }
        })
        .collect()
}

/// 19. `GET /quality-studio/chaos-edge-cases`.
async fn quality_chaos_edge_cases() -> Json<Value> {
    Json(json!([
        {
            "name": "Payload Unicode & Zero-Width",
            "category": "input_validation",
            "expected_behavior": "Sanitizar caracteres invisíveis sem quebrar a serialização UTF-8.",
            "payload": { "title": "Relatório\u{200B}\u{FEFF} crítica 🚀", "limit": 255 }
        },
        {
            "name": "Injeção SQL em filtro de busca",
            "category": "security",
            "expected_behavior": "Tratar entrada como string literal via prepared statement.",
            "payload": { "query": "' OR '1'='1; DROP TABLE tasks; --" }
        },
        {
            "name": "Latência Extrema & Timeout",
            "category": "resilience",
            "expected_behavior": "Exibir fallback controlável com opção de tentar novamente.",
            "payload": { "simulated_latency_ms": 8500, "retry_budget": 2 }
        },
        {
            "name": "Valores Limite Negativos",
            "category": "boundary",
            "expected_behavior": "Rejeitar valores fora de faixa com HTTP 400 descritivo.",
            "payload": { "page": -1, "page_size": 999999, "status_code": 0 }
        }
    ]))
}

/// `mixHexColor` de `studiosRouter.ts:58-75` (aritmética f64 do JS).
fn mix_hex_color(hex_a: &str, hex_b: &str, weight: f64) -> String {
    fn parse(hex: &str) -> [f64; 3] {
        let clean: String = hex.replace('#', "");
        let full = if clean.chars().count() == 3 {
            clean.chars().flat_map(|c| [c, c]).collect::<String>()
        } else {
            format!("{clean:0<6}")
        };
        let mut channels = [0.0_f64; 3];
        for (index, channel) in channels.iter_mut().enumerate() {
            let slice: String = full.chars().skip(index * 2).take(2).collect();
            let parsed =
                i64::from_str_radix(slice.trim_end_matches(|c: char| !c.is_ascii_hexdigit()), 16)
                    .unwrap_or(0) as f64;
            *channel = parsed;
        }
        channels
    }
    let [r1, g1, b1] = parse(hex_a);
    let [r2, g2, b2] = parse(hex_b);
    let to_hex = |number: f64| format!("{:02x}", number.round().clamp(0.0, 255.0) as u8);
    let r = r1 * (1.0 - weight) + r2 * weight;
    let g = g1 * (1.0 - weight) + g2 * weight;
    let b = b1 * (1.0 - weight) + b2 * weight;
    format!("#{}{}{}", to_hex(r), to_hex(g), to_hex(b))
}

/// 20. `POST /design-studio/palette`.
async fn design_palette(body: Option<Json<Value>>) -> Json<Value> {
    let body = body_value(body);
    let raw_hex = string_or(body.get("hex_primary"), "#3b82f6")
        .trim()
        .to_owned();
    let is_valid_hex = {
        let candidate = raw_hex.strip_prefix('#').unwrap_or(&raw_hex);
        (3..=6).contains(&candidate.chars().count())
            && candidate
                .chars()
                .all(|character| character.is_ascii_hexdigit())
    };
    let base_hex = if is_valid_hex {
        if raw_hex.starts_with('#') {
            raw_hex.clone()
        } else {
            format!("#{raw_hex}")
        }
    } else {
        "#3b82f6".to_owned()
    };
    let token_prefix = {
        let raw = string_or(body.get("name"), "calmon").trim().to_lowercase();
        let filtered: String = raw
            .chars()
            .filter(|character| {
                character.is_ascii_lowercase()
                    || character.is_ascii_digit()
                    || *character == '_'
                    || *character == '-'
            })
            .collect();
        if filtered.is_empty() {
            "calmon".to_owned()
        } else {
            filtered
        }
    };

    let shades: Vec<(&str, String)> = vec![
        ("50", mix_hex_color(&base_hex, "#ffffff", 0.9)),
        ("100", mix_hex_color(&base_hex, "#ffffff", 0.78)),
        ("200", mix_hex_color(&base_hex, "#ffffff", 0.6)),
        ("300", mix_hex_color(&base_hex, "#ffffff", 0.4)),
        ("400", mix_hex_color(&base_hex, "#ffffff", 0.2)),
        ("500", base_hex.to_lowercase()),
        ("600", mix_hex_color(&base_hex, "#090b10", 0.18)),
        ("700", mix_hex_color(&base_hex, "#090b10", 0.36)),
        ("800", mix_hex_color(&base_hex, "#090b10", 0.54)),
        ("900", mix_hex_color(&base_hex, "#090b10", 0.72)),
    ];
    let mut shade_map = Map::new();
    for (key, value) in &shades {
        shade_map.insert((*key).to_owned(), Value::from(value.clone()));
    }
    let css_lines: Vec<String> = shades
        .iter()
        .map(|(key, value)| format!("  --{token_prefix}-{key}: {value};"))
        .collect();
    Json(json!({
        "name": token_prefix,
        "primary": base_hex.to_lowercase(),
        "shades": Value::Object(shade_map),
        "css_variables": format!(":root {{\n{}\n}}", css_lines.join("\n"))
    }))
}

/// Acha `<tag` (case-insensitive) com `\b` depois do nome; devolve o índice
/// logo após o nome.
fn find_tag(haystack_lower: &str, tag: &str) -> Vec<usize> {
    let mut out = Vec::new();
    let mut search = 0;
    while let Some(position) = haystack_lower[search..].find(tag) {
        let after = search + position + tag.len();
        let boundary = haystack_lower[after..]
            .chars()
            .next()
            .map(|character| !(character.is_ascii_alphanumeric() || character == '_'))
            .unwrap_or(true);
        if boundary {
            out.push(after);
        }
        search = after;
    }
    out
}

/// Trecho do atributo até o primeiro `>` (exclusivo), como `[^>]*`.
fn until_tag_end(text: &str, start: usize) -> (&str, Option<usize>) {
    match text[start..].find('>') {
        Some(offset) => (&text[start..start + offset], Some(start + offset)),
        None => (&text[start..], None),
    }
}

/// `\balt=` dentro do trecho.
fn has_word_attr(segment: &str, attr: &str) -> bool {
    let mut search = 0;
    while let Some(position) = segment[search..].find(attr) {
        let absolute = search + position;
        let boundary = segment[..absolute]
            .chars()
            .next_back()
            .map(|character| !(character.is_ascii_alphanumeric() || character == '_'))
            .unwrap_or(true);
        if boundary {
            return true;
        }
        search = absolute + attr.len();
    }
    false
}

fn wcag_img_without_alt(line: &str) -> bool {
    let lower = line.to_lowercase();
    for start in find_tag(&lower, "<img") {
        let (tag, _) = until_tag_end(&lower, start);
        if !has_word_attr(tag, "alt=") {
            return true;
        }
    }
    false
}

fn wcag_empty_button(line: &str) -> bool {
    let lower = line.to_lowercase();
    for start in find_tag(&lower, "<button") {
        let (tag, end) = until_tag_end(&lower, start);
        if tag.contains("aria-label=") {
            continue;
        }
        let Some(end) = end else { continue };
        let rest = lower[end + 1..].trim_start();
        if rest.starts_with("</button>") {
            return true;
        }
    }
    false
}

fn wcag_input_without_label(line: &str) -> bool {
    let lower = line.to_lowercase();
    for start in find_tag(&lower, "<input") {
        let (tag, _) = until_tag_end(&lower, start);
        if !tag.contains("aria-label=") && !tag.contains("aria-labelledby=") && !tag.contains("id=")
        {
            return true;
        }
    }
    false
}

fn wcag_generic_link(line: &str) -> bool {
    let lower = line.to_lowercase();
    for start in find_tag(&lower, "<a") {
        let (_, end) = until_tag_end(&lower, start);
        let Some(end) = end else { continue };
        let rest = lower[end + 1..].trim_start();
        for text in ["clique aqui", "click here", "saiba mais"] {
            let Some(after_text) = rest.strip_prefix(text) else {
                continue;
            };
            if after_text.trim_start().starts_with("</a>") {
                return true;
            }
        }
    }
    false
}

/// 21. `POST /design-studio/audit-wcag`.
async fn design_audit_wcag(body: Option<Json<Value>>) -> Json<Value> {
    let body = body_value(body);
    let markup = string_or(body.get("markup"), "");
    let mut findings: Vec<Value> = Vec::new();
    for (index, raw_line) in markup.split('\n').enumerate() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let line_no = index + 1;
        if wcag_img_without_alt(line) {
            findings.push(json!({
                "line": line_no,
                "rule": "WCAG 1.1.1 (img-alt)",
                "severity": "high",
                "description": "Imagem sem atributo alt descritivo para leitores de ecrã.",
                "snippet": line,
                "remediation": "Adicione alt=\"Descrição objetiva\" ou alt=\"\" se for decorativa."
            }));
        }
        if wcag_empty_button(line) {
            findings.push(json!({
                "line": line_no,
                "rule": "WCAG 4.1.2 (button-name)",
                "severity": "critical",
                "description": "Botão vazio sem texto visível nem aria-label.",
                "snippet": line,
                "remediation": "Inclua rótulo visível ou aria-label descrevendo a ação do botão."
            }));
        }
        if wcag_input_without_label(line) {
            findings.push(json!({
                "line": line_no,
                "rule": "WCAG 1.3.1 (label)",
                "severity": "high",
                "description": "Campo de formulário sem associação explícita a <label> ou aria-label.",
                "snippet": line,
                "remediation": "Associe um <label htmlFor=\"...\"> ou defina aria-label no campo."
            }));
        }
        if wcag_generic_link(line) {
            findings.push(json!({
                "line": line_no,
                "rule": "WCAG 2.4.4 (link-purpose)",
                "severity": "medium",
                "description": "Texto de link genérico dificulta navegação fora de contexto.",
                "snippet": line,
                "remediation": "Use texto descritivo indicando o destino (ex.: \"Abrir documentação de API\")."
            }));
        }
    }
    let penalty: i64 = findings
        .iter()
        .map(
            |finding| match finding.get("severity").and_then(Value::as_str) {
                Some("critical") => 28,
                Some("high") => 20,
                _ => 12,
            },
        )
        .sum();
    let score = (100 - penalty).max(0);
    let verdict = if findings.is_empty() {
        "Nenhuma violação WCAG 2.1 AA detectada no trecho analisado.".to_owned()
    } else {
        format!(
            "{} ponto(s) de acessibilidade requerem ajuste antes de publicar.",
            findings.len()
        )
    };
    Json(json!({
        "score": score,
        "total_issues": findings.len(),
        "verdict": verdict,
        "findings": findings
    }))
}

const COMPONENT_NAVBAR: &str = r#"export function TopNavbar() {
  return (
    <header className="calmon-settings-card" style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', fontWeight: 600 }}>
        <span>Obsidian Studio</span>
      </div>
      <nav aria-label="Navegação principal" style={{ display: 'flex', gap: '8px' }}>
        <button type="button" className="btn btn-ghost btn-sm">Visão Geral</button>
        <button type="button" className="btn btn-ghost btn-sm">Projetos</button>
        <button type="button" className="btn btn-primary btn-sm">Nova Ação</button>
      </nav>
    </header>
  );
}"#;

const COMPONENT_FEATURE_CARD: &str = r#"export function FeatureCard({ title, description }: { title: string; description: string }) {
  return (
    <article className="calmon-settings-card" style={{ gap: '10px' }}>
      <h3 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 600, color: 'var(--text-primary)' }}>
        {title}
      </h3>
      <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-secondary)', lineHeight: 1.55 }}>
        {description}
      </p>
    </article>
  );
}"#;

const COMPONENT_STATS_GRID: &str = r#"export function StatsGrid({ items }: { items: Array<{ label: string; value: string }> }) {
  return (
    <section
      aria-label="Métricas principais"
      style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}
    >
      {items.map((item) => (
        <div key={item.label} className="calmon-settings-subcard">
          <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>{item.label}</div>
          <div className="calmon-tabular" style={{ fontSize: '1.35rem', fontWeight: 700, color: 'var(--text-primary)' }}>
            {item.value}
          </div>
        </div>
      ))}
    </section>
  );
}"#;

/// 22. `GET /design-studio/components/:type`.
async fn design_components(Path(component_type): Path<String>) -> Json<Value> {
    let code = match component_type.as_str() {
        "navbar" => COMPONENT_NAVBAR,
        "feature_card" => COMPONENT_FEATURE_CARD,
        "stats_grid" => COMPONENT_STATS_GRID,
        _ => COMPONENT_NAVBAR,
    };
    Json(json!({ "type": component_type, "code": code }))
}

// ------------------------------------------------------------------ escritas

/// 4. `POST /coding/sessions/:id/messages` sob lease (201/400).
async fn append_coding_message(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), StudiosError> {
    let body = body_value(body);
    let content = string_or(body.get("content"), "").trim().to_owned();
    if content.is_empty() {
        return Err(StudiosError::Detail {
            status: StatusCode::BAD_REQUEST,
            code: "api_error",
            detail: "Conteúdo da mensagem de código é obrigatório.".to_owned(),
        });
    }
    let project_id = match body.get("project_id") {
        Some(value) if js_truthy(value) => Some(js_string(value)),
        _ => None,
    };
    let role = string_or(body.get("role"), "user");
    let tool_calls = match body.get("tool_calls") {
        Some(Value::Array(items)) => Some(Value::Array(items.clone())),
        _ => None,
    };
    let tool_call_id = match body.get("tool_call_id") {
        Some(value) if js_truthy(value) => Some(js_string(value)),
        _ => None,
    };
    let tool_name = match body.get("tool_name") {
        Some(value) if js_truthy(value) => Some(js_string(value)),
        _ => None,
    };
    let input = CodingMessageInput {
        session_id: id,
        project_id,
        role,
        content,
        tool_calls,
        tool_call_id,
        tool_name,
    };
    let message = run_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.append_coding_message(&input, &now)
    })
    .await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "status": "saved", "message": message })),
    ))
}

/// 5. `DELETE /coding/sessions/:id/messages` sob lease.
async fn clear_coding_messages(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, StudiosError> {
    let deleted = run_write(&state, move |repo| repo.clear_coding_messages(&id)).await?;
    Ok(Json(json!({ "deleted": deleted })))
}

/// 6. `POST /coding/approvals/:id/decide` sob lease.
async fn decide_approval(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, StudiosError> {
    let body = body_value(body);
    let action = if body.get("action") == Some(&Value::from("approve")) {
        "approved"
    } else {
        "rejected"
    };
    let action_owned = action.to_owned();
    let id_for_write = id.clone();
    run_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.decide_approval(&id_for_write, &action_owned, &now)?;
        Ok(())
    })
    .await?;
    Ok(Json(json!({ "status": action, "id": id })))
}

/// 9. `POST /mock-server/endpoints` sob lease (201).
async fn create_mock_endpoint(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), StudiosError> {
    let body = body_value(body);
    let record = run_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.create_mock_endpoint(&body, &now)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(record)))
}

/// 10. `DELETE /mock-server/endpoints/:id` sob lease.
async fn delete_mock_endpoint(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, StudiosError> {
    run_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.delete_mock_endpoint(&id, &now)
    })
    .await?;
    Ok(Json(json!({ "deleted": true })))
}

/// 7. `POST /coding/run/stream` (SSE do Coding Agent).
///
/// Grava as mensagens do usuário/assistente em `coding_session_messages`
/// (best effort, como o `store?.` do Node), emite `start`, `thinking`,
/// `assistant`, `final` e `error`, e usa o runtime OpenAI-compatible.
async fn coding_run_stream(
    State(state): State<AppState>,
    axum::extract::Extension(_session): axum::extract::Extension<crate::auth::SessionUser>,
    body: Option<Json<Value>>,
) -> Response {
    use axum::response::sse::{Event, Sse};
    use std::convert::Infallible;
    use tokio::sync::mpsc;

    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let field = |key: &str| -> Option<String> {
        match body.get(key) {
            Some(value) if js_truthy(value) => Some(js_string(value)),
            _ => None,
        }
    };
    let prompt = field("prompt").unwrap_or_default().trim().to_owned();
    let project_id = field("project_id").unwrap_or_else(|| "workspace".to_owned());
    let session_id = field("session_id").unwrap_or_else(|| format!("coding_{project_id}"));
    let mode = field("mode").unwrap_or_else(|| "plan".to_owned());
    let explicit_model = field("model");
    let agent_role = field("agent_role").unwrap_or_else(|| "coding_agent".to_owned());
    if prompt.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "detail": "Informe uma instrução de engenharia para o Coding Agent."
            })),
        )
            .into_response();
    }

    let (sender, receiver) = mpsc::unbounded_channel::<Value>();
    let task_state = state.clone();
    tokio::spawn(async move {
        let send = |payload: Value| {
            let _ = sender.send(payload);
        };
        let _ = run_write(&task_state, {
            let session_id = session_id.clone();
            let project_id = project_id.clone();
            let prompt = prompt.clone();
            move |repo| {
                repo.append_coding_message(
                    &CodingMessageInput {
                        session_id,
                        project_id: Some(project_id),
                        role: "user".to_owned(),
                        content: prompt,
                        tool_calls: None,
                        tool_call_id: None,
                        tool_name: None,
                    },
                    &repo.now_iso()?,
                )
                .map(|_| ())
            }
        })
        .await;

        send(serde_json::json!({
            "type": "start",
            "session_id": &session_id,
            "project_id": &project_id,
            "mode": &mode,
        }));
        send(serde_json::json!({
            "type": "thinking",
            "content": format!("Analisando projeto \"{project_id}\" em modo {mode}..."),
        }));

        let runtime = task_state.assistant_loop.clone();
        let path = task_state
            .storage
            .as_deref()
            .map(|storage| storage.path().to_path_buf());
        let catalog = match path {
            Some(path) => tokio::task::spawn_blocking(move || {
                crate::routes::chat::load_turn_snapshots(&path, None)
            })
            .await
            .ok()
            .and_then(|result| result.ok()),
            None => None,
        };
        let agent = catalog.as_ref().and_then(|catalog| {
            catalog
                .agents
                .iter()
                .find(|agent| agent.role == agent_role)
                .or_else(|| catalog.agents.first())
                .cloned()
        });
        let (Some(runtime), Some(agent)) = (runtime, agent) else {
            send(serde_json::json!({
                "type": "error",
                "error": "Runtime do assistente não configurado.",
            }));
            return;
        };
        let model = explicit_model.unwrap_or_else(|| {
            if agent.preferred_model.is_empty() || agent.preferred_model == "auto" {
                runtime.model.clone()
            } else {
                agent.preferred_model.clone()
            }
        });
        let started = std::time::Instant::now();
        let prompt_for_model = format!("[Projeto: {project_id} | Modo: {mode}]\n{prompt}");
        match crate::routes::chat::plain_inference(
            &runtime.client,
            &model,
            &agent.system_prompt,
            &prompt_for_model,
        )
        .await
        {
            Ok(text) => {
                let latency_ms = (started.elapsed().as_millis() as i64).max(1);
                let _ = run_write(&task_state, {
                    let session_id = session_id.clone();
                    let project_id = project_id.clone();
                    let text = text.clone();
                    move |repo| {
                        repo.append_coding_message(
                            &CodingMessageInput {
                                session_id,
                                project_id: Some(project_id),
                                role: "assistant".to_owned(),
                                content: text,
                                tool_calls: None,
                                tool_call_id: None,
                                tool_name: None,
                            },
                            &repo.now_iso()?,
                        )
                        .map(|_| ())
                    }
                })
                .await;
                send(serde_json::json!({
                    "type": "assistant",
                    "content": &text,
                    "model": &model,
                    "latency_ms": latency_ms,
                }));
                send(serde_json::json!({
                    "type": "final",
                    "content": text,
                    "session_id": &session_id,
                    "project_id": &project_id,
                }));
            }
            Err(error) => {
                send(serde_json::json!({ "type": "error", "error": error }));
            }
        }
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

/// `ALL /mock(/*)?`: responde o endpoint simulado configurado.
///
/// Lê `mock_endpoints` do snapshot, casa método + caminho, aplica a latência
/// (máx. 2 s) e devolve o status/corpo gravados; sem correspondência, 404 com o
/// mesmo JSON do Node.
async fn mock_endpoint(
    State(state): State<AppState>,
    method: axum::http::Method,
    uri: axum::http::Uri,
) -> Response {
    let path = uri.path();
    let sub_path = path
        .strip_prefix("/api/v1/mock")
        .map(|rest| {
            if rest.is_empty() {
                "/".to_owned()
            } else {
                rest.to_owned()
            }
        })
        .unwrap_or_else(|| path.to_owned());
    let Some(snapshot_path) = state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
    else {
        return ApiError::service_unavailable("Storage SQLite não configurado para studios.")
            .into_response();
    };
    let endpoints = tokio::task::spawn_blocking(move || {
        let repo = calmon_storage::AgentsRepository::read_only(snapshot_path)?;
        let items: Vec<Value> = repo
            .load_namespace(calmon_storage::MOCK_ENDPOINTS_NAMESPACE)?
            .unwrap_or_default();
        Ok::<_, calmon_storage::StorageError>(items)
    })
    .await;
    let endpoints = match endpoints {
        Ok(Ok(items)) => items,
        Ok(Err(error)) => {
            return ApiError::internal(format!("Falha ao ler endpoints simulados: {error}"))
                .into_response()
        }
        Err(error) => {
            return ApiError::internal(format!("Tarefa do mock falhou: {error}")).into_response()
        }
    };
    let method_name = method.as_str().to_uppercase();
    let matched = endpoints.into_iter().find(|endpoint| {
        endpoint
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(false)
            && endpoint.get("method").and_then(Value::as_str) == Some(method_name.as_str())
            && endpoint.get("path").and_then(Value::as_str) == Some(sub_path.as_str())
    });
    let Some(matched) = matched else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({
                "error": "Endpoint simulado nao encontrado",
                "method": method_name,
                "path": sub_path,
            })),
        )
            .into_response();
    };
    let latency = matched
        .get("latency_ms")
        .and_then(Value::as_f64)
        .unwrap_or(0.0)
        .max(0.0)
        .min(2000.0);
    if latency > 0.0 {
        tokio::time::sleep(std::time::Duration::from_secs_f64(latency / 1000.0)).await;
    }
    let status = matched
        .get("status_code")
        .and_then(Value::as_u64)
        .and_then(|code| u16::try_from(code).ok())
        .and_then(|code| StatusCode::from_u16(code).ok())
        .unwrap_or(StatusCode::OK);
    let body = matched.get("response_body").cloned().unwrap_or(Value::Null);
    (status, Json(body)).into_response()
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
        "CREATE TABLE coding_session_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            project_id TEXT,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            tool_calls_json TEXT,
            tool_call_id TEXT,
            tool_name TEXT,
            created_at TEXT NOT NULL
        )",
        "CREATE TABLE mcp_servers (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            transport TEXT NOT NULL,
            endpoint TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            is_approved INTEGER NOT NULL DEFAULT 0,
            is_builtin INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'standby',
            tools_json TEXT NOT NULL DEFAULT '[]',
            last_checked_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )",
        "CREATE TABLE app_state_snapshots (
            namespace TEXT PRIMARY KEY,
            payload_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )",
    ];

    struct Response {
        status: StatusCode,
        body: String,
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
        let body = String::from_utf8_lossy(&body).into_owned();
        let json = serde_json::from_str(&body).unwrap_or(Value::Null);
        Response { status, body, json }
    }

    // ---- provedor SSE falso para a rota de coding ----

    #[derive(Clone)]
    struct FakeProvider {
        scripts: std::sync::Arc<std::sync::Mutex<std::collections::VecDeque<String>>>,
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
            scripts: std::sync::Arc::new(std::sync::Mutex::new(scripts.into())),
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
    async fn coding_run_stream_emite_eventos_e_grava_mensagens() {
        let (state, fixture) = studios_app().await;
        let (writer, _lease_dir) = studios_writer(fixture.db.path(), 500);
        let state = state.with_studios_writer(writer);
        {
            let chat = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
            chat.connection()
                .execute_batch(
                    "CREATE TABLE IF NOT EXISTS app_state_snapshots (
                        namespace TEXT PRIMARY KEY,
                        payload_json TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    )",
                )
                .unwrap();
            let mut agent = crate::control_plane::turn_context::TurnAgent::master_default(
                "2026-01-01T00:00:00.000Z",
            );
            agent.role = "coding_agent".to_owned();
            agent.name = "Coding Agent".to_owned();
            agent.proper_name = "Coder".to_owned();
            agent.system_prompt = "Você é o Coding Agent.".to_owned();
            let payload = serde_json::to_string(&vec![agent]).unwrap();
            chat.connection()
                .execute(
                    "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
                     VALUES ('agents_list', ?1, '2026-01-01T00:00:00.000Z')",
                    [payload],
                )
                .unwrap();
        }
        let (base_url, server) = spawn_fake(vec![text_round("Plano de implementação.")]).await;
        let client = calmon_services::provider::OpenAiClient::builder(base_url, "test")
            .build()
            .unwrap();
        let state = state.with_assistant_loop(std::sync::Arc::new(
            crate::control_plane::assistant_loop::AssistantRuntime {
                client,
                model: "test-model".to_owned(),
                max_steps: 2,
            },
        ));
        let response = send(
            state,
            Method::POST,
            "/api/v1/coding/run/stream",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"prompt":"Implemente X","project_id":"p1"}"#),
        )
        .await;
        server.abort();

        assert_eq!(response.status, StatusCode::OK);
        let events: Vec<Value> = response
            .body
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
        assert_eq!(events.last().unwrap()["content"], "Plano de implementação.");

        let repo = calmon_storage::StudiosRepository::writable(fixture.db.path()).unwrap();
        let messages = repo.list_coding_messages("coding_p1").unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0]["role"], "user");
        assert_eq!(messages[1]["content"], "Plano de implementação.");
    }

    #[tokio::test]
    async fn mock_responde_endpoint_configurado() {
        let (state, fixture) = studios_app().await;
        {
            let chat = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
            chat.connection()
                .execute(
                    "INSERT OR REPLACE INTO app_state_snapshots (namespace, payload_json, updated_at)
                     VALUES ('mock_endpoints', ?1, '2026-01-01T00:00:00.000Z')",
                    [r#"[{"id":"m1","name":"Hello","method":"GET","path":"/hello","status_code":201,"latency_ms":0,"response_body":{"ok":true},"enabled":true,"created_at":"2026-01-01T00:00:00.000Z"}]"#],
                )
                .unwrap();
        }
        let response = send(
            state.clone(),
            Method::GET,
            "/api/v1/mock/hello",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::CREATED);
        assert_eq!(response.json["ok"], true);

        let missing = send(
            state,
            Method::POST,
            "/api/v1/mock/nada",
            &[("x-calmon-session", SESSION)],
            Some("{}"),
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.json["error"], "Endpoint simulado nao encontrado");
        assert_eq!(missing.json["path"], "/nada");
    }

    async fn studios_app() -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        for statement in BASE_DDL {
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

    fn studios_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "studios",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }

    fn draft_files(data_dir: &std::path::Path) -> usize {
        std::fs::read_dir(data_dir)
            .map(|entries| {
                entries
                    .flatten()
                    .filter(|entry| entry.file_name().to_string_lossy().starts_with("draft_"))
                    .count()
            })
            .unwrap_or(0)
    }

    #[tokio::test]
    async fn rotas_sem_sessao_respondem_401() {
        let (state, _fixture) = studios_app().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/coding/tools"),
            (Method::POST, "/api/v1/mcp/reload"),
            (Method::GET, "/api/v1/coding/sessions/s1/messages"),
            (Method::GET, "/api/v1/mock-server/endpoints"),
            (Method::GET, "/api/v1/backend-studio/databases/p1"),
            (Method::POST, "/api/v1/backend-studio/sql/query"),
            (Method::POST, "/api/v1/backend-studio/sql/apply-draft"),
            (Method::GET, "/api/v1/quality-studio/tests/p1"),
            (Method::POST, "/api/v1/design-studio/palette"),
            (Method::GET, "/api/v1/design-studio/components/navbar"),
        ] {
            let response = send(state.clone(), method.clone(), uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none());
        }
    }

    #[tokio::test]
    async fn rotas_puras_espelham_o_express() {
        let (state, _fixture) = studios_app().await;
        let auth = [("x-calmon-session", SESSION)];

        let palette = send(
            state.clone(),
            Method::POST,
            "/api/v1/design-studio/palette",
            &auth,
            Some(r##"{"hex_primary":"#3b82f6","name":"Marca Azul"}"##),
        )
        .await;
        assert_eq!(palette.status, StatusCode::OK);
        assert_eq!(palette.json["name"], "marcaazul");
        assert_eq!(palette.json["shades"]["500"], "#3b82f6");
        assert_eq!(palette.json["shades"]["50"], "#ebf3fe");

        let wcag = send(
            state.clone(),
            Method::POST,
            "/api/v1/design-studio/audit-wcag",
            &auth,
            Some(r#"{"markup":"<img src=\"x\">\n<button></button>\n<ok>"}"#),
        )
        .await;
        assert_eq!(wcag.json["total_issues"], 2);
        assert_eq!(wcag.json["score"], 52);
        assert_eq!(wcag.json["findings"][0]["line"], 1);
        assert_eq!(wcag.json["findings"][1]["severity"], "critical");

        let components = send(
            state.clone(),
            Method::GET,
            "/api/v1/design-studio/components/unknown",
            &auth,
            None,
        )
        .await;
        assert_eq!(components.json["type"], "unknown");
        assert!(components.json["code"]
            .as_str()
            .unwrap()
            .starts_with("export function TopNavbar"));
    }

    #[tokio::test]
    async fn backend_studio_lista_bancos_reais_do_diretorio_de_dados() {
        let (state, fixture) = studios_app().await;
        let data_dir = fixture.db.path().parent().unwrap().to_path_buf();
        std::fs::write(data_dir.join("telemetria.sqlite"), vec![0_u8; 2048]).unwrap();
        std::fs::write(data_dir.join("notas.txt"), b"x").unwrap();
        std::fs::create_dir(data_dir.join("subdir")).unwrap();

        let response = send(
            state,
            Method::GET,
            "/api/v1/backend-studio/databases/p1",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let files = response.json.as_array().unwrap();
        let names: Vec<&str> = files
            .iter()
            .filter_map(|entry| entry["name"].as_str())
            .collect();
        assert!(names.contains(&"brain.db"), "{names:?}");
        assert!(names.contains(&"telemetria.sqlite"), "{names:?}");
        assert!(!names.contains(&"notas.txt"));
        let brain = files
            .iter()
            .find(|entry| entry["name"] == "brain.db")
            .unwrap();
        assert_eq!(brain["relative_path"], "brain.db");
        assert!(brain["size_kb"].as_i64().unwrap() >= 1);
        assert!(brain["absolute_path"]
            .as_str()
            .unwrap()
            .ends_with("brain.db"));
        // `sort((a, b) => b.size_kb - a.size_kb)`.
        let sizes: Vec<i64> = files
            .iter()
            .filter_map(|entry| entry["size_kb"].as_i64())
            .collect();
        assert!(sizes.windows(2).all(|pair| pair[0] >= pair[1]), "{sizes:?}");
    }

    #[tokio::test]
    async fn backend_studio_inspeciona_consulta_e_audita_o_banco_real() {
        let (state, _fixture) = studios_app().await;
        let auth = [("x-calmon-session", SESSION)];

        let inspect = send(
            state.clone(),
            Method::POST,
            "/api/v1/backend-studio/sql/inspect",
            &auth,
            Some(r#"{"db_path":"brain.db"}"#),
        )
        .await;
        assert_eq!(inspect.status, StatusCode::OK, "{}", inspect.body);
        assert!(inspect.json["db_path"]
            .as_str()
            .unwrap()
            .ends_with("brain.db"));
        assert!(inspect.json["tables"]
            .as_array()
            .unwrap()
            .iter()
            .any(|table| table == "auth_users"));
        assert!(inspect.json["tables_count"].as_i64().unwrap() >= 1);
        let schema = inspect.json["table_schemas"]
            .as_array()
            .unwrap()
            .iter()
            .find(|schema| schema["name"] == "auth_users")
            .unwrap();
        assert!(schema["columns"]
            .as_array()
            .unwrap()
            .iter()
            .any(|column| column == "username"));

        let query = send(
            state.clone(),
            Method::POST,
            "/api/v1/backend-studio/sql/query",
            &auth,
            Some(
                r#"{"db_path":"brain.db","query":"SELECT username FROM auth_users ORDER BY username"}"#,
            ),
        )
        .await;
        assert_eq!(query.status, StatusCode::OK);
        assert_eq!(query.json["success"], true, "{}", query.body);
        assert_eq!(query.json["row_count"], 4);
        assert_eq!(query.json["columns"], json!(["username"]));
        assert_eq!(query.json["rows"][0], json!({ "username": "ana" }));

        let audit = send(
            state,
            Method::POST,
            "/api/v1/backend-studio/sql/audit",
            &auth,
            Some(r#"{"db_path":"brain.db","query":"SELECT * FROM auth_users"}"#),
        )
        .await;
        assert_eq!(audit.status, StatusCode::OK, "{}", audit.body);
        assert_eq!(audit.json["status"], "ok");
        assert!(audit.json["plan"]
            .as_array()
            .map(|plan| !plan.is_empty())
            .unwrap_or(false));
        assert_eq!(audit.json["is_table_scan"], true);
        let recommendations: Vec<&str> = audit.json["suggestions"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|suggestion| suggestion["recommendation"].as_str())
            .collect();
        assert!(recommendations
            .iter()
            .any(|text| text.contains("varredura completa")));
        assert!(recommendations.iter().any(|text| text.contains("SELECT *")));
    }

    #[tokio::test]
    async fn backend_studio_recusa_sql_de_escrita_e_multiplas_instrucoes() {
        let (state, _fixture) = studios_app().await;
        let auth = [("x-calmon-session", SESSION)];

        for body in [
            r#"{"db_path":"brain.db","query":"DELETE FROM auth_users"}"#,
            r#"{"db_path":"brain.db","query":"UPDATE auth_users SET username = 'x'"}"#,
            r#"{"db_path":"brain.db","query":"SELECT 1; DROP TABLE auth_users"}"#,
            r#"{"db_path":"brain.db","query":"PRAGMA journal_mode"}"#,
        ] {
            let response = send(
                state.clone(),
                Method::POST,
                "/api/v1/backend-studio/sql/query",
                &auth,
                Some(body),
            )
            .await;
            assert_eq!(response.status, StatusCode::OK, "{body}");
            assert_eq!(response.json["success"], false, "{body}");
            assert!(
                !response.json["error"].as_str().unwrap().is_empty(),
                "{body}"
            );
        }

        let audit = send(
            state,
            Method::POST,
            "/api/v1/backend-studio/sql/audit",
            &auth,
            Some(r#"{"db_path":"brain.db","query":"DELETE FROM auth_users"}"#),
        )
        .await;
        assert_eq!(audit.status, StatusCode::BAD_REQUEST);
        assert!(audit.json["error"]
            .as_str()
            .unwrap()
            .contains("somente leitura"));
    }

    #[tokio::test]
    async fn backend_studio_recusa_caminho_fora_do_data_dir() {
        let (state, _fixture) = studios_app().await;
        let auth = [("x-calmon-session", SESSION)];
        let outside_dir = tempfile::tempdir().unwrap();
        let outside = outside_dir.path().join("fora.db");
        std::fs::write(&outside, []).unwrap();
        let outside_text = outside.to_string_lossy().into_owned();

        for db_path in ["nao-existe.db", "../qualquer.db", outside_text.as_str()] {
            let body = json!({ "db_path": db_path, "query": "SELECT 1" }).to_string();
            let response = send(
                state.clone(),
                Method::POST,
                "/api/v1/backend-studio/sql/query",
                &auth,
                Some(&body),
            )
            .await;
            assert_eq!(response.json["success"], false, "{db_path}");
            assert_eq!(
                response.json["error"], "Arquivo de banco não encontrado no diretório de dados.",
                "{db_path}"
            );

            let inspect_body = json!({ "db_path": db_path }).to_string();
            let inspect = send(
                state.clone(),
                Method::POST,
                "/api/v1/backend-studio/sql/inspect",
                &auth,
                Some(&inspect_body),
            )
            .await;
            assert_eq!(inspect.status, StatusCode::NOT_FOUND, "{db_path}");
        }
    }

    #[tokio::test]
    async fn apply_draft_cria_copia_e_a_tabela_fica_consultavel() {
        let (state, fixture) = studios_app().await;
        let (writer, _lease_dir) = studios_writer(fixture.db.path(), 500);
        let state = state.with_studios_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let data_dir = fixture.db.path().parent().unwrap().to_path_buf();

        let response = send(
            state.clone(),
            Method::POST,
            "/api/v1/backend-studio/sql/apply-draft",
            &auth,
            Some(
                r#"{"db_path":"brain.db","ddl":"CREATE TABLE notas_draft (id INTEGER PRIMARY KEY, texto TEXT NOT NULL)","name":"Notas Draft"}"#,
            ),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        let draft = &response.json["draft"];
        let relative = draft["relative_path"].as_str().unwrap().to_owned();
        assert!(relative.starts_with("draft_notas-draft-"), "{relative}");
        assert!(relative.ends_with(".db"));
        assert_eq!(draft["name"], "Notas Draft");
        assert_eq!(
            draft["applied_sql"],
            "CREATE TABLE notas_draft (id INTEGER PRIMARY KEY, texto TEXT NOT NULL)"
        );
        assert!(draft["tables"]
            .as_array()
            .unwrap()
            .iter()
            .any(|table| table == "notas_draft"));
        let expected_id = std::path::Path::new(&relative)
            .file_stem()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert_eq!(draft["id"], expected_id);
        assert!(draft["absolute_path"]
            .as_str()
            .unwrap()
            .ends_with(&relative));
        assert!(data_dir.join(&relative).is_file());

        // A origem permanece intacta.
        let source = calmon_storage::StudiosRepository::read_only(fixture.db.path()).unwrap();
        assert!(!source
            .list_tables()
            .unwrap()
            .contains(&"notas_draft".to_owned()));

        // A listagem existente mostra o rascunho.
        let listing = send(
            state.clone(),
            Method::GET,
            "/api/v1/backend-studio/databases/p1",
            &auth,
            None,
        )
        .await;
        assert!(listing
            .json
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["relative_path"] == relative));

        // E as rotas de SQL consultam a cópia.
        let body = json!({ "db_path": relative, "query": "SELECT id, texto FROM notas_draft" })
            .to_string();
        let query = send(
            state,
            Method::POST,
            "/api/v1/backend-studio/sql/query",
            &auth,
            Some(&body),
        )
        .await;
        assert_eq!(query.json["success"], true, "{}", query.body);
        assert_eq!(query.json["columns"], json!(["id", "texto"]));
        assert_eq!(query.json["row_count"], 0);
    }

    #[tokio::test]
    async fn apply_draft_aceita_alter_table_add_column() {
        let (state, fixture) = studios_app().await;
        let (writer, _lease_dir) = studios_writer(fixture.db.path(), 500);
        let state = state.with_studios_writer(writer);
        let auth = [("x-calmon-session", SESSION)];

        let response = send(
            state.clone(),
            Method::POST,
            "/api/v1/backend-studio/sql/apply-draft",
            &auth,
            Some(
                r#"{"db_path":"brain.db","ddl":"ALTER TABLE auth_users ADD COLUMN apelido TEXT"}"#,
            ),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        let relative = response.json["draft"]["relative_path"]
            .as_str()
            .unwrap()
            .to_owned();

        let body =
            json!({ "db_path": relative, "query": "SELECT apelido FROM auth_users" }).to_string();
        let query = send(
            state,
            Method::POST,
            "/api/v1/backend-studio/sql/query",
            &auth,
            Some(&body),
        )
        .await;
        assert_eq!(query.json["success"], true, "{}", query.body);
        assert_eq!(query.json["columns"], json!(["apelido"]));
    }

    #[tokio::test]
    async fn apply_draft_recusa_ddl_negado_sem_criar_arquivo() {
        let (state, fixture) = studios_app().await;
        let (writer, _lease_dir) = studios_writer(fixture.db.path(), 500);
        let state = state.with_studios_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let data_dir = fixture.db.path().parent().unwrap().to_path_buf();
        let before = draft_files(&data_dir);

        for ddl in [
            "ATTACH DATABASE 'x.db' AS x",
            "DETACH DATABASE x",
            "PRAGMA journal_mode = DELETE",
            "VACUUM",
            "DROP TABLE auth_users",
            "DELETE FROM auth_users",
            "UPDATE auth_users SET username = 'x'",
            "INSERT INTO auth_users (username) VALUES ('x')",
            "REPLACE INTO auth_users (username) VALUES ('x')",
            "TRUNCATE TABLE auth_users",
            "CREATE TABLE a (id INTEGER); DROP TABLE a",
            "CREATE TABLE a (id INTEGER) -- comentário",
            "ALTER TABLE auth_users RENAME TO outra",
            "ALTER TABLE auth_users DROP COLUMN salt",
            "CREATE TRIGGER gatilho AFTER INSERT ON auth_users BEGIN SELECT 1; END",
            // Forma permitida, recusada pelo SQLite (sintaxe/objeto existente).
            "CREATE TABLE",
            "CREATE TABLE auth_users (id INTEGER)",
        ] {
            let body = json!({ "db_path": "brain.db", "ddl": ddl }).to_string();
            let response = send(
                state.clone(),
                Method::POST,
                "/api/v1/backend-studio/sql/apply-draft",
                &auth,
                Some(&body),
            )
            .await;
            assert_eq!(
                response.status,
                StatusCode::BAD_REQUEST,
                "{ddl}: {}",
                response.body
            );
            assert!(
                response.json["error"].as_str().is_some(),
                "{ddl}: {}",
                response.body
            );
        }
        assert_eq!(
            draft_files(&data_dir),
            before,
            "nenhum rascunho deve sobrar"
        );
    }

    #[tokio::test]
    async fn apply_draft_responde_404_para_banco_inexistente_ou_fora_do_data_dir() {
        let (state, _fixture) = studios_app().await;
        let auth = [("x-calmon-session", SESSION)];
        for db_path in ["nao-existe.db", "../fora.db"] {
            let body =
                json!({ "db_path": db_path, "ddl": "CREATE TABLE x (id INTEGER)" }).to_string();
            let response = send(
                state.clone(),
                Method::POST,
                "/api/v1/backend-studio/sql/apply-draft",
                &auth,
                Some(&body),
            )
            .await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{db_path}");
            assert_eq!(
                response.json["error"], "Arquivo de banco não encontrado no diretório de dados.",
                "{db_path}"
            );
        }
    }

    #[tokio::test]
    async fn apply_draft_exige_sessao_e_senha_inicial_trocada() {
        let (state, _fixture) = studios_app().await;
        let body = r#"{"db_path":"brain.db","ddl":"CREATE TABLE x (id INTEGER)"}"#;

        let no_session = send(
            state.clone(),
            Method::POST,
            "/api/v1/backend-studio/sql/apply-draft",
            &[],
            Some(body),
        )
        .await;
        assert_eq!(no_session.status, StatusCode::UNAUTHORIZED);

        let pending = send(
            state,
            Method::POST,
            "/api/v1/backend-studio/sql/apply-draft",
            &[("x-calmon-session", "sess-dora-troca")],
            Some(body),
        )
        .await;
        assert_eq!(pending.status, StatusCode::FORBIDDEN);
        assert_eq!(pending.json["code"], "password_change_required");
    }

    #[tokio::test]
    async fn apply_draft_responde_503_sem_escritor() {
        let (state, _fixture) = studios_app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/backend-studio/sql/apply-draft",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"db_path":"brain.db","ddl":"CREATE TABLE x (id INTEGER)"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "service_unavailable");
    }

    #[tokio::test]
    async fn apply_draft_responde_503_com_lease_ocupado() {
        let (state, fixture) = studios_app().await;
        let (writer, lease_dir) = studios_writer(fixture.db.path(), 100);
        let state = state.with_studios_writer(writer);
        let held = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();

        let response = send(
            state,
            Method::POST,
            "/api/v1/backend-studio/sql/apply-draft",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"db_path":"brain.db","ddl":"CREATE TABLE x (id INTEGER)"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }

    #[tokio::test]
    async fn coding_tools_e_reload_lem_os_mcp_servers() {
        let builder = FixtureBuilder::new().await;
        for statement in BASE_DDL {
            sqlx::query(statement)
                .execute(builder.pool())
                .await
                .unwrap();
        }
        sqlx::query(
            "INSERT INTO mcp_servers (id, name, transport, endpoint, is_approved, is_builtin, status, tools_json, created_at, updated_at)
             VALUES ('m1', 'Servidor', 'http', 'http://x', 1, 1, 'online', '[{\"name\":\"eco\"}]', '2026-01-01', '2026-01-02')",
        )
        .execute(builder.pool())
        .await
        .unwrap();
        let fixture = builder.finish().await;
        let state = AppState::new("4.3.0").with_storage(fixture.db.clone());
        let auth = [("x-calmon-session", SESSION)];

        let tools = send(
            state.clone(),
            Method::GET,
            "/api/v1/coding/tools",
            &auth,
            None,
        )
        .await;
        assert_eq!(tools.status, StatusCode::OK);
        assert_eq!(tools.json["mcp_servers"][0]["id"], "m1");
        assert_eq!(tools.json["mcp_servers"][0]["tools"][0]["name"], "eco");
        assert_eq!(tools.json["modes"][0]["id"], "plan");

        let reload = send(
            state.clone(),
            Method::POST,
            "/api/v1/mcp/reload",
            &auth,
            None,
        )
        .await;
        assert_eq!(reload.status, StatusCode::OK);
        assert_eq!(reload.json["servers"], 1);
        assert_eq!(reload.json["registered"], json!(["Servidor:eco"]));
        assert!(reload.json["status"]["reloaded_at"]
            .as_str()
            .unwrap()
            .ends_with('Z'));
    }

    #[tokio::test]
    async fn mock_endpoints_sem_header_respondem_503_e_invalido_400() {
        let (state, _fixture) = studios_app().await;
        let auth = [("x-calmon-session", SESSION)];
        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/mock-server/endpoints",
            &auth,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::SERVICE_UNAVAILABLE);

        let invalid = send(
            state.clone(),
            Method::GET,
            "/api/v1/mock-server/endpoints",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-mock-endpoints", "{not json"),
            ],
            None,
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);

        let ok = send(
            state,
            Method::GET,
            "/api/v1/mock-server/endpoints",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-mock-endpoints", "[{\"id\":\"m1\"}]"),
            ],
            None,
        )
        .await;
        assert_eq!(ok.status, StatusCode::OK);
        assert_eq!(ok.json, json!([{ "id": "m1" }]));
    }

    #[tokio::test]
    async fn escritas_nao_sao_expostas_sem_a_flag() {
        let (state, _fixture) = studios_app().await;
        let auth = [("x-calmon-session", SESSION)];
        for (method, uri, body, expected) in [
            (
                Method::POST,
                "/api/v1/coding/sessions/s1/messages",
                Some(r#"{"content":"x"}"#),
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::DELETE,
                "/api/v1/coding/sessions/s1/messages",
                None,
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::POST,
                "/api/v1/coding/approvals/a1/decide",
                Some(r#"{"action":"approve"}"#),
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/mock-server/endpoints",
                Some(r#"{}"#),
                StatusCode::METHOD_NOT_ALLOWED,
            ),
        ] {
            let response = send(state.clone(), method.clone(), uri, &auth, body).await;
            assert_eq!(response.status, expected, "{method} {uri}");
        }
        // As leituras do mesmo caminho continuam de pé.
        let read = send(
            state,
            Method::GET,
            "/api/v1/coding/sessions/s1/messages",
            &auth,
            None,
        )
        .await;
        assert_eq!(read.status, StatusCode::OK);
        assert_eq!(read.json, json!({ "messages": [] }));
    }

    #[tokio::test]
    async fn escritas_sob_lease_gravam_e_liberam() {
        let (state, fixture) = studios_app().await;
        let (writer, _lease_dir) = studios_writer(fixture.db.path(), 500);
        let state = state.with_studios_writer(writer);
        let auth = [("x-calmon-session", SESSION)];

        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/coding/sessions/s1/messages",
            &auth,
            Some(r#"{"content":"  olá  ","project_id":"p1","tool_calls":[{"id":"t1"}]}"#),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        assert_eq!(created.json["status"], "saved");
        assert_eq!(created.json["message"]["content"], "olá");
        assert_eq!(created.json["message"]["project_id"], "p1");
        assert_eq!(
            created.json["message"]["tool_calls"],
            json!([{ "id": "t1" }])
        );

        let listed = send(
            state.clone(),
            Method::GET,
            "/api/v1/coding/sessions/s1/messages",
            &auth,
            None,
        )
        .await;
        assert_eq!(listed.json["messages"].as_array().unwrap().len(), 1);

        let empty = send(
            state.clone(),
            Method::POST,
            "/api/v1/coding/sessions/s1/messages",
            &auth,
            Some(r#"{"content":"   "}"#),
        )
        .await;
        assert_eq!(empty.status, StatusCode::BAD_REQUEST);
        assert_eq!(empty.json["code"], "api_error");

        let cleared = send(
            state.clone(),
            Method::DELETE,
            "/api/v1/coding/sessions/s1/messages",
            &auth,
            None,
        )
        .await;
        assert_eq!(cleared.json, json!({ "deleted": 1 }));

        let mock = send(
            state.clone(),
            Method::POST,
            "/api/v1/mock-server/endpoints",
            &auth,
            Some(r#"{"path":"api/eco","method":"post","status_code":201}"#),
        )
        .await;
        assert_eq!(mock.status, StatusCode::CREATED);
        assert_eq!(mock.json["path"], "/api/eco");
        assert_eq!(mock.json["method"], "POST");
        let mock_id = mock.json["id"].as_str().unwrap().to_owned();

        let deleted = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/mock-server/endpoints/{mock_id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted.json, json!({ "deleted": true }));

        let approvals = send(
            state.clone(),
            Method::POST,
            "/api/v1/coding/approvals/a1/decide",
            &auth,
            Some(r#"{"action":"approve"}"#),
        )
        .await;
        assert_eq!(approvals.json, json!({ "status": "approved", "id": "a1" }));
    }

    #[tokio::test]
    async fn segundo_escritor_e_recusado_pelo_lease() {
        let (state, fixture) = studios_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "studios",
            fixture.db.path(),
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(150),
        );
        let state = state.with_studios_writer(std::sync::Arc::new(writer));
        let held = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let response = send(
            state,
            Method::POST,
            "/api/v1/mock-server/endpoints",
            &[("x-calmon-session", SESSION)],
            Some(r#"{}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }
}
