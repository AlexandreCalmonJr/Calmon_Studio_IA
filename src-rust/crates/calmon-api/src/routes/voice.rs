//! Domínio `voice` (`server/routes/voiceCompanionRouter.ts`) — Lote R da Fase 4.
//!
//! ## Enumeração das 22 rotas
//!
//! | # | Rota | Auth | Estado Node / SQLite / IA / WS | Corpo/resposta | Situação |
//! |---|---|---|---|---|---|
//! | 1 | `GET /voice/briefing` | sessão | `userProfiles`, `approvals`, `sentinelIncidents`, `savedWorkflows` (headers) + função pura | 200 `{assistant_name,user_name,greeting,briefing_line,pending_approvals,open_incidents,active_workflows,quick_prompts,generated_at}` | **migrada** |
//! | 2 | `POST /voice/converse` | sessão | IA (`runHybridInference`) + estado do Node | `{transcript,practice_mode,attachment_*}` → `{reply,detected_wake_word,...,timestamp}`; 400 | adiada (IA) |
//! | 3 | `GET /voice/engines` | sessão | probes HTTP de Kokoro (`KOKORO_TTS_URL`) e do worker Python | 200 `{engines,voices,localStatus,manifest}` | **migrada** |
//! | 4 | `GET /voice/local-models` | sessão | constante + `PIPER_BIN_PATH` | 200 `{manifest,piperConfigured}` | **migrada** |
//! | 5 | `POST /voice/tts/sentences` | sessão | função pura (`splitSpeechSentences`) | `{text}` → `{sentences}` | **migrada** |
//! | 6 | `POST /voice/tts` | sessão | worker local `/tts` (nuvem adiada) | `{text,model,voice,speed}` → áudio base64 normalizado; 400 | **migrada** |
//! | 7 | `POST /voice/transcribe` | sessão + rate limit | worker local `/voice/transcribe` (nuvem adiada) + áudio base64 (10 MB) | `{audio_base64,mime_type,language}` → `{text,...}`; 400/422/429 | **migrada** |
//! | 8 | `GET /push/config` | sessão | `pushBridgeConfig` + notificações (header) | 200 payload de `getPushConfigPayload()` | **migrada** |
//! | 9 | `PUT /push/config` | sessão | grava `push_bridge_config` + memória | patch → mesmo payload; 400 | **migrada sob flag** |
//! | 10 | `POST /push/test` | sessão | memória (`CompanionState`) + WebSocket `push_notification` | `{channel,title,body}` → `{notification,config}` | **migrada** (evento best-effort) |
//! | 11 | `GET /companion/state` | sessão | pareamento/dispositivos/comandos (header) + estado local | 200 `{pairing_code,pairing_url,qr_payload,expires_at,devices,commands}` | **migrada** |
//! | 12 | `POST /companion/pair` | sessão | código efêmero em `CompanionState` | `{}` → mesmo payload de 11 | **migrada** |
//! | 13 | `POST /companion/heartbeat` | auth própria (sessão/código/token) | `CompanionState` + WebSocket | `{pairing_code,device_token,device_name,cpu_percent,...}` → `{ok,vault_locked,pending_commands}`; 401 | **migrada** |
//! | 14 | `POST /companion/commands` | sessão | memória + auditoria + WebSocket | `{command,device_id,source}` → `{command,state}`; 400/403 | adiada (estado do Node) |
//! | 15 | `POST /companion/commands/:id/decide` | sessão | memória + WebSocket | `{decision}` → `{command,state}`; 404/403 | adiada (estado do Node) |
//! | 16 | `GET /companion/script` | sessão | script gerado no Node (host + código) via header | `?device_name` → `{filename,script,pairing_code}` | **migrada** |
//! | 17 | `GET /devices` | sessão | dispositivos + sessão de pareamento (header) + estado local | 200 `{devices,pairing}` | **migrada** |
//! | 18 | `POST /devices/pair/init` | sessão | memória (sessão de pareamento) | `{serverUrl,brainName,assistantName}` → sessão; 400 | **migrada** |
//! | 19 | `POST /devices/pair/confirm` | sessão | memória + grava `paired_devices` | `{pairingCode,deviceName,model,osVersion}` → 201 `{device,devices,pairing}`; 400 | **migrada sob flag** |
//! | 20 | `DELETE /devices/:id` | sessão | grava `paired_devices` + memória | `{deleted,devices}` | **migrada sob flag** |
//! | 21 | `POST /android-app/preview` | sessão | ZIP em memória + HTML de preview | config → `{config,files,preview_html,zip_size_bytes,filename}`; 400 | adiada (binário/estado) |
//! | 22 | `POST /android-app/package.zip` | sessão | download ZIP binário | config → `application/zip`; 400 | adiada (binário) |
//!
//! ## Fronteira
//!
//! As 5 adiadas dependem de IA (`converse`), do estado de comandos remotos do
//! Node (`commands`, `decide`) ou de ZIP binário (`android-app/*`).
//!
//! ## Companion migrado
//!
//! `push/test`, `companion/pair`, `companion/heartbeat`, `devices/pair/init` e
//! `devices/pair/confirm` usam [`crate::state::CompanionState`] (memória do
//! processo, como o `serverState` do Node). Os GETs do domínio continuam lendo
//! o payload do proxy por header e sobrepõem o que este processo mutou (código
//! de pareamento, sessão ativa, dispositivos e pushes recentes). O heartbeat
//! autentica por sessão (opcional), código de pareamento ativo ou token de
//! dispositivo pareado, como o Express. `devices/pair/confirm` grava a linha em
//! `paired_devices` pelo lease do domínio `voice`, então exige a flag.
//!
//! ## Voz local (TTS/STT) e catálogo
//!
//! `POST /voice/tts` e `POST /voice/transcribe` falam com o worker FastAPI
//! local (`calmon_services::python_worker`): `/tts` e `/voice/transcribe`. A
//! cascata do Node tem provedores de nuvem que exigem chave/rede externa e
//! ficam adiados: no TTS, Kokoro HTTP direto (`KOKORO_TTS_URL`), Google Chirp 3,
//! ElevenLabs Flash, Cartesia Sonic, OpenAI TTS e Edge Neural; no STT, Groq,
//! OpenAI e Gemini. Sem motor disponível o Node devolve o fallback do TTS
//! (`{audioBase64:null, mimeType:'audio/mpeg', provider:'none', fallback:true}`,
//! que o navegador lê em voz alta) e o 422 da transcrição; o Axum reproduz
//! esses desfechos. `GET /voice/engines` sonda `/health` do Kokoro (800 ms) e do
//! worker (600 ms) como o Node; serviço fora do ar vira
//! `nao_iniciado`/`nao_configurado`.
//!
//! Diferenças declaradas: o cooldown de 60 s após 503 do worker no TTS
//! (`sidecarUnavailableUntilMs`) é estado de módulo do Node e não foi portado;
//! os timeouts do worker são os do cliente Rust (`LONG_TIMEOUT_MS`, 30 s) em
//! vez dos 6 s/12 s do Node; e o corpo do `/voice/transcribe` aceita até 12 MiB
//! no Axum (o parser do Node corta em 8 MiB, abaixo do teto de 10 MB do
//! handler), o que deixa o 400 de áudio grande observável.
//!
//! ## Estado via headers internos (o Node segue fonte da verdade)
//!
//! O proxy serializa o que a rota Express leria da memória e o Axum re-serializa
//! na mesma ordem. Header ausente → **503** (o proxy cai no Express);
//! inválido/acima do teto → **400**; estado grande é OMITIDO, nunca truncado.
//!
//! ## Escrita
//!
//! `PUT /push/config`, `DELETE /devices/:id`, `POST /devices/pair/confirm` e as
//! rotas de estado do companion (`push/test`, `companion/pair|heartbeat`,
//! `devices/pair/init`) existem aqui só com `CALMON_RUST_WRITES` contendo
//! `voice`: lease → epoch → conexão gravável → `BEGIN IMMEDIATE` → operação →
//! fecha → libera (o pair/confirm grava `paired_devices`). Sem a flag o Express
//! atende.
//!
//! ## Perfis de voz e transcrições (domínio Rust, dono das próprias tabelas)
//!
//! Rotas novas, sem equivalente no Express, sempre por sessão:
//!
//! | Rota | Resposta |
//! |---|---|
//! | `GET /voice/profiles` | `{profiles}` (só do usuário) |
//! | `POST /voice/profiles` | 201 `{profile}`; 400 |
//! | `PUT /voice/profiles/:id` | 200 `{profile}`; 400/404 |
//! | `DELETE /voice/profiles/:id` | `{deleted,id,profiles}`; 404 |
//! | `GET /voice/transcripts` | `{transcripts}` (últimas 30, mais recentes primeiro) |
//! | `POST /voice/transcripts` | 201 `{transcript}`; 400 |
//! | `DELETE /voice/transcripts/:id` | `{deleted,id}`; 404 |
//!
//! As leituras abrem o SQLite em modo READ-ONLY e sempre existem; as escritas
//! seguem a mesma regra do lease `voice`. Isolamento por `owner_user_id` (o
//! username da sessão): id de outro usuário responde 404, nunca 403. Teto de 20
//! perfis e 30 transcrições por usuário: ao passar, **400** de limite (nada é
//! descartado em silêncio). `speed` é clampado em 0.75–1.8 e o máximo de um
//! perfil default por usuário é mantido no mesmo lease (e por índice parcial).

use std::sync::MutexGuard;

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Extension, Json, Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::Router;
use calmon_services::python_worker::{call_worker_route, PythonWorker, PythonWorkerConfig};
use calmon_storage::{
    build_push_config_payload, js_len, js_number, js_slice, js_string, js_trim, js_truthy,
    merge_push_config, StorageError, VoiceDataError, VoiceRepository,
};
use serde::Serialize;
use serde_json::{json, Map, Value};
use sqlx::Row;

use crate::auth::{
    csrf_origin_guard, lookup_session, require_password_change_cleared, require_session,
    SessionUser,
};
use crate::control_plane::clock::{
    base36, format_iso_ms, parse_iso_ms, system_now_ms, IdSource, OsIdSource,
};
use crate::error::ApiError;
use crate::event_bridge::RealtimeEvent;
use crate::state::{AppState, CompanionState};
use crate::writer::DomainWriteError;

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

/// URL default do Kokoro (mesma de `audioSynthesis.ts`/`voiceCompanionRouter.ts`).
pub const DEFAULT_KOKORO_TTS_URL: &str = "http://127.0.0.1:8880";
/// Timeout da sonda `/health` do Kokoro em `GET /voice/engines`.
pub const KOKORO_HEALTH_TIMEOUT_MS: u64 = 800;
/// Timeout da sonda `/health` do worker Python em `GET /voice/engines`.
pub const SIDECAR_HEALTH_TIMEOUT_MS: u64 = 600;
/// `rawText.slice(0, 1200)` do `POST /voice/tts`.
pub const TTS_TEXT_MAX_UNITS: usize = 1_200;
/// Teto de `audio_base64` do `POST /voice/transcribe` (10 MB de caracteres).
pub const MAX_AUDIO_BASE64_CHARS: usize = 10 * 1024 * 1024;
/// Limite de corpo do Axum para o áudio (12 MiB): acima do teto de 10 MB do
/// handler, para o 400 do Node continuar observável.
pub const MAX_TRANSCRIBE_BODY_BYTES: usize = 12 * 1024 * 1024;
/// `RATE_LIMITS.voiceTranscribe` (20 por minuto).
pub const VOICE_TRANSCRIBE_RATE_LIMIT: u32 = 20;
/// Janela do rate limit de `POST /voice/transcribe`.
pub const VOICE_TRANSCRIBE_WINDOW_MS: u64 = 60_000;

pub fn router(state: AppState) -> Router<AppState> {
    let writes_enabled = state.voice_writer.is_some();

    let push_config = if writes_enabled {
        get(push_config_get).put(push_config_put)
    } else {
        get(push_config_get)
    };

    let mut routes = Router::new()
        .route("/api/v1/voice/briefing", get(briefing))
        .route("/api/v1/voice/engines", get(voice_engines))
        .route("/api/v1/voice/local-models", get(local_models))
        .route("/api/v1/voice/profiles", get(voice_profiles_list))
        .route("/api/v1/voice/transcripts", get(voice_transcripts_list))
        .route("/api/v1/voice/tts", post(voice_tts))
        .route("/api/v1/voice/tts/sentences", post(tts_sentences))
        .route(
            "/api/v1/voice/transcribe",
            post(voice_transcribe).layer(DefaultBodyLimit::max(MAX_TRANSCRIBE_BODY_BYTES)),
        )
        .route("/api/v1/push/config", push_config)
        .route("/api/v1/companion/state", get(companion_state))
        .route("/api/v1/companion/script", get(companion_script))
        .route("/api/v1/devices", get(devices_get));
    if writes_enabled {
        routes = routes
            .route("/api/v1/push/test", post(push_test))
            .route("/api/v1/companion/pair", post(companion_pair))
            .route("/api/v1/devices/pair/init", post(devices_pair_init))
            .route("/api/v1/devices/pair/confirm", post(devices_pair_confirm))
            .route(
                "/api/v1/devices/{id}",
                axum::routing::delete(devices_delete),
            )
            .route("/api/v1/voice/profiles", post(voice_profile_create))
            .route(
                "/api/v1/voice/profiles/{id}",
                put(voice_profile_update).delete(voice_profile_delete),
            )
            .route("/api/v1/voice/transcripts", post(voice_transcript_create))
            .route(
                "/api/v1/voice/transcripts/{id}",
                axum::routing::delete(voice_transcript_delete),
            );
    }

    let session_routes = routes
        .route_layer(middleware::from_fn(require_password_change_cleared))
        .route_layer(middleware::from_fn(csrf_origin_guard))
        .route_layer(middleware::from_fn_with_state(state, require_session));

    // O heartbeat tem autenticação própria (sessão OPCIONAL, código de
    // pareamento ou token de dispositivo): fica fora dos guards de sessão.
    let heartbeat = if writes_enabled {
        Router::new().route("/api/v1/companion/heartbeat", post(companion_heartbeat))
    } else {
        Router::new()
    };
    heartbeat.merge(session_routes)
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
    /// Corpo `{error, code}` (handlers que respondem `res.json({error})` e
    /// recebem o code do wrapper da API).
    ErrorField {
        status: StatusCode,
        error: String,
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

    fn error_field(status: StatusCode, error: impl Into<String>, code: &'static str) -> Self {
        Self::ErrorField {
            status,
            error: error.into(),
            code,
        }
    }
}

impl From<ApiError> for VoiceError {
    fn from(value: ApiError) -> Self {
        Self::Api(value)
    }
}

impl From<VoiceDataError> for VoiceError {
    fn from(value: VoiceDataError) -> Self {
        match value {
            VoiceDataError::Validation(detail) => {
                VoiceError::detail(StatusCode::BAD_REQUEST, detail, "api_error")
            }
            VoiceDataError::Limit { kind, max } => VoiceError::detail(
                StatusCode::BAD_REQUEST,
                format!("Limite de {max} {kind} por usuário atingido."),
                "limit_reached",
            ),
            VoiceDataError::Storage(err) => {
                ApiError::internal(format!("Falha ao acessar os dados de voz: {err}")).into()
            }
        }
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
            } => (status, Json(json!({ "detail": detail, "code": code }))).into_response(),
            Self::ErrorField {
                status,
                error,
                code,
            } => (status, Json(json!({ "error": error, "code": code }))).into_response(),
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
    serde_json::from_str(raw).map_err(|_| {
        ApiError::bad_request(invalid_code, format!("Header {name} deve ser JSON válido."))
    })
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
    let user_name =
        state_header(&headers, USER_NAME_HEADER, 256, "invalid_user_name_header")?.to_owned();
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
async fn tts_sentences(headers: HeaderMap, body: Bytes) -> Result<Json<Value>, VoiceError> {
    let value = parse_json_body(&headers, &body)?;
    let raw = match value.get("text") {
        Some(text) if js_truthy(text) => js_string(text),
        _ => String::new(),
    };
    let sentences = split_speech_sentences(js_trim(&raw));
    Ok(Json(json!({ "sentences": sentences })))
}

// ---------------------------------------------------------- voz local (TTS/STT)

/// Configuração do worker: a injetada no estado ou, em produção, a do ambiente.
pub(crate) fn worker_config(state: &AppState) -> PythonWorkerConfig {
    match state.python_worker.as_deref() {
        Some(config) => config.clone(),
        None => PythonWorkerConfig::from_env(),
    }
}

/// `GET {url}/health` com timeout curto: `None` quando o serviço não responde.
async fn probe_health(config: &PythonWorkerConfig, timeout_ms: u64) -> Option<Value> {
    call_worker_route(config, "/health", "GET", None, Some(timeout_ms)).await
}

/// 3. `GET /voice/engines`: catálogo de vozes + sondas do Kokoro e do worker.
async fn voice_engines(State(state): State<AppState>) -> Json<Value> {
    let kokoro_url = std::env::var("KOKORO_TTS_URL")
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_KOKORO_TTS_URL.to_owned());
    let kokoro_config = PythonWorkerConfig::new(kokoro_url);
    let sidecar_config = worker_config(&state);

    // Node sonda em sequência; em paralelo o pior caso cai de 1,4 s para 800 ms.
    let (kokoro_probe, sidecar_probe) = tokio::join!(
        probe_health(&kokoro_config, KOKORO_HEALTH_TIMEOUT_MS),
        probe_health(&sidecar_config, SIDECAR_HEALTH_TIMEOUT_MS),
    );
    let kokoro_online = kokoro_probe.is_some();
    let sidecar_online = sidecar_probe.is_some();
    let sidecar_payload = sidecar_probe.unwrap_or(Value::Null);

    // `payload.sidecar?.embeddings || payload.embeddings || 'fallback'`.
    let sidecar_embeddings = sidecar_payload
        .get("sidecar")
        .and_then(|sidecar| sidecar.get("embeddings"))
        .filter(|value| js_truthy(value))
        .or_else(|| {
            sidecar_payload
                .get("embeddings")
                .filter(|value| js_truthy(value))
        })
        .map(js_string)
        .unwrap_or_else(|| "fallback".to_owned());
    // `payload.sidecar?.tts || payload.tts || {}`.
    let sidecar_tts = sidecar_payload
        .get("sidecar")
        .and_then(|sidecar| sidecar.get("tts"))
        .filter(|value| js_truthy(value))
        .or_else(|| sidecar_payload.get("tts").filter(|value| js_truthy(value)))
        .cloned()
        .unwrap_or_else(|| json!({}));
    let tts_flag = |name: &str| sidecar_tts.get(name).map(js_truthy).unwrap_or(false);
    let piper_bin = std::env::var("PIPER_BIN_PATH")
        .map(|value| !value.is_empty())
        .unwrap_or(false);

    Json(json!({
        "engines": voice_engine_labels_pt(),
        "voices": voice_catalog_pt_br(),
        "localStatus": {
            "kokoro_local": if kokoro_online || tts_flag("kokoro_onnx") { "online" } else { "nao_iniciado" },
            "piper_local": if piper_bin || tts_flag("piper") { "configurado" } else { "nao_configurado" },
            "python_sidecar": if sidecar_online { "online" } else { "nao_iniciado" },
            "embeddings": sidecar_embeddings,
        },
        "manifest": LOCAL_VOICE_MODEL_MANIFEST.to_vec(),
    }))
}

/// 6. `POST /voice/tts`: sintetiza pelo worker local.
///
/// Só os motores locais (`kokoro_local`/`piper_local`) chamam o worker, como no
/// Node; os motores de nuvem (Google/ElevenLabs/Cartesia/OpenAI) e o Edge
/// Neural ficam adiados, então o desfecho é o fallback que o navegador lê.
async fn voice_tts(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, VoiceError> {
    let value = parse_json_body(&headers, &body)?;
    // `String(req.body?.text || '').trim().slice(0, 1200)`.
    let raw = match value.get("text") {
        Some(text) if js_truthy(text) => js_string(text),
        _ => String::new(),
    };
    let raw = js_slice(js_trim(&raw), TTS_TEXT_MAX_UNITS);
    let text = format_text_for_natural_speech(&raw);
    if text.is_empty() {
        return Err(VoiceError::detail(
            StatusCode::BAD_REQUEST,
            "Texto vazio para síntese de voz.",
            "api_error",
        ));
    }

    // `String(req.body?.model || '')`, `String(req.body?.voice || 'female_1')`.
    let engine = match value.get("model") {
        Some(model) if js_truthy(model) => js_trim(&js_string(model)).to_owned(),
        _ => String::new(),
    };
    let voice = match value.get("voice") {
        Some(voice) if js_truthy(voice) => js_trim(&js_string(voice)).to_owned(),
        _ => "female_1".to_owned(),
    };
    // `Math.max(0.75, Math.min(1.8, Number(req.body?.speed || 1.0)))`.
    let speed_value = value
        .get("speed")
        .filter(|speed| js_truthy(speed))
        .cloned()
        .unwrap_or_else(|| json!(1.0));
    let speed = js_number(&speed_value);
    let speed = if speed.is_nan() {
        speed
    } else {
        speed.min(1.8).max(0.75)
    };

    let mut result: Option<Value> = None;
    if engine == "kokoro_local" || engine == "piper_local" {
        // `synthesizeSpeech`: no motor Kokoro local tenta o servidor HTTP do
        // Kokoro antes do worker (`tryKokoro` → `tryWorkerTts`).
        if engine == "kokoro_local" {
            if let Ok(client) = crate::provider_probe::probe_client() {
                let kokoro_url = state.kokoro_tts_url.clone().unwrap_or_else(kokoro_tts_url);
                result = try_kokoro_tts(&client, &kokoro_url, &text, &voice, speed).await;
            }
        }
        if result.is_none() {
            let worker = PythonWorker::new(worker_config(&state));
            let payload = json!({
                "text": text,
                "voice": voice,
                "speed": speed,
                "engine": engine,
            });
            if let Some(data) = worker.tts(&payload).await {
                // `if (!data.audioBase64) return null`.
                if let Some(audio) = data.get("audioBase64").filter(|audio| js_truthy(audio)) {
                    let mime_type = data
                        .get("mimeType")
                        .filter(|mime| js_truthy(mime))
                        .map(js_string)
                        .unwrap_or_else(|| "audio/mpeg".to_owned());
                    let provider = data
                        .get("provider")
                        .filter(|provider| js_truthy(provider))
                        .map(js_string)
                        .unwrap_or_else(|| "python_worker_tts".to_owned());
                    result = Some(json!({
                        "audioBase64": js_string(audio),
                        "mimeType": mime_type,
                        "provider": provider,
                    }));
                }
            }
        }
    }

    // `EMPTY_RESULT` de `audioSynthesis.ts`: nenhum motor respondeu.
    let payload = result.unwrap_or_else(|| {
        json!({
            "audioBase64": Value::Null,
            "mimeType": "audio/mpeg",
            "provider": "none",
            "fallback": true,
        })
    });
    Ok(Json(normalize_tts_audio_payload(payload)))
}

/// URL do servidor HTTP do Kokoro (`KOKORO_TTS_URL`, default local).
fn kokoro_tts_url() -> String {
    std::env::var("KOKORO_TTS_URL")
        .ok()
        .map(|value| value.trim().trim_end_matches('/').to_owned())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_KOKORO_TTS_URL.to_owned())
}

/// `tryKokoro` de `audioSynthesis.ts`: `POST {url}/v1/audio/speech` (10 s).
///
/// Devolve `None` em qualquer falha de rede/status, como o `catch` do Node; o
/// corpo de áudio vira base64 com o mesmo alfabeto do `Buffer.toString`.
async fn try_kokoro_tts(
    client: &reqwest::Client,
    kokoro_url: &str,
    text: &str,
    voice: &str,
    speed: f64,
) -> Option<Value> {
    let response = client
        .post(format!("{kokoro_url}/v1/audio/speech"))
        .timeout(std::time::Duration::from_millis(10_000))
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .json(&json!({
            "model": "kokoro",
            "voice": if voice.is_empty() { "pf_dora" } else { voice },
            "speed": speed,
            "input": text,
            "response_format": "mp3",
        }))
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let bytes = response.bytes().await.ok()?;
    Some(json!({
        "audioBase64": crate::control_plane::live_transport::base64_encode(&bytes),
        "mimeType": "audio/mpeg",
        "provider": "kokoro-82m-local",
    }))
}

/// 7. `POST /voice/transcribe`: transcreve pelo worker local.
///
/// Texto/transcrição já fornecidos voltam como `client_bridge`; áudio inválido
/// ou acima de 10 MB → 400; sem provedor disponível → 422, como no Node.
async fn voice_transcribe(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, VoiceError> {
    // O parser do corpo roda antes do rate limit no Express (middleware global).
    let value = parse_json_body(&headers, &body)?;
    // `expressRateLimit('voice/transcribe', 20, 60_000)`, chaveado pela sessão.
    let decision = state.rate_limiter.check(
        "voice/transcribe",
        &format!("session:{}", session.session_id),
        VOICE_TRANSCRIBE_RATE_LIMIT,
        VOICE_TRANSCRIBE_WINDOW_MS,
    );
    if !decision.allowed {
        let seconds = ((decision.retry_after_ms as f64) / 1000.0).ceil() as u64;
        return Err(VoiceError::detail(
            StatusCode::TOO_MANY_REQUESTS,
            format!(
                "Limite de requisições atingido em voice/transcribe. Tente novamente em {seconds}s."
            ),
            "rate_limited",
        ));
    }

    // `String(req.body?.text || req.body?.transcript || '')`.
    let provided = match value.get("text") {
        Some(text) if js_truthy(text) => js_string(text),
        _ => match value.get("transcript") {
            Some(text) if js_truthy(text) => js_string(text),
            _ => String::new(),
        },
    };
    let provided = js_trim(&provided).to_owned();
    if !provided.is_empty() {
        return Ok(Json(json!({
            "text": provided,
            "transcript": provided,
            "engine": "client_bridge",
        })));
    }

    let raw_base64 = match value.get("audio_base64") {
        Some(audio) if js_truthy(audio) => js_string(audio),
        _ => String::new(),
    };
    let raw_base64 = js_trim(&raw_base64).to_owned();
    if raw_base64.is_empty() || js_len(&raw_base64) > MAX_AUDIO_BASE64_CHARS {
        return Err(VoiceError::detail(
            StatusCode::BAD_REQUEST,
            "Áudio inválido ou acima do limite permitido.",
            "api_error",
        ));
    }
    // `String(req.body?.language || 'pt').slice(0, 5)`.
    let language = match value.get("language") {
        Some(language) if js_truthy(language) => js_string(language),
        _ => "pt".to_owned(),
    };
    let language = js_slice(&language, 5);

    let worker = PythonWorker::new(worker_config(&state));
    let payload = json!({ "audio_base64": raw_base64, "language": language });
    if let Some(data) = worker.transcribe(&payload).await {
        // `workerResult?.ok && workerResult.text?.trim()`.
        let ok = data.get("ok").map(js_truthy).unwrap_or(false);
        let text = data.get("text").map(js_string).unwrap_or_default();
        let text = js_trim(&text);
        if ok && !text.is_empty() {
            return Ok(Json(json!({
                "transcript": text,
                "provider": "python_worker_whisper",
                "model": "faster-whisper",
            })));
        }
    }

    Err(VoiceError::detail(
        StatusCode::UNPROCESSABLE_ENTITY,
        "Nenhum provedor de transcrição (Groq, OpenAI, Gemini ou Whisper local) disponível. Adicione uma chave em Configurações → Modelos & Provedores.",
        "unprocessable_entity",
    ))
}

/// 8. `GET /push/config`.
async fn push_config_get(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let mut payload = object_header(
        &headers,
        PUSH_CONFIG_HEADER,
        MAX_VOICE_STATE_HEADER_BYTES,
        "invalid_push_config_header",
    )?;
    let recent = merged_recent_push(&state, &payload);
    if let Some(object) = payload.as_object_mut() {
        object.insert("recent_notifications".to_owned(), Value::Array(recent));
    }
    Ok(Json(payload))
}

/// 11. `GET /companion/state`.
async fn companion_state(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let mut payload = object_header(
        &headers,
        COMPANION_STATE_HEADER,
        MAX_VOICE_STATE_HEADER_BYTES,
        "invalid_companion_state_header",
    )?;
    let local = lock_companion(&state).clone();
    merge_companion_payload(&mut payload, &local, &headers);
    Ok(Json(payload))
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
async fn devices_get(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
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
    let local = lock_companion(&state).clone();
    // Depois de uma mutação local a lista deste processo é a fonte; antes
    // disso, o estado do Node manda (nada foi perdido nem duplicado).
    let devices = if local.devices_owned {
        local.paired_devices
    } else {
        let remote = devices.as_array().cloned().unwrap_or_default();
        merge_by_key(&local.paired_devices, &remote, "id")
    };
    let pairing = local.active_pairing.unwrap_or(pairing);
    let mut out = Map::new();
    out.insert("devices".to_owned(), Value::Array(devices));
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
    let recent = Value::Array(merged_recent_push(
        &state,
        &json!({ "recent_notifications": recent }),
    ));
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

    {
        // A lista mutada aqui passa a ser a fonte deste processo.
        let mut local = lock_companion(&state);
        local.paired_devices = remaining.clone();
        local.devices_owned = true;
    }
    let mut out = Map::new();
    out.insert("deleted".to_owned(), Value::Bool(remaining.len() < before));
    out.insert("devices".to_owned(), Value::Array(remaining));
    Ok(Json(Value::Object(out)))
}

// ------------------------------------------------- companion migrado

/// TTL do código do companion (`30 * 60 * 1000` no Express).
pub const COMPANION_PAIRING_TTL_MS: i64 = 30 * 60 * 1000;
/// TTL da sessão de pareamento do app Android (`10 * 60 * 1000`).
pub const DEVICE_PAIRING_TTL_MS: i64 = 10 * 60 * 1000;

fn lock_companion(state: &AppState) -> MutexGuard<'_, CompanionState> {
    state
        .companion
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn header_text<'a>(headers: &'a HeaderMap, name: &str) -> &'a str {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
}

/// `String(value || fallback)`.
fn string_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}

/// `String(x).trim().slice(0, max) || fallback`.
fn trimmed_slice_or(raw: &str, max: usize, fallback: &str) -> String {
    let sliced = js_slice(js_trim(raw), max);
    if sliced.is_empty() {
        fallback.to_owned()
    } else {
        sliced
    }
}

/// `makePairingCode()`: `JRVS-` + 2 bytes em hex MAIÚSCULO.
fn make_pairing_code() -> String {
    format!("JRVS-{}", OsIdSource.random_hex(2).to_uppercase())
}

/// `req.protocol` + `req.get('host')` (o proxy repassa o host original).
fn request_origin(headers: &HeaderMap) -> String {
    let proto = match header_text(headers, "x-forwarded-proto").trim() {
        "" => "http",
        value => value,
    };
    let host = match header_text(headers, "x-forwarded-host").trim() {
        "" => match header_text(headers, "host").trim() {
            "" => "localhost:3000",
            value => value,
        },
        value => value,
    };
    format!("{proto}://{host}")
}

/// Base pública já presente no payload do Node (`pairing_url`), quando há.
fn origin_from_pairing_url(payload: &Value) -> Option<String> {
    let url = payload.get("pairing_url")?.as_str()?;
    let index = url.find("/companion")?;
    Some(url[..index].to_owned())
}

/// Concatena listas removendo duplicatas do lado remoto pela chave.
fn merge_by_key(local: &[Value], remote: &[Value], key: &str) -> Vec<Value> {
    let mut out = local.to_vec();
    for item in remote {
        let identity = item.get(key);
        if !out.iter().any(|existing| existing.get(key) == identity) {
            out.push(item.clone());
        }
    }
    out
}

/// Notificações de push: as criadas aqui vêm antes das do header (o Node não
/// as vê enquanto os dois rodam), limitadas às 20 do `getPushConfigPayload`.
fn merged_recent_push(state: &AppState, payload: &Value) -> Vec<Value> {
    let mut out = lock_companion(state).recent_push.clone();
    out.extend(
        payload
            .get("recent_notifications")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default(),
    );
    out.truncate(20);
    out
}

/// Sobrepõe ao payload de `getCompanionStatePayload` o que este processo mutou.
fn merge_companion_payload(payload: &mut Value, local: &CompanionState, headers: &HeaderMap) {
    let origin = origin_from_pairing_url(payload).unwrap_or_else(|| request_origin(headers));
    let Some(object) = payload.as_object_mut() else {
        return;
    };
    if let Some(code) = &local.pairing_code {
        object.insert("pairing_code".to_owned(), Value::String(code.clone()));
        if let Some(expires) = &local.pairing_expires_at {
            object.insert("expires_at".to_owned(), Value::String(expires.clone()));
        }
        object.insert(
            "pairing_url".to_owned(),
            Value::String(format!("{origin}/companion?pair={code}")),
        );
        object.insert(
            "qr_payload".to_owned(),
            Value::String(
                json!({
                    "hub": origin,
                    "code": code,
                    "protocol": "calmon-companion-v1",
                })
                .to_string(),
            ),
        );
    }
    if !local.devices.is_empty() {
        let remote = object
            .get("devices")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        object.insert(
            "devices".to_owned(),
            Value::Array(merge_by_key(&local.devices, remote, "name")),
        );
    }
}

/// 10. `POST /push/test`: monta a notificação, guarda na memória do processo e
/// emite `push_notification` (best-effort).
async fn push_test(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, VoiceError> {
    let payload = object_header(
        &headers,
        PUSH_CONFIG_HEADER,
        MAX_VOICE_STATE_HEADER_BYTES,
        "invalid_push_config_header",
    )?;
    let body = parse_json_body(&headers, &body)?;
    let channel_raw = js_string(body.get("channel").unwrap_or(&Value::Null));
    let channel = if [
        "task_completed",
        "assistant_message",
        "sentinel_alert",
        "approval_required",
    ]
    .contains(&channel_raw.as_str())
    {
        channel_raw
    } else {
        "task_completed".to_owned()
    };
    let title = js_trim(&string_or(
        body.get("title"),
        "Calmon Studio · Teste de Push",
    ))
    .to_owned();
    let message = js_trim(&string_or(
        body.get("body"),
        "Conexão Push ativa! Você receberá alertas de tarefas concluídas, recados e aprovações no celular.",
    ))
    .to_owned();

    let mut delivered = Vec::new();
    if payload
        .get("web_push_enabled")
        .map(js_truthy)
        .unwrap_or(false)
    {
        delivered.push(Value::String("Web Push (PWA)".to_owned()));
    }
    if payload
        .get("telegram_enabled")
        .map(js_truthy)
        .unwrap_or(false)
        && payload
            .get("telegram_chat_id")
            .map(js_truthy)
            .unwrap_or(false)
    {
        delivered.push(Value::String(format!(
            "Telegram ({})",
            js_string(payload.get("telegram_chat_id").unwrap())
        )));
    }
    if payload.get("webhook_url").map(js_truthy).unwrap_or(false) {
        delivered.push(Value::String("Webhook Externo".to_owned()));
    }
    if delivered.is_empty() {
        delivered.push(Value::String("Canal Interno WS".to_owned()));
    }

    let notification = json!({
        "id": format!("push_{}", OsIdSource.random_hex(4)),
        "channel": channel,
        "title": title,
        "body": message,
        "delivered_via": delivered,
        "created_at": crate::routes::auth::now_iso(),
    });
    lock_companion(&state)
        .recent_push
        .insert(0, notification.clone());
    if let Err(err) = state
        .emit_realtime(RealtimeEvent::broadcast(
            "push_notification",
            notification.clone(),
        ))
        .await
    {
        tracing::warn!(error = %err, "destino de eventos indisponível em POST /push/test");
    }

    let mut config = payload;
    let recent = merged_recent_push(&state, &config);
    if let Some(object) = config.as_object_mut() {
        object.insert("recent_notifications".to_owned(), Value::Array(recent));
    }
    Ok(Json(
        json!({ "notification": notification, "config": config }),
    ))
}

/// 12. `POST /companion/pair`: rotaciona o código efêmero e devolve o estado.
async fn companion_pair(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    let mut payload = object_header(
        &headers,
        COMPANION_STATE_HEADER,
        MAX_VOICE_STATE_HEADER_BYTES,
        "invalid_companion_state_header",
    )?;
    let code = make_pairing_code();
    let expires = format_iso_ms(system_now_ms() + COMPANION_PAIRING_TTL_MS);
    {
        let mut local = lock_companion(&state);
        local.pairing_code = Some(code);
        local.pairing_expires_at = Some(expires);
    }
    let local = lock_companion(&state).clone();
    merge_companion_payload(&mut payload, &local, &headers);
    Ok(Json(payload))
}

/// `Number(x) || fallback`.
fn number_or(value: Option<&Value>, fallback: f64) -> f64 {
    // `Number(undefined)` é NaN (falsy), como o `||` do Express.
    let number = value.map(js_number).unwrap_or(f64::NAN);
    if number == 0.0 || number.is_nan() {
        fallback
    } else {
        number
    }
}

/// `Math.min(100, Math.max(0, value))`.
fn clamp_percent(value: f64) -> f64 {
    value.clamp(0.0, 100.0)
}

/// Número JSON como o `JSON.stringify` do Node: inteiro sem casa decimal e
/// não finitos viram `null`.
fn js_number_value(value: f64) -> Value {
    if !value.is_finite() {
        return Value::Null;
    }
    if value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_992.0 {
        return json!(value as i64);
    }
    serde_json::Number::from_f64(value)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

/// Flag booleana vinda de header interno (`1`/`true`).
fn flag_header(headers: &HeaderMap, name: &str) -> bool {
    matches!(header_text(headers, name).trim(), "1" | "true")
}

/// Token aceito se for o id ou o `token_hint` de um dispositivo pareado
/// (SQLite é a fonte durável; o header cobre o estado do Node em teste).
async fn paired_device_token_matches(
    state: &AppState,
    headers: &HeaderMap,
    token: &str,
) -> Result<bool, VoiceError> {
    if let Some(storage) = state.storage.as_deref() {
        let rows = storage
            .fetch_all(
                "SELECT id, token_hint FROM paired_devices WHERE revoked_at IS NULL",
                &[],
            )
            .await
            .map_err(|_| ApiError::internal("Falha ao ler os dispositivos pareados."))?;
        for row in rows {
            let id: String = row.get("id");
            let hint: String = row.get("token_hint");
            if id == token || hint == token {
                return Ok(true);
            }
        }
    }
    let devices = headers
        .get(DEVICES_STATE_HEADER)
        .and_then(|value| value.to_str().ok())
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .and_then(|payload| payload.get("devices").and_then(Value::as_array).cloned())
        .unwrap_or_default();
    Ok(devices.iter().any(|device| {
        device.get("id").and_then(Value::as_str) == Some(token)
            || device.get("token_hint").and_then(Value::as_str) == Some(token)
    }))
}

/// 13. `POST /companion/heartbeat`: auth própria (sessão OPCIONAL, código de
/// pareamento ativo ou token de dispositivo pareado), atualiza a telemetria do
/// companion e emite `companion_update`.
async fn companion_heartbeat(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, VoiceError> {
    let body = parse_json_body(&headers, &body)?;
    let session = match state.storage.as_deref() {
        Some(storage) => lookup_session(storage, &headers).await?,
        None => None,
    };

    let code = js_trim(&js_string(
        &body
            .get("pairing_code")
            .filter(|value| js_truthy(value))
            .cloned()
            .unwrap_or_else(|| {
                Value::String(header_text(&headers, "x-calmon-pairing-code").to_owned())
            }),
    ))
    .to_uppercase();
    let device_token = js_trim(&js_string(
        &body
            .get("device_token")
            .filter(|value| js_truthy(value))
            .cloned()
            .unwrap_or_else(|| {
                Value::String(header_text(&headers, "x-calmon-device-token").to_owned())
            }),
    ))
    .to_owned();

    let local = lock_companion(&state).clone();
    let node_state = headers
        .get(COMPANION_STATE_HEADER)
        .and_then(|value| value.to_str().ok())
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .unwrap_or(Value::Null);
    let pairing_code = local.pairing_code.clone().or_else(|| {
        node_state
            .get("pairing_code")
            .and_then(Value::as_str)
            .map(str::to_owned)
    });
    let pairing_expires = local.pairing_expires_at.clone().or_else(|| {
        node_state
            .get("expires_at")
            .and_then(Value::as_str)
            .map(str::to_owned)
    });
    let has_valid_pairing_code = !code.is_empty()
        && pairing_code.as_deref() == Some(code.as_str())
        && pairing_expires
            .as_deref()
            .and_then(parse_iso_ms)
            .map(|expires| system_now_ms() <= expires)
            .unwrap_or(false);
    let has_valid_paired_device_token = !device_token.is_empty()
        && paired_device_token_matches(&state, &headers, &device_token).await?;

    if session.is_none() && !has_valid_pairing_code && !has_valid_paired_device_token {
        return Err(VoiceError::detail(
            StatusCode::UNAUTHORIZED,
            "Heartbeat não autorizado. Envie uma sessão válida, código de pareamento ativo ou credencial de dispositivo pareado.",
            "unauthorized",
        ));
    }

    let vault_locked = flag_header(&headers, "x-calmon-vault-locked");
    let device_name = js_trim(&string_or(body.get("device_name"), "Notebook Companion")).to_owned();
    let now = crate::routes::auth::now_iso();
    let remote_devices = node_state
        .get("devices")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let mut devices = merge_by_key(&local.devices, remote_devices, "name");
    let position = devices.iter().position(|device| {
        device
            .get("name")
            .and_then(Value::as_str)
            .map(|name| name.to_lowercase() == device_name.to_lowercase())
            .unwrap_or(false)
    });
    if let Some(index) = position {
        let device = &mut devices[index];
        let existing_cpu = device
            .get("cpu_percent")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        let existing_ram = device
            .get("ram_percent")
            .and_then(Value::as_f64)
            .unwrap_or(0.0);
        let cpu = clamp_percent(number_or(body.get("cpu_percent"), existing_cpu));
        let ram = clamp_percent(number_or(body.get("ram_percent"), existing_ram));
        if let Some(object) = device.as_object_mut() {
            object.insert("status".to_owned(), Value::String("online".to_owned()));
            object.insert("cpu_percent".to_owned(), js_number_value(cpu));
            object.insert("ram_percent".to_owned(), js_number_value(ram));
            object.insert(
                "ollama_online".to_owned(),
                Value::Bool(body.get("ollama_online").map(js_truthy).unwrap_or(false)),
            );
            if let Some(models) = body.get("ollama_models").and_then(Value::as_array) {
                object.insert(
                    "ollama_models".to_owned(),
                    Value::Array(
                        models
                            .iter()
                            .take(12)
                            .map(|model| Value::String(js_string(model)))
                            .collect(),
                    ),
                );
            }
            object.insert("last_heartbeat".to_owned(), Value::String(now));
        }
    } else if has_valid_pairing_code || session.is_some() {
        let models = body
            .get("ollama_models")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .map(|model| Value::String(js_string(model)))
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        devices.insert(
            0,
            json!({
                "id": format!("dev_{}", OsIdSource.random_hex(4)),
                "name": device_name,
                "owner": session
                    .as_ref()
                    .map(|session| session.username.clone())
                    .unwrap_or_else(|| "Pareado via QR".to_owned()),
                "platform": string_or(body.get("platform"), "desktop"),
                "status": "online",
                "cpu_percent": js_number_value(number_or(body.get("cpu_percent"), 12.0)),
                "ram_percent": js_number_value(number_or(body.get("ram_percent"), 40.0)),
                "ram_total_gb": js_number_value(number_or(body.get("ram_total_gb"), 16.0)),
                "gpu_name": "Detectada via Companion",
                "vram_gb": 8,
                "ollama_online": body.get("ollama_online").map(js_truthy).unwrap_or(false),
                "ollama_models": models,
                "vault_locked": vault_locked,
                "last_heartbeat": now,
            }),
        );
    }
    lock_companion(&state).devices = devices;

    if let Err(err) = state
        .emit_realtime(RealtimeEvent::broadcast(
            "companion_update",
            json!({ "device_name": device_name, "timestamp": crate::routes::auth::now_iso() }),
        ))
        .await
    {
        tracing::warn!(error = %err, "destino de eventos indisponível em POST /companion/heartbeat");
    }

    let pending_commands: u64 = header_text(&headers, "x-calmon-pending-commands")
        .trim()
        .parse()
        .unwrap_or(0);
    Ok(Json(json!({
        "ok": true,
        "vault_locked": vault_locked,
        "pending_commands": pending_commands,
    })))
}

/// `validateBrainServerUrl` (`androidAppEngine.ts`): devolve a origem
/// (`scheme://authority`) ou a mensagem de erro do Express.
///
/// Diferença declarada: sem o parser WHATWG completo, valida o scheme, a
/// autoridade sem credenciais e as faixas locais aceitas no HTTP.
pub fn validate_brain_server_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok("http://192.168.1.50:3000".to_owned());
    }
    let invalid = || {
        "Endereço do servidor inválido. Use https://seu-calmon.ts.net ou http://192.168.x.x:3000."
            .to_owned()
    };
    let (scheme, rest) = trimmed.split_once("://").ok_or_else(invalid)?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return Err("Somente conexões HTTP (rede local) ou HTTPS são permitidas.".to_owned());
    }
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty() {
        return Err(invalid());
    }
    if authority.contains('@') {
        return Err("Não inclua usuário ou senha na URL do servidor.".to_owned());
    }
    let host = if authority.starts_with('[') {
        authority
            .split(']')
            .next()
            .map(|part| format!("{part}]"))
            .unwrap_or_default()
    } else {
        authority.split(':').next().unwrap_or("").to_owned()
    };
    let host = host.to_ascii_lowercase();
    if host.is_empty() {
        return Err(invalid());
    }
    if scheme == "http" && !trusted_local_host(&host) {
        return Err(
            "Para endereços externos fora da sua rede Wi-Fi local, use sempre HTTPS (ex.: Tailscale ou domínio com SSL)."
                .to_owned(),
        );
    }
    Ok(format!("{scheme}://{}", authority.to_ascii_lowercase()))
}

fn trusted_local_host(host: &str) -> bool {
    host == "localhost"
        || host == "127.0.0.1"
        || host.ends_with(".local")
        || dotted_prefix(host, &["192", "168"])
        || dotted_prefix(host, &["10"])
        || is_private_172(host)
}

fn dotted_prefix(host: &str, prefix: &[&str]) -> bool {
    let parts: Vec<&str> = host.split('.').collect();
    parts.len() == 4
        && prefix
            .iter()
            .zip(parts.iter())
            .all(|(expected, actual)| expected == actual)
        && parts[prefix.len()..]
            .iter()
            .all(|part| (1..=3).contains(&part.len()) && part.chars().all(|ch| ch.is_ascii_digit()))
}

fn is_private_172(host: &str) -> bool {
    let parts: Vec<&str> = host.split('.').collect();
    parts.len() == 4
        && parts[0] == "172"
        && parts[1]
            .parse::<u8>()
            .map(|second| (16..=31).contains(&second))
            .unwrap_or(false)
        && parts[2..]
            .iter()
            .all(|part| (1..=3).contains(&part.len()) && part.chars().all(|ch| ch.is_ascii_digit()))
}

/// `createFreshPairingSession` (`serverState.ts`): código `XXXX-XXXX`, validade
/// de 10 minutos e QR do app Android.
pub fn create_fresh_pairing_session(
    server_url: String,
    brain_name: String,
    assistant_name: String,
) -> Value {
    let raw = OsIdSource.random_hex(4).to_uppercase();
    let pairing_code = format!("{}-{}", &raw[..4], &raw[4..]);
    let expires_at = format_iso_ms(system_now_ms() + DEVICE_PAIRING_TTL_MS);
    let qr_payload = json!({
        "protocol": "calmon-mobile-pair/v1",
        "brain": brain_name,
        "assistant": assistant_name,
        "server": server_url,
        "code": pairing_code.clone(),
        "expires_at": expires_at,
    })
    .to_string();
    json!({
        "pairing_code": pairing_code,
        "expires_at": expires_at,
        "server_url": server_url,
        "brain_name": brain_name,
        "qr_payload": qr_payload,
    })
}

/// 18. `POST /devices/pair/init`: cria a sessão de pareamento do app Android.
async fn devices_pair_init(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, VoiceError> {
    let body = parse_json_body(&headers, &body)?;
    let server_url = match validate_brain_server_url(&string_or(body.get("serverUrl"), "")) {
        Ok(url) => url,
        Err(message) => {
            return Err(VoiceError::error_field(
                StatusCode::BAD_REQUEST,
                message,
                "api_error",
            ))
        }
    };
    let brain_name = trimmed_slice_or(
        &string_or(body.get("brainName"), "Cérebro Casa · Local"),
        48,
        "Cérebro Casa · Local",
    );
    let assistant_name = trimmed_slice_or(
        &string_or(body.get("assistantName"), "Calmon IA"),
        32,
        "Calmon IA",
    );
    let session = create_fresh_pairing_session(server_url, brain_name, assistant_name);
    lock_companion(&state).active_pairing = Some(session.clone());
    Ok(Json(session))
}

/// 19. `POST /devices/pair/confirm` (sob flag: grava `paired_devices`).
async fn devices_pair_confirm(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), VoiceError> {
    let body = parse_json_body(&headers, &body)?;
    let code = js_trim(&string_or(body.get("pairingCode"), "")).to_uppercase();
    let device_name = js_slice(
        &js_trim(&string_or(body.get("deviceName"), "Celular Android")),
        48,
    );
    let model = js_slice(&js_trim(&string_or(body.get("model"), "Android")), 48);
    let os_version = js_slice(
        &js_trim(&string_or(body.get("osVersion"), "Android 15")),
        28,
    );

    let local = lock_companion(&state).clone();
    let node_pairing = headers
        .get(DEVICES_STATE_HEADER)
        .and_then(|value| value.to_str().ok())
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .and_then(|payload| payload.get("pairing").cloned());
    let pairing = local
        .active_pairing
        .clone()
        .or(node_pairing)
        .unwrap_or(Value::Null);
    let pairing_code = pairing
        .get("pairing_code")
        .and_then(Value::as_str)
        .unwrap_or("");
    if code.is_empty() || pairing_code != code {
        return Err(VoiceError::error_field(
            StatusCode::BAD_REQUEST,
            "Código de pareamento inválido ou já utilizado. Gere um novo QR Code.".to_owned(),
            "api_error",
        ));
    }
    // `Date.now() > Date.parse(expires_at)`: data inválida (NaN) não expira.
    let expired = pairing
        .get("expires_at")
        .and_then(Value::as_str)
        .and_then(parse_iso_ms)
        .map(|expires| system_now_ms() > expires)
        .unwrap_or(false);
    if expired {
        return Err(VoiceError::error_field(
            StatusCode::BAD_REQUEST,
            "Código de pareamento expirado. Gere um novo QR Code.".to_owned(),
            "api_error",
        ));
    }

    let token_raw = OsIdSource.random_hex(8);
    let now = crate::routes::auth::now_iso();
    let created = json!({
        "id": format!("dev_android_{}", base36(system_now_ms().max(0) as u128)),
        "name": device_name,
        "platform": "android",
        "model": model,
        "os_version": os_version,
        "status": "online",
        "paired_at": now,
        "last_seen": now,
        "token_hint": format!("ks_{}••••{}", &token_raw[..4], &token_raw[token_raw.len() - 4..]),
    });
    let stored = created.clone();
    run_voice_write(&state, move |repo| repo.save_paired_device(&stored)).await?;

    // Rotaciona o código efêmero após uso único (o Node não reusa o
    // assistant_name da sessão anterior: o default volta a valer).
    let server_url = pairing
        .get("server_url")
        .and_then(Value::as_str)
        .unwrap_or("http://192.168.1.50:3000")
        .to_owned();
    let brain_name = pairing
        .get("brain_name")
        .and_then(Value::as_str)
        .unwrap_or("Cérebro Casa · Local")
        .to_owned();
    let fresh = create_fresh_pairing_session(server_url, brain_name, "Calmon IA".to_owned());

    let mut devices = headers
        .get(DEVICES_STATE_HEADER)
        .and_then(|value| value.to_str().ok())
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .and_then(|payload| payload.get("devices").and_then(Value::as_array).cloned())
        .unwrap_or_default();
    devices.insert(0, created.clone());
    {
        let mut local = lock_companion(&state);
        local.paired_devices = devices.clone();
        local.devices_owned = true;
        local.active_pairing = Some(fresh.clone());
    }
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "device": created,
            "devices": devices,
            "pairing": fresh,
        })),
    ))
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

// ----------------------------------------- perfis e transcrições persistidos

fn not_found(detail: &'static str) -> VoiceError {
    VoiceError::detail(StatusCode::NOT_FOUND, detail, "not_found")
}

/// Caminho do SQLite compartilhado (leitura sempre disponível).
fn voice_storage_path(state: &AppState) -> Result<std::path::PathBuf, ApiError> {
    state
        .storage
        .as_deref()
        .map(|storage| storage.path().to_path_buf())
        .ok_or_else(|| ApiError::service_unavailable("Storage SQLite não configurado para voice."))
}

/// Lê numa conexão READ-ONLY (`rusqlite` é síncrono).
async fn run_voice_read<T, F>(state: &AppState, op: F) -> Result<T, VoiceError>
where
    T: Send + 'static,
    F: FnOnce(&VoiceRepository) -> Result<T, StorageError> + Send + 'static,
{
    let path = voice_storage_path(state)?;
    tokio::task::spawn_blocking(move || {
        let repo = VoiceRepository::read_only(path)?;
        op(&repo)
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de leitura de voice falhou: {err}")))?
    .map_err(|err| {
        VoiceError::from(ApiError::internal(format!(
            "Falha ao ler os dados de voz: {err}"
        )))
    })
}

/// Escrita sob lease do domínio `voice`, preservando o erro de domínio
/// (validação/limite) em vez de esmagá-lo em erro de storage.
async fn run_voice_data_write<T, F>(state: &AppState, op: F) -> Result<T, VoiceError>
where
    T: Send + 'static,
    F: FnOnce(&VoiceRepository) -> Result<T, VoiceDataError> + Send + 'static,
{
    let writer = state.voice_writer.clone().ok_or_else(|| {
        ApiError::service_unavailable(
            "Escritor Rust de voice não configurado (CALMON_RUST_WRITES=voice).",
        )
    })?;
    let domain = writer.domain();
    tokio::task::spawn_blocking(move || {
        writer.with_lease_domain(|db_path| {
            let repo = VoiceRepository::writable(db_path).map_err(VoiceDataError::Storage)?;
            op(&repo)
        })
    })
    .await
    .map_err(|err| ApiError::internal(format!("Tarefa de escrita de voice falhou: {err}")))?
    .map_err(|err| match err {
        DomainWriteError::Write(err) => VoiceError::Api(err.into_api_error(domain)),
        DomainWriteError::Domain(err) => err.into(),
    })
}

/// `GET /voice/profiles`: só os perfis do usuário da sessão.
async fn voice_profiles_list(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, VoiceError> {
    let owner = session.username;
    let profiles = run_voice_read(&state, move |repo| repo.list_profiles(&owner)).await?;
    Ok(Json(json!({ "profiles": profiles })))
}

/// `POST /voice/profiles`: 201 com o perfil criado; 400 de validação/limite.
async fn voice_profile_create(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), VoiceError> {
    let input = parse_json_body(&headers, &body)?;
    let owner = session.username;
    let profile =
        run_voice_data_write(&state, move |repo| repo.create_profile(&owner, &input)).await?;
    Ok((StatusCode::CREATED, Json(json!({ "profile": profile }))))
}

/// `PUT /voice/profiles/:id`: patch; 404 para id ausente ou de outro dono.
async fn voice_profile_update(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, VoiceError> {
    let patch = parse_json_body(&headers, &body)?;
    let owner = session.username;
    let updated =
        run_voice_data_write(&state, move |repo| repo.update_profile(&owner, &id, &patch)).await?;
    match updated {
        Some(profile) => Ok(Json(json!({ "profile": profile }))),
        None => Err(not_found("Perfil de voz não encontrado.")),
    }
}

/// `DELETE /voice/profiles/:id` → `{deleted,id,profiles}`; 404.
async fn voice_profile_delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, VoiceError> {
    let owner = session.username;
    let deleted_id = id.clone();
    let remaining = run_voice_data_write(&state, move |repo| {
        repo.delete_profile(&owner, &id)
            .map_err(VoiceDataError::from)
    })
    .await?;
    match remaining {
        Some(profiles) => Ok(Json(
            json!({ "deleted": true, "id": deleted_id, "profiles": profiles }),
        )),
        None => Err(not_found("Perfil de voz não encontrado.")),
    }
}

/// `GET /voice/transcripts`: últimas 30 do usuário, mais recentes primeiro.
async fn voice_transcripts_list(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, VoiceError> {
    let owner = session.username;
    let transcripts = run_voice_read(&state, move |repo| repo.list_transcripts(&owner)).await?;
    Ok(Json(json!({ "transcripts": transcripts })))
}

/// `POST /voice/transcripts`: 201 com a transcrição; 400 de validação/limite.
async fn voice_transcript_create(
    State(state): State<AppState>,
    Extension(session): Extension<SessionUser>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<(StatusCode, Json<Value>), VoiceError> {
    let input = parse_json_body(&headers, &body)?;
    let owner = session.username;
    let transcript =
        run_voice_data_write(&state, move |repo| repo.create_transcript(&owner, &input)).await?;
    Ok((
        StatusCode::CREATED,
        Json(json!({ "transcript": transcript })),
    ))
}

/// `DELETE /voice/transcripts/:id` → `{deleted,id}`; 404.
async fn voice_transcript_delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Extension(session): Extension<SessionUser>,
) -> Result<Json<Value>, VoiceError> {
    let owner = session.username;
    let deleted_id = id.clone();
    let deleted = run_voice_data_write(&state, move |repo| {
        repo.delete_transcript(&owner, &id)
            .map_err(VoiceDataError::from)
    })
    .await?;
    if !deleted {
        return Err(not_found("Transcrição não encontrada."));
    }
    Ok(Json(json!({ "deleted": true, "id": deleted_id })))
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

/// `VOICE_ENGINE_LABELS_PT` de `ttsEngine.ts:21-29` (mesma ordem de chaves).
pub fn voice_engine_labels_pt() -> Value {
    json!({
        "google_chirp3": "Google Chirp 3 HD / Gemini TTS",
        "kokoro_local": "Kokoro-82M Local (Offline)",
        "piper_local": "Piper TTS Local (Offline CPU)",
        "cartesia_sonic": "Cartesia Sonic (Baixa Latência)",
        "elevenlabs_flash": "ElevenLabs Flash v2.5",
        "openai_tts": "OpenAI Voz Neural",
        "edge_neural": "Edge Neural PT-BR (Gratuito)",
    })
}

/// `VOICE_CATALOG_PT_BR` de `ttsEngine.ts:31-120`.
pub fn voice_catalog_pt_br() -> Value {
    json!([
        { "id": "pt-BR-Chirp3-HD-Aoede", "engine": "google_chirp3", "label": "Google Aoede (Natural PT-BR)", "locale": "pt-BR", "gender": "feminina", "offlineCapable": false },
        { "id": "pt-BR-Chirp3-HD-Charon", "engine": "google_chirp3", "label": "Google Charon (Conversacional PT-BR)", "locale": "pt-BR", "gender": "masculina", "offlineCapable": false },
        { "id": "pf_dora", "engine": "kokoro_local", "label": "Kokoro Dora (Local PT-BR)", "locale": "pt-BR", "gender": "feminina", "offlineCapable": true },
        { "id": "pm_alex", "engine": "kokoro_local", "label": "Kokoro Alex (Local PT-BR)", "locale": "pt-BR", "gender": "masculina", "offlineCapable": true },
        { "id": "pm_santa", "engine": "kokoro_local", "label": "Kokoro Santa (Local PT-BR)", "locale": "pt-BR", "gender": "masculina", "offlineCapable": true },
        { "id": "pt_BR-faber-medium", "engine": "piper_local", "label": "Piper Faber (Offline Leve CPU)", "locale": "pt-BR", "gender": "masculina", "offlineCapable": true },
        { "id": "sonic-ptbr-warm", "engine": "cartesia_sonic", "label": "Cartesia Sonic (Ultra-baixa latência)", "locale": "pt-BR", "gender": "neutra", "offlineCapable": false },
        { "id": "eleven-flash-ptbr", "engine": "elevenlabs_flash", "label": "ElevenLabs Flash v2.5 (Expressiva)", "locale": "pt-BR", "gender": "feminina", "offlineCapable": false },
        { "id": "alloy", "engine": "openai_tts", "label": "OpenAI Alloy (Neural)", "locale": "pt-BR", "gender": "neutra", "offlineCapable": false },
        { "id": "pt-BR-AntonioNeural", "engine": "edge_neural", "label": "Antonio Neural (Edge PT-BR)", "locale": "pt-BR", "gender": "masculina", "offlineCapable": false },
        { "id": "pt-BR-FranciscaNeural", "engine": "edge_neural", "label": "Francisca Neural (Edge PT-BR)", "locale": "pt-BR", "gender": "feminina", "offlineCapable": false },
    ])
}

/// `normalizeTtsAudioPayload` de `ttsEngine.ts:167-179`: mantém o payload e
/// garante `audioBase64`/`audio_base64` e `mimeType`/`mime_type` (camelCase e
/// alias snake_case), preservando a ordem de chaves do spread do Node.
pub fn normalize_tts_audio_payload(payload: Value) -> Value {
    let mut map = match payload {
        Value::Object(map) => map,
        other => {
            let mut map = Map::new();
            map.insert("value".to_owned(), other);
            map
        }
    };
    // `payload.audioBase64 ?? payload.audio_base64 ?? null`.
    let audio = map
        .get("audioBase64")
        .filter(|value| !value.is_null())
        .or_else(|| map.get("audio_base64").filter(|value| !value.is_null()))
        .cloned()
        .unwrap_or(Value::Null);
    // `String(payload.mimeType ?? payload.mime_type ?? 'audio/mpeg')`.
    let mime_type = map
        .get("mimeType")
        .filter(|value| !value.is_null())
        .or_else(|| map.get("mime_type").filter(|value| !value.is_null()))
        .map(js_string)
        .unwrap_or_else(|| "audio/mpeg".to_owned());
    map.insert("audioBase64".to_owned(), audio.clone());
    map.insert("audio_base64".to_owned(), audio);
    map.insert("mimeType".to_owned(), Value::String(mime_type.clone()));
    map.insert("mime_type".to_owned(), Value::String(mime_type));
    Value::Object(map)
}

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
        parts.push(format!(
            "{open_incidents} alerta(s) aberto(s) na Kira Sentinela"
        ));
    }
    if active_workflows > 0 {
        parts.push(format!(
            "{active_workflows} rotina(s) automatizada(s) ativa(s)"
        ));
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
            if hashes > 0 && index + hashes < chars.len() && is_js_space(chars[index + hashes]) {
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
            (Method::GET, "/api/v1/voice/engines"),
            (Method::GET, "/api/v1/voice/local-models"),
            (Method::POST, "/api/v1/voice/tts"),
            (Method::POST, "/api/v1/voice/transcribe"),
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
        assert_eq!(
            response.json["manifest"][0]["labelPt"],
            "Kokoro-82M PT-BR (ONNX Apache 2.0)"
        );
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

    // ------------------------------------------------- voz local (worker falso)

    /// Worker FastAPI falso em porta efêmera com os contratos do worker real.
    async fn fake_voice_worker() -> (String, tokio::task::JoinHandle<()>) {
        async fn health() -> axum::Json<Value> {
            axum::Json(json!({
                "status": "online",
                "sidecar": {
                    "embeddings": "sentence-transformers",
                    "tts": { "kokoro_onnx": true, "piper": true },
                },
            }))
        }
        async fn tts(axum::Json(body): axum::Json<Value>) -> axum::Json<Value> {
            axum::Json(json!({
                "audioBase64": "QUJD",
                "mimeType": "audio/wav",
                "provider": format!("worker-{}", body["engine"].as_str().unwrap_or("?")),
            }))
        }
        async fn transcribe(axum::Json(body): axum::Json<Value>) -> axum::Json<Value> {
            axum::Json(json!({
                "ok": true,
                "available": true,
                "text": format!("  eco:{}  ", body["language"].as_str().unwrap_or("?")),
                "language": body["language"],
                "confidence": 0.9,
                "duration_seconds": 1.5,
                "error": null,
            }))
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let app = axum::Router::new()
            .route("/health", axum::routing::get(health))
            .route("/tts", axum::routing::post(tts))
            .route("/voice/transcribe", axum::routing::post(transcribe));
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        (format!("http://{address}"), task)
    }

    /// JSON seguro para header HTTP: escapa não-ASCII como o proxy faz
    /// (`headerSafeJson`), já que `HeaderValue` só aceita ASCII visível.
    fn header_json(value: &serde_json::Value) -> String {
        let raw = value.to_string();
        let mut out = String::with_capacity(raw.len());
        for character in raw.chars() {
            let code = character as u32;
            if code >= 0x7f {
                assert!(code <= 0xffff, "header de teste só cobre o BMP");
                out.push_str(&format!("\\u{code:04x}"));
            } else {
                out.push(character);
            }
        }
        out
    }

    fn worker_state(state: AppState, url: &str) -> AppState {
        // Kokoro inalcançável de propósito: o teste do worker não depende de um
        // servidor real na porta default.
        state
            .with_python_worker(calmon_services::python_worker::PythonWorkerConfig::new(url))
            .with_kokoro_tts_url("http://127.0.0.1:1")
    }

    #[tokio::test]
    async fn tts_kokoro_local_tenta_o_servidor_http_antes_do_worker() {
        async fn speech() -> impl axum::response::IntoResponse {
            (
                [(axum::http::header::CONTENT_TYPE, "audio/mpeg")],
                axum::body::Bytes::from_static(b"ABC"),
            )
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let app = axum::Router::new().route("/v1/audio/speech", axum::routing::post(speech));
            let _ = axum::serve(listener, app).await;
        });

        let (state, _fixture) = voice_app().await;
        let state = state.with_kokoro_tts_url(format!("http://{address}"));
        let response = request(
            state,
            Method::POST,
            "/api/v1/voice/tts",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"text":"Olá mundo","model":"kokoro_local","voice":"pf_dora","speed":1}"#),
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["audioBase64"], "QUJD");
        assert_eq!(response.json["mimeType"], "audio/mpeg");
        assert_eq!(response.json["provider"], "kokoro-82m-local");
    }

    #[tokio::test]
    async fn tts_local_chama_o_worker_e_normaliza_o_payload() {
        let (state, _fixture) = voice_app().await;
        let (worker_url, server) = fake_voice_worker().await;
        let state = worker_state(state, &worker_url);
        let response = request(
            state,
            Method::POST,
            "/api/v1/voice/tts",
            &[("x-calmon-session", SESSION)],
            Some(
                r#"{"text":"Olá **mundo**, veja https://a.com/x","model":"kokoro_local","voice":"pf_dora","speed":1}"#,
            ),
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(response.json["audioBase64"], "QUJD");
        assert_eq!(response.json["audio_base64"], "QUJD");
        assert_eq!(response.json["mimeType"], "audio/wav");
        assert_eq!(response.json["mime_type"], "audio/wav");
        assert_eq!(response.json["provider"], "worker-kokoro_local");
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
                "audioBase64",
                "mimeType",
                "provider",
                "audio_base64",
                "mime_type"
            ]
        );
    }

    #[tokio::test]
    async fn tts_com_texto_vazio_responde_400() {
        let (state, _fixture) = voice_app().await;
        for body in [r#"{"text":"   "}"#, "{}", r#"{"text":0}"#] {
            let response = request(
                state.clone(),
                Method::POST,
                "/api/v1/voice/tts",
                &[("x-calmon-session", SESSION)],
                Some(body),
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(
                response.json["detail"], "Texto vazio para síntese de voz.",
                "{body}"
            );
        }
    }

    #[tokio::test]
    async fn transcribe_chama_o_worker_e_devolve_o_contrato_do_node() {
        let (state, _fixture) = voice_app().await;
        let (worker_url, server) = fake_voice_worker().await;
        let state = worker_state(state, &worker_url);
        let response = request(
            state,
            Method::POST,
            "/api/v1/voice/transcribe",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"audio_base64":"QUJD","language":"pt-BR"}"#),
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.json,
            json!({
                "transcript": "eco:pt-BR",
                "provider": "python_worker_whisper",
                "model": "faster-whisper",
            })
        );
    }

    #[tokio::test]
    async fn transcribe_com_texto_ja_fornecido_nao_chama_o_worker() {
        let (state, _fixture) = voice_app().await;
        // Worker inalcançável de propósito: o caminho client_bridge não usa rede.
        let state = worker_state(state, "http://127.0.0.1:1");
        let response = request(
            state,
            Method::POST,
            "/api/v1/voice/transcribe",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"transcript":"  já transcrito  "}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.json,
            json!({
                "text": "já transcrito",
                "transcript": "já transcrito",
                "engine": "client_bridge",
            })
        );
    }

    #[tokio::test]
    async fn transcribe_com_audio_ausente_ou_grande_responde_400() {
        let (state, _fixture) = voice_app().await;
        for body in [r#"{}"#.to_owned(), r#"{"audio_base64":"   "}"#.to_owned()] {
            let response = request(
                state.clone(),
                Method::POST,
                "/api/v1/voice/transcribe",
                &[("x-calmon-session", SESSION)],
                Some(&body),
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(
                response.json["detail"], "Áudio inválido ou acima do limite permitido.",
                "{body}"
            );
        }

        // Acima dos 10 MB de caracteres do handler (o corpo cabe nos 12 MiB).
        let oversized = json!({ "audio_base64": "A".repeat(10 * 1024 * 1024 + 1) }).to_string();
        let too_large = request(
            state,
            Method::POST,
            "/api/v1/voice/transcribe",
            &[("x-calmon-session", SESSION)],
            Some(&oversized),
        )
        .await;
        assert_eq!(too_large.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            too_large.json["detail"],
            "Áudio inválido ou acima do limite permitido."
        );
    }

    #[tokio::test]
    async fn worker_offline_mantem_o_desfecho_do_node() {
        let (state, _fixture) = voice_app().await;
        let state = worker_state(state, "http://127.0.0.1:1");

        let tts = request(
            state.clone(),
            Method::POST,
            "/api/v1/voice/tts",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"text":"olá","model":"kokoro_local"}"#),
        )
        .await;
        assert_eq!(tts.status, StatusCode::OK);
        assert_eq!(tts.json["audioBase64"], Value::Null);
        assert_eq!(tts.json["provider"], "none");
        assert_eq!(tts.json["fallback"], true);
        assert_eq!(tts.json["mimeType"], "audio/mpeg");

        let transcribe = request(
            state,
            Method::POST,
            "/api/v1/voice/transcribe",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"audio_base64":"QUJD"}"#),
        )
        .await;
        assert_eq!(transcribe.status, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            transcribe.json["detail"],
            "Nenhum provedor de transcrição (Groq, OpenAI, Gemini ou Whisper local) disponível. Adicione uma chave em Configurações → Modelos & Provedores."
        );
    }

    #[tokio::test]
    async fn engines_devolve_catalogo_e_status_das_sondas() {
        let (state, _fixture) = voice_app().await;
        let (worker_url, server) = fake_voice_worker().await;
        let state = worker_state(state, &worker_url);
        let response = request(
            state,
            Method::GET,
            "/api/v1/voice/engines",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        server.abort();
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.json["engines"]["kokoro_local"],
            "Kokoro-82M Local (Offline)"
        );
        assert_eq!(
            response.json["engines"]["edge_neural"],
            "Edge Neural PT-BR (Gratuito)"
        );
        assert_eq!(response.json["voices"].as_array().unwrap().len(), 11);
        assert_eq!(response.json["voices"][0]["id"], "pt-BR-Chirp3-HD-Aoede");
        // O worker falso reporta as duas capacidades, então o status não
        // depende dos probes reais do host.
        assert_eq!(response.json["localStatus"]["python_sidecar"], "online");
        assert_eq!(
            response.json["localStatus"]["embeddings"],
            "sentence-transformers"
        );
        assert_eq!(response.json["localStatus"]["kokoro_local"], "online");
        assert_eq!(response.json["localStatus"]["piper_local"], "configurado");
        assert_eq!(response.json["manifest"].as_array().unwrap().len(), 2);
        let keys: Vec<&str> = response
            .json
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(keys, vec!["engines", "voices", "localStatus", "manifest"]);
    }

    #[tokio::test]
    async fn transcribe_respeita_o_rate_limit_por_sessao() {
        let (state, _fixture) = voice_app().await;
        for _ in 0..super::VOICE_TRANSCRIBE_RATE_LIMIT {
            let response = request(
                state.clone(),
                Method::POST,
                "/api/v1/voice/transcribe",
                &[("x-calmon-session", SESSION)],
                Some("{}"),
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST);
        }
        let limited = request(
            state,
            Method::POST,
            "/api/v1/voice/transcribe",
            &[("x-calmon-session", SESSION)],
            Some("{}"),
        )
        .await;
        assert_eq!(limited.status, StatusCode::TOO_MANY_REQUESTS);
        assert!(limited.json["detail"]
            .as_str()
            .unwrap()
            .starts_with("Limite de requisições atingido em voice/transcribe."));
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
        let mut expected = payload.clone();
        expected["recent_notifications"] = json!([]);
        assert_eq!(response.json, expected);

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
            state.clone(),
            Method::DELETE,
            "/api/v1/devices/dev_1",
            &[("x-calmon-session", SESSION)],
            None,
        )
        .await;
        assert_eq!(delete.status, StatusCode::NOT_FOUND);

        // As rotas de companion migradas também só existem sob a flag.
        for uri in [
            "/api/v1/push/test",
            "/api/v1/companion/pair",
            "/api/v1/companion/heartbeat",
            "/api/v1/devices/pair/init",
            "/api/v1/devices/pair/confirm",
        ] {
            let response = request(
                state.clone(),
                Method::POST,
                uri,
                &[("x-calmon-session", SESSION)],
                Some("{}"),
            )
            .await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{uri}");
        }
    }

    #[tokio::test]
    async fn rotas_adiadas_nao_existem_no_axum() {
        let (state, _fixture) = voice_app().await;
        for (method, uri) in [
            (Method::POST, "/api/v1/voice/converse"),
            (Method::POST, "/api/v1/companion/commands"),
            (Method::POST, "/api/v1/companion/commands/rcmd_1/decide"),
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

    /// Payload de `getCompanionStatePayload` que o proxy injeta.
    fn companion_state_header() -> String {
        json!({
            "pairing_code": "JRVS-AAAA",
            "pairing_url": "http://127.0.0.1:3000/companion?pair=JRVS-AAAA",
            "qr_payload": "{\"hub\":\"http://127.0.0.1:3000\",\"code\":\"JRVS-AAAA\",\"protocol\":\"calmon-companion-v1\"}",
            "expires_at": "2099-01-01T00:00:00.000Z",
            "devices": [{
                "id": "dev_1",
                "name": "Notebook",
                "status": "offline",
                "cpu_percent": 5,
                "ram_percent": 10,
                "ollama_online": false,
                "ollama_models": [],
                "vault_locked": false,
                "last_heartbeat": "2026-01-01T00:00:00.000Z",
            }],
            "commands": [{ "id": "rcmd_1", "status": "pending_approval" }],
        })
        .to_string()
    }

    /// Payload de `getPushConfigPayload` que o proxy injeta.
    fn push_payload_header() -> String {
        json!({
            "web_push_enabled": true,
            "telegram_enabled": true,
            "telegram_chat_id": "42",
            "telegram_bot_masked": "123••••",
            "webhook_url": "https://example.test/hook",
            "channels": { "task_completed": true },
            "recent_notifications": [{
                "id": "push_old",
                "channel": "task_completed",
                "title": "antiga",
                "body": "b",
                "delivered_via": ["Canal Interno WS"],
                "created_at": "2026-01-01T00:00:00.000Z",
            }],
        })
        .to_string()
    }

    #[tokio::test]
    async fn push_test_monta_a_notificacao_e_atualiza_a_config() {
        let (state, _fixture, _lease) = writable_app().await;
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let state = state.with_native_ws(true);
        state.realtime.register(None, None, tx);
        let config = push_payload_header();
        let response = request(
            state,
            Method::POST,
            "/api/v1/push/test",
            &[
                ("x-calmon-session", SESSION),
                (
                    "x-calmon-push-config",
                    &header_json(&serde_json::from_str(&config).unwrap()),
                ),
            ],
            Some(r#"{"channel":"inexistente","title":"  Olá  ","body":"  mundo  "}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{:?}", response.json);
        let notification = &response.json["notification"];
        assert_eq!(notification["channel"], "task_completed");
        assert_eq!(notification["title"], "Olá");
        assert_eq!(notification["body"], "mundo");
        assert_eq!(
            notification["delivered_via"],
            json!(["Web Push (PWA)", "Telegram (42)", "Webhook Externo"])
        );
        assert!(notification["id"].as_str().unwrap().starts_with("push_"));
        assert_eq!(
            response.json["config"]["recent_notifications"][0]["title"],
            "Olá"
        );
        assert_eq!(
            response.json["config"]["recent_notifications"][1]["id"],
            "push_old"
        );
        let frame: Value = serde_json::from_str(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(frame["type"], "push_notification");
        assert_eq!(frame["payload"]["title"], "Olá");
    }

    #[tokio::test]
    async fn push_test_sem_canais_configurados_usa_o_canal_interno() {
        let (state, _fixture, _lease) = writable_app().await;
        let config = json!({
            "web_push_enabled": false,
            "telegram_enabled": false,
            "telegram_chat_id": "",
            "webhook_url": "",
            "channels": {},
            "recent_notifications": [],
        })
        .to_string();
        let response = request(
            state,
            Method::POST,
            "/api/v1/push/test",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-push-config", &config),
            ],
            Some("{}"),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        assert_eq!(
            response.json["notification"]["delivered_via"],
            json!(["Canal Interno WS"])
        );
        assert_eq!(
            response.json["notification"]["title"],
            "Calmon Studio · Teste de Push"
        );
    }

    #[tokio::test]
    async fn companion_pair_rotaciona_o_codigo_e_o_get_reflete() {
        let (state, _fixture, _lease) = writable_app().await;
        let header = companion_state_header();
        let response = request(
            state.clone(),
            Method::POST,
            "/api/v1/companion/pair",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-companion-state", &header),
            ],
            None,
        )
        .await;
        assert_eq!(response.status, StatusCode::OK);
        let code = response.json["pairing_code"].as_str().unwrap().to_owned();
        assert!(code.starts_with("JRVS-"), "{code}");
        assert_eq!(code.len(), 9);
        assert_ne!(code, "JRVS-AAAA");
        assert_eq!(response.json["devices"][0]["name"], "Notebook");
        assert_eq!(response.json["commands"][0]["id"], "rcmd_1");
        assert_eq!(
            response.json["pairing_url"],
            format!("http://127.0.0.1:3000/companion?pair={code}")
        );
        let qr: Value =
            serde_json::from_str(response.json["qr_payload"].as_str().unwrap()).unwrap();
        assert_eq!(qr["hub"], "http://127.0.0.1:3000");
        assert_eq!(qr["code"], code);
        assert_eq!(qr["protocol"], "calmon-companion-v1");
        assert!(response.json["expires_at"].as_str().unwrap().ends_with('Z'));

        // O GET com o MESMO header do Node reflete o código deste processo.
        let get = request(
            state,
            Method::GET,
            "/api/v1/companion/state",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-companion-state", &header),
            ],
            None,
        )
        .await;
        assert_eq!(get.json["pairing_code"], code);
    }

    #[tokio::test]
    async fn heartbeat_sem_credencial_responde_401_do_express() {
        let (state, _fixture, _lease) = writable_app().await;
        let response = request(
            state,
            Method::POST,
            "/api/v1/companion/heartbeat",
            &[],
            Some("{}"),
        )
        .await;
        assert_eq!(response.status, StatusCode::UNAUTHORIZED);
        assert_eq!(
            response.json,
            json!({
                "detail": "Heartbeat não autorizado. Envie uma sessão válida, código de pareamento ativo ou credencial de dispositivo pareado.",
                "code": "unauthorized",
            })
        );
    }

    #[tokio::test]
    async fn heartbeat_com_sessao_cria_dispositivo_e_emite_evento() {
        let (state, _fixture, _lease) = writable_app().await;
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let state = state.with_native_ws(true);
        state.realtime.register(None, None, tx);
        let response = request(
            state.clone(),
            Method::POST,
            "/api/v1/companion/heartbeat",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"device_name":"Phone","cpu_percent":42,"ram_percent":50,"ollama_online":true,"ollama_models":["a","b"],"platform":"android"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{:?}", response.json);
        assert_eq!(
            response.json,
            json!({ "ok": true, "vault_locked": false, "pending_commands": 0 })
        );
        {
            let local = super::lock_companion(&state);
            let device = &local.devices[0];
            assert_eq!(device["name"], "Phone");
            assert_eq!(device["owner"], "ana");
            assert_eq!(device["platform"], "android");
            assert_eq!(device["cpu_percent"], 42);
            assert_eq!(device["ram_percent"], 50);
            assert_eq!(device["ram_total_gb"], 16);
            assert_eq!(device["ollama_online"], true);
            assert_eq!(device["ollama_models"], json!(["a", "b"]));
        }
        let frame: Value = serde_json::from_str(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(frame["type"], "companion_update");
        assert_eq!(frame["payload"]["device_name"], "Phone");
    }

    #[tokio::test]
    async fn heartbeat_aceita_codigo_de_pareamento_ativo_sem_sessao() {
        let (state, _fixture, _lease) = writable_app().await;
        let header = companion_state_header();
        let pair = request(
            state.clone(),
            Method::POST,
            "/api/v1/companion/pair",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-companion-state", &header),
            ],
            None,
        )
        .await;
        let code = pair.json["pairing_code"].as_str().unwrap().to_owned();
        let body = format!(r#"{{"pairing_code":"{code}","device_name":"QR"}}"#);
        let response = request(
            state.clone(),
            Method::POST,
            "/api/v1/companion/heartbeat",
            &[],
            Some(&body),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{:?}", response.json);
        assert_eq!(
            super::lock_companion(&state).devices[0]["owner"],
            "Pareado via QR"
        );

        // Código expirado volta a 401.
        super::lock_companion(&state).pairing_expires_at =
            Some("2000-01-01T00:00:00.000Z".to_owned());
        let expired = request(
            state,
            Method::POST,
            "/api/v1/companion/heartbeat",
            &[],
            Some(&body),
        )
        .await;
        assert_eq!(expired.status, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn heartbeat_atualiza_dispositivo_existente_com_limites_do_express() {
        let (state, _fixture, _lease) = writable_app().await;
        let header = companion_state_header();
        // `device_token` do dispositivo pareado no header.
        let devices = json!({
            "devices": [{ "id": "dev_1", "name": "Notebook", "token_hint": "ks_hint", "status": "offline" }],
            "pairing": null,
        })
        .to_string();
        let response = request(
            state.clone(),
            Method::POST,
            "/api/v1/companion/heartbeat",
            &[
                ("x-calmon-device-token", "ks_hint"),
                ("x-calmon-companion-state", &header),
                ("x-calmon-devices-state", &devices),
                ("x-calmon-vault-locked", "1"),
                ("x-calmon-pending-commands", "3"),
            ],
            Some(r#"{"device_name":"Notebook","cpu_percent":250,"ram_percent":-5,"ollama_online":1,"ollama_models":[1,2,3,4,5,6,7,8,9,10,11,12,13]}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::OK, "{:?}", response.json);
        assert_eq!(
            response.json,
            json!({ "ok": true, "vault_locked": true, "pending_commands": 3 })
        );
        let local = super::lock_companion(&state);
        let device = &local.devices[0];
        assert_eq!(device["cpu_percent"], 100);
        assert_eq!(device["ram_percent"], 0);
        assert_eq!(device["ollama_online"], true);
        assert_eq!(device["ollama_models"].as_array().unwrap().len(), 12);
    }

    #[tokio::test]
    async fn devices_pair_init_valida_a_url_e_gera_a_sessao() {
        let (state, _fixture, _lease) = writable_app().await;
        let ok = request(
            state.clone(),
            Method::POST,
            "/api/v1/devices/pair/init",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"serverUrl":"http://192.168.0.10:3000/sub","brainName":"  Casa  ","assistantName":""}"#),
        )
        .await;
        assert_eq!(ok.status, StatusCode::OK, "{:?}", ok.json);
        assert_eq!(ok.json["server_url"], "http://192.168.0.10:3000");
        assert_eq!(ok.json["brain_name"], "Casa");
        let code = ok.json["pairing_code"].as_str().unwrap();
        assert_eq!(code.len(), 9);
        let qr: Value = serde_json::from_str(ok.json["qr_payload"].as_str().unwrap()).unwrap();
        assert_eq!(qr["protocol"], "calmon-mobile-pair/v1");
        assert_eq!(qr["server"], "http://192.168.0.10:3000");
        assert_eq!(qr["brain"], "Casa");
        assert_eq!(qr["assistant"], "Calmon IA");
        assert_eq!(qr["code"], code);

        let bad = request(
            state,
            Method::POST,
            "/api/v1/devices/pair/init",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"serverUrl":"http://example.com:3000"}"#),
        )
        .await;
        assert_eq!(bad.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            bad.json,
            json!({
                "error": "Para endereços externos fora da sua rede Wi-Fi local, use sempre HTTPS (ex.: Tailscale ou domínio com SSL).",
                "code": "api_error",
            })
        );
    }

    #[tokio::test]
    async fn devices_pair_confirm_grava_o_dispositivo_e_rotaciona_o_codigo() {
        let (state, fixture, _lease) = writable_app().await;
        let init = request(
            state.clone(),
            Method::POST,
            "/api/v1/devices/pair/init",
            &[("x-calmon-session", SESSION)],
            Some("{}"),
        )
        .await;
        let code = init.json["pairing_code"].as_str().unwrap().to_owned();
        let devices = header_json(&json!({ "devices": [], "pairing": init.json }));
        let confirm = request(
            state.clone(),
            Method::POST,
            "/api/v1/devices/pair/confirm",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-devices-state", &devices),
            ],
            Some(&format!(
                r#"{{"pairingCode":"{code}","deviceName":"  Moto  ","model":"G","osVersion":"15"}}"#
            )),
        )
        .await;
        assert_eq!(confirm.status, StatusCode::CREATED, "{:?}", confirm.json);
        assert_eq!(confirm.json["device"]["name"], "Moto");
        assert_eq!(confirm.json["device"]["platform"], "android");
        assert!(confirm.json["device"]["token_hint"]
            .as_str()
            .unwrap()
            .starts_with("ks_"));
        assert_ne!(confirm.json["pairing"]["pairing_code"], code.as_str());
        assert_eq!(confirm.json["devices"].as_array().unwrap().len(), 1);

        use sqlx::Row as _;
        let row = fixture
            .db
            .fetch_optional("SELECT id, name FROM paired_devices", &[])
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.get::<String, _>("name"), "Moto");

        // GET /devices usa a lista local depois da mutação.
        let header = json!({ "devices": [], "pairing": null }).to_string();
        let get = request(
            state.clone(),
            Method::GET,
            "/api/v1/devices",
            &[
                ("x-calmon-session", SESSION),
                ("x-calmon-devices-state", &header),
            ],
            None,
        )
        .await;
        assert_eq!(get.json["devices"].as_array().unwrap().len(), 1);
        assert_eq!(get.json["devices"][0]["name"], "Moto");

        let invalid = request(
            state,
            Method::POST,
            "/api/v1/devices/pair/confirm",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"pairingCode":"ZZZZ-0000"}"#),
        )
        .await;
        assert_eq!(invalid.status, StatusCode::BAD_REQUEST);
        assert_eq!(
            invalid.json,
            json!({
                "error": "Código de pareamento inválido ou já utilizado. Gere um novo QR Code.",
                "code": "api_error",
            })
        );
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
        assert!(response.json["detail"]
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
        assert_eq!(
            response.json["devices"],
            json!([{ "id": "dev_2", "name": "Tablet" }])
        );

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

    // ------------------------------------- perfis e transcrições persistidos

    #[tokio::test]
    async fn rotas_de_perfis_e_transcricoes_sem_sessao_respondem_401() {
        let (state, _fixture, _lease) = writable_app().await;
        // Com o escritor injetado as 7 rotas existem e passam pelo middleware.
        for (method, uri) in [
            (Method::GET, "/api/v1/voice/profiles"),
            (Method::POST, "/api/v1/voice/profiles"),
            (Method::PUT, "/api/v1/voice/profiles/vp_x"),
            (Method::DELETE, "/api/v1/voice/profiles/vp_x"),
            (Method::GET, "/api/v1/voice/transcripts"),
            (Method::POST, "/api/v1/voice/transcripts"),
            (Method::DELETE, "/api/v1/voice/transcripts/vt_x"),
        ] {
            let response = request(state.clone(), method.clone(), uri, &[], None).await;
            assert_eq!(response.status, StatusCode::UNAUTHORIZED, "{method} {uri}");
            assert_eq!(response.json["code"], "unauthorized", "{method} {uri}");
            assert!(response.json.get("error").is_none(), "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn troca_de_senha_pendente_responde_403_nas_rotas_novas() {
        let (state, _fixture, _lease) = writable_app().await;
        for (method, uri) in [
            (Method::GET, "/api/v1/voice/profiles"),
            (Method::GET, "/api/v1/voice/transcripts"),
            (Method::POST, "/api/v1/voice/profiles"),
        ] {
            let response = request(
                state.clone(),
                method.clone(),
                uri,
                &[("x-calmon-session", "sess-dora-troca")],
                Some("{}"),
            )
            .await;
            assert_eq!(response.status, StatusCode::FORBIDDEN, "{method} {uri}");
            assert_eq!(response.json["code"], "password_change_required");
            assert_eq!(response.json["must_change_password"], true);
        }
    }

    #[tokio::test]
    async fn crud_de_perfis_e_transcricoes_sob_lease() {
        let (state, _fixture, _lease) = writable_app().await;
        let auth = [("x-calmon-session", SESSION)];

        let created = request(
            state.clone(),
            Method::POST,
            "/api/v1/voice/profiles",
            &auth,
            Some(
                r#"{"name":"  Narradora ","engine":"kokoro_local","voice_id":"pf_dora","speed":9,"is_default":true}"#,
            ),
        )
        .await;
        assert_eq!(created.status, StatusCode::CREATED, "{:?}", created.json);
        let profile = &created.json["profile"];
        assert_eq!(profile["name"], "Narradora");
        assert_eq!(profile["speed"], 1.8);
        assert_eq!(profile["is_default"], true);
        assert_eq!(profile["created_at"], profile["updated_at"]);
        let id = profile["id"].as_str().unwrap().to_owned();
        let keys: Vec<&str> = profile
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            vec![
                "id",
                "name",
                "engine",
                "voice_id",
                "speed",
                "is_default",
                "created_at",
                "updated_at"
            ]
        );

        let listed = request(
            state.clone(),
            Method::GET,
            "/api/v1/voice/profiles",
            &auth,
            None,
        )
        .await;
        assert_eq!(listed.json["profiles"].as_array().unwrap().len(), 1);

        let updated = request(
            state.clone(),
            Method::PUT,
            &format!("/api/v1/voice/profiles/{id}"),
            &auth,
            Some(r#"{"name":"Locutora","speed":0.1}"#),
        )
        .await;
        assert_eq!(updated.status, StatusCode::OK);
        assert_eq!(updated.json["profile"]["name"], "Locutora");
        assert_eq!(updated.json["profile"]["speed"], 0.75);
        assert_eq!(updated.json["profile"]["engine"], "kokoro_local");

        // Transcrições: duas, a mais recente primeiro na listagem.
        let first = request(
            state.clone(),
            Method::POST,
            "/api/v1/voice/transcripts",
            &auth,
            Some(
                r#"{"text":"  primeira  ","engine":"whisper","language":"pt-BR","source":"microfone"}"#,
            ),
        )
        .await;
        assert_eq!(first.status, StatusCode::CREATED, "{:?}", first.json);
        assert_eq!(first.json["transcript"]["text"], "primeira");
        assert_eq!(first.json["transcript"]["language"], "pt-BR");
        let second = request(
            state.clone(),
            Method::POST,
            "/api/v1/voice/transcripts",
            &auth,
            Some(r#"{"text":"segunda"}"#),
        )
        .await;
        let second_id = second.json["transcript"]["id"].as_str().unwrap().to_owned();
        let first_id = first.json["transcript"]["id"].as_str().unwrap().to_owned();

        let transcripts = request(
            state.clone(),
            Method::GET,
            "/api/v1/voice/transcripts",
            &auth,
            None,
        )
        .await;
        assert_eq!(transcripts.json["transcripts"][0]["id"], second_id);
        assert_eq!(transcripts.json["transcripts"][1]["id"], first_id);
        let transcript_keys: Vec<&str> = transcripts.json["transcripts"][0]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            transcript_keys,
            vec!["id", "text", "engine", "language", "source", "created_at"]
        );

        let deleted_transcript = request(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/voice/transcripts/{second_id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted_transcript.status, StatusCode::OK);
        assert_eq!(
            deleted_transcript.json,
            json!({ "deleted": true, "id": second_id })
        );

        let deleted = request(
            state.clone(),
            Method::DELETE,
            &format!("/api/v1/voice/profiles/{id}"),
            &auth,
            None,
        )
        .await;
        assert_eq!(deleted.status, StatusCode::OK);
        assert_eq!(deleted.json["deleted"], true);
        assert_eq!(deleted.json["id"], id.as_str());
        assert_eq!(deleted.json["profiles"], json!([]));
    }

    #[tokio::test]
    async fn validacao_400_das_rotas_novas() {
        let (state, _fixture, _lease) = writable_app().await;
        let auth = [("x-calmon-session", SESSION)];
        let long_voice = format!(
            r#"{{"name":"n","engine":"e","voice_id":"{}"}}"#,
            "v".repeat(81)
        );
        for body in [
            r#"{}"#.to_owned(),
            r#"{"name":" ","engine":"e","voice_id":"v"}"#.to_owned(),
            r#"{"name":"n","engine":"","voice_id":"v"}"#.to_owned(),
            r#"{"name":"n","engine":"e","voice_id":""}"#.to_owned(),
            long_voice,
        ] {
            let response = request(
                state.clone(),
                Method::POST,
                "/api/v1/voice/profiles",
                &auth,
                Some(&body),
            )
            .await;
            assert_eq!(response.status, StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(response.json["code"], "api_error", "{body}");
        }

        let response = request(
            state.clone(),
            Method::POST,
            "/api/v1/voice/transcripts",
            &auth,
            Some(r#"{"text":"   "}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::BAD_REQUEST);
        assert_eq!(response.json["detail"], "Informe o texto da transcrição.");
    }

    #[tokio::test]
    async fn ids_ausentes_respondem_404() {
        let (state, _fixture, _lease) = writable_app().await;
        let auth = [("x-calmon-session", SESSION)];
        for (method, uri, body) in [
            (Method::PUT, "/api/v1/voice/profiles/vp_nada", Some("{}")),
            (Method::DELETE, "/api/v1/voice/profiles/vp_nada", None),
            (Method::DELETE, "/api/v1/voice/transcripts/vt_nada", None),
        ] {
            let response = request(state.clone(), method.clone(), uri, &auth, body).await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{method} {uri}");
            assert_eq!(response.json["code"], "not_found", "{method} {uri}");
        }
    }

    #[tokio::test]
    async fn isolamento_entre_dois_usuarios() {
        let (state, _fixture, _lease) = writable_app().await;
        let ana = [("x-calmon-session", "sess-ana")];
        let carla = [("x-calmon-session", "sess-carla")];

        let created = request(
            state.clone(),
            Method::POST,
            "/api/v1/voice/profiles",
            &ana,
            Some(r#"{"name":"Ana","engine":"e","voice_id":"v"}"#),
        )
        .await;
        let id = created.json["profile"]["id"].as_str().unwrap().to_owned();
        let transcript = request(
            state.clone(),
            Method::POST,
            "/api/v1/voice/transcripts",
            &ana,
            Some(r#"{"text":"segredo da ana"}"#),
        )
        .await;
        let transcript_id = transcript.json["transcript"]["id"]
            .as_str()
            .unwrap()
            .to_owned();

        let carla_profiles = request(
            state.clone(),
            Method::GET,
            "/api/v1/voice/profiles",
            &carla,
            None,
        )
        .await;
        assert_eq!(carla_profiles.json, json!({ "profiles": [] }));
        let carla_transcripts = request(
            state.clone(),
            Method::GET,
            "/api/v1/voice/transcripts",
            &carla,
            None,
        )
        .await;
        assert_eq!(carla_transcripts.json, json!({ "transcripts": [] }));

        // Id de outro usuário é 404, nunca 403, e nada muda.
        for (method, uri, body) in [
            (
                Method::PUT,
                format!("/api/v1/voice/profiles/{id}"),
                Some(r#"{"name":"invasão"}"#),
            ),
            (Method::DELETE, format!("/api/v1/voice/profiles/{id}"), None),
            (
                Method::DELETE,
                format!("/api/v1/voice/transcripts/{transcript_id}"),
                None,
            ),
        ] {
            let response = request(state.clone(), method.clone(), &uri, &carla, body).await;
            assert_eq!(response.status, StatusCode::NOT_FOUND, "{method} {uri}");
            assert_eq!(response.json["code"], "not_found", "{method} {uri}");
        }

        let ana_profiles = request(
            state.clone(),
            Method::GET,
            "/api/v1/voice/profiles",
            &ana,
            None,
        )
        .await;
        assert_eq!(ana_profiles.json["profiles"][0]["name"], "Ana");
        let ana_transcripts = request(
            state.clone(),
            Method::GET,
            "/api/v1/voice/transcripts",
            &ana,
            None,
        )
        .await;
        assert_eq!(
            ana_transcripts.json["transcripts"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }

    #[tokio::test]
    async fn um_default_por_usuario_no_mesmo_lease() {
        let (state, _fixture, _lease) = writable_app().await;
        let auth = [("x-calmon-session", SESSION)];

        let first = request(
            state.clone(),
            Method::POST,
            "/api/v1/voice/profiles",
            &auth,
            Some(r#"{"name":"a","engine":"e","voice_id":"v","is_default":true}"#),
        )
        .await;
        let first_id = first.json["profile"]["id"].as_str().unwrap().to_owned();
        let second = request(
            state.clone(),
            Method::POST,
            "/api/v1/voice/profiles",
            &auth,
            Some(r#"{"name":"b","engine":"e","voice_id":"v","is_default":true}"#),
        )
        .await;
        let second_id = second.json["profile"]["id"].as_str().unwrap().to_owned();

        let defaults = |payload: &Value| -> Vec<String> {
            payload["profiles"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|profile| profile["is_default"] == true)
                .map(|profile| profile["id"].as_str().unwrap().to_owned())
                .collect()
        };
        let listed = request(
            state.clone(),
            Method::GET,
            "/api/v1/voice/profiles",
            &auth,
            None,
        )
        .await;
        assert_eq!(defaults(&listed.json), vec![second_id.clone()]);

        let promoted = request(
            state.clone(),
            Method::PUT,
            &format!("/api/v1/voice/profiles/{first_id}"),
            &auth,
            Some(r#"{"is_default":true}"#),
        )
        .await;
        assert_eq!(promoted.json["profile"]["is_default"], true);
        let listed = request(
            state.clone(),
            Method::GET,
            "/api/v1/voice/profiles",
            &auth,
            None,
        )
        .await;
        assert_eq!(defaults(&listed.json), vec![first_id]);
    }

    #[tokio::test]
    async fn tetos_de_perfis_e_transcricoes_respondem_400() {
        let (state, _fixture, _lease) = writable_app().await;
        let auth = [("x-calmon-session", SESSION)];

        for index in 0..20 {
            let response = request(
                state.clone(),
                Method::POST,
                "/api/v1/voice/profiles",
                &auth,
                Some(&format!(
                    r#"{{"name":"p{index}","engine":"e","voice_id":"v"}}"#
                )),
            )
            .await;
            assert_eq!(response.status, StatusCode::CREATED, "perfil {index}");
        }
        let over_profiles = request(
            state.clone(),
            Method::POST,
            "/api/v1/voice/profiles",
            &auth,
            Some(r#"{"name":"extra","engine":"e","voice_id":"v"}"#),
        )
        .await;
        assert_eq!(over_profiles.status, StatusCode::BAD_REQUEST);
        assert_eq!(over_profiles.json["code"], "limit_reached");
        assert_eq!(
            over_profiles.json["detail"],
            "Limite de 20 perfis de voz por usuário atingido."
        );

        for index in 0..30 {
            let response = request(
                state.clone(),
                Method::POST,
                "/api/v1/voice/transcripts",
                &auth,
                Some(&format!(r#"{{"text":"t{index}"}}"#)),
            )
            .await;
            assert_eq!(response.status, StatusCode::CREATED, "transcrição {index}");
        }
        let over_transcripts = request(
            state.clone(),
            Method::POST,
            "/api/v1/voice/transcripts",
            &auth,
            Some(r#"{"text":"extra"}"#),
        )
        .await;
        assert_eq!(over_transcripts.status, StatusCode::BAD_REQUEST);
        assert_eq!(over_transcripts.json["code"], "limit_reached");
    }

    #[tokio::test]
    async fn csrf_bloqueia_escrita_autenticada_por_cookie_nas_rotas_novas() {
        let (state, _fixture, _lease) = writable_app().await;
        let body = r#"{"name":"n","engine":"e","voice_id":"v"}"#;

        let blocked = request(
            state.clone(),
            Method::POST,
            "/api/v1/voice/profiles",
            &[("cookie", "calmon_session=sess-ana")],
            Some(body),
        )
        .await;
        assert_eq!(blocked.status, StatusCode::FORBIDDEN);
        assert_eq!(blocked.json["code"], "forbidden");
        assert!(blocked.json.get("error").is_none());

        // Leitura (método seguro) com o mesmo cookie continua liberada.
        let listed = request(
            state.clone(),
            Method::GET,
            "/api/v1/voice/profiles",
            &[("cookie", "calmon_session=sess-ana")],
            None,
        )
        .await;
        assert_eq!(listed.status, StatusCode::OK);

        // Com o token double-submit a escrita passa.
        let allowed = request(
            state,
            Method::POST,
            "/api/v1/voice/profiles",
            &[
                ("cookie", "calmon_session=sess-ana; calmon_csrf=tok"),
                ("x-csrf-token", "tok"),
            ],
            Some(body),
        )
        .await;
        assert_eq!(allowed.status, StatusCode::CREATED, "{:?}", allowed.json);
    }

    #[tokio::test]
    async fn perfis_e_transcricoes_sem_flag_so_leem() {
        let (state, _fixture) = voice_app().await;
        let auth = [("x-calmon-session", SESSION)];

        let post = request(
            state.clone(),
            Method::POST,
            "/api/v1/voice/profiles",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(post.status, StatusCode::METHOD_NOT_ALLOWED);
        let put = request(
            state.clone(),
            Method::PUT,
            "/api/v1/voice/profiles/vp_x",
            &auth,
            Some("{}"),
        )
        .await;
        assert_eq!(put.status, StatusCode::NOT_FOUND);
        let delete = request(
            state.clone(),
            Method::DELETE,
            "/api/v1/voice/transcripts/vt_x",
            &auth,
            None,
        )
        .await;
        assert_eq!(delete.status, StatusCode::NOT_FOUND);

        // Leitura continua disponível (tabelas ausentes → listas vazias).
        for uri in ["/api/v1/voice/profiles", "/api/v1/voice/transcripts"] {
            let listed = request(state.clone(), Method::GET, uri, &auth, None).await;
            assert_eq!(listed.status, StatusCode::OK, "{uri}");
        }
        let profiles = request(
            state.clone(),
            Method::GET,
            "/api/v1/voice/profiles",
            &auth,
            None,
        )
        .await;
        assert_eq!(profiles.json, json!({ "profiles": [] }));
        let transcripts =
            request(state, Method::GET, "/api/v1/voice/transcripts", &auth, None).await;
        assert_eq!(transcripts.json, json!({ "transcripts": [] }));
    }

    #[tokio::test]
    async fn lease_ocupado_responde_503_nas_rotas_novas() {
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
            Method::POST,
            "/api/v1/voice/profiles",
            &[("x-calmon-session", SESSION)],
            Some(r#"{"name":"n","engine":"e","voice_id":"v"}"#),
        )
        .await;
        assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.json["code"], "writer_busy");
        held.release().unwrap();
    }
}
