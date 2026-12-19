//! Domínio `agents` (server/routes/agentsRouter.ts) — Lote N da Fase 4.
//!
//! ## Enumeração das 32 rotas
//!
//! | # | Rota | Auth | Estado / banco | Situação |
//! |---|---|---|---|---|
//! | 1 | `GET /agents` | sessão | `agents_list` + provisão de pacotes + semeadura | adiada (provisão/semeadura escrevem) |
//! | 2 | `GET /agents/cores` | sessão | `agent_cores` + provisão + semeadura | adiada (idem) |
//! | 3 | `GET /agents/:role/core` | sessão | `agent_cores` (semeia se ausente) | adiada (escrita incidental) |
//! | 4 | `PUT /agents/:role/core` | sessão | `agent_cores` + `agent_routes` + `agents_list` + disco | adiada (multi-namespace + disco) |
//! | 5 | `POST /agents` | sessão | `agents_list` + `skills_list` + `agent_versions` | adiada (multi-namespace) |
//! | 6 | `GET /agents/:role` | sessão | `agents_list` | **migrada** (header interno) |
//! | 7 | `PUT /agents/:role/config` | sessão | `agents_list` + `agent_versions` + rotas + core | adiada (multi-namespace) |
//! | 8 | `PUT /agents/:role/skills` | sessão | `agents_list` + `skills_list` + versões | adiada (multi-namespace) |
//! | 9 | `DELETE /agents/:role` | sessão | `agents_list` + `agent_versions` + `skills_list` | adiada (multi-namespace) |
//! | 10 | `GET /agents/:role/versions` | sessão | `agent_versions` | **migrada** (header interno) |
//! | 11 | `POST /agents/:role/rollback` | sessão | `agents_list` + `agent_versions` | adiada (multi-namespace) |
//! | 12 | `GET /agent-routes` | sessão | `agent_routes` (por dono) | **migrada** (header interno) |
//! | 13 | `PUT /agent-routes/:role` | sessão | `agent_routes` (por dono) | **migrada sob flag** |
//! | 14 | `DELETE /agent-routes/:role` | sessão | `agent_routes` (por dono) | **migrada sob flag** |
//! | 15 | `GET /agents/:role/memories` | sessão | `agent_memories` (por dono) | **migrada** (header interno) |
//! | 16 | `POST /agents/:role/memories` | sessão | `agent_memories` (por dono) | **migrada sob flag** |
//! | 17 | `DELETE /agents/:role/memories/:memoryId` | sessão | `agent_memories` (por dono) | **migrada sob flag** |
//! | 18 | `GET /agents/:role/package` | sessão | `agent_cores` + `agent_references` + blueprint (semeia) | adiada (semeadura/blueprint) |
//! | 19 | `PUT /agents/:role/package` | sessão | `agent_cores` + `agent_references` + disco | adiada (disco + blueprint + cota) |
//! | 20 | `POST /agents/:role/package/restore` | sessão | idem 19 | adiada (idem) |
//! | 21 | `GET /agents/:role/references` | sessão | `agent_references` | **migrada** (SQLite read-only) |
//! | 22 | `GET /agents/:role/references/:referencePath` | sessão | `agent_references` | **migrada** (SQLite read-only) |
//! | 23 | `PUT /agents/:role/references/:referencePath` | sessão | `agent_references` + arquivos do workspace + auditoria | adiada (disco + auditoria) |
//! | 24 | `DELETE /agents/:role/references/:referencePath` | sessão | idem 23 | adiada (idem) |
//! | 25 | `GET /agents/:role/package/export` | sessão | `agent_cores` + `agent_references` → ZIP | adiada (binário) |
//! | 26 | `POST /agents/:role/package/import` | sessão | ZIP + núcleo + referências | adiada (binário) |
//! | 27 | `POST /agents/:role/playground` | sessão | IA + histórico | adiada (IA) |
//! | 28 | `POST /agents/:role/task` | sessão | IA + histórico + `app_tasks` | adiada (IA) |
//! | 29 | `POST /agents/:role/stream` | sessão | IA + SSE + histórico | adiada (IA/streaming) |
//! | 30 | `POST /agents/apply-model-recommendations` | sessão | `agents_list` | **migrada sob flag** |
//! | 31 | `GET /agents/:role/history` | sessão | `agent_conversation_history` (por dono) | **migrada** (SQLite read-only) |
//! | 32 | `GET /tools` | sessão | constante `capabilityManifest()` | **migrada** (estática) |
//!
//! ## Escopo por dono
//!
//! O catálogo de agentes é compartilhado; memórias, histórico e rotas são do
//! dono (`normalizeOwnerUserId(session.username)`). O Rust reproduz
//! `agentOwnerScope.ts`: chave composta `owner\0role` e entradas legadas (só
//! papel) atribuídas ao admin local, de forma idempotente.
//!
//! ## Escritas
//!
//! Só as 4 rotas cujo efeito persistido é um único namespace de
//! `app_state_snapshots` (`agent_memories`, `agent_routes`, `agents_list`).
//! Referências e pacotes ficam no Node porque `agentPackagesRepo` também
//! grava arquivos do workspace e `audit_logs`; agentes CRUD mexem em três
//! namespaces e na memória viva do processo.

use std::collections::HashMap;
use std::path::Path;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value};

use crate::workflows::{fold_diacritics, js_slice};
use crate::write_support::ImmediateTx;
use crate::StorageError;

/// Namespace de `Array.from(serverState.agentMemories.entries())`.
pub const AGENT_MEMORIES_NAMESPACE: &str = "agent_memories";
/// Namespace das rotas de modelo por dono.
pub const AGENT_ROUTES_NAMESPACE: &str = "agent_routes";
/// Namespace do histórico de versões por papel.
pub const AGENT_VERSIONS_NAMESPACE: &str = "agent_versions";

/// Usuário dono dos registros legados (sem escopo).
pub const LEGACY_OWNER_USER_ID: &str = "admin";
/// Separador NUL da chave composta de memórias (papéis são slugs).
pub const AGENT_MEMORY_KEY_SEPARATOR: char = '\u{0}';
/// `MAX_REFERENCE_BYTES` de `skillPackage.ts` (256 KB).
pub const MAX_REFERENCE_BYTES: i64 = 256 * 1024;
/// `MAX_REFERENCES_PER_AGENT` de `skillPackage.ts`.
pub const MAX_REFERENCES_PER_AGENT: i64 = 20;
/// Limite de mensagens de `listAgentHistoryMessages`.
pub const AGENT_HISTORY_LIMIT: i64 = 200;

/// `normalizeOwnerUserId`: trim e admin local como dono do legado.
pub fn normalize_owner_user_id(value: &str) -> String {
    let clean = value.trim();
    if clean.is_empty() {
        LEGACY_OWNER_USER_ID.to_owned()
    } else {
        clean.to_owned()
    }
}

/// Chave composta `owner\0role` do mapa de memórias.
pub fn agent_memory_key(owner_user_id: &str, agent_role: &str) -> String {
    format!(
        "{}{}{}",
        normalize_owner_user_id(owner_user_id),
        AGENT_MEMORY_KEY_SEPARATOR,
        agent_role.trim()
    )
}

/// Separa a chave composta; `None` quando não há dono/papel.
pub fn split_agent_memory_key(key: &str) -> Option<(String, String)> {
    let index = key.find(AGENT_MEMORY_KEY_SEPARATOR)?;
    if index == 0 {
        return None;
    }
    let owner = key[..index].trim();
    let role = key[index + AGENT_MEMORY_KEY_SEPARATOR.len_utf8()..].trim();
    if owner.is_empty() || role.is_empty() {
        return None;
    }
    Some((owner.to_owned(), role.to_owned()))
}

/// `normalizePersistedAgentMemoryEntries`: legado só de papel vira admin,
/// duplicatas mantêm a primeira posição e o último valor (semântica de Map).
pub fn normalize_persisted_agent_memory_entries(entries: &[Value]) -> Vec<(String, Value)> {
    let mut out: Vec<(String, Value)> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    for entry in entries {
        let Some(pair) = entry.as_array() else {
            continue;
        };
        if pair.len() < 2 || !pair[1].is_array() {
            continue;
        }
        let raw_key = match &pair[0] {
            Value::String(key) => key.trim().to_owned(),
            _ => continue,
        };
        if raw_key.is_empty() {
            continue;
        }
        let scoped = if split_agent_memory_key(&raw_key).is_some() {
            raw_key
        } else {
            agent_memory_key(LEGACY_OWNER_USER_ID, &raw_key)
        };
        match index.get(&scoped) {
            Some(position) => out[*position].1 = pair[1].clone(),
            None => {
                index.insert(scoped.clone(), out.len());
                out.push((scoped, pair[1].clone()));
            }
        }
    }
    out
}

/// `normalizeAgentRoleSlug`: minúsculas, NFD sem acentos, não-alfanumérico
/// vira `_`, tira `_` das pontas e corta em 64 unidades UTF-16.
pub fn normalize_agent_role_slug(raw: &str) -> String {
    let lowered = raw.trim().to_lowercase();
    let folded = fold_diacritics(&lowered);
    let mut slug = String::with_capacity(folded.len());
    let mut in_invalid_run = false;
    for character in folded.chars() {
        if character.is_ascii_alphanumeric() || character == '_' || character == '-' {
            slug.push(character);
            in_invalid_run = false;
        } else if !in_invalid_run {
            // `[^a-z0-9_-]+` vira um único `_`.
            slug.push('_');
            in_invalid_run = true;
        }
    }
    let trimmed = slug.trim_matches('_');
    js_slice(trimmed, 64)
}

/// `isValidAgentRoleSlug`: `/^[a-z0-9][a-z0-9_-]{1,63}$/`.
pub fn is_valid_agent_role_slug(role: &str) -> bool {
    let bytes = role.as_bytes();
    if bytes.len() < 2 || bytes.len() > 64 {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    bytes[1..].iter().all(|byte| {
        byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'_' || *byte == b'-'
    })
}

/// `normalizeReferencePath`: `references/<slug>.md` em minúsculas.
pub fn normalize_reference_path(raw: &str) -> Option<String> {
    let mut clean = raw.trim().replace('\\', "/");
    if let Some(rest) = clean.strip_prefix("./") {
        clean = rest.to_owned();
    }
    let lower = clean.to_lowercase();
    let rest = lower.strip_prefix("references/")?;
    let stem = rest.strip_suffix(".md")?;
    let mut chars = stem.chars();
    let first = chars.next()?;
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return None;
    }
    if stem.len() > 64
        || !chars.all(|c| {
            c.is_ascii_lowercase() || c.is_ascii_digit() || c == '.' || c == '_' || c == '-'
        })
    {
        return None;
    }
    Some(lower)
}

/// `inferExternalProviderFromModel` de `providerEngine.ts`.
pub fn infer_external_provider_from_model(model: &str) -> Option<&'static str> {
    let m = model.trim().to_lowercase();
    if m.is_empty() {
        return None;
    }
    if m.starts_with("claude-") || m.starts_with("anthropic/") {
        return Some("anthropic");
    }
    if m.starts_with("gpt-")
        || m.starts_with("o1-")
        || m.starts_with("o3-")
        || m.starts_with("o4-")
        || m == "o1"
        || m == "o3-mini"
        || m.starts_with("chatgpt-")
    {
        return Some("openai");
    }
    if m.starts_with("deepseek-chat")
        || m.starts_with("deepseek-reasoner")
        || m.starts_with("deepseek/")
    {
        return Some("deepseek");
    }
    if m.starts_with("grok-") {
        return Some("xai");
    }
    if m.starts_with("nvidia/")
        || m.starts_with("minimaxai/")
        || m.starts_with("moonshotai/")
        || m.starts_with("mistralai/")
        || m.starts_with("z-ai/")
        || m.starts_with("stepfun-ai/")
        || m.starts_with("poolside/")
    {
        return Some("nvidia");
    }
    if m.contains('/') && !m.starts_with("hf.co/") {
        return Some("openrouter");
    }
    None
}

/// `isGeminiModelId` de `hybridAiEngine.ts`.
pub fn is_gemini_model_id(model: &str) -> bool {
    let m = model.trim().to_lowercase();
    m.starts_with("gemini-") || m == "online" || m == "gemini"
}

/// Linha de `agent_references` no formato do `agentsRouter`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgentReference {
    pub path: String,
    pub title: String,
    pub when_to_load: String,
    pub size_bytes: i64,
    pub content_hash: String,
    pub updated_at: String,
    pub content_markdown: String,
}

impl AgentReference {
    /// `referenceSummary` do Express (6 campos, nesta ordem).
    pub fn summary_json(&self) -> Value {
        let mut out = Map::new();
        out.insert("path".to_owned(), Value::String(self.path.clone()));
        out.insert("title".to_owned(), Value::String(self.title.clone()));
        out.insert(
            "when_to_load".to_owned(),
            Value::String(self.when_to_load.clone()),
        );
        out.insert("size_bytes".to_owned(), Value::from(self.size_bytes));
        out.insert(
            "content_hash".to_owned(),
            Value::String(self.content_hash.clone()),
        );
        out.insert(
            "updated_at".to_owned(),
            Value::String(self.updated_at.clone()),
        );
        Value::Object(out)
    }

    /// `{...referenceSummary, content_markdown}` do GET por caminho.
    pub fn full_json(&self) -> Value {
        let mut out = match self.summary_json() {
            Value::Object(map) => map,
            _ => Map::new(),
        };
        out.insert(
            "content_markdown".to_owned(),
            Value::String(self.content_markdown.clone()),
        );
        Value::Object(out)
    }
}

/// Repositório do domínio `agents`: leituras READ-ONLY e, sob lease, as
/// escrituras de snapshot do runtime.
#[derive(Debug)]
pub struct AgentsRepository {
    conn: Connection,
}

impl AgentsRepository {
    /// Conexão READ-ONLY (mesma postura do runtime da Fase 4).
    pub fn read_only(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_millis(5_000))?;
        conn.pragma_update(None, "query_only", true)?;
        Ok(Self { conn })
    }

    /// Conexão gravável de vida curta: só dentro do lease do `DomainWriter`.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn writable(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let conn = crate::write_support::open_writable(path)?;
        Ok(Self { conn })
    }

    /// `listAgentReferences(owner, role)`: `ORDER BY path ASC`.
    pub fn list_references(
        &self,
        owner_user_id: &str,
        agent_role: &str,
    ) -> Result<Vec<AgentReference>, StorageError> {
        let mut statement = self.conn.prepare_cached(
            "SELECT path, title, when_to_load, size_bytes, content_hash, updated_at, content_markdown \
             FROM agent_references WHERE owner_user_id = ?1 AND agent_role = ?2 ORDER BY path ASC",
        )?;
        let rows = statement.query_map(params![owner_user_id, agent_role], |row| {
            Ok(AgentReference {
                path: row.get(0)?,
                title: row.get(1)?,
                when_to_load: row.get(2)?,
                size_bytes: row.get(3)?,
                content_hash: row.get(4)?,
                updated_at: row.get(5)?,
                content_markdown: row.get(6)?,
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `getAgentReference(owner, role, path)`.
    pub fn get_reference(
        &self,
        owner_user_id: &str,
        agent_role: &str,
        reference_path: &str,
    ) -> Result<Option<AgentReference>, StorageError> {
        let Some(normalized) = normalize_reference_path(reference_path) else {
            return Ok(None);
        };
        let row = self
            .conn
            .query_row(
                "SELECT path, title, when_to_load, size_bytes, content_hash, updated_at, content_markdown \
                 FROM agent_references WHERE owner_user_id = ?1 AND agent_role = ?2 AND path = ?3",
                params![owner_user_id, agent_role, normalized],
                |row| {
                    Ok(AgentReference {
                        path: row.get(0)?,
                        title: row.get(1)?,
                        when_to_load: row.get(2)?,
                        size_bytes: row.get(3)?,
                        content_hash: row.get(4)?,
                        updated_at: row.get(5)?,
                        content_markdown: row.get(6)?,
                    })
                },
            )
            .optional()?;
        Ok(row)
    }

    /// `listAgentHistoryMessages(owner, role, session)`: 200 mais antigas.
    pub fn list_history_messages(
        &self,
        owner_user_id: &str,
        agent_role: &str,
        session_id: &str,
    ) -> Result<Vec<Value>, StorageError> {
        let owner = js_slice(&normalize_owner_user_id(owner_user_id), 64);
        let role = normalize_agent_role_slug(agent_role);
        let session = if session_id.is_empty() {
            "default"
        } else {
            session_id
        };
        let mut statement = self.conn.prepare_cached(
            "SELECT id, owner_user_id, agent_role, session_id, role, content, created_at \
             FROM agent_conversation_history \
             WHERE owner_user_id = ?1 AND agent_role = ?2 AND session_id = ?3 \
             ORDER BY id ASC LIMIT 200",
        )?;
        let rows = statement.query_map(params![owner, role, session], |row| {
            let mut message = Map::new();
            message.insert("id".to_owned(), Value::from(row.get::<_, i64>(0)?));
            message.insert("owner_user_id".to_owned(), Value::String(row.get(1)?));
            message.insert("agent_role".to_owned(), Value::String(row.get(2)?));
            message.insert("session_id".to_owned(), Value::String(row.get(3)?));
            message.insert("role".to_owned(), Value::String(row.get(4)?));
            message.insert("content".to_owned(), Value::String(row.get(5)?));
            message.insert("created_at".to_owned(), Value::String(row.get(6)?));
            Ok(Value::Object(message))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `appendAgentHistoryMessage(role, session, roleKind, content, owner)`.
    pub fn append_history_message(
        &self,
        owner_user_id: &str,
        agent_role: &str,
        session_id: &str,
        role: &str,
        content: &str,
    ) -> Result<(), StorageError> {
        let owner = js_slice(&normalize_owner_user_id(owner_user_id), 64);
        let agent_role = normalize_agent_role_slug(agent_role);
        let session = js_slice(
            if session_id.is_empty() {
                "default"
            } else {
                session_id
            },
            128,
        );
        let content = js_slice(content, 32_000);
        let created_at = self.now_iso()?;
        self.conn.execute(
            "INSERT INTO agent_conversation_history
                (owner_user_id, agent_role, session_id, role, content, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![owner, agent_role, session, role, content, created_at],
        )?;
        Ok(())
    }

    /// `upsertTaskRecord` no mesmo lease do histórico (`app_tasks`).
    pub fn upsert_task_record(
        &self,
        input: crate::chat::UpsertTaskRecordInput<'_>,
    ) -> Result<(), StorageError> {
        crate::chat::upsert_task_record_conn(&self.conn, input)
    }

    /// Lê um namespace de `app_state_snapshots` (JSON parseado).
    pub fn load_namespace<T: DeserializeOwned>(
        &self,
        namespace: &str,
    ) -> Result<Option<T>, StorageError> {
        let payload: Option<String> = self
            .conn
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1",
                params![namespace],
                |row| row.get(0),
            )
            .optional()?;
        match payload {
            Some(raw) => Ok(Some(serde_json::from_str(&raw)?)),
            None => Ok(None),
        }
    }

    /// Grava um namespace em `BEGIN IMMEDIATE` (mesmo UPSERT do Node).
    pub fn save_namespace(&self, namespace: &str, value: &Value) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        self.write_namespace(namespace, value)?;
        tx.commit()
    }

    fn write_namespace(&self, namespace: &str, value: &Value) -> Result<(), StorageError> {
        let mut normalized = value.clone();
        crate::workflows::normalize_js_numbers(&mut normalized);
        let payload = serde_json::to_string(&normalized)?;
        let now = self.now_iso()?;
        self.conn.execute(
            "INSERT INTO app_state_snapshots (namespace, payload_json, updated_at) \
             VALUES (?1, ?2, ?3) \
             ON CONFLICT(namespace) DO UPDATE SET \
               payload_json = excluded.payload_json, updated_at = excluded.updated_at",
            params![namespace, payload, now],
        )?;
        Ok(())
    }

    /// Relógio do processo no formato `nowIso()` (`...SS.SSSZ`).
    pub fn now_iso(&self) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })?)
    }

    /// `Date.now()` a partir do relógio do SQLite.
    pub fn now_ms(&self) -> Result<i64, StorageError> {
        Ok(self.conn.query_row(
            "SELECT CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER)",
            [],
            |row| row.get(0),
        )?)
    }

    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    fn load_entries(&self, namespace: &str) -> Result<Vec<Value>, StorageError> {
        let payload: Option<String> = self
            .conn
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1",
                params![namespace],
                |row| row.get(0),
            )
            .optional()?;
        match payload {
            Some(raw) => match serde_json::from_str::<Value>(&raw)? {
                Value::Array(entries) => Ok(entries),
                _ => Ok(Vec::new()),
            },
            None => Ok(Vec::new()),
        }
    }

    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    fn set_entry(entries: &mut Vec<Value>, key: &str, value: Value) {
        for entry in entries.iter_mut() {
            if let Some(pair) = entry.as_array_mut() {
                if pair.first().and_then(Value::as_str) == Some(key) {
                    if pair.len() < 2 {
                        pair.push(value);
                    } else {
                        pair[1] = value;
                    }
                    return;
                }
            }
        }
        entries.push(Value::Array(vec![Value::String(key.to_owned()), value]));
    }

    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    fn entry_value(entries: &[(String, Value)], key: &str) -> Value {
        entries
            .iter()
            .find(|(entry_key, _)| entry_key == key)
            .map(|(_, value)| value.clone())
            .unwrap_or_else(|| Value::Array(Vec::new()))
    }

    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    fn save_entries(&self, namespace: &str, entries: &[Value]) -> Result<(), StorageError> {
        self.write_namespace(namespace, &Value::Array(entries.to_vec()))
    }

    /// `POST /agents/:role/memories`: devolve o item 201 do Express.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn add_agent_memory(
        &self,
        owner_user_id: &str,
        agent_role: &str,
        body: &Value,
    ) -> Result<Value, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let raw_entries = self.load_entries(AGENT_MEMORIES_NAMESPACE)?;
        let normalized = normalize_persisted_agent_memory_entries(&raw_entries);
        let key = agent_memory_key(owner_user_id, agent_role);
        let mut list = match Self::entry_value(&normalized, &key) {
            Value::Array(items) => items,
            _ => Vec::new(),
        };

        let now = self.now_iso()?;
        let mut item = Map::new();
        item.insert(
            "id".to_owned(),
            Value::String(format!("mem_{}", self.now_ms()?)),
        );
        item.insert(
            "agent_role".to_owned(),
            Value::String(agent_role.to_owned()),
        );
        item.insert(
            "owner_user_id".to_owned(),
            Value::String(normalize_owner_user_id(owner_user_id)),
        );
        if let Some(object) = body.as_object() {
            for (field, value) in object {
                item.insert(field.clone(), value.clone());
            }
        }
        item.insert("created_at".to_owned(), Value::String(now.clone()));
        item.insert("updated_at".to_owned(), Value::String(now));
        let item = Value::Object(item);
        list.insert(0, item.clone());

        let mut entries: Vec<Value> = normalized
            .into_iter()
            .map(|(key, value)| Value::Array(vec![Value::String(key), value]))
            .collect();
        Self::set_entry(&mut entries, &key, Value::Array(list));
        self.save_entries(AGENT_MEMORIES_NAMESPACE, &entries)?;
        tx.commit()?;
        Ok(item)
    }

    /// `DELETE /agents/:role/memories/:memoryId`: persiste mesmo sem remoção.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn delete_agent_memory(
        &self,
        owner_user_id: &str,
        agent_role: &str,
        memory_id: &str,
    ) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let raw_entries = self.load_entries(AGENT_MEMORIES_NAMESPACE)?;
        let normalized = normalize_persisted_agent_memory_entries(&raw_entries);
        let key = agent_memory_key(owner_user_id, agent_role);
        let mut list = match Self::entry_value(&normalized, &key) {
            Value::Array(items) => items,
            _ => Vec::new(),
        };
        // `m.id !== memoryId` no JS é estrito: número nunca é igual a string.
        list.retain(|memory| memory.get("id") != Some(&Value::String(memory_id.to_owned())));

        let mut entries: Vec<Value> = normalized
            .into_iter()
            .map(|(key, value)| Value::Array(vec![Value::String(key), value]))
            .collect();
        Self::set_entry(&mut entries, &key, Value::Array(list));
        self.save_entries(AGENT_MEMORIES_NAMESPACE, &entries)?;
        tx.commit()
    }

    /// `PUT /agent-routes/:role`: remove a rota do dono+papel e anexa a nova.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn upsert_agent_route(
        &self,
        owner_user_id: &str,
        agent_role: &str,
        entry: Value,
    ) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let entries = self.load_entries(AGENT_ROUTES_NAMESPACE)?;
        let owner = normalize_owner_user_id(owner_user_id);
        let mut kept: Vec<Value> = entries
            .into_iter()
            .filter(|route| {
                let route_owner = route
                    .get("owner_user_id")
                    .map(crate::workflows::js_string)
                    .unwrap_or_default();
                let route_owner = normalize_owner_user_id(&route_owner);
                let route_role = route
                    .get("agent_role")
                    .map(crate::workflows::js_string)
                    .unwrap_or_default();
                !(route_owner == owner && route_role == agent_role)
            })
            .collect();
        kept.push(entry);
        self.save_entries(AGENT_ROUTES_NAMESPACE, &kept)?;
        tx.commit()
    }

    /// `DELETE /agent-routes/:role`.
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn delete_agent_route(
        &self,
        owner_user_id: &str,
        agent_role: &str,
    ) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let entries = self.load_entries(AGENT_ROUTES_NAMESPACE)?;
        let owner = normalize_owner_user_id(owner_user_id);
        let kept: Vec<Value> = entries
            .into_iter()
            .filter(|route| {
                let route_owner = route
                    .get("owner_user_id")
                    .map(crate::workflows::js_string)
                    .unwrap_or_default();
                let route_owner = normalize_owner_user_id(&route_owner);
                let route_role = route
                    .get("agent_role")
                    .map(crate::workflows::js_string)
                    .unwrap_or_default();
                !(route_owner == owner && route_role == agent_role)
            })
            .collect();
        self.save_entries(AGENT_ROUTES_NAMESPACE, &kept)?;
        tx.commit()
    }

    /// `POST /agents/apply-model-recommendations`.
    ///
    /// `None` quando o namespace `agents_list` não existe: sem o catálogo
    /// persistido não há como aplicar a recomendação sem inventar estado (o
    /// chamador responde 503 e o `server.ts` semeia o namespace no boot).
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn apply_model_recommendations(
        &self,
        assignments: &[(String, String)],
    ) -> Result<Option<u64>, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let payload: Option<String> = self
            .conn
            .query_row(
                "SELECT payload_json FROM app_state_snapshots WHERE namespace = ?1",
                params![crate::packs::AGENTS_LIST_NAMESPACE],
                |row| row.get(0),
            )
            .optional()?;
        let Some(raw) = payload else {
            return Ok(None);
        };
        let mut agents: Vec<Value> = match serde_json::from_str::<Value>(&raw)? {
            Value::Array(items) => items,
            _ => Vec::new(),
        };
        let now = self.now_iso()?;
        let mut updated: u64 = 0;
        for (role, model) in assignments {
            if let Some(agent) = agents
                .iter_mut()
                .find(|agent| agent.get("role") == Some(&Value::String(role.clone())))
            {
                if let Value::Object(object) = agent {
                    object.insert("preferred_model".to_owned(), Value::String(model.clone()));
                    object.insert("updated_at".to_owned(), Value::String(now.clone()));
                    updated += 1;
                }
            }
        }
        if updated > 0 {
            self.write_namespace(crate::packs::AGENTS_LIST_NAMESPACE, &Value::Array(agents))?;
        }
        tx.commit()?;
        Ok(Some(updated))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::packs::AGENTS_LIST_NAMESPACE;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

    async fn seeded(path: &std::path::Path) {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect_with(
                SqliteConnectOptions::new()
                    .filename(path)
                    .create_if_missing(true),
            )
            .await
            .unwrap();
        for statement in [
            "CREATE TABLE agent_references (
                id TEXT PRIMARY KEY,
                owner_user_id TEXT NOT NULL,
                agent_role TEXT NOT NULL,
                skill_slug TEXT NOT NULL DEFAULT '',
                path TEXT NOT NULL,
                title TEXT NOT NULL DEFAULT '',
                when_to_load TEXT NOT NULL DEFAULT '',
                content_markdown TEXT NOT NULL,
                content_hash TEXT NOT NULL,
                size_bytes INTEGER NOT NULL DEFAULT 0,
                origin TEXT NOT NULL DEFAULT 'blueprint',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE (owner_user_id, agent_role, path)
            )",
            "CREATE TABLE agent_conversation_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                owner_user_id TEXT NOT NULL DEFAULT 'admin',
                agent_role TEXT NOT NULL,
                session_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            )",
            "CREATE TABLE app_state_snapshots (
                namespace TEXT PRIMARY KEY,
                payload_json TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
        ] {
            sqlx::query(statement).execute(&pool).await.unwrap();
        }
        for (path, content, updated) in [
            ("references/b.md", "segunda", "2026-01-02T00:00:00.000Z"),
            ("references/a.md", "primeira", "2026-01-01T00:00:00.000Z"),
        ] {
            sqlx::query(
                "INSERT INTO agent_references
                    (id, owner_user_id, agent_role, path, title, when_to_load, content_markdown,
                     content_hash, size_bytes, origin, created_at, updated_at)
                 VALUES (?1, 'ana', 'tutor', ?2, ?2, 'quando', ?3, 'sha256:x', 7, 'user', ?4, ?4)",
            )
            .bind(format!("ref_{path}"))
            .bind(path)
            .bind(content)
            .bind(updated)
            .execute(&pool)
            .await
            .unwrap();
        }
        for (owner, role, session, content, created) in [
            ("ana", "tutor", "s1", "primeira", "2026-01-01T00:00:01.000Z"),
            ("ana", "tutor", "s1", "segunda", "2026-01-01T00:00:02.000Z"),
            (
                "ana",
                "tutor",
                "s2",
                "outra sessão",
                "2026-01-01T00:00:03.000Z",
            ),
            (
                "beto",
                "tutor",
                "s1",
                "de outro dono",
                "2026-01-01T00:00:04.000Z",
            ),
        ] {
            sqlx::query(
                "INSERT INTO agent_conversation_history
                    (owner_user_id, agent_role, session_id, role, content, created_at)
                 VALUES (?1, ?2, ?3, 'user', ?4, ?5)",
            )
            .bind(owner)
            .bind(role)
            .bind(session)
            .bind(content)
            .bind(created)
            .execute(&pool)
            .await
            .unwrap();
        }
        pool.close().await;
    }

    #[tokio::test]
    async fn referencias_listadas_por_caminho_e_filtradas_pelo_dono() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        seeded(&path).await;
        let repo = AgentsRepository::read_only(&path).unwrap();

        let refs = repo.list_references("ana", "tutor").unwrap();
        assert_eq!(
            refs.iter().map(|r| r.path.as_str()).collect::<Vec<_>>(),
            vec!["references/a.md", "references/b.md"]
        );
        assert_eq!(refs[0].content_markdown, "primeira");
        assert!(repo.list_references("beto", "tutor").unwrap().is_empty());

        let found = repo
            .get_reference("ana", "tutor", "REFERENCES/A.MD")
            .unwrap()
            .expect("normalização de caminho");
        assert_eq!(found.title, "references/a.md");
        assert!(repo
            .get_reference("ana", "tutor", "../x.md")
            .unwrap()
            .is_none());
    }

    #[tokio::test]
    async fn historico_so_do_dono_papel_e_sessao_normalizados() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        seeded(&path).await;
        let repo = AgentsRepository::read_only(&path).unwrap();

        let messages = repo.list_history_messages("ana", "Tutor", "s1").unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0]["content"], "primeira");
        assert_eq!(messages[1]["id"], 2);
        let keys: Vec<&str> = messages[0]
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        assert_eq!(
            keys,
            vec![
                "id",
                "owner_user_id",
                "agent_role",
                "session_id",
                "role",
                "content",
                "created_at"
            ]
        );
        assert!(repo
            .list_history_messages("beto", "tutor", "s2")
            .unwrap()
            .is_empty());
    }

    #[tokio::test]
    async fn escritas_de_memoria_e_rota_sob_transacao() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        seeded(&path).await;
        let repo = AgentsRepository::writable(&path).unwrap();

        let item = repo
            .add_agent_memory("ana", "tutor", &serde_json::json!({"title":"nota"}))
            .unwrap();
        assert_eq!(item["agent_role"], "tutor");
        assert_eq!(item["owner_user_id"], "ana");
        assert_eq!(item["title"], "nota");
        assert!(item["id"].as_str().unwrap().starts_with("mem_"));

        let saved: Value = repo
            .load_namespace(AGENT_MEMORIES_NAMESPACE)
            .unwrap()
            .unwrap();
        assert_eq!(saved[0][0], "ana\u{0}tutor");
        assert_eq!(saved[0][1][0]["title"], "nota");

        repo.delete_agent_memory("ana", "tutor", item["id"].as_str().unwrap())
            .unwrap();
        let saved: Value = repo
            .load_namespace(AGENT_MEMORIES_NAMESPACE)
            .unwrap()
            .unwrap();
        assert_eq!(saved[0][1], serde_json::json!([]));

        repo.upsert_agent_route(
            "ana",
            "tutor",
            serde_json::json!({"owner_user_id":"ana","agent_role":"tutor","model":"a"}),
        )
        .unwrap();
        repo.upsert_agent_route(
            "ana",
            "tutor",
            serde_json::json!({"owner_user_id":"ana","agent_role":"tutor","model":"b"}),
        )
        .unwrap();
        repo.upsert_agent_route(
            "beto",
            "tutor",
            serde_json::json!({"owner_user_id":"beto","agent_role":"tutor","model":"c"}),
        )
        .unwrap();
        let routes: Value = repo
            .load_namespace(AGENT_ROUTES_NAMESPACE)
            .unwrap()
            .unwrap();
        assert_eq!(routes.as_array().unwrap().len(), 2);
        assert_eq!(routes[0]["model"], "b");

        repo.delete_agent_route("ana", "tutor").unwrap();
        let routes: Value = repo
            .load_namespace(AGENT_ROUTES_NAMESPACE)
            .unwrap()
            .unwrap();
        assert_eq!(routes.as_array().unwrap().len(), 1);
        assert_eq!(routes[0]["owner_user_id"], "beto");
    }

    #[tokio::test]
    async fn apply_model_recommendations_exige_agents_list_persistido() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        seeded(&path).await;
        let repo = AgentsRepository::writable(&path).unwrap();

        let assignments = vec![("tutor".to_owned(), "modelo-x".to_owned())];
        assert_eq!(
            repo.apply_model_recommendations(&assignments).unwrap(),
            None
        );

        repo.save_namespace(
            AGENTS_LIST_NAMESPACE,
            &serde_json::json!([
                {"role":"tutor","preferred_model":"antigo","updated_at":"2026-01-01T00:00:00.000Z"},
                {"role":"outro","preferred_model":"mantido"}
            ]),
        )
        .unwrap();
        assert_eq!(
            repo.apply_model_recommendations(&assignments).unwrap(),
            Some(1)
        );
        let agents: Value = repo.load_namespace(AGENTS_LIST_NAMESPACE).unwrap().unwrap();
        assert_eq!(agents[0]["preferred_model"], "modelo-x");
        assert_eq!(agents[1]["preferred_model"], "mantido");
    }

    #[test]
    fn normalizacao_de_papel_caminho_e_provedor_espelha_o_node() {
        assert_eq!(
            normalize_agent_role_slug("  Nutrição & Saúde "),
            "nutricao_saude"
        );
        assert_eq!(normalize_agent_role_slug("Tutor"), "tutor");
        assert!(is_valid_agent_role_slug("tutor"));
        assert!(is_valid_agent_role_slug("a1"));
        assert!(!is_valid_agent_role_slug("Tutor"));
        assert!(!is_valid_agent_role_slug("a"));
        assert!(!is_valid_agent_role_slug("_a"));

        assert_eq!(
            normalize_reference_path("./References\\Guia.MD"),
            Some("references/guia.md".to_owned())
        );
        assert_eq!(
            normalize_reference_path("references/a.b_c-d.md"),
            Some("references/a.b_c-d.md".to_owned())
        );
        assert_eq!(normalize_reference_path("../segredo.md"), None);
        assert_eq!(normalize_reference_path("references/.md"), None);

        assert_eq!(
            infer_external_provider_from_model("gpt-4.1-mini"),
            Some("openai")
        );
        assert_eq!(
            infer_external_provider_from_model("claude-sonnet"),
            Some("anthropic")
        );
        assert_eq!(
            infer_external_provider_from_model("meta/llama"),
            Some("openrouter")
        );
        assert_eq!(infer_external_provider_from_model("hf.co/modelo"), None);
        assert!(is_gemini_model_id("Gemini-2.5-Flash"));
        assert!(is_gemini_model_id("online"));
        assert!(!is_gemini_model_id("gpt-4o"));
    }

    #[test]
    fn chave_de_memoria_e_normalizacao_de_legado() {
        assert_eq!(agent_memory_key(" ana ", " tutor "), "ana\u{0}tutor");
        assert_eq!(agent_memory_key("", "tutor"), "admin\u{0}tutor");
        let entries = vec![
            serde_json::json!(["legado", [{"id": "m1"}]]),
            serde_json::json!(["ana\u{0}tutor", [{"id": "m2"}]]),
            serde_json::json!(["ana\u{0}tutor", [{"id": "m3"}]]),
            serde_json::json!(["", []]),
            serde_json::json!(["x", "não é lista"]),
        ];
        let normalized = normalize_persisted_agent_memory_entries(&entries);
        assert_eq!(normalized.len(), 2);
        assert_eq!(normalized[0].0, "admin\u{0}legado");
        assert_eq!(normalized[1].0, "ana\u{0}tutor");
        assert_eq!(normalized[1].1[0]["id"], "m3");
    }
}
