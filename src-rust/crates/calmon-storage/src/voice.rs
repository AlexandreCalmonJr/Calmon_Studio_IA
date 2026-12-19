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

#[cfg(any(test, feature = "test-writable", feature = "writer"))]
use std::path::Path;

use rusqlite::{params, Connection};
use serde_json::{Map, Value};
use url::Url;

use crate::chat::{js_slice_range, js_trim};
use crate::workflows::{js_len, js_slice};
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
}

#[cfg(test)]
mod tests {
    use super::{
        build_push_config_payload, mask_secret, merge_push_config, validate_safe_external_url,
        VoiceRepository,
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
}
