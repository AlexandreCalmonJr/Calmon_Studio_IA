use axum::extract::State;
use axum::http::HeaderMap;
use axum::middleware;
use axum::routing::get;
use axum::{Json, Router};
use calmon_contracts::{
    HealthResponse, OnboardingResponse, SidecarStatusResponse, UpdateCheckResponse,
};

use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session};
use crate::error::ApiError;
use crate::state::AppState;

/// Header interno injetado pelo proxy do Express a partir de
/// `serverState.killSwitchActive`. Nesta fase o Node continua sendo a fonte
/// da verdade do kill-switch; o Axum apenas reflete o valor recebido.
const KILL_SWITCH_HEADER: &str = "x-calmon-kill-switch";
/// Estado do supervisor Python serializado pelo proxy (JSON em ASCII).
const SIDECAR_STATUS_HEADER: &str = "x-calmon-sidecar-status";
/// `1`/`0` para `serverState.onboardingCompleted`.
const ONBOARDING_HEADER: &str = "x-calmon-onboarding";
/// Mesmo limite adotado pelo proxy do Express ao serializar o estado.
const MAX_STATE_HEADER_BYTES: usize = 2048;

pub fn router(state: AppState) -> Router<AppState> {
    // Rotas com sessão: valida auth_sessions/auth_users no SQLite read-only,
    // aplica o guard CSRF/Origin e bloqueia troca de senha pendente, na mesma
    // ordem do requireAuth do Express. No axum o último `route_layer` aplicado
    // é o mais externo, então a ordem de execução é sessão → CSRF → senha.
    let session_routes = Router::new()
        .route("/api/v1/system/sidecar", get(sidecar))
        .route("/api/v1/system/onboarding", get(onboarding))
        .route("/api/v1/system/server-logs/stream", get(server_logs_stream))
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    Router::new()
        .route("/api/v1/system/update-check", get(update_check))
        .route("/api/v1/system/health", get(health))
        .merge(session_routes)
}

/// `GET /system/server-logs/stream`: SSE de keepalive.
///
/// O Node não envia logs por aqui (eles trafegam pelo WebSocket): a rota abre
/// o stream e escreve `: ping <ms>` a cada 20 s até o cliente desconectar. O
/// buffer `serverState.serverLogs` continua no Express, então
/// `GET /system/server-logs` e `POST /system/server-logs/clear` seguem lá.
async fn server_logs_stream(State(state): State<AppState>) -> axum::response::Response {
    use std::convert::Infallible;

    use axum::response::sse::{Event, Sse};
    use axum::response::IntoResponse;

    use crate::control_plane::clock::Clock;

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

/// Espelha `GET /system/update-check` do server/routes/systemRouter.ts.
async fn update_check(State(state): State<AppState>) -> Json<UpdateCheckResponse> {
    Json(UpdateCheckResponse::stable(state.app_version))
}

/// Espelha `GET /system/health` do server/routes/systemRouter.ts.
///
/// `X-Calmon-Kill-Switch` aceita apenas `"1"` (true) ou `"0"`/ausente (false);
/// qualquer outro valor responde 400 no envelope `{detail,error,code}`.
async fn health(headers: HeaderMap) -> Result<Json<HealthResponse>, ApiError> {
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
    Ok(Json(HealthResponse::from_kill_switch(global_killed)))
}

/// Espelha `GET /system/sidecar`: devolve exatamente o estado que o proxy do
/// Express injetou, sem falar com o supervisor Python.
async fn sidecar(headers: HeaderMap) -> Result<Json<SidecarStatusResponse>, ApiError> {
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

/// Espelha `GET /system/onboarding`.
async fn onboarding(headers: HeaderMap) -> Result<Json<OnboardingResponse>, ApiError> {
    let raw = required_state_header(&headers, ONBOARDING_HEADER, "invalid_onboarding_header")?;
    let completed = match raw.trim() {
        "1" => true,
        "0" => false,
        _ => {
            return Err(ApiError::bad_request(
                "invalid_onboarding_header",
                format!("Header {ONBOARDING_HEADER} deve ser \"1\" ou \"0\"."),
            ))
        }
    };
    Ok(Json(OnboardingResponse { completed }))
}

/// Header interno obrigatório: ausente → 503 (o Node é a fonte da verdade e
/// não há fallback local no Axum); não ASCII → 400.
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
        ApiError::bad_request(
            invalid_code,
            format!("Header {name} inválido (não ASCII)."),
        )
    })
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use crate::auth::test_support::{fixture, Fixture};
    use crate::{build_app, state::AppState};

    const SESSION: &str = "sess-ana";
    const SIDECAR_JSON: &str =
        r#"{"state":"running","url":"http://127.0.0.1:8001","pid":4321,"restarts":2,"lastError":null}"#;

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
        let (status, content_type, json) =
            get_with_headers("/api/v1/system/health", &[("X-Calmon-Kill-Switch", "talvez")]).await;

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
        let (status, _, json) =
            get_with_state(state, "/api/v1/system/sidecar", &[("x-calmon-session", SESSION)]).await;

        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(json["code"], "service_unavailable");
        assert!(json["detail"].as_str().unwrap().contains("x-calmon-sidecar-status"));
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
        let (state, _fixture) = authenticated_app().await;
        let (status, _, json) = get_with_state(
            state,
            "/api/v1/system/onboarding",
            &[("x-calmon-session", SESSION)],
        )
        .await;

        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(json["code"], "service_unavailable");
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
}
