//! Domínio `workflows` (server/routes/workflowsRouter.ts) — Lote D da Fase 4.
//!
//! ## Enumeração das 9 rotas
//!
//! | Rota | Situação | Motivo |
//! |---|---|---|
//! | `GET /api/v1/office/state` | **migrada** | só lê `serverState.officeAgentStatuses`/`activeRoundtable`/`recentRoundtables` (estado via headers) |
//! | `GET /api/v1/workflows` | **migrada** | só lê `serverState.savedWorkflows`/`workflowRuns` (estado via headers) + `workflowTemplates` estático |
//! | `POST /api/v1/office/roundtable` | adiada | deliberação por IA, muta `officeAgentStatuses`/`activeRoundtable`/`recentRoundtables`/`brainMemories`, persiste e emite WS |
//! | `POST /api/v1/workflows/generate` | adiada | cria em `savedWorkflows` e persiste no SQLite (`persistWorkflows`) |
//! | `POST /api/v1/workflows` | adiada | cria em `savedWorkflows` e persiste no SQLite |
//! | `PUT /api/v1/workflows/:id` | adiada | muta o fluxo em `savedWorkflows` e persiste no SQLite |
//! | `DELETE /api/v1/workflows/:id` | adiada | remove de `savedWorkflows` e persiste no SQLite |
//! | `POST /api/v1/workflows/:id/run` | adiada | inferência por IA, muta fluxo/execuções/cérebro, persiste e emite WS |
//! | `POST /api/v1/artifacts/generate` | adiada | geração de artefato por IA (PPTX/PDF/PNG); portar duplicaria o motor do Node |
//!
//! O Node continua sendo o **único escritor** do SQLite nesta fase: as 7 rotas
//! restantes permanecem no Express e o Axum nem as expõe (o teste de fronteira
//! garante 404/405). As 2 leituras recebem o estado atual do Node por headers
//! internos injetados pelo proxy (`server.ts`), com teto de tamanho e validação;
//! nada é truncado — se o estado não couber, o header é omitido e o Axum
//! responde 503 para o proxy cair no Express.
//!
//! `GET /workflows` também devolve `templates`. A lista é uma constante privada
//! de `workflowsRouter.ts` (não exportada), então o proxy não consegue
//! repassá-la sem editar o router; ela foi portada para [`WORKFLOW_TEMPLATES_JSON`]
//! e o contrato Express × Axum compara os dois lados byte a byte, impedindo
//! divergência silenciosa. O Axum aplica os mesmos cortes de leitura do Express:
//! `workflowRuns` em 20 e `recentRoundtables` em 6.

use axum::http::HeaderMap;
use axum::middleware;
use axum::routing::get;
use axum::{Json, Router};
use calmon_contracts::{OfficeStateResponse, WorkflowsResponse};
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
    // Mesma ordem do requireAuth do Express: sessão → CSRF/Origin → senha.
    let session_routes = Router::new()
        .route("/api/v1/workflows", get(list_workflows))
        .route("/api/v1/office/state", get(office_state))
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

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use crate::auth::test_support::{fixture, Fixture};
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

    /// As 7 rotas restantes continuam no Express: o Axum não pode expô-las.
    /// `POST /workflows` responde 405 porque o caminho existe só para GET; as
    /// demais caem no fallback 404 do envelope.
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
}
