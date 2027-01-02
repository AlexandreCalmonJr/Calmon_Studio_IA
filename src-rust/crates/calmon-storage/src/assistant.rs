//! Repositório e regras puras do domínio `assistant` (Fase 4/5, Lote S).
//!
//! Espelha as partes de SQLite do `assistantRouter.ts` (39 rotas) e do
//! `assistantAutomationRoutes.ts` (7 rotas) que não dependem de IA/streaming,
//! WebSocket, áudio/voz, binários, execução no SO, rede externa, cofre/PIN,
//! automações com efeitos externos ou do estado insubstituível do Node:
//!
//! | Operação Rust | Rota Express |
//! |---|---|
//! | [`AssistantRepository::list_sessions`] | `GET /assistant/sessions` |
//! | [`AssistantRepository::get_session`] | `GET /assistant/sessions/:sessionId` |
//! | [`AssistantRepository::delete_session`] | `DELETE /assistant/sessions/:sessionId` |
//! | [`AssistantRepository::get_governance`] | `GET /assistant/governance` |
//! | [`AssistantRepository::set_governance`] | `PUT /assistant/governance` |
//! | [`AssistantRepository::list_memories`] | `GET /assistant/brain/memories` |
//! | [`AssistantRepository::clear_memories`] | `DELETE /assistant/brain/memories` |
//! | [`AssistantRepository::list_privacy_audit`] | `GET /assistant/brain/audit` |
//! | [`AssistantRepository::export_backup`] | `GET /assistant/brain/backup` |
//! | [`AssistantRepository::restore_backup`] | `POST /assistant/brain/restore` |
//! | [`AssistantRepository::list_offline_queue`] | `GET /assistant/offline/queue` |
//! | [`AssistantRepository::enqueue_offline_action`] | `POST /assistant/offline/queue` |
//! | [`AssistantRepository::mark_synced`] | `POST /assistant/offline/sync` |
//! | [`AssistantRepository::list_notifications`] | `GET /assistant/notifications` |
//! | [`AssistantRepository::ack_notification`] | `POST /assistant/notifications/ack` |
//! | [`AssistantRepository::ack_all_notifications`] | `POST /assistant/notifications/ack-all` |
//! | [`AssistantRepository::list_automations`] | `GET /assistant/automations` |
//! | [`AssistantRepository::list_automation_runs`] | `GET /assistant/automations/runs` |
//! | [`AssistantRepository::list_outbox`] | `GET /assistant/automations/outbox` |
//! | [`AssistantRepository::ack_outbox_item`] | `POST /assistant/automations/outbox/:id/ack` |
//! | [`AssistantRepository::decide_automation`] | `POST /assistant/automations/decide` |
//!
//! ## Escrita
//!
//! O runtime só abre conexão gravável sob o lease do `calmon-api` (feature
//! `writer`); a equivalência usa CÓPIA de banco com `test-writable`. Toda
//! mutação roda em `BEGIN IMMEDIATE` (ADR-008).

use std::path::Path;

use rusqlite::types::ValueRef;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

use crate::maestro::semantic_cache_id;
use crate::workflows::{js_slice, js_string, js_truthy};
use crate::write_support::ImmediateTx;
use crate::StorageError;

/// Defaults de `assistantSessions.ts`.
pub const DEFAULT_SESSION_TITLE: &str = "Nova conversa";
/// Limite de caracteres por conteúdo persistido.
pub const MAX_SESSION_CONTENT_CHARS: usize = 32_000;
/// Teto padrão de mensagens no detalhe da sessão.
pub const DEFAULT_MESSAGE_LIMIT: i64 = 200;
/// Teto padrão de sessões na listagem.
pub const DEFAULT_SESSIONS_LIMIT: i64 = 30;
/// Limite da auditoria de privacidade.
pub const DEFAULT_PRIVACY_AUDIT_LIMIT: i64 = 30;
/// Limite da lista de memórias.
pub const MAX_LISTED_MEMORIES: i64 = 100;
/// Limite de itens pendentes da fila offline.
pub const DEFAULT_OFFLINE_QUEUE_LIMIT: i64 = 100;
/// Limite de notificações intent.
pub const DEFAULT_NOTIFICATIONS_LIMIT: i64 = 50;
/// Limite de ações no outbox.
pub const DEFAULT_OUTBOX_LIMIT: i64 = 20;

/// `normalizeAssistantSessionId`: trim + `^[A-Za-z0-9_-]{1,128}$`.
pub fn normalize_session_id(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return None;
    }
    if trimmed
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || character == '_' || character == '-')
    {
        Some(trimmed.to_owned())
    } else {
        None
    }
}

/// `Math.max(1, Math.min(max, Math.floor(Number(limit) || fallback)))`.
pub fn clamp_limit(limit: f64, max: i64, fallback: i64) -> i64 {
    let value = if limit == 0.0 || !limit.is_finite() {
        fallback as f64
    } else {
        limit
    };
    value.floor().max(1.0).min(max as f64) as i64
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn sha256_hex(text: &str) -> String {
    hex(&Sha256::digest(text.as_bytes()))
}

/// `crypto.randomUUID().slice(0, 12)`: 8 hex + '-' + 3 hex.
fn uuid_slice(conn: &Connection) -> Result<String, StorageError> {
    let random: String =
        conn.query_row("SELECT lower(hex(randomblob(8)))", [], |row| row.get(0))?;
    Ok(format!("{}-{}", &random[..8], &random[8..11]))
}

fn now_iso(conn: &Connection) -> Result<String, StorageError> {
    Ok(
        conn.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
            row.get(0)
        })?,
    )
}

fn sql_value(value: ValueRef<'_>) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(number) => Value::from(number),
        ValueRef::Real(number) => Value::from(number),
        ValueRef::Text(bytes) => Value::String(String::from_utf8_lossy(bytes).into_owned()),
        ValueRef::Blob(bytes) => {
            // O JSON.stringify de um Buffer do Node produz
            // `{"type":"Buffer","data":[...]}`; nenhuma tabela lida aqui tem BLOB.
            let mut object = Map::new();
            object.insert("type".to_owned(), Value::String("Buffer".to_owned()));
            object.insert(
                "data".to_owned(),
                Value::Array(bytes.iter().map(|byte| Value::from(*byte)).collect()),
            );
            Value::Object(object)
        }
    }
}

fn row_to_json(row: &rusqlite::Row<'_>, columns: &[String]) -> rusqlite::Result<Value> {
    let mut object = Map::new();
    for (index, column) in columns.iter().enumerate() {
        object.insert(column.clone(), sql_value(row.get_ref(index)?));
    }
    Ok(Value::Object(object))
}

/// Resultado de `restoreBackupSnapshot`.
#[derive(Debug, Clone, PartialEq)]
pub enum RestoreOutcome {
    /// Integridade SHA-256 conferida: `restoredCount` itens regravados.
    Restored { restored_count: u64 },
    /// Hash divergente: nada foi gravado.
    ShaMismatch,
    /// Payload com `memories` que o Node também não conseguiria iterar (500).
    InvalidPayload,
}

/// Repositório do domínio `assistant` sobre uma conexão SQLite (read-only ou
/// gravável conforme o construtor).
#[derive(Debug)]
pub struct AssistantRepository {
    conn: Connection,
}

impl AssistantRepository {
    /// Abre em modo READ-ONLY (rotas de leitura).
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

    // ---------------------------------------------------------------- sessões

    /// `listAssistantSessions(db, userId, limit)`.
    pub fn list_sessions(&self, user_id: &str, limit: i64) -> Result<Vec<Value>, StorageError> {
        let owner = js_slice(user_id, 64);
        let owner = if owner.is_empty() {
            "admin".to_owned()
        } else {
            owner
        };
        let safe_limit = clamp_limit(limit as f64, 100, DEFAULT_SESSIONS_LIMIT);
        let mut statement = self.conn.prepare_cached(
            "SELECT s.id, s.title, s.created_at, s.updated_at, \
               (SELECT COUNT(*) FROM assistant_session_messages m WHERE m.session_id = s.id) AS message_count, \
               (SELECT m2.content FROM assistant_session_messages m2 \
                  WHERE m2.session_id = s.id ORDER BY m2.created_at DESC, m2.rowid DESC LIMIT 1) AS last_content \
             FROM assistant_sessions s \
             WHERE s.user_id = ?1 \
             ORDER BY s.updated_at DESC \
             LIMIT ?2",
        )?;
        let rows = statement.query_map(params![owner, safe_limit], |row| {
            let id: String = row.get(0)?;
            let title: String = row.get(1)?;
            let created_at: String = row.get(2)?;
            let updated_at: String = row.get(3)?;
            let message_count: i64 = row.get(4)?;
            let last_content: Option<String> = row.get(5)?;
            Ok(session_summary(
                &id,
                &title,
                message_count,
                &last_content.unwrap_or_default(),
                &created_at,
                &updated_at,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `getAssistantSession(db, userId, sessionId, messageLimit)`.
    pub fn get_session(
        &self,
        user_id: &str,
        session_id: &str,
        message_limit: i64,
    ) -> Result<Option<Value>, StorageError> {
        let Some(id) = normalize_session_id(session_id) else {
            return Ok(None);
        };
        let owner = js_slice(user_id, 64);
        let owner = if owner.is_empty() {
            "admin".to_owned()
        } else {
            owner
        };
        let session = self
            .conn
            .query_row(
                "SELECT id, title, created_at, updated_at FROM assistant_sessions WHERE id = ?1 AND user_id = ?2",
                params![id, owner],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                    ))
                },
            )
            .optional()?;
        let Some((session_id, title, created_at, updated_at)) = session else {
            return Ok(None);
        };

        let safe_limit = clamp_limit(message_limit as f64, 500, DEFAULT_MESSAGE_LIMIT);
        let mut statement = self.conn.prepare_cached(
            "SELECT id, session_id, role, content, created_at \
             FROM assistant_session_messages \
             WHERE session_id = ?1 AND user_id = ?2 \
             ORDER BY created_at ASC, rowid ASC \
             LIMIT ?3",
        )?;
        let rows = statement.query_map(params![session_id, owner, safe_limit], |row| {
            let id: String = row.get(0)?;
            let session_id: String = row.get(1)?;
            let role: String = row.get(2)?;
            let content: String = row.get(3)?;
            let created_at: String = row.get(4)?;
            Ok(message_json(&id, &session_id, &role, &content, &created_at))
        })?;
        let mut messages = Vec::new();
        for row in rows {
            messages.push(row?);
        }

        let last_preview = messages
            .last()
            .and_then(|message| message.get("content"))
            .map(|content| js_slice(&js_string(content), 140))
            .unwrap_or_default();
        let title = if title.is_empty() {
            DEFAULT_SESSION_TITLE.to_owned()
        } else {
            title
        };
        let mut summary = Map::new();
        summary.insert("id".to_owned(), Value::String(session_id));
        summary.insert("title".to_owned(), Value::String(title));
        summary.insert("messageCount".to_owned(), Value::from(messages.len()));
        summary.insert("lastMessagePreview".to_owned(), Value::String(last_preview));
        summary.insert("createdAt".to_owned(), Value::String(created_at));
        summary.insert("updatedAt".to_owned(), Value::String(updated_at));

        let mut out = Map::new();
        out.insert("session".to_owned(), Value::Object(summary));
        out.insert("messages".to_owned(), Value::Array(messages));
        Ok(Some(Value::Object(out)))
    }

    /// `deleteAssistantSession(db, userId, sessionId)`.
    pub fn delete_session(&self, user_id: &str, session_id: &str) -> Result<bool, StorageError> {
        let Some(id) = normalize_session_id(session_id) else {
            return Ok(false);
        };
        let owner = js_slice(user_id, 64);
        let owner = if owner.is_empty() {
            "admin".to_owned()
        } else {
            owner
        };
        let tx = ImmediateTx::begin(&self.conn)?;
        let owned = self
            .conn
            .query_row(
                "SELECT 1 AS ok FROM assistant_sessions WHERE id = ?1 AND user_id = ?2",
                params![id, owner],
                |row| row.get::<_, i64>(0),
            )
            .optional()?
            .is_some();
        if !owned {
            // ROLLBACK no Drop; o Node também encerra a transação sem escrita.
            return Ok(false);
        }
        self.conn.execute(
            "DELETE FROM assistant_session_messages WHERE session_id = ?1 AND user_id = ?2",
            params![id, owner],
        )?;
        self.conn.execute(
            "DELETE FROM assistant_sessions WHERE id = ?1 AND user_id = ?2",
            params![id, owner],
        )?;
        tx.commit()?;
        Ok(true)
    }

    // ----------------------------------------------------------- governança

    /// `getGovernancePrefs(userId)`.
    pub fn get_governance(&self, user_id: &str) -> Result<Value, StorageError> {
        let row = self
            .conn
            .query_row(
                "SELECT autonomy_level, privacy_mode FROM assistant_governance_prefs WHERE user_id = ?1",
                [user_id],
                |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, Option<String>>(1)?)),
            )
            .optional()?;
        let (autonomy, privacy) = row.unwrap_or((None, None));
        let mut out = Map::new();
        out.insert(
            "autonomyLevel".to_owned(),
            Value::String(
                autonomy
                    .filter(|value| !value.is_empty())
                    .unwrap_or_else(|| "semi_autonomous".to_owned()),
            ),
        );
        out.insert(
            "privacyMode".to_owned(),
            Value::String(
                privacy
                    .filter(|value| !value.is_empty())
                    .unwrap_or_else(|| "hybrid_redacted".to_owned()),
            ),
        );
        Ok(Value::Object(out))
    }

    /// `setGovernancePrefs(userId, autonomyLevel, privacyMode)` + auditoria.
    pub fn set_governance(
        &self,
        user_id: &str,
        autonomy_level: &str,
        privacy_mode: &str,
    ) -> Result<Value, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let now = now_iso(&self.conn)?;
        self.conn.execute(
            "INSERT INTO assistant_governance_prefs (user_id, autonomy_level, privacy_mode, updated_at) \
             VALUES (?1, ?2, ?3, ?4) \
             ON CONFLICT(user_id) DO UPDATE SET autonomy_level = excluded.autonomy_level, \
               privacy_mode = excluded.privacy_mode, updated_at = excluded.updated_at",
            params![user_id, autonomy_level, privacy_mode, now],
        )?;
        self.append_privacy_audit(
            user_id,
            "governance_updated",
            &format!("autonomia={autonomy_level}, privacidade={privacy_mode}"),
        )?;
        tx.commit()?;
        self.get_governance(user_id)
    }

    /// `appendPrivacyAudit(userId, event, detail)` (detail cortado em 300).
    fn append_privacy_audit(
        &self,
        user_id: &str,
        event: &str,
        detail: &str,
    ) -> Result<(), StorageError> {
        let id = format!("aud_{}", uuid_slice(&self.conn)?);
        let now = now_iso(&self.conn)?;
        self.conn.execute(
            "INSERT INTO assistant_privacy_audit (id, user_id, event, detail, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, user_id, event, js_slice(detail, 300), now],
        )?;
        Ok(())
    }

    /// `listPrivacyAudit(userId, limit = 30)`.
    pub fn list_privacy_audit(
        &self,
        user_id: &str,
        limit: i64,
    ) -> Result<Vec<Value>, StorageError> {
        let mut statement = self.conn.prepare_cached(
            "SELECT id, event, detail, created_at FROM assistant_privacy_audit \
             WHERE user_id = ?1 ORDER BY created_at DESC LIMIT ?2",
        )?;
        let rows = statement.query_map(params![user_id, limit], |row| {
            let mut object = Map::new();
            object.insert("id".to_owned(), Value::String(row.get(0)?));
            object.insert("event".to_owned(), Value::String(row.get(1)?));
            object.insert("detail".to_owned(), Value::String(row.get(2)?));
            object.insert("created_at".to_owned(), Value::String(row.get(3)?));
            Ok(Value::Object(object))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    // ------------------------------------------------- memórias semânticas

    /// `listSemanticCache(userId)`: 100 mais recentes.
    pub fn list_memories(&self, user_id: &str) -> Result<Vec<Value>, StorageError> {
        let mut statement = self.conn.prepare_cached(
            "SELECT id, question_norm, answer, source_label, updated_at \
             FROM offline_semantic_cache WHERE user_id = ?1 ORDER BY updated_at DESC LIMIT ?2",
        )?;
        let rows = statement.query_map(params![user_id, MAX_LISTED_MEMORIES], |row| {
            let mut object = Map::new();
            object.insert("id".to_owned(), Value::String(row.get(0)?));
            object.insert("question_norm".to_owned(), Value::String(row.get(1)?));
            object.insert("answer".to_owned(), Value::String(row.get(2)?));
            object.insert("source_label".to_owned(), Value::String(row.get(3)?));
            object.insert("updated_at".to_owned(), Value::String(row.get(4)?));
            Ok(Value::Object(object))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `clearSemanticCache(userId)`: apaga e audita, devolvendo o total.
    pub fn clear_memories(&self, user_id: &str) -> Result<u64, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let removed = self.conn.execute(
            "DELETE FROM offline_semantic_cache WHERE user_id = ?1",
            [user_id],
        )? as u64;
        self.append_privacy_audit(user_id, "memories_cleared", &format!("removidos={removed}"))?;
        tx.commit()?;
        Ok(removed)
    }

    /// `exportBackupSnapshot(userId)`.
    pub fn export_backup(&self, user_id: &str) -> Result<Value, StorageError> {
        let memories = self.list_memories(user_id)?;
        let body_json = serde_json::to_string(&Value::Array(memories.clone()))?;
        let sha256 = sha256_hex(&body_json);
        let exported_at = now_iso(&self.conn)?;
        let mut out = Map::new();
        out.insert("version".to_owned(), Value::from(1));
        out.insert("exportedAt".to_owned(), Value::String(exported_at));
        out.insert("memories".to_owned(), Value::Array(memories));
        out.insert("sha256".to_owned(), Value::String(sha256));
        Ok(Value::Object(out))
    }

    /// `restoreBackupSnapshot(userId, snapshot)`.
    pub fn restore_backup(
        &self,
        user_id: &str,
        snapshot: &Value,
    ) -> Result<RestoreOutcome, StorageError> {
        let memories = match snapshot.get("memories") {
            Some(value) if js_truthy(value) => value.clone(),
            _ => Value::Array(Vec::new()),
        };
        let body_json = serde_json::to_string(&memories)?;
        let computed = sha256_hex(&body_json);
        let expected = snapshot.get("sha256").map(js_string).unwrap_or_default();
        if computed != expected {
            return Ok(RestoreOutcome::ShaMismatch);
        }
        let Value::Array(items) = memories else {
            // O Node chega até aqui e quebra no `for...of` (500).
            return Ok(RestoreOutcome::InvalidPayload);
        };

        let tx = ImmediateTx::begin(&self.conn)?;
        let mut count = 0_u64;
        for item in &items {
            let Some(object) = item.as_object() else {
                return Ok(RestoreOutcome::InvalidPayload);
            };
            let question = match object.get("question_norm") {
                Some(Value::String(text)) => text.clone(),
                _ => return Ok(RestoreOutcome::InvalidPayload),
            };
            let answer = match object.get("answer") {
                Some(Value::String(text)) => text.clone(),
                _ => return Ok(RestoreOutcome::InvalidPayload),
            };
            let source_label = match object.get("source_label") {
                Some(value) if js_truthy(value) => js_string(value),
                _ => "Backup Restaurado".to_owned(),
            };
            self.store_semantic_cache(&user_id.to_owned(), &question, &answer, &source_label)?;
            count += 1;
        }
        self.append_privacy_audit(user_id, "backup_restored", &format!("itens={count}"))?;
        tx.commit()?;
        Ok(RestoreOutcome::Restored {
            restored_count: count,
        })
    }

    /// `storeSemanticCache` sem transação própria (o chamador já abriu uma).
    fn store_semantic_cache(
        &self,
        user_id: &str,
        question: &str,
        answer: &str,
        source_label: &str,
    ) -> Result<(), StorageError> {
        let id = semantic_cache_id(user_id, question);
        let now = now_iso(&self.conn)?;
        self.conn.execute(
            "INSERT INTO offline_semantic_cache (id, user_id, question_norm, answer, source_label, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
             ON CONFLICT(id) DO UPDATE SET answer = excluded.answer, \
               source_label = excluded.source_label, updated_at = excluded.updated_at",
            params![id, user_id, question.trim(), answer, source_label, now],
        )?;
        Ok(())
    }

    // ------------------------------------------------------- fila offline

    /// `listPendingSync(userId, limit = 100, offset = 0)`.
    pub fn list_offline_queue(
        &self,
        user_id: &str,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<Value>, StorageError> {
        let requested = if limit == 0 {
            DEFAULT_OFFLINE_QUEUE_LIMIT
        } else {
            limit
        };
        let safe_limit = requested.clamp(1, 500);
        let safe_offset = offset.max(0);
        let mut statement = self.conn.prepare_cached(
            "SELECT id, user_id, entity_type, payload_json, payload_sha256, status, created_at, synced_at \
             FROM offline_sync_queue WHERE user_id = ?1 AND status = 'pending' \
             ORDER BY created_at ASC LIMIT ?2 OFFSET ?3",
        )?;
        let rows = statement.query_map(params![user_id, safe_limit, safe_offset], |row| {
            let id: String = row.get(0)?;
            let user: String = row.get(1)?;
            let entity_type: String = row.get(2)?;
            let payload_json: String = row.get(3)?;
            let payload_sha256: String = row.get(4)?;
            let status: String = row.get(5)?;
            let created_at: String = row.get(6)?;
            let synced_at: Option<String> = row.get(7)?;
            Ok(queue_item(
                &id,
                &user,
                &entity_type,
                &payload_json,
                &payload_sha256,
                &status,
                &created_at,
                synced_at.as_deref(),
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `enqueueOfflineAction(userId, entityType, payload)`.
    pub fn enqueue_offline_action(
        &self,
        user_id: &str,
        entity_type: &str,
        payload: &Value,
    ) -> Result<Value, StorageError> {
        let payload_json = serde_json::to_string(payload)?;
        let payload_sha256 = sha256_hex(&payload_json);
        let tx = ImmediateTx::begin(&self.conn)?;
        let now = now_iso(&self.conn)?;
        let id = format!("oq_{}", uuid_slice(&self.conn)?);
        self.conn.execute(
            "INSERT INTO offline_sync_queue \
             (id, user_id, entity_type, payload_json, payload_sha256, status, created_at, synced_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6, NULL)",
            params![id, user_id, entity_type, payload_json, payload_sha256, now],
        )?;
        tx.commit()?;
        Ok(queue_item(
            &id,
            user_id,
            entity_type,
            &payload_json,
            &payload_sha256,
            "pending",
            &now,
            None,
        ))
    }

    /// `markSynced(userId, itemIds)`: total de linhas atualizadas.
    pub fn mark_synced(&self, user_id: &str, item_ids: &[String]) -> Result<u64, StorageError> {
        if item_ids.is_empty() {
            return Ok(0);
        }
        let tx = ImmediateTx::begin(&self.conn)?;
        let now = now_iso(&self.conn)?;
        let mut updated = 0_u64;
        {
            let mut statement = self.conn.prepare_cached(
                "UPDATE offline_sync_queue SET status = 'synced', synced_at = ?1 \
                 WHERE id = ?2 AND user_id = ?3",
            )?;
            for id in item_ids {
                updated += statement.execute(params![now, id, user_id])? as u64;
            }
        }
        tx.commit()?;
        Ok(updated)
    }

    // ------------------------------------------------------------- timers

    /// Persiste um timer como notificação agendada. O schema é provisionado
    /// pela migração de produto v13; o writer só pode ser liberado após aplicá-la.
    pub fn create_timer(
        &self,
        user_id: &str,
        duration_seconds: i64,
        scheduled_for: &str,
        created_at: &str,
    ) -> Result<Value, StorageError> {
        let owner = js_slice(user_id, 64);
        let owner = if owner.is_empty() {
            "admin"
        } else {
            owner.as_str()
        };
        let id = format!("timer_{}", uuid_slice(&self.conn)?);
        let rounded_minutes = duration_seconds.saturating_add(59) / 60;
        let title = format!("Timer de {rounded_minutes} min");
        let body = format!("Seu timer de {rounded_minutes} minutos terminou.");
        let tx = ImmediateTx::begin(&self.conn)?;
        self.conn.execute(
            "INSERT INTO assistant_intent_notifications
             (id, user_id, kind, title, body, source_type, source_id, dedupe_key,
              status, scheduled_for, created_at, delivered_at)
             VALUES (?1, ?2, 'timer', ?3, ?4, 'timer', ?1, NULL, 'unread', ?5, ?6, NULL)",
            params![id, owner, title, body, scheduled_for, created_at],
        )?;
        tx.commit()?;
        Ok(serde_json::json!({
            "id": id,
            "userId": owner,
            "kind": "timer",
            "title": title,
            "body": body,
            "minutes": rounded_minutes,
            "durationSeconds": duration_seconds,
            "status": "unread",
            "scheduled_for": scheduled_for,
            "created_at": created_at,
            "delivered_at": Value::Null,
        }))
    }

    /// Cria um lembrete ou item de lista pertencente ao usuário atual.
    /// Itens agendados só são exibidos como notificação depois de reclamados pelo daemon.
    pub fn create_assistant_item(
        &self,
        user_id: &str,
        kind: &str,
        title: &str,
        body: &str,
        scheduled_for: Option<&str>,
        created_at: &str,
    ) -> Result<Value, StorageError> {
        if !matches!(kind, "reminder" | "list_item") {
            return Err(StorageError::InvalidData(
                "tipo de item do assistente inválido".to_owned(),
            ));
        }
        let owner = js_slice(user_id, 64);
        let owner = if owner.is_empty() {
            "admin"
        } else {
            owner.as_str()
        };
        let title = title.trim();
        let body = body.trim();
        if title.is_empty()
            || title.chars().count() > 120
            || body.is_empty()
            || body.chars().count() > 2_000
        {
            return Err(StorageError::InvalidData(
                "título ou conteúdo do item inválido".to_owned(),
            ));
        }
        let id = format!("item_{}", uuid_slice(&self.conn)?);
        let tx = ImmediateTx::begin(&self.conn)?;
        self.conn.execute(
            "INSERT INTO assistant_intent_notifications
             (id, user_id, kind, title, body, source_type, source_id, dedupe_key,
              status, scheduled_for, created_at, delivered_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?3, ?1, NULL, 'unread', ?6, ?7, ?8)",
            params![
                id,
                owner,
                kind,
                title,
                body,
                scheduled_for,
                created_at,
                if scheduled_for.is_none() {
                    Some(created_at)
                } else {
                    None
                }
            ],
        )?;
        tx.commit()?;
        Ok(serde_json::json!({
            "id": id,
            "userId": owner,
            "kind": kind,
            "title": title,
            "body": body,
            "status": "unread",
            "scheduled_for": scheduled_for,
            "created_at": created_at,
            "delivered_at": if scheduled_for.is_none() { Some(created_at) } else { None },
        }))
    }

    /// Reclama lembretes agendados vencidos de forma idempotente.
    pub fn claim_due_reminders(&self, now_iso: &str) -> Result<Vec<Value>, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let due = {
            let mut statement = self.conn.prepare_cached(
                "SELECT id, user_id, title, body, scheduled_for
                 FROM assistant_intent_notifications
                 WHERE kind = 'reminder' AND status = 'unread'
                   AND delivered_at IS NULL AND scheduled_for IS NOT NULL
                   AND scheduled_for <= ?1
                 ORDER BY scheduled_for ASC LIMIT 100",
            )?;
            let rows = statement.query_map([now_iso], |row| {
                Ok(serde_json::json!({
                    "id": row.get::<_, String>(0)?,
                    "userId": row.get::<_, String>(1)?,
                    "title": row.get::<_, String>(2)?,
                    "body": row.get::<_, String>(3)?,
                    "scheduled_for": row.get::<_, String>(4)?,
                }))
            })?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            out
        };
        for reminder in &due {
            if let Some(id) = reminder.get("id").and_then(Value::as_str) {
                self.conn.execute(
                    "UPDATE assistant_intent_notifications
                     SET delivered_at = ?1
                     WHERE id = ?2 AND kind = 'reminder' AND status = 'unread'
                       AND delivered_at IS NULL",
                    params![now_iso, id],
                )?;
            }
        }
        tx.commit()?;
        Ok(due)
    }

    /// Lista timers ainda ativos ou concluídos que não foram reconhecidos.
    pub fn list_timers(&self, user_id: &str) -> Result<Vec<Value>, StorageError> {
        let table_exists: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='assistant_intent_notifications')",
            [],
            |row| row.get(0),
        )?;
        if !table_exists {
            return Ok(Vec::new());
        }
        let owner = js_slice(user_id, 64);
        let owner = if owner.is_empty() {
            "admin"
        } else {
            owner.as_str()
        };
        let mut statement = self.conn.prepare_cached(
            "SELECT id, title, body, status, scheduled_for, created_at, delivered_at
             FROM assistant_intent_notifications
             WHERE user_id = ?1 AND kind = 'timer' AND status = 'unread'
               AND scheduled_for IS NOT NULL
             ORDER BY scheduled_for ASC",
        )?;
        let rows = statement.query_map([owner], |row| {
            Ok(serde_json::json!({
                "id": row.get::<_, String>(0)?,
                "title": row.get::<_, String>(1)?,
                "body": row.get::<_, String>(2)?,
                "status": row.get::<_, String>(3)?,
                "scheduled_for": row.get::<_, String>(4)?,
                "created_at": row.get::<_, String>(5)?,
                "delivered_at": row.get::<_, Option<String>>(6)?,
            }))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// Cancela somente timers ainda não disparados e pertencentes ao usuário.
    pub fn cancel_timer(&self, user_id: &str, id: &str) -> Result<bool, StorageError> {
        let owner = js_slice(user_id, 64);
        let owner = if owner.is_empty() {
            "admin"
        } else {
            owner.as_str()
        };
        let tx = ImmediateTx::begin(&self.conn)?;
        let changed = self.conn.execute(
            "UPDATE assistant_intent_notifications
             SET status = 'cancelled'
             WHERE id = ?1 AND user_id = ?2 AND kind = 'timer'
               AND status = 'unread' AND delivered_at IS NULL",
            params![id, owner],
        )?;
        tx.commit()?;
        Ok(changed > 0)
    }

    /// Reclama atomicamente os timers vencidos. delivered_at funciona como
    /// marcador idempotente para impedir notificações duplicadas após restart.
    pub fn claim_due_timers(&self, now_iso: &str) -> Result<Vec<Value>, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let due = {
            let mut statement = self.conn.prepare_cached(
                "SELECT id, user_id, title, body, scheduled_for
                 FROM assistant_intent_notifications
                 WHERE kind = 'timer' AND status = 'unread'
                   AND delivered_at IS NULL AND scheduled_for IS NOT NULL
                   AND scheduled_for <= ?1
                 ORDER BY scheduled_for ASC LIMIT 100",
            )?;
            let rows = statement.query_map([now_iso], |row| {
                Ok(serde_json::json!({
                    "id": row.get::<_, String>(0)?,
                    "userId": row.get::<_, String>(1)?,
                    "title": row.get::<_, String>(2)?,
                    "body": row.get::<_, String>(3)?,
                    "scheduled_for": row.get::<_, String>(4)?,
                }))
            })?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row?);
            }
            out
        };
        for timer in &due {
            if let Some(id) = timer.get("id").and_then(Value::as_str) {
                self.conn.execute(
                    "UPDATE assistant_intent_notifications
                     SET delivered_at = ?1,
                         title = CASE WHEN title LIKE '% concluído' THEN title ELSE title || ' concluído' END
                     WHERE id = ?2 AND kind = 'timer' AND status = 'unread'
                       AND delivered_at IS NULL",
                    params![now_iso, id],
                )?;
            }
        }
        tx.commit()?;
        Ok(due)
    }

    // ------------------------------------------------------ notificações

    /// `listIntentNotifications(db, userId, {status, limit: 50})`.
    pub fn list_notifications(
        &self,
        user_id: &str,
        status: &str,
    ) -> Result<Vec<Value>, StorageError> {
        let limit = DEFAULT_NOTIFICATIONS_LIMIT;
        let sql = if status == "all" {
            format!(
                "SELECT * FROM assistant_intent_notifications WHERE user_id = ?1 \
                 AND status != 'cancelled' \
                 AND (scheduled_for IS NULL OR delivered_at IS NOT NULL) \
                 ORDER BY created_at DESC LIMIT {limit}"
            )
        } else {
            format!(
                "SELECT * FROM assistant_intent_notifications WHERE user_id = ?1 AND status = ?2 \
                 AND (scheduled_for IS NULL OR delivered_at IS NOT NULL) \
                 ORDER BY created_at DESC LIMIT {limit}"
            )
        };
        let mut statement = self.conn.prepare(&sql)?;
        let columns: Vec<String> = statement
            .column_names()
            .iter()
            .map(|name| (*name).to_owned())
            .collect();
        let mut out = Vec::new();
        if status == "all" {
            let rows = statement.query_map([user_id], |row| row_to_json(row, &columns))?;
            for row in rows {
                out.push(row?);
            }
        } else {
            let rows =
                statement.query_map(params![user_id, status], |row| row_to_json(row, &columns))?;
            for row in rows {
                out.push(row?);
            }
        }
        Ok(out)
    }

    /// `ackIntentNotification(db, userId, id)`.
    pub fn ack_notification(&self, user_id: &str, id: &str) -> Result<bool, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let now = now_iso(&self.conn)?;
        let changed = self.conn.execute(
            "UPDATE assistant_intent_notifications SET status = 'read', delivered_at = ?1 \
             WHERE id = ?2 AND user_id = ?3 AND status = 'unread'",
            params![now, id, user_id],
        )?;
        tx.commit()?;
        Ok(changed > 0)
    }

    /// `ackAllIntentNotifications(db, userId)`.
    pub fn ack_all_notifications(&self, user_id: &str) -> Result<u64, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let now = now_iso(&self.conn)?;
        let changed = self.conn.execute(
            "UPDATE assistant_intent_notifications SET status = 'read', delivered_at = ?1 \
             WHERE user_id = ?2 AND status = 'unread'",
            params![now, user_id],
        )? as u64;
        tx.commit()?;
        Ok(changed)
    }

    // -------------------------------------------------------- automações

    /// `GET /assistant/automations` (50 mais recentes por decisão).
    pub fn list_automations(&self, user_id: &str) -> Result<Vec<Value>, StorageError> {
        let mut statement = self.conn.prepare_cached(
            "SELECT id, status, trigger_type, rule_text, user_id, last_run_at, decided_at \
             FROM assistant_automations WHERE user_id = ?1 ORDER BY decided_at DESC LIMIT 50",
        )?;
        let rows = statement.query_map([user_id], |row| {
            let mut object = Map::new();
            object.insert("id".to_owned(), Value::String(row.get(0)?));
            object.insert("status".to_owned(), Value::String(row.get(1)?));
            object.insert("trigger_type".to_owned(), Value::String(row.get(2)?));
            object.insert("rule_text".to_owned(), Value::String(row.get(3)?));
            object.insert("user_id".to_owned(), Value::String(row.get(4)?));
            object.insert(
                "last_run_at".to_owned(),
                row.get::<_, Option<String>>(5)?
                    .map_or(Value::Null, Value::String),
            );
            object.insert("decided_at".to_owned(), Value::String(row.get(6)?));
            Ok(Value::Object(object))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `GET /assistant/automations/runs` (30 mais recentes).
    pub fn list_automation_runs(&self, user_id: &str) -> Result<Vec<Value>, StorageError> {
        let mut statement = self.conn.prepare_cached(
            "SELECT id, automation_id, rule_text, fired_at, status, action_kind, summary_pt, outbox_id \
             FROM assistant_automation_runs WHERE user_id = ?1 ORDER BY fired_at DESC LIMIT 30",
        )?;
        let rows = statement.query_map([user_id], |row| {
            let mut object = Map::new();
            object.insert("id".to_owned(), Value::String(row.get(0)?));
            object.insert("automation_id".to_owned(), Value::String(row.get(1)?));
            object.insert("rule_text".to_owned(), Value::String(row.get(2)?));
            object.insert("fired_at".to_owned(), Value::String(row.get(3)?));
            object.insert("status".to_owned(), Value::String(row.get(4)?));
            object.insert("action_kind".to_owned(), Value::String(row.get(5)?));
            object.insert("summary_pt".to_owned(), Value::String(row.get(6)?));
            object.insert(
                "outbox_id".to_owned(),
                row.get::<_, Option<String>>(7)?
                    .map_or(Value::Null, Value::String),
            );
            Ok(Value::Object(object))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `listAutomationOutbox(db, userId, limit = 20)`.
    pub fn list_outbox(&self, user_id: &str, limit: i64) -> Result<Vec<Value>, StorageError> {
        let owner = js_slice(user_id, 64);
        let owner = if owner.is_empty() {
            "admin".to_owned()
        } else {
            owner
        };
        let safe_limit = clamp_limit(limit as f64, 100, DEFAULT_OUTBOX_LIMIT);
        let mut statement = self.conn.prepare_cached(
            "SELECT id, user_id, automation_id, action_kind, payload_json, status, created_at, updated_at \
             FROM assistant_automation_outbox \
             WHERE user_id = ?1 AND status = 'pending' ORDER BY created_at ASC LIMIT ?2",
        )?;
        let rows = statement.query_map(params![owner, safe_limit], |row| {
            let id: String = row.get(0)?;
            let user_id: String = row.get(1)?;
            let automation_id: String = row.get(2)?;
            let action_kind: String = row.get(3)?;
            let payload_json: String = row.get(4)?;
            let status: String = row.get(5)?;
            let created_at: String = row.get(6)?;
            let updated_at: String = row.get(7)?;
            let payload = serde_json::from_str::<Value>(&payload_json).unwrap_or(Value::Null);
            let mut object = Map::new();
            object.insert("id".to_owned(), Value::String(id));
            object.insert("userId".to_owned(), Value::String(user_id));
            object.insert("automationId".to_owned(), Value::String(automation_id));
            object.insert("actionKind".to_owned(), Value::String(action_kind));
            object.insert("payload".to_owned(), payload);
            object.insert("status".to_owned(), Value::String(status));
            object.insert("createdAt".to_owned(), Value::String(created_at));
            object.insert("updatedAt".to_owned(), Value::String(updated_at));
            Ok(Value::Object(object))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `ackAutomationOutboxItem(db, userId, id, status)`.
    pub fn ack_outbox_item(
        &self,
        user_id: &str,
        id: &str,
        status: &str,
    ) -> Result<bool, StorageError> {
        let owner = js_slice(user_id, 64);
        let owner = if owner.is_empty() {
            "admin".to_owned()
        } else {
            owner
        };
        if !valid_outbox_id(id) || !matches!(status, "delivered" | "acked" | "failed") {
            return Ok(false);
        }
        let tx = ImmediateTx::begin(&self.conn)?;
        let now = now_iso(&self.conn)?;
        let changed = self.conn.execute(
            "UPDATE assistant_automation_outbox SET status = ?1, updated_at = ?2 \
             WHERE id = ?3 AND user_id = ?4 AND status = 'pending'",
            params![status, now, id, owner],
        )?;
        tx.commit()?;
        Ok(changed > 0)
    }

    /// `POST /assistant/automations/decide` (upsert da automação).
    pub fn decide_automation(
        &self,
        id: &str,
        decision: &str,
        trigger_type: &str,
        rule_text: &str,
        user_id: &str,
    ) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let now = now_iso(&self.conn)?;
        self.conn.execute(
            "INSERT INTO assistant_automations (id, status, trigger_type, rule_text, user_id, decided_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
             ON CONFLICT(id) DO UPDATE SET status = excluded.status, \
               trigger_type = excluded.trigger_type, rule_text = excluded.rule_text, \
               user_id = excluded.user_id, decided_at = excluded.decided_at",
            params![id, decision, trigger_type, rule_text, user_id, now],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// `SELECT id, status, rule_text, user_id FROM assistant_automations WHERE id = ?`
    /// (com `AND user_id = ?` quando `owner` é informado).
    ///
    /// O webhook do Node busca só pelo id; a execução manual filtra o dono.
    pub fn get_automation(
        &self,
        id: &str,
        owner: Option<&str>,
    ) -> Result<Option<Value>, StorageError> {
        let row = match owner {
            Some(owner) => self
                .conn
                .query_row(
                    "SELECT id, status, rule_text, user_id FROM assistant_automations \
                     WHERE id = ?1 AND user_id = ?2",
                    params![id, owner],
                    automation_record,
                )
                .optional()?,
            None => self
                .conn
                .query_row(
                    "SELECT id, status, rule_text, user_id FROM assistant_automations \
                     WHERE id = ?1",
                    [id],
                    automation_record,
                )
                .optional()?,
        };
        Ok(row)
    }

    /// `UPDATE assistant_automations SET last_run_at = ? WHERE id = ?`.
    pub fn mark_automation_run(&self, id: &str, now_iso: &str) -> Result<(), StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        self.conn.execute(
            "UPDATE assistant_automations SET last_run_at = ?1 WHERE id = ?2",
            params![now_iso, id],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// `INSERT INTO assistant_automation_runs (...)`; devolve o id gerado.
    ///
    /// O id segue a forma opaca do Node (`run_<epoch>_<sufixo>`), gerado aqui
    /// pelo próprio SQLite.
    #[allow(clippy::too_many_arguments)]
    pub fn insert_automation_run(
        &self,
        automation_id: &str,
        rule_text: &str,
        fired_at: &str,
        user_id: &str,
        status: &str,
        action_kind: &str,
        summary_pt: &str,
        outbox_id: Option<&str>,
    ) -> Result<String, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let id: String = self.conn.query_row(
            "SELECT 'run_' || CAST(strftime('%s','now') AS INTEGER) || '_' || lower(hex(randomblob(3)))",
            [],
            |row| row.get(0),
        )?;
        self.conn.execute(
            "INSERT INTO assistant_automation_runs \
               (id, automation_id, rule_text, fired_at, user_id, status, action_kind, summary_pt, outbox_id) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                id,
                automation_id,
                rule_text,
                fired_at,
                user_id,
                status,
                action_kind,
                summary_pt,
                outbox_id
            ],
        )?;
        tx.commit()?;
        Ok(id)
    }

    /// `INSERT INTO assistant_automation_outbox (... status 'pending')`.
    ///
    /// Gera o id no formato do Node (`aout_<uuid>`) e devolve o id gravado.
    pub fn insert_outbox_item(
        &self,
        user_id: &str,
        automation_id: &str,
        action_kind: &str,
        payload_json: &str,
        now_iso: &str,
    ) -> Result<String, StorageError> {
        let tx = ImmediateTx::begin(&self.conn)?;
        let id = new_outbox_id(&self.conn)?;
        self.conn.execute(
            "INSERT INTO assistant_automation_outbox \
               (id, user_id, automation_id, action_kind, payload_json, status, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, 'pending', ?6, ?7)",
            params![id, user_id, automation_id, action_kind, payload_json, now_iso, now_iso],
        )?;
        tx.commit()?;
        Ok(id)
    }

    /// `SELECT COUNT(*) FROM assistant_automations WHERE user_id = ? AND status = 'approved'`.
    pub fn count_approved_automations(&self, user_id: &str) -> Result<u64, StorageError> {
        count_rows(
            &self.conn,
            "SELECT COUNT(*) FROM assistant_automations WHERE user_id = ?1 AND status = 'approved'",
            user_id,
        )
    }

    /// `SELECT COUNT(*) FROM assistant_automation_outbox WHERE user_id = ? AND status = 'pending'`.
    pub fn count_pending_outbox(&self, user_id: &str) -> Result<u64, StorageError> {
        count_rows(
            &self.conn,
            "SELECT COUNT(*) FROM assistant_automation_outbox WHERE user_id = ?1 AND status = 'pending'",
            user_id,
        )
    }

    /// `SELECT COUNT(*) FROM offline_sync_queue WHERE user_id = ? AND status = 'pending'`.
    pub fn count_pending_offline_queue(&self, user_id: &str) -> Result<u64, StorageError> {
        count_rows(
            &self.conn,
            "SELECT COUNT(*) FROM offline_sync_queue WHERE user_id = ?1 AND status = 'pending'",
            user_id,
        )
    }
}

/// `COUNT(*)` filtrado por dono, como o `count` do resumo diário.
fn count_rows(conn: &Connection, sql: &str, user_id: &str) -> Result<u64, StorageError> {
    let count: i64 = conn.query_row(sql, [user_id], |row| row.get(0))?;
    Ok(count.max(0) as u64)
}

/// `aout_` + UUID v4 no formato de `crypto.randomUUID()`.
fn new_outbox_id(conn: &Connection) -> Result<String, StorageError> {
    let raw: String = conn.query_row("SELECT lower(hex(randomblob(16)))", [], |row| row.get(0))?;
    Ok(format!(
        "aout_{}-{}-4{}-a{}-{}",
        &raw[0..8],
        &raw[8..12],
        &raw[13..16],
        &raw[17..20],
        &raw[20..32]
    ))
}

/// Linha de `assistant_automations` lida pelo executor (`rule_text`/`user_id` podem ser NULL).
fn automation_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let mut object = Map::new();
    object.insert("id".to_owned(), Value::String(row.get(0)?));
    object.insert("status".to_owned(), Value::String(row.get(1)?));
    object.insert(
        "rule_text".to_owned(),
        row.get::<_, Option<String>>(2)?
            .map_or(Value::Null, Value::String),
    );
    object.insert(
        "user_id".to_owned(),
        row.get::<_, Option<String>>(3)?
            .map_or(Value::Null, Value::String),
    );
    Ok(Value::Object(object))
}

fn valid_outbox_id(id: &str) -> bool {
    let Some(rest) = id.strip_prefix("aout_") else {
        return false;
    };
    !rest.is_empty()
        && rest.len() <= 96
        && rest.chars().all(|character| {
            character.is_ascii_alphanumeric() || character == '_' || character == '-'
        })
}

fn session_summary(
    id: &str,
    title: &str,
    message_count: i64,
    last_content: &str,
    created_at: &str,
    updated_at: &str,
) -> Value {
    let mut object = Map::new();
    object.insert("id".to_owned(), Value::String(id.to_owned()));
    object.insert(
        "title".to_owned(),
        Value::String(if title.is_empty() {
            DEFAULT_SESSION_TITLE.to_owned()
        } else {
            title.to_owned()
        }),
    );
    object.insert("messageCount".to_owned(), Value::from(message_count));
    object.insert(
        "lastMessagePreview".to_owned(),
        Value::String(js_slice(last_content, 140)),
    );
    object.insert("createdAt".to_owned(), Value::String(created_at.to_owned()));
    object.insert("updatedAt".to_owned(), Value::String(updated_at.to_owned()));
    Value::Object(object)
}

fn message_json(id: &str, session_id: &str, role: &str, content: &str, created_at: &str) -> Value {
    let mut object = Map::new();
    object.insert("id".to_owned(), Value::String(id.to_owned()));
    object.insert("sessionId".to_owned(), Value::String(session_id.to_owned()));
    object.insert(
        "role".to_owned(),
        Value::String(if role == "assistant" {
            "assistant".to_owned()
        } else {
            "user".to_owned()
        }),
    );
    object.insert("content".to_owned(), Value::String(content.to_owned()));
    object.insert("createdAt".to_owned(), Value::String(created_at.to_owned()));
    Value::Object(object)
}

fn queue_item(
    id: &str,
    user_id: &str,
    entity_type: &str,
    payload_json: &str,
    payload_sha256: &str,
    status: &str,
    created_at: &str,
    synced_at: Option<&str>,
) -> Value {
    let mut object = Map::new();
    object.insert("id".to_owned(), Value::String(id.to_owned()));
    object.insert("user_id".to_owned(), Value::String(user_id.to_owned()));
    object.insert(
        "entity_type".to_owned(),
        Value::String(entity_type.to_owned()),
    );
    object.insert(
        "payload_json".to_owned(),
        Value::String(payload_json.to_owned()),
    );
    object.insert(
        "payload_sha256".to_owned(),
        Value::String(payload_sha256.to_owned()),
    );
    object.insert("status".to_owned(), Value::String(status.to_owned()));
    object.insert(
        "created_at".to_owned(),
        Value::String(created_at.to_owned()),
    );
    object.insert(
        "synced_at".to_owned(),
        synced_at.map_or(Value::Null, |value| Value::String(value.to_owned())),
    );
    Value::Object(object)
}

#[cfg(test)]
mod tests {
    use super::{clamp_limit, normalize_session_id, AssistantRepository, RestoreOutcome};
    use serde_json::json;

    const DDL: &str = "
        CREATE TABLE assistant_sessions (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE assistant_session_messages (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL, user_id TEXT NOT NULL,
            role TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE offline_semantic_cache (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, question_norm TEXT NOT NULL,
            answer TEXT NOT NULL, source_label TEXT NOT NULL DEFAULT 'Cérebro Local',
            updated_at TEXT NOT NULL
        );
        CREATE TABLE offline_sync_queue (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, entity_type TEXT NOT NULL,
            payload_json TEXT NOT NULL, payload_sha256 TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, synced_at TEXT
        );
        CREATE TABLE assistant_governance_prefs (
            user_id TEXT PRIMARY KEY, autonomy_level TEXT NOT NULL DEFAULT 'semi_autonomous',
            privacy_mode TEXT NOT NULL DEFAULT 'hybrid_redacted', updated_at TEXT NOT NULL
        );
        CREATE TABLE assistant_privacy_audit (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, event TEXT NOT NULL,
            detail TEXT NOT NULL, created_at TEXT NOT NULL
        );
        CREATE TABLE assistant_intent_notifications (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL,
            title TEXT NOT NULL, body TEXT NOT NULL, source_type TEXT, source_id TEXT,
            dedupe_key TEXT, status TEXT NOT NULL DEFAULT 'unread', scheduled_for TEXT,
            created_at TEXT NOT NULL, delivered_at TEXT
        );
        CREATE TABLE assistant_automations (
            id TEXT PRIMARY KEY, status TEXT NOT NULL, trigger_type TEXT DEFAULT 'cron',
            rule_text TEXT DEFAULT '', user_id TEXT DEFAULT 'admin', last_run_at TEXT,
            decided_at TEXT NOT NULL
        );
        CREATE TABLE assistant_automation_runs (
            id TEXT PRIMARY KEY, automation_id TEXT NOT NULL, rule_text TEXT NOT NULL,
            fired_at TEXT NOT NULL, user_id TEXT DEFAULT 'admin',
            status TEXT DEFAULT 'executed', action_kind TEXT DEFAULT '',
            summary_pt TEXT DEFAULT '', outbox_id TEXT
        );
        CREATE TABLE assistant_automation_outbox (
            id TEXT PRIMARY KEY, user_id TEXT NOT NULL,
            automation_id TEXT NOT NULL DEFAULT '', action_kind TEXT NOT NULL,
            payload_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
    ";

    fn seeded() -> (tempfile::TempDir, AssistantRepository) {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("brain.db");
        std::fs::write(&file, []).unwrap();
        let repo = AssistantRepository::writable(&file).unwrap();
        repo.connection().execute_batch(DDL).unwrap();
        (dir, repo)
    }

    #[test]
    fn sessao_id_e_limites_espelham_o_js() {
        assert_eq!(normalize_session_id(" abc "), Some("abc".to_owned()));
        assert_eq!(normalize_session_id("a/b"), None);
        assert_eq!(normalize_session_id(""), None);
        assert_eq!(normalize_session_id(&"a".repeat(129)), None);
        assert_eq!(clamp_limit(0.0, 100, 30), 30);
        assert_eq!(clamp_limit(f64::NAN, 100, 30), 30);
        assert_eq!(clamp_limit(-5.0, 100, 30), 1);
        assert_eq!(clamp_limit(2.9, 100, 30), 2);
        assert_eq!(clamp_limit(500.0, 100, 30), 100);
    }

    #[test]
    fn sessoes_listam_detalham_e_apagam_com_escopo_por_dono() {
        let (_db, repo) = seeded();
        repo.connection()
            .execute_batch(
                "INSERT INTO assistant_sessions VALUES ('s1','ana','Conversa','2026-01-01T00:00:00.000Z','2026-01-02T00:00:00.000Z');
                 INSERT INTO assistant_session_messages VALUES ('m1','s1','ana','user','oi','2026-01-01T00:00:00.000Z');
                 INSERT INTO assistant_session_messages VALUES ('m2','s1','ana','assistant','olá!','2026-01-01T00:00:01.000Z');",
            )
            .unwrap();
        let listed = repo.list_sessions("ana", 30).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["messageCount"], json!(2));
        assert_eq!(listed[0]["lastMessagePreview"], json!("olá!"));
        let keys: Vec<&String> = listed[0].as_object().unwrap().keys().collect();
        assert_eq!(
            keys,
            vec![
                "id",
                "title",
                "messageCount",
                "lastMessagePreview",
                "createdAt",
                "updatedAt"
            ]
        );

        let detail = repo.get_session("ana", "s1", 200).unwrap().unwrap();
        assert_eq!(detail["messages"].as_array().unwrap().len(), 2);
        assert_eq!(detail["messages"][0]["role"], json!("user"));
        assert_eq!(detail["session"]["messageCount"], json!(2));
        assert!(repo.get_session("bia", "s1", 200).unwrap().is_none());
        assert!(
            repo.get_session("ana", "s1", 1).unwrap().unwrap()["messages"]
                .as_array()
                .unwrap()
                .len()
                == 1
        );

        assert!(!repo.delete_session("bia", "s1").unwrap());
        assert!(repo.delete_session("ana", "s1").unwrap());
        assert!(!repo.delete_session("ana", "s1").unwrap());
        assert!(repo.list_sessions("ana", 30).unwrap().is_empty());
    }

    #[test]
    fn governanca_memorias_e_backup_ida_e_volta() {
        let (_db, repo) = seeded();
        assert_eq!(
            repo.get_governance("ana").unwrap(),
            json!({"autonomyLevel":"semi_autonomous","privacyMode":"hybrid_redacted"})
        );
        let prefs = repo
            .set_governance("ana", "assisted", "air_gapped")
            .unwrap();
        assert_eq!(
            prefs,
            json!({"autonomyLevel":"assisted","privacyMode":"air_gapped"})
        );
        assert_eq!(
            repo.list_privacy_audit("ana", 30).unwrap()[0]["event"],
            json!("governance_updated")
        );

        assert_eq!(repo.clear_memories("ana").unwrap(), 0);
        let backup = repo.export_backup("ana").unwrap();
        assert_eq!(backup["version"], json!(1));
        assert_eq!(backup["memories"], json!([]));
        assert!(backup["sha256"].as_str().unwrap().len() == 64);
        assert_eq!(
            repo.restore_backup("ana", &json!({"memories": [], "sha256": "errado"}))
                .unwrap(),
            RestoreOutcome::ShaMismatch
        );
        let restored = repo
            .restore_backup("ana", &json!({"memories": [], "sha256": backup["sha256"]}))
            .unwrap();
        assert_eq!(restored, RestoreOutcome::Restored { restored_count: 0 });
    }

    #[test]
    fn list_timers_nao_falha_quando_schema_ainda_nao_foi_provisionado() {
        let repo = AssistantRepository {
            conn: rusqlite::Connection::open_in_memory().unwrap(),
        };
        assert!(repo.list_timers("ana").unwrap().is_empty());
    }

    #[test]
    fn timers_sao_persistidos_isolados_e_disparados_uma_unica_vez() {
        let (_db, repo) = seeded();
        let timer = repo
            .create_timer(
                "ana",
                300,
                "2099-01-01T00:05:00.000Z",
                "2099-01-01T00:00:00.000Z",
            )
            .unwrap();
        let id = timer["id"].as_str().unwrap();
        assert_eq!(timer["kind"], json!("timer"));
        assert_eq!(repo.list_timers("ana").unwrap().len(), 1);
        assert!(repo.list_timers("outro").unwrap().is_empty());
        assert!(repo.list_notifications("ana", "unread").unwrap().is_empty());
        assert!(repo.list_notifications("ana", "all").unwrap().is_empty());

        assert!(repo
            .claim_due_timers("2099-01-01T00:04:59.999Z")
            .unwrap()
            .is_empty());
        let due = repo.claim_due_timers("2099-01-01T00:05:00.000Z").unwrap();
        assert_eq!(due.len(), 1);
        assert_eq!(due[0]["id"], json!(id));
        assert_eq!(
            repo.claim_due_timers("2099-01-01T00:06:00.000Z")
                .unwrap()
                .len(),
            0
        );
        assert_eq!(
            repo.list_timers("ana").unwrap()[0]["delivered_at"],
            json!("2099-01-01T00:05:00.000Z")
        );
        assert_eq!(repo.list_notifications("ana", "unread").unwrap().len(), 1);
        assert_eq!(repo.list_notifications("ana", "all").unwrap().len(), 1);

        let cancelled = repo
            .create_timer(
                "ana",
                600,
                "2099-01-01T00:10:00.000Z",
                "2099-01-01T00:00:00.000Z",
            )
            .unwrap();
        assert!(repo
            .cancel_timer("ana", cancelled["id"].as_str().unwrap())
            .unwrap());
        assert!(!repo
            .cancel_timer("ana", cancelled["id"].as_str().unwrap())
            .unwrap());
    }

    #[test]
    fn lembretes_agendados_e_itens_de_lista_sao_persistidos_por_usuario() {
        let (_db, repo) = seeded();
        let list_item = repo
            .create_assistant_item(
                "ana",
                "list_item",
                "Item da lista",
                "Comprar pão",
                None,
                "2099-01-01T00:00:00.000Z",
            )
            .unwrap();
        assert_eq!(list_item["kind"], json!("list_item"));
        assert_eq!(repo.list_notifications("ana", "unread").unwrap().len(), 1);
        assert!(repo.list_notifications("bia", "all").unwrap().is_empty());

        let reminder = repo
            .create_assistant_item(
                "ana",
                "reminder",
                "Lembrete",
                "Tomar água",
                Some("2099-01-01T00:05:00.000Z"),
                "2099-01-01T00:00:00.000Z",
            )
            .unwrap();
        assert!(repo
            .list_notifications("ana", "all")
            .unwrap()
            .iter()
            .all(|item| item["id"] != reminder["id"]));
        assert!(repo
            .claim_due_reminders("2099-01-01T00:04:59.999Z")
            .unwrap()
            .is_empty());
        let due = repo
            .claim_due_reminders("2099-01-01T00:05:00.000Z")
            .unwrap();
        assert_eq!(due.len(), 1);
        assert_eq!(due[0]["id"], reminder["id"]);
        assert!(repo
            .claim_due_reminders("2099-01-01T00:06:00.000Z")
            .unwrap()
            .is_empty());
        assert_eq!(repo.list_notifications("ana", "all").unwrap().len(), 2);
    }

    #[test]
    fn fila_notificacoes_e_automacoes_sob_escrita() {
        let (_db, repo) = seeded();
        let item = repo
            .enqueue_offline_action("ana", "nota", &json!({"n":1}))
            .unwrap();
        let id = item["id"].as_str().unwrap().to_owned();
        assert_eq!(repo.list_offline_queue("ana", 100, 0).unwrap().len(), 1);
        assert_eq!(repo.mark_synced("ana", &[id.clone()]).unwrap(), 1);
        assert!(repo.list_offline_queue("ana", 100, 0).unwrap().is_empty());

        repo.connection()
            .execute(
                "INSERT INTO assistant_intent_notifications (id,user_id,kind,title,body,created_at) \
                 VALUES ('n1','ana','k','Título','Corpo','2026-01-01T00:00:00.000Z')",
                [],
            )
            .unwrap();
        assert_eq!(repo.list_notifications("ana", "unread").unwrap().len(), 1);
        assert!(repo.ack_notification("ana", "n1").unwrap());
        assert!(!repo.ack_notification("ana", "n1").unwrap());
        assert_eq!(
            repo.list_notifications("ana", "all").unwrap()[0]["status"],
            json!("read")
        );
        repo.connection()
            .execute(
                "INSERT INTO assistant_intent_notifications (id,user_id,kind,title,body,created_at) \
                 VALUES ('n2','ana','k','T2','C2','2026-01-02T00:00:00.000Z')",
                [],
            )
            .unwrap();
        assert_eq!(repo.ack_all_notifications("ana").unwrap(), 1);

        repo.decide_automation("a1", "approved", "cron", "abrir calculadora", "ana")
            .unwrap();
        assert_eq!(
            repo.list_automations("ana").unwrap()[0]["status"],
            json!("approved")
        );
        repo.connection()
            .execute(
                "INSERT INTO assistant_automation_outbox VALUES ('aout_1','ana','a1','app','{\"type\":\"openApp\"}','pending','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')",
                [],
            )
            .unwrap();
        let outbox = repo.list_outbox("ana", 20).unwrap();
        assert_eq!(outbox[0]["payload"], json!({"type":"openApp"}));
        assert!(repo.ack_outbox_item("ana", "aout_1", "acked").unwrap());
        assert!(!repo.ack_outbox_item("ana", "aout_1", "acked").unwrap());
        assert!(!repo.ack_outbox_item("ana", "invalido", "acked").unwrap());
        assert!(!repo.ack_outbox_item("ana", "aout_2", "bogus").unwrap());
    }

    #[test]
    fn executor_de_automacoes_le_grava_e_conta() {
        let (_db, repo) = seeded();
        repo.decide_automation("a1", "approved", "cron", "abaixar o volume", "ana")
            .unwrap();
        repo.decide_automation("a2", "pending", "cron", "abrir calculadora", "ana")
            .unwrap();

        let row = repo.get_automation("a1", None).unwrap().unwrap();
        assert_eq!(row["id"], json!("a1"));
        assert_eq!(row["status"], json!("approved"));
        assert_eq!(row["rule_text"], json!("abaixar o volume"));
        assert_eq!(row["user_id"], json!("ana"));
        assert!(repo.get_automation("a1", Some("ana")).unwrap().is_some());
        assert!(repo.get_automation("a1", Some("bia")).unwrap().is_none());

        repo.mark_automation_run("a1", "2026-01-02T00:00:00.000Z")
            .unwrap();
        let last_run: Option<String> = repo
            .connection()
            .query_row(
                "SELECT last_run_at FROM assistant_automations WHERE id = 'a1'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(last_run.as_deref(), Some("2026-01-02T00:00:00.000Z"));

        let run_id = repo
            .insert_automation_run(
                "a1",
                "abaixar o volume",
                "2026-01-02T00:00:00.000Z",
                "ana",
                "queued_for_client",
                "volume",
                "Controle de volume (down) enfileirado para o dispositivo.",
                Some("aout_1"),
            )
            .unwrap();
        assert!(run_id.starts_with("run_"));
        let runs = repo.list_automation_runs("ana").unwrap();
        assert_eq!(runs[0]["id"], json!(run_id));
        assert_eq!(runs[0]["outbox_id"], json!("aout_1"));
        assert_eq!(runs[0]["status"], json!("queued_for_client"));

        let outbox_id = repo
            .insert_outbox_item(
                "ana",
                "a1",
                "volume",
                "{\"type\":\"volume\",\"direction\":\"down\"}",
                "2026-01-02T00:00:00.000Z",
            )
            .unwrap();
        assert!(outbox_id.starts_with("aout_"));
        let outbox = repo.list_outbox("ana", 20).unwrap();
        assert_eq!(outbox[0]["id"], json!(outbox_id));
        assert_eq!(
            outbox[0]["payload"],
            json!({"type": "volume", "direction": "down"})
        );

        assert_eq!(repo.count_approved_automations("ana").unwrap(), 1);
        assert_eq!(repo.count_pending_outbox("ana").unwrap(), 1);
        assert_eq!(repo.count_pending_offline_queue("ana").unwrap(), 0);
        repo.enqueue_offline_action("ana", "lembrete", &json!({"text": "x"}))
            .unwrap();
        assert_eq!(repo.count_pending_offline_queue("ana").unwrap(), 1);
    }

    #[test]
    fn leitura_recusa_escrita() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("brain.db");
        std::fs::write(&file, []).unwrap();
        AssistantRepository::writable(&file)
            .unwrap()
            .connection()
            .execute_batch(DDL)
            .unwrap();
        let read = AssistantRepository::read_only(&file).unwrap();
        assert!(read.list_sessions("ana", 30).unwrap().is_empty());
        assert!(read.delete_session("ana", "s1").is_err());
        assert!(read.clear_memories("ana").is_err());
    }
}
