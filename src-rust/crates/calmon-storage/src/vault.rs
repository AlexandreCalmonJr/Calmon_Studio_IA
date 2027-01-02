//! Repositório do cofre de credenciais de provedores (`provider_vault_keys`)
//! com o subconjunto de escrita das rotas `POST /models/vault` e
//! `DELETE /models/vault/:keyId` (server/brain/repos/vaultRepo.ts).
//!
//! A conexão gravável só existe em teste/equivalência (`test-writable`) ou no
//! runtime sob lease do domínio `models` (`writer`, habilitado pelo
//! `calmon-api`). A criptografia do envelope fica em [`crate::vault_crypto`].

use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::StorageError;

/// Namespace opaco por usuário para evidências de capacidade; evita expor o identificador no namespace SQLite.
pub(crate) fn provider_model_capability_namespace(owner_user_id: &str) -> String {
    let digest = Sha256::digest(owner_user_id.as_bytes());
    let suffix = digest
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    format!("provider_model_capabilities_{suffix}")
}

/// `sanitizeModelList` do vaultRepo: trim, corte em 160 (UTF-16), dedupe, teto.
pub fn sanitize_model_list(list: &[Value], max_items: usize) -> Vec<String> {
    let mut seen: Vec<String> = Vec::new();
    let mut result: Vec<String> = Vec::new();
    for item in list {
        // `String(item || '')`: falsy vira string vazia.
        let text = match item {
            Value::Null => String::new(),
            Value::Bool(false) => String::new(),
            Value::Number(number) if number.as_f64() == Some(0.0) => String::new(),
            other => crate::workflows::js_string(other),
        };
        let clean = crate::workflows::js_slice(&crate::chat::js_trim(&text), 160);
        if clean.is_empty() || seen.contains(&clean) {
            continue;
        }
        seen.push(clean.clone());
        result.push(clean);
        if result.len() >= max_items {
            break;
        }
    }
    result
}

fn parse_model_list_json(raw: Option<String>) -> Vec<Value> {
    match raw.as_deref().map(serde_json::from_str::<Value>) {
        Some(Ok(Value::Array(items))) => items,
        _ => Vec::new(),
    }
}

fn sanitize_models_json(raw: Option<String>) -> Vec<String> {
    sanitize_model_list(&parse_model_list_json(raw), 250)
}

/// Linha completa do cofre (o mesmo mapeamento de `listProviderVaultKeys`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ProviderVaultKeyRecord {
    pub key_id: String,
    pub owner_user_id: String,
    pub provider: String,
    pub label: String,
    pub masked_key: String,
    pub base_url: String,
    pub default_model: String,
    pub detected_models: Vec<String>,
    pub enabled_models: Vec<String>,
    pub is_active: bool,
    pub is_default: bool,
    pub last_tested_at: Option<String>,
    pub last_test_status: Option<String>,
    pub last_test_message: Option<String>,
    pub last_latency_ms: Option<i64>,
    pub last_status_code: Option<i64>,
    pub created_at: String,
    pub updated_at: String,
}

/// Registro com a chave cifrada (consumido por cookie e por decifra).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EncryptedVaultRecord {
    pub key_id: String,
    pub owner_user_id: String,
    pub provider: String,
    pub label: String,
    pub encrypted_api_key: String,
    pub masked_key: String,
    pub base_url: String,
    pub default_model: String,
    pub detected_models: Vec<String>,
    pub enabled_models: Vec<String>,
    pub is_active: bool,
    pub is_default: bool,
}

/// Entrada de `upsertProviderVaultKey`.
#[derive(Debug, Clone, Default)]
pub struct UpsertProviderVaultKeyInput {
    pub key_id: String,
    pub owner_user_id: String,
    pub provider: String,
    pub label: String,
    /// `None`/vazio preserva a chave existente.
    pub encrypted_api_key: Option<String>,
    /// `None`/vazio preserva a chave mascarada existente.
    pub masked_key: Option<String>,
    pub base_url: String,
    pub default_model: String,
    /// `None` preserva as detectadas existentes; `Some` grava (sanitizado).
    pub detected_models: Option<Vec<Value>>,
    /// `None` preserva as habilitadas existentes; `Some` grava (sanitizado).
    pub enabled_models: Option<Vec<Value>>,
    pub is_active: bool,
    pub is_default: bool,
}

/// Falhas do repositório com o envelope de erro de domínio do Express.
#[derive(Debug, thiserror::Error)]
pub enum VaultRepoError {
    #[error(transparent)]
    Storage(#[from] StorageError),
    /// Criptografia do cofre (chave mestre ausente, envelope inválido).
    #[error(transparent)]
    Crypto(#[from] crate::vault_crypto::VaultCryptoError),
    /// `upsertProviderVaultKey` sem chave cifrada/mascarada.
    #[error("Informe a chave de API para salvar este provedor no cofre da sessão.")]
    MissingSecret,
    /// A linha sumiu entre o commit e a releitura (não acontece em uso normal).
    #[error("Credencial não encontrada no cofre após a escrita.")]
    MissingRecord,
}

impl From<rusqlite::Error> for VaultRepoError {
    fn from(err: rusqlite::Error) -> Self {
        Self::Storage(StorageError::from(err))
    }
}

impl From<serde_json::Error> for VaultRepoError {
    fn from(err: serde_json::Error) -> Self {
        Self::Storage(StorageError::from(err))
    }
}

const GET_RECORD_SQL: &str = "\
SELECT * FROM provider_vault_keys
WHERE owner_user_id = ?1 AND (id = ?2 OR provider = ?2)
ORDER BY is_default DESC, updated_at DESC
LIMIT 1";

const LIST_ALL_ACTIVE_SQL: &str = "\
SELECT * FROM provider_vault_keys
WHERE owner_user_id = ?1 AND is_active = 1
ORDER BY is_default DESC, updated_at DESC";

const LIST_ALL_SQL: &str = "\
SELECT * FROM provider_vault_keys
WHERE owner_user_id = ?1
ORDER BY is_default DESC, updated_at DESC";

const CLEAR_DEFAULTS_SQL: &str =
    "UPDATE provider_vault_keys SET is_default = 0 WHERE owner_user_id = ?1";

const UPDATE_RECORD_SQL: &str = "\
UPDATE provider_vault_keys
SET provider = ?1, label = ?2, encrypted_api_key = ?3, masked_key = ?4,
    base_url = ?5, default_model = ?6, detected_models_json = ?7, enabled_models_json = ?8,
    is_active = ?9, is_default = ?10, updated_at = ?11
WHERE id = ?12 AND owner_user_id = ?13";

const INSERT_RECORD_SQL: &str = "\
INSERT INTO provider_vault_keys
  (id, owner_user_id, provider, label, encrypted_api_key, masked_key, base_url, default_model,
   detected_models_json, enabled_models_json,
   is_active, is_default, last_tested_at, last_test_status, last_test_message, created_at, updated_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, NULL, NULL, NULL, ?13, ?14)";

/// `recordProviderVaultTestResult` com modelos detectados.
const RECORD_TEST_RESULT_WITH_MODELS_SQL: &str = "\
UPDATE provider_vault_keys
SET last_tested_at = ?1, last_test_status = ?2, last_test_message = ?3,
    last_latency_ms = ?4, last_status_code = ?5, detected_models_json = ?6, updated_at = ?7
WHERE id = ?8 AND owner_user_id = ?9";

/// `recordProviderVaultTestResult` sem modelos detectados.
const RECORD_TEST_RESULT_SQL: &str = "\
UPDATE provider_vault_keys
SET last_tested_at = ?1, last_test_status = ?2, last_test_message = ?3,
    last_latency_ms = ?4, last_status_code = ?5, updated_at = ?6
WHERE id = ?7 AND owner_user_id = ?8";

const DELETE_RECORD_SQL: &str =
    "DELETE FROM provider_vault_keys WHERE id = ?1 AND owner_user_id = ?2";

const INSERT_AUDIT_SQL: &str = "\
INSERT INTO audit_logs (id, action, actor, resource, detail, created_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)";

/// Repositório gravável do cofre.
#[derive(Debug)]
pub struct VaultRepository {
    conn: Connection,
}

impl VaultRepository {
    /// Abre para escrita em teste/equivalência ou no runtime sob lease.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn writable(path: impl AsRef<std::path::Path>) -> Result<Self, StorageError> {
        Ok(Self {
            conn: crate::write_support::open_writable(path)?,
        })
    }

    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    /// `nowIso()`: ISO-8601 UTC com milissegundos.
    pub fn now_iso(&self) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })?)
    }

    fn record_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProviderVaultKeyRecord> {
        let optional_text = |column: &str| -> rusqlite::Result<Option<String>> {
            Ok(row
                .get::<_, Option<String>>(column)?
                .filter(|value| !value.is_empty()))
        };
        let detected_json: Option<String> = row.get("detected_models_json")?;
        let enabled_json: Option<String> = row.get("enabled_models_json")?;
        Ok(ProviderVaultKeyRecord {
            key_id: row.get("id")?,
            owner_user_id: row.get("owner_user_id")?,
            provider: row.get("provider")?,
            label: row.get("label")?,
            masked_key: row.get("masked_key")?,
            base_url: row
                .get::<_, Option<String>>("base_url")?
                .unwrap_or_default(),
            default_model: row
                .get::<_, Option<String>>("default_model")?
                .unwrap_or_default(),
            detected_models: sanitize_models_json(detected_json),
            enabled_models: sanitize_models_json(enabled_json),
            is_active: row.get::<_, i64>("is_active")? != 0,
            is_default: row.get::<_, i64>("is_default")? != 0,
            last_tested_at: optional_text("last_tested_at")?,
            last_test_status: optional_text("last_test_status")?,
            last_test_message: optional_text("last_test_message")?,
            // `Math.round` de um número finito; JSON.stringify(12) = "12".
            last_latency_ms: row
                .get::<_, Option<f64>>("last_latency_ms")?
                .filter(|value| value.is_finite())
                .map(|value| value.round() as i64),
            last_status_code: row
                .get::<_, Option<f64>>("last_status_code")?
                .filter(|value| value.is_finite())
                .map(|value| value.round() as i64),
            created_at: row.get("created_at")?,
            updated_at: row.get("updated_at")?,
        })
    }

    fn encrypted_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<EncryptedVaultRecord> {
        let detected_json: Option<String> = row.get("detected_models_json")?;
        let enabled_json: Option<String> = row.get("enabled_models_json")?;
        Ok(EncryptedVaultRecord {
            key_id: row.get("id")?,
            owner_user_id: row.get("owner_user_id")?,
            provider: row.get("provider")?,
            label: row.get("label")?,
            encrypted_api_key: row.get("encrypted_api_key")?,
            masked_key: row.get("masked_key")?,
            base_url: row
                .get::<_, Option<String>>("base_url")?
                .unwrap_or_default(),
            default_model: row
                .get::<_, Option<String>>("default_model")?
                .unwrap_or_default(),
            detected_models: sanitize_models_json(detected_json),
            enabled_models: sanitize_models_json(enabled_json),
            is_active: row.get::<_, i64>("is_active")? != 0,
            is_default: row.get::<_, i64>("is_default")? != 0,
        })
    }

    /// `getEncryptedProviderVaultRecord(owner, keyIdOrProvider)`.
    pub fn get_encrypted_provider_vault_record(
        &self,
        owner_user_id: &str,
        key_id_or_provider: &str,
    ) -> Result<Option<EncryptedVaultRecord>, StorageError> {
        let mut statement = self.conn.prepare_cached(GET_RECORD_SQL)?;
        Ok(statement
            .query_row(params![owner_user_id, key_id_or_provider], |row| {
                Self::encrypted_from_row(row)
            })
            .optional()?)
    }

    /// `listAllEncryptedProviderVaultRecords(owner)` (só ativos).
    pub fn list_all_encrypted_provider_vault_records(
        &self,
        owner_user_id: &str,
    ) -> Result<Vec<EncryptedVaultRecord>, StorageError> {
        let mut statement = self.conn.prepare_cached(LIST_ALL_ACTIVE_SQL)?;
        let rows =
            statement.query_map(params![owner_user_id], |row| Self::encrypted_from_row(row))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `listProviderVaultKeys(owner)` com todos os campos da resposta.
    pub fn list_provider_vault_key_records(
        &self,
        owner_user_id: &str,
    ) -> Result<Vec<ProviderVaultKeyRecord>, StorageError> {
        let mut statement = self.conn.prepare_cached(LIST_ALL_SQL)?;
        let rows = statement.query_map(params![owner_user_id], |row| Self::record_from_row(row))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `upsertProviderVaultKey(input)` em `BEGIN IMMEDIATE`, com a auditoria
    /// `vault.provider_key.saved` depois do commit.
    pub fn upsert_provider_vault_key(
        &self,
        input: &UpsertProviderVaultKeyInput,
    ) -> Result<ProviderVaultKeyRecord, VaultRepoError> {
        let now = self.now_iso()?;
        let existing =
            self.get_encrypted_provider_vault_record(&input.owner_user_id, &input.key_id)?;

        // `input.encrypted_api_key || (existing ? String(existing.encrypted_api_key) : '')`.
        let non_empty = |value: &Option<String>| value.clone().filter(|value| !value.is_empty());
        let encrypted = non_empty(&input.encrypted_api_key)
            .or_else(|| {
                existing
                    .as_ref()
                    .map(|record| record.encrypted_api_key.clone())
            })
            .unwrap_or_default();
        let masked = non_empty(&input.masked_key)
            .or_else(|| existing.as_ref().map(|record| record.masked_key.clone()))
            .unwrap_or_default();
        if encrypted.is_empty() || masked.is_empty() {
            return Err(VaultRepoError::MissingSecret);
        }

        let detected_models_json = match &input.detected_models {
            Some(items) => serde_json::to_string(&sanitize_model_list(items, 250))?,
            None => serde_json::to_string(
                &existing
                    .as_ref()
                    .map(|record| record.detected_models.clone())
                    .unwrap_or_default(),
            )?,
        };
        let enabled_models_json = match &input.enabled_models {
            Some(items) => serde_json::to_string(&sanitize_model_list(items, 250))?,
            None => serde_json::to_string(
                &existing
                    .as_ref()
                    .map(|record| record.enabled_models.clone())
                    .unwrap_or_default(),
            )?,
        };

        let tx = crate::write_support::ImmediateTx::begin(&self.conn)?;
        if input.is_default {
            self.conn
                .prepare_cached(CLEAR_DEFAULTS_SQL)?
                .execute(params![input.owner_user_id])?;
        }
        if existing.is_some() {
            self.conn
                .prepare_cached(UPDATE_RECORD_SQL)?
                .execute(params![
                    input.provider,
                    input.label,
                    encrypted,
                    masked,
                    input.base_url,
                    input.default_model,
                    detected_models_json,
                    enabled_models_json,
                    if input.is_active { 1 } else { 0 },
                    if input.is_default { 1 } else { 0 },
                    now,
                    input.key_id,
                    input.owner_user_id,
                ])?;
        } else {
            self.conn
                .prepare_cached(INSERT_RECORD_SQL)?
                .execute(params![
                    input.key_id,
                    input.owner_user_id,
                    input.provider,
                    input.label,
                    encrypted,
                    masked,
                    input.base_url,
                    input.default_model,
                    detected_models_json,
                    enabled_models_json,
                    if input.is_active { 1 } else { 0 },
                    if input.is_default { 1 } else { 0 },
                    now,
                    now,
                ])?;
        }
        tx.commit()?;

        self.append_audit_log(
            "vault.provider_key.saved",
            Some(&input.owner_user_id),
            &format!("{}:{}", input.provider, input.key_id),
            &format!(
                "Credencial {} ({}) salva criptografada na sessão protegida.",
                input.provider, masked
            ),
        )?;

        self.list_provider_vault_key_records(&input.owner_user_id)?
            .into_iter()
            .find(|record| record.key_id == input.key_id)
            .ok_or(VaultRepoError::MissingRecord)
    }

    /// `deleteProviderVaultKey(owner, keyIdOrProvider)`, com a auditoria
    /// `vault.provider_key.deleted`.
    pub fn delete_provider_vault_key(
        &self,
        owner_user_id: &str,
        key_id_or_provider: &str,
    ) -> Result<bool, StorageError> {
        let Some(target) =
            self.get_encrypted_provider_vault_record(owner_user_id, key_id_or_provider)?
        else {
            return Ok(false);
        };
        self.conn
            .prepare_cached(DELETE_RECORD_SQL)?
            .execute(params![target.key_id, owner_user_id])?;
        self.append_audit_log(
            "vault.provider_key.deleted",
            Some(owner_user_id),
            &format!("{}:{}", target.provider, target.key_id),
            &format!(
                "Credencial {} ({}) removida do cofre da sessão.",
                target.provider, target.masked_key
            ),
        )?;
        Ok(true)
    }

    /// `recordProviderVaultTestResult(owner, keyId, status, message, latency,
    /// statusCode, detectedModels)`: atualiza o último teste da credencial.
    ///
    /// `latency_ms` só entra finito e não negativo; `status_code` só finito e
    /// positivo (ambos arredondados, como o `Math.round` do Node); a mensagem é
    /// cortada em 280 unidades UTF-16.
    #[allow(clippy::too_many_arguments)]
    pub fn record_provider_vault_test_result(
        &self,
        owner_user_id: &str,
        key_id: &str,
        status: &str,
        message: &str,
        latency_ms: Option<f64>,
        status_code: Option<f64>,
        detected_models: Option<&[String]>,
    ) -> Result<(), StorageError> {
        let clean_latency = latency_ms
            .filter(|value| value.is_finite() && *value >= 0.0)
            .map(|value| value.round() as i64);
        let clean_status_code = status_code
            .filter(|value| value.is_finite() && *value > 0.0)
            .map(|value| value.round() as i64);
        let now = self.now_iso()?;
        let message = crate::workflows::js_slice(message, 280);

        if let Some(models) = detected_models.filter(|models| !models.is_empty()) {
            let values: Vec<Value> = models
                .iter()
                .map(|model| Value::String(model.clone()))
                .collect();
            let sanitized = sanitize_model_list(&values, 250);
            let json = serde_json::to_string(&sanitized)?;
            self.conn
                .prepare_cached(RECORD_TEST_RESULT_WITH_MODELS_SQL)?
                .execute(params![
                    now,
                    status,
                    message,
                    clean_latency,
                    clean_status_code,
                    json,
                    now,
                    key_id,
                    owner_user_id,
                ])?;
            return Ok(());
        }

        self.conn
            .prepare_cached(RECORD_TEST_RESULT_SQL)?
            .execute(params![
                now,
                status,
                message,
                clean_latency,
                clean_status_code,
                now,
                key_id,
                owner_user_id,
            ])?;
        Ok(())
    }

    /// Registra evidência observada de capacidade de um modelo, isolada por proprietário.
    /// O payload contém apenas resultados de probes; nunca credenciais ou prompts do usuário.
    pub fn record_provider_model_capability_evidence(
        &self,
        owner_user_id: &str,
        key_id: &str,
        provider: &str,
        model: &str,
        evidence: &Value,
    ) -> Result<(), StorageError> {
        let owner = crate::js_trim(owner_user_id);
        let key_id = crate::js_trim(key_id);
        let provider = crate::js_trim(provider);
        let model = crate::js_trim(model);
        if owner.is_empty() || key_id.is_empty() || provider.is_empty() || model.is_empty() {
            return Err(StorageError::InvalidPath(
                "Evidência de capacidade exige proprietário, conexão, provedor e modelo.".into(),
            ));
        }
        let evidence_json = serde_json::to_string(evidence)?;
        if evidence_json.len() > 16 * 1024 {
            return Err(StorageError::InvalidPath(
                "Evidência de capacidade excede o limite de 16 KB.".into(),
            ));
        }
        let namespace = provider_model_capability_namespace(&owner);
        let now = self.now_iso()?;
        let tx = crate::write_support::ImmediateTx::begin(&self.conn)?;
        let existing: Option<String> = self
            .conn
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1",
                [&namespace],
                |row| row.get(0),
            )
            .optional()?;
        let mut payload = match existing {
            Some(raw) => serde_json::from_str::<Value>(&raw).map_err(|error| {
                StorageError::InvalidPath(format!(
                    "Registro de capacidades persistido está inválido; gravação recusada: {error}"
                ))
            })?,
            None => serde_json::json!({ "schema_version": 1, "models": [] }),
        };
        let models = payload
            .get_mut("models")
            .and_then(Value::as_array_mut)
            .ok_or_else(|| {
                StorageError::InvalidPath(
                    "Registro de capacidades persistido não possui a lista models esperada.".into(),
                )
            })?;
        models.retain(|entry| {
            entry.get("key_id").and_then(Value::as_str) != Some(key_id)
                || entry.get("model").and_then(Value::as_str) != Some(model)
        });
        models.push(serde_json::json!({
            "key_id": key_id,
            "provider": provider,
            "model": model,
            "evidence": evidence,
            "recorded_at": now,
        }));
        if models.len() > 250 {
            let excess = models.len() - 250;
            models.drain(0..excess);
        }
        let serialized = serde_json::to_string(&payload)?;
        if serialized.len() > 512 * 1024 {
            return Err(StorageError::InvalidPath(
                "Registro de capacidades excede o limite de 512 KB.".into(),
            ));
        }
        self.conn.execute(
            "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at) VALUES (?1, ?2, ?3) \
             ON CONFLICT(namespace) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at",
            params![namespace, serialized, now],
        )?;
        self.append_audit_log(
            "models.capability.evidence.recorded",
            Some(&owner),
            &format!("{provider}:{model}"),
            "Evidência de capacidade registrada a partir de probe explícito de geração de texto.",
        )?;
        tx.commit()?;
        Ok(())
    }

    /// `store.appendAuditLog({action, actor, resource, detail})`.
    pub fn append_audit_log(
        &self,
        action: &str,
        actor: Option<&str>,
        resource: &str,
        detail: &str,
    ) -> Result<(), StorageError> {
        let now = self.now_iso()?;
        self.conn
            .prepare_cached(INSERT_AUDIT_SQL)?
            .execute(params![
                next_audit_id(),
                action,
                actor.unwrap_or("system"),
                resource,
                detail,
                now,
            ])?;
        Ok(())
    }
}

/// `aud_<ms em base36>_<8 bytes aleatórios em hex>` do Node.
///
/// O Rust não expõe um RNG criptográfico direto aqui; o sufixo vem do hash de
/// nanossegundos + contador atômico (único o bastante para a auditoria) e o
/// formato é idêntico ao do Express.
fn next_audit_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);

    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos() as u64)
        .unwrap_or(0);
    let counter = COUNTER.fetch_add(1, Ordering::Relaxed);
    let mut hasher = Sha256::new();
    hasher.update(nanos.to_le_bytes());
    hasher.update(counter.to_le_bytes());
    hasher.update(std::process::id().to_le_bytes());
    let digest = hasher.finalize();
    let suffix: String = digest[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();

    let millis = nanos / 1_000_000;
    let mut value = millis.max(1);
    let mut stamp = String::new();
    while value > 0 {
        let digit = (value % 36) as u32;
        stamp.push(std::char::from_digit(digit, 36).unwrap());
        value /= 36;
    }
    let stamp: String = stamp.chars().rev().collect();
    format!("aud_{stamp}_{suffix}")
}

/// Campos serializados pelo cookie (`CookieVaultEntry` do providerEngine).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CookieVaultEntry {
    pub provider: String,
    pub api_key: String,
    pub base_url: String,
    pub default_model: String,
    pub is_default: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// Envelope do cookie (`CookieVaultEnvelope`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CookieVaultEnvelope {
    pub owner_user_id: String,
    pub updated_at: String,
    /// `Map` do serde_json com `preserve_order`: a ordem de inserção é a do
    /// objeto JS (`JSON.stringify` é sensível a ela).
    pub entries: serde_json::Map<String, Value>,
}

#[cfg(test)]
mod tests {
    use super::{sanitize_model_list, VaultRepoError, VaultRepository};
    use serde_json::json;

    fn seeded_repo() -> (tempfile::TempDir, VaultRepository) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        std::fs::write(&path, []).unwrap();
        let repo = VaultRepository::writable(&path).unwrap();
        repo.connection()
            .execute_batch(
                "CREATE TABLE provider_vault_keys (
                    id TEXT PRIMARY KEY,
                    owner_user_id TEXT NOT NULL,
                    provider TEXT NOT NULL,
                    label TEXT NOT NULL,
                    encrypted_api_key TEXT NOT NULL,
                    masked_key TEXT NOT NULL,
                    base_url TEXT NOT NULL DEFAULT '',
                    default_model TEXT NOT NULL DEFAULT '',
                    detected_models_json TEXT NOT NULL DEFAULT '[]',
                    enabled_models_json TEXT NOT NULL DEFAULT '[]',
                    is_active INTEGER NOT NULL DEFAULT 1,
                    is_default INTEGER NOT NULL DEFAULT 0,
                    last_tested_at TEXT,
                    last_test_status TEXT,
                    last_test_message TEXT,
                    last_latency_ms REAL,
                    last_status_code REAL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                 );
                 CREATE TABLE audit_logs (
                    id TEXT PRIMARY KEY,
                    action TEXT NOT NULL,
                    actor TEXT,
                    resource TEXT NOT NULL,
                    detail TEXT,
                    created_at TEXT NOT NULL
                 );
                 CREATE TABLE app_state_snapshots (
                    namespace TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                 );",
            )
            .unwrap();
        (dir, repo)
    }

    #[test]
    fn sanitiza_lista_de_modelos_como_o_node() {
        let list = vec![
            json!(" gpt-4o "),
            json!("gpt-4o"),
            json!(""),
            json!(0),
            json!(null),
            json!("x".repeat(200)),
        ];
        let out = sanitize_model_list(&list, 250);
        assert_eq!(out[0], "gpt-4o");
        assert_eq!(out.len(), 2);
        assert_eq!(out[1].len(), 160);
    }

    #[test]
    fn upsert_insere_atualiza_e_audita() {
        let (_dir, repo) = seeded_repo();
        let input = super::UpsertProviderVaultKeyInput {
            key_id: "session_openai".into(),
            owner_user_id: "ana".into(),
            provider: "openai".into(),
            label: "OpenAI (GPT)".into(),
            encrypted_api_key: Some("v1:a:b:c".into()),
            masked_key: Some("sk-••••abcd".into()),
            base_url: "https://api.openai.com/v1".into(),
            default_model: "gpt-4o-mini".into(),
            detected_models: Some(vec![json!("m1"), json!("m1"), json!("m2")]),
            enabled_models: None,
            is_active: true,
            is_default: true,
        };
        let saved = repo.upsert_provider_vault_key(&input).unwrap();
        assert_eq!(saved.key_id, "session_openai");
        assert_eq!(saved.owner_user_id, "ana");
        assert_eq!(saved.detected_models, vec!["m1", "m2"]);
        assert!(saved.is_default);
        assert!(saved.last_tested_at.is_none());

        // Segundo upsert sem nova chave preserva a cifrada e atualiza o resto.
        let update = super::UpsertProviderVaultKeyInput {
            label: "Rótulo novo".into(),
            base_url: "https://api.openai.com".into(),
            is_default: false,
            ..input
        };
        let saved = repo.upsert_provider_vault_key(&update).unwrap();
        assert_eq!(saved.label, "Rótulo novo");
        assert_eq!(saved.masked_key, "sk-••••abcd");
        assert!(!saved.is_default);

        let audit_count: i64 = repo
            .connection()
            .query_row("SELECT COUNT(*) FROM audit_logs", [], |row| row.get(0))
            .unwrap();
        assert_eq!(audit_count, 2);
        let action: String = repo
            .connection()
            .query_row("SELECT action FROM audit_logs LIMIT 1", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(action, "vault.provider_key.saved");
    }

    #[test]
    fn capability_evidence_isolada_por_dono_e_modelo() {
        let (_dir, repo) = seeded_repo();
        let evidence = json!({
            "schema_version": 1,
            "capabilities": {
                "text_generation": "supported",
                "streaming": null,
                "tools": null,
                "structured_output": null,
                "vision": null,
                "audio": null
            },
            "probe": { "kind": "minimal_chat_completion", "status_code": 200, "latency_ms": 42 }
        });
        repo.record_provider_model_capability_evidence(
            "ana",
            "session_groq",
            "groq",
            "llama-3.3-70b",
            &evidence,
        )
        .unwrap();
        repo.record_provider_model_capability_evidence(
            "bruno",
            "session_groq",
            "groq",
            "llama-3.3-70b",
            &evidence,
        )
        .unwrap();

        let ana_namespace = super::provider_model_capability_namespace("ana");
        let bruno_namespace = super::provider_model_capability_namespace("bruno");
        assert_ne!(ana_namespace, bruno_namespace);
        let ana_payload: String = repo
            .connection()
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace=?1",
                [&ana_namespace],
                |row| row.get(0),
            )
            .unwrap();
        let bruno_payload: String = repo
            .connection()
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace=?1",
                [&bruno_namespace],
                |row| row.get(0),
            )
            .unwrap();
        assert!(ana_payload.contains("llama-3.3-70b"));
        assert!(bruno_payload.contains("llama-3.3-70b"));
        let audit_count: i64 = repo.connection().query_row(
            "SELECT COUNT(*) FROM audit_logs WHERE action='models.capability.evidence.recorded'",
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(audit_count, 2);
    }

    #[test]
    fn upsert_sem_chave_nova_e_sem_existente_falha() {
        let (_dir, repo) = seeded_repo();
        let input = super::UpsertProviderVaultKeyInput {
            key_id: "session_openai".into(),
            owner_user_id: "ana".into(),
            provider: "openai".into(),
            label: "OpenAI".into(),
            base_url: "https://api.openai.com/v1".into(),
            default_model: "gpt-4o-mini".into(),
            is_active: true,
            ..Default::default()
        };
        assert!(matches!(
            repo.upsert_provider_vault_key(&input),
            Err(VaultRepoError::MissingSecret)
        ));
    }

    #[test]
    fn delete_por_provedor_remove_do_dono_certo_e_audita() {
        let (_dir, repo) = seeded_repo();
        let input = super::UpsertProviderVaultKeyInput {
            key_id: "session_groq".into(),
            owner_user_id: "ana".into(),
            provider: "groq".into(),
            label: "Groq".into(),
            encrypted_api_key: Some("v1:a:b:c".into()),
            masked_key: Some("gsk_••••abcd".into()),
            base_url: "https://api.groq.com/openai/v1".into(),
            default_model: "llama".into(),
            is_active: true,
            ..Default::default()
        };
        repo.upsert_provider_vault_key(&input).unwrap();

        assert!(!repo.delete_provider_vault_key("beto", "groq").unwrap());
        assert!(repo.delete_provider_vault_key("ana", "groq").unwrap());
        assert!(repo
            .get_encrypted_provider_vault_record("ana", "groq")
            .unwrap()
            .is_none());

        let audit: String = repo
            .connection()
            .query_row(
                "SELECT detail FROM audit_logs WHERE action = 'vault.provider_key.deleted'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(audit.contains("Credencial groq (gsk_••••abcd) removida"));
    }

    #[test]
    fn id_de_auditoria_segue_o_formato_do_node() {
        let id = super::next_audit_id();
        assert!(id.starts_with("aud_"));
        let parts: Vec<&str> = id.split('_').collect();
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[2].len(), 16);
        assert!(parts[2].chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(super::next_audit_id(), id);
    }
}
