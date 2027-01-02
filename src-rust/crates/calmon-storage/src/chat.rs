//! Repositório do domínio `chat` (server/routes/chatRouter.ts) — Lote O.
//!
//! ## Enumeração das 21 rotas
//!
//! | # | Rota | Situação | Motivo |
//! |---|---|---|---|
//! | 1 | `GET /chat/preflight` | adiada | cofre de provedores + conectividade viva do Node |
//! | 2 | `POST /chat/compare` | adiada | IA (inferência em dois modelos) |
//! | 3 | `GET /chat/sessions` | **migrada** | lê `chat_sessions`/`chat_messages` |
//! | 4 | `GET /chat/sessions/:id` | **migrada** | lê o banco + `tasks` da memória do Node |
//! | 5 | `PATCH /chat/sessions/:id` | **migrada sob flag** | grava `chat_sessions` |
//! | 6 | `DELETE /chat/sessions/:id` | **migrada sob flag** | grava `chat_sessions` |
//! | 7 | `POST /chat/sessions/:id/fork` | **migrada sob flag** | copia sessão + mensagens |
//! | 8 | `POST /chat/sessions/:id/branch` | **migrada sob flag** | troca o branch ativo |
//! | 9 | `GET /chat/search` | **migrada** | FTS5 + fallback LIKE |
//! | 10 | `GET /chat/sessions/:id/export` | **migrada** | lê o banco e gera Markdown |
//! | 11 | `POST /chat` | adiada | IA + persistência do turno |
//! | 12 | `POST /chat/stream` | adiada | IA/SSE |
//! | 13 | `GET /chat/runs` | adiada | motor de execuções duráveis (estado do Node) |
//! | 14 | `GET /chat/runs/stats` | adiada | idem |
//! | 15 | `GET /chat/runs/:runId` | adiada | idem |
//! | 16 | `POST /chat/runs/:runId/sandbox` | adiada | sandbox/execução de comando |
//! | 17 | `POST /chat/runs/:runId/resume` | adiada | IA + retomada do motor |
//! | 18 | `GET /chat/runs/:runId/artifacts/:artifactId/download` | adiada | binário (artefato) |
//! | 19 | `GET /tasks` | **migrada** | `tasksList` do Node via header interno |
//! | 20 | `DELETE /tasks/:id` | **migrada sob flag** | remove `app_tasks` vinculada a sessão do usuário |
//! | 21 | `POST /tasks/purge` | adiada | idem (`purged_count = max(mem, db)`) |
//!
//! ## Escopo por dono
//!
//! Todas as consultas de sessão filtram `user_id = <username da sessão>`, como
//! `getOwnerUserId` no Express (`user?.username || 'admin'`). O ``admin`` é o
//! dono legado das linhas sem escopo. É defesa em profundidade (ADR-015).
//!
//! ## Escrita
//!
//! O runtime só abre conexão gravável sob o lease do `calmon-api` (feature
//! `writer`); a equivalência usa CÓPIA de banco com `test-writable`. Toda
//! mutação roda em `BEGIN IMMEDIATE` (ADR-008).

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OpenFlags, Row};
use serde_json::{Map, Value};

use crate::agents::{normalize_owner_user_id, LEGACY_OWNER_USER_ID};
use crate::maestro::is_js_whitespace;
use crate::workflows::{js_slice, js_truthy};
use crate::StorageError;

/// Limite default de `listChatSessionsForUser` quando a rota não passa opções.
pub const SESSIONS_DEFAULT_LIMIT: i64 = 120;
/// Limite de mensagens do branch ativo em `getChatSessionForUser`.
pub const ACTIVE_MESSAGES_LIMIT: i64 = 300;
/// Limite do `searchChatForUser(owner, q, 30)`.
pub const SEARCH_LIMIT: i64 = 30;

const LIST_SESSIONS_SQL: &str = "\
SELECT s.id, s.user_id, s.title, s.mode, s.pinned, s.folder_id, s.project_id, s.settings_json,
       s.created_at, s.updated_at,
  (SELECT COUNT(*) FROM chat_messages m WHERE m.session_id = s.id AND m.is_active_branch = 1) AS message_count,
  (SELECT m2.content FROM chat_messages m2 WHERE m2.session_id = s.id AND m2.is_active_branch = 1 ORDER BY m2.created_at DESC LIMIT 1) AS last_content
FROM chat_sessions s
WHERE ";

const GET_SESSION_SQL: &str = "\
SELECT id, user_id, title, mode, pinned, folder_id, project_id, settings_json, created_at, updated_at
FROM chat_sessions
WHERE id = ?1 AND user_id = ?2";

const ACTIVE_MESSAGES_SQL: &str = "\
SELECT id, session_id, role, content, agent_role, parent_message_id, branch_index, is_active_branch,
       attachments_json, telemetry_json, citations_json, created_at
FROM chat_messages
WHERE session_id = ?1
ORDER BY created_at ASC, rowid ASC
LIMIT ?2";

const SEARCH_FTS_SQL: &str = "\
SELECT m.session_id, s.title, m.role, m.content, m.created_at
FROM chat_messages_fts f
INNER JOIN chat_messages m ON m.rowid = f.rowid
INNER JOIN chat_sessions s ON s.id = m.session_id
WHERE s.user_id = ?1 AND m.is_active_branch = 1
  AND chat_messages_fts MATCH ?2
ORDER BY m.created_at DESC
LIMIT ?3";

const SEARCH_LIKE_SQL: &str = "\
SELECT m.session_id, s.title, m.role, m.content, m.created_at
FROM chat_messages m
INNER JOIN chat_sessions s ON s.id = m.session_id
WHERE s.user_id = ?1 AND m.is_active_branch = 1
  AND (LOWER(m.content) LIKE ?2 OR LOWER(s.title) LIKE ?2)
ORDER BY m.created_at DESC
LIMIT ?3";

const SEARCH_TITLE_SQL: &str = "\
SELECT id AS session_id, title, created_at
FROM chat_sessions
WHERE user_id = ?1 AND LOWER(title) LIKE ?2
ORDER BY created_at DESC
LIMIT ?3";

const EXISTS_MESSAGES_SQL: &str =
    "SELECT 1 FROM chat_messages WHERE session_id = ?1 AND is_active_branch = 1 LIMIT 1";

/// Sessão persistida em `chat_sessions`.
#[derive(Debug, Clone, PartialEq)]
pub struct ChatSessionRecord {
    pub session_id: String,
    pub user_id: String,
    pub title: String,
    pub mode: String,
    pub pinned: bool,
    pub folder_id: Option<String>,
    pub studio_project_id: Option<String>,
    pub settings: Value,
    pub created_at: String,
    pub last_activity: String,
}

impl ChatSessionRecord {
    /// Objeto completo de `getChatSessionForUser` (ordem do Node).
    pub fn to_json(&self, messages: &[Value]) -> Value {
        let mut out = Map::new();
        out.insert(
            "session_id".to_owned(),
            Value::String(self.session_id.clone()),
        );
        out.insert("user_id".to_owned(), Value::String(self.user_id.clone()));
        out.insert("title".to_owned(), Value::String(self.title.clone()));
        out.insert("mode".to_owned(), Value::String(self.mode.clone()));
        out.insert("pinned".to_owned(), Value::Bool(self.pinned));
        out.insert(
            "folder_id".to_owned(),
            self.folder_id.clone().map_or(Value::Null, Value::String),
        );
        out.insert(
            "studio_project_id".to_owned(),
            self.studio_project_id
                .clone()
                .map_or(Value::Null, Value::String),
        );
        out.insert("settings".to_owned(), self.settings.clone());
        out.insert(
            "created_at".to_owned(),
            Value::String(self.created_at.clone()),
        );
        out.insert(
            "last_activity".to_owned(),
            Value::String(self.last_activity.clone()),
        );
        out.insert("messages".to_owned(), Value::Array(messages.to_vec()));
        Value::Object(out)
    }
}

/// Sessão com as mensagens ativas (`getChatSessionForUser`).
#[derive(Debug, Clone, PartialEq)]
pub struct ChatSessionDetail {
    pub record: ChatSessionRecord,
    pub messages: Vec<Value>,
}

/// Linha de `listChatSessionsForUser` com os campos que a rota projeta.
#[derive(Debug, Clone, PartialEq)]
pub struct ChatSessionListRow {
    pub session_id: String,
    pub title: String,
    pub last_message_preview: String,
    pub message_count: i64,
    pub last_activity: String,
    pub mode: String,
    pub pinned: bool,
    pub folder_id: Option<String>,
    pub studio_project_id: Option<String>,
    pub settings: Value,
}

impl ChatSessionListRow {
    /// Item de `GET /chat/sessions` (mesma ordem de chaves do Express).
    pub fn to_response_json(&self) -> Value {
        let mut out = Map::new();
        out.insert(
            "session_id".to_owned(),
            Value::String(self.session_id.clone()),
        );
        out.insert("title".to_owned(), Value::String(self.title.clone()));
        out.insert(
            "first_prompt".to_owned(),
            Value::String(if self.last_message_preview.is_empty() {
                self.title.clone()
            } else {
                self.last_message_preview.clone()
            }),
        );
        out.insert("task_count".to_owned(), Value::from(self.message_count));
        out.insert("message_count".to_owned(), Value::from(self.message_count));
        out.insert(
            "last_activity".to_owned(),
            Value::String(self.last_activity.clone()),
        );
        out.insert("first_intent".to_owned(), Value::String(self.mode.clone()));
        out.insert("pinned".to_owned(), Value::Bool(self.pinned));
        out.insert(
            "folder_id".to_owned(),
            self.folder_id.clone().map_or(Value::Null, Value::String),
        );
        out.insert(
            "studio_project_id".to_owned(),
            self.studio_project_id
                .clone()
                .map_or(Value::Null, Value::String),
        );
        out.insert("settings".to_owned(), self.settings.clone());
        Value::Object(out)
    }
}

/// Projeção de `GET /chat/sessions` (compartilhada por rota e equivalência).
pub fn chat_session_list_response(rows: &[ChatSessionListRow]) -> Vec<Value> {
    rows.iter()
        .map(ChatSessionListRow::to_response_json)
        .collect()
}

/// Patch validado de `PATCH /chat/sessions/:id` (ChatPatchSessionSchema).
#[derive(Debug, Clone, Default)]
pub struct ChatSessionPatch {
    /// `None` = chave ausente; `Some(v)` = presente (inclusive vazio).
    pub title: Option<String>,
    pub pinned: Option<bool>,
    pub folder_id: Option<Option<String>>,
    pub studio_project_id: Option<Option<String>>,
    pub settings: Option<Value>,
}

/// `safeJsonParse(raw, fallback)`: JSON válido ou o fallback.
pub fn parse_json_or(raw: &str, fallback: Value) -> Value {
    serde_json::from_str(raw).unwrap_or(fallback)
}

/// `text.trim()` com o `\s` do JavaScript.
pub fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_whitespace)
}

/// `String.prototype.indexOf` convertido para unidades UTF-16.
pub fn js_index_of(haystack: &str, needle: &str) -> Option<usize> {
    haystack
        .find(needle)
        .map(|byte| haystack[..byte].encode_utf16().count())
}

/// `String.prototype.slice(start, end)` por unidades UTF-16.
///
/// Um par substituto cortado ao meio é descartado inteiro (documentado).
pub fn js_slice_range(text: &str, start: usize, end: usize) -> String {
    let mut units = 0usize;
    let mut out = String::new();
    for character in text.chars() {
        let length = character.len_utf16();
        let begin = units;
        units += length;
        if begin >= start && units <= end {
            out.push(character);
        }
    }
    out
}

/// `String(value)` quando o valor pode ser NULL do SQLite.
fn js_string_opt(value: Option<String>) -> String {
    value.unwrap_or_else(|| "null".to_owned())
}

/// `String(n).padStart`? Não: base 36 minúsculo de `Date.now()`.
fn base36(mut value: u128) -> String {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if value == 0 {
        return "0".to_owned();
    }
    let mut out = Vec::new();
    while value > 0 {
        out.push(DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    out.reverse();
    String::from_utf8(out).expect("base36 é ASCII")
}

/// Sufixo pseudoaleatório no alfabeto do `Math.random().toString(36).slice(2, n)`.
fn random_suffix(length: usize) -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_nanos() as u64)
        .unwrap_or(0);
    let mut seed = nanos ^ COUNTER.fetch_add(0x9e37_79b9_7f4a_7c15, Ordering::Relaxed);
    let mut out = String::with_capacity(length);
    for _ in 0..length {
        // xorshift64*: determinístico o bastante para um id opaco.
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        out.push(DIGITS[(seed % 36) as usize] as char);
    }
    out
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or(0)
}

/// Repositório do domínio `chat`.
#[derive(Debug)]
pub struct ChatRepository {
    conn: Connection,
}

impl ChatRepository {
    /// Abre em modo READ-ONLY (mesma postura do runtime da Fase 4).
    pub fn read_only(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(std::time::Duration::from_millis(5_000))?;
        conn.pragma_update(None, "query_only", true)?;
        Ok(Self { conn })
    }

    /// Abre para escrita (só existe sob lease no runtime ou em teste).
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn writable(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        Ok(Self {
            conn: crate::write_support::open_writable(path)?,
        })
    }

    /// Conexão interna (testes/equivalência).
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    /// `nowIso()` no formato do Node (`toISOString`, milissegundos).
    pub fn now_iso(&self) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })?)
    }

    /// Lista tarefas persistidas, substituindo a projeção transitória de tasksList.
    pub fn list_task_payloads(&self, limit: usize) -> Result<Vec<Value>, StorageError> {
        let mut statement = self
            .conn
            .prepare("SELECT payload_json FROM app_tasks ORDER BY created_at DESC LIMIT ?1")?;
        let rows =
            statement.query_map([limit.clamp(1, 1000) as i64], |row| row.get::<_, String>(0))?;
        let mut tasks = Vec::new();
        for row in rows {
            if let Ok(value) = serde_json::from_str::<Value>(&row?) {
                tasks.push(value);
            }
        }
        Ok(tasks)
    }

    /// Remove uma tarefa somente quando a sessão associada pertence ao usuário.
    /// Tarefas sem sessão ou ligadas a uma sessão de outro usuário não são removidas.
    pub fn delete_task_for_user(
        &self,
        task_id: &str,
        owner_user_id: &str,
    ) -> Result<bool, StorageError> {
        let owner = js_slice(
            if owner_user_id.is_empty() {
                LEGACY_OWNER_USER_ID
            } else {
                owner_user_id
            },
            64,
        );
        let changed = self.conn.execute(
            "DELETE FROM app_tasks
             WHERE task_id = ?1
               AND session_id IN (
                   SELECT id FROM chat_sessions WHERE user_id = ?2
               )",
            rusqlite::params![js_slice(task_id, 128), owner],
        )?;
        Ok(changed > 0)
    }

    /// Lista tarefas da sessão somente se ela pertencer ao usuário autenticado.
    pub fn list_task_payloads_for_session(
        &self,
        session_id: &str,
        owner_user_id: &str,
        limit: usize,
    ) -> Result<Vec<Value>, StorageError> {
        let owner = js_slice(
            if owner_user_id.is_empty() {
                LEGACY_OWNER_USER_ID
            } else {
                owner_user_id
            },
            64,
        );
        let mut statement = self.conn.prepare(
            "SELECT t.payload_json
             FROM app_tasks t
             INNER JOIN chat_sessions s ON s.id = t.session_id
             WHERE t.session_id = ?1 AND s.user_id = ?2
             ORDER BY t.created_at DESC LIMIT ?3",
        )?;
        let rows = statement.query_map(
            rusqlite::params![session_id, owner, limit.clamp(1, 1000) as i64],
            |row| row.get::<_, String>(0),
        )?;
        let mut tasks = Vec::new();
        for row in rows {
            if let Ok(value) = serde_json::from_str::<Value>(&row?) {
                tasks.push(value);
            }
        }
        Ok(tasks)
    }

    // ------------------------------------------------------------------ leituras

    /// `listChatSessionsForUser(owner, { folder_id, project_id, pinned_only })`
    /// com o limite default de 120 (a rota não passa `limit`).
    pub fn list_chat_sessions_for_user(
        &self,
        owner_user_id: &str,
        folder_id: Option<&str>,
        project_id: Option<&str>,
        pinned_only: bool,
    ) -> Result<Vec<ChatSessionListRow>, StorageError> {
        let owner = js_slice(
            if owner_user_id.is_empty() {
                LEGACY_OWNER_USER_ID
            } else {
                owner_user_id
            },
            64,
        );
        let mut sql = String::from(LIST_SESSIONS_SQL);
        let mut clauses = vec!["s.user_id = ?1".to_owned()];
        let mut params_vec: Vec<String> = vec![owner];
        if let Some(folder) = folder_id.filter(|value| !value.is_empty()) {
            clauses.push(format!("s.folder_id = ?{}", params_vec.len() + 1));
            params_vec.push(folder.to_owned());
        }
        if let Some(project) = project_id.filter(|value| !value.is_empty()) {
            clauses.push(format!("s.project_id = ?{}", params_vec.len() + 1));
            params_vec.push(project.to_owned());
        }
        if pinned_only {
            clauses.push("s.pinned = 1".to_owned());
        }
        sql.push_str(&clauses.join(" AND "));
        sql.push_str(" ORDER BY s.pinned DESC, s.updated_at DESC LIMIT ?");
        let limit = SESSIONS_DEFAULT_LIMIT.clamp(1, 300);
        params_vec.push(limit.to_string());

        let mut statement = self.conn.prepare(&sql)?;
        let bound: Vec<&dyn rusqlite::ToSql> = params_vec
            .iter()
            .map(|value| value as &dyn rusqlite::ToSql)
            .collect();
        let rows = statement.query_map(bound.as_slice(), |row| {
            let last_content: Option<String> = row.get(11)?;
            Ok(ChatSessionListRow {
                session_id: row.get(0)?,
                title: row.get(2)?,
                last_message_preview: js_slice(&last_content.unwrap_or_default(), 140),
                message_count: row.get(10)?,
                last_activity: row.get(9)?,
                mode: row.get(3)?,
                pinned: row.get::<_, i64>(4)? != 0,
                folder_id: row.get(5)?,
                studio_project_id: row.get(6)?,
                settings: parse_json_or(&row.get::<_, String>(7)?, Value::Object(Map::new())),
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `getChatSessionForUser(sessionId, owner)` com as mensagens do branch ativo.
    pub fn get_chat_session_for_user(
        &self,
        session_id: &str,
        owner_user_id: &str,
    ) -> Result<Option<ChatSessionDetail>, StorageError> {
        let owner = js_slice(
            if owner_user_id.is_empty() {
                LEGACY_OWNER_USER_ID
            } else {
                owner_user_id
            },
            64,
        );
        let mut statement = self.conn.prepare_cached(GET_SESSION_SQL)?;
        let row = statement.query_row(params![session_id, owner], row_to_session);
        let record = match row {
            Ok(record) => record,
            Err(rusqlite::Error::QueryReturnedNoRows) => return Ok(None),
            Err(err) => return Err(err.into()),
        };
        let messages = self.active_branch_messages(session_id, ACTIVE_MESSAGES_LIMIT)?;
        Ok(Some(ChatSessionDetail { record, messages }))
    }

    /// A sessão tem alguma mensagem no branch ativo? (`getChatSessionMessagesRelational(id, 1).length > 0`)
    pub fn has_relational_messages(&self, session_id: &str) -> Result<bool, StorageError> {
        let mut statement = self.conn.prepare_cached(EXISTS_MESSAGES_SQL)?;
        let mut rows = statement.query(params![session_id])?;
        Ok(rows.next()?.is_some())
    }

    /// `searchChatForUser(owner, query, limit)`: FTS5 → LIKE → complemento por título.
    pub fn search_chat_for_user(
        &self,
        owner_user_id: &str,
        query: &str,
        limit: i64,
    ) -> Result<Vec<Value>, StorageError> {
        let owner = js_slice(
            if owner_user_id.is_empty() {
                LEGACY_OWNER_USER_ID
            } else {
                owner_user_id
            },
            64,
        );
        let needle = js_trim(query).to_lowercase();
        if needle.is_empty() {
            return Ok(Vec::new());
        }
        let safe_limit = limit.clamp(1, 80);
        let fts_tokens: Vec<String> = split_js_whitespace(&needle)
            .filter(|token| !token.is_empty())
            .map(|token| format!("\"{}\"", token.replace('"', "\"\"")))
            .collect();
        let fts_query = fts_tokens.join(" AND ");
        let like_pattern = format!("%{needle}%");

        let mut hits: Vec<SearchHit> = Vec::new();
        if !fts_query.is_empty() {
            // O Express engole qualquer erro do FTS (tabela ausente, sintaxe).
            if let Ok(mut statement) = self.conn.prepare_cached(SEARCH_FTS_SQL) {
                if let Ok(rows) =
                    statement.query_map(params![owner, fts_query, safe_limit], row_to_search_hit)
                {
                    for row in rows.flatten() {
                        hits.push(row);
                    }
                }
            }
        }

        if hits.is_empty() {
            let mut statement = self.conn.prepare_cached(SEARCH_LIKE_SQL)?;
            let rows =
                statement.query_map(params![owner, like_pattern, safe_limit], row_to_search_hit)?;
            for row in rows {
                hits.push(row?);
            }
        }

        // Sessões que casam só pelo título complementam o resultado.
        if hits.len() < safe_limit as usize {
            let mut existing: Vec<String> = hits.iter().map(|hit| hit.session_id.clone()).collect();
            if let Ok(mut statement) = self.conn.prepare_cached(SEARCH_TITLE_SQL) {
                let remaining = safe_limit as usize - hits.len();
                if let Ok(rows) =
                    statement.query_map(params![owner, like_pattern, remaining as i64], |row| {
                        Ok(SearchHit {
                            session_id: row.get(0)?,
                            title: row.get(1)?,
                            role: "system".to_owned(),
                            content: Some(String::new()),
                            created_at: row.get(2)?,
                        })
                    })
                {
                    for row in rows.flatten() {
                        if existing.contains(&row.session_id) {
                            continue;
                        }
                        existing.push(row.session_id.clone());
                        hits.push(row);
                    }
                }
            }
        }

        Ok(hits
            .into_iter()
            .map(|hit| {
                let content = hit.content.unwrap_or_default();
                let lowered = content.to_lowercase();
                let snippet = match js_index_of(&lowered, &needle) {
                    Some(index) => {
                        let start = index.saturating_sub(60);
                        js_slice_range(&content, start, start + 180)
                    }
                    None => js_slice_range(&content, 0, 180),
                };
                let mut out = Map::new();
                out.insert("session_id".to_owned(), Value::String(hit.session_id));
                out.insert(
                    "title".to_owned(),
                    Value::String(if hit.title.is_empty() {
                        "Conversa".to_owned()
                    } else {
                        hit.title
                    }),
                );
                out.insert(
                    "role".to_owned(),
                    Value::String(if hit.role.is_empty() {
                        "assistant".to_owned()
                    } else {
                        hit.role
                    }),
                );
                out.insert("snippet".to_owned(), Value::String(snippet));
                out.insert(
                    "created_at".to_owned(),
                    Value::String(js_string_opt(hit.created_at)),
                );
                Value::Object(out)
            })
            .collect())
    }

    /// `getActiveBranchMessages(sessionId, limit)`.
    pub fn active_branch_messages(
        &self,
        session_id: &str,
        limit: i64,
    ) -> Result<Vec<Value>, StorageError> {
        let safe_limit = limit.clamp(1, 1000);
        let mut statement = self.conn.prepare_cached(ACTIVE_MESSAGES_SQL)?;
        let rows = statement.query_map(params![session_id, safe_limit], |row| {
            let parent: Option<String> = row.get(5)?;
            let active: Option<i64> = row.get(7)?;
            let attachments: String = row.get(8)?;
            let telemetry: Option<String> = row.get(9)?;
            let citations: String = row.get(10)?;
            Ok(RawMessage {
                id: row.get(0)?,
                session_id: row.get(1)?,
                role: row.get(2)?,
                content: row.get(3)?,
                agent_role: row.get(4)?,
                parent_message_id: parent,
                is_active_branch: active.unwrap_or(1) == 1,
                attachments_json: attachments,
                telemetry_json: telemetry,
                citations_json: citations,
                created_at: row.get(11)?,
            })
        })?;
        let mut all = Vec::new();
        for row in rows {
            all.push(row?);
        }

        let mut siblings: HashMap<String, Vec<String>> = HashMap::new();
        for row in &all {
            if let Some(parent) = &row.parent_message_id {
                let key = format!("{parent}::{}", row.role);
                siblings.entry(key).or_default().push(row.id.clone());
            }
        }

        Ok(all
            .into_iter()
            .filter(|row| row.is_active_branch)
            .map(|row| {
                let sibling_list = match &row.parent_message_id {
                    Some(parent) => siblings
                        .get(&format!("{parent}::{}", row.role))
                        .cloned()
                        .unwrap_or_else(|| vec![row.id.clone()]),
                    None => vec![row.id.clone()],
                };
                let branch_index = sibling_list
                    .iter()
                    .position(|id| id == &row.id)
                    .unwrap_or(0);
                let mut out = Map::new();
                out.insert("id".to_owned(), Value::String(row.id));
                out.insert("session_id".to_owned(), Value::String(row.session_id));
                out.insert("role".to_owned(), Value::String(row.role));
                out.insert("content".to_owned(), Value::String(row.content));
                out.insert(
                    "agent_role".to_owned(),
                    row.agent_role.map_or(Value::Null, Value::String),
                );
                out.insert(
                    "parent_message_id".to_owned(),
                    row.parent_message_id.map_or(Value::Null, Value::String),
                );
                out.insert("branch_index".to_owned(), Value::from(branch_index));
                out.insert("branch_count".to_owned(), Value::from(sibling_list.len()));
                out.insert(
                    "sibling_ids".to_owned(),
                    Value::Array(sibling_list.into_iter().map(Value::String).collect()),
                );
                out.insert("is_active_branch".to_owned(), Value::Bool(true));
                out.insert(
                    "attachments".to_owned(),
                    parse_json_or(&row.attachments_json, Value::Array(Vec::new())),
                );
                out.insert(
                    "telemetry".to_owned(),
                    match row.telemetry_json {
                        Some(raw) if !raw.is_empty() => parse_json_or(&raw, Value::Null),
                        _ => Value::Null,
                    },
                );
                out.insert(
                    "citations".to_owned(),
                    parse_json_or(&row.citations_json, Value::Array(Vec::new())),
                );
                out.insert("created_at".to_owned(), Value::String(row.created_at));
                Value::Object(out)
            })
            .collect())
    }

    /// Markdown de `GET /chat/sessions/:id/export` (ou `None` → 404 texto puro).
    pub fn export_session_markdown(
        &self,
        session_id: &str,
        owner_user_id: &str,
    ) -> Result<Option<String>, StorageError> {
        let Some(detail) = self.get_chat_session_for_user(session_id, owner_user_id)? else {
            return Ok(None);
        };
        if detail.messages.is_empty() {
            return Ok(Some("# Conversa vazia".to_owned()));
        }
        let mut parts = Vec::with_capacity(detail.messages.len());
        for message in &detail.messages {
            let role = message.get("role").and_then(Value::as_str).unwrap_or("");
            let content = message.get("content").and_then(Value::as_str).unwrap_or("");
            let label = if role == "user" { "Você" } else { "Calmon IA" };
            parts.push(format!("### {label}\n\n{content}"));
        }
        Ok(Some(format!(
            "# {}\n\n{}",
            detail.record.title,
            parts.join("\n\n---\n\n")
        )))
    }

    // ------------------------------------------------------------------ escritas

    /// `PATCH /chat/sessions/:id`: patch e, se não houver sessão, upsert com os
    /// defaults do Express e novo patch. `None` → 404.
    pub fn patch_chat_session_for_user(
        &self,
        session_id: &str,
        owner_user_id: &str,
        patch: &ChatSessionPatch,
    ) -> Result<Option<Value>, StorageError> {
        if let Some(updated) = self.apply_session_patch(session_id, owner_user_id, patch)? {
            return Ok(Some(updated));
        }
        // upsertChatSessionRecord({ id, user_id, title: title || 'Nova conversa', ... })
        let now = self.now_iso()?;
        let title = match &patch.title {
            Some(title) if !title.is_empty() => title.clone(),
            _ => "Nova conversa".to_owned(),
        };
        self.upsert_chat_session_record(UpsertSession {
            id: session_id,
            user_id: owner_user_id,
            title: &title,
            mode: "standard",
            pinned: Some(patch.pinned.unwrap_or(false)),
            folder_id: Some(
                patch
                    .folder_id
                    .as_ref()
                    .and_then(|value| value.as_deref().filter(|v| !v.is_empty())),
            ),
            project_id: Some(
                patch
                    .studio_project_id
                    .as_ref()
                    .and_then(|value| value.as_deref().filter(|v| !v.is_empty())),
            ),
            settings: Some(
                patch
                    .settings
                    .clone()
                    .unwrap_or_else(|| Value::Object(Map::new())),
            ),
            created_at: &now,
            updated_at: &now,
        })?;
        self.apply_session_patch(session_id, owner_user_id, patch)
    }

    /// Núcleo de `patchChatSessionForUser`.
    fn apply_session_patch(
        &self,
        session_id: &str,
        owner_user_id: &str,
        patch: &ChatSessionPatch,
    ) -> Result<Option<Value>, StorageError> {
        let owner = js_slice(
            if owner_user_id.is_empty() {
                LEGACY_OWNER_USER_ID
            } else {
                owner_user_id
            },
            64,
        );
        let row = {
            let mut statement = self
                .conn
                .prepare_cached("SELECT * FROM chat_sessions WHERE id = ?1 AND user_id = ?2")?;
            let found = statement.query_row(params![session_id, owner], |row| {
                Ok(PatchRow {
                    id: row.get("id")?,
                    title: row.get("title")?,
                    pinned: row.get("pinned")?,
                    folder_id: row.get("folder_id")?,
                    project_id: row.get("project_id")?,
                    settings_json: row.get("settings_json")?,
                })
            });
            match found {
                Ok(row) => row,
                Err(rusqlite::Error::QueryReturnedNoRows) => return Ok(None),
                Err(err) => return Err(err.into()),
            }
        };

        let title = match &patch.title {
            Some(raw) => {
                let sliced = js_slice(js_trim(raw), 200);
                if sliced.is_empty() {
                    row.title.clone()
                } else {
                    sliced
                }
            }
            None => row.title.clone(),
        };
        let pinned = patch.pinned.unwrap_or(row.pinned != 0);
        let folder_id = match &patch.folder_id {
            Some(value) => value
                .as_deref()
                .filter(|v| !v.is_empty())
                .map(|v| js_slice(v, 128)),
            None => row.folder_id.clone(),
        };
        let project_id = match &patch.studio_project_id {
            Some(value) => value
                .as_deref()
                .filter(|v| !v.is_empty())
                .map(|v| js_slice(v, 128)),
            None => row.project_id.clone(),
        };
        let prev_settings = parse_json_or(&row.settings_json, Value::Object(Map::new()));
        let settings = match &patch.settings {
            Some(patch_settings) => {
                let mut merged = js_spread_map(&prev_settings);
                for (key, value) in js_spread_map(patch_settings) {
                    merged.insert(key, value);
                }
                Value::Object(merged)
            }
            None => prev_settings,
        };
        let now = self.now_iso()?;

        self.conn
            .prepare_cached(
                "UPDATE chat_sessions
                 SET title = ?1, pinned = ?2, folder_id = ?3, project_id = ?4, settings_json = ?5, updated_at = ?6
                 WHERE id = ?7 AND user_id = ?8",
            )?
            .execute(params![
                title,
                if pinned { 1 } else { 0 },
                folder_id,
                project_id,
                serde_json::to_string(&settings).unwrap_or_else(|_| "{}".to_owned()),
                now,
                session_id,
                owner,
            ])?;

        let mut out = Map::new();
        out.insert("session_id".to_owned(), Value::String(row.id));
        out.insert("title".to_owned(), Value::String(title));
        out.insert("pinned".to_owned(), Value::Bool(pinned));
        out.insert(
            "folder_id".to_owned(),
            folder_id.map_or(Value::Null, Value::String),
        );
        out.insert(
            "studio_project_id".to_owned(),
            project_id.map_or(Value::Null, Value::String),
        );
        out.insert("settings".to_owned(), settings);
        out.insert("last_activity".to_owned(), Value::String(now));
        Ok(Some(Value::Object(out)))
    }

    /// `deleteChatSessionForUser`: `DELETE` escopado ao dono.
    pub fn delete_chat_session_for_user(
        &self,
        session_id: &str,
        owner_user_id: &str,
    ) -> Result<bool, StorageError> {
        let owner = js_slice(
            if owner_user_id.is_empty() {
                LEGACY_OWNER_USER_ID
            } else {
                owner_user_id
            },
            64,
        );
        let changes = self
            .conn
            .prepare_cached("DELETE FROM chat_sessions WHERE id = ?1 AND user_id = ?2")?
            .execute(params![session_id, owner])?;
        Ok(changes > 0)
    }

    /// `forkChatSessionForUser`: copia a sessão e o branch ativo numa transação.
    pub fn fork_chat_session_for_user(
        &self,
        source_session_id: &str,
        owner_user_id: &str,
        up_to_message_id: Option<&str>,
        new_title: Option<&str>,
    ) -> Result<Option<Value>, StorageError> {
        let Some(source) = self.get_chat_session_for_user(source_session_id, owner_user_id)? else {
            return Ok(None);
        };
        let new_session_id = format!("sess_{}_{}", base36(now_ms()), random_suffix(4));
        let title = match new_title {
            Some(title) if !title.is_empty() => title.to_owned(),
            _ => format!("{} (Ramificação)", source.record.title),
        };
        let title = js_slice(&title, 200);
        let now = self.now_iso()?;

        let mut messages_to_copy: Vec<Value> = source.messages;
        if let Some(up_to) = up_to_message_id.filter(|value| !value.is_empty()) {
            if let Some(index) = messages_to_copy
                .iter()
                .position(|message| message.get("id").and_then(Value::as_str) == Some(up_to))
            {
                messages_to_copy.truncate(index + 1);
            }
        }
        let copied = messages_to_copy.len();

        let tx = crate::write_support::ImmediateTx::begin(&self.conn)?;
        self.upsert_chat_session_record(UpsertSession {
            id: &new_session_id,
            user_id: owner_user_id,
            title: &title,
            mode: &source.record.mode,
            pinned: Some(false),
            folder_id: Some(source.record.folder_id.as_deref()),
            project_id: Some(source.record.studio_project_id.as_deref()),
            settings: Some(source.record.settings.clone()),
            created_at: &now,
            updated_at: &now,
        })?;

        let mut id_map: HashMap<String, String> = HashMap::new();
        for (index, message) in messages_to_copy.iter().enumerate() {
            let original_id = message.get("id").and_then(Value::as_str).unwrap_or("");
            let cloned_id = format!("{new_session_id}_m_{index}_{}", random_suffix(3));
            id_map.insert(original_id.to_owned(), cloned_id.clone());
            let parent = message
                .get("parent_message_id")
                .and_then(Value::as_str)
                .and_then(|parent| id_map.get(parent).cloned());
            self.append_chat_message_record(AppendMessage {
                id: &cloned_id,
                session_id: &new_session_id,
                user_id: owner_user_id,
                role: message
                    .get("role")
                    .and_then(Value::as_str)
                    .unwrap_or("user"),
                content: message.get("content").and_then(Value::as_str).unwrap_or(""),
                agent_role: message.get("agent_role").and_then(Value::as_str),
                parent_message_id: parent.as_deref(),
                branch_index: Some(0),
                is_active_branch: Some(true),
                attachments: message.get("attachments").cloned(),
                telemetry: message.get("telemetry").cloned(),
                citations: message.get("citations").cloned(),
                created_at: message.get("created_at").and_then(Value::as_str),
            })?;
        }
        tx.commit()?;

        let mut out = Map::new();
        out.insert("session_id".to_owned(), Value::String(new_session_id));
        out.insert("title".to_owned(), Value::String(title));
        out.insert("copied_messages".to_owned(), Value::from(copied));
        Ok(Some(Value::Object(out)))
    }

    /// `switchMessageBranchForUser`: reativa a mensagem alvo e desativa os irmãos.
    pub fn switch_message_branch_for_user(
        &self,
        session_id: &str,
        owner_user_id: &str,
        target_message_id: &str,
    ) -> Result<bool, StorageError> {
        let owner = js_slice(
            if owner_user_id.is_empty() {
                LEGACY_OWNER_USER_ID
            } else {
                owner_user_id
            },
            64,
        );
        let owns = self
            .conn
            .prepare_cached("SELECT id FROM chat_sessions WHERE id = ?1 AND user_id = ?2")?
            .query_row(params![session_id, owner], |row| row.get::<_, String>(0))
            .is_ok();
        if !owns {
            return Ok(false);
        }
        let target = self
            .conn
            .prepare_cached(
                "SELECT id, role, parent_message_id FROM chat_messages WHERE id = ?1 AND session_id = ?2",
            )?
            .query_row(params![target_message_id, session_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            });
        let (target_id, target_role, parent) = match target {
            Ok(values) => values,
            Err(rusqlite::Error::QueryReturnedNoRows) => return Ok(false),
            Err(err) => return Err(err.into()),
        };
        let Some(parent) = parent else {
            return Ok(false);
        };

        let tx = crate::write_support::ImmediateTx::begin(&self.conn)?;
        self.conn
            .prepare_cached(
                "UPDATE chat_messages SET is_active_branch = 0
                 WHERE session_id = ?1 AND parent_message_id = ?2 AND role = ?3",
            )?
            .execute(params![session_id, parent, target_role])?;
        self.conn
            .prepare_cached(
                "UPDATE chat_messages SET is_active_branch = 1 WHERE id = ?1 AND session_id = ?2",
            )?
            .execute(params![target_id, session_id])?;
        tx.commit()?;
        Ok(true)
    }

    /// `upsertChatSessionRecord` do `chatRepo.ts` (nunca troca o dono).
    fn upsert_chat_session_record(&self, session: UpsertSession<'_>) -> Result<(), StorageError> {
        let id = js_slice(session.id, 128);
        if id.is_empty() {
            return Ok(());
        }
        let user_id = js_slice(
            if session.user_id.is_empty() {
                "admin"
            } else {
                session.user_id
            },
            64,
        );
        let existing = self
            .conn
            .prepare_cached(
                "SELECT user_id, pinned, folder_id, project_id, settings_json FROM chat_sessions WHERE id = ?1",
            )?
            .query_row(params![id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, String>(4)?,
                ))
            })
            .ok();
        if let Some((existing_owner, ..)) = &existing {
            if existing_owner != &user_id {
                return Ok(());
            }
        }

        let pinned = session
            .pinned
            .map(|value| if value { 1 } else { 0 })
            .unwrap_or_else(|| existing.as_ref().map(|row| row.1).unwrap_or(0));
        let folder_id = session
            .folder_id
            .map(|value| value.filter(|v| !v.is_empty()).map(|v| js_slice(v, 128)))
            .unwrap_or_else(|| existing.as_ref().and_then(|row| row.2.clone()));
        let project_id = session
            .project_id
            .map(|value| value.filter(|v| !v.is_empty()).map(|v| js_slice(v, 128)))
            .unwrap_or_else(|| existing.as_ref().and_then(|row| row.3.clone()));
        let settings_json = session
            .settings
            .map(|value| serde_json::to_string(&value).unwrap_or_else(|_| "{}".to_owned()))
            .unwrap_or_else(|| {
                existing
                    .as_ref()
                    .map(|row| row.4.clone())
                    .filter(|raw| !raw.is_empty())
                    .unwrap_or_else(|| "{}".to_owned())
            });

        self.conn
            .prepare_cached(
                "INSERT INTO chat_sessions
                    (id, user_id, title, mode, pinned, folder_id, project_id, settings_json, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(id) DO UPDATE SET
                   title = excluded.title,
                   mode = excluded.mode,
                   pinned = excluded.pinned,
                   folder_id = excluded.folder_id,
                   project_id = excluded.project_id,
                   settings_json = excluded.settings_json,
                   updated_at = excluded.updated_at",
            )?
            .execute(params![
                id,
                user_id,
                js_slice(if session.title.is_empty() {
                    "Conversa"
                } else {
                    session.title
                }, 200),
                js_slice(if session.mode.is_empty() {
                    "standard"
                } else {
                    session.mode
                }, 32),
                pinned,
                folder_id,
                project_id,
                settings_json,
                session.created_at,
                session.updated_at,
            ])?;
        Ok(())
    }

    /// `appendChatMessageRecord` do `chatRepo.ts`.
    ///
    /// A redação de segredos do Node não é refeita: no fork o conteúdo vem do
    /// banco, já redigido na gravação original (documentado no plano).
    fn append_chat_message_record(
        &self,
        message: AppendMessage<'_>,
    ) -> Result<Option<()>, StorageError> {
        let session_id = js_slice(message.session_id, 128);
        if session_id.is_empty() {
            return Ok(None);
        }
        let now = self.now_iso()?;
        let owner = js_slice(
            if message.user_id.is_empty() {
                LEGACY_OWNER_USER_ID
            } else {
                message.user_id
            },
            64,
        );
        let existing_owner = self
            .conn
            .prepare_cached("SELECT user_id FROM chat_sessions WHERE id = ?1")?
            .query_row(params![session_id], |row| row.get::<_, String>(0))
            .ok();
        if let Some(existing_owner) = &existing_owner {
            if normalize_owner_user_id(existing_owner) != normalize_owner_user_id(&owner) {
                return Ok(None);
            }
        }
        self.conn
            .prepare_cached(
                "INSERT OR IGNORE INTO chat_sessions
                    (id, user_id, title, mode, pinned, folder_id, project_id, settings_json, created_at, updated_at)
                 VALUES (?1, ?2, 'Conversa', 'standard', 0, NULL, NULL, '{}', ?3, ?3)",
            )?
            .execute(params![session_id, owner, now])?;

        let parent_id = message.parent_message_id.map(|value| js_slice(value, 128));
        let mut branch_index = message.branch_index.map(|value| value.max(0)).unwrap_or(0);
        if parent_id.is_some() && message.branch_index.is_none() {
            branch_index = self
                .conn
                .prepare_cached(
                    "SELECT COUNT(*) FROM chat_messages
                     WHERE session_id = ?1 AND parent_message_id = ?2 AND role = ?3",
                )?
                .query_row(
                    params![session_id, parent_id, js_slice(message.role, 32)],
                    |row| row.get::<_, i64>(0),
                )?;
        }
        let is_active = message.is_active_branch.unwrap_or(true);
        if is_active {
            if let Some(parent) = &parent_id {
                self.conn
                    .prepare_cached(
                        "UPDATE chat_messages SET is_active_branch = 0
                         WHERE session_id = ?1 AND parent_message_id = ?2 AND role = ?3",
                    )?
                    .execute(params![session_id, parent, js_slice(message.role, 32)])?;
            }
        }

        let message_id = if message.id.is_empty() {
            format!("msg_{}_{}", now_ms(), random_suffix(4))
        } else {
            js_slice(message.id, 128)
        };
        self.conn
            .prepare_cached(
                "INSERT INTO chat_messages
                    (id, session_id, role, content, agent_role, parent_message_id, branch_index,
                     is_active_branch, attachments_json, telemetry_json, citations_json, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                 ON CONFLICT(id) DO NOTHING",
            )?
            .execute(params![
                message_id,
                session_id,
                js_slice(message.role, 32),
                message.content,
                message.agent_role.map(|value| js_slice(value, 64)),
                parent_id,
                branch_index,
                if is_active { 1 } else { 0 },
                serde_json::to_string(
                    &message
                        .attachments
                        .filter(Value::is_array)
                        .unwrap_or_else(|| Value::Array(Vec::new()))
                )
                .unwrap_or_else(|_| "[]".to_owned()),
                message
                    .telemetry
                    .filter(|value| !value.is_null())
                    .map(
                        |value| serde_json::to_string(&value).unwrap_or_else(|_| "null".to_owned())
                    ),
                serde_json::to_string(
                    &message
                        .citations
                        .filter(Value::is_array)
                        .unwrap_or_else(|| Value::Array(Vec::new()))
                )
                .unwrap_or_else(|_| "[]".to_owned()),
                message.created_at.unwrap_or(&now),
            ])?;
        Ok(Some(()))
    }
    /// `persistChatTurnRelational` de `chatSessionPersistence.ts`: grava a
    /// sessão e as mensagens do usuário/assistente do turno.
    ///
    /// Os ids seguem `<sessão>_u|a_<base36>_<sufixo>`; o sufixo é base36 (o
    /// Node usa hex) e o id é opaco.
    pub fn persist_chat_turn(
        &self,
        input: PersistChatTurnInput<'_>,
    ) -> Result<PersistedTurnIds, StorageError> {
        self.upsert_chat_session_record(UpsertSession {
            id: input.session_id,
            user_id: input.user_id,
            title: input.title,
            mode: input.mode,
            pinned: None,
            folder_id: None,
            project_id: input.project_id.map(Some),
            settings: input.settings,
            created_at: input.updated_at,
            updated_at: input.updated_at,
        })?;
        let stamp = base36_js(now_ms() as u64);
        let session_prefix = js_slice(input.session_id, 128);
        let user_message_id = format!("{session_prefix}_u_{stamp}_{}", random_suffix(4));
        let assistant_message_id = format!("{session_prefix}_a_{stamp}_{}", random_suffix(4));
        self.append_chat_message_record(AppendMessage {
            id: &user_message_id,
            session_id: input.session_id,
            user_id: input.user_id,
            role: "user",
            content: input.user_content,
            agent_role: None,
            parent_message_id: input.parent_message_id,
            branch_index: None,
            is_active_branch: None,
            attachments: input.attachments,
            telemetry: None,
            citations: None,
            created_at: Some(input.updated_at),
        })?;
        self.append_chat_message_record(AppendMessage {
            id: &assistant_message_id,
            session_id: input.session_id,
            user_id: input.user_id,
            role: "assistant",
            content: input.assistant_content,
            agent_role: input.agent_role,
            parent_message_id: Some(&user_message_id),
            branch_index: None,
            is_active_branch: None,
            attachments: None,
            telemetry: input.telemetry,
            citations: input.citations,
            created_at: None,
        })?;
        Ok(PersistedTurnIds {
            user_message_id,
            assistant_message_id,
        })
    }

    /// `recordUsageLedger` de `studioExtensionsRepo.ts`.
    ///
    /// O sufixo do id é base36 (o Node usa hex); o id é opaco.
    pub fn record_usage_ledger(
        &self,
        input: RecordUsageLedgerInput<'_>,
    ) -> Result<String, StorageError> {
        let owner = js_slice(
            if input.owner_user_id.is_empty() {
                "admin"
            } else {
                input.owner_user_id
            },
            64,
        );
        let id = format!("usg_{}", random_suffix(12));
        let prompt_tokens = input.prompt_tokens.max(0);
        let completion_tokens = input.completion_tokens.max(0);
        let total_tokens = (prompt_tokens + completion_tokens).max(input.total_tokens);
        let cost_usd = if input.cost_usd.is_finite() {
            input.cost_usd.max(0.0)
        } else {
            0.0
        };
        let created_at = self.now_iso()?;
        self.conn.execute(
            "INSERT INTO usage_ledger
                (id, owner_user_id, provider, model, prompt_tokens, completion_tokens, total_tokens, cost_usd, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                id,
                owner,
                js_slice(input.provider.unwrap_or("gemini"), 48),
                js_slice(input.model.unwrap_or(""), 120),
                prompt_tokens,
                completion_tokens,
                total_tokens,
                cost_usd,
                created_at,
            ],
        )?;
        Ok(id)
    }

    /// `upsertTaskRecord` do `chatRepo.ts` (tabela `app_tasks` do Node).
    pub fn upsert_task_record(&self, input: UpsertTaskRecordInput<'_>) -> Result<(), StorageError> {
        upsert_task_record_conn(&self.conn, input)
    }
}

/// `upsertTaskRecord` compartilhado por `ChatRepository` e `AgentsRepository`.
pub(crate) fn upsert_task_record_conn(
    conn: &rusqlite::Connection,
    input: UpsertTaskRecordInput<'_>,
) -> Result<(), StorageError> {
    let task_id = js_slice(
        if input.task_id.is_empty() {
            "tsk"
        } else {
            input.task_id
        },
        128,
    );
    let session_id = input.session_id.map(|value| js_slice(value, 128));
    let user_prompt = js_slice(input.user_prompt, 4000);
    let status = js_slice(input.status, 32);
    let payload = serde_json::to_string(input.payload)?;
    let created_at = match input.created_at {
        Some(value) => value.to_owned(),
        None => conn.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
            row.get::<_, String>(0)
        })?,
    };
    conn.execute(
        "INSERT INTO app_tasks (task_id, session_id, user_prompt, status, payload_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(task_id) DO UPDATE SET
           session_id = excluded.session_id,
           user_prompt = excluded.user_prompt,
           status = excluded.status,
           payload_json = excluded.payload_json",
        params![
            task_id,
            session_id,
            user_prompt,
            status,
            payload,
            created_at
        ],
    )?;
    Ok(())
}

/// Ids das mensagens persistidas por [`ChatRepository::persist_chat_turn`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersistedTurnIds {
    /// Id da mensagem do usuário.
    pub user_message_id: String,
    /// Id da mensagem do assistente.
    pub assistant_message_id: String,
}

/// Entrada de [`ChatRepository::persist_chat_turn`].
pub struct PersistChatTurnInput<'a> {
    /// Sessão do turno.
    pub session_id: &'a str,
    /// Dono.
    pub user_id: &'a str,
    /// Título da sessão.
    pub title: &'a str,
    /// `first_intent`/modo da sessão.
    pub mode: &'a str,
    /// `studio_project_id` (gravado como `project_id`).
    pub project_id: Option<&'a str>,
    /// Settings mesclados da sessão.
    pub settings: Option<Value>,
    /// `last_activity` (ISO) usado como `updated_at` e criação da mensagem do usuário.
    pub updated_at: &'a str,
    /// Conteúdo do usuário (já redigido).
    pub user_content: &'a str,
    /// Conteúdo do assistente (já redigido).
    pub assistant_content: &'a str,
    /// Papel do agente na mensagem do assistente.
    pub agent_role: Option<&'a str>,
    /// Mensagem pai da mensagem do usuário.
    pub parent_message_id: Option<&'a str>,
    /// Metadados dos anexos (`[{name,mimeType,kind,sizeBytes}]`).
    pub attachments: Option<Value>,
    /// Telemetria do turno.
    pub telemetry: Option<Value>,
    /// Citações do projeto.
    pub citations: Option<Value>,
}

/// Entrada de [`ChatRepository::record_usage_ledger`].
pub struct RecordUsageLedgerInput<'a> {
    /// Dono.
    pub owner_user_id: &'a str,
    /// Provedor (default `gemini`).
    pub provider: Option<&'a str>,
    /// Modelo.
    pub model: Option<&'a str>,
    /// Tokens de entrada.
    pub prompt_tokens: i64,
    /// Tokens de saída.
    pub completion_tokens: i64,
    /// Total informado pelo provedor (o gravado é `max(prompt+completion, total)`).
    pub total_tokens: i64,
    /// Custo em USD.
    pub cost_usd: f64,
}

/// Entrada de [`ChatRepository::upsert_task_record`].
pub struct UpsertTaskRecordInput<'a> {
    /// `task_id` (ou `id`).
    pub task_id: &'a str,
    /// Sessão.
    pub session_id: Option<&'a str>,
    /// Pedido do usuário (já redigido).
    pub user_prompt: &'a str,
    /// Status.
    pub status: &'a str,
    /// Payload completo da tarefa.
    pub payload: &'a Value,
    /// Criação (default agora).
    pub created_at: Option<&'a str>,
}

/// `Date.now().toString(36)`.
fn base36_js(mut value: u64) -> String {
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if value == 0 {
        return "0".to_owned();
    }
    let mut out = Vec::new();
    while value > 0 {
        out.push(DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

struct UpsertSession<'a> {
    id: &'a str,
    user_id: &'a str,
    title: &'a str,
    mode: &'a str,
    pinned: Option<bool>,
    folder_id: Option<Option<&'a str>>,
    project_id: Option<Option<&'a str>>,
    settings: Option<Value>,
    created_at: &'a str,
    updated_at: &'a str,
}

struct AppendMessage<'a> {
    id: &'a str,
    session_id: &'a str,
    user_id: &'a str,
    role: &'a str,
    content: &'a str,
    agent_role: Option<&'a str>,
    parent_message_id: Option<&'a str>,
    branch_index: Option<i64>,
    is_active_branch: Option<bool>,
    attachments: Option<Value>,
    telemetry: Option<Value>,
    citations: Option<Value>,
    created_at: Option<&'a str>,
}

struct RawMessage {
    id: String,
    session_id: String,
    role: String,
    content: String,
    agent_role: Option<String>,
    parent_message_id: Option<String>,
    is_active_branch: bool,
    attachments_json: String,
    telemetry_json: Option<String>,
    citations_json: String,
    created_at: String,
}

struct PatchRow {
    id: String,
    title: String,
    pinned: i64,
    folder_id: Option<String>,
    project_id: Option<String>,
    settings_json: String,
}

struct SearchHit {
    session_id: String,
    title: String,
    role: String,
    content: Option<String>,
    created_at: Option<String>,
}

fn row_to_session(row: &Row<'_>) -> rusqlite::Result<ChatSessionRecord> {
    Ok(ChatSessionRecord {
        session_id: row.get(0)?,
        user_id: row.get(1)?,
        title: row.get(2)?,
        mode: row.get(3)?,
        pinned: row.get::<_, i64>(4)? != 0,
        folder_id: row.get(5)?,
        studio_project_id: row.get(6)?,
        settings: parse_json_or(&row.get::<_, String>(7)?, Value::Object(Map::new())),
        created_at: row.get(8)?,
        last_activity: row.get(9)?,
    })
}

fn row_to_search_hit(row: &Row<'_>) -> rusqlite::Result<SearchHit> {
    Ok(SearchHit {
        session_id: row.get(0)?,
        title: row.get::<_, Option<String>>(1)?.unwrap_or_default(),
        role: row.get::<_, Option<String>>(2)?.unwrap_or_default(),
        content: row.get(3)?,
        created_at: row.get(4)?,
    })
}

/// `str.split(/\s+/)` com o `\s` do JavaScript (sem tokens vazios).
fn split_js_whitespace(text: &str) -> impl Iterator<Item = &str> {
    text.split(is_js_whitespace)
        .filter(|token| !token.is_empty())
}

/// `{ ...value }` do JavaScript para os tipos JSON.
fn js_spread_map(value: &Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map.clone(),
        Value::Array(items) => items
            .iter()
            .enumerate()
            .map(|(index, item)| (index.to_string(), item.clone()))
            .collect(),
        Value::String(text) => text
            .chars()
            .enumerate()
            .map(|(index, character)| (index.to_string(), Value::String(character.to_string())))
            .collect(),
        _ => Map::new(),
    }
}

/// `GET /tasks`: projeção da `tasksList` com os mesmos defaults do Express.
pub fn map_tasks_list(tasks: &[Value]) -> Vec<Value> {
    tasks
        .iter()
        .enumerate()
        .map(|(index, task)| {
            let object = task.as_object();
            let mut out = object.cloned().unwrap_or_default();
            let id = object
                .and_then(|map| map.get("id"))
                .filter(|value| js_truthy(value))
                .or_else(|| {
                    object
                        .and_then(|map| map.get("task_id"))
                        .filter(|value| js_truthy(value))
                })
                .map(crate::workflows::js_string)
                .unwrap_or_else(|| format!("task_{index}"));
            let task_id = object
                .and_then(|map| map.get("task_id"))
                .filter(|value| js_truthy(value))
                .or_else(|| {
                    object
                        .and_then(|map| map.get("id"))
                        .filter(|value| js_truthy(value))
                })
                .map(crate::workflows::js_string)
                .unwrap_or_else(|| format!("task_{index}"));
            let prompt = object
                .and_then(|map| map.get("prompt"))
                .filter(|value| js_truthy(value))
                .or_else(|| {
                    object
                        .and_then(|map| map.get("user_prompt"))
                        .filter(|value| js_truthy(value))
                })
                .map(crate::workflows::js_string)
                .unwrap_or_default();
            let intent = object
                .and_then(|map| map.get("intent"))
                .filter(|value| js_truthy(value))
                .or_else(|| {
                    object
                        .and_then(|map| map.get("classified_intent"))
                        .filter(|value| js_truthy(value))
                })
                .map(crate::workflows::js_string)
                .unwrap_or_else(|| "planejamento".to_owned());
            let completed = match object.and_then(|map| map.get("is_completed")) {
                Some(Value::Bool(flag)) => *flag,
                _ => {
                    object
                        .and_then(|map| map.get("status"))
                        .and_then(Value::as_str)
                        == Some("completed")
                }
            };
            out.insert("id".to_owned(), Value::String(id));
            out.insert("task_id".to_owned(), Value::String(task_id));
            out.insert("prompt".to_owned(), Value::String(prompt));
            out.insert("intent".to_owned(), Value::String(intent));
            out.insert("is_completed".to_owned(), Value::Bool(completed));
            Value::Object(out)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const T1: &str = "2026-01-01T00:00:00.000Z";
    const T2: &str = "2026-01-02T00:00:00.000Z";

    fn seeded() -> (tempfile::TempDir, ChatRepository) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        std::fs::write(&path, []).unwrap();
        let repo = ChatRepository::writable(&path).unwrap();
        repo.connection()
            .execute_batch(
                "CREATE TABLE chat_sessions (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL DEFAULT 'admin',
                    title TEXT NOT NULL,
                    mode TEXT NOT NULL DEFAULT 'standard',
                    pinned INTEGER NOT NULL DEFAULT 0,
                    folder_id TEXT,
                    project_id TEXT,
                    settings_json TEXT NOT NULL DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                 );
                 CREATE TABLE chat_messages (
                    id TEXT PRIMARY KEY,
                    session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    agent_role TEXT,
                    parent_message_id TEXT,
                    branch_index INTEGER NOT NULL DEFAULT 0,
                    is_active_branch INTEGER NOT NULL DEFAULT 1,
                    attachments_json TEXT NOT NULL DEFAULT '[]',
                    telemetry_json TEXT,
                    citations_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL
                 );
                 CREATE TABLE app_tasks (
                    task_id TEXT PRIMARY KEY,
                    session_id TEXT,
                    user_prompt TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'completed',
                    payload_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                 );
                 CREATE VIRTUAL TABLE chat_messages_fts USING fts5(
                    session_id UNINDEXED, content, content='chat_messages', content_rowid='rowid', tokenize='unicode61'
                 );
                 CREATE TRIGGER chat_messages_ai AFTER INSERT ON chat_messages BEGIN
                    INSERT INTO chat_messages_fts(rowid, session_id, content) VALUES (new.rowid, new.session_id, new.content);
                 END;
                 CREATE TRIGGER chat_messages_ad AFTER DELETE ON chat_messages BEGIN
                    INSERT INTO chat_messages_fts(chat_messages_fts, rowid, session_id, content) VALUES ('delete', old.rowid, old.session_id, old.content);
                 END;",
            )
            .unwrap();
        (dir, repo)
    }

    fn seed_rows(repo: &ChatRepository) {
        repo.connection()
            .execute_batch(&format!(
                "INSERT INTO chat_sessions (id, user_id, title, created_at, updated_at) VALUES
                    ('s1', 'ana', 'Primeira', '{T1}', '{T1}'),
                    ('s2', 'ana', 'Fixada', '{T2}', '{T2}'),
                    ('s3', 'beto', 'De outro', '{T2}', '{T2}');
                 INSERT INTO chat_messages (id, session_id, role, content, parent_message_id, is_active_branch, created_at) VALUES
                    ('m1', 's1', 'user', 'pergunta antiga', NULL, 1, '2026-01-01T00:00:01.000Z'),
                    ('m2', 's1', 'assistant', 'resposta antiga', 'm1', 1, '2026-01-01T00:00:02.000Z'),
                    ('m3', 's1', 'assistant', 'ramo inativo', 'm1', 0, '2026-01-01T00:00:03.000Z'),
                    ('m4', 's3', 'user', 'do beto', NULL, 1, '2026-01-02T00:00:01.000Z');"
            ))
            .unwrap();
    }

    #[test]
    fn tarefas_persistidas_sao_filtradas_por_sessao_e_dono() {
        let (_dir, repo) = seeded();
        seed_rows(&repo);
        repo.connection().execute_batch(
            "INSERT INTO app_tasks (task_id, session_id, user_prompt, status, payload_json, created_at) VALUES
             ('t1', 's1', 'tarefa da Ana', 'completed', '{\"id\":\"t1\",\"status\":\"completed\"}', '2026-01-01T00:00:00.000Z'),
             ('t2', 's3', 'tarefa do Beto', 'pending', '{\"id\":\"t2\",\"status\":\"pending\"}', '2026-01-02T00:00:00.000Z')"
        ).unwrap();

        assert_eq!(repo.list_task_payloads(250).unwrap().len(), 2);
        let ana = repo
            .list_task_payloads_for_session("s1", "ana", 50)
            .unwrap();
        assert_eq!(ana.len(), 1);
        assert_eq!(ana[0]["id"], "t1");
        assert!(repo
            .list_task_payloads_for_session("s3", "ana", 50)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn lista_sessoes_do_owner_com_filtros() {
        let (_dir, repo) = seeded();
        seed_rows(&repo);
        let all = repo
            .list_chat_sessions_for_user("ana", None, None, false)
            .unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].session_id, "s2", "pinned/updated primeiro");
        let pinned = repo
            .list_chat_sessions_for_user("ana", None, None, true)
            .unwrap();
        assert_eq!(pinned.len(), 0);
        assert_eq!(
            repo.list_chat_sessions_for_user("beto", None, None, false)
                .unwrap()
                .len(),
            1
        );
        assert!(repo
            .list_chat_sessions_for_user("ninguem", None, None, false)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn detalhe_do_branch_ativo_com_metadados_de_ramo() {
        let (_dir, repo) = seeded();
        seed_rows(&repo);
        let detail = repo
            .get_chat_session_for_user("s1", "ana")
            .unwrap()
            .unwrap();
        assert_eq!(detail.record.title, "Primeira");
        assert_eq!(detail.messages.len(), 2);
        assert_eq!(detail.messages[0]["id"], "m1");
        assert_eq!(
            detail.messages[1]["sibling_ids"],
            serde_json::json!(["m2", "m3"])
        );
        assert_eq!(detail.messages[1]["branch_count"], 2);
        assert!(repo
            .get_chat_session_for_user("s1", "beto")
            .unwrap()
            .is_none());
    }

    #[test]
    fn exporta_markdown_ou_none() {
        let (_dir, repo) = seeded();
        seed_rows(&repo);
        let markdown = repo.export_session_markdown("s1", "ana").unwrap().unwrap();
        assert_eq!(
            markdown,
            "# Primeira\n\n### Você\n\npergunta antiga\n\n---\n\n### Calmon IA\n\nresposta antiga"
        );
        assert!(repo
            .export_session_markdown("s1", "beto")
            .unwrap()
            .is_none());
    }

    #[test]
    fn busca_por_conteudo_e_titulo_escopada_ao_owner() {
        let (_dir, repo) = seeded();
        seed_rows(&repo);
        let hits = repo.search_chat_for_user("ana", "resposta", 30).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0]["session_id"], "s1");
        assert!(hits[0]["snippet"].as_str().unwrap().contains("resposta"));
        let by_title = repo.search_chat_for_user("ana", "fixada", 30).unwrap();
        assert_eq!(by_title.len(), 1);
        assert_eq!(by_title[0]["role"], "system");
        assert!(repo
            .search_chat_for_user("beto", "resposta", 30)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn patch_cria_sessao_quando_ausente_e_respeita_o_dono() {
        let (_dir, repo) = seeded();
        seed_rows(&repo);
        let patch = ChatSessionPatch {
            title: Some("Renomeada".to_owned()),
            pinned: Some(true),
            ..ChatSessionPatch::default()
        };
        let updated = repo
            .patch_chat_session_for_user("s1", "ana", &patch)
            .unwrap()
            .unwrap();
        assert_eq!(updated["title"], "Renomeada");
        assert_eq!(updated["pinned"], true);

        let created = repo
            .patch_chat_session_for_user("nova", "ana", &ChatSessionPatch::default())
            .unwrap()
            .unwrap();
        assert_eq!(created["title"], "Nova conversa");

        // Sessão de outro dono: o upsert nunca troca o dono; 404.
        assert!(repo
            .patch_chat_session_for_user("s3", "ana", &patch)
            .unwrap()
            .is_none());
    }

    #[test]
    fn delete_escopado_ao_dono() {
        let (_dir, repo) = seeded();
        seed_rows(&repo);
        assert!(!repo.delete_chat_session_for_user("s1", "beto").unwrap());
        assert!(repo.delete_chat_session_for_user("s1", "ana").unwrap());
        assert!(!repo.delete_chat_session_for_user("s1", "ana").unwrap());
    }

    #[test]
    fn fork_copia_sessao_e_mensagens_ate_o_corte() {
        let (_dir, repo) = seeded();
        seed_rows(&repo);
        let forked = repo
            .fork_chat_session_for_user("s1", "ana", Some("m1"), Some("Cópia"))
            .unwrap()
            .unwrap();
        assert_eq!(forked["title"], "Cópia");
        assert_eq!(forked["copied_messages"], 1);
        let new_id = forked["session_id"].as_str().unwrap();
        let detail = repo
            .get_chat_session_for_user(new_id, "ana")
            .unwrap()
            .unwrap();
        assert_eq!(detail.messages.len(), 1);
        assert_eq!(detail.messages[0]["content"], "pergunta antiga");
        assert!(repo
            .fork_chat_session_for_user("s1", "beto", None, None)
            .unwrap()
            .is_none());
    }

    #[test]
    fn branch_troca_a_mensagem_ativa() {
        let (_dir, repo) = seeded();
        seed_rows(&repo);
        assert!(repo
            .switch_message_branch_for_user("s1", "ana", "m3")
            .unwrap());
        let detail = repo
            .get_chat_session_for_user("s1", "ana")
            .unwrap()
            .unwrap();
        assert_eq!(detail.messages.len(), 2);
        assert_eq!(detail.messages[1]["id"], "m3");
        // m1 não tem pai: não é um ramo alternável.
        assert!(!repo
            .switch_message_branch_for_user("s1", "ana", "m1")
            .unwrap());
        assert!(!repo
            .switch_message_branch_for_user("s1", "beto", "m3")
            .unwrap());
    }

    #[test]
    fn projecao_de_tasks_espelha_o_express() {
        let tasks = vec![
            serde_json::json!({"task_id":"t1","user_prompt":"fazer","status":"completed","extra":1}),
            serde_json::json!({"id":"t2","prompt":"outra","intent":"codigo","is_completed":false}),
            serde_json::json!({}),
        ];
        let mapped = map_tasks_list(&tasks);
        assert_eq!(mapped[0]["id"], "t1");
        assert_eq!(mapped[0]["prompt"], "fazer");
        assert_eq!(mapped[0]["intent"], "planejamento");
        assert_eq!(mapped[0]["is_completed"], true);
        assert_eq!(mapped[0]["extra"], 1);
        assert_eq!(mapped[1]["task_id"], "t2");
        assert_eq!(mapped[1]["is_completed"], false);
        assert_eq!(mapped[2]["id"], "task_2");
        assert_eq!(mapped[2]["prompt"], "");
    }
}
