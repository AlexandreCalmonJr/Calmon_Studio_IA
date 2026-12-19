//! Servidor WebSocket nativo do Axum para `/ws` (e o túnel TCP legado).
//!
//! Origem Node: o `/ws` do Express (`server.ts:3691-3835`) usa o pacote `ws`
//! 8.x, autentica o upgrade com `verifyWebSocketUpgrade`
//! (`server/security/serverHardening.ts`), registra o socket em
//! `realtimeClients` (`server/state/telemetryLogger.ts`) e trata mensagens
//! JSON (`live.*`, `remote_input`, `terminal_exec`). Cadeia portada:
//! `ws_protocol.rs` (handshake + codec RFC 6455) → este módulo (upgrade,
//! autenticação, laço da conexão) → `control_plane/realtime.rs` (barramento).
//!
//! Modos:
//! - `CALMON_RUST_WS=1`: o Axum valida o handshake, autentica (cookie
//!   `calmon_session`, `X-calmon-Session` ou `Authorization: Bearer`, nessa
//!   precedência), responde 101 e atende a conexão localmente. A rota `/ws`
//!   continua registrada só com o frontdoor ligado (`lib.rs`).
//! - Sem a flag: túnel TCP cru para o Express, exatamente como antes (o `ws`
//!   do Node negocia compressão, subprotocolos e trata as mensagens).
//!
//! Diferenças declaradas:
//! - autenticação: o Node usa o `sessionMap`/`userMap` em memória; aqui a
//!   sessão é lida do SQLite (`auth::lookup_session`), com as mesmas regras
//!   (credencial explícita vence cookie; sessão expirada ou usuário inativo
//!   → 401). Token em query string não é aceito (o Node também o removeu).
//!   Sem storage local e COM credencial, o upgrade segue para o Express
//!   (túnel) em vez de recusar; sem credencial é 401 antes de qualquer banco.
//! - origem: a allowlist replica `isOriginAllowed` (Tauri + `calmon_ALLOWED_
//!   ORIGINS` + same-host + loopback de dev), mas a porta de dev vem dos
//!   headers `Host`/`X-Forwarded-Host` (não há `socket.localPort` aqui).
//!   Origem recusada responde 401, como o `server.ts` (que ignora o 403 do
//!   `verifyWebSocketUpgrade` e escreve sempre 401).
//! - handshake inválido responde 400 em JSON (o `ws` responde 400 cru).
//! - heartbeat: o `ws` do Node não faz ping por padrão; aqui o servidor envia
//!   ping a cada 30 s e encerra (1001) após 75 s sem nenhum byte recebido.
//! - mensagens tratadas nesta fatia: `connected` inicial, `ping`→`pong`
//!   (requisito desta fatia; o Node não tem esse tipo), `live.ping`→
//!   `live.pong`, `live.*` restantes → `live.error` de adiado, e
//!   `remote_input`/`terminal_exec` → erro de adiado (com a checagem de admin
//!   do Node antes, para não-admin). Broadcast e alvo chegam pelo hub.
//! - `live.start`/áudio/texto (dependem do `liveSessionManager` e dos
//!   provedores do Node), `remote_input` (execução no host) e
//!   `terminal_exec` (sandbox/spawn) ficam adiados.
//! - subprotocolos não são negociados (o `ws` sem `handleProtocols` também
//!   não devolve `Sec-WebSocket-Protocol`) e não há permessage-deflate.
//! - nenhum log de conteúdo: só opcode/tamanho/código nos erros.

use std::io;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use hyper::upgrade::{OnUpgrade, Upgraded};
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot};

use crate::control_plane::realtime::RealtimeHub;
use crate::state::AppState;

use super::proxy::UPSTREAM_MARKER;
use super::ws_protocol::{self, CloseCode, WsCodec, WsFrame, WsMessage, WsServerConnection};
use super::FrontdoorConfig;

/// Teto do cabeçalho do handshake devolvido pelo Express.
const MAX_HEAD_BYTES_FOR_WS: usize = 64 * 1024;
/// Limite de mensagem do servidor nativo (mesmo default do `ws` 8.x: 100 MiB).
const WS_MAX_MESSAGE_BYTES: usize = 100 * 1024 * 1024;
/// Intervalo do ping de heartbeat enviado pelo servidor.
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(30);
/// Sem nenhum byte recebido (inclusive pong) por este tempo, encerra com 1001.
const HEARTBEAT_TIMEOUT: Duration = Duration::from_secs(75);
/// Primeiro quadro enviado na conexão, idêntico ao `wss.on('connection')`.
const CONNECTED_FRAME: &str = r#"{"type":"connected","payload":{"status":"ready"}}"#;

/// Atende `/ws`: servidor nativo com `CALMON_RUST_WS=1`, senão túnel ao Express.
pub(crate) async fn proxy_ws(State(state): State<AppState>, req: Request<Body>) -> Response {
    if native_ws_enabled() {
        return serve_native(state, req).await;
    }
    proxy_tunnel(state, req).await
}

fn native_ws_enabled() -> bool {
    native_ws_enabled_value(std::env::var("CALMON_RUST_WS").ok().as_deref())
}

fn native_ws_enabled_value(value: Option<&str>) -> bool {
    matches!(value.map(str::trim), Some("1"))
}

// ---------------------------------------------------------------------------
// Servidor nativo (CALMON_RUST_WS=1)
// ---------------------------------------------------------------------------

/// Sessão autenticada do upgrade (o `calmonSession` anexado ao socket no Node).
struct WsSession {
    session_id: String,
    username: String,
    role: String,
}

enum WsAuth {
    Authorized(WsSession),
    Rejected(Response),
    /// Sem storage local para validar a credencial: mantém o túnel ao Express.
    Fallback,
}

/// Atende o upgrade localmente. Em `Fallback` (storage ausente) a requisição
/// original é entregue ao túnel, preservando o comportamento anterior.
pub(crate) async fn serve_native(state: AppState, mut req: Request<Body>) -> Response {
    let session = match authenticate(&state, req.headers()).await {
        WsAuth::Authorized(session) => session,
        WsAuth::Rejected(response) => return response,
        WsAuth::Fallback => {
            tracing::debug!(
                "ws: storage local ausente com credencial; upgrade segue para o Express"
            );
            return proxy_tunnel(state, req).await;
        }
    };

    if req.method() != Method::GET {
        return ws_error(
            StatusCode::BAD_REQUEST,
            "Invalid WebSocket handshake",
            "o upgrade exige GET",
        );
    }
    let accept = match ws_protocol::handshake_response(req.headers()) {
        Ok(accept) => accept,
        Err(err) => {
            return ws_error(
                StatusCode::BAD_REQUEST,
                "Invalid WebSocket handshake",
                &err.to_string(),
            );
        }
    };

    let on_upgrade = hyper::upgrade::on(&mut req);
    tokio::spawn(run_connection(
        on_upgrade,
        state.realtime.clone(),
        session,
    ));

    Response::builder()
        .status(StatusCode::SWITCHING_PROTOCOLS)
        .header(header::CONNECTION, "upgrade")
        .header(header::UPGRADE, "websocket")
        .header(header::SEC_WEBSOCKET_ACCEPT, accept)
        .body(Body::empty())
        .expect("101 válido")
}

/// Réplica de `verifyWebSocketUpgrade` + `getSessionFromUpgradeRequest`:
/// origem (quando presente) → credencial → sessão viva no SQLite.
async fn authenticate(state: &AppState, headers: &HeaderMap) -> WsAuth {
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .unwrap_or("");
    if !origin.is_empty() {
        let configured = std::env::var("calmon_ALLOWED_ORIGINS").unwrap_or_default();
        let allowed = crate::auth::normalize_origin(origin)
            .map(|origin| {
                crate::auth::allowed_csrf_origins(headers, &configured, node_is_production())
                    .contains(&origin)
            })
            .unwrap_or(false);
        if !allowed {
            // O server.ts responde 401 mesmo quando a recusa é de origem.
            return WsAuth::Rejected(unauthorized_ws());
        }
    }

    // Ordem do Node: header explícito → Bearer → cookie. Sem credencial o 401
    // vem antes de qualquer acesso ao banco.
    if crate::auth::session_credential(headers).is_none() {
        return WsAuth::Rejected(unauthorized_ws());
    }
    let Some(storage) = state.storage.as_deref() else {
        return WsAuth::Fallback;
    };
    match crate::auth::lookup_session(storage, headers).await {
        Ok(Some(lookup)) if lookup.user_active => WsAuth::Authorized(WsSession {
            session_id: lookup.session_id,
            username: lookup.username,
            role: lookup.session_role,
        }),
        Ok(_) => WsAuth::Rejected(unauthorized_ws()),
        Err(_) => WsAuth::Rejected(ws_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Authentication unavailable",
            "Falha ao validar a sessão no SQLite.",
        )),
    }
}

fn node_is_production() -> bool {
    std::env::var("NODE_ENV")
        .map(|value| value.eq_ignore_ascii_case("production"))
        .unwrap_or(false)
}

/// Mesmo corpo cru do `server.ts`: `{"error":"Unauthorized WebSocket connection"}`.
fn unauthorized_ws() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        [(header::CONTENT_TYPE, "application/json")],
        r#"{"error":"Unauthorized WebSocket connection"}"#,
    )
        .into_response()
}

fn ws_error(status: StatusCode, error: &str, detail: &str) -> Response {
    (
        status,
        axum::Json(serde_json::json!({ "error": error, "detail": detail })),
    )
        .into_response()
}

// ---------------------------------------------------------------------------
// Conexão nativa: leitura (WsServerConnection) + escrita (tarefa própria)
// ---------------------------------------------------------------------------

/// Metade de leitura do socket "upgraded" com o canal de saída do codec.
///
/// O `WsServerConnection` precisa de um único stream `AsyncRead+AsyncWrite`;
/// a escrita é encaminhada para a tarefa de escrita, o que permite entregar
/// broadcasts do hub enquanto o laço está bloqueado esperando frames do par.
struct FramedIo<R> {
    reader: R,
    outgoing: mpsc::UnboundedSender<Vec<u8>>,
    last_seen: Arc<Mutex<Instant>>,
}

impl<R: AsyncRead + Unpin> AsyncRead for FramedIo<R> {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        let before = buf.filled().len();
        let result = Pin::new(&mut this.reader).poll_read(cx, buf);
        // Qualquer byte do par (inclusive pong, que o codec engole) renova o
        // heartbeat.
        if matches!(result, Poll::Ready(Ok(()))) && buf.filled().len() > before {
            if let Ok(mut last_seen) = this.last_seen.lock() {
                *last_seen = Instant::now();
            }
        }
        result
    }
}

impl<R: Unpin> AsyncWrite for FramedIo<R> {
    fn poll_write(
        self: Pin<&mut Self>,
        _cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let this = self.get_mut();
        match this.outgoing.send(buf.to_vec()) {
            Ok(()) => Poll::Ready(Ok(buf.len())),
            Err(_) => Poll::Ready(Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "canal de escrita do WebSocket encerrado",
            ))),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }

    fn poll_shutdown(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }
}

/// Atende uma conexão já autenticada: registra no hub, envia o `connected` e
/// lê mensagens até Close/erro/heartbeat estourado.
async fn run_connection(on_upgrade: OnUpgrade, hub: Arc<RealtimeHub>, session: WsSession) {
    let Ok(upgraded) = on_upgrade.await else {
        return;
    };
    let (reader, writer) = tokio::io::split(TokioIo::new(upgraded));
    let (control_tx, control_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let (events_tx, events_rx) = mpsc::unbounded_channel::<String>();
    let last_seen = Arc::new(Mutex::new(Instant::now()));
    let (shutdown_tx, mut shutdown_rx) = oneshot::channel::<()>();

    let writer_task = tokio::spawn(writer_loop(
        writer,
        control_rx,
        events_rx,
        last_seen.clone(),
        shutdown_tx,
    ));
    // O Node envia `connected` logo depois de registrar o socket; enfileirar
    // antes do registro garante que nenhum broadcast ultrapasse esse quadro.
    let _ = events_tx.send(CONNECTED_FRAME.to_owned());
    let client_id = hub.register(
        Some(session.username.clone()),
        Some(session.session_id.clone()),
        events_tx,
    );
    let mut conn = WsServerConnection::new(
        FramedIo {
            reader,
            outgoing: control_tx,
            last_seen,
        },
        WS_MAX_MESSAGE_BYTES,
    );

    loop {
        tokio::select! {
            incoming = conn.recv() => match incoming {
                Ok(Some(message)) => {
                    if !handle_message(&session, message, &mut conn).await {
                        break;
                    }
                }
                // Close do par: o eco já foi escrito pelo codec.
                Ok(None) => break,
                Err(err) => {
                    // Só metadados do protocolo, nunca conteúdo.
                    tracing::debug!(error = %err, "ws: conexão encerrada");
                    let code = match err {
                        ws_protocol::WsError::InvalidUtf8 => CloseCode::INVALID_PAYLOAD,
                        ws_protocol::WsError::MessageTooLarge { .. } => {
                            CloseCode::MESSAGE_TOO_BIG
                        }
                        _ => CloseCode::PROTOCOL_ERROR,
                    };
                    let _ = conn.close(code).await;
                    break;
                }
            },
            _ = &mut shutdown_rx => {
                // Heartbeat estourou: nenhum byte do par no prazo.
                let _ = conn.close(CloseCode::GOING_AWAY).await;
                break;
            }
        }
    }

    hub.unregister(client_id);
    drop(conn);
    let _ = writer_task.await;
}

/// Tarefa de escrita: drena os frames do codec (controle) e os quadros JSON do
/// hub, mantendo o heartbeat. Frames do codec já chegam codificados; os do hub
/// são codificados aqui.
async fn writer_loop<W>(
    mut writer: W,
    mut control_rx: mpsc::UnboundedReceiver<Vec<u8>>,
    mut events_rx: mpsc::UnboundedReceiver<String>,
    last_seen: Arc<Mutex<Instant>>,
    shutdown: oneshot::Sender<()>,
) where
    W: AsyncWrite + Unpin,
{
    let mut codec = WsCodec::new(WS_MAX_MESSAGE_BYTES);
    let mut heartbeat = tokio::time::interval(HEARTBEAT_INTERVAL);
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    // O primeiro tick do interval vence de imediato; consome sem pingar.
    heartbeat.tick().await;

    let mut control_open = true;
    let mut events_open = true;
    let mut shutdown = Some(shutdown);

    while control_open || events_open {
        tokio::select! {
            item = control_rx.recv(), if control_open => match item {
                Some(bytes) => {
                    if writer.write_all(&bytes).await.is_err() {
                        break;
                    }
                }
                None => control_open = false,
            },
            item = events_rx.recv(), if events_open => match item {
                Some(text) => {
                    if codec.write_text(&mut writer, &text).await.is_err() {
                        break;
                    }
                }
                None => events_open = false,
            },
            _ = heartbeat.tick() => {
                let stale = last_seen
                    .lock()
                    .map(|seen| seen.elapsed() > HEARTBEAT_TIMEOUT)
                    .unwrap_or(false);
                if stale {
                    let _ = codec.write_close(&mut writer, CloseCode::GOING_AWAY).await;
                    if let Some(tx) = shutdown.take() {
                        let _ = tx.send(());
                    }
                    break;
                }
                if codec
                    .write_frame(&mut writer, &WsFrame::ping(b"hb".to_vec()))
                    .await
                    .is_err()
                {
                    break;
                }
            }
        }
    }
    let _ = writer.shutdown().await;
}

/// Trata uma mensagem JSON do cliente. Devolve `false` quando a conexão não
/// aceita mais escrita (o laço encerra). Tipos desconhecidos são ignorados,
/// como no Node; nunca loga conteúdo.
async fn handle_message(
    session: &WsSession,
    message: WsMessage,
    conn: &mut WsServerConnection<FramedIo<tokio::io::ReadHalf<TokioIo<Upgraded>>>>,
) -> bool {
    let text = match message {
        WsMessage::Text(text) => text,
        // O Node faz `raw.toString('utf8')` também para frames binários.
        WsMessage::Binary(data) => String::from_utf8_lossy(&data).into_owned(),
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return true;
    };
    let msg_type = value
        .get("type")
        .and_then(|value| value.as_str())
        .unwrap_or("");
    let payload = value.get("payload").cloned();

    let reply = match msg_type {
        "ping" => Some(serde_json::json!({
            "type": "pong",
            "payload": payload.unwrap_or_else(|| serde_json::json!({})),
            "timestamp": crate::control_plane::realtime::now_iso8601(),
        })),
        "live.ping" => Some(serde_json::json!({
            "type": "live.pong",
            "payload": { "at": crate::control_plane::realtime::now_iso8601() },
        })),
        // live.start, áudio, texto, barge-in e modo dependem do
        // liveSessionManager/provedores do Node (adiados).
        t if t.starts_with("live.") => Some(serde_json::json!({
            "type": "live.error",
            "payload": { "error": "not_implemented_in_axum", "type": t },
        })),
        // A checagem de admin do Node vem antes da execução; a execução em si
        // (host/sandbox) fica adiada.
        "remote_input" if payload.is_some() => Some(if session.role != "admin" {
            serde_json::json!({
                "type": "remote_error",
                "error": "Permissão administrativa necessária.",
            })
        } else {
            serde_json::json!({
                "type": "remote_error",
                "error": "Controle remoto via WebSocket adiado no servidor nativo do Axum.",
            })
        }),
        "terminal_exec" if payload.is_some() => Some(if session.role != "admin" {
            serde_json::json!({
                "type": "terminal_error",
                "error": "Permissão administrativa necessária.",
            })
        } else {
            serde_json::json!({
                "type": "terminal_error",
                "error": "Execução de terminal via WebSocket adiada no servidor nativo do Axum.",
            })
        }),
        // Tipos desconhecidos são ignorados, como o catch do JSON.parse no Node.
        _ => None,
    };

    match reply {
        Some(reply) => conn.send_text(&reply.to_string()).await.is_ok(),
        None => true,
    }
}

// ---------------------------------------------------------------------------
// Túnel TCP (modo legado, sem CALMON_RUST_WS)
// ---------------------------------------------------------------------------

/// Túnel WebSocket para o Express: o Axum não interpreta os frames, apenas
/// reenvia o handshake e copia bytes nos dois sentidos após o upgrade.
async fn proxy_tunnel(state: AppState, mut req: Request<Body>) -> Response {
    let Some(config) = state.frontdoor.clone() else {
        return crate::error::not_found().await.into_response();
    };
    let on_upgrade = hyper::upgrade::on(&mut req);
    let (parts, _body) = req.into_parts();
    match tunnel(&config, parts.uri, parts.headers, on_upgrade).await {
        Ok(mut response) => {
            response.headers_mut().insert(
                HeaderName::from_static(UPSTREAM_MARKER),
                HeaderValue::from_static("express"),
            );
            response
        }
        Err(err) => {
            tracing::warn!(error = %err, "frontdoor: falha no upgrade do /ws");
            let mut response = (
                StatusCode::BAD_GATEWAY,
                axum::Json(serde_json::json!({
                    "detail": "Express interno indisponível para o WebSocket.",
                    "error": format!("express_upstream_unavailable: {err}"),
                    "code": "bad_gateway",
                })),
            )
                .into_response();
            response.headers_mut().insert(
                HeaderName::from_static(UPSTREAM_MARKER),
                HeaderValue::from_static("express"),
            );
            response
        }
    }
}

async fn tunnel(
    config: &FrontdoorConfig,
    uri: Uri,
    headers: HeaderMap,
    on_upgrade: OnUpgrade,
) -> io::Result<Response<Body>> {
    let mut upstream = tokio::time::timeout(config.connect_timeout, config.upstream.connect())
        .await
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "connect timeout"))??;

    let head = build_upgrade_head(&uri, &headers);
    upstream.write_all(&head).await?;
    upstream.flush().await?;

    let (status, headers, leftover) = read_upgrade_response(&mut upstream).await?;

    if status == StatusCode::SWITCHING_PROTOCOLS {
        tokio::spawn(async move {
            let Ok(upgraded) = on_upgrade.await else {
                return;
            };
            let mut upgraded = TokioIo::new(upgraded);
            if !leftover.is_empty() && upgraded.write_all(&leftover).await.is_err() {
                return;
            }
            let _ = tokio::io::copy_bidirectional(&mut upgraded, &mut upstream).await;
        });

        let mut builder = Response::builder().status(StatusCode::SWITCHING_PROTOCOLS);
        for (name, value) in headers {
            let lower = name.as_str().to_ascii_lowercase();
            // O handshake já define connection/upgrade; content-length não
            // existe num 101.
            if matches!(lower.as_str(), "connection" | "upgrade" | "content-length") {
                continue;
            }
            builder = builder.header(name, value);
        }
        return Ok(builder
            .header("connection", "upgrade")
            .header("upgrade", "websocket")
            .body(Body::empty())
            .expect("101 válido"));
    }

    // Handshake recusado (401/403/400 do Express): devolve a resposta original
    // com corpo pequeno (o Express responde e fecha a conexão).
    let mut body = leftover;
    let mut tmp = [0u8; 8192];
    loop {
        let read = upstream.read(&mut tmp).await?;
        if read == 0 {
            break;
        }
        body.extend_from_slice(&tmp[..read]);
        if body.len() > 1024 * 1024 {
            break;
        }
    }
    let mut builder = Response::builder().status(status);
    for (name, value) in headers {
        let lower = name.as_str().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "connection" | "keep-alive" | "transfer-encoding" | "trailer" | "upgrade"
        ) {
            continue;
        }
        builder = builder.header(name, value);
    }
    Ok(builder.body(Body::from(body)).expect("resposta do upgrade"))
}

fn build_upgrade_head(uri: &Uri, headers: &HeaderMap) -> Vec<u8> {
    let mut out = Vec::with_capacity(512);
    let target = uri.path_and_query().map(|value| value.as_str()).unwrap_or("/ws");
    out.extend_from_slice(format!("GET {target} HTTP/1.1\r\n").as_bytes());
    for (name, value) in headers {
        let lower = name.as_str();
        // Mantém `connection`/`upgrade` do handshake; remove só o que é por
        // conexão e não deve atravessar o hop.
        if matches!(
            lower,
            "keep-alive" | "proxy-authenticate" | "proxy-authorization" | "te" | "trailer"
                | "transfer-encoding" | "content-length" | "expect"
        ) {
            continue;
        }
        out.extend_from_slice(name.as_str().as_bytes());
        out.extend_from_slice(b": ");
        out.extend_from_slice(value.as_bytes());
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(b"\r\n");
    out
}

async fn read_upgrade_response(
    stream: &mut TcpStream,
) -> io::Result<(StatusCode, Vec<(HeaderName, HeaderValue)>, Vec<u8>)> {
    let mut buffer = Vec::with_capacity(1024);
    let mut read_buf = [0u8; 4096];
    loop {
        let parsed = {
            let mut headers = [httparse::EMPTY_HEADER; 64];
            let mut response = httparse::Response::new(&mut headers);
            match response.parse(&buffer) {
                Ok(httparse::Status::Complete(len)) => {
                    let status = StatusCode::from_u16(response.code.unwrap_or(500))
                        .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
                    let owned: Vec<(HeaderName, HeaderValue)> = response
                        .headers
                        .iter()
                        .filter_map(|header| {
                            let name = HeaderName::from_bytes(header.name.as_bytes()).ok()?;
                            let value = HeaderValue::from_bytes(header.value).ok()?;
                            Some((name, value))
                        })
                        .collect();
                    Some((len, status, owned))
                }
                Ok(httparse::Status::Partial) => None,
                Err(err) => {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        format!("handshake inválido do Express: {err}"),
                    ));
                }
            }
        };
        if let Some((len, status, headers)) = parsed {
            let leftover = buffer[len..].to_vec();
            return Ok((status, headers, leftover));
        }
        if buffer.len() >= MAX_HEAD_BYTES_FOR_WS {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "handshake do Express excedeu o teto",
            ));
        }
        let read = stream.read(&mut read_buf).await?;
        if read == 0 {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "Express fechou antes do handshake",
            ));
        }
        buffer.extend_from_slice(&read_buf[..read]);
    }
}

// ---------------------------------------------------------------------------
// Testes
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use std::net::SocketAddr;

    use axum::routing::any;
    use axum::Router;
    use serde_json::{json, Value};
    use tokio::net::TcpListener;

    use super::super::ws_protocol::{CloseCode, WsCodec, WsEvent};
    use super::*;
    use crate::auth::test_support::fixture;

    const KEY: &str = "dGhlIHNhbXBsZSBub25jZQ==";
    /// Accept do RFC 6455 para a chave acima.
    const ACCEPT: &str = "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=";

    async fn native_handler(State(state): State<AppState>, req: Request<Body>) -> Response {
        serve_native(state, req).await
    }

    /// Sobe o servidor nativo numa porta efêmera (sem a flag de ambiente: o
    /// teste chama `serve_native` diretamente).
    async fn spawn_server(state: AppState) -> (SocketAddr, tokio::task::JoinHandle<()>) {
        let app = Router::new()
            .route("/ws", any(native_handler))
            .with_state(state);
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (addr, handle)
    }

    async fn read_http_head(stream: &mut tokio::net::TcpStream) -> Vec<u8> {
        let mut out = Vec::new();
        let mut byte = [0u8; 1];
        loop {
            stream.read_exact(&mut byte).await.unwrap();
            out.push(byte[0]);
            if out.ends_with(b"\r\n\r\n") {
                return out;
            }
        }
    }

    /// Handshake GET /ws com headers extras (credencial, origem) e devolve o
    /// cabeçalho cru da resposta.
    async fn open_client(
        addr: SocketAddr,
        extra_headers: &str,
    ) -> (tokio::net::TcpStream, Vec<u8>) {
        let mut socket = tokio::net::TcpStream::connect(addr).await.unwrap();
        let request = format!(
            "GET /ws HTTP/1.1\r\nHost: {addr}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {KEY}\r\n{extra_headers}\r\n"
        );
        socket.write_all(request.as_bytes()).await.unwrap();
        let head = tokio::time::timeout(Duration::from_secs(5), read_http_head(&mut socket))
            .await
            .expect("handshake não respondeu");
        (socket, head)
    }

    async fn next_json(codec: &mut WsCodec, socket: &mut tokio::net::TcpStream) -> Value {
        let event = tokio::time::timeout(Duration::from_secs(2), codec.read_event(socket))
            .await
            .expect("mensagem não chegou")
            .unwrap();
        match event {
            WsEvent::Text(text) => serde_json::from_str(&text).unwrap(),
            other => panic!("esperava texto JSON, veio {other:?}"),
        }
    }

    #[test]
    fn flag_do_servidor_nativo() {
        assert!(native_ws_enabled_value(Some("1")));
        assert!(native_ws_enabled_value(Some(" 1 ")));
        assert!(!native_ws_enabled_value(Some("0")));
        assert!(!native_ws_enabled_value(Some("")));
        assert!(!native_ws_enabled_value(None));
    }

    #[tokio::test]
    async fn handshake_autenticado_entrega_connected_pong_live_broadcast_e_close() {
        let fixture = fixture().await;
        let state = AppState::new("ws-test").with_storage(fixture.db);
        let hub = state.realtime.clone();
        let (addr, server) = spawn_server(state).await;

        let (mut socket, head) =
            open_client(addr, "x-calmon-session: sess-ana\r\n").await;
        let head_text = String::from_utf8_lossy(&head).to_ascii_lowercase();
        assert!(head_text.starts_with("http/1.1 101"), "{head_text}");
        assert!(
            head_text.contains(&format!("sec-websocket-accept: {}", ACCEPT.to_ascii_lowercase())),
            "{head_text}"
        );

        let mut client = WsCodec::client(1 << 20);
        // Mensagem inicial do Node: {type:'connected', payload:{status:'ready'}}.
        let connected = next_json(&mut client, &mut socket).await;
        assert_eq!(connected, json!({"type":"connected","payload":{"status":"ready"}}));

        // ping JSON → pong com o mesmo payload.
        client
            .write_text(&mut socket, r#"{"type":"ping","payload":{"n":1}}"#)
            .await
            .unwrap();
        let pong = next_json(&mut client, &mut socket).await;
        assert_eq!(pong["type"], "pong");
        assert_eq!(pong["payload"]["n"], 1);
        assert!(pong["timestamp"].as_str().unwrap().ends_with('Z'));

        // live.ping → live.pong (o único live.* tratável sem o estado do Node).
        client
            .write_text(&mut socket, r#"{"type":"live.ping","payload":{}}"#)
            .await
            .unwrap();
        let live_pong = next_json(&mut client, &mut socket).await;
        assert_eq!(live_pong["type"], "live.pong");
        assert!(live_pong["payload"]["at"].is_string());

        // live.* adiado responde erro claro.
        client
            .write_text(&mut socket, r#"{"type":"live.start","payload":{}}"#)
            .await
            .unwrap();
        let live_error = next_json(&mut client, &mut socket).await;
        assert_eq!(live_error["type"], "live.error");
        assert_eq!(live_error["payload"]["error"], "not_implemented_in_axum");

        // Broadcast do hub chega no mesmo socket.
        assert_eq!(hub.broadcast("workflow_progress", json!({"run": "r1"})), 1);
        let event = next_json(&mut client, &mut socket).await;
        assert_eq!(event["type"], "workflow_progress");
        assert_eq!(event["payload"]["run"], "r1");

        // Close do cliente é ecoado e o registro é removido.
        client
            .write_close(&mut socket, CloseCode::NORMAL)
            .await
            .unwrap();
        assert_eq!(
            client.read_event(&mut socket).await.unwrap(),
            WsEvent::Close(Some(CloseCode::NORMAL))
        );
        for _ in 0..100 {
            if hub.client_count() == 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(hub.client_count(), 0);

        server.abort();
    }

    #[tokio::test]
    async fn upgrade_sem_credencial_responde_401_antes_do_upgrade() {
        let fixture = fixture().await;
        let state = AppState::new("ws-test").with_storage(fixture.db);
        let (addr, server) = spawn_server(state).await;

        let (_socket, head) = open_client(addr, "").await;
        let head_text = String::from_utf8_lossy(&head);
        assert!(head_text.starts_with("HTTP/1.1 401"), "{head_text}");
        assert!(
            head_text.to_ascii_lowercase().contains("content-type: application/json"),
            "{head_text}"
        );

        server.abort();
    }

    #[tokio::test]
    async fn origem_fora_da_allowlist_responde_401() {
        let fixture = fixture().await;
        let state = AppState::new("ws-test").with_storage(fixture.db);
        let (addr, server) = spawn_server(state).await;

        let (_socket, head) =
            open_client(addr, "x-calmon-session: sess-ana\r\nOrigin: http://atacante.invalid\r\n")
                .await;
        let head_text = String::from_utf8_lossy(&head);
        assert!(head_text.starts_with("HTTP/1.1 401"), "{head_text}");

        server.abort();
    }

    #[tokio::test]
    async fn handshake_invalido_com_sessao_valida_responde_400() {
        let fixture = fixture().await;
        let state = AppState::new("ws-test").with_storage(fixture.db);
        let (addr, server) = spawn_server(state).await;

        // Autenticado, mas sem Sec-WebSocket-Key: handshake inválido → 400.
        let mut socket = tokio::net::TcpStream::connect(addr).await.unwrap();
        let request = format!(
            "GET /ws HTTP/1.1\r\nHost: {addr}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nx-calmon-session: sess-ana\r\n\r\n"
        );
        socket.write_all(request.as_bytes()).await.unwrap();
        let head = read_http_head(&mut socket).await;
        let head_text = String::from_utf8_lossy(&head);
        assert!(head_text.starts_with("HTTP/1.1 400"), "{head_text}");

        server.abort();
    }
}
