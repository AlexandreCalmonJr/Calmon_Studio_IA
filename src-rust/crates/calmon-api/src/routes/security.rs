//! Domínio `security` (server/routes/securityRouter.ts) — Lote P da Fase 4.
//!
//! ## Enumeração das 12 rotas
//!
//! | # | Rota | Auth | Estado Node / SQLite / cofre | Corpo/resposta | Situação |
//! |---|---|---|---|---|---|
//! | 1 | `GET /security/cyber-shield-status` | sessão | `networkIsolated`, `killSwitchActive`, `approvals` pendentes | `{status,network_isolated,kill_switch_active,pending_approvals,active_policies}` | **migrada** |
//! | 2 | `POST /security/network-isolation` | sessão + admin | muta `networkIsolated`; grava `security_flags` | `{isolated}` | **migrada sob flag** |
//! | 3 | `GET /security/policy-templates` | sessão | constante | array de 2 templates | **migrada** |
//! | 4 | `POST /security/scan-cves/:projectId` | sessão | lê `package.json` do `process.cwd()` do Node | relatório | adiada (disco/cwd do processo Node) |
//! | 5 | `POST /security/red-team/:projectId` | sessão | `vaultLocked`, `piiShieldEnabled`, `ideFiles.length` | relatório | **migrada** |
//! | 6 | `POST /security/apply-policy` | sessão + admin/developer | muta `vaultLocked` (secret-guard); grava flags + auditoria | `{status,project_id,template_id,applied_at}` | **migrada sob flag** |
//! | 7 | `GET /security/permissions-matrix` | sessão | `permissionsMatrix`, `vaultLocked` | `{rules,vault_locked}` | **migrada** |
//! | 8 | `PUT /security/permissions-matrix/:agentRole` | sessão + admin | muta a regra; grava matriz + auditoria | regra | **migrada sob flag** |
//! | 9 | `GET /security/sentinel` | sessão | flags + incidentes + constantes | payload da Sentinela | **migrada** |
//! | 10 | `POST /security/sentinel/scan` | sessão | inspeção pura + pode gravar incidente + WS | `{scan,incident,vault_locked}` | adiada (muta estado do Node + WebSocket) |
//! | 11 | `POST /security/sentinel/incidents/:id/playbook` | sessão | muta incidente/estado + auditoria + WS | `{incident,state}` | adiada (WebSocket + estado do Node) |
//! | 12 | `POST /security/sentinel/vault` | sessão + admin + rate limit | PIN do cofre, lockout, muta estado | payload da Sentinela; 429 | adiada (cofre/PIN: contrato próprio) |
//!
//! ## Fronteira declarada
//!
//! As 4 adiadas dependem de disco/cwd do processo Node (`package.json`), de
//! mutação do estado em memória com WebSocket (`sentinel/scan`, `playbook`) ou
//! do cofre/PIN com lockout (`sentinel/vault`). O PIN do cofre é verificado em
//! tempo constante no Express (`node:crypto`); reimplementá-lo aqui exigiria um
//! contrato de segurança próprio, então o domínio do cofre permanece no Node.
//!
//! ## Leitura
//!
//! O Node é a fonte da verdade desta fase: o proxy injeta o estado em headers
//! internos e o Axum só o serializa de volta na ordem do Express. Header
//! ausente → **503**; inválido/acima do teto → **400**; acima do teto o proxy
//! OMITE o header (nunca trunca) e o Express atende.
//!
//! ## Escrita
//!
//! Só com `CALMON_RUST_WRITES` contendo `security`: lease → epoch → conexão
//! gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Sem a flag as
//! rotas de escrita não existem aqui e o Express atende como hoje.

use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Extension, Json, Router};
use calmon_contracts::DetailCodeError;
use calmon_storage::{js_string, js_truthy, SecurityRepository, StorageError};
use serde_json::{json, Map, Value};

use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, Role, SessionUser,
};
use crate::error::ApiError;
use crate::state::AppState;

const NETWORK_ISOLATED_HEADER: &str = "x-calmon-network-isolated";
const KILL_SWITCH_HEADER: &str = "x-calmon-kill-switch";
const PENDING_APPROVALS_HEADER: &str = "x-calmon-pending-approvals";
const VAULT_LOCKED_HEADER: &str = "x-calmon-vault-locked";
const PII_SHIELD_HEADER: &str = "x-calmon-pii-shield";
const IDE_FILES_COUNT_HEADER: &str = "x-calmon-ide-files-count";
const PERMISSIONS_MATRIX_HEADER: &str = "x-calmon-permissions-matrix";
const QUARANTINED_AGENTS_HEADER: &str = "x-calmon-quarantined-agents";
const SENTINEL_INCIDENTS_HEADER: &str = "x-calmon-sentinel-incidents";
const SECURITY_FLAGS_HEADER: &str = "x-calmon-security-flags";

/// Teto do JSON da matriz de permissões (mesmo limite prático dos outros estados).
pub const MAX_PERMISSIONS_MATRIX_HEADER_BYTES: usize = 12_288;
/// Teto da lista de agentes em quarentena.
pub const MAX_QUARANTINED_AGENTS_HEADER_BYTES: usize = 4_096;
/// Teto dos incidentes da Sentinela (o Express devolve os 30 primeiros).
pub const MAX_SENTINEL_INCIDENTS_HEADER_BYTES: usize = 12_288;
/// Teto das flags de segurança (objeto pequeno, 7 campos).
pub const MAX_SECURITY_FLAGS_HEADER_BYTES: usize = 4_096;

/// `protectedPaths` de `serverState.ts` (constante).
pub const PROTECTED_PATHS: [&str; 5] = [
    ".env",
    ".env.local",
    "secrets.json",
    "~/.ssh/id_rsa",
    "credentials.json",
];
/// `default_pin_hint` do payload da Sentinela (dica, não o segredo).
pub const DEFAULT_PIN_HINT: &str = "PIN padrão local: 2026";

pub fn router(state: AppState) -> Router<AppState> {
    let writes_enabled = state.security_writer.is_some();

    // Rotas sem papel exigido: leituras + red-team (requireAuth apenas).
    let session_routes = Router::new()
        .route(
            "/api/v1/security/cyber-shield-status",
            get(cyber_shield_status),
        )
        .route("/api/v1/security/policy-templates", get(policy_templates))
        .route("/api/v1/security/red-team/{project_id}", post(red_team))
        .route(
            "/api/v1/security/permissions-matrix",
            get(permissions_matrix),
        )
        .route("/api/v1/security/sentinel", get(sentinel_state));

    // Rotas com papel (requireRole): admin e admin/developer.
    let mut secured_routes = session_routes;
    if writes_enabled {
        let admin_routes = Router::new()
            .route(
                "/api/v1/security/network-isolation",
                post(network_isolation),
            )
            .route(
                "/api/v1/security/permissions-matrix/{agent_role}",
                put(update_permission_matrix),
            )
            .route_layer(middleware::from_fn(require_admin_role));
        let role_routes = Router::new()
            .route("/api/v1/security/apply-policy", post(apply_policy))
            .route_layer(middleware::from_fn(require_admin_or_developer_role));
        secured_routes = secured_routes.merge(admin_routes).merge(role_routes);
    }

    secured_routes
        // Ordem do requireAuth do Express: sessão → CSRF/Origin → senha → papel.
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session))
}

// ------------------------------------------------------------------- papéis

/// `requireRole('admin')` do Express: 403 `{detail, code}` (o wrapper da API
/// acrescenta o code; o corpo original só tem `detail`).
async fn require_admin_role(request: Request, next: Next) -> Response {
    require_role(&[Role::Admin], request, next).await
}

/// `requireRole('admin', 'developer')`.
async fn require_admin_or_developer_role(request: Request, next: Next) -> Response {
    require_role(&[Role::Admin, Role::Developer], request, next).await
}

async fn require_role(allowed: &[Role], request: Request, next: Next) -> Response {
    let Some(session) = request.extensions().get::<SessionUser>().cloned() else {
        return ApiError::unauthorized("Sessão não autenticada. Faça login para continuar.")
            .into_response();
    };
    if allowed.contains(&session.role) {
        return next.run(request).await;
    }
    let names = allowed
        .iter()
        .map(|role| role.as_str())
        .collect::<Vec<_>>()
        .join(" ou ");
    (
        StatusCode::FORBIDDEN,
        Json(DetailCodeError {
            detail: format!("Permissão insuficiente. Esta ação requer perfil: {names}."),
            code: "forbidden".to_owned(),
        }),
    )
        .into_response()
}

// ------------------------------------------------------------------ headers

/// Header interno obrigatório: ausente → 503; não ASCII ou acima do teto → 400.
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

fn flag_header(headers: &HeaderMap, name: &str, code: &'static str) -> Result<bool, ApiError> {
    match state_header(headers, name, 16, code)? {
        "0" => Ok(false),
        "1" => Ok(true),
        other => Err(ApiError::bad_request(
            code,
            format!("Header {name} inválido: esperado 0 ou 1, veio \"{other}\"."),
        )),
    }
}

fn count_header(headers: &HeaderMap, name: &str, code: &'static str) -> Result<u64, ApiError> {
    state_header(headers, name, 20, code)?
        .parse::<u64>()
        .map_err(|_| {
            ApiError::bad_request(
                code,
                format!("Header {name} inválido: esperado um inteiro não negativo."),
            )
        })
}

fn json_header(
    headers: &HeaderMap,
    name: &str,
    max_bytes: usize,
    code: &'static str,
) -> Result<Value, ApiError> {
    let raw = state_header(headers, name, max_bytes, code)?;
    serde_json::from_str(raw)
        .map_err(|_| ApiError::bad_request(code, format!("Header {name} deve ser JSON válido.")))
}

fn json_array_header(
    headers: &HeaderMap,
    name: &str,
    max_bytes: usize,
    code: &'static str,
) -> Result<Vec<Value>, ApiError> {
    match json_header(headers, name, max_bytes, code)? {
        Value::Array(items) => Ok(items),
        _ => Err(ApiError::bad_request(
            code,
            format!("Header {name} deve ser um array JSON."),
        )),
    }
}

fn security_flags_header(headers: &HeaderMap) -> Result<Value, ApiError> {
    let flags = json_header(
        headers,
        SECURITY_FLAGS_HEADER,
        MAX_SECURITY_FLAGS_HEADER_BYTES,
        "invalid_security_flags_header",
    )?;
    if flags.is_object() {
        Ok(flags)
    } else {
        Err(ApiError::bad_request(
            "invalid_security_flags_header",
            format!("Header {SECURITY_FLAGS_HEADER} deve ser um objeto JSON."),
        ))
    }
}

// ----------------------------------------------------------------- leituras

/// 1. `GET /security/cyber-shield-status`.
async fn cyber_shield_status(headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let network_isolated = flag_header(
        &headers,
        NETWORK_ISOLATED_HEADER,
        "invalid_network_isolated_header",
    )?;
    let kill_switch_active =
        flag_header(&headers, KILL_SWITCH_HEADER, "invalid_kill_switch_header")?;
    let pending_approvals = count_header(
        &headers,
        PENDING_APPROVALS_HEADER,
        "invalid_pending_approvals_header",
    )?;

    let mut out = Map::new();
    out.insert(
        "status".to_owned(),
        Value::String(if network_isolated {
            "isolated".to_owned()
        } else {
            "protected".to_owned()
        }),
    );
    out.insert("network_isolated".to_owned(), Value::Bool(network_isolated));
    out.insert(
        "kill_switch_active".to_owned(),
        Value::Bool(kill_switch_active),
    );
    out.insert(
        "pending_approvals".to_owned(),
        Value::Number(pending_approvals.into()),
    );
    out.insert("active_policies".to_owned(), json!(4));
    Ok(Json(Value::Object(out)))
}

/// 3. `GET /security/policy-templates` (constante do Express).
async fn policy_templates() -> Json<Value> {
    Json(json!([
        {
            "id": "strict-csp",
            "name": "CSP Estrito & Headers OWASP",
            "severity": "high",
            "description": "Reforça cabeçalhos HTTP de segurança."
        },
        {
            "id": "secret-guard",
            "name": "Bloqueio de Segredos em Commit",
            "severity": "critical",
            "description": "Impede exposição de tokens e chaves privadas."
        }
    ]))
}

/// 5. `POST /security/red-team/:projectId`.
async fn red_team(
    State(state): State<AppState>,
    Path(project_id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let project_id = if project_id.is_empty() {
        "workspace".to_owned()
    } else {
        project_id
    };
    let vault_locked = flag_header(&headers, VAULT_LOCKED_HEADER, "invalid_vault_locked_header")?;
    let pii_shield = flag_header(&headers, PII_SHIELD_HEADER, "invalid_pii_shield_header")?;
    let ide_files = count_header(
        &headers,
        IDE_FILES_COUNT_HEADER,
        "invalid_ide_files_count_header",
    )?;

    let checks = vec![
        json!({"id": "auth_gate", "name": "Autenticação obrigatória nas rotas privadas", "passed": true}),
        json!({"id": "vault_lock", "name": "Proteção de arquivos sensíveis via Vault Lock", "passed": vault_locked}),
        json!({"id": "pii_shield", "name": "Escudo PII ativo na inspeção Sentinela", "passed": pii_shield}),
        json!({"id": "kill_switch_ready", "name": "Kill Switch operacional", "passed": true}),
    ];
    let failed: Vec<usize> = checks
        .iter()
        .enumerate()
        .filter(|(_, check)| check["passed"] != Value::Bool(true))
        .map(|(index, _)| index)
        .collect();
    let passed = checks.len() - failed.len();
    // Math.round(passed / 4 * 100): 25 pontos por check, sempre inteiro.
    let score = (passed * 100) / checks.len();
    let findings: Vec<Value> = failed
        .iter()
        .map(|index| {
            let check = &checks[*index];
            let id = check["id"].as_str().unwrap_or_default();
            let name = check["name"].as_str().unwrap_or_default();
            json!({
                "file": "security/runtime-policy",
                "line": 1,
                "type": id,
                "severity": "MEDIUM",
                "description": format!("{name} está desativado no perfil atual."),
                "snippet": format!("{id}: false"),
                "remediation": format!("Ative \"{name}\" na Central de Segurança para elevar o nível de proteção."),
            })
        })
        .collect();
    let recommendations: Vec<Value> = failed
        .iter()
        .map(|index| {
            Value::String(format!(
                "Ative: {}",
                checks[*index]["name"].as_str().unwrap_or_default()
            ))
        })
        .collect();

    let mut out = Map::new();
    out.insert("project_id".to_owned(), Value::String(project_id));
    out.insert(
        "audited_at".to_owned(),
        Value::String(now_iso(&state).await?),
    );
    out.insert("score".to_owned(), json!(score));
    out.insert(
        "verdict".to_owned(),
        Value::String(
            if score >= 80 {
                "Postura aprovada na auditoria Red Team"
            } else {
                "Recomendações de endurecimento pendentes"
            }
            .to_owned(),
        ),
    );
    out.insert("total_files_audited".to_owned(), json!(ide_files.max(4)));
    out.insert("total_vulnerabilities".to_owned(), json!(findings.len()));
    out.insert(
        "status".to_owned(),
        Value::String(
            if score >= 75 {
                "passed"
            } else {
                "needs_hardening"
            }
            .to_owned(),
        ),
    );
    out.insert("checks".to_owned(), Value::Array(checks));
    out.insert("findings".to_owned(), Value::Array(findings));
    out.insert("recommendations".to_owned(), Value::Array(recommendations));
    Ok(Json(Value::Object(out)))
}

/// 7. `GET /security/permissions-matrix`.
async fn permissions_matrix(headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let rules = json_array_header(
        &headers,
        PERMISSIONS_MATRIX_HEADER,
        MAX_PERMISSIONS_MATRIX_HEADER_BYTES,
        "invalid_permissions_matrix_header",
    )?;
    let vault_locked = flag_header(&headers, VAULT_LOCKED_HEADER, "invalid_vault_locked_header")?;
    let mut out = Map::new();
    out.insert("rules".to_owned(), Value::Array(rules));
    out.insert("vault_locked".to_owned(), Value::Bool(vault_locked));
    Ok(Json(Value::Object(out)))
}

/// 9. `GET /security/sentinel` (`getSentinelStatePayload()`).
async fn sentinel_state(headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let vault_locked = flag_header(&headers, VAULT_LOCKED_HEADER, "invalid_vault_locked_header")?;
    let kill_switch = flag_header(&headers, KILL_SWITCH_HEADER, "invalid_kill_switch_header")?;
    let pii_shield = flag_header(&headers, PII_SHIELD_HEADER, "invalid_pii_shield_header")?;
    let quarantined = json_array_header(
        &headers,
        QUARANTINED_AGENTS_HEADER,
        MAX_QUARANTINED_AGENTS_HEADER_BYTES,
        "invalid_quarantined_agents_header",
    )?;
    let incidents = json_array_header(
        &headers,
        SENTINEL_INCIDENTS_HEADER,
        MAX_SENTINEL_INCIDENTS_HEADER_BYTES,
        "invalid_sentinel_incidents_header",
    )?;

    let mut out = Map::new();
    out.insert("vault_locked".to_owned(), Value::Bool(vault_locked));
    out.insert("kill_switch_active".to_owned(), Value::Bool(kill_switch));
    out.insert("pii_shield_enabled".to_owned(), Value::Bool(pii_shield));
    out.insert("quarantined_agents".to_owned(), Value::Array(quarantined));
    out.insert(
        "protected_paths".to_owned(),
        Value::Array(
            PROTECTED_PATHS
                .iter()
                .map(|path| Value::String((*path).to_owned()))
                .collect(),
        ),
    );
    out.insert(
        "incidents".to_owned(),
        Value::Array(incidents.into_iter().take(30).collect()),
    );
    out.insert(
        "default_pin_hint".to_owned(),
        Value::String(DEFAULT_PIN_HINT.to_owned()),
    );
    Ok(Json(Value::Object(out)))
}

/// `nowIso()` do Node: ISO-8601 com milissegundos, lido do relógio do SQLite
/// (mesmo formato de `strftime('%Y-%m-%dT%H:%M:%fZ')`).
async fn now_iso(state: &AppState) -> Result<String, ApiError> {
    use sqlx::Row;
    let storage = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para security.")
    })?;
    let row = storage
        .fetch_optional("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS now", &[])
        .await
        .map_err(|_| ApiError::internal("Falha ao ler o relógio do SQLite."))?;
    row.and_then(|row| row.get::<Option<String>, _>("now"))
        .ok_or_else(|| ApiError::internal("Relógio do SQLite indisponível."))
}

// ------------------------------------------------------------------ escritas

/// Erro local: 400/404 de handler saem `{detail, code}` (o wrapper do Express
/// acrescenta o code); [`ApiError`] cobre 401/403/503/500.
enum SecurityRouteError {
    Api(ApiError),
    Detail {
        status: StatusCode,
        detail: String,
        code: &'static str,
    },
}

impl SecurityRouteError {
    fn detail(status: StatusCode, detail: impl Into<String>, code: &'static str) -> Self {
        Self::Detail {
            status,
            detail: detail.into(),
            code,
        }
    }
}

impl From<ApiError> for SecurityRouteError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl IntoResponse for SecurityRouteError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Detail {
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

async fn run_security_write<T, F>(state: &AppState, op: F) -> Result<T, SecurityRouteError>
where
    T: Send + 'static,
    F: FnOnce(&SecurityRepository) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.security_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de security não configurado (CALMON_RUST_WRITES=security).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = SecurityRepository::writable(db_path)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de security falhou: {err}")))?
    .map_err(|err| SecurityRouteError::Api(err.into_api_error(domain)))
}

fn body_value(body: Option<Json<Value>>) -> Value {
    body.map(|Json(value)| value).unwrap_or(Value::Null)
}

/// 2. `POST /security/network-isolation` (admin).
async fn network_isolation(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, SecurityRouteError> {
    let flags = security_flags_header(&headers)?;
    let body = body_value(body);
    let isolated = body.get("isolated").map(js_truthy).unwrap_or(false);

    let response = run_security_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.set_network_isolation(&flags, isolated, &now)
    })
    .await?;
    Ok(Json(response))
}

/// 6. `POST /security/apply-policy` (admin/developer).
async fn apply_policy(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, SecurityRouteError> {
    let flags = security_flags_header(&headers)?;
    let body = body_value(body);
    let project_id = body_string_or(&body, "project_id", "workspace")
        .trim()
        .to_owned();
    let template_id = body_string_or(&body, "template_id", "").trim().to_owned();
    if template_id.is_empty() {
        return Err(SecurityRouteError::detail(
            StatusCode::BAD_REQUEST,
            "Informe o identificador da política de segurança.",
            "api_error",
        ));
    }
    let actor = session.username;

    let response = run_security_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.apply_policy(&flags, &project_id, &template_id, &actor, &now)
    })
    .await?;
    Ok(Json(response))
}

/// 8. `PUT /security/permissions-matrix/:agentRole` (admin).
async fn update_permission_matrix(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(agent_role): Path<String>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, SecurityRouteError> {
    let matrix = json_header(
        &headers,
        PERMISSIONS_MATRIX_HEADER,
        MAX_PERMISSIONS_MATRIX_HEADER_BYTES,
        "invalid_permissions_matrix_header",
    )?;
    if !matrix.is_array() {
        return Err(ApiError::bad_request(
            "invalid_permissions_matrix_header",
            format!("Header {PERMISSIONS_MATRIX_HEADER} deve ser um array JSON."),
        )
        .into());
    }
    let body = body_value(body);
    let actor = session.username;

    let updated = run_security_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.update_permission_matrix(&matrix, &agent_role, &body, &actor, &now)
    })
    .await?;
    updated.map(Json).ok_or_else(|| {
        SecurityRouteError::detail(
            StatusCode::NOT_FOUND,
            "Agente não encontrado na matriz de permissões.",
            "not_found",
        )
    })
}

/// `String(value || fallback)`.
fn body_string_or(body: &Value, key: &str, fallback: &str) -> String {
    match body.get(key) {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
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
    const MATRIX: &str = r#"[{"agent_role":"coding_agent","agent_name":"Engenheiro de Codigo","proper_name":"Dante","mode":"ask_approval","folder_scope":"workspace/src","capabilities":{"read":true,"create":true,"modify_diff":true,"run_terminal":true,"network":false,"integrations":true},"updated_at":"2026-01-01T00:00:00.000Z"}]"#;
    const FLAGS: &str = r#"{"networkIsolated":false,"killSwitchActive":false,"vaultLocked":true,"piiShieldEnabled":true,"quarantinedAgents":[],"onboardingCompleted":false,"brainAutoDistill":true}"#;

    const BASE_DDL: &[&str] = &[
        "CREATE TABLE app_state_snapshots (
            namespace TEXT PRIMARY KEY,
            payload_json TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )",
        "CREATE TABLE audit_logs (
            id TEXT PRIMARY KEY,
            action TEXT NOT NULL,
            actor TEXT NOT NULL DEFAULT 'system',
            resource TEXT NOT NULL,
            detail TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        )",
    ];

    struct Response {
        status: StatusCode,
        content_type: Option<String>,
        json: Value,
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
            Some(raw) => builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(raw.to_owned()))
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
        let json = serde_json::from_str(&body).unwrap_or(Value::Null);
        Response {
            status,
            content_type,
            json,
        }
    }

    async fn security_app() -> (AppState, Fixture) {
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

    fn security_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "security",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }

    fn sentinel_headers() -> Vec<(&'static str, &'static str)> {
        vec![
            ("x-calmon-vault-locked", "1"),
            ("x-calmon-kill-switch", "0"),
            ("x-calmon-pii-shield", "1"),
            ("x-calmon-quarantined-agents", "[]"),
            (
                "x-calmon-sentinel-incidents",
                r#"[{"id":"inc_1","severity":"high"},{"id":"inc_2"}]"#,
            ),
        ]
    }

    #[tokio::test]
    async fn leituras_sem_sessao_respondem_401() {
        let (state, _fixture) = security_app().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/security/cyber-shield-status"),
            (Method::GET, "/api/v1/security/policy-templates"),
            (Method::POST, "/api/v1/security/red-team/p1"),
            (Method::GET, "/api/v1/security/permissions-matrix"),
            (Method::GET, "/api/v1/security/sentinel"),
        ] {
            let response = request(state.clone(), method.clone(), uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized");
            assert!(response.json.get("error").is_none(), "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn escritas_sem_sessao_respondem_401() {
        let (state, fixture) = security_app().await;
        let (writer, _lease) = security_writer(fixture.db.path(), 500);
        let state = state.with_security_writer(writer);
        for (method, uri) in [
            (Method::POST, "/api/v1/security/network-isolation"),
            (Method::POST, "/api/v1/security/apply-policy"),
            (
                Method::PUT,
                "/api/v1/security/permissions-matrix/coding_agent",
            ),
        ] {
            let response = request(state.clone(), method.clone(), uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn cyber_shield_status_espelha_os_headers() {
        let (state, _fixture) = security_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/security/cyber-shield-status",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-network-isolated", "1"),
                ("x-calmon-kill-switch", "0"),
                ("x-calmon-pending-approvals", "3"),
            ],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.json,
            json!({
                "status": "isolated",
                "network_isolated": true,
                "kill_switch_active": false,
                "pending_approvals": 3,
                "active_policies": 4
            })
        );
        assert_eq!(response.content_type.as_deref(), Some("application/json"));
    }

    #[tokio::test]
    async fn status_sem_header_responde_503_e_invalido_400() {
        let (state, _fixture) = security_app().await;
        let missing = request(
            state.clone(),
            Method::GET,
            "/api/v1/security/cyber-shield-status",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(missing.json["code"], "service_unavailable");

        let invalid = request(
            state,
            Method::GET,
            "/api/v1/security/cyber-shield-status",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-network-isolated", "2"),
                ("x-calmon-kill-switch", "0"),
                ("x-calmon-pending-approvals", "0"),
            ],
            None,
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "invalid_network_isolated_header");
    }

    #[tokio::test]
    async fn policy_templates_e_constante_do_express() {
        let (state, _fixture) = security_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/security/policy-templates",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json[0]["id"], "strict-csp");
        assert_eq!(response.json[1]["id"], "secret-guard");
        assert_eq!(response.json[1]["severity"], "critical");
    }

    #[tokio::test]
    async fn red_team_calcula_score_como_o_express() {
        let (state, _fixture) = security_app().await;
        let response = request(
            state,
            Method::POST,
            "/api/v1/security/red-team/p1",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-vault-locked", "0"),
                ("x-calmon-pii-shield", "0"),
                ("x-calmon-ide-files-count", "2"),
            ],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["project_id"], "p1");
        assert_eq!(response.json["score"], 50);
        assert_eq!(response.json["status"], "needs_hardening");
        assert_eq!(response.json["total_files_audited"], 4);
        assert_eq!(response.json["total_vulnerabilities"], 2);
        assert_eq!(
            response.json["recommendations"][0],
            "Ative: Proteção de arquivos sensíveis via Vault Lock"
        );
    }

    #[tokio::test]
    async fn sentinel_espelha_payload_e_corta_incidentes_em_30() {
        let (state, _fixture) = security_app().await;
        let incidents: Vec<Value> = (0..31)
            .map(|index| json!({"id": format!("inc_{index}")}))
            .collect();
        let raw = serde_json::to_string(&incidents).unwrap();
        let mut headers = sentinel_headers();
        headers.pop();
        headers.push(("x-calmon-sentinel-incidents", raw.as_str()));
        let response = request(
            state,
            Method::GET,
            "/api/v1/security/sentinel",
            &[("x-calmon-session", SESSION)]
                .into_iter()
                .chain(headers)
                .collect::<Vec<_>>(),
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["incidents"].as_array().unwrap().len(), 30);
        assert_eq!(response.json["protected_paths"][0], ".env");
        assert_eq!(response.json["default_pin_hint"], "PIN padrão local: 2026");
    }

    #[tokio::test]
    async fn permissions_matrix_devolve_regras_e_vault() {
        let (state, _fixture) = security_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/security/permissions-matrix",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-permissions-matrix", MATRIX),
                ("x-calmon-vault-locked", "1"),
            ],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["rules"][0]["agent_role"], "coding_agent");
        assert_eq!(response.json["vault_locked"], true);
    }

    #[tokio::test]
    async fn escritas_nao_sao_expostas_sem_a_flag() {
        let (state, _fixture) = security_app().await;
        for (method, uri) in [
            (Method::POST, "/api/v1/security/network-isolation"),
            (Method::POST, "/api/v1/security/apply-policy"),
            (
                Method::PUT,
                "/api/v1/security/permissions-matrix/coding_agent",
            ),
        ] {
            let response = request(
                state.clone(),
                method.clone(),
                uri,
                &[("x-calmon-session", SESSION)],
                Some("{}"),
            )
            .await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn papeis_insuficientes_respondem_403_no_corpo_do_express() {
        let (state, fixture) = security_app().await;
        let (writer, _lease) = security_writer(fixture.db.path(), 500);
        let state = state.with_security_writer(writer);

        // auditor não é admin nem developer.
        let network = request(
            state.clone(),
            Method::POST,
            "/api/v1/security/network-isolation",
            &[
                ("x-calmon-session", "sess-carla"),
                ("x-calmon-security-flags", FLAGS),
            ],
            Some(r#"{"isolated":true}"#),
        )
        .await;
        assert_eq!(network.status, StatusCode::FORBIDDEN);
        assert_eq!(network.json["code"], "forbidden");
        assert!(network.json.get("error").is_none());

        let policy = request(
            state.clone(),
            Method::POST,
            "/api/v1/security/apply-policy",
            &[
                ("x-calmon-session", "sess-carla"),
                ("x-calmon-security-flags", FLAGS),
            ],
            Some(r#"{"template_id":"strict-csp"}"#),
        )
        .await;
        assert_eq!(policy.status, StatusCode::FORBIDDEN);

        let matrix = request(
            state,
            Method::PUT,
            "/api/v1/security/permissions-matrix/coding_agent",
            &[
                ("x-calmon-session", "sess-carla"),
                ("x-calmon-permissions-matrix", MATRIX),
            ],
            Some("{}"),
        )
        .await;
        assert_eq!(matrix.status, StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn network_isolation_grava_flags_sob_lease() {
        let (state, fixture) = security_app().await;
        let (writer, _lease) = security_writer(fixture.db.path(), 500);
        let state = state.with_security_writer(writer);

        let response = request(
            state,
            Method::POST,
            "/api/v1/security/network-isolation",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-security-flags", FLAGS),
            ],
            Some(r#"{"isolated":true}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json, json!({"isolated": true}));

        let repo = calmon_storage::SecurityRepository::writable(fixture.db.path()).unwrap();
        let saved = repo.load_namespace("security_flags").unwrap().unwrap();
        assert_eq!(saved["networkIsolated"], true);
        assert_eq!(saved["vaultLocked"], true);
    }

    #[tokio::test]
    async fn apply_policy_valida_template_e_audita() {
        let (state, fixture) = security_app().await;
        let (writer, _lease) = security_writer(fixture.db.path(), 500);
        let state = state.with_security_writer(writer);

        let missing = request(
            state.clone(),
            Method::POST,
            "/api/v1/security/apply-policy",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-security-flags", FLAGS),
            ],
            Some("{}"),
        )
        .await;
        assert_eq!(missing.status, StatusCode::BAD_REQUEST);
        assert_eq!(missing.json["code"], "api_error");
        assert!(missing.json.get("error").is_none());

        let applied = request(
            state,
            Method::POST,
            "/api/v1/security/apply-policy",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-security-flags", FLAGS),
            ],
            Some(r#"{"template_id":"secret-guard","project_id":"p1"}"#),
        )
        .await;
        assert_eq!(applied.status, StatusCode::OK);
        assert_eq!(applied.json["status"], "applied");
        assert_eq!(applied.json["template_id"], "secret-guard");

        let repo = calmon_storage::SecurityRepository::writable(fixture.db.path()).unwrap();
        assert_eq!(
            repo.load_namespace("security_flags").unwrap().unwrap()["vaultLocked"],
            true
        );
        let audits: i64 = repo
            .connection()
            .query_row("SELECT COUNT(*) FROM audit_logs", [], |row| row.get(0))
            .unwrap();
        assert_eq!(audits, 1);
    }

    #[tokio::test]
    async fn permissions_matrix_atualiza_regra_e_404_desconhecida() {
        let (state, fixture) = security_app().await;
        let (writer, _lease) = security_writer(fixture.db.path(), 500);
        let state = state.with_security_writer(writer);

        let updated = request(
            state.clone(),
            Method::PUT,
            "/api/v1/security/permissions-matrix/coding_agent",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-permissions-matrix", MATRIX),
            ],
            Some(r#"{"mode":"blocked","capabilities":{"read":false}}"#),
        )
        .await;
        assert_eq!(updated.status, StatusCode::OK);
        assert_eq!(updated.json["mode"], "blocked");
        assert_eq!(updated.json["capabilities"]["read"], false);

        let missing = request(
            state,
            Method::PUT,
            "/api/v1/security/permissions-matrix/fantasma",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-permissions-matrix", MATRIX),
            ],
            Some("{}"),
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.json["code"], "not_found");
        assert!(missing.json.get("error").is_none());
    }

    #[tokio::test]
    async fn segundo_escritor_e_recusado_pelo_lease() {
        let (state, fixture) = security_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "security",
            fixture.db.path(),
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(150),
        );
        let state = state.with_security_writer(std::sync::Arc::new(writer));
        let held = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let response = request(
            state,
            Method::POST,
            "/api/v1/security/network-isolation",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-security-flags", FLAGS),
            ],
            Some(r#"{"isolated":true}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }

    /// As 4 rotas adiadas não existem no Axum (404 do envelope).
    #[tokio::test]
    async fn dominio_security_adiado_nao_e_exposto_no_axum() {
        let (state, _fixture) = security_app().await;
        for (method, uri) in [
            (Method::POST, "/api/v1/security/scan-cves/p1"),
            (Method::POST, "/api/v1/security/sentinel/scan"),
            (
                Method::POST,
                "/api/v1/security/sentinel/incidents/inc_1/playbook",
            ),
            (Method::POST, "/api/v1/security/sentinel/vault"),
        ] {
            let response = request(
                state.clone(),
                method.clone(),
                uri,
                &[("x-calmon-session", SESSION)],
                Some("{}"),
            )
            .await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{method} {uri}");
            assert_eq!(response.json["code"], "not_found", "{method} {uri}");
        }
    }
}
