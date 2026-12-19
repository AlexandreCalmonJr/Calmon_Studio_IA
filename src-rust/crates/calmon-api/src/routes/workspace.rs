//! Domínio `workspace` (server/routes/workspaceRouter.ts) — Lote E da Fase 4.
//!
//! ## Enumeração das 21 rotas
//!
//! | Rota | Situação | Motivo |
//! |---|---|---|
//! | `GET /workspace/projects` | **migrada** | só lê `workspaceProjects` (header interno) |
//! | `GET /workspace/projects/:id/memory` | **migrada** | só lê `projectMemories` |
//! | `GET /workspace/projects/:id/git-history` | **migrada** | só lê `ideCheckpoints` |
//! | `GET /workspace/projects/:id/preview` | **migrada** | só lê `workspaceProjects`; HTML puro |
//! | `POST /workspace/open-root` | **migrada** | POST sem efeito: resposta estática (web mode) |
//! | `POST /workspace/projects/:id/open-folder` | **migrada** | só lê `workspaceProjects` |
//! | `POST /workspace/projects/:id/open-code` | **migrada** | POST sem efeito: resposta estática |
//! | `GET /ide/workspace` | **migrada** | só lê `ideFiles`/`ideCheckpoints`/`vaultLocked` |
//! | `DELETE /workspace/projects/:id` | **migrada sob flag** | muta projeto/memória e persiste 4 namespaces |
//! | `POST /workspace/projects/:id/memory` | **migrada sob flag** | `unshift` em `projectMemories` + persistência |
//! | `POST /workspace/projects/:id/rollback` | **migrada sob flag** | muta `ideFiles` a partir do checkpoint |
//! | `POST /workspace/projects/:id/dockerize` | **migrada sob flag** | cria/atualiza `Dockerfile` em `ideFiles` |
//! | `POST /workspace/projects/:id/files/write` | **migrada sob flag** | muta `ideFiles`+checkpoints (path guard/vault) |
//! | `POST /workspace/import` | adiada | lê o disco do processo Node (`readdir` do cwd) |
//! | `GET /workspace/projects/:id/file` | adiada | disco + `ideFiles` + Vault Lock; resposta até 200k |
//! | `GET /workspace/projects/:id/export-zip` | adiada | binário (ZIP) gerado por JSZip |
//! | `GET /architecture/analyze` | **migrada** | analisador portado em `control_plane/architecture.rs` (raiz = cwd) |
//! | `POST /ide/propose` | **migrada sob flag** | permissão da matriz + IA opcional no runtime (timeout 5 s) + incidente sob lease `workspace` |
//! | `POST /ide/apply` | adiada | WebSocket + auditoria + extensões permitidas |
//! | `POST /ide/checkpoints/:id/restore` | adiada | WebSocket + auditoria |
//! | `POST /workspace/symbols` | **migrada** | cliente do worker Python (`calmon-services::python_worker`) com confinamento do caminho ao cwd |
//!
//! ## Leitura (sem flag)
//!
//! O estado em memória do Node chega por headers internos injetados pelo proxy
//! (`server.ts`): `X-Calmon-Workspace-Projects`, `X-Calmon-Project-Memories`,
//! `X-Calmon-Ide-Files`, `X-Calmon-Ide-Checkpoints` e `X-Calmon-Vault-Locked`.
//! Header ausente → **503** (o Node é a fonte da verdade); inválido ou acima
//! do teto → **400**. Nada é truncado: estado grande é omitido no proxy e o
//! Axum responde 503 para o Express atender.
//!
//! ## Escrita (Lote E, sob `CALMON_RUST_WRITES=workspace`)
//!
//! Cada escrita roda sob o lease do [`crate::writer::DomainWriter`] com uma
//! conexão gravável de vida curta e `BEGIN IMMEDIATE`; o snapshot de
//! `app_state_snapshots` é a fonte da verdade (sem headers de estado). O proxy
//! do Express não cai no handler Express quando a flag está ligada.
//!
//! Regras de segurança preservadas nas rotas migradas: path guard
//! (`resolveSafeProjectFilePath`), hard-block de segredos/bancos e Vault Lock.
//! A allowlist de extensões (`normalizeSafeIdePath`) permanece exclusiva das
//! rotas adiadas `export-zip`/`ide/apply`, que seguem intactas no Express.

use axum::extract::{Extension, Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use calmon_storage::{WorkspaceError, WorkspaceRepository, WriteProjectFileInput};
use serde_json::{json, Value};

use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, SessionUser,
};
use crate::error::ApiError;
use crate::state::AppState;

/// `serverState.workspaceProjects`.
const WORKSPACE_PROJECTS_HEADER: &str = "x-calmon-workspace-projects";
/// `Array.from(serverState.projectMemories.entries())`.
const PROJECT_MEMORIES_HEADER: &str = "x-calmon-project-memories";
/// `serverState.ideFiles`.
const IDE_FILES_HEADER: &str = "x-calmon-ide-files";
/// `serverState.ideCheckpoints`.
const IDE_CHECKPOINTS_HEADER: &str = "x-calmon-ide-checkpoints";
/// `serverState.vaultLocked` (`"1"`/`"0"`).
const VAULT_LOCKED_HEADER: &str = "x-calmon-vault-locked";

/// Tetos idênticos aos do proxy (abaixo do limite de header HTTP).
pub const MAX_WORKSPACE_PROJECTS_HEADER_BYTES: usize = 8_192;
pub const MAX_PROJECT_MEMORIES_HEADER_BYTES: usize = 12_288;
pub const MAX_IDE_FILES_HEADER_BYTES: usize = 12_288;
pub const MAX_IDE_CHECKPOINTS_HEADER_BYTES: usize = 12_288;

pub fn router(state: AppState) -> Router<AppState> {
    // As 5 escritas só existem com o escritor habilitado
    // (`CALMON_RUST_WRITES` contendo `workspace`).
    let writes_enabled = state.workspace_writer.is_some();

    let memory_route = if writes_enabled {
        get(project_memory).post(add_memory)
    } else {
        get(project_memory)
    };
    let mut routes = Router::new()
        .route("/api/v1/workspace/projects", get(list_projects))
        .route("/api/v1/workspace/projects/{id}/memory", memory_route)
        .route(
            "/api/v1/workspace/projects/{id}/git-history",
            get(git_history),
        )
        .route("/api/v1/workspace/projects/{id}/preview", get(preview))
        .route("/api/v1/workspace/open-root", post(open_root))
        .route("/api/v1/ide/propose", post(ide_propose))
        .route("/api/v1/workspace/symbols", post(workspace_symbols))
        .route("/api/v1/architecture/analyze", get(architecture_analyze))
        .route(
            "/api/v1/workspace/projects/{id}/open-folder",
            post(open_folder),
        )
        .route("/api/v1/workspace/projects/{id}/open-code", post(open_code))
        .route("/api/v1/ide/workspace", get(ide_workspace));
    if writes_enabled {
        routes = routes
            .route("/api/v1/workspace/projects/{id}", axum::routing::delete(delete_project))
            .route(
                "/api/v1/workspace/projects/{id}/files/write",
                post(write_project_file),
            )
            .route(
                "/api/v1/workspace/projects/{id}/rollback",
                post(rollback),
            )
            .route(
                "/api/v1/workspace/projects/{id}/dockerize",
                post(dockerize),
            );
    }

    // Mesma ordem do requireAuth do Express: sessão → CSRF/Origin → senha.
    let routes = routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    Router::new().merge(routes)
}

// ------------------------------------------------------------------ leituras

async fn list_projects(headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let raw = state_header(
        &headers,
        WORKSPACE_PROJECTS_HEADER,
        MAX_WORKSPACE_PROJECTS_HEADER_BYTES,
        "invalid_workspace_projects_header",
    )?;
    Ok(Json(Value::Array(parse_array(
        raw,
        WORKSPACE_PROJECTS_HEADER,
        "invalid_workspace_projects_header",
    )?)))
}

async fn project_memory(
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let raw = state_header(
        &headers,
        PROJECT_MEMORIES_HEADER,
        MAX_PROJECT_MEMORIES_HEADER_BYTES,
        "invalid_project_memories_header",
    )?;
    let entries = parse_array(
        raw,
        PROJECT_MEMORIES_HEADER,
        "invalid_project_memories_header",
    )?;
    for entry in entries {
        if let Value::Array(pair) = entry {
            if pair.first().and_then(Value::as_str) == Some(id.as_str()) {
                if let Some(value) = pair.get(1) {
                    return Ok(Json(value.clone()));
                }
            }
        }
    }
    Ok(Json(Value::Array(Vec::new())))
}

async fn git_history(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let raw = state_header(
        &headers,
        IDE_CHECKPOINTS_HEADER,
        MAX_IDE_CHECKPOINTS_HEADER_BYTES,
        "invalid_ide_checkpoints_header",
    )?;
    let checkpoints = parse_array(raw, IDE_CHECKPOINTS_HEADER, "invalid_ide_checkpoints_header")?;
    let commits: Vec<Value> = checkpoints
        .iter()
        .take(12)
        .map(|checkpoint| {
            let id = checkpoint.get("id").map(js_string).unwrap_or_default();
            let label = checkpoint.get("label").map(js_string).unwrap_or_default();
            let file_path = checkpoint.get("file_path").map(js_string).unwrap_or_default();
            json!({
                "hash": last_utf16_units(&id, 7),
                "message": format!("{label} ({file_path})"),
                "author": checkpoint.get("agent_name").map(js_string).unwrap_or_default(),
                "date": checkpoint.get("created_at").map(js_string).unwrap_or_default(),
            })
        })
        .collect();
    if !commits.is_empty() {
        return Ok(Json(Value::Array(commits)));
    }
    Ok(Json(json!([{
        "hash": "a1b2c3d",
        "message": "feat: Obsidian Studio design system",
        "author": "admin",
        "date": now_iso(&state).await?,
    }])))
}

async fn preview(
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Html<String>, ApiError> {
    let raw = state_header(
        &headers,
        WORKSPACE_PROJECTS_HEADER,
        MAX_WORKSPACE_PROJECTS_HEADER_BYTES,
        "invalid_workspace_projects_header",
    )?;
    let projects = parse_array(raw, WORKSPACE_PROJECTS_HEADER, "invalid_workspace_projects_header")?;
    let title = projects
        .iter()
        .find(|project| matches!(project.get("id"), Some(Value::String(value)) if value == &id))
        .map(|project| project.get("name").map(js_string).unwrap_or_default())
        .unwrap_or_else(|| id.clone());
    let title = sanitize_html(&title);
    Ok(Html(format!(
        "<!doctype html><html lang=\"pt-BR\"><head><meta charset=\"utf-8\"><title>{title}</title></head><body style=\"font-family:sans-serif;padding:24px;background:#0b0d12;color:#f1f5f9\"><h1>{title}</h1><p>Pré-visualização ativa do projeto no Workspace calmon.</p></body></html>"
    )))
}

async fn open_root() -> Json<Value> {
    Json(json!({
        "status": "web_mode",
        "path": ".calmon-brain/workspaces",
        "message": "Ambiente em navegador/servidor: utilize a IDE integrada ou Exportar ZIP para acessar os arquivos.",
    }))
}

async fn open_folder(
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let raw = state_header(
        &headers,
        WORKSPACE_PROJECTS_HEADER,
        MAX_WORKSPACE_PROJECTS_HEADER_BYTES,
        "invalid_workspace_projects_header",
    )?;
    let projects = parse_array(raw, WORKSPACE_PROJECTS_HEADER, "invalid_workspace_projects_header")?;
    let project_path = projects
        .iter()
        .find(|project| matches!(project.get("id"), Some(Value::String(value)) if value == &id))
        .and_then(|project| project.get("path"))
        .filter(|value| js_truthy(value))
        .cloned()
        .unwrap_or_else(|| Value::String(id.clone()));
    Ok(Json(json!({
        "status": "web_mode",
        "project_id": id,
        "path": project_path,
        "message": "Ambiente web ativo: navegue pelos arquivos na IDE ou baixe o pacote ZIP do projeto.",
    })))
}

async fn open_code(Path(id): Path<String>) -> Json<Value> {
    Json(json!({
        "status": "web_mode",
        "project_id": id,
        "message": "Abra o projeto diretamente na aba IDE & Código ou exporte em ZIP para editar no VS Code local.",
    }))
}

async fn ide_workspace(headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let files_raw = state_header(
        &headers,
        IDE_FILES_HEADER,
        MAX_IDE_FILES_HEADER_BYTES,
        "invalid_ide_files_header",
    )?;
    let checkpoints_raw = state_header(
        &headers,
        IDE_CHECKPOINTS_HEADER,
        MAX_IDE_CHECKPOINTS_HEADER_BYTES,
        "invalid_ide_checkpoints_header",
    )?;
    let vault_locked = vault_locked_header(&headers)?;

    let files = parse_array(files_raw, IDE_FILES_HEADER, "invalid_ide_files_header")?;
    let checkpoints = parse_array(
        checkpoints_raw,
        IDE_CHECKPOINTS_HEADER,
        "invalid_ide_checkpoints_header",
    )?;
    Ok(Json(json!({
        "files": files,
        "checkpoints": checkpoints.into_iter().take(25).collect::<Vec<_>>(),
        "vault_locked": vault_locked,
    })))
}

async fn now_iso(state: &AppState) -> Result<String, ApiError> {
    use sqlx::Row;
    let storage = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para workspace.")
    })?;
    let row = storage
        .fetch_optional("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS now", &[])
        .await
        .map_err(|_| ApiError::internal("Falha ao ler o relógio do SQLite."))?;
    row.and_then(|row| row.get::<Option<String>, _>("now"))
        .ok_or_else(|| ApiError::internal("Relógio do SQLite indisponível."))
}

/// `String.prototype.slice(-n)` em unidades UTF-16 (aproximação declarada).
fn last_utf16_units(text: &str, count: usize) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let start = units.len().saturating_sub(count);
    String::from_utf16_lossy(&units[start..])
}

/// `str.replace(/[<>&"]/g, '')`.
fn sanitize_html(text: &str) -> String {
    text.chars()
        .filter(|character| !matches!(character, '<' | '>' | '&' | '"'))
        .collect()
}

// ------------------------------------------------------------------ escrita

/// Erro das rotas de escrita: 400/403/404 do Express saem como
/// `{error:{code,message}}` (`fail`), enquanto lease/SQLite usa o envelope
/// padrão `{detail,error,code}`.
enum WorkspaceRouteError {
    Api(ApiError),
    Fail {
        status: StatusCode,
        code: &'static str,
        message: String,
    },
}

impl From<ApiError> for WorkspaceRouteError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl From<WorkspaceError> for WorkspaceRouteError {
    fn from(value: WorkspaceError) -> Self {
        match value {
            WorkspaceError::NotFound { code, detail } => Self::Fail {
                status: StatusCode::NOT_FOUND,
                code,
                message: detail,
            },
            WorkspaceError::Forbidden { code, detail } => Self::Fail {
                status: StatusCode::FORBIDDEN,
                code,
                message: detail,
            },
            WorkspaceError::Invalid { code, detail } => Self::Fail {
                status: StatusCode::BAD_REQUEST,
                code,
                message: detail,
            },
            WorkspaceError::Storage(err) => Self::Api(ApiError::internal(format!(
                "Falha ao escrever no domínio workspace: {err}"
            ))),
        }
    }
}

impl IntoResponse for WorkspaceRouteError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Fail {
                status,
                code,
                message,
            } => (
                status,
                Json(json!({ "error": { "code": code, "message": message } })),
            )
                .into_response(),
        }
    }
}

fn body_value(body: Option<Json<Value>>) -> Value {
    body.map(|Json(value)| value).unwrap_or(Value::Null)
}

/// Executa uma operação de escrita do repositório de workspace sob lease.
async fn run_workspace_write<T, F>(state: &AppState, op: F) -> Result<T, WorkspaceRouteError>
where
    T: Send + 'static,
    F: FnOnce(&WorkspaceRepository, &str) -> Result<T, WorkspaceError> + Send + 'static,
{
    let writer = state.workspace_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de workspace não configurado (CALMON_RUST_WRITES=workspace).",
        )
    })?;
    let domain = writer.domain();
    let outcome = tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = WorkspaceRepository::writable(db_path)?;
            let now = repo.now_iso()?;
            Ok(op(&repo, &now))
        })
    })
    .await
    .map_err(|err| {
        ApiError::internal(format!("Tarefa de escrita de workspace falhou: {err}"))
    })?;

    match outcome {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => Err(error.into()),
        Err(error) => Err(error.into_api_error(domain).into()),
    }
}

/// `DELETE /workspace/projects/:id` sob lease.
async fn delete_project(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, WorkspaceRouteError> {
    let project_id = id.trim().to_owned();
    let response = run_workspace_write(&state, move |repo, _now| {
        repo.delete_project(&project_id)
    })
    .await?;
    Ok(Json(response))
}

/// `POST /workspace/projects/:id/memory` sob lease (201).
async fn add_memory(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), WorkspaceRouteError> {
    let body = body_value(body);
    let entry = run_workspace_write(&state, move |repo, now| {
        repo.add_memory(&id, &body, now, None)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(entry)))
}

/// `POST /workspace/projects/:id/rollback` sob lease.
async fn rollback(
    State(state): State<AppState>,
    Path(_id): Path<String>,
) -> Result<Json<Value>, WorkspaceRouteError> {
    let response = run_workspace_write(&state, move |repo, now| repo.rollback(now)).await?;
    Ok(Json(response))
}

/// `POST /workspace/projects/:id/dockerize` sob lease.
async fn dockerize(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, WorkspaceRouteError> {
    let project_id = if id.is_empty() {
        "workspace".to_owned()
    } else {
        id
    };
    let response =
        run_workspace_write(&state, move |repo, now| repo.dockerize(&project_id, now)).await?;
    Ok(Json(response))
}

/// `POST /workspace/projects/:id/files/write` sob lease.
async fn write_project_file(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, WorkspaceRouteError> {
    let vault_locked = vault_locked_header(&headers)?;
    let body = body_value(body);
    let raw_path = body
        .get("path")
        .filter(|value| js_truthy(value))
        .map(js_string)
        .unwrap_or_default();
    let file_path = raw_path.trim().to_owned();
    if file_path.is_empty() {
        return Err(WorkspaceRouteError::Fail {
            status: StatusCode::BAD_REQUEST,
            code: "missing_file_path",
            message: "Caminho de arquivo obrigatório.".to_owned(),
        });
    }
    let content = body
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let reason = body
        .get("reason")
        .filter(|value| js_truthy(value))
        .map(js_string)
        .unwrap_or_else(|| format!("Atualização em {file_path}"))
        .trim()
        .to_owned();
    let agent_name = if user.username.is_empty() {
        "workspace".to_owned()
    } else {
        user.username.clone()
    };

    let response = run_workspace_write(&state, move |repo, now| {
        repo.write_project_file(WriteProjectFileInput {
            project_id: &id,
            file_path: &file_path,
            content: &content,
            reason: &reason,
            agent_name: &agent_name,
            vault_locked,
            now,
            checkpoint_id: None,
        })
    })
    .await?;
    Ok(Json(response))
}

// ------------------------------------------------------------- headers

/// Header interno obrigatório: ausente → 503 (o Node é a fonte da verdade);
/// não ASCII ou acima do teto → 400.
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

fn vault_locked_header(headers: &HeaderMap) -> Result<bool, ApiError> {
    let value = headers.get(VAULT_LOCKED_HEADER).ok_or_else(|| {
        ApiError::service_unavailable(format!(
            "Estado indisponível: header interno {VAULT_LOCKED_HEADER} ausente. O Node é a fonte da verdade nesta fase."
        ))
    })?;
    match value.to_str().unwrap_or("") {
        "1" => Ok(true),
        "0" => Ok(false),
        _ => Err(ApiError::bad_request(
            "invalid_vault_locked_header",
            format!("Header {VAULT_LOCKED_HEADER} deve ser \"0\" ou \"1\"."),
        )),
    }
}

fn js_truthy(value: &Value) -> bool {
    calmon_storage::js_truthy(value)
}

fn js_string(value: &Value) -> String {
    calmon_storage::js_string(value)
}

/// `POST /ide/propose`: propõe um Diff para um arquivo da IDE.
///
/// Peças puras em `control_plane/ide_proposal.rs`; aqui ficam a leitura de
/// `ide_files`/`permissions_matrix`, a tentativa de IA opcional (timeout de
/// 5 s), o incidente da Sentinela em caminho protegido e a resposta JSON.
///
/// Diferença declarada: o Vault Lock não é observável no processo Rust, então
/// caminho protegido é tratado como trancado (o Node usa `serverState`).
async fn ide_propose(
    State(state): State<AppState>,
    Extension(_session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Response {
    use crate::control_plane::ide_proposal::{
        build_deterministic_ide_proposal, build_simple_unified_diff,
        evaluate_agent_folder_permission,
    };

    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let string_field = |key: &str| -> String {
        match body.get(key) {
            Some(value) if calmon_storage::js_truthy(value) => {
                calmon_storage::js_string(value)
            }
            _ => String::new(),
        }
    };
    let file_path = string_field("file_path").trim().to_owned();
    let instruction = string_field("instruction").trim().to_owned();
    let agent_role = {
        let raw = string_field("agent_role");
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            "coding_agent".to_owned()
        } else {
            trimmed.to_owned()
        }
    };
    let current_content = body
        .get("current_content")
        .and_then(Value::as_str)
        .map(str::to_owned);
    if file_path.is_empty() || instruction.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "error": "missing_diff_input",
                "detail": "Informe o arquivo e a instrução para gerar o Diff.",
            })),
        )
            .into_response();
    }
    let kill_switch_active = match crate::routes::chat::kill_switch(&headers) {
        Ok(active) => active,
        Err(error) => return error.into_response(),
    };
    let Some(path) = state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
    else {
        return ApiError::service_unavailable("Storage SQLite não configurado para workspace.")
            .into_response();
    };

    let lookup_path = path.clone();
    let lookup_role = agent_role.clone();
    let lookup_file = file_path.clone();
    let snapshots = tokio::task::spawn_blocking(move || {
        let repo = calmon_storage::AgentsRepository::read_only(lookup_path)?;
        let ide_files: Vec<Value> = repo
            .load_namespace(calmon_storage::IDE_FILES_NAMESPACE)?
            .unwrap_or_default();
        let matrix: Vec<Value> = repo
            .load_namespace(calmon_storage::PERMISSIONS_MATRIX_NAMESPACE)?
            .unwrap_or_default();
        let ide_content = ide_files
            .iter()
            .find(|file| {
                file.get("path").and_then(Value::as_str) == Some(lookup_file.as_str())
            })
            .and_then(|file| file.get("content").and_then(Value::as_str))
            .map(str::to_owned);
        let rule = matrix
            .iter()
            .find(|rule| {
                rule.get("agent_role").and_then(Value::as_str) == Some(lookup_role.as_str())
            })
            .cloned()
            .or_else(|| matrix.first().cloned())
            .unwrap_or_else(|| {
                json!({
                    "mode": "ask_approval",
                    "proper_name": "Sistema",
                    "folder_scope": "global",
                    "capabilities": {},
                })
            });
        Ok::<_, calmon_storage::StorageError>((ide_content, rule))
    })
    .await;
    let (ide_content, rule) = match snapshots {
        Ok(Ok(value)) => value,
        Ok(Err(error)) => {
            return ApiError::internal(format!("Falha ao ler o estado da IDE: {error}"))
                .into_response()
        }
        Err(error) => {
            return ApiError::internal(format!("Tarefa do estado da IDE falhou: {error}"))
                .into_response()
        }
    };
    let original = current_content.or(ide_content).unwrap_or_default();
    let decision = evaluate_agent_folder_permission(
        &rule,
        "modify_diff",
        &file_path,
        true,
        kill_switch_active,
    );

    if !decision.allowed {
        if calmon_storage::is_protected_secret_path(&file_path) {
            if let Some(writer) = state.workspace_writer.clone() {
                let incident = json!({
                    "id": format!("inc_{}", hex_suffix(4)),
                    "severity": "critical",
                    "category": "secret_exfiltration",
                    "title": format!("Bloqueio de edição em arquivo protegido ({file_path})"),
                    "description": decision.reason,
                    "source": format!("IDE · {}", rule.get("proper_name").and_then(Value::as_str).unwrap_or("Sistema")),
                    "indicators": ["Vault Lock ativo impediu alteração de segredos"],
                    "status": "open",
                    "created_at": state.gateway.clock().now_iso(),
                });
                let _ = tokio::task::spawn_blocking(move || {
                    writer.with_lease(|db_path| {
                        let repo = calmon_storage::AgentsRepository::writable(db_path)?;
                        let mut incidents: Vec<Value> = repo
                            .load_namespace(calmon_storage::SENTINEL_INCIDENTS_NAMESPACE)?
                            .unwrap_or_default();
                        incidents.insert(0, incident);
                        repo.save_namespace(
                            calmon_storage::SENTINEL_INCIDENTS_NAMESPACE,
                            &Value::Array(incidents),
                        )
                    })
                })
                .await;
            }
        }
        return Json(json!({
            "file_path": file_path,
            "original": original,
            "proposed": original,
            "diff": "",
            "summary": decision.reason,
            "requires_approval": true,
            "blocked_reason": decision.reason,
        }))
        .into_response();
    }

    let now_iso = state.gateway.clock().now_iso();
    let today_pt_br = if now_iso.len() >= 10 {
        format!("{}/{}/{}", &now_iso[8..10], &now_iso[5..7], &now_iso[0..4])
    } else {
        now_iso.clone()
    };
    let fallback = build_deterministic_ide_proposal(&file_path, &original, &instruction, &today_pt_br);
    let mut proposed = fallback.proposed;
    let mut summary = fallback.summary;

    if let Some(runtime) = state.assistant_loop.clone() {
        let prompt = format!(
            "Você é Dante, engenheiro sênior da IDE calmon.\nRetorne APENAS o conteúdo completo atualizado do arquivo \"{file_path}\" em um único bloco de código (sem texto extra fora do bloco).\nInstrução do usuário: {instruction}\n\nConteúdo atual:\n```\n{original}\n```"
        );
        let attempt = tokio::time::timeout(
            std::time::Duration::from_millis(5_000),
            crate::routes::chat::plain_inference(
                &runtime.client,
                &runtime.model,
                "Responda apenas com o código completo atualizado dentro de um bloco ```.",
                &prompt,
            ),
        )
        .await;
        if let Ok(Ok(text)) = attempt {
            if !text.is_empty() {
                if let Some(candidate) = extract_fenced_code(&text) {
                    let candidate = candidate.trim().to_owned();
                    if candidate.len() >= 24 && candidate != original.trim() {
                        proposed = format!("{candidate}\n");
                        summary = format!(
                            "Diff gerado por Dante ({}) para \"{}\".",
                            runtime.model,
                            calmon_storage::js_slice(&instruction, 76)
                        );
                    }
                }
            }
        }
    }

    let diff = build_simple_unified_diff(&file_path, &original, &proposed);
    Json(json!({
        "file_path": file_path,
        "original": original,
        "proposed": proposed,
        "diff": diff,
        "summary": summary,
        "requires_approval": decision.requires_approval,
    }))
    .into_response()
}

/// Primeiro bloco cercado por ``` (`/```[a-zA-Z0-9_-]*\n([\s\S]*?)```/`).
fn extract_fenced_code(text: &str) -> Option<String> {
    static PATTERN: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let pattern = PATTERN.get_or_init(|| {
        regex::Regex::new(r"```[a-zA-Z0-9_-]*\n([\s\S]*?)```")
            .expect("regex de bloco cercado válida")
    });
    pattern
        .captures(text)
        .and_then(|captures| captures.get(1))
        .map(|matched| matched.as_str().to_owned())
}

/// Sufixo hexadecimal aleatório (`crypto.randomBytes(n).toString('hex')`).
fn hex_suffix(bytes: usize) -> String {
    let mut buffer = vec![0_u8; bytes];
    let _ = getrandom::getrandom(&mut buffer);
    buffer.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// `POST /workspace/symbols`: extrai símbolos de código pelo worker Python.
///
/// O caminho do projeto é resolvido contra o cwd e precisa ficar dentro dele
/// (403 fora da raiz). Worker offline responde `{ok:false, worker_online:false,
/// count:0, symbols:[]}`; online devolve o JSON do worker com
/// `worker_online:true`. `max_files` é clampado em 10..2000 (default 300).
async fn workspace_symbols(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Response {
    let body = body.map(|Json(value)| value).unwrap_or(Value::Null);
    let root = match std::env::current_dir() {
        Ok(root) => root,
        Err(error) => {
            return ApiError::internal(format!("Diretório atual indisponível: {error}"))
                .into_response()
        }
    };
    let requested = match body.get("project_path") {
        Some(value) if calmon_storage::js_truthy(value) => calmon_storage::js_string(value),
        _ => root.display().to_string(),
    };
    let requested = requested.trim();
    let resolved = std::path::absolute(root.join(requested))
        .unwrap_or_else(|_| root.join(requested));
    if resolved != root && !resolved.starts_with(&root) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({
                "error": "forbidden_project_path",
                "detail": "Caminho do projeto fora da raiz permitida.",
            })),
        )
            .into_response();
    }
    let max_files = body
        .get("max_files")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && *value != 0.0)
        .unwrap_or(300.0);
    let max_files = max_files.max(10.0).min(2000.0) as i64;
    let config = match state.python_worker.as_deref() {
        Some(config) => config.clone(),
        None => calmon_services::python_worker::PythonWorkerConfig::from_env(),
    };
    let payload = json!({
        "project_path": resolved.to_string_lossy(),
        "max_files": max_files,
    });
    let response = calmon_services::python_worker::call_worker_route(
        &config,
        "/code/symbols",
        "POST",
        Some(&payload),
        Some(4_000),
    )
    .await;
    match response {
        None => Json(json!({
            "ok": false,
            "worker_online": false,
            "count": 0,
            "symbols": [],
        }))
        .into_response(),
        Some(mut value) => {
            if let Some(object) = value.as_object_mut() {
                object.insert("worker_online".to_owned(), Value::Bool(true));
            }
            Json(value).into_response()
        }
    }
}

/// `GET /architecture/analyze`: relatório da arquitetura do projeto no cwd.
async fn architecture_analyze(State(state): State<AppState>) -> Response {
    let analyzed_at = state.gateway.clock().now_iso();
    let root = match std::env::current_dir() {
        Ok(root) => root,
        Err(error) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({
                    "error": "architecture_analysis_failed",
                    "detail": error.to_string(),
                })),
            )
                .into_response()
        }
    };
    let result = tokio::task::spawn_blocking(move || {
        crate::control_plane::architecture::analyze_project_architecture_at(&root, &analyzed_at)
    })
    .await;
    match result {
        Ok(Ok(report)) => Json(serde_json::to_value(report).unwrap_or(Value::Null)).into_response(),
        Ok(Err(detail)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "error": "architecture_analysis_failed",
                "detail": detail,
            })),
        )
            .into_response(),
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "error": "architecture_analysis_failed",
                "detail": error.to_string(),
            })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use crate::auth::test_support::{fixture, Fixture, FixtureBuilder};
    use crate::{build_app, state::AppState};

    const SESSION: &str = "sess-ana";

    #[tokio::test]
    async fn ide_propose_gera_diff_e_bloqueia_por_permissao() {
        let (state, fixture) = workspace_app().await;
        let seed_matrix = |payload: &str| {
            let chat = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
            chat.connection()
                .execute(
                    "INSERT OR REPLACE INTO app_state_snapshots (namespace, payload_json, updated_at)
                     VALUES ('permissions_matrix', ?1, '2026-01-01T00:00:00.000Z')",
                    [payload],
                )
                .unwrap();
        };
        seed_matrix(
            r#"[{"agent_role":"coding_agent","proper_name":"Dante","folder_scope":"projeto","mode":"autonomous","capabilities":{"read":true,"modify_diff":true}}]"#,
        );
        let auth = [("x-calmon-session", SESSION)];

        let proposed = send(
            state.clone(),
            Method::POST,
            "/api/v1/ide/propose",
            &auth,
            Some(
                r#"{"file_path":"src/a.ts","instruction":"adicione log de auditoria","current_content":"const a = 1;"}"#,
            ),
        )
        .await;
        assert_eq!(proposed.status, StatusCode::OK);
        assert!(proposed.json["proposed"]
            .as_str()
            .unwrap()
            .contains("[Dante IDE]"));
        assert!(proposed.json["diff"]
            .as_str()
            .unwrap()
            .starts_with("diff --git a/src/a.ts"));
        assert_eq!(proposed.json["requires_approval"], false);

        seed_matrix(
            r#"[{"agent_role":"coding_agent","proper_name":"Dante","folder_scope":"projeto","mode":"blocked","capabilities":{}}]"#,
        );
        let blocked = send(
            state.clone(),
            Method::POST,
            "/api/v1/ide/propose",
            &auth,
            Some(r#"{"file_path":"src/a.ts","instruction":"x","current_content":"a"}"#),
        )
        .await;
        assert_eq!(blocked.status, StatusCode::OK);
        assert_eq!(
            blocked.json["blocked_reason"],
            "O agente Dante está explicitamente bloqueado na Matriz de Permissões."
        );
        assert_eq!(blocked.json["proposed"], "a");

        let missing = send(
            state,
            Method::POST,
            "/api/v1/ide/propose",
            &auth,
            Some(r#"{"file_path":"src/a.ts"}"#),
        )
        .await;
        assert_eq!(missing.status, StatusCode::BAD_REQUEST);
        assert_eq!(missing.json["error"], "missing_diff_input");
    }

    async fn fake_worker() -> (String, tokio::task::JoinHandle<()>) {
        async fn handler(
            axum::Json(body): axum::Json<serde_json::Value>,
        ) -> axum::Json<serde_json::Value> {
            axum::Json(serde_json::json!({
                "ok": true,
                "count": 1,
                "symbols": ["main"],
                "echo": body["max_files"],
            }))
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .unwrap();
        let address = listener.local_addr().unwrap();
        let app = axum::Router::new().route("/code/symbols", axum::routing::post(handler));
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}"), task)
    }

    #[tokio::test]
    async fn workspace_symbols_chama_o_worker_e_bloqueia_escape() {
        let (state, _fixture) = workspace_app().await;
        let (worker_url, server) = fake_worker().await;
        let state = state.with_python_worker(
            calmon_services::python_worker::PythonWorkerConfig::new(worker_url),
        );
        let response = send(
            state.clone(),
            Method::POST,
            "/api/v1/workspace/symbols",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"max_files":5000}"#),
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["worker_online"], true);
        assert_eq!(response.json["count"], 1);
        assert_eq!(response.json["echo"], 2000);

        let escape = send(
            state,
            Method::POST,
            "/api/v1/workspace/symbols",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"project_path":"../fora"}"#),
        )
        .await;
        assert_eq!(escape.status, StatusCode::FORBIDDEN);
        assert_eq!(escape.json["error"], "forbidden_project_path");
    }

    #[tokio::test]
    async fn architecture_analyze_devolve_o_relatorio() {
        let (state, _fixture) = workspace_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/architecture/analyze",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert!(response.json["totalFiles"].as_i64().unwrap() >= 1);
        assert!(!response.json["rootName"].as_str().unwrap().is_empty());
        assert!(response.json["layers"].is_array());
        assert!(response.json["analyzedAt"].as_str().unwrap().ends_with('Z'));
    }

    const PROJECTS: &str = r#"[{"id":"p1","name":"Projeto <A> & \"B\"","path":"server"},{"id":"p2","name":"Outro"}]"#;
    const MEMORIES: &str = r#"[["p1",[{"id":"m1","texto":"lembrar"}]],["p2",[{"id":"m2"}]]]"#;
    const FILES: &str =
        r#"[{"path":"src/a.ts","language":"typescript","content":"const a = 1;","protected":false}]"#;
    // Header HTTP é ASCII: JSON com não-ASCII escapado (\uXXXX), como o proxy.
    const CHECKPOINTS: &str = r#"[{"id":"chk_1234567","label":"Edi\u00e7\u00e3o","file_path":"src/a.ts","agent_name":"ana","created_at":"2026-01-01T00:00:00.000Z"}]"#;

    struct Response {
        status: StatusCode,
        content_type: Option<String>,
        body: String,
        json: serde_json::Value,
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

    async fn authenticated_app() -> (AppState, Fixture) {
        let fixture = fixture().await;
        let state = AppState::new("4.2.1").with_storage(fixture.db.clone());
        (state, fixture)
    }

    fn read_headers() -> Vec<(&'static str, &'static str)> {
        vec![
            ("x-calmon-session", SESSION),
            ("X-Calmon-Workspace-Projects", PROJECTS),
            ("X-Calmon-Project-Memories", MEMORIES),
            ("X-Calmon-Ide-Files", FILES),
            ("X-Calmon-Ide-Checkpoints", CHECKPOINTS),
            ("X-Calmon-Vault-Locked", "0"),
        ]
    }

    #[tokio::test]
    async fn workspace_sem_sessao_responde_401_mesmo_com_headers_de_estado() {
        // Sem credencial: o middleware responde 401 antes de qualquer header.
        let headers: Vec<(&str, &str)> = read_headers()
            .into_iter()
            .filter(|(name, _)| *name != "x-calmon-session")
            .collect();
        for (method, uri) in [
            (Method::GET, "/api/v1/workspace/projects"),
            (Method::GET, "/api/v1/ide/workspace"),
            (Method::POST, "/api/v1/workspace/open-root"),
        ] {
            let response = send(
                AppState::new("4.2.1"),
                method.clone(),
                uri,
                &headers,
                None,
            )
            .await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none());
        }
    }

    #[tokio::test]
    async fn leituras_migradas_devolvem_o_estado_do_node() {
        let (state, _fixture) = authenticated_app().await;
        let headers = read_headers();

        let projects = send(state.clone(), Method::GET, "/api/v1/workspace/projects", &headers, None).await;
        assert_eq!(projects.status, StatusCode::OK);
        assert_eq!(projects.body, PROJECTS);

        let memory = send(state.clone(), Method::GET, "/api/v1/workspace/projects/p1/memory", &headers, None).await;
        assert_eq!(memory.status, StatusCode::OK);
        assert_eq!(memory.body, r#"[{"id":"m1","texto":"lembrar"}]"#);

        let empty_memory = send(state.clone(), Method::GET, "/api/v1/workspace/projects/zzz/memory", &headers, None).await;
        assert_eq!(empty_memory.body, "[]");

        let history = send(state.clone(), Method::GET, "/api/v1/workspace/projects/p1/git-history", &headers, None).await;
        assert_eq!(history.status, StatusCode::OK);
        assert_eq!(history.json[0]["hash"], "1234567");
        assert_eq!(history.json[0]["message"], "Edição (src/a.ts)");

        let preview = send(state.clone(), Method::GET, "/api/v1/workspace/projects/p1/preview", &headers, None).await;
        assert_eq!(preview.status, StatusCode::OK);
        assert!(preview.content_type.as_deref().unwrap().starts_with("text/html"));
        assert!(preview.body.contains("<title>Projeto A  B</title>"), "{}", preview.body);

        let ide = send(state.clone(), Method::GET, "/api/v1/ide/workspace", &headers, None).await;
        assert_eq!(ide.status, StatusCode::OK);
        assert_eq!(ide.json["files"], serde_json::from_str::<serde_json::Value>(FILES).unwrap());
        assert_eq!(ide.json["vault_locked"], false);

        let root = send(state.clone(), Method::POST, "/api/v1/workspace/open-root", &headers, None).await;
        assert_eq!(root.status, StatusCode::OK);
        assert_eq!(root.json["status"], "web_mode");

        let folder = send(state.clone(), Method::POST, "/api/v1/workspace/projects/p1/open-folder", &headers, None).await;
        assert_eq!(folder.status, StatusCode::OK);
        assert_eq!(folder.json["path"], "server");

        let code = send(state, Method::POST, "/api/v1/workspace/projects/p1/open-code", &headers, None).await;
        assert_eq!(code.status, StatusCode::OK);
        assert_eq!(code.json["project_id"], "p1");
    }

    #[tokio::test]
    async fn headers_invalidos_ausentes_e_acima_do_teto() {
        let (state, _fixture) = authenticated_app().await;
        let auth = ("x-calmon-session", SESSION);

        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects",
            &[auth],
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(missing.json["code"], "service_unavailable");

        let invalid = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects",
            &[auth, ("X-Calmon-Workspace-Projects", "{nao-e-json")],
            None,
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "invalid_workspace_projects_header");

        let oversized = format!(r#"["{}"]"#, "x".repeat(super::MAX_WORKSPACE_PROJECTS_HEADER_BYTES));
        let invalid = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects",
            &[auth, ("X-Calmon-Workspace-Projects", &oversized)],
            None,
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);

        let invalid_vault = send(
            state,
            Method::GET,
            "/api/v1/ide/workspace",
            &[
                auth,
                ("X-Calmon-Ide-Files", "[]"),
                ("X-Calmon-Ide-Checkpoints", "[]"),
                ("X-Calmon-Vault-Locked", "sim"),
            ],
            None,
        )
        .await;
        assert_eq!(invalid_vault.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid_vault.json["code"], "invalid_vault_locked_header");
    }

    #[tokio::test]
    async fn git_history_sem_checkpoints_usa_o_fallback_do_express() {
        let (state, _fixture) = authenticated_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/workspace/projects/p1/git-history",
            &[("x-calmon-session", SESSION), ("X-Calmon-Ide-Checkpoints", "[]")],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json[0]["hash"], "a1b2c3d");
        assert_eq!(response.json[0]["author"], "admin");
    }

    // ------------------------------------------------------------ escrita

    async fn workspace_app() -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        let pool = builder.pool();
        sqlx::query(
            "CREATE TABLE app_state_snapshots (
                namespace TEXT PRIMARY KEY,
                payload_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
        )
        .execute(pool)
        .await
        .unwrap();
        for (namespace, payload) in [
            ("workspace_projects", r#"[{"id":"p1","name":"Projeto"}]"#),
            ("ide_files", "[]"),
            ("ide_checkpoints", "[]"),
            ("project_memories", r#"[["p1",[{"id":"m1"}]]]"#),
        ] {
            sqlx::query(
                "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at) \
                 VALUES (?1, ?2, '2026-01-01T00:00:00.000Z')",
            )
            .bind(namespace)
            .bind(payload)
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

    fn workspace_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "workspace",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }

    #[tokio::test]
    async fn escritas_sob_lease_quando_o_escritor_existe() {
        let (state, fixture) = workspace_app().await;
        let (writer, _lease_dir) = workspace_writer(fixture.db.path(), 500);
        let state = state.with_workspace_writer(writer);
        let auth = [("x-calmon-session", SESSION), ("X-Calmon-Vault-Locked", "0")];

        let memory = send(
            state.clone(),
            Method::POST,
            "/api/v1/workspace/projects/p1/memory",
            &auth,
            Some(r#"{"texto":"nova memória"}"#),
        )
        .await;
        assert_eq!(memory.status, StatusCode::CREATED);
        assert_eq!(memory.json["texto"], "nova memória");
        assert!(memory.json["id"].as_str().unwrap().starts_with("pm_"));

        let written = send(
            state.clone(),
            Method::POST,
            "/api/v1/workspace/projects/p1/files/write",
            &auth,
            Some(r#"{"path":"src/a.ts","content":"const a = 2;","reason":"teste"}"#),
        )
        .await;
        assert_eq!(written.status, StatusCode::OK, "{}", written.body);
        assert_eq!(written.json["status"], "saved");
        assert_eq!(written.json["file"]["content"], "const a = 2;");
        assert_eq!(written.json["checkpoint"]["agent_name"], "ana");

        let docker = send(
            state.clone(),
            Method::POST,
            "/api/v1/workspace/projects/p1/dockerize",
            &auth,
            None,
        )
        .await;
        assert_eq!(docker.status, StatusCode::OK);
        assert_eq!(docker.json["files"][0], "Dockerfile");

        let rolled = send(
            state.clone(),
            Method::POST,
            "/api/v1/workspace/projects/p1/rollback",
            &auth,
            None,
        )
        .await;
        assert_eq!(rolled.status, StatusCode::OK);
        assert_eq!(rolled.json["status"], "rolled_back");

        let deleted = send(
            state.clone(),
            Method::DELETE,
            "/api/v1/workspace/projects/p1",
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted.status, StatusCode::OK);
        assert_eq!(deleted.json, serde_json::json!({"deleted":true,"project_id":"p1"}));

        let missing = send(
            state,
            Method::DELETE,
            "/api/v1/workspace/projects/p1",
            &auth,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.json["error"]["code"], "project_not_found");
    }

    #[tokio::test]
    async fn escrita_de_workspace_sem_sessao_responde_401() {
        let (state, fixture) = workspace_app().await;
        let (writer, _lease_dir) = workspace_writer(fixture.db.path(), 500);
        let state = state.with_workspace_writer(writer);
        let response = send(
            state,
            Method::POST,
            "/api/v1/workspace/projects/p1/memory",
            &[],
            Some("{}"),
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn escrita_de_workspace_com_lease_ocupado_responde_503_writer_busy() {
        let (state, fixture) = workspace_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let coordinator =
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path()));
        let held = coordinator
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let writer = std::sync::Arc::new(crate::writer::DomainWriter::new(
            "workspace",
            fixture.db.path(),
            coordinator,
            std::time::Duration::from_millis(100),
        ));
        let state = state.with_workspace_writer(writer);
        let response = send(
            state,
            Method::POST,
            "/api/v1/workspace/projects/p1/memory",
            &[("x-calmon-session", SESSION)],
            Some("{}"),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }

    /// Sem a flag, as 5 escritas continuam no Express: o Axum não as expõe.
    #[tokio::test]
    async fn dominio_workspace_adiado_nao_e_exposto_no_axum() {
        let (state, _fixture) = authenticated_app().await;
        let deferred: &[(Method, &str, StatusCode)] = &[
            (Method::POST, "/api/v1/workspace/import", StatusCode::NOT_FOUND),
            (Method::GET, "/api/v1/workspace/projects/p1/file?path=x", StatusCode::NOT_FOUND),
            (Method::GET, "/api/v1/workspace/projects/p1/export-zip", StatusCode::NOT_FOUND),
            (Method::POST, "/api/v1/ide/apply", StatusCode::NOT_FOUND),
            (Method::POST, "/api/v1/ide/checkpoints/chk_1/restore", StatusCode::NOT_FOUND),
            (Method::DELETE, "/api/v1/workspace/projects/p1", StatusCode::NOT_FOUND),
            (Method::POST, "/api/v1/workspace/projects/p1/files/write", StatusCode::NOT_FOUND),
            (Method::POST, "/api/v1/workspace/projects/p1/memory", StatusCode::METHOD_NOT_ALLOWED),
            (Method::POST, "/api/v1/workspace/projects/p1/rollback", StatusCode::NOT_FOUND),
            (Method::POST, "/api/v1/workspace/projects/p1/dockerize", StatusCode::NOT_FOUND),
        ];
        for (method, uri, expected) in deferred {
            let response = send(
                state.clone(),
                method.clone(),
                uri,
                &[("x-calmon-session", SESSION)],
                None,
            )
            .await;
            assert_eq!(response.status, *expected, "{method} {uri}");
            if *expected == StatusCode::NOT_FOUND {
                assert_eq!(response.json["code"], "not_found", "{method} {uri}");
            }
        }
    }
}
