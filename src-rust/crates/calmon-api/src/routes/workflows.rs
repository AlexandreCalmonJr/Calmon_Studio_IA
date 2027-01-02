// Domínio `workflows` (server/routes/workflowsRouter.ts) — Lotes D e F da Fase 4.
// ## Enumeração das 10 rotas
// | Rota | Situação | Motivo |
// |---|---|---|
// | `GET /api/v1/office/state` | **migrada** | só lê `serverState.officeAgentStatuses`/`activeRoundtable`/`recentRoundtables` (estado via headers) |
// | `GET /api/v1/workflows` | **migrada standalone** | lê snapshots `saved_workflows`/`workflow_runs` do SQLite via `WorkflowsRepository` + `workflowTemplates` estático; `?limit=` 1..60 como o Node |
// | `POST /api/v1/workflows` | **migrada sob flag** | escrita no SQLite (snapshot + espelho `workflows`); `CALMON_RUST_WRITES=workflows` |
// | `POST /api/v1/workflows/generate` | **migrada sob flag** | parser determinístico do Flow Architect (sem IA) + escrita |
// | `PUT /api/v1/workflows/:id` | **migrada sob flag** | muta o fluxo do snapshot e persiste |
// | `DELETE /api/v1/workflows/:id` | **migrada sob flag** | remove do snapshot e persiste |
// | `POST /api/v1/workflows/:id/cancel` | **migrada** | só marca a execução ativa do processo (sem SQLite) |
// | `POST /api/v1/office/roundtable` | **migrada** | deliberação no runtime OpenAI-compatible; veredito no Cérebro sob lease `workflows`; eventos WS pela ponte Axum → Express |
// | `POST /api/v1/workflows/:id/run` | **migrada sob flag** | executa os nós (IA no runtime OpenAI-compatible), grava fluxo/execuções/cérebro no snapshot sob lease; eventos WS de progresso pela ponte |
// | `POST /api/v1/artifacts/generate` | **migrada** | fábrica de artefatos (PPTX/PDF/PNG) no runtime OpenAI-compatible; o motor portado devolve o payload estruturado |
// ## Escrita (Lote F)
// Por padrão o Node é o **único escritor**: as 4 rotas de CRUD ficam no Express
// e o Axum nem as expõe (o teste de fronteira garante 404/405). Com
// `CALMON_RUST_WRITES` contendo `workflows` (porta G9), as mesmas 4 rotas
// existem aqui e cada escrita roda sob o lease do [`crate::writer::DomainWriter`]
// com uma conexão gravável de vida curta e `BEGIN IMMEDIATE`; o proxy do
// Express não cai no handler Express. `POST /workflows/:id/run` também
// roda a IA no runtime injetado. `POST /office/roundtable` foi migrada junto:
// delibera no mesmo runtime, grava o veredito em `brain_memories` sob o lease
// `workflows` e emite os eventos WS pela ponte; o estado em memória do
// escritório (`officeAgentStatuses`, `activeRoundtable`, `recentRoundtables`)
// continua no Express.
// A leitura de `/workflows` consulta diretamente os snapshots SQLite. Apenas
// `/office/state` ainda recebe o estado atual do Node por headers internos
// injetados pelo proxy (`server.ts`), com teto de tamanho e validação; nada é
// truncado — se o estado não couber, o header é omitido e o Axum responde 503.
// `GET /workflows` também devolve `templates`. A lista é uma constante privada
// de `workflowsRouter.ts` (não exportada), então o proxy não consegue
// repassá-la sem editar o router; ela foi portada para [`WORKFLOW_TEMPLATES_JSON`]
// e o contrato Express × Axum compara os dois lados byte a byte, impedindo
// divergência silenciosa. O Axum aplica os mesmos cortes de leitura do Express:
// `workflowRuns` em 20 e `recentRoundtables` em 6.
use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, SessionUser,
};
use crate::control_plane::artifact_engine::{
    generate_structured_artifact, run_roundtable_deliberation, ArtifactKind, RoundtableInput,
    RoundtableParticipant, RoundtableSession, StructuredArtifactInput, StructuredArtifactPayload,
    DEFAULT_ROUNDTABLE_ROLES,
};
use crate::control_plane::domains::text::{is_js_whitespace, slice_utf16};
use crate::error::ApiError;
use crate::state::AppState;
use axum::extract::{Extension, Path, RawQuery, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use calmon_contracts::{DetailCodeError, OfficeStateResponse, WorkflowsResponse};
use calmon_storage::{BrainRepository, WorkflowError, WorkflowsRepository};
use serde_json::Value;
// `Array.from(serverState.officeAgentStatuses.values())` serializado pelo proxy.
const OFFICE_STATUSES_HEADER: &str = "x-calmon-office-statuses";
// `serverState.activeRoundtable` (`RoundtableSession | null`) serializado pelo proxy.
const ACTIVE_ROUNDTABLE_HEADER: &str = "x-calmon-active-roundtable";
// `serverState.recentRoundtables` serializado pelo proxy (o Axum corta em 6).
const RECENT_ROUNDTABLES_HEADER: &str = "x-calmon-recent-roundtables";
// Status do escritório: um objeto pequeno por agente.
pub const MAX_OFFICE_STATUSES_HEADER_BYTES: usize = 8_192;
// Uma sessão de mesa redonda pode ser grande, mas ainda cabe no teto.
pub const MAX_ACTIVE_ROUNDTABLE_HEADER_BYTES: usize = 8_192;
// Até 6 sessões recentes (o Axum corta depois de validar).
pub const MAX_RECENT_ROUNDTABLES_HEADER_BYTES: usize = 12_288;
// Cópia fiel de `workflowTemplates` (server/routes/workflowsRouter.ts:32-78).
///
// A constante é privada no Express; o contrato do domínio compara esta lista
// com a do Node byte a byte. Ordem de campos igual à do objeto original.
pub const WORKFLOW_TEMPLATES_JSON: &str = r#"[
  {"id":"tpl-morning-briefing","name":"Resumo Matinal do Dia","category":"Dia a Dia","description":"Todo dia às 07h30 reúne prioridades, compromissos, lembretes e um resumo rápido para começar o dia.","schedule_cron":"30 7 * * 1-5","schedule_label":"Seg-Sex às 07:30","prompt_seed":"Todo dia útil às 7h30 quero um resumo matinal com minhas prioridades, tarefas do dia e lembretes salvo no cérebro"},
  {"id":"tpl-kira-audit","name":"Verificador de Links & Golpes","category":"Segurança","description":"Kira inspeciona links, boletos e PDFs recentes em busca de golpes, phishing e vazamento de dados pessoais.","schedule_cron":"0 18 * * 5","schedule_label":"Toda sexta às 18:00","prompt_seed":"Toda sexta às 18h a Kira verifica links suspeitos, golpes e PDFs recentes e registra o relatório de proteção no cérebro"},
  {"id":"tpl-spreadsheet-report","name":"Gerador de Relatório em Planilha","category":"Finanças & Planilhas","description":"Iris consolida receitas, despesas e indicadores semanais em uma planilha organizada com totais.","schedule_cron":"0 19 * * 0","schedule_label":"Todo domingo às 19:00","prompt_seed":"Todo domingo às 19h a Iris consolida meus gastos e metas em um relatório de planilha organizado e salva no cérebro"},
  {"id":"tpl-daily-english","name":"Monitor de Estudos & Inglês","category":"Estudos","description":"Clara prepara revisões curtas, 5 expressões práticas de inglês e acompanha sua evolução diária.","schedule_cron":"0 8 * * *","schedule_label":"Diariamente às 08:00","prompt_seed":"Todo dia às 8h quero que a Clara prepare um bloco de estudos com 5 expressões práticas de inglês e revisão rápida salvo no cérebro"},
  {"id":"tpl-research-pptx","name":"Pesquisa Web + Slides PowerPoint","category":"Produtividade","description":"Atlas pesquisa tendências atualizadas e Dante gera uma apresentação executiva .pptx pronta.","schedule_cron":"0 9 * * 1","schedule_label":"Toda segunda às 09:00","prompt_seed":"Toda segunda às 9h chama o Atlas para pesquisar tendências de IA e o Dante para montar slides PowerPoint"}
]"#;
pub fn router(state: AppState) -> Router<AppState> {
    // As 4 escritas de CRUD só existem com o escritor habilitado
    // (`CALMON_RUST_WRITES` contendo `workflows`). Flag desligada = fronteira
    // da Fase 4 (404/405 no Axum, Express atende).
    let writes_enabled = state.workflows_writer.is_some();
    let mut workflows_route = get(list_workflows);
    if writes_enabled {
        workflows_route = workflows_route.post(create_workflow);
    }
    let mut session_routes = Router::new()
        .route("/api/v1/workflows", workflows_route)
        .route("/api/v1/office/state", get(office_state))
        .route("/api/v1/office/roundtable", post(office_roundtable))
        // O cancelamento não grava no SQLite: só marca a execução ativa do
        // processo (o `activeWorkflowRuns` do Node), então existe sempre.
        .route("/api/v1/workflows/{id}/cancel", post(cancel_workflow))
        // A fábrica de artefatos não grava no SQLite do cérebro: fica sempre
        // exposta, sem depender do lease de escrita.
        .route("/api/v1/artifacts/generate", post(generate_artifact));
    if writes_enabled {
        session_routes = session_routes
            .route("/api/v1/workflows/generate", post(generate_workflow))
            .route("/api/v1/workflows/{id}/run", post(run_workflow))
            .route(
                "/api/v1/workflows/{id}",
                put(update_workflow).delete(delete_workflow),
            );
    }
    // Mesma ordem do requireAuth do Express: sessão → CSRF/Origin → senha.
    let session_routes = session_routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));
    Router::new().merge(session_routes)
}
fn workflow_templates() -> Vec<Value> {
    serde_json::from_str(WORKFLOW_TEMPLATES_JSON)
        .expect("WORKFLOW_TEMPLATES_JSON é uma constante JSON válida")
}
// Lista snapshots persistidos de workflows/execuções + templates estáticos.
///
// `?limit=` reproduz `Number(req.query.limit)` com o clamp do Node
// (`Math.min(60, Math.max(1, Math.floor(requested)))`, default 20 quando não
// é finito). Param ausente vira `NaN` (default), `?limit=` vazio vira `0`
// (clamp em 1) e chaves repetidas viram `a,b` como o `String(array)`.
async fn list_workflows(
    State(state): State<AppState>,
    RawQuery(query): RawQuery,
) -> Result<Json<WorkflowsResponse>, ApiError> {
    let path = state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| {
            ApiError::service_unavailable("Storage SQLite não configurado para workflows.")
        })?;
    let (workflows, runs) = tokio::task::spawn_blocking(move || {
        let repo = WorkflowsRepository::read_only(path)?;
        Ok::<_, calmon_storage::StorageError>((repo.load_workflows()?, repo.load_runs()?))
    })
    .await
    .map_err(|error| ApiError::internal(format!("Tarefa de leitura de workflows falhou: {error}")))?
    .map_err(|error| {
        tracing::warn!(error = %error, "falha ao ler workflows do SQLite");
        ApiError::internal("Falha ao consultar os workflows persistidos.")
    })?;
    let pairs = crate::routes::chat::parse_query(query);
    let has_limit = pairs.iter().any(|(name, _)| name == "limit");
    let requested = if has_limit {
        crate::routes::chat::js_number(&crate::routes::chat::query_js_string(&pairs, "limit"))
    } else {
        f64::NAN
    };
    let run_limit = if requested.is_finite() {
        requested.floor().clamp(1.0, 60.0) as usize
    } else {
        20
    };
    Ok(Json(WorkflowsResponse {
        workflows,
        runs: runs.into_iter().take(run_limit).collect(),
        templates: workflow_templates(),
    }))
}
// Espelha `GET /office/state`: status por agente, mesa ativa e as 6 recentes.
// Sem os headers do proxy (backend Rust nativo), usa o snapshot `office_state`
// do SQLite quando existir; senão devolve o estado vazio inicial.
async fn office_state(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<OfficeStateResponse>, ApiError> {
    let has_any_header = headers.contains_key(OFFICE_STATUSES_HEADER)
        || headers.contains_key(ACTIVE_ROUNDTABLE_HEADER)
        || headers.contains_key(RECENT_ROUNDTABLES_HEADER);
    if !has_any_header {
        return Ok(Json(load_office_state_fallback(&state).await));
    }
    let statuses_raw = state_header(
        &headers,
        OFFICE_STATUSES_HEADER,
        MAX_OFFICE_STATUSES_HEADER_BYTES,
        "invalid_office_statuses_header",
    )?;
    let active_raw = state_header(
        &headers,
        ACTIVE_ROUNDTABLE_HEADER,
        MAX_ACTIVE_ROUNDTABLE_HEADER_BYTES,
        "invalid_active_roundtable_header",
    )?;
    let recent_raw = state_header(
        &headers,
        RECENT_ROUNDTABLES_HEADER,
        MAX_RECENT_ROUNDTABLES_HEADER_BYTES,
        "invalid_recent_roundtables_header",
    )?;
    let active: Value = serde_json::from_str(active_raw).map_err(|_| {
        ApiError::bad_request(
            "invalid_active_roundtable_header",
            format!("Header {ACTIVE_ROUNDTABLE_HEADER} deve ser JSON (objeto ou null)."),
        )
    })?;
    if !active.is_null() && !active.is_object() {
        return Err(ApiError::bad_request(
            "invalid_active_roundtable_header",
            format!("Header {ACTIVE_ROUNDTABLE_HEADER} deve ser um objeto JSON ou null."),
        ));
    }
    Ok(Json(OfficeStateResponse {
        statuses: parse_array(
            statuses_raw,
            OFFICE_STATUSES_HEADER,
            "invalid_office_statuses_header",
        )?,
        active_roundtable: active,
        recent_roundtables: parse_array(
            recent_raw,
            RECENT_ROUNDTABLES_HEADER,
            "invalid_recent_roundtables_header",
        )?
        .into_iter()
        .take(6)
        .collect(),
    }))
}
async fn load_office_state_fallback(state: &AppState) -> OfficeStateResponse {
    let snapshot = async {
        use sqlx::Row;
        let storage = state.storage.clone()?;
        let row = storage
            .fetch_optional(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = 'office_state'",
                &[],
            )
            .await
            .ok()??;
        let raw: String = row.try_get("payload_json").ok()?;
        serde_json::from_str::<Value>(&raw).ok()
    }
    .await;
    let mut statuses = Vec::new();
    let mut active_roundtable = Value::Null;
    let mut recent_roundtables = Vec::new();
    if let Some(Value::Object(map)) = snapshot {
        if let Some(Value::Array(items)) = map.get("statuses") {
            statuses = items.clone();
        }
        if let Some(value) = map.get("active_roundtable") {
            if value.is_null() || value.is_object() {
                active_roundtable = value.clone();
            }
        }
        if let Some(Value::Array(items)) = map.get("recent_roundtables") {
            recent_roundtables = items.clone();
        }
    }
    OfficeStateResponse {
        statuses,
        active_roundtable,
        recent_roundtables: recent_roundtables.into_iter().take(6).collect(),
    }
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
// Header interno obrigatório: ausente → 503 (o Node é a fonte da verdade e não
// há fallback local no Axum); não ASCII ou acima do teto → 400.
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
// ------------------------------------------------------------- escrita (F)
// Erro das rotas de escrita: o Express responde 400/404 como `{detail, code}`
// (o wrapper da API acrescenta o code) e o lease/SQLite no envelope padrão.
#[derive(Debug)]
pub(crate) enum WorkflowRouteError {
    Api(ApiError),
    Detail {
        status: StatusCode,
        detail: String,
        code: &'static str,
    },
}
impl From<ApiError> for WorkflowRouteError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}
impl From<WorkflowError> for WorkflowRouteError {
    fn from(value: WorkflowError) -> Self {
        match value {
            WorkflowError::Validation(detail) => Self::Detail {
                status: StatusCode::BAD_REQUEST,
                detail,
                // Mesmo fallback do wrapper do Express para 400 sem code.
                code: "api_error",
            },
            WorkflowError::NotFound(detail) => Self::Detail {
                status: StatusCode::NOT_FOUND,
                detail,
                code: "not_found",
            },
            WorkflowError::Storage(err) => Self::Api(ApiError::internal(format!(
                "Falha ao escrever no domínio workflows: {err}"
            ))),
        }
    }
}
impl IntoResponse for WorkflowRouteError {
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
fn body_value(body: Option<Json<Value>>) -> Value {
    body.map(|Json(value)| value).unwrap_or(Value::Null)
}
// Executa uma operação de escrita do repositório de workflows sob lease.
///
// `spawn_blocking`: o repositório é `rusqlite` síncrono e a espera pelo lease
// não pode bloquear uma worker thread do runtime. `now` é lido dentro do
// lease (mesma conexão gravável) e repassado à operação.
async fn run_workflow_write<T, F>(state: &AppState, op: F) -> Result<T, WorkflowRouteError>
where
    T: Send + 'static,
    F: FnOnce(&WorkflowsRepository, &str) -> Result<T, WorkflowError> + Send + 'static,
{
    let writer = state.workflows_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de workflows não configurado (CALMON_RUST_WRITES=workflows).",
        )
    })?;
    let domain = writer.domain();
    let outcome = tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = WorkflowsRepository::writable(db_path)?;
            let now = repo.now_iso()?;
            Ok(op(&repo, &now))
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de workflows falhou: {err}")))?;
    match outcome {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => Err(error.into()),
        Err(error) => Err(error.into_api_error(domain).into()),
    }
}
// Espelha `syncScheduledJob`/`removeScheduledJobs` do `workflowsRouter.ts`:
// cria/atualiza a rotina em `scheduled_jobs` (target_type `workflow`) quando o
// fluxo está agendado e remove quando desligado ou excluído. Usa o lease
// `brain` (dono da tabela `scheduled_jobs`); sem ele, ignora silenciosamente
// como o `try/catch` do Node.
async fn sync_workflow_scheduled_job(
    state: &AppState,
    owner: &str,
    workflow_id: &str,
    workflow: Option<&Value>,
) {
    let Some(writer) = state.brain_writer.clone() else {
        return;
    };
    let owner = owner.to_owned();
    let workflow_id = workflow_id.to_owned();
    let workflow = workflow.cloned();
    let _ = tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(move |db_path| -> Result<(), calmon_storage::StorageError> {
            let repo = BrainRepository::writable(db_path)?;
            let jobs = repo.list_scheduled_jobs(None)?;
            let existing = jobs.as_array().and_then(|items| {
                items
                    .iter()
                    .find(|job| {
                        job.get("target_type").and_then(Value::as_str) == Some("workflow")
                            && job.get("target_ref").and_then(Value::as_str)
                                == Some(workflow_id.as_str())
                    })
                    .cloned()
            });
            let schedule_enabled = workflow
                .as_ref()
                .map(|item| {
                    calmon_storage::js_truthy(item.get("schedule_enabled").unwrap_or(&Value::Null))
                })
                .unwrap_or(false);
            if !schedule_enabled {
                if let Some(job) = existing {
                    let id = job.get("id").and_then(Value::as_str).unwrap_or("");
                    let user_id = job.get("user_id").and_then(Value::as_str);
                    if !id.is_empty() {
                        let _ = repo.delete_scheduled_job(id, user_id);
                    }
                }
                return Ok(());
            }
            let title = workflow
                .as_ref()
                .and_then(|item| item.get("title"))
                .and_then(Value::as_str)
                .unwrap_or("Novo Fluxo");
            let cron = workflow
                .as_ref()
                .and_then(|item| item.get("schedule_cron"))
                .and_then(Value::as_str)
                .filter(|value| !value.trim().is_empty())
                .unwrap_or("0 8 * * *");
            let name = slice_utf16(&format!("Fluxo: {title}"), 120);
            let mut input = serde_json::json!({
                "name": name,
                "cron_expr": cron,
                "target_type": "workflow",
                "target_ref": workflow_id,
                "payload": { "workflow_id": workflow_id },
                "enabled": true,
            });
            match existing {
                Some(job) => {
                    if let Some(id) = job.get("id") {
                        input["id"] = id.clone();
                    }
                    if let Some(user_id) = job.get("user_id") {
                        input["user_id"] = user_id.clone();
                    } else {
                        input["user_id"] = Value::String(owner);
                    }
                }
                None => {
                    input["user_id"] = Value::String(owner);
                }
            }
            let _ = repo.upsert_scheduled_job(&input);
            Ok(())
        })
    })
    .await;
}
// `POST /workflows` sob lease (201).
async fn create_workflow(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), WorkflowRouteError> {
    let body = body_value(body);
    let created = run_workflow_write(&state, move |repo, now| {
        repo.create_workflow(&body, now, None)
    })
    .await?;
    let workflow_id = created
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    sync_workflow_scheduled_job(&state, &session.username, &workflow_id, Some(&created)).await;
    Ok((StatusCode::CREATED, Json(created)))
}
// `POST /workflows/generate` sob lease (parser determinístico, 201).
async fn generate_workflow(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), WorkflowRouteError> {
    let body = body_value(body);
    let created = run_workflow_write(&state, move |repo, now| {
        repo.generate_workflow(&body, now, None)
    })
    .await?;
    let workflow_id = created
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    sync_workflow_scheduled_job(&state, &session.username, &workflow_id, Some(&created)).await;
    Ok((StatusCode::CREATED, Json(created)))
}
// `PUT /workflows/:id` sob lease (200/400/404).
async fn update_workflow(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, WorkflowRouteError> {
    let body = body_value(body);
    let updated = run_workflow_write(&state, move |repo, now| {
        repo.update_workflow(&id, &body, now)
    })
    .await?;
    let workflow_id = updated
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    sync_workflow_scheduled_job(&state, &session.username, &workflow_id, Some(&updated)).await;
    Ok(Json(updated))
}
// `DELETE /workflows/:id` sob lease (sempre 200, como o Express).
async fn delete_workflow(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, WorkflowRouteError> {
    let id_for_write = id.clone();
    run_workflow_write(&state, move |repo, now| {
        repo.delete_workflow(&id_for_write, now)
    })
    .await?;
    sync_workflow_scheduled_job(&state, &session.username, &id, None).await;
    Ok(Json(serde_json::json!({ "deleted": true })))
}
// Executa uma escrita arbitrária de snapshots sob o lease `workflows`.
async fn run_namespace_write<T, F>(state: &AppState, op: F) -> Result<T, WorkflowRouteError>
where
    T: Send + 'static,
    F: FnOnce(&std::path::Path) -> Result<T, calmon_storage::StorageError> + Send + 'static,
{
    let writer = state.workflows_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de workflows não configurado (CALMON_RUST_WRITES=workflows).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || writer.with_lease(op))
        .await
        .map_err(|err| ApiError::internal(format!("Tarefa de escrita de workflows falhou: {err}")))?
        .map_err(|err| WorkflowRouteError::from(err.into_api_error(domain)))
}
// Sufixo hexadecimal aleatório (`crypto.randomBytes(n).toString('hex')`).
fn hex_suffix(bytes: usize) -> String {
    let mut buffer = vec![0_u8; bytes];
    let _ = getrandom::getrandom(&mut buffer);
    buffer.iter().map(|byte| format!("{byte:02x}")).collect()
}
// Erro do núcleo de execução de um fluxo salvo ([`execute_saved_workflow`]).
///
// O handler HTTP traduz `NotFound` no mesmo 404 `{detail, code}` do Express;
// o executor do Agendador (`brain.rs`) registra a falha no run sem derrubar o
// tick.
#[derive(Debug)]
pub(crate) enum WorkflowRunError {
    /// Fluxo inexistente no snapshot `saved_workflows`.
    NotFound,
    /// Falha de storage/escrita no formato das rotas de workflows.
    Route(WorkflowRouteError),
}
impl WorkflowRunError {
    /// Mensagem do erro para o executor do Agendador (`err?.message` do Node).
    pub(crate) fn message(&self) -> String {
        match self {
            Self::NotFound => "Fluxo não encontrado para execução.".to_owned(),
            Self::Route(WorkflowRouteError::Api(error)) => error.detail.clone(),
            Self::Route(WorkflowRouteError::Detail { detail, .. }) => detail.clone(),
        }
    }
    /// Tradução para a resposta HTTP da rota `POST /workflows/:id/run`.
    fn into_route_error(self) -> WorkflowRouteError {
        match self {
            Self::NotFound => WorkflowRouteError::Detail {
                status: StatusCode::NOT_FOUND,
                detail: "Fluxo não encontrado para execução.".to_owned(),
                code: "not_found",
            },
            Self::Route(error) => error,
        }
    }
}
// `POST /workflows/:id/run`: executa os nós do fluxo e persiste o run.
///
// Mesmo núcleo do Agendador ([`execute_saved_workflow`]); os eventos WS de
// progresso continuam no Express nesta fase.
async fn run_workflow(
    State(state): State<AppState>,
    axum::extract::Extension(session): axum::extract::Extension<crate::auth::SessionUser>,
    Path(id): Path<String>,
) -> Result<Json<Value>, WorkflowRouteError> {
    let owner_name = if session.display_name.is_empty() {
        "Usuário".to_owned()
    } else {
        session.display_name.clone()
    };
    execute_saved_workflow(&state, &session.username, &owner_name, &id)
        .await
        .map(Json)
        .map_err(WorkflowRunError::into_route_error)
}
// Núcleo compartilhado de execução de um fluxo salvo.
///
// Executa os nós do fluxo e persiste o run no snapshot: os nós `trigger`
// validam o gatilho, os `agent` chamam o runtime OpenAI-compatible (do
// ambiente ou resolvido pelo cofre do usuário) e os demais gravam uma memória
// no Segundo Cérebro. Quando a IA falha ou não há modelo, o passo fica com
// `status: "warning"` e o motivo na saída (nunca um texto pronto como
// sucesso); o run também vira `warning`. `saved_workflows` (datas/status),
// `workflow_runs` e `brain_memories` são gravados sob o lease `workflows`.
///
// Usado pelo handler HTTP e pelo executor do Agendador (`brain.rs`, rotina
// `target_type: "workflow"`); `owner`/`owner_name` identificam quem disparou
// a execução.
pub(crate) async fn execute_saved_workflow(
    state: &AppState,
    owner: &str,
    owner_name: &str,
    workflow_id: &str,
) -> Result<Value, WorkflowRunError> {
    let path = state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| {
            WorkflowRunError::Route(WorkflowRouteError::Api(ApiError::service_unavailable(
                "Storage SQLite não configurado para workflows.",
            )))
        })?;
    let load_path = path.clone();
    let lookup_id = workflow_id.to_owned();
    let workflow = tokio::task::spawn_blocking(move || {
        let repo = WorkflowsRepository::read_only(load_path)?;
        let workflows = repo.load_workflows()?;
        Ok::<_, calmon_storage::StorageError>(
            workflows
                .into_iter()
                .find(|wf| wf.get("id").and_then(Value::as_str) == Some(lookup_id.as_str())),
        )
    })
    .await
    .map_err(|err| {
        WorkflowRunError::Route(WorkflowRouteError::Api(ApiError::internal(format!(
            "Tarefa de leitura de workflows falhou: {err}"
        ))))
    })?
    .map_err(|err| {
        WorkflowRunError::Route(WorkflowRouteError::Api(ApiError::internal(format!(
            "Falha ao ler os fluxos: {err}"
        ))))
    })?;
    let Some(workflow) = workflow else {
        return Err(WorkflowRunError::NotFound);
    };
    let catalog_path = path.clone();
    let catalog = tokio::task::spawn_blocking(move || {
        crate::routes::chat::load_turn_snapshots(&catalog_path, None)
    })
    .await
    .map_err(|err| {
        WorkflowRunError::Route(WorkflowRouteError::Api(ApiError::internal(format!(
            "Tarefa de snapshots falhou: {err}"
        ))))
    })?
    .map_err(|err| {
        WorkflowRunError::Route(WorkflowRouteError::Api(ApiError::internal(format!(
            "Falha ao ler o catálogo de agentes: {err}"
        ))))
    })?;
    let title = workflow
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let description = workflow
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let schedule_enabled = workflow
        .get("schedule_enabled")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let schedule_label = workflow
        .get("schedule_label")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let schedule_cron = workflow
        .get("schedule_cron")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let nodes = workflow
        .get("nodes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let started_at = state.gateway.clock().now_iso();
    let runtime = state.assistant_loop.clone();
    let mut step_results: Vec<Value> = Vec::new();
    let mut memories: Vec<Value> = Vec::new();
    let mut stopped_at: Option<String> = None;
    // Avisos das etapas de agente (o passo final que apenas reflete o aviso
    // não entra nesta conta).
    let mut step_warnings = 0usize;
    // `activeWorkflowRuns.set(workflow.id, runState)` do Node; o guard remove
    // a entrada no Drop (o `finally` do runner).
    let run_guard = state.workflow_runs.begin(workflow_id);
    for node in &nodes {
        if run_guard.is_cancelled() {
            break;
        }
        let t0 = std::time::Instant::now();
        let node_type = node.get("type").and_then(Value::as_str).unwrap_or("");
        let node_title = node.get("title").and_then(Value::as_str).unwrap_or("");
        let mut condition_failed = false;
        let mut step_status = "success";
        emit_realtime(
            state,
            "workflow_run_progress",
            progress_payload(workflow_id, node.get("id"), "running"),
        )
        .await;
        if let Some(agent_role) = node.get("agentRole").and_then(Value::as_str) {
            emit_realtime(
                state,
                "office_agent_event",
                serde_json::json!({
                    "agent_role": agent_role,
                    "agent_name": node_title.split(" · ").next().unwrap_or(""),
                    "zone": "desk",
                    "activity": format!("Fluxo: {}", slice_utf16(&title, 32)),
                    "mood": "creating",
                    "updated_at": state.gateway.clock().now_iso(),
                }),
            )
            .await;
        }
        let output = match node_type {
            "trigger" => {
                if schedule_enabled {
                    format!("Gatilho validado ({schedule_label} · {schedule_cron}).")
                } else {
                    "Execução iniciada manualmente pelo painel Flow Architect.".to_owned()
                }
            }
            "agent" => {
                let role = node.get("agentRole").and_then(Value::as_str).unwrap_or("");
                let node_prompt = format!(
                    "{}. Entregue um resumo prático em 3 tópicos curtos.",
                    node.get("config")
                        .and_then(|config| config.get("prompt"))
                        .and_then(Value::as_str)
                        .filter(|prompt| !prompt.is_empty())
                        .unwrap_or(if description.is_empty() {
                            &title
                        } else {
                            &description
                        })
                );
                let agent = catalog
                    .agents
                    .iter()
                    .find(|agent| agent.role == role)
                    .or_else(|| catalog.agents.first());
                match agent {
                    None => {
                        step_status = "warning";
                        step_warnings += 1;
                        format!(
                            "Aviso: nenhum agente cadastrado para o papel \"{role}\". O passo \"{node_title}\" não foi executado."
                        )
                    }
                    Some(agent) => {
                        let agent_label = if !agent.proper_name.is_empty() {
                            agent.proper_name.as_str()
                        } else if !agent.name.is_empty() {
                            agent.name.as_str()
                        } else {
                            agent.role.as_str()
                        };
                        let requested_auto =
                            agent.preferred_model.is_empty() || agent.preferred_model == "auto";
                        // Runtime do ambiente primeiro; sem ele, a IA configurada
                        // no cofre do usuário (mesma resolução do chat).
                        let (selected_runtime, from_env) = match runtime.as_ref() {
                            Some(runtime) => (Some(runtime.clone()), true),
                            None => {
                                let requested = if requested_auto {
                                    "auto"
                                } else {
                                    agent.preferred_model.as_str()
                                };
                                (
                                    crate::routes::models::resolve_chat_runtime(
                                        state,
                                        owner,
                                        Some(requested),
                                        Some(agent.role.as_str()),
                                        false,
                                    )
                                    .await,
                                    false,
                                )
                            }
                        };
                        match selected_runtime {
                            None => {
                                step_status = "warning";
                                step_warnings += 1;
                                format!(
                                    "Aviso: nenhum modelo de IA disponível para {agent_label} (papel \"{}\"). Configure uma chave em Modelos ou o modelo do assistente.",
                                    agent.role
                                )
                            }
                            Some(selected_runtime) => {
                                // No cofre, vale o modelo que o resolvedor escolheu
                                // (o preferido só é forçado quando veio do ambiente).
                                let model = if from_env && !requested_auto {
                                    agent.preferred_model.clone()
                                } else {
                                    selected_runtime.model.clone()
                                };
                                // Tenta o modelo principal e, se falhar, os
                                // alternativos já autorizados pelo resolvedor.
                                let mut attempts: Vec<(
                                    &calmon_services::provider::OpenAiClient,
                                    String,
                                )> = vec![(&selected_runtime.client, model.clone())];
                                for (client, fallback_model) in
                                    selected_runtime.fallback_clients.iter().take(2)
                                {
                                    attempts.push((client, fallback_model.clone()));
                                }
                                let mut answer: Option<String> = None;
                                let mut last_error = String::new();
                                for (client, candidate) in attempts {
                                    match crate::routes::chat::plain_inference(
                                        client,
                                        &candidate,
                                        &agent.system_prompt,
                                        &node_prompt,
                                    )
                                    .await
                                    {
                                        Ok(text) if !text.trim().is_empty() => {
                                            answer =
                                                Some(calmon_storage::js_slice(text.trim(), 420));
                                            break;
                                        }
                                        Ok(_) => {
                                            last_error = format!(
                                                "a IA não retornou texto em {agent_label} (modelo {candidate})."
                                            );
                                        }
                                        Err(reason) => {
                                            last_error = format!(
                                                "a IA falhou em {agent_label} (modelo {candidate}): {reason}"
                                            );
                                        }
                                    }
                                }
                                match answer {
                                    Some(text) => text,
                                    None => {
                                        step_status = "warning";
                                        step_warnings += 1;
                                        calmon_storage::js_slice(
                                            &format!("Aviso: {last_error}"),
                                            420,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
            "condition" => {
                let operator = node
                    .get("config")
                    .and_then(|config| config.get("operator"))
                    .filter(|value| calmon_storage::js_truthy(value))
                    .map(calmon_storage::js_string)
                    .unwrap_or_else(|| "contains".to_owned());
                let expected = match node.get("config").and_then(|config| config.get("value")) {
                    None | Some(Value::Null) => String::new(),
                    Some(value) => calmon_storage::js_string(value),
                };
                let subject = step_results
                    .last()
                    .and_then(|step| step.get("output"))
                    .and_then(Value::as_str)
                    .filter(|output| !output.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| {
                        if description.is_empty() {
                            title.clone()
                        } else {
                            description.clone()
                        }
                    });
                let passed = evaluate_workflow_condition(&subject, &operator, &expected);
                condition_failed = !passed;
                if passed {
                    format!("Condição atendida ({operator} \"{expected}\").")
                } else {
                    format!(
                        "Condição não atendida ({operator} \"{expected}\"): o fluxo é interrompido aqui."
                    )
                }
            }
            _ => {
                // O passo de entrega reflete os avisos das etapas anteriores:
                // sem texto pronto de sucesso nem "Fluxo concluído" no cérebro.
                let avisos_anteriores = step_warnings;
                let joined = step_results
                    .iter()
                    .map(|step| {
                        format!(
                            "{}: {}",
                            step.get("title").and_then(Value::as_str).unwrap_or(""),
                            step.get("output").and_then(Value::as_str).unwrap_or("")
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                let content = if joined.is_empty() {
                    description.clone()
                } else {
                    calmon_storage::js_slice(&joined, 480)
                };
                let now = state.gateway.clock().now_iso();
                let first_role = nodes
                    .iter()
                    .find_map(|node| node.get("agentRole").and_then(Value::as_str))
                    .unwrap_or("calmon_master");
                let embedding_text = format!("{title} {description}");
                let memory_title = if avisos_anteriores > 0 {
                    format!("Fluxo com aviso: {title}")
                } else {
                    format!("Fluxo concluído: {title}")
                };
                let mut memory_tags = vec!["fluxo", "automacao", "flow-architect"];
                if avisos_anteriores > 0 {
                    memory_tags.push("aviso");
                }
                memories.push(serde_json::json!({
                    "id": format!("mem_wf_{}", hex_suffix(4)),
                    "title": memory_title,
                    "content": content,
                    "layer": "private",
                    "owner_user_id": owner,
                    "owner_name": owner_name,
                    "agent_role": first_role,
                    "agent_name": "Flow Architect",
                    "source_kind": "chat_research",
                    "source_label": format!("Rotina · {title}"),
                    "source_url": Value::Null,
                    "tags": memory_tags,
                    "pinned": false,
                    "confidence": 0.92,
                    "embedding": calmon_storage::embedding_value(
                        &calmon_storage::compute_text_embedding(
                            &embedding_text,
                            calmon_storage::EMBEDDING_DIMS,
                        )
                    ),
                    "created_at": &now,
                    "updated_at": &now,
                }));
                if let Some(memory) = memories.last() {
                    emit_realtime(
                        state,
                        "brain_memory_updated",
                        serde_json::json!({ "action": "created", "memory": memory }),
                    )
                    .await;
                }
                if avisos_anteriores > 0 {
                    step_status = "warning";
                    let label = if avisos_anteriores == 1 {
                        "1 aviso".to_owned()
                    } else {
                        format!("{avisos_anteriores} avisos")
                    };
                    let onde = if avisos_anteriores == 1 {
                        "em etapa anterior"
                    } else {
                        "em etapas anteriores"
                    };
                    format!(
                        "Aviso: o fluxo teve {label} {onde}; registro salvo no Segundo Cérebro como fluxo com aviso."
                    )
                } else {
                    "Resultado salvo automaticamente no Segundo Cérebro e notificação pronta."
                        .to_owned()
                }
            }
        };
        let duration_ms = (t0.elapsed().as_millis() as i64).max(45);
        step_results.push(serde_json::json!({
            "node_id": node.get("id").cloned().unwrap_or(Value::Null),
            "title": node_title,
            "status": step_status,
            "output": output,
            "duration_ms": duration_ms,
        }));
        emit_realtime(
            state,
            "workflow_run_progress",
            progress_payload(workflow_id, node.get("id"), "success"),
        )
        .await;
        if condition_failed {
            stopped_at = Some(node_title.to_owned());
            break;
        }
    }
    let cancelled = run_guard.is_cancelled();
    // O `finally` do Node apaga a entrada antes de montar o run record.
    drop(run_guard);
    let finished_at = state.gateway.clock().now_iso();
    let avisos = step_warnings;
    let aviso_label = if avisos == 1 {
        "1 aviso".to_owned()
    } else {
        format!("{avisos} avisos")
    };
    let status = if cancelled {
        "error"
    } else if avisos > 0 {
        "warning"
    } else {
        "success"
    };
    let summary = if cancelled {
        format!(
            "Fluxo \"{title}\" cancelado após {}/{} etapas.",
            step_results.len(),
            nodes.len()
        )
    } else if let Some(stopped) = &stopped_at {
        let base = format!(
            "Fluxo \"{title}\" interrompido pela condição em \"{stopped}\" ({}/{} etapas).",
            step_results.len(),
            nodes.len()
        );
        if avisos > 0 {
            format!("{base} {aviso_label} em etapas anteriores.")
        } else {
            base
        }
    } else if avisos > 0 {
        format!(
            "Fluxo \"{title}\" executado com {aviso_label} ({}/{} etapas).",
            step_results.len(),
            nodes.len()
        )
    } else {
        format!(
            "Fluxo \"{title}\" executado com sucesso ({}/{} etapas concluídas).",
            step_results.len(),
            nodes.len()
        )
    };
    let run_record = serde_json::json!({
        "id": format!("run_{}", hex_suffix(5)),
        "workflow_id": workflow_id,
        "workflow_title": &title,
        "status": status,
        "steps": &step_results,
        "summary": summary,
        "started_at": started_at,
        "finished_at": &finished_at,
    });
    let response_record = run_record.clone();
    // A gravação do run (snapshot do fluxo + execuções + espelho + memórias)
    // vive no repositório para o contrato SQLite exercitar o mesmo código.
    let write_id = workflow_id.to_owned();
    run_workflow_write(state, move |repo, now| {
        repo.persist_run(&write_id, &run_record, &memories, now)
    })
    .await
    .map_err(WorkflowRunError::Route)?;
    Ok(response_record)
}
// `POST /workflows/:id/cancel`: marca a execução ativa do fluxo no processo.
///
// Sempre 200 com `{cancelled, detail}`, como o Node; o run checa a marca
// entre um nó e outro e encerra com status `error`.
async fn cancel_workflow(State(state): State<AppState>, Path(id): Path<String>) -> Json<Value> {
    let cancelled = state.workflow_runs.request_cancel(&id);
    Json(serde_json::json!({
        "cancelled": cancelled,
        "detail": if cancelled {
            "Cancelamento solicitado; a execução para após o passo atual."
        } else {
            "Nenhuma execução ativa para este fluxo."
        },
    }))
}
// Payload de `workflow_run_progress`.
///
// `node_id` só entra quando o nó tem id: o `JSON.stringify` do Node omite
// `undefined`.
fn progress_payload(workflow_id: &str, node_id: Option<&Value>, status: &str) -> Value {
    let mut map = serde_json::Map::new();
    map.insert(
        "workflow_id".to_owned(),
        Value::String(workflow_id.to_owned()),
    );
    if let Some(node_id) = node_id {
        map.insert("node_id".to_owned(), node_id.clone());
    }
    map.insert("status".to_owned(), Value::String(status.to_owned()));
    Value::Object(map)
}
// `evaluateWorkflowCondition` (workflowRunner.ts:97-115).
fn evaluate_workflow_condition(subject: &str, operator: &str, expected: &str) -> bool {
    let subject_trimmed = subject.trim_matches(is_js_whitespace);
    let expected_trimmed = expected.trim_matches(is_js_whitespace);
    match operator {
        "not_contains" => !subject.contains(expected),
        "equals" => subject_trimmed == expected_trimmed,
        "not_equals" => subject_trimmed != expected_trimmed,
        _ => subject.contains(expected),
    }
}
// ------------------------------------------------------- Mesa Redonda (office)
// Erro da Mesa Redonda: o Express responde `{detail}` (400/502) e o wrapper
// da API (`server.ts`) acrescenta o `code` de fallback (`api_error` /
// `internal_error`), sem o campo `error`.
struct RoundtableError {
    status: StatusCode,
    detail: String,
    code: &'static str,
}
impl RoundtableError {
    fn bad_request(detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            detail: detail.into(),
            code: "api_error",
        }
    }
    fn bad_gateway(detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_GATEWAY,
            detail: detail.into(),
            code: "internal_error",
        }
    }
}
impl From<ApiError> for RoundtableError {
    fn from(value: ApiError) -> Self {
        Self {
            status: value.status,
            detail: value.detail,
            code: value.code,
        }
    }
}
impl IntoResponse for RoundtableError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(serde_json::json!({ "detail": self.detail, "code": self.code })),
        )
            .into_response()
    }
}
// `String(req.body?.topic || '')` do Node: falsy vira vazio, o resto passa
// pelo `String(value)`.
fn js_string_or_empty(value: Option<&Value>) -> String {
    match value {
        Some(value) if calmon_storage::js_truthy(value) => calmon_storage::js_string(value),
        _ => String::new(),
    }
}
// Catálogo de agentes (`agents_list`) para resolver os participantes.
///
// Sem SQLite devolve um catálogo vazio: a Mesa cai nos 3 especialistas
// embutidos, como o `serverState.agentsList` vazio do Express.
async fn load_agent_catalog(
    state: &AppState,
) -> Result<crate::routes::chat::TurnSnapshots, ApiError> {
    let Some(path) = state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
    else {
        return Ok(crate::routes::chat::TurnSnapshots::default());
    };
    tokio::task::spawn_blocking(move || crate::routes::chat::load_turn_snapshots(&path, None))
        .await
        .map_err(|err| ApiError::internal(format!("Tarefa de snapshots falhou: {err}")))?
        .map_err(|err| ApiError::internal(format!("Falha ao ler o catálogo de agentes: {err}")))
}
// Participantes da Mesa Redonda a partir do catálogo.
///
// Mesmo pipeline do Node: resolve os papéis pedidos no `agents_list`,
// descarta os ausentes, corta em 6 e cai nos 3 embutidos quando nada resolve.
fn roundtable_participants(
    catalog: &[crate::control_plane::turn_context::TurnAgent],
    requested_roles: &[String],
) -> Vec<RoundtableParticipant> {
    let mut participants: Vec<RoundtableParticipant> = requested_roles
        .iter()
        .filter_map(|role| catalog.iter().find(|agent| &agent.role == role))
        .take(6)
        .map(|agent| RoundtableParticipant {
            role: agent.role.clone(),
            name: agent.name.clone(),
            proper_name: if agent.proper_name.is_empty() {
                agent.name.clone()
            } else {
                agent.proper_name.clone()
            },
            department: if agent.category.is_empty() {
                "engineering".to_owned()
            } else {
                agent.category.clone()
            },
            mission: Some(agent.mission.clone()),
        })
        .collect();
    if participants.is_empty() {
        participants = default_roundtable_participants();
    }
    participants
}
// Os 3 especialistas embutidos do Express quando o catálogo não resolve nada.
fn default_roundtable_participants() -> Vec<RoundtableParticipant> {
    [
        (
            "software_architect",
            "Arquiteto de Software",
            "Atlas",
            "dev",
            "Arquitetura escalável",
        ),
        (
            "sentinel_security",
            "Segurança & SOC",
            "Kira",
            "security",
            "Auditoria de segurança",
        ),
        (
            "ux_ui_designer",
            "Designer UX/UI",
            "Vega",
            "design",
            "Experiência e interface",
        ),
    ]
    .into_iter()
    .map(
        |(role, name, proper_name, department, mission)| RoundtableParticipant {
            role: role.to_owned(),
            name: name.to_owned(),
            proper_name: proper_name.to_owned(),
            department: department.to_owned(),
            mission: Some(mission.to_owned()),
        },
    )
    .collect()
}
// Emite um evento WS pelo destino do processo: hub nativo do Axum
// (`CALMON_RUST_WS=1`) ou ponte Axum → Express.
///
// Best-effort e sequencial: um evento perdido não falha a rota (o
// `broadcastRealtimeEvent` do Node também não falha) e a ordem é preservada.
async fn emit_realtime(state: &AppState, event_type: &str, payload: Value) {
    let _ = state
        .emit_realtime(crate::event_bridge::RealtimeEvent::broadcast(
            event_type, payload,
        ))
        .await;
}
// `POST /office/roundtable`: delibera, persiste o veredito e emite os
// eventos WS do Express.
///
// # Diferenças declaradas
///
// - `officeAgentStatuses`/`activeRoundtable`/`recentRoundtables` vivem na
//   memória do Express: o Axum emite os mesmos eventos pela ponte, mas não
//   mantém esse estado.
// - O perfil do usuário (`assistantName`) não é lido: vale `assistant_name`
//   do corpo ou `Calmon IA`.
// - Sem runtime OpenAI-compatible não há cliente Gemini embutido como no
//   Node: a rota responde 502 com a mensagem do `catch`.
// - O veredito é gravado sob o lease `workflows`; sem o escritor a rota
//   responde 502 com o detalhe da falha (o Node grava direto em memória).
async fn office_roundtable(
    State(state): State<AppState>,
    Extension(user): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<RoundtableSession>, RoundtableError> {
    let body = body_value(body);
    let topic = js_string_or_empty(body.get("topic"))
        .trim_matches(is_js_whitespace)
        .to_owned();
    if topic.is_empty() {
        return Err(RoundtableError::bad_request(
            "Informe um tema para a Mesa Redonda.",
        ));
    }
    let assistant_name = body
        .get("assistant_name")
        .filter(|value| calmon_storage::js_truthy(value))
        .map(calmon_storage::js_string)
        .unwrap_or_else(|| "Calmon IA".to_owned());
    let requested_roles: Vec<String> = match body.get("participant_roles") {
        Some(Value::Array(items)) if !items.is_empty() => {
            items.iter().map(calmon_storage::js_string).collect()
        }
        _ => DEFAULT_ROUNDTABLE_ROLES
            .iter()
            .map(|role| (*role).to_owned())
            .collect(),
    };
    let catalog = load_agent_catalog(&state).await?;
    let participants = roundtable_participants(&catalog.agents, &requested_roles);
    // Sem runtime não há como deliberar; o Node teria o Gemini ou o conselho
    // híbrido local. O 502 é o caminho do `catch` quando não há provedor.
    let runtime = state
        .assistant_loop
        .clone()
        .ok_or_else(|| RoundtableError::bad_gateway("Falha ao conduzir Mesa Redonda."))?;
    // Eventos de entrada, na mesma ordem do Node (o estado fica no Express).
    for participant in &participants {
        emit_realtime(
            &state,
            "office_agent_event",
            serde_json::json!({
                "agent_role": &participant.role,
                "agent_name": &participant.proper_name,
                "zone": "roundtable",
                "activity": format!("Na Mesa Redonda: {}", slice_utf16(&topic, 34)),
                "mood": "debating",
                "updated_at": state.gateway.clock().now_iso(),
            }),
        )
        .await;
    }
    emit_realtime(
        &state,
        "roundtable_started",
        serde_json::json!({ "topic": &topic, "participants": &participants }),
    )
    .await;
    let session = run_roundtable_deliberation(
        &runtime.client,
        &runtime.model,
        RoundtableInput::new(topic.clone(), participants.clone())
            .assistant_name(assistant_name.clone()),
    )
    .await
    .map_err(|error| {
        RoundtableError::bad_gateway(if error.is_empty() {
            "Falha ao conduzir Mesa Redonda.".to_owned()
        } else {
            error
        })
    })?;
    for turn in &session.turns {
        if let Ok(value) = serde_json::to_value(turn) {
            emit_realtime(&state, "roundtable_turn", value).await;
        }
        emit_realtime(
            &state,
            "office_agent_event",
            serde_json::json!({
                "agent_role": &turn.agent_role,
                "agent_name": &turn.agent_proper_name,
                "zone": "roundtable",
                "activity": slice_utf16(&turn.stance, 44),
                "mood": "debating",
                "updated_at": state.gateway.clock().now_iso(),
            }),
        )
        .await;
    }
    if let Ok(value) = serde_json::to_value(&session) {
        emit_realtime(&state, "roundtable_verdict", value).await;
    }
    // Veredito no Segundo Cérebro: mesmo `verdictMem` do Express.
    let now = state.gateway.clock().now_iso();
    let owner_name = if user.display_name.is_empty() {
        assistant_name.clone()
    } else {
        user.display_name.clone()
    };
    let mut tags = vec![
        Value::String("mesa-redonda".to_owned()),
        Value::String("conselho".to_owned()),
    ];
    for participant in participants.iter().take(3) {
        tags.push(Value::String(participant.proper_name.to_lowercase()));
    }
    let memory = serde_json::json!({
        "id": format!("mem_rt_{}", hex_suffix(4)),
        "title": format!("Veredito da Mesa Redonda: {}", slice_utf16(&topic, 52)),
        "content": format!(
            "{}\n\nPróximos passos:\n{}",
            session.verdict,
            session
                .action_items
                .iter()
                .map(|item| format!("- {item}"))
                .collect::<Vec<_>>()
                .join("\n")
        ),
        "layer": "household",
        "owner_user_id": &user.username,
        "owner_name": owner_name,
        "agent_role": "calmon_master",
        "agent_name": &assistant_name,
        "source_kind": "chat_research",
        "source_label": format!(
            "Mesa Redonda · {}",
            participants
                .iter()
                .map(|participant| participant.proper_name.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        ),
        "source_url": Value::Null,
        "tags": tags,
        "pinned": false,
        "confidence": 0.95,
        "embedding": calmon_storage::embedding_value(
            &calmon_storage::compute_text_embedding(
                &format!("{} {}", topic, session.verdict),
                calmon_storage::EMBEDDING_DIMS,
            )
        ),
        "created_at": &now,
        "updated_at": &now,
    });
    let memory_for_write = memory.clone();
    run_namespace_write(&state, move |db_path| {
        let agents = calmon_storage::AgentsRepository::writable(db_path)?;
        let mut brain: Vec<Value> = agents
            .load_namespace(calmon_storage::BRAIN_MEMORIES_NAMESPACE)?
            .unwrap_or_default();
        brain.insert(0, memory_for_write);
        brain.truncate(300);
        agents.save_namespace(
            calmon_storage::BRAIN_MEMORIES_NAMESPACE,
            &Value::Array(brain),
        )?;
        Ok(())
    })
    .await
    .map_err(|error| {
        let detail = match error {
            WorkflowRouteError::Api(api) => api.detail,
            WorkflowRouteError::Detail { detail, .. } => detail,
        };
        RoundtableError::bad_gateway(detail)
    })?;
    emit_realtime(
        &state,
        "brain_memory_updated",
        serde_json::json!({ "action": "created", "memory": &memory }),
    )
    .await;
    Ok(Json(session))
}
// ------------------------------------------------- Fábrica de artefatos
// Erro da fábrica de artefatos: o Express responde `{detail}` (400/502) e o
// wrapper da API acrescenta `code` (`api_error` / `internal_error`), sem
// `error`.
struct ArtifactError {
    status: StatusCode,
    detail: String,
    code: &'static str,
}
impl ArtifactError {
    fn bad_request(detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            detail: detail.into(),
            code: "api_error",
        }
    }
    fn bad_gateway(detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_GATEWAY,
            detail: detail.into(),
            code: "internal_error",
        }
    }
}
impl IntoResponse for ArtifactError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(serde_json::json!({ "detail": self.detail, "code": self.code })),
        )
            .into_response()
    }
}
// `POST /artifacts/generate`: fábrica de artefatos reais (PPTX, PDF, PNG).
///
// # Diferenças declaradas
///
// - O perfil do usuário (`profile.assistantName`) não é lido: vale
//   `assistant_name` do corpo ou `Calmon IA` (mesma diferença da Mesa).
// - Sem runtime OpenAI-compatible não há cliente Gemini embutido como no
//   Node: a rota responde 502 com a mensagem do `catch`.
// - O motor devolve o payload estruturado; a materialização binária
//   (PPTX/PDF/PNG) permanece no grupo de binários do ADR-017.
async fn generate_artifact(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<StructuredArtifactPayload>, ArtifactError> {
    let body = body_value(body);
    // `String(req.body?.kind || 'pptx').toLowerCase()`: o default só vale para
    // valores falsy e o formato aceito é exatamente o rótulo minúsculo (o Node
    // não faz trim do kind).
    let raw_kind = js_string_or_empty(body.get("kind"));
    let kind_label = if raw_kind.is_empty() {
        "pptx".to_owned()
    } else {
        raw_kind.to_lowercase()
    };
    let kind = match kind_label.as_str() {
        "pptx" => ArtifactKind::Pptx,
        "pdf" => ArtifactKind::Pdf,
        "png" => ArtifactKind::Png,
        _ => {
            return Err(ArtifactError::bad_request(
                "Formato inválido. Escolha pptx, pdf ou png.",
            ))
        }
    };
    // `String(req.body?.topic || '').trim()`
    let topic = js_string_or_empty(body.get("topic"))
        .trim_matches(is_js_whitespace)
        .to_owned();
    if topic.is_empty() {
        return Err(ArtifactError::bad_request(
            "Informe o tema do artefato a ser gerado.",
        ));
    }
    // `String(req.body?.assistant_name || profile?.assistantName || 'Calmon IA')`
    let assistant_name = body
        .get("assistant_name")
        .filter(|value| calmon_storage::js_truthy(value))
        .map(calmon_storage::js_string)
        .unwrap_or_else(|| "Calmon IA".to_owned());
    // `typeof req.body?.context === 'string' ? req.body.context : undefined`
    let context = body
        .get("context")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let runtime = state
        .assistant_loop
        .clone()
        .ok_or_else(|| ArtifactError::bad_gateway("Falha ao gerar artefato."))?;
    let mut input = StructuredArtifactInput::new(kind, topic)
        .assistant_name(assistant_name)
        .now_ms(state.gateway.clock().now_ms());
    if let Some(context) = context {
        input = input.context(context);
    }
    generate_structured_artifact(&runtime.client, &runtime.model, input)
        .await
        .map(Json)
        .map_err(|error| {
            ArtifactError::bad_gateway(if error.is_empty() {
                "Falha ao gerar artefato.".to_owned()
            } else {
                error
            })
        })
}
#[cfg(test)]
mod tests {
    use crate::auth::test_support::{fixture, Fixture, FixtureBuilder};
    use crate::control_plane::assistant_loop::AssistantRuntime;
    use crate::control_plane::turn_context::TurnAgent;
    use crate::control_plane::workflow_runs::ActiveWorkflowRuns;
    use crate::{build_app, state::AppState};
    use axum::body::{Body, Bytes};
    use axum::extract::State as AxumState;
    use axum::http::{header, Method, Request, StatusCode};
    use axum::routing::post;
    use axum::Router;
    use http_body_util::BodyExt;
    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex};
    use tokio::net::TcpListener;
    use tower::ServiceExt;
    const SESSION: &str = "sess-ana";
    const WORKFLOWS_RAW: &str =
        r#"[{"id":"wf_b","title":"Fluxo B"},{"id":"wf_a","title":"Fluxo A"}]"#;
    const STATUSES_RAW: &str =
        r#"[{"agent_role":"software_architect","agent_name":"Atlas","mood":"debating"}]"#;
    const ACTIVE_RAW: &str = r#"{"id":"rt_abc","topic":"Arquitetura","turns":[],"verdict":"Cache local.","action_items":["Medir p95"]}"#;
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
    fn runs_json(count: usize) -> String {
        let runs: Vec<String> = (0..count)
            .map(|index| format!(r#"{{"id":"run_{index}","status":"success"}}"#))
            .collect();
        format!("[{}]", runs.join(","))
    }
    fn recent_json(count: usize) -> String {
        let sessions: Vec<String> = (0..count)
            .map(|index| format!(r#"{{"id":"rt_{index}","topic":"Tema {index}"}}"#))
            .collect();
        format!("[{}]", sessions.join(","))
    }
    #[tokio::test]
    async fn workflows_sem_sessao_responde_401_mesmo_com_headers_de_estado() {
        let response = get(
            "/api/v1/workflows",
            &[
                ("X-Calmon-Workflows", "[]"),
                ("X-Calmon-Workflow-Runs", "[]"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
        // Mesma forma do requireAuth do Express: {detail, code}, sem `error`.
        assert!(response.json.get("error").is_none());
    }
    #[tokio::test]
    async fn office_state_sem_sessao_responde_401() {
        let response = get(
            "/api/v1/office/state",
            &[
                ("X-Calmon-Office-Statuses", "[]"),
                ("X-Calmon-Active-Roundtable", "null"),
                ("X-Calmon-Recent-Roundtables", "[]"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
    }
    #[tokio::test]
    async fn workflows_com_sessao_valida_devolve_envelope_byte_a_byte() {
        let (state, fixture) = workflow_app().await;
        let runs = runs_json(21);
        let workflows: Vec<serde_json::Value> = serde_json::from_str(WORKFLOWS_RAW).unwrap();
        let runs_value: Vec<serde_json::Value> = serde_json::from_str(&runs).unwrap();
        calmon_storage::WorkflowsRepository::writable(fixture.db.path())
            .unwrap()
            .save_state_snapshots(&workflows, &runs_value, "2026-12-31T00:00:00Z")
            .unwrap();
        let response = request(
            state,
            Method::GET,
            "/api/v1/workflows",
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.content_type.as_deref(), Some("application/json"));
        let expected_runs = runs_json(20);
        let templates =
            serde_json::to_string(&super::workflow_templates()).expect("templates serializáveis");
        assert_eq!(
            response.body,
            format!(
                r#"{{"workflows":{WORKFLOWS_RAW},"runs":{expected_runs},"templates":{templates}}}"#
            )
        );
        assert_eq!(response.json["runs"].as_array().unwrap().len(), 20);
        assert_eq!(response.json["runs"][19]["id"], "run_19");
        assert_eq!(response.json["templates"][0]["id"], "tpl-morning-briefing");
        assert_eq!(response.json["templates"][4]["id"], "tpl-research-pptx");
    }
    #[tokio::test]
    async fn workflows_aplicam_o_limit_da_query_como_o_express() {
        let (state, fixture) = workflow_app().await;
        let runs = runs_json(21);
        let workflows: Vec<serde_json::Value> = serde_json::from_str(WORKFLOWS_RAW).unwrap();
        let runs_value: Vec<serde_json::Value> = serde_json::from_str(&runs).unwrap();
        calmon_storage::WorkflowsRepository::writable(fixture.db.path())
            .unwrap()
            .save_state_snapshots(&workflows, &runs_value, "2026-12-31T00:00:00Z")
            .unwrap();
        let cases: &[(&str, usize)] = &[
            ("/api/v1/workflows", 20),
            ("/api/v1/workflows?limit=5", 5),
            ("/api/v1/workflows?limit=0", 1),
            ("/api/v1/workflows?limit=", 1),
            ("/api/v1/workflows?limit=abc", 20),
            ("/api/v1/workflows?limit=2.9", 2),
            ("/api/v1/workflows?limit=1e1", 10),
            ("/api/v1/workflows?limit=0x10", 16),
            ("/api/v1/workflows?limit=-3", 1),
            ("/api/v1/workflows?limit=1&limit=2", 20),
            ("/api/v1/workflows?limit=100", 21),
        ];
        for (uri, expected) in cases {
            let response = request(
                state.clone(),
                Method::GET,
                uri,
                &[("x-calmon-session", SESSION)],
            )
            .await;
            assert_eq!(response.status, StatusCode::OK, "{uri}");
            assert_eq!(
                response.json["runs"].as_array().unwrap().len(),
                *expected,
                "{uri}"
            );
        }
    }
    #[tokio::test]
    async fn cancelamento_marca_a_execucao_ativa_e_responde_200() {
        let (state, _fixture) = authenticated_app().await;
        let guard = state.workflow_runs.begin("wf_ativo");
        let auth = [("x-calmon-session", SESSION)];
        let active = send(
            state.clone(),
            Method::POST,
            "/api/v1/workflows/wf_ativo/cancel",
            &auth,
            None,
        )
        .await;
        assert_eq!(active.status, StatusCode::OK);
        assert_eq!(
            active.json,
            serde_json::json!({
                "cancelled": true,
                "detail": "Cancelamento solicitado; a execução para após o passo atual.",
            })
        );
        assert!(guard.is_cancelled());
        drop(guard);
        let idle = send(
            state,
            Method::POST,
            "/api/v1/workflows/wf_ativo/cancel",
            &auth,
            None,
        )
        .await;
        assert_eq!(idle.status, StatusCode::OK);
        assert_eq!(
            idle.json,
            serde_json::json!({
                "cancelled": false,
                "detail": "Nenhuma execução ativa para este fluxo.",
            })
        );
    }
    #[tokio::test]
    async fn templates_mantem_os_campos_e_a_ordem_do_express() {
        let first = &super::workflow_templates()[0];
        assert_eq!(
            serde_json::to_string(first).unwrap(),
            r#"{"id":"tpl-morning-briefing","name":"Resumo Matinal do Dia","category":"Dia a Dia","description":"Todo dia às 07h30 reúne prioridades, compromissos, lembretes e um resumo rápido para começar o dia.","schedule_cron":"30 7 * * 1-5","schedule_label":"Seg-Sex às 07:30","prompt_seed":"Todo dia útil às 7h30 quero um resumo matinal com minhas prioridades, tarefas do dia e lembretes salvo no cérebro"}"#
        );
    }
    #[tokio::test]
    async fn office_state_corta_recent_roundtables_em_6_byte_a_byte() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/office/state",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Office-Statuses", STATUSES_RAW),
                ("X-Calmon-Active-Roundtable", ACTIVE_RAW),
                ("X-Calmon-Recent-Roundtables", &recent_json(7)),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.content_type.as_deref(), Some("application/json"));
        assert_eq!(
            response.body,
            format!(
                r#"{{"statuses":{STATUSES_RAW},"active_roundtable":{ACTIVE_RAW},"recent_roundtables":{}}}"#,
                recent_json(6)
            )
        );
    }
    #[tokio::test]
    async fn office_state_sem_mesa_ativa_devolve_null() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/office/state",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Office-Statuses", "[]"),
                ("X-Calmon-Active-Roundtable", "null"),
                ("X-Calmon-Recent-Roundtables", "[]"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.body,
            r#"{"statuses":[],"active_roundtable":null,"recent_roundtables":[]}"#
        );
    }
    #[tokio::test]
    async fn office_state_sem_headers_le_do_snapshot_do_sqlite() {
        let (state, fixture) = workflow_app().await;
        let repo = calmon_storage::ChatRepository::writable(fixture.db.path()).unwrap();
        let snapshot = serde_json::json!({
            "statuses": [{"agent_role": "atlas", "mood": "idle"}],
            "active_roundtable": null,
            "recent_roundtables": (0..7)
                .map(|index| serde_json::json!({"id": format!("rt_{index}")}))
                .collect::<Vec<_>>()
        });
        repo.connection()
            .execute(
                "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at) \
                 VALUES ('office_state', ?1, '2026-01-01T00:00:00.000Z')",
                (snapshot.to_string(),),
            )
            .unwrap();
        let response = request(
            state,
            Method::GET,
            "/api/v1/office/state",
            &[("x-calmon-session", SESSION)],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["statuses"][0]["agent_role"], "atlas");
        assert_eq!(response.json["active_roundtable"], serde_json::Value::Null);
        assert_eq!(
            response.json["recent_roundtables"]
                .as_array()
                .unwrap()
                .len(),
            6
        );
    }
    #[tokio::test]
    async fn office_state_sem_header_de_mesa_ativa_responde_503() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/office/state",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Office-Statuses", "[]"),
                ("X-Calmon-Recent-Roundtables", "[]"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "service_unavailable");
    }
    #[tokio::test]
    async fn office_state_com_mesa_ativa_invalida_responde_400() {
        let (state, _fixture) = authenticated_app().await;
        for raw in ["{nao-e-json", "[1,2]", "\"texto\""] {
            let response = request(
                state.clone(),
                Method::GET,
                "/api/v1/office/state",
                &[
                    ("x-calmon-session", SESSION),
                    ("X-Calmon-Office-Statuses", "[]"),
                    ("X-Calmon-Active-Roundtable", raw),
                    ("X-Calmon-Recent-Roundtables", "[]"),
                ],
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{raw}");
            assert_eq!(
                response.json["code"], "invalid_active_roundtable_header",
                "{raw}"
            );
        }
    }
    #[tokio::test]
    async fn workflows_com_cookie_de_sessao_nao_exige_csrf_em_get() {
        let (state, _fixture) = workflow_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/workflows",
            &[
                ("cookie", "calmon_session=sess-ana"),
                ("X-Calmon-Workflows", "[]"),
                ("X-Calmon-Workflow-Runs", "[]"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
    }
    #[tokio::test]
    async fn workflows_com_troca_de_senha_pendente_responde_403() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/workflows",
            &[
                ("x-calmon-session", "sess-dora-troca"),
                ("X-Calmon-Workflows", "[]"),
                ("X-Calmon-Workflow-Runs", "[]"),
            ],
        )
        .await;
        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(response.json["code"], "password_change_required");
        assert_eq!(response.json["must_change_password"], true);
    }
    /// Sem a flag de escrita, as 5 rotas restantes continuam no Express e o
    /// Axum não pode expô-las (a Mesa Redonda e a fábrica de artefatos já
    /// migraram). `POST /workflows` responde 405 porque o caminho
    /// existe só para GET; as demais caem no fallback 404 do envelope.
    #[tokio::test]
    async fn dominio_workflows_adiado_nao_e_exposto_no_axum() {
        let (state, _fixture) = authenticated_app().await;
        let deferred: &[(Method, &str, StatusCode)] = &[
            (
                Method::POST,
                "/api/v1/workflows/generate",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/workflows",
                StatusCode::METHOD_NOT_ALLOWED,
            ),
            (Method::PUT, "/api/v1/workflows/wf_1", StatusCode::NOT_FOUND),
            (
                Method::DELETE,
                "/api/v1/workflows/wf_1",
                StatusCode::NOT_FOUND,
            ),
            (
                Method::POST,
                "/api/v1/workflows/wf_1/run",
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
    // ------------------------------------------------------------ escrita (F)
    /// Banco com auth + tabelas do domínio workflows (opcionalmente com o
    /// catálogo de agentes semeado em `agents_list`).
    async fn workflow_app_with(agents: Option<serde_json::Value>) -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        let pool = builder.pool();
        for statement in [
            "CREATE TABLE app_state_snapshots (
                namespace TEXT PRIMARY KEY,
                payload_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
            "CREATE TABLE workflows (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                schedule_cron TEXT,
                schedule_enabled INTEGER NOT NULL DEFAULT 0,
                nodes_json TEXT NOT NULL DEFAULT '[]',
                edges_json TEXT NOT NULL DEFAULT '[]',
                updated_at TEXT NOT NULL
            )",
            "CREATE TABLE workflow_runs (
                id TEXT PRIMARY KEY,
                workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
                status TEXT NOT NULL DEFAULT 'completed',
                output_summary TEXT NOT NULL DEFAULT '',
                started_at TEXT NOT NULL,
                finished_at TEXT
            )",
        ] {
            sqlx::query(statement).execute(pool).await.unwrap();
        }
        if let Some(agents) = agents {
            sqlx::query(
                "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at)
                 VALUES ('agents_list', ?1, '2026-01-01T00:00:00.000Z')",
            )
            .bind(agents.to_string())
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
    async fn workflow_app() -> (AppState, Fixture) {
        workflow_app_with(None).await
    }
    /// Escritor de workflows apontando para o banco do fixture, com diretório
    /// de lease próprio (mantido vivo pelo `TempDir` devolvido).
    fn workflows_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "workflows",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }
    #[tokio::test]
    async fn execucao_de_fluxo_persiste_run_e_memoria() {
        let (state, fixture) = workflow_app().await;
        let (writer, _lease_dir) = workflows_writer(fixture.db.path(), 500);
        let state = state.with_workflows_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/workflows",
            &auth,
            Some(
                r#"{"title":"Fluxo Run","description":"descrição do fluxo","nodes":[
                    {"id":"n1","title":"Gatilho","type":"trigger"},
                    {"id":"n2","title":"Especialista","type":"agent","agentRole":"tutor"},
                    {"id":"n3","title":"Entrega","type":"memory"}
                ]}"#,
            ),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        let id = created.json["id"].as_str().unwrap().to_owned();
        let run = send(
            state.clone(),
            Method::POST,
            &format!("/api/v1/workflows/{id}/run"),
            &auth,
            None,
        )
        .await;
        assert_eq!(run.status, StatusCode::OK);
        // Sem agente cadastrado e sem IA no ambiente: a etapa vira aviso com o
        // motivo (nunca um texto pronto marcado como sucesso).
        assert_eq!(run.json["status"], "warning");
        assert_eq!(run.json["workflow_id"], id.as_str());
        assert!(run.json["id"].as_str().unwrap().starts_with("run_"));
        let steps = run.json["steps"].as_array().unwrap();
        assert_eq!(steps.len(), 3);
        assert_eq!(
            steps[0]["output"],
            "Execução iniciada manualmente pelo painel Flow Architect."
        );
        assert_eq!(steps[1]["status"], "warning");
        assert!(steps[1]["output"]
            .as_str()
            .unwrap()
            .starts_with("Aviso: nenhum agente cadastrado"));
        // O passo de entrega reflete o aviso (não é sucesso com texto pronto).
        assert_eq!(steps[2]["status"], "warning");
        assert!(steps[2]["output"]
            .as_str()
            .unwrap()
            .starts_with("Aviso: o fluxo teve 1 aviso em etapa anterior"));
        assert!(run.json["summary"]
            .as_str()
            .unwrap()
            .contains("executado com 1 aviso (3/3 etapas)"));
        let repo = calmon_storage::WorkflowsRepository::writable(fixture.db.path()).unwrap();
        let saved = repo.load_workflows().unwrap();
        assert_eq!(saved[0]["last_run_status"], "warning");
        assert_eq!(repo.load_runs().unwrap().len(), 1);
        let agents = calmon_storage::AgentsRepository::writable(fixture.db.path()).unwrap();
        let brain: Vec<serde_json::Value> = agents
            .load_namespace(calmon_storage::BRAIN_MEMORIES_NAMESPACE)
            .unwrap()
            .unwrap_or_default();
        assert_eq!(brain.len(), 1);
        assert_eq!(brain[0]["title"], "Fluxo com aviso: Fluxo Run");
        assert_eq!(brain[0]["agent_name"], "Flow Architect");
        assert_eq!(brain[0]["owner_user_id"], "ana");
        let missing = send(
            state,
            Method::POST,
            "/api/v1/workflows/wf_inexistente/run",
            &auth,
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(
            missing.json["detail"],
            "Fluxo não encontrado para execução."
        );
    }
    /// Remove (e restaura) as chaves de provedor do ambiente: cenário "sem modelo".
    struct CleanProviderEnv(Vec<(&'static str, Option<std::ffi::OsString>)>);
    impl Drop for CleanProviderEnv {
        fn drop(&mut self) {
            for (name, value) in self.0.drain(..) {
                match value {
                    Some(value) => std::env::set_var(name, value),
                    None => std::env::remove_var(name),
                }
            }
        }
    }
    fn clean_provider_env() -> CleanProviderEnv {
        let names = [
            "ANTHROPIC_API_KEY",
            "OPENAI_API_KEY",
            "DEEPSEEK_API_KEY",
            "NVIDIA_API_KEY",
            "GROQ_API_KEY",
            "OPENROUTER_API_KEY",
            "XAI_API_KEY",
            "CUSTOM_LLM_API_KEY",
            "CUSTOM_LLM_BASE_URL",
            "CUSTOM_LLM_MODEL",
            "GEMINI_API_KEY",
        ];
        let saved = names
            .iter()
            .map(|name| (*name, std::env::var_os(name)))
            .collect::<Vec<_>>();
        for name in names {
            std::env::remove_var(name);
        }
        CleanProviderEnv(saved)
    }
    #[tokio::test]
    async fn agente_sem_modelo_vira_aviso_com_motivo_e_entrega_reflete_o_aviso() {
        let _env = clean_provider_env();
        let (state, fixture) = workflow_app_with(Some(seeded_agents())).await;
        let (writer, _lease_dir) = workflows_writer(fixture.db.path(), 500);
        let state = state.with_workflows_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/workflows",
            &auth,
            Some(
                r#"{"title":"Fluxo Sem Modelo","description":"teste","nodes":[
                    {"id":"n1","title":"Gatilho","type":"trigger"},
                    {"id":"n2","title":"Atlas","type":"agent","agentRole":"software_architect"},
                    {"id":"n3","title":"Entrega","type":"memory"}
                ]}"#,
            ),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        let id = created.json["id"].as_str().unwrap().to_owned();
        let run = send(
            state,
            Method::POST,
            &format!("/api/v1/workflows/{id}/run"),
            &auth,
            None,
        )
        .await;
        assert_eq!(run.status, StatusCode::OK, "{}", run.body);
        assert_eq!(run.json["status"], "warning");
        let steps = run.json["steps"].as_array().unwrap();
        assert_eq!(steps.len(), 3);
        assert_eq!(steps[0]["status"], "success");
        assert_eq!(steps[1]["status"], "warning");
        let agent_output = steps[1]["output"].as_str().unwrap();
        assert!(
            agent_output.starts_with(
                "Aviso: nenhum modelo de IA disponível para Atlas (papel \"software_architect\")"
            ),
            "{agent_output}"
        );
        assert!(
            agent_output.contains("Configure uma chave em Modelos"),
            "{agent_output}"
        );
        // O passo final reflete o aviso, sem texto pronto de sucesso.
        assert_eq!(steps[2]["status"], "warning");
        let final_output = steps[2]["output"].as_str().unwrap();
        assert!(
            final_output.starts_with("Aviso: o fluxo teve 1 aviso em etapa anterior"),
            "{final_output}"
        );
        assert!(
            !final_output.contains("Resultado salvo automaticamente"),
            "{final_output}"
        );
        assert_eq!(
            run.json["summary"],
            "Fluxo \"Fluxo Sem Modelo\" executado com 1 aviso (3/3 etapas)."
        );
        // A memória é registrada como fluxo com aviso, não como "Fluxo concluído".
        let agents = calmon_storage::AgentsRepository::writable(fixture.db.path()).unwrap();
        let brain: Vec<serde_json::Value> = agents
            .load_namespace(calmon_storage::BRAIN_MEMORIES_NAMESPACE)
            .unwrap()
            .unwrap_or_default();
        assert_eq!(brain.len(), 1);
        assert_eq!(brain[0]["title"], "Fluxo com aviso: Fluxo Sem Modelo");
        assert!(brain[0]["content"]
            .as_str()
            .unwrap()
            .contains("Aviso: nenhum modelo de IA disponível"));
        assert!(brain[0]["tags"]
            .as_array()
            .unwrap()
            .iter()
            .any(|tag| tag == "aviso"));
    }
    #[tokio::test]
    async fn agente_com_falha_da_ia_vira_aviso_com_o_motivo() {
        let (state, fixture) = workflow_app_with(Some(seeded_agents())).await;
        let (writer, _lease_dir) = workflows_writer(fixture.db.path(), 500);
        // Porta fechada: o provedor responde erro de conexão rápido.
        let state = state
            .with_workflows_writer(writer)
            .with_assistant_loop(roundtable_runtime("http://127.0.0.1:1/v1".to_owned()));
        let auth = [("x-calmon-session", SESSION)];
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/workflows",
            &auth,
            Some(
                r#"{"title":"Fluxo IA Falhou","description":"teste","nodes":[
                    {"id":"n1","title":"Gatilho","type":"trigger"},
                    {"id":"n2","title":"Atlas","type":"agent","agentRole":"software_architect"},
                    {"id":"n3","title":"Entrega","type":"memory"}
                ]}"#,
            ),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        let id = created.json["id"].as_str().unwrap().to_owned();
        let run = send(
            state,
            Method::POST,
            &format!("/api/v1/workflows/{id}/run"),
            &auth,
            None,
        )
        .await;
        assert_eq!(run.status, StatusCode::OK, "{}", run.body);
        assert_eq!(run.json["status"], "warning");
        let steps = run.json["steps"].as_array().unwrap();
        assert_eq!(steps.len(), 3);
        assert_eq!(steps[1]["status"], "warning");
        let agent_output = steps[1]["output"].as_str().unwrap();
        assert!(
            agent_output.starts_with("Aviso: a IA falhou em Atlas (modelo test-model): "),
            "{agent_output}"
        );
        // O motivo do provedor aparece na saída (não é só "falhou").
        assert!(
            agent_output.len() > "Aviso: a IA falhou em Atlas (modelo test-model): ".len(),
            "{agent_output}"
        );
        assert_eq!(steps[2]["status"], "warning");
        let final_output = steps[2]["output"].as_str().unwrap();
        assert!(
            final_output.starts_with("Aviso: o fluxo teve 1 aviso em etapa anterior"),
            "{final_output}"
        );
        assert_eq!(
            run.json["summary"],
            "Fluxo \"Fluxo IA Falhou\" executado com 1 aviso (3/3 etapas)."
        );
        let agents = calmon_storage::AgentsRepository::writable(fixture.db.path()).unwrap();
        let brain: Vec<serde_json::Value> = agents
            .load_namespace(calmon_storage::BRAIN_MEMORIES_NAMESPACE)
            .unwrap()
            .unwrap_or_default();
        assert_eq!(brain.len(), 1);
        assert_eq!(brain[0]["title"], "Fluxo com aviso: Fluxo IA Falhou");
        assert!(brain[0]["content"]
            .as_str()
            .unwrap()
            .contains("Aviso: a IA falhou em Atlas"));
    }
    #[tokio::test]
    async fn cancelamento_entre_nos_encerra_o_run_como_erro() {
        let (state, fixture) = workflow_app_with(Some(seeded_agents())).await;
        let (writer, _lease_dir) = workflows_writer(fixture.db.path(), 500);
        let state = state.with_workflows_writer(writer);
        let repo = calmon_storage::WorkflowsRepository::writable(fixture.db.path()).unwrap();
        let now = repo.now_iso().unwrap();
        repo.create_workflow(
            &serde_json::json!({
                "title": "Fluxo Cancelável",
                "nodes": [
                    {"id": "n1", "title": "Gatilho", "type": "trigger"},
                    {"id": "n2", "title": "Especialista", "type": "agent", "agentRole": "software_architect"},
                    {"id": "n3", "title": "Memória", "type": "memory"}
                ]
            }),
            &now,
            Some("wf_cancel"),
        )
        .unwrap();
        drop(repo);
        // O provedor falso pede o cancelamento ao receber a inferência do nó
        // `agent`: o run termina o passo em andamento e para no próximo nó.
        let (base_url, server, _captured) = spawn_fake_with_cancel(
            vec![text_round("resposta do especialista")],
            state.workflow_runs.clone(),
            "wf_cancel",
        )
        .await;
        let state = state.with_assistant_loop(roundtable_runtime(base_url));
        let run = super::execute_saved_workflow(&state, "ana", "Ana", "wf_cancel")
            .await
            .expect("run");
        server.abort();
        assert_eq!(run["status"], "error");
        // trigger + agent; o nó de memória não roda.
        assert_eq!(run["steps"].as_array().unwrap().len(), 2);
        assert_eq!(
            run["summary"],
            "Fluxo \"Fluxo Cancelável\" cancelado após 2/3 etapas."
        );
        let repo = calmon_storage::WorkflowsRepository::read_only(fixture.db.path()).unwrap();
        assert_eq!(
            repo.load_workflows().unwrap()[0]["last_run_status"],
            "error"
        );
        assert_eq!(repo.load_runs().unwrap()[0]["status"], "error");
        // A execução saiu do registro ao terminar.
        assert!(!state.workflow_runs.is_running("wf_cancel"));
    }
    #[tokio::test]
    async fn condicao_interrompe_o_fluxo_quando_nao_atendida() {
        let (state, fixture) = workflow_app().await;
        let (writer, _lease_dir) = workflows_writer(fixture.db.path(), 500);
        let state = state.with_workflows_writer(writer);
        let repo = calmon_storage::WorkflowsRepository::writable(fixture.db.path()).unwrap();
        let now = repo.now_iso().unwrap();
        for (id, value) in [("wf_cond_ok", "manual"), ("wf_cond_fail", "inexistente")] {
            repo.create_workflow(
                &serde_json::json!({
                    "title": format!("Fluxo {id}"),
                    "nodes": [
                        {"id": "n1", "title": "Gatilho", "type": "trigger"},
                        {"id": "n2", "title": "Checagem", "type": "condition", "config": {"operator": "contains", "value": value}},
                        {"id": "n3", "title": "Memória", "type": "memory"}
                    ]
                }),
                &now,
                Some(id),
            )
            .unwrap();
        }
        drop(repo);
        // O gatilho manual produz "...painel Flow Architect.", que contém "manual".
        let ok = super::execute_saved_workflow(&state, "ana", "Ana", "wf_cond_ok")
            .await
            .expect("run ok");
        assert_eq!(ok["status"], "success");
        assert_eq!(ok["steps"].as_array().unwrap().len(), 3);
        assert_eq!(
            ok["steps"][1]["output"],
            "Condição atendida (contains \"manual\")."
        );
        let failed = super::execute_saved_workflow(&state, "ana", "Ana", "wf_cond_fail")
            .await
            .expect("run fail");
        assert_eq!(failed["status"], "success");
        assert_eq!(failed["steps"].as_array().unwrap().len(), 2);
        assert_eq!(
            failed["steps"][1]["output"],
            "Condição não atendida (contains \"inexistente\"): o fluxo é interrompido aqui."
        );
        assert_eq!(
            failed["summary"],
            "Fluxo \"Fluxo wf_cond_fail\" interrompido pela condição em \"Checagem\" (2/3 etapas)."
        );
    }
    #[tokio::test]
    async fn execute_saved_workflow_direto_persiste_e_sinaliza_fluxo_inexistente() {
        let (state, fixture) = workflow_app().await;
        let (writer, _lease_dir) = workflows_writer(fixture.db.path(), 500);
        let state = state.with_workflows_writer(writer);
        let repo = calmon_storage::WorkflowsRepository::writable(fixture.db.path()).unwrap();
        let now = repo.now_iso().unwrap();
        repo.create_workflow(
            &serde_json::json!({
                "title": "Fluxo Direto",
                "nodes": [
                    {"id": "n1", "title": "Gatilho", "type": "trigger"},
                    {"id": "n2", "title": "Memória", "type": "memory"}
                ]
            }),
            &now,
            Some("wf_direto"),
        )
        .unwrap();
        drop(repo);
        match super::execute_saved_workflow(&state, "ana", "Ana", "wf_direto").await {
            Ok(run) => {
                assert_eq!(run["status"], "success");
                assert_eq!(run["workflow_id"], "wf_direto");
                assert!(run["id"].as_str().unwrap().starts_with("run_"));
                assert_eq!(run["steps"].as_array().unwrap().len(), 2);
                assert!(run["steps"][1]["output"]
                    .as_str()
                    .unwrap()
                    .contains("Segundo Cérebro"));
            }
            Err(_) => panic!("execução direta deveria concluir"),
        }
        let repo = calmon_storage::WorkflowsRepository::read_only(fixture.db.path()).unwrap();
        assert_eq!(
            repo.load_workflows().unwrap()[0]["last_run_status"],
            "success"
        );
        assert_eq!(repo.load_runs().unwrap().len(), 1);
        let agents = calmon_storage::AgentsRepository::writable(fixture.db.path()).unwrap();
        let brain: Vec<serde_json::Value> = agents
            .load_namespace(calmon_storage::BRAIN_MEMORIES_NAMESPACE)
            .unwrap()
            .unwrap_or_default();
        assert_eq!(brain.len(), 1);
        assert_eq!(brain[0]["owner_user_id"], "ana");
        assert_eq!(brain[0]["owner_name"], "Ana");
        assert!(matches!(
            super::execute_saved_workflow(&state, "ana", "Ana", "wf_inexistente").await,
            Err(super::WorkflowRunError::NotFound)
        ));
    }
    #[tokio::test]
    async fn escritas_de_workflows_sob_lease_quando_o_escritor_existe() {
        let (state, fixture) = workflow_app().await;
        let (writer, _lease_dir) = workflows_writer(fixture.db.path(), 500);
        let state = state.with_workflows_writer(writer);
        let auth = [("x-calmon-session", SESSION)];
        let created = send(
            state.clone(),
            Method::POST,
            "/api/v1/workflows",
            &auth,
            Some(
                r#"{"title":"Fluxo Teste","schedule_enabled":true,"schedule_cron":"*/5 * * * *","nodes":[{"id":"n1"}]}"#,
            ),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED);
        assert_eq!(created.json["title"], "Fluxo Teste");
        assert_eq!(created.json["schedule_enabled"], true);
        let id = created.json["id"].as_str().unwrap().to_owned();
        assert!(id.starts_with("wf_"));
        {
            let repo = calmon_storage::WorkflowsRepository::writable(fixture.db.path()).unwrap();
            let saved = repo.load_workflows().unwrap();
            assert_eq!(saved[0]["id"], id.as_str());
            assert_eq!(saved[0]["nodes"], serde_json::json!([{"id": "n1"}]));
        }
        let updated = send(
            state.clone(),
            Method::PUT,
            &format!("/api/v1/workflows/{id}"),
            &auth,
            Some(r#"{"title":"  Renomeado  ","description":"nova","nodes":[{"id":"n2"}]}"#),
        )
        .await;
        assert_eq!(updated.status, StatusCode::OK);
        assert_eq!(updated.json["title"], "Renomeado");
        assert_eq!(updated.json["description"], "nova");
        let generated = send(
            state.clone(),
            Method::POST,
            "/api/v1/workflows/generate",
            &auth,
            Some(r#"{"prompt":"Todo dia às 8h quero um resumo"}"#),
        )
        .await;
        assert_eq!(generated.status, StatusCode::CREATED);
        assert_eq!(generated.json["schedule_cron"], "0 8 * * *");
        assert_eq!(generated.json["schedule_enabled"], true);
        let invalid = send(
            state.clone(),
            Method::POST,
            "/api/v1/workflows",
            &auth,
            Some(r#"{"schedule_enabled":true,"schedule_cron":"nope"}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "api_error");
        assert_eq!(
            invalid.json["detail"],
            "Expressão Cron inválida. Use 5 campos (ex.: 0 8 * * *)."
        );
        let missing = send(
            state.clone(),
            Method::PUT,
            "/api/v1/workflows/wf_404",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
        assert_eq!(missing.json["code"], "not_found");
        assert_eq!(missing.json["detail"], "Fluxo não encontrado.");
        let deleted = send(
            state,
            Method::DELETE,
            &format!("/api/v1/workflows/{id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted.status, StatusCode::OK);
        assert_eq!(deleted.json, serde_json::json!({"deleted": true}));
        let repo = calmon_storage::WorkflowsRepository::writable(fixture.db.path()).unwrap();
        assert!(!repo
            .load_workflows()
            .unwrap()
            .iter()
            .any(|workflow| workflow["id"] == id.as_str()));
    }
    #[tokio::test]
    async fn escrita_de_workflow_sem_sessao_responde_401() {
        let (state, fixture) = workflow_app().await;
        let (writer, _lease_dir) = workflows_writer(fixture.db.path(), 500);
        let state = state.with_workflows_writer(writer);
        let response = send(
            state,
            Method::POST,
            "/api/v1/workflows",
            &[],
            Some(r#"{"title":"Sem sessão"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
    }
    #[tokio::test]
    async fn escrita_de_workflow_com_lease_ocupado_responde_503_writer_busy() {
        let (state, fixture) = workflow_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let coordinator =
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path()));
        let held = coordinator
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let writer = std::sync::Arc::new(crate::writer::DomainWriter::new(
            "workflows",
            fixture.db.path(),
            coordinator,
            std::time::Duration::from_millis(100),
        ));
        let state = state.with_workflows_writer(writer);
        let response = send(
            state,
            Method::POST,
            "/api/v1/workflows",
            &[("x-calmon-session", SESSION)],
            Some("{}"),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }
    // ------------------------------------------ Mesa Redonda (office)
    #[derive(Clone)]
    struct FakeProvider {
        scripts: Arc<Mutex<VecDeque<String>>>,
        captured: Arc<Mutex<Vec<serde_json::Value>>>,
        /// Quando presente, o pedido ao provedor dispara o cancelamento do run
        /// (mesma marcação de `POST /workflows/:id/cancel`) antes de responder.
        cancel: Option<(Arc<ActiveWorkflowRuns>, String)>,
    }
    async fn provider_handler(
        AxumState(fake): AxumState<FakeProvider>,
        body: Bytes,
    ) -> axum::response::Response {
        fake.captured
            .lock()
            .map(|mut captured| {
                captured.push(serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null))
            })
            .ok();
        if let Some((registry, workflow_id)) = &fake.cancel {
            registry.request_cancel(workflow_id);
        }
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
    async fn spawn_fake(
        scripts: Vec<String>,
    ) -> (
        String,
        tokio::task::JoinHandle<()>,
        Arc<Mutex<Vec<serde_json::Value>>>,
    ) {
        spawn_fake_inner(scripts, None).await
    }
    /// Provedor falso que cancela o run ao receber o pedido de inferência.
    async fn spawn_fake_with_cancel(
        scripts: Vec<String>,
        registry: Arc<ActiveWorkflowRuns>,
        workflow_id: &str,
    ) -> (
        String,
        tokio::task::JoinHandle<()>,
        Arc<Mutex<Vec<serde_json::Value>>>,
    ) {
        spawn_fake_inner(scripts, Some((registry, workflow_id.to_owned()))).await
    }
    async fn spawn_fake_inner(
        scripts: Vec<String>,
        cancel: Option<(Arc<ActiveWorkflowRuns>, String)>,
    ) -> (
        String,
        tokio::task::JoinHandle<()>,
        Arc<Mutex<Vec<serde_json::Value>>>,
    ) {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("porta");
        let address = listener.local_addr().expect("endereço");
        let fake = FakeProvider {
            scripts: Arc::new(Mutex::new(scripts.into())),
            captured: Arc::new(Mutex::new(Vec::new())),
            cancel,
        };
        let captured = fake.captured.clone();
        let app = Router::new()
            .route("/v1/chat/completions", post(provider_handler))
            .with_state(fake);
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}/v1"), task, captured)
    }
    fn sse(payload: serde_json::Value) -> String {
        format!(
            "data: {}\n\n",
            serde_json::to_string(&payload).unwrap_or_default()
        )
    }
    fn text_round(text: &str) -> String {
        // Dois deltas: o texto é acumulado entre os eventos do stream.
        let mid = text
            .char_indices()
            .nth(text.chars().count() / 2)
            .map(|(index, _)| index)
            .unwrap_or(0);
        let (first, second) = text.split_at(mid);
        [
            sse(serde_json::json!({ "choices": [{ "index": 0, "delta": { "content": first } }] })),
            sse(serde_json::json!({ "choices": [{ "index": 0, "delta": { "content": second } }] })),
            sse(serde_json::json!({ "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }] })),
            "data: [DONE]\n\n".to_owned(),
        ]
        .concat()
    }
    /// Dois agentes no catálogo (`agents_list`) com o formato real do Node.
    fn seeded_agents() -> serde_json::Value {
        let mut atlas = TurnAgent::master_default("2026-01-01T00:00:00.000Z");
        atlas.role = "software_architect".to_owned();
        atlas.name = "Arquiteto de Software".to_owned();
        atlas.proper_name = "Atlas".to_owned();
        atlas.category = "dev".to_owned();
        atlas.mission = "Arquitetura escalável".to_owned();
        let mut kira = atlas.clone();
        kira.role = "sentinel_security".to_owned();
        kira.name = "Segurança & SOC".to_owned();
        kira.proper_name = "Kira".to_owned();
        kira.category = "security".to_owned();
        kira.mission = "Auditoria de segurança".to_owned();
        serde_json::json!([atlas, kira])
    }
    fn roundtable_runtime(base_url: String) -> Arc<AssistantRuntime> {
        let client = calmon_services::provider::OpenAiClient::builder(base_url, "test")
            .build()
            .expect("cliente");
        Arc::new(AssistantRuntime {
            client,
            model: "test-model".to_owned(),
            max_steps: 1,
            fallback_clients: Vec::new(),
            is_local: false,
        })
    }
    #[tokio::test]
    async fn mesa_redonda_delibera_persiste_veredito_e_responde_sessao() {
        let (state, fixture) = workflow_app_with(Some(seeded_agents())).await;
        let (writer, _lease_dir) = workflows_writer(fixture.db.path(), 500);
        let state = state.with_workflows_writer(writer);
        let model_json = serde_json::json!({
            "turns": [
                { "agent_role": "software_architect", "stance": "Arquitetura primeiro", "key_point": "ponto A", "recommendation": "reco A" },
                { "agent_role": "sentinel_security", "stance": "Segurança primeiro", "key_point": "ponto B", "recommendation": "reco B" }
            ],
            "verdict": "Veredito consolidado.",
            "action_items": ["Passo 1", "Passo 2", "Passo 3"]
        })
        .to_string();
        let (base_url, server, captured) = spawn_fake(vec![text_round(&model_json)]).await;
        let state = state.with_assistant_loop(roundtable_runtime(base_url));
        let response = send(
            state,
            Method::POST,
            "/api/v1/office/roundtable",
            &[("x-calmon-session", SESSION)],
            Some(
                r#"{"topic":"Arquitetura segura","participant_roles":["software_architect","sentinel_security"]}"#,
            ),
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["verdict"], "Veredito consolidado.");
        assert_eq!(response.json["status"], "completed");
        assert_eq!(response.json["topic"], "Arquitetura segura");
        assert_eq!(response.json["assistant_name"], "Calmon IA");
        assert_eq!(response.json["model_used"], "test-model");
        assert!(response.json["id"].as_str().unwrap().starts_with("rt_"));
        let turns = response.json["turns"].as_array().unwrap();
        assert_eq!(turns.len(), 2);
        assert_eq!(turns[0]["agent_proper_name"], "Atlas");
        assert_eq!(turns[0]["department"], "dev");
        assert_eq!(turns[0]["stance"], "Arquitetura primeiro");
        assert_eq!(turns[1]["agent_name"], "Segurança & SOC");
        assert_eq!(
            response.json["action_items"],
            serde_json::json!(["Passo 1", "Passo 2", "Passo 3"])
        );
        // O prompt levou o roster do catálogo semeado.
        let requests = captured.lock().expect("captura").clone();
        let sent = requests.first().expect("pedido ao provedor");
        assert_eq!(
            sent["response_format"],
            serde_json::json!({ "type": "json_object" })
        );
        let prompt = sent["messages"][1]["content"].as_str().expect("prompt");
        assert!(
            prompt.contains("Atlas (Arquiteto de Software, role=software_architect, depto=dev)")
        );
        assert!(prompt.contains("Kira (Segurança & SOC, role=sentinel_security, depto=security)"));
        // Veredito no Segundo Cérebro, no mesmo formato do `verdictMem`.
        let repo = calmon_storage::AgentsRepository::writable(fixture.db.path()).unwrap();
        let brain: Vec<serde_json::Value> = repo
            .load_namespace(calmon_storage::BRAIN_MEMORIES_NAMESPACE)
            .unwrap()
            .unwrap_or_default();
        assert_eq!(brain.len(), 1);
        let memory = &brain[0];
        assert!(memory["id"].as_str().unwrap().starts_with("mem_rt_"));
        assert_eq!(
            memory["title"],
            "Veredito da Mesa Redonda: Arquitetura segura"
        );
        assert_eq!(memory["layer"], "household");
        assert_eq!(memory["owner_user_id"], "ana");
        assert_eq!(memory["owner_name"], "ana");
        assert_eq!(memory["agent_role"], "calmon_master");
        assert_eq!(memory["agent_name"], "Calmon IA");
        assert_eq!(memory["source_kind"], "chat_research");
        assert_eq!(memory["source_label"], "Mesa Redonda · Atlas, Kira");
        assert_eq!(
            memory["tags"],
            serde_json::json!(["mesa-redonda", "conselho", "atlas", "kira"])
        );
        assert_eq!(memory["pinned"], false);
        assert_eq!(memory["confidence"], 0.95);
        assert_eq!(
            memory["embedding"].as_array().unwrap().len(),
            calmon_storage::EMBEDDING_DIMS
        );
        assert!(memory["content"]
            .as_str()
            .unwrap()
            .contains("Próximos passos:\n- Passo 1\n- Passo 2\n- Passo 3"));
    }
    #[tokio::test]
    async fn mesa_redonda_sem_tema_responde_400_e_sem_runtime_502() {
        let (state, _fixture) = authenticated_app().await;
        let auth = [("x-calmon-session", SESSION)];
        let empty = send(
            state.clone(),
            Method::POST,
            "/api/v1/office/roundtable",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(empty.status, StatusCode::BAD_REQUEST);
        assert_eq!(empty.json["detail"], "Informe um tema para a Mesa Redonda.");
        // O wrapper do Express (`server.ts`) acrescenta o code de fallback.
        assert_eq!(empty.json["code"], "api_error");
        assert!(empty.json.get("error").is_none());
        let without_runtime = send(
            state,
            Method::POST,
            "/api/v1/office/roundtable",
            &auth,
            Some(r#"{"topic":"Arquitetura"}"#),
        )
        .await;
        assert_eq!(without_runtime.status, StatusCode::BAD_GATEWAY);
        assert_eq!(
            without_runtime.json["detail"],
            "Falha ao conduzir Mesa Redonda."
        );
        assert_eq!(without_runtime.json["code"], "internal_error");
        assert!(without_runtime.json.get("error").is_none());
    }
    #[tokio::test]
    async fn mesa_redonda_cai_no_conselho_hibrido_quando_o_modelo_falha() {
        let (state, fixture) = workflow_app_with(None).await;
        let (writer, _lease_dir) = workflows_writer(fixture.db.path(), 500);
        let state = state.with_workflows_writer(writer);
        let (base_url, server, _captured) = spawn_fake(vec![text_round("sem json")]).await;
        let state = state.with_assistant_loop(roundtable_runtime(base_url));
        let response = send(
            state,
            Method::POST,
            "/api/v1/office/roundtable",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"topic":"Arquitetura"}"#),
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.json["model_used"], "conselho-hibrido");
        // Sem catálogo, os 3 embutidos participam.
        assert_eq!(response.json["participants"].as_array().unwrap().len(), 3);
        assert_eq!(response.json["turns"].as_array().unwrap().len(), 3);
        assert_eq!(response.json["turns"][0]["agent_proper_name"], "Atlas");
        assert_eq!(
            response.json["turns"][0]["stance"],
            "Arquitetura escalável e pragmática"
        );
        assert_eq!(
            response.json["turns"][1]["stance"],
            "Segurança & privacidade primeiro"
        );
    }
    // ------------------------------------------------ Fábrica de artefatos
    #[tokio::test]
    async fn artefato_com_kind_invalido_responde_400_sem_envelope() {
        let (state, _fixture) = authenticated_app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/artifacts/generate",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"kind":"docx","topic":"Tema"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.content_type.as_deref(), Some("application/json"));
        // O Express responde `{detail}` e o wrapper acrescenta o code.
        assert_eq!(
            response.json,
            serde_json::json!({
                "detail": "Formato inválido. Escolha pptx, pdf ou png.",
                "code": "api_error",
            })
        );
    }
    #[tokio::test]
    async fn artefato_sem_tema_responde_400() {
        let (state, _fixture) = authenticated_app().await;
        for body in [r#"{}"#, r#"{"topic":"   "}"#, r#"{"kind":"pdf"}"#] {
            let response = send(
                state.clone(),
                Method::POST,
                "/api/v1/artifacts/generate",
                &[("x-calmon-session", SESSION)],
                Some(body),
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(
                response.json,
                serde_json::json!({
                    "detail": "Informe o tema do artefato a ser gerado.",
                    "code": "api_error",
                }),
                "{body}"
            );
        }
    }
    #[tokio::test]
    async fn artefato_sem_runtime_responde_502() {
        let (state, _fixture) = authenticated_app().await;
        let response = send(
            state,
            Method::POST,
            "/api/v1/artifacts/generate",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"kind":"png","topic":"Pôster"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_GATEWAY);
        assert_eq!(
            response.json,
            serde_json::json!({
                "detail": "Falha ao gerar artefato.",
                "code": "internal_error",
            })
        );
    }
    #[tokio::test]
    async fn artefato_gera_payload_estruturado_com_o_modelo() {
        let (state, _fixture) = authenticated_app().await;
        let model_json = serde_json::json!({
            "title": "Plano de Expansão",
            "subtitle": "Síntese executiva",
            "slides": [
                { "title": "Cenário", "subtitle": "Hoje", "bullets": ["a", "b"], "speakerNotes": "nota 1" },
                { "title": "Próximos passos", "bullets": ["c"], "speakerNotes": "nota 2" }
            ]
        })
        .to_string();
        let (base_url, server, captured) = spawn_fake(vec![text_round(&model_json)]).await;
        let state = state.with_assistant_loop(roundtable_runtime(base_url));
        let response = send(
            state,
            Method::POST,
            "/api/v1/artifacts/generate",
            &[("x-calmon-session", SESSION)],
            // `PPTX` maiúsculo prova o toLowerCase do Node.
            Some(
                r#"{"kind":"PPTX","topic":"Plano de Expansão","context":"resumo anterior","assistant_name":"Aurora"}"#,
            ),
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK, "{}", response.body);
        assert_eq!(response.content_type.as_deref(), Some("application/json"));
        assert_eq!(response.json["kind"], "pptx");
        assert_eq!(response.json["title"], "Plano de Expansão");
        assert_eq!(response.json["subtitle"], "Síntese executiva");
        assert_eq!(response.json["author"], "Aurora");
        assert_eq!(response.json["model_used"], "test-model");
        assert!(response.json["id"].as_str().unwrap().starts_with("art_"));
        assert!(response.json["created_at"].as_str().unwrap().ends_with('Z'));
        let slides = response.json["slides"].as_array().unwrap();
        assert_eq!(slides.len(), 2);
        assert_eq!(slides[0]["title"], "Cenário");
        assert_eq!(slides[0]["bullets"], serde_json::json!(["a", "b"]));
        assert_eq!(slides[0]["speakerNotes"], "nota 1");
        // O payload do pptx não carrega seções nem SVG.
        assert!(response.json.get("sections").is_none());
        assert!(response.json.get("svg_markup").is_none());
        // O provedor recebeu o prompt do pptx com tema, contexto e modo JSON.
        let requests = captured.lock().expect("captura").clone();
        let sent = requests.first().expect("pedido ao provedor");
        assert_eq!(
            sent["response_format"],
            serde_json::json!({ "type": "json_object" })
        );
        let prompt = sent["messages"][1]["content"].as_str().expect("prompt");
        assert!(prompt.contains("Plano de Expansão"));
        assert!(prompt.contains("Contexto extra: resumo anterior"));
    }
}
