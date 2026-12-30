// Domínio `intelligence` (server/routes/intelligenceRouter.ts) — Lote X da Fase 4.
// ## Enumeração das 3 rotas (todas `requireAuth`)
// | Rota | Papel | Estado Node / disco | Situação |
// |---|---|---|---|
// | `GET /api/v1/intelligence/productivity-roi` | admin | `tasksList`, `telemetryRecords` | **migrada** |
// | `GET /api/v1/intelligence/tech-debt/:projectId` | sessão | `workspaceProjects`, `ideFiles`, arquivos do disco em `process.cwd()` | **migrada** |
// | `GET /api/v1/intelligence/executive-report` | sessão | os mesmos acima + papel da sessão | **migrada** |
// ## Estado por headers internos (o Node segue fonte da verdade)
// O proxy (`server.ts`) injeta o estado atual em headers internos com teto:
// - `X-Calmon-Tasks-List`: projeção `{is_completed, status}` de cada tarefa;
// - `X-Calmon-Telemetry-Records`: projeção
//   `{provider, prompt_tokens, completion_tokens, cost_usd}` de cada registro;
// - `X-Calmon-Workspace-Projects`: `serverState.workspaceProjects`;
// - `X-Calmon-Ide-Files`: `content` dos 60 primeiros `ideFiles` (janela que a
//   rota usa);
// - `X-Calmon-Process-Cwd`: `process.cwd()` do Node como string JSON (a única
//   forma exata de resolver os mesmos caminhos que o Express lê do disco);
// - `X-Calmon-Local-Offset-Minutes`: `new Date().getTimezoneOffset()` para o
//   `toLocaleString('pt-BR')` do relatório.
// Header ausente → **503**; não ASCII, JSON inválido ou acima do teto → **400**.
// Acima do teto o proxy OMITE o header (nunca trunca) e o Express atende.
// ## Disco
// `scanProject` resolve cada caminho declarado pelo projeto com
// `resolveSafeProjectFilePath(process.cwd(), rel)` e lê até 60 arquivos
// (200.000 unidades UTF-16 cada). O porte abaixo usa o MESMO `cwd` recebido do
// Node e reproduz o path guard de `serverHardening.ts` (normalização lexical,
// bloqueio de `.git`, NUL e fuga do diretório-base). O fallback para
// `ideFiles` e para `metadata` é idêntico ao Express.
use std::path::{Component, Path as FsPath, PathBuf};
use std::sync::OnceLock;
use axum::extract::{Path, RawQuery, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use calmon_storage::{js_slice, js_string, js_to_fixed, js_truthy, json_number, AgentsRepository, ChatRepository, WorkspaceRepository};
use regex::Regex;
use serde_json::{json, Map, Value};
use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, Role, SessionUser,
};
use crate::error::ApiError;
use crate::routes::auth::now_iso;
use crate::state::AppState;
const TASKS_LIST_HEADER: &str = "x-calmon-tasks-list";
const TELEMETRY_HEADER: &str = "x-calmon-telemetry-records";
const WORKSPACE_PROJECTS_HEADER: &str = "x-calmon-workspace-projects";
const IDE_FILES_HEADER: &str = "x-calmon-ide-files";
const PROCESS_CWD_HEADER: &str = "x-calmon-process-cwd";
const LOCAL_OFFSET_HEADER: &str = "x-calmon-local-offset-minutes";
// Teto da lista de tarefas projetada (`{is_completed,status}`).
pub const MAX_TASKS_LIST_HEADER_BYTES: usize = 32_768;
// Teto da telemetria projetada (4 campos por registro).
pub const MAX_TELEMETRY_HEADER_BYTES: usize = 32_768;
// Mesmo teto do domínio `workspace` para `workspaceProjects`.
pub const MAX_WORKSPACE_PROJECTS_HEADER_BYTES: usize = 8_192;
// Teto do `content` dos 60 primeiros arquivos da IDE.
pub const MAX_IDE_FILES_HEADER_BYTES: usize = 32_768;
// Um caminho absoluto do processo Node.
pub const MAX_PROCESS_CWD_HEADER_BYTES: usize = 1_024;
const CLOUD_REFERENCE_USD_PER_1K_TOKENS: f64 = 0.005;
const BRL_PER_USD: f64 = 5.4;
const HOURS_SAVED_PER_TASK: f64 = 0.42;
const TOKENS_PER_TASK_ESTIMATE: f64 = 4_500.0;
const MAX_SCANNED_FILES: usize = 60;
const LARGE_FILE_LINES: usize = 500;
const MAX_FILE_CHARS: usize = 200_000;
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ScanSource {
    WorkspaceFiles,
    IdeStore,
    Metadata,
}
impl ScanSource {
    fn as_str(self) -> &'static str {
        match self {
            Self::WorkspaceFiles => "workspace_files",
            Self::IdeStore => "ide_store",
            Self::Metadata => "metadata",
        }
    }
}
#[derive(Debug, Default)]
struct ScanResult {
    source: ScanSource,
    files_read: usize,
    total_lines: usize,
    comment_lines: usize,
    todo_markers: usize,
    largest_file_lines: usize,
    large_files: usize,
}
impl Default for ScanSource {
    fn default() -> Self {
        Self::Metadata
    }
}
// Dívida técnica calculada: o JSON da rota + os números que o Markdown usa.
struct TechDebt {
    score: i64,
    grade: &'static str,
    total_files: f64,
    comment_ratio: f64,
    scan: ScanResult,
    recommendations: Vec<String>,
}
pub fn router(state: AppState) -> Router<AppState> {
    // `requireRole('admin')` só no ROI; as outras duas rotas exigem apenas sessão.
    let admin_routes = Router::new()
        .route(
            "/api/v1/intelligence/productivity-roi",
            get(productivity_roi),
        )
        .route_layer(middleware::from_fn(require_admin_role));
    let session_routes = Router::new()
        .route("/api/v1/intelligence/tech-debt/{projectId}", get(tech_debt))
        .route(
            "/api/v1/intelligence/executive-report",
            get(executive_report),
        );
    admin_routes
        .merge(session_routes)
        // Mesma ordem do requireAuth do Express: sessão → CSRF/Origin → senha → papel.
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session))
}
// ------------------------------------------------------------------- papéis
// `requireRole('admin')` do Express: 403 `{detail, code}` (o wrapper da API
// acrescenta o code; o corpo original só tem `detail`).
async fn require_admin_role(request: Request, next: Next) -> Response {
    let Some(session) = request.extensions().get::<SessionUser>().cloned() else {
        return ApiError::unauthorized("Sessão não autenticada. Faça login para continuar.")
            .into_response();
    };
    if session.role == Role::Admin {
        return next.run(request).await;
    }
    (
        StatusCode::FORBIDDEN,
        Json(calmon_contracts::DetailCodeError {
            detail: "Permissão insuficiente. Esta ação requer perfil: admin.".to_owned(),
            code: "forbidden".to_owned(),
        }),
    )
        .into_response()
}
// ------------------------------------------------------------------- erros
// O `fail(...)` do intelligenceRouter responde `{error:{code,message}}` (o
// wrapper da API não altera porque `error.code` existe); o envelope padrão
// [`ApiError`] continua nos 400/503 de header.
enum IntelligenceError {
    Api(ApiError),
    Fail {
        code: &'static str,
        message: &'static str,
    },
}
impl From<ApiError> for IntelligenceError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}
impl IntoResponse for IntelligenceError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Fail { code, message } => (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": { "code": code, "message": message } })),
            )
                .into_response(),
        }
    }
}
// ------------------------------------------------------------------ handlers
// Espelha `GET /intelligence/productivity-roi` (`requireAuth` + admin).
async fn productivity_roi(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let (tasks, telemetry) = load_roi_inputs(&state).await?;
    Ok(Json(build_roi(&tasks, &telemetry)))
}
// Espelha `GET /intelligence/tech-debt/:projectId`.
async fn tech_debt(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, IntelligenceError> {
    let (projects, ide_files) = load_workspace_inputs(&state).await?;

    let project = find_project(&projects, &project_id).ok_or(IntelligenceError::Fail {
        code: "project_not_found",
        message: "Projeto não encontrado para análise de dívida técnica.",
    })?;
    let cwd = read_scan_cwd(&headers)?;
    let debt = build_tech_debt(project, &ide_files, &cwd);
    Ok(Json(json!({
        "project_id": js_or_string(project.get("id"), &Value::Null),
        "project_name": project_name(project),
        "score": debt.score,
        "grade": debt.grade,
        "metrics": {
            "total_lines_of_code": debt.scan.total_lines,
            "total_files": if debt.total_files.is_nan() { Value::Null } else { json_number(debt.total_files) },
            "files_analyzed": debt.scan.files_read,
            "comment_ratio_percent": json_number(debt.comment_ratio),
            "todo_markers": debt.scan.todo_markers,
            "largest_file_lines": debt.scan.largest_file_lines,
        },
        "recommendations": debt.recommendations,
        "source": debt.scan.source.as_str(),
        "generated_at": now_iso(),
    })))
}
// Espelha `GET /intelligence/executive-report` (`requireAuth` + papel).
async fn executive_report(
    State(state): State<AppState>,
    headers: HeaderMap,
    session: axum::Extension<SessionUser>,
    RawQuery(query): RawQuery,
) -> Result<Json<Value>, IntelligenceError> {
    let (projects, ide_files) = load_workspace_inputs(&state).await?;
    let (tasks, telemetry) = load_roi_inputs(&state).await?;

    let requested = query_project_id(query.as_deref());
    let project = find_project(&projects, &requested).ok_or(IntelligenceError::Fail {
        code: "project_not_found",
        message: "Projeto não encontrado para o relatório executivo.",
    })?;
    let cwd = read_scan_cwd(&headers)?;
    let offset = offset_header(&headers)?;
    let debt = build_tech_debt(project, &ide_files, &cwd);
    let markdown = build_executive_markdown(
        project,
        session.role == Role::Admin,
        &debt,
        &tasks,
        &telemetry,
        offset,
    );
    let mut body = Map::new();
    // `res.json` do Express omite chaves `undefined`: só entram se existirem.
    if let Some(id) = project.get("id") {
        body.insert("project_id".to_owned(), id.clone());
    }
    if let Some(name) = project.get("name") {
        body.insert("project_name".to_owned(), name.clone());
    }
    body.insert("markdown".to_owned(), Value::String(markdown));
    body.insert("score".to_owned(), json!(debt.score));
    body.insert("grade".to_owned(), Value::String(debt.grade.to_owned()));
    body.insert("generated_at".to_owned(), Value::String(now_iso()));
    Ok(Json(Value::Object(body)))
}
// ------------------------------------------------------------------ SQLite
const TELEMETRY_RECORDS_NAMESPACE: &str = "telemetry_records";

async fn load_workspace_inputs(state: &AppState) -> Result<(Vec<Value>, Vec<Value>), ApiError> {
    let path = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para intelligence.")
    })?.path().to_path_buf();
    tokio::task::spawn_blocking(move || {
        let repo = WorkspaceRepository::read_only(path)?;
        Ok::<_, calmon_storage::StorageError>((repo.load_projects()?, repo.load_ide_files()?))
    })
    .await
    .map_err(|error| ApiError::internal(format!("Leitura do workspace falhou: {error}")))?
    .map_err(|error| ApiError::internal(format!("Falha ao ler o workspace do SQLite: {error}")))
}

async fn load_roi_inputs(state: &AppState) -> Result<(Vec<Value>, Vec<Value>), ApiError> {
    let path = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para intelligence.")
    })?.path().to_path_buf();
    tokio::task::spawn_blocking(move || {
        let chat = ChatRepository::read_only(path.clone())?;
        let tasks = chat.list_task_payloads(1_000)?;
        let agents = AgentsRepository::read_only(path)?;
        let telemetry = agents
            .load_namespace::<Vec<Value>>(TELEMETRY_RECORDS_NAMESPACE)?
            .unwrap_or_default();
        Ok::<_, calmon_storage::StorageError>((tasks, telemetry))
    })
    .await
    .map_err(|error| ApiError::internal(format!("Leitura de produtividade falhou: {error}")))?
    .map_err(|error| ApiError::internal(format!("Falha ao ler tarefas/telemetria do SQLite: {error}")))
}
// ------------------------------------------------------------------ headers
// Metadados do processo/ambiente; estado de negócio vem do SQLite.
fn state_header<'a>(headers: &'a HeaderMap, name: &str, max_bytes: usize, invalid_code: &'static str) -> Result<&'a str, ApiError> {
    let value = headers.get(name).ok_or_else(|| ApiError::service_unavailable(format!("Metadado de runtime ausente: {name}.")))?;
    let raw = value.to_str().map_err(|_| ApiError::bad_request(invalid_code, format!("Header {name} inválido (não ASCII).")))?;
    if raw.len() > max_bytes {
        return Err(ApiError::bad_request(invalid_code, format!("Header {name} excede {max_bytes} bytes.")));
    }
    Ok(raw)
}
fn parse_json_string_header(headers: &HeaderMap, name: &str, max_bytes: usize, invalid_code: &'static str) -> Result<String, ApiError> {
    let raw = state_header(headers, name, max_bytes, invalid_code)?;
    match serde_json::from_str::<Value>(raw) {
        Ok(Value::String(value)) => Ok(value),
        _ => Err(ApiError::bad_request(invalid_code, format!("Header {name} deve ser uma string JSON."))),
    }
}
fn read_scan_cwd(headers: &HeaderMap) -> Result<String, ApiError> {
    parse_json_string_header(headers, PROCESS_CWD_HEADER, 1_024, "invalid_process_cwd_header")
}
// `new Date().getTimezoneOffset()` (minutos UTC−local) em [-1440, 1440].
fn offset_header(headers: &HeaderMap) -> Result<i64, ApiError> {
    let raw = state_header(headers, LOCAL_OFFSET_HEADER, 8, "invalid_local_offset_header")?;
    let offset: i64 = raw.parse().map_err(|_| ApiError::bad_request("invalid_local_offset_header", format!("Header {LOCAL_OFFSET_HEADER} deve ser um inteiro de minutos.")))?;
    if !(-1_440..=1_440).contains(&offset) {
        return Err(ApiError::bad_request("invalid_local_offset_header", format!("Header {LOCAL_OFFSET_HEADER} fora do intervalo [-1440, 1440].")));
    }
    Ok(offset)
}
// ------------------------------------------------------------ regras puras
fn find_project<'a>(projects: &'a [Value], project_id: &str) -> Option<&'a Value> {
    if project_id.is_empty() {
        return projects.first();
    }
    let wanted = project_id.to_lowercase();
    projects.iter().find(|project| {
        js_or_string(project.get("id"), &Value::String(String::new())).to_lowercase() == wanted
    })
}
// `req.query.project_id ? String(req.query.project_id) : ''` do Express.
///
// Chave repetida vira array no parser do Express e o `String(array)` junta com
// vírgula; chaves aninhadas (`project_id[x]`) não são `project_id` e ficam de
// fora (documentado no contrato).
fn query_project_id(query: Option<&str>) -> String {
    let mut values: Vec<String> = Vec::new();
    for pair in query.unwrap_or("").split('&') {
        if pair.is_empty() {
            continue;
        }
        let (key, value) = pair.split_once('=').unwrap_or((pair, ""));
        if decode_form_component(key) != "project_id" {
            continue;
        }
        values.push(decode_form_component(value));
    }
    match values.len() {
        0 => String::new(),
        1 => values.remove(0),
        _ => values.join(","),
    }
}
// `+` → espaço e `%XX` → byte, mantendo o literal quando a sequência é inválida.
fn decode_form_component(raw: &str) -> String {
    let replaced = raw.replace('+', " ");
    let bytes = replaced.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if let (Some(high), Some(low)) = (
                bytes.get(index + 1).copied().and_then(hex_value),
                bytes.get(index + 2).copied().and_then(hex_value),
            ) {
                out.push((high << 4) | low);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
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
// `String(value || fallback)`; `fallback` ausente representa `undefined`.
fn js_or_string(value: Option<&Value>, fallback: &Value) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => js_string(fallback),
    }
}
fn project_name(project: &Value) -> String {
    let name = project.get("name");
    if name.is_some_and(js_truthy) {
        return js_string(name.unwrap());
    }
    let id = project.get("id");
    if id.is_some_and(js_truthy) {
        return js_string(id.unwrap());
    }
    "Projeto".to_owned()
}
// `Number(value)` para os tipos que chegam em JSON (NaN fora dos numéricos).
fn js_number_of(value: &Value) -> f64 {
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
        Value::String(string) => {
            let trimmed = js_trim(string);
            if trimmed.is_empty() {
                0.0
            } else {
                trimmed.parse::<f64>().unwrap_or(f64::NAN)
            }
        }
        Value::Array(_) | Value::Object(_) => f64::NAN,
    }
}
// `String(number)` para números que vêm de contas internas.
fn js_number_string(value: f64) -> String {
    if value.is_nan() {
        return "NaN".to_owned();
    }
    if value.is_infinite() {
        return if value > 0.0 { "Infinity" } else { "-Infinity" }.to_owned();
    }
    if value.fract() == 0.0 && value.abs() < 1e21 {
        return format!("{}", value as i64);
    }
    format!("{value}")
}
// `String.prototype.trim` (inclui o BOM U+FEFF, que o Rust não trata como espaço).
fn js_trim(text: &str) -> &str {
    text.trim_matches(|ch: char| ch.is_whitespace() || ch == '\u{feff}')
}
fn js_or_zero(record: &Value, key: &str) -> f64 {
    match record.get(key) {
        Some(value) if js_truthy(value) => js_number_of(value),
        _ => 0.0,
    }
}
fn provider_name(record: &Value) -> String {
    match record.get("provider") {
        Some(value) if js_truthy(value) => js_string(value).to_lowercase(),
        _ => String::new(),
    }
}
fn build_roi(tasks: &[Value], telemetry: &[Value]) -> Value {
    let completed = tasks
        .iter()
        .filter(|task| {
            task.get("is_completed") == Some(&Value::Bool(true))
                || task.get("status").and_then(Value::as_str) == Some("completed")
        })
        .count();
    let local: Vec<&Value> = telemetry
        .iter()
        .filter(|record| provider_name(record) == "ollama")
        .collect();
    let sum_tokens = |records: &[&Value]| -> f64 {
        records
            .iter()
            .map(|record| {
                js_or_zero(record, "prompt_tokens") + js_or_zero(record, "completion_tokens")
            })
            .sum()
    };
    let local_tokens = sum_tokens(&local);
    let all: Vec<&Value> = telemetry.iter().collect();
    let total_tokens = sum_tokens(&all);
    let measured_cost: f64 = telemetry
        .iter()
        .map(|record| js_or_zero(record, "cost_usd"))
        .sum();
    let tokens_saved = if local_tokens > 0.0 {
        local_tokens
    } else {
        completed as f64 * TOKENS_PER_TASK_ESTIMATE
    };
    let cost_saved_usd: f64 = js_to_fixed(
        tokens_saved / 1_000.0 * CLOUD_REFERENCE_USD_PER_1K_TOKENS,
        2,
    )
    .parse()
    .unwrap_or(0.0);
    json!({
        "total_tasks_completed": completed,
        "engineering_hours_saved": json_number(
            js_to_fixed(completed as f64 * HOURS_SAVED_PER_TASK, 1).parse().unwrap_or(0.0)
        ),
        "cost_saved_usd": json_number(cost_saved_usd),
        "cost_saved_brl": json_number(
            js_to_fixed(cost_saved_usd * BRL_PER_USD, 2).parse().unwrap_or(0.0)
        ),
        "estimated_tokens_saved": json_number(tokens_saved),
        "total_inferences": telemetry.len(),
        "local_inferences": local.len(),
        "total_tokens": json_number(total_tokens),
        "measured_cost_usd": json_number(js_to_fixed(measured_cost, 4).parse().unwrap_or(0.0)),
        "assumptions": {
            "cloud_reference_usd_per_1k_tokens": CLOUD_REFERENCE_USD_PER_1K_TOKENS,
            "brl_per_usd": BRL_PER_USD,
            "hours_saved_per_task": HOURS_SAVED_PER_TASK,
            "tokens_per_task_estimate": TOKENS_PER_TASK_ESTIMATE as i64,
            "tokens_source": if local_tokens > 0.0 { "telemetry_local" } else { "tasks_estimate" },
        },
        "generated_at": now_iso(),
    })
}
// ------------------------------------------------------------------- scan
fn todo_regex() -> &'static Regex {
    static TODO: OnceLock<Regex> = OnceLock::new();
    TODO.get_or_init(|| {
        // `\b` do JS é ASCII; `(?-u:\b)` reproduz o mesmo limite de palavra.
        Regex::new(r"(?-u:\b)(TODO|FIXME|HACK|XXX)(?-u:\b)").expect("regex de marcadores")
    })
}
// `content.split(/\r?\n/)`: só remove o `\r` que precede um `\n`.
fn js_lines(content: &str) -> impl Iterator<Item = &str> {
    let mut parts = content.split('\n').peekable();
    std::iter::from_fn(move || {
        let part = parts.next()?;
        if parts.peek().is_some() {
            Some(part.strip_suffix('\r').unwrap_or(part))
        } else {
            Some(part)
        }
    })
}
fn analyze_source(content: &str) -> (usize, usize, usize) {
    let mut lines = 0;
    let mut comments = 0;
    for raw in js_lines(content) {
        lines += 1;
        let line = js_trim(raw);
        if ["//", "#", "/*", "*", "<!--", "--"]
            .iter()
            .any(|prefix| line.starts_with(*prefix))
        {
            comments += 1;
        }
    }
    let todos = todo_regex().find_iter(content).count();
    (lines, comments, todos)
}
fn accumulate(scan: &mut ScanResult, content: &str) {
    let (lines, comments, todos) = analyze_source(content);
    scan.files_read += 1;
    scan.total_lines += lines;
    scan.comment_lines += comments;
    scan.todo_markers += todos;
    scan.largest_file_lines = scan.largest_file_lines.max(lines);
    if lines > LARGE_FILE_LINES {
        scan.large_files += 1;
    }
}
fn scan_project(project: &Value, ide_files: &[Value], cwd: &str) -> ScanResult {
    let mut scan = ScanResult::default();
    let declared: Vec<&str> = project
        .get("files")
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    for relative in declared.into_iter().take(MAX_SCANNED_FILES) {
        let Some(absolute) = resolve_safe_project_file_path(cwd, relative) else {
            continue;
        };
        let Ok(metadata) = std::fs::metadata(&absolute) else {
            continue;
        };
        if !metadata.is_file() {
            continue;
        }
        let Ok(bytes) = std::fs::read(&absolute) else {
            continue;
        };
        let content = String::from_utf8_lossy(&bytes);
        accumulate(&mut scan, &js_slice(&content, MAX_FILE_CHARS));
    }
    if scan.files_read > 0 {
        scan.source = ScanSource::WorkspaceFiles;
        return scan;
    }
    for file in ide_files.iter().take(MAX_SCANNED_FILES) {
        if let Some(content) = file.get("content").and_then(Value::as_str) {
            accumulate(&mut scan, content);
        }
    }
    if scan.files_read > 0 {
        scan.source = ScanSource::IdeStore;
    }
    scan
}
// `resolveSafeProjectFilePath` de `serverHardening.ts` (resolução lexical,
// sem tocar no disco, como o `path.resolve` do Node).
fn resolve_safe_project_file_path(base_dir: &str, relative: &str) -> Option<PathBuf> {
    let cleaned = relative.replace('\\', "/");
    let cleaned = cleaned.trim_start_matches('/');
    let cleaned = js_trim(cleaned);
    if cleaned.is_empty() || cleaned.contains('\0') {
        return None;
    }
    if git_dir_regex().is_match(cleaned) {
        return None;
    }
    let base = lexical_resolve(FsPath::new(base_dir), FsPath::new(""));
    let target = lexical_resolve(&base, FsPath::new(cleaned));
    if target != base && !target.starts_with(&base) {
        return None;
    }
    Some(target)
}
fn git_dir_regex() -> &'static Regex {
    static GIT: OnceLock<Regex> = OnceLock::new();
    GIT.get_or_init(|| Regex::new(r"(?i)(^|/)\.git(/|$)").expect("regex .git"))
}
// Equivalente lexical de `path.resolve(base, subject)`: junta, remove `.` e
// aplica `..` sem consultar o disco (o `path.resolve` do Node também não).
fn lexical_resolve(base: &FsPath, subject: &FsPath) -> PathBuf {
    let joined = if subject.is_absolute() {
        subject.to_path_buf()
    } else {
        base.join(subject)
    };
    let mut out = PathBuf::new();
    for component in joined.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push("..");
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}
fn build_tech_debt(project: &Value, ide_files: &[Value], cwd: &str) -> TechDebt {
    let scan = scan_project(project, ide_files, cwd);
    let comment_ratio: f64 = if scan.total_lines > 0 {
        js_to_fixed(
            (scan.comment_lines as f64 / scan.total_lines as f64) * 100.0,
            1,
        )
        .parse()
        .unwrap_or(0.0)
    } else {
        0.0
    };
    let declared_files = project
        .get("files")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    let total_files = if scan.files_read > 0 {
        scan.files_read as f64
    } else {
        let raw = match project.get("file_count") {
            Some(value) if !value.is_null() => js_number_of(value),
            _ => declared_files as f64,
        };
        raw
    };
    let mut score: i64 = 100;
    let mut recommendations: Vec<String> = Vec::new();
    if scan.total_lines > 0 {
        if comment_ratio < 5.0 {
            score -= 25;
            recommendations.push(format!(
                "Densidade de comentários muito baixa ({}%). Documente decisões de arquitetura e contratos públicos.",
                js_number_string(comment_ratio)
            ));
        } else if comment_ratio < 10.0 {
            score -= 12;
            recommendations.push(format!(
                "Densidade de comentários em {}%. Amplie a documentação dos módulos mais críticos.",
                js_number_string(comment_ratio)
            ));
        }
    }
    if scan.todo_markers > 0 {
        score -= (4 + scan.todo_markers as i64 * 2).min(20);
        recommendations.push(format!(
            "Resolver {} marcador(es) TODO/FIXME/HACK registrados no código analisado.",
            scan.todo_markers
        ));
    }
    if scan.large_files > 0 {
        score -= (scan.large_files as i64 * 5).min(15);
        recommendations.push(format!(
            "Dividir {} arquivo(s) com mais de {} linhas para reduzir acoplamento.",
            scan.large_files, LARGE_FILE_LINES
        ));
    }
    if scan.source == ScanSource::Metadata {
        recommendations.push(
            "Conteúdo dos arquivos indisponível no ambiente atual: métricas de linhas e comentários não puderam ser calculadas."
                .to_owned(),
        );
    }
    if recommendations.is_empty() {
        recommendations
            .push("Nenhuma dívida técnica crítica detectada no escopo analisado.".to_owned());
    }
    score = score.clamp(0, 100);
    TechDebt {
        score,
        grade: grade_for(score),
        total_files,
        comment_ratio,
        scan,
        recommendations,
    }
}
fn grade_for(score: i64) -> &'static str {
    if score >= 90 {
        "A"
    } else if score >= 80 {
        "B"
    } else if score >= 70 {
        "C"
    } else if score >= 60 {
        "D"
    } else {
        "E"
    }
}
// --------------------------------------------------------------- markdown
fn build_executive_markdown(
    project: &Value,
    is_admin: bool,
    debt: &TechDebt,
    tasks: &[Value],
    telemetry: &[Value],
    offset_minutes: i64,
) -> String {
    let roi = build_roi(tasks, telemetry);
    let updated = match project.get("updated_at") {
        Some(value) if js_truthy(value) => format_js_date(&js_string(value), offset_minutes),
        _ => "—".to_owned(),
    };
    let generated = format_pt_br(now_ms(), offset_minutes);
    let mut lines: Vec<String> = vec![
        format!("# Relatório Executivo — {}", project_title(project)),
        String::new(),
        format!("Gerado em {generated} pelo Calmon Studio."),
        String::new(),
        "## 1. Projeto".to_owned(),
        String::new(),
        format!(
            "- **Identificador:** {}",
            js_or_string(project.get("id"), &Value::String("—".to_owned()))
        ),
        format!(
            "- **Tipo:** {}",
            js_or_string(project.get("type"), &Value::String("—".to_owned()))
        ),
        format!(
            "- **Modo:** {}",
            js_or_string(project.get("mode"), &Value::String("—".to_owned()))
        ),
        format!(
            "- **Caminho:** {}",
            js_or_string(project.get("path"), &Value::String("—".to_owned()))
        ),
        format!(
            "- **Arquivos declarados:** {}",
            js_string(&declared_file_count(project))
        ),
        format!("- **Atualizado em:** {updated}"),
        match project.get("description") {
            Some(value) if js_truthy(value) => format!("- **Descrição:** {}", js_string(value)),
            _ => String::new(),
        },
        String::new(),
        "## 2. Saúde arquitetural e dívida técnica".to_owned(),
        String::new(),
        format!("- **Nota:** {}/100 ({})", debt.score, debt.grade),
        format!(
            "- **Linhas de código analisadas:** {}",
            debt.scan.total_lines
        ),
        format!(
            "- **Arquivos analisados:** {} de {}",
            debt.scan.files_read,
            js_number_string(debt.total_files)
        ),
        format!(
            "- **Densidade de comentários:** {}%",
            js_number_string(debt.comment_ratio)
        ),
        format!(
            "- **Maior arquivo:** {} linhas",
            debt.scan.largest_file_lines
        ),
        format!("- **Marcadores TODO/FIXME:** {}", debt.scan.todo_markers),
        format!("- **Fonte dos dados:** {}", debt.scan.source.as_str()),
        String::new(),
        "### Recomendações".to_owned(),
        String::new(),
    ];
    lines.extend(debt.recommendations.iter().map(|rec| format!("- {rec}")));
    lines.push(String::new());
    if is_admin {
        lines.extend([
            "## 3. Uso e produtividade (visão global)".to_owned(),
            String::new(),
            format!("- **Tarefas concluídas:** {}", roi["total_tasks_completed"]),
            format!(
                "- **Horas potencialmente poupadas:** {}h",
                js_number_string(roi["engineering_hours_saved"].as_f64().unwrap_or(0.0))
            ),
            format!(
                "- **Economia estimada em nuvem:** {} (aprox. R$ {})",
                format_usd(roi["cost_saved_usd"].as_f64().unwrap_or(0.0)),
                js_to_fixed(roi["cost_saved_brl"].as_f64().unwrap_or(0.0), 2)
            ),
            format!(
                "- **Tokens estimados poupados:** {}",
                js_number_string(roi["estimated_tokens_saved"].as_f64().unwrap_or(0.0))
            ),
            format!(
                "- **Inferências registradas:** {} ({} locais)",
                roi["total_inferences"], roi["local_inferences"]
            ),
            format!(
                "- **Tokens processados:** {}",
                js_number_string(roi["total_tokens"].as_f64().unwrap_or(0.0))
            ),
            format!(
                "- **Custo medido:** {}",
                format_usd(roi["measured_cost_usd"].as_f64().unwrap_or(0.0))
            ),
            String::new(),
        ]);
    } else {
        lines.extend([
            "## 3. Uso e produtividade".to_owned(),
            String::new(),
            "- Indicadores globais de ROI disponíveis apenas para administradores.".to_owned(),
            String::new(),
        ]);
    }
    lines.extend([
        "## 4. Observações".to_owned(),
        String::new(),
        "- Métricas de economia são estimativas e usam uma referência de custo de nuvem documentada."
            .to_owned(),
        "- A dívida técnica considera apenas arquivos legíveis pelo servidor no momento da geração."
            .to_owned(),
        String::new(),
    ]);
    // `lines.filter((line, index, all) => !(line === '' && all[index - 1] === ''))`.
    let mut joined: Vec<&str> = Vec::new();
    for (index, line) in lines.iter().enumerate() {
        if line.is_empty() && index > 0 && lines[index - 1].is_empty() {
            continue;
        }
        joined.push(line);
    }
    joined.join("\n")
}
fn declared_file_count(project: &Value) -> Value {
    match project.get("file_count") {
        Some(value) if !value.is_null() => value.clone(),
        _ => Value::from(
            project
                .get("files")
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or(0),
        ),
    }
}
// `project.name || project.id` em template literal (sem fallback: `undefined`
// e `null` viram texto como no JS).
fn project_title(project: &Value) -> String {
    let name = project.get("name");
    if name.is_some_and(js_truthy) {
        return js_string(name.unwrap());
    }
    match project.get("id") {
        Some(id) => js_string(id),
        None => "undefined".to_owned(),
    }
}
fn format_usd(value: f64) -> String {
    format!("US$ {}", js_to_fixed(value, 2))
}
// -------------------------------------------------------------- datas
fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0)
}
// `new Date(raw).toLocaleString('pt-BR')`: `Invalid Date` quando não parseia.
fn format_js_date(raw: &str, offset_minutes: i64) -> String {
    match parse_iso_ms(raw) {
        Some(ms) => format_pt_br(ms, offset_minutes),
        None => "Invalid Date".to_owned(),
    }
}
// `dd/mm/aaaa, hh:mm:ss` no fuso local (offset do Node, minutos UTC−local).
fn format_pt_br(ms: i64, offset_minutes: i64) -> String {
    let local = ms - offset_minutes * 60_000;
    let days = local.div_euclid(86_400_000);
    let second_of_day = local.rem_euclid(86_400_000) / 1_000;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{day:02}/{month:02}/{year:04}, {:02}:{:02}:{:02}",
        second_of_day / 3_600,
        (second_of_day % 3_600) / 60,
        second_of_day % 60
    )
}
// ISO-8601 (`AAAA-MM-DD[THH:MM[:SS[.sss]]][Z|±HH:MM]`) → ms desde a epoch.
///
// O `updated_at` do Node é sempre `toISOString()`; datas sem fuso são tratadas
// como UTC (o `Date` do JS as trataria como locais) e formatos fora do ISO
// devolvem `None` (`Invalid Date`).
fn parse_iso_ms(raw: &str) -> Option<i64> {
    let text = js_trim(raw);
    let bytes = text.as_bytes();
    if bytes.len() < 10 || bytes.get(4) != Some(&b'-') || bytes.get(7) != Some(&b'-') {
        return None;
    }
    let year: i64 = text.get(0..4)?.parse().ok()?;
    let month: u32 = text.get(5..7)?.parse().ok()?;
    let day: u32 = text.get(8..10)?.parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let mut index = 10;
    let (mut hour, mut minute, mut second, mut millis) = (0i64, 0i64, 0i64, 0i64);
    if matches!(bytes.get(index).copied(), Some(b'T') | Some(b' ')) {
        index += 1;
        hour = text.get(index..index + 2)?.parse().ok()?;
        index += 2;
        if bytes.get(index) != Some(&b':') {
            return None;
        }
        index += 1;
        minute = text.get(index..index + 2)?.parse().ok()?;
        index += 2;
        if bytes.get(index) == Some(&b':') {
            index += 1;
            second = text.get(index..index + 2)?.parse().ok()?;
            index += 2;
            if bytes.get(index) == Some(&b'.') {
                index += 1;
                let start = index;
                while bytes.get(index).is_some_and(u8::is_ascii_digit) {
                    index += 1;
                }
                let fraction = &text[start..index];
                if fraction.is_empty() {
                    return None;
                }
                let mut padded = fraction[..fraction.len().min(3)].to_owned();
                while padded.len() < 3 {
                    padded.push('0');
                }
                millis = padded.parse().ok()?;
            }
        }
    }
    let mut offset_minutes = 0i64;
    match bytes.get(index).copied() {
        None => {}
        Some(b'Z') | Some(b'z') => index += 1,
        Some(sign @ (b'+' | b'-')) => {
            let sign = if sign == b'-' { -1 } else { 1 };
            index += 1;
            let offset_hours: i64 = text.get(index..index + 2)?.parse().ok()?;
            index += 2;
            if bytes.get(index) == Some(&b':') {
                index += 1;
            }
            let offset_mins: i64 = text.get(index..index + 2)?.parse().ok()?;
            index += 2;
            offset_minutes = sign * (offset_hours * 60 + offset_mins);
        }
        _ => return None,
    }
    if index != bytes.len() {
        return None;
    }
    let days = days_from_civil(year, month, day);
    Some(
        days * 86_400_000 + (hour * 3_600 + minute * 60 + second) * 1_000 + millis
            - offset_minutes * 60_000,
    )
}
// Algoritmo civil de Howard Hinnant (`days` desde 1970-01-01).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let day_of_era = (z - era * 146_097) as u64;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era as i64 + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let mp = (5 * day_of_year + 2) / 153;
    let day = (day_of_year - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if month <= 2 { year + 1 } else { year }, month, day)
}
// Inverso de [`civil_from_days`].
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let mp = (month as i64 + 9) % 12;
    let day_of_year = (153 * mp + 2) / 5 + day as i64 - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}
#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::{build_app, state::AppState};
    const SESSION: &str = "sess-ana";
    const NON_ADMIN_SESSION: &str = "sess-carla";
    struct Response {
        status: StatusCode,
        content_type: Option<String>,
        body: String,
        json: serde_json::Value,
    }
    async fn request(state: AppState, uri: &str, headers: &[(&str, &str)]) -> Response {
        let mut builder = Request::builder().method("GET").uri(uri);
        for (name, value) in headers {
            builder = builder.header(*name, *value);
        }
        let response = build_app(state)
            .oneshot(builder.body(Body::empty()).unwrap())
            .await
            .unwrap();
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
        let builder = FixtureBuilder::new().await;
        sqlx::query(
            "CREATE TABLE app_state_snapshots (
                namespace TEXT PRIMARY KEY,
                payload_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )"
        ).execute(builder.pool()).await.unwrap();
        sqlx::query(
            "CREATE TABLE app_tasks (
                task_id TEXT PRIMARY KEY,
                session_id TEXT,
                user_prompt TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'completed',
                payload_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            )"
        ).execute(builder.pool()).await.unwrap();
        let fixture = builder.finish().await;
        seed_namespace(&fixture, "workspace_projects", PROJECTS);
        seed_namespace(&fixture, "ide_files", IDE_FILES);
        seed_namespace(&fixture, "telemetry_records", "[]");
        let state = AppState::new("4.2.1").with_storage(fixture.db.clone());
        (state, fixture)
    }

    fn seed_namespace(fixture: &Fixture, namespace: &str, payload: &str) {
        let repo = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        repo.connection().execute(
            "INSERT OR REPLACE INTO app_state_snapshots (namespace, payload_json, updated_at)
             VALUES (?1, ?2, '2026-01-01T00:00:00.000Z')",
            (namespace, payload),
        ).unwrap();
    }

    fn seed_tasks(fixture: &Fixture, payload: &str) {
        let tasks: Vec<Value> = serde_json::from_str(payload).unwrap();
        let repo = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        repo.connection().execute("DELETE FROM app_tasks", []).unwrap();
        for (index, task) in tasks.iter().enumerate() {
            let task_id = task.get("task_id").or_else(|| task.get("id"))
                .and_then(Value::as_str).map(str::to_owned)
                .unwrap_or_else(|| format!("roi-task-{index}"));
            let prompt = task.get("user_prompt").or_else(|| task.get("prompt"))
                .and_then(Value::as_str).unwrap_or_default();
            let status = task.get("status").and_then(Value::as_str)
                .map(str::to_owned)
                .unwrap_or_else(|| if task.get("is_completed") == Some(&Value::Bool(true)) {
                    "completed".to_owned()
                } else { "pending".to_owned() });
            let created_at = format!("2026-01-01T00:00:{index:02}.000Z");
            repo.connection().execute(
                "INSERT INTO app_tasks (task_id, session_id, user_prompt, status, payload_json, created_at)
                 VALUES (?1, NULL, ?2, ?3, ?4, ?5)",
                rusqlite::params![task_id, prompt, status, serde_json::to_string(task).unwrap(), created_at],
            ).unwrap();
        }
    }
    fn roi_headers<'a>(tasks: &'a str, telemetry: &'a str) -> Vec<(&'static str, &'a str)> {
        vec![
            ("x-calmon-session", SESSION),
            ("X-Calmon-Tasks-List", tasks),
            ("X-Calmon-Telemetry-Records", telemetry),
        ]
    }
    #[tokio::test]
    async fn roi_sem_sessao_responde_401_mesmo_com_headers() {
        let response = request(
            AppState::new("4.2.1"),
            "/api/v1/intelligence/productivity-roi",
            &[
                ("X-Calmon-Tasks-List", "[]"),
                ("X-Calmon-Telemetry-Records", "[]"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
        assert!(response.json.get("error").is_none());
    }
    #[tokio::test]
    async fn roi_exige_papel_admin_com_o_corpo_do_express() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            "/api/v1/intelligence/productivity-roi",
            &[
                ("x-calmon-session", NON_ADMIN_SESSION),
                ("X-Calmon-Tasks-List", "[]"),
                ("X-Calmon-Telemetry-Records", "[]"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(response.json["code"], "forbidden");
        assert_eq!(
            response.json["detail"],
            "Permissão insuficiente. Esta ação requer perfil: admin."
        );
    }
    #[tokio::test]
    async fn roi_calcula_tokens_estimados_e_envelope_completo() {
        let (state, _fixture) = authenticated_app().await;
        let tasks = r#"[{"is_completed":true,"status":"done"},{"is_completed":false,"status":"completed"},{"is_completed":"true","status":"pending"}]"#;
        let response = request(
            state,
            "/api/v1/intelligence/productivity-roi",
            &roi_headers(tasks, "[]"),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.content_type.as_deref(), Some("application/json"));
        let json = &response.json;
        assert_eq!(json["total_tasks_completed"], 2);
        assert_eq!(json["engineering_hours_saved"], 0.8);
        // 2 tarefas × 4.500 tokens × US$ 0,005/1K = US$ 0,045 → 0,04 (toFixed 2).
        assert_eq!(json["estimated_tokens_saved"], 9000);
        assert_eq!(json["cost_saved_usd"], 0.04);
        assert_eq!(json["cost_saved_brl"], 0.22);
        assert_eq!(json["total_inferences"], 0);
        assert_eq!(json["local_inferences"], 0);
        assert_eq!(json["total_tokens"], 0);
        assert_eq!(json["measured_cost_usd"], 0);
        assert_eq!(json["assumptions"]["tokens_source"], "tasks_estimate");
        assert!(json["generated_at"].is_string());
    }
    #[tokio::test]
    async fn roi_usa_telemetria_local_quando_existe() {
        let (state, _fixture) = authenticated_app().await;
        let telemetry = r#"[{"provider":"Ollama","prompt_tokens":1000,"completion_tokens":500,"cost_usd":0},{"provider":"gemini","prompt_tokens":200,"completion_tokens":100,"cost_usd":0.0123}]"#;
        let response = request(
            state,
            "/api/v1/intelligence/productivity-roi",
            &roi_headers("[]", telemetry),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["total_inferences"], 2);
        assert_eq!(response.json["local_inferences"], 1);
        assert_eq!(response.json["total_tokens"], 1800);
        assert_eq!(response.json["estimated_tokens_saved"], 1500);
        assert_eq!(
            response.json["assumptions"]["tokens_source"],
            "telemetry_local"
        );
        assert_eq!(response.json["measured_cost_usd"], 0.0123);
    }
    #[tokio::test]
    async fn roi_com_header_ausente_responde_503_e_invalido_400() {
        let (state, _fixture) = authenticated_app().await;
        let missing = request(
            state.clone(),
            "/api/v1/intelligence/productivity-roi",
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(missing.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(missing.json["code"], "service_unavailable");
        let invalid = request(
            state,
            "/api/v1/intelligence/productivity-roi",
            &roi_headers("{nao-e-json", "[]"),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "invalid_tasks_list_header");
    }
    const PROJECTS: &str = r#"[{"id":"proj-a","name":"Projeto A","type":"web","mode":"managed","path":"/p","file_count":2,"files":[],"updated_at":"2026-01-02T03:04:05.000Z"}]"#;
    const IDE_FILES: &str =
        r#"[{"content":"// um\nconst x = 1; // TODO ajustar\n"},{"path":"sem-conteudo.ts"}]"#;
    /// Diretório temporário com um arquivo de código e o header JSON do cwd.
    fn temp_workspace() -> (tempfile::TempDir, String, &'static str) {
        let dir = tempfile::tempdir().unwrap();
        let file = "main.ts";
        std::fs::write(
            dir.path().join(file),
            "// comentário\nexport const x = 1; // TODO ajustar\n",
        )
        .unwrap();
        let cwd = serde_json::to_string(&dir.path().to_string_lossy()).unwrap();
        (dir, cwd, file)
    }
    #[tokio::test]
    async fn tech_debt_le_arquivos_do_disco_pelo_cwd_do_node() {
        let (state, _fixture) = authenticated_app().await;
        let (_dir, cwd, file) = temp_workspace();
        let projects =
            format!(r#"[{{"id":"proj-a","name":"Projeto A","files":["{file}","nao-existe.ts"]}}]"#);
        let response = request(
            state,
            "/api/v1/intelligence/tech-debt/proj-a",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Workspace-Projects", &projects),
                ("X-Calmon-Ide-Files", IDE_FILES),
                ("X-Calmon-Process-Cwd", &cwd),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        // O arquivo existe no cwd enviado: a fonte é o disco, não a IDE.
        assert_eq!(response.json["source"], "workspace_files");
        assert_eq!(response.json["project_id"], "proj-a");
        assert_eq!(response.json["project_name"], "Projeto A");
        assert_eq!(response.json["metrics"]["files_analyzed"], 1);
        assert_eq!(response.json["metrics"]["total_lines_of_code"], 3);
        assert_eq!(response.json["metrics"]["todo_markers"], 1);
    }
    #[tokio::test]
    async fn tech_debt_cai_para_ide_files_quando_o_disco_nao_tem_arquivos() {
        let (state, _fixture) = authenticated_app().await;
        let (_dir, cwd, _file) = temp_workspace();
        let projects =
            r#"[{"id":"proj-b","name":"B","files":["nao-existe-a.ts","nao-existe-b.ts"]}]"#;
        let response = request(
            state,
            "/api/v1/intelligence/tech-debt/proj-b",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Workspace-Projects", projects),
                ("X-Calmon-Ide-Files", IDE_FILES),
                ("X-Calmon-Process-Cwd", &cwd),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["source"], "ide_store");
        assert_eq!(response.json["metrics"]["files_analyzed"], 1);
        assert_eq!(response.json["metrics"]["total_lines_of_code"], 3);
        assert_eq!(response.json["metrics"]["todo_markers"], 1);
    }
    #[tokio::test]
    async fn tech_debt_respeita_o_path_guard_do_express() {
        let (state, _fixture) = authenticated_app().await;
        let (_dir, cwd, _file) = temp_workspace();
        for escape in ["../fora.ts", ".git/config", "C:/Windows/win.ini"] {
            let projects = format!(r#"[{{"id":"p","files":["{escape}"]}}]"#);
            let response = request(
                state.clone(),
                "/api/v1/intelligence/tech-debt/p",
                &[
                    ("x-calmon-session", SESSION),
                    ("X-Calmon-Workspace-Projects", &projects),
                    ("X-Calmon-Ide-Files", "[]"),
                    ("X-Calmon-Process-Cwd", &cwd),
                ],
            )
            .await;
            assert_eq!(response.status, StatusCode::OK, "{escape}");
            assert_eq!(response.json["source"], "metadata", "{escape}");
            assert_eq!(response.json["metrics"]["files_analyzed"], 0, "{escape}");
        }
    }
    #[tokio::test]
    async fn tech_debt_de_projeto_inexistente_responde_404_no_envelope_do_express() {
        let (state, _fixture) = authenticated_app().await;
        let (_dir, cwd, _file) = temp_workspace();
        let response = request(
            state,
            "/api/v1/intelligence/tech-debt/nao-existe",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Workspace-Projects", PROJECTS),
                ("X-Calmon-Ide-Files", IDE_FILES),
                ("X-Calmon-Process-Cwd", &cwd),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::NOT_FOUND);
        assert_eq!(response.json["error"]["code"], "project_not_found");
        assert!(response.json.get("detail").is_none());
    }
    #[tokio::test]
    async fn tech_debt_com_projetos_ausentes_responde_503() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            "/api/v1/intelligence/tech-debt/proj-a",
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "service_unavailable");
    }
    #[tokio::test]
    async fn executive_report_monta_markdown_completo_para_admin() {
        let (state, _fixture) = authenticated_app().await;
        let (_dir, cwd, _file) = temp_workspace();
        let tasks = r#"[{"is_completed":true}]"#;
        let response = request(
            state,
            "/api/v1/intelligence/executive-report?project_id=proj-a",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Workspace-Projects", PROJECTS),
                ("X-Calmon-Ide-Files", IDE_FILES),
                ("X-Calmon-Process-Cwd", &cwd),
                ("X-Calmon-Tasks-List", tasks),
                ("X-Calmon-Telemetry-Records", "[]"),
                ("X-Calmon-Local-Offset-Minutes", "180"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["project_id"], "proj-a");
        assert_eq!(response.json["project_name"], "Projeto A");
        let markdown = response.json["markdown"].as_str().unwrap();
        assert!(markdown.starts_with("# Relatório Executivo — Projeto A"));
        assert!(markdown.contains("- **Atualizado em:** 02/01/2026, 00:04:05"));
        assert!(markdown.contains("## 3. Uso e produtividade (visão global)"));
        assert!(markdown.contains("- **Economia estimada em nuvem:** US$ 0.02 (aprox. R$ 0.11)"));
        assert!(markdown.contains("- **Custo medido:** US$ 0.00"));
        assert!(!markdown.contains("\n\n\n"));
    }
    #[tokio::test]
    async fn executive_report_de_nao_admin_esconde_o_roi_global() {
        let (state, _fixture) = authenticated_app().await;
        let (_dir, cwd, _file) = temp_workspace();
        let response = request(
            state,
            "/api/v1/intelligence/executive-report",
            &[
                ("x-calmon-session", NON_ADMIN_SESSION),
                ("X-Calmon-Workspace-Projects", PROJECTS),
                ("X-Calmon-Ide-Files", IDE_FILES),
                ("X-Calmon-Process-Cwd", &cwd),
                ("X-Calmon-Tasks-List", "[]"),
                ("X-Calmon-Telemetry-Records", "[]"),
                ("X-Calmon-Local-Offset-Minutes", "0"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let markdown = response.json["markdown"].as_str().unwrap();
        assert!(markdown.contains("## 3. Uso e produtividade\n\n- Indicadores globais de ROI disponíveis apenas para administradores."));
        assert!(!markdown.contains("visão global"));
    }
    #[tokio::test]
    async fn executive_report_sem_projeto_responde_404() {
        let (state, _fixture) = authenticated_app().await;
        let (_dir, cwd, _file) = temp_workspace();
        let response = request(
            state,
            "/api/v1/intelligence/executive-report?project_id=nao-existe",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Workspace-Projects", PROJECTS),
                ("X-Calmon-Process-Cwd", &cwd),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::NOT_FOUND);
        assert_eq!(response.json["error"]["code"], "project_not_found");
    }
    #[tokio::test]
    async fn executive_report_com_offset_invalido_responde_400() {
        let (state, _fixture) = authenticated_app().await;
        let (_dir, cwd, _file) = temp_workspace();
        let response = request(
            state,
            "/api/v1/intelligence/executive-report",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Workspace-Projects", PROJECTS),
                ("X-Calmon-Ide-Files", "[]"),
                ("X-Calmon-Process-Cwd", &cwd),
                ("X-Calmon-Tasks-List", "[]"),
                ("X-Calmon-Telemetry-Records", "[]"),
                ("X-Calmon-Local-Offset-Minutes", "abc"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.json["code"], "invalid_local_offset_header");
    }
    #[test]
    fn iso_e_pt_br_replicam_o_date_do_js() {
        use super::{format_js_date, parse_iso_ms};
        assert_eq!(
            parse_iso_ms("2026-12-16T12:34:56.789Z"),
            Some(1_797_424_496_789)
        );
        assert_eq!(parse_iso_ms("2026-12-16"), Some(1_797_379_200_000));
        assert_eq!(
            parse_iso_ms("2026-12-16T12:34:56-03:00"),
            Some(1_797_435_296_000)
        );
        assert_eq!(parse_iso_ms("ontem"), None);
        // Offset 180 = UTC−3 (o mesmo `getTimezoneOffset` do Node).
        assert_eq!(
            format_js_date("2026-12-16T12:34:56.789Z", 180),
            "16/12/2026, 09:34:56"
        );
        assert_eq!(
            format_js_date("2026-12-16T12:34:56.789Z", 0),
            "16/12/2026, 12:34:56"
        );
        assert_eq!(format_js_date("invalido", 0), "Invalid Date");
    }
    #[test]
    fn analise_de_fonte_conta_linhas_crlf_comentarios_e_todos() {
        use super::analyze_source;
        assert_eq!(
            analyze_source("a\r\n// b\n# c\n* d\nTODO e\nFIXME"),
            (6, 3, 2)
        );
        // `\r` isolado não separa linha (igual ao split(/\r?\n/) do JS).
        assert_eq!(analyze_source("a\rb"), (1, 0, 0));
        // \b é ASCII: "éTODO" tem fronteira no JS (é não é \w lá).
        assert_eq!(analyze_source("éTODO"), (1, 0, 1));
    }
}
