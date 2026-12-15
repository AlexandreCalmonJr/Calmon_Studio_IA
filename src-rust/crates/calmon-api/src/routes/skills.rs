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
//! O Node continua sendo o **único escritor** do SQLite nesta fase: as 6 rotas
//! de escrita permanecem no Express e o Axum nem as expõe (o teste de fronteira
//! abaixo garante 404/405). As 2 rotas de leitura recebem o estado atual do Node
//! por headers internos injetados pelo proxy (`server.ts`), com teto de tamanho
//! e validação; nada é truncado.

use axum::http::HeaderMap;
use axum::middleware;
use axum::routing::get;
use axum::{Json, Router};
use calmon_contracts::{PonytailState, SkillRecord};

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
    // Mesma ordem do requireAuth do Express: sessão → CSRF/Origin → senha.
    let session_routes = Router::new()
        .route("/api/v1/skills", get(list_skills))
        .route("/api/v1/skills/ponytail", get(ponytail))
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
