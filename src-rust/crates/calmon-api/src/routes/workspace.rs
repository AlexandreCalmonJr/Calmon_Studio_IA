// Domínio `workspace` (server/routes/workspaceRouter.ts) — Lote E da Fase 4.
// ## Enumeração das 21 rotas
// | Rota | Situação | Motivo |
// |---|---|---|
// | `GET /workspace/projects` | **migrada** | só lê `workspaceProjects` (header interno) |
// | `GET /workspace/projects/:id/memory` | **migrada** | só lê `projectMemories` |
// | `GET /workspace/projects/:id/git-history` | **migrada** | só lê `ideCheckpoints` |
// | `GET /workspace/projects/:id/preview` | **migrada** | só lê `workspaceProjects`; HTML puro |
// | `GET /workspace/projects/:id/file` | **migrada** | `ideFiles`/`workspaceProjects`/Vault por header + arquivo do disco |
// | `POST /workspace/open-root` | **migrada** | POST sem efeito: resposta estática (web mode) |
// | `POST /workspace/projects/:id/open-folder` | **migrada** | só lê `workspaceProjects` |
// | `POST /workspace/projects/:id/open-code` | **migrada** | POST sem efeito: resposta estática |
// | `GET /ide/workspace` | **migrada** | só lê `ideFiles`/`ideCheckpoints`/`vaultLocked` |
// | `GET /architecture/analyze` | **migrada** | analisador portado em `control_plane/architecture.rs` (raiz = cwd) |
// | `POST /workspace/symbols` | **migrada** | cliente do worker Python (`calmon-services::python_worker`) com confinamento do caminho ao cwd |
// | `DELETE /workspace/projects/:id` | **migrada sob flag** | muta projeto/memória e persiste 4 namespaces |
// | `POST /workspace/projects/:id/memory` | **migrada sob flag** | `unshift` em `projectMemories` + persistência |
// | `POST /workspace/projects/:id/rollback` | **migrada sob flag** | muta `ideFiles` a partir do checkpoint |
// | `POST /workspace/projects/:id/dockerize` | **migrada sob flag** | cria/atualiza `Dockerfile` em `ideFiles` |
// | `POST /workspace/projects/:id/files/write` | **migrada sob flag** | muta `ideFiles`+checkpoints (path guard/vault) |
// | `POST /workspace/import` | **migrada sob flag** | lista a pasta (disco) e insere o projeto no snapshot |
// | `POST /ide/propose` | **migrada sob flag** | permissão da matriz + IA opcional no runtime (timeout 5 s) + incidente sob lease `workspace` |
// | `POST /ide/apply` | **migrada sob flag** | `ideFiles`+checkpoint + `audit_logs`; evento WS pela ponte (se configurada) |
// | `POST /ide/checkpoints/:id/restore` | **migrada sob flag** | rollback de checkpoint + `audit_logs`; evento WS pela ponte |
// | `GET /workspace/projects/:id/export-zip` | **migrada** | ZIP armazenado gerado por `control_plane/zip.rs` |
// ## Leitura (sem flag)
// O estado em memória do Node chega por headers internos injetados pelo proxy
// (`server.ts`): `X-Calmon-Workspace-Projects`, `X-Calmon-Project-Memories`,
// `X-Calmon-Ide-Files`, `X-Calmon-Ide-Checkpoints` e `X-Calmon-Vault-Locked`.
// Header ausente → **503** (o Node é a fonte da verdade); inválido ou acima
// do teto → **400**. Nada é truncado: estado grande é omitido no proxy e o
// Axum responde 503 para o Express atender.
// `GET /workspace/projects/:id/file` também lê o arquivo do disco do processo
// (mesmo path guard `resolveSafeProjectPath`), cortado em 200 000 unidades
// UTF-16 como o `slice(0, 200_000)` do Node.
// ## Escrita (Lote E, sob `CALMON_RUST_WRITES=workspace`)
// Cada escrita roda sob o lease do [`crate::writer::DomainWriter`] com uma
// conexão gravável de vida curta e `BEGIN IMMEDIATE`; o snapshot de
// `app_state_snapshots` é a fonte da verdade (sem headers de estado). O proxy
// do Express não cai no handler Express quando a flag está ligada.
// `POST /ide/apply` e `POST /ide/checkpoints/:id/restore` gravam a auditoria em
// `audit_logs` (mesmo `recordAuditEntry` do Node) na MESMA transação da
// mutação. O `broadcastRealtimeEvent` do Express vira uma entrega best-effort
// no hub do WebSocket nativo (`CALMON_RUST_WS=1`) ou, sem ele, um POST à
// ponte [`crate::event_bridge`] do endpoint interno do Express.
// Regras de segurança preservadas nas rotas migradas: path guard
// (`resolveSafeProjectFilePath`), hard-block de segredos/bancos, Vault Lock e
// allowlist de extensões (`normalizeSafeIdePath`, usada por `ide/apply`).
// `GET /workspace/projects/:id/export-zip` é servido pelo Axum (ZIP armazenado).
use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, SessionUser,
};
use crate::error::ApiError;
use crate::state::AppState;
use axum::extract::{Extension, Path, RawQuery, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use calmon_storage::{
    WorkspaceError, WorkspaceRepository, WriteProjectFileInput, IDE_CHECKPOINTS_NAMESPACE,
    IDE_FILES_NAMESPACE, MAX_PERSISTED_CHECKPOINTS, PROJECT_MEMORIES_NAMESPACE,
    WORKSPACE_PROJECTS_NAMESPACE,
};
use serde_json::{json, Value};
use std::path::PathBuf;
// `serverState.workspaceProjects`.
const WORKSPACE_PROJECTS_HEADER: &str = "x-calmon-workspace-projects";
// `Array.from(serverState.projectMemories.entries())`.
const PROJECT_MEMORIES_HEADER: &str = "x-calmon-project-memories";
// `serverState.ideFiles`.
const IDE_FILES_HEADER: &str = "x-calmon-ide-files";
// `serverState.ideCheckpoints`.
const IDE_CHECKPOINTS_HEADER: &str = "x-calmon-ide-checkpoints";
// `serverState.vaultLocked` (`"1"`/`"0"`).
const VAULT_LOCKED_HEADER: &str = "x-calmon-vault-locked";
// Tetos idênticos aos do proxy (abaixo do limite de header HTTP).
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
        .route("/api/v1/workspace/projects/{id}/file", get(project_file))
        .route("/api/v1/workspace/open-root", post(open_root))
        .route(
            "/api/v1/workspace/projects/{id}/export-zip",
            get(export_zip),
        )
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
            .route(
                "/api/v1/workspace/projects/{id}",
                axum::routing::delete(delete_project),
            )
            .route("/api/v1/workspace/import", post(import_project))
            .route("/api/v1/ide/apply", post(ide_apply))
            .route("/api/v1/ide/checkpoints/{id}/restore", post(ide_restore))
            .route(
                "/api/v1/workspace/projects/{id}/files/write",
                post(write_project_file),
            )
            .route("/api/v1/workspace/projects/{id}/rollback", post(rollback))
            .route("/api/v1/workspace/projects/{id}/dockerize", post(dockerize));
    }
    // Mesma ordem do requireAuth do Express: sessão → CSRF/Origin → senha.
    let routes = routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));
    Router::new().merge(routes)
}
// ------------------------------------------------------------------ leituras
async fn list_projects(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let projects = match headers.get(WORKSPACE_PROJECTS_HEADER) {
        Some(_) => {
            let raw = state_header(
                &headers,
                WORKSPACE_PROJECTS_HEADER,
                MAX_WORKSPACE_PROJECTS_HEADER_BYTES,
                "invalid_workspace_projects_header",
            )?;
            parse_array(
                raw,
                WORKSPACE_PROJECTS_HEADER,
                "invalid_workspace_projects_header",
            )?
        }
        None => load_workspace_projects_from_storage(&state).await?,
    };
    Ok(Json(Value::Array(projects)))
}
async fn project_memory(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let entries = match headers.get(PROJECT_MEMORIES_HEADER) {
        Some(_) => {
            let raw = state_header(
                &headers,
                PROJECT_MEMORIES_HEADER,
                MAX_PROJECT_MEMORIES_HEADER_BYTES,
                "invalid_project_memories_header",
            )?;
            parse_array(
                raw,
                PROJECT_MEMORIES_HEADER,
                "invalid_project_memories_header",
            )?
        }
        None => load_project_memories_from_storage(&state).await?,
    };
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
    let checkpoints = match headers.get(IDE_CHECKPOINTS_HEADER) {
        Some(_) => {
            let raw = state_header(
                &headers,
                IDE_CHECKPOINTS_HEADER,
                MAX_IDE_CHECKPOINTS_HEADER_BYTES,
                "invalid_ide_checkpoints_header",
            )?;
            parse_array(
                raw,
                IDE_CHECKPOINTS_HEADER,
                "invalid_ide_checkpoints_header",
            )?
        }
        None => load_workspace_checkpoints_from_storage(&state).await?,
    };
    let commits: Vec<Value> = checkpoints
        .iter()
        .take(12)
        .map(|checkpoint| {
            let id = checkpoint.get("id").map(js_string).unwrap_or_default();
            let label = checkpoint.get("label").map(js_string).unwrap_or_default();
            let file_path = checkpoint
                .get("file_path")
                .map(js_string)
                .unwrap_or_default();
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
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Html<String>, ApiError> {
    let projects = match headers.get(WORKSPACE_PROJECTS_HEADER) {
        Some(_) => {
            let raw = state_header(
                &headers,
                WORKSPACE_PROJECTS_HEADER,
                MAX_WORKSPACE_PROJECTS_HEADER_BYTES,
                "invalid_workspace_projects_header",
            )?;
            parse_array(
                raw,
                WORKSPACE_PROJECTS_HEADER,
                "invalid_workspace_projects_header",
            )?
        }
        None => load_workspace_projects_from_storage(&state).await?,
    };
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
// Lê `workspace_projects` do snapshot SQLite (usado quando o header interno do
// proxy não está presente, ex.: topologia frontdoor).
async fn load_workspace_projects_from_storage(state: &AppState) -> Result<Vec<Value>, ApiError> {
    let storage = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para workspace.")
    })?;
    let path = storage.path().to_path_buf();
    tokio::task::spawn_blocking(
        move || -> Result<Vec<Value>, calmon_storage::StorageError> {
            let repo = WorkspaceRepository::read_only(path)?;
            repo.load_projects()
        },
    )
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura de workspace falhou: {err}")))?
    .map_err(|err| ApiError::internal(format!("Falha ao ler os projetos do workspace: {err}")))
}
async fn load_project_memories_from_storage(state: &AppState) -> Result<Vec<Value>, ApiError> {
    let storage = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para memórias do workspace.")
    })?;
    let path = storage.path().to_path_buf();
    tokio::task::spawn_blocking(
        move || -> Result<Vec<Value>, calmon_storage::StorageError> {
            let repo = WorkspaceRepository::read_only(path)?;
            Ok(repo
                .load_memories()?
                .into_iter()
                .map(|(key, value)| json!([key, value]))
                .collect())
        },
    )
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura de memórias falhou: {err}")))?
    .map_err(|err| ApiError::internal(format!("Falha ao ler memórias do workspace: {err}")))
}

async fn load_workspace_checkpoints_from_storage(state: &AppState) -> Result<Vec<Value>, ApiError> {
    let storage = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable(
            "Storage SQLite não configurado para checkpoints do workspace.",
        )
    })?;
    let path = storage.path().to_path_buf();
    tokio::task::spawn_blocking(
        move || -> Result<Vec<Value>, calmon_storage::StorageError> {
            let repo = WorkspaceRepository::read_only(path)?;
            repo.load_checkpoints()
        },
    )
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura de checkpoints falhou: {err}")))?
    .map_err(|err| ApiError::internal(format!("Falha ao ler checkpoints do workspace: {err}")))
}

async fn load_workspace_ide_files_from_storage(state: &AppState) -> Result<Vec<Value>, ApiError> {
    let storage = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para arquivos da IDE.")
    })?;
    let path = storage.path().to_path_buf();
    tokio::task::spawn_blocking(
        move || -> Result<Vec<Value>, calmon_storage::StorageError> {
            let repo = WorkspaceRepository::read_only(path)?;
            repo.load_ide_files()
        },
    )
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura dos arquivos IDE falhou: {err}")))?
    .map_err(|err| ApiError::internal(format!("Falha ao ler arquivos IDE: {err}")))
}

async fn open_folder(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let projects = match headers.get(WORKSPACE_PROJECTS_HEADER) {
        Some(_) => {
            let raw = state_header(
                &headers,
                WORKSPACE_PROJECTS_HEADER,
                MAX_WORKSPACE_PROJECTS_HEADER_BYTES,
                "invalid_workspace_projects_header",
            )?;
            parse_array(
                raw,
                WORKSPACE_PROJECTS_HEADER,
                "invalid_workspace_projects_header",
            )?
        }
        None => load_workspace_projects_from_storage(&state).await?,
    };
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
async fn ide_workspace(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let files = match headers.get(IDE_FILES_HEADER) {
        Some(_) => {
            let raw = state_header(
                &headers,
                IDE_FILES_HEADER,
                MAX_IDE_FILES_HEADER_BYTES,
                "invalid_ide_files_header",
            )?;
            parse_array(raw, IDE_FILES_HEADER, "invalid_ide_files_header")?
        }
        None => load_workspace_ide_files_from_storage(&state).await?,
    };
    let checkpoints = match headers.get(IDE_CHECKPOINTS_HEADER) {
        Some(_) => {
            let raw = state_header(
                &headers,
                IDE_CHECKPOINTS_HEADER,
                MAX_IDE_CHECKPOINTS_HEADER_BYTES,
                "invalid_ide_checkpoints_header",
            )?;
            parse_array(
                raw,
                IDE_CHECKPOINTS_HEADER,
                "invalid_ide_checkpoints_header",
            )?
        }
        None => load_workspace_checkpoints_from_storage(&state).await?,
    };
    let vault_locked = vault_locked_value(&state, &headers).await?;
    Ok(Json(json!({
        "files": files,
        "checkpoints": checkpoints.into_iter().take(25).collect::<Vec<_>>(),
        "vault_locked": vault_locked,
    })))
}
// `GET /workspace/projects/:id/file`: `ideFiles` (header) vence o disco;
// sem correspondência, resolve o caminho dentro da pasta do projeto e lê o
// arquivo cortado em 200 000 unidades UTF-16 (`slice(0, 200_000)` do Node).
async fn project_file(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    RawQuery(query): RawQuery,
) -> Result<Json<Value>, WorkspaceRouteError> {
    let file_path = query_path_value(query.as_deref()).trim().to_owned();
    if file_path.is_empty() {
        return Err(fail_error(
            StatusCode::BAD_REQUEST,
            "missing_file_path",
            "Informe o parâmetro path do arquivo.",
        ));
    }
    if calmon_storage::is_hard_blocked_workspace_path(&file_path) {
        return Err(fail_error(
            StatusCode::FORBIDDEN,
            "protected_file",
            "Acesso a segredos e bancos de dados é bloqueado nesta rota.",
        ));
    }
    // No runtime nativo, o mapa transitório do Express não existe: a leitura
    // segue diretamente para o filesystem do projeto após validar o caminho.
    let files = match headers.get(IDE_FILES_HEADER) {
        Some(_) => {
            let raw = state_header(
                &headers,
                IDE_FILES_HEADER,
                MAX_IDE_FILES_HEADER_BYTES,
                "invalid_ide_files_header",
            )?;
            parse_array(raw, IDE_FILES_HEADER, "invalid_ide_files_header")?
        }
        None => Vec::new(),
    };
    if let Some(file) = files.iter().find(|file| {
        matches!(file.get("path"), Some(Value::String(path)) if path == &file_path)
            && file.get("project_id").and_then(Value::as_str) == Some(id.as_str())
    }) {
        // `res.json({path, content, source})`: chave com valor `undefined` é omitida.
        let mut body = serde_json::Map::new();
        body.insert(
            "path".to_owned(),
            file.get("path").cloned().unwrap_or(Value::Null),
        );
        if let Some(content) = file.get("content") {
            body.insert("content".to_owned(), content.clone());
        }
        body.insert("source".to_owned(), Value::String("ide_store".to_owned()));
        return Ok(Json(Value::Object(body)));
    }
    let projects = match headers.get(WORKSPACE_PROJECTS_HEADER) {
        Some(_) => {
            let raw = state_header(
                &headers,
                WORKSPACE_PROJECTS_HEADER,
                MAX_WORKSPACE_PROJECTS_HEADER_BYTES,
                "invalid_workspace_projects_header",
            )?;
            parse_array(
                raw,
                WORKSPACE_PROJECTS_HEADER,
                "invalid_workspace_projects_header",
            )?
        }
        None => load_workspace_projects_from_storage(&state).await?,
    };
    let project_path = projects
        .iter()
        .find(|project| {
            project
                .get("id")
                .map(|value| js_string(value) == id)
                .unwrap_or(false)
        })
        .and_then(|project| project.get("path"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let base_dir = if !project_path.is_empty() && std::path::Path::new(&project_path).exists() {
        PathBuf::from(&project_path)
    } else {
        std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
    };
    let target = project_relative_file_path(&project_path, &file_path);
    let resolved =
        calmon_storage::resolve_safe_project_path(&base_dir, &target).map_err(|message| {
            fail_error(StatusCode::BAD_REQUEST, "path_outside_workspace", message)
        })?;
    if calmon_storage::is_protected_secret_path(&file_path)
        && vault_locked_value(&state, &headers).await?
    {
        return Err(fail_error(
            StatusCode::FORBIDDEN,
            "vault_locked",
            "Vault Lock ativo: arquivo sensível protegido.",
        ));
    }
    if !std::fs::metadata(&resolved)
        .map(|metadata| metadata.is_file())
        .unwrap_or(false)
    {
        return Err(fail_error(
            StatusCode::NOT_FOUND,
            "file_not_found",
            format!("Arquivo \"{file_path}\" não encontrado."),
        ));
    }
    let bytes = std::fs::read(&resolved).map_err(|error| {
        ApiError::internal(format!("Falha ao ler o arquivo do workspace: {error}"))
    })?;
    // `readFileSync(..., 'utf8')` substitui UTF-8 inválido por U+FFFD.
    let content = calmon_storage::js_slice(&String::from_utf8_lossy(&bytes), 200_000);
    Ok(Json(json!({
        "path": file_path,
        "content": content,
        "source": "workspace_fs",
    })))
}
// `req.query.path` do Express (qs): valores repetidos viram array e o
// `String(...)` da rota junta com vírgula; `+` decodifica como espaço.
fn query_path_value(raw: Option<&str>) -> String {
    let Some(raw) = raw else {
        return String::new();
    };
    let mut values: Vec<String> = Vec::new();
    for pair in raw.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        if form_decode(key) == "path" {
            values.push(form_decode(value));
        }
    }
    values.join(",")
}
// `decodeURIComponent` com `+` como espaço (form do `qs`): percentual
// malformado permanece literal e bytes inválidos viram U+FFFD.
fn form_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        match bytes[index] {
            b'+' => {
                out.push(b' ');
                index += 1;
            }
            b'%' => {
                let decoded = bytes
                    .get(index + 1)
                    .copied()
                    .and_then(hex_value)
                    .zip(bytes.get(index + 2).copied().and_then(hex_value));
                match decoded {
                    Some((high, low)) => {
                        out.push((high << 4) | low);
                        index += 3;
                    }
                    None => {
                        out.push(b'%');
                        index += 1;
                    }
                }
            }
            byte => {
                out.push(byte);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}
fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}
// `projectRelativeFilePath`: o import grava `files` prefixados com a pasta do
// projeto, então o prefixo é removido antes de resolver no disco.
fn project_relative_file_path(project_path: &str, file_path: &str) -> String {
    let base = project_path.replace('\\', "/");
    let base = base.trim_end_matches('/');
    let target = file_path.replace('\\', "/");
    if !base.is_empty() && base != "." && base != "/" && target.starts_with(&format!("{base}/")) {
        // `target.slice(base.length + 1)`: o prefixo é o mesmo texto, então o
        // índice em bytes coincide com o de unidades UTF-16.
        return target[base.len() + 1..].to_owned();
    }
    file_path.to_owned()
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
// `String.prototype.slice(-n)` em unidades UTF-16 (aproximação declarada).
fn last_utf16_units(text: &str, count: usize) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let start = units.len().saturating_sub(count);
    String::from_utf16_lossy(&units[start..])
}
// `str.replace(/[<>&"]/g, '')`.
fn sanitize_html(text: &str) -> String {
    text.chars()
        .filter(|character| !matches!(character, '<' | '>' | '&' | '"'))
        .collect()
}
// ------------------------------------------------------------------ escrita
// Erro das rotas de escrita: 400/403/404 do Express saem como
// `{error:{code,message}}` (`fail`), enquanto lease/SQLite usa o envelope
// padrão `{detail,error,code}`.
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
// Executa uma operação de escrita do repositório de workspace sob lease.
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
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de workspace falhou: {err}")))?;
    match outcome {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => Err(error.into()),
        Err(error) => Err(error.into_api_error(domain).into()),
    }
}
// `DELETE /workspace/projects/:id` sob lease.
async fn delete_project(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, WorkspaceRouteError> {
    let project_id = id.trim().to_owned();
    let response =
        run_workspace_write(&state, move |repo, _now| repo.delete_project(&project_id)).await?;
    Ok(Json(response))
}
// `POST /workspace/projects/:id/memory` sob lease (201).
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
// `POST /workspace/projects/:id/rollback` sob lease.
async fn rollback(
    State(state): State<AppState>,
    Path(_id): Path<String>,
) -> Result<Json<Value>, WorkspaceRouteError> {
    let response = run_workspace_write(&state, move |repo, now| repo.rollback(now)).await?;
    Ok(Json(response))
}
// `POST /workspace/projects/:id/dockerize` sob lease.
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
// `POST /workspace/projects/:id/files/write` sob lease.
async fn write_project_file(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, WorkspaceRouteError> {
    let vault_locked = vault_locked_value(&state, &headers).await?;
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
// ------------------------------------------------- escritas adicionais
fn fail_error(
    status: StatusCode,
    code: &'static str,
    message: impl Into<String>,
) -> WorkspaceRouteError {
    WorkspaceRouteError::Fail {
        status,
        code,
        message: message.into(),
    }
}
// `BEGIN IMMEDIATE` … `COMMIT`, com `ROLLBACK` quando a operação falha (a
// conexão também desfaz a transação aberta no `Drop`).
fn in_immediate_tx<T>(
    repo: &WorkspaceRepository,
    op: impl FnOnce() -> Result<T, WorkspaceError>,
) -> Result<T, WorkspaceError> {
    repo.connection().execute_batch("BEGIN IMMEDIATE")?;
    match op() {
        Ok(value) => {
            repo.connection().execute_batch("COMMIT")?;
            Ok(value)
        }
        Err(error) => {
            let _ = repo.connection().execute_batch("ROLLBACK");
            Err(error)
        }
    }
}
// `saveStateNamespace` (`maintenanceRepo.ts`): upsert do snapshot na
// conexão do lease (mesma SQL do `calmon-storage`).
const SAVE_STATE_SQL: &str = "INSERT INTO app_state_snapshots \
     (namespace, payload_json, updated_at) VALUES (?1, ?2, ?3) \
     ON CONFLICT(namespace) DO UPDATE SET \
     payload_json = excluded.payload_json, updated_at = excluded.updated_at";
// `appendAuditLog` do store (`sqliteBrainStore.ts`).
const INSERT_AUDIT_LOG_SQL: &str = "INSERT INTO audit_logs \
     (id, action, actor, resource, detail, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)";
fn save_workspace_namespace(
    repo: &WorkspaceRepository,
    namespace: &str,
    payload: &Value,
    now: &str,
) -> Result<(), WorkspaceError> {
    let raw = serde_json::to_string(payload)
        .map_err(|error| WorkspaceError::Storage(calmon_storage::StorageError::Json(error)))?;
    repo.connection()
        .prepare_cached(SAVE_STATE_SQL)?
        .execute((namespace, raw, now))?;
    Ok(())
}
// `persistWorkspace`: os quatro namespaces com checkpoints cortados em 60.
fn persist_workspace_state(
    repo: &WorkspaceRepository,
    projects: &[Value],
    files: &[Value],
    checkpoints: &[Value],
    memories: &[(String, Value)],
    now: &str,
) -> Result<(), WorkspaceError> {
    save_workspace_namespace(
        repo,
        WORKSPACE_PROJECTS_NAMESPACE,
        &Value::Array(projects.to_vec()),
        now,
    )?;
    save_workspace_namespace(
        repo,
        IDE_FILES_NAMESPACE,
        &Value::Array(files.to_vec()),
        now,
    )?;
    let trimmed: Vec<Value> = checkpoints
        .iter()
        .take(MAX_PERSISTED_CHECKPOINTS)
        .cloned()
        .collect();
    save_workspace_namespace(repo, IDE_CHECKPOINTS_NAMESPACE, &Value::Array(trimmed), now)?;
    let entries: Vec<Value> = memories
        .iter()
        .map(|(key, value)| Value::Array(vec![Value::String(key.clone()), value.clone()]))
        .collect();
    save_workspace_namespace(
        repo,
        PROJECT_MEMORIES_NAMESPACE,
        &Value::Array(entries),
        now,
    )?;
    Ok(())
}
// `recordAuditEntry(entry, store)` → `appendAuditLog`: id
// `aud_<ms base36>_<16 hex>` e ator vazio vira `system`.
fn append_workspace_audit(
    repo: &WorkspaceRepository,
    action: &str,
    actor: &str,
    resource: &str,
    detail: &str,
    now: &str,
) -> Result<(), WorkspaceError> {
    let id = format!("aud_{}_{}", base36(epoch_millis()), hex_suffix(8));
    let actor = if actor.is_empty() { "system" } else { actor };
    repo.connection().execute(
        INSERT_AUDIT_LOG_SQL,
        (id, action, actor, resource, detail, now),
    )?;
    Ok(())
}
// `Date.now()`.
fn epoch_millis() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}
// `Number.prototype.toString(36)`.
fn base36(mut value: u128) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if value == 0 {
        return "0".to_owned();
    }
    let mut digits = Vec::new();
    while value > 0 {
        digits.push(DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    digits.reverse();
    String::from_utf8(digits).expect("base36 é ASCII")
}
// `POST /workspace/import` sob lease: lista até 40 entradas da pasta (disco),
// cria o projeto e persiste os quatro namespaces (201).
///
// Diferença declarada: a ordem de `readdir` é a do sistema de arquivos (como
// no Node), então a lista de arquivos pode variar entre execuções.
async fn import_project(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), WorkspaceRouteError> {
    let body = body_value(body);
    let raw_folder = body
        .get("folder_path")
        .filter(|value| js_truthy(value))
        .map(js_string)
        .unwrap_or_default();
    let raw_folder = raw_folder.trim().to_owned();
    if raw_folder.is_empty() {
        return Err(fail_error(
            StatusCode::BAD_REQUEST,
            "missing_folder_path",
            "Informe o caminho relativo da pasta do projeto.",
        ));
    }
    let root = std::env::current_dir()
        .map_err(|error| ApiError::internal(format!("Diretório atual indisponível: {error}")))?;
    let resolved_dir = calmon_storage::resolve_safe_project_path(&root, &raw_folder)
        .map_err(|message| fail_error(StatusCode::BAD_REQUEST, "invalid_folder_path", message))?;
    if !std::fs::metadata(&resolved_dir)
        .map(|metadata| metadata.is_dir())
        .unwrap_or(false)
    {
        return Err(fail_error(
            StatusCode::NOT_FOUND,
            "folder_not_found",
            "Pasta não encontrada no diretório de trabalho.",
        ));
    }
    let entries = std::fs::read_dir(&resolved_dir).map_err(|error| {
        ApiError::internal(format!("Falha ao listar a pasta do projeto: {error}"))
    })?;
    let mut detected: Vec<String> = Vec::new();
    for entry in entries.take(40) {
        let entry = entry.map_err(|error| {
            ApiError::internal(format!("Falha ao listar a pasta do projeto: {error}"))
        })?;
        let file_type = entry.file_type().map_err(|error| {
            ApiError::internal(format!("Falha ao inspecionar a pasta do projeto: {error}"))
        })?;
        if file_type.is_file() {
            detected.push(entry.file_name().to_string_lossy().into_owned());
        }
    }
    let prefix = raw_folder.trim_end_matches('/');
    let files: Vec<Value> = detected
        .iter()
        .map(|name| Value::String(format!("{prefix}/{name}")))
        .collect();
    let project_name = {
        let raw = body
            .get("name")
            .filter(|value| js_truthy(value))
            .map(js_string)
            .unwrap_or_else(|| {
                resolved_dir
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default()
            });
        calmon_storage::js_slice(raw.trim(), 80)
    };
    let id = format!(
        "proj_{}_{}",
        calmon_storage::js_slice(&project_slug(&project_name), 28),
        base36(epoch_millis())
    );
    let file_count = files.len();
    let response = run_workspace_write(&state, move |repo, now| {
        in_immediate_tx(repo, || {
            let mut projects = repo.load_projects()?;
            let files_snapshot = repo.load_ide_files()?;
            let checkpoints = repo.load_checkpoints()?;
            let memories = repo.load_memories()?;
            let created = json!({
                "id": id,
                "name": project_name,
                "description": format!(
                    "Projeto importado de {raw_folder} ({file_count} arquivos detectados)."
                ),
                "path": raw_folder,
                "files": files,
                "created_at": now,
            });
            projects.insert(0, created.clone());
            persist_workspace_state(
                repo,
                &projects,
                &files_snapshot,
                &checkpoints,
                &memories,
                now,
            )?;
            Ok(created)
        })
    })
    .await?;
    Ok((StatusCode::CREATED, Json(response)))
}
// `toLowerCase().replace(/[^a-z0-9]+/g, '_')` do id do projeto importado.
fn project_slug(name: &str) -> String {
    let lowered = name.to_lowercase();
    let mut out = String::new();
    let mut in_gap = false;
    for character in lowered.chars() {
        if character.is_ascii_lowercase() || character.is_ascii_digit() {
            out.push(character);
            in_gap = false;
        } else if !in_gap {
            out.push('_');
            in_gap = true;
        }
    }
    out
}
// `normalizeSafeIdePath`: path guard contra o cwd + allowlist de extensões.
fn normalize_safe_ide_path(raw_path: &str) -> Result<String, String> {
    let root = std::env::current_dir()
        .map_err(|_| "Diretório atual do projeto indisponível.".to_owned())?;
    let resolved = calmon_storage::resolve_safe_project_path(&root, raw_path)?;
    let relative = resolved
        .strip_prefix(&root)
        .map_err(|_| "Caminho fora da raiz do projeto.".to_owned())?;
    let rel = relative.to_string_lossy().replace('\\', "/");
    if rel.is_empty() || rel.starts_with("..") || std::path::Path::new(&rel).is_absolute() {
        return Err("Caminho fora da raiz do projeto.".to_owned());
    }
    let base = rel.rsplit('/').next().unwrap_or("");
    let extension = js_extname(base).to_lowercase();
    if base != "Dockerfile" && !calmon_storage::ALLOWED_IDE_EXTENSIONS.contains(&extension.as_str())
    {
        let shown = if extension.is_empty() {
            "(sem extensão)".to_owned()
        } else {
            extension
        };
        return Err(format!("Extensão de arquivo não permitida na IDE: {shown}"));
    }
    Ok(rel)
}
// `path.extname` (último ponto fora da posição 0: `.env` → `""`,
// `..a` → `.a`, `a.` → `.`).
fn js_extname(base: &str) -> String {
    match base.rfind('.') {
        None | Some(0) => String::new(),
        Some(index) => base[index..].to_owned(),
    }
}
// Emite um evento WS pelo destino do processo: hub nativo do Axum
// (`CALMON_RUST_WS=1`) ou ponte Axum → Express.
///
// Best-effort, como o `broadcastRealtimeEvent` do Node (que não falha a
// rota); sem destino o evento é descartado.
async fn emit_realtime(state: &AppState, event_type: &str, payload: Value) {
    let _ = state
        .emit_realtime(crate::event_bridge::RealtimeEvent::broadcast(
            event_type, payload,
        ))
        .await;
}
// `POST /ide/apply` sob lease: valida o caminho (allowlist), grava arquivo e
// checkpoint em `ide_files`/`ide_checkpoints`, audita e persiste.
async fn ide_apply(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, WorkspaceRouteError> {
    let body = body_value(body);
    let raw_file_path = body
        .get("file_path")
        .filter(|value| js_truthy(value))
        .map(js_string)
        .unwrap_or_default();
    let raw_file_path = raw_file_path.trim().to_owned();
    let content = body
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let agent_name = body
        .get("agent_name")
        .filter(|value| js_truthy(value))
        .map(js_string)
        .unwrap_or_else(|| "Dante (IDE)".to_owned())
        .trim()
        .to_owned();
    if raw_file_path.is_empty() {
        return Err(fail_error(
            StatusCode::BAD_REQUEST,
            "missing_file_path",
            "Caminho de arquivo obrigatório.",
        ));
    }
    let file_path = normalize_safe_ide_path(&raw_file_path)
        .map_err(|message| fail_error(StatusCode::BAD_REQUEST, "invalid_file_path", message))?;
    let label = body
        .get("label")
        .filter(|value| js_truthy(value))
        .map(js_string)
        .unwrap_or_else(|| format!("Alteração aplicada em {file_path}"))
        .trim()
        .to_owned();
    let kill_switch_active = match crate::routes::chat::kill_switch(&headers) {
        Ok(active) => active,
        Err(_) => {
            return Err(WorkspaceRouteError::Api(ApiError::bad_request(
                "invalid_kill_switch_header",
                "Header X-Calmon-Kill-Switch deve ser \"1\" ou \"0\".",
            )))
        }
    };
    if kill_switch_active {
        return Err(fail_error(
            StatusCode::FORBIDDEN,
            "kill_switch_active",
            "Kill Switch Global ativo: alterações de código estão bloqueadas.",
        ));
    }
    if calmon_storage::is_hard_blocked_workspace_path(&file_path) {
        return Err(fail_error(
            StatusCode::FORBIDDEN,
            "protected_file",
            "Edição de segredos e bancos de dados é bloqueada nesta rota.",
        ));
    }
    if calmon_storage::is_protected_secret_path(&file_path)
        && vault_locked_value(&state, &headers).await?
    {
        return Err(fail_error(
            StatusCode::FORBIDDEN,
            "vault_locked",
            "Vault Lock ativo: desbloqueie o cofre com PIN antes de editar arquivos protegidos.",
        ));
    }
    let actor = if user.username.is_empty() {
        "admin".to_owned()
    } else {
        user.username.clone()
    };
    let event_path = file_path.clone();
    let (file, checkpoint) = run_workspace_write(&state, move |repo, now| {
        in_immediate_tx(repo, || {
            let projects = repo.load_projects()?;
            let mut files = repo.load_ide_files()?;
            let mut checkpoints = repo.load_checkpoints()?;
            let memories = repo.load_memories()?;
            let index = files.iter().position(|file| {
                matches!(file.get("path"), Some(Value::String(path)) if path == &file_path)
            });
            let previous_content = index
                .and_then(|index| files[index].get("content").cloned())
                .unwrap_or_else(|| Value::String(String::new()));
            let file = match index {
                Some(index) => {
                    let object = files[index].as_object_mut().ok_or_else(|| {
                        WorkspaceError::Storage(calmon_storage::StorageError::InvalidPath(
                            "ide_files contém uma entrada que não é objeto".to_owned(),
                        ))
                    })?;
                    object.insert("content".to_owned(), Value::String(content.clone()));
                    object.insert("updated_at".to_owned(), Value::String(now.to_owned()));
                    files[index].clone()
                }
                None => {
                    let created = json!({
                        "path": file_path,
                        "language": if file_path.ends_with(".md") { "markdown" } else { "typescript" },
                        "content": content,
                        "protected": calmon_storage::is_protected_secret_path(&file_path),
                        "updated_at": now,
                    });
                    files.push(created.clone());
                    created
                }
            };
            let checkpoint_id = repo.generate_id("chk", 8)?;
            let checkpoint = json!({
                "id": checkpoint_id,
                "file_path": file_path,
                "label": label,
                "agent_name": agent_name,
                "previous_content": previous_content,
                "new_content": content,
                "created_at": now,
            });
            checkpoints.insert(0, checkpoint.clone());
            // `recordAuditEntry` grava a auditoria antes do `persistWorkspace`.
            append_workspace_audit(
                repo,
                "ide.apply_diff",
                &actor,
                &file_path,
                &format!("Checkpoint {checkpoint_id} criado ({label})"),
                now,
            )?;
            persist_workspace_state(repo, &projects, &files, &checkpoints, &memories, now)?;
            Ok((file, checkpoint))
        })
    })
    .await?;
    emit_realtime(
        &state,
        "ide_checkpoint_created",
        json!({ "checkpoint": checkpoint, "file_path": event_path }),
    )
    .await;
    Ok(Json(json!({ "file": file, "checkpoint": checkpoint })))
}
// `POST /ide/checkpoints/:id/restore` sob lease: desfaz o checkpoint no
// arquivo, cria o checkpoint de reversão, audita e persiste.
async fn ide_restore(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, WorkspaceRouteError> {
    let actor = if user.username.is_empty() {
        "admin".to_owned()
    } else {
        user.username.clone()
    };
    let checkpoint_id = id.clone();
    let (file, revert) = run_workspace_write(&state, move |repo, now| {
        in_immediate_tx(repo, || {
            let projects = repo.load_projects()?;
            let mut files = repo.load_ide_files()?;
            let mut checkpoints = repo.load_checkpoints()?;
            let memories = repo.load_memories()?;
            let Some(index) = checkpoints.iter().position(|checkpoint| {
                matches!(checkpoint.get("id"), Some(Value::String(value)) if value == &checkpoint_id)
            }) else {
                return Err(WorkspaceError::not_found(
                    "checkpoint_not_found",
                    "Checkpoint não encontrado.",
                ));
            };
            let checkpoint = checkpoints[index].clone();
            let target = checkpoint.get("file_path").cloned().unwrap_or(Value::Null);
            let Some(file_index) = files
                .iter()
                .position(|file| file.get("path") == Some(&target))
            else {
                return Err(WorkspaceError::not_found(
                    "checkpoint_file_not_found",
                    "Arquivo associado ao checkpoint não encontrado.",
                ));
            };
            let before_revert = files[file_index].get("content").cloned();
            let restored_content = checkpoint.get("previous_content").cloned();
            {
                let object = files[file_index].as_object_mut().ok_or_else(|| {
                    WorkspaceError::Storage(calmon_storage::StorageError::InvalidPath(
                        "ide_files contém uma entrada que não é objeto".to_owned(),
                    ))
                })?;
                match &restored_content {
                    Some(value) => {
                        object.insert("content".to_owned(), value.clone());
                    }
                    // `file.content = undefined`: a chave some no JSON.
                    None => {
                        object.remove("content");
                    }
                }
                object.insert("updated_at".to_owned(), Value::String(now.to_owned()));
            }
            let file_path = files[file_index].get("path").cloned().unwrap_or(Value::Null);
            let label = checkpoint
                .get("label")
                .map(js_string)
                .unwrap_or_default();
            let revert_id = repo.generate_id("chk_rev", 6)?;
            let mut revert = serde_json::Map::new();
            revert.insert("id".to_owned(), Value::String(revert_id));
            revert.insert("file_path".to_owned(), file_path.clone());
            revert.insert(
                "label".to_owned(),
                Value::String(format!(
                    "Revertido para antes de \"{}\"",
                    calmon_storage::js_slice(&label, 42)
                )),
            );
            revert.insert(
                "agent_name".to_owned(),
                Value::String("Sistema · Rollback 1-Clique".to_owned()),
            );
            if let Some(before) = before_revert {
                revert.insert("previous_content".to_owned(), before);
            }
            if let Some(restored) = &restored_content {
                revert.insert("new_content".to_owned(), restored.clone());
            }
            revert.insert("created_at".to_owned(), Value::String(now.to_owned()));
            let revert = Value::Object(revert);
            checkpoints.insert(0, revert.clone());
            append_workspace_audit(
                repo,
                "ide.restore_checkpoint",
                &actor,
                &js_string(&file_path),
                &format!("Rollback executado a partir do checkpoint {checkpoint_id}"),
                now,
            )?;
            persist_workspace_state(repo, &projects, &files, &checkpoints, &memories, now)?;
            Ok((files[file_index].clone(), revert))
        })
    })
    .await?;
    emit_realtime(
        &state,
        "ide_checkpoint_created",
        json!({ "checkpoint": revert, "file_path": file.get("path").cloned().unwrap_or(Value::Null) }),
    )
    .await;
    Ok(Json(
        json!({ "restored": true, "file": file, "checkpoint": revert }),
    ))
}
// ------------------------------------------------------------- headers
// Header interno obrigatório: ausente → 503 (o Node é a fonte da verdade);
// não ASCII ou acima do teto → 400.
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
// Estado do Vault Lock: usa o header interno quando presente e cai para
// `security_flags.vaultLocked` do SQLite (topologia frontdoor, na qual o
// Express não injeta os headers de estado no Axum).
async fn vault_locked_value(state: &AppState, headers: &HeaderMap) -> Result<bool, ApiError> {
    if headers.contains_key(VAULT_LOCKED_HEADER) {
        return vault_locked_header(headers);
    }
    let Some(storage) = state.storage.as_deref() else {
        return Ok(false);
    };
    let path = storage.path().to_path_buf();
    let flags = tokio::task::spawn_blocking(
        move || -> Result<Option<Value>, calmon_storage::StorageError> {
            let repo = calmon_storage::AgentsRepository::read_only(path)?;
            repo.load_namespace::<Value>("security_flags")
        },
    )
    .await
    .map_err(|err| {
        ApiError::internal(format!("Tarefa de leitura de security_flags falhou: {err}"))
    })?
    .map_err(|err| ApiError::internal(format!("Falha ao ler security_flags: {err}")))?;
    Ok(flags
        .and_then(|value| value.get("vaultLocked").cloned())
        .map(|value| js_truthy(&value))
        .unwrap_or(false))
}
fn js_truthy(value: &Value) -> bool {
    calmon_storage::js_truthy(value)
}
fn js_string(value: &Value) -> String {
    calmon_storage::js_string(value)
}
// `POST /ide/propose`: propõe um Diff para um arquivo da IDE.
///
// Peças puras em `control_plane/ide_proposal.rs`; aqui ficam a leitura de
// `ide_files`/`permissions_matrix`, a tentativa de IA opcional (timeout de
// 5 s), o incidente da Sentinela em caminho protegido e a resposta JSON.
///
// Diferença declarada: o Vault Lock não é observável no processo Rust, então
// caminho protegido é tratado como trancado (o Node usa `serverState`).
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
            Some(value) if calmon_storage::js_truthy(value) => calmon_storage::js_string(value),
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
            .find(|file| file.get("path").and_then(Value::as_str) == Some(lookup_file.as_str()))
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
    let fallback =
        build_deterministic_ide_proposal(&file_path, &original, &instruction, &today_pt_br);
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
// Primeiro bloco cercado por ``` (`/```[a-zA-Z0-9_-]*\n([\s\S]*?)```/`).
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
// Sufixo hexadecimal aleatório (`crypto.randomBytes(n).toString('hex')`).
fn hex_suffix(bytes: usize) -> String {
    let mut buffer = vec![0_u8; bytes];
    let _ = getrandom::getrandom(&mut buffer);
    buffer.iter().map(|byte| format!("{byte:02x}")).collect()
}
// `path.resolve(root, requested)` do Node: junta, absolutiza e resolve `.`/`..`
// lexicalmente. `std::path::absolute` preserva `..`, o que deixaria o caminho
// escapar da raiz (`<root>/../fora` ainda "começa com" `<root>`).
fn resolve_workspace_path(root: &std::path::Path, requested: &str) -> PathBuf {
    let joined = if std::path::Path::new(requested).is_absolute() {
        PathBuf::from(requested)
    } else {
        root.join(requested)
    };
    let mut out = PathBuf::new();
    for component in joined.components() {
        match component {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}
// `POST /workspace/symbols`: extrai símbolos de código pelo worker Python.
///
// O caminho do projeto é resolvido contra o cwd e precisa ficar dentro dele
// (403 fora da raiz). Worker offline responde `{ok:false, worker_online:false,
// count:0, symbols:[]}`; online devolve o JSON do worker com
// `worker_online:true`. `max_files` é clampado em 10..2000 (default 300).
async fn workspace_symbols(State(state): State<AppState>, body: Option<Json<Value>>) -> Response {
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
    let resolved = resolve_workspace_path(&root, requested);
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
// `GET /architecture/analyze`: relatório da arquitetura do projeto no cwd.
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
// `GET /workspace/projects/:id/export-zip`.
///
// Empacota os arquivos da IDE (snapshot `ide_files`) em um ZIP armazenado, com
// a mesma allowlist de caminho e o mesmo bloqueio de segredo do Node, mais o
// `README.calmon.md`. O ZIP é gerado por `control_plane/zip.rs` (sem crate).
async fn export_zip(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    use crate::control_plane::zip::ZipWriter;
    let project_id: String = id
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-') {
                character
            } else {
                '_'
            }
        })
        .collect();
    let now_ms = state.gateway.clock().now_ms();
    let now_iso = state.gateway.clock().now_iso();
    let path = match state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
    {
        Some(path) => path,
        None => {
            return ApiError::service_unavailable("Storage SQLite não configurado para workspace.")
                .into_response()
        }
    };
    let loaded = tokio::task::spawn_blocking(move || {
        let repo = calmon_storage::AgentsRepository::read_only(path)?;
        let ide_files: Vec<Value> = repo
            .load_namespace(calmon_storage::IDE_FILES_NAMESPACE)?
            .unwrap_or_default();
        let projects: Vec<Value> = repo
            .load_namespace(calmon_storage::WORKSPACE_PROJECTS_NAMESPACE)?
            .unwrap_or_default();
        Ok::<_, calmon_storage::StorageError>((ide_files, projects))
    })
    .await;
    let (ide_files, projects) = match loaded {
        Ok(Ok(value)) => value,
        Ok(Err(error)) => {
            return ApiError::internal(format!("Falha ao ler os arquivos da IDE: {error}"))
                .into_response()
        }
        Err(error) => {
            return ApiError::internal(format!("Tarefa do export ZIP falhou: {error}"))
                .into_response()
        }
    };
    let Some(project) = projects
        .iter()
        .find(|project| project.get("id").and_then(Value::as_str) == Some(id.as_str()))
    else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({
                "error": "project_not_found",
                "detail": "Projeto não encontrado no Workspace."
            })),
        )
            .into_response();
    };
    let project_name = project
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(&project_id)
        .to_owned();
    // Só exporta arquivos com associação explícita. Registros legados sem
    // project_id ficam fora até uma migração segura determinar sua origem.
    let scoped_files: Vec<&Value> = ide_files
        .iter()
        .filter(|file| file.get("project_id").and_then(Value::as_str) == Some(id.as_str()))
        .collect();
    // Projetos importados ainda não têm registros em `ide_files`: exporta os
    // arquivos listados em `project.files` a partir do disco, com a mesma
    // allowlist de caminho e bloqueio de segredos.
    let mut disk_files: Vec<(String, Vec<u8>)> = Vec::new();
    if scoped_files.is_empty() {
        if let Ok(root) = std::env::current_dir() {
            for raw_path in project
                .get("files")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                let Ok(safe_rel) = normalize_safe_ide_path(raw_path) else {
                    continue;
                };
                if calmon_storage::is_protected_secret_path(&safe_rel) {
                    continue;
                }
                let Ok(resolved) = calmon_storage::resolve_safe_project_path(&root, &safe_rel)
                else {
                    continue;
                };
                let Ok(bytes) = std::fs::read(&resolved) else {
                    continue;
                };
                disk_files.push((safe_rel, bytes));
            }
        }
        if disk_files.is_empty() {
            return (
                StatusCode::CONFLICT,
                Json(json!({
                    "error": "project_files_unscoped",
                    "detail": "Este projeto ainda não possui arquivos com associação explícita. Os arquivos legados não serão exportados por inferência."
                })),
            )
                .into_response();
        }
    }
    let mut zip = ZipWriter::new();
    for (safe_rel, bytes) in &disk_files {
        let _ = zip.add_entry(safe_rel, bytes, now_ms);
    }
    for file in &scoped_files {
        let Some(raw_path) = file.get("path").and_then(Value::as_str) else {
            continue;
        };
        let Ok(safe_rel) = normalize_safe_ide_path(raw_path) else {
            continue;
        };
        if calmon_storage::is_protected_secret_path(&safe_rel) {
            continue;
        }
        let content = file.get("content").and_then(Value::as_str).unwrap_or("");
        let _ = zip.add_entry(&safe_rel, content.as_bytes(), now_ms);
    }
    let readme =
        format!("# {project_name}\n\nExportado em {now_iso} pelo Workspace do Calmon Studio.\n");
    let _ = zip.add_entry("README.calmon.md", readme.as_bytes(), now_ms);
    let bytes = match zip.finish() {
        Ok(bytes) => bytes,
        Err(error) => {
            return ApiError::internal(format!("Falha ao gerar o ZIP: {error}")).into_response()
        }
    };
    let mut response = Response::new(axum::body::Body::from(bytes));
    response.headers_mut().insert(
        axum::http::header::CONTENT_TYPE,
        axum::http::HeaderValue::from_static("application/zip"),
    );
    if let Ok(value) =
        axum::http::HeaderValue::from_str(&format!("attachment; filename=\"{project_id}.zip\""))
    {
        response
            .headers_mut()
            .insert(axum::http::header::CONTENT_DISPOSITION, value);
    }
    response
}
#[cfg(test)]
mod tests {
    use crate::auth::test_support::{fixture, Fixture, FixtureBuilder};
    use crate::{build_app, state::AppState};
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;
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
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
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
    #[tokio::test]
    async fn export_zip_empacota_os_arquivos_da_ide() {
        let (state, fixture) = workspace_app().await;
        {
            let repo = calmon_storage::AgentsRepository::writable(fixture.db.path()).unwrap();
            repo.save_namespace(
                calmon_storage::WORKSPACE_PROJECTS_NAMESPACE,
                &serde_json::json!([
                    {"id":"p1","name":"Projeto A"},
                    {"id":"p2","name":"Projeto B"}
                ]),
            )
            .unwrap();
            repo.save_namespace(
                calmon_storage::IDE_FILES_NAMESPACE,
                &serde_json::json!([
                    {"project_id":"p1","path":"src/a.ts","language":"typescript","content":"const a = 1;","protected":false},
                    {"project_id":"p2","path":"src/segredo-outro-projeto.ts","language":"typescript","content":"não exportar","protected":false},
                    {"project_id":"p1","path":".env","language":"text","content":"SEGREDO=1","protected":true}
                ]),
            )
            .unwrap();
        }
        let request = Request::builder()
            .method(Method::GET)
            .uri("/api/v1/workspace/projects/p1/export-zip")
            .header("x-calmon-session", SESSION)
            .body(Body::empty())
            .unwrap();
        let response = build_app(state).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "application/zip"
        );
        assert!(response
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("p1.zip"));
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let entries = crate::control_plane::zip::read_zip(&bytes).unwrap();
        let names: Vec<&str> = entries.iter().map(|entry| entry.name.as_str()).collect();
        assert!(names.contains(&"src/a.ts"), "{names:?}");
        assert!(
            !names.contains(&"src/segredo-outro-projeto.ts"),
            "{names:?}"
        );
        assert!(names.contains(&"README.calmon.md"));
        // Segredo bloqueado pelo `isProtectedSecretPath`.
        assert!(!names.contains(&".env"));
        let readme = entries
            .iter()
            .find(|entry| entry.name == "README.calmon.md")
            .unwrap();
        assert!(String::from_utf8_lossy(&readme.data).contains("Exportado em"));
    }
    const PROJECTS: &str =
        r#"[{"id":"p1","name":"Projeto <A> & \"B\"","path":"server"},{"id":"p2","name":"Outro"}]"#;
    const MEMORIES: &str = r#"[["p1",[{"id":"m1","texto":"lembrar"}]],["p2",[{"id":"m2"}]]]"#;
    const FILES: &str = r#"[{"path":"src/a.ts","language":"typescript","content":"const a = 1;","protected":false}]"#;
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
            let response = send(AppState::new("4.2.1"), method.clone(), uri, &headers, None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none());
        }
    }
    #[tokio::test]
    async fn leituras_migradas_devolvem_o_estado_do_node() {
        let (state, _fixture) = authenticated_app().await;
        let headers = read_headers();
        let projects = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects",
            &headers,
            None,
        )
        .await;
        assert_eq!(projects.status, StatusCode::OK);
        assert_eq!(projects.body, PROJECTS);
        let memory = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects/p1/memory",
            &headers,
            None,
        )
        .await;
        assert_eq!(memory.status, StatusCode::OK);
        assert_eq!(memory.body, r#"[{"id":"m1","texto":"lembrar"}]"#);
        let empty_memory = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects/zzz/memory",
            &headers,
            None,
        )
        .await;
        assert_eq!(empty_memory.body, "[]");
        let history = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects/p1/git-history",
            &headers,
            None,
        )
        .await;
        assert_eq!(history.status, StatusCode::OK);
        assert_eq!(history.json[0]["hash"], "1234567");
        assert_eq!(history.json[0]["message"], "Edição (src/a.ts)");
        let preview = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects/p1/preview",
            &headers,
            None,
        )
        .await;
        assert_eq!(preview.status, StatusCode::OK);
        assert!(preview
            .content_type
            .as_deref()
            .unwrap()
            .starts_with("text/html"));
        assert!(
            preview.body.contains("<title>Projeto A  B</title>"),
            "{}",
            preview.body
        );
        let ide = send(
            state.clone(),
            Method::GET,
            "/api/v1/ide/workspace",
            &headers,
            None,
        )
        .await;
        assert_eq!(ide.status, StatusCode::OK);
        assert_eq!(
            ide.json["files"],
            serde_json::from_str::<serde_json::Value>(FILES).unwrap()
        );
        assert_eq!(ide.json["vault_locked"], false);
        let root = send(
            state.clone(),
            Method::POST,
            "/api/v1/workspace/open-root",
            &headers,
            None,
        )
        .await;
        assert_eq!(root.status, StatusCode::OK);
        assert_eq!(root.json["status"], "web_mode");
        let folder = send(
            state.clone(),
            Method::POST,
            "/api/v1/workspace/projects/p1/open-folder",
            &headers,
            None,
        )
        .await;
        assert_eq!(folder.status, StatusCode::OK);
        assert_eq!(folder.json["path"], "server");
        let code = send(
            state,
            Method::POST,
            "/api/v1/workspace/projects/p1/open-code",
            &headers,
            None,
        )
        .await;
        assert_eq!(code.status, StatusCode::OK);
        assert_eq!(code.json["project_id"], "p1");
    }
    #[tokio::test]
    async fn headers_invalidos_ausentes_e_acima_do_teto() {
        let (state, _fixture) = workspace_app().await;
        let auth = ("x-calmon-session", SESSION);
        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects",
            &[auth],
            None,
        )
        .await;
        // Sem o header do proxy, a leitura usa o snapshot SQLite.
        assert_eq!(missing.status, StatusCode::OK);
        assert_eq!(missing.json[0]["id"], "p1");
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
        let oversized = format!(
            r#"["{}"]"#,
            "x".repeat(super::MAX_WORKSPACE_PROJECTS_HEADER_BYTES)
        );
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
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Ide-Checkpoints", "[]"),
            ],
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
        sqlx::query(
            "CREATE TABLE audit_logs (
                id TEXT PRIMARY KEY,
                action TEXT NOT NULL,
                actor TEXT NOT NULL DEFAULT 'system',
                resource TEXT NOT NULL,
                detail TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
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
    /// Regrava um namespace de `app_state_snapshots` depois do fixture estar
    /// somente-leitura na API (mesma técnica do teste do `/ide/propose`).
    fn seed_namespace(fixture: &Fixture, namespace: &str, payload: &str) {
        let repo = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        repo.connection()
            .execute(
                "INSERT OR REPLACE INTO app_state_snapshots (namespace, payload_json, updated_at) \
                 VALUES (?1, ?2, '2026-01-01T00:00:00.000Z')",
                (namespace, payload),
            )
            .unwrap();
    }
    /// Lê um namespace de `app_state_snapshots` pela conexão somente-leitura.
    async fn load_snapshot(fixture: &Fixture, namespace: &str) -> serde_json::Value {
        use calmon_storage::Param;
        use sqlx::Row;
        let row = fixture
            .db
            .fetch_optional(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1",
                &[Param::Text(namespace.to_owned())],
            )
            .await
            .unwrap();
        row.map(|row| serde_json::from_str(&row.get::<String, _>("payload_json")).unwrap())
            .unwrap_or(serde_json::Value::Null)
    }
    /// Ações de `audit_logs` na ordem de inserção.
    async fn audit_actions(fixture: &Fixture) -> Vec<String> {
        use sqlx::Row;
        fixture
            .db
            .fetch_all("SELECT action FROM audit_logs ORDER BY created_at, id", &[])
            .await
            .unwrap()
            .into_iter()
            .map(|row| row.get::<String, _>("action"))
            .collect()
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
        let auth = [
            ("x-calmon-session", SESSION),
            ("X-Calmon-Vault-Locked", "0"),
        ];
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
        assert_eq!(
            deleted.json,
            serde_json::json!({"deleted":true,"project_id":"p1"})
        );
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
    // ------------------------------------------------- escritas adicionais
    #[tokio::test]
    async fn import_le_a_pasta_e_persiste_o_projeto() {
        let (state, fixture) = workspace_app().await;
        let (writer, _lease_dir) = workspace_writer(fixture.db.path(), 500);
        let state = state.with_workspace_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/workspace/import",
            &auth,
            Some(r#"{"folder_path":".","name":"Meu Projeto"}"#),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED, "{}", created.body);
        assert_eq!(created.json["name"], "Meu Projeto");
        assert!(created.json["id"]
            .as_str()
            .unwrap()
            .starts_with("proj_meu_projeto_"));
        assert_eq!(created.json["path"], ".");
        assert!(created.json["description"]
            .as_str()
            .unwrap()
            .starts_with("Projeto importado de . ("));
        let files = created.json["files"].as_array().unwrap();
        assert!(!files.is_empty(), "o cwd do teste tem arquivos");
        assert!(files
            .iter()
            .all(|file| file.as_str().unwrap().starts_with("./")));
        assert!(created.json["created_at"].as_str().unwrap().ends_with('Z'));
        let projects = load_snapshot(&fixture, "workspace_projects").await;
        assert_eq!(projects[0]["id"], created.json["id"]);
        assert_eq!(projects[1]["id"], "p1");
        let missing = send(
            state.clone(),
            Method::POST,
            "/api/v1/workspace/import",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(missing.status, StatusCode::BAD_REQUEST);
        assert_eq!(missing.json["error"]["code"], "missing_folder_path");
        let escape = send(
            state.clone(),
            Method::POST,
            "/api/v1/workspace/import",
            &auth,
            Some(r#"{"folder_path":"../fora"}"#),
        )
        .await;
        assert_eq!(escape.status, StatusCode::BAD_REQUEST);
        assert_eq!(escape.json["error"]["code"], "invalid_folder_path");
        let absent = send(
            state.clone(),
            Method::POST,
            "/api/v1/workspace/import",
            &auth,
            Some(r#"{"folder_path":"pasta-que-nao-existe-xyz"}"#),
        )
        .await;
        assert_eq!(absent.status, StatusCode::NOT_FOUND);
        assert_eq!(absent.json["error"]["code"], "folder_not_found");
        let unauthenticated = send(
            state,
            Method::POST,
            "/api/v1/workspace/import",
            &[],
            Some(r#"{"folder_path":"."}"#),
        )
        .await;
        assert_eq!(unauthenticated.status, StatusCode::UNAUTHORIZED);
    }
    #[tokio::test]
    async fn project_file_le_do_ide_store_e_do_disco_com_guardas() {
        let (state, _fixture) = workspace_app().await;
        let project_dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(project_dir.path().join("docs")).unwrap();
        std::fs::write(project_dir.path().join("docs").join("a.md"), "olá mundo").unwrap();
        let projects = serde_json::to_string(&serde_json::json!([
            {"id": "p1", "path": project_dir.path().to_string_lossy()}
        ]))
        .unwrap();
        let headers = vec![
            ("x-calmon-session", SESSION),
            ("X-Calmon-Workspace-Projects", projects.as_str()),
            (
                "X-Calmon-Ide-Files",
                r#"[{"project_id":"p1","path":"src/ide.ts","content":"const x = 1;"}]"#,
            ),
            ("X-Calmon-Vault-Locked", "0"),
        ];
        let ide = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects/p1/file?path=src/ide.ts",
            &headers,
            None,
        )
        .await;
        assert_eq!(ide.status, StatusCode::OK);
        assert_eq!(ide.json["source"], "ide_store");
        assert_eq!(ide.json["content"], "const x = 1;");
        let disk = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects/p1/file?path=docs%2Fa.md",
            &headers,
            None,
        )
        .await;
        assert_eq!(disk.status, StatusCode::OK, "{}", disk.body);
        assert_eq!(disk.json["source"], "workspace_fs");
        assert_eq!(disk.json["path"], "docs/a.md");
        assert_eq!(disk.json["content"], "olá mundo");
        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects/p1/file",
            &headers,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::BAD_REQUEST);
        assert_eq!(missing.json["error"]["code"], "missing_file_path");
        let blocked = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects/p1/file?path=.env",
            &headers,
            None,
        )
        .await;
        assert_eq!(blocked.status, StatusCode::FORBIDDEN);
        assert_eq!(blocked.json["error"]["code"], "protected_file");
        let escape = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects/p1/file?path=../fora.txt",
            &headers,
            None,
        )
        .await;
        assert_eq!(escape.status, StatusCode::BAD_REQUEST);
        assert_eq!(escape.json["error"]["code"], "path_outside_workspace");
        let mut locked_headers = headers.clone();
        locked_headers[3] = ("X-Calmon-Vault-Locked", "1");
        let locked = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects/p1/file?path=id_rsa",
            &locked_headers,
            None,
        )
        .await;
        assert_eq!(locked.status, StatusCode::FORBIDDEN);
        assert_eq!(locked.json["error"]["code"], "vault_locked");
        let not_found = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects/p1/file?path=docs/missing.md",
            &headers,
            None,
        )
        .await;
        assert_eq!(not_found.status, StatusCode::NOT_FOUND);
        assert_eq!(not_found.json["error"]["code"], "file_not_found");
        // Sem headers do proxy, usa o snapshot SQLite: p1 existe e o arquivo
        // ausente devolve 404.
        let no_state = send(
            state.clone(),
            Method::GET,
            "/api/v1/workspace/projects/p1/file?path=x",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(no_state.status, StatusCode::NOT_FOUND);
        assert_eq!(no_state.json["error"]["code"], "file_not_found");
        let unauthenticated = send(
            state,
            Method::GET,
            "/api/v1/workspace/projects/p1/file?path=x",
            &[],
            None,
        )
        .await;
        assert_eq!(unauthenticated.status, StatusCode::UNAUTHORIZED);
    }
    #[tokio::test]
    async fn ide_apply_grava_checkpoint_e_auditoria() {
        let (state, fixture) = workspace_app().await;
        let (writer, _lease_dir) = workspace_writer(fixture.db.path(), 500);
        let state = state.with_workspace_writer(writer);
        let auth = [
            ("x-calmon-session", SESSION),
            ("X-Calmon-Vault-Locked", "0"),
        ];
        let applied = send(
            state.clone(),
            Method::POST,
            "/api/v1/ide/apply",
            &auth,
            Some(r#"{"file_path":"src/a.ts","content":"const a = 1;","label":"primeiro"}"#),
        )
        .await;
        assert_eq!(applied.status, StatusCode::OK, "{}", applied.body);
        assert_eq!(applied.json["file"]["path"], "src/a.ts");
        assert_eq!(applied.json["checkpoint"]["label"], "primeiro");
        assert_eq!(applied.json["checkpoint"]["agent_name"], "Dante (IDE)");
        assert!(applied.json["checkpoint"]["id"]
            .as_str()
            .unwrap()
            .starts_with("chk_"));
        let again = send(
            state.clone(),
            Method::POST,
            "/api/v1/ide/apply",
            &auth,
            Some(r#"{"file_path":"src/a.ts","content":"const a = 2;"}"#),
        )
        .await;
        assert_eq!(again.status, StatusCode::OK);
        assert_eq!(
            again.json["checkpoint"]["label"],
            "Alteração aplicada em src/a.ts"
        );
        assert_eq!(again.json["checkpoint"]["previous_content"], "const a = 1;");
        let files = load_snapshot(&fixture, "ide_files").await;
        assert_eq!(files[0]["content"], "const a = 2;");
        let checkpoints = load_snapshot(&fixture, "ide_checkpoints").await;
        assert_eq!(checkpoints.as_array().unwrap().len(), 2);
        let actions = audit_actions(&fixture).await;
        assert_eq!(actions.len(), 2);
        assert!(actions.iter().all(|action| action == "ide.apply_diff"));
        let missing = send(
            state.clone(),
            Method::POST,
            "/api/v1/ide/apply",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(missing.status, StatusCode::BAD_REQUEST);
        assert_eq!(missing.json["error"]["code"], "missing_file_path");
        let extension = send(
            state.clone(),
            Method::POST,
            "/api/v1/ide/apply",
            &auth,
            Some(r#"{"file_path":"src/a.exe","content":"x"}"#),
        )
        .await;
        assert_eq!(extension.status, StatusCode::BAD_REQUEST);
        assert_eq!(extension.json["error"]["code"], "invalid_file_path");
        let escape = send(
            state.clone(),
            Method::POST,
            "/api/v1/ide/apply",
            &auth,
            Some(r#"{"file_path":"../fora.ts","content":"x"}"#),
        )
        .await;
        assert_eq!(escape.status, StatusCode::BAD_REQUEST);
        assert_eq!(escape.json["error"]["code"], "invalid_file_path");
        let kill_switch = send(
            state.clone(),
            Method::POST,
            "/api/v1/ide/apply",
            &[("x-calmon-session", SESSION), ("X-Calmon-Kill-Switch", "1")],
            Some(r#"{"file_path":"src/a.ts","content":"x"}"#),
        )
        .await;
        assert_eq!(kill_switch.status, StatusCode::FORBIDDEN);
        assert_eq!(kill_switch.json["error"]["code"], "kill_switch_active");
        let protected = send(
            state.clone(),
            Method::POST,
            "/api/v1/ide/apply",
            &auth,
            Some(r#"{"file_path":"secrets.json","content":"x"}"#),
        )
        .await;
        assert_eq!(protected.status, StatusCode::FORBIDDEN);
        assert_eq!(protected.json["error"]["code"], "protected_file");
        let vault_locked = send(
            state.clone(),
            Method::POST,
            "/api/v1/ide/apply",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Vault-Locked", "1"),
            ],
            Some(r#"{"file_path":"senha.txt","content":"x"}"#),
        )
        .await;
        assert_eq!(vault_locked.status, StatusCode::FORBIDDEN);
        assert_eq!(vault_locked.json["error"]["code"], "vault_locked");
        let unauthenticated = send(
            state,
            Method::POST,
            "/api/v1/ide/apply",
            &[],
            Some(r#"{"file_path":"src/a.ts","content":"x"}"#),
        )
        .await;
        assert_eq!(unauthenticated.status, StatusCode::UNAUTHORIZED);
    }
    #[tokio::test]
    async fn ide_apply_emite_checkpoint_no_hub_nativo_do_axum() {
        let (state, fixture) = workspace_app().await;
        let (writer, _lease_dir) = workspace_writer(fixture.db.path(), 500);
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let state = state.with_workspace_writer(writer).with_native_ws(true);
        state
            .realtime
            .register(Some("ana".into()), Some(SESSION.into()), tx);
        let applied = send(
            state,
            Method::POST,
            "/api/v1/ide/apply",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Vault-Locked", "0"),
            ],
            Some(r#"{"file_path":"src/a.ts","content":"const a = 1;","label":"hub"}"#),
        )
        .await;
        assert_eq!(applied.status, StatusCode::OK, "{}", applied.body);
        // Com o WebSocket nativo o evento vai direto ao hub, sem ponte HTTP.
        let frame: serde_json::Value =
            serde_json::from_str(&rx.try_recv().expect("evento entregue no hub")).unwrap();
        assert_eq!(frame["type"], "ide_checkpoint_created");
        assert_eq!(frame["payload"]["file_path"], "src/a.ts");
        assert_eq!(frame["payload"]["checkpoint"]["label"], "hub");
        assert!(frame["timestamp"].as_str().unwrap().ends_with('Z'));
    }
    #[tokio::test]
    async fn ide_restore_desfaz_checkpoint_e_audita() {
        let (state, fixture) = workspace_app().await;
        seed_namespace(
            &fixture,
            "ide_files",
            r#"[{"path":"src/a.ts","content":"novo","updated_at":"2026-01-01T00:00:00.000Z"}]"#,
        );
        seed_namespace(
            &fixture,
            "ide_checkpoints",
            r#"[{"id":"chk_1","file_path":"src/a.ts","label":"edição","previous_content":"antigo","new_content":"novo","created_at":"2026-01-01T00:00:00.000Z"}]"#,
        );
        let (writer, _lease_dir) = workspace_writer(fixture.db.path(), 500);
        let state = state.with_workspace_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let restored = send(
            state.clone(),
            Method::POST,
            "/api/v1/ide/checkpoints/chk_1/restore",
            &auth,
            None,
        )
        .await;
        assert_eq!(restored.status, StatusCode::OK, "{}", restored.body);
        assert_eq!(restored.json["restored"], true);
        assert_eq!(restored.json["file"]["content"], "antigo");
        assert!(restored.json["checkpoint"]["id"]
            .as_str()
            .unwrap()
            .starts_with("chk_rev_"));
        assert_eq!(
            restored.json["checkpoint"]["label"],
            "Revertido para antes de \"edição\""
        );
        let files = load_snapshot(&fixture, "ide_files").await;
        assert_eq!(files[0]["content"], "antigo");
        assert_eq!(
            audit_actions(&fixture).await,
            vec!["ide.restore_checkpoint"]
        );
        let unknown = send(
            state.clone(),
            Method::POST,
            "/api/v1/ide/checkpoints/chk_nao_existe/restore",
            &auth,
            None,
        )
        .await;
        assert_eq!(unknown.status, StatusCode::NOT_FOUND);
        assert_eq!(unknown.json["error"]["code"], "checkpoint_not_found");
        seed_namespace(
            &fixture,
            "ide_checkpoints",
            r#"[{"id":"chk_2","file_path":"outro.ts","label":"x","previous_content":"y","created_at":"2026-01-01T00:00:00.000Z"}]"#,
        );
        let without_file = send(
            state.clone(),
            Method::POST,
            "/api/v1/ide/checkpoints/chk_2/restore",
            &auth,
            None,
        )
        .await;
        assert_eq!(without_file.status, StatusCode::NOT_FOUND);
        assert_eq!(
            without_file.json["error"]["code"],
            "checkpoint_file_not_found"
        );
        let unauthenticated = send(
            state,
            Method::POST,
            "/api/v1/ide/checkpoints/chk_1/restore",
            &[],
            None,
        )
        .await;
        assert_eq!(unauthenticated.status, StatusCode::UNAUTHORIZED);
    }
    /// Sem a flag, as escritas continuam no Express: o Axum não as expõe.
    /// `GET .../file` é leitura e agora existe (responde 503 sem os headers).
    #[tokio::test]
    async fn dominio_workspace_adiado_nao_e_exposto_no_axum() {
        let (state, _fixture) = workspace_app().await;
        let deferred: &[(Method, &str, StatusCode)] = &[
            (
                Method::POST,
                "/api/v1/workspace/import",
                StatusCode::NOT_FOUND,
            ),
            (Method::POST, "/api/v1/ide/apply", StatusCode::NOT_FOUND),
            (
                Method::POST,
                "/api/v1/ide/checkpoints/chk_1/restore",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::DELETE,
                "/api/v1/workspace/projects/p1",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/workspace/projects/p1/files/write",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/workspace/projects/p1/memory",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::POST,
                "/api/v1/workspace/projects/p1/rollback",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/workspace/projects/p1/dockerize",
                StatusCode::NOT_FOUND,
            ),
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
        // Migrada como leitura: sem os headers internos a rota cai no snapshot
        // SQLite e responde 404 quando o arquivo não existe no projeto.
        let file = send(
            state,
            Method::GET,
            "/api/v1/workspace/projects/p1/file?path=x",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(file.status, StatusCode::NOT_FOUND);
        assert_eq!(file.json["error"]["code"], "file_not_found");
    }
}
