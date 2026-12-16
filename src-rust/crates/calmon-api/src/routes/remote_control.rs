//! Domínio `remote-control` (server/routes/remoteControlRouter.ts) — Lote K.
//!
//! ## Enumeração das 13 rotas
//!
//! Todas passam por `router.use('/remote', requireAuth, requireRole('admin'))`
//! no Express (sessão válida + perfil `admin`).
//!
//! | # | Rota | Estado / SQLite / disco | Corpo / resposta | Situação |
//! |---|---|---|---|---|
//! | 1 | `GET /remote/status` | `os.*` + `serverState.pairedDevicesList` + cache de clipboard em variável de MÓDULO do router | JSON com 9 campos | adiada (estado insubstituível do Node: o clipboard não é exportado; o proxy não o lê sem editar o router) |
//! | 2 | `POST /remote/media` | executa PowerShell (`keybd_event`) | `{ok, action, detail}` | adiada (execução no SO) |
//! | 3 | `POST /remote/input` | executa PowerShell (mouse/teclado) | `{ok, kind}` | adiada (execução no SO) |
//! | 4 | `GET /remote/clipboard` | executa PowerShell (`Get-Clipboard`) + cache do módulo | `{text, updated_at}` | adiada (execução no SO + estado do Node) |
//! | 5 | `POST /remote/clipboard` | PowerShell (`Set-Clipboard`) + cache + WS `clipboard_sync` | `{ok, updated_at}` | adiada (SO + WS + estado do Node) |
//! | 6 | `POST /remote/system-action` | PowerShell + `serverState.approvals` (SQLite) + WS + rate limit | `{ok, action, tier, ...}`; 202/400/403 | adiada (SO + aprovações + WS) |
//! | 7 | `POST /remote/notification` | só memória (WS `mobile_notification`) | `{ok:true}` | **migrada sob a flag + ponte de eventos** |
//! | 8 | `POST /remote/upload` | grava arquivo em `~/Downloads/CalmonReceive/<actor>` + WS | `{ok, filename, size_bytes, path}`; 201/400/500 | adiada (binário/upload + disco + WS) |
//! | 9 | `GET /remote/screen-peek` | captura de tela (PowerShell) + rate limit | `{ok, mime_type, image_base64}`; 500 | adiada (binário + execução no SO) |
//! | 10 | `POST /remote/slides` | executa PowerShell (`SendKeys`) | `{ok, action}`; 400 | adiada (execução no SO) |
//! | 11 | `POST /remote/wol` | nenhum estado do Node; socket UDP | `{ok, mac}`; 400/500 | **migrada sob a flag `remote-control`** |
//! | 12 | `POST /remote/ring` | só memória (WS `ring_phone`) | `{ok, message}` | adiada (WebSocket) |
//! | 13 | `POST /remote/battery` | só memória (WS `mobile_battery_updated`) | `{ok, level, charging}` | adiada (WebSocket) |
//!
//! ## Fronteira declarada
//!
//! As 11 restantes dependem de ao menos um dos itens do escopo: execução de
//! comandos no SO (PowerShell/entrada/captura de tela), upload/binário
//! (arquivo em disco, tela em base64) ou estado insubstituível do Node (cache
//! de clipboard em variável privada do router, aprovações em `serverState`).
//! Nenhuma delas grava estado do domínio no SQLite de forma que o Axum possa
//! assumir como dono nesta fase.
//!
//! A rota 11 (`wol`) é o único POST sem estado do Node: o Express monta o
//! magic packet com `dgram` e o Axum faz o mesmo com `std::net::UdpSocket`.
//! Nada é gravado no SQLite; a flag/lease existe porque o domínio passa a ter
//! dono Rust durante a migração (um escritor por domínio, ADR-008) e o
//! segundo escritor precisa ser recusado enquanto o lease estiver ocupado.
//!
//! A rota 7 (`notification`) não tem estado: o efeito é o evento WS. O Axum
//! não abre um segundo servidor WebSocket nem duplica `realtimeClients`; ele
//! envia `{type, payload}` pela ponte interna (`event_bridge`) ao Express, que
//! executa o mesmo `broadcastRealtimeEvent`. A rota só existe aqui quando a
//! flag do domínio E a ponte estão configuradas; senão o Express atende.
//!
//! ## Escrita
//!
//! `wol` só com `CALMON_RUST_WRITES` contendo `remote-control`: lease → epoch
//! → envio do pacote → libera. `notification` exige a mesma flag (posse do
//! domínio) mas não adquire lease: não há escrita no SQLite, só o evento na
//! ponte. Sem a flag as rotas não existem aqui e o Express atende como hoje.

use std::net::UdpSocket;
use std::path::Path;

use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use calmon_contracts::DetailCodeError;
use calmon_storage::{js_slice, js_string, js_truthy, StorageError};
use serde_json::{json, Map, Value};

use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, Role, SessionUser,
};
use crate::error::ApiError;
use crate::event_bridge::RealtimeEvent;
use crate::state::AppState;

/// `requireRole('admin')` do Express: só o perfil `admin` acessa `/remote/*`.
pub const ADMIN_ONLY: &[Role] = &[Role::Admin];

/// MAC inválido: mesmo texto do handler Express.
pub const INVALID_MAC_DETAIL: &str = "MAC Address inválido (esperado AA:BB:CC:DD:EE:FF).";

pub fn router(state: AppState) -> Router<AppState> {
    // As escritas do domínio só existem com o escritor habilitado
    // (`CALMON_RUST_WRITES` contendo `remote-control`).
    if state.remote_control_writer.is_none() {
        return Router::new();
    }
    let mut routes = Router::new().route("/api/v1/remote/wol", post(wake_on_lan));
    // `notification` só existe quando a ponte de eventos está configurada: sem
    // ela o Express continua atendendo a rota (a flag sozinha não basta).
    if state.event_bridge.is_some() {
        routes = routes.route("/api/v1/remote/notification", post(mobile_notification));
    }
    // Ordem do requireAuth do Express: sessão → CSRF/Origin → senha → papel.
    // No axum o ÚLTIMO route_layer aplicado é o mais externo.
    let routes = routes
        .route_layer(middleware::from_fn(require_admin))
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    Router::new().merge(routes)
}

/// `requireRole('admin')` com o corpo observável do Express.
///
/// O `requireRole` responde `{detail}` e o wrapper da API acrescenta
/// `code: "forbidden"`; o `role_guard` compartilhado usa o envelope completo
/// (`{detail, error, code}`), então o domínio mantém aqui a forma literal.
async fn require_admin(request: Request, next: Next) -> Response {
    match request.extensions().get::<SessionUser>().map(|session| session.role) {
        Some(Role::Admin) => next.run(request).await,
        Some(_) => (
            StatusCode::FORBIDDEN,
            Json(DetailCodeError {
                detail: format!(
                    "Permissão insuficiente. Esta ação requer perfil: {}.",
                    ADMIN_ONLY
                        .iter()
                        .map(|role| role.as_str())
                        .collect::<Vec<_>>()
                        .join(" ou ")
                ),
                code: "forbidden".to_owned(),
            }),
        )
            .into_response(),
        // Mesma resposta do requireRole sem sessão (o requireAuth já respondeu
        // 401 antes na cadeia real; aqui é só defesa em profundidade).
        None => ApiError::unauthorized("Sessão não autenticada. Faça login para continuar.")
            .into_response(),
    }
}

/// Erro local: 400/500 de handler saem `{detail, code}` como no wrapper do
/// Express; [`ApiError`] cobre 401/403/503/500 do lease.
enum RemoteError {
    Api(ApiError),
    Express {
        status: StatusCode,
        detail: String,
        code: &'static str,
    },
}

impl From<ApiError> for RemoteError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl IntoResponse for RemoteError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::Express {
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

/// `String(value || fallback)`.
fn string_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}

/// Executa o envio sob o lease do domínio (`spawn_blocking`: a espera pelo
/// lease e o socket são síncronos).
async fn run_write<T, F>(state: &AppState, op: F) -> Result<T, RemoteError>
where
    T: Send + 'static,
    F: FnOnce(&Path) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.remote_control_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de remote-control não configurado (CALMON_RUST_WRITES=remote-control).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || writer.with_lease(op))
        .await
        .map_err(|err| {
            ApiError::internal(format!("Tarefa de escrita do remote-control falhou: {err}"))
        })?
        .map_err(|err| RemoteError::Api(err.into_api_error(domain)))
}

/// Magic packet: 6 × `0xff` + 16 × MAC (o mesmo `Buffer.alloc(6 + 16*6, 0xff)`
/// do Express com o MAC copiado em `6 + i*6`).
pub fn magic_packet(mac: &[u8; 6]) -> Vec<u8> {
    let mut packet = vec![0xff_u8; 6 + 16 * 6];
    for index in 0..16 {
        packet[6 + index * 6..6 + index * 6 + 6].copy_from_slice(mac);
    }
    packet
}

/// `Buffer.from(macClean, 'hex')` para 12 dígitos hex já validados.
pub fn parse_mac(mac_clean: &str) -> Option<[u8; 6]> {
    if mac_clean.len() != 12 {
        return None;
    }
    let mut out = [0_u8; 6];
    for (index, chunk) in mac_clean.as_bytes().chunks(2).enumerate() {
        let high = (chunk[0] as char).to_digit(16)?;
        let low = (chunk[1] as char).to_digit(16)?;
        out[index] = ((high << 4) | low) as u8;
    }
    Some(out)
}

/// `dgram` do Express: socket UDP com broadcast para `255.255.255.255:9`.
fn send_magic_packet(mac: &[u8; 6]) -> std::io::Result<()> {
    let socket = UdpSocket::bind("0.0.0.0:0")?;
    socket.set_broadcast(true)?;
    socket.send_to(&magic_packet(mac), "255.255.255.255:9")?;
    Ok(())
}

/// 11. `POST /remote/wol`.
async fn wake_on_lan(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, RemoteError> {
    let body = body_value(body);
    let raw = string_or(body.get("mac"), "");
    // `String(mac).replace(/[^a-fA-F0-9]/g, '')`.
    let mac_clean: String = raw.chars().filter(|ch| ch.is_ascii_hexdigit()).collect();
    let mac = parse_mac(&mac_clean).ok_or_else(|| RemoteError::Express {
        status: StatusCode::BAD_REQUEST,
        detail: INVALID_MAC_DETAIL.to_owned(),
        code: "api_error",
    })?;

    // O envio roda dentro do lease; o resultado do socket é decidido depois
    // para não confundir falha de rede (500 do handler) com falha do lease.
    let sent = run_write(&state, move |_db_path| Ok(send_magic_packet(&mac))).await?;
    match sent {
        Ok(()) => {
            let mut out = Map::new();
            out.insert("ok".to_owned(), Value::Bool(true));
            out.insert("mac".to_owned(), Value::String(mac_clean));
            Ok(Json(Value::Object(out)))
        }
        Err(err) => Err(RemoteError::Express {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            detail: err.to_string(),
            code: "internal_error",
        }),
    }
}

/// 7. `POST /remote/notification` (flag do domínio + ponte de eventos).
///
/// Mesmo corpo observável do Express: `title` (120), `body` (500) e
/// `app_name` (60) são `String(...).slice(...)` em unidades UTF-16 e o evento
/// `mobile_notification` carrega `received_at` ISO. O envio é feito pela
/// ponte; uma falha dela vira 502 (nunca 200 sem o evento).
async fn mobile_notification(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, RemoteError> {
    let body = body_value(body);
    let title = js_slice(&string_or(body.get("title"), "Notificação Mobile"), 120);
    let message = js_slice(&string_or(body.get("body"), ""), 500);
    let app_name = js_slice(&string_or(body.get("app_name"), "Android"), 60);
    let bridge = state.event_bridge.clone().ok_or_else(|| {
        ApiError::service_unavailable("Ponte de eventos não configurada no Axum.")
    })?;
    let event = RealtimeEvent::broadcast(
        "mobile_notification",
        json!({
            "title": title,
            "body": message,
            "app_name": app_name,
            "received_at": crate::routes::auth::now_iso(),
        }),
    );
    bridge.send(&event).await.map_err(|err| {
        tracing::warn!(
            error = %err,
            "ponte de eventos indisponível em POST /remote/notification"
        );
        RemoteError::Api(ApiError::new(
            StatusCode::BAD_GATEWAY,
            "bad_gateway",
            "Ponte de eventos indisponível.",
        ))
    })?;
    Ok(Json(json!({ "ok": true })))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tower::ServiceExt;

    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::event_bridge::{EventBridge, InternalToken};
    use crate::{build_app, state::AppState};

    const ADMIN: &str = "sess-ana";
    const AUDITOR: &str = "sess-carla";
    const PENDING_PASSWORD: &str = "sess-dora-troca";

    struct Response {
        status: StatusCode,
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
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let body = String::from_utf8(body.to_vec()).unwrap();
        let json = serde_json::from_str(&body).unwrap_or(Value::Null);
        Response { status, json }
    }

    async fn remote_app() -> (AppState, Fixture) {
        let fixture = FixtureBuilder::new().await.finish().await;
        (
            AppState::new("4.4.0").with_storage(fixture.db.clone()),
            fixture,
        )
    }

    fn remote_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (std::sync::Arc<crate::writer::DomainWriter>, tempfile::TempDir) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "remote-control",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }

    /// "Express" mínimo da ponte: captura a requisição crua e responde `status`.
    async fn fake_event_endpoint(status: u16) -> (u16, tokio::task::JoinHandle<Vec<u8>>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut raw = Vec::new();
            let mut buf = [0_u8; 1024];
            let head_len = loop {
                let read = socket.read(&mut buf).await.unwrap();
                if read == 0 {
                    break raw.len();
                }
                raw.extend_from_slice(&buf[..read]);
                if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos + 4;
                }
            };
            let head = String::from_utf8_lossy(&raw[..head_len]).to_ascii_lowercase();
            let declared = head
                .lines()
                .find_map(|line| line.strip_prefix("content-length:"))
                .and_then(|value| value.trim().parse::<usize>().ok())
                .unwrap_or(0);
            while raw.len() - head_len < declared {
                let read = socket.read(&mut buf).await.unwrap();
                if read == 0 {
                    break;
                }
                raw.extend_from_slice(&buf[..read]);
            }
            let reason = if status == 200 { "OK" } else { "Error" };
            socket
                .write_all(
                    format!(
                        "HTTP/1.1 {status} {reason}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    )
                    .as_bytes(),
                )
                .await
                .unwrap();
            socket.flush().await.unwrap();
            raw
        });
        (port, handle)
    }

    fn bridge_to(port: u16) -> Arc<EventBridge> {
        Arc::new(EventBridge::new(
            "127.0.0.1",
            port,
            InternalToken::new("unit-token").unwrap(),
            Duration::from_millis(500),
        ))
    }

    const WOL: &str = "/api/v1/remote/wol";
    const NOTIFICATION: &str = "/api/v1/remote/notification";

    #[tokio::test]
    async fn wol_sem_sessao_responde_401() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let response = send(
            state,
            Method::POST,
            WOL,
            &[],
            Some(r#"{"mac":"AA:BB:CC:DD:EE:FF"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
        assert!(response.json.get("error").is_none());
    }

    #[tokio::test]
    async fn papel_nao_admin_responde_403_no_corpo_do_express() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let response = send(
            state,
            Method::POST,
            WOL,
            &[("x-calmon-session", AUDITOR)],
            Some(r#"{"mac":"AA:BB:CC:DD:EE:FF"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(
            response.json,
            json!({
                "detail": "Permissão insuficiente. Esta ação requer perfil: admin.",
                "code": "forbidden",
            })
        );
    }

    #[tokio::test]
    async fn troca_de_senha_pendente_bloqueia_antes_do_papel() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let response = send(
            state,
            Method::POST,
            WOL,
            &[("x-calmon-session", PENDING_PASSWORD)],
            Some(r#"{"mac":"AA:BB:CC:DD:EE:FF"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(response.json["code"], "password_change_required");
        assert_eq!(response.json["must_change_password"], true);
    }

    #[tokio::test]
    async fn sem_a_flag_a_rota_nao_existe_e_as_adiadas_continuam_404() {
        let (state, _fixture) = remote_app().await;
        let auth = [("x-calmon-session", ADMIN)];
        let deferred = [
            (Method::GET, "/api/v1/remote/status"),
            (Method::POST, "/api/v1/remote/media"),
            (Method::POST, "/api/v1/remote/input"),
            (Method::GET, "/api/v1/remote/clipboard"),
            (Method::POST, "/api/v1/remote/clipboard"),
            (Method::POST, "/api/v1/remote/system-action"),
            (Method::POST, "/api/v1/remote/notification"),
            (Method::POST, "/api/v1/remote/upload"),
            (Method::GET, "/api/v1/remote/screen-peek"),
            (Method::POST, "/api/v1/remote/slides"),
            (Method::POST, "/api/v1/remote/ring"),
            (Method::POST, "/api/v1/remote/battery"),
        ];
        for (method, uri) in deferred {
            let response = send(state.clone(), method.clone(), uri, &auth, Some("{}")).await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{method} {uri}");
        }
        let wol = send(state, Method::POST, WOL, &auth, Some("{}")).await;
        assert_eq!(wol.status, StatusCode::NOT_FOUND);
        // O caminho existe só para POST quando a flag está ligada.
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let read = send(state, Method::GET, WOL, &auth, None).await;
        assert_eq!(read.status, StatusCode::METHOD_NOT_ALLOWED);
    }

    #[tokio::test]
    async fn wol_valido_responde_ok_e_preserva_o_mac() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let response = send(
            state.clone(),
            Method::POST,
            WOL,
            &[("x-calmon-session", ADMIN)],
            Some(r#"{"mac":"aa-bb-cc-dd-ee-ff"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json, json!({"ok": true, "mac": "aabbccddeeff"}));

        // O lease é liberado ao fim de cada operação: a próxima passa.
        let again = send(
            state,
            Method::POST,
            WOL,
            &[("x-calmon-session", ADMIN)],
            Some(r#"{"mac":"AABBCCDDEEFF"}"#),
        )
        .await;
        assert_eq!(again.status, StatusCode::OK);
        assert_eq!(again.json, json!({"ok": true, "mac": "AABBCCDDEEFF"}));
    }

    #[tokio::test]
    async fn mac_invalido_responde_400_do_wrapper() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        for body in [
            r#"{"mac":"xyz"}"#,
            r#"{"mac":"AA:BB:CC:DD:EE"}"#,
            "{}",
            r#"{"mac":123}"#,
        ] {
            let response = send(
                state.clone(),
                Method::POST,
                WOL,
                &[("x-calmon-session", ADMIN)],
                Some(body),
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(
                response.json,
                json!({
                    "detail": "MAC Address inválido (esperado AA:BB:CC:DD:EE:FF).",
                    "code": "api_error",
                }),
                "{body}"
            );
        }
    }

    #[tokio::test]
    async fn segundo_escritor_e_recusado_pelo_lease() {
        let (state, fixture) = remote_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "remote-control",
            fixture.db.path(),
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(150),
        );
        let state = state.with_remote_control_writer(std::sync::Arc::new(writer));
        let held = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let response = send(
            state,
            Method::POST,
            WOL,
            &[("x-calmon-session", ADMIN)],
            Some(r#"{"mac":"AA:BB:CC:DD:EE:FF"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }

    #[tokio::test]
    async fn notification_sem_ponte_continua_404_mesmo_com_a_flag() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let response = send(
            state,
            Method::POST,
            NOTIFICATION,
            &[("x-calmon-session", ADMIN)],
            Some(r#"{"title":"t"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn notification_sem_sessao_responde_401() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let (port, _captured) = fake_event_endpoint(200).await;
        let state = state
            .with_remote_control_writer(writer)
            .with_event_bridge(bridge_to(port));
        let response = send(state, Method::POST, NOTIFICATION, &[], Some("{}")).await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
    }

    #[tokio::test]
    async fn notification_papel_nao_admin_responde_403() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let (port, _captured) = fake_event_endpoint(200).await;
        let state = state
            .with_remote_control_writer(writer)
            .with_event_bridge(bridge_to(port));
        let response = send(
            state,
            Method::POST,
            NOTIFICATION,
            &[("x-calmon-session", AUDITOR)],
            Some("{}"),
        )
        .await;
        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(
            response.json,
            json!({
                "detail": "Permissão insuficiente. Esta ação requer perfil: admin.",
                "code": "forbidden",
            })
        );
    }

    #[tokio::test]
    async fn notification_admin_emite_o_evento_na_ponte() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let (port, captured) = fake_event_endpoint(200).await;
        let state = state
            .with_remote_control_writer(writer)
            .with_event_bridge(bridge_to(port));
        let response = send(
            state,
            Method::POST,
            NOTIFICATION,
            &[("x-calmon-session", ADMIN)],
            Some(r#"{"title":"Nova mensagem","body":"corpo","app_name":"WhatsApp"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{:?}", response.json);
        assert_eq!(response.json, json!({"ok": true}));

        let raw = captured.await.unwrap();
        let split = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
        let head = String::from_utf8_lossy(&raw[..split]).to_ascii_lowercase();
        assert!(head.contains("x-calmon-internal-token: unit-token"), "{head}");
        let event: Value = serde_json::from_slice(&raw[split..]).unwrap();
        assert_eq!(event["type"], "mobile_notification");
        assert_eq!(event["payload"]["title"], "Nova mensagem");
        assert_eq!(event["payload"]["body"], "corpo");
        assert_eq!(event["payload"]["app_name"], "WhatsApp");
        assert!(
            event["payload"]["received_at"]
                .as_str()
                .unwrap()
                .ends_with('Z'),
            "{event}"
        );
        assert!(event.get("target").is_none());
    }

    #[tokio::test]
    async fn notification_com_ponte_indisponivel_responde_502() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let state = state
            .with_remote_control_writer(writer)
            .with_event_bridge(bridge_to(port));
        let response = send(
            state,
            Method::POST,
            NOTIFICATION,
            &[("x-calmon-session", ADMIN)],
            Some("{}"),
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_GATEWAY);
        assert_eq!(response.json["code"], "bad_gateway");
    }

    #[test]
    fn magic_packet_replica_o_buffer_do_express() {
        let mac = [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff];
        let packet = super::magic_packet(&mac);
        assert_eq!(packet.len(), 102);
        assert_eq!(&packet[..6], &[0xff; 6]);
        for index in 0..16 {
            assert_eq!(&packet[6 + index * 6..12 + index * 6], &mac, "bloco {index}");
        }
        assert_eq!(super::parse_mac("aabbccddeeff"), Some(mac));
        assert_eq!(super::parse_mac("aabbccddee"), None);
        assert_eq!(super::parse_mac("aabbccddeefg"), None);
    }
}
