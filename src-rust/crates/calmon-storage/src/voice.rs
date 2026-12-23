//! Repositório do domínio `voice` (Fase 4/5, Lote R).
//!
//! Espelha as escritas de `server/routes/voiceCompanionRouter.ts` migradas para
//! o Axum sob `CALMON_RUST_WRITES=voice`:
//!
//! | Operação Rust | Rota Express |
//! |---|---|
//! | [`VoiceRepository::save_push_config`] | `PUT /push/config` |
//! | [`VoiceRepository::revoke_paired_device`] | `DELETE /devices/:id` |
//!
//! O Node persiste `serverState.pushBridgeConfig` em `app_state_snapshots`
//! (`persistStateNamespace('push_bridge_config')`) e revoga dispositivos em
//! `paired_devices` (`revoked_at`). As duas escritas rodam em `BEGIN IMMEDIATE`
//! sob o lease do domínio (ADR-008).
//!
//! ## Funções puras
//!
//! [`merge_push_config`] é o porte fiel do corpo de `PUT /push/config`
//! (trim/slice UTF-16, só booleanos conhecidos, validação do webhook),
//! [`validate_safe_external_url`] espelha `serverHardening.ts` e
//! [`mask_secret`]/[`build_push_config_payload`] espelham a resposta
//! `getPushConfigPayload()` (o token nunca sai inteiro).
//!
//! ## Fronteira
//!
//! `recent_notifications` vive só na memória do Node: o proxy a repassa em
//! header interno e o Axum a re-serializa (máximo 20). O restante do payload
//! vem da configuração mesclada.
//!
//! ## Perfis de voz e transcrições persistidos
//!
//! `GET/POST /voice/profiles`, `PUT/DELETE /voice/profiles/:id`,
//! `GET/POST /voice/transcripts` e `DELETE /voice/transcripts/:id` são um
//! domínio NOVO, dono das próprias tabelas (`voice_profiles`,
//! `voice_transcripts`), sempre escopado por `owner_user_id` (o username da
//! sessão). Diferente das escritas acima, não espelham namespace do Node: o
//! schema é criado de forma idempotente pela primeira escrita Rust
//! ([`VOICE_DATA_SCHEMA_SQL`]) e as leituras tratam tabela ausente como lista
//! vazia, então o banco do Node funciona antes e depois da primeira escrita.
//!
//! Decisão de limite: estourar os tetos (20 perfis / 30 transcrições por
//! usuário) responde **400** de limite ([`VoiceDataError::Limit`]) em vez de
//! descartar dados antigos silenciosamente. Textos obrigatórios vazios ou
//! acima do limite também são 400; `speed` é o único clamp (0.75–1.8) e os
//! campos descritivos opcionais da transcrição são cortados no limite.

use std::path::Path;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use serde_json::{Map, Value};
use url::Url;

use crate::chat::{js_slice_range, js_trim};
use crate::knowledge::js_number;
use crate::workflows::{js_len, js_slice, js_string, js_truthy};
use crate::write_support::ImmediateTx;
use crate::StorageError;

/// `serverState.pushBridgeConfig` em `app_state_snapshots`.
pub const PUSH_BRIDGE_CONFIG_NAMESPACE: &str = "push_bridge_config";
/// Canais aceitos por `PUT /push/config`.
pub const PUSH_CHANNEL_KEYS: [&str; 4] = [
    "task_completed",
    "assistant_message",
    "sentinel_alert",
    "approval_required",
];
/// `saveStateNamespace` (`maintenanceRepo.ts:31-38`).
pub const SAVE_STATE_SQL: &str = "INSERT INTO app_state_snapshots \
     (namespace, payload_json, updated_at) VALUES (?1, ?2, ?3) \
     ON CONFLICT(namespace) DO UPDATE SET \
     payload_json = excluded.payload_json, updated_at = excluded.updated_at";
/// `revokePairedDevice` (`brainProfilesRepo.ts:278-282`).
pub const REVOKE_PAIRED_DEVICE_SQL: &str =
    "UPDATE paired_devices SET revoked_at = ?1 WHERE id = ?2 AND revoked_at IS NULL";
/// Máximo de notificações recentes no payload (`slice(0, 20)`).
pub const MAX_RECENT_PUSH_NOTIFICATIONS: usize = 20;

/// Tabela dos perfis de voz (uma linha por perfil, com dono).
pub const VOICE_PROFILES_TABLE: &str = "voice_profiles";
/// Tabela das transcrições persistidas (uma linha por transcrição, com dono).
pub const VOICE_TRANSCRIPTS_TABLE: &str = "voice_transcripts";
/// Teto de perfis de voz por usuário.
pub const MAX_VOICE_PROFILES_PER_USER: usize = 20;
/// Teto de transcrições por usuário (a listagem devolve as 30 mais recentes).
pub const MAX_VOICE_TRANSCRIPTS_PER_USER: usize = 30;
/// Limite do campo `name` do perfil.
pub const MAX_VOICE_PROFILE_NAME: usize = 80;
/// Limite do campo `engine` (perfil e transcrição).
pub const MAX_VOICE_PROFILE_ENGINE: usize = 60;
/// Limite do campo `voice_id` do perfil.
pub const MAX_VOICE_PROFILE_VOICE_ID: usize = 80;
/// Menor velocidade aceita (clamp).
pub const MIN_VOICE_PROFILE_SPEED: f64 = 0.75;
/// Maior velocidade aceita (clamp).
pub const MAX_VOICE_PROFILE_SPEED: f64 = 1.8;
/// Limite do texto da transcrição.
pub const MAX_VOICE_TRANSCRIPT_TEXT: usize = 4_000;
/// Limite do campo `language` da transcrição.
pub const MAX_VOICE_TRANSCRIPT_LANGUAGE: usize = 5;
/// Limite do campo `source` da transcrição.
pub const MAX_VOICE_TRANSCRIPT_SOURCE: usize = 40;

/// DDL idempotente das tabelas Rust do domínio de voz.
///
/// O índice único parcial garante no banco o invariante de no máximo um perfil
/// default por usuário (além do clear dentro da mesma transação).
pub const VOICE_DATA_SCHEMA_SQL: &str = "\
CREATE TABLE IF NOT EXISTS voice_profiles (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  engine TEXT NOT NULL,
  voice_id TEXT NOT NULL,
  speed REAL NOT NULL DEFAULT 1.0,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_voice_profiles_owner
  ON voice_profiles(owner_user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_voice_profiles_one_default
  ON voice_profiles(owner_user_id) WHERE is_default = 1;
CREATE TABLE IF NOT EXISTS voice_transcripts (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  text TEXT NOT NULL,
  engine TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_voice_transcripts_owner
  ON voice_transcripts(owner_user_id, created_at DESC);
";

/// Perfis do usuário, mais recentes primeiro (desempate pelo rowid).
pub const LIST_VOICE_PROFILES_SQL: &str =
    "SELECT id, name, engine, voice_id, speed, is_default, created_at, updated_at \
     FROM voice_profiles WHERE owner_user_id = ?1 ORDER BY created_at DESC, rowid DESC";
/// Últimas 30 transcrições do usuário, mais recentes primeiro.
pub const LIST_VOICE_TRANSCRIPTS_SQL: &str =
    "SELECT id, text, engine, language, source, created_at \
     FROM voice_transcripts WHERE owner_user_id = ?1 \
     ORDER BY created_at DESC, rowid DESC LIMIT 30";
/// Perfil de um usuário pelo id (o dono faz parte da chave de busca).
pub const GET_VOICE_PROFILE_SQL: &str =
    "SELECT id, name, engine, voice_id, speed, is_default, created_at, updated_at \
     FROM voice_profiles WHERE id = ?1 AND owner_user_id = ?2";
/// Inserção de perfil (todos os campos são preenchidos pelo repositório).
pub const INSERT_VOICE_PROFILE_SQL: &str = "INSERT INTO voice_profiles \
     (id, owner_user_id, name, engine, voice_id, speed, is_default, created_at, updated_at) \
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)";
/// Atualização de perfil por id + dono.
pub const UPDATE_VOICE_PROFILE_SQL: &str =
    "UPDATE voice_profiles SET name = ?3, engine = ?4, voice_id = ?5, speed = ?6, \
     is_default = ?7, updated_at = ?8 WHERE id = ?1 AND owner_user_id = ?2";
/// Exclusão de perfil por id + dono.
pub const DELETE_VOICE_PROFILE_SQL: &str =
    "DELETE FROM voice_profiles WHERE id = ?1 AND owner_user_id = ?2";
/// Desmarca o default do usuário (mantido no máximo um pelo índice parcial).
pub const CLEAR_VOICE_DEFAULT_SQL: &str =
    "UPDATE voice_profiles SET is_default = 0, updated_at = ?2 \
     WHERE owner_user_id = ?1 AND is_default = 1";
/// Desmarca os OUTROS defaults ao promover um perfil.
pub const CLEAR_OTHER_VOICE_DEFAULT_SQL: &str =
    "UPDATE voice_profiles SET is_default = 0, updated_at = ?3 \
     WHERE owner_user_id = ?1 AND id <> ?2 AND is_default = 1";
/// Contagem de perfis do usuário (teto de 20).
pub const COUNT_VOICE_PROFILES_SQL: &str =
    "SELECT COUNT(*) FROM voice_profiles WHERE owner_user_id = ?1";
/// Inserção de transcrição.
pub const INSERT_VOICE_TRANSCRIPT_SQL: &str = "INSERT INTO voice_transcripts \
     (id, owner_user_id, text, engine, language, source, created_at) \
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)";
/// Exclusão de transcrição por id + dono.
pub const DELETE_VOICE_TRANSCRIPT_SQL: &str =
    "DELETE FROM voice_transcripts WHERE id = ?1 AND owner_user_id = ?2";
/// Contagem de transcrições do usuário (teto de 30).
pub const COUNT_VOICE_TRANSCRIPTS_SQL: &str =
    "SELECT COUNT(*) FROM voice_transcripts WHERE owner_user_id = ?1";

/// Falha de validação do corpo de `PUT /push/config`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VoiceConfigError {
    /// `validateSafeExternalUrl` recusou a URL do webhook.
    InvalidWebhookUrl(String),
}

impl std::fmt::Display for VoiceConfigError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidWebhookUrl(reason) => formatter.write_str(reason),
        }
    }
}

impl std::error::Error for VoiceConfigError {}

/// Falhas do CRUD de perfis de voz e transcrições.
#[derive(Debug, thiserror::Error)]
pub enum VoiceDataError {
    /// Campo obrigatório vazio ou acima do limite (400 no handler).
    #[error("{0}")]
    Validation(String),
    /// Teto por usuário atingido (400 de limite no handler).
    #[error("Limite de {max} {kind} por usuário atingido.")]
    Limit { kind: &'static str, max: usize },
    /// Falha de SQLite/JSON.
    #[error(transparent)]
    Storage(#[from] StorageError),
}

impl From<rusqlite::Error> for VoiceDataError {
    fn from(value: rusqlite::Error) -> Self {
        Self::Storage(value.into())
    }
}

/// Perfil de voz persistido (`voice_profiles`), serializado em snake_case.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct VoiceProfile {
    pub id: String,
    pub name: String,
    pub engine: String,
    pub voice_id: String,
    pub speed: f64,
    pub is_default: bool,
    pub created_at: String,
    pub updated_at: String,
}

/// Transcrição persistida (`voice_transcripts`), serializada em snake_case.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct VoiceTranscript {
    pub id: String,
    pub text: String,
    pub engine: String,
    pub language: String,
    pub source: String,
    pub created_at: String,
}

/// `String(value ?? '')` do Node.
fn json_text(value: Option<&Value>) -> String {
    match value {
        Some(value) if !value.is_null() => js_string(value),
        _ => String::new(),
    }
}

/// Campo obrigatório: trim, recusa vazio e acima do limite (unidades UTF-16).
fn required_text(value: Option<&Value>, max: usize, label: &str) -> Result<String, VoiceDataError> {
    let raw = json_text(value);
    let cleaned = js_trim(&raw).to_owned();
    if cleaned.is_empty() {
        return Err(VoiceDataError::Validation(format!("Informe {label}.")));
    }
    if js_len(&cleaned) > max {
        return Err(VoiceDataError::Validation(format!(
            "{label} excede o limite de {max} caracteres."
        )));
    }
    Ok(cleaned)
}

/// Campo opcional: trim e corte no limite (unidades UTF-16).
fn optional_text(value: Option<&Value>, max: usize) -> String {
    let raw = json_text(value);
    js_slice(js_trim(&raw), max)
}

/// `Math.min(1.8, Math.max(0.75, Number(speed ?? 1)))`; NaN cai no default.
fn clamp_profile_speed(value: Option<&Value>) -> f64 {
    let parsed = match value {
        Some(value) if !value.is_null() => js_number(value),
        _ => 1.0,
    };
    if parsed.is_nan() {
        return 1.0;
    }
    parsed.clamp(MIN_VOICE_PROFILE_SPEED, MAX_VOICE_PROFILE_SPEED)
}

fn row_to_profile(row: &rusqlite::Row<'_>) -> rusqlite::Result<VoiceProfile> {
    Ok(VoiceProfile {
        id: row.get(0)?,
        name: row.get(1)?,
        engine: row.get(2)?,
        voice_id: row.get(3)?,
        speed: row.get(4)?,
        is_default: row.get::<_, i64>(5)? != 0,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn row_to_transcript(row: &rusqlite::Row<'_>) -> rusqlite::Result<VoiceTranscript> {
    Ok(VoiceTranscript {
        id: row.get(0)?,
        text: row.get(1)?,
        engine: row.get(2)?,
        language: row.get(3)?,
        source: row.get(4)?,
        created_at: row.get(5)?,
    })
}

/// `validateSafeExternalUrl` de `serverHardening.ts:231-270`.
///
/// O `normalized` do Node não é usado pelo handler, então só a validade e o
/// motivo são reproduzidos. O `hostname` do JS já vem minúsculo; o `Url` do
/// Rust também normaliza o domínio. Brackets de IPv6 são removidos como no JS.
pub fn validate_safe_external_url(raw_url: &str) -> Result<(), String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let parsed = Url::parse(trimmed).map_err(|_| {
        "URL inválida. Informe um endereço completo iniciado por https://.".to_owned()
    })?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err("Apenas URLs HTTP/HTTPS são permitidas.".to_owned());
    }
    let host = parsed
        .host_str()
        .unwrap_or_default()
        .to_lowercase()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_owned();
    if is_private_or_local_host(&host) {
        return Err(
            "Endereços locais ou redes internas privadas não são permitidos em webhooks externos."
                .to_owned(),
        );
    }
    Ok(())
}

fn is_private_or_local_host(host: &str) -> bool {
    if host == "localhost"
        || host == "127.0.0.1"
        || host == "::1"
        || host == "0.0.0.0"
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || host == "169.254.169.254"
        || host.starts_with("169.254.")
        || host.starts_with("10.")
        || host.starts_with("192.168.")
        || host.starts_with("fe80:")
    {
        return true;
    }
    // `/^172\.(1[6-9]|2\d|3[0-1])\./`: exige o ponto depois do 2º octeto.
    let mut octets = host.split('.');
    if octets.next() == Some("172") {
        if let Some(second) = octets.next().and_then(|part| part.parse::<u32>().ok()) {
            if (16..=31).contains(&second) && octets.next().is_some() {
                return true;
            }
        }
    }
    // `/^fc[0-9a-f]{2}:/i` e `/^fd[0-9a-f]{2}:/i` (ULA).
    let bytes = host.as_bytes();
    if bytes.len() >= 5
        && (host.starts_with("fc") || host.starts_with("fd"))
        && bytes[2].is_ascii_hexdigit()
        && bytes[3].is_ascii_hexdigit()
        && bytes[4] == b':'
    {
        return true;
    }
    false
}

/// `PUT /push/config`: mescla o patch na configuração atual como o Express.
///
/// Só campos de tipo conhecido entram, com os mesmos trim/slice UTF-16. O
/// webhook é validado **antes** de ser gravado (400 no Express). A ordem das
/// chaves existentes é preservada (`obj[key] = value`).
pub fn merge_push_config(current: &Value, patch: &Value) -> Result<Value, VoiceConfigError> {
    let mut next = match current {
        Value::Object(map) => Value::Object(map.clone()),
        _ => Value::Object(Map::new()),
    };

    for key in ["web_push_enabled", "telegram_enabled"] {
        if let Some(Value::Bool(flag)) = patch.get(key) {
            set_field(&mut next, key, Value::Bool(*flag));
        }
    }
    if let Some(Value::String(raw)) = patch.get("telegram_chat_id") {
        let value = js_slice(js_trim(raw), 64);
        set_field(&mut next, "telegram_chat_id", Value::String(value));
    }
    if let Some(Value::String(raw)) = patch.get("telegram_bot_token") {
        let trimmed = js_trim(raw);
        if !trimmed.is_empty() {
            let value = js_slice(trimmed, 160);
            set_field(&mut next, "telegram_bot_token", Value::String(value));
        }
    }
    if let Some(Value::String(raw)) = patch.get("webhook_url") {
        let candidate = js_slice(js_trim(raw), 240);
        if !candidate.is_empty() {
            validate_safe_external_url(&candidate).map_err(VoiceConfigError::InvalidWebhookUrl)?;
        }
        set_field(&mut next, "webhook_url", Value::String(candidate));
    }
    if let Some(Value::Object(patch_channels)) = patch.get("channels") {
        let mut channels = next
            .get("channels")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        for key in PUSH_CHANNEL_KEYS {
            if let Some(Value::Bool(flag)) = patch_channels.get(key) {
                channels.insert(key.to_owned(), Value::Bool(*flag));
            }
        }
        set_field(&mut next, "channels", Value::Object(channels));
    }
    Ok(next)
}

fn set_field(target: &mut Value, key: &str, value: Value) {
    match target {
        Value::Object(map) => {
            map.insert(key.to_owned(), value);
        }
        other => {
            let mut map = Map::new();
            map.insert(key.to_owned(), value);
            *other = Value::Object(map);
        }
    }
}

/// `maskSecret` de `integrationsCatalog.ts:39-44` (slice UTF-16).
pub fn mask_secret(raw: &str) -> String {
    let clean = js_trim(raw);
    if clean.is_empty() {
        return String::new();
    }
    let units = js_len(clean);
    if units <= 8 {
        return "••••••••".to_owned();
    }
    let head = js_slice(clean, 4);
    let tail = js_slice_range(clean, units - 4, units);
    format!("{head}••••••{tail}")
}

/// `getPushConfigPayload()` (`serverState.ts:1672-1684`).
///
/// `recent_notifications` vem do Node por header (memória) e é cortado em 20.
pub fn build_push_config_payload(config: &Value, recent_notifications: &Value) -> Value {
    let config_object = config.as_object();
    let field = |key: &str| config_object.and_then(|map| map.get(key)).cloned();

    let mut out = Map::new();
    for key in ["web_push_enabled", "telegram_enabled", "telegram_chat_id"] {
        if let Some(value) = field(key) {
            out.insert(key.to_owned(), value);
        }
    }
    let token = config_object
        .and_then(|map| map.get("telegram_bot_token"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    out.insert(
        "telegram_bot_masked".to_owned(),
        Value::String(if token.is_empty() {
            String::new()
        } else {
            mask_secret(token)
        }),
    );
    if let Some(value) = field("webhook_url") {
        out.insert("webhook_url".to_owned(), value);
    }
    // `{...channels}`: objeto clona; ausente/null vira {}; array vira objeto
    // com chaves numéricas (irrelevante: o Express sempre tem objeto).
    let channels = match field("channels") {
        Some(Value::Object(map)) => Value::Object(map),
        _ => Value::Object(Map::new()),
    };
    out.insert("channels".to_owned(), channels);
    let notifications = match recent_notifications {
        Value::Array(items) => items
            .iter()
            .take(MAX_RECENT_PUSH_NOTIFICATIONS)
            .cloned()
            .collect(),
        _ => Vec::new(),
    };
    out.insert(
        "recent_notifications".to_owned(),
        Value::Array(notifications),
    );
    Value::Object(out)
}

/// Repositório do domínio `voice` sobre uma conexão SQLite gravável.
#[derive(Debug)]
pub struct VoiceRepository {
    conn: Connection,
}

impl VoiceRepository {
    /// Abre em modo READ-ONLY (runtime de produção), como o [`crate::ReadOnlyDb`].
    pub fn read_only(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_millis(5_000))?;
        conn.pragma_update(None, "query_only", true)?;
        Ok(Self { conn })
    }

    /// Abre para escrita em teste/equivalência ou no runtime sob lease.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn writable(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        Ok(Self {
            conn: crate::write_support::open_writable(path)?,
        })
    }

    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    /// Timestamp ISO-8601 com milissegundos (mesmo formato de `nowIso()`).
    pub fn now_iso(&self) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })?)
    }

    /// `persistStateNamespace('push_bridge_config', config)` em `BEGIN IMMEDIATE`.
    pub fn save_push_config(&self, config: &Value) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let now = self.now_iso()?;
        let raw = serde_json::to_string(config)?;
        self.conn.prepare_cached(SAVE_STATE_SQL)?.execute(params![
            PUSH_BRIDGE_CONFIG_NAMESPACE,
            raw,
            now
        ])?;
        tx.commit()
    }

    /// `savePairedDevice(device)`: `INSERT OR REPLACE` da linha pareada
    /// (`revoked_at` volta a NULL, como no Node).
    pub fn save_paired_device(&self, device: &Value) -> Result<(), StorageError> {
        let field = |key: &str, fallback: &str| {
            device
                .get(key)
                .and_then(Value::as_str)
                .unwrap_or(fallback)
                .to_owned()
        };
        let tx = ImmediateTx::begin(&self.conn)?;
        self.conn
            .prepare_cached(
                "INSERT OR REPLACE INTO paired_devices
                    (id, name, platform, model, os_version, status, token_hint,
                     paired_at, last_seen, revoked_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL)",
            )?
            .execute(params![
                field("id", ""),
                field("name", ""),
                field("platform", "android"),
                field("model", "Android"),
                field("os_version", "Android 15"),
                field("status", "online"),
                field("token_hint", ""),
                field("paired_at", ""),
                field("last_seen", ""),
            ])?;
        tx.commit()
    }

    /// `revokePairedDevice(id)`: `UPDATE paired_devices SET revoked_at`.
    ///
    /// Devolve `true` quando havia uma linha ativa (mesmo `changes > 0` do Node).
    pub fn revoke_paired_device(&self, id: &str) -> Result<bool, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let now = self.now_iso()?;
        let changes = self
            .conn
            .prepare_cached(REVOKE_PAIRED_DEVICE_SQL)?
            .execute(params![now, id])?;
        tx.commit()?;
        Ok(changes > 0)
    }

    // -------------------------------------------- perfis e transcrições (Rust)

    /// Cria as tabelas do domínio de voz (idempotente) na conexão gravável.
    fn ensure_schema(&self) -> Result<(), StorageError> {
        self.conn.execute_batch(VOICE_DATA_SCHEMA_SQL)?;
        Ok(())
    }

    /// Tabela existe? (leitura antes da primeira escrita Rust devolve vazio).
    fn table_exists(&self, name: &str) -> Result<bool, StorageError> {
        Ok(self
            .conn
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
                [name],
                |_| Ok(()),
            )
            .optional()?
            .is_some())
    }

    /// Hex aleatório do próprio SQLite (`crypto.randomBytes(n).toString('hex')`).
    fn random_hex(&self, bytes: u32) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT lower(hex(randomblob(?1)))", [bytes], |row| {
                row.get(0)
            })?)
    }

    /// `GET /voice/profiles`: perfis do usuário, mais recentes primeiro.
    ///
    /// Tabela ausente (banco do Node antes da primeira escrita Rust) vira lista
    /// vazia, como um namespace inexistente.
    pub fn list_profiles(&self, owner_user_id: &str) -> Result<Vec<VoiceProfile>, StorageError> {
        if !self.table_exists(VOICE_PROFILES_TABLE)? {
            return Ok(Vec::new());
        }
        let mut statement = self.conn.prepare_cached(LIST_VOICE_PROFILES_SQL)?;
        let rows = statement.query_map([owner_user_id], row_to_profile)?;
        let mut profiles = Vec::new();
        for row in rows {
            profiles.push(row?);
        }
        Ok(profiles)
    }

    /// `POST /voice/profiles`: valida, aplica o teto e garante um só default.
    pub fn create_profile(
        &self,
        owner_user_id: &str,
        input: &Value,
    ) -> Result<VoiceProfile, VoiceDataError> {
        let name = required_text(
            input.get("name"),
            MAX_VOICE_PROFILE_NAME,
            "o nome do perfil",
        )?;
        let engine = required_text(
            input.get("engine"),
            MAX_VOICE_PROFILE_ENGINE,
            "a engine do perfil",
        )?;
        let voice_id = required_text(
            input.get("voice_id"),
            MAX_VOICE_PROFILE_VOICE_ID,
            "o voice_id do perfil",
        )?;
        let speed = clamp_profile_speed(input.get("speed"));
        let is_default = input.get("is_default").map(js_truthy).unwrap_or(false);

        let tx = ImmediateTx::begin(&self.conn)?;
        self.ensure_schema()?;
        let count: i64 = self
            .conn
            .query_row(COUNT_VOICE_PROFILES_SQL, [owner_user_id], |row| row.get(0))?;
        if count as usize >= MAX_VOICE_PROFILES_PER_USER {
            return Err(VoiceDataError::Limit {
                kind: "perfis de voz",
                max: MAX_VOICE_PROFILES_PER_USER,
            });
        }
        let now = self.now_iso()?;
        if is_default {
            self.conn
                .execute(CLEAR_VOICE_DEFAULT_SQL, params![owner_user_id, now])?;
        }
        let id = format!("vp_{}", self.random_hex(5)?);
        self.conn.execute(
            INSERT_VOICE_PROFILE_SQL,
            params![
                id,
                owner_user_id,
                name,
                engine,
                voice_id,
                speed,
                is_default as i64,
                now,
                now
            ],
        )?;
        tx.commit()?;
        Ok(VoiceProfile {
            id,
            name,
            engine,
            voice_id,
            speed,
            is_default,
            created_at: now.clone(),
            updated_at: now,
        })
    }

    /// `PUT /voice/profiles/:id`: patch dos mesmos campos; `None` se o id não
    /// existe ou pertence a outro usuário (404 no handler).
    pub fn update_profile(
        &self,
        owner_user_id: &str,
        id: &str,
        patch: &Value,
    ) -> Result<Option<VoiceProfile>, VoiceDataError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        self.ensure_schema()?;
        let mut profile = {
            let mut statement = self.conn.prepare_cached(GET_VOICE_PROFILE_SQL)?;
            statement
                .query_row(params![id, owner_user_id], row_to_profile)
                .optional()?
        };
        let Some(profile) = profile.as_mut() else {
            // Nada foi gravado: o Drop da transação faz ROLLBACK.
            return Ok(None);
        };

        if let Some(value) = patch.get("name") {
            profile.name = required_text(Some(value), MAX_VOICE_PROFILE_NAME, "o nome do perfil")?;
        }
        if let Some(value) = patch.get("engine") {
            profile.engine =
                required_text(Some(value), MAX_VOICE_PROFILE_ENGINE, "a engine do perfil")?;
        }
        if let Some(value) = patch.get("voice_id") {
            profile.voice_id = required_text(
                Some(value),
                MAX_VOICE_PROFILE_VOICE_ID,
                "o voice_id do perfil",
            )?;
        }
        if let Some(value) = patch.get("speed") {
            profile.speed = clamp_profile_speed(Some(value));
        }
        let now = self.now_iso()?;
        if let Some(value) = patch.get("is_default") {
            let is_default = js_truthy(value);
            if is_default {
                self.conn.execute(
                    CLEAR_OTHER_VOICE_DEFAULT_SQL,
                    params![owner_user_id, id, now],
                )?;
            }
            profile.is_default = is_default;
        }
        profile.updated_at = now;
        self.conn.execute(
            UPDATE_VOICE_PROFILE_SQL,
            params![
                profile.id,
                owner_user_id,
                profile.name,
                profile.engine,
                profile.voice_id,
                profile.speed,
                profile.is_default as i64,
                profile.updated_at
            ],
        )?;
        let updated = profile.clone();
        tx.commit()?;
        Ok(Some(updated))
    }

    /// `DELETE /voice/profiles/:id`: devolve os perfis restantes do usuário,
    /// ou `None` quando o id não existe/é de outro dono (404 no handler).
    pub fn delete_profile(
        &self,
        owner_user_id: &str,
        id: &str,
    ) -> Result<Option<Vec<VoiceProfile>>, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        self.ensure_schema()?;
        let changes = self
            .conn
            .prepare_cached(DELETE_VOICE_PROFILE_SQL)?
            .execute(params![id, owner_user_id])?;
        if changes == 0 {
            return Ok(None);
        }
        let profiles = self.list_profiles(owner_user_id)?;
        tx.commit()?;
        Ok(Some(profiles))
    }

    /// `GET /voice/transcripts`: últimas 30 do usuário, mais recentes primeiro.
    pub fn list_transcripts(
        &self,
        owner_user_id: &str,
    ) -> Result<Vec<VoiceTranscript>, StorageError> {
        if !self.table_exists(VOICE_TRANSCRIPTS_TABLE)? {
            return Ok(Vec::new());
        }
        let mut statement = self.conn.prepare_cached(LIST_VOICE_TRANSCRIPTS_SQL)?;
        let rows = statement.query_map([owner_user_id], row_to_transcript)?;
        let mut transcripts = Vec::new();
        for row in rows {
            transcripts.push(row?);
        }
        Ok(transcripts)
    }

    /// `POST /voice/transcripts`: valida o texto, corta os opcionais e aplica
    /// o teto de 30 por usuário.
    pub fn create_transcript(
        &self,
        owner_user_id: &str,
        input: &Value,
    ) -> Result<VoiceTranscript, VoiceDataError> {
        let text = required_text(
            input.get("text"),
            MAX_VOICE_TRANSCRIPT_TEXT,
            "o texto da transcrição",
        )?;
        let engine = optional_text(input.get("engine"), MAX_VOICE_PROFILE_ENGINE);
        let language = optional_text(input.get("language"), MAX_VOICE_TRANSCRIPT_LANGUAGE);
        let source = optional_text(input.get("source"), MAX_VOICE_TRANSCRIPT_SOURCE);

        let tx = ImmediateTx::begin(&self.conn)?;
        self.ensure_schema()?;
        let count: i64 =
            self.conn
                .query_row(COUNT_VOICE_TRANSCRIPTS_SQL, [owner_user_id], |row| {
                    row.get(0)
                })?;
        if count as usize >= MAX_VOICE_TRANSCRIPTS_PER_USER {
            return Err(VoiceDataError::Limit {
                kind: "transcrições",
                max: MAX_VOICE_TRANSCRIPTS_PER_USER,
            });
        }
        let id = format!("vt_{}", self.random_hex(5)?);
        let now = self.now_iso()?;
        self.conn.execute(
            INSERT_VOICE_TRANSCRIPT_SQL,
            params![id, owner_user_id, text, engine, language, source, now],
        )?;
        tx.commit()?;
        Ok(VoiceTranscript {
            id,
            text,
            engine,
            language,
            source,
            created_at: now,
        })
    }

    /// `DELETE /voice/transcripts/:id`: `false` quando o id não existe ou é de
    /// outro dono (404 no handler).
    pub fn delete_transcript(&self, owner_user_id: &str, id: &str) -> Result<bool, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        self.ensure_schema()?;
        let changes = self
            .conn
            .prepare_cached(DELETE_VOICE_TRANSCRIPT_SQL)?
            .execute(params![id, owner_user_id])?;
        tx.commit()?;
        Ok(changes > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::{
        build_push_config_payload, mask_secret, merge_push_config, validate_safe_external_url,
        VoiceDataError, VoiceRepository,
    };
    use serde_json::json;

    const CONFIG: &str = r#"{
        "web_push_enabled": true,
        "telegram_enabled": false,
        "telegram_chat_id": "",
        "telegram_bot_token": "",
        "webhook_url": "",
        "channels": {
            "task_completed": true,
            "assistant_message": true,
            "sentinel_alert": true,
            "approval_required": true
        }
    }"#;

    fn seeded_repo() -> (tempfile::TempDir, VoiceRepository) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        std::fs::write(&path, []).unwrap();
        let repo = VoiceRepository::writable(&path).unwrap();
        repo.connection()
            .execute_batch(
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
                 );",
            )
            .unwrap();
        (dir, repo)
    }

    #[test]
    fn merge_aceita_so_tipos_conhecidos_e_preserva_ordem() {
        let current: serde_json::Value = serde_json::from_str(CONFIG).unwrap();
        let merged = merge_push_config(
            &current,
            &json!({
                "web_push_enabled": false,
                "telegram_enabled": "sim",
                "telegram_chat_id": "  1234  ",
                "telegram_bot_token": "   ",
                "webhook_url": "https://example.com/hook",
                "channels": { "task_completed": false, "bogus": true }
            }),
        )
        .unwrap();

        assert_eq!(merged["web_push_enabled"], false);
        assert_eq!(merged["telegram_enabled"], false);
        assert_eq!(merged["telegram_chat_id"], "1234");
        assert_eq!(merged["telegram_bot_token"], "");
        assert_eq!(merged["webhook_url"], "https://example.com/hook");
        assert_eq!(merged["channels"]["task_completed"], false);
        assert_eq!(merged["channels"]["assistant_message"], true);
        let keys: Vec<&str> = merged
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            vec![
                "web_push_enabled",
                "telegram_enabled",
                "telegram_chat_id",
                "telegram_bot_token",
                "webhook_url",
                "channels"
            ]
        );
    }

    #[test]
    fn merge_corta_campos_nos_limites_do_express() {
        let current: serde_json::Value = serde_json::from_str(CONFIG).unwrap();
        let merged = merge_push_config(
            &current,
            &json!({
                "telegram_chat_id": "x".repeat(70),
                "telegram_bot_token": "y".repeat(170),
                "webhook_url": format!("https://example.com/{}", "z".repeat(260)),
            }),
        )
        .unwrap();
        assert_eq!(merged["telegram_chat_id"].as_str().unwrap().len(), 64);
        assert_eq!(merged["telegram_bot_token"].as_str().unwrap().len(), 160);
        assert_eq!(merged["webhook_url"].as_str().unwrap().len(), 240);
    }

    #[test]
    fn merge_recusa_webhook_local_antes_de_gravar() {
        let current: serde_json::Value = serde_json::from_str(CONFIG).unwrap();
        for url in [
            "http://localhost:3000/hook",
            "http://127.0.0.1/hook",
            "http://10.0.0.1/hook",
            "http://192.168.1.10/hook",
            "http://172.20.0.1/hook",
            "http://[::1]/hook",
            "http://servidor.local/hook",
            "http://169.254.169.254/latest",
            "ftp://example.com/hook",
            "nao-e-url",
        ] {
            let err = merge_push_config(&current, &json!({ "webhook_url": url }))
                .expect_err(&format!("deveria recusar {url}"));
            assert!(!err.to_string().is_empty(), "{url}");
        }
        // URL vazia limpa o webhook sem validar.
        let cleared = merge_push_config(
            &json!({ "webhook_url": "https://example.com/hook" }),
            &json!({ "webhook_url": "   " }),
        )
        .unwrap();
        assert_eq!(cleared["webhook_url"], "");
    }

    #[test]
    fn validacao_de_url_espelha_o_express() {
        assert!(validate_safe_external_url("").is_ok());
        assert!(validate_safe_external_url("https://example.com/hook").is_ok());
        assert!(validate_safe_external_url("http://8.8.8.8/hook").is_ok());
        assert!(validate_safe_external_url("http://172.15.0.1/hook").is_ok());
        assert!(validate_safe_external_url("http://172.32.0.1/hook").is_ok());
        assert!(validate_safe_external_url("http://172.31.0.1/hook").is_err());
        assert!(validate_safe_external_url("http://[fd00::1]/hook").is_err());
        assert!(validate_safe_external_url("http://[fe80::1]/hook").is_err());
    }

    #[test]
    fn mascara_nunca_entrega_o_segredo() {
        assert_eq!(mask_secret(""), "");
        assert_eq!(mask_secret("   "), "");
        assert_eq!(mask_secret("12345678"), "••••••••");
        assert_eq!(mask_secret("123456789"), "1234••••••6789");
        assert_eq!(mask_secret("ghp_1234567890abcdef"), "ghp_••••••cdef");
    }

    #[test]
    fn payload_mascara_token_e_corta_notificacoes() {
        let config = json!({
            "web_push_enabled": true,
            "telegram_enabled": true,
            "telegram_chat_id": "42",
            "telegram_bot_token": "123456789:segredo",
            "webhook_url": "",
            "channels": { "task_completed": true }
        });
        let recent: Vec<serde_json::Value> = (0..25)
            .map(|index| json!({ "id": format!("push_{index}") }))
            .collect();
        let payload = build_push_config_payload(&config, &json!(recent));

        assert_eq!(payload["telegram_bot_masked"], "1234••••••redo");
        assert_eq!(
            payload["recent_notifications"].as_array().unwrap().len(),
            20
        );
        let keys: Vec<&str> = payload
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            vec![
                "web_push_enabled",
                "telegram_enabled",
                "telegram_chat_id",
                "telegram_bot_masked",
                "webhook_url",
                "channels",
                "recent_notifications"
            ]
        );
    }

    #[test]
    fn escrita_grava_snapshot_e_revoga_sob_transacao() {
        let (_dir, repo) = seeded_repo();
        repo.connection()
            .execute(
                "INSERT INTO paired_devices (id, name, token_hint, paired_at, last_seen)
                 VALUES ('dev_1', 'Notebook', 'ks_1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
                [],
            )
            .unwrap();

        let config = json!({ "web_push_enabled": false });
        repo.save_push_config(&config).unwrap();
        let saved: String = repo
            .connection()
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = 'push_bridge_config'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(saved, r#"{"web_push_enabled":false}"#);

        assert!(repo.revoke_paired_device("dev_1").unwrap());
        assert!(!repo.revoke_paired_device("dev_1").unwrap());
        let revoked: Option<String> = repo
            .connection()
            .query_row(
                "SELECT revoked_at FROM paired_devices WHERE id = 'dev_1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(revoked.is_some());
    }

    // ------------------------------------- perfis e transcrições persistidos

    fn voice_repo() -> (tempfile::TempDir, VoiceRepository) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        std::fs::write(&path, []).unwrap();
        let repo = VoiceRepository::writable(&path).unwrap();
        (dir, repo)
    }

    #[test]
    fn perfis_crud_persiste_e_isola_por_dono() {
        let (dir, repo) = voice_repo();
        let created = repo
            .create_profile(
                "ana",
                &json!({
                    "name": "  Narradora  ",
                    "engine": "kokoro_local",
                    "voice_id": "pf_dora",
                    "speed": 2.5,
                    "is_default": true
                }),
            )
            .unwrap();
        assert!(created.id.starts_with("vp_"));
        assert_eq!(created.id.len(), 3 + 10);
        assert_eq!(created.name, "Narradora");
        assert_eq!(created.speed, 1.8); // clamp superior
        assert!(created.is_default);
        assert_eq!(created.created_at, created.updated_at);

        // Leitura por conexão READ-ONLY enxerga o que foi gravado.
        let reader = VoiceRepository::read_only(dir.path().join("brain.db")).unwrap();
        assert_eq!(reader.list_profiles("ana").unwrap(), vec![created.clone()]);

        // Outro usuário não vê, não edita e não apaga.
        assert!(reader.list_profiles("carla").unwrap().is_empty());
        assert!(repo
            .update_profile("carla", &created.id, &json!({ "name": "x" }))
            .unwrap()
            .is_none());
        assert!(repo.delete_profile("carla", &created.id).unwrap().is_none());
        assert_eq!(repo.list_profiles("ana").unwrap(), vec![created.clone()]);

        // Patch parcial: campos ausentes ficam, limites continuam valendo.
        let updated = repo
            .update_profile(
                "ana",
                &created.id,
                &json!({ "voice_id": "pm_alex", "speed": 0.1, "is_default": false }),
            )
            .unwrap()
            .unwrap();
        assert_eq!(updated.voice_id, "pm_alex");
        assert_eq!(updated.speed, 0.75); // clamp inferior
        assert!(!updated.is_default);
        assert_eq!(updated.name, "Narradora");
        assert!(updated.updated_at >= created.updated_at);

        // Delete devolve a lista restante; o segundo delete é 404 (None).
        let remaining = repo.delete_profile("ana", &created.id).unwrap().unwrap();
        assert!(remaining.is_empty());
        assert!(repo.delete_profile("ana", &created.id).unwrap().is_none());
    }

    #[test]
    fn default_e_unico_por_usuario() {
        let (_dir, repo) = voice_repo();
        let first = repo
            .create_profile(
                "ana",
                &json!({ "name": "a", "engine": "e", "voice_id": "v", "is_default": true }),
            )
            .unwrap();
        let second = repo
            .create_profile(
                "ana",
                &json!({ "name": "b", "engine": "e", "voice_id": "v", "is_default": true }),
            )
            .unwrap();
        let carla = repo
            .create_profile(
                "carla",
                &json!({ "name": "c", "engine": "e", "voice_id": "v", "is_default": true }),
            )
            .unwrap();
        let defaults = |owner: &str| -> Vec<String> {
            repo.list_profiles(owner)
                .unwrap()
                .into_iter()
                .filter(|profile| profile.is_default)
                .map(|profile| profile.id)
                .collect()
        };
        // O default é por usuário: criar um novo desmarca o anterior.
        assert_eq!(defaults("ana"), vec![second.id.clone()]);
        assert_eq!(defaults("carla"), vec![carla.id.clone()]);
        // Promover o antigo desmarca o atual no mesmo lease.
        repo.update_profile("ana", &first.id, &json!({ "is_default": true }))
            .unwrap()
            .unwrap();
        assert_eq!(defaults("ana"), vec![first.id.clone()]);
        // Desmarcar deixa o usuário sem default (permitido).
        repo.update_profile("ana", &first.id, &json!({ "is_default": false }))
            .unwrap()
            .unwrap();
        assert!(defaults("ana").is_empty());
        assert_eq!(defaults("carla"), vec![carla.id.clone()]);
    }

    #[test]
    fn tetos_de_20_perfis_e_30_transcricoes_respondem_limite() {
        let (_dir, repo) = voice_repo();
        for index in 0..20 {
            repo.create_profile(
                "ana",
                &json!({ "name": format!("p{index}"), "engine": "e", "voice_id": "v" }),
            )
            .unwrap();
        }
        let err = repo
            .create_profile(
                "ana",
                &json!({ "name": "extra", "engine": "e", "voice_id": "v" }),
            )
            .unwrap_err();
        assert!(
            matches!(err, VoiceDataError::Limit { max: 20, .. }),
            "{err:?}"
        );
        // O teto é por usuário: outro dono ainda cria.
        repo.create_profile(
            "carla",
            &json!({ "name": "c", "engine": "e", "voice_id": "v" }),
        )
        .unwrap();
        // Apagar libera espaço.
        let profiles = repo.list_profiles("ana").unwrap();
        repo.delete_profile("ana", &profiles[0].id)
            .unwrap()
            .unwrap();
        repo.create_profile(
            "ana",
            &json!({ "name": "nova", "engine": "e", "voice_id": "v" }),
        )
        .unwrap();

        for index in 0..30 {
            repo.create_transcript("ana", &json!({ "text": format!("t{index}") }))
                .unwrap();
        }
        let err = repo
            .create_transcript("ana", &json!({ "text": "extra" }))
            .unwrap_err();
        assert!(
            matches!(err, VoiceDataError::Limit { max: 30, .. }),
            "{err:?}"
        );
        repo.create_transcript("carla", &json!({ "text": "c" }))
            .unwrap();
    }

    #[test]
    fn transcricoes_listam_mais_recentes_e_cortam_opcionais() {
        let (_dir, repo) = voice_repo();
        let first = repo
            .create_transcript(
                "ana",
                &json!({
                    "text": "  primeira  ",
                    "language": "pt-BR",
                    "source": "x".repeat(60),
                    "engine": "e".repeat(70)
                }),
            )
            .unwrap();
        assert!(first.id.starts_with("vt_"));
        assert_eq!(first.text, "primeira");
        assert_eq!(first.language, "pt-BR");
        assert_eq!(first.source.len(), 40);
        assert_eq!(first.engine.len(), 60);

        let second = repo
            .create_transcript("ana", &json!({ "text": "segunda" }))
            .unwrap();
        assert_eq!(second.language, "");
        assert_eq!(second.source, "");
        let listed = repo.list_transcripts("ana").unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].id, second.id); // mais recente primeiro
        assert_eq!(listed[1].id, first.id);

        // Isolamento: outro usuário lista/apaga vazio.
        assert!(repo.list_transcripts("carla").unwrap().is_empty());
        assert!(!repo.delete_transcript("carla", &first.id).unwrap());
        assert!(repo.delete_transcript("ana", &first.id).unwrap());
        assert!(!repo.delete_transcript("ana", &first.id).unwrap());
    }

    #[test]
    fn validacao_de_perfis_e_transcricoes() {
        let (_dir, repo) = voice_repo();
        for body in [
            json!({}),
            json!({ "name": "  ", "engine": "e", "voice_id": "v" }),
            json!({ "name": "n", "engine": "", "voice_id": "v" }),
            json!({ "name": "n", "engine": "e", "voice_id": " " }),
        ] {
            let err = repo.create_profile("ana", &body).unwrap_err();
            assert!(
                matches!(err, VoiceDataError::Validation(_)),
                "{body}: {err:?}"
            );
        }
        let err = repo
            .create_profile(
                "ana",
                &json!({ "name": "a".repeat(81), "engine": "e", "voice_id": "v" }),
            )
            .unwrap_err();
        assert_eq!(
            err.to_string(),
            "o nome do perfil excede o limite de 80 caracteres."
        );

        // Patch com nome vazio é 400 e não grava nada.
        let profile = repo
            .create_profile(
                "ana",
                &json!({ "name": "ok", "engine": "e", "voice_id": "v" }),
            )
            .unwrap();
        assert!(matches!(
            repo.update_profile("ana", &profile.id, &json!({ "name": " " }))
                .unwrap_err(),
            VoiceDataError::Validation(_)
        ));
        assert_eq!(
            repo.list_profiles("ana").unwrap()[0].name,
            "ok",
            "a transação falha inteira"
        );

        let err = repo
            .create_transcript("ana", &json!({ "text": " " }))
            .unwrap_err();
        assert_eq!(err.to_string(), "Informe o texto da transcrição.");
        assert!(matches!(
            repo.create_transcript("ana", &json!({ "text": "a".repeat(4001) }))
                .unwrap_err(),
            VoiceDataError::Validation(_)
        ));

        // Speed não numérica vira 1.0; ausente também.
        let profile = repo
            .create_profile(
                "ana",
                &json!({ "name": "n", "engine": "e", "voice_id": "v", "speed": "rápido" }),
            )
            .unwrap();
        assert_eq!(profile.speed, 1.0);
        let profile = repo
            .create_profile(
                "ana",
                &json!({ "name": "n2", "engine": "e", "voice_id": "v" }),
            )
            .unwrap();
        assert_eq!(profile.speed, 1.0);
    }

    #[test]
    fn leitura_sem_tabelas_devolve_listas_vazias() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        std::fs::write(&path, []).unwrap();
        let repo = VoiceRepository::read_only(&path).unwrap();
        assert!(repo.list_profiles("ana").unwrap().is_empty());
        assert!(repo.list_transcripts("ana").unwrap().is_empty());
        // A conexão é query_only: escrita falha em vez de criar schema.
        assert!(repo
            .create_profile(
                "ana",
                &json!({ "name": "a", "engine": "e", "voice_id": "v" })
            )
            .is_err());
    }
}
