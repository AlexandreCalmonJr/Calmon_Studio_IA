//! Leitura do domínio `sync` (server/routes/syncRouter.ts) — Lote J da Fase 4.
//!
//! O `GET /api/v1/sync/delta` do Express lê as sessões do usuário e as
//! mensagens do branch ativo direto do SQLite (`listChatSessionsForUser` e
//! `getChatSessionMessagesRelational` do `chatRepo.ts`) e complementa a
//! resposta com estado em memória do Node (agentes, skills, mídia, provedores,
//! dispositivos pareados e o fallback de `chatSessions`), que o proxy injeta
//! por headers internos.
//!
//! Este módulo porta fielmente as duas consultas (mesmo `WHERE`, mesma ordem,
//! mesmos limites e mesmos cortes de string do Node) sobre uma conexão
//! READ-ONLY. Nenhuma escrita acontece aqui: o `POST /sync/delta` muta apenas a
//! memória do Node e emite WebSocket, então continua no Express.

use std::path::Path;

use rusqlite::{params, Connection, OpenFlags};
use serde_json::{Map, Value};

use crate::workflows::js_slice;
use crate::StorageError;

/// `chatRepo.ts:269-277` — sessões do usuário com contagem e última mensagem
/// do branch ativo, ordenadas por `pinned DESC, updated_at DESC`.
pub const LIST_CHAT_SESSIONS_FOR_USER_SQL: &str = "\
SELECT s.id, s.title, s.updated_at,
  (SELECT COUNT(*) FROM chat_messages m WHERE m.session_id = s.id AND m.is_active_branch = 1) AS message_count,
  (SELECT m2.content FROM chat_messages m2 WHERE m2.session_id = s.id AND m2.is_active_branch = 1 ORDER BY m2.created_at DESC LIMIT 1) AS last_content
FROM chat_sessions s
WHERE s.user_id = ?1
ORDER BY s.pinned DESC, s.updated_at DESC
LIMIT ?2";

/// `chatRepo.ts:671-673` — mensagens do branch ativo em ordem cronológica.
pub const LIST_CHAT_MESSAGES_RELATIONAL_SQL: &str = "\
SELECT id, session_id, role, content, agent_role, created_at
FROM chat_messages
WHERE session_id = ?1 AND is_active_branch = 1
ORDER BY created_at ASC
LIMIT ?2";

/// Sessão no formato consumido pelo `GET /sync/delta`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncChatSession {
    pub session_id: String,
    pub title: String,
    pub message_count: i64,
    pub last_message_preview: String,
    pub last_activity: String,
}

/// `Math.max(1, Math.min(300, Math.floor(options.limit || 120)))`.
fn safe_session_limit(limit: i64) -> i64 {
    let requested = if limit == 0 { 120 } else { limit };
    requested.clamp(1, 300)
}

/// `Math.max(1, Math.min(1000, Math.floor(limit)))` (o default 250 é do
/// parâmetro JS e só vale para `undefined`, tratado pelo chamador).
fn safe_message_limit(limit: i64) -> i64 {
    limit.clamp(1, 1000)
}

/// Repositório do domínio `sync` sobre uma conexão SQLite READ-ONLY.
#[derive(Debug)]
pub struct SyncRepository {
    conn: Connection,
}

impl SyncRepository {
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

    /// Timestamp ISO-8601 com milissegundos, no mesmo formato de `nowIso()`.
    pub fn now_iso(&self) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })?)
    }

    /// `listChatSessionsForUser(ownerUserId, { limit })`.
    pub fn list_chat_sessions_for_user(
        &self,
        owner_user_id: &str,
        limit: i64,
    ) -> Result<Vec<SyncChatSession>, StorageError> {
        let owner = js_slice(owner_user_id, 64);
        let mut statement = self.conn.prepare_cached(LIST_CHAT_SESSIONS_FOR_USER_SQL)?;
        let rows = statement.query_map(params![owner, safe_session_limit(limit)], |row| {
            let last_content: Option<String> = row.get(4)?;
            Ok(SyncChatSession {
                session_id: row.get(0)?,
                title: row.get(1)?,
                last_activity: row.get(2)?,
                message_count: row.get(3)?,
                // `String(r.last_content || '').slice(0, 140)`.
                last_message_preview: js_slice(&last_content.unwrap_or_default(), 140),
            })
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    /// `getChatSessionMessagesRelational(sessionId, limit)` com a mesma ordem
    /// de campos do objeto devolvido pelo Node.
    pub fn get_chat_session_messages_relational(
        &self,
        session_id: &str,
        limit: i64,
    ) -> Result<Vec<Value>, StorageError> {
        let mut statement = self
            .conn
            .prepare_cached(LIST_CHAT_MESSAGES_RELATIONAL_SQL)?;
        let rows = statement.query_map(params![session_id, safe_message_limit(limit)], |row| {
            let mut message = Map::new();
            message.insert("id".to_owned(), Value::String(row.get(0)?));
            message.insert("session_id".to_owned(), Value::String(row.get(1)?));
            message.insert("role".to_owned(), Value::String(row.get(2)?));
            message.insert("content".to_owned(), Value::String(row.get(3)?));
            let agent_role: Option<String> = row.get(4)?;
            message.insert(
                "agent_role".to_owned(),
                agent_role.map_or(Value::Null, Value::String),
            );
            message.insert("created_at".to_owned(), Value::String(row.get(5)?));
            Ok(Value::Object(message))
        })?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

    async fn seeded(path: &Path) {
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
            "CREATE TABLE chat_sessions (
                id TEXT PRIMARY KEY,
                user_id TEXT NOT NULL,
                title TEXT NOT NULL,
                mode TEXT NOT NULL DEFAULT 'standard',
                pinned INTEGER NOT NULL DEFAULT 0,
                folder_id TEXT,
                project_id TEXT,
                settings_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )",
            "CREATE TABLE chat_messages (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                user_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                agent_role TEXT,
                branch_index INTEGER NOT NULL DEFAULT 0,
                is_active_branch INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL
            )",
        ] {
            sqlx::query(statement).execute(&pool).await.unwrap();
        }
        let sessions = [
            ("s1", "ana", "Primeira", 0, "2026-01-01T00:00:00.000Z"),
            ("s2", "ana", "Fixada", 1, "2026-01-02T00:00:00.000Z"),
            ("s3", "beto", "De outro", 0, "2026-01-03T00:00:00.000Z"),
        ];
        for (id, user, title, pinned, updated) in sessions {
            sqlx::query(
                "INSERT INTO chat_sessions (id, user_id, title, pinned, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            )
            .bind(id)
            .bind(user)
            .bind(title)
            .bind(pinned)
            .bind(updated)
            .execute(&pool)
            .await
            .unwrap();
        }
        for (id, session, role, content, active, created) in [
            (
                "m1",
                "s1",
                "user",
                "primeira",
                1,
                "2026-01-01T00:00:01.000Z",
            ),
            (
                "m2",
                "s1",
                "assistant",
                "resposta",
                1,
                "2026-01-01T00:00:02.000Z",
            ),
            (
                "m3",
                "s1",
                "assistant",
                "inativa",
                0,
                "2026-01-01T00:00:03.000Z",
            ),
            ("m4", "s2", "user", "outra", 1, "2026-01-02T00:00:01.000Z"),
        ] {
            sqlx::query(
                "INSERT INTO chat_messages
                    (id, session_id, user_id, role, content, is_active_branch, created_at)
                 VALUES (?1, ?2, 'ana', ?3, ?4, ?5, ?6)",
            )
            .bind(id)
            .bind(session)
            .bind(role)
            .bind(content)
            .bind(active)
            .bind(created)
            .execute(&pool)
            .await
            .unwrap();
        }
        pool.close().await;
    }

    #[tokio::test]
    async fn lista_sessoes_do_owner_ordenando_por_pinned_e_updated() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        seeded(&path).await;
        let repo = SyncRepository::read_only(&path).unwrap();

        let sessions = repo.list_chat_sessions_for_user("ana", 60).unwrap();
        assert_eq!(
            sessions
                .iter()
                .map(|session| session.session_id.as_str())
                .collect::<Vec<_>>(),
            vec!["s2", "s1"]
        );
        assert_eq!(sessions[1].message_count, 2);
        assert_eq!(sessions[1].last_message_preview, "resposta");
        assert_eq!(sessions[0].last_activity, "2026-01-02T00:00:00.000Z");
    }

    #[tokio::test]
    async fn mensagens_relacionais_so_do_branch_ativo_em_ordem_cronologica() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        seeded(&path).await;
        let repo = SyncRepository::read_only(&path).unwrap();

        let messages = repo.get_chat_session_messages_relational("s1", 40).unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0]["id"], "m1");
        assert_eq!(messages[1]["id"], "m2");
        assert_eq!(messages[1]["agent_role"], Value::Null);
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
                "session_id",
                "role",
                "content",
                "agent_role",
                "created_at"
            ]
        );
    }

    #[tokio::test]
    async fn preview_corta_em_140_unidades_utf16() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("brain.db");
        seeded(&path).await;
        {
            let pool = SqlitePoolOptions::new()
                .max_connections(1)
                .connect_with(SqliteConnectOptions::new().filename(&path))
                .await
                .unwrap();
            sqlx::query("INSERT INTO chat_messages (id, session_id, user_id, role, content, is_active_branch, created_at) VALUES ('m9', 's2', 'ana', 'user', ?1, 1, '2026-01-02T00:00:09.000Z')")
                .bind("ç".repeat(139) + "🚀")
                .execute(&pool)
                .await
                .unwrap();
            pool.close().await;
        }
        let repo = SyncRepository::read_only(&path).unwrap();
        let sessions = repo.list_chat_sessions_for_user("ana", 60).unwrap();
        let s2 = sessions.iter().find(|s| s.session_id == "s2").unwrap();
        // 139 + emoji (2 unidades) = 141 → o emoji é descartado inteiro.
        assert_eq!(s2.last_message_preview.encode_utf16().count(), 139);
    }
}
