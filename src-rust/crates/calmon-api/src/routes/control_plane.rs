// Domínio `control-plane` (server/control-plane/controlPlaneRouter.ts) — Lote V.
// ## Enumeração das 41 rotas (todas com `requireAuth`)
// | # | Rota | Estado / motor | Situação |
// |---|---|---|---|
// | 1 | `GET /control-plane/health` | `killSwitchActive` + contagens estáticas | **migrada** |
// | 2 | `GET /control-plane/capabilities` | manifesto estático (filtros) | **migrada** |
// | 3 | `GET /control-plane/commands` | registro estático | **migrada** |
// | 4 | `GET /control-plane/commands/help` | registro estático | **migrada** |
// | 5 | `POST /control-plane/commands/resolve` | motor `matchCommands` | **migrada** |
// | 6 | `POST /control-plane/commands/execute` | executor de capabilities + aprovações | **migrada** |
// | 7 | `POST /control-plane/invoke` | executor de capabilities | **migrada** (gateway Rust) |
// | 8 | `GET /control-plane/undo` | ledger do gateway | **migrada** (gateway Rust) |
// | 9 | `POST /control-plane/undo/latest` | executa undo + auditoria | **migrada** (gateway Rust) |
// | 10 | `POST /control-plane/undo/:id` | executa undo | **migrada** (gateway Rust) |
// | 11 | `GET /control-plane/approvals` | aprovações do gateway | **migrada** (gateway Rust) |
// | 12 | `POST /control-plane/approvals/:id/decide` | aprova e executa | **migrada** (gateway Rust, admin) |
// | 13 | `POST /control-plane/live/session` | abre/retoma sessão | **migrada** (gateway Rust) |
// | 14 | `GET /control-plane/live/sessions` | sessões do usuário | **migrada** (gateway Rust) |
// | 15 | `GET /control-plane/live/session/:id` | sessão | **migrada** (gateway Rust) |
// | 16 | `DELETE /control-plane/live/session/:id` | fecha sessão | **migrada** (gateway Rust) |
// | 17 | `POST /control-plane/live/session/:id/interrupt` | barge-in | **migrada** (gateway Rust) |
// | 18 | `POST /control-plane/live/session/:id/mute` | muta | **migrada** (gateway Rust) |
// | 19 | `POST /control-plane/live/session/:id/mode` | troca modo | **migrada** (gateway Rust) |
// | 20 | `POST /control-plane/context/snapshot` | grava snapshot em memória | **migrada** (gateway Rust) |
// | 21 | `GET /control-plane/context` | snapshot em memória por usuário | **migrada** (gateway Rust) |
// | 22 | `POST /control-plane/context/redact` | `redactPii` puro | **migrada** |
// | 23 | `GET /control-plane/proactivity` | preferências (semeia) + decisão | **migrada** (gateway Rust) |
// | 24 | `POST /control-plane/proactivity/suggest` | muta preferências | **migrada** (gateway Rust) |
// | 25 | `POST /control-plane/proactivity/snooze` | muta preferências | **migrada** (gateway Rust) |
// | 26 | `POST /control-plane/proactivity/configure` | muta preferências | **migrada** (gateway Rust) |
// | 27 | `GET /control-plane/proactivity/queue` | fila + preview | **migrada** (gateway Rust) |
// | 28 | `POST /control-plane/proactivity/queue` | muta fila | **migrada** (gateway Rust) |
// | 29 | `POST /control-plane/proactivity/tick` | executa tick | **migrada** (gateway Rust) |
// | 30 | `GET /control-plane/memory/summaries` | resumos do gateway | **migrada** (gateway Rust) |
// | 31 | `GET /control-plane/memory/summaries/:sessionId` | resumos do gateway | **migrada** (gateway Rust) |
// | 32 | `POST /control-plane/memory/summarize` | resume + grava | **migrada** (gateway Rust) |
// | 33 | `GET /control-plane/metrics/summary` | métricas do gateway | **migrada** (gateway Rust) |
// | 34 | `GET /control-plane/metrics/trace` | métricas do gateway | **migrada** (gateway Rust) |
// | 35 | `GET /control-plane/metrics/loops` | métricas + relógio | **migrada** (gateway Rust) |
// | 36 | `GET /control-plane/metrics/export` | SQLite + buffer em memória | adiada (dois donos do dado) |
// | 37 | `GET /control-plane/metrics/cost` | telemetria + config híbrida | adiada (estado do Node) |
// | 38 | `GET /control-plane/autonomy` | overrides + recomendações | **migrada** (gateway Rust) |
// | 39 | `POST /control-plane/autonomy` | muta overrides | **migrada** (gateway Rust) |
// | 40 | `GET /control-plane/mcp` | estático | **migrada** |
// | 41 | `POST /control-plane/mcp` | JSON-RPC sobre o gateway | **migrada** (gateway Rust) |
// ## Escritas
// Todas as 41 rotas do domínio estão no roteador Axum. O estado que o Express
// guardava em memória (aprovações, ledger de undo, auditoria, métricas, live,
// proatividade, contexto e memória de sessão) vive no `ToolGateway` e nos
// domínios de `control_plane/domains`, sem variável estática. As execuções
// passam pelo pipeline schema → política → aprovação → execução → undo →
// auditoria → métrica. A persistência em SQLite (aprovações, auditoria,
// resumos e métricas) fica para a ligação sob lease no runtime.
// ## Estado do Node via headers internos
// Apenas `X-Calmon-Kill-Switch` (`0|1`) continua aceito, pela rota de health,
// enquanto os dois backends coexistem. Os headers de ledger de undo e de
// aprovações foram removidos: essas rotas leem o estado do gateway Rust.
// ## Normalizações declaradas
// - `?limit` do undo é decimal; strings não decimais (ex.: `0x10`) caem em 20 no
//   Axum, enquanto `Number()` do JS aceita hex (documentado, não exercitado).
// - Query repetida (`?tag=a&tag=b`): o Express vê array e ignora o filtro; o
//   Axum responde 400 por chave duplicada (não exercitado).
// - `namespaces` é ordenado como o `.sort()` do JS (UTF-16); a ordem do Rust é
//   por code point, idêntica para os namespaces ASCII atuais.
// - O corpo inválido do `POST /context/redact` reproduz as mensagens do zod v4;
//   JSON malformado é normalizado (Express `invalid_json` × rejeição do Axum).
use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_role, require_session, Role,
    SessionUser,
};
use crate::control_plane::approvals::DecisionAction;
use crate::control_plane::assistant_loop::{
    run_assistant_turn, AssistantEvent, AssistantLoopOptions,
};
use crate::control_plane::chat_guard::{
    check_chat_rate_and_quota, validate_multimodal_attachments, AttachmentKind,
};
use crate::control_plane::commands::{
    match_commands, resolve_latest_refs, ArgsContext, CommandMatch, Disambiguation, LatestRefs,
};
use crate::control_plane::domains::live::{LiveMode, LiveOpenInput, LiveTransport};
use crate::control_plane::domains::text::slice_utf16;
use crate::control_plane::gateway::ToolGateway;
use crate::control_plane::policy::normalize_scopes;
use crate::control_plane::turn_context::{
    build_turn_context, BuildTurnContextInput, HistoryMessage,
};
use crate::control_plane::types::{
    ActorRole, AutonomyLevel, ExecutionStatus, ToolContext, ToolSource,
};
use crate::error::ApiError;
use crate::state::AppState;
use axum::extract::{Extension, Path, Query, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::{self, Next};
use axum::response::sse::{Event, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use calmon_services::provider::{ChatMessage, ImageAttachment};
use calmon_storage::js_truthy;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::convert::Infallible;
use std::sync::OnceLock;
use tokio::sync::mpsc;
// `serverState.killSwitchActive` (`1`/`0`). Ausente = false, como no `system`.
const KILL_SWITCH_HEADER: &str = "x-calmon-kill-switch";
const MANIFEST_JSON: &str = include_str!("control_plane_manifest.json");
#[derive(Debug, Deserialize)]
struct Manifest {
    capabilities: Vec<Value>,
    commands: Vec<Value>,
    command_groups: Vec<Value>,
}
fn manifest() -> &'static Manifest {
    static MANIFEST: OnceLock<Manifest> = OnceLock::new();
    MANIFEST.get_or_init(|| {
        serde_json::from_str(MANIFEST_JSON).expect("manifesto estático do control-plane inválido")
    })
}
pub fn router(state: AppState) -> Router<AppState> {
    // Rotas do executor real (fatia 3f do ADR-017): falam com o ToolGateway.
    // A decisão de aprovação é ato administrativo (`requireRole('admin')`).
    let executor_routes = Router::new()
        .route("/api/v1/control-plane/invoke", post(invoke))
        .route("/api/v1/control-plane/undo/latest", post(undo_latest))
        .route("/api/v1/control-plane/undo/{id}", post(undo_by_id))
        .route(
            "/api/v1/control-plane/approvals/{id}/decide",
            post(decide_approval).route_layer(middleware::from_fn(require_admin_role)),
        );
    let session_routes = Router::new()
        .merge(executor_routes)
        .route("/api/v1/control-plane/health", get(health))
        .route("/api/v1/control-plane/capabilities", get(capabilities))
        .route("/api/v1/control-plane/commands", get(commands))
        .route("/api/v1/control-plane/commands/help", get(commands_help))
        .route(
            "/api/v1/control-plane/commands/resolve",
            post(commands_resolve),
        )
        .route(
            "/api/v1/control-plane/commands/execute",
            post(commands_execute),
        )
        .route("/api/v1/control-plane/undo", get(undo))
        .route("/api/v1/control-plane/approvals", get(approvals))
        .route("/api/v1/control-plane/context", get(context_describe))
        .route(
            "/api/v1/control-plane/context/snapshot",
            post(context_snapshot),
        )
        .route(
            "/api/v1/control-plane/memory/summaries",
            get(memory_summaries),
        )
        .route(
            "/api/v1/control-plane/memory/summaries/{session_id}",
            get(memory_summary),
        )
        .route(
            "/api/v1/control-plane/memory/summarize",
            post(memory_summarize),
        )
        .route(
            "/api/v1/control-plane/metrics/summary",
            get(metrics_summary),
        )
        .route("/api/v1/control-plane/metrics/trace", get(metrics_trace))
        .route("/api/v1/control-plane/metrics/loops", get(metrics_loops))
        .route("/api/v1/control-plane/metrics/export", get(metrics_export))
        .route("/api/v1/control-plane/metrics/cost", get(metrics_cost))
        .route(
            "/api/v1/control-plane/autonomy",
            get(autonomy_list).post(autonomy_set),
        );
    // O estado Live vive no processo que é dono do `/ws`: com o servidor WS
    // nativo (`CALMON_RUST_WS=1`) é o Axum; sem ele o `/ws` vai tunelado ao
    // Express e as rotas REST do Live precisam cair no mesmo processo via
    // fallback do frontdoor. Fora do frontdoor (testes/standalone) as rotas
    // continuam locais.
    let mut session_routes = session_routes;
    if state.native_ws || state.frontdoor.is_none() {
        session_routes = session_routes
            .route("/api/v1/control-plane/live/session", post(live_open))
            .route("/api/v1/control-plane/live/sessions", get(live_sessions))
            .route(
                "/api/v1/control-plane/live/session/{id}",
                get(live_session).delete(live_close),
            )
            .route(
                "/api/v1/control-plane/live/session/{id}/interrupt",
                post(live_interrupt),
            )
            .route(
                "/api/v1/control-plane/live/session/{id}/mute",
                post(live_mute),
            )
            .route(
                "/api/v1/control-plane/live/session/{id}/mode",
                post(live_mode),
            );
    }
    let session_routes = session_routes
        .route("/api/v1/control-plane/server/info", get(server_info))
        .route("/api/v1/control-plane/proactivity", get(proactivity_status))
        .route(
            "/api/v1/control-plane/proactivity/suggest",
            post(proactivity_suggest),
        )
        .route(
            "/api/v1/control-plane/proactivity/snooze",
            post(proactivity_snooze),
        )
        .route(
            "/api/v1/control-plane/proactivity/configure",
            post(proactivity_configure),
        )
        .route(
            "/api/v1/control-plane/proactivity/queue",
            get(proactivity_queue).post(proactivity_queue_add),
        )
        .route(
            "/api/v1/control-plane/proactivity/tick",
            post(proactivity_tick),
        )
        .route("/api/v1/control-plane/context/redact", post(redact))
        .route("/api/v1/control-plane/mcp", get(mcp).post(mcp_post));
    // Rota transitória do loop do assistente: existe só com o runtime
    // configurado (flag `CALMON_RUST_ASSISTANT_LOOP` ou injeção de teste).
    let session_routes = if state.assistant_loop.is_some() {
        session_routes.route(
            "/api/v1/control-plane/assistant/stream",
            post(assistant_stream),
        )
    } else {
        session_routes
    };
    let session_routes = session_routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));
    Router::new().merge(session_routes)
}
/// `GET /control-plane/server/info`: informações reais do processo e do runtime.
async fn server_info(State(state): State<AppState>) -> Json<Value> {
    let uptime_seconds = crate::routes::system::runtime_uptime_seconds();
    let has_upstream = state
        .frontdoor
        .as_ref()
        .is_some_and(|config| config.upstream.is_some());
    Json(json!({
        "name": "calmon-studio",
        "version": state.app_version,
        "runtime": "rust-axum",
        "deployment": if has_upstream { "frontdoor" } else { "standalone" },
        "pid": std::process::id(),
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "uptime_seconds": uptime_seconds,
        "websocket_native": state.native_ws,
        "storage_configured": state.storage.is_some(),
        "capabilities": manifest().capabilities.len(),
        "commands": manifest().commands.len(),
    }))
}

// `requireRole('admin')` do Express para a decisão de aprovação.
async fn require_admin_role(request: Request, next: Next) -> Response {
    match require_role(&[Role::Admin], request, next).await {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}
fn kill_switch(headers: &HeaderMap) -> Result<bool, ApiError> {
    match headers.get(KILL_SWITCH_HEADER) {
        None => Ok(false),
        Some(value) => match value.to_str() {
            Ok("1") => Ok(true),
            Ok("0") => Ok(false),
            _ => Err(ApiError::bad_request(
                "invalid_kill_switch_header",
                "Header X-Calmon-Kill-Switch deve ser \"1\" ou \"0\".",
            )),
        },
    }
}
// `GET /control-plane/health`.
async fn health(headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    Ok(Json(json!({
        "ok": true,
        "capabilities": manifest().capabilities.len(),
        "commands": manifest().commands.len(),
        "kill_switch_active": kill_switch(&headers)?,
    })))
}
#[derive(Debug, Deserialize)]
struct CapabilitiesQuery {
    namespace: Option<String>,
    risk: Option<String>,
    tag: Option<String>,
}
// `GET /control-plane/capabilities?namespace=&risk=&tag=`.
async fn capabilities(Query(query): Query<CapabilitiesQuery>) -> Json<Value> {
    let capabilities: Vec<Value> = manifest()
        .capabilities
        .iter()
        .filter(|capability| matches_capability(capability, &query))
        .cloned()
        .collect();
    // `Array.from(new Set(listCapabilities().map(c => c.namespace))).sort()`:
    // o conjunto usa TODAS as capacidades, não as filtradas.
    let namespaces: Vec<String> = {
        let mut unique = std::collections::BTreeSet::new();
        for capability in &manifest().capabilities {
            if let Some(namespace) = capability["namespace"].as_str() {
                unique.insert(namespace.to_owned());
            }
        }
        unique.into_iter().collect()
    };
    Json(json!({
        "total": capabilities.len(),
        "namespaces": namespaces,
        "capabilities": capabilities,
    }))
}
fn matches_capability(capability: &Value, query: &CapabilitiesQuery) -> bool {
    if let Some(namespace) = &query.namespace {
        let by_namespace = capability["namespace"].as_str() == Some(namespace.as_str());
        let by_prefix = capability["id"]
            .as_str()
            .map(|id| id.starts_with(&format!("{namespace}.")))
            .unwrap_or(false);
        if !by_namespace && !by_prefix {
            return false;
        }
    }
    if let Some(risk) = &query.risk {
        if capability["risk"].as_str() != Some(risk.as_str()) {
            return false;
        }
    }
    if let Some(tag) = &query.tag {
        let has_tag = capability["tags"]
            .as_array()
            .map(|tags| {
                tags.iter()
                    .any(|value| value.as_str() == Some(tag.as_str()))
            })
            .unwrap_or(false);
        if !has_tag {
            return false;
        }
    }
    true
}
// `GET /control-plane/commands`.
async fn commands() -> Json<Value> {
    Json(json!({
        "total": manifest().commands.len(),
        "commands": manifest().commands.clone(),
    }))
}
// `GET /control-plane/commands/help`.
async fn commands_help() -> Json<Value> {
    Json(json!({ "groups": manifest().command_groups.clone() }))
}
// Corpo validado de `POST /control-plane/commands/resolve`.
struct ResolveBody {
    text: String,
}
// Corpo validado de `POST /control-plane/commands/execute`.
struct ExecuteBody {
    text: String,
    session_id: Option<String>,
    source: Option<ToolSource>,
    approval_id: Option<String>,
}
// `POST /control-plane/commands/resolve`: casa a fala com a tabela de comandos.
async fn commands_resolve(Json(body): Json<Value>) -> Response {
    let parsed = match validate_resolve_body(&body) {
        Ok(parsed) => parsed,
        Err(payload) => return (StatusCode::UNPROCESSABLE_ENTITY, Json(payload)).into_response(),
    };
    let matches = match_commands(&parsed.text, &ArgsContext::default());
    let mut response = Map::new();
    response.insert("text".to_owned(), json!(parsed.text));
    response.insert(
        "match".to_owned(),
        matches
            .first()
            .map(CommandMatch::to_json)
            .unwrap_or(Value::Null),
    );
    response.insert(
        "alternatives".to_owned(),
        Value::Array(
            matches
                .iter()
                .skip(1)
                .take(2)
                .map(CommandMatch::to_json)
                .collect(),
        ),
    );
    Json(Value::Object(response)).into_response()
}
// `POST /control-plane/commands/execute`: casa e executa pelo gateway.
///
// Mesmas saídas do Express: 404 `command_not_found`, `disambiguation`,
// `handled_locally` (comando sem capacidade) ou `{status, commandId,
// confidence, result}` com o `ToolResult` do gateway.
async fn commands_execute(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Json(body): Json<Value>,
) -> Response {
    let parsed = match validate_execute_body(&body) {
        Ok(parsed) => parsed,
        Err(payload) => return (StatusCode::UNPROCESSABLE_ENTITY, Json(payload)).into_response(),
    };
    let matches = match_commands(&parsed.text, &ArgsContext::default());
    let Some(first) = matches.first() else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "command_not_found", "text": parsed.text })),
        )
            .into_response();
    };
    if first.needs_disambiguation {
        let mut response = Map::new();
        response.insert("status".to_owned(), json!("disambiguation"));
        response.insert(
            "match".to_owned(),
            json!({
                "commandId": first.command.id,
                "title": first.command.title,
                "confidence": first.confidence,
            }),
        );
        if let Some(disambiguation) = &first.disambiguation {
            response.insert(
                "disambiguation".to_owned(),
                disambiguation_to_json(disambiguation),
            );
        }
        return Json(Value::Object(response)).into_response();
    }
    if first.command.capability_id.is_empty() {
        return Json(json!({
            "status": "handled_locally",
            "commandId": first.command.id,
            "title": first.command.title,
            "reply": format!("Comando \"{}\" tratado pelo assistente.", first.command.title),
        }))
        .into_response();
    }
    // Refs "latest" sem estado externo neste processo: viram string vazia,
    // como o Node faz quando a lista correspondente está vazia.
    let args = resolve_latest_refs(&first.args, &LatestRefs::default());
    let gateway = state.gateway.as_ref();
    let ctx = tool_context(
        gateway,
        &session,
        parsed.source,
        parsed.session_id,
        parsed.approval_id.clone(),
    );
    let result = gateway
        .invoke_capability(
            first.command.capability_id,
            Some(args),
            &ctx,
            parsed.approval_id.as_deref(),
        )
        .await;
    Json(json!({
        "status": result.status.as_str(),
        "commandId": first.command.id,
        "confidence": first.confidence,
        "result": serde_json::to_value(result).unwrap_or(Value::Null),
    }))
    .into_response()
}
// Validação do `ResolveCommandSchema` (zod v4, `.strict()`).
fn validate_resolve_body(body: &Value) -> Result<ResolveBody, Value> {
    let Some(object) = body.as_object() else {
        return Err(root_object_error(body));
    };
    let mut fields: Vec<(&'static str, String)> = Vec::new();
    let text = required_command_text(object, &mut fields);
    reject_extra_keys(object, &["text"], &mut fields);
    if fields.is_empty() {
        Ok(ResolveBody {
            text: text.unwrap_or_default(),
        })
    } else {
        Err(validation_payload(fields))
    }
}
// Validação do `ExecuteCommandSchema` (zod v4, `.strict()`).
fn validate_execute_body(body: &Value) -> Result<ExecuteBody, Value> {
    let Some(object) = body.as_object() else {
        return Err(root_object_error(body));
    };
    let mut fields: Vec<(&'static str, String)> = Vec::new();
    let text = required_command_text(object, &mut fields);
    let session_id = optional_string_field(object, "session_id", 120, &mut fields);
    let approval_id = optional_string_field(object, "approval_id", 120, &mut fields);
    const SOURCES: [&str; 7] = ["voice", "chat", "ui", "agent", "api", "workflow", "system"];
    let source = match object.get("source") {
        None => None,
        Some(value) => {
            let matched = value.as_str().and_then(tool_source);
            if matched.is_none() {
                let listed = SOURCES
                    .iter()
                    .map(|name| format!("\"{name}\""))
                    .collect::<Vec<_>>()
                    .join("|");
                fields.push((
                    "source",
                    format!("Invalid option: expected one of {listed}"),
                ));
            }
            matched
        }
    };
    reject_extra_keys(
        object,
        &["text", "session_id", "source", "approval_id"],
        &mut fields,
    );
    if fields.is_empty() {
        Ok(ExecuteBody {
            text: text.unwrap_or_default(),
            session_id,
            source,
            approval_id,
        })
    } else {
        Err(validation_payload(fields))
    }
}
// Campo `text: z.string().trim().min(1).max(4_000)`.
fn required_command_text(
    object: &Map<String, Value>,
    fields: &mut Vec<(&'static str, String)>,
) -> Option<String> {
    match object.get("text") {
        None => {
            fields.push((
                "text",
                "Invalid input: expected string, received undefined".to_owned(),
            ));
            None
        }
        Some(Value::String(text)) => {
            let trimmed = text.trim();
            let length = trimmed.encode_utf16().count();
            if length < 1 {
                fields.push((
                    "text",
                    "Too small: expected string to have >=1 characters".to_owned(),
                ));
                None
            } else if length > 4_000 {
                fields.push((
                    "text",
                    "Too big: expected string to have <=4000 characters".to_owned(),
                ));
                None
            } else {
                Some(trimmed.to_owned())
            }
        }
        Some(other) => {
            fields.push((
                "text",
                format!(
                    "Invalid input: expected string, received {}",
                    json_type_name(other)
                ),
            ));
            None
        }
    }
}
// JSON da desambiguação (`disambiguation` do `CommandMatch`).
fn disambiguation_to_json(disambiguation: &Disambiguation) -> Value {
    json!({
        "questionPt": disambiguation.question_pt,
        "options": disambiguation.options,
    })
}
// `GET /control-plane/mcp` (manifesto estático).
async fn mcp() -> Json<Value> {
    Json(json!({
        "protocolVersion": "2025-06-18",
        "server": "calmon-studio-control-plane",
        "tools": manifest().capabilities.len(),
        "endpoint": "/control-plane/mcp",
    }))
}
// `POST /control-plane/mcp`: JSON-RPC 2.0 sobre o gateway.
async fn mcp_post(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Json(body): Json<Value>,
) -> Json<Value> {
    let ctx = tool_context(
        state.gateway.as_ref(),
        &session,
        Some(ToolSource::Api),
        None,
        None,
    );
    Json(crate::control_plane::mcp::handle_mcp_request(&body, &ctx, &state.gateway).await)
}
#[derive(Debug, Deserialize)]
struct UndoQuery {
    limit: Option<String>,
}
// `GET /control-plane/undo?limit=`: ledger do gateway, mais novo primeiro.
async fn undo(State(state): State<AppState>, Query(query): Query<UndoQuery>) -> Json<Value> {
    let take = slice_end(
        js_limit(query.limit.as_deref()),
        crate::control_plane::undo::MAX_ENTRIES,
    );
    Json(json!({ "entries": state.gateway.list_undo(take).await }))
}
// `Number(raw) || 20` do Express.
fn js_limit(raw: Option<&str>) -> f64 {
    let value = raw
        .map(|text| text.trim().parse::<f64>().unwrap_or(f64::NAN))
        .unwrap_or(f64::NAN);
    if value == 0.0 || value.is_nan() {
        20.0
    } else {
        value
    }
}
// `array.slice(0, Math.max(0, limit))` (ToIntegerOrInfinity trunca para zero).
fn slice_end(limit: f64, len: usize) -> usize {
    let limit = limit.max(0.0);
    if limit == f64::INFINITY {
        return len;
    }
    let truncated = limit.trunc();
    if truncated >= len as f64 {
        len
    } else {
        truncated as usize
    }
}
#[derive(Debug, Deserialize)]
struct ApprovalsQuery {
    status: Option<String>,
}
// `GET /control-plane/approvals?status=pending|all|<status>`.
async fn approvals(
    State(state): State<AppState>,
    Query(query): Query<ApprovalsQuery>,
) -> Json<Value> {
    let status = query.status.unwrap_or_else(|| "pending".to_owned());
    let filtered: Vec<_> = state
        .gateway
        .approvals()
        .into_iter()
        .filter(|item| status == "all" || item.status.as_str() == status)
        .collect();
    Json(json!({ "approvals": filtered }))
}
// ------------------------------------------------- estado dos domínios
// Trava um mutex tolerando envenenamento (sem `unwrap`).
fn lock<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}
// `GET /control-plane/context`: descreve o último recorte do usuário.
async fn context_describe(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Json<Value> {
    Json(state.domains.context.describe(&session.username, None))
}
// Corpo validado de `POST /control-plane/context/snapshot`.
struct ContextSnapshotBody {
    app: Option<String>,
    window_title: Option<String>,
    text: Option<String>,
}
// `POST /control-plane/context/snapshot`: registra um recorte redigido.
async fn context_snapshot(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Json(body): Json<Value>,
) -> Response {
    let parsed = match validate_context_snapshot_body(&body) {
        Ok(parsed) => parsed,
        Err(payload) => return (StatusCode::UNPROCESSABLE_ENTITY, Json(payload)).into_response(),
    };
    let tool = tool_context(state.gateway.as_ref(), &session, None, None, None);
    let context = crate::control_plane::gateway::CapabilityContext::new(
        tool,
        state.gateway.clock_handle(),
        state.gateway.id_source(),
    );
    let snapshot = state.domains.context.capture(
        &context,
        parsed.app.as_deref(),
        parsed.window_title.as_deref(),
        parsed.text.as_deref(),
    );
    Json(json!({ "snapshot": snapshot })).into_response()
}
// Validação do `ContextSnapshotSchema` (zod v4, `.strict()`).
fn validate_context_snapshot_body(body: &Value) -> Result<ContextSnapshotBody, Value> {
    let Some(object) = body.as_object() else {
        return Err(root_object_error(body));
    };
    let mut fields: Vec<(&'static str, String)> = Vec::new();
    let app = optional_string_field(object, "app", 120, &mut fields);
    let window_title = optional_string_field(object, "window_title", 240, &mut fields);
    let text = optional_string_field(object, "text", 40_000, &mut fields);
    reject_extra_keys(object, &["app", "window_title", "text"], &mut fields);
    if fields.is_empty() {
        Ok(ContextSnapshotBody {
            app,
            window_title,
            text,
        })
    } else {
        Err(validation_payload(fields))
    }
}
#[derive(Debug, Deserialize)]
struct LimitQuery {
    limit: Option<String>,
}
// `GET /control-plane/memory/summaries?limit=`.
async fn memory_summaries(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Query(query): Query<LimitQuery>,
) -> Json<Value> {
    let limit = js_limit(query.limit.as_deref()).clamp(1.0, 200.0).trunc() as usize;
    let summaries = lock(&state.domains.memory).list_summaries(&session.username, limit);
    Json(json!({ "summaries": summaries }))
}
// `GET /control-plane/memory/summaries/:sessionId`.
async fn memory_summary(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(session_id): Path<String>,
) -> Response {
    let summary = lock(&state.domains.memory)
        .get_summary(&session.username, &session_id)
        .cloned();
    match summary {
        Some(summary) => Json(json!({ "summary": summary })).into_response(),
        None => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "summary_not_found" })),
        )
            .into_response(),
    }
}
// `POST /control-plane/memory/summarize`: resume turnos e guarda o resumo.
///
// Contrato do Express (sem schema zod): `session_id` obrigatório (400
// `session_id_required`), `turns` opcionais, `min_turns` e `force` opcionais.
async fn memory_summarize(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Json(body): Json<Value>,
) -> Response {
    let session_id = body
        .get("session_id")
        .map(js_or_empty)
        .unwrap_or_default()
        .trim()
        .to_owned();
    if session_id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "session_id_required" })),
        )
            .into_response();
    }
    let turns = body
        .get("turns")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let turn = item.as_object()?;
                    let role = if turn.get("role").and_then(Value::as_str) == Some("assistant") {
                        "assistant"
                    } else {
                        "user"
                    };
                    let content = slice_utf16(
                        &js_or_empty(turn.get("content").unwrap_or(&Value::Null)),
                        8_000,
                    );
                    if content.is_empty() {
                        None
                    } else {
                        Some(crate::control_plane::domains::memory::SummaryTurn {
                            role: role.to_owned(),
                            content,
                        })
                    }
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let min_turns = body.get("min_turns").map(js_number_value);
    let force = body.get("force") != Some(&Value::Bool(false));
    let now = state.gateway.clock().now_iso();
    let summary = crate::control_plane::domains::memory::summarize_session(
        &mut lock(&state.domains.memory),
        &session.username,
        &session_id,
        turns,
        min_turns,
        force,
        &now,
    );
    Json(json!({ "summary": summary })).into_response()
}
// `String(value || '')` do JavaScript.
fn js_or_empty(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::Bool(false) => String::new(),
        Value::Number(number) if number.as_f64() == Some(0.0) => String::new(),
        Value::String(text) => text.clone(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number.to_string(),
        Value::Array(items) => items.iter().map(js_or_empty).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".to_owned(),
    }
}
// `Number(value)` do JavaScript (NaN quando não é numérico).
fn js_number_value(value: &Value) -> f64 {
    match value {
        Value::Number(number) => number.as_f64().unwrap_or(f64::NAN),
        Value::String(text) => text.trim().parse::<f64>().unwrap_or(f64::NAN),
        Value::Bool(flag) => {
            if *flag {
                1.0
            } else {
                0.0
            }
        }
        Value::Null => 0.0,
        _ => f64::NAN,
    }
}
// `GET /control-plane/autonomy`: overrides e recomendações.
async fn autonomy_list(State(state): State<AppState>) -> Json<Value> {
    let metrics = state.gateway.metrics();
    let overrides = state.gateway.autonomy_overrides();
    let overrides_json = overrides
        .iter()
        .map(|(capability_id, level)| {
            json!({
                "capabilityId": capability_id,
                "override": crate::control_plane::observability::autonomy_name(*level),
            })
        })
        .collect::<Vec<_>>();
    let recommendations =
        crate::control_plane::observability::recommend_autonomy(&metrics, &overrides, 20, 0.02);
    Json(json!({ "overrides": overrides_json, "recommendations": recommendations }))
}
// Corpo validado de `POST /control-plane/autonomy`.
struct AutonomyBody {
    capability_id: String,
    override_level: AutonomyLevel,
}
// `POST /control-plane/autonomy`: define o override de uma capacidade.
async fn autonomy_set(State(state): State<AppState>, Json(body): Json<Value>) -> Response {
    let parsed = match validate_autonomy_body(&body) {
        Ok(parsed) => parsed,
        Err(payload) => return (StatusCode::UNPROCESSABLE_ENTITY, Json(payload)).into_response(),
    };
    if state
        .gateway
        .registry()
        .get(&parsed.capability_id)
        .is_none()
    {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "capability_not_found" })),
        )
            .into_response();
    }
    state
        .gateway
        .set_autonomy_override(&parsed.capability_id, Some(parsed.override_level));
    Json(json!({
        "capability_id": parsed.capability_id,
        "override": crate::control_plane::observability::autonomy_name(parsed.override_level),
    }))
    .into_response()
}
// Validação do `AutonomySchema` (zod v4, `.strict()`).
fn validate_autonomy_body(body: &Value) -> Result<AutonomyBody, Value> {
    let Some(object) = body.as_object() else {
        return Err(root_object_error(body));
    };
    let mut fields: Vec<(&'static str, String)> = Vec::new();
    let capability_id = match object.get("capability_id") {
        None => {
            fields.push((
                "capability_id",
                "Invalid input: expected string, received undefined".to_owned(),
            ));
            None
        }
        Some(Value::String(text)) => {
            let length = text.encode_utf16().count();
            if length < 1 {
                fields.push((
                    "capability_id",
                    "Too small: expected string to have >=1 characters".to_owned(),
                ));
                None
            } else if length > 160 {
                fields.push((
                    "capability_id",
                    "Too big: expected string to have <=160 characters".to_owned(),
                ));
                None
            } else {
                Some(text.clone())
            }
        }
        Some(other) => {
            fields.push((
                "capability_id",
                format!(
                    "Invalid input: expected string, received {}",
                    json_type_name(other)
                ),
            ));
            None
        }
    };
    let override_level = match object.get("override").and_then(Value::as_str) {
        Some("autonomous") => Some(AutonomyLevel::Autonomous),
        Some("ask_approval") => Some(AutonomyLevel::AskApproval),
        _ => {
            fields.push((
                "override",
                "Invalid option: expected one of \"autonomous\"|\"ask_approval\"".to_owned(),
            ));
            None
        }
    };
    reject_extra_keys(object, &["capability_id", "override"], &mut fields);
    if fields.is_empty() {
        Ok(AutonomyBody {
            capability_id: capability_id.unwrap_or_default(),
            override_level: override_level.unwrap_or(AutonomyLevel::AskApproval),
        })
    } else {
        Err(validation_payload(fields))
    }
}
#[derive(Debug, Deserialize)]
struct MetricsQuery {
    capability_id: Option<String>,
    session_id: Option<String>,
}
// `GET /control-plane/metrics/summary`.
async fn metrics_summary(
    State(state): State<AppState>,
    Query(query): Query<MetricsQuery>,
) -> Json<Value> {
    Json(crate::control_plane::observability::summarize_metrics(
        &state.gateway.metrics(),
        state.gateway.pending_approvals().len(),
        query.capability_id.as_deref(),
        query.session_id.as_deref(),
        None,
    ))
}
#[derive(Debug, Deserialize)]
struct TraceQuery {
    capability_id: Option<String>,
    session_id: Option<String>,
    limit: Option<String>,
}
// `GET /control-plane/metrics/trace`.
async fn metrics_trace(
    State(state): State<AppState>,
    Query(query): Query<TraceQuery>,
) -> Json<Value> {
    let limit = query
        .limit
        .as_deref()
        .map(|raw| raw.trim().parse::<f64>().unwrap_or(f64::NAN));
    Json(json!({
        "trace": crate::control_plane::observability::read_trace(
            &state.gateway.metrics(),
            query.capability_id.as_deref(),
            query.session_id.as_deref(),
            limit,
        ),
    }))
}
// `GET /control-plane/metrics/loops`.
async fn metrics_loops(State(state): State<AppState>) -> Json<Value> {
    let now_ms = state.gateway.clock().now_ms();
    Json(json!({
        "loops": crate::control_plane::observability::detect_loops(
            &state.gateway.metrics(),
            now_ms,
            60_000,
            12,
        ),
    }))
}
#[derive(Debug, Deserialize)]
struct ExportQuery {
    limit: Option<String>,
    capability_id: Option<String>,
    session_id: Option<String>,
}
// `GET /control-plane/metrics/export`.
///
// Sem a persistência de métricas no SQLite (metricsStore ainda não portado),
// cai no buffer em memória como o Node: `persistenceEnabled` falso,
// `totalPersisted` 0 e o slice cru do buffer (o fallback do Node NÃO aplica os
// filtros de capacidade/sessão).
async fn metrics_export(
    State(state): State<AppState>,
    Query(query): Query<ExportQuery>,
) -> Json<Value> {
    let raw = query
        .limit
        .as_deref()
        .map(|text| text.trim().parse::<f64>().unwrap_or(f64::NAN))
        .unwrap_or(f64::NAN);
    let limit = if raw.is_finite() && raw != 0.0 {
        raw
    } else {
        500.0
    };
    let limit = limit.max(1.0).min(2_000.0).trunc() as usize;
    let metrics = state
        .gateway
        .metrics()
        .into_iter()
        .take(limit)
        .map(|record| serde_json::to_value(record).unwrap_or(Value::Null))
        .collect::<Vec<_>>();
    let _ = (&query.capability_id, &query.session_id);
    Json(json!({
        "exportedAt": state.gateway.clock().now_iso(),
        "persistenceEnabled": false,
        "totalPersisted": 0,
        "count": metrics.len(),
        "metrics": metrics,
    }))
}
// `GET /control-plane/metrics/cost`.
///
// A telemetria de tokens/custo vive no `serverState` do Node e ainda não foi
// migrada; sem registros (e sem orçamento configurado) o resumo é o mesmo que
// `readCostSummary` devolve com telemetria vazia: tudo zero.
async fn metrics_cost() -> Json<Value> {
    Json(json!({
        "estimatedUsd": 0,
        "tokens": 0,
        "records": 0,
        "maxBudgetUsd": 0,
        "spendUsd": 0,
        "remainingUsd": 0,
    }))
}
// ---------------------------------------------------------------- live
// Corpo validado do `LiveOpenSchema` (zod v4, `.strict()`).
struct LiveOpenBody {
    mode: Option<LiveMode>,
    transport: Option<LiveTransport>,
    resume_session_id: Option<String>,
}
// `POST /control-plane/live/session`: abre (ou retoma) a sessão de voz.
async fn live_open(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Json(body): Json<Value>,
) -> Response {
    let parsed = match validate_live_open_body(&body) {
        Ok(parsed) => parsed,
        Err(payload) => return (StatusCode::UNPROCESSABLE_ENTITY, Json(payload)).into_response(),
    };
    let clock = state.gateway.clock_handle();
    let ids = state.gateway.id_source();
    let opened = lock(&state.domains.live).open(
        LiveOpenInput {
            user_id: &session.username,
            mode: parsed.mode,
            transport: parsed.transport,
            resume_session_id: parsed.resume_session_id.as_deref(),
        },
        clock.as_ref(),
        ids.as_ref(),
    );
    Json(serde_json::to_value(opened).unwrap_or(Value::Null)).into_response()
}
// `GET /control-plane/live/sessions`: sessões do usuário autenticado.
///
// Sessões sem atividade há mais de [`idle_ttl_ms`] são encerradas antes da
// listagem (aba fechada/crash sem `live.stop`).
async fn live_sessions(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Json<Value> {
    let now_ms = state.gateway.clock().now_ms();
    let mut live = lock(&state.domains.live);
    live.prune_stale(now_ms, crate::control_plane::domains::live::idle_ttl_ms());
    Json(json!({
        "sessions": live.list(Some(&session.username)),
    }))
}
// `GET /control-plane/live/session/:id`.
async fn live_session(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    match lock(&state.domains.live).get(&id) {
        Some(session) => Json(json!({ "session": session })).into_response(),
        None => (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "session_not_found" })),
        )
            .into_response(),
    }
}
// `DELETE /control-plane/live/session/:id`.
async fn live_close(State(state): State<AppState>, Path(id): Path<String>) -> Json<Value> {
    let now = state.gateway.clock().now_iso();
    Json(json!({ "session": lock(&state.domains.live).close(&id, &now) }))
}
// `POST /control-plane/live/session/:id/interrupt` (barge-in).
async fn live_interrupt(State(state): State<AppState>, Path(id): Path<String>) -> Json<Value> {
    let now = state.gateway.clock().now_iso();
    Json(json!({
        "session": lock(&state.domains.live).interrupt(&id, &now),
        "budget_ms": 150,
    }))
}
// `POST /control-plane/live/session/:id/mute`.
async fn live_mute(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let muted = match validate_live_mute_body(&body) {
        Ok(muted) => muted,
        Err(payload) => return (StatusCode::UNPROCESSABLE_ENTITY, Json(payload)).into_response(),
    };
    let now = state.gateway.clock().now_iso();
    Json(json!({ "session": lock(&state.domains.live).set_muted(&id, muted, &now) }))
        .into_response()
}
// `POST /control-plane/live/session/:id/mode`.
async fn live_mode(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let mode = match validate_live_mode_body(&body) {
        Ok(mode) => mode,
        Err(payload) => return (StatusCode::UNPROCESSABLE_ENTITY, Json(payload)).into_response(),
    };
    let now = state.gateway.clock().now_iso();
    Json(json!({ "session": lock(&state.domains.live).set_mode(&id, mode, &now) })).into_response()
}
// Validação do `LiveOpenSchema`.
fn validate_live_open_body(body: &Value) -> Result<LiveOpenBody, Value> {
    let Some(object) = body.as_object() else {
        return Err(root_object_error(body));
    };
    let mut fields: Vec<(&'static str, String)> = Vec::new();
    let mode = optional_enum_field(object, "mode", &["live", "discreet", "focus"], &mut fields)
        .and_then(|raw| serde_json::from_value::<LiveMode>(Value::String(raw)).ok());
    let transport = optional_enum_field(
        object,
        "transport",
        &["webrtc", "websocket", "fallback"],
        &mut fields,
    )
    .and_then(|raw| serde_json::from_value::<LiveTransport>(Value::String(raw)).ok());
    let resume_session_id = optional_string_field(object, "resume_session_id", 120, &mut fields);
    reject_extra_keys(
        object,
        &["mode", "transport", "resume_session_id"],
        &mut fields,
    );
    if fields.is_empty() {
        Ok(LiveOpenBody {
            mode,
            transport,
            resume_session_id,
        })
    } else {
        Err(validation_payload(fields))
    }
}
// Validação do `LiveMuteSchema` (`{ muted: boolean }`).
fn validate_live_mute_body(body: &Value) -> Result<bool, Value> {
    let Some(object) = body.as_object() else {
        return Err(root_object_error(body));
    };
    let mut fields: Vec<(&'static str, String)> = Vec::new();
    let muted = match object.get("muted") {
        None => {
            fields.push((
                "muted",
                "Invalid input: expected boolean, received undefined".to_owned(),
            ));
            None
        }
        Some(Value::Bool(flag)) => Some(*flag),
        Some(other) => {
            fields.push((
                "muted",
                format!(
                    "Invalid input: expected boolean, received {}",
                    json_type_name(other)
                ),
            ));
            None
        }
    };
    reject_extra_keys(object, &["muted"], &mut fields);
    if fields.is_empty() {
        Ok(muted.unwrap_or(false))
    } else {
        Err(validation_payload(fields))
    }
}
// Validação do `LiveModeSchema` (`{ mode: 'live'|'discreet'|'focus' }`).
fn validate_live_mode_body(body: &Value) -> Result<LiveMode, Value> {
    let Some(object) = body.as_object() else {
        return Err(root_object_error(body));
    };
    let mut fields: Vec<(&'static str, String)> = Vec::new();
    let raw = optional_enum_field(object, "mode", &["live", "discreet", "focus"], &mut fields);
    reject_extra_keys(object, &["mode"], &mut fields);
    if !fields.is_empty() {
        return Err(validation_payload(fields));
    }
    match raw.and_then(|raw| serde_json::from_value::<LiveMode>(Value::String(raw)).ok()) {
        Some(mode) => Ok(mode),
        None => Err(validation_payload(vec![(
            "mode",
            "Invalid option: expected one of \"live\"|\"discreet\"|\"focus\"".to_owned(),
        )])),
    }
}
// Campo opcional de enum: devolve a string quando válida.
fn optional_enum_field(
    object: &Map<String, Value>,
    name: &'static str,
    options: &[&str],
    fields: &mut Vec<(&'static str, String)>,
) -> Option<String> {
    match object.get(name) {
        None => None,
        Some(Value::String(text)) if options.contains(&text.as_str()) => Some(text.clone()),
        Some(_) => {
            let listed = options
                .iter()
                .map(|option| format!("\"{option}\""))
                .collect::<Vec<_>>()
                .join("|");
            fields.push((name, format!("Invalid option: expected one of {listed}")));
            None
        }
    }
}
// ---------------------------------------------------------- proatividade
// Corpo validado do `ProactivitySuggestSchema`.
struct SuggestBody {
    title: String,
    body: Option<String>,
}
// `GET /control-plane/proactivity`.
async fn proactivity_status(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Json<Value> {
    Json(lock(&state.domains.proactivity).status(&session.username, state.gateway.clock()))
}
// `POST /control-plane/proactivity/suggest`.
async fn proactivity_suggest(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Json(body): Json<Value>,
) -> Response {
    let parsed = match validate_suggest_body(&body) {
        Ok(parsed) => parsed,
        Err(payload) => return (StatusCode::UNPROCESSABLE_ENTITY, Json(payload)).into_response(),
    };
    let decision = lock(&state.domains.proactivity).suggest(
        &session.username,
        &parsed.title,
        parsed.body.as_deref(),
        state.gateway.clock(),
        state.gateway.id_source().as_ref(),
    );
    Json(serde_json::to_value(decision).unwrap_or(Value::Null)).into_response()
}
// `POST /control-plane/proactivity/snooze`.
async fn proactivity_snooze(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Json(body): Json<Value>,
) -> Response {
    let Some(object) = body.as_object() else {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(root_object_error(&body)),
        )
            .into_response();
    };
    let mut fields: Vec<(&'static str, String)> = Vec::new();
    let minutes = required_int_field(object, "minutes", 1, 1_440, &mut fields);
    reject_extra_keys(object, &["minutes"], &mut fields);
    if !fields.is_empty() {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(validation_payload(fields)),
        )
            .into_response();
    }
    let result = lock(&state.domains.proactivity).snooze(
        &session.username,
        minutes.unwrap_or(1) as f64,
        state.gateway.clock(),
    );
    Json(result).into_response()
}
// `POST /control-plane/proactivity/configure`.
async fn proactivity_configure(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Json(body): Json<Value>,
) -> Response {
    let Some(object) = body.as_object() else {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(root_object_error(&body)),
        )
            .into_response();
    };
    let mut fields: Vec<(&'static str, String)> = Vec::new();
    let enabled = match object.get("enabled") {
        None => None,
        Some(Value::Bool(flag)) => Some(*flag),
        Some(other) => {
            fields.push((
                "enabled",
                format!(
                    "Invalid input: expected boolean, received {}",
                    json_type_name(other)
                ),
            ));
            None
        }
    };
    let patch = crate::control_plane::domains::proactivity::ConfigurePatch {
        enabled,
        min_interval_minutes: optional_int_field(
            object,
            "min_interval_minutes",
            1,
            1_440,
            &mut fields,
        ),
        quiet_hours_start: optional_int_field(object, "quiet_hours_start", 0, 23, &mut fields),
        quiet_hours_end: optional_int_field(object, "quiet_hours_end", 0, 23, &mut fields),
    };
    reject_extra_keys(
        object,
        &[
            "enabled",
            "min_interval_minutes",
            "quiet_hours_start",
            "quiet_hours_end",
        ],
        &mut fields,
    );
    if !fields.is_empty() {
        return (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(validation_payload(fields)),
        )
            .into_response();
    }
    let updated = lock(&state.domains.proactivity).configure(&session.username, patch);
    Json(serde_json::to_value(updated).unwrap_or(Value::Null)).into_response()
}
// `GET /control-plane/proactivity/queue`.
async fn proactivity_queue(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Json<Value> {
    let mut proactivity = lock(&state.domains.proactivity);
    Json(json!({
        "candidates": proactivity.list_candidates(Some(&session.username)),
        "preview": proactivity.preview(&session.username, state.gateway.clock()),
    }))
}
// `POST /control-plane/proactivity/queue`.
async fn proactivity_queue_add(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Json(body): Json<Value>,
) -> Response {
    let title = js_or_empty(body.get("title").unwrap_or(&Value::Null))
        .trim()
        .to_owned();
    if title.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "title_required" })),
        )
            .into_response();
    }
    let id = match body.get("id") {
        Some(value) if js_truthy(value) => js_or_empty(value),
        _ => format!(
            "manual_{}",
            crate::control_plane::clock::base36(state.gateway.clock().now_ms().max(0) as u128)
        ),
    };
    let candidate = lock(&state.domains.proactivity).queue_candidate(
        crate::control_plane::domains::proactivity::CandidateInput {
            id,
            user_id: session.username.clone(),
            title,
            body: body.get("body").and_then(Value::as_str).map(str::to_owned),
            due_at: body
                .get("due_at")
                .and_then(Value::as_str)
                .map(str::to_owned),
        },
        state.gateway.clock(),
    );
    (StatusCode::CREATED, Json(json!({ "candidate": candidate }))).into_response()
}
// `POST /control-plane/proactivity/tick`.
async fn proactivity_tick(State(state): State<AppState>, Json(body): Json<Value>) -> Json<Value> {
    let automatic = body.get("automatic") != Some(&Value::Bool(false));
    let approvals = state.gateway.approvals();
    let ids = state.gateway.id_source();
    let sink = state.clone();
    let broadcast = move |kind: &str, payload: Value| {
        let sink = sink.clone();
        let kind = kind.to_owned();
        tokio::spawn(async move {
            let _ = sink
                .emit_realtime(crate::event_bridge::RealtimeEvent::broadcast(kind, payload))
                .await;
        });
    };
    let result = lock(&state.domains.proactivity).run_tick(
        automatic,
        &approvals,
        state.gateway.clock(),
        ids.as_ref(),
        &broadcast,
    );
    Json(serde_json::to_value(result).unwrap_or(Value::Null))
}
// Validação do `ProactivitySuggestSchema` (zod v4, `.strict()`).
fn validate_suggest_body(body: &Value) -> Result<SuggestBody, Value> {
    let Some(object) = body.as_object() else {
        return Err(root_object_error(body));
    };
    let mut fields: Vec<(&'static str, String)> = Vec::new();
    let title = match object.get("title") {
        None => {
            fields.push((
                "title",
                "Invalid input: expected string, received undefined".to_owned(),
            ));
            None
        }
        Some(Value::String(text)) => {
            let length = text.encode_utf16().count();
            if length < 1 {
                fields.push((
                    "title",
                    "Too small: expected string to have >=1 characters".to_owned(),
                ));
                None
            } else if length > 200 {
                fields.push((
                    "title",
                    "Too big: expected string to have <=200 characters".to_owned(),
                ));
                None
            } else {
                Some(text.clone())
            }
        }
        Some(other) => {
            fields.push((
                "title",
                format!(
                    "Invalid input: expected string, received {}",
                    json_type_name(other)
                ),
            ));
            None
        }
    };
    let body = optional_string_field(object, "body", 800, &mut fields);
    reject_extra_keys(object, &["title", "body"], &mut fields);
    if fields.is_empty() {
        Ok(SuggestBody {
            title: title.unwrap_or_default(),
            body,
        })
    } else {
        Err(validation_payload(fields))
    }
}
// Campo `z.number().int().min(..).max(..)` obrigatório.
fn required_int_field(
    object: &Map<String, Value>,
    name: &'static str,
    min: i64,
    max: i64,
    fields: &mut Vec<(&'static str, String)>,
) -> Option<i64> {
    match object.get(name) {
        None => {
            fields.push((
                name,
                "Invalid input: expected number, received undefined".to_owned(),
            ));
            None
        }
        Some(value) => int_value(value, name, min, max, fields),
    }
}
// Campo `z.number().int().min(..).max(..).optional()`.
fn optional_int_field(
    object: &Map<String, Value>,
    name: &'static str,
    min: i64,
    max: i64,
    fields: &mut Vec<(&'static str, String)>,
) -> Option<i64> {
    object
        .get(name)
        .and_then(|value| int_value(value, name, min, max, fields))
}
// Checagens de um número inteiro dentro dos limites do zod.
fn int_value(
    value: &Value,
    name: &'static str,
    min: i64,
    max: i64,
    fields: &mut Vec<(&'static str, String)>,
) -> Option<i64> {
    let Value::Number(number) = value else {
        fields.push((
            name,
            format!(
                "Invalid input: expected number, received {}",
                json_type_name(value)
            ),
        ));
        return None;
    };
    let number = number.as_f64().unwrap_or(f64::NAN);
    if !number.is_finite() || number.fract() != 0.0 {
        fields.push((
            name,
            "Invalid input: expected int, received number".to_owned(),
        ));
        return None;
    }
    if number < min as f64 {
        fields.push((name, format!("Too small: expected number to be >={min}")));
        return None;
    }
    if number > max as f64 {
        fields.push((name, format!("Too big: expected number to be <={max}")));
        return None;
    }
    Some(number as i64)
}
// ---------------------------------------------------------------- executor
// Monta o `ToolContext` do turno como `buildToolContext` do Express.
///
// `userId`/`actor` são o username da sessão (`getOwnerUserId`), papel e
// autonomia vêm do papel autenticado e os escopos do `normalizeScopes`.
pub(crate) fn tool_context(
    gateway: &ToolGateway,
    session: &SessionUser,
    source: Option<ToolSource>,
    session_id: Option<String>,
    approval_id: Option<String>,
) -> ToolContext {
    let role = match session.role {
        Role::Admin => ActorRole::Admin,
        Role::Developer => ActorRole::Developer,
        Role::Auditor => ActorRole::Auditor,
    };
    let autonomy = match session.role {
        Role::Admin => AutonomyLevel::Autonomous,
        Role::Developer => AutonomyLevel::AskApproval,
        Role::Auditor => AutonomyLevel::ReadOnly,
    };
    ToolContext {
        request_id: gateway.request_id(),
        actor: session.username.clone(),
        user_id: session.username.clone(),
        role,
        source: source.unwrap_or_default(),
        autonomy,
        scopes: normalize_scopes(role),
        // `options.sessionId || session?.session_id` do Node.
        session_id: session_id
            .filter(|id| !id.is_empty())
            .or_else(|| Some(session.session_id.clone())),
        approval_id,
    }
}
// Corpo validado de `POST /control-plane/invoke`.
struct InvokeBody {
    capability_id: String,
    input: Option<Value>,
    session_id: Option<String>,
    source: Option<ToolSource>,
    approval_id: Option<String>,
}
// `POST /control-plane/invoke`: executa pelo gateway e devolve `ToolResult`.
///
// Mesmos códigos do Express: 200 `executed`, 202 `pending_approval`, 400 nos
// demais status (negado/desconhecida/entrada inválida).
async fn invoke(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Json(body): Json<Value>,
) -> Response {
    let parsed = match validate_invoke_body(&body) {
        Ok(parsed) => parsed,
        Err(payload) => return (StatusCode::UNPROCESSABLE_ENTITY, Json(payload)).into_response(),
    };
    let gateway = state.gateway.as_ref();
    let ctx = tool_context(
        gateway,
        &session,
        parsed.source,
        parsed.session_id,
        parsed.approval_id.clone(),
    );
    let result = gateway
        .invoke_capability(
            &parsed.capability_id,
            parsed.input,
            &ctx,
            parsed.approval_id.as_deref(),
        )
        .await;
    let status = match result.status {
        ExecutionStatus::Executed => StatusCode::OK,
        ExecutionStatus::PendingApproval => StatusCode::ACCEPTED,
        _ => StatusCode::BAD_REQUEST,
    };
    (
        status,
        Json(serde_json::to_value(result).unwrap_or(Value::Null)),
    )
        .into_response()
}
// Corpo validado de `POST /control-plane/approvals/:id/decide`.
struct DecisionBody {
    action: DecisionAction,
    reason: Option<String>,
}
// `POST /control-plane/approvals/:id/decide` (admin): decide e, no `approve`,
// reexecuta com o contexto original do solicitante.
async fn decide_approval(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Response {
    let parsed = match validate_decision_body(&body) {
        Ok(parsed) => parsed,
        Err(payload) => return (StatusCode::UNPROCESSABLE_ENTITY, Json(payload)).into_response(),
    };
    let outcome = state
        .gateway
        .decide_approval(
            &id,
            parsed.action,
            &session.username,
            parsed.reason.as_deref(),
        )
        .await;
    let status = if outcome.ok {
        StatusCode::OK
    } else if outcome.error.as_deref() == Some("approval_not_found") {
        StatusCode::NOT_FOUND
    } else {
        StatusCode::CONFLICT
    };
    (
        status,
        Json(serde_json::to_value(outcome).unwrap_or(Value::Null)),
    )
        .into_response()
}
// `POST /control-plane/undo/latest`: desfaz a última escrita reversível.
async fn undo_latest(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Response {
    let outcome = state.gateway.undo_latest_audited(&session.username).await;
    let status = if outcome.ok {
        StatusCode::OK
    } else {
        StatusCode::CONFLICT
    };
    (
        status,
        Json(serde_json::to_value(outcome).unwrap_or(Value::Null)),
    )
        .into_response()
}
// `POST /control-plane/undo/:id`: desfaz uma entrada específica.
async fn undo_by_id(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    let outcome = state.gateway.perform_undo(&id).await;
    let status = if outcome.ok {
        StatusCode::OK
    } else {
        StatusCode::CONFLICT
    };
    (
        status,
        Json(serde_json::to_value(outcome).unwrap_or(Value::Null)),
    )
        .into_response()
}
// Corpo validado de `POST /control-plane/assistant/stream`.
struct AssistantBody {
    prompt: String,
    history: Option<Value>,
    session_id: Option<String>,
    attachments: Option<Value>,
}
// `POST /control-plane/assistant/stream` (transitória, sob flag): roda um
// turno do assistente pelo loop de ferramentas e transmite os eventos em SSE.
///
// O contrato do evento é [`AssistantEvent`] (`type` + campos): `tool_start`,
// `tool_output`, `approval_required`, `token`, `done` e `error`. Como o
// `run_tool_loop` devolve o texto ao final, o token sai em bloco único; os
// eventos de ferramenta/aprovação são ao vivo. A rota só existe com o runtime
// configurado e o provedor é OpenAI-compatible.
async fn assistant_stream(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Json(body): Json<Value>,
) -> Response {
    let Some(runtime) = state.assistant_loop.clone() else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "code": "not_found", "error": "Rota desligada." })),
        )
            .into_response();
    };
    let parsed = match validate_assistant_body(&body) {
        Ok(parsed) => parsed,
        Err(payload) => {
            return (StatusCode::UNPROCESSABLE_ENTITY, Json(payload)).into_response();
        }
    };
    // Anexos como no caminho OpenAI-compatible do Node
    // (`providerEngine.ts:1358-1363,1514-1527`): texto entra no prompt como
    // `[Anexo: nome]\nconteúdo`, PDF só deixa a nota e imagens viram partes
    // `image_url` da mensagem do usuário.
    let attachments =
        validate_multimodal_attachments(parsed.attachments.as_ref().unwrap_or(&Value::Null));
    if !attachments.errors.is_empty() && attachments.valid.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "detail": attachments.errors.join(" ") })),
        )
            .into_response();
    }
    let text_attachments_note: String = attachments
        .valid
        .iter()
        .filter(|attachment| attachment.kind == AttachmentKind::Text)
        .filter_map(|attachment| {
            attachment
                .text_content
                .as_deref()
                .map(|text| format!("\n\n[Anexo: {}]\n{}", attachment.name, text))
        })
        .collect();
    let pdf_note = if attachments
        .valid
        .iter()
        .any(|attachment| attachment.kind == AttachmentKind::Pdf)
    {
        "\n\n[Nota: PDF anexado — para análise nativa completa de PDFs, use Gemini ou Claude.]"
    } else {
        ""
    };
    let user_images: Vec<ImageAttachment> = attachments
        .valid
        .iter()
        .filter(|attachment| attachment.kind == AttachmentKind::Image)
        .filter_map(|attachment| {
            attachment
                .data_base64
                .as_ref()
                .map(|data| ImageAttachment::new(attachment.mime_type.clone(), data.clone()))
        })
        .collect();
    let prompt_with_attachments = format!("{}{}{}", parsed.prompt, text_attachments_note, pdf_note);
    // Rate limit/cota do chat antes de abrir o stream (60/min + cota diária).
    let mut activity = lock(&state.chat_activity);
    let gate = check_chat_rate_and_quota(
        &mut *activity,
        state.gateway.clock(),
        &session.username,
        Some("Limite de requisições atingido. Aguarde alguns segundos."),
    );
    drop(activity);
    if !gate.allowed {
        let status = StatusCode::from_u16(gate.status.unwrap_or(429))
            .unwrap_or(StatusCode::TOO_MANY_REQUESTS);
        let body = gate
            .body
            .map(|body| serde_json::to_value(body).unwrap_or(Value::Null))
            .unwrap_or(Value::Null);
        return (status, Json(body)).into_response();
    }
    // Contexto do turno: agente (catálogo vazio → Maestro embutido), orçamento
    // de prompt, histórico compactado e modelo resolvido, como o Node.
    let history_messages = parsed
        .history
        .as_ref()
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|item| HistoryMessage {
                    role: item.get("role").and_then(Value::as_str).map(str::to_owned),
                    content: item
                        .get("content")
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let turn = build_turn_context(&BuildTurnContextInput {
        owner_user_id: session.username.clone(),
        prompt: parsed.prompt.clone(),
        history_messages,
        now_iso: state.gateway.clock().now_iso(),
        ..BuildTurnContextInput::default()
    });
    let history = turn
        .runtime
        .history
        .iter()
        .map(|item| ChatMessage::new(item.role.as_str(), item.content.as_str()))
        .collect::<Vec<_>>();
    let model = crate::control_plane::assistant_loop::runtime_model_for(
        &turn.runtime.resolved_model.requested_model,
        &runtime.model,
    );
    let system_extra = turn.runtime.system_instruction.trim().to_owned();
    let session_key = parsed
        .session_id
        .clone()
        .filter(|id| !id.is_empty())
        .unwrap_or_else(|| session.session_id.clone());
    let memory_summary = lock(&state.domains.memory)
        .get_summary(&session.username, &session_key)
        .map(|summary| summary.summary.clone());
    let gateway = state.gateway.clone();
    let ctx = tool_context(gateway.as_ref(), &session, None, parsed.session_id, None);
    let (sender, receiver) = mpsc::unbounded_channel::<AssistantEvent>();
    let client = runtime.client.clone();
    let max_steps = runtime.max_steps;
    let fallback_clients = runtime.fallback_clients.clone();
    let prompt = prompt_with_attachments;
    tokio::spawn(async move {
        let options = AssistantLoopOptions {
            model: Some(model),
            max_steps,
            system_extra: if system_extra.is_empty() {
                None
            } else {
                Some(system_extra)
            },
            memory_summary,
            user_images,
            fallback_clients,
            ..AssistantLoopOptions::default()
        };
        let _ = run_assistant_turn(
            &client,
            gateway,
            ctx,
            &prompt,
            &history,
            &options,
            Some(sender),
        )
        .await;
    });
    let stream = futures_util::stream::unfold(receiver, |mut receiver| async move {
        receiver.recv().await.map(|event| {
            let data =
                serde_json::to_string(&event).unwrap_or_else(|_| "{\"type\":\"error\"}".to_owned());
            (Ok::<_, Infallible>(Event::default().data(data)), receiver)
        })
    });
    Sse::new(stream).into_response()
}
// Validação do corpo transitório do assistente (`prompt` obrigatório).
fn validate_assistant_body(body: &Value) -> Result<AssistantBody, Value> {
    let Some(object) = body.as_object() else {
        return Err(root_object_error(body));
    };
    let mut fields: Vec<(&'static str, String)> = Vec::new();
    let prompt = match object.get("prompt") {
        None => {
            fields.push((
                "prompt",
                "Invalid input: expected string, received undefined".to_owned(),
            ));
            None
        }
        Some(Value::String(text)) => {
            let trimmed = text.trim();
            let length = trimmed.encode_utf16().count();
            if length < 1 {
                fields.push((
                    "prompt",
                    "Too small: expected string to have >=1 characters".to_owned(),
                ));
                None
            } else if length > 8_000 {
                fields.push((
                    "prompt",
                    "Too big: expected string to have <=8000 characters".to_owned(),
                ));
                None
            } else {
                Some(trimmed.to_owned())
            }
        }
        Some(other) => {
            fields.push((
                "prompt",
                format!(
                    "Invalid input: expected string, received {}",
                    json_type_name(other)
                ),
            ));
            None
        }
    };
    let history = object.get("history").cloned();
    let session_id = optional_string_field(object, "session_id", 120, &mut fields);
    let attachments = object.get("attachments").cloned();
    reject_extra_keys(
        object,
        &["prompt", "history", "session_id", "attachments"],
        &mut fields,
    );
    if fields.is_empty() {
        Ok(AssistantBody {
            prompt: prompt.unwrap_or_default(),
            history,
            session_id,
            attachments,
        })
    } else {
        Err(validation_payload(fields))
    }
}
// Validação do `InvokeSchema` (zod v4, `.strict()`), com as mensagens do zod.
fn validate_invoke_body(body: &Value) -> Result<InvokeBody, Value> {
    let Some(object) = body.as_object() else {
        return Err(root_object_error(body));
    };
    let mut fields: Vec<(&'static str, String)> = Vec::new();
    let capability_id = match object.get("capability_id") {
        None => {
            fields.push((
                "capability_id",
                "Invalid input: expected string, received undefined".to_owned(),
            ));
            None
        }
        Some(Value::String(text)) => {
            let trimmed = text.trim();
            let length = trimmed.encode_utf16().count();
            if length < 1 {
                fields.push((
                    "capability_id",
                    "Too small: expected string to have >=1 characters".to_owned(),
                ));
                None
            } else if length > 160 {
                fields.push((
                    "capability_id",
                    "Too big: expected string to have <=160 characters".to_owned(),
                ));
                None
            } else {
                Some(trimmed.to_owned())
            }
        }
        Some(other) => {
            fields.push((
                "capability_id",
                format!(
                    "Invalid input: expected string, received {}",
                    json_type_name(other)
                ),
            ));
            None
        }
    };
    let input = object.get("input").cloned();
    let session_id = optional_string_field(object, "session_id", 120, &mut fields);
    let approval_id = optional_string_field(object, "approval_id", 120, &mut fields);
    const SOURCES: [&str; 7] = ["voice", "chat", "ui", "agent", "api", "workflow", "system"];
    let source = match object.get("source") {
        None => None,
        Some(value) => {
            let matched = value.as_str().and_then(tool_source);
            if matched.is_none() {
                let listed = SOURCES
                    .iter()
                    .map(|name| format!("\"{name}\""))
                    .collect::<Vec<_>>()
                    .join("|");
                fields.push((
                    "source",
                    format!("Invalid option: expected one of {listed}"),
                ));
            }
            matched
        }
    };
    reject_extra_keys(
        object,
        &[
            "capability_id",
            "input",
            "session_id",
            "source",
            "approval_id",
        ],
        &mut fields,
    );
    if fields.is_empty() {
        Ok(InvokeBody {
            capability_id: capability_id.unwrap_or_default(),
            input,
            session_id,
            source,
            approval_id,
        })
    } else {
        Err(validation_payload(fields))
    }
}
// Validação do `ApprovalDecisionSchema` (zod v4, `.strict()`).
fn validate_decision_body(body: &Value) -> Result<DecisionBody, Value> {
    let Some(object) = body.as_object() else {
        return Err(root_object_error(body));
    };
    let mut fields: Vec<(&'static str, String)> = Vec::new();
    let action = match object.get("action") {
        Some(Value::String(text)) if text == "approve" => Some(DecisionAction::Approve),
        Some(Value::String(text)) if text == "reject" => Some(DecisionAction::Reject),
        _ => {
            fields.push((
                "action",
                "Invalid option: expected one of \"approve\"|\"reject\"".to_owned(),
            ));
            None
        }
    };
    let reason = optional_string_field(object, "reason", 500, &mut fields);
    reject_extra_keys(object, &["action", "reason"], &mut fields);
    if fields.is_empty() {
        Ok(DecisionBody {
            action: action.unwrap_or(DecisionAction::Approve),
            reason,
        })
    } else {
        Err(validation_payload(fields))
    }
}
// Campo opcional `z.string().max(max).optional()`.
///
// `null` NÃO é ausência: o zod só aceita `undefined` para `.optional()`.
fn optional_string_field(
    object: &Map<String, Value>,
    name: &'static str,
    max: usize,
    fields: &mut Vec<(&'static str, String)>,
) -> Option<String> {
    match object.get(name) {
        None => None,
        Some(Value::String(text)) => {
            let length = text.encode_utf16().count();
            if length > max {
                fields.push((
                    name,
                    format!("Too big: expected string to have <={max} characters"),
                ));
                None
            } else {
                Some(text.clone())
            }
        }
        Some(other) => {
            fields.push((
                name,
                format!(
                    "Invalid input: expected string, received {}",
                    json_type_name(other)
                ),
            ));
            None
        }
    }
}
// `z.enum` do `source` → [`ToolSource`].
fn tool_source(value: &str) -> Option<ToolSource> {
    match value {
        "voice" => Some(ToolSource::Voice),
        "chat" => Some(ToolSource::Chat),
        "ui" => Some(ToolSource::Ui),
        "agent" => Some(ToolSource::Agent),
        "api" => Some(ToolSource::Api),
        "workflow" => Some(ToolSource::Workflow),
        "system" => Some(ToolSource::System),
        _ => None,
    }
}
// Erro de raiz do `z.object`: o valor não é objeto.
fn root_object_error(body: &Value) -> Value {
    validation_payload(vec![(
        "_root",
        format!(
            "Invalid input: expected object, received {}",
            json_type_name(body)
        ),
    )])
}
// Chaves não reconhecidas do `.strict()`, na ordem do objeto.
fn reject_extra_keys(
    object: &Map<String, Value>,
    allowed: &[&str],
    fields: &mut Vec<(&'static str, String)>,
) {
    let extras: Vec<&String> = object
        .keys()
        .filter(|key| !allowed.contains(&key.as_str()))
        .collect();
    if extras.is_empty() {
        return;
    }
    let quoted = extras
        .iter()
        .map(|key| format!("\"{key}\""))
        .collect::<Vec<_>>()
        .join(", ");
    let message = if extras.len() == 1 {
        format!("Unrecognized key: {quoted}")
    } else {
        format!("Unrecognized keys: {quoted}")
    };
    fields.push(("_root", message));
}
// `POST /control-plane/context/redact` (`ContextRedactSchema` do Express).
async fn redact(Json(body): Json<Value>) -> Response {
    match validate_redact_body(&body) {
        Ok(text) => {
            let (text, found) = redact_pii(&text);
            Json(json!({ "text": text, "found": found })).into_response()
        }
        Err(payload) => (StatusCode::UNPROCESSABLE_ENTITY, Json(payload)).into_response(),
    }
}
// Validação do zod v4 (`{text: string().min(1).max(60_000)}` + `.strict()`),
// com as mesmas mensagens e o mesmo envelope de `parseBody`.
fn validate_redact_body(body: &Value) -> Result<String, Value> {
    let Some(object) = body.as_object() else {
        return Err(validation_payload(vec![(
            "_root",
            format!(
                "Invalid input: expected object, received {}",
                json_type_name(body)
            ),
        )]));
    };
    let mut fields: Vec<(&'static str, String)> = Vec::new();
    let text = match object.get("text") {
        None => {
            fields.push((
                "text",
                "Invalid input: expected string, received undefined".to_owned(),
            ));
            None
        }
        Some(Value::String(text)) => {
            // `.max()` do zod conta unidades UTF-16 (`value.length`).
            let length = text.encode_utf16().count();
            if length < 1 {
                fields.push((
                    "text",
                    "Too small: expected string to have >=1 characters".to_owned(),
                ));
                None
            } else if length > 60_000 {
                fields.push((
                    "text",
                    "Too big: expected string to have <=60000 characters".to_owned(),
                ));
                None
            } else {
                Some(text.clone())
            }
        }
        Some(other) => {
            fields.push((
                "text",
                format!(
                    "Invalid input: expected string, received {}",
                    json_type_name(other)
                ),
            ));
            None
        }
    };
    let extras: Vec<&String> = object.keys().filter(|key| key.as_str() != "text").collect();
    if !extras.is_empty() {
        let quoted = extras
            .iter()
            .map(|key| format!("\"{key}\""))
            .collect::<Vec<_>>()
            .join(", ");
        let message = if extras.len() == 1 {
            format!("Unrecognized key: {quoted}")
        } else {
            format!("Unrecognized keys: {quoted}")
        };
        fields.push(("_root", message));
    }
    if fields.is_empty() {
        Ok(text.unwrap_or_default())
    } else {
        Err(validation_payload(fields))
    }
}
fn validation_payload(fields: Vec<(&str, String)>) -> Value {
    let mut map = Map::new();
    for (key, message) in fields {
        map.insert(key.to_owned(), Value::String(message));
    }
    json!({ "error": { "code": "validation_error", "fields": map } })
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
// Regras do `PII_RULES` do `contextService.ts`, na mesma ordem. `(?-u)`
// mantém `\b`, `\d`, `\s` e as classes com a semântica ASCII do JS (o
// `\s` do JS ainda aceita espaços Unicode; diferença documentada).
const PII_RULES: &[(&str, &str)] = &[
    ("cpf", r"(?-u)\b[0-9]{3}\.?[0-9]{3}\.?[0-9]{3}-?[0-9]{2}\b"),
    (
        "cnpj",
        r"(?-u)\b[0-9]{2}\.?[0-9]{3}\.?[0-9]{3}/?[0-9]{4}-?[0-9]{2}\b",
    ),
    ("email", r"(?i-u)\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b"),
    (
        "phone",
        r"(?-u)(?:\+?55\s*)?\(?[0-9]{2}\)?\s*9?[0-9]{4}[-.\s]?[0-9]{4}\b",
    ),
    ("credit_card", r"(?-u)\b(?:[0-9][ -]*?){13,16}\b"),
    (
        "api_key",
        r"(?-u)\b(?:sk|pk|ghp|gho|xox[baprs])[-_][A-Za-z0-9_-]{16,}\b",
    ),
];
fn redact_pii(text: &str) -> (String, Vec<&'static str>) {
    let mut output = text.to_owned();
    let mut found = Vec::new();
    for (name, pattern) in PII_RULES {
        let re = regex::Regex::new(pattern).expect("regra de PII válida");
        if re.is_match(&output) {
            found.push(*name);
            let replacement = format!("[{}_REDACTED]", name.to_ascii_uppercase());
            output = re.replace_all(&output, replacement.as_str()).into_owned();
        }
    }
    (output, found)
}
#[cfg(test)]
mod tests {
    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::control_plane::assistant_loop::AssistantRuntime;
    use crate::{build_app, state::AppState};
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use calmon_services::provider::OpenAiClient;
    use http_body_util::BodyExt;
    use std::sync::Arc;
    use tower::ServiceExt;
    const SESSION: &str = "sess-ana";
    struct Response {
        status: StatusCode,
        json: serde_json::Value,
        raw: String,
        content_type: String,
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
        let request = if let Some(body) = body {
            builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_owned()))
                .unwrap()
        } else {
            builder.body(Body::empty()).unwrap()
        };
        let response = build_app(state).oneshot(request).await.unwrap();
        let status = response.status();
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_owned();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let raw = String::from_utf8_lossy(&body).into_owned();
        let json = serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null);
        Response {
            status,
            json,
            raw,
            content_type,
        }
    }
    async fn app() -> (AppState, Fixture) {
        let fixture = FixtureBuilder::new().await.finish().await;
        (
            AppState::new("4.2.1").with_storage(fixture.db.clone()),
            fixture,
        )
    }
    fn auth_headers() -> Vec<(&'static str, &'static str)> {
        vec![("x-calmon-session", SESSION)]
    }
    #[tokio::test]
    async fn todas_as_migradas_sem_sessao_respondem_401_no_envelope() {
        let (state, _fixture) = app().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/control-plane/health"),
            (Method::GET, "/api/v1/control-plane/server/info"),
            (Method::GET, "/api/v1/control-plane/capabilities"),
            (Method::GET, "/api/v1/control-plane/commands"),
            (Method::GET, "/api/v1/control-plane/commands/help"),
            (Method::GET, "/api/v1/control-plane/undo"),
            (Method::GET, "/api/v1/control-plane/approvals"),
            (Method::POST, "/api/v1/control-plane/context/redact"),
            (Method::POST, "/api/v1/control-plane/invoke"),
            (Method::POST, "/api/v1/control-plane/undo/latest"),
            (Method::POST, "/api/v1/control-plane/undo/u1"),
            (Method::POST, "/api/v1/control-plane/approvals/a1/decide"),
            (Method::GET, "/api/v1/control-plane/mcp"),
        ] {
            let response = send(state.clone(), method, uri, &[], Some("{}")).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(response.json["code"], "unauthorized", "{uri}");
            assert!(response.json.get("error").is_none(), "{uri}");
        }
    }
    #[tokio::test]
    async fn health_reflete_o_kill_switch_do_header() {
        let (state, _fixture) = app().await;
        let mut headers = auth_headers();
        let response = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/health",
            &headers,
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["ok"], true);
        assert_eq!(response.json["kill_switch_active"], false);
        headers.push(("x-calmon-kill-switch", "1"));
        let response = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/health",
            &headers,
            None,
        )
        .await;
        assert_eq!(response.json["kill_switch_active"], true);
        let response = send(
            state,
            Method::GET,
            "/api/v1/control-plane/health",
            &[("x-calmon-session", SESSION), ("x-calmon-kill-switch", "x")],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.json["code"], "invalid_kill_switch_header");
    }
    #[tokio::test]
    async fn health_usa_as_contagens_do_manifesto() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/control-plane/health",
            &auth_headers(),
            None,
        )
        .await;
        let manifest = super::manifest();
        assert_eq!(response.json["capabilities"], manifest.capabilities.len());
        assert_eq!(response.json["commands"], manifest.commands.len());
    }
    #[tokio::test]
    async fn server_info_devolve_dados_reais_do_processo() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/control-plane/server/info",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["name"], "calmon-studio");
        assert_eq!(response.json["runtime"], "rust-axum");
        assert_eq!(response.json["version"], "4.2.1");
        assert_eq!(response.json["pid"], std::process::id());
        assert_eq!(response.json["platform"], std::env::consts::OS);
        assert_eq!(response.json["arch"], std::env::consts::ARCH);
        assert!(response.json["uptime_seconds"].is_number());
        assert!(response.json["websocket_native"].is_boolean());
        assert_eq!(response.json["storage_configured"], true);
        assert_eq!(
            response.json["capabilities"],
            super::manifest().capabilities.len()
        );
        assert_eq!(response.json["commands"], super::manifest().commands.len());
    }
    #[tokio::test]
    async fn capabilities_filtra_por_namespace_risk_e_tag() {
        let (state, _fixture) = app().await;
        let first = super::manifest().capabilities[0].clone();
        let namespace = first["namespace"].as_str().unwrap();
        let risk = first["risk"].as_str().unwrap();
        let response = send(
            state.clone(),
            Method::GET,
            &format!("/api/v1/control-plane/capabilities?namespace={namespace}&risk={risk}"),
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let expected = super::manifest()
            .capabilities
            .iter()
            .filter(|capability| {
                capability["namespace"].as_str() == Some(namespace)
                    && capability["risk"].as_str() == Some(risk)
            })
            .count();
        assert_eq!(response.json["total"], expected);
        let namespaces = response.json["namespaces"].as_array().unwrap();
        assert!(namespaces.iter().any(|value| value == namespace));
    }
    #[tokio::test]
    async fn capabilities_por_prefixo_de_id_e_tag() {
        let (state, _fixture) = app().await;
        let id = super::manifest().capabilities[0]["id"].as_str().unwrap();
        let prefix = id.split('.').next().unwrap();
        let response = send(
            state,
            Method::GET,
            &format!("/api/v1/control-plane/capabilities?namespace={prefix}"),
            &auth_headers(),
            None,
        )
        .await;
        let expected = super::manifest()
            .capabilities
            .iter()
            .filter(|capability| {
                capability["namespace"].as_str() == Some(prefix)
                    || capability["id"]
                        .as_str()
                        .unwrap()
                        .starts_with(&format!("{prefix}."))
            })
            .count();
        assert_eq!(response.json["total"], expected);
    }
    #[tokio::test]
    async fn commands_e_help_espelham_o_manifesto() {
        let (state, _fixture) = app().await;
        let commands = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/commands",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(commands.status, StatusCode::OK);
        assert_eq!(commands.json["total"], super::manifest().commands.len());
        let help = send(
            state,
            Method::GET,
            "/api/v1/control-plane/commands/help",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(help.status, StatusCode::OK);
        assert_eq!(
            help.json["groups"].as_array().unwrap().len(),
            super::manifest().command_groups.len()
        );
    }
    #[tokio::test]
    async fn mcp_get_e_estatico() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::GET,
            "/api/v1/control-plane/mcp",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["protocolVersion"], "2025-06-18");
        assert_eq!(response.json["endpoint"], "/control-plane/mcp");
        assert_eq!(response.json["tools"], super::manifest().capabilities.len());
    }
    #[tokio::test]
    async fn undo_respeita_limit_como_o_slice_do_js() {
        let (state, _fixture) = app().await;
        for module in ["design", "agents", "chat"] {
            let response = send(
                state.clone(),
                Method::POST,
                "/api/v1/control-plane/invoke",
                &auth_headers(),
                Some(&format!(
                    r#"{{"capability_id":"studio.navigation.open","input":{{"module_id":"{module}"}}}}"#
                )),
            )
            .await;
            assert_eq!(response.status, StatusCode::OK);
        }
        for (limit, expected) in [
            ("2", 2usize),
            ("abc", 3),
            ("0", 3),
            ("-5", 0),
            ("2.9", 2),
            ("100", 3),
        ] {
            let response = send(
                state.clone(),
                Method::GET,
                &format!("/api/v1/control-plane/undo?limit={limit}"),
                &auth_headers(),
                None,
            )
            .await;
            assert_eq!(response.status, StatusCode::OK, "limit={limit}");
            assert_eq!(
                response.json["entries"].as_array().unwrap().len(),
                expected,
                "limit={limit}"
            );
        }
        let response = send(
            state,
            Method::GET,
            "/api/v1/control-plane/undo",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(
            response.json["entries"][0]["label"],
            "Fechar Chat e Conversas"
        );
    }
    #[tokio::test]
    async fn approvals_filtra_por_status() {
        let (state, _fixture) = app().await;
        let mut ids = Vec::new();
        for _ in 0..2 {
            let pending = send(
                state.clone(),
                Method::POST,
                "/api/v1/control-plane/invoke",
                &auth_headers(),
                Some(r#"{"capability_id":"studio.system.kill_switch","input":{"active":false}}"#),
            )
            .await;
            assert_eq!(pending.status, StatusCode::ACCEPTED);
            ids.push(
                pending.json["approval"]["id"]
                    .as_str()
                    .expect("id")
                    .to_owned(),
            );
        }
        let pending = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/approvals",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(pending.json["approvals"].as_array().unwrap().len(), 2);
        let all = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/approvals?status=all",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(all.json["approvals"].as_array().unwrap().len(), 2);
        let executed = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/approvals?status=executed",
            &auth_headers(),
            None,
        )
        .await;
        assert!(executed.json["approvals"].as_array().unwrap().is_empty());
        let decided = send(
            state.clone(),
            Method::POST,
            &format!("/api/v1/control-plane/approvals/{}/decide", ids[0]),
            &auth_headers(),
            Some(r#"{"action":"reject"}"#),
        )
        .await;
        assert_eq!(decided.status, StatusCode::OK);
        let rejected = send(
            state,
            Method::GET,
            "/api/v1/control-plane/approvals?status=rejected",
            &auth_headers(),
            None,
        )
        .await;
        let rejected = rejected.json["approvals"].as_array().unwrap();
        assert_eq!(rejected.len(), 1);
        assert_eq!(rejected[0]["id"], ids[0]);
    }
    #[tokio::test]
    async fn redact_espelha_as_regras_de_pii() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/control-plane/context/redact",
            &auth_headers(),
            Some(r#"{"text":"CPF 123.456.789-00, email a.b@example.com, chave sk-abcdefghijklmnopqrst"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.json["text"],
            "CPF [CPF_REDACTED], email [EMAIL_REDACTED], chave [API_KEY_REDACTED]"
        );
        assert_eq!(
            response.json["found"],
            serde_json::json!(["cpf", "email", "api_key"])
        );
    }
    #[tokio::test]
    async fn redact_invalido_422_com_o_envelope_do_parse_body() {
        let (state, _fixture) = app().await;
        let missing = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/context/redact",
            &auth_headers(),
            Some("{}"),
        )
        .await;
        assert_eq!(missing.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(missing.json["error"]["code"], "validation_error");
        assert_eq!(
            missing.json["error"]["fields"]["text"],
            "Invalid input: expected string, received undefined"
        );
        let extra = send(
            state,
            Method::POST,
            "/api/v1/control-plane/context/redact",
            &auth_headers(),
            Some(r#"{"text":"x","extra":1}"#),
        )
        .await;
        assert_eq!(extra.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            extra.json["error"]["fields"]["_root"],
            "Unrecognized key: \"extra\""
        );
    }
    #[tokio::test]
    async fn redact_cookie_sem_csrf_403_e_troca_de_senha_403() {
        let (state, _fixture) = app().await;
        let csrf = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/context/redact",
            &[("cookie", "calmon_session=sess-ana")],
            Some(r#"{"text":"x"}"#),
        )
        .await;
        assert_eq!(csrf.status, StatusCode::FORBIDDEN);
        assert_eq!(csrf.json["code"], "forbidden");
        assert!(csrf.json.get("error").is_none());
        let password = send(
            state,
            Method::POST,
            "/api/v1/control-plane/context/redact",
            &[("x-calmon-session", "sess-dora-troca")],
            Some(r#"{"text":"x"}"#),
        )
        .await;
        assert_eq!(password.status, StatusCode::FORBIDDEN);
        assert_eq!(password.json["code"], "password_change_required");
    }
    #[tokio::test]
    async fn redact_cookie_com_double_submit_passa() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/control-plane/context/redact",
            &[
                ("cookie", "calmon_session=sess-ana; calmon_csrf=token"),
                ("x-csrf-token", "token"),
            ],
            Some(r#"{"text":"sem pii"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["text"], "sem pii");
    }
    #[tokio::test]
    async fn invoke_executa_pelo_gateway() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/control-plane/invoke",
            &auth_headers(),
            Some(r#"{"capability_id":"studio.navigation.list"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["ok"], true);
        assert_eq!(response.json["status"], "executed");
        assert_eq!(response.json["capabilityId"], "studio.navigation.list");
        assert_eq!(
            response.json["output"]["modules"].as_array().map(Vec::len),
            Some(32)
        );
        assert!(response.json["requestId"]
            .as_str()
            .is_some_and(|id| id.starts_with("req_")));
    }
    #[tokio::test]
    async fn invoke_entrada_invalida_422_com_mensagens_do_zod() {
        let (state, _fixture) = app().await;
        let small = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/invoke",
            &auth_headers(),
            Some(r#"{"capability_id":"   "}"#),
        )
        .await;
        assert_eq!(small.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(small.json["error"]["code"], "validation_error");
        assert_eq!(
            small.json["error"]["fields"]["capability_id"],
            "Too small: expected string to have >=1 characters"
        );
        let missing = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/invoke",
            &auth_headers(),
            Some(r#"{"x":1}"#),
        )
        .await;
        assert_eq!(
            missing.json["error"]["fields"]["capability_id"],
            "Invalid input: expected string, received undefined"
        );
        assert_eq!(
            missing.json["error"]["fields"]["_root"],
            "Unrecognized key: \"x\""
        );
        let source = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/invoke",
            &auth_headers(),
            Some(r#"{"capability_id":"studio.navigation.list","source":"foo"}"#),
        )
        .await;
        assert_eq!(
            source.json["error"]["fields"]["source"],
            "Invalid option: expected one of \"voice\"|\"chat\"|\"ui\"|\"agent\"|\"api\"|\"workflow\"|\"system\""
        );
        let root = send(
            state,
            Method::POST,
            "/api/v1/control-plane/invoke",
            &auth_headers(),
            Some("[]"),
        )
        .await;
        assert_eq!(
            root.json["error"]["fields"]["_root"],
            "Invalid input: expected object, received array"
        );
    }
    #[tokio::test]
    async fn invoke_capacidade_desconhecida_400() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/control-plane/invoke",
            &auth_headers(),
            Some(r#"{"capability_id":"nao.existe"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.json["status"], "failed");
        assert_eq!(
            response.json["error"],
            "Capacidade desconhecida: nao.existe"
        );
    }
    #[tokio::test]
    async fn invoke_destrutiva_202_e_decide_admin_executa() {
        let (state, _fixture) = app().await;
        let pending = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/invoke",
            &auth_headers(),
            Some(r#"{"capability_id":"studio.system.kill_switch","input":{"active":false}}"#),
        )
        .await;
        assert_eq!(pending.status, StatusCode::ACCEPTED);
        assert_eq!(pending.json["status"], "pending_approval");
        let approval_id = pending.json["approval"]["id"]
            .as_str()
            .expect("id da aprovação")
            .to_owned();
        // Autoaprovação não autoriza: pendente continua pendente.
        let self_approved = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/invoke",
            &auth_headers(),
            Some(&format!(
                r#"{{"capability_id":"studio.system.kill_switch","input":{{"active":false}},"approval_id":"{approval_id}"}}"#
            )),
        )
        .await;
        assert_eq!(self_approved.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            self_approved.json["code"],
            "approval_pending_human_decision"
        );
        let decide_uri = format!("/api/v1/control-plane/approvals/{approval_id}/decide");
        let forbidden = send(
            state.clone(),
            Method::POST,
            &decide_uri,
            &[("x-calmon-session", "sess-carla")],
            Some(r#"{"action":"approve"}"#),
        )
        .await;
        assert_eq!(forbidden.status, StatusCode::FORBIDDEN);
        let decided = send(
            state.clone(),
            Method::POST,
            &decide_uri,
            &auth_headers(),
            Some(r#"{"action":"approve","reason":"teste"}"#),
        )
        .await;
        assert_eq!(decided.status, StatusCode::OK);
        assert_eq!(decided.json["ok"], true);
        assert_eq!(decided.json["result"]["status"], "executed");
        assert_eq!(
            decided.json["result"]["output"]["kill_switch_active"],
            false
        );
        assert!(decided.json["approval"]["execution"]["undoId"].is_string());
        let again = send(
            state,
            Method::POST,
            &decide_uri,
            &auth_headers(),
            Some(r#"{"action":"approve"}"#),
        )
        .await;
        assert_eq!(again.status, StatusCode::CONFLICT);
        let unknown = send(
            app().await.0,
            Method::POST,
            "/api/v1/control-plane/approvals/apr_inexistente/decide",
            &auth_headers(),
            Some(r#"{"action":"reject"}"#),
        )
        .await;
        assert_eq!(unknown.status, StatusCode::NOT_FOUND);
        assert_eq!(unknown.json["error"], "approval_not_found");
    }
    #[tokio::test]
    async fn decide_corpo_invalido_422() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/control-plane/approvals/apr_x/decide",
            &auth_headers(),
            Some(r#"{"action":"maybe","extra":1}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            response.json["error"]["fields"]["action"],
            "Invalid option: expected one of \"approve\"|\"reject\""
        );
        assert_eq!(
            response.json["error"]["fields"]["_root"],
            "Unrecognized key: \"extra\""
        );
    }
    #[tokio::test]
    async fn undo_latest_e_por_id_executam_o_ledger_do_gateway() {
        let (state, _fixture) = app().await;
        let empty = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/undo/latest",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(empty.status, StatusCode::CONFLICT);
        assert_eq!(empty.json["error"], "undo_empty");
        let opened = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/invoke",
            &auth_headers(),
            Some(r#"{"capability_id":"studio.navigation.open","input":{"module_id":"design"}}"#),
        )
        .await;
        assert_eq!(opened.status, StatusCode::OK);
        let undo_id = opened.json["undoId"]
            .as_str()
            .expect("undo registrado")
            .to_owned();
        let latest = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/undo/latest",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(latest.status, StatusCode::OK);
        assert_eq!(latest.json["ok"], true);
        assert_eq!(latest.json["entry"]["label"], "Fechar Design Studio");
        let again = send(
            state.clone(),
            Method::POST,
            &format!("/api/v1/control-plane/undo/{undo_id}"),
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(again.status, StatusCode::CONFLICT);
        assert_eq!(again.json["error"], "already_undone");
        let unknown = send(
            state,
            Method::POST,
            "/api/v1/control-plane/undo/undo_inexistente",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(unknown.status, StatusCode::CONFLICT);
        assert_eq!(unknown.json["error"], "undo_not_found");
    }
    #[tokio::test]
    async fn assistant_stream_so_existe_com_runtime() {
        let (state, _fixture) = app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/control-plane/assistant/stream",
            &auth_headers(),
            Some(r#"{"prompt":"olá"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::NOT_FOUND);
    }
    #[tokio::test]
    async fn assistant_stream_valida_corpo_e_transmite_sse() {
        let (state, _fixture) = app().await;
        let state = state.with_assistant_loop(assistant_runtime());
        let uri = "/api/v1/control-plane/assistant/stream";
        let unauthorized = send(
            state.clone(),
            Method::POST,
            uri,
            &[],
            Some(r#"{"prompt":"olá"}"#),
        )
        .await;
        assert_eq!(unauthorized.status, StatusCode::UNAUTHORIZED);
        let invalid = send(
            state.clone(),
            Method::POST,
            uri,
            &auth_headers(),
            Some("{}"),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            invalid.json["error"]["fields"]["prompt"],
            "Invalid input: expected string, received undefined"
        );
        // Provedor inalcançável: o loop publica o erro no SSE e encerra.
        let sse = send(
            state,
            Method::POST,
            uri,
            &auth_headers(),
            Some(r#"{"prompt":"olá","history":[{"role":"user","content":"oi"}]}"#),
        )
        .await;
        assert_eq!(sse.status, StatusCode::OK);
        assert!(sse.content_type.starts_with("text/event-stream"));
        assert!(sse.raw.contains("\"type\":\"error\""), "{}", sse.raw);
    }
    fn assistant_runtime() -> Arc<AssistantRuntime> {
        Arc::new(AssistantRuntime {
            client: OpenAiClient::builder("http://127.0.0.1:1/v1", "test")
                .build()
                .expect("cliente de teste"),
            model: "test-model".to_owned(),
            max_steps: 2,
            fallback_clients: Vec::new(),
            is_local: false,
        })
    }
    #[tokio::test]
    async fn assistant_stream_valida_anexos_e_aceita_imagem() {
        let (state, _fixture) = app().await;
        let state = state.with_assistant_loop(assistant_runtime());
        let uri = "/api/v1/control-plane/assistant/stream";
        let invalid = send(
            state.clone(),
            Method::POST,
            uri,
            &auth_headers(),
            Some(
                r#"{"prompt":"olá","attachments":[{"name":"x.zip","mimeType":"application/zip","dataBase64":"AAAA"}]}"#,
            ),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert!(invalid.json["detail"]
            .as_str()
            .is_some_and(|detail| !detail.is_empty()));
        // Anexo válido não é mais recusado: segue ao loop e o provedor
        // inalcançável do fixture vira evento SSE de erro.
        let valid = send(
            state,
            Method::POST,
            uri,
            &auth_headers(),
            Some(
                r#"{"prompt":"olá","attachments":[{"name":"print.png","mimeType":"image/png","dataBase64":"iVBORw0KGgo="}]}"#,
            ),
        )
        .await;
        assert_eq!(valid.status, StatusCode::OK);
        assert!(valid.raw.contains("\"type\":\"error\""), "{}", valid.raw);
    }
    #[tokio::test]
    async fn assistant_stream_bloqueia_por_rate_limit() {
        use crate::control_plane::chat_guard::RateLimitBucket;
        let (state, _fixture) = app().await;
        let state = state.with_assistant_loop(assistant_runtime());
        {
            let mut store = super::lock(&state.chat_activity);
            store.seed_rate_bucket(
                "chat",
                "ana",
                RateLimitBucket {
                    count: 60,
                    reset_at_ms: state.gateway.clock().now_ms() + 60_000,
                },
            );
        }
        let response = send(
            state,
            Method::POST,
            "/api/v1/control-plane/assistant/stream",
            &auth_headers(),
            Some(r#"{"prompt":"olá"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(
            response.json["detail"],
            "Limite de requisições atingido. Aguarde alguns segundos."
        );
    }
    #[tokio::test]
    async fn commands_resolve_e_execute_pelo_motor_real() {
        let (state, _fixture) = app().await;
        let resolve = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/commands/resolve",
            &auth_headers(),
            Some(r#"{"text":"abre o design studio"}"#),
        )
        .await;
        assert_eq!(resolve.status, StatusCode::OK);
        assert_eq!(resolve.json["text"], "abre o design studio");
        assert_eq!(resolve.json["match"]["command"]["id"], "nav.open");
        assert_eq!(resolve.json["match"]["args"]["module_id"], "design");
        assert_eq!(resolve.json["alternatives"], serde_json::json!([]));
        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/commands/resolve",
            &auth_headers(),
            Some(r#"{"text":"  ","extra":1}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            invalid.json["error"]["fields"]["text"],
            "Too small: expected string to have >=1 characters"
        );
        assert_eq!(
            invalid.json["error"]["fields"]["_root"],
            "Unrecognized key: \"extra\""
        );
        let unknown = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/commands/execute",
            &auth_headers(),
            Some(r#"{"text":"xyz aleatório"}"#),
        )
        .await;
        assert_eq!(unknown.status, StatusCode::NOT_FOUND);
        assert_eq!(unknown.json["error"], "command_not_found");
        let disambiguation = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/commands/execute",
            &auth_headers(),
            Some(r#"{"text":"abre o zz"}"#),
        )
        .await;
        assert_eq!(disambiguation.status, StatusCode::OK);
        assert_eq!(disambiguation.json["status"], "disambiguation");
        assert_eq!(disambiguation.json["match"]["commandId"], "nav.open");
        assert_eq!(
            disambiguation.json["disambiguation"]["questionPt"],
            "Qual módulo você quer abrir?"
        );
        let local = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/commands/execute",
            &auth_headers(),
            Some(r#"{"text":"cancela"}"#),
        )
        .await;
        assert_eq!(local.json["status"], "handled_locally");
        assert_eq!(local.json["commandId"], "universal.cancel");
        let executed = send(
            state,
            Method::POST,
            "/api/v1/control-plane/commands/execute",
            &auth_headers(),
            Some(r#"{"text":"lista os módulos","source":"chat"}"#),
        )
        .await;
        assert_eq!(executed.status, StatusCode::OK);
        assert_eq!(executed.json["status"], "executed");
        assert_eq!(executed.json["commandId"], "nav.list");
        assert_eq!(
            executed.json["result"]["output"]["modules"]
                .as_array()
                .map(Vec::len),
            Some(32)
        );
    }
    #[tokio::test]
    async fn contexto_memoria_autonomia_e_metricas_pelo_gateway() {
        let (state, _fixture) = app().await;
        let snapshot = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/context/snapshot",
            &auth_headers(),
            Some(r#"{"app":"Editor","window_title":"nota.txt","text":"email a@b.com"}"#),
        )
        .await;
        assert_eq!(snapshot.status, StatusCode::OK);
        assert_eq!(
            snapshot.json["snapshot"]["piiFound"],
            serde_json::json!(["email"])
        );
        assert_eq!(snapshot.json["snapshot"]["text"], "email [EMAIL_REDACTED]");
        let described = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/context",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(described.json["available"], true);
        assert!(described.json["summary"]
            .as_str()
            .unwrap_or_default()
            .starts_with("App: Editor | Janela: nota.txt."));
        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/context/snapshot",
            &auth_headers(),
            Some(r#"{"app":5}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            invalid.json["error"]["fields"]["app"],
            "Invalid input: expected string, received number"
        );
        let summarized = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/memory/summarize",
            &auth_headers(),
            Some(r#"{"session_id":"s1","turns":[{"role":"user","content":"Preciso revisar o build."}]}"#),
        )
        .await;
        assert_eq!(summarized.status, StatusCode::OK);
        assert!(summarized.json["summary"]["summary"]
            .as_str()
            .unwrap_or_default()
            .starts_with("Sessão com 1 turno(s)."));
        let list = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/memory/summaries",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(list.json["summaries"].as_array().unwrap().len(), 1);
        let item = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/memory/summaries/s1",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(item.json["summary"]["turnCount"], 1);
        let missing = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/memory/summaries/nao_existe",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.json["error"], "summary_not_found");
        let set = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/autonomy",
            &auth_headers(),
            Some(r#"{"capability_id":"studio.navigation.open","override":"ask_approval"}"#),
        )
        .await;
        assert_eq!(set.status, StatusCode::OK);
        assert_eq!(set.json["override"], "ask_approval");
        let unknown = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/autonomy",
            &auth_headers(),
            Some(r#"{"capability_id":"nao.existe","override":"autonomous"}"#),
        )
        .await;
        assert_eq!(unknown.status, StatusCode::NOT_FOUND);
        let autonomy = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/autonomy",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(
            autonomy.json["overrides"][0]["capabilityId"],
            "studio.navigation.open"
        );
        assert!(autonomy.json["recommendations"].is_array());
        // Uma execução pelo gateway alimenta as métricas.
        let invoked = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/invoke",
            &auth_headers(),
            Some(r#"{"capability_id":"studio.navigation.list"}"#),
        )
        .await;
        assert_eq!(invoked.status, StatusCode::OK);
        let metrics = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/metrics/summary",
            &auth_headers(),
            None,
        )
        .await;
        assert!(metrics.json["total"].as_u64().unwrap_or(0) >= 1);
        let trace = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/metrics/trace?limit=1",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(trace.json["trace"].as_array().unwrap().len(), 1);
        let loops = send(
            state,
            Method::GET,
            "/api/v1/control-plane/metrics/loops",
            &auth_headers(),
            None,
        )
        .await;
        assert!(loops.json["loops"].as_array().unwrap().is_empty());
    }
    #[tokio::test]
    async fn live_abre_lista_muta_interrompe_e_fecha() {
        let (state, _fixture) = app().await;
        let opened = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/live/session",
            &auth_headers(),
            Some(r#"{"mode":"focus"}"#),
        )
        .await;
        assert_eq!(opened.status, StatusCode::OK);
        assert_eq!(opened.json["session"]["mode"], "focus");
        assert_eq!(opened.json["session"]["status"], "active");
        assert!(opened.json["ephemeralToken"]
            .as_str()
            .unwrap_or_default()
            .starts_with("eph_"));
        let id = opened.json["session"]["id"]
            .as_str()
            .expect("id")
            .to_owned();
        let sessions = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/live/sessions",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(sessions.json["sessions"].as_array().unwrap().len(), 1);
        let muted = send(
            state.clone(),
            Method::POST,
            &format!("/api/v1/control-plane/live/session/{id}/mute"),
            &auth_headers(),
            Some(r#"{"muted":true}"#),
        )
        .await;
        assert_eq!(muted.json["session"]["status"], "muted");
        let invalid = send(
            state.clone(),
            Method::POST,
            &format!("/api/v1/control-plane/live/session/{id}/mute"),
            &auth_headers(),
            Some(r#"{"muted":"sim"}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        let interrupted = send(
            state.clone(),
            Method::POST,
            &format!("/api/v1/control-plane/live/session/{id}/interrupt"),
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(interrupted.json["budget_ms"], 150);
        let mode = send(
            state.clone(),
            Method::POST,
            &format!("/api/v1/control-plane/live/session/{id}/mode"),
            &auth_headers(),
            Some(r#"{"mode":"discreet"}"#),
        )
        .await;
        assert_eq!(mode.json["session"]["mode"], "discreet");
        let item = send(
            state.clone(),
            Method::GET,
            &format!("/api/v1/control-plane/live/session/{id}"),
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(item.json["session"]["id"], id);
        let closed = send(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/control-plane/live/session/{id}"),
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(closed.json["session"]["status"], "closed");
        let missing = send(
            state,
            Method::GET,
            "/api/v1/control-plane/live/session/live_inexistente",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.json["error"], "session_not_found");
    }
    #[tokio::test]
    async fn mcp_post_fala_json_rpc_pelo_gateway() {
        let (state, _fixture) = app().await;
        let ping = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/mcp",
            &auth_headers(),
            Some(r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#),
        )
        .await;
        assert_eq!(ping.status, StatusCode::OK);
        assert_eq!(ping.json["result"], serde_json::json!({}));
        let call = send(
            state,
            Method::POST,
            "/api/v1/control-plane/mcp",
            &auth_headers(),
            Some(r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"studio.navigation.list","arguments":{}}}"#),
        )
        .await;
        assert_eq!(call.json["result"]["_meta"]["status"], "executed");
        assert_eq!(call.json["result"]["isError"], false);
    }
    #[tokio::test]
    async fn proatividade_status_fila_tick_e_snooze() {
        let (state, _fixture) = app().await;
        let status = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/proactivity",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(status.status, StatusCode::OK);
        assert_eq!(status.json["preferences"]["enabled"], true);
        assert_eq!(status.json["preferences"]["min_interval_minutes"], 30);
        let configure = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/proactivity/configure",
            &auth_headers(),
            Some(r#"{"min_interval_minutes":5,"quiet_hours_start":0,"quiet_hours_end":0}"#),
        )
        .await;
        assert_eq!(configure.status, StatusCode::OK);
        assert_eq!(configure.json["min_interval_minutes"], 5);
        let suggest = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/proactivity/suggest",
            &auth_headers(),
            Some(r#"{"title":"Revisar build"}"#),
        )
        .await;
        assert_eq!(suggest.status, StatusCode::OK);
        assert_eq!(suggest.json["allowed"], true);
        assert!(suggest.json["suggestion"]["id"]
            .as_str()
            .unwrap_or_default()
            .starts_with("sug_"));
        let missing_title = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/proactivity/queue",
            &auth_headers(),
            Some("{}"),
        )
        .await;
        assert_eq!(missing_title.status, StatusCode::BAD_REQUEST);
        assert_eq!(missing_title.json["error"], "title_required");
        let queued = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/proactivity/queue",
            &auth_headers(),
            Some(r#"{"title":"Lembrete","id":"m1"}"#),
        )
        .await;
        assert_eq!(queued.status, StatusCode::CREATED);
        assert_eq!(queued.json["candidate"]["id"], "m1");
        let queue = send(
            state.clone(),
            Method::GET,
            "/api/v1/control-plane/proactivity/queue",
            &auth_headers(),
            None,
        )
        .await;
        assert_eq!(queue.json["candidates"].as_array().unwrap().len(), 1);
        assert_eq!(queue.json["preview"]["pending"], 1);
        let tick = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/proactivity/tick",
            &auth_headers(),
            Some(r#"{"automatic":false}"#),
        )
        .await;
        assert_eq!(tick.status, StatusCode::OK);
        assert_eq!(tick.json["scanned"], 1);
        let snooze = send(
            state.clone(),
            Method::POST,
            "/api/v1/control-plane/proactivity/snooze",
            &auth_headers(),
            Some(r#"{"minutes":30}"#),
        )
        .await;
        assert!(snooze.json["snoozed_until"]
            .as_str()
            .unwrap_or_default()
            .ends_with('Z'));
        let invalid = send(
            state,
            Method::POST,
            "/api/v1/control-plane/proactivity/snooze",
            &auth_headers(),
            Some(r#"{"minutes":1.5}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            invalid.json["error"]["fields"]["minutes"],
            "Invalid input: expected int, received number"
        );
    }
}
