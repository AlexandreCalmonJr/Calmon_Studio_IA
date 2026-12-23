//! Domínio `remote-control` (server/routes/remoteControlRouter.ts) — Lote K
//! e reabertura "execução no SO" (ADR-017).
//!
//! ## Enumeração das 13 rotas
//!
//! Todas passam por `router.use('/remote', requireAuth, requireRole('admin'))`
//! no Express (sessão válida + perfil `admin`).
//!
//! | # | Rota | Estado / SQLite / disco | Corpo / resposta | Situação |
//! |---|---|---|---|---|
//! | 1 | `GET /remote/status` | `os.*` + `serverState.pairedDevicesList` + cache de clipboard do router | JSON com 9 campos | **migrada sob a flag + ponte** (host nativo; dispositivos lidos do SQLite; cache no `AppState`) |
//! | 2 | `POST /remote/media` | `keybd_event` | `{ok, action, detail}` | **migrada sob a flag** (Win32 nativo + allowlist) |
//! | 3 | `POST /remote/input` | mouse/teclado | `{ok, kind}` | **migrada sob a flag** (Win32 nativo + limites do Express) |
//! | 4 | `GET /remote/clipboard` | `Get-Clipboard` + cache | `{text, updated_at}` | **migrada sob a flag + ponte** (clipboard nativo) |
//! | 5 | `POST /remote/clipboard` | `Set-Clipboard` + cache + WS `clipboard_sync` | `{ok, updated_at}` | **migrada sob a flag + ponte** (clipboard nativo, limite 16000) |
//! | 6 | `POST /remote/system-action` | allowlist + `app_state_snapshots['approvals']` + `audit_logs` + host + WS + rate limit | `{ok, action, tier, ...}`; 202/400/403/423/429 | **migrada sob a flag** (allowlist, aprovação persistida sob lease e evento pela ponte) |
//! | 7 | `POST /remote/notification` | só memória (WS `mobile_notification`) | `{ok:true}` | **migrada sob a flag + ponte** |
//! | 8 | `POST /remote/upload` | grava arquivo em `~/Downloads/CalmonReceive/<actor>` + WS | `{ok, filename, size_bytes, path}`; 201/400/429/500 | **migrada sob a flag + ponte** |
//! | 9 | `GET /remote/screen-peek` | captura de tela + rate limit | `{ok, mime_type, image_base64}`; 500 | **migrada sob a flag** (script fixo, timeout 6 s) |
//! | 10 | `POST /remote/slides` | `SendKeys` | `{ok, action}`; 400 | **migrada sob a flag** (Win32 nativo + allowlist) |
//! | 11 | `POST /remote/wol` | nenhum estado do Node; socket UDP | `{ok, mac}`; 400/500 | **migrada sob a flag** |
//! | 12 | `POST /remote/ring` | só memória (WS `ring_phone`) | `{ok, message}` | **migrada sob a flag** (evento best-effort) |
//! | 13 | `POST /remote/battery` | só memória (WS `mobile_battery_updated`) | `{ok, level, charging}` | **migrada sob a flag** (evento best-effort) |
//!
//! ## Fronteira declarada
//!
//! `ring`/`battery` não têm estado persistente: o evento sai pelo hub nativo
//! (`CALMON_RUST_WS=1`) ou pela ponte e, sem destino, é descartado como o
//! `broadcastRealtimeEvent` do Node sem clientes (a rota responde igual).
//!
//! ## `POST /remote/system-action`
//!
//! Allowlist idêntica ao Express: `admin_command` responde 403
//! (`{ok:false, detail}`); `lock_screen` e `list_services` são de nível 1 e
//! executam direto no host; `power_sleep`, `restart_service` e `winget_list` são
//! de nível 2 e exigem uma aprovação com `status: "approved"` para a MESMA
//! `action_type`. Sem aprovação válida a rota cria o pedido no formato do Node
//! (`apr_remote_<base36(ms)>_<6 hex>`, `task_id`, `agent_role`,
//! `action_type`, `target`, `reason`, `risk_level`, `status`, `created_at`) e
//! responde 202. A aprovação é consumida (`status: "executed"`) antes da
//! execução, impedindo replay.
//!
//! O Node guarda os pedidos em `serverState.approvals` (memória) e o router
//! nem persiste a criação (`recordApprovalEntry` sem store); no Axum o
//! snapshot durável é `app_state_snapshots['approvals']`
//! ([`calmon_storage::APPROVALS_NAMESPACE`], o mesmo lido por `GET /approvals`
//! e decidido por `POST /approvals/:id/decide`) e a trilha vai para
//! `audit_logs`. Leitura, transição e auditoria acontecem numa única transação
//! `BEGIN IMMEDIATE` sob o lease de `remote-control`; sem lease a rota responde
//! 503 como as demais escritas do domínio. Enquanto Node e Axum rodam juntos,
//! uma aprovação criada aqui não aparece na memória do Express (e vice-versa):
//! é a fronteira declarada do split.
//!
//! O evento `approval_requested` (`{id, action, actor}`) sai pela ponte quando
//! ela existe; sem a ponte o pedido continua registrado e decidível por HTTP.
//! O Kill Switch é lido do header interno `X-Calmon-Kill-Switch` (convenção das
//! rotas migradas; o Express não contém `remote-control` hoje) e responde 423
//! `{detail, code: "kill_switch_active"}`. O rate limit é 15/min por sessão.
//!
//! As ações executam processos FIXOS: scripts PowerShell constantes
//! (`list_services`, `power_sleep`, `restart_service` com o nome já saneado em
//! `[A-Za-z0-9_.-]`) e executáveis com argumentos fixos (`rundll32.exe
//! user32.dll,LockWorkStation` e `winget list --count 15`), com timeout de 6 s
//! e sem shell. Em SO não-Windows elas respondem `ok:false` (mesmas mensagens).
//!
//! As operações no SO rodam por [`crate::platform::HostControl`]: Win32 nativo
//! (`keybd_event`, `mouse_event`, `SendInput`, cursor e clipboard) sem shell
//! genérico nem interpolação de entrada do usuário. `screen-peek` usa o MESMO
//! script PowerShell fixo do Express (sem nenhum valor da requisição) porque o
//! workspace não tem encoder JPEG em Rust; o processo tem timeout de 6 s.
//! Em SO não-Windows as operações respondem o texto do Express
//! ("Controle Win32 disponível apenas no Windows.") preservando os envelopes.
//!
//! O cache de clipboard (`latestClipboardText`/`UpdatedAt`, antes variáveis de
//! MÓDULO do router) vive no `AppState` e é compartilhado por `status` e
//! `clipboard`: as três rotas migram juntas (com a ponte) para não dessincronizar
//! o preview. `paired_devices_count` do status lê a tabela `paired_devices` do
//! SQLite (a mesma que hidrata a lista do Node) em modo somente leitura.
//!
//! ## Escrita
//!
//! Tudo que executa no host só existe no Axum com `CALMON_RUST_WRITES`
//! contendo `remote-control` (posse do domínio, ADR-008). Os POSTs adquirem o
//! lease (`media`, `input`, `slides`, `clipboard`, `wol`, `upload`); em
//! `system-action` o lease cobre só a gravação de aprovação/auditoria (as ações
//! de nível 1 e a execução depois da aprovação rodam fora dele). As leituras
//! (`status`, `clipboard`, `screen-peek`) não. `status`/`clipboard`/`upload`/
//! `notification` também exigem a ponte de eventos; `system-action` só a usa
//! para o evento `approval_requested` quando ela existe. Sem a flag as rotas
//! não existem aqui e o Express atende como hoje.

use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::net::UdpSocket;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::rejection::JsonRejection;
use axum::extract::{Extension, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use calmon_contracts::DetailCodeError;
use calmon_storage::{
    js_len, js_slice, js_string, js_trim, js_truthy, StorageError, StudiosRepository,
    APPROVALS_NAMESPACE,
};
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::auth::{
    csrf_origin_guard, require_password_change_cleared, require_session, Role, SessionUser,
};
use crate::control_plane::clock::base36;
use crate::error::ApiError;
use crate::event_bridge::{RealtimeEvent, RealtimeTarget};
use crate::platform::{HostControl, HostError};
use crate::state::AppState;

/// `requireRole('admin')` do Express: só o perfil `admin` acessa `/remote/*`.
pub const ADMIN_ONLY: &[Role] = &[Role::Admin];

/// MAC inválido: mesmo texto do handler Express.
pub const INVALID_MAC_DETAIL: &str = "MAC Address inválido (esperado AA:BB:CC:DD:EE:FF).";

pub fn router(state: AppState) -> Router<AppState> {
    // As operações do domínio só existem com o escritor habilitado
    // (`CALMON_RUST_WRITES` contendo `remote-control`).
    if state.remote_control_writer.is_none() {
        return Router::new();
    }
    let mut routes = Router::new()
        .route("/api/v1/remote/wol", post(wake_on_lan))
        .route("/api/v1/remote/media", post(remote_media))
        .route("/api/v1/remote/input", post(remote_input))
        .route("/api/v1/remote/slides", post(remote_slides))
        .route("/api/v1/remote/screen-peek", get(screen_peek))
        .route("/api/v1/remote/ring", post(ring_phone))
        .route("/api/v1/remote/battery", post(mobile_battery))
        .route("/api/v1/remote/system-action", post(system_action));
    // `notification`/`upload`/`clipboard`/`status` só existem quando há destino
    // para os eventos: o hub do WebSocket nativo (`CALMON_RUST_WS=1`) ou a
    // ponte para o Express. Sem nenhum dos dois o Express continua atendendo as
    // rotas (a flag sozinha não basta) e o cache de clipboard não é dividido.
    if state.realtime_available() {
        routes = routes
            .route("/api/v1/remote/notification", post(mobile_notification))
            .route("/api/v1/remote/upload", post(remote_upload))
            .route(
                "/api/v1/remote/clipboard",
                get(remote_clipboard_get).post(remote_clipboard_post),
            )
            .route("/api/v1/remote/status", get(remote_status));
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
    match request
        .extensions()
        .get::<SessionUser>()
        .map(|session| session.role)
    {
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
#[derive(Debug)]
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

// ------------------------------------------------ execução no SO (Win32)

/// Allowlist de mídia: o mesmo `MEDIA_VK_MAP` do Express (ação → VK).
pub const MEDIA_VK_MAP: &[(&str, u8)] = &[
    ("play_pause", 0xb3),
    ("next", 0xb0),
    ("previous", 0xb1),
    ("stop", 0xb2),
    ("volume_up", 0xaf),
    ("volume_down", 0xae),
    ("volume_mute", 0xad),
];

/// Allowlist de apresentação: `{F5}`, `{RIGHT}`, `{LEFT}`, `{ESC}`.
pub const SLIDES_VK_MAP: &[(&str, u8)] = &[
    ("start", 0x74), // VK_F5
    ("next", 0x27),  // VK_RIGHT
    ("prev", 0x25),  // VK_LEFT
    ("exit", 0x1b),  // VK_ESCAPE
];

/// Limite de `GET /remote/screen-peek` por sessão/janela (`expressRateLimit`).
pub const SCREEN_PEEK_LIMIT: u32 = 12;
/// Janela do rate limit em milissegundos.
pub const REMOTE_WINDOW_MS: u64 = 60_000;
/// `text` do clipboard é cortado em 16000 unidades UTF-16 (Express).
pub const MAX_CLIPBOARD_UNITS: usize = 16_000;
/// `text` do input é cortado em 200 unidades UTF-16 (Express).
pub const MAX_INPUT_TEXT_UNITS: usize = 200;

pub fn media_vk(action: &str) -> Option<u8> {
    MEDIA_VK_MAP
        .iter()
        .find(|(name, _)| *name == action)
        .map(|(_, vk)| *vk)
}

pub fn slides_vk(action: &str) -> Option<u8> {
    SLIDES_VK_MAP
        .iter()
        .find(|(name, _)| *name == action)
        .map(|(_, vk)| *vk)
}

/// `Number(value)`: número, string numérica (inclusive hex/Infinity), boolean
/// 1/0, null/ausente 0 e o resto NaN.
pub fn js_number(value: Option<&Value>) -> f64 {
    match value {
        Some(Value::Number(number)) => number.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(text)) => parse_js_number(text),
        Some(Value::Bool(flag)) => {
            if *flag {
                1.0
            } else {
                0.0
            }
        }
        Some(Value::Null) | None => 0.0,
        Some(_) => f64::NAN,
    }
}

fn parse_js_number(raw: &str) -> f64 {
    let text = raw.trim();
    if text.is_empty() {
        return 0.0;
    }
    if let Some(hex) = text.strip_prefix("0x").or_else(|| text.strip_prefix("0X")) {
        return u64::from_str_radix(hex, 16)
            .map(|value| value as f64)
            .unwrap_or(f64::NAN);
    }
    match text {
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ => text.parse::<f64>().unwrap_or(f64::NAN),
    }
}

/// `Number(value) || 0` seguido de `Math.round` e do clamp `[min, max]`.
pub fn bounded_int(value: Option<&Value>, min: i64, max: i64) -> i32 {
    let number = js_number(value);
    let number = if number.is_nan() { 0.0 } else { number };
    let rounded = js_round(number);
    let clamped = if rounded < min as f64 {
        min as f64
    } else if rounded > max as f64 {
        max as f64
    } else {
        rounded
    };
    clamped as i32
}

/// `Math.round` do JS: `floor(x + 0.5)` (metade para +∞, não para longe do 0).
pub fn js_round(value: f64) -> f64 {
    if value.is_finite() {
        (value + 0.5).floor()
    } else {
        value
    }
}

/// Executa uma operação no SO fora do runtime assíncrono (o processo de captura
/// de tela e as chamadas Win32 podem bloquear).
async fn run_host<T, F>(state: &AppState, op: F) -> Result<Result<T, HostError>, RemoteError>
where
    T: Send + 'static,
    F: FnOnce(&dyn HostControl) -> Result<T, HostError> + Send + 'static,
{
    let host = state.host.clone();
    let result = tokio::task::spawn_blocking(move || op(host.as_ref()))
        .await
        .map_err(|err| ApiError::internal(format!("Tarefa de execução no SO falhou: {err}")))?;
    Ok(result)
}

/// 2. `POST /remote/media`: allowlist → tecla de mídia.
async fn remote_media(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, RemoteError> {
    let body = body_value(body);
    let action = js_trim(&string_or(body.get("action"), "")).to_owned();
    let Some(vk) = media_vk(&action) else {
        return Err(RemoteError::Express {
            status: StatusCode::BAD_REQUEST,
            detail: "Ação de mídia inválida.".to_owned(),
            code: "api_error",
        });
    };
    let host = state.host.clone();
    let outcome = run_write(&state, move |_db_path| Ok(host.media_key(vk))).await?;
    let (ok, detail) = match outcome {
        Ok(()) => (true, "Comando de mídia enviado.".to_owned()),
        Err(err) => (false, err.to_string()),
    };
    Ok(Json(
        json!({ "ok": ok, "action": action, "detail": detail }),
    ))
}

/// 3. `POST /remote/input`: mesmos limites/allowlist do `executeRemoteInput`.
async fn remote_input(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, RemoteError> {
    let body = body_value(body);
    let kind = string_or(body.get("kind"), "move");
    if !matches!(kind.as_str(), "move" | "scroll" | "click" | "text") {
        return Err(RemoteError::Express {
            status: StatusCode::BAD_REQUEST,
            detail: "Tipo de entrada inválido.".to_owned(),
            code: "api_error",
        });
    }
    if kind == "text" && js_trim(&string_or(body.get("text"), "")).is_empty() {
        return Err(RemoteError::Express {
            status: StatusCode::BAD_REQUEST,
            detail: "Texto vazio.".to_owned(),
            code: "api_error",
        });
    }

    // `Math.max(-250, Math.min(250, Math.round(Number(dx) || 0)))`.
    let dx = bounded_int(body.get("dx"), -250, 250);
    let dy = bounded_int(body.get("dy"), -250, 250);
    // Roda do mouse: `Math.max(-600, Math.min(600, Math.round(Number(dy) || 0)))`.
    let wheel = bounded_int(body.get("dy"), -600, 600);
    // `String(payload.button || 'left') === 'right'`.
    let right = string_or(body.get("button"), "left") == "right";
    // `String(payload.text || '').slice(0, 200)` em unidades UTF-16.
    let text = js_slice(&string_or(body.get("text"), ""), MAX_INPUT_TEXT_UNITS);

    let text_is_empty = text.is_empty();
    let host = state.host.clone();
    let kind_for_task = kind.clone();
    let outcome = run_write(&state, move |_db_path| {
        let result = match kind_for_task.as_str() {
            "move" => host.mouse_move(dx, dy),
            "scroll" => host.mouse_wheel(wheel),
            "click" => host.mouse_click(right),
            "text" if text.is_empty() => Ok(()),
            "text" => host.send_text(&text),
            _ => Ok(()),
        };
        Ok(result)
    })
    .await?;
    let ok = outcome.is_ok() && !(kind == "text" && text_is_empty);
    Ok(Json(json!({ "ok": ok, "kind": kind })))
}

/// 10. `POST /remote/slides`: allowlist → tecla fixa.
async fn remote_slides(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, RemoteError> {
    let body = body_value(body);
    let action = js_trim(&string_or(body.get("action"), "")).to_owned();
    let Some(vk) = slides_vk(&action) else {
        return Err(RemoteError::Express {
            status: StatusCode::BAD_REQUEST,
            detail: "Ação de apresentação inválida.".to_owned(),
            code: "api_error",
        });
    };
    let host = state.host.clone();
    let outcome = run_write(&state, move |_db_path| Ok(host.send_keys(vk))).await?;
    Ok(Json(json!({ "ok": outcome.is_ok(), "action": action })))
}

/// 9. `GET /remote/screen-peek`: captura de tela em JPEG/base64.
async fn screen_peek(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, RemoteError> {
    let decision = state.rate_limiter.check(
        "remote/screen-peek",
        &session.session_id,
        SCREEN_PEEK_LIMIT,
        REMOTE_WINDOW_MS,
    );
    if !decision.allowed {
        let seconds = ((decision.retry_after_ms as f64) / 1000.0).ceil() as u64;
        return Err(RemoteError::Express {
            status: StatusCode::TOO_MANY_REQUESTS,
            detail: format!(
                "Limite de requisições atingido em remote/screen-peek. Tente novamente em {seconds}s."
            ),
            code: "rate_limited",
        });
    }
    let capture = run_host(&state, |host| host.screen_jpeg_base64()).await?;
    match capture {
        Ok(image) if !image.is_empty() => Ok(Json(json!({
            "ok": true,
            "mime_type": "image/jpeg",
            "image_base64": image,
        }))),
        Ok(_) => Err(RemoteError::Express {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            detail: "Falha ao capturar tela do PC.".to_owned(),
            code: "internal_error",
        }),
        Err(err) => Err(RemoteError::Express {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            detail: err.to_string(),
            code: "internal_error",
        }),
    }
}

/// 4. `GET /remote/clipboard`: lê o SO e atualiza o cache (só se não vazio).
async fn remote_clipboard_get(State(state): State<AppState>) -> Result<Json<Value>, RemoteError> {
    let read = run_host(&state, |host| host.clipboard_read()).await?;
    if let Ok(text) = read {
        let text = text.trim().to_owned();
        if !text.is_empty() {
            let mut cache = state
                .remote_clipboard
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            cache.text = text;
            cache.updated_at = Some(crate::routes::auth::now_iso());
        }
    }
    let cache = state
        .remote_clipboard
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    Ok(Json(
        json!({ "text": cache.text, "updated_at": cache.updated_at }),
    ))
}

/// 5. `POST /remote/clipboard`: grava no SO, atualiza o cache e emite
/// `clipboard_sync` pela ponte (o alvo mantém `sessionId`/`username`).
async fn remote_clipboard_post(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, RemoteError> {
    let body = body_value(body);
    let text = js_slice(&string_or(body.get("text"), ""), MAX_CLIPBOARD_UNITS);
    let target_session_id = body
        .get("target_session_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned);
    let updated_at = crate::routes::auth::now_iso();
    {
        let mut cache = state
            .remote_clipboard
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        cache.text = text.clone();
        cache.updated_at = Some(updated_at.clone());
    }
    let host = state.host.clone();
    let text_for_write = text.clone();
    // O Express aguarda a execução e ignora o resultado dela.
    let _ = run_write(&state, move |_db_path| {
        Ok(host.clipboard_write(&text_for_write))
    })
    .await?;
    if state.realtime_available() {
        let event = RealtimeEvent::targeted(
            "clipboard_sync",
            json!({ "text": text, "updated_at": updated_at }),
            RealtimeTarget {
                session_id: target_session_id,
                username: Some(session.username),
            },
        );
        if let Err(err) = state.emit_realtime(event).await {
            tracing::warn!(error = %err, "destino de eventos indisponível em POST /remote/clipboard");
        }
    }
    Ok(Json(json!({ "ok": true, "updated_at": updated_at })))
}

/// 1. `GET /remote/status`: host nativo, dispositivos pareados do SQLite e
/// preview do cache de clipboard.
async fn remote_status(State(state): State<AppState>) -> Result<Json<Value>, RemoteError> {
    let paired_devices_count = count_paired_devices(&state).await;
    let cache = state
        .remote_clipboard
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    let host = &state.host;
    Ok(Json(json!({
        "online": true,
        "hostname": host.hostname(),
        "platform": host.platform(),
        "arch": host.arch(),
        "uptime_seconds": host.uptime_seconds(),
        "paired_devices_count": paired_devices_count,
        "clipboard_preview": js_slice(&cache.text, 120),
        "clipboard_updated_at": cache.updated_at,
        "capabilities": ["touchpad", "keyboard", "media", "clipboard", "admin_actions"],
    })))
}

/// `serverState.pairedDevicesList.length` sem duplicar a lista em memória: a
/// tabela `paired_devices` é a fonte durável hidratada pelo Node (só leitura).
async fn count_paired_devices(state: &AppState) -> i64 {
    let Some(storage) = state.storage.as_ref() else {
        return 0;
    };
    match storage
        .fetch_optional(
            "SELECT COUNT(*) AS total FROM paired_devices WHERE revoked_at IS NULL",
            &[],
        )
        .await
    {
        Ok(Some(row)) => row.get::<i64, _>("total"),
        _ => 0,
    }
}

// ---------------------------------------------- ação de sistema (allowlist)

/// Teto do snapshot de aprovações (`MAX_MEMORY_APPROVALS` do Node).
pub const MAX_REMOTE_APPROVALS: usize = 500;
/// Limite de `POST /remote/system-action` por sessão/janela.
pub const SYSTEM_ACTION_LIMIT: u32 = 15;
/// Janela do rate limit em milissegundos.
pub const SYSTEM_ACTION_WINDOW_MS: u64 = 60_000;
/// Timeout de cada processo de controle (o `execFile` do Express usa 6000 ms).
pub const SYSTEM_PROCESS_TIMEOUT: Duration = Duration::from_secs(6);
/// Ações de nível 1: executam direto no host, sem aprovação.
pub const TIER1_ACTIONS: &[&str] = &["lock_screen", "list_services"];
/// Ações de nível 2: exigem aprovação aprovada e consumida.
pub const TIER2_ACTIONS: &[&str] = &["power_sleep", "restart_service", "winget_list"];
/// Ação administrativa livre: recusada por segurança (texto do Express).
pub const ADMIN_COMMAND_DETAIL: &str =
    "Execução de comando administrativo livre desativada por segurança. Utilize apenas ações permitidas.";
/// Ação fora da allowlist (texto do Express).
pub const UNSUPPORTED_ACTION_DETAIL: &str = "Ação de sistema não suportada.";
/// `service_name` vazio depois do saneamento (texto do Express).
pub const INVALID_SERVICE_DETAIL: &str = "Informe service_name válido.";
/// Detalhe de sucesso do `restart_service` (`out.error || 'Serviço reiniciado.'`).
pub const SERVICE_RESTARTED_DETAIL: &str = "Serviço reiniciado.";
/// Rótulo da contenção pelo Kill Switch (convenção das rotas migradas).
pub const KILL_SWITCH_LABEL: &str = "execução de ação de sistema remota";
/// Script FIXO de listagem de serviços: idêntico ao do Express.
pub const LIST_SERVICES_SCRIPT: &str =
    "Get-Service | Select-Object -First 25 Name, DisplayName, Status | ConvertTo-Json";
/// Script FIXO de suspensão: idêntico ao do Express.
pub const POWER_SLEEP_SCRIPT: &str = "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState(\"Suspend\", $false, $false)";
/// `out.stderr` vazio no Node vira esta mensagem genérica do `execFile`.
pub const GENERIC_PROCESS_ERROR: &str = "Falha ao executar comando de controle.";
/// Timeout do `execFile` do Express.
pub const PROCESS_TIMEOUT_ERROR: &str = "Tempo limite ao executar comando de controle.";

/// Executor das ações de sistema do host.
///
/// O [`HostControl`] de [`crate::platform`] cobre entrada/clipboard/captura; as
/// ações administrativas do Express precisam de processos fixos (PowerShell
/// sem interpolação arbitrária ou executáveis com argumentos fixos), então o
/// executor fica aqui atrás de um trait que os testes substituem por um dublê.
pub trait SystemActionRunner: std::fmt::Debug + Send + Sync {
    /// Bloqueia a estação de trabalho (`rundll32 user32.dll,LockWorkStation`).
    fn lock_screen(&self) -> Result<(), HostError>;
    /// Lista os 25 primeiros serviços em JSON (`Get-Service | ConvertTo-Json`).
    fn list_services(&self) -> Result<String, HostError>;
    /// Suspende a máquina (`SetSuspendState("Suspend", ...)`).
    fn power_sleep(&self) -> Result<(), HostError>;
    /// Lista pacotes instalados (`winget list --count 15`).
    fn winget_list(&self) -> Result<String, HostError>;
    /// Reinicia um serviço já saneado (`Restart-Service -Name '<svc>' -Force`).
    fn restart_service(&self, service: &str) -> Result<String, HostError>;
}

/// Executor real: processos fixos no Windows, `Unsupported` no restante (a
/// mesma mensagem do Express).
#[derive(Debug, Default)]
pub struct NativeSystemActions;

impl SystemActionRunner for NativeSystemActions {
    fn lock_screen(&self) -> Result<(), HostError> {
        run_fixed_process("rundll32.exe", &["user32.dll,LockWorkStation"]).map(|_| ())
    }

    fn list_services(&self) -> Result<String, HostError> {
        run_powershell_script(LIST_SERVICES_SCRIPT)
    }

    fn power_sleep(&self) -> Result<(), HostError> {
        run_powershell_script(POWER_SLEEP_SCRIPT).map(|_| ())
    }

    fn winget_list(&self) -> Result<String, HostError> {
        run_fixed_process("winget", &["list", "--count", "15"])
    }

    fn restart_service(&self, service: &str) -> Result<String, HostError> {
        if !is_safe_service_name(service) {
            return Err(HostError::Failed(INVALID_SERVICE_DETAIL.to_owned()));
        }
        // O nome só chega aqui com `[A-Za-z0-9_.-]`: nada de citação arbitrária.
        run_powershell_script(&format!("Restart-Service -Name '{service}' -Force"))
    }
}

/// Executa um processo com argumentos FIXOS e timeout, devolvendo o stdout
/// aparado como o `execFile` do Express.
fn run_fixed_process(program: &str, args: &[&str]) -> Result<String, HostError> {
    if !cfg!(windows) {
        return Err(HostError::Unsupported);
    }
    let mut command = Command::new(program);
    command.args(args);
    run_process_with_timeout(command)
}

/// Executa um script PowerShell FIXO (sem entrada do usuário interpolada).
fn run_powershell_script(script: &str) -> Result<String, HostError> {
    if !cfg!(windows) {
        return Err(HostError::Unsupported);
    }
    let mut command = Command::new("powershell");
    command.args(["-NoProfile", "-NonInteractive", "-Command", script]);
    run_process_with_timeout(command)
}

/// `spawn` + espera com timeout: mata o processo e responde o mesmo erro do
/// `execFile` quando ele estoura os 6 s.
fn run_process_with_timeout(mut command: Command) -> Result<String, HostError> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|err| HostError::Failed(format!("{GENERIC_PROCESS_ERROR} {err}")))?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                let mut stdout = String::new();
                let mut stderr = String::new();
                if let Some(mut out) = child.stdout.take() {
                    let _ = out.read_to_string(&mut stdout);
                }
                if let Some(mut err) = child.stderr.take() {
                    let _ = err.read_to_string(&mut stderr);
                }
                let status = child
                    .wait()
                    .map_err(|err| HostError::Failed(format!("{GENERIC_PROCESS_ERROR} {err}")))?;
                if !status.success() {
                    let message = stderr.trim();
                    return Err(HostError::Failed(if message.is_empty() {
                        GENERIC_PROCESS_ERROR.to_owned()
                    } else {
                        message.to_owned()
                    }));
                }
                return Ok(stdout.trim().to_owned());
            }
            Ok(None) if started.elapsed() >= SYSTEM_PROCESS_TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(HostError::Failed(PROCESS_TIMEOUT_ERROR.to_owned()));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(25)),
            Err(err) => {
                let _ = child.kill();
                return Err(HostError::Failed(format!("{GENERIC_PROCESS_ERROR} {err}")));
            }
        }
    }
}

/// `String(service_name || '').replace(/[^a-zA-Z0-9_.-]/g, '')`.
pub fn sanitize_service_name(raw: &str) -> String {
    raw.chars().filter(|ch| is_safe_service_char(*ch)).collect()
}

fn is_safe_service_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || matches!(ch, '_' | '.' | '-')
}

/// Nome já saneado e não vazio (nenhum metacaractere chega ao PowerShell).
fn is_safe_service_name(service: &str) -> bool {
    !service.is_empty() && service.chars().all(is_safe_service_char)
}

/// `crypto.randomBytes(bytes).toString('hex')`.
pub fn random_hex(bytes: usize) -> String {
    let mut buffer = vec![0_u8; bytes];
    let _ = getrandom::getrandom(&mut buffer);
    buffer.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Pedido de aprovação no formato do `recordApprovalEntry` do Express.
pub fn new_approval_entry(
    action: &str,
    actor: &str,
    target: &str,
    created_at: &str,
    epoch_ms: u128,
) -> Value {
    json!({
        "id": format!("apr_remote_{}_{}", base36(epoch_ms), random_hex(3)),
        "task_id": format!("remote_{action}"),
        "agent_role": "system_admin",
        "action_type": action,
        "target": target,
        "reason": format!("Solicitação remota de {actor}: {action}"),
        "risk_level": "high",
        "status": "pending",
        "created_at": created_at,
    })
}

/// Resultado da passagem pelo snapshot de aprovações.
#[derive(Debug, Clone, PartialEq, Eq)]
enum ApprovalStep {
    /// Pedido criado (202).
    Pending { approval_id: String },
    /// Aprovação aprovada encontrada e consumida (executa a ação).
    Approved { approval_id: String },
}

/// Executa uma ação de host fora do runtime assíncrono.
async fn execute_system<T, F>(
    runner: Arc<dyn SystemActionRunner>,
    op: F,
) -> Result<Result<T, HostError>, RemoteError>
where
    T: Send + 'static,
    F: FnOnce(&dyn SystemActionRunner) -> Result<T, HostError> + Send + 'static,
{
    tokio::task::spawn_blocking(move || op(runner.as_ref()))
        .await
        .map_err(|err| {
            ApiError::internal(format!("Tarefa de ação de sistema falhou: {err}")).into()
        })
}

/// 6. `POST /remote/system-action`.
async fn system_action(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
) -> Result<(StatusCode, Json<Value>), RemoteError> {
    perform_system_action(
        &state,
        &session,
        &headers,
        body,
        Arc::new(NativeSystemActions),
    )
    .await
}

/// Núcleo testável do handler: o executor de processos é injetado.
async fn perform_system_action(
    state: &AppState,
    session: &SessionUser,
    headers: &HeaderMap,
    body: Result<Json<Value>, JsonRejection>,
    runner: Arc<dyn SystemActionRunner>,
) -> Result<(StatusCode, Json<Value>), RemoteError> {
    let decision = state.rate_limiter.check(
        "remote/system-action",
        &session.session_id,
        SYSTEM_ACTION_LIMIT,
        SYSTEM_ACTION_WINDOW_MS,
    );
    if !decision.allowed {
        let seconds = ((decision.retry_after_ms as f64) / 1000.0).ceil() as u64;
        return Err(RemoteError::Express {
            status: StatusCode::TOO_MANY_REQUESTS,
            detail: format!(
                "Limite de requisições atingido em remote/system-action. Tente novamente em {seconds}s."
            ),
            code: "rate_limited",
        });
    }

    // Contenção: o estado do Kill Switch vive no Express e chega pelo header
    // interno (mesma convenção de `chat`/`workspace`).
    let killed = crate::routes::chat::kill_switch(headers).map_err(|_| RemoteError::Express {
        status: StatusCode::BAD_REQUEST,
        detail: "Header X-Calmon-Kill-Switch deve ser \"1\" ou \"0\".".to_owned(),
        code: "invalid_kill_switch_header",
    })?;
    if killed {
        return Err(RemoteError::Express {
            status: StatusCode::LOCKED,
            detail: format!("Kill Switch Global ativo: {KILL_SWITCH_LABEL} está contida."),
            code: "kill_switch_active",
        });
    }

    let body = json_body(body)?;
    let action = js_trim(&string_or(body.get("action"), "")).to_owned();
    // `typeof req.body?.approval_id === 'string' ? ...trim() : ''`.
    let approval_id_from_body = body
        .get("approval_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_owned();
    // `user?.username || 'admin'`.
    let actor = if session.username.is_empty() {
        "admin".to_owned()
    } else {
        session.username.clone()
    };

    if action == "admin_command" {
        return Ok((
            StatusCode::FORBIDDEN,
            Json(json!({ "ok": false, "detail": ADMIN_COMMAND_DETAIL })),
        ));
    }

    if action == "lock_screen" {
        let outcome = execute_system(runner, |runner| runner.lock_screen()).await?;
        return Ok((
            StatusCode::OK,
            Json(json!({ "ok": outcome.is_ok(), "action": action, "tier": 1 })),
        ));
    }

    if action == "list_services" {
        let outcome = execute_system(runner, |runner| runner.list_services()).await?;
        let ok = outcome.is_ok();
        // `out.stdout ? JSON.parse(out.stdout) : []` com try/catch → `[]`.
        let services = match &outcome {
            Ok(stdout) if !stdout.is_empty() => {
                serde_json::from_str(stdout).unwrap_or_else(|_| Value::Array(Vec::new()))
            }
            _ => Value::Array(Vec::new()),
        };
        return Ok((
            StatusCode::OK,
            Json(json!({ "ok": ok, "action": action, "tier": 1, "services": services })),
        ));
    }

    if TIER2_ACTIONS.contains(&action.as_str()) {
        let now_iso = crate::routes::auth::now_iso();
        let epoch_ms = now_ms();
        let target = state.host.hostname();
        let action_for_write = action.clone();
        let actor_for_write = actor.clone();
        let approval_for_write = approval_id_from_body.clone();
        // `user?.role === 'admin'` do Express (o middleware já garante no HTTP).
        let can_use_approval = session.role == Role::Admin;

        // Leitura + transição + auditoria numa transação sob o lease do domínio.
        let step = run_write(state, move |db_path| {
            let repo = StudiosRepository::writable(db_path)?;
            let conn = repo.connection();
            conn.execute_batch("BEGIN IMMEDIATE")?;
            let outcome = (|| -> Result<ApprovalStep, StorageError> {
                let mut approvals = match repo.load_snapshot(APPROVALS_NAMESPACE)? {
                    Some(Value::Array(items)) => items,
                    _ => Vec::new(),
                };
                let approved_index = if can_use_approval && !approval_for_write.is_empty() {
                    approvals.iter().position(|entry| {
                        entry.get("id").and_then(Value::as_str) == Some(approval_for_write.as_str())
                            && entry.get("action_type").and_then(Value::as_str)
                                == Some(action_for_write.as_str())
                            && entry.get("status").and_then(Value::as_str) == Some("approved")
                    })
                } else {
                    None
                };
                if let Some(index) = approved_index {
                    // Consome a aprovação para impedir replay.
                    if let Some(object) = approvals[index].as_object_mut() {
                        object.insert("status".to_owned(), Value::String("executed".to_owned()));
                    }
                    repo.save_snapshot(APPROVALS_NAMESPACE, &Value::Array(approvals), &now_iso)?;
                    let audit_id = format!("aud_{}_{}", base36(epoch_ms), random_hex(8));
                    conn.execute(
                        "INSERT INTO audit_logs (id, action, actor, resource, detail, created_at) \
                         VALUES (?, ?, ?, ?, ?, ?)",
                        (
                            audit_id.as_str(),
                            format!("remote.admin.{action_for_write}"),
                            actor_for_write.as_str(),
                            target.as_str(),
                            format!(
                                "Executado por {actor_for_write} via aprovação {approval_for_write}"
                            ),
                            now_iso.as_str(),
                        ),
                    )?;
                    return Ok(ApprovalStep::Approved {
                        approval_id: approval_for_write,
                    });
                }
                let entry = new_approval_entry(
                    &action_for_write,
                    &actor_for_write,
                    &target,
                    &now_iso,
                    epoch_ms,
                );
                let approval_id = entry
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned();
                approvals.insert(0, entry);
                approvals.truncate(MAX_REMOTE_APPROVALS);
                repo.save_snapshot(APPROVALS_NAMESPACE, &Value::Array(approvals), &now_iso)?;
                Ok(ApprovalStep::Pending { approval_id })
            })();
            match outcome {
                Ok(step) => {
                    conn.execute_batch("COMMIT")?;
                    Ok(step)
                }
                Err(err) => {
                    let _ = conn.execute_batch("ROLLBACK");
                    Err(err)
                }
            }
        })
        .await?;

        match step {
            ApprovalStep::Pending { approval_id } => {
                if state.realtime_available() {
                    let event = RealtimeEvent::broadcast(
                        "approval_requested",
                        json!({ "id": approval_id.clone(), "action": action, "actor": actor }),
                    );
                    if let Err(err) = state.emit_realtime(event).await {
                        tracing::warn!(
                            error = %err,
                            "destino de eventos indisponível em POST /remote/system-action"
                        );
                    }
                } else {
                    tracing::debug!(
                        "sem destino de eventos: approval_requested não emitido em POST /remote/system-action"
                    );
                }
                return Ok((
                    StatusCode::ACCEPTED,
                    Json(json!({
                        "ok": false,
                        "requires_approval": true,
                        "approval_id": approval_id,
                        "tier": 2,
                        "detail": "Ação administrativa aguardando aprovação explícita no servidor.",
                    })),
                ));
            }
            ApprovalStep::Approved { .. } => {}
        }

        return match action.as_str() {
            "power_sleep" => {
                let outcome = execute_system(runner, |runner| runner.power_sleep()).await?;
                Ok((
                    StatusCode::OK,
                    Json(json!({ "ok": outcome.is_ok(), "action": action, "tier": 2 })),
                ))
            }
            "winget_list" => {
                let outcome = execute_system(runner, |runner| runner.winget_list()).await?;
                let (ok, output) = match outcome {
                    // `out.stdout.slice(0, 4000)` em unidades UTF-16.
                    Ok(stdout) => (true, js_slice(&stdout, 4_000)),
                    Err(_) => (false, String::new()),
                };
                Ok((
                    StatusCode::OK,
                    Json(json!({ "ok": ok, "action": action, "tier": 2, "output": output })),
                ))
            }
            "restart_service" => {
                let service = sanitize_service_name(&string_or(body.get("service_name"), ""));
                if service.is_empty() {
                    return Err(RemoteError::Express {
                        status: StatusCode::BAD_REQUEST,
                        detail: INVALID_SERVICE_DETAIL.to_owned(),
                        code: "api_error",
                    });
                }
                let service_for_task = service.clone();
                let outcome = execute_system(runner, move |runner| {
                    runner.restart_service(&service_for_task)
                })
                .await?;
                let (ok, detail) = match outcome {
                    Ok(_) => (true, SERVICE_RESTARTED_DETAIL.to_owned()),
                    Err(err) => (false, err.to_string()),
                };
                Ok((
                    StatusCode::OK,
                    Json(json!({
                        "ok": ok,
                        "action": action,
                        "service": service,
                        "tier": 2,
                        "detail": detail,
                    })),
                ))
            }
            _ => Err(RemoteError::Express {
                status: StatusCode::BAD_REQUEST,
                detail: UNSUPPORTED_ACTION_DETAIL.to_owned(),
                code: "api_error",
            }),
        };
    }

    Err(RemoteError::Express {
        status: StatusCode::BAD_REQUEST,
        detail: UNSUPPORTED_ACTION_DETAIL.to_owned(),
        code: "api_error",
    })
}

/// 7. `POST /remote/notification` (flag do domínio + destino de eventos).
///
/// Mesmo corpo observável do Express: `title` (120), `body` (500) e
/// `app_name` (60) são `String(...).slice(...)` em unidades UTF-16 e o evento
/// `mobile_notification` carrega `received_at` ISO. O envio vai ao hub local
/// com `CALMON_RUST_WS=1` ou à ponte do Express; uma falha vira 502 (nunca 200
/// sem o evento).
async fn mobile_notification(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, RemoteError> {
    let body = body_value(body);
    let title = js_slice(&string_or(body.get("title"), "Notificação Mobile"), 120);
    let message = js_slice(&string_or(body.get("body"), ""), 500);
    let app_name = js_slice(&string_or(body.get("app_name"), "Android"), 60);
    if !state.realtime_available() {
        return Err(
            ApiError::service_unavailable("Ponte de eventos não configurada no Axum.").into(),
        );
    }
    let event = RealtimeEvent::broadcast(
        "mobile_notification",
        json!({
            "title": title,
            "body": message,
            "app_name": app_name,
            "received_at": crate::routes::auth::now_iso(),
        }),
    );
    state.emit_realtime(event).await.map_err(|err| {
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

/// 12. `POST /remote/ring`: sem estado persistente, só o evento `ring_phone`.
///
/// O `broadcastRealtimeEvent` do Node nunca falha sem clientes; aqui o evento
/// é best-effort (hub nativo ou ponte) e a resposta é sempre a mesma.
async fn ring_phone(State(state): State<AppState>) -> Result<Json<Value>, RemoteError> {
    let event = RealtimeEvent::broadcast(
        "ring_phone",
        json!({ "triggered_at": crate::routes::auth::now_iso() }),
    );
    if let Err(err) = state.emit_realtime(event).await {
        tracing::warn!(error = %err, "destino de eventos indisponível em POST /remote/ring");
    }
    Ok(Json(
        json!({ "ok": true, "message": "Sinal enviado para tocar o celular." }),
    ))
}

/// 13. `POST /remote/battery`: `level` é `Number(...)||0` arredondado e
/// limitado a 0–100; `charging` é a truthiness do JS.
async fn mobile_battery(
    State(state): State<AppState>,
    body: Option<Json<Value>>,
) -> Result<Json<Value>, RemoteError> {
    let body = body_value(body);
    let level = bounded_int(body.get("level"), 0, 100);
    let charging = body.get("charging").map(js_truthy).unwrap_or(false);
    let event = RealtimeEvent::broadcast(
        "mobile_battery_updated",
        json!({
            "level": level,
            "charging": charging,
            "updated_at": crate::routes::auth::now_iso(),
        }),
    );
    if let Err(err) = state.emit_realtime(event).await {
        tracing::warn!(error = %err, "destino de eventos indisponível em POST /remote/battery");
    }
    Ok(Json(
        json!({ "ok": true, "level": level, "charging": charging }),
    ))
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
    let non_empty =
        |value: Option<std::ffi::OsString>| value.filter(|raw| !raw.is_empty()).map(PathBuf::from);
    if cfg!(windows) {
        non_empty(std::env::var_os("USERPROFILE"))
            .or_else(
                || match (std::env::var_os("HOMEDRIVE"), std::env::var_os("HOMEPATH")) {
                    (Some(drive), Some(path)) if !drive.is_empty() && !path.is_empty() => {
                        Some(PathBuf::from(drive).join(path))
                    }
                    _ => None,
                },
            )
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

    if state.realtime_available() {
        let event = RealtimeEvent::targeted(
            "mobile_file_received",
            json!({
                "filename": received.filename,
                "size_bytes": received.size_bytes,
                "path": received.path.to_string_lossy(),
            }),
            RealtimeTarget::user(actor),
        );
        if let Err(err) = state.emit_realtime(event).await {
            // O arquivo já foi gravado: o evento é best-effort, como no Node.
            tracing::warn!(error = %err, "destino de eventos indisponível em POST /remote/upload");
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
    use axum::http::{header, HeaderMap, Method, Request, StatusCode};
    use axum::response::IntoResponse;
    use axum::Json;
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use sqlx::Row;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tower::ServiceExt;

    use calmon_storage::js_len;

    use super::{perform_system_action, SystemActionRunner, MAX_CLIPBOARD_UNITS};
    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::event_bridge::{EventBridge, InternalToken};
    use crate::platform::{HostControl, HostError, UNSUPPORTED_DETAIL};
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
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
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
    const RING: &str = "/api/v1/remote/ring";
    const BATTERY: &str = "/api/v1/remote/battery";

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
        assert!(
            head.contains("x-calmon-internal-token: unit-token"),
            "{head}"
        );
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
    async fn notification_admin_entrega_no_hub_nativo_sem_ponte() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let state = state
            .with_remote_control_writer(writer)
            .with_native_ws(true);
        state.realtime.register(Some("admin".into()), None, tx);

        let response = send(
            state,
            Method::POST,
            NOTIFICATION,
            &[("x-calmon-session", ADMIN)],
            Some(r#"{"title":"Nativa","body":"hub"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{:?}", response.json);
        assert_eq!(response.json, json!({"ok": true}));

        let frame: Value =
            serde_json::from_str(&rx.try_recv().expect("evento entregue no hub")).unwrap();
        assert_eq!(frame["type"], "mobile_notification");
        assert_eq!(frame["payload"]["title"], "Nativa");
        assert_eq!(frame["payload"]["body"], "hub");
        assert!(frame.get("target").is_none());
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

    #[tokio::test]
    async fn ring_e_battery_entregam_no_hub_nativo() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let state = state
            .with_remote_control_writer(writer)
            .with_native_ws(true);
        state.realtime.register(None, None, tx);
        let auth = [("x-calmon-session", ADMIN)];

        let ring = send(state.clone(), Method::POST, RING, &auth, None).await;
        assert_eq!(ring.status, StatusCode::OK);
        assert_eq!(
            ring.json,
            json!({"ok": true, "message": "Sinal enviado para tocar o celular."})
        );
        let frame: Value = serde_json::from_str(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(frame["type"], "ring_phone");
        assert!(frame["payload"]["triggered_at"]
            .as_str()
            .unwrap()
            .ends_with('Z'));

        let battery = send(
            state.clone(),
            Method::POST,
            BATTERY,
            &auth,
            Some(r#"{"level":150,"charging":"sim"}"#),
        )
        .await;
        assert_eq!(battery.status, StatusCode::OK);
        assert_eq!(
            battery.json,
            json!({"ok": true, "level": 100, "charging": true})
        );
        let frame: Value = serde_json::from_str(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(frame["type"], "mobile_battery_updated");
        assert_eq!(frame["payload"]["level"], 100);
        assert_eq!(frame["payload"]["charging"], true);
        assert!(frame["payload"]["updated_at"]
            .as_str()
            .unwrap()
            .ends_with('Z'));

        // `Number(...)||0` arredonda e limita; truthiness do JS para charging.
        let clamped = send(
            state,
            Method::POST,
            BATTERY,
            &auth,
            Some(r#"{"level":-4,"charging":0}"#),
        )
        .await;
        assert_eq!(
            clamped.json,
            json!({"ok": true, "level": 0, "charging": false})
        );
    }

    #[tokio::test]
    async fn ring_e_battery_sem_destino_de_eventos_continuam_200() {
        // O `broadcastRealtimeEvent` do Node não falha sem clientes.
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let auth = [("x-calmon-session", ADMIN)];
        let ring = send(state.clone(), Method::POST, RING, &auth, None).await;
        assert_eq!(ring.status, StatusCode::OK);
        let battery = send(
            state,
            Method::POST,
            BATTERY,
            &auth,
            Some(r#"{"level":"55.6","charging":true}"#),
        )
        .await;
        assert_eq!(battery.status, StatusCode::OK);
        assert_eq!(
            battery.json,
            json!({"ok": true, "level": 56, "charging": true})
        );
    }

    #[test]
    fn magic_packet_replica_o_buffer_do_express() {
        let mac = [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff];
        let packet = super::magic_packet(&mac);
        assert_eq!(packet.len(), 102);
        assert_eq!(&packet[..6], &[0xff; 6]);
        for index in 0..16 {
            assert_eq!(
                &packet[6 + index * 6..12 + index * 6],
                &mac,
                "bloco {index}"
            );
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
        // `path.basename` do Node só separa `\` no Windows; no Linux o nome
        // inteiro é um único componente saneado.
        if cfg!(windows) {
            assert_eq!(first.filename, "relat_rio_final.PDF");
        } else {
            assert_eq!(first.filename, "C__caminho_relat_rio_final.PDF");
        }
        assert_eq!(first.size_bytes, 3);
        assert_eq!(std::fs::read(&first.path).unwrap(), b"abc");
        assert!(first.path.starts_with(
            home.path()
                .join("Downloads")
                .join("CalmonReceive")
                .join("admin")
        ));

        // Mesmo nome saneado de novo: renomeia com timestamp + hex e `wx`,
        // sem sobrescrever o arquivo anterior.
        let stem = first.filename.trim_end_matches(".PDF");
        let second =
            super::write_received_file(home.path(), "admin", &first.filename, b"def").unwrap();
        assert_ne!(second.filename, first.filename);
        assert!(second.filename.starts_with(&format!("{stem}_")));
        assert!(second.filename.ends_with(".PDF"));
        assert_eq!(std::fs::read(&second.path).unwrap(), b"def");
        assert_eq!(std::fs::read(&first.path).unwrap(), b"abc");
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

    // ------------------------------------------------ execução no SO (dublê)

    /// Host gravador: registra as chamadas em vez de tocar no SO real.
    #[derive(Debug)]
    struct FakeHost {
        calls: std::sync::Mutex<Vec<String>>,
        clipboard: std::sync::Mutex<String>,
        screen: Result<String, HostError>,
    }

    impl Default for FakeHost {
        fn default() -> Self {
            Self {
                calls: std::sync::Mutex::new(Vec::new()),
                clipboard: std::sync::Mutex::new(String::new()),
                screen: Ok("QUJD".to_owned()),
            }
        }
    }

    impl FakeHost {
        fn with_clipboard(text: &str) -> Self {
            let host = Self::default();
            *host.clipboard.lock().unwrap() = text.to_owned();
            host
        }

        fn calls(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }

        fn record(&self, call: String) {
            self.calls.lock().unwrap().push(call);
        }
    }

    impl HostControl for FakeHost {
        fn media_key(&self, vk: u8) -> Result<(), HostError> {
            self.record(format!("media:{vk}"));
            Ok(())
        }

        fn mouse_move(&self, dx: i32, dy: i32) -> Result<(), HostError> {
            self.record(format!("move:{dx},{dy}"));
            Ok(())
        }

        fn mouse_wheel(&self, delta: i32) -> Result<(), HostError> {
            self.record(format!("wheel:{delta}"));
            Ok(())
        }

        fn mouse_click(&self, right: bool) -> Result<(), HostError> {
            self.record(format!("click:{}", if right { "right" } else { "left" }));
            Ok(())
        }

        fn send_text(&self, text: &str) -> Result<(), HostError> {
            self.record(format!("text:{text}"));
            Ok(())
        }

        fn send_keys(&self, vk: u8) -> Result<(), HostError> {
            self.record(format!("keys:{vk}"));
            Ok(())
        }

        fn clipboard_read(&self) -> Result<String, HostError> {
            self.record("clipboard:read".to_owned());
            Ok(self.clipboard.lock().unwrap().clone())
        }

        fn clipboard_write(&self, text: &str) -> Result<(), HostError> {
            self.record(format!("clipboard:write:{}", js_len(text)));
            *self.clipboard.lock().unwrap() = text.to_owned();
            Ok(())
        }

        fn screen_jpeg_base64(&self) -> Result<String, HostError> {
            self.record("screen".to_owned());
            self.screen.clone()
        }

        fn hostname(&self) -> String {
            "fake-host".to_owned()
        }

        fn platform(&self) -> String {
            "win32".to_owned()
        }

        fn arch(&self) -> String {
            "x64".to_owned()
        }

        fn uptime_seconds(&self) -> u64 {
            42
        }
    }

    /// Host sem suporte (simula SO não-Windows): mesmas mensagens do Express.
    #[derive(Debug)]
    struct UnsupportedHost;

    impl HostControl for UnsupportedHost {
        fn media_key(&self, _vk: u8) -> Result<(), HostError> {
            Err(HostError::Unsupported)
        }
        fn mouse_move(&self, _dx: i32, _dy: i32) -> Result<(), HostError> {
            Err(HostError::Unsupported)
        }
        fn mouse_wheel(&self, _delta: i32) -> Result<(), HostError> {
            Err(HostError::Unsupported)
        }
        fn mouse_click(&self, _right: bool) -> Result<(), HostError> {
            Err(HostError::Unsupported)
        }
        fn send_text(&self, _text: &str) -> Result<(), HostError> {
            Err(HostError::Unsupported)
        }
        fn send_keys(&self, _vk: u8) -> Result<(), HostError> {
            Err(HostError::Unsupported)
        }
        fn clipboard_read(&self) -> Result<String, HostError> {
            Err(HostError::Unsupported)
        }
        fn clipboard_write(&self, _text: &str) -> Result<(), HostError> {
            Err(HostError::Unsupported)
        }
        fn screen_jpeg_base64(&self) -> Result<String, HostError> {
            Err(HostError::Unsupported)
        }
        fn hostname(&self) -> String {
            "host".to_owned()
        }
        fn platform(&self) -> String {
            "linux".to_owned()
        }
        fn arch(&self) -> String {
            "x64".to_owned()
        }
        fn uptime_seconds(&self) -> u64 {
            1
        }
    }

    async fn app_with_host(host: std::sync::Arc<dyn HostControl>) -> (AppState, Fixture) {
        let fixture = FixtureBuilder::new().await.finish().await;
        (
            AppState::new("4.4.0")
                .with_storage(fixture.db.clone())
                .with_host(host),
            fixture,
        )
    }

    const MEDIA: &str = "/api/v1/remote/media";
    const INPUT: &str = "/api/v1/remote/input";
    const SLIDES: &str = "/api/v1/remote/slides";
    const CLIPBOARD: &str = "/api/v1/remote/clipboard";
    const STATUS: &str = "/api/v1/remote/status";
    const SCREEN: &str = "/api/v1/remote/screen-peek";

    #[tokio::test]
    async fn media_valida_executa_a_tecla_e_responde_o_corpo_do_express() {
        let host = std::sync::Arc::new(FakeHost::default());
        let (state, fixture) = app_with_host(host.clone()).await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let response = send(
            state,
            Method::POST,
            MEDIA,
            &[("x-calmon-session", ADMIN)],
            Some(r#"{"action":" play_pause "}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.json,
            json!({"ok": true, "action": "play_pause", "detail": "Comando de mídia enviado."})
        );
        assert_eq!(host.calls(), vec!["media:179"]);
    }

    #[tokio::test]
    async fn media_invalida_responde_400_sem_tocar_no_host() {
        let host = std::sync::Arc::new(FakeHost::default());
        let (state, fixture) = app_with_host(host.clone()).await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        for body in [r#"{"action":"inexistente"}"#, "{}", r#"{"action":123}"#] {
            let response = send(
                state.clone(),
                Method::POST,
                MEDIA,
                &[("x-calmon-session", ADMIN)],
                Some(body),
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(
                response.json,
                json!({"detail": "Ação de mídia inválida.", "code": "api_error"}),
                "{body}"
            );
        }
        assert!(host.calls().is_empty());
    }

    #[tokio::test]
    async fn input_move_arredonda_e_limita_como_o_express() {
        let host = std::sync::Arc::new(FakeHost::default());
        let (state, fixture) = app_with_host(host.clone()).await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let cases = [
            (r#"{"kind":"move","dx":999,"dy":-999}"#, "move:250,-250"),
            (r#"{"kind":"move","dx":12.6,"dy":"-12.5"}"#, "move:13,-12"),
            (r#"{"kind":"move","dx":"abc","dy":null}"#, "move:0,0"),
            (r#"{"kind":"move"}"#, "move:0,0"),
        ];
        for (body, expected) in cases {
            let response = send(
                state.clone(),
                Method::POST,
                INPUT,
                &[("x-calmon-session", ADMIN)],
                Some(body),
            )
            .await;
            assert_eq!(response.status, StatusCode::OK, "{body}");
            assert_eq!(response.json, json!({"ok": true, "kind": "move"}), "{body}");
            assert_eq!(host.calls().last().unwrap(), expected, "{body}");
        }
    }

    #[tokio::test]
    async fn input_scroll_click_e_texto_seguem_os_limites_do_express() {
        let host = std::sync::Arc::new(FakeHost::default());
        let (state, fixture) = app_with_host(host.clone()).await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let auth = [("x-calmon-session", ADMIN)];

        let scroll = send(
            state.clone(),
            Method::POST,
            INPUT,
            &auth,
            Some(r#"{"kind":"scroll","dy":9999}"#),
        )
        .await;
        assert_eq!(scroll.json, json!({"ok": true, "kind": "scroll"}));
        let click = send(
            state.clone(),
            Method::POST,
            INPUT,
            &auth,
            Some(r#"{"kind":"click","button":"right"}"#),
        )
        .await;
        assert_eq!(click.json, json!({"ok": true, "kind": "click"}));
        let click_default = send(
            state.clone(),
            Method::POST,
            INPUT,
            &auth,
            Some(r#"{"kind":"click","button":"meio"}"#),
        )
        .await;
        assert_eq!(click_default.json, json!({"ok": true, "kind": "click"}));
        let long_text = "é".repeat(250);
        let text = send(
            state,
            Method::POST,
            INPUT,
            &auth,
            Some(&format!(r#"{{"kind":"text","text":"{long_text}"}}"#)),
        )
        .await;
        assert_eq!(text.json, json!({"ok": true, "kind": "text"}));

        assert_eq!(
            host.calls(),
            vec![
                "wheel:600".to_owned(),
                "click:right".to_owned(),
                "click:left".to_owned(),
                format!("text:{}", "é".repeat(200)),
            ]
        );
    }

    #[tokio::test]
    async fn input_invalido_e_texto_vazio_responde_400_sem_tocar_no_host() {
        let host = std::sync::Arc::new(FakeHost::default());
        let (state, fixture) = app_with_host(host.clone()).await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let cases = [
            (r#"{"kind":"inexistente"}"#, "Tipo de entrada inválido."),
            (r#"{"kind":"text","text":"   "}"#, "Texto vazio."),
            (r#"{"kind":"text"}"#, "Texto vazio."),
        ];
        for (body, detail) in cases {
            let response = send(
                state.clone(),
                Method::POST,
                INPUT,
                &[("x-calmon-session", ADMIN)],
                Some(body),
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(
                response.json,
                json!({"detail": detail, "code": "api_error"}),
                "{body}"
            );
        }
        assert!(host.calls().is_empty());
    }

    #[tokio::test]
    async fn slides_mapeia_apenas_as_acoes_da_allowlist() {
        let host = std::sync::Arc::new(FakeHost::default());
        let (state, fixture) = app_with_host(host.clone()).await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let auth = [("x-calmon-session", ADMIN)];
        for (action, vk) in [("start", 116), ("next", 39), ("prev", 37), ("exit", 27)] {
            let response = send(
                state.clone(),
                Method::POST,
                SLIDES,
                &auth,
                Some(&format!(r#"{{"action":"{action}"}}"#)),
            )
            .await;
            assert_eq!(response.status, StatusCode::OK, "{action}");
            assert_eq!(response.json, json!({"ok": true, "action": action}));
            assert_eq!(host.calls().last().unwrap(), &format!("keys:{vk}"));
        }
        let invalid = send(
            state,
            Method::POST,
            SLIDES,
            &auth,
            Some(r#"{"action":"inexistente"}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            invalid.json,
            json!({"detail": "Ação de apresentação inválida.", "code": "api_error"})
        );
    }

    #[tokio::test]
    async fn sem_suporte_no_so_preserva_os_envelopes_do_express() {
        let host = std::sync::Arc::new(UnsupportedHost);
        let (state, fixture) = app_with_host(host).await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let (port, _captured) = fake_event_endpoint(200).await;
        let state = state
            .with_remote_control_writer(writer)
            .with_event_bridge(bridge_to(port));
        let auth = [("x-calmon-session", ADMIN)];

        let media = send(
            state.clone(),
            Method::POST,
            MEDIA,
            &auth,
            Some(r#"{"action":"next"}"#),
        )
        .await;
        assert_eq!(media.status, StatusCode::OK);
        assert_eq!(
            media.json,
            json!({"ok": false, "action": "next", "detail": UNSUPPORTED_DETAIL})
        );

        let slides = send(
            state.clone(),
            Method::POST,
            SLIDES,
            &auth,
            Some(r#"{"action":"start"}"#),
        )
        .await;
        assert_eq!(slides.json, json!({"ok": false, "action": "start"}));

        let input = send(
            state.clone(),
            Method::POST,
            INPUT,
            &auth,
            Some(r#"{"kind":"click"}"#),
        )
        .await;
        assert_eq!(input.json, json!({"ok": false, "kind": "click"}));

        let clipboard = send(state.clone(), Method::GET, CLIPBOARD, &auth, None).await;
        assert_eq!(clipboard.status, StatusCode::OK);
        assert_eq!(clipboard.json, json!({"text": "", "updated_at": null}));

        let screen = send(state, Method::GET, SCREEN, &auth, None).await;
        assert_eq!(screen.status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            screen.json,
            json!({"detail": UNSUPPORTED_DETAIL, "code": "internal_error"})
        );
    }

    #[tokio::test]
    async fn screen_peek_responde_jpeg_e_limita_12_por_minuto_por_sessao() {
        let host = std::sync::Arc::new(FakeHost::default());
        let (state, fixture) = app_with_host(host.clone()).await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let auth = [("x-calmon-session", ADMIN)];
        for attempt in 0..12 {
            let response = send(state.clone(), Method::GET, SCREEN, &auth, None).await;
            assert_eq!(response.status, StatusCode::OK, "tentativa {attempt}");
            assert_eq!(
                response.json,
                json!({"ok": true, "mime_type": "image/jpeg", "image_base64": "QUJD"})
            );
        }
        let refused = send(state, Method::GET, SCREEN, &auth, None).await;
        assert_eq!(refused.status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(refused.json["code"], "rate_limited");
        assert!(refused.json["detail"]
            .as_str()
            .unwrap()
            .starts_with("Limite de requisições atingido em remote/screen-peek."));
    }

    #[tokio::test]
    async fn clipboard_le_grava_com_limite_e_emite_evento_com_alvo() {
        let host = std::sync::Arc::new(FakeHost::with_clipboard("  do SO  "));
        let (state, fixture) = app_with_host(host.clone()).await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let (port, captured) = fake_event_endpoint(200).await;
        let state = state
            .with_remote_control_writer(writer)
            .with_event_bridge(bridge_to(port));
        let auth = [("x-calmon-session", ADMIN)];

        let read = send(state.clone(), Method::GET, CLIPBOARD, &auth, None).await;
        assert_eq!(read.status, StatusCode::OK);
        assert_eq!(read.json["text"], "do SO");
        assert!(read.json["updated_at"].as_str().unwrap().ends_with('Z'));

        let long_text = "a".repeat(20_000);
        let written = send(
            state,
            Method::POST,
            CLIPBOARD,
            &auth,
            Some(&format!(
                r#"{{"text":"{long_text}","target_session_id":" sess-1 "}}"#
            )),
        )
        .await;
        assert_eq!(written.status, StatusCode::OK);
        assert_eq!(written.json["ok"], true);
        assert!(written.json["updated_at"].as_str().unwrap().ends_with('Z'));
        assert_eq!(host.clipboard.lock().unwrap().len(), MAX_CLIPBOARD_UNITS);

        let raw = captured.await.unwrap();
        let split = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
        let event: Value = serde_json::from_slice(&raw[split..]).unwrap();
        assert_eq!(event["type"], "clipboard_sync");
        assert_eq!(
            event["payload"]["text"].as_str().unwrap().len(),
            MAX_CLIPBOARD_UNITS
        );
        assert_eq!(event["target"]["sessionId"], "sess-1");
        assert_eq!(event["target"]["username"], "ana");
    }

    #[tokio::test]
    async fn status_usa_host_nativo_e_preview_de_120() {
        let host = std::sync::Arc::new(FakeHost::default());
        let (state, fixture) = app_with_host(host).await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let (port, _captured) = fake_event_endpoint(200).await;
        {
            let mut cache = state.remote_clipboard.lock().unwrap();
            cache.text = "x".repeat(200);
            cache.updated_at = Some("2026-12-16T00:00:00.000Z".to_owned());
        }
        let state = state
            .with_remote_control_writer(writer)
            .with_event_bridge(bridge_to(port));
        let response = send(
            state,
            Method::GET,
            STATUS,
            &[("x-calmon-session", ADMIN)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["online"], true);
        assert_eq!(response.json["hostname"], "fake-host");
        assert_eq!(response.json["platform"], "win32");
        assert_eq!(response.json["arch"], "x64");
        assert_eq!(response.json["uptime_seconds"], 42);
        assert_eq!(response.json["paired_devices_count"], 0);
        assert_eq!(
            response.json["clipboard_preview"].as_str().unwrap().len(),
            120
        );
        assert_eq!(
            response.json["clipboard_updated_at"],
            "2026-12-16T00:00:00.000Z"
        );
        assert_eq!(
            response.json["capabilities"],
            json!([
                "touchpad",
                "keyboard",
                "media",
                "clipboard",
                "admin_actions"
            ])
        );
    }

    #[tokio::test]
    async fn status_e_clipboard_sem_ponte_continuam_404_mesmo_com_a_flag() {
        let host = std::sync::Arc::new(FakeHost::default());
        let (state, fixture) = app_with_host(host).await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let auth = [("x-calmon-session", ADMIN)];
        for (method, uri) in [
            (Method::GET, STATUS),
            (Method::GET, CLIPBOARD),
            (Method::POST, CLIPBOARD),
        ] {
            let response = send(state.clone(), method.clone(), uri, &auth, Some("{}")).await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{method} {uri}");
        }
    }

    #[test]
    fn clamp_e_arredondamento_replicam_o_math_do_js() {
        assert_eq!(super::js_round(2.5), 3.0);
        assert_eq!(super::js_round(-2.5), -2.0);
        assert_eq!(super::js_round(-2.6), -3.0);
        assert_eq!(super::bounded_int(Some(&json!(999)), -250, 250), 250);
        assert_eq!(super::bounded_int(Some(&json!(-999)), -250, 250), -250);
        assert_eq!(super::bounded_int(Some(&json!("12.5")), -250, 250), 13);
        assert_eq!(super::bounded_int(Some(&json!("abc")), -250, 250), 0);
        assert_eq!(super::bounded_int(None, -250, 250), 0);
        assert_eq!(super::bounded_int(Some(&json!(true)), -250, 250), 1);
        assert_eq!(super::media_vk("volume_mute"), Some(0xad));
        assert_eq!(super::media_vk("Volume_Mute"), None);
        assert_eq!(super::slides_vk("next"), Some(0x27));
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
            assert_eq!(
                response.status,
                StatusCode::BAD_REQUEST,
                "tentativa {attempt}"
            );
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

    // ------------------------------------------------ ação de sistema (dublê)

    /// Executor dublê: registra as chamadas em vez de tocar no SO real.
    #[derive(Debug)]
    struct FakeSystemActions {
        calls: std::sync::Mutex<Vec<String>>,
        services: String,
        winget: String,
        restart_error: Option<HostError>,
        lock_error: Option<HostError>,
    }

    impl Default for FakeSystemActions {
        fn default() -> Self {
            Self {
                calls: std::sync::Mutex::new(Vec::new()),
                services: "[]".to_owned(),
                winget: String::new(),
                restart_error: None,
                lock_error: None,
            }
        }
    }

    impl FakeSystemActions {
        fn calls(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }

        fn record(&self, call: impl Into<String>) {
            self.calls.lock().unwrap().push(call.into());
        }
    }

    impl SystemActionRunner for FakeSystemActions {
        fn lock_screen(&self) -> Result<(), HostError> {
            self.record("lock_screen");
            match &self.lock_error {
                Some(err) => Err(err.clone()),
                None => Ok(()),
            }
        }

        fn list_services(&self) -> Result<String, HostError> {
            self.record("list_services");
            Ok(self.services.clone())
        }

        fn power_sleep(&self) -> Result<(), HostError> {
            self.record("power_sleep");
            Ok(())
        }

        fn winget_list(&self) -> Result<String, HostError> {
            self.record("winget_list");
            Ok(self.winget.clone())
        }

        fn restart_service(&self, service: &str) -> Result<String, HostError> {
            self.record(format!("restart_service:{service}"));
            match &self.restart_error {
                Some(err) => Err(err.clone()),
                None => Ok(String::new()),
            }
        }
    }

    fn admin_session() -> crate::auth::SessionUser {
        crate::auth::SessionUser {
            session_id: ADMIN.to_owned(),
            username: "ana".to_owned(),
            role: crate::auth::Role::Admin,
            display_name: "ana".to_owned(),
            must_change_password: false,
        }
    }

    fn approved_entry(id: &str, action: &str, status: &str) -> Value {
        json!({
            "id": id,
            "task_id": format!("remote_{action}"),
            "agent_role": "system_admin",
            "action_type": action,
            "target": "fake-host",
            "reason": format!("Solicitação remota de ana: {action}"),
            "risk_level": "high",
            "status": status,
            "created_at": "2026-01-01T00:00:00.000Z",
        })
    }

    /// Fixture com as tabelas de estado/auditoria do Node e, opcionalmente,
    /// aprovações já persistidas no namespace `approvals`.
    async fn app_with_state_tables(approvals: Option<Value>) -> (AppState, Fixture) {
        let builder = FixtureBuilder::new().await;
        for ddl in [
            "CREATE TABLE app_state_snapshots (
                namespace TEXT PRIMARY KEY,
                payload_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
            "CREATE TABLE audit_logs (
                id TEXT PRIMARY KEY,
                action TEXT NOT NULL,
                actor TEXT NOT NULL DEFAULT 'system',
                resource TEXT NOT NULL,
                detail TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            )",
        ] {
            sqlx::query(ddl).execute(builder.pool()).await.unwrap();
        }
        if let Some(approvals) = approvals {
            sqlx::query(
                "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at) \
                 VALUES ('approvals', ?1, '2026-01-01T00:00:00.000Z')",
            )
            .bind(approvals.to_string())
            .execute(builder.pool())
            .await
            .unwrap();
        }
        let fixture = builder.finish().await;
        (
            AppState::new("4.4.0")
                .with_storage(fixture.db.clone())
                .with_host(std::sync::Arc::new(FakeHost::default())),
            fixture,
        )
    }

    async fn read_namespace(fixture: &Fixture, namespace: &str) -> Value {
        let row = fixture
            .db
            .fetch_optional(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1",
                &[calmon_storage::Param::Text(namespace.to_owned())],
            )
            .await
            .unwrap()
            .expect("namespace presente");
        serde_json::from_str(&row.get::<String, _>("payload_json")).unwrap()
    }

    const SYSTEM_ACTION: &str = "/api/v1/remote/system-action";

    #[tokio::test]
    async fn system_action_sem_sessao_responde_401() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let response = send(state, Method::POST, SYSTEM_ACTION, &[], Some("{}")).await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(response.json["code"], "unauthorized");
    }

    #[tokio::test]
    async fn system_action_papel_nao_admin_responde_403() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let response = send(
            state,
            Method::POST,
            SYSTEM_ACTION,
            &[("x-calmon-session", AUDITOR)],
            Some("{}"),
        )
        .await;
        assert_eq!(response.status, StatusCode::FORBIDDEN);
        assert_eq!(response.json["code"], "forbidden");
    }

    #[tokio::test]
    async fn system_action_allowlist_bloqueia_admin_command_e_acao_desconhecida() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let auth = [("x-calmon-session", ADMIN)];

        let admin_command = send(
            state.clone(),
            Method::POST,
            SYSTEM_ACTION,
            &auth,
            Some(r#"{"action":"admin_command"}"#),
        )
        .await;
        assert_eq!(admin_command.status, StatusCode::FORBIDDEN);
        assert_eq!(
            admin_command.json,
            json!({"ok": false, "detail": super::ADMIN_COMMAND_DETAIL})
        );

        for body in [r#"{"action":"shutdown"}"#, "{}", r#"{"action":123}"#] {
            let unknown = send(
                state.clone(),
                Method::POST,
                SYSTEM_ACTION,
                &auth,
                Some(body),
            )
            .await;
            assert_eq!(unknown.status, StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(
                unknown.json,
                json!({"detail": "Ação de sistema não suportada.", "code": "api_error"}),
                "{body}"
            );
        }
    }

    #[tokio::test]
    async fn system_action_acao_permitida_com_host_duble() {
        let (state, fixture) = app_with_state_tables(None).await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let session = admin_session();
        let headers = HeaderMap::new();

        let fake = Arc::new(FakeSystemActions::default());
        let (status, Json(body)) = perform_system_action(
            &state,
            &session,
            &headers,
            Ok(Json(json!({"action":"lock_screen"}))),
            fake.clone(),
        )
        .await
        .unwrap();
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            body,
            json!({"ok": true, "action": "lock_screen", "tier": 1})
        );
        assert_eq!(fake.calls(), vec!["lock_screen"]);

        let fake = Arc::new(FakeSystemActions {
            services: r#"[{"Name":"Spooler","Status":"Running"}]"#.to_owned(),
            ..Default::default()
        });
        let (status, Json(body)) = perform_system_action(
            &state,
            &session,
            &headers,
            Ok(Json(json!({"action":" list_services "}))),
            fake.clone(),
        )
        .await
        .unwrap();
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["ok"], true);
        assert_eq!(body["action"], "list_services");
        assert_eq!(body["tier"], 1);
        assert_eq!(body["services"][0]["Name"], "Spooler");
        assert_eq!(fake.calls(), vec!["list_services"]);
    }

    #[tokio::test]
    async fn system_action_nivel_2_cria_aprovacao_pendente_e_emite_evento() {
        let (state, fixture) = app_with_state_tables(None).await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let (port, captured) = fake_event_endpoint(200).await;
        let state = state
            .with_remote_control_writer(writer)
            .with_event_bridge(bridge_to(port));
        let response = send(
            state,
            Method::POST,
            SYSTEM_ACTION,
            &[("x-calmon-session", ADMIN)],
            Some(r#"{"action":"power_sleep"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::ACCEPTED);
        assert_eq!(response.json["ok"], false);
        assert_eq!(response.json["requires_approval"], true);
        assert_eq!(response.json["tier"], 2);
        assert_eq!(
            response.json["detail"],
            "Ação administrativa aguardando aprovação explícita no servidor."
        );
        let approval_id = response.json["approval_id"].as_str().unwrap().to_owned();
        assert!(approval_id.starts_with("apr_remote_"));

        let raw = captured.await.unwrap();
        let split = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap() + 4;
        let event: Value = serde_json::from_slice(&raw[split..]).unwrap();
        assert_eq!(event["type"], "approval_requested");
        assert_eq!(event["payload"]["id"], approval_id);
        assert_eq!(event["payload"]["action"], "power_sleep");
        assert_eq!(event["payload"]["actor"], "ana");

        let saved = read_namespace(&fixture, "approvals").await;
        assert_eq!(saved[0]["id"], approval_id);
        assert_eq!(saved[0]["task_id"], "remote_power_sleep");
        assert_eq!(saved[0]["agent_role"], "system_admin");
        assert_eq!(saved[0]["action_type"], "power_sleep");
        assert_eq!(saved[0]["target"], "fake-host");
        assert_eq!(saved[0]["reason"], "Solicitação remota de ana: power_sleep");
        assert_eq!(saved[0]["risk_level"], "high");
        assert_eq!(saved[0]["status"], "pending");
        assert!(saved[0]["created_at"].as_str().unwrap().ends_with('Z'));
    }

    #[tokio::test]
    async fn system_action_aprovacao_aprovada_executa_uma_vez_e_audita() {
        let id = "apr_remote_teste_abcdef";
        let (state, fixture) =
            app_with_state_tables(Some(json!([approved_entry(id, "power_sleep", "approved")])))
                .await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let session = admin_session();
        let headers = HeaderMap::new();
        let fake = Arc::new(FakeSystemActions::default());

        let (status, Json(body)) = perform_system_action(
            &state,
            &session,
            &headers,
            Ok(Json(json!({"action":"power_sleep", "approval_id": id}))),
            fake.clone(),
        )
        .await
        .unwrap();
        assert_eq!(status, StatusCode::OK);
        assert_eq!(
            body,
            json!({"ok": true, "action": "power_sleep", "tier": 2})
        );
        assert_eq!(fake.calls(), vec!["power_sleep"]);

        let saved = read_namespace(&fixture, "approvals").await;
        assert_eq!(saved[0]["status"], "executed");

        let row = fixture
            .db
            .fetch_optional(
                "SELECT action, actor, resource, detail FROM audit_logs",
                &[],
            )
            .await
            .unwrap()
            .expect("auditoria persistida");
        assert_eq!(row.get::<String, _>("action"), "remote.admin.power_sleep");
        assert_eq!(row.get::<String, _>("actor"), "ana");
        assert_eq!(row.get::<String, _>("resource"), "fake-host");
        assert_eq!(
            row.get::<String, _>("detail"),
            format!("Executado por ana via aprovação {id}")
        );

        // Replay: a aprovação já consumida não executa de novo; o pedido é
        // recriado como pendente (mesmo comportamento do Express).
        let (status, Json(body)) = perform_system_action(
            &state,
            &session,
            &headers,
            Ok(Json(json!({"action":"power_sleep", "approval_id": id}))),
            fake.clone(),
        )
        .await
        .unwrap();
        assert_eq!(status, StatusCode::ACCEPTED);
        assert_eq!(body["requires_approval"], true);
        assert_ne!(body["approval_id"], id);
        assert_eq!(fake.calls(), vec!["power_sleep"]);
    }

    #[tokio::test]
    async fn system_action_kill_switch_responde_423_e_header_invalido_400() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);

        let contained = send(
            state.clone(),
            Method::POST,
            SYSTEM_ACTION,
            &[("x-calmon-session", ADMIN), ("x-calmon-kill-switch", "1")],
            Some(r#"{"action":"lock_screen"}"#),
        )
        .await;
        assert_eq!(contained.status, StatusCode::LOCKED);
        assert_eq!(
            contained.json,
            json!({
                "detail": "Kill Switch Global ativo: execução de ação de sistema remota está contida.",
                "code": "kill_switch_active",
            })
        );

        let invalid = send(
            state,
            Method::POST,
            SYSTEM_ACTION,
            &[("x-calmon-session", ADMIN), ("x-calmon-kill-switch", "x")],
            Some("{}"),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "invalid_kill_switch_header");
    }

    #[tokio::test]
    async fn system_action_rate_limit_de_15_por_minuto_por_sessao() {
        let (state, fixture) = remote_app().await;
        let (writer, _lease) = remote_writer(fixture.db.path(), 500);
        let state = state.with_remote_control_writer(writer);
        let auth = [("x-calmon-session", ADMIN)];
        for attempt in 0..15 {
            let response = send(
                state.clone(),
                Method::POST,
                SYSTEM_ACTION,
                &auth,
                Some(r#"{"action":"inexistente"}"#),
            )
            .await;
            assert_eq!(
                response.status,
                StatusCode::BAD_REQUEST,
                "tentativa {attempt}"
            );
        }
        let refused = send(
            state,
            Method::POST,
            SYSTEM_ACTION,
            &auth,
            Some(r#"{"action":"inexistente"}"#),
        )
        .await;
        assert_eq!(refused.status, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(refused.json["code"], "rate_limited");
        assert!(refused.json["detail"]
            .as_str()
            .unwrap()
            .starts_with("Limite de requisições atingido em remote/system-action."));
    }

    #[tokio::test]
    async fn system_action_sem_writer_responde_503_no_handler() {
        let (state, _fixture) = remote_app().await;
        let outcome = perform_system_action(
            &state,
            &admin_session(),
            &HeaderMap::new(),
            Ok(Json(json!({"action":"power_sleep"}))),
            Arc::new(FakeSystemActions::default()),
        )
        .await;
        let error = match outcome {
            Ok(_) => panic!("sem writer a rota de nível 2 deve falhar"),
            Err(error) => error,
        };
        let response = error.into_response();
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["code"], "service_unavailable");
    }

    #[test]
    fn nome_de_servico_e_saneado_como_o_express() {
        assert_eq!(
            super::sanitize_service_name("Spooler; Remove-Item C:\\"),
            "SpoolerRemove-ItemC"
        );
        assert_eq!(
            super::sanitize_service_name("meu.servico_1-2"),
            "meu.servico_1-2"
        );
        assert_eq!(super::sanitize_service_name("'; whoami; '"), "whoami");
    }
}
