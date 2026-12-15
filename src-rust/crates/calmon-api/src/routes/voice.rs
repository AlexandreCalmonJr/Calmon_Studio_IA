//! Domínio `voice` (`server/routes/voiceCompanionRouter.ts`) — Lote R da Fase 4.
//!
//! ## Enumeração das 22 rotas
//!
//! | # | Rota | Auth | Estado Node / SQLite / IA / WS | Corpo/resposta | Situação |
//! |---|---|---|---|---|---|
//! | 1 | `GET /voice/briefing` | sessão | `userProfiles`, `approvals`, `sentinelIncidents`, `savedWorkflows` (headers) + função pura | 200 `{assistant_name,user_name,greeting,briefing_line,pending_approvals,open_incidents,active_workflows,quick_prompts,generated_at}` | **migrada** |
//! | 2 | `POST /voice/converse` | sessão | IA (`runHybridInference`) + estado do Node | `{transcript,practice_mode,attachment_*}` → `{reply,detected_wake_word,...,timestamp}`; 400 | adiada (IA) |
//! | 3 | `GET /voice/engines` | sessão | probes HTTP de Kokoro e do worker Python | 200 `{engines,voices,localStatus,manifest}` | adiada (worker Python/TTS) |
//! | 4 | `GET /voice/local-models` | sessão | constante + `PIPER_BIN_PATH` | 200 `{manifest,piperConfigured}` | **migrada** |
//! | 5 | `POST /voice/tts/sentences` | sessão | função pura (`splitSpeechSentences`) | `{text}` → `{sentences}` | **migrada** |
//! | 6 | `POST /voice/tts` | sessão | síntese neural (provedores/cofre) | `{text,model,voice,speed}` → áudio base64; 400/502 | adiada (TTS) |
//! | 7 | `POST /voice/transcribe` | sessão + rate limit | STT + áudio base64 (10 MB) | `{audio_base64,mime_type,language}` → `{text,...}`; 400/422/502 | adiada (STT/áudio) |
//! | 8 | `GET /push/config` | sessão | `pushBridgeConfig` + notificações (header) | 200 payload de `getPushConfigPayload()` | **migrada** |
//! | 9 | `PUT /push/config` | sessão | grava `push_bridge_config` + memória | patch → mesmo payload; 400 | **migrada sob flag** |
//! | 10 | `POST /push/test` | sessão | memória + WebSocket `push_notification` | `{channel,title,body}` → `{notification,config}` | adiada (WS + estado) |
//! | 11 | `GET /companion/state` | sessão | pareamento/dispositivos/comandos (header) | 200 `{pairing_code,pairing_url,qr_payload,expires_at,devices,commands}` | **migrada** |
//! | 12 | `POST /companion/pair` | sessão | código efêmero na memória do Node | `{}` → mesmo payload de 11 | adiada (estado do Node) |
//! | 13 | `POST /companion/heartbeat` | auth própria (sessão/código/token) | memória + WebSocket | `{pairing_code,device_token,device_name,cpu_percent,...}` → `{ok,vault_locked,pending_commands}`; 401 | adiada (WS + estado) |
//! | 14 | `POST /companion/commands` | sessão | memória + auditoria + WebSocket | `{command,device_id,source}` → `{command,state}`; 400/403 | adiada (WS + estado) |
//! | 15 | `POST /companion/commands/:id/decide` | sessão | memória + WebSocket | `{decision}` → `{command,state}`; 404/403 | adiada (WS + estado) |
//! | 16 | `GET /companion/script` | sessão | script gerado no Node (host + código) via header | `?device_name` → `{filename,script,pairing_code}` | **migrada** |
//! | 17 | `GET /devices` | sessão | dispositivos + sessão de pareamento (header) | 200 `{devices,pairing}` | **migrada** |
//! | 18 | `POST /devices/pair/init` | sessão | memória (sessão de pareamento) | `{serverUrl,brainName,assistantName}` → sessão; 400 | adiada (estado do Node) |
//! | 19 | `POST /devices/pair/confirm` | sessão | memória + grava `paired_devices` | `{pairingCode,deviceName,model,osVersion}` → 201 `{device,devices,pairing}`; 400 | adiada (estado do Node) |
//! | 20 | `DELETE /devices/:id` | sessão | grava `paired_devices` + memória | `{deleted,devices}` | **migrada sob flag** |
//! | 21 | `POST /android-app/preview` | sessão | ZIP em memória + HTML de preview | config → `{config,files,preview_html,zip_size_bytes,filename}`; 400 | adiada (binário/estado) |
//! | 22 | `POST /android-app/package.zip` | sessão | download ZIP binário | config → `application/zip`; 400 | adiada (binário) |
//!
//! ## Fronteira
//!
//! As 13 adiadas dependem de IA/TTS/STT (`converse`, `tts`, `transcribe`),
//! áudio binário, probes do worker Python (`engines`), WebSocket (`push/test`,
//! `heartbeat`, `commands`, `decide`), estado efêmero insubstituível do Node
//! (`companion/pair`, `devices/pair/*`) ou ZIP binário (`android-app/*`).
//! Nenhuma síntese/transcrição de áudio foi reimplementada.
//!
//! ## Estado via headers internos (o Node segue fonte da verdade)
//!
//! O proxy serializa o que a rota Express leria da memória e o Axum re-serializa
//! na mesma ordem. Header ausente → **503** (o proxy cai no Express);
//! inválido/acima do teto → **400**; estado grande é OMITIDO, nunca truncado.
//!
//! ## Escrita
//!
//! `PUT /push/config` e `DELETE /devices/:id` existem aqui só com
//! `CALMON_RUST_WRITES` contendo `voice`: lease → epoch → conexão gravável →
//! `BEGIN IMMEDIATE` → operação → fecha → libera. Sem a flag o Express atende.

use axum::body::Bytes;
use axum::extract::{Json, Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use calmon_storage::{
    build_push_config_payload, js_string, js_trim, js_truthy, merge_push_config, StorageError,
    VoiceRepository,
};
use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::auth::{csrf_origin_guard, require_password_change_cleared, require_session};
use crate::error::ApiError;
use crate::state::AppState;

const ASSISTANT_NAME_HEADER: &str = "x-calmon-assistant-name";
const USER_NAME_HEADER: &str = "x-calmon-user-name";
const LOCAL_HOUR_HEADER: &str = "x-calmon-local-hour";
const PENDING_APPROVALS_HEADER: &str = "x-calmon-pending-approvals";
const OPEN_INCIDENTS_HEADER: &str = "x-calmon-open-incidents";
const ACTIVE_WORKFLOWS_HEADER: &str = "x-calmon-active-workflows";
const PUSH_CONFIG_HEADER: &str = "x-calmon-push-config";
const COMPANION_STATE_HEADER: &str = "x-calmon-companion-state";
const COMPANION_SCRIPT_HEADER: &str = "x-calmon-companion-script";
const DEVICES_STATE_HEADER: &str = "x-calmon-devices-state";
const PUSH_BRIDGE_CONFIG_HEADER: &str = "x-calmon-push-bridge-config";
const RECENT_PUSH_NOTIFICATIONS_HEADER: &str = "x-calmon-recent-push-notifications";
const PAIRED_DEVICES_HEADER: &str = "x-calmon-paired-devices";

/// Teto dos payloads de estado (abaixo do limite de header do Node/hyper).
pub const MAX_VOICE_STATE_HEADER_BYTES: usize = 12_288;
/// Teto da configuração bruta de push (inclui o token, curto).
pub const MAX_PUSH_BRIDGE_CONFIG_HEADER_BYTES: usize = 4_096;
/// Teto das notificações recentes (20 itens).
pub const MAX_RECENT_PUSH_NOTIFICATIONS_HEADER_BYTES: usize = 8_192;
/// Teto da lista de dispositivos pareados da memória do Node.
pub const MAX_PAIRED_DEVICES_HEADER_BYTES: usize = 8_192;

pub fn router(state: AppState) -> Router<AppState> {
    let writes_enabled = state.voice_writer.is_some();

    let push_config = if writes_enabled {
        get(push_config_get).put(push_config_put)
    } else {
        get(push_config_get)
    };

    let mut routes = Router::new()
        .route("/api/v1/voice/briefing", get(briefing))
        .route("/api/v1/voice/local-models", get(local_models))
        .route("/api/v1/voice/tts/sentences", post(tts_sentences))
        .route("/api/v1/push/config", push_config)
        .route("/api/v1/companion/state", get(companion_state))
        .route("/api/v1/companion/script", get(companion_script))
        .route("/api/v1/devices", get(devices_get));
    if writes_enabled {
        routes = routes.route("/api/v1/devices/{id}", axum::routing::delete(devices_delete));
    }

    routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session))
}

// ------------------------------------------------------------------- erros

/// Erro local do domínio: 400 de handler sai `{detail, code}` (o wrapper do
/// Express acrescenta o code) e o parser de corpo responde `invalid_json`.
enum VoiceError {
    Api(ApiError),
    InvalidJson,
    Detail {
        status: StatusCode,
        detail: String,
        code: &'static str,
    },
}

impl VoiceError {
    fn detail(status: StatusCode, detail: impl Into<String>, code: &'static str) -> Self {
        Self::Detail {
            status,
            detail: detail.into(),
            code,
        }
    }
}

impl From<ApiError> for VoiceError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl IntoResponse for VoiceError {
    fn into_response(self) -> Response {
        match self {
            Self::Api(error) => error.into_response(),
            Self::InvalidJson => (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "error": "Bad Request",
                    "detail": "JSON inválido no corpo da requisição.",
                    "code": "invalid_json",
                    "status": 400,
                })),
            )
                .into_response(),
            Self::Detail {
                status,
                detail,
                code,
            } => (
                status,
                Json(json!({ "detail": detail, "code": code })),
            )
                .into_response(),
        }
    }
}

// ------------------------------------------------------------------ headers

/// Header interno obrigatório: ausente → 503; não ASCII ou acima do teto → 400.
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

fn json_header(
    headers: &HeaderMap,
    name: &str,
    max_bytes: usize,
    invalid_code: &'static str,
) -> Result<Value, ApiError> {
    let raw = state_header(headers, name, max_bytes, invalid_code)?;
    serde_json::from_str(raw)
        .map_err(|_| ApiError::bad_request(invalid_code, format!("Header {name} deve ser JSON válido.")))
}

fn object_header(
    headers: &HeaderMap,
    name: &str,
    max_bytes: usize,
    invalid_code: &'static str,
) -> Result<Value, ApiError> {
    let value = json_header(headers, name, max_bytes, invalid_code)?;
    if value.is_object() {
        Ok(value)
    } else {
        Err(ApiError::bad_request(
            invalid_code,
            format!("Header {name} deve ser um objeto JSON."),
        ))
    }
}

fn array_header(
    headers: &HeaderMap,
    name: &str,
    max_bytes: usize,
    invalid_code: &'static str,
) -> Result<Vec<Value>, ApiError> {
    match json_header(headers, name, max_bytes, invalid_code)? {
        Value::Array(items) => Ok(items),
        _ => Err(ApiError::bad_request(
            invalid_code,
            format!("Header {name} deve ser um array JSON."),
        )),
    }
}

fn count_header(headers: &HeaderMap, name: &str, code: &'static str) -> Result<u64, ApiError> {
    state_header(headers, name, 20, code)?
        .parse::<u64>()
        .map_err(|_| {
            ApiError::bad_request(
                code,
                format!("Header {name} inválido: esperado um inteiro não negativo."),
            )
        })
}

// ----------------------------------------------------------------- leituras

/// 1. `GET /voice/briefing`.
async fn briefing(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<BriefingResponse>, ApiError> {
    let assistant_name = state_header(
        &headers,
        ASSISTANT_NAME_HEADER,
        256,
        "invalid_assistant_name_header",
    )?
    .to_owned();
    let user_name = state_header(&headers, USER_NAME_HEADER, 256, "invalid_user_name_header")?
        .to_owned();
    let hour: i64 = state_header(&headers, LOCAL_HOUR_HEADER, 8, "invalid_local_hour_header")?
        .parse()
        .ok()
        .filter(|hour| (0..=23).contains(hour))
        .ok_or_else(|| {
            ApiError::bad_request(
                "invalid_local_hour_header",
                format!("Header {LOCAL_HOUR_HEADER} deve ser uma hora entre 0 e 23."),
            )
        })?;
    let pending_approvals = count_header(
        &headers,
        PENDING_APPROVALS_HEADER,
        "invalid_pending_approvals_header",
    )?;
    let open_incidents = count_header(
        &headers,
        OPEN_INCIDENTS_HEADER,
        "invalid_open_incidents_header",
    )?;
    let active_workflows = count_header(
        &headers,
        ACTIVE_WORKFLOWS_HEADER,
        "invalid_active_workflows_header",
    )?;

    let (greeting, briefing_line) = build_contextual_greeting(
        &user_name,
        &assistant_name,
        hour,
        pending_approvals,
        open_incidents,
        active_workflows,
    );
    let quick_prompts = [
        format!("Ei {assistant_name}, qual é o meu briefing completo de hoje?"),
        format!("Ei {assistant_name}, chama a Kira para verificar se há alertas abertos"),
        format!("Ei {assistant_name}, vamos praticar 2 minutos de conversação em inglês"),
        format!("Ei {assistant_name}, envie um comando para o meu notebook verificar o Ollama"),
    ]
    .into_iter()
    .collect();

    Ok(Json(BriefingResponse {
        assistant_name,
        user_name,
        greeting,
        briefing_line,
        pending_approvals,
        open_incidents,
        active_workflows,
        quick_prompts,
        generated_at: now_iso(&state).await?,
    }))
}

#[derive(Debug, Serialize)]
pub struct BriefingResponse {
    assistant_name: String,
    user_name: String,
    greeting: String,
    briefing_line: String,
    pending_approvals: u64,
    open_incidents: u64,
    active_workflows: u64,
    quick_prompts: Vec<String>,
    generated_at: String,
}

/// 4. `GET /voice/local-models`.
async fn local_models() -> Json<LocalModelsResponse> {
    Json(LocalModelsResponse {
        manifest: LOCAL_VOICE_MODEL_MANIFEST.to_vec(),
        piper_configured: std::env::var("PIPER_BIN_PATH")
            .map(|value| !value.is_empty())
            .unwrap_or(false),
    })
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct LocalVoiceModel {
    pub id: &'static str,
    pub engine: &'static str,
    #[serde(rename = "labelPt")]
    pub label_pt: &'static str,
    pub filename: &'static str,
    #[serde(rename = "expectedSha256")]
    pub expected_sha256: &'static str,
    #[serde(rename = "sizeHintMb")]
    pub size_hint_mb: u32,
}

/// `LOCAL_VOICE_MODEL_MANIFEST` de `ttsEngine.ts:201-218`.
pub const LOCAL_VOICE_MODEL_MANIFEST: [LocalVoiceModel; 2] = [
    LocalVoiceModel {
        id: "kokoro-82m",
        engine: "kokoro_local",
        label_pt: "Kokoro-82M PT-BR (ONNX Apache 2.0)",
        filename: "kokoro-v1.0.onnx",
        expected_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        size_hint_mb: 82,
    },
    LocalVoiceModel {
        id: "piper-ptbr",
        engine: "piper_local",
        label_pt: "Piper TTS PT-BR (Faber Medium CPU)",
        filename: "pt_BR-faber-medium.onnx",
        expected_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        size_hint_mb: 64,
    },
];

#[derive(Debug, Serialize)]
pub struct LocalModelsResponse {
    manifest: Vec<LocalVoiceModel>,
    #[serde(rename = "piperConfigured")]
    piper_configured: bool,
}

/// 5. `POST /voice/tts/sentences` (função pura, sem estado).
async fn tts_sentences(
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, VoiceError> {
    let value = parse_json_body(&headers, &body)?;
    let raw = match value.get("text") {
        Some(text) if js_truthy(text) => js_string(text),
        _ => String::new(),
    };
    let sentences = split_speech_sentences(js_trim(&raw));
    Ok(Json(json!({ "sentences": sentences })))
}

/// 8. `GET /push/config`.
async fn push_config_get(headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    Ok(Json(object_header(
        &headers,
        PUSH_CONFIG_HEADER,
        MAX_VOICE_STATE_HEADER_BYTES,
        "invalid_push_config_header",
    )?))
}

/// 11. `GET /companion/state`.
async fn companion_state(headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    Ok(Json(object_header(
        &headers,
        COMPANION_STATE_HEADER,
        MAX_VOICE_STATE_HEADER_BYTES,
        "invalid_companion_state_header",
    )?))
}

/// 16. `GET /companion/script`.
async fn companion_script(headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let payload = object_header(
        &headers,
        COMPANION_SCRIPT_HEADER,
        MAX_VOICE_STATE_HEADER_BYTES,
        "invalid_companion_script_header",
    )?;
    let field = |key: &str| {
        payload
            .get(key)
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or_else(|| {
                ApiError::bad_request(
                    "invalid_companion_script_header",
                    format!("Header {COMPANION_SCRIPT_HEADER} deve conter {key} (string)."),
                )
            })
    };
    let mut out = Map::new();
    out.insert("filename".to_owned(), Value::String(field("filename")?));
    out.insert("script".to_owned(), Value::String(field("script")?));
    out.insert(
        "pairing_code".to_owned(),
        Value::String(field("pairing_code")?),
    );
    Ok(Json(Value::Object(out)))
}

/// 17. `GET /devices`.
async fn devices_get(headers: HeaderMap) -> Result<Json<Value>, ApiError> {
    let payload = object_header(
        &headers,
        DEVICES_STATE_HEADER,
        MAX_VOICE_STATE_HEADER_BYTES,
        "invalid_devices_state_header",
    )?;
    let devices = payload
        .get("devices")
        .filter(|value| value.is_array())
        .cloned()
        .ok_or_else(|| {
            ApiError::bad_request(
                "invalid_devices_state_header",
                format!("Header {DEVICES_STATE_HEADER} deve conter devices (array)."),
            )
        })?;
    let pairing = match payload.get("pairing") {
        Some(value) if value.is_object() || value.is_null() => value.clone(),
        _ => {
            return Err(ApiError::bad_request(
                "invalid_devices_state_header",
                format!("Header {DEVICES_STATE_HEADER} deve conter pairing (objeto)."),
            ))
        }
    };
    let mut out = Map::new();
    out.insert("devices".to_owned(), devices);
    out.insert("pairing".to_owned(), pairing);
    Ok(Json(Value::Object(out)))
}

// ------------------------------------------------------------------ escritas

/// 9. `PUT /push/config` (só com a flag `voice`).
async fn push_config_put(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, VoiceError> {
    let current = object_header(
        &headers,
        PUSH_BRIDGE_CONFIG_HEADER,
        MAX_PUSH_BRIDGE_CONFIG_HEADER_BYTES,
        "invalid_push_bridge_config_header",
    )?;
    let recent = json_header(
        &headers,
        RECENT_PUSH_NOTIFICATIONS_HEADER,
        MAX_RECENT_PUSH_NOTIFICATIONS_HEADER_BYTES,
        "invalid_recent_push_notifications_header",
    )?;
    if !recent.is_array() {
        return Err(ApiError::bad_request(
            "invalid_recent_push_notifications_header",
            format!("Header {RECENT_PUSH_NOTIFICATIONS_HEADER} deve ser um array JSON."),
        )
        .into());
    }
    let patch = parse_json_body(&headers, &body)?;

    let merged = merge_push_config(&current, &patch).map_err(|err| {
        VoiceError::detail(
            StatusCode::BAD_REQUEST,
            format!("URL de webhook inválida: {err}"),
            "api_error",
        )
    })?;

    let config = merged.clone();
    run_voice_write(&state, move |repo| repo.save_push_config(&config)).await?;
    Ok(Json(build_push_config_payload(&merged, &recent)))
}

/// 20. `DELETE /devices/:id` (só com a flag `voice`).
async fn devices_delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, VoiceError> {
    let devices = array_header(
        &headers,
        PAIRED_DEVICES_HEADER,
        MAX_PAIRED_DEVICES_HEADER_BYTES,
        "invalid_paired_devices_header",
    )?;
    let before = devices.len();
    let remaining: Vec<Value> = devices
        .into_iter()
        .filter(|device| device.get("id").and_then(Value::as_str) != Some(id.as_str()))
        .collect();

    let revoked_id = id.clone();
    run_voice_write(&state, move |repo| repo.revoke_paired_device(&revoked_id)).await?;

    let mut out = Map::new();
    out.insert(
        "deleted".to_owned(),
        Value::Bool(remaining.len() < before),
    );
    out.insert("devices".to_owned(), Value::Array(remaining));
    Ok(Json(Value::Object(out)))
}

async fn run_voice_write<T, F>(state: &AppState, op: F) -> Result<T, VoiceError>
where
    T: Send + 'static,
    F: FnOnce(&VoiceRepository) -> Result<T, StorageError> + Send + 'static,
{
    let writer = state.voice_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de voice não configurado (CALMON_RUST_WRITES=voice).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease(|db_path| {
            let repo = VoiceRepository::writable(db_path)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de voice falhou: {err}")))?
    .map_err(|err| VoiceError::Api(err.into_api_error(domain)))
}

// -------------------------------------------------------------- corpo JSON

/// `express.json()`: só interpreta `application/json`; JSON inválido → 400.
fn parse_json_body(headers: &HeaderMap, body: &Bytes) -> Result<Value, VoiceError> {
    let is_json = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(|value| {
            let value = value.to_ascii_lowercase();
            value.starts_with("application/json") || value.contains("+json")
        })
        .unwrap_or(false);
    if !is_json || body.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(body).map_err(|_| VoiceError::InvalidJson)
}

// ------------------------------------------------------- funções puras (Node)

/// `buildContextualGreeting` de `voiceCompanion.ts:97-127`.
pub fn build_contextual_greeting(
    user_name: &str,
    assistant_name: &str,
    hour: i64,
    pending_approvals: u64,
    open_incidents: u64,
    active_workflows: u64,
) -> (String, String) {
    let user_owned = if user_name.is_empty() {
        "você"
    } else {
        user_name
    };
    let trimmed = js_trim(user_owned);
    let name = trimmed.split(' ').next().unwrap_or_default();
    let assistant_owned = if assistant_name.is_empty() {
        "Calmon IA"
    } else {
        assistant_name
    };
    let assistant = js_trim(assistant_owned);

    let salutation = if (5..12).contains(&hour) {
        "Bom dia"
    } else if (12..18).contains(&hour) {
        "Boa tarde"
    } else {
        "Boa noite"
    };
    let greeting = format!("{salutation}, {name}! Aqui é {assistant}. Como está sendo o seu dia?");

    let mut parts: Vec<String> = Vec::new();
    if pending_approvals > 0 {
        parts.push(format!("{pending_approvals} aprovação(ões) pendente(s)"));
    }
    if open_incidents > 0 {
        parts.push(format!("{open_incidents} alerta(s) aberto(s) na Kira Sentinela"));
    }
    if active_workflows > 0 {
        parts.push(format!("{active_workflows} rotina(s) automatizada(s) ativa(s)"));
    }
    let briefing_line = if parts.is_empty() {
        "Tudo tranquilo no seu ecossistema agora — nenhum alerta crítico e nenhuma pendência bloqueando seu dia."
            .to_owned()
    } else {
        format!(
            "Resumo rápido: você tem {}. Posso ler os detalhes ou iniciar uma nova tarefa por voz.",
            parts.join(", ")
        )
    };
    (greeting, briefing_line)
}

/// `\s` do JavaScript (inclui NBSP, ideográfico e BOM; exclui U+0085).
pub fn is_js_space(character: char) -> bool {
    matches!(
        character,
        '\u{0009}'..='\u{000d}'
            | '\u{0020}'
            | '\u{00a0}'
            | '\u{1680}'
            | '\u{2000}'..='\u{200a}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{202f}'
            | '\u{205f}'
            | '\u{3000}'
            | '\u{feff}'
    )
}

/// Marcadores de linha do flag `m` do JS (`\n`, `\r`, U+2028, U+2029`).
fn is_js_line_terminator(character: char) -> bool {
    matches!(character, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

fn js_trim_str(text: &str) -> &str {
    text.trim_matches(is_js_space)
}

/// `formatTextForNaturalSpeech` de `ttsEngine.ts:126-149`.
pub fn format_text_for_natural_speech(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let mut text = raw.to_owned();
    text = replace_fenced_code(&text);
    text = replace_inline_code(&text);
    text = replace_markdown_links(&text);
    text = strip_bare_urls(&text);
    text = replace_markdown_headings(&text);
    text = remove_emphasis_markers(&text);
    text = remove_numeric_citations(&text);
    text = replace_list_markers(&text);
    text = replace_newline_runs(&text);
    text = collapse_dot_space_dot(&text);
    text = collapse_whitespace(&text);
    js_trim_str(&text).to_owned()
}

/// `splitSpeechSentences` de `ttsEngine.ts:154-161`.
pub fn split_speech_sentences(text: &str) -> Vec<String> {
    let clean = format_text_for_natural_speech(text);
    if clean.is_empty() {
        return Vec::new();
    }
    let chars: Vec<char> = clean.chars().collect();
    let mut sentences = Vec::new();
    let mut start = 0;
    let mut index = 1;
    while index < chars.len() {
        if is_js_space(chars[index]) && matches!(chars[index - 1], '.' | '!' | '?') {
            sentences.push(chars[start..index].iter().collect::<String>());
            while index < chars.len() && is_js_space(chars[index]) {
                index += 1;
            }
            start = index;
            continue;
        }
        index += 1;
    }
    sentences.push(chars[start..].iter().collect::<String>());
    sentences
        .into_iter()
        .map(|sentence| js_trim_str(&sentence).to_owned())
        .filter(|sentence| !sentence.is_empty())
        .collect()
}

fn replace_fenced_code(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    loop {
        let Some(start) = rest.find("```") else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..start]);
        let after = &rest[start + 3..];
        let Some(end) = after.find("```") else {
            out.push_str(&rest[start..]);
            break;
        };
        out.push_str(" (código exibido na tela). ");
        rest = &after[end + 3..];
    }
    out
}

fn replace_inline_code(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    loop {
        let Some(start) = rest.find('`') else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('`') {
            Some(end) if end > 0 => {
                out.push_str(&after[..end]);
                rest = &after[end + 1..];
            }
            _ => {
                out.push('`');
                rest = after;
            }
        }
    }
    out
}

fn replace_markdown_links(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find('[') {
        let after = &rest[start + 1..];
        let label_match = after.find(']').filter(|end| *end > 0).map(|end| {
            let label = &after[..end];
            let tail = &after[end + 1..];
            (label, tail)
        });
        if let Some((label, tail)) = label_match {
            if tail.starts_with("(http://") || tail.starts_with("(https://") {
                if let Some(url_end) = tail[1..].find(')') {
                    let url = &tail[1..1 + url_end];
                    if url.starts_with("http://") || url.starts_with("https://") {
                        out.push_str(&rest[..start]);
                        out.push_str(label);
                        rest = &tail[1 + url_end + 1..];
                        continue;
                    }
                }
            }
        }
        out.push_str(&rest[..start + 1]);
        rest = &rest[start + 1..];
    }
    out.push_str(rest);
    out
}

fn strip_bare_urls(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    loop {
        let http = rest.find("http://");
        let https = rest.find("https://");
        let start = match (http, https) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };
        let Some(start) = start else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..start]);
        let mut end = start;
        for (offset, character) in rest[start..].char_indices() {
            if offset > 0 && is_js_space(character) {
                break;
            }
            end = start + offset + character.len_utf8();
        }
        rest = &rest[end..];
    }
    out
}

fn replace_markdown_headings(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let mut index = 0;
    while index < chars.len() {
        let line_start = index == 0 || is_js_line_terminator(chars[index - 1]);
        if line_start {
            let mut hashes = 0;
            while index + hashes < chars.len() && chars[index + hashes] == '#' && hashes < 6 {
                hashes += 1;
            }
            if hashes > 0
                && index + hashes < chars.len()
                && is_js_space(chars[index + hashes])
            {
                let mut next = index + hashes;
                while next < chars.len() && is_js_space(chars[next]) {
                    next += 1;
                }
                index = next;
                continue;
            }
        }
        out.push(chars[index]);
        index += 1;
    }
    out
}

fn remove_emphasis_markers(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let mut index = 0;
    while index < chars.len() {
        let pair: String = chars[index..(index + 2).min(chars.len())].iter().collect();
        if matches!(pair.as_str(), "**" | "__" | "~~") {
            index += 2;
            continue;
        }
        if matches!(chars[index], '*' | '_') {
            index += 1;
            continue;
        }
        out.push(chars[index]);
        index += 1;
    }
    out
}

fn remove_numeric_citations(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let mut index = 0;
    while index < chars.len() {
        if chars[index] == '[' {
            let mut next = index + 1;
            while next < chars.len() && chars[next].is_ascii_digit() {
                next += 1;
            }
            if next > index + 1 && next < chars.len() && chars[next] == ']' {
                index = next + 1;
                continue;
            }
        }
        out.push(chars[index]);
        index += 1;
    }
    out
}

fn replace_list_markers(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let mut index = 0;
    while index < chars.len() {
        let line_start = index == 0 || is_js_line_terminator(chars[index - 1]);
        if line_start {
            let mut marker = index;
            while marker < chars.len() && is_js_space(chars[marker]) {
                marker += 1;
            }
            if marker < chars.len() && matches!(chars[marker], '-' | '*' | '•') {
                let mut next = marker + 1;
                if next < chars.len() && is_js_space(chars[next]) {
                    while next < chars.len() && is_js_space(chars[next]) {
                        next += 1;
                    }
                    out.push(' ');
                    index = next;
                    continue;
                }
            }
        }
        out.push(chars[index]);
        index += 1;
    }
    out
}

fn replace_newline_runs(text: &str) -> String {
    let mut out = String::new();
    let mut previous_newline = false;
    for character in text.chars() {
        if character == '\n' {
            if !previous_newline {
                out.push_str(". ");
            }
            previous_newline = true;
        } else {
            previous_newline = false;
            out.push(character);
        }
    }
    out
}

fn collapse_dot_space_dot(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let mut index = 0;
    while index < chars.len() {
        if chars[index] == '.' {
            let mut next = index + 1;
            while next < chars.len() && is_js_space(chars[next]) {
                next += 1;
            }
            if next < chars.len() && chars[next] == '.' {
                out.push('.');
                index = next + 1;
                continue;
            }
        }
        out.push(chars[index]);
        index += 1;
    }
    out
}

fn collapse_whitespace(text: &str) -> String {
    let mut out = String::new();
    let mut in_space = false;
    for character in text.chars() {
        if is_js_space(character) {
            if !in_space {
                out.push(' ');
                in_space = true;
            }
        } else {
            in_space = false;
            out.push(character);
        }
    }
    out
}

/// `nowIso()` pelo relógio do SQLite (mesmo formato).
async fn now_iso(state: &AppState) -> Result<String, ApiError> {
    use sqlx::Row;
    let storage = state.storage.as_deref().ok_or_else(|| {
        ApiError::service_unavailable("Storage SQLite não configurado para voice.")
    })?;
    let row = storage
        .fetch_optional("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS now", &[])
        .await
        .map_err(|_| ApiError::internal("Falha ao ler o relógio do SQLite."))?;
    row.and_then(|row| row.get::<Option<String>, _>("now"))
        .ok_or_else(|| ApiError::internal("Relógio do SQLite indisponível."))
}

#[cfg(test)]
mod tests {
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use tower::ServiceExt;

    use crate::auth::test_support::{Fixture, FixtureBuilder};
    use crate::{build_app, state::AppState};

    const SESSION: &str = "sess-ana";

    struct Response {
        status: StatusCode,
        json: Value,
    }

    async fn request(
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
        let text = String::from_utf8(body.to_vec()).unwrap();
        Response {
            status,
            json: serde_json::from_str(&text).unwrap_or(Value::Null),
        }
    }

    async fn voice_app() -> (AppState, Fixture) {
        let fixture = FixtureBuilder::new().await.finish().await;
        (
            AppState::new("4.3.0").with_storage(fixture.db.clone()),
            fixture,
        )
    }

    fn briefing_headers() -> Vec<(&'static str, &'static str)> {
        vec![
            ("x-calmon-session", SESSION),
            ("x-calmon-assistant-name", "Calmon"),
            ("x-calmon-user-name", "Alexandre Calmon"),
            ("x-calmon-local-hour", "9"),
            ("x-calmon-pending-approvals", "2"),
            ("x-calmon-open-incidents", "1"),
            ("x-calmon-active-workflows", "3"),
        ]
    }

    #[tokio::test]
    async fn rotas_migradas_sem_sessao_respondem_401() {
        let (state, _fixture) = voice_app().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/voice/briefing"),
            (Method::GET, "/api/v1/voice/local-models"),
            (Method::POST, "/api/v1/voice/tts/sentences"),
            (Method::GET, "/api/v1/push/config"),
            (Method::GET, "/api/v1/companion/state"),
            (Method::GET, "/api/v1/companion/script"),
            (Method::GET, "/api/v1/devices"),
        ] {
            let response = request(state.clone(), method.clone(), uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized", "{method} {uri}");
            assert!(response.json.get("error").is_none(), "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn briefing_monta_saudacao_e_resumo_como_o_express() {
        let (state, _fixture) = voice_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/voice/briefing",
            &briefing_headers(),
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.json["greeting"],
            "Bom dia, Alexandre! Aqui é Calmon. Como está sendo o seu dia?"
        );
        assert_eq!(
            response.json["briefing_line"],
            "Resumo rápido: você tem 2 aprovação(ões) pendente(s), 1 alerta(s) aberto(s) na Kira Sentinela, 3 rotina(s) automatizada(s) ativa(s). Posso ler os detalhes ou iniciar uma nova tarefa por voz."
        );
        assert_eq!(response.json["quick_prompts"].as_array().unwrap().len(), 4);
        let keys: Vec<&str> = response
            .json
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            vec![
                "assistant_name",
                "user_name",
                "greeting",
                "briefing_line",
                "pending_approvals",
                "open_incidents",
                "active_workflows",
                "quick_prompts",
                "generated_at",
            ]
        );
    }

    #[tokio::test]
    async fn briefing_sem_header_responde_503_e_hora_invalida_400() {
        let (state, _fixture) = voice_app().await;
        let missing = request(
            state.clone(),
            Method::GET,
            "/api/v1/voice/briefing",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::SERVICE_UNAVAILABLE);

        let mut headers = briefing_headers();
        headers.retain(|(name, _)| *name != "x-calmon-local-hour");
        headers.push(("x-calmon-local-hour", "24"));
        let invalid = request(state, Method::GET, "/api/v1/voice/briefing", &headers, None).await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "invalid_local_hour_header");
    }

    #[test]
    fn saudacao_cobre_as_tres_faixas_e_limites() {
        use super::build_contextual_greeting;
        assert!(build_contextual_greeting("Ana", "Calmon", 5, 0, 0, 0)
            .0
            .starts_with("Bom dia, Ana!"));
        assert!(build_contextual_greeting("Ana", "Calmon", 11, 0, 0, 0)
            .0
            .starts_with("Bom dia, Ana!"));
        assert!(build_contextual_greeting("Ana", "Calmon", 12, 0, 0, 0)
            .0
            .starts_with("Boa tarde, Ana!"));
        assert!(build_contextual_greeting("Ana", "Calmon", 18, 0, 0, 0)
            .0
            .starts_with("Boa noite, Ana!"));
        let (_, line) = build_contextual_greeting("", "", 4, 0, 0, 0);
        assert!(line.starts_with("Tudo tranquilo"));
        assert!(build_contextual_greeting("   ", "Calmon", 4, 0, 0, 0)
            .0
            .starts_with("Boa noite, !"));
    }

    #[tokio::test]
    async fn local_models_devolve_o_manifesto_do_engine() {
        let (state, _fixture) = voice_app().await;
        let response = request(
            state,
            Method::GET,
            "/api/v1/voice/local-models",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["manifest"].as_array().unwrap().len(), 2);
        assert_eq!(response.json["manifest"][0]["id"], "kokoro-82m");
        assert_eq!(response.json["manifest"][0]["labelPt"], "Kokoro-82M PT-BR (ONNX Apache 2.0)");
        assert_eq!(response.json["manifest"][0]["sizeHintMb"], 82);
        assert_eq!(response.json["piperConfigured"], false);
    }

    #[tokio::test]
    async fn sentences_quebra_textos_como_o_express() {
        let (state, _fixture) = voice_app().await;
        for (text, expected) in [
            (
                "```js\nconst x = 1;\n``` Depois **fale** isso: [doc](https://a.com/x) e veja https://b.com/y agora.",
                json!(["(código exibido na tela).", "Depois fale isso: doc e veja agora."]),
            ),
            (
                "# Título\n- item um\n- item dois\nTexto   com   espaços.",
                json!(["Título.", "item um.", "item dois.", "Texto com espaços."]),
            ),
            (
                "Olá!  Tudo bem? Sim... vamos lá.",
                json!(["Olá!", "Tudo bem?", "Sim..", "vamos lá."]),
            ),
            (
                "Use `npm run x` e `y` no terminal [1].",
                json!(["Use npm run x e y no terminal ."]),
            ),
            ("a``b `c` d", json!(["a`b c` d"])),
            (
                "##\nTexto depois de heading vazio",
                json!(["Texto depois de heading vazio"]),
            ),
            (
                "1. primeiro\n   - sub item\n• bullet",
                json!(["1.", "primeiro.", "sub item.", "bullet"]),
            ),
        ] {
            let response = request(
                state.clone(),
                Method::POST,
                "/api/v1/voice/tts/sentences",
                &[("x-calmon-session", SESSION)],
                Some(&json!({ "text": text }).to_string()),
            )
            .await;
            assert_eq!(response.status, StatusCode::OK, "{text}");
            assert_eq!(response.json["sentences"], expected, "{text}");
        }
    }

    #[tokio::test]
    async fn sentences_com_texto_ausente_devolve_lista_vazia_e_json_invalido_400() {
        let (state, _fixture) = voice_app().await;
        let empty = request(
            state.clone(),
            Method::POST,
            "/api/v1/voice/tts/sentences",
            &[("x-calmon-session", SESSION)],
            Some("{}"),
        )
        .await;
        assert_eq!(empty.status, StatusCode::OK);
        assert_eq!(empty.json, json!({ "sentences": [] }));

        let invalid = request(
            state,
            Method::POST,
            "/api/v1/voice/tts/sentences",
            &[("x-calmon-session", SESSION)],
            Some("{nao-e-json"),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "invalid_json");
    }

    #[tokio::test]
    async fn leituras_de_estado_repassam_o_header() {
        let (state, _fixture) = voice_app().await;
        let payload = json!({ "web_push_enabled": true, "channels": { "task_completed": true } });
        let response = request(
            state.clone(),
            Method::GET,
            "/api/v1/push/config",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-push-config", &payload.to_string()),
            ],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json, payload);

        let missing = request(
            state.clone(),
            Method::GET,
            "/api/v1/push/config",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(missing.status, StatusCode::SERVICE_UNAVAILABLE);

        let invalid = request(
            state,
            Method::GET,
            "/api/v1/push/config",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-push-config", "[]"),
            ],
            None,
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(invalid.json["code"], "invalid_push_config_header");
    }

    #[tokio::test]
    async fn companion_state_script_e_devices_repassam_o_payload() {
        let (state, _fixture) = voice_app().await;
        let companion = json!({
            "pairing_code": "ABCD-1234",
            "pairing_url": "http://127.0.0.1:3000/companion?pair=ABCD-1234",
            "qr_payload": "{\"hub\":\"http://127.0.0.1:3000\"}",
            "expires_at": "2026-01-01T00:00:00.000Z",
            "devices": [],
            "commands": []
        });
        let response = request(
            state.clone(),
            Method::GET,
            "/api/v1/companion/state",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-companion-state", &companion.to_string()),
            ],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json, companion);

        let script = json!({
            "filename": "calmon-companion.mjs",
            "script": "#!/usr/bin/env node\nconsole.log('ok');",
            "pairing_code": "ABCD-1234"
        });
        let response = request(
            state.clone(),
            Method::GET,
            "/api/v1/companion/script",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-companion-script", &script.to_string()),
            ],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json, script);

        let devices = json!({
            "devices": [{ "id": "dev_1", "name": "Celular" }],
            "pairing": { "pairing_code": "ABCD-1234" }
        });
        let response = request(
            state,
            Method::GET,
            "/api/v1/devices",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-devices-state", &devices.to_string()),
            ],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json, devices);
    }

    #[tokio::test]
    async fn escritas_nao_sao_expostas_sem_a_flag() {
        let (state, _fixture) = voice_app().await;
        let put = request(
            state.clone(),
            Method::PUT,
            "/api/v1/push/config",
            &[("x-calmon-session", SESSION)],
            Some("{}"),
        )
        .await;
        assert_eq!(put.status, StatusCode::METHOD_NOT_ALLOWED);

        let delete = request(
            state,
            Method::DELETE,
            "/api/v1/devices/dev_1",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(delete.status, StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn rotas_adiadas_nao_existem_no_axum() {
        let (state, _fixture) = voice_app().await;
        for (method, uri) in [
            (Method::POST, "/api/v1/voice/converse"),
            (Method::GET, "/api/v1/voice/engines"),
            (Method::POST, "/api/v1/voice/tts"),
            (Method::POST, "/api/v1/voice/transcribe"),
            (Method::POST, "/api/v1/push/test"),
            (Method::POST, "/api/v1/companion/pair"),
            (Method::POST, "/api/v1/companion/heartbeat"),
            (Method::POST, "/api/v1/companion/commands"),
            (Method::POST, "/api/v1/companion/commands/rcmd_1/decide"),
            (Method::POST, "/api/v1/devices/pair/init"),
            (Method::POST, "/api/v1/devices/pair/confirm"),
            (Method::POST, "/api/v1/android-app/preview"),
            (Method::POST, "/api/v1/android-app/package.zip"),
        ] {
            let response = request(
                state.clone(),
                method.clone(),
                uri,
                &[("x-calmon-session", SESSION)],
                Some("{}"),
            )
            .await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{method} {uri}");
        }
    }

    fn voice_writer(
        db: &std::path::Path,
        timeout_ms: u64,
    ) -> (
        std::sync::Arc<crate::writer::DomainWriter>,
        tempfile::TempDir,
    ) {
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "voice",
            db,
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(timeout_ms),
        );
        (std::sync::Arc::new(writer), lease_dir)
    }

    async fn writable_app() -> (AppState, Fixture, tempfile::TempDir) {
        let builder = FixtureBuilder::new().await;
        sqlx::query(
            "CREATE TABLE app_state_snapshots (
                namespace TEXT PRIMARY KEY,
                payload_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
             );
             CREATE TABLE paired_devices (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                platform TEXT NOT NULL DEFAULT 'android',
                model TEXT NOT NULL DEFAULT 'Android',
                os_version TEXT NOT NULL DEFAULT 'Android 15',
                status TEXT NOT NULL DEFAULT 'online',
                token_hint TEXT NOT NULL,
                paired_at TEXT NOT NULL,
                last_seen TEXT NOT NULL,
                revoked_at TEXT
             )",
        )
        .execute(builder.pool())
        .await
        .unwrap();
        let fixture = builder.finish().await;
        let (writer, lease) = voice_writer(fixture.db.path(), 500);
        (
            AppState::new("4.3.0")
                .with_storage(fixture.db.clone())
                .with_voice_writer(writer),
            fixture,
            lease,
        )
    }

    #[tokio::test]
    async fn push_config_grava_snapshot_sob_lease() {
        let (state, fixture, _lease) = writable_app().await;
        let config = json!({
            "web_push_enabled": true,
            "telegram_enabled": false,
            "telegram_chat_id": "",
            "telegram_bot_token": "123456789:segredo",
            "webhook_url": "",
            "channels": {
                "task_completed": true,
                "assistant_message": true,
                "sentinel_alert": true,
                "approval_required": true
            }
        });
        let response = request(
            state,
            Method::PUT,
            "/api/v1/push/config",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-push-bridge-config", &config.to_string()),
                ("x-calmon-recent-push-notifications", "[]"),
            ],
            Some(
                &json!({
                    "web_push_enabled": false,
                    "webhook_url": "https://example.com/hook",
                    "channels": { "task_completed": false }
                })
                .to_string(),
            ),
        )
        .await;

        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["web_push_enabled"], false);
        assert_eq!(response.json["webhook_url"], "https://example.com/hook");
        assert_eq!(response.json["channels"]["task_completed"], false);
        assert_eq!(response.json["telegram_bot_masked"], "1234••••••redo");
        assert!(response.json.get("telegram_bot_token").is_none());

        let repo = calmon_storage::VoiceRepository::writable(fixture.db.path()).unwrap();
        let saved: String = repo
            .connection()
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = 'push_bridge_config'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let saved: Value = serde_json::from_str(&saved).unwrap();
        assert_eq!(saved["webhook_url"], "https://example.com/hook");
        assert_eq!(saved["telegram_bot_token"], "123456789:segredo");
    }

    #[tokio::test]
    async fn push_config_recusa_webhook_local_e_nao_grava() {
        let (state, fixture, _lease) = writable_app().await;
        let config = json!({ "web_push_enabled": true, "channels": {} });
        let response = request(
            state,
            Method::PUT,
            "/api/v1/push/config",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-push-bridge-config", &config.to_string()),
                ("x-calmon-recent-push-notifications", "[]"),
            ],
            Some(&json!({ "webhook_url": "http://127.0.0.1/hook" }).to_string()),
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.json["code"], "api_error");
        assert!(response
            .json["detail"]
            .as_str()
            .unwrap()
            .starts_with("URL de webhook inválida:"));

        let repo = calmon_storage::VoiceRepository::writable(fixture.db.path()).unwrap();
        let count: i64 = repo
            .connection()
            .query_row(
                "SELECT COUNT(*) FROM app_state_snapshots WHERE namespace = 'push_bridge_config'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);
    }

    #[tokio::test]
    async fn devices_delete_revoga_e_devolve_a_lista_filtrada() {
        let (state, fixture, _lease) = writable_app().await;
        let repo = calmon_storage::VoiceRepository::writable(fixture.db.path()).unwrap();
        repo.connection()
            .execute(
                "INSERT INTO paired_devices (id, name, token_hint, paired_at, last_seen)
                 VALUES ('dev_1', 'Celular', 'ks_1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'),
                        ('dev_2', 'Tablet', 'ks_2', '2026-01-02T00:00:00.000Z', '2026-01-02T00:00:00.000Z')",
                [],
            )
            .unwrap();
        drop(repo);

        let devices = json!([
            { "id": "dev_2", "name": "Tablet" },
            { "id": "dev_1", "name": "Celular" }
        ]);
        let response = request(
            state.clone(),
            Method::DELETE,
            "/api/v1/devices/dev_1",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-paired-devices", &devices.to_string()),
            ],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["deleted"], true);
        assert_eq!(response.json["devices"], json!([{ "id": "dev_2", "name": "Tablet" }]));

        let repo = calmon_storage::VoiceRepository::writable(fixture.db.path()).unwrap();
        let revoked: Option<String> = repo
            .connection()
            .query_row(
                "SELECT revoked_at FROM paired_devices WHERE id = 'dev_1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(revoked.is_some());

        // Já revogado/ausente da memória: `deleted:false`, mas a rota não falha.
        let again = request(
            state,
            Method::DELETE,
            "/api/v1/devices/dev_1",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-paired-devices", "[]"),
            ],
            None,
        )
        .await;
        assert_eq!(again.status, StatusCode::OK);
        assert_eq!(again.json["deleted"], false);
        assert_eq!(again.json["devices"], json!([]));
    }

    #[tokio::test]
    async fn segundo_escritor_e_recusado_pelo_lease() {
        let (state, fixture, _lease) = writable_app().await;
        let lease_dir = tempfile::tempdir().unwrap();
        let writer = crate::writer::DomainWriter::new(
            "voice",
            fixture.db.path(),
            std::sync::Arc::new(calmon_storage::WriterCoordinator::new(lease_dir.path())),
            std::time::Duration::from_millis(150),
        );
        let state = state.with_voice_writer(std::sync::Arc::new(writer));
        let held = calmon_storage::WriterCoordinator::new(lease_dir.path())
            .acquire(calmon_storage::WriterMode::Rust)
            .unwrap();
        let response = request(
            state,
            Method::DELETE,
            "/api/v1/devices/dev_1",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-paired-devices", "[]"),
            ],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }
}
