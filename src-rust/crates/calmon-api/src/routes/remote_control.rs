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
//! | 8 | `POST /remote/upload` | grava arquivo em `~/Downloads/CalmonReceive/<actor>` + WS | `{ok, filename, size_bytes, path}`; 201/400/429/500 | **migrada sob a flag + ponte de eventos** |
//! | 9 | `GET /remote/screen-peek` | captura de tela (PowerShell) + rate limit | `{ok, mime_type, image_base64}`; 500 | adiada (binário + execução no SO) |
//! | 10 | `POST /remote/slides` | executa PowerShell (`SendKeys`) | `{ok, action}`; 400 | adiada (execução no SO) |
//! | 11 | `POST /remote/wol` | nenhum estado do Node; socket UDP | `{ok, mac}`; 400/500 | **migrada sob a flag `remote-control`** |
//! | 12 | `POST /remote/ring` | só memória (WS `ring_phone`) | `{ok, message}` | adiada (WebSocket) |
//! | 13 | `POST /remote/battery` | só memória (WS `mobile_battery_updated`) | `{ok, level, charging}` | adiada (WebSocket) |
//!
//! ## Fronteira declarada
//!
//! As 10 restantes dependem de ao menos um dos itens do escopo: execução de
//! comandos no SO (PowerShell/entrada/captura de tela), binário em memória
//! (tela em base64) ou estado insubstituível do Node (cache de clipboard em
//! variável privada do router, aprovações em `serverState`). Nenhuma delas
//! grava estado do domínio no SQLite de forma que o Axum possa assumir como
//! dono nesta fase.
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
//! A rota 8 (`upload`) recebe JSON base64 e grava em disco (não no SQLite).
//! O corpo é limitado pelo mesmo parser JSON do Express (2 MB efetivos), o
//! arquivo é escrito com `create_new` no diretório do dono e o evento
//! `mobile_file_received` sai pela ponte com `target.username`. O rate limit
//! de 20/min por sessão roda no Axum quando a rota está migrada.
//!
//! ## Escrita
//!
//! `wol` e `upload` só com `CALMON_RUST_WRITES` contendo `remote-control`:
//! lease → epoch → efeito → libera. `notification` e `upload` exigem a mesma
//! flag (posse do domínio); `notification` não adquire lease (só evento) e
//! `upload` adquire o lease para a gravação em disco. Sem a flag as rotas não
//! existem aqui e o Express atende como hoje.

use std::fs::OpenOptions;
use std::io::Write;
use std::net::UdpSocket;
use std::path::{Path, PathBuf};

use axum::extract::rejection::JsonRejection;
use axum::extract::{Extension, Request, State};
use axum::http::StatusCode;
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use calmon_contracts::DetailCodeError;
use calmon_storage::{js_len, js_slice, js_string, js_trim, js_truthy, StorageError};
use serde_json::{json, Map, Value};

use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, Role, SessionUser,
};
use crate::error::ApiError;
use crate::event_bridge::{RealtimeEvent, RealtimeTarget};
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
        routes = routes
            .route("/api/v1/remote/notification", post(mobile_notification))
            .route("/api/v1/remote/upload", post(remote_upload));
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
    /// Corpo JSON final dos erros do parser de corpo.
    Raw {
        status: StatusCode,
        body: Value,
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
            Self::Raw { status, body } => (status, Json(body)).into_response(),
        }
    }
}

/// Corpo JSON da API: sem Content-Type vira vazio (o Express não parseia);
/// sintaxe/limite viram os envelopes do `payloadErrorHandler`.
fn json_body(body: Result<Json<Value>, JsonRejection>) -> Result<Value, RemoteError> {
    match body {
        Ok(Json(value)) => Ok(value),
        Err(JsonRejection::MissingJsonContentType(_)) => Ok(Value::Null),
        Err(JsonRejection::JsonSyntaxError(_)) | Err(JsonRejection::JsonDataError(_)) => {
            Err(RemoteError::Raw {
                status: StatusCode::BAD_REQUEST,
                body: json!({
                    "error": "Bad Request",
                    "detail": "JSON inválido no corpo da requisição.",
                    "code": "invalid_json",
                    "status": 400,
                }),
            })
        }
        Err(rejection) if rejection.status() == StatusCode::PAYLOAD_TOO_LARGE => {
            Err(RemoteError::Raw {
                status: StatusCode::PAYLOAD_TOO_LARGE,
                body: json!({
                    "error": "Payload Too Large",
                    "detail": "Corpo da requisição excede o limite desta rota.",
                    "code": "payload_too_large",
                    "status": 413,
                }),
            })
        }
        Err(rejection) => Err(RemoteError::Express {
            status: rejection.status(),
            detail: rejection.body_text(),
            code: "api_error",
        }),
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

// ------------------------------------------------------ upload remoto (disco)

/// Teto de `content_base64` aceito pelo handler (10 MB de caracteres).
pub const MAX_REMOTE_BASE64_CHARS: usize = 10 * 1024 * 1024;
/// Limite de `POST /remote/upload` por sessão/janela (`expressRateLimit`).
pub const REMOTE_UPLOAD_LIMIT: u32 = 20;
/// Janela do rate limit em milissegundos.
pub const REMOTE_UPLOAD_WINDOW_MS: u64 = 60_000;

fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

/// Quatro dígitos hex aleatórios (o `crypto.randomBytes(2)` do Express).
pub fn random_hex_4() -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
    hasher.write_u128(now_ms());
    format!("{:04x}", (hasher.finish() & 0xffff) as u16)
}

/// `Buffer.from(raw, 'base64')` do Node: ignora caracteres fora do alfabeto,
/// para em `=` e aceita grupos finais parciais.
pub fn node_base64_decode(raw: &str) -> Vec<u8> {
    let mut sextets: Vec<u8> = Vec::new();
    for byte in raw.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            _ => continue,
        };
        sextets.push(value);
    }
    let mut out = Vec::with_capacity(sextets.len() / 4 * 3);
    for chunk in sextets.chunks(4) {
        match chunk.len() {
            4 => {
                out.push((chunk[0] << 2) | (chunk[1] >> 4));
                out.push((chunk[1] << 4) | (chunk[2] >> 2));
                out.push((chunk[2] << 6) | chunk[3]);
            }
            3 => {
                out.push((chunk[0] << 2) | (chunk[1] >> 4));
                out.push((chunk[1] << 4) | (chunk[2] >> 2));
            }
            2 => out.push((chunk[0] << 2) | (chunk[1] >> 4)),
            _ => {}
        }
    }
    out
}

/// `home` do processo: `os.homedir()` (USERPROFILE → HOMEDRIVE+HOMEPATH no
/// Windows; HOME no restante).
pub fn home_dir() -> Option<PathBuf> {
    let non_empty = |value: Option<std::ffi::OsString>| {
        value.filter(|raw| !raw.is_empty()).map(PathBuf::from)
    };
    if cfg!(windows) {
        non_empty(std::env::var_os("USERPROFILE"))
            .or_else(|| match (std::env::var_os("HOMEDRIVE"), std::env::var_os("HOMEPATH")) {
                (Some(drive), Some(path)) if !drive.is_empty() && !path.is_empty() => {
                    Some(PathBuf::from(drive).join(path))
                }
                _ => None,
            })
            .or_else(|| non_empty(std::env::var_os("HOME")))
    } else {
        non_empty(std::env::var_os("HOME"))
    }
}

/// `String.replace(/[^a-zA-Z0-9._-]/g, '_')` por código de caractere.
pub fn sanitize_component(value: &str) -> String {
    value
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
                ch
            } else {
                '_'
            }
        })
        .collect()
}

/// `path.basename` do Node (Windows separa por `/` e `\`).
pub fn js_basename(text: &str) -> String {
    let cut = text
        .char_indices()
        .filter(|(_, ch)| *ch == '/' || (cfg!(windows) && *ch == '\\'))
        .map(|(index, _)| index)
        .last();
    match cut {
        Some(index) => text[index + 1..].to_owned(),
        None => text.to_owned(),
    }
}

/// `path.extname` (algoritmo do Node).
pub fn js_extname(text: &str) -> String {
    let base = js_basename(text);
    match base.rfind('.') {
        Some(0) | None => String::new(),
        Some(index) => base[index..].to_owned(),
    }
}

/// Arquivo já gravado no disco.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReceivedFile {
    pub filename: String,
    pub size_bytes: usize,
    pub path: PathBuf,
}

/// Grava `bytes` em `<home>/Downloads/CalmonReceive/<actor>` como o Express:
/// nome saneado, renomeio com timestamp + 4 hex se já existir, `wx` (sem
/// sobrescrever) e `mkdir -p` do diretório.
pub fn write_received_file(
    home: &Path,
    actor: &str,
    requested_name: &str,
    bytes: &[u8],
) -> std::io::Result<ReceivedFile> {
    let receive_dir = home.join("Downloads").join("CalmonReceive").join(actor);
    std::fs::create_dir_all(&receive_dir)?;

    let safe_base = sanitize_component(&js_basename(requested_name));
    let extension = js_extname(&safe_base);
    let stem = {
        let sliced = &safe_base[..safe_base.len().saturating_sub(extension.len())];
        if sliced.is_empty() {
            "arquivo".to_owned()
        } else {
            sliced.to_owned()
        }
    };
    let mut filename = safe_base;
    let mut target = receive_dir.join(&filename);
    if target.exists() {
        filename = format!("{stem}_{}_{}{}", now_ms(), random_hex_4(), extension);
        target = receive_dir.join(&filename);
    }
    // Guarda de caminho: o nome final nunca sai do diretório do ator.
    if target.parent() != Some(receive_dir.as_path()) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "nome de arquivo fora do diretório de recebimento",
        ));
    }

    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&target)?;
    file.write_all(bytes)?;
    file.flush()?;
    Ok(ReceivedFile {
        filename,
        size_bytes: bytes.len(),
        path: target,
    })
}

/// 8. `POST /remote/upload`: JSON base64 → arquivo no disco + evento WS.
///
/// O rate limit (20/min por sessão) roda no Axum quando a rota está migrada,
/// com o mesmo bucket/janela do Express. A escrita do arquivo acontece sob o
/// lease do domínio (posse), e o evento `mobile_file_received` sai pela ponte
/// com o mesmo alvo por usuário do `sendRealtimeEventToTarget`.
async fn remote_upload(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), RemoteError> {
    let decision = state.rate_limiter.check(
        "remote/upload",
        &session.session_id,
        REMOTE_UPLOAD_LIMIT,
        REMOTE_UPLOAD_WINDOW_MS,
    );
    if !decision.allowed {
        let seconds = ((decision.retry_after_ms as f64) / 1000.0).ceil() as u64;
        return Err(RemoteError::Express {
            status: StatusCode::TOO_MANY_REQUESTS,
            detail: format!(
                "Limite de requisições atingido em remote/upload. Tente novamente em {seconds}s."
            ),
            code: "rate_limited",
        });
    }

    let body = json_body(body)?;
    let requested_name = match body.get("filename") {
        Some(value) if js_truthy(value) => js_string(value),
        _ => format!("arquivo_{}.bin", now_ms()),
    };
    let raw_base64 = js_trim(&string_or(body.get("content_base64"), "")).to_owned();
    if raw_base64.is_empty() || js_len(&raw_base64) > MAX_REMOTE_BASE64_CHARS {
        return Err(RemoteError::Express {
            status: StatusCode::BAD_REQUEST,
            detail: "Arquivo ausente ou maior que o limite permitido (10 MB base64).".to_owned(),
            code: "api_error",
        });
    }
    let bytes = node_base64_decode(&raw_base64);
    // `String(calmonUser?.username || 'admin')` do Express.
    let raw_actor = if session.username.is_empty() {
        "admin"
    } else {
        session.username.as_str()
    };
    let actor = sanitize_component(raw_actor);
    let home = home_dir().ok_or_else(|| RemoteError::Express {
        status: StatusCode::INTERNAL_SERVER_ERROR,
        detail: "Falha ao salvar arquivo recebido.".to_owned(),
        code: "internal_error",
    })?;

    let requested = requested_name.clone();
    let actor_for_write = actor.clone();
    // `Ok(io::Result<_>)` separa falha do lease (503/409) de falha do disco (500).
    let outcome = run_write(&state, move |_db_path| {
        Ok(write_received_file(
            &home,
            &actor_for_write,
            &requested,
            &bytes,
        ))
    })
    .await?;
    let received = match outcome {
        Ok(received) => received,
        Err(err) => {
            tracing::warn!(error = %err, "falha ao gravar upload remoto");
            return Err(RemoteError::Express {
                status: StatusCode::INTERNAL_SERVER_ERROR,
                detail: "Falha ao salvar arquivo recebido.".to_owned(),
                code: "internal_error",
            });
        }
    };

    if let Some(bridge) = state.event_bridge.clone() {
        let event = RealtimeEvent::targeted(
            "mobile_file_received",
            json!({
                "filename": received.filename,
                "size_bytes": received.size_bytes,
                "path": received.path.to_string_lossy(),
            }),
            RealtimeTarget::user(actor),
        );
        if let Err(err) = bridge.send(&event).await {
            // O arquivo já foi gravado: o evento é best-effort, como no Node.
            tracing::warn!(error = %err, "ponte de eventos indisponível em POST /remote/upload");
        }
    }

    let mut out = Map::new();
    out.insert("ok".to_owned(), Value::Bool(true));
    out.insert("filename".to_owned(), Value::String(received.filename));
    out.insert("size_bytes".to_owned(), Value::from(received.size_bytes));
    out.insert(
        "path".to_owned(),
        Value::String(received.path.to_string_lossy().into_owned()),
    );
    Ok((StatusCode::CREATED, Json(Value::Object(out))))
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
    async fn sem_a_flag_as_escritas_nao_existem_e_as_adiadas_continuam_404() {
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

    #[test]
    fn base64_do_node_ignora_invalidos_e_aceita_grupos_parciais() {
        assert_eq!(super::node_base64_decode("QUJD"), b"ABC");
        assert_eq!(super::node_base64_decode("QQ=="), b"A");
        assert_eq!(super::node_base64_decode("QUI="), b"AB");
        assert_eq!(super::node_base64_decode("QU JD\n"), b"ABC");
        assert_eq!(super::node_base64_decode("@@@"), b"");
        assert_eq!(super::node_base64_decode(""), b"");
    }

    #[test]
    fn nomes_de_arquivo_sao_saneados_e_renomeados_sem_sobrescrever() {
        let home = tempfile::tempdir().unwrap();
        let first = super::write_received_file(
            home.path(),
            "admin",
            r"C:\caminho\relatório final.PDF",
            b"abc",
        )
        .unwrap();
        assert_eq!(first.filename, "relat_rio_final.PDF");
        assert_eq!(first.size_bytes, 3);
        assert_eq!(std::fs::read(&first.path).unwrap(), b"abc");
        assert!(first.path.starts_with(home.path().join("Downloads").join("CalmonReceive").join("admin")));

        let second =
            super::write_received_file(home.path(), "admin", "relatório final.PDF", b"def")
                .unwrap();
        assert_ne!(second.filename, first.filename);
        assert!(second.filename.starts_with("relat_rio_final_"));
        assert!(second.filename.ends_with(".PDF"));
        assert_eq!(std::fs::read(&second.path).unwrap(), b"def");
    }

    #[tokio::test]
    async fn upload_sem_ponte_continua_404_mesmo_com_a_flag() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let response = send(
            state,
            Method::POST,
            "/api/v1/remote/upload",
            &[("x-calmon-session", ADMIN)],
            Some(r#"{"filename":"a.bin","content_base64":"QUJD"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn upload_com_ponte_sem_sessao_401_e_nao_admin_403() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let (port, _captured) = fake_event_endpoint(200).await;
        let state = state
            .with_remote_control_writer(writer)
            .with_event_bridge(bridge_to(port));
        let no_session = send(
            state.clone(),
            Method::POST,
            "/api/v1/remote/upload",
            &[],
            Some("{}"),
        )
        .await;
        assert_eq!(no_session.status, StatusCode::UNAUTHORIZED);
        let forbidden = send(
            state,
            Method::POST,
            "/api/v1/remote/upload",
            &[("x-calmon-session", AUDITOR)],
            Some("{}"),
        )
        .await;
        assert_eq!(forbidden.status, StatusCode::FORBIDDEN);
        assert_eq!(forbidden.json["code"], "forbidden");
    }

    #[tokio::test]
    async fn upload_400_do_handler_e_413_do_parser() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let (port, _captured) = fake_event_endpoint(200).await;
        let state = state
            .with_remote_control_writer(writer)
            .with_event_bridge(bridge_to(port));
        let auth = [("x-calmon-session", ADMIN)];

        let no_content = send(
            state.clone(),
            Method::POST,
            "/api/v1/remote/upload",
            &auth,
            Some(r#"{"filename":"a.bin"}"#),
        )
        .await;
        assert_eq!(no_content.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            no_content.json,
            json!({
                "detail": "Arquivo ausente ou maior que o limite permitido (10 MB base64).",
                "code": "api_error",
            })
        );

        let oversized = format!(r#"{{"content_base64":"{}"}}"#, "A".repeat(3 * 1024 * 1024));
        let too_large = send(
            state,
            Method::POST,
            "/api/v1/remote/upload",
            &auth,
            Some(&oversized),
        )
        .await;
        assert_eq!(too_large.status, StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(
            too_large.json,
            json!({
                "error": "Payload Too Large",
                "detail": "Corpo da requisição excede o limite desta rota.",
                "code": "payload_too_large",
                "status": 413,
            })
        );
    }

    #[tokio::test]
    async fn upload_rate_limit_de_20_por_minuto_por_sessao() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let (port, _captured) = fake_event_endpoint(200).await;
        let state = state
            .with_remote_control_writer(writer)
            .with_event_bridge(bridge_to(port));
        let auth = [("x-calmon-session", ADMIN)];
        for attempt in 0..20 {
            let response = send(
                state.clone(),
                Method::POST,
                "/api/v1/remote/upload",
                &auth,
                Some("{}"),
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "tentativa {attempt}");
        }
        let refused = send(
            state,
            Method::POST,
            "/api/v1/remote/upload",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(refused.status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(refused.json["code"], "rate_limited");
        assert!(refused.json["detail"]
            .as_str()
            .unwrap()
            .starts_with("Limite de requisições atingido em remote/upload."));
    }
}
