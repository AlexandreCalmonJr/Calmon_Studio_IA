// Domínio `security` (server/routes/securityRouter.ts) — Lote P da Fase 4.
// ## Enumeração das 12 rotas
// | # | Rota | Auth | Estado Node / SQLite / cofre | Corpo/resposta | Situação |
// |---|---|---|---|---|---|
// | 1 | `GET /security/cyber-shield-status` | sessão | `networkIsolated`, `killSwitchActive`, `approvals` pendentes | `{status,network_isolated,kill_switch_active,pending_approvals,active_policies}` | **migrada** |
// | 2 | `POST /security/network-isolation` | sessão + admin | muta `networkIsolated`; grava `security_flags` | `{isolated}` | **migrada sob flag** |
// | 3 | `GET /security/policy-templates` | sessão | constante | array de 2 templates | **migrada** |
// | 4 | `POST /security/scan-cves/:projectId` | sessão | lê `package.json` do `process.cwd()` do Node | relatório | adiada (disco/cwd do processo Node) |
// | 5 | `POST /security/red-team/:projectId` | sessão | `vaultLocked`, `piiShieldEnabled`, `ideFiles.length` | relatório | **migrada** |
// | 6 | `POST /security/apply-policy` | sessão + admin/developer | muta `vaultLocked` (secret-guard); grava flags + auditoria | `{status,project_id,template_id,applied_at}` | **migrada sob flag** |
// | 7 | `GET /security/permissions-matrix` | sessão | `permissionsMatrix`, `vaultLocked` | `{rules,vault_locked}` | **migrada** |
// | 8 | `PUT /security/permissions-matrix/:agentRole` | sessão + admin | muta a regra; grava matriz + auditoria | regra | **migrada sob flag** |
// | 9 | `GET /security/sentinel` | sessão | flags + incidentes + constantes | payload da Sentinela | **migrada** |
// | 10 | `POST /security/sentinel/scan` | sessão | inspeção pura + pode gravar incidente + WS | `{scan,incident,vault_locked}` | adiada (muta estado do Node + WebSocket) |
// | 11 | `POST /security/sentinel/incidents/:id/playbook` | sessão | muta incidente/estado + auditoria + WS | `{incident,state}` | adiada (WebSocket + estado do Node) |
// | 12 | `POST /security/sentinel/vault` | sessão + admin + rate limit | PIN do cofre, lockout, muta flags/matriz | payload da Sentinela; 403/429 | **migrada sob flag** |
// ## Fronteira declarada
// As 3 adiadas dependem de disco/cwd do processo Node (`package.json`) ou de
// mutação do estado em memória com WebSocket (`sentinel/scan`, `playbook`).
// ## Cofre da Sentinela (`POST /security/sentinel/vault`)
// - O PIN segue `vaultSecret.ts`: `calmon_VAULT_PIN` > arquivo
//   `vault-pin.secret` (em `SQLITE_DATA_DIR`, ou `.calmon-brain`) > 16 bytes
//   aleatórios persistidos. A verificação é SHA-256 dos dois lados comparado
//   em tempo constante; o PIN nunca é logado nem ecoado.
// - O lockout do Express (`vaultFailuresByActor`: 5 falhas → 15 min) é em
//   memória. Aqui ele vive numa extensão por instância de router: em produção
//   há um router por processo (mesmo escopo do `Map` de módulo do Node) e nos
//   testes cada app tem o próprio estado.
// - O rate limit (`expressRateLimit('security/vault', 10, 60_000)`) usa o
//   bucket por sessão do `AppState`.
// - Cada ação bem-sucedida regrava `security_flags` sob o lease `security`;
//   `release_quarantine` também regrava `permissions_matrix` (única ação que
//   a muta). Diferença declarada: o `persistSecurity()` do Node regrava
//   sempre `permissions_matrix` e `sentinel_incidents`; aqui só o namespace
//   que a ação muda (os incidentes nunca mudam nesta rota).
// ## Leitura
// O Node é a fonte da verdade desta fase: o proxy injeta o estado em headers
// internos e o Axum só o serializa de volta na ordem do Express. Header
// ausente → **503**; inválido/acima do teto → **400**; acima do teto o proxy
// OMITE o header (nunca trunca) e o Express atende.
// ## Escrita
// Só com `CALMON_RUST_WRITES` contendo `security`: lease → epoch → conexão
// gravável → `BEGIN IMMEDIATE` → operação → fecha → libera. Sem a flag as
// rotas de escrita não existem aqui e o Express atende como hoje.
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use axum::extract::{Path, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Extension, Json, Router};
use calmon_contracts::DetailCodeError;
use calmon_storage::{
    js_string, js_trim, js_truthy, SecurityRepository, StorageError, PERMISSIONS_MATRIX_NAMESPACE,
    SECURITY_FLAGS_NAMESPACE,
};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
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
// Teto do JSON da matriz de permissões (mesmo limite prático dos outros estados).
pub const MAX_PERMISSIONS_MATRIX_HEADER_BYTES: usize = 12_288;
// Teto da lista de agentes em quarentena.
pub const MAX_QUARANTINED_AGENTS_HEADER_BYTES: usize = 4_096;
// Teto dos incidentes da Sentinela (o Express devolve os 30 primeiros).
pub const MAX_SENTINEL_INCIDENTS_HEADER_BYTES: usize = 12_288;
// Teto das flags de segurança (objeto pequeno, 7 campos).
pub const MAX_SECURITY_FLAGS_HEADER_BYTES: usize = 4_096;
// `protectedPaths` de `serverState.ts` (constante).
pub const PROTECTED_PATHS: [&str; 5] = [
    ".env",
    ".env.local",
    "secrets.json",
    "~/.ssh/id_rsa",
    "credentials.json",
];
// `default_pin_hint` do payload da Sentinela (dica, não o segredo).
pub const DEFAULT_PIN_HINT: &str = "PIN padrão local: 2026";
pub fn router(state: AppState) -> Router<AppState> {
    router_with_vault(state, VaultState::default())
}
// Núcleo do router com o estado do cofre injetável: os testes passam um PIN
// conhecido sem tocar no ambiente do processo.
fn router_with_vault(state: AppState, vault: VaultState) -> Router<AppState> {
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
            .route("/api/v1/security/sentinel/vault", post(sentinel_vault))
            .route_layer(middleware::from_fn(require_admin_role))
            // Estado do cofre (PIN resolvido sob demanda + lockout em memória).
            .layer(Extension(vault));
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
// `requireRole('admin')` do Express: 403 `{detail, code}` (o wrapper da API
// acrescenta o code; o corpo original só tem `detail`).
async fn require_admin_role(request: Request, next: Next) -> Response {
    require_role(&[Role::Admin], request, next).await
}
// `requireRole('admin', 'developer')`.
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
// Header interno obrigatório: ausente → 503; não ASCII ou acima do teto → 400.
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
// Flags de segurança do SQLite (usadas quando o header interno do proxy não
// está presente, ex.: topologia frontdoor).
async fn read_security_flags(state: &AppState) -> Result<Value, ApiError> {
    use sqlx::Row;
    let storage = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para security.")
    })?;
    let row = storage
        .fetch_optional(
            "SELECT payload_json FROM app_state_snapshots WHERE namespace = 'security_flags'",
            &[],
        )
        .await
        .map_err(|_| ApiError::internal("Falha ao ler security_flags do SQLite."))?;
    let parsed = row
        .and_then(|row| row.get::<Option<String>, _>("payload_json"))
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
    Ok(parsed)
}
// Usa o header interno quando presente (Fase 4) e cai para o SQLite no
// frontdoor, onde o Express não injeta os headers de estado.
async fn resolve_security_flags(state: &AppState, headers: &HeaderMap) -> Result<Value, ApiError> {
    if headers.contains_key(SECURITY_FLAGS_HEADER) {
        security_flags_header(headers)
    } else {
        read_security_flags(state).await
    }
}
// Matriz de permissões: header interno quando presente, senão o snapshot do
// SQLite (`permissions_matrix`).
async fn resolve_permissions_matrix(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<Vec<Value>, ApiError> {
    if headers.contains_key(PERMISSIONS_MATRIX_HEADER) {
        return json_array_header(
            headers,
            PERMISSIONS_MATRIX_HEADER,
            MAX_PERMISSIONS_MATRIX_HEADER_BYTES,
            "invalid_permissions_matrix_header",
        );
    }
    use sqlx::Row;
    let storage = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para security.")
    })?;
    let row = storage
        .fetch_optional(
            "SELECT payload_json FROM app_state_snapshots WHERE namespace = 'permissions_matrix'",
            &[],
        )
        .await
        .map_err(|_| ApiError::internal("Falha ao ler permissions_matrix do SQLite."))?;
    match row
        .and_then(|row| row.get::<Option<String>, _>("payload_json"))
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
    {
        Some(Value::Array(items)) => Ok(items),
        _ => Ok(Vec::new()),
    }
}
async fn read_json_array_snapshot(
    state: &AppState,
    namespace: &str,
) -> Result<Vec<Value>, ApiError> {
    use sqlx::Row;
    let storage = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable(format!(
            "Storage SQLite não configurado para {namespace}."
        ))
    })?;
    let row = storage
        .fetch_optional(
            "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1",
            &[calmon_storage::Param::Text(namespace.to_owned())],
        )
        .await
        .map_err(|_| ApiError::internal(format!("Falha ao ler {namespace} do SQLite.")))?;
    let parsed = row
        .and_then(|row| row.get::<Option<String>, _>("payload_json"))
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
    match parsed {
        Some(Value::Array(items)) => Ok(items),
        _ => Ok(Vec::new()),
    }
}
// ----------------------------------------------------------------- leituras
// 1. `GET /security/cyber-shield-status`: headers do proxy quando presentes;
// sem o proxy, lê `security_flags` e `approvals` do SQLite.
async fn cyber_shield_status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let has_any_header = headers.contains_key(NETWORK_ISOLATED_HEADER)
        || headers.contains_key(KILL_SWITCH_HEADER)
        || headers.contains_key(PENDING_APPROVALS_HEADER);
    let (network_isolated, kill_switch_active, pending_approvals) = if has_any_header {
        (
            flag_header(
                &headers,
                NETWORK_ISOLATED_HEADER,
                "invalid_network_isolated_header",
            )?,
            flag_header(&headers, KILL_SWITCH_HEADER, "invalid_kill_switch_header")?,
            count_header(
                &headers,
                PENDING_APPROVALS_HEADER,
                "invalid_pending_approvals_header",
            )?,
        )
    } else {
        let flags = resolve_security_flags(&state, &headers).await?;
        let approvals = read_json_array_snapshot(&state, "approvals").await?;
        let pending = approvals
            .iter()
            .filter(|item| item.get("status").and_then(Value::as_str) == Some("pending"))
            .count() as u64;
        (
            flag_of(&flags, "networkIsolated"),
            flag_of(&flags, "killSwitchActive"),
            pending,
        )
    };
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
// 3. `GET /security/policy-templates` (constante do Express).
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
// 5. `POST /security/red-team/:projectId`.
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
// 7. `GET /security/permissions-matrix`: headers do proxy quando presentes;
// sem o proxy, lê `permissions_matrix` e `security_flags` do SQLite.
async fn permissions_matrix(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let rules = resolve_permissions_matrix(&state, &headers).await?;
    let vault_locked = if headers.contains_key(VAULT_LOCKED_HEADER) {
        flag_header(&headers, VAULT_LOCKED_HEADER, "invalid_vault_locked_header")?
    } else {
        let flags = resolve_security_flags(&state, &headers).await?;
        flag_of(&flags, "vaultLocked")
    };
    let mut out = Map::new();
    out.insert("rules".to_owned(), Value::Array(rules));
    out.insert("vault_locked".to_owned(), Value::Bool(vault_locked));
    Ok(Json(Value::Object(out)))
}
// 9. `GET /security/sentinel` (`getSentinelStatePayload()`): headers do proxy
// quando presentes; sem o proxy, lê flags e `sentinel_incidents` do SQLite.
async fn sentinel_state(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let need_flags = !headers.contains_key(VAULT_LOCKED_HEADER)
        || !headers.contains_key(KILL_SWITCH_HEADER)
        || !headers.contains_key(PII_SHIELD_HEADER)
        || !headers.contains_key(QUARANTINED_AGENTS_HEADER);
    let flags = if need_flags {
        resolve_security_flags(&state, &headers).await?
    } else {
        Value::Null
    };
    let vault_locked = if headers.contains_key(VAULT_LOCKED_HEADER) {
        flag_header(&headers, VAULT_LOCKED_HEADER, "invalid_vault_locked_header")?
    } else {
        flag_of(&flags, "vaultLocked")
    };
    let kill_switch = if headers.contains_key(KILL_SWITCH_HEADER) {
        flag_header(&headers, KILL_SWITCH_HEADER, "invalid_kill_switch_header")?
    } else {
        flag_of(&flags, "killSwitchActive")
    };
    let pii_shield = if headers.contains_key(PII_SHIELD_HEADER) {
        flag_header(&headers, PII_SHIELD_HEADER, "invalid_pii_shield_header")?
    } else {
        flag_of(&flags, "piiShieldEnabled")
    };
    let quarantined = if headers.contains_key(QUARANTINED_AGENTS_HEADER) {
        json_array_header(
            &headers,
            QUARANTINED_AGENTS_HEADER,
            MAX_QUARANTINED_AGENTS_HEADER_BYTES,
            "invalid_quarantined_agents_header",
        )?
    } else {
        flags
            .get("quarantinedAgents")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    let incidents = if headers.contains_key(SENTINEL_INCIDENTS_HEADER) {
        json_array_header(
            &headers,
            SENTINEL_INCIDENTS_HEADER,
            MAX_SENTINEL_INCIDENTS_HEADER_BYTES,
            "invalid_sentinel_incidents_header",
        )?
    } else {
        read_json_array_snapshot(&state, "sentinel_incidents").await?
    };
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
// `nowIso()` do Node: ISO-8601 com milissegundos, lido do relógio do SQLite
// (mesmo formato de `strftime('%Y-%m-%dT%H:%M:%fZ')`).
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
// Erro local: 400/404 de handler saem `{detail, code}` (o wrapper do Express
// acrescenta o code); [`ApiError`] cobre 401/403/503/500.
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
// 2. `POST /security/network-isolation` (admin).
async fn network_isolation(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, SecurityRouteError> {
    let flags = resolve_security_flags(&state, &headers).await?;
    let body = body_value(body);
    let isolated = body.get("isolated").map(js_truthy).unwrap_or(false);
    let response = run_security_write(&state, move |repo| {
        let now = repo.now_iso()?;
        repo.set_network_isolation(&flags, isolated, &now)
    })
    .await?;
    Ok(Json(response))
}
// 6. `POST /security/apply-policy` (admin/developer).
async fn apply_policy(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, SecurityRouteError> {
    let flags = resolve_security_flags(&state, &headers).await?;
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
// 8. `PUT /security/permissions-matrix/:agentRole` (admin).
async fn update_permission_matrix(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(agent_role): Path<String>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, SecurityRouteError> {
    let matrix = Value::Array(resolve_permissions_matrix(&state, &headers).await?);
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
// `String(value || fallback)`.
fn body_string_or(body: &Value, key: &str, fallback: &str) -> String {
    match body.get(key) {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}
// ------------------------------------------------------- cofre da Sentinela
// `expressRateLimit('security/vault', 10, 60_000)`.
const VAULT_RATE_LIMIT: u32 = 10;
const VAULT_RATE_WINDOW_MS: u64 = 60_000;
// `VAULT_MAX_FAILURES`/`VAULT_LOCKOUT_MS` do Express.
const VAULT_MAX_FAILURES: u32 = 5;
const VAULT_LOCKOUT_MS: u128 = 15 * 60_000;
// `calmon_VAULT_PIN`/`VAULT_PIN_FILE_NAME` de `vaultSecret.ts`.
const VAULT_PIN_ENV: &str = "calmon_VAULT_PIN";
const VAULT_PIN_FILE_NAME: &str = "vault-pin.secret";
// `persistStateNamespace` (`maintenanceRepo.ts:31-38`), o mesmo UPSERT que o
// `SecurityRepository` usa; aqui porque gravar um namespace arbitrário não é
// exposto como método público.
const SAVE_STATE_SQL: &str = "INSERT INTO app_state_snapshots \
     (namespace, payload_json, updated_at) VALUES (?1, ?2, ?3) \
     ON CONFLICT(namespace) DO UPDATE SET \
     payload_json = excluded.payload_json, updated_at = excluded.updated_at";
fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or(0)
}
// Entrada de `vaultFailuresByActor` do Express.
#[derive(Debug, Clone, Copy, Default)]
struct VaultFailure {
    count: u32,
    locked_until_ms: u128,
}
// Estado em memória do cofre da Sentinela.
///
// O Express guarda as falhas num `Map` de módulo e resolve o PIN uma vez no
// boot; aqui o mesmo estado vive numa extensão por instância de router (em
// produção há um router por processo, então o escopo é o mesmo) e o PIN é
// resolvido na primeira tentativa de desbloqueio.
#[derive(Clone, Default)]
struct VaultState {
    secret: Arc<OnceLock<String>>,
    failures: Arc<Mutex<HashMap<String, VaultFailure>>>,
}
// Debug sem o PIN: o segredo nunca aparece em log.
impl std::fmt::Debug for VaultState {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_struct("VaultState").finish_non_exhaustive()
    }
}
// Resultado de uma tentativa de desbloqueio (mesmos caminhos do Express).
enum UnlockOutcome {
    /// 429: lockout de 5 falhas ainda vigente, com o restante em ms.
    LockedOut { retry_ms: u128 },
    /// 403: PIN inválido (incrementou o contador).
    InvalidPin,
    /// PIN certo: contador zerado e cofre liberado.
    Unlocked,
}
impl VaultState {
    /// Estado com um PIN conhecido (testes): não lê ambiente nem arquivo.
    #[cfg(test)]
    fn with_secret(secret: &str) -> Self {
        let state = Self::default();
        let _ = state.secret.set(secret.to_owned());
        state
    }
    /// `INSTALLATION_VAULT_SECRET` de `vaultSecret.ts`, resolvido uma vez.
    fn secret(&self) -> Result<&str, ApiError> {
        if let Some(secret) = self.secret.get() {
            return Ok(secret);
        }
        let secret = resolve_vault_secret()?;
        Ok(self.secret.get_or_init(|| secret))
    }
    /// Checagem de lockout + verificação do PIN + contador, atomicamente (o
    /// Express é single-thread; aqui a seção crítica é o mutex).
    fn attempt_unlock(&self, actor: &str, pin: &str, secret: &str) -> UnlockOutcome {
        let now = now_ms();
        let mut failures = self
            .failures
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(failure) = failures.get(actor) {
            if failure.locked_until_ms > now {
                return UnlockOutcome::LockedOut {
                    retry_ms: failure.locked_until_ms - now,
                };
            }
        }
        if !verify_vault_pin(pin, secret) {
            let next = failures
                .get(actor)
                .map(|failure| failure.count)
                .unwrap_or(0)
                + 1;
            let locked_until_ms = if next >= VAULT_MAX_FAILURES {
                now + VAULT_LOCKOUT_MS
            } else {
                0
            };
            failures.insert(
                actor.to_owned(),
                VaultFailure {
                    count: next,
                    locked_until_ms,
                },
            );
            return UnlockOutcome::InvalidPin;
        }
        failures.remove(actor);
        UnlockOutcome::Unlocked
    }
}
// `verifyVaultPinConstantTime` do Express: SHA-256 dos dois lados e
// comparação sem saída antecipada (o PIN não vaza pelo tempo).
fn verify_vault_pin(candidate: &str, expected: &str) -> bool {
    if candidate.is_empty() {
        return false;
    }
    let expected = Sha256::digest(expected.as_bytes());
    let actual = Sha256::digest(candidate.as_bytes());
    let mut diff = 0u8;
    for (left, right) in expected.iter().zip(actual.iter()) {
        diff |= left ^ right;
    }
    std::hint::black_box(diff) == 0
}
// `resolveVaultSecret()`: env > arquivo persistido > geração (16 bytes hex
// gravados). Falha de escrita não derruba o servidor, como no Node.
fn resolve_vault_secret() -> Result<String, ApiError> {
    if let Ok(value) = std::env::var(VAULT_PIN_ENV) {
        let pin = js_trim(&value);
        if !pin.is_empty() {
            return Ok(pin.to_owned());
        }
    }
    let path = vault_secret_path();
    if let Ok(persisted) = std::fs::read_to_string(&path) {
        let pin = js_trim(&persisted);
        if !pin.is_empty() {
            return Ok(pin.to_owned());
        }
    }
    let mut bytes = [0u8; 16];
    getrandom::getrandom(&mut bytes).map_err(|_| {
        ApiError::internal("Falha ao gerar o PIN do cofre (entropia indisponível).")
    })?;
    let secret = bytes
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&path, &secret);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(secret)
}
// `resolveVaultDataDir()`/`resolveVaultSecretPath()` de `vaultSecret.ts`.
fn vault_secret_path() -> PathBuf {
    let configured = std::env::var("SQLITE_DATA_DIR").unwrap_or_default();
    let configured = js_trim(&configured);
    let dir = if configured.is_empty() {
        std::env::current_dir()
            .unwrap_or_default()
            .join(".calmon-brain")
    } else if configured == "~" {
        home_dir()
    } else if let Some(rest) = configured
        .strip_prefix("~/")
        .or_else(|| configured.strip_prefix("~\\"))
    {
        home_dir().join(rest)
    } else {
        let path = PathBuf::from(configured);
        if path.is_absolute() {
            path
        } else {
            std::env::current_dir().unwrap_or_default().join(path)
        }
    };
    dir.join(VAULT_PIN_FILE_NAME)
}
fn home_dir() -> PathBuf {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_default()
}
// `BEGIN IMMEDIATE` + `COMMIT`, com `ROLLBACK` no Drop (ADR-008).
///
// `calmon_storage::write_support::ImmediateTx` não é público; esta guarda
// reproduz o mesmo protocolo sobre a conexão do repositório.
struct SecurityTx<'a> {
    repo: &'a SecurityRepository,
    finished: bool,
}
impl<'a> SecurityTx<'a> {
    fn begin(repo: &'a SecurityRepository) -> Result<Self, StorageError> {
        repo.connection().execute_batch("BEGIN IMMEDIATE")?;
        Ok(Self {
            repo,
            finished: false,
        })
    }
    fn commit(mut self) -> Result<(), StorageError> {
        self.repo.connection().execute_batch("COMMIT")?;
        self.finished = true;
        Ok(())
    }
}
impl Drop for SecurityTx<'_> {
    fn drop(&mut self) {
        if !self.finished {
            let _ = self.repo.connection().execute_batch("ROLLBACK");
        }
    }
}
fn save_snapshot(
    repo: &SecurityRepository,
    namespace: &str,
    payload: &Value,
    now: &str,
) -> Result<(), StorageError> {
    let raw = serde_json::to_string(payload)?;
    repo.connection()
        .execute(SAVE_STATE_SQL, (namespace, raw, now))?;
    Ok(())
}
// `obj[key] = value` quando o alvo é objeto (as flags são validadas antes).
fn set_flag(target: &mut Value, key: &str, value: Value) {
    if let Value::Object(map) = target {
        map.insert(key.to_owned(), value);
    }
}
// `Boolean(flags[key])` para o toggle do Express.
fn flag_of(flags: &Value, key: &str) -> bool {
    flags.get(key).map(js_truthy).unwrap_or(false)
}
fn flag_value(flags: &Value, key: &str) -> Value {
    flags.get(key).cloned().unwrap_or(Value::Bool(false))
}
// `getSentinelStatePayload()` com as flags já mutadas: mesmas chaves e ordem
// do Express.
fn vault_payload(flags: &Value, incidents: Vec<Value>) -> Value {
    let mut out = Map::new();
    out.insert("vault_locked".to_owned(), flag_value(flags, "vaultLocked"));
    out.insert(
        "kill_switch_active".to_owned(),
        flag_value(flags, "killSwitchActive"),
    );
    out.insert(
        "pii_shield_enabled".to_owned(),
        flag_value(flags, "piiShieldEnabled"),
    );
    out.insert(
        "quarantined_agents".to_owned(),
        flags
            .get("quarantinedAgents")
            .cloned()
            .unwrap_or_else(|| Value::Array(Vec::new())),
    );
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
    Value::Object(out)
}
// Grava as flags (e a matriz, na liberação de quarentena) sob o lease
// `security` e devolve o payload da Sentinela já com as mutações.
async fn persist_vault_state(
    state: &AppState,
    headers: &HeaderMap,
    flags: Value,
    matrix: Option<(Vec<Value>, String)>,
) -> Result<Value, SecurityRouteError> {
    // Mesmo corte do GET /security/sentinel: 30 incidentes no payload.
    let incidents = json_array_header(
        headers,
        SENTINEL_INCIDENTS_HEADER,
        MAX_SENTINEL_INCIDENTS_HEADER_BYTES,
        "invalid_sentinel_incidents_header",
    )?;
    let response_flags = flags.clone();
    run_security_write(state, move |repo| {
        let now = repo.now_iso()?;
        let tx = SecurityTx::begin(repo)?;
        save_snapshot(repo, SECURITY_FLAGS_NAMESPACE, &flags, &now)?;
        if let Some((mut rules, role)) = matrix {
            if let Some(rule) = rules
                .iter_mut()
                .find(|rule| rule.get("agent_role").and_then(Value::as_str) == Some(role.as_str()))
            {
                // `targetRule.mode === 'blocked'` → `ask_approval`.
                if rule.get("mode").and_then(Value::as_str) == Some("blocked") {
                    set_flag(rule, "mode", Value::String("ask_approval".to_owned()));
                    set_flag(rule, "updated_at", Value::String(now.clone()));
                }
            }
            save_snapshot(
                repo,
                PERMISSIONS_MATRIX_NAMESPACE,
                &Value::Array(rules),
                &now,
            )?;
        }
        tx.commit()
    })
    .await?;
    Ok(vault_payload(&response_flags, incidents))
}
// 12. `POST /security/sentinel/vault` (admin; rate limit de 10/min).
///
// Ações do Express: `lock_vault`, `unlock_vault` (PIN + lockout),
// `toggle_kill_switch`, `toggle_pii_shield` e `release_quarantine`.
async fn sentinel_vault(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Extension(vault): Extension<VaultState>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, SecurityRouteError> {
    // `expressRateLimit` roda depois de requireAuth/requireRole, chaveado
    // pela sessão (`session:${session_id}`).
    let decision = state.rate_limiter.check(
        "security/vault",
        &format!("session:{}", session.session_id),
        VAULT_RATE_LIMIT,
        VAULT_RATE_WINDOW_MS,
    );
    if !decision.allowed {
        let seconds = decision.retry_after_ms.div_ceil(1000);
        return Err(SecurityRouteError::detail(
            StatusCode::TOO_MANY_REQUESTS,
            format!(
                "Limite de requisições atingido em security/vault. Tente novamente em {seconds}s."
            ),
            "rate_limited",
        ));
    }
    let body = body_value(body);
    let action = body_string_or(&body, "action", "");
    let actor = session.username;
    match action.as_str() {
        "lock_vault" => {
            let mut flags = resolve_security_flags(&state, &headers).await?;
            set_flag(&mut flags, "vaultLocked", Value::Bool(true));
            Ok(Json(
                persist_vault_state(&state, &headers, flags, None).await?,
            ))
        }
        "unlock_vault" => {
            let secret = vault.secret()?;
            let pin = js_trim(&body_string_or(&body, "pin", "")).to_owned();
            match vault.attempt_unlock(&actor, &pin, secret) {
                UnlockOutcome::LockedOut { retry_ms } => {
                    let retry_sec = retry_ms.div_ceil(1000);
                    Err(SecurityRouteError::detail(
                        StatusCode::TOO_MANY_REQUESTS,
                        format!(
                            "Muitas tentativas inválidas de desbloqueio. Aguarde {retry_sec}s."
                        ),
                        "rate_limited",
                    ))
                }
                UnlockOutcome::InvalidPin => Err(SecurityRouteError::detail(
                    StatusCode::FORBIDDEN,
                    "PIN inválido para desbloqueio do Vault Lock.",
                    "forbidden",
                )),
                UnlockOutcome::Unlocked => {
                    let mut flags = resolve_security_flags(&state, &headers).await?;
                    set_flag(&mut flags, "vaultLocked", Value::Bool(false));
                    Ok(Json(
                        persist_vault_state(&state, &headers, flags, None).await?,
                    ))
                }
            }
        }
        "toggle_kill_switch" => {
            let mut flags = resolve_security_flags(&state, &headers).await?;
            let enabled = match body.get("enabled") {
                Some(Value::Bool(enabled)) => *enabled,
                _ => !flag_of(&flags, "killSwitchActive"),
            };
            set_flag(&mut flags, "killSwitchActive", Value::Bool(enabled));
            if enabled {
                set_flag(&mut flags, "vaultLocked", Value::Bool(true));
            }
            Ok(Json(
                persist_vault_state(&state, &headers, flags, None).await?,
            ))
        }
        "toggle_pii_shield" => {
            let mut flags = resolve_security_flags(&state, &headers).await?;
            let enabled = match body.get("enabled") {
                Some(Value::Bool(enabled)) => *enabled,
                _ => !flag_of(&flags, "piiShieldEnabled"),
            };
            set_flag(&mut flags, "piiShieldEnabled", Value::Bool(enabled));
            Ok(Json(
                persist_vault_state(&state, &headers, flags, None).await?,
            ))
        }
        "release_quarantine" => {
            let mut flags = resolve_security_flags(&state, &headers).await?;
            let role = body_string_or(&body, "agent_role", "");
            let quarantined = if role.is_empty() {
                Vec::new()
            } else {
                match flags.get("quarantinedAgents") {
                    Some(Value::Array(items)) => items
                        .iter()
                        .filter(|item| item.as_str() != Some(role.as_str()))
                        .cloned()
                        .collect(),
                    _ => Vec::new(),
                }
            };
            set_flag(&mut flags, "quarantinedAgents", Value::Array(quarantined));
            // A matriz só é necessária (e regravada) quando há papel: é a
            // única ação do cofre que a muta.
            let matrix = if role.is_empty() {
                None
            } else {
                let rules = resolve_permissions_matrix(&state, &headers).await?;
                Some((rules, role))
            };
            Ok(Json(
                persist_vault_state(&state, &headers, flags, matrix).await?,
            ))
        }
        _ => Err(SecurityRouteError::detail(
            StatusCode::BAD_REQUEST,
            "Ação de controle da Sentinela não reconhecida.",
            "api_error",
        )),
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
    fn seed_snapshot(fixture: &Fixture, namespace: &str, payload: &str) {
        let repo = calmon_storage::SecurityRepository::writable(fixture.db.path()).unwrap();
        repo.connection()
            .execute(
                "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at) \
                 VALUES (?1, ?2, '2026-01-01T00:00:00.000Z') \
                 ON CONFLICT(namespace) DO UPDATE SET payload_json = excluded.payload_json",
                (namespace, payload),
            )
            .unwrap();
    }
    #[tokio::test]
    async fn status_sem_header_le_do_sqlite_e_invalido_400() {
        let (state, fixture) = security_app().await;
        seed_snapshot(&fixture, "security_flags", FLAGS);
        seed_snapshot(
            &fixture,
            "approvals",
            r#"[{"id":"ap1","status":"pending"},{"id":"ap2","status":"pending"},{"id":"ap3","status":"approved"}]"#,
        );
        let missing = request(
            state.clone(),
            Method::GET,
            "/api/v1/security/cyber-shield-status",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::OK);
        assert_eq!(
            missing.json,
            json!({
                "status": "protected",
                "network_isolated": false,
                "kill_switch_active": false,
                "pending_approvals": 2,
                "active_policies": 4
            })
        );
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
    async fn permissions_matrix_sem_headers_le_do_sqlite() {
        let (state, fixture) = security_app().await;
        seed_snapshot(&fixture, "permissions_matrix", MATRIX);
        seed_snapshot(&fixture, "security_flags", FLAGS);
        let response = request(
            state,
            Method::GET,
            "/api/v1/security/permissions-matrix",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["rules"][0]["agent_role"], "coding_agent");
        assert_eq!(response.json["vault_locked"], true);
    }
    #[tokio::test]
    async fn sentinel_sem_headers_le_do_sqlite() {
        let (state, fixture) = security_app().await;
        seed_snapshot(&fixture, "security_flags", FLAGS);
        seed_snapshot(
            &fixture,
            "sentinel_incidents",
            r#"[{"id":"inc_1","severity":"high"},{"id":"inc_2"}]"#,
        );
        let response = request(
            state,
            Method::GET,
            "/api/v1/security/sentinel",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["vault_locked"], true);
        assert_eq!(response.json["kill_switch_active"], false);
        assert_eq!(response.json["pii_shield_enabled"], true);
        assert_eq!(response.json["quarantined_agents"], json!([]));
        assert_eq!(response.json["incidents"].as_array().unwrap().len(), 2);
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
    // --------------------------------------------------- cofre da Sentinela
    const VAULT_PIN: &str = "pin-de-teste-1234";
    const VAULT_URI: &str = "/api/v1/security/sentinel/vault";
    /// App do cofre com o PIN injetado e o lease vivo enquanto o `TempDir`
    /// existir. Cada teste tem app/estado próprios (o lockout é por router).
    async fn vault_app(pin: &str) -> (axum::Router, Fixture, tempfile::TempDir) {
        let (state, fixture) = security_app().await;
        let (writer, lease) = security_writer(fixture.db.path(), 500);
        let state = state.with_security_writer(writer);
        let app = super::router_with_vault(state.clone(), super::VaultState::with_secret(pin))
            .with_state(state);
        (app, fixture, lease)
    }
    fn vault_headers() -> Vec<(&'static str, &'static str)> {
        vec![
            ("x-calmon-session", SESSION),
            ("x-calmon-security-flags", FLAGS),
            ("x-calmon-sentinel-incidents", r#"[{"id":"inc_1"}]"#),
            ("x-calmon-permissions-matrix", MATRIX),
        ]
    }
    async fn request_app(
        app: &axum::Router,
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
        let response = app.clone().oneshot(request).await.unwrap();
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
    #[tokio::test]
    async fn cofre_sem_sessao_responde_401() {
        let (app, _fixture, _lease) = vault_app(VAULT_PIN).await;
        let response = request_app(
            &app,
            Method::POST,
            VAULT_URI,
            &[],
            Some(r#"{"action":"lock_vault"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
        assert!(response.json.get("error").is_none());
    }
    #[tokio::test]
    async fn cofre_exige_admin() {
        let (app, _fixture, _lease) = vault_app(VAULT_PIN).await;
        let response = request_app(
            &app,
            Method::POST,
            VAULT_URI,
            &[("x-calmon-session", "sess-carla")],
            Some(r#"{"action":"lock_vault"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(
            response.json,
            json!({
                "detail": "Permissão insuficiente. Esta ação requer perfil: admin.",
                "code": "forbidden"
            })
        );
    }
    #[tokio::test]
    async fn cofre_pin_certo_desbloqueia_e_persiste() {
        let (app, fixture, _lease) = vault_app(VAULT_PIN).await;
        let body = format!(r#"{{"action":"unlock_vault","pin":"{VAULT_PIN}"}}"#);
        let response =
            request_app(&app, Method::POST, VAULT_URI, &vault_headers(), Some(&body)).await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["vault_locked"], false);
        assert_eq!(response.json["kill_switch_active"], false);
        assert_eq!(response.json["pii_shield_enabled"], true);
        assert_eq!(response.json["incidents"][0]["id"], "inc_1");
        assert_eq!(response.json["protected_paths"][0], ".env");
        assert_eq!(response.json["default_pin_hint"], "PIN padrão local: 2026");
        // O PIN nunca aparece no corpo da resposta.
        assert!(!response.json.to_string().contains(VAULT_PIN));
        let repo = calmon_storage::SecurityRepository::writable(fixture.db.path()).unwrap();
        let saved = repo.load_namespace("security_flags").unwrap().unwrap();
        assert_eq!(saved["vaultLocked"], false);
        assert_eq!(saved["piiShieldEnabled"], true);
        assert_eq!(saved["brainAutoDistill"], true);
    }
    #[tokio::test]
    async fn cofre_pin_errado_responde_403_sem_persistir() {
        let (app, fixture, _lease) = vault_app(VAULT_PIN).await;
        let response = request_app(
            &app,
            Method::POST,
            VAULT_URI,
            &vault_headers(),
            Some(r#"{"action":"unlock_vault","pin":"errado"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(
            response.json,
            json!({
                "detail": "PIN inválido para desbloqueio do Vault Lock.",
                "code": "forbidden"
            })
        );
        let repo = calmon_storage::SecurityRepository::writable(fixture.db.path()).unwrap();
        assert!(repo.load_namespace("security_flags").unwrap().is_none());
    }
    #[tokio::test]
    async fn cofre_lockout_apos_cinco_falhas_responde_429() {
        let (app, _fixture, _lease) = vault_app(VAULT_PIN).await;
        let wrong = r#"{"action":"unlock_vault","pin":"errado"}"#;
        for attempt in 1..=5 {
            let response =
                request_app(&app, Method::POST, VAULT_URI, &vault_headers(), Some(wrong)).await;
            assert_eq!(
                response.status,
                StatusCode::FORBIDDEN,
                "tentativa {attempt}"
            );
        }
        let locked =
            request_app(&app, Method::POST, VAULT_URI, &vault_headers(), Some(wrong)).await;
        assert_eq!(locked.status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(locked.json["code"], "rate_limited");
        let detail = locked.json["detail"].as_str().unwrap();
        assert!(
            detail.starts_with("Muitas tentativas inválidas de desbloqueio. Aguarde "),
            "{detail}"
        );
        assert!(detail.ends_with("s."), "{detail}");
        // O lockout vem antes da verificação: nem o PIN certo passa.
        let body = format!(r#"{{"action":"unlock_vault","pin":"{VAULT_PIN}"}}"#);
        let correct =
            request_app(&app, Method::POST, VAULT_URI, &vault_headers(), Some(&body)).await;
        assert_eq!(correct.status, StatusCode::TOO_MANY_REQUESTS);
    }
    #[tokio::test]
    async fn cofre_pin_certo_zera_o_contador() {
        let (app, _fixture, _lease) = vault_app(VAULT_PIN).await;
        let wrong = r#"{"action":"unlock_vault","pin":"errado"}"#;
        for _ in 0..4 {
            let response =
                request_app(&app, Method::POST, VAULT_URI, &vault_headers(), Some(wrong)).await;
            assert_eq!(response.status, StatusCode::FORBIDDEN);
        }
        let body = format!(r#"{{"action":"unlock_vault","pin":"{VAULT_PIN}"}}"#);
        let ok = request_app(&app, Method::POST, VAULT_URI, &vault_headers(), Some(&body)).await;
        assert_eq!(ok.status, StatusCode::OK);
        // Contador zerado: 4 novas falhas ainda não travam.
        for index in 0..4 {
            let response =
                request_app(&app, Method::POST, VAULT_URI, &vault_headers(), Some(wrong)).await;
            assert_eq!(
                response.status,
                StatusCode::FORBIDDEN,
                "falha {}",
                index + 1
            );
        }
    }
    #[tokio::test]
    async fn cofre_acao_desconhecida_responde_400() {
        let (app, _fixture, _lease) = vault_app(VAULT_PIN).await;
        let response = request_app(
            &app,
            Method::POST,
            VAULT_URI,
            &vault_headers(),
            Some(r#"{"action":"abrir_tudo"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            response.json,
            json!({
                "detail": "Ação de controle da Sentinela não reconhecida.",
                "code": "api_error"
            })
        );
    }
    #[tokio::test]
    async fn cofre_lock_vault_grava_a_flag() {
        let (app, fixture, _lease) = vault_app(VAULT_PIN).await;
        let headers = vault_headers()
            .into_iter()
            .map(|(name, value)| {
                if name == "x-calmon-security-flags" {
                    (
                        name,
                        r#"{"networkIsolated":false,"killSwitchActive":false,"vaultLocked":false,"piiShieldEnabled":true,"quarantinedAgents":[],"onboardingCompleted":false,"brainAutoDistill":true}"#,
                    )
                } else {
                    (name, value)
                }
            })
            .collect::<Vec<_>>();
        let response = request_app(
            &app,
            Method::POST,
            VAULT_URI,
            &headers,
            Some(r#"{"action":"lock_vault"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["vault_locked"], true);
        let repo = calmon_storage::SecurityRepository::writable(fixture.db.path()).unwrap();
        let saved = repo.load_namespace("security_flags").unwrap().unwrap();
        assert_eq!(saved["vaultLocked"], true);
        assert_eq!(saved["piiShieldEnabled"], true);
    }
    #[tokio::test]
    async fn cofre_bloqueia_apos_cinco_tentativas_invalidas() {
        let (app, _fixture, _lease) = vault_app(VAULT_PIN).await;
        let auth = [("x-calmon-session", SESSION)];
        for attempt in 0..5 {
            let response = request_app(
                &app,
                Method::POST,
                VAULT_URI,
                &auth,
                Some(r#"{"action":"unlock_vault","pin":"pin-errado"}"#),
            )
            .await;
            assert!(
                response.status == StatusCode::FORBIDDEN
                    || response.status == StatusCode::TOO_MANY_REQUESTS,
                "tentativa {attempt}: {}",
                response.status
            );
        }
        // Mesmo com o PIN correto, o ator segue bloqueado (janela de 15 min).
        let locked = request_app(
            &app,
            Method::POST,
            VAULT_URI,
            &auth,
            Some(r#"{"action":"unlock_vault","pin":"pin-de-teste-1234"}"#),
        )
        .await;
        assert_eq!(locked.status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(locked.json["code"], "rate_limited");
    }
    #[tokio::test]
    async fn cofre_release_quarantine_atualiza_flags_e_matriz() {
        let (app, fixture, _lease) = vault_app(VAULT_PIN).await;
        let flags = r#"{"networkIsolated":false,"killSwitchActive":false,"vaultLocked":true,"piiShieldEnabled":true,"quarantinedAgents":["coding_agent","other_agent"],"onboardingCompleted":false,"brainAutoDistill":true}"#;
        let matrix = r#"[{"agent_role":"coding_agent","proper_name":"Dante","folder_scope":"workspace/src","mode":"blocked","updated_at":"2026-01-01T00:00:00.000Z"}]"#;
        let response = request_app(
            &app,
            Method::POST,
            VAULT_URI,
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-security-flags", flags),
                ("x-calmon-sentinel-incidents", "[]"),
                ("x-calmon-permissions-matrix", matrix),
            ],
            Some(r#"{"action":"release_quarantine","agent_role":"coding_agent"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["quarantined_agents"], json!(["other_agent"]));
        let repo = calmon_storage::SecurityRepository::writable(fixture.db.path()).unwrap();
        let saved_flags = repo.load_namespace("security_flags").unwrap().unwrap();
        assert_eq!(saved_flags["quarantinedAgents"], json!(["other_agent"]));
        let saved_matrix = repo.load_namespace("permissions_matrix").unwrap().unwrap();
        assert_eq!(saved_matrix[0]["mode"], "ask_approval");
        assert_ne!(saved_matrix[0]["updated_at"], "2026-01-01T00:00:00.000Z");
    }
    #[tokio::test]
    async fn cofre_rate_limit_apos_dez_requisicoes() {
        let (app, _fixture, _lease) = vault_app(VAULT_PIN).await;
        let wrong = r#"{"action":"unlock_vault","pin":"errado"}"#;
        for index in 0..10 {
            let response =
                request_app(&app, Method::POST, VAULT_URI, &vault_headers(), Some(wrong)).await;
            // 1..5: PIN errado; 6..10: lockout do PIN (também 429).
            let expected = if index < 5 {
                StatusCode::FORBIDDEN
            } else {
                StatusCode::TOO_MANY_REQUESTS
            };
            assert_eq!(response.status, expected, "requisição {}", index + 1);
        }
        let limited =
            request_app(&app, Method::POST, VAULT_URI, &vault_headers(), Some(wrong)).await;
        assert_eq!(limited.status, StatusCode::TOO_MANY_REQUESTS);
        let detail = limited.json["detail"].as_str().unwrap();
        assert!(
            detail.starts_with("Limite de requisições atingido em security/vault."),
            "{detail}"
        );
    }
}
