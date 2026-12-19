//! Cérebro offline do assistente (`server/brain/offlineBrainEngine.ts`).
//!
//! Origem Node: `server/brain/offlineBrainEngine.ts`, consumido pelas rotas do
//! assistente e do maestro (`assistantRouter.ts`, `maestroRouter.ts`). Cadeia
//! portada, na ordem do arquivo:
//!
//! - [`redact_sensitive_pii_for_cloud`] (`redactSensitivePiiForCloud`);
//! - [`evaluate_feature_shedding`] (`evaluateFeatureShedding`);
//! - [`route_offline_intent_by_similarity`] (`routeOfflineIntentBySimilarity`,
//!   com os protótipos de intenção locais);
//! - [`OfflineBrainEngine`]: cache semântico (`storeSemanticCache`,
//!   `querySemanticCache`, `listSemanticCache`, `clearSemanticCache`), fila
//!   offline (`enqueueOfflineAction`, `listPendingSync`, `markSynced`),
//!   governança do assistente (`getGovernancePrefs`, `setGovernancePrefs`),
//!   auditoria de privacidade (`appendPrivacyAudit`, `listPrivacyAudit`),
//!   backup (`exportBackupSnapshot`, `restoreBackupSnapshot`) e checkpoints
//!   duráveis (`saveDurableCheckpoint`, `getDurableCheckpoint`).
//!
//! ## Reuso de `calmon-storage`
//!
//! As tabelas (`offline_semantic_cache`, `offline_sync_queue`,
//! `assistant_governance_prefs`, `assistant_privacy_audit`,
//! `assistant_durable_checkpoints`) já são cobertas por
//! `AssistantRepository`/`MaestroRepository`. O casamento semântico reusa
//! [`calmon_storage::match_semantic_cache`] (normalização, stopwords,
//! trigramas/cosseno e limiar 0.42), a chave reusa
//! [`calmon_storage::semantic_cache_id`], o roteamento de intenção reusa
//! [`calmon_storage::TrigramVec`]/[`calmon_storage::cosine`]/
//! [`calmon_storage::js_to_fixed`] e os cortes reusam
//! [`calmon_storage::js_slice`]/[`calmon_storage::js_trim`].
//!
//! ## Diferenças declaradas
//!
//! - O `DatabaseSync` do construtor Node (que cria as tabelas) é substituído
//!   pela trait [`OfflineBrainStore`]: schema/migrações continuam em
//!   `calmon-storage` e nenhuma conexão SQLite é aberta aqui. O adaptador SQLite
//!   da trait pertence à rota, como em `automation_executor.rs`.
//! - Relógio ([`Clock`]) e ids ([`IdSource`]) são injetados; não há estado
//!   global. `crypto.randomUUID().slice(0, 12)` vira 8 hex + `-` + 3 hex, com a
//!   entropia vinda do `IdSource`.
//! - `\b`, `\d` e `\s` do ECMAScript são reproduzidos explicitamente: fronteira
//!   ASCII (`(?-u:\b)`, pois `\w` do JS é `[A-Za-z0-9_]`), `[0-9]` no lugar de
//!   `\d` (Unicode no Rust) e a classe exata de whitespace do JS no lugar de
//!   `\s`.
//! - O Node não redige CNPJ nem número de cartão (os quatro padrões não os
//!   cobrem); o porte mantém o texto intacto, como pinado nos testes.
//! - `Number(limit) || 100` do JS não existe com parâmetros `i64`: `0` cai em
//!   100 e o limite é preso a `1..=500` (mesmo `clamp_limit` do storage).
//! - `JSON.stringify` é `serde_json::to_string` (workspace com
//!   `preserve_order`, então a ordem das chaves é a de entrada).
//! - Snapshot de backup com `memories` não iterável (ou item sem campos
//!   textuais), que no Node vira exceção/500, aqui devolve
//!   [`OfflineBrainError::InvalidBackup`].
//! - `getGovernancePrefs` devolve as strings cruas do banco (o Node tipa como
//!   união, mas em runtime não valida); os defaults entram só quando a coluna é
//!   NULL/vazia, como o `||` do JS.
//! - `saveDurableCheckpoint` no conflito atualiza só `step_index`, `state_json`
//!   e `updated_at` (o `user_id` original permanece), igual ao SQL do Node.

use std::collections::HashMap;
use std::sync::OnceLock;

use calmon_storage::{
    clamp_limit, cosine, js_slice, js_string, js_to_fixed, js_trim, js_truthy,
    match_semantic_cache, semantic_cache_id, CacheHit, CacheRow, TrigramVec,
    DEFAULT_OFFLINE_QUEUE_LIMIT, MAX_LISTED_MEMORIES,
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::artifact_storage::sha256_hex;
use super::automation_executor::OfflineEntityType;
use super::clock::{Clock, IdSource, OsIdSource, SystemClock};

/// Rótulo padrão da resposta local (`sourceLabel = 'Cérebro Local'`).
pub const DEFAULT_SEMANTIC_SOURCE_LABEL: &str = "Cérebro Local";
/// Rótulo usado ao restaurar memória sem `source_label`.
pub const RESTORED_SEMANTIC_SOURCE_LABEL: &str = "Backup Restaurado";
/// Limiar padrão do casamento semântico (`threshold = 0.42`).
pub const DEFAULT_SEMANTIC_CACHE_THRESHOLD: f64 = 0.42;
/// Limiar padrão do roteamento de intenção (`threshold = 0.25`).
pub const DEFAULT_OFFLINE_INTENT_THRESHOLD: f64 = 0.25;
/// Nível de autonomia padrão (`'semi_autonomous'`).
pub const DEFAULT_AUTONOMY_LEVEL: &str = "semi_autonomous";
/// Modo de privacidade padrão (`'hybrid_redacted'`).
pub const DEFAULT_PRIVACY_MODE: &str = "hybrid_redacted";
/// Versão do snapshot de backup (`version: 1`).
pub const BACKUP_SNAPSHOT_VERSION: u32 = 1;
/// Motivo devolvido quando o SHA-256 do backup não confere.
pub const BACKUP_SHA_MISMATCH_REASON: &str =
    "Falha na verificação de integridade SHA-256 do backup.";

// ---------------------------------------------------------------------------
// Funções puras
// ---------------------------------------------------------------------------

/// Classe `\s` do ECMAScript (o `\s` do Rust é `\p{White_Space}`: difere em
/// U+FEFF e U+0085).
const JS_WHITESPACE_CLASS: &str = r"[\t\n\x0B\x0C\r \x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]";

/// `\b` do ECMAScript: fronteira sobre `\w` ASCII.
const JS_WORD_BOUNDARY: &str = r"(?-u:\b)";

/// Padrões de PII na ordem do Node, com os mesmos literais de substituição.
fn pii_patterns() -> &'static [(Regex, &'static str)] {
    static PATTERNS: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        let boundary = JS_WORD_BOUNDARY;
        let space = JS_WHITESPACE_CLASS;
        let specs = [
            // \b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b (CPF)
            (
                format!("{boundary}[0-9]{{3}}\\.?[0-9]{{3}}\\.?[0-9]{{3}}-?[0-9]{{2}}{boundary}"),
                "[CPF_OCULTO]",
            ),
            // \b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b (e-mail)
            (
                format!("{boundary}[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{{2,}}{boundary}"),
                "[EMAIL_OCULTO]",
            ),
            // \b(?:sk-|ghp_|AIza|Bearer\s+)[A-Za-z0-9_\-]{10,}\b (segredo)
            (
                format!("{boundary}(?:sk-|ghp_|AIza|Bearer{space}+)[A-Za-z0-9_\\-]{{10,}}{boundary}"),
                "[TOKEN_OCULTO]",
            ),
            // \b(?:\+?55\s?)?\(?\d{2}\)?\s?9?\d{4}-?\d{4}\b (telefone)
            (
                format!("{boundary}(?:\\+?55{space}?)?\\(?[0-9]{{2}}\\)?{space}?9?[0-9]{{4}}-?[0-9]{{4}}{boundary}"),
                "[TELEFONE_OCULTO]",
            ),
        ];
        specs
            .into_iter()
            .map(|(pattern, replacement)| {
                (
                    Regex::new(&pattern).expect("padrão de PII válido"),
                    replacement,
                )
            })
            .collect()
    })
}

/// `redactSensitivePiiForCloud(text)`: CPF, e-mail, segredo e telefone, na
/// ordem dos quatro `replace` do Node. CNPJ e cartão não são cobertos.
pub fn redact_sensitive_pii_for_cloud(text: &str) -> String {
    let mut out = text.to_owned();
    for (pattern, replacement) in pii_patterns() {
        out = pattern.replace_all(&out, *replacement).into_owned();
    }
    out
}

/// Resultado de `evaluateFeatureShedding` (só os campos usados na decisão).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FeatureSheddingDecision {
    /// Pausar indexação em segundo plano.
    pub shed_background_indexing: bool,
    /// Preferir o caminho local rápido.
    pub prefer_local_fast: bool,
    /// Motivo em pt-BR quando há alívio de carga.
    pub reason_pt: Option<String>,
}

/// `evaluateFeatureShedding(ramRatio, cpuPercent)`.
pub fn evaluate_feature_shedding(ram_ratio: f64, cpu_percent: f64) -> FeatureSheddingDecision {
    if ram_ratio >= 0.85 || cpu_percent >= 90.0 {
        return FeatureSheddingDecision {
            shed_background_indexing: true,
            prefer_local_fast: true,
            reason_pt: Some(
                "Carga elevada detectada: indexação em segundo plano pausada para manter a conversa fluida."
                    .to_owned(),
            ),
        };
    }
    FeatureSheddingDecision {
        shed_background_indexing: false,
        prefer_local_fast: false,
        reason_pt: None,
    }
}

/// Protótipos de intenção offline, na ordem do Node.
pub const OFFLINE_INTENT_PROTOTYPES: &[(&str, &str)] = &[
    (
        "clima",
        "como esta o clima previsao do tempo temperatura hoje",
    ),
    (
        "economia",
        "cotacao do dolar euro taxa selic inflacao ipca economia",
    ),
    ("noticias", "quais as noticias manchetes de hoje jornal"),
    ("pomodoro", "iniciar timer pomodoro alarme foco minutos"),
    (
        "sistema_ti",
        "saude do pc drivers windows update bloquear computador",
    ),
];

/// Intenção roteada (`{intent, similarity}` no Node, similaridade arredondada
/// em 4 casas por `toFixed(4)`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OfflineIntentMatch {
    /// Nome da intenção.
    pub intent: String,
    /// Similaridade de cosseno arredondada.
    pub similarity: f64,
}

/// `routeOfflineIntentBySimilarity(query, threshold = 0.25)`.
///
/// Compara os trigramas da consulta com os protótipos e devolve a melhor
/// intenção acima do limiar (empate mantém a primeira, pois só troca com
/// `sim > best.similarity`, comparando já o valor arredondado como o Node).
pub fn route_offline_intent_by_similarity(
    query: &str,
    threshold: f64,
) -> Option<OfflineIntentMatch> {
    let query_vec = TrigramVec::from_text(query);
    let mut best: Option<OfflineIntentMatch> = None;
    for (intent, phrase) in OFFLINE_INTENT_PROTOTYPES {
        let similarity = cosine(&query_vec, &TrigramVec::from_text(phrase));
        let is_better = best
            .as_ref()
            .is_none_or(|current| similarity > current.similarity);
        if similarity >= threshold && is_better {
            best = Some(OfflineIntentMatch {
                intent: (*intent).to_owned(),
                similarity: number_from_js_string(&js_to_fixed(similarity, 4)),
            });
        }
    }
    best
}

/// `Number(text)` para o que [`js_to_fixed`] produz.
fn number_from_js_string(text: &str) -> f64 {
    match text {
        "NaN" => f64::NAN,
        "Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        other => other.parse::<f64>().unwrap_or(f64::NAN),
    }
}

// ---------------------------------------------------------------------------
// Tipos da engine
// ---------------------------------------------------------------------------

/// Preferências de governança (`{autonomyLevel, privacyMode}` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GovernancePrefs {
    /// `assisted` | `semi_autonomous` | `policy_autonomous` (string crua do banco).
    pub autonomy_level: String,
    /// `air_gapped` | `hybrid_redacted` | `cloud_full` (string crua do banco).
    pub privacy_mode: String,
}

impl Default for GovernancePrefs {
    fn default() -> Self {
        Self {
            autonomy_level: DEFAULT_AUTONOMY_LEVEL.to_owned(),
            privacy_mode: DEFAULT_PRIVACY_MODE.to_owned(),
        }
    }
}

/// Linha crua de `assistant_governance_prefs` (colunas podem ser NULL).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct GovernanceRow {
    /// `autonomy_level`.
    pub autonomy_level: Option<String>,
    /// `privacy_mode`.
    pub privacy_mode: Option<String>,
}

/// Linha de `offline_semantic_cache` na listagem do Node.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SemanticCacheEntry {
    /// `id` (`sc_` + 16 hex).
    pub id: String,
    /// Pergunta como gravada (aparada).
    pub question_norm: String,
    /// Resposta cacheada.
    pub answer: String,
    /// Rótulo da fonte.
    pub source_label: String,
    /// Última atualização ISO-8601.
    pub updated_at: String,
}

/// Item da fila offline (`OfflineSyncQueueItem` do Node).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OfflineSyncQueueItem {
    /// `oq_` + 12 caracteres de UUID.
    pub id: String,
    /// Dono.
    pub user_id: String,
    /// `nota` | `tarefa` | `lembrete` | `memoria` (string crua do banco).
    pub entity_type: String,
    /// Payload serializado por `JSON.stringify`.
    pub payload_json: String,
    /// SHA-256 hexadecimal do payload.
    pub payload_sha256: String,
    /// `pending` | `synced`.
    pub status: String,
    /// Criação ISO-8601.
    pub created_at: String,
    /// Sincronização ISO-8601 (`null` enquanto pendente).
    pub synced_at: Option<String>,
}

/// Linha de `assistant_privacy_audit`.
///
/// `user_id` entra na escrita mas não na listagem (o SELECT do Node devolve só
/// `id, event, detail, created_at`), por isso é omitido do JSON.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PrivacyAuditEntry {
    /// `aud_` + 12 caracteres de UUID.
    pub id: String,
    /// Dono (não serializado).
    #[serde(skip_serializing, default)]
    pub user_id: String,
    /// Evento auditado.
    pub event: String,
    /// Detalhe (cortado em 300 unidades UTF-16).
    pub detail: String,
    /// Criação ISO-8601.
    pub created_at: String,
}

/// Linha crua de `assistant_durable_checkpoints`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DurableCheckpointRow {
    /// `run_id` (chave primária).
    pub run_id: String,
    /// Dono original.
    pub user_id: String,
    /// Índice do passo.
    pub step_index: i64,
    /// Estado serializado.
    pub state_json: String,
    /// Atualização ISO-8601.
    pub updated_at: String,
}

/// Checkpoint lido (`{runId, stepIndex, state, updatedAt}` do Node).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DurableCheckpointState {
    /// `run_id`.
    pub run_id: String,
    /// Índice do passo.
    pub step_index: i64,
    /// Estado já parseado do JSON.
    pub state: Value,
    /// Atualização ISO-8601.
    pub updated_at: String,
}

/// Snapshot exportado (`exportBackupSnapshot`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupSnapshot {
    /// Versão do formato.
    pub version: u32,
    /// Instante da exportação.
    pub exported_at: String,
    /// Memórias do usuário (até 100, mais recentes primeiro).
    pub memories: Vec<SemanticCacheEntry>,
    /// SHA-256 do `JSON.stringify(memories)`.
    pub sha256: String,
}

/// Resultado de `restoreBackupSnapshot` (`{ok, restoredCount, reason?}`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreBackupResult {
    /// Se a integridade conferiu e as memórias foram regravadas.
    pub ok: bool,
    /// Total regravado.
    pub restored_count: u64,
    /// Motivo da falha (só quando `ok` é falso).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// Erro da engine do cérebro offline.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OfflineBrainError {
    /// Falha devolvida pela implementação de [`OfflineBrainStore`].
    Store(String),
    /// Payload que não serializa (nunca ocorre com `serde_json::Value`).
    Serialization(String),
    /// Snapshot de backup que o Node também não conseguiria iterar (500).
    InvalidBackup(String),
    /// `state_json` de checkpoint que não é JSON válido.
    InvalidCheckpointState(String),
}

impl std::fmt::Display for OfflineBrainError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Store(message) => {
                write!(
                    formatter,
                    "Falha no armazenamento do cérebro offline: {message}"
                )
            }
            Self::Serialization(message) => {
                write!(
                    formatter,
                    "Falha ao serializar payload do cérebro offline: {message}"
                )
            }
            Self::InvalidBackup(message) => {
                write!(formatter, "Snapshot de backup inválido: {message}")
            }
            Self::InvalidCheckpointState(message) => {
                write!(formatter, "Estado de checkpoint inválido: {message}")
            }
        }
    }
}

impl std::error::Error for OfflineBrainError {}

// ---------------------------------------------------------------------------
// Injeção do banco
// ---------------------------------------------------------------------------

/// Operações de banco usadas por [`OfflineBrainEngine`].
///
/// Cada método espelha um SQL do Node. A implementação SQLite pertence à rota
/// (as tabelas já são cobertas por `AssistantRepository`/`MaestroRepository` em
/// `calmon-storage`); aqui só existe a trait e o dublê em memória
/// [`InMemoryOfflineBrainStore`].
pub trait OfflineBrainStore {
    /// `INSERT INTO offline_semantic_cache ... ON CONFLICT(id) DO UPDATE SET
    /// answer, source_label, updated_at` (o `question_norm` original permanece).
    fn upsert_semantic_cache(
        &mut self,
        id: &str,
        user_id: &str,
        question_norm: &str,
        answer: &str,
        source_label: &str,
        updated_at: &str,
    ) -> Result<(), OfflineBrainError>;

    /// `SELECT question_norm, answer, source_label FROM offline_semantic_cache
    /// WHERE user_id = ?`.
    fn semantic_cache_rows(&self, user_id: &str) -> Result<Vec<CacheRow>, OfflineBrainError>;

    /// `SELECT id, question_norm, answer, source_label, updated_at ... ORDER BY
    /// updated_at DESC LIMIT 100`.
    fn list_semantic_cache(
        &self,
        user_id: &str,
    ) -> Result<Vec<SemanticCacheEntry>, OfflineBrainError>;

    /// `DELETE FROM offline_semantic_cache WHERE user_id = ?`; devolve as linhas
    /// removidas.
    fn clear_semantic_cache(&mut self, user_id: &str) -> Result<u64, OfflineBrainError>;

    /// `INSERT INTO offline_sync_queue (...)`.
    fn insert_offline_queue_item(
        &mut self,
        item: &OfflineSyncQueueItem,
    ) -> Result<(), OfflineBrainError>;

    /// `SELECT ... FROM offline_sync_queue WHERE user_id = ? AND status =
    /// 'pending' ORDER BY created_at ASC LIMIT ? OFFSET ?`.
    fn list_pending_sync(
        &self,
        user_id: &str,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<OfflineSyncQueueItem>, OfflineBrainError>;

    /// `UPDATE offline_sync_queue SET status = 'synced', synced_at = ? WHERE id
    /// = ? AND user_id = ?` para cada id; devolve a soma de `changes` (o UPDATE
    /// não filtra o status, então re-sincronizar conta de novo).
    fn mark_synced(
        &mut self,
        user_id: &str,
        item_ids: &[String],
        synced_at: &str,
    ) -> Result<u64, OfflineBrainError>;

    /// `SELECT autonomy_level, privacy_mode FROM assistant_governance_prefs
    /// WHERE user_id = ?`.
    fn governance_row(&self, user_id: &str) -> Result<Option<GovernanceRow>, OfflineBrainError>;

    /// `INSERT INTO assistant_governance_prefs ... ON CONFLICT(user_id) DO
    /// UPDATE SET autonomy_level, privacy_mode, updated_at`.
    fn upsert_governance(
        &mut self,
        user_id: &str,
        autonomy_level: &str,
        privacy_mode: &str,
        updated_at: &str,
    ) -> Result<(), OfflineBrainError>;

    /// `INSERT INTO assistant_privacy_audit (id, user_id, event, detail,
    /// created_at) VALUES (?, ?, ?, ?, ?)`.
    fn insert_privacy_audit(&mut self, entry: &PrivacyAuditEntry) -> Result<(), OfflineBrainError>;

    /// `SELECT id, event, detail, created_at FROM assistant_privacy_audit WHERE
    /// user_id = ? ORDER BY created_at DESC LIMIT ?`.
    fn list_privacy_audit(
        &self,
        user_id: &str,
        limit: i64,
    ) -> Result<Vec<PrivacyAuditEntry>, OfflineBrainError>;

    /// `INSERT INTO assistant_durable_checkpoints ... ON CONFLICT(run_id) DO
    /// UPDATE SET step_index, state_json, updated_at` (o `user_id` original
    /// permanece).
    fn upsert_durable_checkpoint(
        &mut self,
        row: &DurableCheckpointRow,
    ) -> Result<(), OfflineBrainError>;

    /// `SELECT run_id, step_index, state_json, updated_at FROM
    /// assistant_durable_checkpoints WHERE run_id = ? AND user_id = ?`.
    fn durable_checkpoint(
        &self,
        run_id: &str,
        user_id: &str,
    ) -> Result<Option<DurableCheckpointRow>, OfflineBrainError>;
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

/// `OfflineBrainEngine` sobre uma implementação de [`OfflineBrainStore`].
///
/// Relógio e ids são injetados (sem estado global); as regras de cache
/// semântico, cortes e formatos são as do Node.
pub struct OfflineBrainEngine<S: OfflineBrainStore> {
    store: S,
    clock: Box<dyn Clock>,
    ids: Box<dyn IdSource>,
}

impl<S: OfflineBrainStore> OfflineBrainEngine<S> {
    /// Cria a engine com relógio e fonte de ids explícitos.
    pub fn new(store: S, clock: Box<dyn Clock>, ids: Box<dyn IdSource>) -> Self {
        Self { store, clock, ids }
    }

    /// Cria a engine com o relógio do sistema e entropia do SO (equivalente ao
    /// `nowIso()`/`crypto.randomUUID()` do Node).
    pub fn with_system_services(store: S) -> Self {
        Self::new(store, Box::new(SystemClock), Box::new(OsIdSource))
    }

    /// Acesso ao store subjacente.
    pub fn store(&self) -> &S {
        &self.store
    }

    /// Acesso mutável ao store subjacente.
    pub fn store_mut(&mut self) -> &mut S {
        &mut self.store
    }

    /// Consome a engine devolvendo o store.
    pub fn into_store(self) -> S {
        self.store
    }

    /// `crypto.randomUUID().slice(0, 12)`: 8 hex + `-` + 3 hex.
    fn uuid_slice_12(&self) -> String {
        let hex = self.ids.random_hex(8);
        match (hex.get(..8), hex.get(8..11)) {
            (Some(head), Some(tail)) => format!("{head}-{tail}"),
            _ => hex,
        }
    }
}

// ---------------------------------------------------------------------------
// Cache semântico
// ---------------------------------------------------------------------------

impl<S: OfflineBrainStore> OfflineBrainEngine<S> {
    /// `storeSemanticCache(userId, question, answer, sourceLabel = 'Cérebro Local')`.
    ///
    /// A chave é [`semantic_cache_id`] (SHA-256 de `${userId}:${question}`,
    /// cortado em 16 hex) e `question_norm` grava `question.trim()`.
    pub fn store_semantic_cache(
        &mut self,
        user_id: &str,
        question: &str,
        answer: &str,
        source_label: Option<&str>,
    ) -> Result<(), OfflineBrainError> {
        let id = semantic_cache_id(user_id, question);
        let label = source_label.unwrap_or(DEFAULT_SEMANTIC_SOURCE_LABEL);
        self.store.upsert_semantic_cache(
            &id,
            user_id,
            js_trim(question),
            answer,
            label,
            &self.clock.now_iso(),
        )
    }

    /// `querySemanticCache(userId, question, threshold = 0.42)`.
    ///
    /// Reusa [`match_semantic_cache`] (igualdade normalizada, sobreposição de
    /// tokens e trigramas/cosseno, melhor acima do limiar).
    pub fn query_semantic_cache(
        &self,
        user_id: &str,
        question: &str,
        threshold: f64,
    ) -> Result<Option<CacheHit>, OfflineBrainError> {
        let rows = self.store.semantic_cache_rows(user_id)?;
        Ok(match_semantic_cache(&rows, question, threshold))
    }

    /// `listSemanticCache(userId)`: 100 mais recentes.
    pub fn list_semantic_cache(
        &self,
        user_id: &str,
    ) -> Result<Vec<SemanticCacheEntry>, OfflineBrainError> {
        self.store.list_semantic_cache(user_id)
    }

    /// `clearSemanticCache(userId)`: apaga e audita `memories_cleared`.
    pub fn clear_semantic_cache(&mut self, user_id: &str) -> Result<u64, OfflineBrainError> {
        let removed = self.store.clear_semantic_cache(user_id)?;
        self.append_privacy_audit(user_id, "memories_cleared", &format!("removidos={removed}"))?;
        Ok(removed)
    }
}

// ---------------------------------------------------------------------------
// Fila offline
// ---------------------------------------------------------------------------

impl<S: OfflineBrainStore> OfflineBrainEngine<S> {
    /// `enqueueOfflineAction(userId, entityType, payload)`.
    pub fn enqueue_offline_action(
        &mut self,
        user_id: &str,
        entity_type: OfflineEntityType,
        payload: &Value,
    ) -> Result<OfflineSyncQueueItem, OfflineBrainError> {
        let payload_json = serde_json::to_string(payload)
            .map_err(|error| OfflineBrainError::Serialization(error.to_string()))?;
        let item = OfflineSyncQueueItem {
            id: format!("oq_{}", self.uuid_slice_12()),
            user_id: user_id.to_owned(),
            entity_type: entity_type.as_str().to_owned(),
            payload_sha256: sha256_hex(payload_json.as_bytes()),
            payload_json,
            status: "pending".to_owned(),
            created_at: self.clock.now_iso(),
            synced_at: None,
        };
        self.store.insert_offline_queue_item(&item)?;
        Ok(item)
    }

    /// `listPendingSync(userId, limit = 100, offset = 0)`.
    pub fn list_pending_sync(
        &self,
        user_id: &str,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<OfflineSyncQueueItem>, OfflineBrainError> {
        // `Math.min(500, Math.max(1, Number(limit) || 100))`.
        let safe_limit = clamp_limit(limit as f64, 500, DEFAULT_OFFLINE_QUEUE_LIMIT);
        let safe_offset = offset.max(0);
        self.store
            .list_pending_sync(user_id, safe_limit, safe_offset)
    }

    /// `markSynced(userId, itemIds)`: total de linhas atualizadas.
    pub fn mark_synced(
        &mut self,
        user_id: &str,
        item_ids: &[String],
    ) -> Result<u64, OfflineBrainError> {
        if item_ids.is_empty() {
            return Ok(0);
        }
        let synced_at = self.clock.now_iso();
        self.store.mark_synced(user_id, item_ids, &synced_at)
    }
}

// ---------------------------------------------------------------------------
// Governança e auditoria de privacidade
// ---------------------------------------------------------------------------

impl<S: OfflineBrainStore> OfflineBrainEngine<S> {
    /// `getGovernancePrefs(userId)`.
    pub fn get_governance_prefs(
        &self,
        user_id: &str,
    ) -> Result<GovernancePrefs, OfflineBrainError> {
        let row = self.store.governance_row(user_id)?;
        let (autonomy, privacy) = match row {
            Some(row) => (row.autonomy_level, row.privacy_mode),
            None => (None, None),
        };
        Ok(GovernancePrefs {
            autonomy_level: autonomy
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| DEFAULT_AUTONOMY_LEVEL.to_owned()),
            privacy_mode: privacy
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| DEFAULT_PRIVACY_MODE.to_owned()),
        })
    }

    /// `setGovernancePrefs(userId, autonomyLevel, privacyMode)` + auditoria.
    pub fn set_governance_prefs(
        &mut self,
        user_id: &str,
        autonomy_level: &str,
        privacy_mode: &str,
    ) -> Result<(), OfflineBrainError> {
        self.store.upsert_governance(
            user_id,
            autonomy_level,
            privacy_mode,
            &self.clock.now_iso(),
        )?;
        self.append_privacy_audit(
            user_id,
            "governance_updated",
            &format!("autonomia={autonomy_level}, privacidade={privacy_mode}"),
        )
    }

    /// `appendPrivacyAudit(userId, event, detail)`: `detail` cortado em 300
    /// unidades UTF-16 e id `aud_` + 12 caracteres de UUID.
    pub fn append_privacy_audit(
        &mut self,
        user_id: &str,
        event: &str,
        detail: &str,
    ) -> Result<(), OfflineBrainError> {
        let entry = PrivacyAuditEntry {
            id: format!("aud_{}", self.uuid_slice_12()),
            user_id: user_id.to_owned(),
            event: event.to_owned(),
            detail: js_slice(detail, 300),
            created_at: self.clock.now_iso(),
        };
        self.store.insert_privacy_audit(&entry)
    }

    /// `listPrivacyAudit(userId, limit = 30)`.
    pub fn list_privacy_audit(
        &self,
        user_id: &str,
        limit: i64,
    ) -> Result<Vec<PrivacyAuditEntry>, OfflineBrainError> {
        self.store.list_privacy_audit(user_id, limit)
    }
}

// ---------------------------------------------------------------------------
// Backup
// ---------------------------------------------------------------------------

impl<S: OfflineBrainStore> OfflineBrainEngine<S> {
    /// `exportBackupSnapshot(userId)`: `{version, exportedAt, memories, sha256}`.
    pub fn export_backup_snapshot(
        &self,
        user_id: &str,
    ) -> Result<BackupSnapshot, OfflineBrainError> {
        let memories = self.store.list_semantic_cache(user_id)?;
        let body_json = serde_json::to_string(&memories)
            .map_err(|error| OfflineBrainError::Serialization(error.to_string()))?;
        Ok(BackupSnapshot {
            version: BACKUP_SNAPSHOT_VERSION,
            exported_at: self.clock.now_iso(),
            sha256: sha256_hex(body_json.as_bytes()),
            memories,
        })
    }

    /// `restoreBackupSnapshot(userId, snapshot)`.
    ///
    /// Confere o SHA-256 de `JSON.stringify(snapshot.memories || [])` e
    /// regrava cada memória com `source_label || 'Backup Restaurado'`,
    /// auditando `backup_restored` com `itens=N`.
    pub fn restore_backup_snapshot(
        &mut self,
        user_id: &str,
        snapshot: &Value,
    ) -> Result<RestoreBackupResult, OfflineBrainError> {
        let memories = match snapshot.get("memories") {
            Some(value) if js_truthy(value) => value.clone(),
            _ => Value::Array(Vec::new()),
        };
        let body_json = serde_json::to_string(&memories)
            .map_err(|error| OfflineBrainError::Serialization(error.to_string()))?;
        let computed = sha256_hex(body_json.as_bytes());
        let matches = matches!(snapshot.get("sha256"), Some(Value::String(expected)) if expected == &computed);
        if !matches {
            return Ok(RestoreBackupResult {
                ok: false,
                restored_count: 0,
                reason: Some(BACKUP_SHA_MISMATCH_REASON.to_owned()),
            });
        }

        let Value::Array(items) = memories else {
            // `for...of` sobre não iterável lança no Node (500).
            return Err(OfflineBrainError::InvalidBackup(
                "`memories` não é uma lista.".to_owned(),
            ));
        };
        let mut restored_count = 0_u64;
        for item in &items {
            let Some(object) = item.as_object() else {
                return Err(OfflineBrainError::InvalidBackup(
                    "item de memória não é um objeto.".to_owned(),
                ));
            };
            let question = match object.get("question_norm") {
                Some(Value::String(text)) => text.clone(),
                _ => {
                    return Err(OfflineBrainError::InvalidBackup(
                        "item sem `question_norm` textual.".to_owned(),
                    ))
                }
            };
            let answer = match object.get("answer") {
                Some(Value::String(text)) => text.clone(),
                _ => {
                    return Err(OfflineBrainError::InvalidBackup(
                        "item sem `answer` textual.".to_owned(),
                    ))
                }
            };
            let source_label = match object.get("source_label") {
                Some(value) if js_truthy(value) => js_string(value),
                _ => RESTORED_SEMANTIC_SOURCE_LABEL.to_owned(),
            };
            self.store_semantic_cache(user_id, &question, &answer, Some(source_label.as_str()))?;
            restored_count += 1;
        }
        self.append_privacy_audit(
            user_id,
            "backup_restored",
            &format!("itens={restored_count}"),
        )?;
        Ok(RestoreBackupResult {
            ok: true,
            restored_count,
            reason: None,
        })
    }
}

// ---------------------------------------------------------------------------
// Checkpoints duráveis
// ---------------------------------------------------------------------------

impl<S: OfflineBrainStore> OfflineBrainEngine<S> {
    /// `saveDurableCheckpoint(runId, userId, stepIndex, state)`.
    pub fn save_durable_checkpoint(
        &mut self,
        run_id: &str,
        user_id: &str,
        step_index: i64,
        state: &Value,
    ) -> Result<(), OfflineBrainError> {
        let row = DurableCheckpointRow {
            run_id: run_id.to_owned(),
            user_id: user_id.to_owned(),
            step_index,
            state_json: serde_json::to_string(state)
                .map_err(|error| OfflineBrainError::Serialization(error.to_string()))?,
            updated_at: self.clock.now_iso(),
        };
        self.store.upsert_durable_checkpoint(&row)
    }

    /// `getDurableCheckpoint(runId, userId)`: `{runId, stepIndex, state, updatedAt}`.
    pub fn get_durable_checkpoint(
        &self,
        run_id: &str,
        user_id: &str,
    ) -> Result<Option<DurableCheckpointState>, OfflineBrainError> {
        let Some(row) = self.store.durable_checkpoint(run_id, user_id)? else {
            return Ok(None);
        };
        let state = serde_json::from_str::<Value>(&row.state_json)
            .map_err(|error| OfflineBrainError::InvalidCheckpointState(error.to_string()))?;
        Ok(Some(DurableCheckpointState {
            run_id: row.run_id,
            step_index: row.step_index,
            state,
            updated_at: row.updated_at,
        }))
    }
}

// ---------------------------------------------------------------------------
// Dublê em memória
// ---------------------------------------------------------------------------

/// Registro interno da cache (a listagem pública omite `user_id`).
#[derive(Debug, Clone)]
struct CacheRecord {
    id: String,
    user_id: String,
    question_norm: String,
    answer: String,
    source_label: String,
    updated_at: String,
}

/// Dublê em memória de [`OfflineBrainStore`] para testes.
///
/// Reproduz o essencial do SQLite do Node: upsert por chave, filtros por dono,
/// `ORDER BY` das listagens, `LIMIT/OFFSET` da fila e o `UPDATE` sem filtro de
/// status do `markSynced`.
#[derive(Debug, Default)]
pub struct InMemoryOfflineBrainStore {
    cache: Vec<CacheRecord>,
    queue: Vec<OfflineSyncQueueItem>,
    governance: HashMap<String, GovernanceRow>,
    audit: Vec<PrivacyAuditEntry>,
    checkpoints: HashMap<String, DurableCheckpointRow>,
}

impl InMemoryOfflineBrainStore {
    /// Dublê vazio.
    pub fn new() -> Self {
        Self::default()
    }
}

impl OfflineBrainStore for InMemoryOfflineBrainStore {
    fn upsert_semantic_cache(
        &mut self,
        id: &str,
        user_id: &str,
        question_norm: &str,
        answer: &str,
        source_label: &str,
        updated_at: &str,
    ) -> Result<(), OfflineBrainError> {
        if let Some(record) = self.cache.iter_mut().find(|record| record.id == id) {
            // ON CONFLICT: question_norm e user_id originais permanecem.
            record.answer = answer.to_owned();
            record.source_label = source_label.to_owned();
            record.updated_at = updated_at.to_owned();
        } else {
            self.cache.push(CacheRecord {
                id: id.to_owned(),
                user_id: user_id.to_owned(),
                question_norm: question_norm.to_owned(),
                answer: answer.to_owned(),
                source_label: source_label.to_owned(),
                updated_at: updated_at.to_owned(),
            });
        }
        Ok(())
    }

    fn semantic_cache_rows(&self, user_id: &str) -> Result<Vec<CacheRow>, OfflineBrainError> {
        Ok(self
            .cache
            .iter()
            .filter(|record| record.user_id == user_id)
            .map(|record| CacheRow {
                question_norm: record.question_norm.clone(),
                answer: record.answer.clone(),
                source_label: record.source_label.clone(),
            })
            .collect())
    }

    fn list_semantic_cache(
        &self,
        user_id: &str,
    ) -> Result<Vec<SemanticCacheEntry>, OfflineBrainError> {
        let mut rows: Vec<&CacheRecord> = self
            .cache
            .iter()
            .filter(|record| record.user_id == user_id)
            .collect();
        // Ordenação estável: empate preserva a ordem de inserção (rowid).
        rows.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        Ok(rows
            .into_iter()
            .take(MAX_LISTED_MEMORIES as usize)
            .map(|record| SemanticCacheEntry {
                id: record.id.clone(),
                question_norm: record.question_norm.clone(),
                answer: record.answer.clone(),
                source_label: record.source_label.clone(),
                updated_at: record.updated_at.clone(),
            })
            .collect())
    }

    fn clear_semantic_cache(&mut self, user_id: &str) -> Result<u64, OfflineBrainError> {
        let before = self.cache.len();
        self.cache.retain(|record| record.user_id != user_id);
        Ok((before - self.cache.len()) as u64)
    }

    fn insert_offline_queue_item(
        &mut self,
        item: &OfflineSyncQueueItem,
    ) -> Result<(), OfflineBrainError> {
        self.queue.push(item.clone());
        Ok(())
    }

    fn list_pending_sync(
        &self,
        user_id: &str,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<OfflineSyncQueueItem>, OfflineBrainError> {
        let mut rows: Vec<&OfflineSyncQueueItem> = self
            .queue
            .iter()
            .filter(|item| item.user_id == user_id && item.status == "pending")
            .collect();
        rows.sort_by(|a, b| a.created_at.cmp(&b.created_at));
        Ok(rows
            .into_iter()
            .skip(offset.max(0) as usize)
            .take(limit.max(0) as usize)
            .cloned()
            .collect())
    }

    fn mark_synced(
        &mut self,
        user_id: &str,
        item_ids: &[String],
        synced_at: &str,
    ) -> Result<u64, OfflineBrainError> {
        let mut updated = 0_u64;
        for id in item_ids {
            for item in self
                .queue
                .iter_mut()
                .filter(|item| &item.id == id && item.user_id == user_id)
            {
                item.status = "synced".to_owned();
                item.synced_at = Some(synced_at.to_owned());
                updated += 1;
            }
        }
        Ok(updated)
    }

    fn governance_row(&self, user_id: &str) -> Result<Option<GovernanceRow>, OfflineBrainError> {
        Ok(self.governance.get(user_id).cloned())
    }

    fn upsert_governance(
        &mut self,
        user_id: &str,
        autonomy_level: &str,
        privacy_mode: &str,
        _updated_at: &str,
    ) -> Result<(), OfflineBrainError> {
        self.governance.insert(
            user_id.to_owned(),
            GovernanceRow {
                autonomy_level: Some(autonomy_level.to_owned()),
                privacy_mode: Some(privacy_mode.to_owned()),
            },
        );
        Ok(())
    }

    fn insert_privacy_audit(&mut self, entry: &PrivacyAuditEntry) -> Result<(), OfflineBrainError> {
        self.audit.push(entry.clone());
        Ok(())
    }

    fn list_privacy_audit(
        &self,
        user_id: &str,
        limit: i64,
    ) -> Result<Vec<PrivacyAuditEntry>, OfflineBrainError> {
        let mut rows: Vec<&PrivacyAuditEntry> = self
            .audit
            .iter()
            .filter(|entry| entry.user_id == user_id)
            .collect();
        rows.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        let take = if limit < 0 {
            usize::MAX
        } else {
            limit as usize
        };
        Ok(rows.into_iter().take(take).cloned().collect())
    }

    fn upsert_durable_checkpoint(
        &mut self,
        row: &DurableCheckpointRow,
    ) -> Result<(), OfflineBrainError> {
        match self.checkpoints.get_mut(&row.run_id) {
            Some(existing) => {
                // ON CONFLICT: user_id original permanece.
                existing.step_index = row.step_index;
                existing.state_json = row.state_json.clone();
                existing.updated_at = row.updated_at.clone();
            }
            None => {
                self.checkpoints.insert(row.run_id.clone(), row.clone());
            }
        }
        Ok(())
    }

    fn durable_checkpoint(
        &self,
        run_id: &str,
        user_id: &str,
    ) -> Result<Option<DurableCheckpointRow>, OfflineBrainError> {
        Ok(self
            .checkpoints
            .get(run_id)
            .filter(|row| row.user_id == user_id)
            .cloned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control_plane::clock::{FixedClock, SequentialIdSource};
    use serde_json::json;

    /// `2026-01-02T03:04:05.000Z`.
    const NOW_MS: i64 = 1_767_323_045_000;

    fn test_engine() -> OfflineBrainEngine<InMemoryOfflineBrainStore> {
        OfflineBrainEngine::new(
            InMemoryOfflineBrainStore::new(),
            Box::new(FixedClock::new(NOW_MS)),
            Box::new(SequentialIdSource::new(0)),
        )
    }

    // ------------------------------------------------------------- PII

    #[test]
    fn redige_cpf_email_segredo_e_telefone_como_o_node() {
        // Saídas conferidas rodando a função original no Node.
        let cases = [
            ("meu cpf e 123.456.789-09", "meu cpf e [CPF_OCULTO]"),
            (
                "cpf sem pontuacao 12345678909",
                "cpf sem pontuacao [CPF_OCULTO]",
            ),
            ("email joao.silva@exemplo.com.br", "email [EMAIL_OCULTO]"),
            // O `\b` antes de `(` não casa: o parêntese sobra, como no Node.
            ("fone (11) 98765-4321", "fone ([TELEFONE_OCULTO]"),
            ("fone +55 11 98765-4321", "fone +[TELEFONE_OCULTO]"),
            ("chave sk-abcdefghijklmno123", "chave [TOKEN_OCULTO]"),
            ("token ghp_abcdefghijklmnop", "token [TOKEN_OCULTO]"),
            ("google AIzaSyA1234567890abcdefg", "google [TOKEN_OCULTO]"),
            ("header Bearer abcdefghijklmnop", "header [TOKEN_OCULTO]"),
            ("sem pii aqui", "sem pii aqui"),
            ("", ""),
        ];
        for (input, expected) in cases {
            assert_eq!(
                redact_sensitive_pii_for_cloud(input),
                expected,
                "entrada: {input:?}"
            );
        }
    }

    #[test]
    fn cnpj_e_cartao_passam_intactos_como_no_node() {
        // Os quatro padrões do Node não cobrem CNPJ nem cartão: nada é trocado.
        for input in [
            "cnpj 12.345.678/0001-90",
            "cnpj 12345678000190",
            "cartao 4111 1111 1111 1111",
            "cartao 4111111111111111",
        ] {
            assert_eq!(redact_sensitive_pii_for_cloud(input), input);
        }
        // Telefone de 11 dígitos é capturado antes pelo padrão de CPF.
        assert_eq!(
            redact_sensitive_pii_for_cloud("fone 11987654321"),
            "fone [CPF_OCULTO]"
        );
    }

    // -------------------------------------------------- roteamento

    #[test]
    fn roteia_intencao_por_similaridade_como_o_node() {
        // Valores de `Number(sim.toFixed(4))` conferidos no Node.
        let cases = [
            ("como esta o clima hoje", Some(("clima", 0.6055))),
            ("qual a previsao do tempo", Some(("clima", 0.5798))),
            ("cotacao do dolar", Some(("economia", 0.6379))),
            ("quais as noticias de hoje", Some(("noticias", 0.7833))),
            ("iniciar pomodoro de 25 minutos", Some(("pomodoro", 0.648))),
            ("meu windows update travou", Some(("sistema_ti", 0.381))),
            ("clima", Some(("clima", 0.2887))),
            ("qual a capital da franca", None),
            ("", None),
        ];
        for (query, expected) in cases {
            let result =
                route_offline_intent_by_similarity(query, DEFAULT_OFFLINE_INTENT_THRESHOLD);
            match expected {
                Some((intent, similarity)) => {
                    let matched = result.unwrap_or_else(|| panic!("sem rota para {query:?}"));
                    assert_eq!(matched.intent, intent, "consulta: {query:?}");
                    assert_eq!(matched.similarity, similarity, "consulta: {query:?}");
                }
                None => assert_eq!(result, None, "consulta: {query:?}"),
            }
        }
    }

    #[test]
    fn roteamento_normaliza_caixa_e_respeita_limiar() {
        // `toLowerCase` na normalização dos trigramas.
        assert_eq!(
            route_offline_intent_by_similarity("CLIMA HOJE", DEFAULT_OFFLINE_INTENT_THRESHOLD),
            route_offline_intent_by_similarity("clima hoje", DEFAULT_OFFLINE_INTENT_THRESHOLD)
        );
        assert_eq!(
            route_offline_intent_by_similarity("CLIMA HOJE", 0.25)
                .map(|matched| matched.similarity),
            Some(0.4082)
        );
        // Acima do limiar padrão, abaixo de 0.9.
        assert!(route_offline_intent_by_similarity("como esta o clima hoje", 0.25).is_some());
        assert!(route_offline_intent_by_similarity("como esta o clima hoje", 0.9).is_none());
    }

    #[test]
    fn alivia_carga_quando_ram_ou_cpu_estao_altos() {
        assert_eq!(
            evaluate_feature_shedding(0.5, 10.0),
            FeatureSheddingDecision {
                shed_background_indexing: false,
                prefer_local_fast: false,
                reason_pt: None,
            }
        );
        let ram = evaluate_feature_shedding(0.85, 0.0);
        assert!(ram.shed_background_indexing && ram.prefer_local_fast);
        assert!(ram
            .reason_pt
            .unwrap()
            .contains("indexação em segundo plano"));
        let cpu = evaluate_feature_shedding(0.1, 90.0);
        assert!(cpu.shed_background_indexing && cpu.prefer_local_fast);
        assert!(!evaluate_feature_shedding(0.84, 89.9).shed_background_indexing);
    }

    // ------------------------------------------------- cache semântico

    #[test]
    fn cache_semantica_acerta_erra_e_isola_por_dono() {
        let mut engine = test_engine();

        // Miss com cache vazia.
        assert!(engine
            .query_semantic_cache("ana", "qual a selic", DEFAULT_SEMANTIC_CACHE_THRESHOLD)
            .unwrap()
            .is_none());

        engine
            .store_semantic_cache("ana", "Qual a SELIC?", "15% ao ano", None)
            .unwrap();
        // Igualdade normalizada (caixa/pontuação/espaços) vale 1.0.
        let hit = engine
            .query_semantic_cache("ana", "qual a selic", DEFAULT_SEMANTIC_CACHE_THRESHOLD)
            .unwrap()
            .unwrap();
        assert_eq!(hit.similarity, 1.0);
        assert_eq!(hit.answer, "15% ao ano");
        assert_eq!(hit.source_label, DEFAULT_SEMANTIC_SOURCE_LABEL);

        // Miss: pergunta sem conteúdo em comum.
        assert!(engine
            .query_semantic_cache("ana", "previsao do tempo", DEFAULT_SEMANTIC_CACHE_THRESHOLD)
            .unwrap()
            .is_none());
        // Miss: outro dono não enxerga a cache.
        assert!(engine
            .query_semantic_cache("bia", "qual a selic", DEFAULT_SEMANTIC_CACHE_THRESHOLD)
            .unwrap()
            .is_none());

        // Upsert não duplica: atualiza resposta e rótulo, mantém a pergunta.
        engine
            .store_semantic_cache("ana", "Qual a SELIC?", "16% ao ano", Some("BCB"))
            .unwrap();
        let listed = engine.list_semantic_cache("ana").unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].question_norm, "Qual a SELIC?");
        assert_eq!(listed[0].answer, "16% ao ano");
        assert_eq!(listed[0].source_label, "BCB");
        assert_eq!(listed[0].id, semantic_cache_id("ana", "Qual a SELIC?"));

        // Limpeza conta as linhas e audita.
        assert_eq!(engine.clear_semantic_cache("ana").unwrap(), 1);
        assert!(engine.list_semantic_cache("ana").unwrap().is_empty());
        let audit = engine.list_privacy_audit("ana", 30).unwrap();
        assert_eq!(audit[0].event, "memories_cleared");
        assert_eq!(audit[0].detail, "removidos=1");
    }

    #[test]
    fn limiar_alto_recusa_aproximacao() {
        let mut engine = test_engine();
        engine
            .store_semantic_cache("ana", "taxa selic meta", "15%", None)
            .unwrap();
        assert!(engine
            .query_semantic_cache("ana", "selic meta", DEFAULT_SEMANTIC_CACHE_THRESHOLD)
            .unwrap()
            .is_some());
        assert!(engine
            .query_semantic_cache("ana", "selic meta", 0.99)
            .unwrap()
            .is_none());
    }

    // ------------------------------------------------- fila offline

    #[test]
    fn fila_offline_enfileira_lista_e_sincroniza() {
        let mut engine = test_engine();
        let item = engine
            .enqueue_offline_action(
                "ana",
                OfflineEntityType::Nota,
                &json!({"titulo":"rascunho","n":2}),
            )
            .unwrap();
        assert!(item.id.starts_with("oq_"));
        assert_eq!(item.id.len(), "oq_".len() + 12);
        assert_eq!(item.entity_type, "nota");
        // JSON.stringify preserva a ordem das chaves.
        assert_eq!(item.payload_json, "{\"titulo\":\"rascunho\",\"n\":2}");
        assert_eq!(
            item.payload_sha256,
            sha256_hex(item.payload_json.as_bytes())
        );
        assert_eq!(item.status, "pending");
        assert_eq!(item.synced_at, None);
        assert_eq!(item.created_at, "2026-01-02T03:04:05.000Z");

        assert_eq!(engine.list_pending_sync("ana", 100, 0).unwrap().len(), 1);
        assert!(engine.list_pending_sync("bia", 100, 0).unwrap().is_empty());
        // `0` cai no default 100; offset negativo vira 0.
        assert_eq!(engine.list_pending_sync("ana", 0, -5).unwrap().len(), 1);

        let ids = vec![item.id.clone(), "oq_inexistente".to_owned()];
        assert_eq!(engine.mark_synced("ana", &ids).unwrap(), 1);
        assert!(engine.list_pending_sync("ana", 100, 0).unwrap().is_empty());
        // O UPDATE do Node não filtra status: re-sincronizar conta de novo.
        assert_eq!(engine.mark_synced("ana", &ids).unwrap(), 1);
        // Outro dono não altera a fila de ana.
        assert_eq!(engine.mark_synced("bia", &ids).unwrap(), 0);
        // Lista vazia não toca no banco.
        assert_eq!(engine.mark_synced("ana", &[]).unwrap(), 0);
    }

    // -------------------------------------- governança e auditoria

    #[test]
    fn governanca_usa_defaults_e_audita_a_mudanca() {
        let mut engine = test_engine();
        assert_eq!(
            engine.get_governance_prefs("ana").unwrap(),
            GovernancePrefs {
                autonomy_level: "semi_autonomous".to_owned(),
                privacy_mode: "hybrid_redacted".to_owned(),
            }
        );

        engine
            .set_governance_prefs("ana", "assisted", "air_gapped")
            .unwrap();
        let prefs = engine.get_governance_prefs("ana").unwrap();
        assert_eq!(prefs.autonomy_level, "assisted");
        assert_eq!(prefs.privacy_mode, "air_gapped");
        assert_eq!(
            serde_json::to_value(&prefs).unwrap(),
            json!({"autonomyLevel":"assisted","privacyMode":"air_gapped"})
        );

        let audit = engine.list_privacy_audit("ana", 30).unwrap();
        assert_eq!(audit.len(), 1);
        assert_eq!(audit[0].event, "governance_updated");
        assert_eq!(
            audit[0].detail,
            "autonomia=assisted, privacidade=air_gapped"
        );
        assert!(audit[0].id.starts_with("aud_"));
        // `user_id` existe na linha mas não sai no JSON da listagem.
        assert_eq!(audit[0].user_id, "ana");
        assert_eq!(
            serde_json::to_value(&audit[0]).unwrap(),
            json!({
                "id": audit[0].id,
                "event": "governance_updated",
                "detail": "autonomia=assisted, privacidade=air_gapped",
                "created_at": "2026-01-02T03:04:05.000Z",
            })
        );

        // Limite da listagem.
        engine.append_privacy_audit("ana", "outro", "x").unwrap();
        assert_eq!(engine.list_privacy_audit("ana", 1).unwrap().len(), 1);
        assert_eq!(engine.list_privacy_audit("ana", 30).unwrap().len(), 2);
    }

    #[test]
    fn auditoria_corta_detalhe_em_300_unidades_utf16() {
        let mut engine = test_engine();
        engine
            .append_privacy_audit("ana", "evento", &"x".repeat(400))
            .unwrap();
        let audit = engine.list_privacy_audit("ana", 30).unwrap();
        assert_eq!(audit[0].detail.chars().count(), 300);
        assert_eq!(audit[0].detail, "x".repeat(300));
    }

    // ------------------------------------------------- backup

    #[test]
    fn backup_exporta_valida_sha_e_restaura() {
        let mut engine = test_engine();
        engine
            .store_semantic_cache("ana", "qual a selic", "15% ao ano", Some("BCB"))
            .unwrap();
        engine
            .store_semantic_cache("ana", "quem descobriu o brasil", "Cabral", None)
            .unwrap();

        let backup = engine.export_backup_snapshot("ana").unwrap();
        assert_eq!(backup.version, 1);
        assert_eq!(backup.exported_at, "2026-01-02T03:04:05.000Z");
        assert_eq!(backup.memories.len(), 2);
        assert_eq!(backup.sha256.len(), 64);
        // O hash cobre o JSON das memórias, na ordem exportada.
        assert_eq!(
            backup.sha256,
            sha256_hex(serde_json::to_string(&backup.memories).unwrap().as_bytes())
        );

        // SHA divergente: nada é restaurado e o motivo é o do Node.
        let mut tampered = serde_json::to_value(&backup).unwrap();
        tampered["sha256"] = json!("00");
        let result = engine.restore_backup_snapshot("bia", &tampered).unwrap();
        assert!(!result.ok);
        assert_eq!(result.restored_count, 0);
        assert_eq!(result.reason.as_deref(), Some(BACKUP_SHA_MISMATCH_REASON));
        assert!(engine.list_semantic_cache("bia").unwrap().is_empty());

        // Snapshot íntegro restaura para outro dono preservando os rótulos.
        let snapshot = serde_json::to_value(&backup).unwrap();
        let result = engine.restore_backup_snapshot("bia", &snapshot).unwrap();
        assert!(result.ok);
        assert_eq!(result.restored_count, 2);
        assert_eq!(result.reason, None);
        let restored = engine.list_semantic_cache("bia").unwrap();
        assert_eq!(restored.len(), 2);
        assert!(restored.iter().any(|entry| entry.source_label == "BCB"));
        assert!(restored
            .iter()
            .any(|entry| entry.source_label == DEFAULT_SEMANTIC_SOURCE_LABEL));
        let audit = engine.list_privacy_audit("bia", 30).unwrap();
        assert_eq!(audit[0].event, "backup_restored");
        assert_eq!(audit[0].detail, "itens=2");
    }

    #[test]
    fn backup_sem_rotulo_usa_backup_restaurado_e_payload_invalido_falha() {
        let mut engine = test_engine();
        let memories = json!([{"question_norm":"pergunta","answer":"resposta"}]);
        let snapshot = json!({
            "memories": memories,
            "sha256": sha256_hex(serde_json::to_string(&memories).unwrap().as_bytes()),
        });
        let result = engine.restore_backup_snapshot("ana", &snapshot).unwrap();
        assert!(result.ok);
        assert_eq!(result.restored_count, 1);
        let restored = engine.list_semantic_cache("ana").unwrap();
        assert_eq!(restored[0].source_label, RESTORED_SEMANTIC_SOURCE_LABEL);

        // `memories` não iterável: o Node lança (500); aqui é erro declarado.
        let invalid = json!({
            "memories": 42,
            "sha256": sha256_hex(b"42"),
        });
        assert!(matches!(
            engine.restore_backup_snapshot("ana", &invalid),
            Err(OfflineBrainError::InvalidBackup(_))
        ));

        // Item sem campos textuais também é erro.
        let bad_item = json!([42]);
        let bad_snapshot = json!({
            "memories": bad_item,
            "sha256": sha256_hex(serde_json::to_string(&bad_item).unwrap().as_bytes()),
        });
        assert!(matches!(
            engine.restore_backup_snapshot("ana", &bad_snapshot),
            Err(OfflineBrainError::InvalidBackup(_))
        ));
    }

    // -------------------------------------------- checkpoints duráveis

    #[test]
    fn checkpoint_conflita_preserva_o_dono_original() {
        let mut engine = test_engine();
        engine
            .save_durable_checkpoint("run-1", "ana", 3, &json!({"passo":"x"}))
            .unwrap();
        let state = engine
            .get_durable_checkpoint("run-1", "ana")
            .unwrap()
            .unwrap();
        assert_eq!(state.step_index, 3);
        assert_eq!(state.state, json!({"passo":"x"}));
        assert_eq!(state.updated_at, "2026-01-02T03:04:05.000Z");
        assert_eq!(
            serde_json::to_value(&state).unwrap(),
            json!({
                "runId": "run-1",
                "stepIndex": 3,
                "state": {"passo":"x"},
                "updatedAt": "2026-01-02T03:04:05.000Z",
            })
        );
        // Outro dono não lê o checkpoint.
        assert!(engine
            .get_durable_checkpoint("run-1", "bia")
            .unwrap()
            .is_none());

        // ON CONFLICT atualiza estado/passo mas NÃO troca o user_id.
        engine
            .save_durable_checkpoint("run-1", "bia", 9, &json!({"passo":"y"}))
            .unwrap();
        assert!(engine
            .get_durable_checkpoint("run-1", "bia")
            .unwrap()
            .is_none());
        let state = engine
            .get_durable_checkpoint("run-1", "ana")
            .unwrap()
            .unwrap();
        assert_eq!(state.step_index, 9);
        assert_eq!(state.state, json!({"passo":"y"}));
    }
}
