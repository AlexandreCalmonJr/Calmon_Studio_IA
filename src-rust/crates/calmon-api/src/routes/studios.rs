// Domínio `studios` (server/routes/studiosRouter.ts) — Lote L da Fase 4.
// ## Enumeração das 26 rotas registradas no router (o briefing fala em 25;
// ## a contagem inclui `router.all(/^\/mock(\/.*)?$/)` como uma rota)
// | # | Rota | Auth | Estado Node / SQLite / disco | Corpo/resposta | WS | Situação |
// |---|---|---|---|---|---|---|
// | 1 | `GET /coding/tools` | sessão | lê `mcp_servers` | `{modes,tools,provider,mcp_servers}` | — | **migrada** |
// | 2 | `POST /mcp/reload` | sessão | lê `mcp_servers` | `{servers,tools,errors,registered,status}` | — | **migrada** |
// | 3 | `GET /coding/sessions/:id/messages` | sessão | lê `coding_session_messages` | `{messages}` | — | **migrada** |
// | 4 | `POST /coding/sessions/:id/messages` | sessão | grava `coding_session_messages` | `{status,message}`; 201/400 | — | **migrada sob flag** |
// | 5 | `DELETE /coding/sessions/:id/messages` | sessão | apaga `coding_session_messages` | `{deleted}` | — | **migrada sob flag** |
// | 6 | `POST /coding/approvals/:id/decide` | sessão | muta `approvals` + persiste | `{status,id}` | — | **migrada sob flag** |
// | 7 | `POST /coding/run/stream` | sessão | IA + SSE + grava mensagens | stream `data:` | — | **migrada sob flag** (`CALMON_RUST_ASSISTANT_LOOP`) |
// | 8 | `GET /mock-server/endpoints` | sessão | lê `serverState.mockEndpoints` | array | — | **migrada** |
// | 9 | `POST /mock-server/endpoints` | sessão | muta lista + persiste | registro; 201 | — | **migrada sob flag** |
// | 10 | `DELETE /mock-server/endpoints/:id` | sessão | muta lista + persiste | `{deleted:true}` | — | **migrada sob flag** |
// | 11 | `ALL /mock(/*)?` | sessao | le mock endpoints; latencia ate 2 s | status/corpo arbitrarios | - | **migrada** (timeout de 2 s do proxy de leitura)
// | 12 | `GET /backend-studio/databases/:projectId` | sessão | dataDir (`.db/.sqlite/.sqlite3`) | array | — | **migrada** |
// | 13 | `POST /backend-studio/sql/inspect` | sessão | banco escolhido (read-only) | JSON | — | **migrada** |
// | 14 | `POST /backend-studio/sql/query` | sessão | banco escolhido (read-only) | JSON | — | **migrada** |
// | 15 | `POST /backend-studio/sql/audit` | sessão | banco escolhido (read-only) | JSON | — | **migrada** |
// | 27 | `POST /backend-studio/sql/apply-draft` | sessão | cópia `draft_*` no dataDir sob lease | `{draft}`; 400/404/503 | — | **nova (Rust)** |
// | 16 | `GET /quality-studio/tests/:projectId` | sessão | nenhum | JSON estático | — | **migrada** |
// | 17 | `POST /quality-studio/run` | sessão | nenhum | JSON estático | — | **migrada** |
// | 18 | `POST /quality-studio/generate-playwright` | sessão | nenhum | JSON | — | **migrada** |
// | 19 | `GET /quality-studio/chaos-edge-cases` | sessão | nenhum | array estático | — | **migrada** |
// | 20 | `POST /design-studio/palette` | sessão | nenhum (função pura) | JSON | — | **migrada** |
// | 21 | `POST /design-studio/audit-wcag` | sessão | nenhum (função pura) | JSON | — | **migrada** |
// | 22 | `GET /design-studio/components/:type` | sessão | nenhum | JSON estático | — | **migrada** |
// | 23 | `GET /apps` | sessão | snapshot `app_projects_rust` | `{presets,items}` | — | **migrada** |
// | 24 | `POST /apps/scaffold` | sessão | IA opcional + `ZipWriter` + grava o snapshot sob lease | JSON; 400/503 | — | **migrada sob flag** (503 sem escritor) |
// | 25 | `GET /apps/:id/download` | sessão | snapshot (`zip_base64`) | `application/zip`; 404 | — | **migrada** |
// | 26 | `DELETE /apps/:id` | sessão | grava o snapshot sob lease | `{deleted,id}`; 503 | — | **migrada sob flag** (503 sem escritor) |
// ## Fronteira
// `ALL /mock` responde com a latência simulada do endpoint (até 2 s) e um
// status/corpo arbitrários; o proxy de leitura tem timeout de 2 s, então
// proxiá-lo tornaria o contrato não determinístico (e o caminho é curinga de
// método). `POST /coding/run/stream` é SSE alimentado por inferência de IA e
// grava mensagens no meio do stream.
// ## Apps (construtor)
// O `appProjectStore` do Node é memória do processo (metadados no snapshot
// `app_projects` + ZIP em `dataDir/apps/<id>.zip`, restaurado na subida). No
// Axum os projetos vivem no snapshot `app_projects_rust` de
// `app_state_snapshots`, sob o lease de `studios`, com o ZIP embutido em
// base64:
// ```text
// [{ "blueprint": {...}, "files": [...], "zip_base64": "...", "zip_size_bytes": N }]
// ```
// Diferenças declaradas:
// - durante a convivência o Node não vê os projetos criados aqui e vice-versa
//   (namespaces distintos; nada é gravado em `dataDir/apps`);
// - o ZIP usa o [`ZipWriter`] portado (método *stored*): mesmos nomes de
//   entrada e conteúdos do jszip, sem a compressão DEFLATE;
// - `useAi` usa o runtime OpenAI-compatible injetado (`AppState.assistant_loop`)
//   no lugar do Gemini; sem runtime a rota responde 400, como o Node sem
//   chave.
// ## Escrita
// Só com `CALMON_RUST_WRITES` contendo `studios`: lease → epoch → conexão
// gravável → `BEGIN IMMEDIATE` → operação → fecha → libera.
// `POST /backend-studio/sql/apply-draft`, `POST /apps/scaffold` e `DELETE
// /apps/:id` são exceções de registro: existem sempre (com sessão) para
// responder 503 sem o escritor. A do rascunho só cria a cópia
// `draft_<slug>-<hex>.db` e aplica DDL nela DENTRO do lease de `studios`. A
// origem é aberta somente leitura (backup do SQLite) e nunca recebe DDL.
use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session};
use crate::control_plane::zip::{ZipError, ZipWriter};
use crate::error::ApiError;
use crate::state::AppState;
use crate::writer::DomainWriteError;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{header, header::HeaderName, HeaderMap, HeaderValue, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use calmon_storage::{
    js_slice, js_string, js_truthy, validate_studio_ddl, CodingMessageInput, StorageError,
    StudiosRepository,
};
use serde_json::{json, Map, Value};
use std::path::{Path as FsPath, PathBuf};
use std::sync::OnceLock;
use std::time::Instant;
// Teto do estado `mockEndpoints` em header (o Axum valida o mesmo limite).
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
        .route("/api/v1/backend-studio/routes", get(backend_routes))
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
        )
        // Apps: leitura sempre; scaffold/delete existem sempre para responder
        // 503 sem o escritor (o snapshot exige o lease de `studios`).
        .route("/api/v1/apps", get(list_apps))
        .route("/api/v1/apps/scaffold", post(scaffold_app))
        .route("/api/v1/apps/{id}/download", get(download_app))
        .route("/api/v1/apps/{id}", axum::routing::delete(delete_app));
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
// Erros do domínio: `Api` cobre 401/403/503/500 no envelope
// `{detail,error,code}`; `Detail` reproduz o `{detail, code}` do wrapper do
// Express quando o handler responde só `{detail}`.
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
// `String(value || fallback)`.
fn string_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}
// Lê o banco read-only numa tarefa bloqueante (`rusqlite` é síncrono).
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
// Executa uma escrita sob lease (`spawn_blocking`: rusqlite é síncrono).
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
// Header de estado interno: ausente → `None`; não-ASCII/acima do teto → 400.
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
// 1. `GET /coding/tools`.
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
// 2. `POST /mcp/reload` (sem efeito persistente; só lê e re-serializa).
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
// 3. `GET /coding/sessions/:id/messages`.
async fn list_coding_messages(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, StudiosError> {
    let messages = run_read(&state, move |repo| repo.list_coding_messages(&id)).await?;
    Ok(Json(json!({ "messages": messages })))
}
/// Contrato documentado das rotas reais do backend (método, caminho, área e
/// resumo). É a fonte da aba "Rotas" do Backend Studio.
const BACKEND_ROUTE_CONTRACTS: &[(&str, &str, &str, &str)] = &[
    ("GET", "/api/v1/system/health", "Sistema", "Saúde dos componentes do runtime."),
    ("GET", "/api/v1/system/metrics", "Sistema", "Métricas de processo, rotas e fila."),
    ("GET", "/api/v1/system/sidecar", "Sistema", "Estado do worker Python."),
    ("POST", "/api/v1/auth/password-login", "Autenticação", "Login por senha."),
    ("POST", "/api/v1/auth/logout", "Autenticação", "Encerra a sessão atual."),
    ("GET", "/api/v1/auth/session", "Autenticação", "Sessão autenticada."),
    ("GET", "/api/v1/models", "IA", "Inventário de modelos online e locais."),
    ("GET", "/api/v1/models/vault", "IA", "Lista chaves mascaradas do cofre."),
    ("POST", "/api/v1/models/vault", "IA", "Cadastra chave de provedor."),
    ("GET", "/api/v1/chat/preflight", "IA", "Prontidão do chat e provedores."),
    ("POST", "/api/v1/chat/stream", "IA", "Envia mensagem com streaming."),
    ("GET", "/api/v1/skills", "Inteligência", "Lista habilidades dos agentes."),
    ("GET", "/api/v1/skills/ponytail", "Inteligência", "Política global Ponytail."),
    ("GET", "/api/v1/agents", "Inteligência", "Lista agentes disponíveis."),
    ("GET", "/api/v1/integrations", "Integrações", "Conectores e context sets."),
    ("GET", "/api/v1/brain/info", "Cérebro", "Identidade e diagnósticos do Cérebro."),
    ("GET", "/api/v1/brain/schema", "Cérebro", "Schema e contagens do SQLite."),
    ("GET", "/api/v1/brain/workspaces", "Cérebro", "Perfis isolados de memória."),
    ("GET", "/api/v1/brain/profiles", "Cérebro", "Perfis de conexão do Cérebro."),
    ("GET", "/api/v1/brain/lanes", "Cérebro", "Jobs das lanes seriais."),
    ("GET", "/api/v1/brain/mcp/servers", "Cérebro", "Servidores MCP registrados."),
    ("GET", "/api/v1/control-plane/health", "Control Plane", "Saúde e kill switch."),
    ("GET", "/api/v1/control-plane/capabilities", "Control Plane", "Catálogo de capacidades."),
    ("GET", "/api/v1/control-plane/commands", "Control Plane", "Comandos disponíveis."),
    ("GET", "/api/v1/control-plane/live/sessions", "Control Plane", "Sessões do Modo Live."),
    ("GET", "/api/v1/control-plane/metrics/summary", "Control Plane", "Resumo de métricas."),
    ("GET", "/api/v1/control-plane/server/info", "Control Plane", "Informações do servidor."),
    ("GET", "/api/v1/media/assets", "Mídia", "Galeria de imagens e vídeos."),
    ("POST", "/api/v1/media/images", "Mídia", "Inicia geração de imagem."),
    ("POST", "/api/v1/media/videos", "Mídia", "Inicia geração de vídeo."),
    ("GET", "/api/v1/media/videos/{jobId}", "Mídia", "Consulta job de vídeo."),
    ("POST", "/api/v1/media/music", "Mídia", "Gera áudio por provedor."),
    ("POST", "/api/v1/media/slides", "Mídia", "Gera slides por provedor."),
    ("GET", "/api/v1/spreadsheets", "Mídia", "Lista planilhas geradas."),
    ("GET", "/api/v1/backend-studio/routes", "Backend Studio", "Contrato de rotas do backend."),
    ("GET", "/api/v1/backend-studio/databases/{projectId}", "Backend Studio", "Bancos SQLite locais."),
    ("POST", "/api/v1/backend-studio/sql/inspect", "Backend Studio", "Inspeciona schema de um banco."),
    ("POST", "/api/v1/backend-studio/sql/query", "Backend Studio", "Executa consulta somente leitura."),
    ("POST", "/api/v1/backend-studio/sql/audit", "Backend Studio", "Audita plano da consulta."),
    ("POST", "/api/v1/backend-studio/sql/apply-draft", "Backend Studio", "Aplica DDL em cópia descartável."),
    ("GET", "/api/v1/mock-server/endpoints", "Backend Studio", "Lista endpoints simulados."),
    ("POST", "/api/v1/mock-server/endpoints", "Backend Studio", "Cria endpoint simulado."),
    ("DELETE", "/api/v1/mock-server/endpoints/{id}", "Backend Studio", "Remove endpoint simulado."),
    ("GET", "/api/v1/git/repos", "Git", "Repositórios monitorados."),
];

/// `GET /backend-studio/routes`: devolve o contrato das rotas reais do backend.
async fn backend_routes() -> Json<Value> {
    let routes: Vec<Value> = BACKEND_ROUTE_CONTRACTS
        .iter()
        .map(|(method, path, tag, summary)| {
            json!({
                "method": method,
                "path": path,
                "tag": tag,
                "summary": summary,
            })
        })
        .collect();
    Json(json!({ "routes": routes }))
}

// 8. `GET /mock-server/endpoints` (estado do Node via header interno).
async fn list_mock_endpoints(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, StudiosError> {
    if headers.contains_key(MOCK_ENDPOINTS_HEADER) {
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
        return Ok(Json(parsed));
    }
    // Frontdoor: o Express não injeta headers de estado; lê o namespace.
    let storage = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para studios.")
    })?;
    let path = storage.path().to_path_buf();
    let endpoints =
        tokio::task::spawn_blocking(move || -> Result<Value, calmon_storage::StorageError> {
            let repo = StudiosRepository::read_only(path)?;
            Ok(repo
                .load_snapshot(calmon_storage::MOCK_ENDPOINTS_NAMESPACE)?
                .unwrap_or(Value::Array(Vec::new())))
        })
        .await
        .map_err(|err| {
            ApiError::internal(format!("Tarefa de leitura de mock endpoints falhou: {err}"))
        })?
        .map_err(|err| ApiError::internal(format!("Falha ao ler mock_endpoints: {err}")))?;
    Ok(Json(endpoints))
}
// 12. `GET /backend-studio/databases/:projectId`: arquivos
//     `.db/.sqlite/.sqlite3` do diretório de dados do cérebro (o `projectId` não
//     participa da listagem, como no Node). Sem storage, lista vazia.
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
// Diretório de dados do cérebro (pai do `brain.db`), quando o storage existe.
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
// Nome do banco do cérebro (default do `db_path` vazio, como no Node).
fn default_db_name(state: &AppState) -> String {
    state
        .storage
        .as_deref()
        .and_then(|storage| storage.path().file_name())
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "brain.db".to_owned())
}
// `path.resolve` lexical do Node: absoluto e sem `.`/`..`, sem tocar o disco.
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
// Porte de `resolveReadonlyDbPath`: confina o caminho ao diretório de dados e
// exige um arquivo existente. Além da checagem lexical do Node, canonicaliza o
// arquivo para impedir que um symlink aponte para fora do dataDir.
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
// Resolve o `db_path` do corpo contra o dataDir do processo.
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
// `Math.max(1, Math.round(bytes / 1024))`.
fn js_size_kb(bytes: u64) -> i64 {
    let rounded = (bytes as f64 / 1024.0 + 0.5).floor() as i64;
    rounded.max(1)
}
// 13. `POST /backend-studio/sql/inspect`: schema real do banco escolhido, numa
//     conexão somente leitura.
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
// 404 literal do Backend Studio (`{error}`), sem caminhos.
fn db_not_found() -> StudiosError {
    StudiosError::Body {
        status: StatusCode::NOT_FOUND,
        body: json!({ "error": "Arquivo de banco não encontrado no diretório de dados." }),
    }
}
// Mensagem pública de erro do SQLite: a do driver não carrega caminho; as
// demais variantes (I/O, banco ausente) caem no texto genérico.
fn public_storage_message(err: &StorageError, fallback: &str) -> String {
    match err {
        StorageError::Rusqlite(inner) => inner.to_string(),
        _ => fallback.to_owned(),
    }
}
// 14. `POST /backend-studio/sql/query`: uma instrução SELECT/WITH/EXPLAIN na
//     conexão SOMENTE leitura do banco escolhido (nunca no banco real para escrita).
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
// `assertReadonlySql`: uma instrução SELECT/WITH/EXPLAIN, sem `;` interno.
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
// `\bSCAN\b` sem `USING [COVERING ]INDEX` (mesma regra do Node).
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
// 15. `POST /backend-studio/sql/audit`: plano real (`EXPLAIN QUERY PLAN`) do
//     banco escolhido, na mesma conexão somente leitura da consulta.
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
// `POST /backend-studio/sql/apply-draft`: valida o DDL, copia o banco de
// origem para um arquivo NOVO (`draft_*`) no dataDir sob o lease do domínio
// `studios` e aplica o DDL só na cópia. A origem nunca é aberta para escrita.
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
// Cria o arquivo do rascunho, copia a origem (read-only) e aplica o DDL.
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
// DDL com forma válida mas recusado pelo SQLite (sintaxe, objeto existente):
// é erro do usuário (400), com a mensagem do driver (sem caminhos).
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
// Cria um arquivo NOVO (nunca reaproveita existente) `draft_<slug>-<hex>.db`.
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
// Slug ASCII do nome exibido (ou do arquivo de origem) para o nome do rascunho.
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
// Remove a cópia descartável (e os arquivos WAL/SHM) quando algo falha.
fn remove_draft_files(path: &FsPath) {
    let _ = std::fs::remove_file(path);
    for suffix in ["-wal", "-shm"] {
        let mut name = path.as_os_str().to_owned();
        name.push(suffix);
        let _ = std::fs::remove_file(PathBuf::from(name));
    }
}
// 16. `GET /quality-studio/tests/:projectId`.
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
// 17. `POST /quality-studio/run`.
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
// 18. `POST /quality-studio/generate-playwright`.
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
// `.trim().replace(/[^a-zA-Z0-9_-]/g, '_')`.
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
// 19. `GET /quality-studio/chaos-edge-cases`.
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
// `mixHexColor` de `studiosRouter.ts:58-75` (aritmética f64 do JS).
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
// 20. `POST /design-studio/palette`.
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
// Acha `<tag` (case-insensitive) com `\b` depois do nome; devolve o índice
// logo após o nome.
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
// Trecho do atributo até o primeiro `>` (exclusivo), como `[^>]*`.
fn until_tag_end(text: &str, start: usize) -> (&str, Option<usize>) {
    match text[start..].find('>') {
        Some(offset) => (&text[start..start + offset], Some(start + offset)),
        None => (&text[start..], None),
    }
}
// `\balt=` dentro do trecho.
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
// 21. `POST /design-studio/audit-wcag`.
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
        <button type="button" className="ds-btn ds-btn--ghost ds-btn--sm">Visão Geral</button>
        <button type="button" className="ds-btn ds-btn--ghost ds-btn--sm">Projetos</button>
        <button type="button" className="ds-btn ds-btn--primary ds-btn--sm">Nova Ação</button>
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
// 22. `GET /design-studio/components/:type`.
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
// 4. `POST /coding/sessions/:id/messages` sob lease (201/400).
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
// 5. `DELETE /coding/sessions/:id/messages` sob lease.
async fn clear_coding_messages(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, StudiosError> {
    let deleted = run_write(&state, move |repo| repo.clear_coding_messages(&id)).await?;
    Ok(Json(json!({ "deleted": deleted })))
}
// 6. `POST /coding/approvals/:id/decide` sob lease.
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
// 9. `POST /mock-server/endpoints` sob lease (201).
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
// 10. `DELETE /mock-server/endpoints/:id` sob lease.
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
// 7. `POST /coding/run/stream` (SSE do Coding Agent).
///
// Grava as mensagens do usuário/assistente em `coding_session_messages`
// (best effort, como o `store?.` do Node), emite `start`, `thinking`,
// `assistant`, `final` e `error`, e usa o runtime OpenAI-compatible.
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
                "detail": "Informe uma instrução de engenharia para o Coding Agent.",
                "code": "api_error"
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
// `ALL /mock(/*)?`: responde o endpoint simulado configurado.
///
// Lê `mock_endpoints` do snapshot, casa método + caminho, aplica a latência
// (máx. 2 s) e devolve o status/corpo gravados; sem correspondência, 404 com o
// mesmo JSON do Node.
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
                "error": "Endpoint simulado não encontrado",
                "method": method_name,
                "path": sub_path,
                "code": "not_found",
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
// ------------------------------------------------------------ apps (construtor)
// Namespace do snapshot dos projetos de apps criados pelo Axum. O Node usa
// `app_projects` (metadados) + ZIPs em `dataDir/apps`: os dois lados não se
// veem durante a convivência.
pub(crate) const APP_PROJECTS_NAMESPACE: &str = "app_projects_rust";
// Teto de projetos mantidos: acima disso o mais antigo sai (igual ao Node).
const APP_PROJECTS_LIMIT: usize = 15;
// Alfabeto base64 padrão (RFC 4648) do `zip_base64` persistido.
const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE36_DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
// Presets estáticos do construtor (`APP_BUILDER_PRESETS`).
fn app_presets() -> Value {
    json!([
        {
            "id": "vendas_loja",
            "name": "Controle de Vendas da Loja",
            "description": "Registre vendas rápidas no balcão ou celular, acompanhe faturamento diário e filtre por forma de pagamento.",
            "defaultPlatform": "both",
            "accentColor": "#f97316",
            "highlights": ["Faturamento automático", "Filtro Pix / Cartão", "Funciona offline"]
        },
        {
            "id": "habitos_diarios",
            "name": "Meus Hábitos & Rotina",
            "description": "Checklist diário visual com progresso em tempo real, prioridades e histórico salvo no dispositivo.",
            "defaultPlatform": "android",
            "accentColor": "#10b981",
            "highlights": ["Progresso do dia", "1 toque para concluir", "Leve no Android"]
        },
        {
            "id": "agenda_servicos",
            "name": "Agenda de Clientes & Serviços",
            "description": "Organize horários, serviços prestados, valores cobrados e status de atendimento em qualquer tela.",
            "defaultPlatform": "both",
            "accentColor": "#38bdf8",
            "highlights": ["Controle de horários", "Receita prevista", "Desktop + Mobile"]
        },
        {
            "id": "lista_compras",
            "name": "Lista de Compras & Orçamento",
            "description": "Monte sua lista de supermercado ou reposição com preços estimados e soma automática do carrinho.",
            "defaultPlatform": "android",
            "accentColor": "#a855f7",
            "highlights": ["Soma do carrinho", "Marcação rápida", "Exportação CSV"]
        }
    ])
}
// Campo de formulário do app (`AppFieldSpec`).
#[derive(Debug, Clone)]
struct AppFieldSpec {
    key: String,
    label: String,
    field_type: String,
    placeholder: Option<String>,
    options: Option<Vec<String>>,
    required: Option<bool>,
}
impl AppFieldSpec {
    /// Objeto na ordem do Node: key, label, type, placeholder?, options?,
    /// required? (o `required` só aparece quando o Node o define).
    fn to_json(&self) -> Value {
        let mut map = Map::new();
        map.insert("key".to_owned(), Value::from(self.key.clone()));
        map.insert("label".to_owned(), Value::from(self.label.clone()));
        map.insert("type".to_owned(), Value::from(self.field_type.clone()));
        if let Some(placeholder) = &self.placeholder {
            map.insert("placeholder".to_owned(), Value::from(placeholder.clone()));
        }
        if let Some(options) = &self.options {
            map.insert(
                "options".to_owned(),
                Value::Array(options.iter().cloned().map(Value::from).collect()),
            );
        }
        if let Some(required) = self.required {
            map.insert("required".to_owned(), Value::Bool(required));
        }
        Value::Object(map)
    }
}
// Blueprint do app (`AppBlueprintSpec`).
#[derive(Debug, Clone)]
pub(crate) struct AppBlueprintSpec {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) slug: String,
    pub(crate) package_id: String,
    tagline: String,
    description: String,
    pub(crate) platform: String,
    accent_color: String,
    entity_name: String,
    entity_plural: String,
    primary_metric_label: String,
    metric_mode: String,
    value_field_key: Option<String>,
    status_options: Vec<String>,
    fields: Vec<AppFieldSpec>,
    sample_items: Vec<Value>,
    source: String,
    model_used: String,
    created_at: String,
}
impl AppBlueprintSpec {
    /// Objeto na ordem da interface do Node; `valueFieldKey` só quando existe.
    pub(crate) fn to_json(&self) -> Value {
        let mut map = Map::new();
        map.insert("id".to_owned(), Value::from(self.id.clone()));
        map.insert("name".to_owned(), Value::from(self.name.clone()));
        map.insert("slug".to_owned(), Value::from(self.slug.clone()));
        map.insert("packageId".to_owned(), Value::from(self.package_id.clone()));
        map.insert("tagline".to_owned(), Value::from(self.tagline.clone()));
        map.insert(
            "description".to_owned(),
            Value::from(self.description.clone()),
        );
        map.insert("platform".to_owned(), Value::from(self.platform.clone()));
        map.insert(
            "accentColor".to_owned(),
            Value::from(self.accent_color.clone()),
        );
        map.insert(
            "entityName".to_owned(),
            Value::from(self.entity_name.clone()),
        );
        map.insert(
            "entityPlural".to_owned(),
            Value::from(self.entity_plural.clone()),
        );
        map.insert(
            "primaryMetricLabel".to_owned(),
            Value::from(self.primary_metric_label.clone()),
        );
        map.insert(
            "metricMode".to_owned(),
            Value::from(self.metric_mode.clone()),
        );
        if let Some(value_field_key) = &self.value_field_key {
            map.insert(
                "valueFieldKey".to_owned(),
                Value::from(value_field_key.clone()),
            );
        }
        map.insert(
            "statusOptions".to_owned(),
            Value::Array(
                self.status_options
                    .iter()
                    .cloned()
                    .map(Value::from)
                    .collect(),
            ),
        );
        map.insert(
            "fields".to_owned(),
            Value::Array(self.fields.iter().map(AppFieldSpec::to_json).collect()),
        );
        map.insert(
            "sampleItems".to_owned(),
            Value::Array(self.sample_items.clone()),
        );
        map.insert("source".to_owned(), Value::from(self.source.clone()));
        map.insert("modelUsed".to_owned(), Value::from(self.model_used.clone()));
        map.insert("createdAt".to_owned(), Value::from(self.created_at.clone()));
        Value::Object(map)
    }
}
// Arquivo gerado do projeto (`GeneratedProjectFile`).
#[derive(Debug, Clone)]
pub(crate) struct GeneratedProjectFile {
    pub(crate) path: String,
    pub(crate) language: &'static str,
    pub(crate) content: String,
}
impl GeneratedProjectFile {
    pub(crate) fn to_json(&self) -> Value {
        json!({
            "path": self.path,
            "language": self.language,
            "content": self.content,
        })
    }
}
// `new Date().toISOString()` do processo (UTC com milissegundos).
fn app_now_iso() -> String {
    crate::routes::auth::now_iso()
}
// Id do Node (`app_<base36(ms)>_<4 chars base36>`), com entropia local.
fn app_id() -> String {
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or(0);
    let mut bytes = [0_u8; 4];
    let _ = getrandom::getrandom(&mut bytes);
    let suffix: String = bytes
        .iter()
        .map(|byte| char::from(BASE36_DIGITS[usize::from(*byte) % 36]))
        .collect();
    format!("app_{}_{}", base36(millis), suffix)
}
// Número natural em base 36 minúscula (`Number#toString(36)`).
fn base36(mut value: u64) -> String {
    if value == 0 {
        return "0".to_owned();
    }
    let mut digits = Vec::new();
    while value > 0 {
        digits.push(BASE36_DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    digits.reverse();
    String::from_utf8(digits).unwrap_or_else(|_| "0".to_owned())
}
// Remove os diacríticos latinos que o `normalize('NFD')` do Node separaria
// (subconjunto suficiente para nomes em português: á-ü, ñ, ç).
fn strip_latin_diacritics(text: &str) -> String {
    text.chars()
        .map(|character| match character {
            'á' | 'à' | 'â' | 'ã' | 'ä' | 'å' => 'a',
            'Á' | 'À' | 'Â' | 'Ã' | 'Ä' | 'Å' => 'A',
            'é' | 'è' | 'ê' | 'ë' => 'e',
            'É' | 'È' | 'Ê' | 'Ë' => 'E',
            'í' | 'ì' | 'î' | 'ï' => 'i',
            'Í' | 'Ì' | 'Î' | 'Ï' => 'I',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
            'Ó' | 'Ò' | 'Ô' | 'Õ' | 'Ö' => 'O',
            'ú' | 'ù' | 'û' | 'ü' => 'u',
            'Ú' | 'Ù' | 'Û' | 'Ü' => 'U',
            'ñ' => 'n',
            'Ñ' => 'N',
            'ç' => 'c',
            'Ç' => 'C',
            other => other,
        })
        .collect()
}
// `slugifyAppName`: minúsculas, sem acento, não-alfanumérico vira `-`,
// pontas aparadas e corte de 42 unidades UTF-16; vazio → `meu-app-calmon`.
fn slugify_app_name(name: &str) -> String {
    let lowered = strip_latin_diacritics(&name.to_lowercase());
    let mut slug = String::new();
    let mut pending_dash = false;
    for character in lowered.chars() {
        if character.is_ascii_lowercase() || character.is_ascii_digit() {
            if pending_dash && !slug.is_empty() {
                slug.push('-');
            }
            pending_dash = false;
            slug.push(character);
        } else {
            pending_dash = true;
        }
    }
    let sliced = js_slice(&slug, 42);
    if sliced.is_empty() {
        "meu-app-calmon".to_owned()
    } else {
        sliced
    }
}
// `buildPackageId`: `br.calmon.<slug sem hífens, máx. 28>`.
fn build_package_id(name: &str) -> String {
    let clean: String = slugify_app_name(name)
        .chars()
        .filter(|character| character.is_ascii_lowercase() || character.is_ascii_digit())
        .collect();
    let safe_suffix = if clean.starts_with(|character: char| character.is_ascii_lowercase()) {
        clean.clone()
    } else if clean.is_empty() {
        "appcalmon".to_owned()
    } else {
        format!("app{clean}")
    };
    format!("br.calmon.{}", js_slice(&safe_suffix, 28))
}
// `android | windows | both`; qualquer outro valor vira `both`.
pub(crate) fn normalize_app_platform(raw: &str) -> &'static str {
    match raw {
        "android" => "android",
        "windows" => "windows",
        _ => "both",
    }
}
fn habit_preset_regex() -> &'static regex::Regex {
    static REGEX: OnceLock<regex::Regex> = OnceLock::new();
    REGEX.get_or_init(|| {
        regex::Regex::new(r"\b(h[aá]bito|rotina|exerc[ií]cio|estudo|tarefa|meta|checklist)\b")
            .expect("regex de hábitos")
    })
}
fn agenda_preset_regex() -> &'static regex::Regex {
    static REGEX: OnceLock<regex::Regex> = OnceLock::new();
    REGEX.get_or_init(|| {
        regex::Regex::new(
            r"\b(agenda|cliente|sal[aã]o|cl[ií]nica|consulta|servi[cç]o|hor[aá]rio)\b",
        )
        .expect("regex de agenda")
    })
}
fn shopping_preset_regex() -> &'static regex::Regex {
    static REGEX: OnceLock<regex::Regex> = OnceLock::new();
    REGEX.get_or_init(|| {
        regex::Regex::new(r"\b(compra|mercado|supermercado|lista|carrinho|mantimento)\b")
            .expect("regex de compras")
    })
}
// `detectAppPresetFromPrompt`: heurística por palavra-chave no texto em
// minúsculas (default `vendas_loja`).
pub(crate) fn detect_app_preset_from_prompt(prompt: &str) -> String {
    let query = prompt.to_lowercase();
    if habit_preset_regex().is_match(&query) {
        return "habitos_diarios".to_owned();
    }
    if agenda_preset_regex().is_match(&query) {
        return "agenda_servicos".to_owned();
    }
    if shopping_preset_regex().is_match(&query) {
        return "lista_compras".to_owned();
    }
    "vendas_loja".to_owned()
}
// Campo com `required` explícito (AI path) ou ausente (presets).
fn app_field(
    key: &str,
    label: &str,
    field_type: &str,
    placeholder: Option<&str>,
    options: Option<&[&str]>,
) -> AppFieldSpec {
    AppFieldSpec {
        key: key.to_owned(),
        label: label.to_owned(),
        field_type: field_type.to_owned(),
        placeholder: placeholder.map(str::to_owned),
        options: options.map(|options| options.iter().map(|value| (*value).to_owned()).collect()),
        required: None,
    }
}
// Marca o campo como obrigatório (o Node só faz isso no primeiro campo).
fn required_field(mut field: AppFieldSpec) -> AppFieldSpec {
    field.required = Some(true);
    field
}
// Monta o blueprint com os campos derivados do nome.
#[allow(clippy::too_many_arguments)]
fn make_blueprint(
    name: &str,
    platform: &str,
    accent_color: &str,
    tagline: &str,
    description: &str,
    entity_name: &str,
    entity_plural: &str,
    primary_metric_label: &str,
    metric_mode: &str,
    value_field_key: Option<&str>,
    status_options: &[&str],
    fields: Vec<AppFieldSpec>,
    sample_items: Value,
    source: &str,
    model_used: &str,
) -> AppBlueprintSpec {
    AppBlueprintSpec {
        id: app_id(),
        name: name.to_owned(),
        slug: slugify_app_name(name),
        package_id: build_package_id(name),
        tagline: tagline.to_owned(),
        description: description.to_owned(),
        platform: platform.to_owned(),
        accent_color: accent_color.to_owned(),
        entity_name: entity_name.to_owned(),
        entity_plural: entity_plural.to_owned(),
        primary_metric_label: primary_metric_label.to_owned(),
        metric_mode: metric_mode.to_owned(),
        value_field_key: value_field_key.map(str::to_owned),
        status_options: status_options
            .iter()
            .map(|value| (*value).to_owned())
            .collect(),
        fields,
        sample_items: match sample_items {
            Value::Array(items) => items,
            _ => Vec::new(),
        },
        source: source.to_owned(),
        model_used: model_used.to_owned(),
        created_at: app_now_iso(),
    }
}
// `buildPresetAppBlueprint`: os quatro modelos prontos, campo a campo como no
// `appBuilderEngine.ts` (preset desconhecido → `vendas_loja`).
pub(crate) fn build_preset_app_blueprint(
    preset_id: &str,
    platform: &str,
    custom_name: Option<&str>,
    custom_accent: Option<&str>,
) -> AppBlueprintSpec {
    let custom_name = custom_name.map(str::trim).filter(|name| !name.is_empty());
    let custom_accent = custom_accent.filter(|accent| !accent.is_empty());
    if preset_id == "habitos_diarios" {
        let name = custom_name.unwrap_or("Meus Hábitos & Rotina");
        let accent = custom_accent.unwrap_or("#10b981");
        return make_blueprint(
            name,
            platform,
            accent,
            "Acompanhe sua rotina diária com clareza e foco",
            "Aplicativo leve de hábitos diários com marcação rápida, categorias e taxa de conclusão automática.",
            "Hábito",
            "Hábitos",
            "Concluídos hoje",
            "count_done",
            None,
            &["Pendente", "Concluído"],
            vec![
                required_field(app_field(
                    "titulo",
                    "Hábito ou meta",
                    "text",
                    Some("Ex.: Caminhar 30 minutos"),
                    None,
                )),
                app_field(
                    "categoria",
                    "Área",
                    "select",
                    None,
                    Some(&["Saúde", "Estudos", "Trabalho", "Casa"]),
                ),
                app_field("horario", "Horário ideal", "text", Some("Ex.: 07:30"), None),
            ],
            json!([
                { "id": "1", "titulo": "Beber 2L de água", "categoria": "Saúde", "horario": "Dia todo", "status": "Concluído", "done": true },
                { "id": "2", "titulo": "Praticar 15 min de inglês", "categoria": "Estudos", "horario": "08:00", "status": "Concluído", "done": true },
                { "id": "3", "titulo": "Revisar prioridades do dia", "categoria": "Trabalho", "horario": "09:00", "status": "Pendente", "done": false },
                { "id": "4", "titulo": "Caminhada leve ao ar livre", "categoria": "Saúde", "horario": "18:00", "status": "Pendente", "done": false }
            ]),
            "modelo_pronto",
            "rafael-template-builder",
        );
    }
    if preset_id == "agenda_servicos" {
        let name = custom_name.unwrap_or("Agenda de Clientes & Serviços");
        let accent = custom_accent.unwrap_or("#38bdf8");
        return make_blueprint(
            name,
            platform,
            accent,
            "Gestão prática de atendimentos, clientes e valores",
            "Controle seus atendimentos agendados, serviços realizados e faturamento previsto diretamente no celular ou Windows.",
            "Atendimento",
            "Atendimentos",
            "Total em atendimentos",
            "sum_currency",
            Some("valor"),
            &["Agendado", "Concluído", "Cancelado"],
            vec![
                required_field(app_field(
                    "titulo",
                    "Cliente",
                    "text",
                    Some("Ex.: Mariana Silva"),
                    None,
                )),
                required_field(app_field(
                    "servico",
                    "Serviço",
                    "text",
                    Some("Ex.: Consultoria / Manutenção"),
                    None,
                )),
                app_field("horario", "Data / Hora", "text", Some("Ex.: Hoje · 14:30"), None),
                app_field("valor", "Valor (R$)", "currency", Some("150"), None),
            ],
            json!([
                { "id": "1", "titulo": "Mariana Costa", "servico": "Atendimento Completo", "horario": "Hoje · 10:00", "valor": 180, "status": "Concluído", "done": true },
                { "id": "2", "titulo": "Carlos Eduardo", "servico": "Manutenção Preventiva", "horario": "Hoje · 14:30", "valor": 240, "status": "Agendado", "done": false },
                { "id": "3", "titulo": "Fernanda Lima", "servico": "Consultoria Express", "horario": "Amanhã · 09:00", "valor": 150, "status": "Agendado", "done": false }
            ]),
            "modelo_pronto",
            "rafael-template-builder",
        );
    }
    if preset_id == "lista_compras" {
        let name = custom_name.unwrap_or("Lista de Compras & Orçamento");
        let accent = custom_accent.unwrap_or("#a855f7");
        return make_blueprint(
            name,
            platform,
            accent,
            "Calcule seu carrinho antes de chegar ao caixa",
            "Adicione produtos, marque o que já está no carrinho e acompanhe o gasto estimado em tempo real.",
            "Item",
            "Itens",
            "Total estimado",
            "sum_currency",
            Some("valor"),
            &["Falta pegar", "No carrinho"],
            vec![
                required_field(app_field(
                    "titulo",
                    "Produto",
                    "text",
                    Some("Ex.: Café torrado 500g"),
                    None,
                )),
                app_field(
                    "categoria",
                    "Setor",
                    "select",
                    None,
                    Some(&["Mercearia", "Hortifruti", "Carnes", "Limpeza", "Bebidas"]),
                ),
                app_field(
                    "valor",
                    "Preço estimado (R$)",
                    "currency",
                    Some("24.90"),
                    None,
                ),
            ],
            json!([
                { "id": "1", "titulo": "Café Artesanal 500g", "categoria": "Mercearia", "valor": 28.9, "status": "No carrinho", "done": true },
                { "id": "2", "titulo": "Frutas da Semana", "categoria": "Hortifruti", "valor": 45, "status": "Falta pegar", "done": false },
                { "id": "3", "titulo": "Azeite Extra Virgem", "categoria": "Mercearia", "valor": 39.5, "status": "Falta pegar", "done": false }
            ]),
            "modelo_pronto",
            "rafael-template-builder",
        );
    }
    // Default: vendas_loja
    let name = custom_name.unwrap_or("Controle de Vendas da Loja");
    let accent = custom_accent.unwrap_or("#f97316");
    make_blueprint(
        name,
        platform,
        accent,
        "Registre vendas em segundos no Android ou Windows",
        "Aplicativo offline-first para registrar pedidos, formas de pagamento, clientes e acompanhar o caixa do dia.",
        "Venda",
        "Vendas",
        "Faturamento registrado",
        "sum_currency",
        Some("valor"),
        &["Pago", "A receber"],
        vec![
            required_field(app_field(
                "titulo",
                "Produto ou Pedido",
                "text",
                Some("Ex.: Kit Presente Premium"),
                None,
            )),
            app_field("cliente", "Cliente", "text", Some("Ex.: João Pedro"), None),
            app_field(
                "pagamento",
                "Pagamento",
                "select",
                None,
                Some(&["Pix", "Cartão Crédito", "Cartão Débito", "Dinheiro"]),
            ),
            required_field(app_field("valor", "Valor (R$)", "currency", Some("129.90"), None)),
        ],
        json!([
            { "id": "1", "titulo": "Fone Bluetooth Pro", "cliente": "Ana Beatriz", "pagamento": "Pix", "valor": 189.9, "status": "Pago", "done": true },
            { "id": "2", "titulo": "Carregador Turbo 65W", "cliente": "Lucas Rocha", "pagamento": "Cartão Crédito", "valor": 119.9, "status": "Pago", "done": true },
            { "id": "3", "titulo": "Suporte Notebook Alumínio", "cliente": "Carla Mendes", "pagamento": "Pix", "valor": 129, "status": "A receber", "done": false }
        ]),
        "modelo_pronto",
        "rafael-template-builder",
    )
}
// `escapeHtml`: &, <, > e aspas, nesta ordem.
fn escape_html(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}
// `text.replace(/<\/script/gi, '<\\/script')`: fecha a tag sem encerrar o
// `<script>` que embute o CONFIG.
fn escape_script_close(text: &str) -> String {
    let needle = "</script";
    let lower = text.to_ascii_lowercase();
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0;
    while let Some(position) = lower[cursor..].find(needle) {
        let start = cursor + position;
        out.push_str(&text[cursor..start]);
        out.push_str("<\\/script");
        cursor = start + needle.len();
    }
    out.push_str(&text[cursor..]);
    out
}
// `JSON.stringify(CONFIG)` do app interativo (ordem das chaves do Node).
fn serialize_app_config(spec: &AppBlueprintSpec) -> String {
    let mut config = Map::new();
    config.insert(
        "storageKey".to_owned(),
        Value::from(format!("calmon_app_{}", spec.slug)),
    );
    config.insert(
        "entityName".to_owned(),
        Value::from(spec.entity_name.clone()),
    );
    config.insert(
        "entityPlural".to_owned(),
        Value::from(spec.entity_plural.clone()),
    );
    config.insert(
        "primaryMetricLabel".to_owned(),
        Value::from(spec.primary_metric_label.clone()),
    );
    config.insert(
        "metricMode".to_owned(),
        Value::from(spec.metric_mode.clone()),
    );
    config.insert(
        "valueFieldKey".to_owned(),
        Value::from(
            spec.value_field_key
                .clone()
                .unwrap_or_else(|| "valor".to_owned()),
        ),
    );
    config.insert(
        "statusOptions".to_owned(),
        Value::Array(
            spec.status_options
                .iter()
                .cloned()
                .map(Value::from)
                .collect(),
        ),
    );
    config.insert(
        "fields".to_owned(),
        Value::Array(spec.fields.iter().map(AppFieldSpec::to_json).collect()),
    );
    config.insert(
        "sampleItems".to_owned(),
        Value::Array(spec.sample_items.clone()),
    );
    let raw = serde_json::to_string(&Value::Object(config)).unwrap_or_else(|_| "{}".to_owned());
    escape_script_close(&raw)
}
// `buildInteractiveAppHtml`: template exato do app web gerado (o mesmo CSS/JS
// do `appBuilderEngine.ts`, com nome, tagline, accent e CONFIG interpolados).
fn build_interactive_app_html(spec: &AppBlueprintSpec) -> String {
    let safe_name = escape_html(&spec.name);
    let safe_tagline = escape_html(&spec.tagline);
    let accent = {
        let raw = &spec.accent_color;
        let valid = raw.len() == 7
            && raw.starts_with('#')
            && raw[1..]
                .chars()
                .all(|character| character.is_ascii_hexdigit());
        if valid {
            raw.clone()
        } else {
            "#f97316".to_owned()
        }
    };
    let serialized_config = serialize_app_config(spec);
    let mut html = String::new();
    html.push_str(
        r##"<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="theme-color" content="#0b0d12" />
  <title>"##,
    );
    html.push_str(&safe_name);
    html.push_str(
        r##"</title>
  <style>
    :root {
      --bg: #0b0d12;
      --surface: #12161f;
      --surface-2: #191f2c;
      --border: rgba(255,255,255,0.09);
      --text: #f3f4f6;
      --muted: #9ca3af;
      --accent: "##,
    );
    html.push_str(&accent);
    html.push_str(
        r##";
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      min-height: 100vh;
    }
    .shell {
      max-width: 780px;
      margin: 0 auto;
      padding: 18px 16px 40px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    header {
      background: linear-gradient(135deg, rgba(255,255,255,0.04), rgba(255,255,255,0.01));
      border: 1px solid var(--border);
      border-top: 3px solid var(--accent);
      border-radius: 14px;
      padding: 16px;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
    }
    h1 { margin: 0; font-size: 1.15rem; letter-spacing: -0.02em; }
    .tagline { margin: 4px 0 0; font-size: 0.82rem; color: var(--muted); }
    .metrics {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: 10px;
    }
    .metric-card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 12px 14px;
    }
    .metric-label { font-size: 0.72rem; color: var(--muted); }
    .metric-value { font-size: 1.25rem; font-weight: 700; margin-top: 4px; font-variant-numeric: tabular-nums; }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .form-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 8px;
    }
    label { display: flex; flex-direction: column; gap: 4px; font-size: 0.74rem; color: var(--muted); }
    input, select {
      background: var(--bg);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 9px;
      padding: 9px 10px;
      font-size: 0.85rem;
      outline: none;
    }
    input:focus, select:focus { border-color: var(--accent); }
    .btn {
      border: none;
      border-radius: 9px;
      padding: 10px 14px;
      font-size: 0.84rem;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-primary { background: var(--accent); color: #ffffff; }
    .btn-ghost { background: var(--surface-2); color: var(--text); border: 1px solid var(--border); }
    .toolbar { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .toolbar input { flex: 1; min-width: 160px; }
    .list { display: flex; flex-direction: column; gap: 8px; }
    .item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 11px;
      padding: 11px 12px;
    }
    .item.is-done { opacity: 0.72; }
    .item-title { font-weight: 600; font-size: 0.9rem; }
    .item-meta { font-size: 0.76rem; color: var(--muted); margin-top: 2px; }
    .item-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
    .val { font-weight: 700; font-variant-numeric: tabular-nums; color: var(--accent); font-size: 0.88rem; }
  </style>
</head>
<body>
  <div class="shell">
    <header>
      <div>
        <h1>"##,
    );
    html.push_str(&safe_name);
    html.push_str(
        r##"</h1>
        <p class="tagline">"##,
    );
    html.push_str(&safe_tagline);
    html.push_str(
        r##"</p>
      </div>
      <button type="button" class="btn btn-ghost" id="btn-csv">Exportar CSV</button>
    </header>
    <section class="metrics" id="metrics"></section>
    <form class="card" id="entry-form">
      <strong style="font-size: 0.88rem;">Novo registro</strong>
      <div class="form-grid" id="form-fields"></div>
      <div style="display:flex; justify-content:flex-end;">
        <button type="submit" class="btn btn-primary" id="btn-add">Adicionar</button>
      </div>
    </form>
    <section class="card">
      <div class="toolbar">
        <input type="search" id="search" placeholder="Buscar registros..." aria-label="Buscar registros" />
      </div>
      <div class="list" id="list"></div>
    </section>
  </div>
  <script>
    const CONFIG = "##,
    );
    html.push_str(&serialized_config);
    html.push_str(
        r##";
    function loadItems() {
      try {
        const saved = localStorage.getItem(CONFIG.storageKey);
        if (saved) return JSON.parse(saved);
      } catch (e) {}
      return CONFIG.sampleItems.slice();
    }
    let items = loadItems();
    function saveItems() {
      try { localStorage.setItem(CONFIG.storageKey, JSON.stringify(items)); } catch (e) {}
    }
    function fmtBRL(n) {
      return Number(n || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    }
    function renderFields() {
      const wrap = document.getElementById('form-fields');
      wrap.innerHTML = '';
      CONFIG.fields.forEach((f) => {
        const label = document.createElement('label');
        label.textContent = f.label;
        let el;
        if (f.type === 'select') {
          el = document.createElement('select');
          (f.options || []).forEach((opt) => {
            const o = document.createElement('option');
            o.value = opt;
            o.textContent = opt;
            el.appendChild(o);
          });
        } else {
          el = document.createElement('input');
          el.type = f.type === 'number' || f.type === 'currency' ? 'number' : 'text';
          if (f.type === 'currency') el.step = '0.01';
          el.placeholder = f.placeholder || '';
          if (f.required) el.required = true;
        }
        el.name = f.key;
        label.appendChild(el);
        wrap.appendChild(label);
      });
      document.getElementById('btn-add').textContent = 'Adicionar ' + CONFIG.entityName;
    }
    function renderMetrics() {
      const total = items.length;
      const done = items.filter((i) => i.done).length;
      const sum = items.reduce((acc, i) => acc + (Number(i[CONFIG.valueFieldKey]) || 0), 0);
      const primary = CONFIG.metricMode === 'sum_currency'
        ? fmtBRL(sum)
        : CONFIG.metricMode === 'count_done'
          ? done + ' / ' + total
          : String(total);
      document.getElementById('metrics').innerHTML =
        '<div class="metric-card"><div class="metric-label">' + CONFIG.primaryMetricLabel + '</div><div class="metric-value">' + primary + '</div></div>' +
        '<div class="metric-card"><div class="metric-label">Total de ' + CONFIG.entityPlural + '</div><div class="metric-value">' + total + '</div></div>' +
        '<div class="metric-card"><div class="metric-label">Concluídos</div><div class="metric-value">' + done + '</div></div>';
    }
    function renderList() {
      const q = (document.getElementById('search').value || '').toLowerCase().trim();
      const wrap = document.getElementById('list');
      const filtered = items.filter((it) => !q || JSON.stringify(it).toLowerCase().includes(q));
      if (filtered.length === 0) {
        wrap.innerHTML = '<div style="text-align:center;color:var(--muted);font-size:0.84rem;padding:18px;">Nenhum registro encontrado.</div>';
        return;
      }
      wrap.innerHTML = '';
      filtered.forEach((it) => {
        const row = document.createElement('div');
        row.className = 'item' + (it.done ? ' is-done' : '');
        const info = document.createElement('div');
        const title = document.createElement('div');
        title.className = 'item-title';
        title.textContent = String(it.titulo || it[CONFIG.fields[0].key] || 'Item');
        const metaParts = CONFIG.fields.slice(1)
          .filter((f) => f.key !== CONFIG.valueFieldKey && it[f.key])
          .map((f) => it[f.key]);
        if (it.status) metaParts.push(it.status);
        const meta = document.createElement('div');
        meta.className = 'item-meta';
        meta.textContent = metaParts.join(' · ');
        info.appendChild(title);
        info.appendChild(meta);
        const actions = document.createElement('div');
        actions.className = 'item-actions';
        if (it[CONFIG.valueFieldKey] !== undefined && it[CONFIG.valueFieldKey] !== '') {
          const val = document.createElement('span');
          val.className = 'val';
          val.textContent = fmtBRL(it[CONFIG.valueFieldKey]);
          actions.appendChild(val);
        }
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'btn btn-ghost';
        toggleBtn.textContent = it.done ? 'Reabrir' : 'Concluir';
        toggleBtn.onclick = () => {
          it.done = !it.done;
          it.status = it.done ? (CONFIG.statusOptions[CONFIG.statusOptions.length - 1] || 'Concluído') : (CONFIG.statusOptions[0] || 'Pendente');
          saveItems();
          renderMetrics();
          renderList();
        };
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-ghost';
        delBtn.textContent = '✕';
        delBtn.ariaLabel = 'Remover';
        delBtn.onclick = () => {
          items = items.filter((x) => x.id !== it.id);
          saveItems();
          renderMetrics();
          renderList();
        };
        actions.appendChild(toggleBtn);
        actions.appendChild(delBtn);
        row.appendChild(info);
        row.appendChild(actions);
        wrap.appendChild(row);
      });
    }
    document.getElementById('entry-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const item = { id: String(Date.now()), done: false, status: CONFIG.statusOptions[0] || 'Ativo' };
      CONFIG.fields.forEach((f) => {
        const raw = fd.get(f.key);
        item[f.key] = (f.type === 'number' || f.type === 'currency') ? Number(raw || 0) : String(raw || '').trim();
      });
      items.unshift(item);
      saveItems();
      e.target.reset();
      renderMetrics();
      renderList();
    });
    document.getElementById('search').addEventListener('input', renderList);
    document.getElementById('btn-csv').addEventListener('click', () => {
      const keys = CONFIG.fields.map((f) => f.key).concat(['status']);
      const rows = [keys.join(',')].concat(items.map((it) => keys.map((k) => '"' + String(it[k] ?? '').replace(/"/g, '""') + '"').join(',')));
      const blob = new Blob(['\uFEFF' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = CONFIG.storageKey + '.csv';
      a.click();
    });
    renderFields();
    renderMetrics();
    renderList();
  </script>
</body>
</html>
"##,
    );
    html
}
// `JSON.stringify(value, null, 2)`.
fn json_pretty(value: &Value) -> String {
    serde_json::to_string_pretty(value).unwrap_or_else(|_| "null".to_owned())
}
// `JSON.stringify(value)`.
fn json_compact(value: &Value) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "null".to_owned())
}
// Template do `electron/main.cjs` (`__APP_TITLE__` recebe o literal JS do nome).
const ELECTRON_MAIN_TEMPLATE: &str = r#"const path = require('node:path');
const { app, BrowserWindow } = require('electron');
function createMainWindow() {
  const win = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 420,
    minHeight: 560,
    title: __APP_TITLE__,
    backgroundColor: '#0b0d12',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'www', 'index.html'));
}
app.whenReady().then(() => {
  createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
"#;
// Template do `electron/preload.cjs`.
const ELECTRON_PRELOAD_TEMPLATE: &str = r#"const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('calmonDesktopApp', {
  appName: __APP_NAME__,
  platform: process.platform,
});
"#;
// `buildAppProjectFiles`: arquivos do projeto gerado, na mesma ordem do Node.
pub(crate) fn build_app_project_files(spec: &AppBlueprintSpec) -> Vec<GeneratedProjectFile> {
    let include_android = matches!(spec.platform.as_str(), "android" | "both");
    let include_windows = matches!(spec.platform.as_str(), "windows" | "both");
    let mut scripts = Map::new();
    scripts.insert("preview".to_owned(), Value::from("npx serve www"));
    let mut dependencies = Map::new();
    let mut dev_dependencies = Map::new();
    if include_android {
        dependencies.insert("@capacitor/core".to_owned(), Value::from("^6.1.2"));
        dependencies.insert("@capacitor/android".to_owned(), Value::from("^6.1.2"));
        dev_dependencies.insert("@capacitor/cli".to_owned(), Value::from("^6.1.2"));
        scripts.insert(
            "android:init".to_owned(),
            Value::from("npx cap add android"),
        );
        scripts.insert(
            "android:sync".to_owned(),
            Value::from("npx cap sync android"),
        );
        scripts.insert(
            "android:open".to_owned(),
            Value::from("npx cap open android"),
        );
    }
    if include_windows {
        dev_dependencies.insert("electron".to_owned(), Value::from("^33.2.0"));
        dev_dependencies.insert("electron-builder".to_owned(), Value::from("^25.1.8"));
        scripts.insert("win:dev".to_owned(), Value::from("electron ."));
        scripts.insert(
            "win:exe".to_owned(),
            Value::from("electron-builder --win nsis"),
        );
    }
    let mut pkg = Map::new();
    pkg.insert("name".to_owned(), Value::from(spec.slug.clone()));
    pkg.insert("version".to_owned(), Value::from("1.0.0"));
    pkg.insert(
        "description".to_owned(),
        Value::from(spec.description.clone()),
    );
    pkg.insert("private".to_owned(), Value::Bool(true));
    if include_windows {
        pkg.insert("main".to_owned(), Value::from("electron/main.cjs"));
    }
    pkg.insert("scripts".to_owned(), Value::Object(scripts));
    pkg.insert("dependencies".to_owned(), Value::Object(dependencies));
    pkg.insert(
        "devDependencies".to_owned(),
        Value::Object(dev_dependencies),
    );
    if include_windows {
        pkg.insert(
            "build".to_owned(),
            json!({
                "appId": spec.package_id,
                "productName": spec.name,
                "files": ["www/**/*", "electron/**/*", "package.json"],
                "win": { "target": ["nsis"] },
                "nsis": { "oneClick": false, "allowToChangeInstallationDirectory": true }
            }),
        );
    }
    let manifest = json!({
        "name": spec.name,
        "short_name": js_slice(&spec.name, 14),
        "description": spec.description,
        "start_url": "./index.html",
        "display": "standalone",
        "background_color": "#0b0d12",
        "theme_color": spec.accent_color,
    });
    let mut files = vec![
        GeneratedProjectFile {
            path: "www/index.html".to_owned(),
            language: "html",
            content: build_interactive_app_html(spec),
        },
        GeneratedProjectFile {
            path: "www/manifest.webmanifest".to_owned(),
            language: "json",
            content: json_pretty(&manifest),
        },
        GeneratedProjectFile {
            path: "package.json".to_owned(),
            language: "json",
            content: json_pretty(&Value::Object(pkg)),
        },
    ];
    if include_android {
        files.push(GeneratedProjectFile {
            path: "capacitor.config.json".to_owned(),
            language: "json",
            content: json_pretty(&json!({
                "appId": spec.package_id,
                "appName": spec.name,
                "webDir": "www",
                "bundledWebRuntime": false,
                "android": {
                    "allowMixedContent": false,
                    "backgroundColor": "#0b0d12"
                }
            })),
        });
    }
    if include_windows {
        let app_title = json_compact(&Value::from(spec.name.clone()));
        files.push(GeneratedProjectFile {
            path: "electron/main.cjs".to_owned(),
            language: "javascript",
            content: ELECTRON_MAIN_TEMPLATE.replace("__APP_TITLE__", &app_title),
        });
        files.push(GeneratedProjectFile {
            path: "electron/preload.cjs".to_owned(),
            language: "javascript",
            content: ELECTRON_PRELOAD_TEMPLATE.replace("__APP_NAME__", &app_title),
        });
    }
    let platform_text = match spec.platform.as_str() {
        "both" => "Android (.apk / .aab) + Windows (.exe)",
        "android" => "Android (.apk / .aab)",
        _ => "Windows (.exe)",
    };
    let mut guide = vec![
        format!("# {} — Guia Passo a Passo", spec.name),
        String::new(),
        format!("> {}", spec.description),
        String::new(),
        format!("- **Pacote / ID**: `{}`", spec.package_id),
        format!("- **Plataforma alvo**: {platform_text}"),
        String::new(),
        "## 1. Testar imediatamente no computador".to_owned(),
        "1. Extraia este arquivo `.zip` em uma pasta limpa.".to_owned(),
        "2. Abra a pasta `www/` e dê duplo clique em `index.html` (ou rode `npm run preview` no terminal).".to_owned(),
        "3. Todos os dados são salvos localmente no aparelho (`localStorage`) e podem ser exportados em CSV.".to_owned(),
        String::new(),
    ];
    if include_android {
        guide.extend(
            [
                "## 2. Gerar o aplicativo Android (.apk / .aab)",
                "**Pré-requisitos**: Node.js 20+ e Android Studio instalado.",
                "```bash",
                "npm install",
                "npm run android:init",
                "npm run android:sync",
                "npm run android:open",
                "```",
                "No **Android Studio**:",
                "1. Aguarde a sincronização do Gradle terminar.",
                "2. Para instalar direto no seu celular: clique em **Build → Build Bundle(s) / APK(s) → Build APK(s)**.",
                "3. Para publicar na Google Play Store: clique em **Build → Generate Signed Bundle / APK → Android App Bundle (.aab)**.",
                "",
            ]
            .into_iter()
            .map(str::to_owned),
        );
    }
    if include_windows {
        guide.extend(
            [
                if include_android {
                    "## 3. Gerar o instalador Windows (.exe)"
                } else {
                    "## 2. Gerar o instalador Windows (.exe)"
                },
                "**Pré-requisitos**: Node.js 20+ no Windows.",
                "```bash",
                "npm install",
                "npm run win:dev   # Testa a janela nativa do Windows",
                "npm run win:exe   # Gera o instalador .exe na pasta dist/",
                "```",
                "O instalador pronto estará dentro da pasta `dist/` com extensão `.exe`, pronto para distribuir ou instalar no seu PC.",
                "",
            ]
            .into_iter()
            .map(str::to_owned),
        );
    }
    files.push(GeneratedProjectFile {
        path: "README_GUIA_PASSO_A_PASSO.md".to_owned(),
        language: "markdown",
        content: guide.join("\n"),
    });
    files
}
// Empacota os arquivos no ZIP `slug/<path>` com o [`ZipWriter`] portado.
///
// O jszip do Node inclui entradas de diretório para cada pasta criada (na
// ordem em que aparecem); aqui a mesma sequência é reproduzida. Diferença
// declarada: entradas armazenadas (método 0) em vez de DEFLATE.
pub(crate) fn package_app_zip(
    slug: &str,
    files: &[GeneratedProjectFile],
) -> Result<Vec<u8>, ZipError> {
    let modified_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0);
    let root = if slug.is_empty() {
        "meu-app-calmon"
    } else {
        slug
    };
    let mut writer = ZipWriter::new();
    let mut created: std::collections::HashSet<String> = std::collections::HashSet::new();
    writer.add_directory(root, modified_ms)?;
    created.insert(root.to_owned());
    for file in files {
        let segments: Vec<&str> = file.path.split('/').collect();
        let mut prefix = root.to_owned();
        for segment in &segments[..segments.len().saturating_sub(1)] {
            prefix.push('/');
            prefix.push_str(segment);
            if created.insert(prefix.clone()) {
                writer.add_directory(&prefix, modified_ms)?;
            }
        }
        writer.add_entry(
            &format!("{root}/{}", file.path),
            file.content.as_bytes(),
            modified_ms,
        )?;
    }
    writer.finish()
}
// ------------------------------------------------------ apps: geração e estado
// Instrução de sistema do runtime injetado quando o construtor usa IA.
const APP_AI_SYSTEM: &str =
    "Você é o Rafael, arquiteto de aplicativos Android & Windows em português do Brasil.";
// Prompt do construtor com IA (mesmo texto do Node; o JSON é pedido no corpo).
fn app_ai_prompt(prompt: &str, name: Option<&str>) -> String {
    let subject = if !prompt.is_empty() {
        prompt.to_owned()
    } else if let Some(name) = name.filter(|name| !name.is_empty()) {
        name.to_owned()
    } else {
        "Gestor Pessoal".to_owned()
    };
    format!(
        r#"Você é o Rafael, arquiteto de aplicativos Android & Windows em português do Brasil.
Projete um aplicativo prático e enxuto para: "{subject}".
Retorne um JSON estruturado com:
- name: nome curto e amigável do app
- tagline: frase curta de 1 linha explicando o benefício
- description: resumo de 1-2 frases
- entityName: nome singular do registro (ex.: "Pedido", "Tarefa", "Cliente", "Despesa")
- entityPlural: plural (ex.: "Pedidos", "Tarefas")
- primaryMetricLabel: rótulo do KPI principal
- metricMode: "sum_currency" (se tiver valor em R$), "count_done" (se for checklist/hábitos) ou "count_all"
- fields: 3 a 4 campos (o primeiro SEMPRE com key="titulo" e type="text"; se metricMode="sum_currency", inclua um campo com key="valor" e type="currency"). Tipos válidos: "text" | "number" | "currency" | "select".
- sampleTitles: 3 exemplos realistas de títulos em português
- sampleValues: 3 valores numéricos correspondentes (ou 0 se não for monetário)"#
    )
}
// `JSON.parse` da resposta da IA; vazio vira `{}` como no Node. Cerca markdown
// é tolerada (o Node usa `responseMimeType: application/json` e não precisa).
fn parse_app_ai_json(text: &str) -> Result<Value, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Ok(json!({}));
    }
    let first_error = match serde_json::from_str::<Value>(trimmed) {
        Ok(parsed) => return Ok(parsed),
        Err(error) => error,
    };
    let unfenced = trimmed
        .strip_prefix("```")
        .map(|inner| {
            inner
                .trim_start_matches(|character: char| character.is_ascii_alphabetic())
                .trim()
        })
        .and_then(|inner| inner.strip_suffix("```"))
        .map(str::trim);
    if let Some(inner) = unfenced {
        if let Ok(parsed) = serde_json::from_str::<Value>(inner) {
            return Ok(parsed);
        }
    }
    Err(first_error.to_string())
}
// `String(value || fallback)` sobre um campo do JSON.
fn js_field_string(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}
// `Number(value)` do JS (subset: null/bool/número/string).
fn js_number_value(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(boolean) => {
            if *boolean {
                1.0
            } else {
                0.0
            }
        }
        Value::Number(number) => number.as_f64().unwrap_or(f64::NAN),
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                0.0
            } else {
                trimmed.parse::<f64>().unwrap_or(f64::NAN)
            }
        }
        _ => f64::NAN,
    }
}
// Número JSON como o JS: inteiro quando integral (NaN vira null).
fn number_to_json(number: f64) -> Value {
    if number.is_finite() && number.fract() == 0.0 && number.abs() < 9.007_199_254_740_992e15 {
        Value::from(number as i64)
    } else {
        Value::from(number)
    }
}
// Campo vindo da IA (`rawFields.map` do `appBuilderServer.ts`).
fn ai_field(index: usize, field: &Value) -> AppFieldSpec {
    let key = if index == 0 {
        "titulo".to_owned()
    } else {
        let raw = match field.get("key") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => format!("campo_{index}"),
        };
        let replaced: String = raw
            .to_lowercase()
            .chars()
            .map(|character| {
                if character.is_ascii_lowercase() || character.is_ascii_digit() || character == '_'
                {
                    character
                } else {
                    '_'
                }
            })
            .collect();
        if replaced.is_empty() {
            format!("campo_{index}")
        } else {
            replaced
        }
    };
    let label = match field.get("label") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => format!("Campo {}", index + 1),
    };
    let field_type = match field.get("type").and_then(Value::as_str) {
        Some("number") => "number",
        Some("currency") => "currency",
        Some("select") => "select",
        _ => "text",
    }
    .to_owned();
    let placeholder = field
        .get("placeholder")
        .filter(|value| js_truthy(value))
        .map(js_string);
    let options = if field_type == "select" {
        match field.get("options").and_then(Value::as_array) {
            Some(options) if !options.is_empty() => Some(options.iter().map(js_string).collect()),
            _ => Some(vec!["Padrão".to_owned(), "Prioritário".to_owned()]),
        }
    } else {
        None
    };
    AppFieldSpec {
        key,
        label,
        field_type,
        placeholder,
        options,
        required: Some(index == 0),
    }
}
// `generateAppBlueprint` no ramo `useAi`: o JSON do modelo vira o blueprint.
fn blueprint_from_ai(
    parsed: &Value,
    prompt: &str,
    name: Option<&str>,
    platform: &str,
    accent_color: Option<&str>,
    model_used: &str,
) -> AppBlueprintSpec {
    let app_name = {
        let from_input = name
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .map(str::to_owned);
        let from_model = parsed
            .get("name")
            .filter(|value| js_truthy(value))
            .map(js_string);
        js_slice(
            &from_input
                .or(from_model)
                .unwrap_or_else(|| "Meu App calmon".to_owned()),
            52,
        )
    };
    let metric_mode = match parsed.get("metricMode").and_then(Value::as_str) {
        Some("sum_currency") => "sum_currency",
        Some("count_done") => "count_done",
        _ => "count_all",
    }
    .to_owned();
    let raw_fields: Vec<AppFieldSpec> = match parsed.get("fields").and_then(Value::as_array) {
        Some(fields) if fields.len() >= 2 => fields
            .iter()
            .take(4)
            .enumerate()
            .map(|(index, field)| ai_field(index, field))
            .collect(),
        _ => vec![
            AppFieldSpec {
                key: "titulo".to_owned(),
                label: "Descrição".to_owned(),
                field_type: "text".to_owned(),
                placeholder: Some("Digite aqui...".to_owned()),
                options: None,
                required: Some(true),
            },
            AppFieldSpec {
                key: "categoria".to_owned(),
                label: "Categoria".to_owned(),
                field_type: "select".to_owned(),
                placeholder: None,
                options: Some(vec!["Geral".to_owned(), "Importante".to_owned()]),
                required: None,
            },
        ],
    };
    let value_field_key = raw_fields
        .iter()
        .find(|field| field.field_type == "currency")
        .map(|field| field.key.clone());
    let titles: Vec<String> = match parsed.get("sampleTitles").and_then(Value::as_array) {
        Some(titles) if !titles.is_empty() => titles.iter().take(3).map(js_string).collect(),
        _ => vec![
            "Primeiro exemplo pronto".to_owned(),
            "Segundo item cadastrado".to_owned(),
            "Terceiro registro".to_owned(),
        ],
    };
    let values: Vec<Value> = parsed
        .get("sampleValues")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let sample_items: Vec<Value> = titles
        .iter()
        .enumerate()
        .map(|(index, title)| {
            let mut record = Map::new();
            record.insert("id".to_owned(), Value::from((index + 1).to_string()));
            record.insert("titulo".to_owned(), Value::from(title.clone()));
            record.insert(
                "status".to_owned(),
                Value::from(if index == 0 { "Concluído" } else { "Ativo" }),
            );
            record.insert("done".to_owned(), Value::Bool(index == 0));
            for field in raw_fields.iter().skip(1) {
                let value = match field.field_type.as_str() {
                    "currency" | "number" => match values.get(index) {
                        Some(value) if !value.is_null() => number_to_json(js_number_value(value)),
                        _ => Value::from(((index + 1) * 75) as i64),
                    },
                    "select" => match &field.options {
                        Some(options) if !options.is_empty() => {
                            Value::from(options[index % options.len()].clone())
                        }
                        _ => Value::from(
                            field
                                .placeholder
                                .clone()
                                .unwrap_or_else(|| "Exemplo".to_owned()),
                        ),
                    },
                    _ => Value::from(
                        field
                            .placeholder
                            .clone()
                            .unwrap_or_else(|| "Exemplo".to_owned()),
                    ),
                };
                record.insert(field.key.clone(), value);
            }
            Value::Object(record)
        })
        .collect();
    let description = match parsed.get("description") {
        Some(value) if js_truthy(value) => js_string(value),
        _ if !prompt.is_empty() => prompt.to_owned(),
        _ => app_name.clone(),
    };
    make_blueprint(
        &app_name,
        platform,
        accent_color.unwrap_or("#f97316"),
        &js_field_string(
            parsed.get("tagline"),
            "Criado sob medida no Construtor de Apps calmon",
        ),
        &description,
        &js_field_string(parsed.get("entityName"), "Registro"),
        &js_field_string(parsed.get("entityPlural"), "Registros"),
        &js_field_string(parsed.get("primaryMetricLabel"), "Resumo"),
        &metric_mode,
        value_field_key.as_deref(),
        &["Ativo", "Concluído"],
        raw_fields,
        Value::Array(sample_items),
        // Mesmo enum de origem do Node (o front lê o rótulo da IA).
        "gemini_ai",
        model_used,
    )
}
// `useAi` com o runtime OpenAI-compatible injetado. Sem runtime → 400 com a
// mensagem no envelope `{error}` do Node.
async fn generate_app_blueprint_with_ai(
    state: &AppState,
    prompt: &str,
    name: Option<&str>,
    platform: &str,
    accent_color: Option<&str>,
) -> Result<AppBlueprintSpec, StudiosError> {
    let runtime = state.assistant_loop.clone().ok_or_else(|| StudiosError::Body {
        status: StatusCode::BAD_REQUEST,
        body: json!({
            "error": "Runtime de IA não configurado no servidor (CALMON_RUST_ASSISTANT_LOOP). Configure o provedor ou use um Modelo Pronto."
        }),
    })?;
    let request = app_ai_prompt(prompt, name);
    let text = crate::routes::chat::plain_inference(
        &runtime.client,
        &runtime.model,
        APP_AI_SYSTEM,
        &request,
    )
    .await
    .map_err(|message| StudiosError::Body {
        status: StatusCode::BAD_REQUEST,
        body: json!({ "error": message }),
    })?;
    let parsed = parse_app_ai_json(&text).map_err(|message| StudiosError::Body {
        status: StatusCode::BAD_REQUEST,
        body: json!({ "error": message }),
    })?;
    Ok(blueprint_from_ai(
        &parsed,
        prompt,
        name,
        platform,
        accent_color,
        &runtime.model,
    ))
}
// Projetos gravados no namespace `app_projects_rust` (vazio quando ausente).
pub(crate) fn load_app_projects(repo: &StudiosRepository) -> Result<Vec<Value>, StorageError> {
    match repo.load_snapshot(APP_PROJECTS_NAMESPACE)? {
        Some(Value::Array(items)) => Ok(items),
        _ => Ok(Vec::new()),
    }
}
// Item de `GET /apps`/resposta do scaffold a partir do registro persistido.
fn app_project_view(item: &Value) -> Value {
    let blueprint = item.get("blueprint").cloned().unwrap_or(Value::Null);
    let files = item
        .get("files")
        .cloned()
        .unwrap_or_else(|| Value::Array(Vec::new()));
    let preview_html = files
        .as_array()
        .and_then(|files| {
            files
                .iter()
                .find(|file| file.get("path").and_then(Value::as_str) == Some("www/index.html"))
        })
        .and_then(|file| file.get("content"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let id = blueprint.get("id").and_then(Value::as_str).unwrap_or("");
    let zip_size_bytes = item
        .get("zip_size_bytes")
        .and_then(Value::as_i64)
        .or_else(|| {
            item.get("zip_base64")
                .and_then(Value::as_str)
                .and_then(base64_decode)
                .map(|bytes| bytes.len() as i64)
        })
        .unwrap_or(0);
    json!({
        "blueprint": blueprint,
        "files": files,
        "preview_html": preview_html,
        "download_zip_url": format!("/api/v1/apps/{id}/download"),
        "zip_size_bytes": zip_size_bytes,
    })
}
// 23. `GET /apps`: presets estáticos + projetos persistidos, ordenados por
//     `createdAt` decrescente com o comparador do Node.
async fn list_apps(State(state): State<AppState>) -> Result<Json<Value>, StudiosError> {
    let mut items = run_read(&state, |repo| {
        let stored = load_app_projects(repo)?;
        Ok(stored.iter().map(app_project_view).collect::<Vec<Value>>())
    })
    .await?;
    items.sort_by(|a, b| {
        let created_a = a
            .pointer("/blueprint/createdAt")
            .and_then(Value::as_str)
            .unwrap_or("");
        let created_b = b
            .pointer("/blueprint/createdAt")
            .and_then(Value::as_str)
            .unwrap_or("");
        // `(a, b) => (a.blueprint.createdAt < b.blueprint.createdAt ? 1 : -1)`.
        if created_a < created_b {
            std::cmp::Ordering::Greater
        } else {
            std::cmp::Ordering::Less
        }
    });
    Ok(Json(json!({ "presets": app_presets(), "items": items })))
}
// 24. `POST /apps/scaffold`: gera blueprint + arquivos (IA opcional), empacota
//     o ZIP e persiste o projeto sob o lease, com o teto de 15.
async fn scaffold_app(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, StudiosError> {
    let body = body_value(body);
    let prompt = string_or(body.get("prompt"), "").trim().to_owned();
    let preset_id = match body.get("presetId") {
        Some(value) if js_truthy(value) => Some(js_string(value)),
        _ => None,
    };
    let name = match body.get("name") {
        Some(value) if js_truthy(value) => {
            let trimmed = js_string(value).trim().to_owned();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed)
            }
        }
        _ => None,
    };
    let platform = normalize_app_platform(&string_or(body.get("platform"), "both"));
    let accent_color = match body.get("accentColor") {
        Some(value) if js_truthy(value) => Some(js_string(value)),
        _ => None,
    };
    let use_ai = body.get("useAi").map(js_truthy).unwrap_or(false);
    let blueprint = if use_ai {
        generate_app_blueprint_with_ai(
            &state,
            &prompt,
            name.as_deref(),
            platform,
            accent_color.as_deref(),
        )
        .await?
    } else {
        let preset = preset_id.unwrap_or_else(|| detect_app_preset_from_prompt(&prompt));
        let custom_name = name.clone().or_else(|| {
            if prompt.is_empty() {
                None
            } else {
                Some(js_slice(&prompt, 48))
            }
        });
        build_preset_app_blueprint(
            &preset,
            platform,
            custom_name.as_deref(),
            accent_color.as_deref(),
        )
    };
    let files = build_app_project_files(&blueprint);
    let zip = package_app_zip(&blueprint.slug, &files).map_err(|error| StudiosError::Body {
        status: StatusCode::BAD_REQUEST,
        body: json!({
            "error": format!("Não foi possível gerar o projeto do aplicativo: {error}")
        }),
    })?;
    let zip_size_bytes = zip.len();
    let preview_html = files
        .iter()
        .find(|file| file.path == "www/index.html")
        .map(|file| file.content.clone())
        .unwrap_or_default();
    let blueprint_json = blueprint.to_json();
    let files_json: Vec<Value> = files.iter().map(GeneratedProjectFile::to_json).collect();
    let stored = json!({
        "blueprint": blueprint_json,
        "files": files_json,
        "zip_base64": base64_encode(&zip),
        "zip_size_bytes": zip_size_bytes,
    });
    let id = blueprint.id.clone();
    let id_for_write = id.clone();
    let stored_for_write = stored.clone();
    run_write(&state, move |repo| {
        let now = repo.now_iso()?;
        let mut items = load_app_projects(repo)?;
        let position = items.iter().position(|item| {
            item.pointer("/blueprint/id").and_then(Value::as_str) == Some(id_for_write.as_str())
        });
        match position {
            // `Map.set` de um id existente mantém a posição.
            Some(index) => items[index] = stored_for_write.clone(),
            None => items.push(stored_for_write.clone()),
        }
        if items.len() > APP_PROJECTS_LIMIT {
            items.remove(0);
        }
        repo.save_snapshot(APP_PROJECTS_NAMESPACE, &Value::Array(items), &now)
    })
    .await?;
    Ok(Json(json!({
        "blueprint": stored["blueprint"].clone(),
        "files": stored["files"].clone(),
        "preview_html": preview_html,
        "download_zip_url": format!("/api/v1/apps/{id}/download"),
        "zip_size_bytes": zip_size_bytes,
    })))
}
// 25. `GET /apps/:id/download`: ZIP binário do projeto com os cabeçalhos do
//     Node; projeto ausente → 404 `{error}`.
async fn download_app(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, StudiosError> {
    let path = storage_path(&state)?;
    let key = id.clone();
    let found = tokio::task::spawn_blocking(
        move || -> Result<Option<(Vec<u8>, String)>, StorageError> {
            let repo = StudiosRepository::read_only(&path)?;
            let items = load_app_projects(&repo)?;
            let Some(item) = items.iter().find(|item| {
                item.pointer("/blueprint/id").and_then(Value::as_str) == Some(key.as_str())
            }) else {
                return Ok(None);
            };
            let bytes = item
                .get("zip_base64")
                .and_then(Value::as_str)
                .and_then(base64_decode)
                .ok_or_else(|| {
                    StorageError::InvalidPath(
                        "ZIP do projeto de aplicativo ausente ou inválido no snapshot app_projects_rust."
                            .to_owned(),
                    )
                })?;
            let blueprint = item.get("blueprint").cloned().unwrap_or(Value::Null);
            let slug = blueprint.get("slug").and_then(Value::as_str).unwrap_or("");
            let platform = blueprint
                .get("platform")
                .and_then(Value::as_str)
                .unwrap_or("");
            Ok(Some((bytes, format!("{slug}-{platform}.zip"))))
        },
    )
    .await
    .map_err(|error| {
        ApiError::internal(format!("Tarefa de leitura de apps falhou: {error}"))
    })?
    .map_err(storage_error)?;
    let Some((bytes, filename)) = found else {
        return Err(StudiosError::Body {
            status: StatusCode::NOT_FOUND,
            body: json!({ "error": "Projeto de aplicativo não encontrado." }),
        });
    };
    let mut response = Response::new(Body::from(bytes));
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/zip"),
    );
    let disposition = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\""))
        .unwrap_or_else(|_| HeaderValue::from_static("attachment"));
    response
        .headers_mut()
        .insert(header::CONTENT_DISPOSITION, disposition);
    Ok(response)
}
// 26. `DELETE /apps/:id`: remove do snapshot (persiste sempre, como o Node) e
//     devolve `{deleted, id}`.
async fn delete_app(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, StudiosError> {
    let id_for_write = id.clone();
    let deleted = run_write(&state, move |repo| {
        let now = repo.now_iso()?;
        let mut items = load_app_projects(repo)?;
        let before = items.len();
        items.retain(|item| {
            item.pointer("/blueprint/id").and_then(Value::as_str) != Some(id_for_write.as_str())
        });
        let deleted = items.len() != before;
        repo.save_snapshot(APP_PROJECTS_NAMESPACE, &Value::Array(items), &now)?;
        Ok(deleted)
    })
    .await?;
    Ok(Json(json!({ "deleted": deleted, "id": id })))
}
// --------------------------------------------------------------- base64
// Codifica em base64 padrão com padding (`Buffer#toString('base64')`).
pub(crate) fn base64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let first = chunk[0];
        let second = chunk.get(1).copied().unwrap_or(0);
        let third = chunk.get(2).copied().unwrap_or(0);
        out.push(char::from(BASE64_ALPHABET[usize::from(first >> 2)]));
        out.push(char::from(
            BASE64_ALPHABET[usize::from(((first & 0x03) << 4) | (second >> 4))],
        ));
        if chunk.len() > 1 {
            out.push(char::from(
                BASE64_ALPHABET[usize::from(((second & 0x0f) << 2) | (third >> 6))],
            ));
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(char::from(BASE64_ALPHABET[usize::from(third & 0x3f)]));
        } else {
            out.push('=');
        }
    }
    out
}
// Decodifica base64 padrão (tolera brancos e `base64url`); `None` no inválido.
fn base64_decode(text: &str) -> Option<Vec<u8>> {
    fn sextet(byte: u8) -> Option<u8> {
        match byte {
            b'A'..=b'Z' => Some(byte - b'A'),
            b'a'..=b'z' => Some(byte - b'a' + 26),
            b'0'..=b'9' => Some(byte - b'0' + 52),
            b'+' | b'-' => Some(62),
            b'/' | b'_' => Some(63),
            _ => None,
        }
    }
    let filtered: Vec<u8> = text
        .bytes()
        .filter(|byte| !byte.is_ascii_whitespace())
        .collect();
    let data = match filtered.iter().position(|byte| *byte == b'=') {
        Some(position) => &filtered[..position],
        None => &filtered[..],
    };
    let mut out = Vec::with_capacity(data.len() / 4 * 3);
    let mut buffer: u32 = 0;
    let mut bits = 0;
    for byte in data {
        buffer = (buffer << 6) | u32::from(sextet(*byte)?);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buffer >> bits) as u8);
            buffer &= (1 << bits) - 1;
        }
    }
    if bits >= 6 {
        return None;
    }
    Some(out)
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
                fallback_clients: Vec::new(),
                is_local: false,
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
        assert_eq!(missing.json["error"], "Endpoint simulado não encontrado");
        assert_eq!(missing.json["path"], "/nada");
        // O wrapper do /api do Express acrescenta o code do status.
        assert_eq!(missing.json["code"], "not_found");
    }
    #[tokio::test]
    async fn backend_studio_routes_devolve_contrato_real() {
        let (state, _fixture) = studios_app().await;
        let unauth = send(
            state.clone(),
            Method::GET,
            "/api/v1/backend-studio/routes",
            &[],
            None,
        )
        .await;
        assert_eq!(unauth.status, StatusCode::UNAUTHORIZED);
        let response = send(
            state,
            Method::GET,
            "/api/v1/backend-studio/routes",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        let routes = response.json["routes"].as_array().unwrap();
        assert!(!routes.is_empty());
        assert!(routes.iter().any(|route| {
            route["method"] == "GET" && route["path"] == "/api/v1/backend-studio/routes"
        }));
        for route in routes {
            assert!(route["method"].is_string());
            assert!(route["path"].as_str().is_some_and(|path| path.starts_with("/api/v1/")));
            assert!(route["tag"].is_string());
            assert!(route["summary"].is_string());
        }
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
    async fn mock_endpoints_sem_header_leem_do_sqlite_e_invalido_400() {
        let (state, _fixture) = studios_app().await;
        let auth = [("x-calmon-session", SESSION)];
        // Sem header (frontdoor): namespace `mock_endpoints` do SQLite (vazio no fixture).
        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/mock-server/endpoints",
            &auth,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::OK);
        assert_eq!(missing.json, serde_json::json!([]));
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
    // ---------------------------------------------------------------- apps
    /// Requisição sem conversão de corpo (respostas binárias como o ZIP).
    async fn send_raw(
        state: AppState,
        method: Method,
        uri: &str,
        headers: &[(&str, &str)],
    ) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
        let mut builder = Request::builder().method(method).uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let response = build_app(state)
            .oneshot(builder.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        (status, headers, body.to_vec())
    }
    /// Semeia projetos no snapshot `app_projects_rust` pela conexão gravável.
    fn seed_app_projects(db: &std::path::Path, items: Value) {
        let repo = calmon_storage::StudiosRepository::writable(db).unwrap();
        repo.save_snapshot(
            super::APP_PROJECTS_NAMESPACE,
            &items,
            "2026-01-01T00:00:00.000Z",
        )
        .unwrap();
    }
    #[tokio::test]
    async fn apps_lista_vazia_e_com_projeto_semeado() {
        let (state, fixture) = studios_app().await;
        let auth = [("x-calmon-session", SESSION)];
        let empty = send(state.clone(), Method::GET, "/api/v1/apps", &auth, None).await;
        assert_eq!(empty.status, StatusCode::OK);
        assert_eq!(empty.json["items"], json!([]));
        let presets = empty.json["presets"].as_array().unwrap();
        assert_eq!(presets.len(), 4);
        assert_eq!(presets[0]["id"], "vendas_loja");
        assert_eq!(presets[3]["id"], "lista_compras");
        seed_app_projects(
            fixture.db.path(),
            json!([
                {
                    "blueprint": { "id": "app_antigo", "createdAt": "2026-01-01T00:00:00.000Z", "slug": "antigo", "platform": "android" },
                    "files": [],
                    "zip_base64": "",
                    "zip_size_bytes": 11
                },
                {
                    "blueprint": { "id": "app_novo", "createdAt": "2026-03-01T00:00:00.000Z", "slug": "novo", "platform": "both" },
                    "files": [
                        { "path": "www/index.html", "language": "html", "content": "<html>novo</html>" },
                        { "path": "package.json", "language": "json", "content": "{}" }
                    ],
                    "zip_base64": "UEsDBA==",
                    "zip_size_bytes": 4
                }
            ]),
        );
        let listing = send(state, Method::GET, "/api/v1/apps", &auth, None).await;
        assert_eq!(listing.status, StatusCode::OK);
        let items = listing.json["items"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        // `sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))`: mais novo antes.
        assert_eq!(items[0]["blueprint"]["id"], "app_novo");
        assert_eq!(items[1]["blueprint"]["id"], "app_antigo");
        assert_eq!(items[0]["preview_html"], "<html>novo</html>");
        assert_eq!(
            items[0]["download_zip_url"],
            "/api/v1/apps/app_novo/download"
        );
        assert_eq!(items[0]["zip_size_bytes"], 4);
        assert_eq!(items[1]["preview_html"], "");
    }
    #[tokio::test]
    async fn apps_scaffold_com_modelo_pronto_persiste_e_baixa_zip() {
        let (state, fixture) = studios_app().await;
        let (writer, _lease_dir) = studios_writer(fixture.db.path(), 500);
        let state = state.with_studios_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/apps/scaffold",
            &auth,
            Some(r#"{"presetId":"habitos_diarios","name":"Meu Check","platform":"android"}"#),
        )
        .await;
        assert_eq!(created.status, StatusCode::OK, "{}", created.body);
        let blueprint = &created.json["blueprint"];
        assert_eq!(blueprint["name"], "Meu Check");
        assert_eq!(blueprint["slug"], "meu-check");
        assert_eq!(blueprint["packageId"], "br.calmon.meucheck");
        assert_eq!(blueprint["platform"], "android");
        assert_eq!(blueprint["source"], "modelo_pronto");
        assert_eq!(blueprint["modelUsed"], "rafael-template-builder");
        assert_eq!(blueprint["metricMode"], "count_done");
        assert_eq!(blueprint["fields"][0]["key"], "titulo");
        assert_eq!(blueprint["fields"][0]["required"], true);
        assert!(blueprint["createdAt"].as_str().unwrap().ends_with('Z'));
        let id = blueprint["id"].as_str().unwrap().to_owned();
        assert!(id.starts_with("app_"), "{id}");
        assert_eq!(
            created.json["download_zip_url"],
            format!("/api/v1/apps/{id}/download")
        );
        assert!(created.json["zip_size_bytes"].as_u64().unwrap() > 0);
        assert!(created.json["preview_html"]
            .as_str()
            .unwrap()
            .contains("<title>Meu Check</title>"));
        let listing = send(state.clone(), Method::GET, "/api/v1/apps", &auth, None).await;
        let items = listing.json["items"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["blueprint"]["id"], id);
        assert_eq!(
            items[0]["files"].as_array().unwrap().len(),
            created.json["files"].as_array().unwrap().len()
        );
        let (status, headers, bytes) = send_raw(
            state.clone(),
            Method::GET,
            &format!("/api/v1/apps/{id}/download"),
            &auth,
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(headers["content-type"], "application/zip");
        assert_eq!(
            headers["content-disposition"],
            "attachment; filename=\"meu-check-android.zip\""
        );
        let entries = crate::control_plane::zip::read_zip(&bytes).expect("ZIP legível");
        let names: Vec<&str> = entries.iter().map(|entry| entry.name.as_str()).collect();
        // Mesma ordem do jszip: pasta raiz, pasta intermediária e arquivos.
        assert_eq!(names[0], "meu-check/");
        assert_eq!(names[1], "meu-check/www/");
        assert!(names.contains(&"meu-check/www/index.html"), "{names:?}");
        assert!(names.contains(&"meu-check/package.json"), "{names:?}");
        assert!(
            names.contains(&"meu-check/capacitor.config.json"),
            "{names:?}"
        );
        assert!(
            names.contains(&"meu-check/README_GUIA_PASSO_A_PASSO.md"),
            "{names:?}"
        );
        assert!(
            !names
                .iter()
                .any(|name| name.starts_with("meu-check/electron/")),
            "plataforma android não gera electron: {names:?}"
        );
        let html = entries
            .iter()
            .find(|entry| entry.name == "meu-check/www/index.html")
            .unwrap();
        assert_eq!(
            html.data,
            created.json["preview_html"].as_str().unwrap().as_bytes()
        );
    }
    #[tokio::test]
    async fn apps_scaffold_com_ia_usa_o_runtime_injetado() {
        let (state, fixture) = studios_app().await;
        let (writer, _lease_dir) = studios_writer(fixture.db.path(), 500);
        let state = state.with_studios_writer(writer);
        let generated = json!({
            "name": "Despesas",
            "tagline": "Controle gastos",
            "description": "Registre despesas do dia",
            "entityName": "Despesa",
            "entityPlural": "Despesas",
            "primaryMetricLabel": "Total gasto",
            "metricMode": "sum_currency",
            "fields": [
                { "key": "ignorado", "label": "Descrição", "type": "text" },
                { "key": "Valor Pago", "label": "Valor", "type": "currency" },
                { "key": "Categoria!", "label": "Categoria", "type": "select", "options": ["Casa", "Trabalho"] },
                { "key": "data", "label": "Data", "type": "text", "placeholder": "Hoje" }
            ],
            "sampleTitles": ["Aluguel", "Mercado"],
            "sampleValues": [1000, 250]
        })
        .to_string();
        let (base_url, server) = spawn_fake(vec![text_round(&generated)]).await;
        let client = calmon_services::provider::OpenAiClient::builder(base_url, "test")
            .build()
            .unwrap();
        let state = state.with_assistant_loop(std::sync::Arc::new(
            crate::control_plane::assistant_loop::AssistantRuntime {
                client,
                model: "test-model".to_owned(),
                max_steps: 2,
                fallback_clients: Vec::new(),
                is_local: false,
            },
        ));
        let response = send(
            state,
            Method::POST,
            "/api/v1/apps/scaffold",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"prompt":"App de despesas","useAi":true}"#),
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        let blueprint = &response.json["blueprint"];
        assert_eq!(blueprint["name"], "Despesas");
        assert_eq!(blueprint["slug"], "despesas");
        assert_eq!(blueprint["source"], "gemini_ai");
        assert_eq!(blueprint["modelUsed"], "test-model");
        assert_eq!(blueprint["metricMode"], "sum_currency");
        assert_eq!(blueprint["valueFieldKey"], "valor_pago");
        assert_eq!(blueprint["fields"][0]["key"], "titulo");
        assert_eq!(blueprint["fields"][0]["required"], true);
        assert_eq!(blueprint["fields"][1]["key"], "valor_pago");
        assert_eq!(blueprint["fields"][2]["key"], "categoria_");
        assert_eq!(
            blueprint["fields"][2]["options"],
            json!(["Casa", "Trabalho"])
        );
        assert_eq!(blueprint["fields"][3]["placeholder"], "Hoje");
        assert_eq!(blueprint["sampleItems"][0]["valor_pago"], 1000);
        assert_eq!(blueprint["sampleItems"][1]["valor_pago"], 250);
        assert_eq!(blueprint["sampleItems"][0]["status"], "Concluído");
    }
    #[tokio::test]
    async fn apps_scaffold_sem_runtime_ia_responde_400() {
        let (state, fixture) = studios_app().await;
        let (writer, _lease_dir) = studios_writer(fixture.db.path(), 500);
        let state = state.with_studios_writer(writer);
        let response = send(
            state,
            Method::POST,
            "/api/v1/apps/scaffold",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"prompt":"qualquer","useAi":true}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert!(response.json["error"]
            .as_str()
            .unwrap()
            .contains("Runtime de IA"));
    }
    #[tokio::test]
    async fn apps_delete_remove_e_download_depois_404() {
        let (state, fixture) = studios_app().await;
        let (writer, _lease_dir) = studios_writer(fixture.db.path(), 500);
        let state = state.with_studios_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/apps/scaffold",
            &auth,
            Some(r#"{"presetId":"lista_compras"}"#),
        )
        .await;
        assert_eq!(created.status, StatusCode::OK, "{}", created.body);
        let id = created.json["blueprint"]["id"].as_str().unwrap().to_owned();
        let deleted = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/apps/{id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted.status, StatusCode::OK);
        assert_eq!(deleted.json, json!({ "deleted": true, "id": id }));
        let download = send(
            state.clone(),
            Method::GET,
            &format!("/api/v1/apps/{id}/download"),
            &auth,
            None,
        )
        .await;
        assert_eq!(download.status, StatusCode::NOT_FOUND);
        assert_eq!(
            download.json["error"],
            "Projeto de aplicativo não encontrado."
        );
        // Como o Node: apagar de novo não é 404, só `deleted: false`.
        let again = send(
            state,
            Method::DELETE,
            &format!("/api/v1/apps/{id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(again.json, json!({ "deleted": false, "id": id }));
    }
    #[tokio::test]
    async fn apps_rotas_exigem_sessao() {
        let (state, _fixture) = studios_app().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/apps"),
            (Method::POST, "/api/v1/apps/scaffold"),
            (Method::GET, "/api/v1/apps/app_1/download"),
            (Method::DELETE, "/api/v1/apps/app_1"),
        ] {
            let response = send(state.clone(), method.clone(), uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized");
        }
    }
    #[tokio::test]
    async fn apps_scaffold_e_delete_respondem_503_sem_escritor() {
        let (state, _fixture) = studios_app().await;
        let auth = [("x-calmon-session", SESSION)];
        let scaffold = send(
            state.clone(),
            Method::POST,
            "/api/v1/apps/scaffold",
            &auth,
            Some(r#"{"presetId":"vendas_loja"}"#),
        )
        .await;
        assert_eq!(scaffold.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(scaffold.json["code"], "service_unavailable");
        let deleted = send(state, Method::DELETE, "/api/v1/apps/app_x", &auth, None).await;
        assert_eq!(deleted.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(deleted.json["code"], "service_unavailable");
    }
}
