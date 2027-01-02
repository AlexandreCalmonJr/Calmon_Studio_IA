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
//! - `CALMON_RUST_WS=1` ou `CALMON_AXUM_STANDALONE=1` (salvo `CALMON_RUST_WS=0`):
//!   o Axum valida o handshake, autentica (cookie `calmon_session`,
//!   `X-calmon-Session` ou `Authorization: Bearer`, nessa precedência), responde
//!   101 e atende a conexão localmente. A rota `/ws` é registrada também no
//!   runtime standalone quando o servidor nativo está ligado.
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
//!   (requisito desta fatia; o Node não tem esse tipo), `live.*` pelo
//!   [`crate::control_plane::live_transport`] (`start`, `stop`, `barge_in`,
//!   `mute`, `mode`, `ping`, `text`, `audio.*` e `audio`), e
//!   `remote_input`/`terminal_exec` (só `admin`, como no Node). Broadcast e
//!   alvo chegam pelo hub.
//! - `remote_input` executa as ações do `executeRemoteInput` do Node no
//!   [`HostControl`] (mouse/teclado do SO, sem shell): `move`, `scroll`,
//!   `click` e `text`, com os mesmos limites do Express (±250, ±600 e 200
//!   unidades UTF-16). O Node descarta o resultado e não envia ack; aqui o
//!   sucesso fica silencioso como no Node e uma falha do host vira
//!   `remote_error` (mesmo formato do Node). O texto vai por `send_text`
//!   (`SendInput` unicode literal); o Node usa `SendKeys`, que interpreta
//!   `+^%~(){}[]` como controle.
//! - `terminal_exec` usa o [`sandbox`] (allowlist única, sem shell, timeout
//!   default de 6 s) e devolve `terminal_stdout`/`terminal_stderr`/
//!   `terminal_exit` como o Node, com `redactSecrets` na saída. Diferenças: o
//!   cwd é o workspace do sandbox (o Node usa `process.cwd()`), a saída é
//!   acumulada e cortada em 8192/4096 caracteres (o Node transmite chunks
//!   crus) e o Node WS não tem timeout. Como no Node, esse caminho não grava
//!   `sandbox_sessions`.
//! - `live.start`/áudio/texto rodam no processo: sessões no [`LiveState`] do
//!   gateway, transcrição no worker Python local (a cascata de nuvem do Node
//!   fica adiada) e `live.text` no núcleo Rust do comando do assistente
//!   (`AssistantRuntime`); cada mensagem `live.*` roda em tarefa própria, como
//!   o `void handleLiveMessage` do Node, para barge-in continuar funcionando.
//! - subprotocolos não são negociados (o `ws` sem `handleProtocols` também
//!   não devolve `Sec-WebSocket-Protocol`) e não há permessage-deflate.
//! - nenhum log de conteúdo: só opcode/tamanho/código nos erros.

use std::future::Future;
use std::io;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use calmon_services::python_worker::{call_worker_route, PythonWorkerConfig};
use calmon_storage::{js_slice, js_string, js_trim, js_truthy};
use hyper::upgrade::{OnUpgrade, Upgraded};
use hyper_util::rt::TokioIo;
use serde_json::json;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot};

use crate::auth::{Role, SessionUser};
use crate::control_plane::clock::OsIdSource;
use crate::control_plane::live_transport::{
    LiveAssistant, LiveAssistantReply, LiveAssistantRequest, LiveContext, LiveTranscribeInput,
    LiveTranscriber, LiveTranscript, LiveTransport,
};
use crate::control_plane::realtime::RealtimeHub;
use crate::control_plane::redaction::redact_secrets;
use crate::control_plane::sandbox::{self, ProcessRunner, SandboxConfig, StdProcessRunner};
use crate::platform::HostControl;
use crate::routes::remote_control::{bounded_int, MAX_INPUT_TEXT_UNITS};
use crate::routes::voice::worker_config;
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
    if state.native_ws {
        return serve_native(state, req).await;
    }
    if state
        .frontdoor
        .as_ref()
        .is_some_and(|config| config.upstream.is_none())
    {
        return (
            StatusCode::NOT_IMPLEMENTED,
            axum::Json(json!({
                "detail": "WebSocket ainda não está disponível no runtime Rust standalone.",
                "code": "route_not_implemented",
                "runtime": "rust",
            })),
        )
            .into_response();
    }
    proxy_tunnel(state, req).await
}

// ---------------------------------------------------------------------------
// Servidor nativo (CALMON_RUST_WS=1)
// ---------------------------------------------------------------------------

/// Sessão autenticada do upgrade (o `calmonSession` anexado ao socket no Node).
#[derive(Clone)]
struct WsSession {
    session_id: String,
    username: String,
    role: String,
}

/// Dependências dos comandos do cliente: host do SO (`remote_input`),
/// executor/configuração do sandbox (`terminal_exec`) e transporte do Modo
/// Live (`live.*`).
#[derive(Clone)]
struct WsRuntime {
    host: Arc<dyn HostControl>,
    sandbox_runner: Arc<dyn ProcessRunner>,
    sandbox_config: SandboxConfig,
    live: LiveTransport,
}

/// Transcrição do Modo Live pelo worker Python local, a mesma rota do
/// `POST /voice/transcribe` do Axum (a cascata de nuvem do Node fica adiada).
struct WorkerLiveTranscriber {
    config: PythonWorkerConfig,
}

impl LiveTranscriber for WorkerLiveTranscriber {
    fn transcribe<'a>(
        &'a self,
        input: LiveTranscribeInput,
    ) -> Pin<Box<dyn Future<Output = Result<Option<LiveTranscript>, String>> + Send + 'a>> {
        Box::pin(async move {
            // Timeout de 12 s do `transcribeAudio` do Node.
            let body = json!({ "audio_base64": input.audio_base64, "language": input.language });
            let data = call_worker_route(
                &self.config,
                "/voice/transcribe",
                "POST",
                Some(&body),
                Some(12_000),
            )
            .await;
            Ok(data.and_then(|data| {
                let ok = data.get("ok").map(js_truthy).unwrap_or(false);
                let text = js_trim(&data.get("text").map(js_string).unwrap_or_default()).to_owned();
                if !ok || text.is_empty() {
                    return None;
                }
                Some(LiveTranscript {
                    transcript: text,
                    provider: "python_worker_whisper".to_owned(),
                    model: Some("faster-whisper".to_owned()),
                })
            }))
        })
    }

    fn partial<'a>(
        &'a self,
        audio_base64: String,
        language: String,
    ) -> Pin<Box<dyn Future<Output = Option<String>> + Send + 'a>> {
        Box::pin(async move {
            // Timeout de 8 s da parcial do Node.
            let body = json!({ "audio_base64": audio_base64, "language": language });
            let data = call_worker_route(
                &self.config,
                "/voice/transcribe",
                "POST",
                Some(&body),
                Some(8_000),
            )
            .await?;
            let ok = data.get("ok").map(js_truthy).unwrap_or(false);
            let text = js_trim(&data.get("text").map(js_string).unwrap_or_default()).to_owned();
            if ok && !text.is_empty() {
                Some(text)
            } else {
                None
            }
        })
    }
}

/// Executa `live.text` no núcleo Rust do comando do assistente.
struct AxumLiveAssistant {
    state: AppState,
}

impl LiveAssistant for AxumLiveAssistant {
    fn reply<'a>(
        &'a self,
        request: LiveAssistantRequest,
    ) -> Pin<Box<dyn Future<Output = Result<LiveAssistantReply, String>> + Send + 'a>> {
        Box::pin(async move {
            let role = match request.user_role.as_str() {
                "admin" => Role::Admin,
                "developer" => Role::Developer,
                _ => Role::Auditor,
            };
            let session = SessionUser {
                session_id: request.user_session_id,
                username: request.user_id,
                role,
                display_name: String::new(),
                must_change_password: false,
            };
            crate::routes::assistant::live_assistant_reply(
                &self.state,
                &session,
                &request.prompt,
                &request.session_id,
                &request.history,
            )
            .await
        })
    }
}

/// Diretório de dados (`SQLITE_DATA_DIR`): pai do `brain.db`, com o
/// mesmo fallback das rotas quando o storage não está configurado.
fn data_dir(state: &AppState) -> PathBuf {
    if let Some(storage) = state.storage.as_deref() {
        if let Some(parent) = storage.path().parent() {
            return parent.to_path_buf();
        }
    }
    std::env::var_os("SQLITE_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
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
            if state.frontdoor.is_none() {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    axum::Json(json!({
                        "detail": "SQLite indisponível para autenticar o WebSocket.",
                        "code": "storage_unavailable",
                        "runtime": "rust",
                    })),
                )
                    .into_response();
            }
            tracing::debug!("ws: storage local ausente; upgrade segue pelo túnel configurado");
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

    let mut live = LiveTransport::new(
        state.domains.live.clone(),
        state.gateway.clock_handle(),
        Arc::new(OsIdSource),
        Arc::new(WorkerLiveTranscriber {
            config: worker_config(&state),
        }),
    );
    if state.assistant_loop.is_some() || state.storage.is_some() {
        live = live.with_assistant(Arc::new(AxumLiveAssistant {
            state: state.clone(),
        }));
    }
    let runtime = WsRuntime {
        host: state.host.clone(),
        sandbox_runner: Arc::new(StdProcessRunner),
        sandbox_config: SandboxConfig::new(&data_dir(&state)),
        live,
    };
    let on_upgrade = hyper::upgrade::on(&mut req);
    tokio::spawn(run_connection(
        on_upgrade,
        state.realtime.clone(),
        session,
        runtime,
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
async fn run_connection(
    on_upgrade: OnUpgrade,
    hub: Arc<RealtimeHub>,
    session: WsSession,
    runtime: WsRuntime,
) {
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
        events_tx.clone(),
    );
    let mut conn = WsServerConnection::new(
        FramedIo {
            reader,
            outgoing: control_tx,
            last_seen,
        },
        WS_MAX_MESSAGE_BYTES,
    );
    // Tarefas `live.*` em voo: cada mensagem roda fora do laço de leitura
    // (como o `void handleLiveMessage` do Node) para o barge-in poder
    // interromper um turno de texto em andamento.
    let mut live_tasks = tokio::task::JoinSet::new();

    loop {
        tokio::select! {
            incoming = conn.recv() => match incoming {
                Ok(Some(message)) => {
                    if !handle_message(
                        &session,
                        message,
                        &mut conn,
                        &runtime,
                        &events_tx,
                        &mut live_tasks,
                    )
                    .await
                    {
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

    live_tasks.abort_all();
    while live_tasks.join_next().await.is_some() {}
    // Sem o clone local o canal fecha quando o hub soltar o cliente, e a
    // tarefa de escrita encerra.
    drop(events_tx);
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
///
/// `live.*` é despachado para uma tarefa própria que escreve direto no canal
/// de eventos da conexão: o laço de leitura continua livre para receber
/// barge-in/stop enquanto o turno roda.
async fn handle_message(
    session: &WsSession,
    message: WsMessage,
    conn: &mut WsServerConnection<FramedIo<tokio::io::ReadHalf<TokioIo<Upgraded>>>>,
    runtime: &WsRuntime,
    events: &mpsc::UnboundedSender<String>,
    live_tasks: &mut tokio::task::JoinSet<()>,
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

    if msg_type.starts_with("live.") {
        let runtime = runtime.clone();
        let context = LiveContext {
            user_id: session.username.clone(),
            session_id: session.session_id.clone(),
            role: session.role.clone(),
        };
        let events = events.clone();
        live_tasks.spawn(async move {
            for frame in runtime.live.handle_value(&value, &context).await {
                if events.send(frame).is_err() {
                    break;
                }
            }
        });
        return true;
    }

    for reply in process_value(session, &value, runtime).await {
        if conn.send_text(&reply).await.is_err() {
            return false;
        }
    }
    true
}

/// Trata uma mensagem JSON do cliente e devolve os quadros a enviar, na ordem
/// do Node. Tipos desconhecidos são ignorados; nunca loga conteúdo.
#[cfg(test)]
async fn process_message(session: &WsSession, text: &str, runtime: &WsRuntime) -> Vec<String> {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
        return Vec::new();
    };
    process_value(session, &value, runtime).await
}

/// Núcleo de [`process_message`] sobre a mensagem já decodificada.
async fn process_value(
    session: &WsSession,
    value: &serde_json::Value,
    runtime: &WsRuntime,
) -> Vec<String> {
    let msg_type = value
        .get("type")
        .and_then(|value| value.as_str())
        .unwrap_or("");
    let payload = value.get("payload");

    match msg_type {
        "ping" => vec![serde_json::json!({
            "type": "pong",
            "payload": payload.cloned().unwrap_or_else(|| serde_json::json!({})),
            "timestamp": crate::control_plane::realtime::now_iso8601(),
        })
        .to_string()],
        // O Node só entra no bloco quando `msg.payload` é truthy.
        "remote_input" if payload.is_some_and(js_truthy) => {
            if session.role != "admin" {
                vec![remote_error("Permissão administrativa necessária.")]
            } else {
                handle_remote_input(runtime, payload.expect("payload do guard")).await
            }
        }
        "terminal_exec" if payload.is_some_and(js_truthy) => {
            if session.role != "admin" {
                vec![terminal_error("Permissão administrativa necessária.")]
            } else {
                handle_terminal_exec(session, runtime, payload.expect("payload do guard")).await
            }
        }
        // Tipos desconhecidos são ignorados, como o catch do JSON.parse no Node.
        _ => Vec::new(),
    }
}

/// `String(value || default)` do JS.
fn js_or(value: Option<&serde_json::Value>, default: &str) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => default.to_owned(),
    }
}

fn remote_error(error: &str) -> String {
    serde_json::json!({ "type": "remote_error", "error": error }).to_string()
}

fn terminal_error(error: &str) -> String {
    serde_json::json!({ "type": "terminal_error", "error": error }).to_string()
}

/// `executeRemoteInput` do Node: só mouse/teclado do host, com os mesmos
/// limites do Express e sem abrir shell.
async fn handle_remote_input(runtime: &WsRuntime, payload: &serde_json::Value) -> Vec<String> {
    let kind = js_or(payload.get("kind"), "move");
    let dx = bounded_int(payload.get("dx"), -250, 250);
    let dy = bounded_int(payload.get("dy"), -250, 250);
    // Roda do mouse: `Math.max(-600, Math.min(600, Math.round(Number(dy) || 0)))`.
    let wheel = bounded_int(payload.get("dy"), -600, 600);
    // `String(payload.button || 'left') === 'right'`.
    let right = js_or(payload.get("button"), "left") == "right";
    // `String(payload.text || '').slice(0, 200)` em unidades UTF-16.
    let text = js_slice(&js_or(payload.get("text"), ""), MAX_INPUT_TEXT_UNITS);

    let host = runtime.host.clone();
    let outcome = tokio::task::spawn_blocking(move || match kind.as_str() {
        "move" => host.mouse_move(dx, dy),
        "scroll" => host.mouse_wheel(wheel),
        "click" => host.mouse_click(right),
        // Texto vazio não toca no host (o Node devolve ok:false).
        "text" if text.is_empty() => Ok(()),
        "text" => host.send_text(&text),
        // Tipo inválido: o Node devolve ok:false sem executar nada.
        _ => Ok(()),
    })
    .await;

    // O Node descarta o resultado e não manda ack; só a recusa de permissão
    // gera evento. Aqui uma falha do host também vira `remote_error`.
    match outcome {
        Ok(Ok(())) => Vec::new(),
        Ok(Err(err)) => vec![remote_error(&err.to_string())],
        Err(_) => vec![remote_error("Falha ao executar a entrada remota.")],
    }
}

/// `terminal_exec` do Node: allowlist do sandbox, sem shell, e eventos de
/// saída. Não persiste sessão (o Node também não persiste nesse caminho).
async fn handle_terminal_exec(
    session: &WsSession,
    runtime: &WsRuntime,
    payload: &serde_json::Value,
) -> Vec<String> {
    // `String(payload.command || '').trim()`.
    let command = js_or(payload.get("command"), "");
    let command = js_trim(&command).to_owned();
    // `Array.isArray(payload.args) ? payload.args.map(String) : []`.
    let args: Vec<String> = match payload.get("args") {
        Some(serde_json::Value::Array(items)) => items.iter().map(js_string).collect(),
        _ => Vec::new(),
    };

    let runner = runtime.sandbox_runner.clone();
    let config = runtime.sandbox_config.clone();
    let user_id = session.username.clone();
    let command_for_run = command.clone();
    // Executa fora do runtime assíncrono: o runner real espera o processo.
    let execution = tokio::task::spawn_blocking(move || {
        sandbox::execute_command(
            runner.as_ref(),
            &config,
            &user_id,
            &command_for_run,
            &args,
            None,
        )
    })
    .await;

    let execution = match execution {
        Ok(Ok(execution)) => execution,
        _ => return vec![terminal_error("Falha ao executar o comando no Sandbox.")],
    };
    if !execution.allowed {
        // Mesmo fallback do Node: `check.reason || \`Comando não permitido: ${cmd}\``.
        let fallback = format!("Comando não permitido: {command}");
        return vec![terminal_error(
            execution.reason.as_deref().unwrap_or(&fallback),
        )];
    }

    let mut events = Vec::new();
    if !execution.session.stdout_excerpt.is_empty() {
        events.push(
            serde_json::json!({
                "type": "terminal_stdout",
                "chunk": redact_secrets(&execution.session.stdout_excerpt),
            })
            .to_string(),
        );
    }
    if !execution.session.stderr_excerpt.is_empty() {
        events.push(
            serde_json::json!({
                "type": "terminal_stderr",
                "chunk": redact_secrets(&execution.session.stderr_excerpt),
            })
            .to_string(),
        );
    }
    events.push(
        serde_json::json!({
            "type": "terminal_exit",
            "code": execution.session.exit_code,
        })
        .to_string(),
    );
    events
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
    let upstream_target = config.upstream.as_ref().ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::NotConnected,
            "Axum standalone não possui upstream",
        )
    })?;
    let mut upstream = tokio::time::timeout(config.connect_timeout, upstream_target.connect())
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
    let target = uri
        .path_and_query()
        .map(|value| value.as_str())
        .unwrap_or("/ws");
    out.extend_from_slice(format!("GET {target} HTTP/1.1\r\n").as_bytes());
    for (name, value) in headers {
        let lower = name.as_str();
        // Mantém `connection`/`upgrade` do handshake; remove só o que é por
        // conexão e não deve atravessar o hop.
        if matches!(
            lower,
            "keep-alive"
                | "proxy-authenticate"
                | "proxy-authorization"
                | "te"
                | "trailer"
                | "transfer-encoding"
                | "content-length"
                | "expect"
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
    use crate::control_plane::sandbox::ProcessOutcome;
    use crate::platform::HostError;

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

    #[tokio::test]
    async fn handshake_autenticado_entrega_connected_pong_live_broadcast_e_close() {
        let fixture = fixture().await;
        let state = AppState::new("ws-test").with_storage(fixture.db);
        let hub = state.realtime.clone();
        let (addr, server) = spawn_server(state).await;

        let (mut socket, head) = open_client(addr, "x-calmon-session: sess-ana\r\n").await;
        let head_text = String::from_utf8_lossy(&head).to_ascii_lowercase();
        assert!(head_text.starts_with("http/1.1 101"), "{head_text}");
        assert!(
            head_text.contains(&format!(
                "sec-websocket-accept: {}",
                ACCEPT.to_ascii_lowercase()
            )),
            "{head_text}"
        );

        let mut client = WsCodec::client(1 << 20);
        // Mensagem inicial do Node: {type:'connected', payload:{status:'ready'}}.
        let connected = next_json(&mut client, &mut socket).await;
        assert_eq!(
            connected,
            json!({"type":"connected","payload":{"status":"ready"}})
        );

        // ping JSON → pong com o mesmo payload.
        client
            .write_text(&mut socket, r#"{"type":"ping","payload":{"n":1}}"#)
            .await
            .unwrap();
        let pong = next_json(&mut client, &mut socket).await;
        assert_eq!(pong["type"], "pong");
        assert_eq!(pong["payload"]["n"], 1);
        assert!(pong["timestamp"].as_str().unwrap().ends_with('Z'));

        // live.ping → live.pong.
        client
            .write_text(&mut socket, r#"{"type":"live.ping","payload":{}}"#)
            .await
            .unwrap();
        let live_pong = next_json(&mut client, &mut socket).await;
        assert_eq!(live_pong["type"], "live.pong");
        assert!(live_pong["payload"]["at"].is_string());

        // live.start abre a sessão (transporte WebSocket) no estado do gateway.
        client
            .write_text(
                &mut socket,
                r#"{"type":"live.start","payload":{"mode":"focus"}}"#,
            )
            .await
            .unwrap();
        let started = next_json(&mut client, &mut socket).await;
        assert_eq!(started["type"], "live.started");
        assert_eq!(started["payload"]["session"]["mode"], "focus");
        assert_eq!(started["payload"]["session"]["transport"], "websocket");
        assert!(started["payload"]["ephemeralToken"]
            .as_str()
            .unwrap()
            .starts_with("eph_"));
        let live_session_id = started["payload"]["session"]["id"]
            .as_str()
            .unwrap()
            .to_owned();

        // mute/mode/barge-in/stop sobre a mesma sessão.
        client
            .write_text(
                &mut socket,
                &format!(
                    r#"{{"type":"live.mute","payload":{{"session_id":"{live_session_id}","muted":true}}}}"#
                ),
            )
            .await
            .unwrap();
        let muted = next_json(&mut client, &mut socket).await;
        assert_eq!(muted["type"], "live.muted");
        assert_eq!(muted["payload"]["session"]["status"], "muted");

        client
            .write_text(
                &mut socket,
                &format!(
                    r#"{{"type":"live.mode","payload":{{"session_id":"{live_session_id}","mode":"discreet"}}}}"#
                ),
            )
            .await
            .unwrap();
        let mode = next_json(&mut client, &mut socket).await;
        assert_eq!(mode["type"], "live.mode_changed");
        assert_eq!(mode["payload"]["session"]["mode"], "discreet");

        client
            .write_text(
                &mut socket,
                &format!(
                    r#"{{"type":"live.barge_in","payload":{{"session_id":"{live_session_id}"}}}}"#
                ),
            )
            .await
            .unwrap();
        let interrupted = next_json(&mut client, &mut socket).await;
        assert_eq!(interrupted["type"], "live.interrupted");
        assert_eq!(interrupted["payload"]["budget_ms"], 150);
        assert!(interrupted["payload"]["session"]["lastBargeInAt"].is_string());

        // live.text sem runtime de IA: erro claro, como o `fetchAssistant`
        // ausente do Node (o erro vem antes do `live.thinking`).
        client
            .write_text(
                &mut socket,
                &format!(
                    r#"{{"type":"live.text","payload":{{"session_id":"{live_session_id}","prompt":"oi"}}}}"#
                ),
            )
            .await
            .unwrap();
        let thinking = next_json(&mut client, &mut socket).await;
        assert_eq!(thinking["type"], "live.thinking");
        let unavailable = next_json(&mut client, &mut socket).await;
        assert_eq!(unavailable["type"], "live.error");
        assert_eq!(unavailable["payload"]["error"], "assistant_failed");

        client
            .write_text(
                &mut socket,
                &format!(
                    r#"{{"type":"live.stop","payload":{{"session_id":"{live_session_id}"}}}}"#
                ),
            )
            .await
            .unwrap();
        let stopped = next_json(&mut client, &mut socket).await;
        assert_eq!(stopped["type"], "live.stopped");
        assert_eq!(stopped["payload"]["session"]["status"], "closed");

        // Sessão inexistente devolve o erro do Node.
        client
            .write_text(
                &mut socket,
                r#"{"type":"live.mute","payload":{"session_id":"live_inexistente"}}"#,
            )
            .await
            .unwrap();
        let missing = next_json(&mut client, &mut socket).await;
        assert_eq!(missing["type"], "live.error");
        assert_eq!(missing["payload"]["error"], "session_not_found");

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
            head_text
                .to_ascii_lowercase()
                .contains("content-type: application/json"),
            "{head_text}"
        );

        server.abort();
    }

    #[tokio::test]
    async fn origem_permitida_com_token_valido_aceita_o_upgrade() {
        let fixture = fixture().await;
        let state = AppState::new("ws-test").with_storage(fixture.db);
        let hub = state.realtime.clone();
        let (addr, server) = spawn_server(state).await;

        // Origem same-host (`http://127.0.0.1:porta`) entra na allowlist como
        // no `isOriginAllowed` do Node, e a credencial explícita é válida.
        let (mut socket, head) = open_client(
            addr,
            &format!("x-calmon-session: sess-ana\r\nOrigin: http://{addr}\r\n"),
        )
        .await;
        let head_text = String::from_utf8_lossy(&head).to_ascii_lowercase();
        assert!(head_text.starts_with("http/1.1 101"), "{head_text}");

        // `connected` inicial e close limpo: o cliente sai do hub.
        let mut client = WsCodec::client(1 << 20);
        let connected = next_json(&mut client, &mut socket).await;
        assert_eq!(connected["type"], "connected");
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
    async fn origem_fora_da_allowlist_responde_401() {
        let fixture = fixture().await;
        let state = AppState::new("ws-test").with_storage(fixture.db);
        let (addr, server) = spawn_server(state).await;

        let (_socket, head) = open_client(
            addr,
            "x-calmon-session: sess-ana\r\nOrigin: http://atacante.invalid\r\n",
        )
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

    // -----------------------------------------------------------------
    // remote_input / terminal_exec com dublês (sem tocar no SO real)
    // -----------------------------------------------------------------

    /// Dublê do host: registra as chamadas em vez de tocar no SO real.
    #[derive(Debug, Default)]
    struct RecordingHost {
        calls: Mutex<Vec<String>>,
    }

    impl RecordingHost {
        fn calls(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl HostControl for RecordingHost {
        fn media_key(&self, vk: u8) -> Result<(), HostError> {
            self.calls.lock().unwrap().push(format!("media:{vk}"));
            Ok(())
        }

        fn mouse_move(&self, dx: i32, dy: i32) -> Result<(), HostError> {
            self.calls.lock().unwrap().push(format!("move:{dx},{dy}"));
            Ok(())
        }

        fn mouse_wheel(&self, delta: i32) -> Result<(), HostError> {
            self.calls.lock().unwrap().push(format!("wheel:{delta}"));
            Ok(())
        }

        fn mouse_click(&self, right: bool) -> Result<(), HostError> {
            self.calls
                .lock()
                .unwrap()
                .push(format!("click:{}", if right { "right" } else { "left" }));
            Ok(())
        }

        fn send_text(&self, text: &str) -> Result<(), HostError> {
            self.calls.lock().unwrap().push(format!("text:{text}"));
            Ok(())
        }

        fn send_keys(&self, vk: u8) -> Result<(), HostError> {
            self.calls.lock().unwrap().push(format!("keys:{vk}"));
            Ok(())
        }

        fn clipboard_read(&self) -> Result<String, HostError> {
            Ok(String::new())
        }

        fn clipboard_write(&self, _text: &str) -> Result<(), HostError> {
            Ok(())
        }

        fn screen_jpeg_base64(&self) -> Result<String, HostError> {
            Ok(String::new())
        }

        fn hostname(&self) -> String {
            "host-de-teste".to_owned()
        }

        fn platform(&self) -> String {
            "win32".to_owned()
        }

        fn arch(&self) -> String {
            "x64".to_owned()
        }

        fn uptime_seconds(&self) -> u64 {
            0
        }
    }

    /// Dublê determinístico do executor do sandbox.
    struct RecordingRunner {
        outcome: ProcessOutcome,
        calls: Mutex<Vec<(String, Vec<String>, Duration)>>,
    }

    impl RecordingRunner {
        fn new(outcome: ProcessOutcome) -> Self {
            Self {
                outcome,
                calls: Mutex::new(Vec::new()),
            }
        }

        fn calls(&self) -> Vec<(String, Vec<String>, Duration)> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl ProcessRunner for RecordingRunner {
        fn run(
            &self,
            binary: &str,
            args: &[String],
            _cwd: &std::path::Path,
            timeout: Duration,
        ) -> ProcessOutcome {
            self.calls
                .lock()
                .unwrap()
                .push((binary.to_owned(), args.to_vec(), timeout));
            self.outcome.clone()
        }
    }

    fn outcome(stdout: &str, stderr: &str, exit_code: Option<i64>) -> ProcessOutcome {
        ProcessOutcome {
            status: if exit_code == Some(0) {
                "completed"
            } else {
                "failed"
            },
            exit_code,
            stdout: stdout.to_owned(),
            stderr: stderr.to_owned(),
            spawn_not_found: false,
        }
    }

    /// Transcritor inerte dos testes puros de `remote_input`/`terminal_exec`.
    struct NoopTranscriber;

    impl LiveTranscriber for NoopTranscriber {
        fn transcribe<'a>(
            &'a self,
            _input: LiveTranscribeInput,
        ) -> Pin<Box<dyn Future<Output = Result<Option<LiveTranscript>, String>> + Send + 'a>>
        {
            Box::pin(async { Ok(None) })
        }

        fn partial<'a>(
            &'a self,
            _audio_base64: String,
            _language: String,
        ) -> Pin<Box<dyn Future<Output = Option<String>> + Send + 'a>> {
            Box::pin(async { None })
        }
    }

    fn test_live_transport() -> LiveTransport {
        LiveTransport::new(
            Arc::new(Mutex::new(
                crate::control_plane::domains::live::LiveState::default(),
            )),
            Arc::new(crate::control_plane::clock::FixedClock::new(
                1_700_000_000_000,
            )),
            Arc::new(crate::control_plane::clock::SequentialIdSource::new(0)),
            Arc::new(NoopTranscriber),
        )
    }

    fn test_runtime(
        host: Arc<dyn HostControl>,
        runner: Arc<dyn ProcessRunner>,
        dir: &std::path::Path,
    ) -> WsRuntime {
        WsRuntime {
            host,
            sandbox_runner: runner,
            sandbox_config: SandboxConfig {
                workspace_root: dir.join("sandbox_workspaces"),
                driver: sandbox::SandboxDriver::LocalConfined,
                docker_image: sandbox::DEFAULT_DOCKER_IMAGE.to_owned(),
                allow_local_fallback: false,
            },
            live: test_live_transport(),
        }
    }

    fn test_session(role: &str) -> WsSession {
        WsSession {
            session_id: "sess-teste".to_owned(),
            username: "ana".to_owned(),
            role: role.to_owned(),
        }
    }

    /// Roda o tratador puro e devolve os eventos JSON já decodificados.
    async fn events(session: &WsSession, message: Value, runtime: &WsRuntime) -> Vec<Value> {
        process_message(session, &message.to_string(), runtime)
            .await
            .into_iter()
            .map(|reply| serde_json::from_str(&reply).expect("evento JSON"))
            .collect()
    }

    #[tokio::test]
    async fn remote_input_nao_admin_e_recusado_sem_tocar_no_host() {
        let dir = tempfile::tempdir().unwrap();
        let host = Arc::new(RecordingHost::default());
        let runner = Arc::new(RecordingRunner::new(outcome("", "", Some(0))));
        let runtime = test_runtime(host.clone(), runner, dir.path());

        let reply = events(
            &test_session("developer"),
            json!({"type": "remote_input", "payload": {"kind": "move", "dx": 10, "dy": 20}}),
            &runtime,
        )
        .await;
        assert_eq!(
            reply,
            vec![json!({
                "type": "remote_error",
                "error": "Permissão administrativa necessária.",
            })]
        );
        assert!(host.calls().is_empty());
    }

    #[tokio::test]
    async fn remote_input_admin_executa_as_acoes_do_host() {
        let dir = tempfile::tempdir().unwrap();
        let host = Arc::new(RecordingHost::default());
        let runner = Arc::new(RecordingRunner::new(outcome("", "", Some(0))));
        let runtime = test_runtime(host.clone(), runner, dir.path());
        let session = test_session("admin");

        let messages = [
            json!({"type": "remote_input", "payload": {"kind": "move", "dx": 999, "dy": -999}}),
            json!({"type": "remote_input", "payload": {"kind": "scroll", "dy": -999}}),
            json!({"type": "remote_input", "payload": {"kind": "click", "button": "right"}}),
            json!({"type": "remote_input", "payload": {"kind": "text", "text": "abc"}}),
            json!({"type": "remote_input", "payload": {"kind": "text", "text": "é".repeat(250)}}),
            // Texto vazio e tipo inválido não executam nada.
            json!({"type": "remote_input", "payload": {"kind": "text", "text": ""}}),
            json!({"type": "remote_input", "payload": {"kind": "desconhecido"}}),
            // Payload nulo é ignorado, como o `msg.payload` falsy do Node.
            json!({"type": "remote_input", "payload": null}),
        ];
        for message in messages {
            assert!(events(&session, message, &runtime).await.is_empty());
        }
        assert_eq!(
            host.calls(),
            vec![
                "move:250,-250".to_owned(),
                "wheel:-600".to_owned(),
                "click:right".to_owned(),
                "text:abc".to_owned(),
                format!("text:{}", "é".repeat(200)),
            ]
        );
    }

    #[tokio::test]
    async fn terminal_exec_nao_admin_e_recusado_sem_executar() {
        let dir = tempfile::tempdir().unwrap();
        let host = Arc::new(RecordingHost::default());
        let runner = Arc::new(RecordingRunner::new(outcome("nao deveria", "", Some(0))));
        let runtime = test_runtime(host, runner.clone(), dir.path());

        let reply = events(
            &test_session("auditor"),
            json!({"type": "terminal_exec", "payload": {"command": "pwd"}}),
            &runtime,
        )
        .await;
        assert_eq!(
            reply,
            vec![json!({
                "type": "terminal_error",
                "error": "Permissão administrativa necessária.",
            })]
        );
        assert!(runner.calls().is_empty());
    }

    #[tokio::test]
    async fn terminal_exec_bloqueado_pela_allowlist_nao_executa() {
        let dir = tempfile::tempdir().unwrap();
        let host = Arc::new(RecordingHost::default());
        let runner = Arc::new(RecordingRunner::new(outcome("", "", Some(0))));
        let runtime = test_runtime(host, runner.clone(), dir.path());

        let reply = events(
            &test_session("admin"),
            json!({"type": "terminal_exec", "payload": {"command": "rm", "args": ["-rf", "x"]}}),
            &runtime,
        )
        .await;
        assert_eq!(reply.len(), 1);
        assert_eq!(reply[0]["type"], "terminal_error");
        assert!(reply[0]["error"].as_str().unwrap().contains("allowlist"));
        assert!(runner.calls().is_empty());
    }

    #[tokio::test]
    async fn terminal_exec_permitido_devolve_saida_redigida_e_exit() {
        let dir = tempfile::tempdir().unwrap();
        let host = Arc::new(RecordingHost::default());
        let runner = Arc::new(RecordingRunner::new(outcome(
            "saida\napi_key=1234567890abcdef",
            "aviso",
            Some(0),
        )));
        let runtime = test_runtime(host, runner.clone(), dir.path());

        let reply = events(
            &test_session("admin"),
            json!({"type": "terminal_exec", "payload": {"command": "pwd", "args": ["-a"]}}),
            &runtime,
        )
        .await;
        assert_eq!(reply.len(), 3);
        assert_eq!(reply[0]["type"], "terminal_stdout");
        let chunk = reply[0]["chunk"].as_str().unwrap();
        assert!(chunk.starts_with("saida\n"), "{chunk}");
        assert!(chunk.contains("[REDACTED]"), "{chunk}");
        assert!(!chunk.contains("1234567890abcdef"), "{chunk}");
        assert_eq!(
            reply[1],
            json!({"type": "terminal_stderr", "chunk": "aviso"})
        );
        assert_eq!(reply[2], json!({"type": "terminal_exit", "code": 0}));

        let calls = runner.calls();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, "pwd");
        assert_eq!(calls[0].1, vec!["-a".to_owned()]);
        // Timeout default do sandbox (6 s): o Node WS não passa timeout.
        assert_eq!(
            calls[0].2,
            Duration::from_millis(sandbox::DEFAULT_TIMEOUT_MS)
        );
    }
}
