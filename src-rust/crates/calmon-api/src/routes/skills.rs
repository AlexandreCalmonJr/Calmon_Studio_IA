// Domínio `skills` (server/routes/skillsRouter.ts) — Lote A da Fase 4.
// ## Enumeração das 8 rotas
// | Rota | Situação | Motivo |
// |---|---|---|
// | `GET /api/v1/skills` | **migrada** | header interno do proxy ou snapshot `skills_list` do SQLite |
// | `GET /api/v1/skills/ponytail` | **migrada** | header interno do proxy ou snapshot `ponytail_state` do SQLite |
// | `POST /api/v1/skills/:id/toggle` | **migrada sob flag** | muta `skillsList` e persiste sob lease `skills` |
// | `POST /api/v1/skills/:id/assign-agents` | **migrada sob flag** | muta `skillsList`/`agentsList` e persiste (skills + agents + agent_skills) |
// | `POST /api/v1/skills/ponytail` | **migrada sob flag** | estado em memória de `AppState.ponytail`; o proxy atualiza a memória do Express com a resposta |
// | `POST /api/v1/skills/create` | **migrada sob flag** | cria em `skillsList` e persiste no SQLite |
// | `POST /api/v1/skills/import-ecc` | **migrada sob flag** | cria em `skillsList` e persiste no SQLite |
// | `DELETE /api/v1/skills/:id` | **migrada sob flag** | remove de `skillsList` e persiste no SQLite (o sync upsert-only não apaga a linha) |
// O Node é o **único escritor** do SQLite por padrão: as 6 rotas de escrita
// ficam no Express e o Axum nem as expõe (o teste de fronteira abaixo garante
// 404/405). Com `CALMON_RUST_WRITES=skills` (porta G9), as mesmas 6 rotas
// passam a existir aqui e cada escrita do domínio executa sob o lease do
// [`crate::writer::DomainWriter`]; o proxy do Express não cai no
// handler Express quando a flag está ligada. As 2 rotas de leitura recebem o
// estado atual do Node por headers internos injetados pelo proxy
// (`server.ts`), com teto de tamanho e validação; nada é truncado.
use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session};
use crate::error::ApiError;
use crate::state::AppState;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use calmon_contracts::{PonytailState, SkillRecord};
use calmon_storage::{
    js_len, js_slice, js_to_string, js_trim, js_truthy, CreateSkillInput, SkillState,
    SkillsRepository, StorageError,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};
// Lista completa de habilidades serializada pelo proxy (JSON em ASCII).
const SKILLS_LIST_HEADER: &str = "x-calmon-skills-list";
// Estado do "ponytail" serializado pelo proxy.
const PONYTAIL_STATE_HEADER: &str = "x-calmon-ponytail-state";
// Mesmo teto adotado pelo proxy do Express (abaixo do limite de header HTTP).
pub const MAX_SKILLS_LIST_HEADER_BYTES: usize = 12_288;
// Estado pequeno e estável: mesmo teto usado pelas rotas `system`.
pub const MAX_PONYTAIL_STATE_HEADER_BYTES: usize = 2_048;
pub fn router(state: AppState) -> Router<AppState> {
    // As 6 rotas de escrita só existem com o escritor habilitado
    // (`CALMON_RUST_WRITES=skills`). Flag desligada = fronteira da Fase 4.
    let writes_enabled = state.skills_writer.is_some();
    // Mesma ordem do requireAuth do Express: sessão → CSRF/Origin → senha.
    let mut session_routes = Router::new()
        .route("/api/v1/skills", get(list_skills))
        .route("/api/v1/skills/ponytail", get(ponytail));
    if writes_enabled {
        session_routes = session_routes
            .route("/api/v1/skills/ponytail", post(set_ponytail))
            .route("/api/v1/skills/create", post(create_skill))
            .route("/api/v1/skills/import-ecc", post(import_ecc))
            .route("/api/v1/skills/{id}/toggle", post(toggle_skill))
            .route("/api/v1/skills/{id}/assign-agents", post(assign_agents))
            .route("/api/v1/skills/{id}", delete(delete_skill));
    }
    let session_routes = session_routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));
    Router::new().merge(session_routes)
}
// Espelha `GET /skills`: usa o estado enviado pelo proxy (header interno)
// quando presente; sem o proxy (backend Rust nativo), lê o snapshot
// `skills_list` do SQLite, a mesma fonte que o Express carregava no boot.
async fn list_skills(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    if headers.contains_key(SKILLS_LIST_HEADER) {
        let raw = state_header(
            &headers,
            SKILLS_LIST_HEADER,
            MAX_SKILLS_LIST_HEADER_BYTES,
            "invalid_skills_header",
        )?;
        let skills: Vec<SkillRecord> = serde_json::from_str(raw).map_err(|_| {
            ApiError::bad_request(
                "invalid_skills_header",
                format!("Header {SKILLS_LIST_HEADER} deve ser o JSON da lista de habilidades."),
            )
        })?;
        return Ok(Json(skills).into_response());
    }
    match load_skills_from_storage(&state).await {
        // O snapshot é devolvido como está no banco (mesma lista que o Node
        // servia), sem exigir todos os campos de `SkillRecord`.
        Some(skills) => Ok(Json(skills).into_response()),
        None => Err(ApiError::service_unavailable(format!(
            "Estado indisponível: header interno {SKILLS_LIST_HEADER} ausente e snapshot skills_list ausente no SQLite."
        ))),
    }
}
// Snapshot `skills_list` do SQLite (fonte que o Express hidratava no boot).
// Qualquer falha de leitura vira `None` para a rota responder 503.
async fn load_skills_from_storage(state: &AppState) -> Option<Value> {
    let storage = state.storage.clone()?;
    let path = storage.path().to_path_buf();
    let snapshot = tokio::task::spawn_blocking(move || -> Result<Value, StorageError> {
        let repo = SkillsRepository::read_only(path)?;
        let state = repo.load_skills_state()?;
        serde_json::to_value(state.skills).map_err(StorageError::from)
    })
    .await
    .ok()?
    .ok()?;
    snapshot.is_array().then_some(snapshot)
}
// Espelha `GET /skills/ponytail`: header do proxy quando presente; sem o
// proxy (backend Rust nativo), lê o snapshot `ponytail_state` do SQLite.
async fn ponytail(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<PonytailState>, ApiError> {
    if headers.contains_key(PONYTAIL_STATE_HEADER) {
        let raw = state_header(
            &headers,
            PONYTAIL_STATE_HEADER,
            MAX_PONYTAIL_STATE_HEADER_BYTES,
            "invalid_ponytail_state_header",
        )?;
        let parsed: PonytailState = serde_json::from_str(raw).map_err(|_| {
            ApiError::bad_request(
                "invalid_ponytail_state_header",
                format!("Header {PONYTAIL_STATE_HEADER} deve ser o JSON do estado do ponytail."),
            )
        })?;
        return Ok(Json(parsed));
    }
    match load_ponytail_from_storage(&state).await {
        Some(parsed) => Ok(Json(parsed)),
        None => Ok(Json(PonytailState {
            level: "senior".to_owned(),
            active: true,
            description:
                "Política global de minimalismo técnico: reutilize código, use a biblioteca padrão e evite dependências redundantes."
                    .to_owned(),
        })),
    }
}
// Snapshot `ponytail_state` do SQLite (fallback sem o proxy Node).
async fn load_ponytail_from_storage(state: &AppState) -> Option<PonytailState> {
    use sqlx::Row;
    let storage = state.storage.clone()?;
    let row = storage
        .fetch_optional(
            "SELECT payload_json FROM app_state_snapshots WHERE namespace = 'ponytail_state'",
            &[],
        )
        .await
        .ok()??;
    let raw: String = row.try_get("payload_json").ok()?;
    serde_json::from_str(&raw).ok()
}
// Header interno obrigatório: ausente → 503 (o Node é a fonte da verdade e não
// há fallback local no Axum); não ASCII, acima do teto ou JSON inválido → 400.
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
// --------------------------------------------------------------- escrita (G9)
// Executa uma operação de escrita do repositório sob lease.
///
// `spawn_blocking`: o repositório é `rusqlite` síncrono e a espera pelo lease
// não pode bloquear uma worker thread do runtime.
async fn run_write<T, F>(state: &AppState, op: F) -> Result<T, ApiError>
where
    T: Send + 'static,
    F: FnOnce(&SkillsRepository) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.skills_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de skills não configurado (CALMON_RUST_WRITES=skills).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = SkillsRepository::writable(db_path)?;
            #[cfg(debug_assertions)]
            maybe_crash_in_transaction(&repo);
            op(&repo)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de skills falhou: {err}")))?
    .map_err(|err| err.into_api_error(domain))
}
// Erro local: os 400/404 de handler do Express respondem só `{detail}` (o
// 404 do DELETE ainda inclui `deleted`/`status`); [`ApiError`] cobre
// 401/403/503/500.
#[derive(Debug)]
enum SkillsError {
    Api(ApiError),
    Detail { status: StatusCode, body: Value },
}
impl SkillsError {
    fn detail(status: StatusCode, detail: impl Into<String>) -> Self {
        Self::Detail {
            status,
            body: json!({ "detail": detail.into() }),
        }
    }
    fn skill_not_found() -> Self {
        Self::detail(StatusCode::NOT_FOUND, "Habilidade não encontrada.")
    }
    /// `res.status(404).json({ detail, deleted: false, status: 'not_found' })`.
    fn skill_not_found_on_delete() -> Self {
        Self::Detail {
            status: StatusCode::NOT_FOUND,
            body: json!({
                "detail": "Habilidade não encontrada.",
                "deleted": false,
                "status": "not_found",
            }),
        }
    }
}
impl From<ApiError> for SkillsError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}
impl IntoResponse for SkillsError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Detail { status, body } => (status, Json(body)).into_response(),
        }
    }
}
// Corpo JSON cru: o Express aceita qualquer JSON (não há schema zod nestas
// rotas) e coage campo a campo, então os tipos são reproduzidos no handler.
fn body_value(body: Option<Json<Value>>) -> Value {
    body.map(|Json(value)| value).unwrap_or(Value::Null)
}
// `String(value || fallback)` do Express.
fn body_string_or(body: &Value, key: &str, fallback: &str) -> String {
    match body.get(key) {
        Some(value) if js_truthy(value) => js_to_string(value),
        _ => fallback.to_owned(),
    }
}
// `Array.isArray(value) ? value.map(String) : []`.
fn body_string_array(body: &Value, key: &str) -> Vec<String> {
    match body.get(key) {
        Some(Value::Array(items)) => items.iter().map(js_to_string).collect(),
        _ => Vec::new(),
    }
}
// `POST /api/v1/skills/{id}/toggle` sob lease.
async fn toggle_skill(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<SkillState>, SkillsError> {
    let toggled = run_write(&state, move |repo| {
        let mut input = repo.load_skills_state()?;
        let now = repo.now_iso()?;
        repo.toggle_approval_sync(&mut input, &id, &now)
    })
    .await?;
    toggled.map(Json).ok_or_else(SkillsError::skill_not_found)
}
// `POST /api/v1/skills/{id}/assign-agents` sob lease.
async fn assign_agents(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<SkillState>, SkillsError> {
    let body = body_value(body);
    // Mesmo `Array.from(new Set(agent_roles.map(String)))` do Node: o
    // repositório deduplica preservando a primeira ocorrência.
    let roles = body_string_array(&body, "agent_roles");
    let assigned = run_write(&state, move |repo| {
        let mut input = repo.load_skills_state()?;
        let now = repo.now_iso()?;
        repo.assign_agents_sync(&mut input, &id, &roles, &now)
    })
    .await?;
    assigned.map(Json).ok_or_else(SkillsError::skill_not_found)
}
// `POST /api/v1/skills/create` sob lease (201 como o Express).
async fn create_skill(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<SkillState>), SkillsError> {
    let body = body_value(body);
    let created = run_write(&state, move |repo| {
        let now = repo.now_iso()?;
        let content_hash = format!("sha256:{}", repo.random_hex(6)?);
        let mut input = repo.load_skills_state()?;
        repo.create_skill_sync(
            &mut input,
            &CreateSkillInput {
                id: body
                    .get("id")
                    .filter(|value| js_truthy(value))
                    .map(js_to_string),
                name: Some(body_string_or(&body, "name", "Nova Habilidade")),
                description: Some(body_string_or(&body, "description", "")),
                domain: Some(body_string_or(&body, "domain", "general")),
                instructions: Some(body_string_or(&body, "instructions", "")),
                assigned_agents: body_string_array(&body, "assigned_agents"),
                content_hash,
                now,
            },
        )
    })
    .await?;
    Ok((StatusCode::CREATED, Json(created)))
}
// `DELETE /api/v1/skills/{id}` sob lease (mesma semântica do Node: remove da
// lista e persiste; o sync upsert-only não apaga a linha de `skills`).
async fn delete_skill(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, SkillsError> {
    let removed = run_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.remove_skill_sync(&id, &now)
    })
    .await?;
    if removed.is_none() {
        return Err(SkillsError::skill_not_found_on_delete());
    }
    Ok(Json(json!({ "deleted": true, "status": "deleted" })))
}
// `POST /api/v1/skills/ponytail`: estado do Axum persistido em
// `app_state_snapshots['ponytail_state']` sob o lease `skills`, para o
// supervisor/Express (que lê o mesmo namespace) ficar coerente entre leituras.
async fn set_ponytail(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<PonytailState>, SkillsError> {
    let body = body_value(body);
    let updated = {
        let mut current = state
            .ponytail
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // `String(req.body?.level || 'senior')`.
        current.level = match body.get("level") {
            Some(level) if js_truthy(level) => js_to_string(level),
            _ => "senior".to_owned(),
        };
        current.clone()
    };
    if let Some(writer) = state.skills_writer.clone() {
        let payload = serde_json::to_value(&updated).unwrap_or(Value::Null);
        let outcome = tokio::task::spawn_blocking(move || {
            writer.with_lease(move |db_path| {
                let repo = calmon_storage::AgentsRepository::writable(db_path)?;
                repo.save_namespace("ponytail_state", &payload)
            })
        })
        .await;
        match outcome {
            Ok(Ok(())) => {}
            _ => {
                tracing::warn!(
                    "não foi possível persistir o estado do Ponytail em app_state_snapshots"
                );
            }
        }
    }
    Ok(Json(updated))
}
// `POST /api/v1/skills/import-ecc` sob lease.
async fn import_ecc(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), SkillsError> {
    let body = body_value(body);
    // `typeof content === 'string' ? content.trim() : ''`.
    let raw = match body.get("content") {
        Some(Value::String(content)) => js_trim(content).to_owned(),
        _ => String::new(),
    };
    if raw.is_empty() || js_len(&raw) > 100_000 {
        return Err(SkillsError::detail(
            StatusCode::BAD_REQUEST,
            "Conteúdo Markdown ECC inválido ou muito extenso.",
        ));
    }
    let meta = parse_ecc_markdown(&raw)?;
    let skill = run_write(&state, move |repo| {
        let now = repo.now_iso()?;
        let content_hash = format!("sha256:{}", repo.random_hex(6)?);
        let skill = SkillState {
            // O slug do Node usa o nome cru, antes do corte de 120.
            id: format!("ecc_{}_{}", ecc_slug(&meta.name), base36(now_ms())),
            name: js_slice(&meta.name, 120),
            version: Some(js_slice(
                if meta.version.is_empty() {
                    "1.0.0"
                } else {
                    meta.version.as_str()
                },
                24,
            )),
            origin: Some("imported_ecc".to_owned()),
            license: Some(js_slice(&meta.license, 48)),
            description: Some(js_slice(
                if meta.description.is_empty() {
                    "Habilidade importada via especificação ECC Markdown."
                } else {
                    meta.description.as_str()
                },
                400,
            )),
            domain: Some(js_slice(
                if meta.domain.is_empty() {
                    "general"
                } else {
                    meta.domain.as_str()
                },
                48,
            )),
            allowed_tools: Some(vec!["read_file".to_owned()]),
            required_permissions: Some(vec!["skills:read".to_owned()]),
            assigned_agents: vec!["calmon_master".to_owned()],
            content_hash: Some(content_hash),
            is_approved: true,
            is_revoked: Some(false),
            // `body || meta.description || meta.name`, com os valores crus.
            instructions: Some(if !meta.body.is_empty() {
                meta.body.clone()
            } else if !meta.description.is_empty() {
                meta.description.clone()
            } else {
                meta.name.clone()
            }),
            created_at: Some(now.clone()),
            updated_at: Some(now.clone()),
            extra: serde_json::Map::new(),
        };
        repo.import_skill_sync(&skill, &now)?;
        Ok(skill)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(json!({ "skill": skill }))))
}
fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}
// `Date.now().toString(36)` do Node.
fn base36(mut value: u128) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if value == 0 {
        return "0".to_owned();
    }
    let mut out = Vec::new();
    while value > 0 {
        out.push(DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_else(|_| "0".to_owned())
}
// `meta.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')...slice(0, 32) || 'skill'`.
fn ecc_slug(name: &str) -> String {
    let mut out = String::new();
    let mut underscore = false;
    for ch in name.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            underscore = false;
        } else if !underscore {
            out.push('_');
            underscore = true;
        }
    }
    let slug: String = out.trim_matches('_').chars().take(32).collect();
    if slug.is_empty() {
        "skill".to_owned()
    } else {
        slug
    }
}
// Campos do frontmatter ECC crus (o corte do Node é aplicado na montagem).
struct EccMeta {
    name: String,
    license: String,
    version: String,
    description: String,
    domain: String,
    body: String,
}
// Delimitador do frontmatter: `---` seguido só de espaços, como o
// `\r?\n---\s*` do regex do Node (a linha precisa começar em `---`).
fn is_frontmatter_delimiter(line: &str) -> bool {
    line.strip_prefix("---")
        .map(|rest| rest.trim().is_empty())
        .unwrap_or(false)
}
// `val.slice(1, -1)` quando o valor começa e termina com a MESMA aspa.
fn strip_yaml_quotes(value: &str) -> String {
    let Some(first) = value.chars().next() else {
        return String::new();
    };
    if (first == '"' || first == '\'') && value.ends_with(first) {
        let mut out = value.to_owned();
        out.remove(0);
        out.pop();
        return out;
    }
    value.to_owned()
}
// Parser equivalente ao regex de frontmatter do `skillsRouter.ts`:
// `/^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n([\s\S]*))?$/`.
fn parse_ecc_markdown(raw: &str) -> Result<EccMeta, SkillsError> {
    // Sem normalizar CRLF: o corpo do Node preserva os `\r\n` internos.
    let mut lines = raw.split('\n');
    let opening = lines.next().unwrap_or_default();
    if !is_frontmatter_delimiter(opening) {
        return Err(frontmatter_error());
    }
    let mut yaml_lines = Vec::new();
    let mut body_lines = Vec::new();
    let mut in_body = false;
    for (index, line) in lines.enumerate() {
        if !in_body && is_frontmatter_delimiter(line) {
            // O `\r?\n` antes do fechamento não pode ser o mesmo consumido pela
            // abertura: `---\n---` não casa no regex do Node.
            if index == 0 {
                return Err(frontmatter_error());
            }
            in_body = true;
            continue;
        }
        if in_body {
            body_lines.push(line);
        } else {
            yaml_lines.push(line);
        }
    }
    if !in_body {
        return Err(frontmatter_error());
    }
    let mut meta: HashMap<String, String> = HashMap::new();
    for line in yaml_lines {
        let Some(colon) = line.find(':') else {
            continue;
        };
        if colon == 0 {
            continue;
        }
        let key = line[..colon].trim();
        if key.is_empty() {
            continue;
        }
        let value = strip_yaml_quotes(line[colon + 1..].trim());
        meta.insert(key.to_owned(), value);
    }
    let name = meta.get("name").cloned().unwrap_or_default();
    let license = meta.get("license").cloned().unwrap_or_default();
    if name.is_empty() || license.is_empty() {
        return Err(SkillsError::detail(
            StatusCode::BAD_REQUEST,
            "Frontmatter ECC deve declarar os campos obrigatórios \"name\" e \"license\".",
        ));
    }
    Ok(EccMeta {
        name,
        license,
        version: meta.get("version").cloned().unwrap_or_default(),
        description: meta.get("description").cloned().unwrap_or_default(),
        domain: meta.get("domain").cloned().unwrap_or_default(),
        body: js_trim(&body_lines.join("\n")).to_owned(),
    })
}
fn frontmatter_error() -> SkillsError {
    SkillsError::detail(
        StatusCode::BAD_REQUEST,
        "Frontmatter YAML obrigatório (delimitado por ---).",
    )
}
// Injeção de crash para o teste de migração controlada (porta G9).
///
// Compilada SÓ em builds de debug e ativada por
// `CALMON_TEST_CRASH_IN_TX=1`: abre uma transação `BEGIN IMMEDIATE`, grava
// skill + snapshot parciais e aborta o processo sem COMMIT. O binário de
// release não contém este caminho. A reabertura pelo WAL descarta a
// transação inteira (rollback), provando que não sobra estado parcial.
#[cfg(debug_assertions)]
fn maybe_crash_in_transaction(repo: &SkillsRepository) {
    if std::env::var("CALMON_TEST_CRASH_IN_TX").as_deref() != Ok("1") {
        return;
    }
    let _ = repo.connection().execute_batch(
        "BEGIN IMMEDIATE;
         INSERT INTO skills (id, name, origin, domain, description, instructions, is_approved, updated_at)
           VALUES ('skill_crash_partial', 'Parcial', 'user', 'geral', '', '', 1, '2026-01-01T00:00:00.000Z')
           ON CONFLICT(id) DO NOTHING;
         INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
           VALUES ('skills_list', '[{\"id\":\"skill_crash_partial\"}]', '2026-01-01T00:00:00.000Z')
           ON CONFLICT(namespace) DO UPDATE SET payload_json = excluded.payload_json;",
    );
    eprintln!("[G9] CALMON_TEST_CRASH_IN_TX: abortando no meio da transação");
    std::process::abort();
}
#[cfg(test)]
mod tests {
    use crate::auth::test_support::{fixture, Fixture, FixtureBuilder};
    use crate::writer::DomainWriter;
    use crate::{build_app, state::AppState};
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use calmon_storage::WriterCoordinator;
    use http_body_util::BodyExt;
    use sqlx::Row;
    use std::sync::Arc;
    use std::time::Duration;
    use tower::ServiceExt;
    const SESSION: &str = "sess-ana";
    // Headers HTTP só aceitam ASCII: os testes usam conteúdo sem acentos para
    // comparar o corpo byte a byte (o proxy real escapa não-ASCII como \uXXXX).
    const SKILL_RAW: &str = r#"{"id":"skill_x","name":"Habilidade X","version":"1.0.0","origin":"builtin","license":"MIT","description":"Descricao.","domain":"security","allowed_tools":["read_file"],"required_permissions":["skills:read"],"assigned_agents":["sentinel_security"],"content_hash":"sha256:00","is_approved":true,"is_revoked":false,"instructions":"Instrucoes.","created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-01T00:00:00.000Z"}"#;
    const PONYTAIL_RAW: &str =
        r#"{"level":"senior","active":true,"description":"Validacao de contexto."}"#;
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
    ) -> Response {
        send(state, method, uri, headers, None).await
    }
    /// Variante com corpo JSON (o `content-type` precisa vir nos headers).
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
        let body = match body {
            Some(text) => Body::from(text.to_owned()),
            None => Body::empty(),
        };
        let response = build_app(state)
            .oneshot(builder.body(body).unwrap())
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
    async fn get(uri: &str, headers: &[(&str, &str)]) -> Response {
        request(AppState::new("4.2.1"), Method::GET, uri, headers).await
    }
    /// Estado com sessão válida. O `Fixture` precisa sobreviver ao teste para
    /// manter o banco temporário em disco.
    async fn authenticated_app() -> (AppState, Fixture) {
        let fixture = fixture().await;
        let state = AppState::new("4.2.1").with_storage(fixture.db.clone());
        (state, fixture)
    }
    /// Skills e agentes semeados no snapshot `skills_list` e na tabela `agents`.
    const SEED_SKILLS: &str = r#"[
      {"id":"skill_x","name":"Habilidade X","version":"1.0.0","origin":"builtin","license":"MIT","description":"Descricao.","domain":"security","allowed_tools":["read_file"],"required_permissions":["skills:read"],"assigned_agents":["sentinel_security"],"content_hash":"sha256:00","is_approved":true,"is_revoked":false,"instructions":"Instrucoes.","created_at":"2026-01-01T00:00:00.000Z","updated_at":"2026-01-01T00:00:00.000Z"},
      {"id":"skill_y","name":"Habilidade Y","origin":"user","domain":"geral","assigned_agents":[],"is_approved":false,"updated_at":"2026-01-01T00:00:00.000Z"}
    ]"#;
    /// Schema mínimo do domínio `skills` (mesmas colunas do `models.ts`).
    const SKILLS_DDL: &str = r#"
CREATE TABLE IF NOT EXISTS agents (
  role TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  handle TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  system_prompt TEXT NOT NULL DEFAULT '',
  preferred_model TEXT NOT NULL DEFAULT 'gemini-2.5-flash',
  autonomy_level TEXT NOT NULL DEFAULT 'confirm',
  is_custom INTEGER NOT NULL DEFAULT 0,
  installed_skills_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'system',
  domain TEXT NOT NULL DEFAULT 'geral',
  description TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  is_approved INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  slug TEXT,
  version TEXT NOT NULL DEFAULT '1.0.0',
  when_to_use TEXT NOT NULL DEFAULT '',
  keywords_json TEXT NOT NULL DEFAULT '[]',
  body_markdown TEXT NOT NULL DEFAULT '',
  content_hash TEXT,
  blueprint_version INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS agent_skills (
  agent_role TEXT NOT NULL REFERENCES agents(role) ON DELETE CASCADE,
  skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (agent_role, skill_id)
);
CREATE TABLE IF NOT EXISTS app_state_snapshots (
  namespace TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
)
"#;
    /// Banco do fixture com o domínio skills semeado e um escritor de lease
    /// apontando para o mesmo arquivo (o `TempDir` do lease fica vivo no teste).
    async fn writable_app() -> (AppState, Fixture, tempfile::TempDir) {
        let builder = FixtureBuilder::new().await;
        for statement in SKILLS_DDL.split(';') {
            if statement.trim().is_empty() {
                continue;
            }
            sqlx::query(statement)
                .execute(builder.pool())
                .await
                .unwrap();
        }
        sqlx::query(
            "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
             VALUES ('skills_list', ?1, '2026-01-01T00:00:00.000Z')",
        )
        .bind(SEED_SKILLS)
        .execute(builder.pool())
        .await
        .unwrap();
        for role in ["sentinel_security", "calmon_master"] {
            sqlx::query(
                "INSERT INTO agents (role, name, handle, updated_at)
                 VALUES (?1, ?1, ?2, '2026-01-01T00:00:00.000Z')",
            )
            .bind(role)
            .bind(format!("@{role}"))
            .execute(builder.pool())
            .await
            .unwrap();
        }
        let fixture = builder.finish().await;
        let state = AppState::new("4.2.1").with_storage(fixture.db.clone());
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = DomainWriter::new(
            "skills",
            fixture.db.path(),
            Arc::new(WriterCoordinator::new(lease_dir.path())),
            Duration::from_millis(500),
        );
        (
            state.with_skills_writer(Arc::new(writer)),
            fixture,
            lease_dir,
        )
    }
    fn json_headers() -> Vec<(&'static str, &'static str)> {
        vec![
            ("x-calmon-session", SESSION),
            ("content-type", "application/json"),
        ]
    }
    fn auth_headers() -> Vec<(&'static str, &'static str)> {
        vec![("x-calmon-session", SESSION)]
    }
    /// Snapshot `skills_list` gravado no SQLite.
    async fn skills_snapshot(fixture: &Fixture) -> serde_json::Value {
        let rows = fixture
            .db
            .fetch_all(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = 'skills_list'",
                &[],
            )
            .await
            .unwrap();
        serde_json::from_str(rows[0].get::<String, _>("payload_json").as_str()).unwrap()
    }
    /// `installed_skills_json` persistido para um papel.
    async fn installed_skills(fixture: &Fixture, role: &str) -> serde_json::Value {
        let rows = fixture
            .db
            .fetch_all(
                "SELECT installed_skills_json FROM agents WHERE role = ?1",
                &[calmon_storage::Param::Text(role.to_owned())],
            )
            .await
            .unwrap();
        serde_json::from_str(rows[0].get::<String, _>("installed_skills_json").as_str()).unwrap()
    }
    #[tokio::test]
    async fn skills_sem_sessao_responde_401_mesmo_com_header_de_estado() {
        let header = format!("[{SKILL_RAW}]");
        let response = get(
            "/api/v1/skills",
            &[("X-Calmon-Skills-List", header.as_str())],
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
        // Mesma forma do requireAuth do Express: {detail, code}, sem `error`.
        assert!(response.json.get("error").is_none());
    }
    #[tokio::test]
    async fn ponytail_sem_sessao_responde_401() {
        let response = get(
            "/api/v1/skills/ponytail",
            &[("X-Calmon-Ponytail-State", PONYTAIL_RAW)],
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
    }
    #[tokio::test]
    async fn skills_com_sessao_valida_devolve_o_json_do_node_byte_a_byte() {
        let (state, _fixture) = authenticated_app().await;
        let header = format!("[{SKILL_RAW}]");
        let response = request(
            state,
            Method::GET,
            "/api/v1/skills",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Skills-List", &header),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.content_type.as_deref(), Some("application/json"));
        assert_eq!(response.body, header);
    }
    #[tokio::test]
    async fn ponytail_com_sessao_valida_devolve_o_json_do_node_byte_a_byte() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/skills/ponytail",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Ponytail-State", PONYTAIL_RAW),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.content_type.as_deref(), Some("application/json"));
        assert_eq!(response.body, PONYTAIL_RAW);
    }
    #[tokio::test]
    async fn skills_sem_header_de_estado_responde_503() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/skills",
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "service_unavailable");
        assert!(response.json["detail"]
            .as_str()
            .unwrap()
            .contains("x-calmon-skills-list"));
    }
    #[tokio::test]
    async fn skills_sem_header_le_do_snapshot_do_sqlite() {
        let (state, _fixture, _lease) = writable_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/skills",
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(
            response.json,
            serde_json::from_str::<serde_json::Value>(SEED_SKILLS).unwrap()
        );
    }
    #[tokio::test]
    async fn ponytail_sem_header_le_do_snapshot_do_sqlite() {
        let (state, fixture, _lease) = writable_app().await;
        let repo = calmon_storage::SkillsRepository::writable(fixture.db.path()).unwrap();
        repo.connection()
            .execute(
                "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at) \
                 VALUES ('ponytail_state', ?1, '2026-01-01T00:00:00.000Z')",
                (PONYTAIL_RAW,),
            )
            .unwrap();
        let response = request(
            state,
            Method::GET,
            "/api/v1/skills/ponytail",
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.content_type.as_deref(), Some("application/json"));
        assert_eq!(response.body, PONYTAIL_RAW);
    }
    #[tokio::test]
    async fn skills_com_header_json_invalido_responde_400() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/skills",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Skills-List", "{nao-e-json"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.json["code"], "invalid_skills_header");
        assert_eq!(response.json["detail"], response.json["error"]);
    }
    #[tokio::test]
    async fn ponytail_com_header_json_invalido_responde_400() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/skills/ponytail",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Ponytail-State", "nao-e-json"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.json["code"], "invalid_ponytail_state_header");
    }
    #[tokio::test]
    async fn skills_com_header_acima_do_teto_responde_400() {
        let (state, _fixture) = authenticated_app().await;
        let oversized = format!(
            r#"[{{"id":"skill_x","name":"X","version":"1.0.0","origin":"user","license":"Custom","description":"{}","domain":"general","allowed_tools":[],"required_permissions":[],"assigned_agents":[],"content_hash":"sha256:00","is_approved":true,"is_revoked":false,"instructions":"","created_at":"a","updated_at":"b"}}]"#,
            "x".repeat(super::MAX_SKILLS_LIST_HEADER_BYTES)
        );
        let response = request(
            state,
            Method::GET,
            "/api/v1/skills",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Skills-List", &oversized),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.json["code"], "invalid_skills_header");
    }
    #[tokio::test]
    async fn ponytail_com_header_acima_do_teto_responde_400() {
        let (state, _fixture) = authenticated_app().await;
        let oversized = format!(
            r#"{{"level":"senior","active":true,"description":"{}"}}"#,
            "x".repeat(super::MAX_PONYTAIL_STATE_HEADER_BYTES)
        );
        let response = request(
            state,
            Method::GET,
            "/api/v1/skills/ponytail",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Ponytail-State", &oversized),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.json["code"], "invalid_ponytail_state_header");
    }
    #[tokio::test]
    async fn skills_com_cookie_de_sessao_nao_exige_csrf_em_get() {
        let (state, _fixture) = authenticated_app().await;
        let header = format!("[{SKILL_RAW}]");
        let response = request(
            state,
            Method::GET,
            "/api/v1/skills",
            &[
                ("cookie", "calmon_session=sess-ana"),
                ("X-Calmon-Skills-List", &header),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.body, header);
    }
    #[tokio::test]
    async fn skills_com_troca_de_senha_pendente_responde_403() {
        let (state, _fixture) = authenticated_app().await;
        let header = format!("[{SKILL_RAW}]");
        let response = request(
            state,
            Method::GET,
            "/api/v1/skills",
            &[
                ("x-calmon-session", "sess-dora-troca"),
                ("X-Calmon-Skills-List", &header),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(response.json["code"], "password_change_required");
        assert_eq!(response.json["must_change_password"], true);
    }
    /// Sem escritor as 6 rotas de escrita continuam no Express: o Axum não
    /// pode expô-las. `POST /skills/ponytail` responde 405 porque o caminho
    /// existe só para GET (as camadas de sessão rodam antes do método); as
    /// demais caem no fallback 404 do envelope.
    #[tokio::test]
    async fn sem_escritor_as_rotas_de_escrita_nao_sao_expostas() {
        let (state, _fixture) = authenticated_app().await;
        let deferred: &[(Method, &str, StatusCode)] = &[
            (
                Method::POST,
                "/api/v1/skills/ponytail",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::POST,
                "/api/v1/skills/skill_english_roleplay/toggle",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/skills/skill_english_roleplay/assign-agents",
                StatusCode::NOT_FOUND,
            ),
            (Method::POST, "/api/v1/skills/create", StatusCode::NOT_FOUND),
            (
                Method::POST,
                "/api/v1/skills/import-ecc",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::DELETE,
                "/api/v1/skills/skill_english_roleplay",
                StatusCode::NOT_FOUND,
            ),
        ];
        for (method, uri, expected) in deferred {
            let response = request(
                state.clone(),
                method.clone(),
                uri,
                &[("x-calmon-session", SESSION)],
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
    #[tokio::test]
    async fn toggle_sob_lease_alterna_aprovacao_e_persiste() {
        let (state, fixture, _lease) = writable_app().await;
        let auth = auth_headers();
        let first = send(
            state.clone(),
            Method::POST,
            "/api/v1/skills/skill_x/toggle",
            &auth,
            None,
        )
        .await;
        assert_eq!(first.status, StatusCode::OK);
        assert_eq!(first.json["id"], "skill_x");
        assert_eq!(first.json["is_approved"], false);
        assert_ne!(first.json["updated_at"], "2026-01-01T00:00:00.000Z");
        assert_eq!(skills_snapshot(&fixture).await[0]["is_approved"], false);
        let second = send(
            state.clone(),
            Method::POST,
            "/api/v1/skills/skill_x/toggle",
            &auth,
            None,
        )
        .await;
        assert_eq!(second.json["is_approved"], true);
        assert_eq!(skills_snapshot(&fixture).await[0]["is_approved"], true);
        let missing = send(
            state,
            Method::POST,
            "/api/v1/skills/nao_existe/toggle",
            &auth,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json,
            serde_json::json!({"detail": "Habilidade não encontrada."})
        );
    }
    #[tokio::test]
    async fn assign_agents_sob_lease_deduplica_e_recalcula_installed_skills() {
        let (state, fixture, _lease) = writable_app().await;
        let headers = json_headers();
        let assigned = send(
            state.clone(),
            Method::POST,
            "/api/v1/skills/skill_x/assign-agents",
            &headers,
            Some(r#"{"agent_roles":["sentinel_security","calmon_master","sentinel_security",7]}"#),
        )
        .await;
        assert_eq!(assigned.status, StatusCode::OK);
        assert_eq!(
            assigned.json["assigned_agents"],
            serde_json::json!(["sentinel_security", "calmon_master", "7"])
        );
        assert_eq!(
            installed_skills(&fixture, "sentinel_security").await,
            serde_json::json!(["Habilidade X"])
        );
        assert_eq!(
            installed_skills(&fixture, "calmon_master").await,
            serde_json::json!(["Habilidade X"])
        );
        // Corpo sem array zera os papéis, como `Array.isArray ? ... : []`.
        let cleared = send(
            state.clone(),
            Method::POST,
            "/api/v1/skills/skill_x/assign-agents",
            &headers,
            Some(r#"{"agent_roles":"nao-e-array"}"#),
        )
        .await;
        assert_eq!(cleared.status, StatusCode::OK);
        assert_eq!(cleared.json["assigned_agents"], serde_json::json!([]));
        assert_eq!(
            installed_skills(&fixture, "sentinel_security").await,
            serde_json::json!([])
        );
        let missing = send(
            state,
            Method::POST,
            "/api/v1/skills/nao_existe/assign-agents",
            &headers,
            Some("{}"),
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json,
            serde_json::json!({"detail": "Habilidade não encontrada."})
        );
    }
    #[tokio::test]
    async fn ponytail_post_atualiza_estado_em_memoria() {
        let (state, _fixture, _lease) = writable_app().await;
        let headers = json_headers();
        let set = send(
            state.clone(),
            Method::POST,
            "/api/v1/skills/ponytail",
            &headers,
            Some(r#"{"level":"master"}"#),
        )
        .await;
        assert_eq!(set.status, StatusCode::OK);
        assert_eq!(set.json["level"], "master");
        assert_eq!(set.json["active"], true);
        assert!(set.json["description"]
            .as_str()
            .unwrap()
            .contains("Validação de contexto"));
        // `String(level || 'senior')`: falsy cai no default.
        for body in [
            r#"{"level":""}"#,
            r#"{"level":null}"#,
            r#"{"level":0}"#,
            r#"{"level":false}"#,
            "{}",
        ] {
            let response = send(
                state.clone(),
                Method::POST,
                "/api/v1/skills/ponytail",
                &headers,
                Some(body),
            )
            .await;
            assert_eq!(response.json["level"], "senior", "{body}");
        }
        let truthy = send(
            state.clone(),
            Method::POST,
            "/api/v1/skills/ponytail",
            &headers,
            Some(r#"{"level":42}"#),
        )
        .await;
        assert_eq!(truthy.json["level"], "42");
        // GET continua lendo o estado injetado pelo proxy no header.
        let header = r#"{"level":"master","active":true,"description":"Validacao."}"#;
        let got = request(
            state,
            Method::GET,
            "/api/v1/skills/ponytail",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Ponytail-State", header),
            ],
        )
        .await;
        assert_eq!(got.status, StatusCode::OK);
        assert_eq!(got.body, header);
    }
    #[tokio::test]
    async fn create_sob_lease_usa_defaults_e_coercao_do_express() {
        let (state, fixture, _lease) = writable_app().await;
        let headers = json_headers();
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/skills/create",
            &headers,
            Some(r#"{"id":"skill_nova","name":"Nova","assigned_agents":["calmon_master",7]}"#),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        assert_eq!(created.json["id"], "skill_nova");
        assert_eq!(created.json["name"], "Nova");
        assert_eq!(created.json["version"], "1.0.0");
        assert_eq!(created.json["origin"], "user");
        assert_eq!(created.json["license"], "Custom");
        assert_eq!(created.json["domain"], "general");
        assert_eq!(created.json["description"], "");
        assert_eq!(created.json["instructions"], "");
        assert_eq!(
            created.json["assigned_agents"],
            serde_json::json!(["calmon_master", "7"])
        );
        assert_eq!(created.json["is_approved"], true);
        assert_eq!(created.json["is_revoked"], false);
        assert!(created.json["content_hash"]
            .as_str()
            .unwrap()
            .starts_with("sha256:"));
        assert_eq!(skills_snapshot(&fixture).await[0]["id"], "skill_nova");
        let generated = send(
            state.clone(),
            Method::POST,
            "/api/v1/skills/create",
            &headers,
            Some("{}"),
        )
        .await;
        assert_eq!(generated.status, StatusCode::CREATED);
        assert!(generated.json["id"].as_str().unwrap().starts_with("skill_"));
        let coerced = send(
            state.clone(),
            Method::POST,
            "/api/v1/skills/create",
            &headers,
            Some(r#"{"name":42,"domain":"","description":false}"#),
        )
        .await;
        assert_eq!(coerced.json["name"], "42");
        assert_eq!(coerced.json["domain"], "general");
        assert_eq!(coerced.json["description"], "");
        // JSON malformado: o `express.json()` do Node também responde 400.
        let malformed = send(
            state,
            Method::POST,
            "/api/v1/skills/create",
            &headers,
            Some("{nao-e-json"),
        )
        .await;
        assert_eq!(malformed.status, StatusCode::BAD_REQUEST);
    }
    #[tokio::test]
    async fn import_ecc_sob_lease_cria_skill_com_metadados() {
        let (state, fixture, _lease) = writable_app().await;
        let headers = json_headers();
        let content = "---\nname: \"ECC Teste\"\nversion: \"2.0.0\"\ndomain: \"qa\"\nlicense: \"MIT\"\ndescription: \"Valida fluxo ECC\"\n---\n# Diretrizes\nPassos de teste.";
        let body = serde_json::json!({ "content": content }).to_string();
        let response = send(
            state,
            Method::POST,
            "/api/v1/skills/import-ecc",
            &headers,
            Some(&body),
        )
        .await;
        assert_eq!(response.status, StatusCode::CREATED);
        let skill = &response.json["skill"];
        assert_eq!(skill["name"], "ECC Teste");
        assert_eq!(skill["version"], "2.0.0");
        assert_eq!(skill["origin"], "imported_ecc");
        assert_eq!(skill["license"], "MIT");
        assert_eq!(skill["domain"], "qa");
        assert_eq!(skill["description"], "Valida fluxo ECC");
        assert_eq!(skill["instructions"], "# Diretrizes\nPassos de teste.");
        assert_eq!(
            skill["assigned_agents"],
            serde_json::json!(["calmon_master"])
        );
        assert!(skill["id"].as_str().unwrap().starts_with("ecc_ecc_teste_"));
        assert_eq!(skills_snapshot(&fixture).await[0]["id"], skill["id"]);
    }
    #[tokio::test]
    async fn import_ecc_validacoes_400_com_mensagem_do_express() {
        let (state, _fixture, _lease) = writable_app().await;
        let headers = json_headers();
        let no_frontmatter = send(
            state.clone(),
            Method::POST,
            "/api/v1/skills/import-ecc",
            &headers,
            Some(r#"{"content":"sem frontmatter"}"#),
        )
        .await;
        assert_eq!(no_frontmatter.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            no_frontmatter.json,
            serde_json::json!({"detail": "Frontmatter YAML obrigatório (delimitado por ---)."})
        );
        let missing_license = send(
            state.clone(),
            Method::POST,
            "/api/v1/skills/import-ecc",
            &headers,
            Some(r#"{"content":"---\nname: X\n---\ncorpo"}"#),
        )
        .await;
        assert_eq!(missing_license.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            missing_license.json,
            serde_json::json!({"detail": "Frontmatter ECC deve declarar os campos obrigatórios \"name\" e \"license\"."})
        );
        for body in [
            "{}".to_owned(),
            r#"{"content":""}"#.to_owned(),
            r#"{"content":42}"#.to_owned(),
            serde_json::json!({"content": format!("---\nname: X\nlicense: MIT\n---\n{}", "x".repeat(100_001))})
                .to_string(),
        ] {
            let response = send(
                state.clone(),
                Method::POST,
                "/api/v1/skills/import-ecc",
                &headers,
                Some(&body),
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(
                response.json,
                serde_json::json!({"detail": "Conteúdo Markdown ECC inválido ou muito extenso."}),
                "{body}"
            );
        }
        let malformed = send(
            state,
            Method::POST,
            "/api/v1/skills/import-ecc",
            &headers,
            Some("{nao-e-json"),
        )
        .await;
        assert_eq!(malformed.status, StatusCode::BAD_REQUEST);
    }
    #[tokio::test]
    async fn delete_sob_lease_remove_e_reproduz_o_404_do_express() {
        let (state, fixture, _lease) = writable_app().await;
        let auth = auth_headers();
        let removed = send(
            state.clone(),
            Method::DELETE,
            "/api/v1/skills/skill_x",
            &auth,
            None,
        )
        .await;
        assert_eq!(removed.status, StatusCode::OK);
        assert_eq!(
            removed.json,
            serde_json::json!({"deleted": true, "status": "deleted"})
        );
        let snapshot = skills_snapshot(&fixture).await;
        assert!(snapshot
            .as_array()
            .unwrap()
            .iter()
            .all(|skill| skill["id"] != "skill_x"));
        let missing = send(state, Method::DELETE, "/api/v1/skills/skill_x", &auth, None).await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json,
            serde_json::json!({
                "detail": "Habilidade não encontrada.",
                "deleted": false,
                "status": "not_found",
            })
        );
    }
    #[tokio::test]
    async fn escritas_de_skills_sem_sessao_respondem_401() {
        let (state, _fixture, _lease) = writable_app().await;
        let cases: &[(Method, &str, Option<&str>)] = &[
            (Method::POST, "/api/v1/skills/skill_x/toggle", None),
            (
                Method::POST,
                "/api/v1/skills/skill_x/assign-agents",
                Some(r#"{"agent_roles":[]}"#),
            ),
            (
                Method::POST,
                "/api/v1/skills/ponytail",
                Some(r#"{"level":"master"}"#),
            ),
            (Method::POST, "/api/v1/skills/create", Some("{}")),
            (
                Method::POST,
                "/api/v1/skills/import-ecc",
                Some(r#"{"content":"x"}"#),
            ),
            (Method::DELETE, "/api/v1/skills/skill_x", None),
        ];
        for (method, uri, body) in cases {
            let headers: Vec<(&str, &str)> = if body.is_some() {
                vec![("content-type", "application/json")]
            } else {
                Vec::new()
            };
            let response = send(state.clone(), method.clone(), uri, &headers, *body).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized", "{method} {uri}");
            assert!(response.json.get("error").is_none(), "{method} {uri}");
        }
    }
    #[tokio::test]
    async fn run_write_sem_escritor_responde_503() {
        let (state, _fixture) = authenticated_app().await;
        let error = super::run_write(&state, |_repo| Ok(())).await.unwrap_err();
        assert_eq!(error.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(error.code, "service_unavailable");
        assert!(error.detail.contains("CALMON_RUST_WRITES=skills"));
    }
    #[test]
    fn parser_ecc_replica_o_regex_do_node() {
        // `---\n---` não casa no regex: o newline da abertura não pode servir
        // também ao fechamento.
        match super::parse_ecc_markdown("---\n---") {
            Err(super::SkillsError::Detail { body, .. }) => assert_eq!(
                body["detail"],
                "Frontmatter YAML obrigatório (delimitado por ---)."
            ),
            _ => panic!("esperado erro de frontmatter para ---\\n---"),
        }
        // Com uma linha vazia entre os delimitadores o fechamento é aceito.
        match super::parse_ecc_markdown("---\n\n---") {
            Err(super::SkillsError::Detail { body, .. }) => assert_eq!(
                body["detail"],
                "Frontmatter ECC deve declarar os campos obrigatórios \"name\" e \"license\"."
            ),
            _ => panic!("delimitador deveria ter sido aceito"),
        }
        // O corpo preserva os `\r\n` internos, como o grupo 2 do Node.
        let meta =
            super::parse_ecc_markdown("---\r\nname: X\r\nlicense: MIT\r\n---\r\nlinha1\r\nlinha2")
                .unwrap();
        assert_eq!(meta.body, "linha1\r\nlinha2");
        // Só remove aspas quando a abertura e o fechamento são a MESMA aspa.
        let meta = super::parse_ecc_markdown("---\nname: \"X'\nlicense: 'MIT'\n---\n").unwrap();
        assert_eq!(meta.name, "\"X'");
        assert_eq!(meta.license, "MIT");
        // `  ---` não fecha: o regex exige `---` no início da linha.
        match super::parse_ecc_markdown("---\nname: X\nlicense: MIT\n  ---\ncorpo") {
            Err(super::SkillsError::Detail { body, .. }) => assert_eq!(
                body["detail"],
                "Frontmatter YAML obrigatório (delimitado por ---)."
            ),
            _ => panic!("delimitador com espaços não deveria fechar"),
        }
    }
}
