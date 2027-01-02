//! Transporte WebSocket do Modo Live (`server/control-plane/liveTransport.ts`).
//!
//! Porte do canal `live.*` que o `/ws` do Express trata em `server.ts`:
//! sessão (`live.start`/`stop`/`barge_in`/`mute`/`mode`/`ping`), turnos de
//! texto (`live.text`) e streaming de áudio do microfone
//! (`live.audio.begin/chunk/end/cancel`), além do fallback `live.audio`.
//!
//! A cadeia é a mesma do Node: [`LiveState`] (porte de
//! `liveSessionManager.ts`, em [`crate::control_plane::domains::live`]) guarda
//! as sessões; este módulo guarda os turnos de áudio e as execuções em voo. O
//! assistente e a transcrição entram por trait injetável ([`LiveAssistant`] e
//! [`LiveTranscriber`]) para os testes serem determinísticos e nenhum deles
//! tocar rede/IA real.
//!
//! # Diferenças declaradas
//!
//! - Transcrição final e parcial limitam-se ao worker Python local
//!   (`/voice/transcribe`), como o `POST /voice/transcribe` do Axum; a cascata
//!   de nuvem do Node (Groq, OpenAI, Gemini) fica adiada com as demais rotas de
//!   rede.
//! - A parcial do Node é disparada sem `await`; aqui ela é aguardada dentro do
//!   tratamento do chunk (mesmos guardas de turno atual, sessão fechada e
//!   barge-in) para o teste ser determinístico.
//! - `live.text` chama o mesmo núcleo Rust de `POST /assistant/command`:
//!   despacho determinístico, privacidade, contexto, HybridRouter e gateway.
//!   Os campos opcionais `control`, `disambiguation`, `pendingApproval` e
//!   `card` são encaminhados quando o resultado estruturado do Maestro os
//!   fornece; não são inferidos de texto livre nem fabricados pelo transporte.
//! - O cookie/cofre do Node não participa: a credencial do worker vem do
//!   [`crate::state::AppState`] e o usuário é o da sessão WS autenticada.
//! - `turn_${crypto.randomUUID()}` é gerado a partir do [`IdSource`] injetado
//!   com o mesmo formato v4 do Node.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use calmon_storage::{js_number, js_slice, js_string, js_trim, js_truthy};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tokio::sync::oneshot;

use crate::control_plane::clock::{Clock, IdSource};
use crate::control_plane::commands::fold_accent;
use crate::control_plane::domains::live::{
    LiveMode, LiveOpenInput, LiveSessionState, LiveState, LiveStatus,
    LiveTransport as SessionTransport,
};

/// Orçamento do barge-in devolvido ao cliente (`BARGE_IN_BUDGET_MS`).
pub const BARGE_IN_BUDGET_MS: i64 = 150;
/// Teto de bytes por turno de áudio (`MAX_AUDIO_TURN_BYTES`).
pub const MAX_AUDIO_TURN_BYTES: usize = 8 * 1024 * 1024;
/// Teto de duração por turno de áudio (`MAX_AUDIO_TURN_MS`).
pub const MAX_AUDIO_TURN_MS: i64 = 2 * 60 * 1000;
/// Janela de áudio reenviada em cada parcial (`PARTIAL_WINDOW_MS`).
pub const PARTIAL_WINDOW_MS: u32 = 8_000;
/// Fala nova mínima para pedir uma parcial (`PARTIAL_MIN_AUDIO_MS`).
pub const PARTIAL_MIN_AUDIO_MS: u32 = 500;
/// Taxa default do PCM16 do Modo Live (`LIVE_PCM_SAMPLE_RATE`).
pub const LIVE_PCM_SAMPLE_RATE: u32 = 16_000;
/// Taxa mínima aceita no turno PCM.
const MIN_PCM_SAMPLE_RATE: u32 = 8_000;
/// Taxa máxima aceita no turno PCM.
const MAX_PCM_SAMPLE_RATE: u32 = 48_000;

// ---------------------------------------------------------------------------
// Áudio: mime, PCM16 e WAV
// ---------------------------------------------------------------------------

/// Aliases de mime de áudio aceitos (`AUDIO_MIME_ALIASES`).
const AUDIO_MIME_ALIASES: &[(&str, &str)] = &[
    ("audio/webm", "webm"),
    ("audio/ogg", "ogg"),
    ("audio/mp4", "mp4"),
    ("audio/mpeg", "mp3"),
    ("audio/wav", "wav"),
    ("audio/x-wav", "wav"),
    ("audio/wave", "wav"),
    ("audio/flac", "flac"),
];

/// Aliases de PCM16 linear aceitos no turno Live (`PCM_MIME_TYPES`).
const PCM_MIME_TYPES: &[&str] = &["audio/pcm", "audio/l16", "audio/x-pcm", "audio/raw"];

/// `normalizeAudioMimeType`: minúsculas, sem parâmetros, default `audio/webm`.
pub fn normalize_audio_mime_type(value: Option<&Value>) -> String {
    let raw = match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => "audio/webm".to_owned(),
    };
    let base = raw.split(';').next().unwrap_or("").trim().to_lowercase();
    if base.is_empty() {
        "audio/webm".to_owned()
    } else {
        base
    }
}

/// `isSupportedAudioMimeType`: existe alias para o mime normalizado.
pub fn is_supported_audio_mime_type(mime_type: &str) -> bool {
    let normalized = normalize_audio_mime_type(Some(&Value::String(mime_type.to_owned())));
    AUDIO_MIME_ALIASES
        .iter()
        .any(|(mime, _)| *mime == normalized)
}

/// `audioFileExtension`: extensão do alias ou `webm`.
pub fn audio_file_extension(mime_type: &str) -> String {
    let normalized = normalize_audio_mime_type(Some(&Value::String(mime_type.to_owned())));
    AUDIO_MIME_ALIASES
        .iter()
        .find(|(mime, _)| *mime == normalized)
        .map(|(_, extension)| (*extension).to_owned())
        .unwrap_or_else(|| "webm".to_owned())
}

/// `isPcmAudioMimeType`: `true` para os aliases de PCM linear.
pub fn is_pcm_audio_mime_type(value: Option<&Value>) -> bool {
    let raw = match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => String::new(),
    };
    let base = raw.split(';').next().unwrap_or("").trim().to_lowercase();
    PCM_MIME_TYPES.contains(&base.as_str())
}

/// `resolvePcmSampleRate`: prioriza `rate=` do mime, depois `sample_rate`,
/// depois 16 kHz; clampa em 8–48 kHz.
pub fn resolve_pcm_sample_rate(mime_type: &str, explicit: Option<&Value>) -> u32 {
    let from_mime = Regex::new(r"(?i)(?:^|;)\s*rate=(\d+)")
        .ok()
        .and_then(|pattern| pattern.captures(mime_type))
        .and_then(|captures| captures.get(1))
        .and_then(|capture| capture.as_str().parse::<f64>().ok());
    let candidates = [from_mime, explicit.map(js_number)];
    for candidate in candidates.into_iter().flatten() {
        if candidate.is_finite() && candidate > 0.0 {
            let rounded = candidate.round();
            return rounded.clamp(MIN_PCM_SAMPLE_RATE as f64, MAX_PCM_SAMPLE_RATE as f64) as u32;
        }
    }
    LIVE_PCM_SAMPLE_RATE
}

/// `encodePcm16Wav`: WAV RIFF mono little-endian com os blocos PCM16 crus.
pub fn encode_pcm16_wav(chunks: &[Vec<u8>], sample_rate: u32, channels: u16) -> Vec<u8> {
    let data_length: usize = chunks.iter().map(Vec::len).sum();
    let byte_rate = sample_rate * u32::from(channels) * 2;
    let mut out = Vec::with_capacity(44 + data_length);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_length as u32).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM linear
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&(channels * 2).to_le_bytes()); // block align
    out.extend_from_slice(&16u16.to_le_bytes()); // bits por amostra
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data_length as u32).to_le_bytes());
    for chunk in chunks {
        out.extend_from_slice(chunk);
    }
    out
}

/// `pcmChunksToWav`: WAV mono dos frames do turno.
pub fn pcm_chunks_to_wav(chunks: &[Vec<u8>], sample_rate: u32) -> Vec<u8> {
    encode_pcm16_wav(chunks, sample_rate, 1)
}

/// `pcmRecentWindow`: recorta os últimos `window_ms` do turno antes de virar
/// WAV (evita reenviar minutos de áudio em cada parcial).
pub fn pcm_recent_window(chunks: &[Vec<u8>], sample_rate: u32, window_ms: u32) -> Vec<u8> {
    let max_bytes = ((u64::from(sample_rate) * 2 * u64::from(window_ms)) / 1000).max(2) as usize;
    let total: usize = chunks.iter().map(Vec::len).sum();
    if total <= max_bytes {
        return encode_pcm16_wav(chunks, sample_rate, 1);
    }
    let mut sliced: Vec<Vec<u8>> = Vec::new();
    let mut remaining = max_bytes;
    for chunk in chunks.iter().rev() {
        if remaining == 0 {
            break;
        }
        let take = chunk.len().min(remaining);
        sliced.insert(0, chunk[chunk.len() - take..].to_vec());
        remaining -= take;
    }
    encode_pcm16_wav(&sliced, sample_rate, 1)
}

// ---------------------------------------------------------------------------
// Base64 (Buffer do Node)
// ---------------------------------------------------------------------------

const BASE64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// `Buffer.toString('base64')`: alfabeto padrão com padding.
pub fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let first = u32::from(chunk[0]);
        let second = u32::from(chunk.get(1).copied().unwrap_or(0));
        let third = u32::from(chunk.get(2).copied().unwrap_or(0));
        let value = (first << 16) | (second << 8) | third;
        out.push(BASE64_ALPHABET[((value >> 18) & 63) as usize] as char);
        out.push(BASE64_ALPHABET[((value >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(BASE64_ALPHABET[((value >> 6) & 63) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(BASE64_ALPHABET[(value & 63) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// `Buffer.from(text, 'base64')`: aceita o alfabeto padrão e o url-safe,
/// ignora caracteres inválidos e encerra no primeiro `=` (comportamento do
/// decodificador do Node, verificado contra ele).
pub fn node_base64_decode(input: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    let mut buffer: u32 = 0;
    let mut bits: u32 = 0;
    for byte in input.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            _ => continue,
        } as u32;
        buffer = (buffer << 6) | value;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buffer >> bits) & 0xff) as u8);
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Intenção de navegação falada (navigationIntent.ts)
// ---------------------------------------------------------------------------

/// Ação de navegação devolvida ao cliente (`VoiceNavigationAction`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VoiceNavigationAction {
    /// Aba do frontend.
    pub tab: String,
    /// Rótulo em português.
    pub label: String,
}

/// `resolveVoiceNavigationAction(command)` com as regras na ordem do Node.
pub fn resolve_voice_navigation_action(command: &str) -> Option<VoiceNavigationAction> {
    let normalized = command
        .to_lowercase()
        .chars()
        .filter(|character| !('\u{0300}'..='\u{036f}').contains(character))
        .map(fold_accent)
        .collect::<String>();
    let normalized = normalized.trim();

    const RULES: &[(&str, &str, &str)] = &[
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre|novo)\b.*\b(chat|conversa|conversas)\b|\b(chat)\b",
            "chat",
            "o Chat",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(tarefa|tarefas)\b",
            "tasks",
            "Tarefas",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(fluxo|fluxos|workflow)\b",
            "workflows",
            "o Monitor de Fluxos",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(agente|agentes)\b",
            "agents",
            "a Central de Agentes",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(aprovacao|aprovacoes|approvals?)\b",
            "approvals",
            "Aprovações",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(skills?|habilidades?)\b",
            "skills",
            "Skills",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(conhecimento|knowledge|base de conhecimento)\b",
            "knowledge",
            "o Conhecimento",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(escritorio|office)\b",
            "office",
            "o Escritório",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(estudio de midias?|midias?|imagens?|fotos?)\b",
            "media_studio",
            "o Estúdio de Mídias",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(estudio de videos?|videos?)\b",
            "video_studio",
            "o Estúdio de Vídeo",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(estudio de apresentacoes?|apresentacoes?|slides?)\b",
            "presentation_studio",
            "o Estúdio de Apresentações",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(estudio de voz|voz e audio|voz|audio)\b",
            "voice_studio",
            "o Estúdio de Voz e Áudio",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(estudio de aplicativos?|aplicativos?|app builder)\b",
            "app_builder",
            "o Estúdio de Aplicativos",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(backend studio|backend)\b",
            "backend_studio",
            "o Backend Studio",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(estudio de pacotes?|pacotes de marca|brand ?kits?)\b",
            "pack_studio",
            "o Estúdio de Pacotes",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(git|repositorios?)\b",
            "git",
            "Git & Repositórios",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(arquivos?|files?)\b",
            "files",
            "Arquivos",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(biblioteca de prompts|prompts?)\b",
            "prompts",
            "a Biblioteca de Prompts",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(comparar modelos?|modo comparar|comparar)\b",
            "compare",
            "o Modo Comparar",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(artefatos?|workspace de artefatos)\b",
            "artifacts",
            "o Workspace de Artefatos",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(ajuda|guias?|tutorial)\b",
            "learning",
            "Ajuda & Guias",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(configuracao|configuracoes|ajuste|ajustes)\b",
            "settings",
            "Configurações",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(loja|pacote|pacotes)\b",
            "store",
            "a Loja Unificada",
        ),
        (
            r"\b(abrir?|abr[ae]|ir para|vai para|mostrar?|mostre)\b.*\b(projeto|projetos)\b",
            "workspace",
            "Projetos",
        ),
        (
            r"\b(abrir?|ir para|vai para|voltar para)\b.*\b(inicio|visao geral|home)\b",
            "overview",
            "a Visão Geral",
        ),
    ];

    for (pattern, tab, label) in RULES {
        if let Ok(regex) = Regex::new(pattern) {
            if regex.is_match(normalized) {
                return Some(VoiceNavigationAction {
                    tab: (*tab).to_owned(),
                    label: (*label).to_owned(),
                });
            }
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Dependências injetadas
// ---------------------------------------------------------------------------

/// Entrada de uma transcrição de áudio do turno.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveTranscribeInput {
    /// Áudio em base64 (WAV quando o turno é PCM).
    pub audio_base64: String,
    /// Mime enviado ao provedor.
    pub mime_type: String,
    /// Idioma pedido (até 5 caracteres).
    pub language: String,
}

/// Resultado de transcrição (`AudioTranscriptionResult`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveTranscript {
    /// Texto transcrito.
    pub transcript: String,
    /// Provedor (`python_worker_whisper`, ...).
    pub provider: String,
    /// Modelo usado, quando houver.
    pub model: Option<String>,
}

/// Motor de transcrição do Modo Live.
///
/// `transcribe` é o caminho final da cascata e `partial` a transcrição curta do
/// worker local; ambos rodam no worker Python neste porte.
pub trait LiveTranscriber: Send + Sync {
    /// Transcreve o turno completo.
    fn transcribe<'a>(
        &'a self,
        input: LiveTranscribeInput,
    ) -> Pin<Box<dyn Future<Output = Result<Option<LiveTranscript>, String>> + Send + 'a>>;

    /// Transcreve a janela recente do turno PCM (best-effort).
    fn partial<'a>(
        &'a self,
        audio_base64: String,
        language: String,
    ) -> Pin<Box<dyn Future<Output = Option<String>> + Send + 'a>>;
}

/// Pedido do `live.text` ao assistente.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveAssistantRequest {
    /// Fala do usuário.
    pub prompt: String,
    /// Histórico recente desta sessão Live, ordenado do mais antigo ao mais novo.
    pub history: Vec<Value>,
    /// Sessão Live (vira `sessionId` do comando).
    pub session_id: String,
    /// Usuário dono da sessão WS.
    pub user_id: String,
    /// Sessão WS autenticada.
    pub user_session_id: String,
    /// Papel do usuário na sessão WS.
    pub user_role: String,
}

/// Campos do evento `live.reply` que vêm da resposta do assistente.
///
/// `None` é o `undefined` do Node: a chave é omitida no `JSON.stringify`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveAssistantReply {
    /// Texto da resposta (`String(result.reply || '')`).
    pub reply: String,
    /// Card de controle, quando o pipeline produzir.
    pub control: Option<Value>,
    /// Desambiguação pendente.
    pub disambiguation: Option<Value>,
    /// Aprovação pendente.
    pub pending_approval: Option<Value>,
    /// Card estruturado (ex.: clima).
    pub card: Option<Value>,
    /// Plano e pareceres dos especialistas chamados neste turno.
    pub orchestration: Option<Value>,
}

/// Executa um turno textual do assistente.
pub trait LiveAssistant: Send + Sync {
    /// Responde ao pedido ou devolve a mensagem de falha.
    fn reply<'a>(
        &'a self,
        request: LiveAssistantRequest,
    ) -> Pin<Box<dyn Future<Output = Result<LiveAssistantReply, String>> + Send + 'a>>;
}

/// Usuário da conexão WS que originou a mensagem.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveContext {
    /// Username da sessão (o `userId` do Node).
    pub user_id: String,
    /// Id da sessão WS.
    pub session_id: String,
    /// Papel (`admin`/`developer`/`auditor`).
    pub role: String,
}

// ---------------------------------------------------------------------------
// Turnos de áudio
// ---------------------------------------------------------------------------

/// Turno de áudio em andamento (`LiveAudioTurn`).
#[derive(Debug, Clone, PartialEq, Eq)]
struct LiveAudioTurn {
    id: String,
    mime_type: String,
    language: String,
    chunks: Vec<Vec<u8>>,
    bytes: usize,
    started_at: i64,
    is_pcm: bool,
    sample_rate: u32,
    bytes_at_last_partial: usize,
    partial_in_flight: bool,
}

/// Estado mutável compartilhado do transporte (equivalente aos `Map` de
/// módulo do Node), separado das dependências injetadas.
#[derive(Default)]
struct LiveShared {
    turns: HashMap<String, LiveAudioTurn>,
    /// Histórico textual recente por usuário + sessão Live (não mistura sessões).
    histories: HashMap<String, Vec<Value>>,
    /// `AbortController` por sessão: geração + canal de cancelamento.
    inflight: HashMap<String, (u64, oneshot::Sender<()>)>,
    generation: AtomicU64,
}

/// Transporte `live.*` do servidor WebSocket nativo.
///
/// Clonável: as conexões compartilham os mesmos turnos/inflight, como os `Map`
/// globais do Node.
#[derive(Clone)]
pub struct LiveTransport {
    sessions: Arc<Mutex<LiveState>>,
    shared: Arc<Mutex<LiveShared>>,
    clock: Arc<dyn Clock>,
    ids: Arc<dyn IdSource>,
    transcriber: Arc<dyn LiveTranscriber>,
    assistant: Option<Arc<dyn LiveAssistant>>,
}

impl std::fmt::Debug for LiveTransport {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("LiveTransport")
            .field("has_assistant", &self.assistant.is_some())
            .finish_non_exhaustive()
    }
}

impl LiveTransport {
    /// Transporte com sessões, relógio, ids e transcritor injetados.
    pub fn new(
        sessions: Arc<Mutex<LiveState>>,
        clock: Arc<dyn Clock>,
        ids: Arc<dyn IdSource>,
        transcriber: Arc<dyn LiveTranscriber>,
    ) -> Self {
        Self {
            sessions,
            shared: Arc::new(Mutex::new(LiveShared::default())),
            clock,
            ids,
            transcriber,
            assistant: None,
        }
    }

    /// Liga o executor do `live.text`.
    pub fn with_assistant(mut self, assistant: Arc<dyn LiveAssistant>) -> Self {
        self.assistant = Some(assistant);
        self
    }

    /// Mensagem JSON crua (texto do frame WS) → quadros de resposta.
    pub async fn handle(&self, text: &str, ctx: &LiveContext) -> Vec<String> {
        let Ok(message) = serde_json::from_str::<Value>(text) else {
            return Vec::new();
        };
        self.handle_value(&message, ctx).await
    }

    /// Mensagem já decodificada → quadros de resposta, na ordem do Node.
    ///
    /// Nunca entra em pânico; falhas inesperadas viram `live_handler_failed`.
    pub async fn handle_value(&self, message: &Value, ctx: &LiveContext) -> Vec<String> {
        let msg_type = match message.get("type") {
            Some(Value::String(text)) => text.clone(),
            _ => String::new(),
        };
        if !msg_type.starts_with("live.") {
            return Vec::new();
        }
        match self.dispatch(&msg_type, message.get("payload"), ctx).await {
            Ok(frames) => frames,
            Err(detail) => vec![self.event(
                "live.error",
                json!({ "error": "live_handler_failed", "detail": js_slice(&detail, 200) }),
            )],
        }
    }

    async fn dispatch(
        &self,
        msg_type: &str,
        payload: Option<&Value>,
        ctx: &LiveContext,
    ) -> Result<Vec<String>, String> {
        let empty = Map::new();
        let payload = payload.and_then(Value::as_object).unwrap_or(&empty);
        let mut frames = Vec::new();

        if msg_type == "live.ping" {
            frames.push(self.event("live.pong", json!({ "at": self.now_iso() })));
            return Ok(frames);
        }

        if msg_type == "live.start" {
            let opened = lock(&self.sessions).open(
                LiveOpenInput {
                    user_id: &ctx.user_id,
                    mode: Some(resolve_mode(payload.get("mode"))),
                    transport: Some(SessionTransport::Websocket),
                    resume_session_id: payload.get("session_id").and_then(Value::as_str),
                },
                self.clock.as_ref(),
                self.ids.as_ref(),
            );
            frames.push(self.event(
                "live.started",
                serde_json::to_value(&opened).unwrap_or(Value::Null),
            ));
            return Ok(frames);
        }

        let session_id = match payload.get("session_id") {
            Some(Value::String(value)) => value.clone(),
            _ => String::new(),
        };
        let Some(session) = self.owned_session(&session_id, &ctx.user_id) else {
            frames.push(self.event(
                "live.error",
                json!({
                    "error": "session_not_found",
                    "session_id": if session_id.is_empty() { Value::Null } else { Value::String(session_id) },
                }),
            ));
            return Ok(frames);
        };

        let requested_turn_id = match payload.get("turn_id") {
            Some(Value::String(value)) => value.trim().to_owned(),
            _ => String::new(),
        };

        match msg_type {
            "live.audio.begin" => self.audio_begin(&session, payload, &mut frames),
            "live.audio.chunk" => {
                self.audio_chunk(&session, &requested_turn_id, payload, &mut frames)
                    .await
            }
            "live.audio.end" => {
                self.audio_end(&session, &requested_turn_id, &mut frames)
                    .await
            }
            "live.audio.cancel" => {
                lock(&self.shared).turns.remove(&session.id);
                frames.push(self.event(
                    "live.audio.cancelled",
                    json!({
                        "session_id": session.id,
                        "turn_id": if requested_turn_id.is_empty() { Value::Null } else { Value::String(requested_turn_id) },
                    }),
                ));
            }
            "live.text" => self.text(&session, payload, ctx, &mut frames).await,
            "live.barge_in" => {
                self.abort(&session.id);
                lock(&self.shared).turns.remove(&session.id);
                let updated = lock(&self.sessions).interrupt(&session.id, &self.now_iso());
                frames.push(self.event(
                    "live.interrupted",
                    json!({
                        "session_id": session.id,
                        "budget_ms": BARGE_IN_BUDGET_MS,
                        "session": updated,
                    }),
                ));
            }
            "live.mute" => {
                let muted = !matches!(payload.get("muted"), Some(Value::Bool(false)));
                let now = self.now_iso();
                let updated = lock(&self.sessions).set_muted(&session.id, muted, &now);
                frames.push(self.event(
                    "live.muted",
                    json!({ "session_id": session.id, "session": updated }),
                ));
            }
            "live.mode" => {
                let mode = resolve_mode(payload.get("mode"));
                let now = self.now_iso();
                let updated = lock(&self.sessions).set_mode(&session.id, mode, &now);
                frames.push(self.event(
                    "live.mode_changed",
                    json!({ "session_id": session.id, "session": updated }),
                ));
            }
            "live.stop" => {
                self.abort(&session.id);
                lock(&self.shared).turns.remove(&session.id);
                let updated = lock(&self.sessions).close(&session.id, &self.now_iso());
                frames.push(self.event(
                    "live.stopped",
                    json!({ "session_id": session.id, "session": updated }),
                ));
            }
            "live.audio" => {
                frames.push(self.event(
                    "live.fallback",
                    json!({
                        "session_id": session.id,
                        "reason": "audio_uses_http_transport",
                        "transcribe_endpoint": "/api/v1/voice/transcribe",
                        "tts_endpoint": "/api/v1/voice/tts",
                    }),
                ));
            }
            other => {
                frames.push(self.event(
                    "live.error",
                    json!({ "error": "unknown_live_message", "type": other, "session_id": session.id }),
                ));
            }
        }
        Ok(frames)
    }

    // ------------------------------------------------------------- sessão

    fn owned_session(&self, session_id: &str, user_id: &str) -> Option<LiveSessionState> {
        if session_id.is_empty() {
            return None;
        }
        lock(&self.sessions)
            .get(session_id)
            .filter(|session| session.user_id == user_id)
    }

    // -------------------------------------------------------------- áudio

    fn audio_begin(
        &self,
        session: &LiveSessionState,
        payload: &Map<String, Value>,
        frames: &mut Vec<String>,
    ) {
        self.evict_stale_turns();
        let raw_mime_type = string_or(payload.get("mime_type"), "audio/webm");
        let mime_type = normalize_audio_mime_type(Some(&Value::String(raw_mime_type.clone())));
        let is_pcm = is_pcm_audio_mime_type(Some(&Value::String(mime_type.clone())));
        if !is_pcm && !is_supported_audio_mime_type(&mime_type) {
            frames.push(self.event(
                "live.error",
                json!({
                    "error": "unsupported_audio_mime",
                    "session_id": session.id,
                    "mime_type": mime_type,
                }),
            ));
            return;
        }
        let requested_turn_id = match payload.get("turn_id") {
            Some(Value::String(value)) => value.trim().to_owned(),
            _ => String::new(),
        };
        let turn = LiveAudioTurn {
            id: if requested_turn_id.is_empty() {
                format!("turn_{}", self.random_uuid())
            } else {
                requested_turn_id
            },
            mime_type: mime_type.clone(),
            language: resolve_audio_language(payload.get("language")),
            chunks: Vec::new(),
            bytes: 0,
            started_at: self.clock.now_ms(),
            is_pcm,
            sample_rate: if is_pcm {
                resolve_pcm_sample_rate(&raw_mime_type, payload.get("sample_rate"))
            } else {
                0
            },
            bytes_at_last_partial: 0,
            partial_in_flight: false,
        };
        frames.push(self.event(
            "live.audio.started",
            json!({
                "session_id": session.id,
                "turn_id": turn.id,
                "mime_type": turn.mime_type,
                "sample_rate": if turn.is_pcm { Value::from(turn.sample_rate) } else { Value::Null },
                "partials": turn.is_pcm,
                "max_bytes": MAX_AUDIO_TURN_BYTES,
                "max_duration_ms": MAX_AUDIO_TURN_MS,
            }),
        ));
        lock(&self.shared).turns.insert(session.id.clone(), turn);
    }

    async fn audio_chunk(
        &self,
        session: &LiveSessionState,
        requested_turn_id: &str,
        payload: &Map<String, Value>,
        frames: &mut Vec<String>,
    ) {
        enum ChunkOutcome {
            Error(Value),
            TooLarge,
            Append,
        }

        let raw_chunk = match payload.get("audio_base64") {
            Some(value) if js_truthy(value) => js_string(value),
            _ => string_or(payload.get("chunk"), ""),
        };
        let raw_chunk = js_trim(&raw_chunk).to_owned();
        let chunk = if raw_chunk.is_empty() {
            Vec::new()
        } else {
            node_base64_decode(&raw_chunk)
        };
        let chunk_len = chunk.len();

        let outcome = {
            let mut shared = lock(&self.shared);
            let outcome = match shared.turns.get(&session.id) {
                None => ChunkOutcome::Error(json!({
                    "error": "audio_turn_not_started",
                    "session_id": session.id,
                })),
                Some(active) if !requested_turn_id.is_empty() && requested_turn_id != active.id => {
                    ChunkOutcome::Error(json!({
                        "error": "audio_turn_mismatch",
                        "session_id": session.id,
                        "turn_id": requested_turn_id,
                    }))
                }
                Some(active) if chunk.is_empty() || (active.is_pcm && chunk.len() % 2 != 0) => {
                    ChunkOutcome::Error(json!({
                        "error": "audio_chunk_invalid",
                        "session_id": session.id,
                    }))
                }
                Some(active) if active.bytes + chunk.len() > MAX_AUDIO_TURN_BYTES => {
                    ChunkOutcome::TooLarge
                }
                Some(_) => ChunkOutcome::Append,
            };
            match outcome {
                ChunkOutcome::Append => {
                    if let Some(active) = shared.turns.get_mut(&session.id) {
                        active.chunks.push(chunk);
                        active.bytes += chunk_len;
                    }
                }
                ChunkOutcome::TooLarge => {
                    shared.turns.remove(&session.id);
                }
                _ => {}
            }
            outcome
        };

        match outcome {
            ChunkOutcome::Error(payload) => frames.push(self.event("live.error", payload)),
            ChunkOutcome::TooLarge => frames.push(self.event(
                "live.error",
                json!({
                    "error": "audio_too_large",
                    "session_id": session.id,
                    "max_bytes": MAX_AUDIO_TURN_BYTES,
                }),
            )),
            ChunkOutcome::Append => {
                let turn = lock(&self.shared).turns.get(&session.id).cloned();
                if let Some(turn) = turn {
                    if let Some(frame) = self.emit_partial(session, &turn).await {
                        frames.push(frame);
                    }
                }
            }
        }
    }

    /// Parcial do turno PCM quando já há fala suficiente (best-effort).
    async fn emit_partial(
        &self,
        session: &LiveSessionState,
        turn: &LiveAudioTurn,
    ) -> Option<String> {
        if !turn.is_pcm {
            return None;
        }
        let min_bytes = ((u64::from(turn.sample_rate) * 2 * u64::from(PARTIAL_MIN_AUDIO_MS)) / 1000)
            .max(2) as usize;
        if turn.bytes.saturating_sub(turn.bytes_at_last_partial) < min_bytes {
            return None;
        }
        // Marca o envio antes do await, como o `partialInFlight` do Node.
        {
            let mut shared = lock(&self.shared);
            let current = shared.turns.get_mut(&session.id)?;
            if !same_turn(current, turn) || current.partial_in_flight() {
                return None;
            }
            current.set_partial_in_flight(true);
            current.bytes_at_last_partial = current.bytes;
        }

        let wav = pcm_recent_window(&turn.chunks, turn.sample_rate, PARTIAL_WINDOW_MS);
        let audio_base64 = base64_encode(&wav);
        let text = self
            .transcriber
            .partial(audio_base64, turn.language.clone())
            .await;
        if let Some(current) = lock(&self.shared).turns.get_mut(&session.id) {
            if same_turn(current, turn) {
                current.set_partial_in_flight(false);
            }
        }

        let transcript = js_trim(&text.unwrap_or_default()).to_owned();
        if transcript.is_empty() {
            return None;
        }
        // Só entrega se o turno continua o mesmo, a sessão não fechou e não
        // houve barge-in depois do início do turno.
        {
            let shared = lock(&self.shared);
            let current = shared.turns.get(&session.id)?;
            if !same_turn(current, turn) {
                return None;
            }
        }
        let session_now = lock(&self.sessions).get(&session.id)?;
        if session_now.status == LiveStatus::Closed {
            return None;
        }
        let barge_in_at = session_now
            .last_barge_in_at
            .as_deref()
            .and_then(crate::control_plane::clock::parse_iso_ms)
            .unwrap_or(0);
        if barge_in_at > turn.started_at {
            return None;
        }
        Some(self.event(
            "live.audio.partial",
            json!({
                "session_id": session.id,
                "turn_id": turn.id,
                "transcript": transcript,
                "provider": "python_worker_whisper",
                "bytes": turn.bytes,
            }),
        ))
    }

    async fn audio_end(
        &self,
        session: &LiveSessionState,
        requested_turn_id: &str,
        frames: &mut Vec<String>,
    ) {
        enum Finish {
            Error(Value),
            Turn(Box<LiveAudioTurn>),
        }

        let outcome = {
            let mut shared = lock(&self.shared);
            match shared.turns.get(&session.id) {
                None => Finish::Error(json!({
                    "error": "audio_turn_not_started",
                    "session_id": session.id,
                })),
                Some(active) if !requested_turn_id.is_empty() && requested_turn_id != active.id => {
                    Finish::Error(json!({
                        "error": "audio_turn_mismatch",
                        "session_id": session.id,
                        "turn_id": requested_turn_id,
                    }))
                }
                Some(active) => {
                    let turn = active.clone();
                    shared.turns.remove(&session.id);
                    Finish::Turn(Box::new(turn))
                }
            }
        };

        let turn = match outcome {
            Finish::Error(payload) => {
                frames.push(self.event("live.error", payload));
                return;
            }
            Finish::Turn(turn) => turn,
        };

        if turn.bytes == 0 {
            frames.push(self.event(
                "live.error",
                json!({ "error": "empty_audio", "session_id": session.id }),
            ));
            return;
        }

        frames.push(self.event(
            "live.audio.processing",
            json!({
                "session_id": session.id,
                "turn_id": turn.id,
                "bytes": turn.bytes,
            }),
        ));

        let audio_bytes = if turn.is_pcm {
            pcm_chunks_to_wav(&turn.chunks, turn.sample_rate)
        } else {
            turn.chunks.concat()
        };
        let audio_base64 = base64_encode(&audio_bytes);
        // PCM cru não é aceito pelos provedores de STT; o turno vira WAV mono.
        let transcribe_mime_type = if turn.is_pcm {
            "audio/wav".to_owned()
        } else {
            turn.mime_type.clone()
        };

        let result = self
            .transcriber
            .transcribe(LiveTranscribeInput {
                audio_base64,
                mime_type: transcribe_mime_type,
                language: turn.language.clone(),
            })
            .await;

        let session_now = match lock(&self.sessions).get(&session.id) {
            Some(session) => session,
            None => return,
        };
        let barge_in_at = session_now
            .last_barge_in_at
            .as_deref()
            .and_then(crate::control_plane::clock::parse_iso_ms)
            .unwrap_or(0);
        if session_now.status == LiveStatus::Closed || barge_in_at > turn.started_at {
            // Barge-in/stop durante a transcrição: descarta o resultado tardio.
            return;
        }

        match result {
            Ok(Some(transcript)) if !transcript.transcript.is_empty() => {
                frames.push(self.event(
                    "live.audio.transcript",
                    json!({
                        "session_id": session.id,
                        "turn_id": turn.id,
                        "transcript": transcript.transcript,
                        "provider": transcript.provider,
                        "model": transcript.model,
                        "bytes": turn.bytes,
                        "duration_ms": self.clock.now_ms().saturating_sub(turn.started_at),
                    }),
                ));
            }
            Ok(_) => frames.push(self.event(
                "live.error",
                json!({
                    "error": "transcription_unavailable",
                    "session_id": session.id,
                    "turn_id": turn.id,
                }),
            )),
            Err(error) => frames.push(self.event(
                "live.error",
                json!({
                    "error": "transcription_failed",
                    "session_id": session.id,
                    "turn_id": turn.id,
                    "detail": js_slice(&error, 200),
                }),
            )),
        }
    }

    fn evict_stale_turns(&self) {
        let now = self.clock.now_ms();
        lock(&self.shared)
            .turns
            .retain(|_, turn| now.saturating_sub(turn.started_at) <= MAX_AUDIO_TURN_MS);
    }

    // --------------------------------------------------------------- texto

    async fn text(
        &self,
        session: &LiveSessionState,
        payload: &Map<String, Value>,
        ctx: &LiveContext,
        frames: &mut Vec<String>,
    ) {
        let prompt = js_trim(&string_or(payload.get("prompt"), "")).to_owned();
        if prompt.is_empty() {
            frames.push(self.event(
                "live.error",
                json!({ "error": "prompt_required", "session_id": session.id }),
            ));
            return;
        }
        let Some(assistant) = self.assistant.clone() else {
            frames.push(self.event(
                "live.error",
                json!({ "error": "assistant_unavailable", "session_id": session.id }),
            ));
            return;
        };

        self.abort(&session.id);
        let generation = {
            let mut shared = lock(&self.shared);
            let generation = shared.generation.fetch_add(1, Ordering::SeqCst) + 1;
            let (cancel_tx, cancel_rx) = oneshot::channel();
            shared
                .inflight
                .insert(session.id.clone(), (generation, cancel_tx));
            (generation, cancel_rx)
        };
        let (generation, cancel_rx) = generation;

        frames.push(self.event(
            "live.thinking",
            json!({ "session_id": session.id, "prompt": js_slice(&prompt, 500) }),
        ));

        let history_key = format!("{}::{}", ctx.user_id, session.id);
        let history = lock(&self.shared)
            .histories
            .get(&history_key)
            .cloned()
            .unwrap_or_default();
        let request = LiveAssistantRequest {
            prompt: prompt.clone(),
            history,
            session_id: session.id.clone(),
            user_id: ctx.user_id.clone(),
            user_session_id: ctx.session_id.clone(),
            user_role: ctx.role.clone(),
        };
        let result = tokio::select! {
            result = assistant.reply(request) => Some(result),
            _ = cancel_rx => None,
        };

        {
            let mut shared = lock(&self.shared);
            if shared.inflight.get(&session.id).map(|(known, _)| *known) == Some(generation) {
                shared.inflight.remove(&session.id);
            }
        }

        let Some(result) = result else {
            return;
        };
        match result {
            Ok(reply) => {
                // Mantém contexto entre turnos da mesma sessão Live. A chave
                // inclui o proprietário para impedir colisões entre usuários.
                {
                    let mut shared = lock(&self.shared);
                    let history = shared.histories.entry(history_key.clone()).or_default();
                    history.push(json!({ "role": "user", "content": prompt.clone() }));
                    history.push(json!({ "role": "assistant", "content": reply.reply.clone() }));
                    if history.len() > 50 {
                        let excess = history.len() - 50;
                        history.drain(0..excess);
                    }
                    // Limite global de sessões com contexto volátil para evitar
                    // crescimento sem limite em instalações desktop de longa duração.
                    if shared.histories.len() > 256 {
                        if let Some(stale_key) = shared
                            .histories
                            .keys()
                            .find(|key| *key != &history_key)
                            .cloned()
                        {
                            shared.histories.remove(&stale_key);
                        }
                    }
                }
                let navigation = resolve_voice_navigation_action(&prompt);
                let mut payload = Map::new();
                payload.insert("session_id".to_owned(), json!(session.id));
                payload.insert("reply".to_owned(), json!(reply.reply));
                if let Some(control) = reply.control {
                    payload.insert("control".to_owned(), control);
                }
                if let Some(disambiguation) = reply.disambiguation {
                    payload.insert("disambiguation".to_owned(), disambiguation);
                }
                if let Some(pending_approval) = reply.pending_approval {
                    payload.insert("pendingApproval".to_owned(), pending_approval);
                }
                if let Some(card) = reply.card {
                    payload.insert("card".to_owned(), card);
                }
                payload.insert(
                    "action".to_owned(),
                    navigation
                        .map(|action| json!({ "type": "navigate", "tab": action.tab }))
                        .unwrap_or(Value::Null),
                );
                frames.push(self.event("live.reply", Value::Object(payload)));
            }
            Err(error) => frames.push(self.event(
                "live.error",
                json!({
                    "error": "assistant_failed",
                    "session_id": session.id,
                    "detail": js_slice(&error, 200),
                }),
            )),
        }
    }

    /// Cancela a execução em voo da sessão (`abort` do Node).
    fn abort(&self, session_id: &str) {
        if let Some((_, cancel)) = lock(&self.shared).inflight.remove(session_id) {
            let _ = cancel.send(());
        }
    }

    // -------------------------------------------------------------- helpers

    fn event(&self, event_type: &str, payload: Value) -> String {
        json!({ "type": event_type, "payload": payload, "at": self.now_iso() }).to_string()
    }

    fn now_iso(&self) -> String {
        self.clock.now_iso()
    }

    /// `crypto.randomUUID()` no formato v4 a partir do [`IdSource`].
    fn random_uuid(&self) -> String {
        let hex = self.ids.random_hex(16);
        let mut chars: Vec<char> = hex.chars().collect();
        // Sempre 32 caracteres hex (a fonte real devolve 2 por byte).
        while chars.len() < 32 {
            chars.push('0');
        }
        chars.truncate(32);
        chars[12] = '4';
        chars[16] = match chars[16] {
            '8' | '9' | 'a' | 'b' => chars[16],
            _ => '8',
        };
        let text: String = chars.into_iter().collect();
        format!(
            "{}-{}-{}-{}-{}",
            &text[0..8],
            &text[8..12],
            &text[12..16],
            &text[16..20],
            &text[20..32]
        )
    }
}

impl LiveAudioTurn {
    fn partial_in_flight(&self) -> bool {
        self.partial_in_flight
    }

    fn set_partial_in_flight(&mut self, value: bool) {
        self.partial_in_flight = value;
    }
}

/// Mesmo turno do Node (`audioTurns.get(session.id) === turn`): id e início.
fn same_turn(current: &LiveAudioTurn, turn: &LiveAudioTurn) -> bool {
    current.id == turn.id && current.started_at == turn.started_at
}

/// `resolveMode`: `discreet`/`focus` explícitos, senão `live`.
fn resolve_mode(value: Option<&Value>) -> LiveMode {
    match value.and_then(Value::as_str) {
        Some("discreet") => LiveMode::Discreet,
        Some("focus") => LiveMode::Focus,
        _ => LiveMode::Live,
    }
}

/// `resolveAudioLanguage`: `String(value || 'pt').slice(0, 5)`.
fn resolve_audio_language(value: Option<&Value>) -> String {
    let raw = match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => "pt".to_owned(),
    };
    js_slice(&raw, 5)
}

/// `String(value || fallback)`.
fn string_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use std::collections::VecDeque;

    use serde_json::Value;
    use tokio::sync::oneshot;

    use super::*;
    use crate::control_plane::clock::{FixedClock, SequentialIdSource};

    const T0: i64 = 1_700_000_000_000;
    const T0_ISO: &str = "2023-11-14T22:13:20.000Z";

    fn ctx(user: &str) -> LiveContext {
        LiveContext {
            user_id: user.to_owned(),
            session_id: "sess-ws".to_owned(),
            role: "admin".to_owned(),
        }
    }

    /// Transcritor roteirizado: filas de resultados finais e parciais + registro
    /// das entradas recebidas.
    #[derive(Default)]
    struct FakeTranscriber {
        finals: Mutex<VecDeque<Result<Option<LiveTranscript>, String>>>,
        partials: Mutex<VecDeque<Option<String>>>,
        calls: Mutex<Vec<LiveTranscribeInput>>,
        partial_calls: Mutex<Vec<(String, String)>>,
    }

    impl FakeTranscriber {
        fn with_final(result: Result<Option<LiveTranscript>, String>) -> Self {
            let fake = Self::default();
            fake.finals.lock().unwrap().push_back(result);
            fake
        }

        fn with_partial(text: Option<String>) -> Self {
            let fake = Self::default();
            fake.partials.lock().unwrap().push_back(text);
            fake
        }
    }

    impl LiveTranscriber for FakeTranscriber {
        fn transcribe<'a>(
            &'a self,
            input: LiveTranscribeInput,
        ) -> Pin<Box<dyn Future<Output = Result<Option<LiveTranscript>, String>> + Send + 'a>>
        {
            self.calls.lock().unwrap().push(input);
            let result = self.finals.lock().unwrap().pop_front().unwrap_or(Ok(None));
            Box::pin(async move { result })
        }

        fn partial<'a>(
            &'a self,
            audio_base64: String,
            language: String,
        ) -> Pin<Box<dyn Future<Output = Option<String>> + Send + 'a>> {
            self.partial_calls
                .lock()
                .unwrap()
                .push((audio_base64, language));
            let result = self.partials.lock().unwrap().pop_front().flatten();
            Box::pin(async move { result })
        }
    }

    /// Assistente roteirizado: devolve a próxima resposta e registra o pedido.
    #[derive(Default)]
    struct FakeAssistant {
        replies: Mutex<VecDeque<Result<LiveAssistantReply, String>>>,
        requests: Mutex<Vec<LiveAssistantRequest>>,
    }

    impl FakeAssistant {
        fn with_reply(reply: LiveAssistantReply) -> Self {
            let fake = Self::default();
            fake.replies.lock().unwrap().push_back(Ok(reply));
            fake
        }

        fn with_replies(replies: Vec<LiveAssistantReply>) -> Self {
            let fake = Self::default();
            fake.replies
                .lock()
                .unwrap()
                .extend(replies.into_iter().map(Ok));
            fake
        }

        fn with_error(message: &str) -> Self {
            let fake = Self::default();
            fake.replies
                .lock()
                .unwrap()
                .push_back(Err(message.to_owned()));
            fake
        }
    }

    impl LiveAssistant for FakeAssistant {
        fn reply<'a>(
            &'a self,
            request: LiveAssistantRequest,
        ) -> Pin<Box<dyn Future<Output = Result<LiveAssistantReply, String>> + Send + 'a>> {
            self.requests.lock().unwrap().push(request);
            let result = self
                .replies
                .lock()
                .unwrap()
                .pop_front()
                .unwrap_or(Err("sem roteiro".to_owned()));
            Box::pin(async move { result })
        }
    }

    /// Assistente que nunca responde e avisa quando foi chamado: prova o
    /// cancelamento do barge-in.
    struct HangingAssistant {
        started: Mutex<Option<oneshot::Sender<()>>>,
    }

    impl LiveAssistant for HangingAssistant {
        fn reply<'a>(
            &'a self,
            _request: LiveAssistantRequest,
        ) -> Pin<Box<dyn Future<Output = Result<LiveAssistantReply, String>> + Send + 'a>> {
            let started = self.started.lock().unwrap().take();
            Box::pin(async move {
                if let Some(started) = started {
                    let _ = started.send(());
                }
                std::future::pending::<Result<LiveAssistantReply, String>>().await
            })
        }
    }

    fn transport(
        transcriber: Arc<dyn LiveTranscriber>,
        assistant: Option<Arc<dyn LiveAssistant>>,
    ) -> LiveTransport {
        let transport = LiveTransport::new(
            Arc::new(Mutex::new(LiveState::default())),
            Arc::new(FixedClock::new(T0)),
            Arc::new(SequentialIdSource::new(0)),
            transcriber,
        );
        match assistant {
            Some(assistant) => transport.with_assistant(assistant),
            None => transport,
        }
    }

    fn noop_transcriber() -> Arc<dyn LiveTranscriber> {
        Arc::new(FakeTranscriber::default())
    }

    async fn send(transport: &LiveTransport, message: Value, user: &str) -> Vec<Value> {
        transport
            .handle_value(&message, &ctx(user))
            .await
            .into_iter()
            .map(|frame| serde_json::from_str(&frame).expect("quadro JSON"))
            .collect()
    }

    /// Abre uma sessão e devolve o id.
    async fn open_session(transport: &LiveTransport, user: &str) -> String {
        let frames = send(
            transport,
            json!({ "type": "live.start", "payload": {} }),
            user,
        )
        .await;
        frames[0]["payload"]["session"]["id"]
            .as_str()
            .expect("session.id")
            .to_owned()
    }

    // ------------------------------------------------------------ helpers

    #[test]
    fn mime_de_audio_normaliza_e_classifica_como_o_node() {
        assert_eq!(normalize_audio_mime_type(None), "audio/webm");
        assert_eq!(
            normalize_audio_mime_type(Some(&json!("Audio/WAV; codecs=1"))),
            "audio/wav"
        );
        assert_eq!(normalize_audio_mime_type(Some(&json!(" ; "))), "audio/webm");
        assert!(is_supported_audio_mime_type("audio/ogg"));
        assert!(!is_supported_audio_mime_type("video/mp4"));
        assert_eq!(audio_file_extension("audio/x-wav"), "wav");
        assert_eq!(audio_file_extension("video/mp4"), "webm");
        assert!(is_pcm_audio_mime_type(Some(&json!("audio/pcm;rate=16000"))));
        assert!(is_pcm_audio_mime_type(Some(&json!("audio/L16"))));
        assert!(!is_pcm_audio_mime_type(Some(&json!("audio/wav"))));
        assert!(!is_pcm_audio_mime_type(None));
    }

    #[test]
    fn taxa_do_pcm_prioriza_mime_depois_explicito_e_clampa() {
        assert_eq!(
            resolve_pcm_sample_rate("audio/pcm;rate=22050", None),
            22_050
        );
        assert_eq!(
            resolve_pcm_sample_rate("audio/pcm", Some(&json!(44100))),
            44_100
        );
        // Fora da faixa: clampa em 8–48 kHz.
        assert_eq!(
            resolve_pcm_sample_rate("audio/pcm", Some(&json!(100))),
            8_000
        );
        assert_eq!(
            resolve_pcm_sample_rate("audio/pcm", Some(&json!(96000))),
            48_000
        );
        // Inválidos caem no default de 16 kHz.
        assert_eq!(
            resolve_pcm_sample_rate("audio/pcm", Some(&json!("abc"))),
            16_000
        );
        assert_eq!(resolve_pcm_sample_rate("audio/pcm", None), 16_000);
    }

    #[test]
    fn wav_tem_cabecalho_riff_mono_e_dados_concatenados() {
        let wav = pcm_chunks_to_wav(&[vec![1, 2], vec![3, 4, 5, 6]], 16_000);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[12..16], b"fmt ");
        assert_eq!(u32::from_le_bytes(wav[16..20].try_into().unwrap()), 16);
        assert_eq!(u16::from_le_bytes(wav[20..22].try_into().unwrap()), 1);
        assert_eq!(u16::from_le_bytes(wav[22..24].try_into().unwrap()), 1);
        assert_eq!(u32::from_le_bytes(wav[24..28].try_into().unwrap()), 16_000);
        assert_eq!(u32::from_le_bytes(wav[28..32].try_into().unwrap()), 32_000);
        assert_eq!(u32::from_le_bytes(wav[40..44].try_into().unwrap()), 6);
        assert_eq!(&wav[44..], &[1, 2, 3, 4, 5, 6]);
    }

    #[test]
    fn janela_recente_corta_do_fim_do_turno() {
        // 1 s a 16 kHz = 32.000 bytes; janela de 100 ms = 3.200 bytes.
        let chunks = vec![vec![1u8; 2_000], vec![2u8; 2_000]];
        let wav = pcm_recent_window(&chunks, 16_000, 100);
        assert_eq!(wav.len(), 44 + 3_200);
        // A janela pega o bloco final inteiro (2) e 1.200 bytes do anterior (1).
        assert!(wav[44..1_244].iter().all(|byte| *byte == 1));
        assert!(wav[1_244..].iter().all(|byte| *byte == 2));
        // Turno menor que a janela: WAV completo.
        let full = pcm_recent_window(&chunks, 16_000, 8_000);
        assert_eq!(full.len(), 44 + 4_000);
    }

    #[test]
    fn base64_do_node_aceita_url_safe_ignora_invalidos_e_para_no_padding() {
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b""), "");
        assert_eq!(node_base64_decode("Zm9vYmFy"), b"foobar");
        assert_eq!(node_base64_decode("YQ=="), b"a");
        // Padding encerra: o restante é ignorado, como o Buffer do Node.
        assert_eq!(node_base64_decode("YQ==YQ=="), b"a");
        // Caracteres inválidos são pulados e o alfabeto url-safe é aceito.
        assert_eq!(node_base64_decode("Y!Q"), b"a");
        assert_eq!(node_base64_decode("-_8"), vec![0xfb, 0xff]);
    }

    #[test]
    fn intencao_de_navegacao_segue_as_regras_do_node() {
        let cases = [
            ("abre o chat", Some("chat")),
            ("Chat", Some("chat")),
            ("vai para tarefas", Some("tasks")),
            ("mostra os fluxos", Some("workflows")),
            ("abrir agentes", Some("agents")),
            ("ir para configurações", Some("settings")),
            ("abrir a loja", Some("store")),
            ("mostra projetos", Some("workspace")),
            ("voltar para o início", Some("overview")),
            ("abrir o estúdio de mídias", Some("media_studio")),
            ("abrir o estúdio de vídeo", Some("video_studio")),
            ("mostra as apresentações", Some("presentation_studio")),
            ("abrir o estúdio de voz e áudio", Some("voice_studio")),
            ("abre o estúdio de aplicativos", Some("app_builder")),
            ("abrir o backend studio", Some("backend_studio")),
            ("abrir o estúdio de pacotes", Some("pack_studio")),
            ("abre o escritório", Some("office")),
            ("abrir o conhecimento", Some("knowledge")),
            ("mostrar as skills", Some("skills")),
            ("abrir as aprovações", Some("approvals")),
            ("abrir os arquivos", Some("files")),
            ("abrir o git", Some("git")),
            ("abrir a biblioteca de prompts", Some("prompts")),
            ("abrir o modo comparar", Some("compare")),
            ("abrir o workspace de artefatos", Some("artifacts")),
            ("abrir a ajuda", Some("learning")),
            ("qual o clima?", None),
            ("", None),
        ];
        for (command, expected) in cases {
            assert_eq!(
                resolve_voice_navigation_action(command)
                    .map(|action| action.tab)
                    .as_deref(),
                expected,
                "comando {command:?}"
            );
        }
        assert_eq!(
            resolve_voice_navigation_action("abre o chat")
                .unwrap()
                .label,
            "o Chat"
        );
        // Acentos são dobrados antes do casamento.
        assert_eq!(
            resolve_voice_navigation_action("Abrir a configuração")
                .map(|action| action.tab)
                .as_deref(),
            Some("settings")
        );
    }

    #[test]
    fn uuid_v4_tem_o_formato_do_crypto_random_uuid() {
        let transport = transport(noop_transcriber(), None);
        let uuid = transport.random_uuid();
        assert_eq!(uuid.len(), 36);
        let parts: Vec<&str> = uuid.split('-').collect();
        assert_eq!(
            parts.iter().map(|part| part.len()).collect::<Vec<_>>(),
            vec![8, 4, 4, 4, 12]
        );
        assert_eq!(parts[2].chars().next(), Some('4'));
        assert!(matches!(
            parts[3].chars().next(),
            Some('8') | Some('9') | Some('a') | Some('b')
        ));
    }

    // ------------------------------------------------------------ sessão

    #[tokio::test]
    async fn start_abre_sessao_com_token_efemero_e_retoma_a_mesma() {
        let transport = transport(noop_transcriber(), None);
        let frames = send(
            &transport,
            json!({ "type": "live.start", "payload": {} }),
            "ana",
        )
        .await;
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0]["type"], "live.started");
        assert_eq!(frames[0]["at"], T0_ISO);
        let payload = &frames[0]["payload"];
        assert_eq!(payload["session"]["userId"], "ana");
        assert_eq!(payload["session"]["status"], "active");
        assert_eq!(payload["session"]["transport"], "websocket");
        assert_eq!(payload["session"]["mode"], "live");
        assert_eq!(payload["session"]["createdAt"], T0_ISO);
        assert_eq!(payload["session"]["fallbackToText"], json!(true));
        assert_eq!(payload["session"]["toolCalls"], 0);
        assert!(payload["session"].get("lastBargeInAt").is_none());
        assert!(payload["ephemeralToken"]
            .as_str()
            .unwrap()
            .starts_with("eph_"));
        assert_eq!(payload["expiresAt"], "2023-11-14T22:14:20.000Z");
        assert_eq!(payload["fallbackToText"], json!(true));

        let id = payload["session"]["id"].as_str().unwrap();
        let resumed = send(
            &transport,
            json!({ "type": "live.start", "payload": { "session_id": id, "mode": "focus" } }),
            "ana",
        )
        .await;
        assert_eq!(resumed[0]["payload"]["session"]["id"], id);
        // Retomada preserva o modo existente, como o spread do Node.
        assert_eq!(resumed[0]["payload"]["session"]["mode"], "live");
    }

    #[tokio::test]
    async fn mute_mode_barge_in_e_stop_mutam_a_sessao() {
        let transport = transport(noop_transcriber(), None);
        let id = open_session(&transport, "ana").await;

        let muted = send(
            &transport,
            json!({ "type": "live.mute", "payload": { "session_id": id } }),
            "ana",
        )
        .await;
        assert_eq!(muted[0]["type"], "live.muted");
        assert_eq!(muted[0]["payload"]["session"]["status"], "muted");

        let unmuted = send(
            &transport,
            json!({ "type": "live.mute", "payload": { "session_id": id, "muted": false } }),
            "ana",
        )
        .await;
        assert_eq!(unmuted[0]["payload"]["session"]["status"], "active");

        let mode = send(
            &transport,
            json!({ "type": "live.mode", "payload": { "session_id": id, "mode": "discreet" } }),
            "ana",
        )
        .await;
        assert_eq!(mode[0]["type"], "live.mode_changed");
        assert_eq!(mode[0]["payload"]["session"]["mode"], "discreet");

        let interrupted = send(
            &transport,
            json!({ "type": "live.barge_in", "payload": { "session_id": id } }),
            "ana",
        )
        .await;
        assert_eq!(interrupted[0]["type"], "live.interrupted");
        assert_eq!(interrupted[0]["payload"]["budget_ms"], 150);
        assert_eq!(
            interrupted[0]["payload"]["session"]["lastBargeInAt"],
            T0_ISO
        );

        let stopped = send(
            &transport,
            json!({ "type": "live.stop", "payload": { "session_id": id } }),
            "ana",
        )
        .await;
        assert_eq!(stopped[0]["type"], "live.stopped");
        assert_eq!(stopped[0]["payload"]["session"]["status"], "closed");
    }

    #[tokio::test]
    async fn sessao_de_outro_dono_nao_e_enxergada() {
        let transport = transport(noop_transcriber(), None);
        let id = open_session(&transport, "ana").await;
        let frames = send(
            &transport,
            json!({ "type": "live.mute", "payload": { "session_id": id } }),
            "beto",
        )
        .await;
        assert_eq!(frames[0]["type"], "live.error");
        assert_eq!(frames[0]["payload"]["error"], "session_not_found");
        assert_eq!(frames[0]["payload"]["session_id"], id);

        // Sem session_id o campo sai null, como `sessionId || null`.
        let missing = send(&transport, json!({ "type": "live.stop" }), "ana").await;
        assert_eq!(missing[0]["payload"]["session_id"], Value::Null);

        // Mensagem live desconhecida com sessão válida.
        let unknown = send(
            &transport,
            json!({ "type": "live.desconhecida", "payload": { "session_id": id } }),
            "ana",
        )
        .await;
        assert_eq!(
            unknown[0]["payload"],
            json!({ "error": "unknown_live_message", "type": "live.desconhecida", "session_id": id })
        );
    }

    #[tokio::test]
    async fn ping_e_audio_fallback_respondem_como_o_node() {
        let transport = transport(noop_transcriber(), None);
        let pong = send(&transport, json!({ "type": "live.ping" }), "ana").await;
        assert_eq!(pong[0]["type"], "live.pong");
        assert_eq!(pong[0]["payload"]["at"], T0_ISO);

        let id = open_session(&transport, "ana").await;
        let fallback = send(
            &transport,
            json!({ "type": "live.audio", "payload": { "session_id": id } }),
            "ana",
        )
        .await;
        assert_eq!(fallback[0]["type"], "live.fallback");
        assert_eq!(
            fallback[0]["payload"],
            json!({
                "session_id": id,
                "reason": "audio_uses_http_transport",
                "transcribe_endpoint": "/api/v1/voice/transcribe",
                "tts_endpoint": "/api/v1/voice/tts",
            })
        );
    }

    // ------------------------------------------------------------- áudio

    #[tokio::test]
    async fn audio_begin_valida_mime_e_anuncia_o_turno() {
        let transport = transport(noop_transcriber(), None);
        let id = open_session(&transport, "ana").await;

        let invalid = send(
            &transport,
            json!({
                "type": "live.audio.begin",
                "payload": { "session_id": id, "mime_type": "video/mp4" },
            }),
            "ana",
        )
        .await;
        assert_eq!(invalid[0]["payload"]["error"], "unsupported_audio_mime");
        assert_eq!(invalid[0]["payload"]["mime_type"], "video/mp4");

        let started = send(
            &transport,
            json!({
                "type": "live.audio.begin",
                "payload": { "session_id": id, "turn_id": "turn_1", "mime_type": "audio/pcm;rate=16000" },
            }),
            "ana",
        )
        .await;
        assert_eq!(started[0]["type"], "live.audio.started");
        assert_eq!(started[0]["payload"]["turn_id"], "turn_1");
        assert_eq!(started[0]["payload"]["mime_type"], "audio/pcm");
        assert_eq!(started[0]["payload"]["sample_rate"], 16_000);
        assert_eq!(started[0]["payload"]["partials"], json!(true));
        assert_eq!(started[0]["payload"]["max_bytes"], MAX_AUDIO_TURN_BYTES);
        assert_eq!(started[0]["payload"]["max_duration_ms"], MAX_AUDIO_TURN_MS);
    }

    #[tokio::test]
    async fn audio_chunk_exige_turno_e_rejeita_pcm_impar() {
        let transport = transport(noop_transcriber(), None);
        let id = open_session(&transport, "ana").await;

        let missing = send(
            &transport,
            json!({ "type": "live.audio.chunk", "payload": { "session_id": id, "audio_base64": "YQ==" } }),
            "ana",
        )
        .await;
        assert_eq!(missing[0]["payload"]["error"], "audio_turn_not_started");

        send(
            &transport,
            json!({
                "type": "live.audio.begin",
                "payload": { "session_id": id, "turn_id": "t", "mime_type": "audio/pcm" },
            }),
            "ana",
        )
        .await;
        // "hello" tem 5 bytes: ímpar para PCM16.
        let odd = send(
            &transport,
            json!({ "type": "live.audio.chunk", "payload": { "session_id": id, "audio_base64": "aGVsbG8=" } }),
            "ana",
        )
        .await;
        assert_eq!(odd[0]["payload"]["error"], "audio_chunk_invalid");

        let mismatch = send(
            &transport,
            json!({
                "type": "live.audio.chunk",
                "payload": { "session_id": id, "turn_id": "outro", "audio_base64": "YQ==" },
            }),
            "ana",
        )
        .await;
        assert_eq!(mismatch[0]["payload"]["error"], "audio_turn_mismatch");
        assert_eq!(mismatch[0]["payload"]["turn_id"], "outro");
    }

    #[tokio::test]
    async fn audio_chunk_emite_parcial_pcm_do_worker() {
        let transcriber = Arc::new(FakeTranscriber::with_partial(Some("  oi  ".to_owned())));
        let transport = transport(transcriber.clone(), None);
        let id = open_session(&transport, "ana").await;
        send(
            &transport,
            json!({
                "type": "live.audio.begin",
                "payload": { "session_id": id, "turn_id": "t", "mime_type": "audio/pcm", "language": "pt-BR" },
            }),
            "ana",
        )
        .await;

        // 16.000 bytes = 500 ms a 16 kHz: limiar da parcial.
        let audio = base64_encode(&vec![0u8; 16_000]);
        let frames = send(
            &transport,
            json!({ "type": "live.audio.chunk", "payload": { "session_id": id, "audio_base64": audio } }),
            "ana",
        )
        .await;
        assert_eq!(frames.len(), 1);
        assert_eq!(frames[0]["type"], "live.audio.partial");
        assert_eq!(frames[0]["payload"]["transcript"], "oi");
        assert_eq!(frames[0]["payload"]["provider"], "python_worker_whisper");
        assert_eq!(frames[0]["payload"]["bytes"], 16_000);

        let calls = transcriber.partial_calls.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].1, "pt-BR");
        // A parcial manda um WAV da janela recente.
        let wav = node_base64_decode(&calls[0].0);
        assert_eq!(&wav[0..4], b"RIFF");
    }

    #[tokio::test]
    async fn audio_end_transcreve_e_descarta_resultado_tardio() {
        let transcriber = Arc::new(FakeTranscriber::with_final(Ok(Some(LiveTranscript {
            transcript: "texto final".to_owned(),
            provider: "python_worker_whisper".to_owned(),
            model: Some("faster-whisper".to_owned()),
        }))));
        let transport = transport(transcriber.clone(), None);
        let id = open_session(&transport, "ana").await;
        send(
            &transport,
            json!({ "type": "live.audio.begin", "payload": { "session_id": id, "turn_id": "t", "mime_type": "audio/wav" } }),
            "ana",
        )
        .await;
        send(
            &transport,
            json!({ "type": "live.audio.chunk", "payload": { "session_id": id, "audio_base64": "aGVsbG8=" } }),
            "ana",
        )
        .await;

        let frames = send(
            &transport,
            json!({ "type": "live.audio.end", "payload": { "session_id": id, "turn_id": "t" } }),
            "ana",
        )
        .await;
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0]["type"], "live.audio.processing");
        assert_eq!(frames[0]["payload"]["bytes"], 5);
        assert_eq!(frames[1]["type"], "live.audio.transcript");
        assert_eq!(frames[1]["payload"]["transcript"], "texto final");
        assert_eq!(frames[1]["payload"]["provider"], "python_worker_whisper");
        assert_eq!(frames[1]["payload"]["model"], "faster-whisper");
        assert_eq!(frames[1]["payload"]["duration_ms"], 0);

        let calls = transcriber.calls.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].mime_type, "audio/wav");
    }

    #[tokio::test]
    async fn audio_end_sem_turno_vazio_indisponivel_e_falha() {
        let transport = transport(
            Arc::new(FakeTranscriber::with_final(Err("rede caiu".to_owned()))),
            None,
        );
        let id = open_session(&transport, "ana").await;

        let missing = send(
            &transport,
            json!({ "type": "live.audio.end", "payload": { "session_id": id } }),
            "ana",
        )
        .await;
        assert_eq!(missing[0]["payload"]["error"], "audio_turn_not_started");

        send(
            &transport,
            json!({ "type": "live.audio.begin", "payload": { "session_id": id, "mime_type": "audio/wav" } }),
            "ana",
        )
        .await;
        let empty = send(
            &transport,
            json!({ "type": "live.audio.end", "payload": { "session_id": id } }),
            "ana",
        )
        .await;
        assert_eq!(empty[0]["payload"]["error"], "empty_audio");

        send(
            &transport,
            json!({ "type": "live.audio.begin", "payload": { "session_id": id, "mime_type": "audio/wav" } }),
            "ana",
        )
        .await;
        send(
            &transport,
            json!({ "type": "live.audio.chunk", "payload": { "session_id": id, "audio_base64": "aGVsbG8=" } }),
            "ana",
        )
        .await;
        let failed = send(
            &transport,
            json!({ "type": "live.audio.end", "payload": { "session_id": id } }),
            "ana",
        )
        .await;
        assert_eq!(failed[1]["payload"]["error"], "transcription_failed");
        assert_eq!(failed[1]["payload"]["detail"], "rede caiu");
    }

    #[tokio::test]
    async fn audio_cancel_limpa_o_turno() {
        let transport = transport(noop_transcriber(), None);
        let id = open_session(&transport, "ana").await;
        send(
            &transport,
            json!({ "type": "live.audio.begin", "payload": { "session_id": id, "turn_id": "t1", "mime_type": "audio/wav" } }),
            "ana",
        )
        .await;
        let cancelled = send(
            &transport,
            json!({ "type": "live.audio.cancel", "payload": { "session_id": id, "turn_id": "t1" } }),
            "ana",
        )
        .await;
        assert_eq!(
            cancelled[0]["payload"],
            json!({ "session_id": id, "turn_id": "t1" })
        );
        let end = send(
            &transport,
            json!({ "type": "live.audio.end", "payload": { "session_id": id } }),
            "ana",
        )
        .await;
        assert_eq!(end[0]["payload"]["error"], "audio_turn_not_started");
    }

    // ------------------------------------------------------------- texto

    #[tokio::test]
    async fn text_exige_prompt_e_runtime() {
        let transport = transport(noop_transcriber(), None);
        let id = open_session(&transport, "ana").await;

        let empty = send(
            &transport,
            json!({ "type": "live.text", "payload": { "session_id": id, "prompt": "   " } }),
            "ana",
        )
        .await;
        assert_eq!(empty[0]["payload"]["error"], "prompt_required");

        let unavailable = send(
            &transport,
            json!({ "type": "live.text", "payload": { "session_id": id, "prompt": "oi" } }),
            "ana",
        )
        .await;
        assert_eq!(unavailable[0]["payload"]["error"], "assistant_unavailable");
    }

    #[tokio::test]
    async fn text_responde_com_navegacao_e_repassa_o_pedido() {
        let assistant = Arc::new(FakeAssistant::with_reply(LiveAssistantReply {
            reply: "Abrindo o chat.".to_owned(),
            ..LiveAssistantReply::default()
        }));
        let transport = transport(noop_transcriber(), Some(assistant.clone()));
        let id = open_session(&transport, "ana").await;

        let frames = send(
            &transport,
            json!({ "type": "live.text", "payload": { "session_id": id, "prompt": "abre o chat" } }),
            "ana",
        )
        .await;
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0]["type"], "live.thinking");
        assert_eq!(frames[0]["payload"]["prompt"], "abre o chat");
        assert_eq!(frames[1]["type"], "live.reply");
        assert_eq!(frames[1]["payload"]["reply"], "Abrindo o chat.");
        assert_eq!(
            frames[1]["payload"]["action"],
            json!({ "type": "navigate", "tab": "chat" })
        );
        // Campos sem produção no núcleo ficam ausentes.
        for key in ["control", "disambiguation", "pendingApproval", "card"] {
            assert!(frames[1]["payload"].get(key).is_none(), "{key}");
        }

        let requests = assistant.requests.lock().unwrap();
        assert_eq!(requests[0].prompt, "abre o chat");
        assert_eq!(requests[0].session_id, id);
        assert_eq!(requests[0].user_id, "ana");
        assert_eq!(requests[0].user_session_id, "sess-ws");
    }

    #[tokio::test]
    async fn text_preserva_historico_apenas_na_mesma_sessao_e_usuario() {
        let assistant = Arc::new(FakeAssistant::with_replies(vec![
            LiveAssistantReply {
                reply: "Olá, Junior.".to_owned(),
                ..LiveAssistantReply::default()
            },
            LiveAssistantReply {
                reply: "Você perguntou seu nome.".to_owned(),
                ..LiveAssistantReply::default()
            },
        ]));
        let transport = transport(noop_transcriber(), Some(assistant.clone()));
        let id = open_session(&transport, "ana").await;

        let first = send(
            &transport,
            json!({ "type": "live.text", "payload": { "session_id": id, "prompt": "Como devo ser chamado?" } }),
            "ana",
        ).await;
        assert_eq!(first[1]["type"], "live.reply");

        let second = send(
            &transport,
            json!({ "type": "live.text", "payload": { "session_id": id, "prompt": "O que perguntei?" } }),
            "ana",
        ).await;
        assert_eq!(second[1]["type"], "live.reply");

        let requests = assistant.requests.lock().unwrap();
        assert!(requests[0].history.is_empty());
        assert_eq!(requests[1].history.len(), 2);
        assert_eq!(requests[1].history[0]["role"], "user");
        assert_eq!(requests[1].history[0]["content"], "Como devo ser chamado?");
        assert_eq!(requests[1].history[1]["role"], "assistant");
        assert_eq!(requests[1].history[1]["content"], "Olá, Junior.");

        let other_user = send(
            &transport,
            json!({ "type": "live.text", "payload": { "session_id": id, "prompt": "Olá" } }),
            "beto",
        )
        .await;
        assert_eq!(other_user[0]["payload"]["error"], "session_not_found");
    }

    #[tokio::test]
    async fn text_com_falha_do_assistente_vira_live_error() {
        let transport = transport(
            noop_transcriber(),
            Some(Arc::new(FakeAssistant::with_error("provedor fora"))),
        );
        let id = open_session(&transport, "ana").await;
        let frames = send(
            &transport,
            json!({ "type": "live.text", "payload": { "session_id": id, "prompt": "oi" } }),
            "ana",
        )
        .await;
        assert_eq!(frames[0]["type"], "live.thinking");
        assert_eq!(frames[1]["payload"]["error"], "assistant_failed");
        assert_eq!(frames[1]["payload"]["detail"], "provedor fora");
    }

    #[tokio::test]
    async fn barge_in_cancela_o_turno_de_texto_em_voo() {
        let (started_tx, started_rx) = oneshot::channel();
        let assistant = Arc::new(HangingAssistant {
            started: Mutex::new(Some(started_tx)),
        });
        let transport = transport(noop_transcriber(), Some(assistant));
        let id = open_session(&transport, "ana").await;

        let text_transport = transport.clone();
        let text_ctx = ctx("ana");
        let text_id = id.clone();
        let text = tokio::spawn(async move {
            text_transport
                .handle_value(
                    &json!({ "type": "live.text", "payload": { "session_id": text_id, "prompt": "demora" } }),
                    &text_ctx,
                )
                .await
        });
        started_rx.await.expect("assistente chamado");

        let interrupted = send(
            &transport,
            json!({ "type": "live.barge_in", "payload": { "session_id": id } }),
            "ana",
        )
        .await;
        assert_eq!(interrupted[0]["type"], "live.interrupted");

        let text_frames = text.await.expect("tarefa de texto");
        let parsed: Vec<Value> = text_frames
            .iter()
            .map(|frame| serde_json::from_str(frame).expect("JSON"))
            .collect();
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0]["type"], "live.thinking");
    }
}
