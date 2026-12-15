//! Domínio `workflows` (server/routes/workflowsRouter.ts) — Lotes D e F da Fase 4.
//!
//! ## Enumeração das 9 rotas
//!
//! | Rota | Situação | Motivo |
//! |---|---|---|
//! | `GET /api/v1/office/state` | **migrada** | só lê `serverState.officeAgentStatuses`/`activeRoundtable`/`recentRoundtables` (estado via headers) |
//! | `GET /api/v1/workflows` | **migrada** | só lê `serverState.savedWorkflows`/`workflowRuns` (estado via headers) + `workflowTemplates` estático |
//! | `POST /api/v1/workflows` | **migrada sob flag** | escrita no SQLite (snapshot + espelho `workflows`); `CALMON_RUST_WRITES=workflows` |
//! | `POST /api/v1/workflows/generate` | **migrada sob flag** | parser determinístico do Flow Architect (sem IA) + escrita |
//! | `PUT /api/v1/workflows/:id` | **migrada sob flag** | muta o fluxo do snapshot e persiste |
//! | `DELETE /api/v1/workflows/:id` | **migrada sob flag** | remove do snapshot e persiste |
//! | `POST /api/v1/office/roundtable` | adiada | deliberação por IA, muta status/mesa/cérebro, persiste e emite WS |
//! | `POST /api/v1/workflows/:id/run` | adiada | inferência por IA, muta fluxo/execuções/cérebro, persiste e emite WS |
//! | `POST /api/v1/artifacts/generate` | adiada | geração de artefato por IA (PPTX/PDF/PNG); portar duplicaria o motor do Node |
//!
//! ## Escrita (Lote F)
//!
//! Por padrão o Node é o **único escritor**: as 4 rotas de CRUD ficam no Express
//! e o Axum nem as expõe (o teste de fronteira garante 404/405). Com
//! `CALMON_RUST_WRITES` contendo `workflows` (porta G9), as mesmas 4 rotas
//! existem aqui e cada escrita roda sob o lease do [`crate::writer::DomainWriter`]
//! com uma conexão gravável de vida curta e `BEGIN IMMEDIATE`; o proxy do
//! Express não cai no handler Express. `POST /workflows/:id/run` e
//! `POST /office/roundtable` seguem no Express (IA/streaming/WS).
//!
//! As 2 leituras recebem o estado atual do Node por headers internos injetados
//! pelo proxy (`server.ts`), com teto de tamanho e validação; nada é truncado —
//! se o estado não couber, o header é omitido e o Axum responde 503 para o
//! proxy cair no Express.
//!
//! `GET /workflows` também devolve `templates`. A lista é uma constante privada
//! de `workflowsRouter.ts` (não exportada), então o proxy não consegue
//! repassá-la sem editar o router; ela foi portada para [`WORKFLOW_TEMPLATES_JSON`]
//! e o contrato Express × Axum compara os dois lados byte a byte, impedindo
//! divergência silenciosa. O Axum aplica os mesmos cortes de leitura do Express:
//! `workflowRuns` em 20 e `recentRoundtables` em 6.

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use calmon_contracts::{DetailCodeError, OfficeStateResponse, WorkflowsResponse};
use calmon_storage::{WorkflowError, WorkflowsRepository};
use serde_json::Value;

use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session};
use crate::error::ApiError;
use crate::state::AppState;

/// `serverState.savedWorkflows` serializado pelo proxy.
const WORKFLOWS_HEADER: &str = "x-calmon-workflows";
/// `serverState.workflowRuns` serializado pelo proxy (o Axum corta em 20).
const WORKFLOW_RUNS_HEADER: &str = "x-calmon-workflow-runs";
/// `Array.from(serverState.officeAgentStatuses.values())` serializado pelo proxy.
const OFFICE_STATUSES_HEADER: &str = "x-calmon-office-statuses";
/// `serverState.activeRoundtable` (`RoundtableSession | null`) serializado pelo proxy.
const ACTIVE_ROUNDTABLE_HEADER: &str = "x-calmon-active-roundtable";
/// `serverState.recentRoundtables` serializado pelo proxy (o Axum corta em 6).
const RECENT_ROUNDTABLES_HEADER: &str = "x-calmon-recent-roundtables";

/// Mesmo teto das listas de skills/media (abaixo do limite de header HTTP).
pub const MAX_WORKFLOWS_HEADER_BYTES: usize = 12_288;
/// Execuções carregam passos com texto; mesmo teto da lista de fluxos.
pub const MAX_WORKFLOW_RUNS_HEADER_BYTES: usize = 12_288;
/// Status do escritório: um objeto pequeno por agente.
pub const MAX_OFFICE_STATUSES_HEADER_BYTES: usize = 8_192;
/// Uma sessão de mesa redonda pode ser grande, mas ainda cabe no teto.
pub const MAX_ACTIVE_ROUNDTABLE_HEADER_BYTES: usize = 8_192;
/// Até 6 sessões recentes (o Axum corta depois de validar).
pub const MAX_RECENT_ROUNDTABLES_HEADER_BYTES: usize = 12_288;

/// Cópia fiel de `workflowTemplates` (server/routes/workflowsRouter.ts:32-78).
///
/// A constante é privada no Express; o contrato do domínio compara esta lista
/// com a do Node byte a byte. Ordem de campos igual à do objeto original.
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
        .route("/api/v1/office/state", get(office_state));
    if writes_enabled {
        session_routes = session_routes
            .route("/api/v1/workflows/generate", post(generate_workflow))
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

/// Espelha `GET /workflows`: fluxos e as 20 execuções mais recentes do Node +
/// templates estáticos.
async fn list_workflows(headers: HeaderMap) -> Result<Json<WorkflowsResponse>, ApiError> {
    let workflows_raw = state_header(
        &headers,
        WORKFLOWS_HEADER,
        MAX_WORKFLOWS_HEADER_BYTES,
        "invalid_workflows_header",
    )?;
    let runs_raw = state_header(
        &headers,
        WORKFLOW_RUNS_HEADER,
        MAX_WORKFLOW_RUNS_HEADER_BYTES,
        "invalid_workflow_runs_header",
    )?;

    Ok(Json(WorkflowsResponse {
        workflows: parse_array(workflows_raw, WORKFLOWS_HEADER, "invalid_workflows_header")?,
        runs: parse_array(
            runs_raw,
            WORKFLOW_RUNS_HEADER,
            "invalid_workflow_runs_header",
        )?
        .into_iter()
        .take(20)
        .collect(),
        templates: workflow_templates(),
    }))
}

/// Espelha `GET /office/state`: status por agente, mesa ativa e as 6 recentes.
async fn office_state(headers: HeaderMap) -> Result<Json<OfficeStateResponse>, ApiError> {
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

/// Header interno obrigatório: ausente → 503 (o Node é a fonte da verdade e não
/// há fallback local no Axum); não ASCII ou acima do teto → 400.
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

/// Erro das rotas de escrita: o Express responde 400/404 como `{detail, code}`
/// (o wrapper da API acrescenta o code) e o lease/SQLite no envelope padrão.
enum WorkflowRouteError {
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

/// Executa uma operação de escrita do repositório de workflows sob lease.
///
/// `spawn_blocking`: o repositório é `rusqlite` síncrono e a espera pelo lease
/// não pode bloquear uma worker thread do runtime. `now` é lido dentro do
/// lease (mesma conexão gravável) e repassado à operação.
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
    .map_err(|err| {
        ApiError::internal(format!("Tarefa de escrita de workflows falhou: {err}"))
    })?;

    match outcome {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(error)) => Err(error.into()),
        Err(error) => Err(error.into_api_error(domain).into()),
    }
}

/// `POST /workflows` sob lease (201).
async fn create_workflow(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), WorkflowRouteError> {
    let body = body_value(body);
    let created = run_workflow_write(&state, move |repo, now| {
        repo.create_workflow(&body, now, None)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(created)))
}

/// `POST /workflows/generate` sob lease (parser determinístico, 201).
async fn generate_workflow(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<(StatusCode, Json<Value>), WorkflowRouteError> {
    let body = body_value(body);
    let created = run_workflow_write(&state, move |repo, now| {
        repo.generate_workflow(&body, now, None)
    })
    .await?;
    Ok((StatusCode::CREATED, Json(created)))
}

/// `PUT /workflows/:id` sob lease (200/400/404).
async fn update_workflow(
    State(state): State<AppState>,
    Path(id): Path<String>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, WorkflowRouteError> {
    let body = body_value(body);
    let updated = run_workflow_write(&state, move |repo, now| {
        repo.update_workflow(&id, &body, now)
    })
    .await?;
    Ok(Json(updated))
}

/// `DELETE /workflows/:id` sob lease (sempre 200, como o Express).
async fn delete_workflow(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Value>, WorkflowRouteError> {
    run_workflow_write(&state, move |repo, now| repo.delete_workflow(&id, now)).await?;
    Ok(Json(serde_json::json!({ "deleted": true })))
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use crate::auth::test_support::{fixture, Fixture, FixtureBuilder};
    use crate::{build_app, state::AppState};

    const SESSION: &str = "sess-ana";
    const WORKFLOWS_RAW: &str = r#"[{"id":"wf_b","title":"Fluxo B"},{"id":"wf_a","title":"Fluxo A"}]"#;
    const STATUSES_RAW: &str =
        r#"[{"agent_role":"software_architect","agent_name":"Atlas","mood":"debating"}]"#;
    const ACTIVE_RAW: &str =
        r#"{"id":"rt_abc","topic":"Arquitetura","turns":[],"verdict":"Cache local.","action_items":["Medir p95"]}"#;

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
        let (state, _fixture) = authenticated_app().await;
        let runs = runs_json(21);
        let response = request(
            state,
            Method::GET,
            "/api/v1/workflows",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Workflows", WORKFLOWS_RAW),
                ("X-Calmon-Workflow-Runs", &runs),
            ],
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
        // O corte é o do Express (slice(0, 20)) e os templates mantêm a ordem.
        assert_eq!(response.json["runs"].as_array().unwrap().len(), 20);
        assert_eq!(response.json["runs"][19]["id"], "run_19");
        assert_eq!(response.json["templates"][0]["id"], "tpl-morning-briefing");
        assert_eq!(response.json["templates"][4]["id"], "tpl-research-pptx");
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
    async fn workflows_sem_header_de_estado_responde_503() {
        let (state, _fixture) = authenticated_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/workflows",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Workflows", "[]"),
            ],
        )
        .await;

        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "service_unavailable");
        assert!(response.json["detail"]
            .as_str()
            .unwrap()
            .contains("x-calmon-workflow-runs"));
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
    async fn workflows_com_header_json_invalido_responde_400() {
        let (state, _fixture) = authenticated_app().await;
        for raw in ["{nao-e-json", r#"{"a":1}"#] {
            let response = request(
                state.clone(),
                Method::GET,
                "/api/v1/workflows",
                &[
                    ("x-calmon-session", SESSION),
                    ("X-Calmon-Workflows", raw),
                    ("X-Calmon-Workflow-Runs", "[]"),
                ],
            )
            .await;

            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{raw}");
            assert_eq!(response.json["code"], "invalid_workflows_header", "{raw}");
            assert_eq!(response.json["detail"], response.json["error"], "{raw}");
        }
    }

    #[tokio::test]
    async fn workflows_com_header_acima_do_teto_responde_400() {
        let (state, _fixture) = authenticated_app().await;
        let oversized = format!(
            r#"["{}"]"#,
            "x".repeat(super::MAX_WORKFLOW_RUNS_HEADER_BYTES)
        );
        let response = request(
            state,
            Method::GET,
            "/api/v1/workflows",
            &[
                ("x-calmon-session", SESSION),
                ("X-Calmon-Workflows", "[]"),
                ("X-Calmon-Workflow-Runs", &oversized),
            ],
        )
        .await;

        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.json["code"], "invalid_workflow_runs_header");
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
        let (state, _fixture) = authenticated_app().await;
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

    /// Sem a flag de escrita, as 7 rotas restantes continuam no Express e o
    /// Axum não pode expô-las. `POST /workflows` responde 405 porque o caminho
    /// existe só para GET; as demais caem no fallback 404 do envelope.
    #[tokio::test]
    async fn dominio_workflows_adiado_nao_e_exposto_no_axum() {
        let (state, _fixture) = authenticated_app().await;
        let deferred: &[(Method, &str, StatusCode)] = &[
            (
                Method::POST,
                "/api/v1/office/roundtable",
                StatusCode::NOT_FOUND,
            ),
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
            (
                Method::PUT,
                "/api/v1/workflows/wf_1",
                StatusCode::NOT_FOUND,
            ),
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
            (
                Method::POST,
                "/api/v1/artifacts/generate",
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

    /// Banco com auth + tabelas do domínio workflows.
    async fn workflow_app() -> (AppState, Fixture) {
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
        let fixture = builder.finish().await;
        (
            AppState::new("4.2.1").with_storage(fixture.db.clone()),
            fixture,
        )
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
}
