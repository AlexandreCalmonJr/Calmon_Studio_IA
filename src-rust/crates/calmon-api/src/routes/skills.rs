//! Domínio `skills` (server/routes/skillsRouter.ts) — Lote A da Fase 4.
//!
//! ## Enumeração das 8 rotas
//!
//! | Rota | Situação | Motivo |
//! |---|---|---|
//! | `GET /api/v1/skills` | **migrada** | só lê `serverState.skillsList`; o proxy injeta o estado no header interno |
//! | `GET /api/v1/skills/ponytail` | **migrada** | só lê `serverState.ponytailState` (estado pequeno no header) |
//! | `POST /api/v1/skills/:id/toggle` | adiada | muta `skillsList` e persiste (`persistStateNamespace`/`syncWorkspaceSnapshot`) |
//! | `POST /api/v1/skills/:id/assign-agents` | adiada | muta `skillsList`/`agentsList` e persiste no SQLite |
//! | `POST /api/v1/skills/ponytail` | adiada | muta `serverState.ponytailState`; o Axum não escreveria de volta no Node |
//! | `POST /api/v1/skills/create` | adiada | cria em `skillsList` e persiste no SQLite |
//! | `POST /api/v1/skills/import-ecc` | adiada | cria em `skillsList` e persiste no SQLite |
//! | `DELETE /api/v1/skills/:id` | adiada | remove de `skillsList` e persiste no SQLite |
//!
//! O Node é o **único escritor** do SQLite por padrão: as 6 rotas de escrita
//! ficam no Express e o Axum nem as expõe (o teste de fronteira abaixo garante
//! 404/405). Com `CALMON_RUST_WRITES=skills` (porta G9), as mesmas 6 rotas
//! passam a existir aqui e cada escrita do domínio executa sob o lease do
//! [`crate::writer::DomainWriter`]; o proxy do Express não cai no
//! handler Express quando a flag está ligada. As 2 rotas de leitura recebem o
//! estado atual do Node por headers internos injetados pelo proxy
//! (`server.ts`), com teto de tamanho e validação; nada é truncado.

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware;
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use calmon_contracts::{PonytailState, SkillRecord};
use calmon_storage::{CreateSkillInput, SkillState, SkillsRepository, StorageError};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session};
use crate::error::ApiError;
use crate::state::AppState;

/// Lista completa de habilidades serializada pelo proxy (JSON em ASCII).
const SKILLS_LIST_HEADER: &str = "x-calmon-skills-list";
/// Estado do "ponytail" serializado pelo proxy.
const PONYTAIL_STATE_HEADER: &str = "x-calmon-ponytail-state";
/// Mesmo teto adotado pelo proxy do Express (abaixo do limite de header HTTP).
pub const MAX_SKILLS_LIST_HEADER_BYTES: usize = 12_288;
/// Estado pequeno e estável: mesmo teto usado pelas rotas `system`.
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

/// Espelha `GET /skills`: devolve exatamente a lista que o Node enviou.
async fn list_skills(headers: HeaderMap) -> Result<Json<Vec<SkillRecord>>, ApiError> {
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
    Ok(Json(skills))
}

/// Espelha `GET /skills/ponytail`.
async fn ponytail(headers: HeaderMap) -> Result<Json<PonytailState>, ApiError> {
    let raw = state_header(
        &headers,
        PONYTAIL_STATE_HEADER,
        MAX_PONYTAIL_STATE_HEADER_BYTES,
        "invalid_ponytail_state_header",
    )?;
    let state: PonytailState = serde_json::from_str(raw).map_err(|_| {
        ApiError::bad_request(
            "invalid_ponytail_state_header",
            format!("Header {PONYTAIL_STATE_HEADER} deve ser o JSON do estado do ponytail."),
        )
    })?;
    Ok(Json(state))
}

/// Header interno obrigatório: ausente → 503 (o Node é a fonte da verdade e não
/// há fallback local no Axum); não ASCII, acima do teto ou JSON inválido → 400.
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

/// Executa uma operação de escrita do repositório sob lease.
///
/// `spawn_blocking`: o repositório é `rusqlite` síncrono e a espera pelo lease
/// não pode bloquear uma worker thread do runtime.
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

fn skill_not_found() -> ApiError {
    ApiError::not_found("Habilidade não encontrada.")
}

#[derive(Debug, Default, Deserialize)]
struct CreateSkillBody {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    domain: Option<String>,
    #[serde(default)]
    instructions: Option<String>,
    #[serde(default)]
    assigned_agents: Vec<String>,
}

#[derive(Debug, Default, Deserialize)]
struct AssignAgentsBody {
    #[serde(default)]
    agent_roles: Value,
}

#[derive(Debug, Default, Deserialize)]
struct PonytailBody {
    #[serde(default)]
    level: Value,
}

#[derive(Debug, Default, Deserialize)]
struct ImportEccBody {
    #[serde(default)]
    content: Option<String>,
}

/// `POST /api/v1/skills/{id}/toggle` sob lease.
async fn toggle_skill(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<SkillState>, ApiError> {
    let toggled = run_write(&state, move |repo| {
        let mut input = repo.load_skills_state()?;
        let now = repo.now_iso()?;
        repo.toggle_approval_sync(&mut input, &id, &now)
    })
    .await?;
    toggled.map(Json).ok_or_else(skill_not_found)
}

/// `POST /api/v1/skills/{id}/assign-agents` sob lease.
async fn assign_agents(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<AssignAgentsBody>,
) -> Result<Json<SkillState>, ApiError> {
    // Mesmo `Array.from(new Set(agent_roles.map(String)))` do Node.
    let roles: Vec<String> = match body.agent_roles {
        Value::Array(items) => items.into_iter().map(stringify_json).collect(),
        _ => Vec::new(),
    };
    let assigned = run_write(&state, move |repo| {
        let mut input = repo.load_skills_state()?;
        let now = repo.now_iso()?;
        repo.assign_agents_sync(&mut input, &id, &roles, &now)
    })
    .await?;
    assigned.map(Json).ok_or_else(skill_not_found)
}

/// `POST /api/v1/skills/create` sob lease (201 como o Express).
async fn create_skill(
    State(state): State<AppState>,
    Json(body): Json<CreateSkillBody>,
) -> Result<(StatusCode, Json<SkillState>), ApiError> {
    let created = run_write(&state, move |repo| {
        let now = repo.now_iso()?;
        let content_hash = format!("sha256:{}", repo.random_hex(6)?);
        let mut input = repo.load_skills_state()?;
        repo.create_skill_sync(
            &mut input,
            &CreateSkillInput {
                id: body.id,
                name: body.name,
                description: body.description,
                domain: body.domain,
                instructions: body.instructions,
                assigned_agents: body.assigned_agents,
                content_hash,
                now,
            },
        )
    })
    .await?;
    Ok((StatusCode::CREATED, Json(created)))
}

/// `DELETE /api/v1/skills/{id}` sob lease (mesma semântica do Node: remove da
/// lista e persiste; o sync upsert-only não apaga a linha de `skills`).
async fn delete_skill(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let removed = run_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.remove_skill_sync(&id, &now)
    })
    .await?;
    if removed.is_none() {
        return Err(skill_not_found());
    }
    Ok(Json(json!({ "deleted": true, "status": "deleted" })))
}

/// `POST /api/v1/skills/ponytail`: estado em memória do Axum, sem escrita no
/// SQLite (o Node também não persiste). O proxy atualiza a memória do Express
/// com a resposta para as leituras seguintes continuarem coerentes.
async fn set_ponytail(
    State(state): State<AppState>,
    Json(body): Json<PonytailBody>,
) -> Json<PonytailState> {
    let mut current = state
        .ponytail
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    current.level = match body.level {
        Value::String(level) if !level.is_empty() => level,
        Value::Null => "senior".to_owned(),
        other => other.to_string(),
    };
    Json(current.clone())
}

/// `POST /api/v1/skills/import-ecc` sob lease.
async fn import_ecc(
    State(state): State<AppState>,
    Json(body): Json<ImportEccBody>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let raw = body
        .content
        .map(|content| content.trim().to_owned())
        .unwrap_or_default();
    if raw.is_empty() || raw.chars().count() > 100_000 {
        return Err(ApiError::bad_request(
            "invalid_ecc",
            "Conteúdo Markdown ECC inválido ou muito extenso.",
        ));
    }
    let meta = parse_ecc_markdown(&raw)?;

    let skill = run_write(&state, move |repo| {
        let now = repo.now_iso()?;
        let content_hash = format!("sha256:{}", repo.random_hex(6)?);
        let skill = SkillState {
            id: format!("ecc_{}_{}", ecc_slug(&meta.name), base36(now_ms())),
            name: meta.name.clone(),
            version: Some(meta.version),
            origin: Some("imported_ecc".to_owned()),
            license: Some(meta.license),
            description: Some(meta.description.clone()),
            domain: Some(meta.domain),
            allowed_tools: Some(vec!["read_file".to_owned()]),
            required_permissions: Some(vec!["skills:read".to_owned()]),
            assigned_agents: vec!["calmon_master".to_owned()],
            content_hash: Some(content_hash),
            is_approved: true,
            is_revoked: Some(false),
            instructions: Some(meta.instructions),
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

fn stringify_json(value: Value) -> String {
    match value {
        Value::String(text) => text,
        other => other.to_string(),
    }
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

/// `Date.now().toString(36)` do Node.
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

/// `meta.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')...slice(0, 32) || 'skill'`.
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

struct EccMeta {
    name: String,
    license: String,
    version: String,
    description: String,
    domain: String,
    instructions: String,
}

fn ecc_slice(value: &str, limit: usize) -> String {
    value.chars().take(limit).collect()
}

/// Parser equivalente ao regex de frontmatter do `skillsRouter.ts`.
fn parse_ecc_markdown(raw: &str) -> Result<EccMeta, ApiError> {
    let normalized = raw.replace("\r\n", "\n");
    let mut lines = normalized.split('\n');
    if lines.next().map(str::trim) != Some("---") {
        return Err(frontmatter_error());
    }
    let mut yaml_lines = Vec::new();
    let mut body_lines = Vec::new();
    let mut in_body = false;
    for line in lines {
        if !in_body && line.trim() == "---" {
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
        let mut value = line[colon + 1..].trim().to_owned();
        if value.len() >= 2
            && ((value.starts_with('"') && value.ends_with('"'))
                || (value.starts_with('\'') && value.ends_with('\'')))
        {
            value = value[1..value.len() - 1].to_owned();
        }
        if !key.is_empty() {
            meta.insert(key.to_owned(), value);
        }
    }

    let name = meta.get("name").cloned().unwrap_or_default();
    let license = meta.get("license").cloned().unwrap_or_default();
    if name.is_empty() || license.is_empty() {
        return Err(ApiError::bad_request(
            "invalid_ecc",
            "Frontmatter ECC deve declarar os campos obrigatórios \"name\" e \"license\".",
        ));
    }

    let description = meta.get("description").cloned().unwrap_or_default();
    let body = body_lines.join("\n").trim().to_owned();
    Ok(EccMeta {
        name: ecc_slice(&name, 120),
        license: ecc_slice(&license, 48),
        version: ecc_slice(meta.get("version").map(String::as_str).unwrap_or("1.0.0"), 24),
        description: ecc_slice(
            if description.is_empty() {
                "Habilidade importada via especificação ECC Markdown."
            } else {
                &description
            },
            400,
        ),
        domain: ecc_slice(meta.get("domain").map(String::as_str).unwrap_or("general"), 48),
        instructions: if !body.is_empty() {
            body
        } else if !description.is_empty() {
            description
        } else {
            name
        },
    })
}

fn frontmatter_error() -> ApiError {
    ApiError::bad_request(
        "invalid_ecc",
        "Frontmatter YAML obrigatório (delimitado por ---).",
    )
}

/// Injeção de crash para o teste de migração controlada (porta G9).
///
/// Compilada SÓ em builds de debug e ativada por
/// `CALMON_TEST_CRASH_IN_TX=1`: abre uma transação `BEGIN IMMEDIATE`, grava
/// skill + snapshot parciais e aborta o processo sem COMMIT. O binário de
/// release não contém este caminho. A reabertura pelo WAL descarta a
/// transação inteira (rollback), provando que não sobra estado parcial.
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
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use crate::auth::test_support::{fixture, Fixture};
    use crate::{build_app, state::AppState};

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
        let mut builder = Request::builder().method(method).uri(uri);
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
            &[("x-calmon-session", SESSION), ("X-Calmon-Skills-List", &header)],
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
    async fn ponytail_sem_header_de_estado_responde_503() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/skills/ponytail",
            &[("x-calmon-session", SESSION)],
        )
        .await;

        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "service_unavailable");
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

    /// As 6 rotas de escrita continuam no Express: o Axum não pode expô-las.
    /// `POST /skills/ponytail` responde 405 porque o caminho existe só para GET
    /// (as camadas de sessão rodam antes do método); as demais caem no fallback
    /// 404 do envelope.
    #[tokio::test]
    async fn dominio_skills_adiado_nao_e_exposto_no_axum() {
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
                assert_eq!(response.json["detail"], response.json["error"], "{method} {uri}");
            }
        }
    }
}
