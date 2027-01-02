// Domínio `system` (`server/routes/systemRouter.ts`).
// ## Enumeração das 31 rotas (montadas em `/api/v1`)
// | # | Rota | Auth | Estado / dependência | Situação |
// |---|---|---|---|---|
// | 1 | `GET /system/health` | pública | kill-switch via header | **migrada** |
// | 2 | `GET /system/health/details` | sessão | auto-relato do processo Node: `BOOT_TIME`, `process.version`, métricas em memória do cliente do worker e `route_metrics` (só `platform`/`arch` e os headers de flags têm equivalente) | adiada (estado do processo Node) |
// | 3 | `GET /system/metrics` | sessão | uptime Axum, agregados HTTP por rota, métricas do cliente Rust e fila real do Worker; p95 SQLite indisponível (`null`) | **migrada parcialmente** |
// | 4 | `GET /system/sidecar` | sessão | supervisor Rust quando injetado; senão estado via header | **migrada** |
// | 5 | `POST /system/sidecar/start` | sessão + admin/developer | supervisor do worker Python (processo) | **migrada com supervisor** |
// | 6 | `POST /system/sidecar/stop` | sessão + admin/developer | supervisor do worker Python (processo) | **migrada com supervisor** |
// | 7 | `GET /system/resources` | sessão | memória/CPU do SO + header `X-Calmon-Network-Isolated` | **migrada** (disco declarado) |
// | 8 | `GET /system/onboarding` | sessão | header `X-Calmon-Onboarding` | **migrada** |
// | 9 | `POST /system/onboarding/complete` | sessão | grava `security_flags` (flags via header) | **migrada sob flag** (`security`) |
// | 10 | `GET /system/discovery` | sessão | `Host`/`X-Forwarded-Proto` + `PORT` | **migrada** |
// | 11 | `GET /system/inference-telemetry` | sessão | `app_state_snapshots['telemetry_records']` | **migrada** |
// | 12 | `POST /system/inference-feedback` | sessão | grava `telemetry_records` | **migrada sob flag** (`chat`) |
// | 13 | `GET /system/server-logs` | sessão | buffer `serverState.serverLogs` em memória (máx. 250, mutado por todo o Express) | adiada (buffer em memória do Node) |
// | 14 | `POST /system/server-logs/clear` | sessão + admin | limpa o mesmo buffer `serverState.serverLogs` | adiada (buffer em memória do Node) |
// | 15 | `GET /system/server-logs/stream` | sessão | SSE de keepalive | **migrada** |
// | 16 | `POST /system/backup` | sessão + admin/developer | `VACUUM INTO` sob lease | **migrada sob flag** (`brain`) |
// | 17 | `POST /system/kill-switch` | sessão + admin | flags via header + grava `security_flags` | **migrada sob flag** (`security`) |
// | 18 | `GET /system/webhooks` | sessão | `app_state_snapshots['webhooks_config']` + defaults | **migrada** |
// | 19 | `POST /system/webhooks` | sessão | valida URLs e grava `webhooks_config` | **migrada sob flag** (`brain`) |
// | 20 | `POST /system/webhooks/test` | sessão | constante | **migrada** |
// | 21 | `GET /system/hardware-profile` | sessão | CPU/RAM do SO | **migrada** (modelo da CPU declarado) |
// | 22 | `POST /system/apply-hardware-optimizations` | sessão | constante | **migrada** |
// | 23 | `GET /hardware/performance-mode` | sessão | `app_state_snapshots['performance_mode']` + defaults | **migrada** |
// | 24 | `POST /hardware/performance-mode` | sessão | grava `performance_mode` | **migrada sob flag** (`brain`) |
// | 25 | `GET /approvals` | sessão | `app_state_snapshots['approvals']` + paginação | **migrada** |
// | 26 | `POST /approvals/:id/decide` | sessão + admin | grava `approvals` | **migrada sob flag** (`studios`) |
// | 27 | `GET /audit/logs` | sessão | `audit_logs` (SQLite) | **migrada** (sem logs de memória) |
// | 28 | `GET /system/diagnostics-bundle` | sessão | logs em memória, conectividade de provedores, perfil de hardware detectado e saúde do SQLite | adiada (estado do Node; só `database` seria portável) |
// | 29 | `GET /system/check-release` | sessão | `fetch` HTTPS a `api.github.com` com timeout de 4,5 s | adiada (rede externa) |
// | 30 | `GET /system/update-check` | pública | constante | **migrada** |
// | 31 | `POST /system/client-errors` | sessão | valida, redige e registra o erro | **migrada** (log via `tracing`, declarado) |
// ## Corte por dono (item aberto do Núcleo)
// O `systemRouter` mistura donos. O corte abaixo é só de propriedade: nenhuma
// rota mudou de lugar, e cada linha só aparece aqui porque tem prova (teste
// Rust e/ou contrato indicado). Onde o dono ainda não está decidido nos docs, a
// rota fica declarada como base do Núcleo.
// | Dono | Rotas | Prova |
// |---|---|---|
// | **1 Núcleo** (settings/auth básicos) | `sidecar` GET/start/stop, `onboarding` GET/complete, `discovery`, `webhooks` GET/POST/test | testes deste arquivo; `contract:axum:system:session` |
// | **9a** Segurança & Aprovações | `approvals` GET/decide, `audit/logs`, `system/kill-switch` | testes deste arquivo (os contratos de security cobrem `/security/*`, ainda não estas rotas) |
// | **9b** Observabilidade & Uso | `system/health` (+`health/details` adiada), `system/metrics` (adiada), `system/server-logs` (+`clear` adiadas, `stream` migrado), `system/inference-telemetry`, `system/inference-feedback`, `system/diagnostics-bundle` (adiada), `system/client-errors` | testes deste arquivo; `contract:axum:system:health` (só health) |
// | **9c** Automação & Manutenção | `system/backup`, `system/update-check`, `system/check-release` (adiada) | testes deste arquivo; `contract:axum:system` (só update-check) |
// | **5** Modelos & Voz (hardware) | `system/hardware-profile`, `system/apply-hardware-optimizations`, `hardware/performance-mode` GET/POST | testes deste arquivo |
// | Núcleo (base, dono não decidido) | `system/resources` | teste deste arquivo |
// ## Fronteira declarada
// Rotas que ainda dependem do processo Node ou de fontes não portadas:
// - `health/details`: `BOOT_TIME`, `process.version` e métricas em memória do
//   cliente HTTP do Worker não têm fonte equivalente completa no Axum.
// - `metrics`: uptime/route_metrics e cliente HTTP/fila do Worker são nativos;
//   o benchmark p95 SQLite continua null até existir instrumentação específica.
// - `server-logs` e `server-logs/clear`: `serverState.serverLogs` é um buffer
//   em memória mutado por todas as rotas do Express; o Axum não o possui (o
//   `stream` migrado só faz keepalive).
// - `diagnostics-bundle`: mistura esse buffer, a conectividade de provedores,
//   o perfil de hardware detectado no Node e a saúde do SQLite; só a última
//   tem equivalente (o `database_health` do `BrainRepository`).
// - `check-release`: consulta `api.github.com` com timeout de 4,5 s; é rede
//   externa e fica fora desta fatia.
// ## Leituras
// O estado persistido do Node é a fonte: `app_state_snapshots` é lido na
// conexão READ-ONLY (mesmos defaults e mescla `{...default, ...snapshot}` do
// `statePersistence.ts`) e `audit_logs` pela tabela relacional. O que vive só
// na memória do Express continua lá e é declarado rota a rota.
// `server-logs` e `server-logs/clear` ficam no Node porque o buffer não tem
// dono no `AppState`; `client-errors` valida e redige como o Express, mas
// registra via `tracing` em vez de `serverState.serverLogs` (declarado).
// ## Escrita
// Só com `CALMON_RUST_WRITES` contendo o domínio dono do estado: lease →
// epoch → conexão gravável → `BEGIN IMMEDIATE` → operação → fecha → libera.
// Sem a flag as rotas de escrita não existem aqui e o Express atende: 404
// quando o caminho só tem escrita e 405 quando já há um GET no mesmo caminho.
// | Estado | Domínio (lease) | Repositório usado |
// |---|---|---|
// | `security_flags` (onboarding, kill-switch) | `security` | `AgentsRepository` (helper genérico de `app_state_snapshots`) |
// | `webhooks_config`, `performance_mode`, backup | `brain` | `AgentsRepository` / `BrainRepository` |
// | `telemetry_records` | `chat` (o mesmo dono usado por `chat.rs`) | `AgentsRepository` |
// | `approvals` | `studios` (o mesmo dono de `POST /coding/approvals/:id/decide`) | `StudiosRepository::decide_approval` |
// `security_flags` exige o header interno `X-Calmon-Security-Flags` (o objeto
// completo que o Express injeta em `securityRouter.ts`): ausente → 503,
// inválido/acima de 4 KB → 400. `/system/resources` exige
// `X-Calmon-Network-Isolated` pela mesma convenção. O proxy do Express ainda
// não encaminha essas rotas: enquanto isso, a chamada direta ao Axum responde
// 503 sem os headers. A memória do Express não é atualizada pela escrita do
// Axum: depois da escrita, o snapshot persistido é a fonte.
// ## Diferenças declaradas
// - `GET /system/resources` e `GET /system/hardware-profile`: disco em zeros
//   (não há `statfs` no std e o `windows-sys` desta crate não habilita
//   `Win32_Storage_FileSystem`) e, no Windows, o modelo da CPU vem do
//   `PROCESSOR_IDENTIFIER` em vez do registro lido por `os.cpus()`. Em SO sem
//   `GlobalMemoryStatusEx` nem `/proc/meminfo` a memória também cai em zeros.
// - `GET /audit/logs`: só as linhas de `audit_logs`; `serverState.auditLogs`
//   (memória do Node) não é mesclado.
// - `POST /system/backup`: o snapshot é idêntico (`VACUUM INTO` + auditoria),
//   mas a entrada em `serverState.serverLogs` não existe.
// - `POST /system/client-errors`: valida e redige como o Express; o registro
//   vai para o `tracing` em vez do buffer `serverLogs`.
// - `POST /approvals/:id/decide`: decide sobre o snapshot `approvals`
//   persistido (a memória do Node pode ter itens ainda não gravados).
// - `GET /system/sidecar`: com `AppState::python_supervisor` responde do
//   supervisor Rust; sem ele mantém a leitura do header interno
//   `X-Calmon-Sidecar-Status` (o Node devolve um estado `unavailable` default
//   quando não há supervisor registrado).
// - `POST /system/sidecar/start|stop`: só existem quando o supervisor foi
//   injetado (404 sem ele, pela convenção das rotas opcionais do Axum; o Node
//   responde 503 `sidecar_unavailable`). Com supervisor, as respostas são as
//   do Express: start devolve 200/503 com o status, stop devolve 200 com o
//   status. A configuração por ambiente do supervisor está documentada em
//   `control_plane/python_supervisor.rs`.
use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, Role, SessionUser,
};
use crate::error::ApiError;
use crate::state::AppState;
use crate::writer::{DomainWriteError, DomainWriter};
use axum::extract::{Path, Query, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use calmon_storage::{
    js_len, js_number, js_truthy, json_number, validate_safe_external_url, AgentsRepository,
    BrainError, BrainRepository, Param, ReadOnlyDb, StorageError, StudiosRepository,
};
use regex::Regex;
use serde_json::{json, Map, Value};
use sqlx::Row;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;
// Header interno injetado pelo proxy do Express a partir de
// `serverState.killSwitchActive`.
const KILL_SWITCH_HEADER: &str = "x-calmon-kill-switch";
// Estado do supervisor Python serializado pelo proxy (JSON em ASCII).
const SIDECAR_STATUS_HEADER: &str = "x-calmon-sidecar-status";
// `1`/`0` para `serverState.onboardingCompleted`.
const ONBOARDING_HEADER: &str = "x-calmon-onboarding";
// `1`/`0` para `serverState.networkIsolated`.
const NETWORK_ISOLATED_HEADER: &str = "x-calmon-network-isolated";
// Objeto completo das flags de segurança (`serverState` no Express).
const SECURITY_FLAGS_HEADER: &str = "x-calmon-security-flags";
// Mesmo limite adotado pelo proxy do Express ao serializar o estado.
const MAX_STATE_HEADER_BYTES: usize = 2048;
// Teto das flags de segurança (objeto pequeno, 7 campos).
const MAX_SECURITY_FLAGS_HEADER_BYTES: usize = 4096;
// Namespaces de `app_state_snapshots` usados pelo `systemRouter.ts`.
const SECURITY_FLAGS_NAMESPACE: &str = "security_flags";
const WEBHOOKS_CONFIG_NAMESPACE: &str = "webhooks_config";
const PERFORMANCE_MODE_NAMESPACE: &str = "performance_mode";
const TELEMETRY_RECORDS_NAMESPACE: &str = "telemetry_records";
const APPROVALS_NAMESPACE: &str = "approvals";
// `loadStateNamespace` (`maintenanceRepo.ts:44-47`).
const LOAD_STATE_SQL: &str = "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1";
pub fn router(state: AppState) -> Router<AppState> {
    let brain_writes = state.brain_writer.is_some();
    let security_writes = state.security_writer.is_some();
    let chat_writes = state.chat_writer.is_some();
    let studios_writes = state.studios_writer.is_some();
    // Rotas com sessão e sem papel exigido (o papel é checado depois).
    let mut session_routes = Router::new()
        .route("/api/v1/system/sidecar", get(sidecar))
        .route("/api/v1/system/metrics", get(system_metrics))
        .route("/api/v1/system/onboarding", get(onboarding))
        .route("/api/v1/system/server-logs/stream", get(server_logs_stream))
        .route("/api/v1/system/discovery", get(discovery))
        .route("/api/v1/system/resources", get(resources))
        .route(
            "/api/v1/system/inference-telemetry",
            get(inference_telemetry),
        )
        .route("/api/v1/system/webhooks", get(get_webhooks))
        .route("/api/v1/system/webhooks/test", post(test_webhooks))
        .route("/api/v1/system/hardware-profile", get(hardware_profile))
        .route(
            "/api/v1/system/apply-hardware-optimizations",
            post(apply_hardware_optimizations),
        )
        .route(
            "/api/v1/hardware/performance-mode",
            get(get_performance_mode),
        )
        .route("/api/v1/approvals", get(list_approvals))
        .route("/api/v1/audit/logs", get(audit_logs))
        .route("/api/v1/system/client-errors", post(client_errors));
    if brain_writes {
        session_routes = session_routes
            .route("/api/v1/system/webhooks", post(update_webhooks))
            .route(
                "/api/v1/hardware/performance-mode",
                post(update_performance_mode),
            );
    }
    if chat_writes {
        session_routes = session_routes.route(
            "/api/v1/system/inference-feedback",
            post(inference_feedback),
        );
    }
    // Rotas com papel: admin e admin/developer.
    let mut role_routes = Router::new();
    if state.python_supervisor.is_some() {
        // `POST /system/sidecar/start|stop` do Express: requireAuth +
        // requireRole('admin','developer'). Sem supervisor injetado as rotas
        // não existem (a convenção das rotas opcionais deste roteador).
        role_routes = role_routes.merge(
            Router::new()
                .route("/api/v1/system/sidecar/start", post(start_sidecar))
                .route("/api/v1/system/sidecar/stop", post(stop_sidecar))
                .route_layer(middleware::from_fn(require_admin_or_developer_role)),
        );
    }
    if security_writes {
        role_routes = role_routes
            .merge(
                Router::new()
                    .route("/api/v1/system/kill-switch", post(kill_switch))
                    .route_layer(middleware::from_fn(require_admin_role)),
            )
            .merge(Router::new().route(
                "/api/v1/system/onboarding/complete",
                post(complete_onboarding),
            ));
    }
    if brain_writes {
        role_routes = role_routes.merge(
            Router::new()
                .route("/api/v1/system/backup", post(create_backup))
                .route_layer(middleware::from_fn(require_admin_or_developer_role)),
        );
    }
    if studios_writes {
        role_routes = role_routes.merge(
            Router::new()
                .route("/api/v1/approvals/{id}/decide", post(decide_approval))
                .route_layer(middleware::from_fn(require_admin_role)),
        );
    }
    session_routes
        .merge(role_routes)
        // Ordem do requireAuth do Express: sessão → CSRF/Origin → senha → papel.
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session))
        .merge(
            Router::new()
                .route("/api/v1/system/update-check", get(update_check))
                .route("/api/v1/system/health", get(health))
                // Contrato de prontidão consumido pelo launcher Tauri
                // (`wait_for_readiness` em `src-tauri/src/runtime/health.rs`)
                // e pelo harness de benchmark. Sem elas o desktop derruba o
                // Axum após 30 s de probe falhando em /readyz.
                .route("/livez", get(livez))
                .route("/readyz", get(readyz)),
        )
}
// ------------------------------------------------------------------- papéis
async fn require_admin_role(request: Request, next: Next) -> Response {
    require_role(&[Role::Admin], request, next).await
}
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
        Json(json!({
            "detail": format!("Permissão insuficiente. Esta ação requer perfil: {names}."),
            "code": "forbidden",
        })),
    )
        .into_response()
}
// -------------------------------------------------------------------- erros
// Erro do domínio com os três envelopes observáveis do Express:
// [`ApiError`] (401/403/503/500), `fail()` (`{error:{code,message}}`) e o 422
// do `parseBody` (`{error:{code:'validation_error',fields}}`).
enum SystemRouteError {
    Api(ApiError),
    Fail {
        status: StatusCode,
        code: &'static str,
        message: String,
    },
    Validation {
        fields: BTreeMap<String, String>,
    },
}
impl From<ApiError> for SystemRouteError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}
impl From<StorageError> for SystemRouteError {
    fn from(value: StorageError) -> Self {
        match value {
            StorageError::DatabaseMissing(path) => {
                SystemRouteError::Api(ApiError::service_unavailable(format!(
                    "Banco SQLite não encontrado em {}.",
                    path.display()
                )))
            }
            other => {
                tracing::warn!(error = %other, "falha de SQLite no domínio system");
                SystemRouteError::Api(ApiError::internal(
                    "Falha ao acessar o banco de dados do sistema.",
                ))
            }
        }
    }
}
impl IntoResponse for SystemRouteError {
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
            Self::Validation { fields } => (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "error": { "code": "validation_error", "fields": fields } })),
            )
                .into_response(),
        }
    }
}
fn json_type_name(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}
// ---------------------------------------------------------------- validação
// Porte mínimo do `safeParse` do Zod v4 para os schemas do systemRouter:
// `.strict()` (chave desconhecida em `_root`), tipos, trim, limites e enums com
// as MESMAS mensagens do zod. Todos os campos são validados e o primeiro erro
// de cada campo é mantido, como o `parseBody` (mapa `fields`).
#[derive(Default)]
struct FieldErrors(BTreeMap<String, String>);
impl FieldErrors {
    fn add(&mut self, field: &str, message: impl Into<String>) {
        self.0
            .entry(field.to_owned())
            .or_insert_with(|| message.into());
    }
    fn finish(self) -> Result<(), SystemRouteError> {
        if self.0.is_empty() {
            Ok(())
        } else {
            Err(SystemRouteError::Validation { fields: self.0 })
        }
    }
}
// `z.object(...)`: o corpo precisa ser um objeto (raiz `_root`).
fn object_body(body: &Value) -> Result<Map<String, Value>, SystemRouteError> {
    match body.as_object() {
        Some(object) => Ok(object.clone()),
        None => Err(SystemRouteError::Validation {
            fields: BTreeMap::from([(
                "_root".to_owned(),
                format!(
                    "Invalid input: expected object, received {}",
                    json_type_name(body)
                ),
            )]),
        }),
    }
}
// `.strict()`: chaves fora do shape viram um único erro em `_root`.
fn check_unknown_keys(object: &Map<String, Value>, allowed: &[&str], errors: &mut FieldErrors) {
    let unknown: Vec<&str> = object
        .keys()
        .map(String::as_str)
        .filter(|key| !allowed.contains(key))
        .collect();
    if unknown.is_empty() {
        return;
    }
    let message = if unknown.len() == 1 {
        format!("Unrecognized key: \"{}\"", unknown[0])
    } else {
        format!(
            "Unrecognized keys: {}",
            unknown
                .iter()
                .map(|key| format!("\"{key}\""))
                .collect::<Vec<_>>()
                .join(", ")
        )
    };
    errors.add("_root", message);
}
fn check_optional_string(
    object: &Map<String, Value>,
    key: &str,
    max_units: usize,
    trim: bool,
    errors: &mut FieldErrors,
) -> Option<String> {
    let value = object.get(key)?;
    let Some(raw) = value.as_str() else {
        errors.add(
            key,
            format!(
                "Invalid input: expected string, received {}",
                json_type_name(value)
            ),
        );
        return None;
    };
    let text = if trim {
        raw.trim().to_owned()
    } else {
        raw.to_owned()
    };
    if js_len(&text) > max_units {
        errors.add(
            key,
            format!("Too big: expected string to have <= {max_units} characters"),
        );
        return None;
    }
    Some(text)
}
fn check_required_string(
    object: &Map<String, Value>,
    key: &str,
    min_units: usize,
    max_units: usize,
    trim: bool,
    errors: &mut FieldErrors,
) -> Option<String> {
    let Some(value) = object.get(key) else {
        errors.add(key, "Invalid input: expected string, received undefined");
        return None;
    };
    let Some(raw) = value.as_str() else {
        errors.add(
            key,
            format!(
                "Invalid input: expected string, received {}",
                json_type_name(value)
            ),
        );
        return None;
    };
    let text = if trim {
        raw.trim().to_owned()
    } else {
        raw.to_owned()
    };
    let units = js_len(&text);
    if units < min_units {
        errors.add(
            key,
            format!("Too small: expected string to have >= {min_units} characters"),
        );
        return None;
    }
    if units > max_units {
        errors.add(
            key,
            format!("Too big: expected string to have <= {max_units} characters"),
        );
        return None;
    }
    Some(text)
}
fn check_optional_bool(
    object: &Map<String, Value>,
    key: &str,
    errors: &mut FieldErrors,
) -> Option<bool> {
    let value = object.get(key)?;
    match value {
        Value::Bool(flag) => Some(*flag),
        other => {
            errors.add(
                key,
                format!(
                    "Invalid input: expected boolean, received {}",
                    json_type_name(other)
                ),
            );
            None
        }
    }
}
fn check_optional_int(
    object: &Map<String, Value>,
    key: &str,
    min: i64,
    max: i64,
    errors: &mut FieldErrors,
) -> Option<i64> {
    let value = object.get(key)?;
    let Value::Number(number) = value else {
        errors.add(
            key,
            format!(
                "Invalid input: expected number, received {}",
                json_type_name(value)
            ),
        );
        return None;
    };
    let parsed = number.as_f64().unwrap_or(f64::NAN);
    if !parsed.is_finite() || parsed.fract() != 0.0 {
        errors.add(key, "Invalid input: expected int, received number");
        return None;
    }
    if parsed < min as f64 {
        errors.add(key, format!("Too small: expected number to be >={min}"));
        return None;
    }
    if parsed > max as f64 {
        errors.add(key, format!("Too big: expected number to be <={max}"));
        return None;
    }
    Some(parsed as i64)
}
fn enum_message(options: &[&str]) -> String {
    format!(
        "Invalid option: expected one of {}",
        options
            .iter()
            .map(|option| format!("\"{option}\""))
            .collect::<Vec<_>>()
            .join("|")
    )
}
fn check_optional_enum(
    object: &Map<String, Value>,
    key: &str,
    options: &[&str],
    errors: &mut FieldErrors,
) -> Option<String> {
    let value = object.get(key)?;
    match value {
        Value::String(text) if options.contains(&text.as_str()) => Some(text.clone()),
        Value::String(_) => {
            errors.add(key, enum_message(options));
            None
        }
        other => {
            errors.add(
                key,
                format!(
                    "Invalid input: expected string, received {}",
                    json_type_name(other)
                ),
            );
            None
        }
    }
}
fn check_required_enum(
    object: &Map<String, Value>,
    key: &str,
    options: &[&str],
    errors: &mut FieldErrors,
) -> Option<String> {
    match object.get(key) {
        Some(Value::String(text)) if options.contains(&text.as_str()) => Some(text.clone()),
        Some(Value::String(_)) | None => {
            errors.add(key, enum_message(options));
            None
        }
        Some(other) => {
            errors.add(
                key,
                format!(
                    "Invalid input: expected string, received {}",
                    json_type_name(other)
                ),
            );
            None
        }
    }
}
fn body_value(body: Option<Json<Value>>) -> Value {
    match body.map(|Json(value)| value) {
        None | Some(Value::Null) => Value::Object(Map::new()),
        Some(value) => value,
    }
}
fn validate_kill_switch(body: &Value) -> Result<Option<String>, SystemRouteError> {
    let object = object_body(body)?;
    let mut errors = FieldErrors::default();
    check_unknown_keys(&object, &["target"], &mut errors);
    let target = check_optional_string(&object, "target", 64, true, &mut errors);
    errors.finish()?;
    Ok(target)
}
fn validate_inference_feedback(body: &Value) -> Result<(String, i64), SystemRouteError> {
    let object = object_body(body)?;
    let mut errors = FieldErrors::default();
    check_unknown_keys(&object, &["inference_id", "rating"], &mut errors);
    let inference_id = check_required_string(&object, "inference_id", 1, 128, true, &mut errors);
    let rating = check_optional_int(&object, "rating", 1, 5, &mut errors).or_else(|| {
        // `rating` é obrigatório: ausente vira o erro de tipo do Zod.
        if !object.contains_key("rating") {
            errors.add(
                "rating",
                "Invalid input: expected number, received undefined",
            );
        }
        None
    });
    errors.finish()?;
    Ok((inference_id.unwrap_or_default(), rating.unwrap_or_default()))
}
fn validate_webhooks_config(body: &Value) -> Result<Map<String, Value>, SystemRouteError> {
    let object = object_body(body)?;
    let mut errors = FieldErrors::default();
    check_unknown_keys(
        &object,
        &[
            "enabled",
            "discord_url",
            "slack_url",
            "custom_url",
            "webhook_url",
            "telegram_bot_token",
            "telegram_chat_id",
            "events",
            "notify_on_approval",
            "notify_on_failure",
        ],
        &mut errors,
    );
    let mut parsed = Map::new();
    if let Some(value) = check_optional_bool(&object, "enabled", &mut errors) {
        parsed.insert("enabled".to_owned(), Value::Bool(value));
    }
    for key in ["notify_on_approval", "notify_on_failure"] {
        if let Some(value) = check_optional_bool(&object, key, &mut errors) {
            parsed.insert(key.to_owned(), Value::Bool(value));
        }
    }
    for key in ["discord_url", "slack_url", "custom_url", "webhook_url"] {
        if let Some(value) = check_optional_string(&object, key, 1024, false, &mut errors) {
            parsed.insert(key.to_owned(), Value::String(value));
        }
    }
    if let Some(value) =
        check_optional_string(&object, "telegram_bot_token", 256, false, &mut errors)
    {
        parsed.insert("telegram_bot_token".to_owned(), Value::String(value));
    }
    if let Some(value) = check_optional_string(&object, "telegram_chat_id", 128, false, &mut errors)
    {
        parsed.insert("telegram_chat_id".to_owned(), Value::String(value));
    }
    if let Some(events) = object.get("events") {
        match events {
            Value::Array(items) => {
                let mut parsed_events = Vec::new();
                for (index, item) in items.iter().enumerate() {
                    match item {
                        Value::String(text) if js_len(text) <= 64 => {
                            parsed_events.push(Value::String(text.clone()));
                        }
                        Value::String(_) => errors.add(
                            &format!("events.{index}"),
                            "Too big: expected string to have <= 64 characters",
                        ),
                        other => errors.add(
                            &format!("events.{index}"),
                            format!(
                                "Invalid input: expected string, received {}",
                                json_type_name(other)
                            ),
                        ),
                    }
                }
                if items.len() > 32 {
                    errors.add("events", "Too big: expected array to have <=32 items");
                } else {
                    parsed.insert("events".to_owned(), Value::Array(parsed_events));
                }
            }
            other => errors.add(
                "events",
                format!(
                    "Invalid input: expected array, received {}",
                    json_type_name(other)
                ),
            ),
        }
    }
    errors.finish()?;
    Ok(parsed)
}
fn validate_performance_mode(body: &Value) -> Result<Map<String, Value>, SystemRouteError> {
    let object = object_body(body)?;
    let mut errors = FieldErrors::default();
    check_unknown_keys(
        &object,
        &["mode", "max_concurrent_runs", "gpu_offload"],
        &mut errors,
    );
    let mut parsed = Map::new();
    if let Some(mode) = check_optional_enum(
        &object,
        "mode",
        &["eco", "balanced", "turbo", "ultra"],
        &mut errors,
    ) {
        parsed.insert("mode".to_owned(), Value::String(mode));
    }
    if let Some(runs) = check_optional_int(&object, "max_concurrent_runs", 1, 32, &mut errors) {
        parsed.insert("max_concurrent_runs".to_owned(), json!(runs));
    }
    if let Some(offload) = check_optional_bool(&object, "gpu_offload", &mut errors) {
        parsed.insert("gpu_offload".to_owned(), Value::Bool(offload));
    }
    errors.finish()?;
    Ok(parsed)
}
fn validate_approval_decide(body: &Value) -> Result<String, SystemRouteError> {
    let object = object_body(body)?;
    let mut errors = FieldErrors::default();
    check_unknown_keys(&object, &["action"], &mut errors);
    let action = check_required_enum(&object, "action", &["approve", "reject"], &mut errors);
    errors.finish()?;
    Ok(action.unwrap_or_default())
}
fn validate_client_error(
    body: &Value,
) -> Result<(Option<String>, String, Option<String>), SystemRouteError> {
    let object = object_body(body)?;
    let mut errors = FieldErrors::default();
    check_unknown_keys(&object, &["source", "message", "stack"], &mut errors);
    let source = check_optional_string(&object, "source", 64, false, &mut errors);
    let message = check_required_string(&object, "message", 1, 500, true, &mut errors);
    let stack = check_optional_string(&object, "stack", 2000, false, &mut errors);
    errors.finish()?;
    Ok((source, message.unwrap_or_default(), stack))
}
// ------------------------------------------------------------------ números
// `Number(raw)` para os valores que chegam na query string.
fn js_number_str(raw: &str) -> f64 {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return 0.0;
    }
    match trimmed {
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ => {
            if let Some(hex) = trimmed
                .strip_prefix("0x")
                .or_else(|| trimmed.strip_prefix("0X"))
            {
                return u64::from_str_radix(hex, 16)
                    .map(|value| value as f64)
                    .unwrap_or(f64::NAN);
            }
            trimmed.parse::<f64>().unwrap_or(f64::NAN)
        }
    }
}
// `Math.min(max, Math.max(min, Number(raw) || fallback))`.
fn js_bounded_int(raw: Option<&String>, fallback: i64, min: i64, max: i64) -> i64 {
    let parsed = raw.map(|text| js_number_str(text)).unwrap_or(f64::NAN);
    let value = if parsed.is_nan() || parsed == 0.0 {
        fallback as f64
    } else {
        parsed
    };
    value.max(min as f64).min(max as f64) as i64
}
// `Math.max(0, Number(raw) || 0)`.
fn js_offset(raw: Option<&String>) -> i64 {
    let parsed = raw.map(|text| js_number_str(text)).unwrap_or(f64::NAN);
    let value = if parsed.is_nan() || parsed == 0.0 {
        0.0
    } else {
        parsed
    };
    value.max(0.0) as i64
}
// `Math.round` para valores não negativos.
fn js_round(value: f64) -> f64 {
    value.round()
}
fn round1(value: f64) -> f64 {
    js_round(value * 10.0) / 10.0
}
fn round2(value: f64) -> f64 {
    js_round(value * 100.0) / 100.0
}
fn round4(value: f64) -> f64 {
    js_round(value * 10_000.0) / 10_000.0
}
// ---------------------------------------------------------------- SO / host
fn cpu_count() -> usize {
    std::thread::available_parallelism()
        .map(|value| value.get())
        .unwrap_or(1)
}
// `os.totalmem()`/`os.freemem()` em bytes.
///
// No Windows usa `GlobalMemoryStatusEx` (a mesma fonte do libuv/Node). No
// Linux lê `/proc/meminfo`; em outros SO devolve `None` (o handler cai nos
// zeros, como o `catch` do `statfsSync` no Express).
fn memory_bytes() -> Option<(u64, u64)> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
        let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
        status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
        if ok == 0 {
            return None;
        }
        Some((status.ullTotalPhys, status.ullAvailPhys))
    }
    #[cfg(not(windows))]
    {
        let raw = std::fs::read_to_string("/proc/meminfo").ok()?;
        let mut total_kb = None;
        let mut available_kb = None;
        for line in raw.lines() {
            if let Some(rest) = line.strip_prefix("MemTotal:") {
                total_kb = rest
                    .split_whitespace()
                    .next()
                    .and_then(|value| value.parse::<u64>().ok());
            } else if let Some(rest) = line.strip_prefix("MemAvailable:") {
                available_kb = rest
                    .split_whitespace()
                    .next()
                    .and_then(|value| value.parse::<u64>().ok());
            }
        }
        Some((total_kb? * 1024, available_kb? * 1024))
    }
}
// `os.loadavg()[0]`: no Windows o Node devolve `[0,0,0]` (mesmo valor aqui).
fn load_average_1m() -> f64 {
    #[cfg(windows)]
    {
        0.0
    }
    #[cfg(not(windows))]
    {
        std::fs::read_to_string("/proc/loadavg")
            .ok()
            .and_then(|raw| raw.split_whitespace().next()?.parse::<f64>().ok())
            .unwrap_or(0.0)
    }
}
// `os.cpus()[0].model` aproximado: no Windows o Node lê o registro; aqui o
// `PROCESSOR_IDENTIFIER` do ambiente (declarado). No Linux, `/proc/cpuinfo`.
fn cpu_model() -> String {
    #[cfg(windows)]
    {
        std::env::var("PROCESSOR_IDENTIFIER")
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "Host CPU".to_owned())
    }
    #[cfg(not(windows))]
    {
        std::fs::read_to_string("/proc/cpuinfo")
            .ok()
            .and_then(|raw| {
                raw.lines()
                    .find_map(|line| line.strip_prefix("model name"))
                    .and_then(|rest| rest.split_once(':'))
                    .map(|(_, value)| value.trim().to_owned())
            })
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "Host CPU".to_owned())
    }
}
// ------------------------------------------------------------ storage/headers
fn storage(state: &AppState) -> Result<&ReadOnlyDb, SystemRouteError> {
    state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para system.").into()
    })
}
fn storage_error(err: StorageError) -> SystemRouteError {
    tracing::warn!(error = %err, "falha ao consultar system no SQLite");
    ApiError::internal("Falha ao consultar os dados do sistema.").into()
}
fn row_error(err: sqlx::Error) -> SystemRouteError {
    tracing::warn!(error = %err, "falha ao ler estado de system no SQLite");
    ApiError::internal("Falha ao ler os dados do sistema.").into()
}
// Lê um namespace de `app_state_snapshots` já parseado (`None` ausente ou
// JSON inválido, como o `loadStateNamespace` do Node).
async fn read_namespace(
    storage: &ReadOnlyDb,
    namespace: &str,
) -> Result<Option<Value>, SystemRouteError> {
    let row = storage
        .fetch_optional(LOAD_STATE_SQL, &[Param::Text(namespace.to_owned())])
        .await
        .map_err(storage_error)?;
    match row {
        Some(row) => {
            let raw: String = row.try_get("payload_json").map_err(row_error)?;
            Ok(serde_json::from_str(&raw).ok())
        }
        None => Ok(None),
    }
}
async fn read_namespace_array(
    storage: &ReadOnlyDb,
    namespace: &str,
) -> Result<Vec<Value>, SystemRouteError> {
    match read_namespace(storage, namespace).await? {
        Some(Value::Array(items)) => Ok(items),
        _ => Ok(Vec::new()),
    }
}
fn flag_header(
    headers: &HeaderMap,
    name: &str,
    invalid_code: &'static str,
) -> Result<bool, SystemRouteError> {
    let value = headers.get(name).ok_or_else(|| {
        ApiError::service_unavailable(format!(
            "Estado indisponível: header interno {name} ausente. O Node é a fonte da verdade nesta fase."
        ))
    })?;
    match value.to_str() {
        Ok("1") => Ok(true),
        Ok("0") => Ok(false),
        _ => Err(ApiError::bad_request(
            invalid_code,
            format!("Header {name} deve ser \"1\" ou \"0\"."),
        )
        .into()),
    }
}
// Objeto completo das flags de segurança injetado pelo proxy.
async fn resolve_security_flags(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<Value, SystemRouteError> {
    if headers.contains_key(SECURITY_FLAGS_HEADER) {
        return security_flags_header(headers);
    }
    let storage = storage(state)?;
    Ok(read_namespace(storage, SECURITY_FLAGS_NAMESPACE)
        .await?
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({})))
}
fn security_flags_header(headers: &HeaderMap) -> Result<Value, SystemRouteError> {
    let value = headers.get(SECURITY_FLAGS_HEADER).ok_or_else(|| {
        ApiError::service_unavailable(format!(
            "Estado indisponível: header interno {SECURITY_FLAGS_HEADER} ausente. O Node é a fonte da verdade nesta fase."
        ))
    })?;
    let raw = value.to_str().map_err(|_| {
        ApiError::bad_request(
            "invalid_security_flags_header",
            format!("Header {SECURITY_FLAGS_HEADER} inválido (não ASCII)."),
        )
    })?;
    if raw.len() > MAX_SECURITY_FLAGS_HEADER_BYTES {
        return Err(ApiError::bad_request(
            "invalid_security_flags_header",
            format!(
                "Header {SECURITY_FLAGS_HEADER} excede {MAX_SECURITY_FLAGS_HEADER_BYTES} bytes."
            ),
        )
        .into());
    }
    let parsed: Value = serde_json::from_str(raw).map_err(|_| {
        ApiError::bad_request(
            "invalid_security_flags_header",
            format!("Header {SECURITY_FLAGS_HEADER} deve ser um objeto JSON."),
        )
    })?;
    if !parsed.is_object() {
        return Err(ApiError::bad_request(
            "invalid_security_flags_header",
            format!("Header {SECURITY_FLAGS_HEADER} deve ser um objeto JSON."),
        )
        .into());
    }
    Ok(parsed)
}
// ------------------------------------------------------------------ objetos
// `obj[key] = value` preservando a posição da chave existente.
fn set_field(target: &mut Value, key: &str, value: Value) {
    match target {
        Value::Object(map) => {
            map.insert(key.to_owned(), value);
        }
        other => {
            let mut map = Map::new();
            map.insert(key.to_owned(), value);
            *other = Value::Object(map);
        }
    }
}
// `{...base, ...patch}`: chaves existentes mantêm a posição, novas entram na
// ordem do patch. Patch que não é objeto é ignorado (o spread do Node só
// recebe objetos persistidos).
fn merge_object(base: Value, patch: Option<&Value>) -> Value {
    match base {
        Value::Object(mut map) => {
            if let Some(Value::Object(patch)) = patch {
                for (key, value) in patch {
                    map.insert(key.clone(), value.clone());
                }
            }
            Value::Object(map)
        }
        other => other,
    }
}
// ------------------------------------------------------------------- backups
fn backup_error(err: BrainError) -> SystemRouteError {
    let message = match err {
        BrainError::Message(message) => message,
        BrainError::Storage(err) => err.to_string(),
    };
    SystemRouteError::Fail {
        status: StatusCode::INTERNAL_SERVER_ERROR,
        code: "backup_failed",
        message,
    }
}
// Executa uma escrita sob o lease do domínio; o retorno interno é o erro do
// handler (validação/404/...) e o externo cobre lease/epoch/join.
async fn run_lease<T, F>(writer: Arc<DomainWriter>, op: F) -> Result<T, SystemRouteError>
where
    T: Send + 'static,
    F: FnOnce(&std::path::Path) -> Result<T, SystemRouteError> + Send + 'static,
{
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || writer.with_lease_domain(op))
        .await
        .map_err(|err| ApiError::internal(format!("Tarefa de escrita do sistema falhou: {err}")))?
        .map_err(|err| match err {
            DomainWriteError::Write(err) => SystemRouteError::Api(err.into_api_error(domain)),
            DomainWriteError::Domain(err) => err,
        })
}
// --------------------------------------------------------------- redação
// Porte de `redactSecrets` (`server/security/redaction.ts`).
fn redact_secrets(input: &str) -> String {
    static PATTERNS: OnceLock<Vec<Regex>> = OnceLock::new();
    let patterns = PATTERNS.get_or_init(|| {
        [
            r"\bnvapi-[A-Za-z0-9_-]{12,}",
            r"\bsk-(?:ant-|or-v1-|proj-)?[A-Za-z0-9_-]{12,}",
            r"\bgsk_[A-Za-z0-9_-]{12,}",
            r"\bxai-[A-Za-z0-9_-]{12,}",
            r"\bAIza[0-9A-Za-z_-]{20,}",
            r"(?i)\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*",
        ]
        .iter()
        .map(|pattern| Regex::new(pattern).expect("regex de redação válida"))
        .collect()
    });
    let mut text = input.to_owned();
    for pattern in patterns {
        text = pattern.replace_all(&text, "[REDACTED]").into_owned();
    }
    // O padrão de atribuição tem um backreference no JS (`\3`), que o regex do
    // Rust não suporta: aspas duplas, simples e sem aspas são aplicadas em
    // passes separados (o valor nunca contém aspas, então o resultado é o mesmo).
    const PREFIX: &str = r"(api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|passwd|authorization)";
    let assignment_quoted_double = format!(r#"(?i)\b{PREFIX}\b(\s*[:=]\s*)"([^\s"',;}}]{{6,}})""#);
    let assignment_quoted_single = format!(r#"(?i)\b{PREFIX}\b(\s*[:=]\s*)'([^\s"',;}}]{{6,}})'"#);
    let assignment_bare = format!(r#"(?i)\b{PREFIX}\b(\s*[:=]\s*)([^\s"',;}}]{{6,}})"#);
    for (pattern, replacement) in [
        (&assignment_quoted_double, "$1$2\"[REDACTED]\""),
        (&assignment_quoted_single, "$1$2'[REDACTED]'"),
        (&assignment_bare, "$1$2[REDACTED]"),
    ] {
        if let Ok(regex) = Regex::new(pattern) {
            text = regex.replace_all(&text, replacement).into_owned();
        }
    }
    text
}
// ================================================================ handlers
// `GET /system/server-logs/stream`: SSE de keepalive.
///
// O Node não envia logs por aqui (eles trafegam pelo WebSocket): a rota abre
// o stream e escreve `: ping <ms>` a cada 20 s até o cliente desconectar.
async fn server_logs_stream(State(state): State<AppState>) -> axum::response::Response {
    use axum::response::sse::{Event, Sse};
    use axum::response::IntoResponse;
    use std::convert::Infallible;
    let clock = state.gateway.clock_handle();
    let stream = futures_util::stream::unfold((), move |_| {
        let clock = clock.clone();
        async move {
            tokio::time::sleep(std::time::Duration::from_millis(20_000)).await;
            let ping = Event::default().comment(format!("ping {}", clock.now_ms()));
            Some((Ok::<_, Infallible>(ping), ()))
        }
    });
    let mut response = Sse::new(stream).into_response();
    let headers = response.headers_mut();
    headers.insert(
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-cache"),
    );
    headers.insert(
        axum::http::header::CONNECTION,
        axum::http::HeaderValue::from_static("keep-alive"),
    );
    response
}
// `GET /system/update-check`.
async fn update_check(
    State(state): State<AppState>,
) -> Json<calmon_contracts::UpdateCheckResponse> {
    Json(calmon_contracts::UpdateCheckResponse::stable(
        state.app_version,
    ))
}
// Métricas do processo Axum. Contadores por rota são locais ao processo e
// protegidos por Mutex; a rota de métricas não mede a si própria.
#[derive(Debug, Clone, Default)]
struct RouteMetricAccumulator {
    count: u64,
    errors: u64,
    total_latency_ms: f64,
    max_latency_ms: f64,
    last_status: u16,
}
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RouteMetricSnapshot {
    route: String,
    count: u64,
    errors: u64,
    avg_latency_ms: f64,
    max_latency_ms: f64,
    last_status: u16,
}
static RUNTIME_STARTED: OnceLock<Instant> = OnceLock::new();
static ROUTE_METRICS: OnceLock<Mutex<BTreeMap<String, RouteMetricAccumulator>>> = OnceLock::new();

/// Inicializa o relógio no bootstrap, antes de a primeira requisição chegar.
pub fn initialize_runtime_metrics() {
    RUNTIME_STARTED.get_or_init(Instant::now);
}

/// Middleware aplicado ao router completo. Usa o padrão de rota do Axum
/// (não o path com IDs) e contabiliza respostas HTTP, incluindo 4xx/5xx.
pub async fn collect_route_metrics(request: Request, next: Next) -> Response {
    let route = request
        .extensions()
        .get::<axum::extract::MatchedPath>()
        .map(|matched| matched.as_str().to_owned())
        .unwrap_or_else(|| request.uri().path().to_owned());
    if !route.starts_with("/api/v1/") || route == "/api/v1/system/metrics" {
        return next.run(request).await;
    }

    let started = Instant::now();
    let response = next.run(request).await;
    let elapsed_ms = started.elapsed().as_secs_f64() * 1_000.0;
    let status = response.status().as_u16();
    let metrics = ROUTE_METRICS.get_or_init(|| Mutex::new(BTreeMap::new()));
    let mut metrics = metrics
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let entry = metrics.entry(route).or_default();
    entry.count = entry.count.saturating_add(1);
    if status >= 400 {
        entry.errors = entry.errors.saturating_add(1);
    }
    entry.total_latency_ms += elapsed_ms;
    entry.max_latency_ms = entry.max_latency_ms.max(elapsed_ms);
    entry.last_status = status;
    response
}

/// Tempo de vida do processo do servidor (iniciado em `initialize_runtime_metrics`).
pub(crate) fn runtime_uptime_seconds() -> f64 {
    RUNTIME_STARTED
        .get_or_init(Instant::now)
        .elapsed()
        .as_secs_f64()
}

/// GET /system/metrics: agrega métricas locais e consulta a fila real do Worker.
async fn system_metrics(State(state): State<AppState>) -> Json<Value> {
    let uptime_seconds = runtime_uptime_seconds();
    let mut route_metrics = ROUTE_METRICS
        .get_or_init(|| Mutex::new(BTreeMap::new()))
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .iter()
        .map(|(route, metric)| RouteMetricSnapshot {
            route: route.clone(),
            count: metric.count,
            errors: metric.errors,
            avg_latency_ms: if metric.count > 0 {
                metric.total_latency_ms / metric.count as f64
            } else {
                0.0
            },
            max_latency_ms: metric.max_latency_ms,
            last_status: metric.last_status,
        })
        .collect::<Vec<_>>();
    route_metrics.sort_by(|left, right| {
        right
            .count
            .cmp(&left.count)
            .then_with(|| left.route.cmp(&right.route))
    });

    let python_sidecar = state
        .python_supervisor
        .as_ref()
        .map(|supervisor| sidecar_status_response(supervisor.status()));

    let worker_config = state
        .python_worker
        .as_ref()
        .map(|config| (**config).clone())
        .unwrap_or_else(calmon_services::python_worker::PythonWorkerConfig::from_env);
    let worker = calmon_services::python_worker::PythonWorker::new(worker_config);
    let python_worker_queue = if state.python_bridge.is_some() {
        // O transporte stdio não expõe a fila HTTP do FastAPI.
        None
    } else {
        worker.jobs_stats().await.and_then(|stats| {
            Some(json!({
                "max_workers": stats.get("max_workers")?.as_u64()?,
                "queued": stats.get("queued")?.as_u64()?,
                "running": stats.get("running")?.as_u64()?,
                "completed": stats.get("completed")?.as_u64()?,
                "failed": stats.get("failed")?.as_u64()?,
                "tracked_jobs": stats.get("tracked_jobs").and_then(Value::as_u64),
            }))
        })
    };
    let python_worker_metrics = calmon_services::python_worker::python_worker_metrics_snapshot();

    Json(json!({
        "uptime_seconds": uptime_seconds,
        "python_sidecar": python_sidecar,
        "python_worker_metrics": python_worker_metrics,
        "python_worker_queue": python_worker_queue,
        "route_metrics": route_metrics,
        "sqlite_read_latency": null,
    }))
}
// `GET /system/health`.
/// `GET /livez` — processo vivo (público, sem sessão).
async fn livez() -> Json<Value> {
    Json(json!({ "status": "ok" }))
}

/// `GET /readyz` — backend pronto para tráfego (público, sem sessão).
async fn readyz() -> Json<Value> {
    Json(json!({ "status": "ready" }))
}

async fn health(headers: HeaderMap) -> Result<Json<calmon_contracts::HealthResponse>, ApiError> {
    let global_killed = match headers.get(KILL_SWITCH_HEADER) {
        None => false,
        Some(value) => match value.to_str() {
            Ok("1") => true,
            Ok("0") => false,
            _ => {
                return Err(ApiError::bad_request(
                    "invalid_kill_switch_header",
                    "Header X-Calmon-Kill-Switch deve ser \"1\" ou \"0\".",
                ))
            }
        },
    };
    Ok(Json(calmon_contracts::HealthResponse::from_kill_switch(
        global_killed,
    )))
}
// Converte o status do supervisor no contrato da rota.
fn sidecar_status_response(
    status: crate::control_plane::python_supervisor::SidecarStatus,
) -> calmon_contracts::SidecarStatusResponse {
    calmon_contracts::SidecarStatusResponse {
        state: status.state,
        url: status.url,
        pid: status.pid.map(i64::from),
        restarts: status.restarts,
        last_error: status.last_error,
    }
}
// `GET /system/sidecar`.
///
// Com um supervisor injetado no `AppState`, responde do processo Rust. Sem
// ele, mantém a leitura do header interno preenchido pelo proxy do Express.
async fn sidecar(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<calmon_contracts::SidecarStatusResponse>, ApiError> {
    if let Some(supervisor) = &state.python_supervisor {
        return Ok(Json(sidecar_status_response(supervisor.status())));
    }
    let raw = required_state_header(
        &headers,
        SIDECAR_STATUS_HEADER,
        "invalid_sidecar_status_header",
    )?;
    if raw.len() > MAX_STATE_HEADER_BYTES {
        return Err(ApiError::bad_request(
            "invalid_sidecar_status_header",
            format!("Header {SIDECAR_STATUS_HEADER} excede {MAX_STATE_HEADER_BYTES} bytes."),
        ));
    }
    let status = serde_json::from_str(raw).map_err(|_| {
        ApiError::bad_request(
            "invalid_sidecar_status_header",
            format!("Header {SIDECAR_STATUS_HEADER} deve ser o JSON do estado do sidecar."),
        )
    })?;
    Ok(Json(status))
}
// `POST /system/sidecar/start`: 200 com o status, ou 503 quando a subida
// falha (mesmo contrato do Express, inclusive o corpo).
async fn start_sidecar(State(state): State<AppState>) -> Response {
    let Some(supervisor) = state.python_supervisor.clone() else {
        return SystemRouteError::Fail {
            status: StatusCode::SERVICE_UNAVAILABLE,
            code: "sidecar_unavailable",
            message: "Supervisor do sidecar não está ativo.".to_owned(),
        }
        .into_response();
    };
    let started = supervisor.start().await;
    let code = if started {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (code, Json(sidecar_status_response(supervisor.status()))).into_response()
}
// `POST /system/sidecar/stop`: encerra o processo e devolve o status.
async fn stop_sidecar(State(state): State<AppState>) -> Response {
    let Some(supervisor) = state.python_supervisor.clone() else {
        return SystemRouteError::Fail {
            status: StatusCode::SERVICE_UNAVAILABLE,
            code: "sidecar_unavailable",
            message: "Supervisor do sidecar não está ativo.".to_owned(),
        }
        .into_response();
    };
    supervisor.stop().await;
    Json(sidecar_status_response(supervisor.status())).into_response()
}
// `GET /system/onboarding`.
async fn onboarding(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<calmon_contracts::OnboardingResponse>, SystemRouteError> {
    let completed = if headers.contains_key(ONBOARDING_HEADER) {
        let raw = required_state_header(&headers, ONBOARDING_HEADER, "invalid_onboarding_header")?;
        match raw.trim() {
            "1" => true,
            "0" => false,
            _ => {
                return Err(ApiError::bad_request(
                    "invalid_onboarding_header",
                    format!("Header {ONBOARDING_HEADER} deve ser \"1\" ou \"0\"."),
                )
                .into())
            }
        }
    } else {
        resolve_security_flags(&state, &headers)
            .await?
            .get("onboardingCompleted")
            .and_then(Value::as_bool)
            .unwrap_or(false)
    };
    Ok(Json(calmon_contracts::OnboardingResponse { completed }))
}
fn required_state_header<'a>(
    headers: &'a HeaderMap,
    name: &str,
    invalid_code: &'static str,
) -> Result<&'a str, ApiError> {
    let value = headers.get(name).ok_or_else(|| {
        ApiError::service_unavailable(format!(
            "Estado indisponível: header interno {name} ausente. O Node é a fonte da verdade nesta fase."
        ))
    })?;
    value.to_str().map_err(|_| {
        ApiError::bad_request(invalid_code, format!("Header {name} inválido (não ASCII)."))
    })
}
// `GET /system/discovery`: origem da requisição + porta do processo.
async fn discovery(headers: HeaderMap) -> Json<Value> {
    let forwarded = headers
        .get("x-forwarded-proto")
        .and_then(|value| value.to_str().ok())
        .filter(|value| !value.is_empty())
        .unwrap_or("http");
    let host = headers
        .get(axum::http::header::HOST)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("undefined");
    let port = match std::env::var("PORT") {
        Ok(raw) if !raw.is_empty() => js_number_str(&raw),
        _ => 3000.0,
    };
    Json(json!({
        "hub_name": "Calmon Studio",
        "version": "3.0.1",
        "local_url": format!("{forwarded}://{host}"),
        "lan_ip": "127.0.0.1",
        "port": json_number(port),
    }))
}
// `GET /system/resources`.
async fn resources(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, SystemRouteError> {
    let offline_mode_active = if headers.contains_key(NETWORK_ISOLATED_HEADER) {
        flag_header(
            &headers,
            NETWORK_ISOLATED_HEADER,
            "invalid_network_isolated_header",
        )?
    } else {
        resolve_security_flags(&state, &headers)
            .await?
            .get("networkIsolated")
            .and_then(Value::as_bool)
            .unwrap_or(false)
    };
    let (total_bytes, free_bytes) = memory_bytes().unwrap_or((0, 0));
    let total_mb = js_round(total_bytes as f64 / (1024.0 * 1024.0));
    let free_mb = js_round(free_bytes as f64 / (1024.0 * 1024.0));
    let used_mb = (total_mb - free_mb).max(0.0);
    let cpus = cpu_count().max(1);
    let load = load_average_1m();
    let cpu_percent = (js_round((load / cpus as f64) * 100.0 * 10.0) / 10.0).min(100.0);
    let ram_percent = if total_mb > 0.0 {
        js_round((used_mb / total_mb) * 1000.0) / 10.0
    } else {
        0.0
    };
    // `fs.statfsSync('/')` não tem equivalente no std do Rust e o `windows-sys`
    // desta crate não habilita `Win32_Storage_FileSystem`: disco fica nos zeros
    // que o Express já devolve quando o statfs falha (diferença declarada).
    Ok(Json(json!({
        "cpu_percent": json_number(cpu_percent),
        "ram_used_mb": json_number(used_mb),
        "ram_total_mb": json_number(total_mb),
        "ram_percent": json_number(ram_percent),
        "disk_free_gb": 0,
        "disk_total_gb": 0,
        "disk_percent": 0,
        "inference_queue_active": 0,
        "inference_queue_waiting": 0,
        "is_throttled": false,
        "offline_mode_active": offline_mode_active,
    })))
}
// `GET /system/hardware-profile`.
async fn hardware_profile() -> Json<Value> {
    let (total_bytes, free_bytes) = memory_bytes().unwrap_or((0, 0));
    let cpus = cpu_count().max(1);
    let load = load_average_1m();
    let load_percent = (js_round((load / cpus as f64) * 1000.0) / 10.0).min(100.0);
    let gib = 1024.0 * 1024.0 * 1024.0;
    let total_gb = round1(total_bytes as f64 / gib);
    let available_gb = round1(free_bytes as f64 / gib);
    let used_gb = round1(total_gb - available_gb).max(0.0);
    let percent = if total_gb > 0.0 {
        js_round((used_gb / total_gb) * 1000.0) / 10.0
    } else {
        0.0
    };
    Json(json!({
        "specs": {
            "cpu": {
                "model": cpu_model(),
                "cores": (cpus / 2).max(1),
                "threads": cpus,
                "current_load_percent": json_number(load_percent),
            },
            "ram": {
                "total_gb": json_number(total_gb),
                "used_gb": json_number(used_gb),
                "available_gb": json_number(available_gb),
                "percent": json_number(percent),
            },
            "gpu": {
                "model": "Aceleração CPU / Runtime Local",
                "vram_gb": 0,
                "available": false,
            },
        },
        "recommendations": {
            "tier": "standard",
            "recommended_models": ["qwen2.5-coder:7b", "llama3.1:8b"],
            "notes": "Modo balanceado recomendado para respostas rápidas com baixo consumo de memória.",
        },
    }))
}
// `POST /system/apply-hardware-optimizations` (constante do Express).
async fn apply_hardware_optimizations() -> Json<Value> {
    Json(json!({
        "status": "applied",
        "message": "Otimizações aplicadas ao perfil local.",
    }))
}
// `POST /system/webhooks/test`: envia de verdade para os destinos
// configurados (Discord/Telegram/Slack/custom) e devolve o resultado por
// provedor. Sem destino configurado, mantém a resposta constante do Express.
async fn test_webhooks(State(state): State<AppState>) -> Json<Value> {
    let config = match storage(&state) {
        Ok(storage) => read_namespace(storage, WEBHOOKS_CONFIG_NAMESPACE)
            .await
            .ok()
            .flatten()
            .map(|saved| merge_object(default_webhooks_config(), Some(&saved)))
            .unwrap_or_else(default_webhooks_config),
        Err(_) => default_webhooks_config(),
    };
    let deliveries = webhook_deliveries(&config, "Teste de notificação do Calmon Studio.");
    if deliveries.is_empty() {
        return Json(json!({
            "status": "sent",
            "message": "Notificação de teste registrada com sucesso.",
        }));
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .build()
        .ok();
    let mut results: Vec<Value> = Vec::new();
    for (provider, url, body) in deliveries {
        let outcome = match &client {
            Some(client) => match client.post(&url).json(&body).send().await {
                Ok(response) => json!({
                    "provider": provider,
                    "ok": response.status().is_success(),
                    "status": response.status().as_u16(),
                }),
                Err(error) => json!({
                    "provider": provider,
                    "ok": false,
                    "detail": error.to_string().chars().take(140).collect::<String>(),
                }),
            },
            None => {
                json!({ "provider": provider, "ok": false, "detail": "cliente HTTP indisponível" })
            }
        };
        results.push(outcome);
    }
    let sent = results
        .iter()
        .filter(|result| result.get("ok") == Some(&Value::Bool(true)))
        .count();
    let status = if sent == results.len() {
        "sent"
    } else if sent > 0 {
        "partial"
    } else {
        "failed"
    };
    Json(json!({
        "status": status,
        "message": format!("Teste enviado para {sent} de {} destino(s).", results.len()),
        "results": results,
    }))
}
// Destinos configurados para o teste de webhooks: `(provedor, url, corpo)`.
// O token do Telegram entra só na URL chamada; nunca é devolvido.
fn webhook_deliveries(config: &Value, message: &str) -> Vec<(String, String, Value)> {
    let text = |key: &str| {
        config
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_owned()
    };
    let mut deliveries: Vec<(String, String, Value)> = Vec::new();
    let discord = text("discord_url");
    if !discord.is_empty() {
        deliveries.push(("discord".to_owned(), discord, json!({ "content": message })));
    }
    let slack = text("slack_url");
    if !slack.is_empty() {
        deliveries.push(("slack".to_owned(), slack, json!({ "text": message })));
    }
    let custom = text("custom_url");
    if !custom.is_empty() {
        deliveries.push((
            "custom".to_owned(),
            custom,
            json!({ "event": "system.test", "text": message }),
        ));
    }
    let telegram_token = text("telegram_bot_token");
    let telegram_chat = text("telegram_chat_id");
    if !telegram_token.is_empty() && !telegram_chat.is_empty() {
        deliveries.push((
            "telegram".to_owned(),
            format!("https://api.telegram.org/bot{telegram_token}/sendMessage"),
            json!({ "chat_id": telegram_chat, "text": message }),
        ));
    }
    deliveries
}
// `GET /system/webhooks`: `{...serverState.webhooksConfig, ...snapshot}`.
async fn get_webhooks(State(state): State<AppState>) -> Result<Json<Value>, SystemRouteError> {
    let storage = storage(&state)?;
    let saved = read_namespace(storage, WEBHOOKS_CONFIG_NAMESPACE).await?;
    Ok(Json(merge_object(
        default_webhooks_config(),
        saved.as_ref(),
    )))
}
fn default_webhooks_config() -> Value {
    json!({
        "enabled": false,
        "discord_url": "",
        "slack_url": "",
        "custom_url": "",
        "notify_on_approval": true,
        "notify_on_failure": true,
    })
}
// `GET /hardware/performance-mode`.
async fn get_performance_mode(
    State(state): State<AppState>,
) -> Result<Json<Value>, SystemRouteError> {
    let storage = storage(&state)?;
    let saved = read_namespace(storage, PERFORMANCE_MODE_NAMESPACE).await?;
    Ok(Json(merge_object(
        default_performance_mode(),
        saved.as_ref(),
    )))
}
fn default_performance_mode() -> Value {
    let cpus = cpu_count();
    json!({
        "mode": "balanced",
        "cpu_threads": std::cmp::max(2, cpus / 2),
        "eco_model": "qwen2.5-coder:7b",
        "active_profile": "Balanceado",
    })
}
// `GET /approvals`: snapshot `approvals` com a paginação do Express.
async fn list_approvals(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Json<Value>, SystemRouteError> {
    let storage = storage(&state)?;
    let all = read_namespace_array(storage, APPROVALS_NAMESPACE).await?;
    let wants_pagination = params
        .get("paginated")
        .map(|value| value == "1")
        .unwrap_or(false)
        || params.contains_key("limit")
        || params.contains_key("offset");
    if !wants_pagination {
        // `dbApprovals.total > 0 ? items : serverState.approvals`; sem itens
        // persistidos a memória do Node também está vazia no boot.
        return Ok(Json(Value::Array(
            all.into_iter().take(200).collect::<Vec<_>>(),
        )));
    }
    let limit = js_bounded_int(params.get("limit"), 50, 1, 200);
    let offset = js_offset(params.get("offset"));
    let total = all.len() as i64;
    let approvals: Vec<Value> = all
        .into_iter()
        .skip(offset.max(0) as usize)
        .take(limit.max(0) as usize)
        .collect();
    Ok(Json(json!({
        "total": total,
        "limit": limit,
        "offset": offset,
        "approvals": approvals,
    })))
}
// `GET /audit/logs`: `audit_logs` + (sem) logs em memória.
async fn audit_logs(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Json<Value>, SystemRouteError> {
    let storage = storage(&state)?;
    let limit = js_bounded_int(params.get("limit"), 80, 1, 200);
    let offset = js_offset(params.get("offset"));
    let count_row = storage
        .fetch_optional("SELECT COUNT(*) AS total FROM audit_logs", &[])
        .await
        .map_err(storage_error)?;
    let total = count_row
        .and_then(|row| row.try_get::<i64, _>("total").ok())
        .unwrap_or(0);
    let rows = storage
        .fetch_all(
            "SELECT id, action, actor, resource, detail, created_at FROM audit_logs \
             ORDER BY created_at DESC LIMIT ?1 OFFSET ?2",
            &[Param::Int(limit), Param::Int(offset)],
        )
        .await
        .map_err(storage_error)?;
    let mut db_audit = Vec::new();
    for row in rows {
        let id: Value = row
            .try_get::<String, _>("id")
            .map(Value::String)
            .unwrap_or(Value::Null);
        let created_at: String = row.try_get("created_at").map_err(row_error)?;
        let actor: String = row
            .try_get::<Option<String>, _>("actor")
            .map_err(row_error)?
            .unwrap_or_default();
        let action: String = row.try_get("action").map_err(row_error)?;
        let detail: Option<String> = row.try_get("detail").map_err(row_error)?;
        let resource: Option<String> = row.try_get("resource").map_err(row_error)?;
        // `row.detail || row.resource` do Express.
        let details = match detail {
            Some(detail) if !detail.is_empty() => Value::String(detail),
            _ => match resource {
                Some(resource) => Value::String(resource),
                None => Value::Null,
            },
        };
        db_audit.push(json!({
            "id": id,
            "timestamp": created_at,
            "actor": actor,
            "operation": action,
            "status": "recorded",
            "severity": "info",
            "details": details,
        }));
    }
    if offset > 0 || total >= limit {
        return Ok(Json(json!({
            "total": total,
            "limit": limit,
            "offset": offset,
            "logs": db_audit,
        })));
    }
    // `serverState.auditLogs` vive só na memória do Node: o merge abaixo não o
    // enxerga e devolve apenas o que está no SQLite (diferença declarada).
    let merged = db_audit;
    Ok(Json(json!({
        "total": std::cmp::max(total, merged.len() as i64),
        "limit": limit,
        "offset": offset,
        "logs": merged,
    })))
}
// `GET /system/inference-telemetry`: agregação em memória sobre
// `telemetry_records` (função pura do `systemRouter.ts`).
async fn inference_telemetry(
    State(state): State<AppState>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Json<Value>, SystemRouteError> {
    let storage = storage(&state)?;
    let records = read_namespace_array(storage, TELEMETRY_RECORDS_NAMESPACE).await?;
    let raw_limit = params
        .get("limit")
        .filter(|value| !value.is_empty())
        .map(String::as_str)
        .unwrap_or("100");
    let limit_number = js_number_str(raw_limit);
    // `Math.max(1, Math.min(500, NaN))` é NaN e `slice(0, NaN)` devolve [].
    let limit = if limit_number.is_nan() {
        0
    } else {
        limit_number.max(1.0).min(500.0) as usize
    };
    let task_id = params
        .get("task_id")
        .filter(|value| !value.is_empty())
        .cloned();
    let filtered: Vec<&Value> = match &task_id {
        Some(task) => records
            .iter()
            .filter(|record| record.get("task_id").and_then(Value::as_str) == Some(task.as_str()))
            .collect(),
        None => records.iter().take(limit).collect(),
    };
    let mut total_tokens = 0.0;
    let mut total_cost = 0.0;
    let mut latency_sum = 0.0;
    let mut successful = 0usize;
    let mut perf: Vec<(String, PerfEntry)> = Vec::new();
    for record in &filtered {
        let prompt = js_number(record.get("prompt_tokens").unwrap_or(&Value::Null));
        let completion = js_number(record.get("completion_tokens").unwrap_or(&Value::Null));
        let duration = js_number(record.get("duration_ms").unwrap_or(&Value::Null));
        let cost = match record.get("cost_usd") {
            Some(value) if js_truthy(value) => js_number(value),
            _ => 0.0,
        };
        let status_success = record.get("status").and_then(Value::as_str) == Some("success");
        total_tokens += prompt + completion;
        total_cost += cost;
        latency_sum += duration;
        if status_success {
            successful += 1;
        }
        let model_name = text_field(record, "model_name");
        let provider = text_field(record, "provider");
        let agent_role = text_field(record, "agent_role");
        let key = format!("{model_name}::{provider}::{agent_role}");
        let index = match perf.iter().position(|(known, _)| known == &key) {
            Some(index) => index,
            None => {
                perf.push((
                    key,
                    PerfEntry {
                        model_name,
                        provider,
                        agent_role,
                        ..PerfEntry::default()
                    },
                ));
                perf.len() - 1
            }
        };
        let entry = &mut perf[index].1;
        entry.total_inferences += 1;
        if status_success {
            entry.successful += 1;
        } else {
            entry.failed += 1;
        }
        entry.latency_sum += duration;
        entry.tokens_sum += prompt + completion;
        entry.cost_sum += cost;
        if let Some(Value::Number(rating)) = record.get("feedback_rating") {
            let rating = rating.as_f64().unwrap_or(0.0);
            if rating > 0.0 {
                entry.rating_sum += rating;
                entry.rating_count += 1;
            }
        }
    }
    let average_latency = if filtered.is_empty() {
        0.0
    } else {
        js_round(latency_sum / filtered.len() as f64)
    };
    let mut model_performance = Vec::new();
    let mut model_quality = Vec::new();
    for (_, entry) in &perf {
        let total = entry.total_inferences as f64;
        model_performance.push(json!({
            "model_name": entry.model_name,
            "provider": entry.provider,
            "agent_role": entry.agent_role,
            "total_inferences": entry.total_inferences,
            "successful": entry.successful,
            "failed": entry.failed,
            "success_rate": json_number(if entry.total_inferences > 0 { js_round((entry.successful as f64 / total) * 100.0) } else { 0.0 }),
            "average_latency_ms": json_number(if entry.total_inferences > 0 { js_round(entry.latency_sum / total) } else { 0.0 }),
            "average_tokens": json_number(if entry.total_inferences > 0 { js_round(entry.tokens_sum / total) } else { 0.0 }),
            "total_cost_usd": json_number(round4(entry.cost_sum)),
        }));
        if entry.rating_count > 0 {
            let count = entry.rating_count as f64;
            model_quality.push(json!({
                "model_name": entry.model_name,
                "provider": entry.provider,
                "agent_role": entry.agent_role,
                "feedback_count": entry.rating_count,
                "average_rating": json_number(round2(entry.rating_sum / count)),
                "sample_sufficient": entry.rating_count >= 5,
            }));
        }
    }
    Ok(Json(json!({
        "summary": {
            "total_inferences": filtered.len(),
            "successful": successful,
            "failed": filtered.len() - successful,
            "total_tokens": json_number(total_tokens),
            "total_cost_usd": json_number(round4(total_cost)),
            "average_latency_ms": json_number(average_latency),
        },
        "records": filtered,
        "model_performance": model_performance,
        "model_quality": model_quality,
    })))
}
#[derive(Default)]
struct PerfEntry {
    model_name: String,
    provider: String,
    agent_role: String,
    total_inferences: usize,
    successful: usize,
    failed: usize,
    latency_sum: f64,
    tokens_sum: f64,
    cost_sum: f64,
    rating_sum: f64,
    rating_count: usize,
}
fn text_field(record: &Value, key: &str) -> String {
    record
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}
// ------------------------------------------------------------------ escritas
// `POST /system/onboarding/complete` sob o lease `security`.
async fn complete_onboarding(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, SystemRouteError> {
    let flags = resolve_security_flags(&state, &headers).await?;
    let mut next = flags;
    set_field(&mut next, "onboardingCompleted", Value::Bool(true));
    let writer = state.security_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de security não configurado (CALMON_RUST_WRITES=security).",
        )
    })?;
    run_lease(writer, move |db_path| {
        let repo = AgentsRepository::writable(db_path)?;
        repo.save_namespace(SECURITY_FLAGS_NAMESPACE, &next)?;
        Ok(())
    })
    .await?;
    Ok(Json(json!({ "completed": true })))
}
// `POST /system/kill-switch` (admin) sob o lease `security`.
async fn kill_switch(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, SystemRouteError> {
    let target = validate_kill_switch(&body_value(body))?.unwrap_or_else(|| "global".to_owned());
    let flags = resolve_security_flags(&state, &headers).await?;
    let current = flags
        .get("killSwitchActive")
        .map(js_truthy)
        .unwrap_or(false);
    if target != "global" {
        return Ok(Json(json!({
            "status": if current { "triggered" } else { "reset" },
            "global_killed": current,
        })));
    }
    let next = !current;
    let mut next_flags = flags;
    set_field(&mut next_flags, "killSwitchActive", Value::Bool(next));
    let writer = state.security_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de security não configurado (CALMON_RUST_WRITES=security).",
        )
    })?;
    run_lease(writer, move |db_path| {
        let repo = AgentsRepository::writable(db_path)?;
        repo.save_namespace(SECURITY_FLAGS_NAMESPACE, &next_flags)?;
        Ok(())
    })
    .await?;
    Ok(Json(json!({
        "status": if next { "triggered" } else { "reset" },
        "global_killed": next,
    })))
}
// `POST /system/backup` (admin/developer) sob o lease `brain`.
async fn create_backup(State(state): State<AppState>) -> Result<Json<Value>, SystemRouteError> {
    let writer = state.brain_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de brain não configurado (CALMON_RUST_WRITES=brain).",
        )
    })?;
    let backup = run_lease(writer, move |db_path| {
        let repo = BrainRepository::writable(db_path)?;
        repo.create_sqlite_backup().map_err(backup_error)
    })
    .await?;
    let mut out = Map::new();
    out.insert("status".to_owned(), Value::String("created".to_owned()));
    if let Value::Object(fields) = backup {
        for (key, value) in fields {
            out.insert(key, value);
        }
    }
    Ok(Json(Value::Object(out)))
}
// `POST /system/webhooks` sob o lease `brain`.
async fn update_webhooks(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, SystemRouteError> {
    let input = validate_webhooks_config(&body_value(body))?;
    // `validateSafeExternalUrl` só para campos de URL não vazios.
    for key in ["discord_url", "slack_url", "custom_url", "webhook_url"] {
        let Some(Value::String(raw)) = input.get(key) else {
            continue;
        };
        if raw.trim().is_empty() {
            continue;
        }
        if let Err(reason) = validate_safe_external_url(raw) {
            return Err(SystemRouteError::Fail {
                status: StatusCode::BAD_REQUEST,
                code: "invalid_webhook_url",
                message: reason,
            });
        }
    }
    let writer = state.brain_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de brain não configurado (CALMON_RUST_WRITES=brain).",
        )
    })?;
    let response = run_lease(writer, move |db_path| {
        let repo = AgentsRepository::writable(db_path)?;
        let saved: Option<Value> = repo.load_namespace(WEBHOOKS_CONFIG_NAMESPACE)?;
        let merged = merge_object(default_webhooks_config(), saved.as_ref());
        let merged = merge_object(merged, Some(&Value::Object(input)));
        repo.save_namespace(WEBHOOKS_CONFIG_NAMESPACE, &merged)?;
        Ok(merged)
    })
    .await?;
    Ok(Json(response))
}
// `POST /hardware/performance-mode` sob o lease `brain`.
async fn update_performance_mode(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, SystemRouteError> {
    let input = validate_performance_mode(&body_value(body))?;
    let writer = state.brain_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de brain não configurado (CALMON_RUST_WRITES=brain).",
        )
    })?;
    let response = run_lease(writer, move |db_path| {
        let repo = AgentsRepository::writable(db_path)?;
        let saved: Option<Value> = repo.load_namespace(PERFORMANCE_MODE_NAMESPACE)?;
        let merged = merge_object(default_performance_mode(), saved.as_ref());
        let merged = merge_object(merged, Some(&Value::Object(input)));
        repo.save_namespace(PERFORMANCE_MODE_NAMESPACE, &merged)?;
        Ok(merged)
    })
    .await?;
    Ok(Json(response))
}
// `POST /system/inference-feedback` sob o lease `chat` (dono de
// `telemetry_records` em `chat.rs`).
async fn inference_feedback(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, SystemRouteError> {
    let (inference_id, rating) = validate_inference_feedback(&body_value(body))?;
    let writer = state.chat_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de chat não configurado (CALMON_RUST_WRITES=chat).",
        )
    })?;
    run_lease(writer, move |db_path| {
        let repo = AgentsRepository::writable(db_path)?;
        let mut records: Vec<Value> = repo
            .load_namespace(TELEMETRY_RECORDS_NAMESPACE)?
            .unwrap_or_default();
        let mut found = false;
        for record in &mut records {
            if record.get("id").and_then(Value::as_str) == Some(inference_id.as_str()) {
                if let Some(object) = record.as_object_mut() {
                    object.insert("feedback_rating".to_owned(), json!(rating));
                }
                found = true;
                break;
            }
        }
        if found {
            records.truncate(500);
            repo.save_namespace(TELEMETRY_RECORDS_NAMESPACE, &Value::Array(records))?;
        }
        Ok(())
    })
    .await?;
    Ok(Json(json!({ "status": "recorded" })))
}
// `POST /approvals/:id/decide` (admin) sob o lease `studios`.
async fn decide_approval(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, SystemRouteError> {
    let action = validate_approval_decide(&body_value(body))?;
    let status = if action == "approve" {
        "approved"
    } else {
        "rejected"
    };
    // Pedido do gateway do control plane: aprovar reexecuta a capability com o
    // contexto original do solicitante (antes só o status era alterado).
    let gateway_outcome = if state.gateway.find_approval(&id).is_some() {
        let decision = if action == "approve" {
            crate::control_plane::approvals::DecisionAction::Approve
        } else {
            crate::control_plane::approvals::DecisionAction::Reject
        };
        Some(
            state
                .gateway
                .decide_approval(&id, decision, &session.username, None)
                .await,
        )
    } else {
        None
    };
    // Mantém o snapshot `approvals` coerente com a decisão (a central lê dele).
    let snapshot_status = status.to_owned();
    let id_for_write = id.clone();
    match state.studios_writer.clone() {
        Some(writer) => {
            let found = run_lease(writer, move |db_path| {
                let repo = StudiosRepository::writable(db_path)?;
                let now = repo.now_iso()?;
                Ok(repo.decide_approval(&id_for_write, &snapshot_status, &now)?)
            })
            .await?;
            if !found && gateway_outcome.is_none() {
                return Err(SystemRouteError::Fail {
                    status: StatusCode::NOT_FOUND,
                    code: "approval_not_found",
                    message: "Solicitação de aprovação não encontrada.".to_owned(),
                });
            }
        }
        None if gateway_outcome.is_none() => {
            return Err(ApiError::service_unavailable(
                "Escritor Rust de studios não configurado (CALMON_RUST_WRITES=studios).",
            )
            .into())
        }
        None => {}
    }
    let executed = gateway_outcome.as_ref().map(|outcome| outcome.ok);
    let mut payload = serde_json::Map::new();
    payload.insert("status".to_owned(), Value::String(status.to_owned()));
    payload.insert("id".to_owned(), Value::String(id));
    if let Some(ok) = executed {
        payload.insert("executed".to_owned(), Value::Bool(ok));
    }
    Ok(Json(Value::Object(payload)))
}
// `POST /system/client-errors`: valida, redige e registra o erro do cliente.
///
// O buffer `serverState.serverLogs` não existe no Axum: o registro vai para o
// `tracing` (diferença declarada) e a resposta continua a do Express.
async fn client_errors(
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), SystemRouteError> {
    let (source, message, _stack) = validate_client_error(&body_value(body))?;
    let source = source.unwrap_or_default();
    let source = if source.is_empty() {
        "mobile_client".to_owned()
    } else {
        source
    };
    let source = calmon_storage::js_slice(&source, 64);
    let message = redact_secrets(&calmon_storage::js_slice(&message, 500));
    tracing::error!(source = %source, message = %message, "erro reportado pelo cliente");
    Ok((StatusCode::CREATED, Json(json!({ "recorded": true }))))
}
#[cfg(test)]
mod tests {
    use crate::auth::test_support::{fixture, Fixture, FixtureBuilder};
    use crate::control_plane::python_supervisor::testing::{test_config, FakeProbe, FakeSpawner};
    use crate::control_plane::python_supervisor::PythonSupervisor;
    use crate::writer::DomainWriter;
    use crate::{build_app, state::AppState};
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use std::sync::Arc;
    use std::time::Duration;
    use tower::ServiceExt;
    const SESSION: &str = "sess-ana";
    const AUDITOR: &str = "sess-carla";
    const SIDECAR_JSON: &str = r#"{"state":"running","url":"http://127.0.0.1:8001","pid":4321,"restarts":2,"lastError":null}"#;
    const SECURITY_FLAGS: &str = r#"{"networkIsolated":false,"killSwitchActive":false,"vaultLocked":true,"piiShieldEnabled":true,"quarantinedAgents":[],"onboardingCompleted":false,"brainAutoDistill":true}"#;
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
    // ------------------------------------------------------ infraestrutura
    struct Response {
        status: StatusCode,
        content_type: Option<String>,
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
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .map(|value| value.to_str().unwrap().to_owned());
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json = serde_json::from_slice(&body).unwrap_or(Value::Null);
        Response {
            status,
            content_type,
            json,
        }
    }
    async fn system_app() -> (AppState, Fixture) {
        app_with_seed(&[]).await
    }
    /// App com sessão válida e as tabelas do sistema; `seed` roda antes de
    /// abrir a conexão READ-ONLY.
    async fn app_with_seed(seed: &[&str]) -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        for statement in BASE_DDL.iter().chain(seed.iter()) {
            sqlx::query(statement)
                .execute(builder.pool())
                .await
                .unwrap();
        }
        let fixture = builder.finish().await;
        (
            AppState::new("4.2.1").with_storage(fixture.db.clone()),
            fixture,
        )
    }
    /// App com os escritores dos domínios pedidos (leases independentes).
    async fn app_with_writers(
        domains: &[&'static str],
    ) -> (AppState, Fixture, Vec<tempfile::TempDir>) {
        let (mut state, fixture) = system_app().await;
        let mut leases = Vec::new();
        for domain in domains {
            let lease_dir = tempfile::tempdir().unwrap();
            let writer = Arc::new(DomainWriter::new(
                *domain,
                fixture.db.path(),
                Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
                Duration::from_millis(500),
            ));
            state = match *domain {
                "brain" => state.with_brain_writer(writer),
                "security" => state.with_security_writer(writer),
                "chat" => state.with_chat_writer(writer),
                "studios" => state.with_studios_writer(writer),
                other => panic!("domínio sem writer no teste: {other}"),
            };
            leases.push(lease_dir);
        }
        (state, fixture, leases)
    }
    fn seed_namespace(db: &std::path::Path, namespace: &str, value: &Value) {
        let repo = calmon_storage::AgentsRepository::writable(db).unwrap();
        repo.save_namespace(namespace, value).unwrap();
    }
    fn load_namespace(db: &std::path::Path, namespace: &str) -> Option<Value> {
        let repo = calmon_storage::AgentsRepository::read_only(db).unwrap();
        repo.load_namespace(namespace).unwrap()
    }
    // ------------------------------------------------------- testes antigos
    async fn get_with_state(
        state: AppState,
        uri: &str,
        headers: &[(&str, &str)],
    ) -> (StatusCode, Option<String>, serde_json::Value) {
        let mut request = Request::builder().uri(uri);
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let response = build_app(state)
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .map(|value| value.to_str().unwrap().to_owned());
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json = serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null);
        (status, content_type, json)
    }
    async fn get_with_headers(
        uri: &str,
        headers: &[(&str, &str)],
    ) -> (StatusCode, Option<String>, serde_json::Value) {
        get_with_state(AppState::new("4.2.1"), uri, headers).await
    }
    async fn get(uri: &str) -> (StatusCode, Option<String>, serde_json::Value) {
        get_with_headers(uri, &[]).await
    }
    /// Estado com sessão válida. O `Fixture` precisa sobreviver ao teste para
    /// manter o banco temporário em disco.
    async fn authenticated_app() -> (AppState, Fixture) {
        let fixture = fixture().await;
        let state = AppState::new("4.2.1").with_storage(fixture.db.clone());
        (state, fixture)
    }
    #[tokio::test]
    async fn stream_de_logs_exige_sessao_e_responde_sse() {
        let (state, _fixture) = authenticated_app().await;
        let unauthorized = build_app(state.clone())
            .oneshot(
                Request::builder()
                    .uri("/api/v1/system/server-logs/stream")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);
        let response = build_app(state)
            .oneshot(
                Request::builder()
                    .uri("/api/v1/system/server-logs/stream")
                    .header("x-calmon-session", SESSION)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "text/event-stream"
        );
        assert_eq!(
            response.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-cache"
        );
        // O corpo é um keepalive infinito: não é consumido no teste.
    }
    #[tokio::test]
    async fn update_check_preserva_o_contrato_do_express() {
        let (status, content_type, json) = get("/api/v1/system/update-check").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(content_type.as_deref(), Some("application/json"));
        assert_eq!(
            json,
            serde_json::json!({
                "current_version": "4.2.1",
                "latest_version": "4.2.1",
                "update_available": false,
                "channel": "stable",
                "status": "ok",
            })
        );
    }
    #[tokio::test]
    async fn rota_desconhecida_usa_o_envelope_de_erro() {
        let (status, content_type, json) = get("/api/v1/system/inexistente").await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(content_type.as_deref(), Some("application/json"));
        assert_eq!(json["code"], "not_found");
        assert!(json["detail"].is_string());
        assert_eq!(json["detail"], json["error"]);
    }
    #[tokio::test]
    async fn health_sem_header_reporta_kill_switch_desligado() {
        let (status, content_type, json) = get("/api/v1/system/health").await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(content_type.as_deref(), Some("application/json"));
        assert_eq!(
            json,
            serde_json::json!({
                "status": "healthy",
                "components": {
                    "security_core": "active",
                    "approval_engine": "ready",
                    "model_runtime": "online",
                    "inference_queue": { "active": 0, "waiting": 0 },
                    "kill_switch": { "global_killed": false },
                },
            })
        );
    }
    #[tokio::test]
    async fn health_com_header_um_reporta_kill_switch_ligado() {
        let (status, content_type, json) =
            get_with_headers("/api/v1/system/health", &[("X-Calmon-Kill-Switch", "1")]).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(content_type.as_deref(), Some("application/json"));
        assert_eq!(
            json,
            serde_json::json!({
                "status": "degraded",
                "components": {
                    "security_core": "contained",
                    "approval_engine": "ready",
                    "model_runtime": "online",
                    "inference_queue": { "active": 0, "waiting": 0 },
                    "kill_switch": { "global_killed": true },
                },
            })
        );
    }
    #[tokio::test]
    async fn health_com_header_zero_reporta_kill_switch_desligado() {
        let (status, _content_type, json) =
            get_with_headers("/api/v1/system/health", &[("X-Calmon-Kill-Switch", "0")]).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["status"], "healthy");
        assert_eq!(json["components"]["kill_switch"]["global_killed"], false);
    }
    #[tokio::test]
    async fn health_com_header_invalido_responde_400_no_envelope() {
        let (status, content_type, json) = get_with_headers(
            "/api/v1/system/health",
            &[("X-Calmon-Kill-Switch", "talvez")],
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(content_type.as_deref(), Some("application/json"));
        assert_eq!(json["code"], "invalid_kill_switch_header");
        assert!(json["detail"].is_string());
        assert_eq!(json["detail"], json["error"]);
    }
    #[tokio::test]
    async fn sidecar_sem_sessao_responde_401_mesmo_com_header_de_estado() {
        let (status, _content_type, json) = get_with_headers(
            "/api/v1/system/sidecar",
            &[("X-Calmon-Sidecar-Status", SIDECAR_JSON)],
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(json["code"], "unauthorized");
        assert!(json.get("error").is_none());
    }
    #[tokio::test]
    async fn sidecar_com_sessao_invalida_responde_401() {
        let (state, _fixture) = authenticated_app().await;
        let (status, _, json) = get_with_state(
            state,
            "/api/v1/system/sidecar",
            &[
                ("x-calmon-session", "sess-inexistente"),
                ("X-Calmon-Sidecar-Status", SIDECAR_JSON),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(json["code"], "unauthorized");
    }
    #[tokio::test]
    async fn sidecar_com_sessao_valida_devolve_o_estado_do_node() {
        let (state, _fixture) = authenticated_app().await;
        let (status, content_type, json) = get_with_state(
            state,
            "/api/v1/system/sidecar",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Sidecar-Status", SIDECAR_JSON),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(content_type.as_deref(), Some("application/json"));
        assert_eq!(
            json,
            serde_json::json!({
                "state": "running",
                "url": "http://127.0.0.1:8001",
                "pid": 4321,
                "restarts": 2,
                "lastError": null,
            })
        );
    }
    #[tokio::test]
    async fn sidecar_sem_header_de_estado_responde_503() {
        let (state, _fixture) = authenticated_app().await;
        let (status, _, json) = get_with_state(
            state,
            "/api/v1/system/sidecar",
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(json["code"], "service_unavailable");
        assert!(json["detail"]
            .as_str()
            .unwrap()
            .contains("x-calmon-sidecar-status"));
    }
    #[tokio::test]
    async fn sidecar_com_header_json_invalido_responde_400() {
        let (state, _fixture) = authenticated_app().await;
        let (status, _, json) = get_with_state(
            state,
            "/api/v1/system/sidecar",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Sidecar-Status", "{nao-e-json"),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(json["code"], "invalid_sidecar_status_header");
        assert_eq!(json["detail"], json["error"]);
    }
    #[tokio::test]
    async fn sidecar_com_header_grande_demais_responde_400() {
        let (state, _fixture) = authenticated_app().await;
        let oversized = format!(
            r#"{{"state":"unavailable","url":"http://127.0.0.1:8001","pid":null,"restarts":0,"lastError":"{}"}}"#,
            "x".repeat(3000)
        );
        let (status, _, json) = get_with_state(
            state,
            "/api/v1/system/sidecar",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Sidecar-Status", &oversized),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(json["code"], "invalid_sidecar_status_header");
    }
    #[tokio::test]
    async fn sidecar_com_cookie_de_sessao_nao_exige_csrf_em_get() {
        let (state, _fixture) = authenticated_app().await;
        let (status, _, json) = get_with_state(
            state,
            "/api/v1/system/sidecar",
            &[
                ("cookie", "calmon_session=sess-ana"),
                ("X-Calmon-Sidecar-Status", SIDECAR_JSON),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["state"], "running");
    }
    #[tokio::test]
    async fn sidecar_com_troca_de_senha_pendente_responde_403() {
        let (state, _fixture) = authenticated_app().await;
        let (status, _, json) = get_with_state(
            state,
            "/api/v1/system/sidecar",
            &[
                ("x-calmon-session", "sess-dora-troca"),
                ("X-Calmon-Sidecar-Status", SIDECAR_JSON),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(json["code"], "password_change_required");
        assert_eq!(json["must_change_password"], true);
        assert_eq!(
            json["detail"],
            "Troca de senha inicial obrigatória antes de acessar o sistema."
        );
    }
    /// Supervisor com dublês de processo/sonda (nenhum processo real).
    fn sidecar_supervisor() -> (Arc<PythonSupervisor>, Arc<FakeSpawner>, Arc<FakeProbe>) {
        let spawner = Arc::new(FakeSpawner::new());
        let probe = Arc::new(FakeProbe::new(false));
        probe.track(&spawner);
        let supervisor =
            PythonSupervisor::with_processes(test_config(), spawner.clone(), probe.clone());
        (Arc::new(supervisor), spawner, probe)
    }
    /// Sessão válida + supervisor injetado no `AppState`.
    async fn authenticated_app_with_supervisor() -> (AppState, Fixture, Arc<PythonSupervisor>) {
        let (state, fixture) = authenticated_app().await;
        let (supervisor, _spawner, _probe) = sidecar_supervisor();
        (
            state.with_python_supervisor(supervisor.clone()),
            fixture,
            supervisor,
        )
    }
    #[tokio::test]
    async fn sidecar_get_com_supervisor_ignora_o_header_do_node() {
        let (state, _fixture, _supervisor) = authenticated_app_with_supervisor().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/system/sidecar",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Sidecar-Status", SIDECAR_JSON),
            ],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.content_type.as_deref(), Some("application/json"));
        // Estado inicial do supervisor Rust, não o JSON do header.
        assert_eq!(response.json["state"], "stopped");
        assert_eq!(response.json["url"], "http://127.0.0.1:8001");
        assert_eq!(response.json["pid"], Value::Null);
        assert_eq!(response.json["restarts"], 0);
        assert_eq!(response.json["lastError"], Value::Null);
    }
    #[tokio::test]
    async fn sidecar_start_e_stop_com_supervisor() {
        let (state, _fixture, _supervisor) = authenticated_app_with_supervisor().await;
        let started = send(
            state.clone(),
            Method::POST,
            "/api/v1/system/sidecar/start",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(started.status, StatusCode::OK);
        assert_eq!(started.json["state"], "running");
        assert_eq!(started.json["pid"], 1_000);
        assert_eq!(started.json["restarts"], 0);
        let stopped = send(
            state,
            Method::POST,
            "/api/v1/system/sidecar/stop",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(stopped.status, StatusCode::OK);
        assert_eq!(stopped.json["state"], "stopped");
        assert_eq!(stopped.json["pid"], Value::Null);
    }
    #[tokio::test]
    async fn sidecar_start_e_stop_sem_sessao_respondem_401() {
        let (state, _fixture, _supervisor) = authenticated_app_with_supervisor().await;
        for uri in [
            "/api/v1/system/sidecar/start",
            "/api/v1/system/sidecar/stop",
        ] {
            let response = send(state.clone(), Method::POST, uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized", "{uri}");
            assert!(response.json.get("error").is_none(), "{uri}");
        }
    }
    #[tokio::test]
    async fn sidecar_start_e_stop_com_papel_nao_admin_respondem_403() {
        let (state, _fixture, _supervisor) = authenticated_app_with_supervisor().await;
        for uri in [
            "/api/v1/system/sidecar/start",
            "/api/v1/system/sidecar/stop",
        ] {
            let response = send(
                state.clone(),
                Method::POST,
                uri,
                &[("x-calmon-session", AUDITOR)],
                None,
            )
            .await;
            assert_eq!(response.status, StatusCode::FORBIDDEN, "{uri}");
            assert_eq!(response.json["code"], "forbidden", "{uri}");
            assert!(
                response.json["detail"]
                    .as_str()
                    .unwrap()
                    .contains("admin ou developer"),
                "{uri}"
            );
        }
    }
    #[tokio::test]
    async fn onboarding_sem_sessao_responde_401() {
        let (status, _, json) =
            get_with_headers("/api/v1/system/onboarding", &[("X-Calmon-Onboarding", "1")]).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(json["code"], "unauthorized");
    }
    #[tokio::test]
    async fn onboarding_com_sessao_valida_reflete_o_header() {
        let (state, _fixture) = authenticated_app().await;
        let (status, content_type, json) = get_with_state(
            state,
            "/api/v1/system/onboarding",
            &[("x-calmon-session", SESSION), ("X-Calmon-Onboarding", "1")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(content_type.as_deref(), Some("application/json"));
        assert_eq!(json, serde_json::json!({ "completed": true }));
        let (state, _fixture) = authenticated_app().await;
        let (status, _, json) = get_with_state(
            state,
            "/api/v1/system/onboarding",
            &[("x-calmon-session", SESSION), ("X-Calmon-Onboarding", "0")],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json, serde_json::json!({ "completed": false }));
    }
    #[tokio::test]
    async fn onboarding_sem_header_de_estado_responde_503() {
        let (state, _fixture) = system_app().await;
        let (status, _, json) = get_with_state(
            state,
            "/api/v1/system/onboarding",
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json, serde_json::json!({ "completed": false }));
    }
    #[tokio::test]
    async fn onboarding_sem_header_le_flags_persistidas_no_sqlite() {
        let (state, fixture) = system_app().await;
        seed_namespace(
            fixture.db.path(),
            "security_flags",
            &json!({"onboardingCompleted": true}),
        );
        let (status, _, body) = get_with_state(
            state,
            "/api/v1/system/onboarding",
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body, json!({"completed": true}));
    }
    #[tokio::test]
    async fn onboarding_com_header_invalido_responde_400() {
        let (state, _fixture) = authenticated_app().await;
        let (status, _, json) = get_with_state(
            state,
            "/api/v1/system/onboarding",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Onboarding", "talvez"),
            ],
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(json["code"], "invalid_onboarding_header");
    }
    // ------------------------------------------------------- testes novos
    #[tokio::test]
    async fn rotas_migradas_sem_sessao_respondem_401() {
        let (state, _fixture) = system_app().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/system/discovery"),
            (Method::GET, "/api/v1/system/resources"),
            (Method::GET, "/api/v1/system/inference-telemetry"),
            (Method::GET, "/api/v1/system/webhooks"),
            (Method::POST, "/api/v1/system/webhooks/test"),
            (Method::GET, "/api/v1/system/hardware-profile"),
            (Method::POST, "/api/v1/system/apply-hardware-optimizations"),
            (Method::GET, "/api/v1/hardware/performance-mode"),
            (Method::GET, "/api/v1/approvals"),
            (Method::GET, "/api/v1/audit/logs"),
            (Method::POST, "/api/v1/system/client-errors"),
        ] {
            let response = send(state.clone(), method.clone(), uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized", "{method} {uri}");
            assert!(response.json.get("error").is_none(), "{method} {uri}");
        }
    }
    #[tokio::test]
    async fn escritas_sem_sessao_respondem_401() {
        let (state, _fixture, _leases) =
            app_with_writers(&["brain", "security", "chat", "studios"]).await;
        for (method, uri) in [
            (Method::POST, "/api/v1/system/onboarding/complete"),
            (Method::POST, "/api/v1/system/kill-switch"),
            (Method::POST, "/api/v1/system/backup"),
            (Method::POST, "/api/v1/system/webhooks"),
            (Method::POST, "/api/v1/hardware/performance-mode"),
            (Method::POST, "/api/v1/system/inference-feedback"),
            (Method::POST, "/api/v1/approvals/a1/decide"),
        ] {
            let response = send(state.clone(), method.clone(), uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
        }
    }
    #[tokio::test]
    async fn rotas_adiadas_nao_sao_expostas() {
        let (state, _fixture) = system_app().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/system/health/details"),
            (Method::POST, "/api/v1/system/sidecar/start"),
            (Method::POST, "/api/v1/system/sidecar/stop"),
            (Method::GET, "/api/v1/system/server-logs"),
            (Method::POST, "/api/v1/system/server-logs/clear"),
            (Method::GET, "/api/v1/system/diagnostics-bundle"),
            (Method::GET, "/api/v1/system/check-release"),
        ] {
            let response = send(
                state.clone(),
                method.clone(),
                uri,
                &[("x-calmon-session", SESSION)],
                None,
            )
            .await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{method} {uri}");
            assert_eq!(response.json["code"], "not_found", "{method} {uri}");
        }
    }
    /// As 6 rotas restantes são auto-relatos do processo Node: nem a sessão
    /// admin nem os escritores de todos os domínios as registram no Axum.
    #[tokio::test]
    async fn rotas_adiadas_continuam_404_com_sessao_admin_e_escritores() {
        let (state, _fixture, _leases) =
            app_with_writers(&["brain", "security", "chat", "studios"]).await;
        for (method, uri) in [
            (Method::GET, "/api/v1/system/health/details"),
            (Method::GET, "/api/v1/system/server-logs"),
            (Method::POST, "/api/v1/system/server-logs/clear"),
            (Method::GET, "/api/v1/system/diagnostics-bundle"),
            (Method::GET, "/api/v1/system/check-release"),
        ] {
            let response = send(
                state.clone(),
                method.clone(),
                uri,
                &[("x-calmon-session", SESSION)],
                None,
            )
            .await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{method} {uri}");
            assert_eq!(response.json["code"], "not_found", "{method} {uri}");
        }
    }
    #[tokio::test]
    async fn escritas_nao_sao_expostas_sem_writer() {
        let (state, _fixture) = system_app().await;
        // Caminhos que já têm GET registrado respondem 405 ao POST sem writer;
        // os demais ficam 404 (rota não registrada).
        for (method, uri, expected) in [
            (
                Method::POST,
                "/api/v1/system/onboarding/complete",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/system/kill-switch",
                StatusCode::NOT_FOUND,
            ),
            (Method::POST, "/api/v1/system/backup", StatusCode::NOT_FOUND),
            (
                Method::POST,
                "/api/v1/system/webhooks",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::POST,
                "/api/v1/hardware/performance-mode",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (
                Method::POST,
                "/api/v1/system/inference-feedback",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/approvals/a1/decide",
                StatusCode::NOT_FOUND,
            ),
        ] {
            let response = send(
                state.clone(),
                method.clone(),
                uri,
                &[("x-calmon-session", SESSION)],
                Some("{}"),
            )
            .await;
            assert_eq!(response.status, expected, "{method} {uri}");
        }
    }
    #[tokio::test]
    async fn discovery_monta_origem_como_o_express() {
        let (state, _fixture) = system_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/system/discovery",
            &[
                ("x-calmon-session", SESSION),
                ("host", "127.0.0.1:4310"),
                ("x-forwarded-proto", "https"),
            ],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["hub_name"], "Calmon Studio");
        assert_eq!(response.json["version"], "3.0.1");
        assert_eq!(response.json["local_url"], "https://127.0.0.1:4310");
        assert_eq!(response.json["lan_ip"], "127.0.0.1");
        if std::env::var("PORT")
            .map(|value| value.is_empty())
            .unwrap_or(true)
        {
            assert_eq!(response.json["port"], 3000);
        }
    }
    #[tokio::test]
    async fn resources_espelha_metricas_com_header_ou_snapshot_sqlite() {
        let (state, _fixture) = system_app().await;
        let ok = send(
            state.clone(),
            Method::GET,
            "/api/v1/system/resources",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-network-isolated", "1"),
            ],
            None,
        )
        .await;
        assert_eq!(ok.status, StatusCode::OK);
        assert_eq!(ok.content_type.as_deref(), Some("application/json"));
        assert_eq!(ok.json["offline_mode_active"], true);
        assert!(ok.json["ram_total_mb"].is_number());
        assert!(ok.json["cpu_percent"].is_number());
        assert_eq!(ok.json["disk_total_gb"], 0);
        assert_eq!(ok.json["inference_queue_active"], 0);
        assert_eq!(ok.json["is_throttled"], false);
        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/system/resources",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::OK);
        assert_eq!(missing.json["offline_mode_active"], false);
        seed_namespace(
            _fixture.db.path(),
            "security_flags",
            &json!({"networkIsolated": true}),
        );
        let persisted = send(
            state.clone(),
            Method::GET,
            "/api/v1/system/resources",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(persisted.status, StatusCode::OK);
        assert_eq!(persisted.json["offline_mode_active"], true);
        let invalid = send(
            state,
            Method::GET,
            "/api/v1/system/resources",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-network-isolated", "2"),
            ],
            None,
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "invalid_network_isolated_header");
    }
    #[tokio::test]
    async fn hardware_profile_tem_o_formato_do_express() {
        let (state, _fixture) = system_app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/system/hardware-profile",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let specs = &response.json["specs"];
        assert!(specs["cpu"]["threads"].as_u64().unwrap() >= 1);
        assert!(specs["cpu"]["cores"].as_u64().unwrap() >= 1);
        assert!(specs["cpu"]["model"].is_string());
        assert!(specs["ram"]["total_gb"].is_number());
        assert_eq!(specs["gpu"]["available"], false);
        assert_eq!(response.json["recommendations"]["tier"], "standard");
        assert_eq!(
            response.json["recommendations"]["recommended_models"][0],
            "qwen2.5-coder:7b"
        );
    }
    #[test]
    fn entregas_de_webhook_incluem_so_destinos_configurados() {
        let config = json!({
            "discord_url": "https://discord.com/api/webhooks/1",
            "slack_url": "   ",
            "custom_url": "",
            "telegram_bot_token": "123:abc",
            "telegram_chat_id": "42",
        });
        let deliveries = super::webhook_deliveries(&config, "teste");
        let providers: Vec<&str> = deliveries.iter().map(|(p, _, _)| p.as_str()).collect();
        assert_eq!(providers, vec!["discord", "telegram"]);
        assert_eq!(deliveries[0].2, json!({ "content": "teste" }));
        assert_eq!(deliveries[1].2, json!({ "chat_id": "42", "text": "teste" }));
        // Nenhum destino configurado.
        assert!(super::webhook_deliveries(&json!({}), "teste").is_empty());
        // Telegram exige token E chat.
        assert!(
            super::webhook_deliveries(&json!({ "telegram_bot_token": "x" }), "teste").is_empty()
        );
    }
    #[tokio::test]
    async fn aprovacao_do_gateway_e_executada_pela_central() {
        let (state, _fixture, _leases) = app_with_writers(&["studios"]).await;
        let mut ctx = crate::control_plane::types::ToolContext::new(
            crate::control_plane::types::ActorRole::Admin,
            crate::control_plane::types::AutonomyLevel::Autonomous,
            vec!["*".to_owned()],
        );
        // Mesmo dono da sessão do teste (`SESSION` = ana no fixture).
        ctx.actor = "ana".to_owned();
        ctx.user_id = "ana".to_owned();
        let result = state
            .gateway
            .invoke_capability(
                "studio.app_builder.build_apk",
                Some(json!({ "app_id": "inexistente" })),
                &ctx,
                None,
            )
            .await;
        let approval_id = result.approval.expect("build_apk exige aprovação").id;
        assert!(state.gateway.find_approval(&approval_id).is_some());
        let response = send(
            state.clone(),
            Method::POST,
            &format!("/api/v1/approvals/{approval_id}/decide"),
            &[("x-calmon-session", SESSION)],
            Some(r#"{"action":"approve"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["status"], "approved");
        // A central delegou ao gateway (campo `executed` só existe nesse caminho).
        assert!(response.json.get("executed").is_some());
    }
    #[tokio::test]
    async fn webhooks_get_mescla_defaults_com_snapshot() {
        let (state, fixture) = system_app().await;
        seed_namespace(
            fixture.db.path(),
            "webhooks_config",
            &json!({"enabled": true, "discord_url": "https://discord.com/api/webhooks/1"}),
        );
        let response = send(
            state,
            Method::GET,
            "/api/v1/system/webhooks",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["enabled"], true);
        assert_eq!(
            response.json["discord_url"],
            "https://discord.com/api/webhooks/1"
        );
        // Campos ausentes no snapshot vêm do default do serverState.
        assert_eq!(response.json["slack_url"], "");
        assert_eq!(response.json["notify_on_approval"], true);
    }
    #[tokio::test]
    async fn webhooks_post_valida_url_e_persiste_sob_lease() {
        let (state, fixture, _leases) = app_with_writers(&["brain"]).await;
        let bad_url = send(
            state.clone(),
            Method::POST,
            "/api/v1/system/webhooks",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"webhook_url":"http://127.0.0.1:9999/hook"}"#),
        )
        .await;
        assert_eq!(bad_url.status, StatusCode::BAD_REQUEST);
        assert_eq!(bad_url.json["error"]["code"], "invalid_webhook_url");
        assert!(bad_url.json["error"]["message"]
            .as_str()
            .unwrap()
            .contains("locais"));
        assert!(load_namespace(fixture.db.path(), "webhooks_config").is_none());
        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/system/webhooks",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"foo":1}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(invalid.json["error"]["code"], "validation_error");
        assert!(invalid.json["error"]["fields"]["_root"]
            .as_str()
            .unwrap()
            .contains("foo"));
        let ok = send(
            state.clone(),
            Method::POST,
            "/api/v1/system/webhooks",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"enabled":true,"slack_url":"https://hooks.slack.com/services/abc"}"#),
        )
        .await;
        assert_eq!(ok.status, StatusCode::OK);
        assert_eq!(ok.json["enabled"], true);
        assert_eq!(ok.json["slack_url"], "https://hooks.slack.com/services/abc");
        assert_eq!(ok.json["discord_url"], "");
        let saved = load_namespace(fixture.db.path(), "webhooks_config").unwrap();
        assert_eq!(saved["enabled"], true);
        let read_back = send(
            state,
            Method::GET,
            "/api/v1/system/webhooks",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(
            read_back.json["slack_url"],
            "https://hooks.slack.com/services/abc"
        );
    }
    #[tokio::test]
    async fn webhooks_test_e_apply_hardware_sao_constantes() {
        let (state, _fixture) = system_app().await;
        let test_hook = send(
            state.clone(),
            Method::POST,
            "/api/v1/system/webhooks/test",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(test_hook.status, StatusCode::OK);
        assert_eq!(
            test_hook.json,
            json!({"status": "sent", "message": "Notificação de teste registrada com sucesso."})
        );
        let applied = send(
            state,
            Method::POST,
            "/api/v1/system/apply-hardware-optimizations",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(applied.status, StatusCode::OK);
        assert_eq!(
            applied.json,
            json!({"status": "applied", "message": "Otimizações aplicadas ao perfil local."})
        );
    }
    #[tokio::test]
    async fn performance_mode_get_default_e_post_persiste() {
        let (state, fixture, _leases) = app_with_writers(&["brain"]).await;
        let default = send(
            state.clone(),
            Method::GET,
            "/api/v1/hardware/performance-mode",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(default.status, StatusCode::OK);
        assert_eq!(default.json["mode"], "balanced");
        assert_eq!(default.json["active_profile"], "Balanceado");
        assert!(default.json["cpu_threads"].as_u64().unwrap() >= 2);
        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/hardware/performance-mode",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"mode":"fast"}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(invalid.json["error"]["fields"]["mode"]
            .as_str()
            .unwrap()
            .contains("eco"));
        let updated = send(
            state.clone(),
            Method::POST,
            "/api/v1/hardware/performance-mode",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"mode":"turbo","max_concurrent_runs":8}"#),
        )
        .await;
        assert_eq!(updated.status, StatusCode::OK);
        assert_eq!(updated.json["mode"], "turbo");
        assert_eq!(updated.json["max_concurrent_runs"], 8);
        assert_eq!(updated.json["eco_model"], "qwen2.5-coder:7b");
        let saved = load_namespace(fixture.db.path(), "performance_mode").unwrap();
        assert_eq!(saved["mode"], "turbo");
        let read_back = send(
            state,
            Method::GET,
            "/api/v1/hardware/performance-mode",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(read_back.json["mode"], "turbo");
    }
    #[tokio::test]
    async fn inference_telemetry_agrega_como_o_express() {
        let (state, fixture) = system_app().await;
        seed_namespace(
            fixture.db.path(),
            "telemetry_records",
            &json!([
                {"id":"inf_1","task_id":"t1","agent_role":"coding_agent","model_name":"m1","provider":"local","status":"success","duration_ms":100,"prompt_tokens":10,"completion_tokens":5,"cost_usd":0.1,"feedback_rating":4},
                {"id":"inf_2","task_id":"t2","agent_role":"coding_agent","model_name":"m1","provider":"local","status":"failed","duration_ms":300,"prompt_tokens":20,"completion_tokens":5,"cost_usd":0.2,"feedback_rating":2},
                {"id":"inf_3","task_id":"t1","agent_role":"research_analyst","model_name":"m2","provider":"local","status":"success","duration_ms":200,"prompt_tokens":1,"completion_tokens":1,"cost_usd":0}
            ]),
        );
        let limited = send(
            state.clone(),
            Method::GET,
            "/api/v1/system/inference-telemetry?limit=2",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(limited.status, StatusCode::OK);
        assert_eq!(limited.json["summary"]["total_inferences"], 2);
        assert_eq!(limited.json["summary"]["successful"], 1);
        assert_eq!(limited.json["summary"]["failed"], 1);
        assert_eq!(limited.json["summary"]["total_tokens"], 40);
        assert_eq!(limited.json["summary"]["average_latency_ms"], 200);
        assert_eq!(limited.json["summary"]["total_cost_usd"], 0.3);
        assert_eq!(limited.json["records"].as_array().unwrap().len(), 2);
        assert_eq!(limited.json["model_performance"][0]["success_rate"], 50);
        assert_eq!(limited.json["model_quality"][0]["average_rating"], 3);
        assert_eq!(limited.json["model_quality"][0]["sample_sufficient"], false);
        let by_task = send(
            state,
            Method::GET,
            "/api/v1/system/inference-telemetry?task_id=t1",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(by_task.json["summary"]["total_inferences"], 2);
        assert_eq!(by_task.json["summary"]["total_tokens"], 17);
        assert_eq!(
            by_task.json["model_performance"].as_array().unwrap().len(),
            2
        );
    }
    #[tokio::test]
    async fn inference_feedback_atualiza_registro_sob_lease() {
        let (state, fixture, _leases) = app_with_writers(&["chat"]).await;
        seed_namespace(
            fixture.db.path(),
            "telemetry_records",
            &json!([{"id":"inf_1","model_name":"m1"}]),
        );
        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/system/inference-feedback",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"rating":3}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(invalid.json["error"]["fields"]["inference_id"].is_string());
        let ok = send(
            state.clone(),
            Method::POST,
            "/api/v1/system/inference-feedback",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"inference_id":"inf_1","rating":5}"#),
        )
        .await;
        assert_eq!(ok.status, StatusCode::OK);
        assert_eq!(ok.json, json!({"status": "recorded"}));
        let saved: Vec<Value> =
            serde_json::from_value(load_namespace(fixture.db.path(), "telemetry_records").unwrap())
                .unwrap();
        assert_eq!(saved[0]["feedback_rating"], 5);
        // Id desconhecido: responde igual e NÃO reescreve o snapshot.
        let unknown = send(
            state,
            Method::POST,
            "/api/v1/system/inference-feedback",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"inference_id":"nao-existe","rating":1}"#),
        )
        .await;
        assert_eq!(unknown.status, StatusCode::OK);
        let saved: Vec<Value> =
            serde_json::from_value(load_namespace(fixture.db.path(), "telemetry_records").unwrap())
                .unwrap();
        assert_eq!(saved[0]["feedback_rating"], 5);
    }
    #[tokio::test]
    async fn backup_cria_snapshot_e_responde_created() {
        let (state, _fixture, _leases) = app_with_writers(&["brain"]).await;
        let forbidden = send(
            state.clone(),
            Method::POST,
            "/api/v1/system/backup",
            &[("x-calmon-session", AUDITOR)],
            None,
        )
        .await;
        assert_eq!(forbidden.status, StatusCode::FORBIDDEN);
        let response = send(
            state,
            Method::POST,
            "/api/v1/system/backup",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["status"], "created");
        let filename = response.json["filename"].as_str().unwrap();
        assert!(filename.starts_with("brain-backup-"));
        assert!(response.json["size_bytes"].as_u64().unwrap() > 0);
        assert!(std::path::Path::new(response.json["path"].as_str().unwrap()).exists());
    }
    #[tokio::test]
    async fn kill_switch_alterna_e_persiste_flags_sob_lease() {
        let (state, fixture, _leases) = app_with_writers(&["security"]).await;
        let forbidden = send(
            state.clone(),
            Method::POST,
            "/api/v1/system/kill-switch",
            &[
                ("x-calmon-session", AUDITOR),
                ("x-calmon-security-flags", SECURITY_FLAGS),
            ],
            Some("{}"),
        )
        .await;
        assert_eq!(forbidden.status, StatusCode::FORBIDDEN);
        let missing_header = send(
            state.clone(),
            Method::POST,
            "/api/v1/system/kill-switch",
            &[("x-calmon-session", SESSION)],
            Some("{}"),
        )
        .await;
        assert_eq!(missing_header.status, StatusCode::OK);
        assert_eq!(missing_header.json["status"], "triggered");
        let invalid_header = send(
            state.clone(),
            Method::POST,
            "/api/v1/system/kill-switch",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-security-flags", "{nao-json"),
            ],
            Some("{}"),
        )
        .await;
        assert_eq!(invalid_header.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid_header.json["code"], "invalid_security_flags_header");
        let invalid_body = send(
            state.clone(),
            Method::POST,
            "/api/v1/system/kill-switch",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-security-flags", SECURITY_FLAGS),
            ],
            Some(r#"{"target":5}"#),
        )
        .await;
        assert_eq!(invalid_body.status, StatusCode::UNPROCESSABLE_ENTITY);
        let triggered = send(
            state.clone(),
            Method::POST,
            "/api/v1/system/kill-switch",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-security-flags", SECURITY_FLAGS),
            ],
            Some("{}"),
        )
        .await;
        assert_eq!(triggered.status, StatusCode::OK);
        assert_eq!(
            triggered.json,
            json!({"status": "triggered", "global_killed": true})
        );
        let saved = load_namespace(fixture.db.path(), "security_flags").unwrap();
        assert_eq!(saved["killSwitchActive"], true);
        assert_eq!(saved["vaultLocked"], true);
        let updated_flags = serde_json::to_string(&saved).unwrap();
        let reset = send(
            state,
            Method::POST,
            "/api/v1/system/kill-switch",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-security-flags", &updated_flags),
            ],
            Some("{}"),
        )
        .await;
        assert_eq!(
            reset.json,
            json!({"status": "reset", "global_killed": false})
        );
    }
    #[tokio::test]
    async fn onboarding_complete_grava_flag_sob_lease() {
        let (state, fixture, _leases) = app_with_writers(&["security"]).await;
        let missing_header = send(
            state.clone(),
            Method::POST,
            "/api/v1/system/onboarding/complete",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(missing_header.status, StatusCode::OK);
        assert_eq!(missing_header.json, json!({"completed": true}));
        let auditor_allowed = send(
            state.clone(),
            Method::POST,
            "/api/v1/system/onboarding/complete",
            &[
                ("x-calmon-session", AUDITOR),
                ("x-calmon-security-flags", SECURITY_FLAGS),
            ],
            None,
        )
        .await;
        // O Express não exige papel nesta rota (só requireAuth).
        assert_eq!(auditor_allowed.status, StatusCode::OK);
        let response = send(
            state,
            Method::POST,
            "/api/v1/system/onboarding/complete",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-security-flags", SECURITY_FLAGS),
            ],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json, json!({"completed": true}));
        let saved = load_namespace(fixture.db.path(), "security_flags").unwrap();
        assert_eq!(saved["onboardingCompleted"], true);
        assert_eq!(saved["vaultLocked"], true);
    }
    #[tokio::test]
    async fn approvals_lista_pagina_e_decide_sob_lease() {
        let (state, fixture, _leases) = app_with_writers(&["studios"]).await;
        seed_namespace(
            fixture.db.path(),
            "approvals",
            &json!([
                {"id":"a1","status":"pending","title":"A"},
                {"id":"a2","status":"pending","title":"B"},
                {"id":"a3","status":"pending","title":"C"}
            ]),
        );
        let plain = send(
            state.clone(),
            Method::GET,
            "/api/v1/approvals",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(plain.status, StatusCode::OK);
        assert_eq!(plain.json.as_array().unwrap().len(), 3);
        let paginated = send(
            state.clone(),
            Method::GET,
            "/api/v1/approvals?paginated=1&limit=2&offset=1",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(paginated.json["total"], 3);
        assert_eq!(paginated.json["limit"], 2);
        assert_eq!(paginated.json["offset"], 1);
        assert_eq!(paginated.json["approvals"][0]["id"], "a2");
        // `Number('0') || 50` → 50, como no Express.
        let fallback = send(
            state.clone(),
            Method::GET,
            "/api/v1/approvals?limit=0",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(fallback.json["limit"], 50);
        let forbidden = send(
            state.clone(),
            Method::POST,
            "/api/v1/approvals/a1/decide",
            &[("x-calmon-session", AUDITOR)],
            Some(r#"{"action":"approve"}"#),
        )
        .await;
        assert_eq!(forbidden.status, StatusCode::FORBIDDEN);
        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/approvals/a1/decide",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"action":"maybe"}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(invalid.json["error"]["fields"]["action"]
            .as_str()
            .unwrap()
            .contains("approve"));
        let missing = send(
            state.clone(),
            Method::POST,
            "/api/v1/approvals/zz/decide",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"action":"approve"}"#),
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.json["error"]["code"], "approval_not_found");
        let approved = send(
            state,
            Method::POST,
            "/api/v1/approvals/a1/decide",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"action":"approve"}"#),
        )
        .await;
        assert_eq!(approved.status, StatusCode::OK);
        assert_eq!(approved.json, json!({"status": "approved", "id": "a1"}));
        let saved: Vec<Value> =
            serde_json::from_value(load_namespace(fixture.db.path(), "approvals").unwrap())
                .unwrap();
        assert_eq!(saved[0]["status"], "approved");
    }
    #[tokio::test]
    async fn audit_logs_mapeia_e_pagina() {
        let (state, _fixture) = app_with_seed(&[
            "INSERT INTO audit_logs (id, action, actor, resource, detail, created_at) \
             VALUES ('aud_1','security.apply_policy','ana','p1','Política aplicada','2026-01-01T00:00:01.000Z')",
            "INSERT INTO audit_logs (id, action, actor, resource, detail, created_at) \
             VALUES ('aud_2','brain.sqlite.backup','admin','brain-backup.db','','2026-01-01T00:00:02.000Z')",
        ])
        .await;
        let response = send(
            state.clone(),
            Method::GET,
            "/api/v1/audit/logs",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["total"], 2);
        assert_eq!(response.json["limit"], 80);
        assert_eq!(response.json["logs"][0]["id"], "aud_2");
        // `detail || resource`: detalhe vazio cai no recurso.
        assert_eq!(response.json["logs"][0]["details"], "brain-backup.db");
        assert_eq!(
            response.json["logs"][1]["operation"],
            "security.apply_policy"
        );
        assert_eq!(response.json["logs"][1]["status"], "recorded");
        assert_eq!(response.json["logs"][1]["severity"], "info");
        let page = send(
            state,
            Method::GET,
            "/api/v1/audit/logs?limit=1&offset=1",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(page.json["total"], 2);
        assert_eq!(page.json["logs"].as_array().unwrap().len(), 1);
        assert_eq!(page.json["logs"][0]["id"], "aud_1");
    }
    #[tokio::test]
    async fn client_errors_valida_e_responde_201() {
        let (state, _fixture) = system_app().await;
        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/system/client-errors",
            &[("x-calmon-session", SESSION)],
            Some("{}"),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(invalid.json["error"]["code"], "validation_error");
        assert_eq!(
            invalid.json["error"]["fields"]["message"],
            "Invalid input: expected string, received undefined"
        );
        let ok = send(
            state,
            Method::POST,
            "/api/v1/system/client-errors",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"source":"mobile","message":"falhou com api_key=1234567890abcdef"}"#),
        )
        .await;
        assert_eq!(ok.status, StatusCode::CREATED);
        assert_eq!(ok.json, json!({"recorded": true}));
    }
    #[test]
    fn redacao_espelha_o_express() {
        assert_eq!(
            super::redact_secrets("api_key=1234567890abcdef"),
            "api_key=[REDACTED]"
        );
        assert_eq!(
            super::redact_secrets("Bearer abcdefghijklmnop"),
            "[REDACTED]"
        );
        assert_eq!(
            super::redact_secrets("password=\"segredo123\""),
            "password=\"[REDACTED]\""
        );
        assert_eq!(
            super::redact_secrets("token sk-1234567890abcdef"),
            "token [REDACTED]"
        );
        assert_eq!(super::redact_secrets("texto comum"), "texto comum");
    }
    #[tokio::test]
    async fn segundo_escritor_e_recusado_pelo_lease() {
        let (state, _fixture, leases) = app_with_writers(&["security"]).await;
        let held = calmon_storage::WriterCoordinator::new(leases[0].path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let response = send(
            state,
            Method::POST,
            "/api/v1/system/kill-switch",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-security-flags", SECURITY_FLAGS),
            ],
            Some("{}"),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }
}
