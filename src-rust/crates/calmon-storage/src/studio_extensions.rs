//! Repositório do domínio `studio-extensions` (Fase 4/5, Lote M).
//!
//! Espelha o caminho Node:
//! - `server/routes/studioExtensionsRouter.ts` (28 rotas);
//! - `server/brain/repos/studioExtensionsRepo.ts` (pastas, projetos, prompts,
//!   versões de artefato, cotas/ledger e preferências de estúdio);
//! - `server/security/teamQuotas.ts` (avaliação de cotas);
//! - `server/studios/chatStudioLogic.ts::extractPromptVariables`;
//! - `server/brain/pgvectorSchema.ts` (constantes e prontidão PostgreSQL).
//!
//! O runtime é READ-ONLY por padrão; as operações de escrita só existem com a
//! conexão gravável aberta sob lease pelo `calmon-api` (ADR-008).

use std::path::Path;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde_json::{Map, Value};

use crate::knowledge::js_number;
use crate::maestro::{js_number_json, js_to_fixed};
use crate::workflows::{js_slice, js_string, js_truthy};
use crate::write_support::ImmediateTx;
use crate::StorageError;

/// `PGVECTOR_SCHEMA_VERSION` de `server/brain/pgvectorSchema.ts:7`.
pub const PGVECTOR_SCHEMA_VERSION: &str = "2.3.0-pgvector";

/// `PGVECTOR_MIGRATION_SQL` de `server/brain/pgvectorSchema.ts:9-126`.
pub const PGVECTOR_MIGRATION_SQL: &str = r#"-- Calmon Studio — Schema PostgreSQL + pgvector (2.3.0-pgvector)
-- Execute em um banco PostgreSQL 15+ com extensão pgvector habilitada.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS chat_folders (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#3b82f6',
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_chat_folders_owner ON chat_folders(owner_user_id, position);

CREATE TABLE IF NOT EXISTS studio_projects (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  system_instructions TEXT NOT NULL DEFAULT '',
  default_model TEXT NOT NULL DEFAULT '',
  default_agent_role TEXT NOT NULL DEFAULT 'calmon_master',
  color TEXT NOT NULL DEFAULT '#3b82f6',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_studio_projects_owner ON studio_projects(owner_user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS studio_project_documents (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES studio_projects(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'markdown',
  content TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_studio_docs_project ON studio_project_documents(project_id, owner_user_id);

CREATE TABLE IF NOT EXISTS studio_project_chunks (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES studio_project_documents(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES studio_projects(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL DEFAULT 0,
  content TEXT NOT NULL,
  embedding vector(768),
  embedding_model TEXT NOT NULL DEFAULT 'gemini-embedding-2',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_studio_chunks_project ON studio_project_chunks(project_id, owner_user_id);
CREATE INDEX IF NOT EXISTS idx_pg_studio_chunks_embedding_hnsw
  ON studio_project_chunks USING hnsw (embedding vector_cosine_ops);

CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT 'Nova conversa',
  mode TEXT NOT NULL DEFAULT 'standard',
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  folder_id TEXT REFERENCES chat_folders(id) ON DELETE SET NULL,
  project_id TEXT REFERENCES studio_projects(id) ON DELETE SET NULL,
  settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_chat_sessions_user ON chat_sessions(user_id, pinned DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  agent_role TEXT,
  parent_message_id TEXT,
  branch_index INTEGER NOT NULL DEFAULT 0,
  is_active_branch BOOLEAN NOT NULL DEFAULT TRUE,
  attachments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  telemetry_json JSONB,
  citations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_chat_messages_session ON chat_messages(session_id, created_at ASC);

CREATE TABLE IF NOT EXISTS user_quotas (
  owner_user_id TEXT PRIMARY KEY,
  daily_request_limit INTEGER NOT NULL DEFAULT 250,
  monthly_cost_limit_usd NUMERIC(12, 4) NOT NULL DEFAULT 25.0000,
  max_tokens_per_request INTEGER NOT NULL DEFAULT 32000,
  enforcement_mode TEXT NOT NULL DEFAULT 'enforce',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS usage_ledger (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'gemini',
  model TEXT NOT NULL DEFAULT '',
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd NUMERIC(12, 6) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_usage_ledger_owner_date ON usage_ledger(owner_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS studio_module_usage (
  owner_user_id TEXT NOT NULL,
  module_id TEXT NOT NULL,
  open_count INTEGER NOT NULL DEFAULT 0,
  is_favorite BOOLEAN NOT NULL DEFAULT FALSE,
  last_opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (owner_user_id, module_id)
);
"#;

/// `DEFAULT_USER_QUOTA` de `teamQuotas.ts:32-37`.
pub const DEFAULT_DAILY_REQUEST_LIMIT: f64 = 250.0;
pub const DEFAULT_MONTHLY_COST_LIMIT_USD: f64 = 25.0;
pub const DEFAULT_MAX_TOKENS_PER_REQUEST: f64 = 32_000.0;

// ---------------------------------------------------------------------------
// SQL das rotas migradas (mesmas consultas do repositório Node).
// ---------------------------------------------------------------------------

pub const LIST_FOLDERS_SQL: &str =
    "SELECT id, owner_user_id, name, color, position, created_at, updated_at \
     FROM chat_folders WHERE owner_user_id = ? ORDER BY position ASC, created_at ASC";
pub const LIST_PROJECTS_SQL: &str = "SELECT p.*, \
       (SELECT COUNT(*) FROM studio_project_documents d WHERE d.project_id = p.id) AS document_count \
     FROM studio_projects p WHERE p.owner_user_id = ? ORDER BY p.updated_at DESC";
pub const GET_PROJECT_SQL: &str =
    "SELECT * FROM studio_projects WHERE id = ? AND owner_user_id = ?";
pub const LIST_PROJECT_DOCUMENTS_SQL: &str = "SELECT d.id, d.project_id, d.owner_user_id, d.title, d.source_type, d.content, d.size_bytes, d.created_at, \
       (SELECT COUNT(*) FROM studio_project_chunks c WHERE c.doc_id = d.id) AS chunk_count, \
       (SELECT c2.embedding_model FROM studio_project_chunks c2 WHERE c2.doc_id = d.id LIMIT 1) AS embedding_model \
     FROM studio_project_documents d \
     WHERE d.project_id = ? AND d.owner_user_id = ? ORDER BY d.created_at DESC";
pub const LIST_PROMPTS_SQL: &str = "SELECT * FROM prompt_templates WHERE owner_user_id = ? \
     ORDER BY usage_count DESC, updated_at DESC";
pub const LIST_PROMPT_VERSIONS_OWNED_SQL: &str =
    "SELECT id FROM prompt_templates WHERE id = ? AND owner_user_id = ?";
pub const LIST_PROMPT_VERSIONS_SQL: &str =
    "SELECT id, prompt_id, version_number, content, variables_json, change_note, created_at \
     FROM prompt_versions WHERE prompt_id = ? ORDER BY version_number DESC";
pub const LIST_ARTIFACT_VERSIONS_SQL: &str = "SELECT id, artifact_id, owner_user_id, session_id, version_number, title, kind, language, content, edit_note, created_at \
     FROM artifact_versions WHERE artifact_id = ? AND owner_user_id = ? ORDER BY version_number DESC";
pub const LIST_PREFERENCES_SQL: &str = "SELECT module_id, open_count, is_favorite, last_opened_at \
     FROM studio_module_usage WHERE owner_user_id = ? \
     ORDER BY is_favorite DESC, open_count DESC, last_opened_at DESC";
pub const LIST_QUOTA_OWNERS_SQL: &str =
    "SELECT owner_user_id FROM user_quotas ORDER BY updated_at DESC LIMIT 100";

/// Repositório do domínio `studio-extensions` sobre uma conexão SQLite local.
#[derive(Debug)]
pub struct StudioExtensionsRepository {
    conn: Connection,
}

impl StudioExtensionsRepository {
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

    /// Abre para escrita: teste/equivalência (`test-writable`) ou runtime com
    /// lease (`writer`, habilitado pelo calmon-api).
    #[cfg(any(test, feature = "test-writable", feature = "writer"))]
    pub fn writable(path: impl AsRef<Path>) -> Result<Self, StorageError> {
        Ok(Self {
            conn: crate::write_support::open_writable(path)?,
        })
    }

    /// Conexão subjacente (teste/equivalência).
    pub fn connection(&self) -> &Connection {
        &self.conn
    }

    /// `nowIso()`: `new Date().toISOString()` pelo próprio SQLite.
    pub fn now_iso(&self) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", [], |row| {
                row.get(0)
            })?)
    }

    /// Hex aleatório do próprio SQLite (`randomblob`), como `randomBytes(n)`.
    fn random_hex(&self, bytes: u32) -> Result<String, StorageError> {
        Ok(self
            .conn
            .query_row("SELECT lower(hex(randomblob(?1)))", [bytes], |row| {
                row.get(0)
            })?)
    }

    // ---------------------------------------------------------------- pastas

    /// `listFolders(owner)`.
    pub fn list_folders(&self, owner: &str) -> Result<Value, StorageError> {
        let owner = owner_slice(owner);
        let mut stmt = self.conn.prepare_cached(LIST_FOLDERS_SQL)?;
        let mut rows = stmt.query([&owner])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let mut item = Map::new();
            item.insert("id".to_owned(), Value::from(row.get::<_, String>(0)?));
            item.insert(
                "owner_user_id".to_owned(),
                Value::from(row.get::<_, String>(1)?),
            );
            item.insert("name".to_owned(), Value::from(row.get::<_, String>(2)?));
            item.insert("color".to_owned(), Value::from(row.get::<_, String>(3)?));
            item.insert("position".to_owned(), Value::from(row.get::<_, i64>(4)?));
            item.insert(
                "created_at".to_owned(),
                Value::from(row.get::<_, String>(5)?),
            );
            item.insert(
                "updated_at".to_owned(),
                Value::from(row.get::<_, String>(6)?),
            );
            out.push(Value::Object(item));
        }
        Ok(Value::Array(out))
    }

    /// `createFolder(owner, {name, color})`.
    pub fn create_folder(&self, owner: &str, input: &Value) -> Result<Value, StorageError> {
        let owner = owner_slice(owner);
        let name = {
            let raw = string_or(input.get("name"), "");
            let trimmed = raw.trim();
            let sliced = js_slice(trimmed, 64);
            if sliced.is_empty() {
                "Nova Pasta".to_owned()
            } else {
                sliced
            }
        };
        let color = {
            let raw = string_or(input.get("color"), "#3b82f6");
            js_slice(raw.trim(), 24)
        };
        let now = self.now_iso()?;
        let id = format!("fld_{}", self.random_hex(6)?);
        let max_pos: i64 = self.conn.query_row(
            "SELECT COALESCE(MAX(position), -1) AS max_pos FROM chat_folders WHERE owner_user_id = ?",
            [&owner],
            |row| row.get(0),
        )?;

        let tx = ImmediateTx::begin(&self.conn)?;
        self.conn
            .prepare_cached(
                "INSERT INTO chat_folders (id, owner_user_id, name, color, position, created_at, updated_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?)",
            )?
            .execute(params![id, owner, name, color, max_pos + 1, now, now])?;
        tx.commit()?;

        let mut folder = Map::new();
        folder.insert("id".to_owned(), Value::from(id));
        folder.insert("owner_user_id".to_owned(), Value::from(owner));
        folder.insert("name".to_owned(), Value::from(name));
        folder.insert("color".to_owned(), Value::from(color));
        folder.insert("position".to_owned(), Value::from(max_pos + 1));
        folder.insert("created_at".to_owned(), Value::from(now.clone()));
        folder.insert("updated_at".to_owned(), Value::from(now));
        Ok(Value::Object(folder))
    }

    /// `updateFolder(owner, id, patch)`.
    pub fn update_folder(
        &self,
        owner: &str,
        folder_id: &str,
        patch: &Value,
    ) -> Result<Option<Value>, StorageError> {
        let owner = owner_slice(owner);
        let existing = self
            .conn
            .query_row(
                "SELECT * FROM chat_folders WHERE id = ? AND owner_user_id = ?",
                params![folder_id, owner],
                |row| {
                    Ok((
                        row.get::<_, String>("id")?,
                        row.get::<_, String>("owner_user_id")?,
                        row.get::<_, String>("name")?,
                        row.get::<_, String>("color")?,
                        row.get::<_, i64>("position")?,
                        row.get::<_, String>("created_at")?,
                        row.get::<_, String>("updated_at")?,
                    ))
                },
            )
            .optional()?;
        let Some((id, owner_user_id, old_name, old_color, old_position, created_at, _)) = existing
        else {
            return Ok(None);
        };

        let name = match patch.get("name") {
            Some(value) => {
                let raw = js_to_string(value);
                let trimmed = js_slice(raw.trim(), 64);
                if trimmed.is_empty() {
                    old_name.clone()
                } else {
                    trimmed
                }
            }
            None => old_name.clone(),
        };
        let color = match patch.get("color") {
            Some(value) => {
                let raw = js_to_string(value);
                let trimmed = js_slice(raw.trim(), 24);
                if trimmed.is_empty() {
                    old_color.clone()
                } else {
                    trimmed
                }
            }
            None => old_color.clone(),
        };
        let position = match patch.get("position") {
            Some(Value::Number(number)) => number
                .as_f64()
                .filter(|value| value.is_finite())
                .map(|value| (value.floor().max(0.0)) as i64)
                .unwrap_or(old_position),
            _ => old_position,
        };
        let now = self.now_iso()?;

        let tx = ImmediateTx::begin(&self.conn)?;
        self.conn
            .prepare_cached(
                "UPDATE chat_folders SET name = ?, color = ?, position = ?, updated_at = ? \
                 WHERE id = ? AND owner_user_id = ?",
            )?
            .execute(params![name, color, position, now, id, owner])?;
        tx.commit()?;

        let mut folder = Map::new();
        folder.insert("id".to_owned(), Value::from(id));
        folder.insert("owner_user_id".to_owned(), Value::from(owner_user_id));
        folder.insert("name".to_owned(), Value::from(name));
        folder.insert("color".to_owned(), Value::from(color));
        folder.insert("position".to_owned(), Value::from(position));
        folder.insert("created_at".to_owned(), Value::from(created_at));
        folder.insert("updated_at".to_owned(), Value::from(now));
        Ok(Some(Value::Object(folder)))
    }

    /// `deleteFolder(owner, id)` (desvincula as sessões antes de apagar).
    pub fn delete_folder(&self, owner: &str, folder_id: &str) -> Result<bool, StorageError> {
        let owner = owner_slice(owner);
        let tx = ImmediateTx::begin(&self.conn)?;
        self.conn
            .prepare_cached(
                "UPDATE chat_sessions SET folder_id = NULL WHERE folder_id = ? AND user_id = ?",
            )?
            .execute(params![folder_id, owner])?;
        let changes = self
            .conn
            .prepare_cached("DELETE FROM chat_folders WHERE id = ? AND owner_user_id = ?")?
            .execute(params![folder_id, owner])?;
        tx.commit()?;
        Ok(changes > 0)
    }

    // -------------------------------------------------------------- projetos

    /// `listProjects(owner)`.
    pub fn list_projects(&self, owner: &str) -> Result<Value, StorageError> {
        let owner = owner_slice(owner);
        let mut stmt = self.conn.prepare_cached(LIST_PROJECTS_SQL)?;
        let mut rows = stmt.query([&owner])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            out.push(project_summary(row)?);
        }
        Ok(Value::Array(out))
    }

    /// `getProject(owner, id, includeDocuments)`.
    pub fn get_project(
        &self,
        owner: &str,
        project_id: &str,
        include_documents: bool,
    ) -> Result<Option<Value>, StorageError> {
        let owner = owner_slice(owner);
        let row = self
            .conn
            .query_row(GET_PROJECT_SQL, params![project_id, owner], |row| {
                Ok((
                    row.get::<_, String>("id")?,
                    row.get::<_, String>("owner_user_id")?,
                    row.get::<_, String>("name")?,
                    row.get::<_, String>("description")?,
                    row.get::<_, String>("system_instructions")?,
                    row.get::<_, String>("default_model")?,
                    row.get::<_, String>("default_agent_role")?,
                    row.get::<_, String>("color")?,
                    row.get::<_, String>("created_at")?,
                    row.get::<_, String>("updated_at")?,
                ))
            })
            .optional()?;
        let Some((
            id,
            owner_user_id,
            name,
            description,
            system_instructions,
            default_model,
            default_agent_role,
            color,
            created_at,
            updated_at,
        )) = row
        else {
            return Ok(None);
        };

        let documents = if include_documents {
            Some(self.list_project_documents(&owner, &id)?)
        } else {
            None
        };
        let mut project = Map::new();
        project.insert("id".to_owned(), Value::from(id));
        project.insert("owner_user_id".to_owned(), Value::from(owner_user_id));
        project.insert("name".to_owned(), Value::from(name));
        project.insert("description".to_owned(), Value::from(description));
        project.insert(
            "system_instructions".to_owned(),
            Value::from(system_instructions),
        );
        project.insert("default_model".to_owned(), Value::from(default_model));
        project.insert(
            "default_agent_role".to_owned(),
            Value::from(if default_agent_role.is_empty() {
                "calmon_master".to_owned()
            } else {
                default_agent_role
            }),
        );
        project.insert(
            "color".to_owned(),
            Value::from(if color.is_empty() {
                "#3b82f6".to_owned()
            } else {
                color
            }),
        );
        if let Some(documents) = &documents {
            project.insert(
                "document_count".to_owned(),
                Value::from(documents.as_array().map(Vec::len).unwrap_or(0)),
            );
            project.insert("documents".to_owned(), documents.clone());
        }
        project.insert("created_at".to_owned(), Value::from(created_at));
        project.insert("updated_at".to_owned(), Value::from(updated_at));
        Ok(Some(Value::Object(project)))
    }

    /// `listProjectDocuments(owner, projectId)`.
    pub fn list_project_documents(
        &self,
        owner: &str,
        project_id: &str,
    ) -> Result<Value, StorageError> {
        let owner = owner_slice(owner);
        let mut stmt = self.conn.prepare_cached(LIST_PROJECT_DOCUMENTS_SQL)?;
        let mut rows = stmt.query(params![project_id, owner])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let mut doc = Map::new();
            doc.insert("id".to_owned(), Value::from(row.get::<_, String>(0)?));
            doc.insert(
                "project_id".to_owned(),
                Value::from(row.get::<_, String>(1)?),
            );
            doc.insert(
                "owner_user_id".to_owned(),
                Value::from(row.get::<_, String>(2)?),
            );
            doc.insert("title".to_owned(), Value::from(row.get::<_, String>(3)?));
            doc.insert(
                "source_type".to_owned(),
                Value::from(non_empty_or(row.get::<_, Option<String>>(4)?, "markdown")),
            );
            doc.insert(
                "content".to_owned(),
                Value::from(row.get::<_, Option<String>>(5)?.unwrap_or_default()),
            );
            doc.insert(
                "size_bytes".to_owned(),
                Value::from(row.get::<_, Option<i64>>(6)?.unwrap_or(0)),
            );
            let created_at: String = row.get(7)?;
            doc.insert(
                "chunk_count".to_owned(),
                Value::from(row.get::<_, Option<i64>>(8)?.unwrap_or(0)),
            );
            if let Some(model) = row.get::<_, Option<String>>(9)? {
                if !model.is_empty() {
                    doc.insert("embedding_model".to_owned(), Value::from(model));
                }
            }
            doc.insert("created_at".to_owned(), Value::from(created_at));
            out.push(Value::Object(doc));
        }
        Ok(Value::Array(out))
    }

    /// `createProject(owner, input)`.
    pub fn create_project(&self, owner: &str, input: &Value) -> Result<Value, StorageError> {
        let owner = owner_slice(owner);
        let id = format!("prj_{}", self.random_hex(6)?);
        let now = self.now_iso()?;
        let name = {
            let sliced = js_slice(string_or(input.get("name"), "").trim(), 80);
            if sliced.is_empty() {
                "Novo Projeto".to_owned()
            } else {
                sliced
            }
        };
        let description = js_slice(string_or(input.get("description"), "").trim(), 400);
        let system_instructions =
            js_slice(&string_or(input.get("system_instructions"), ""), 12_000);
        let default_model = js_slice(string_or(input.get("default_model"), "").trim(), 120);
        let default_agent_role = js_slice(
            string_or(input.get("default_agent_role"), "calmon_master").trim(),
            64,
        );
        let color = js_slice(string_or(input.get("color"), "#3b82f6").trim(), 24);

        let tx = ImmediateTx::begin(&self.conn)?;
        self.conn
            .prepare_cached(
                "INSERT INTO studio_projects \
                 (id, owner_user_id, name, description, system_instructions, default_model, default_agent_role, color, created_at, updated_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )?
            .execute(params![
                id,
                owner,
                name,
                description,
                system_instructions,
                default_model,
                default_agent_role,
                color,
                now,
                now
            ])?;
        tx.commit()?;

        let mut project = Map::new();
        project.insert("id".to_owned(), Value::from(id));
        project.insert("owner_user_id".to_owned(), Value::from(owner));
        project.insert("name".to_owned(), Value::from(name));
        project.insert("description".to_owned(), Value::from(description));
        project.insert(
            "system_instructions".to_owned(),
            Value::from(system_instructions),
        );
        project.insert("default_model".to_owned(), Value::from(default_model));
        project.insert(
            "default_agent_role".to_owned(),
            Value::from(default_agent_role),
        );
        project.insert("color".to_owned(), Value::from(color));
        project.insert("document_count".to_owned(), Value::from(0));
        project.insert("documents".to_owned(), Value::Array(Vec::new()));
        project.insert("created_at".to_owned(), Value::from(now.clone()));
        project.insert("updated_at".to_owned(), Value::from(now));
        Ok(Value::Object(project))
    }

    /// `updateProject(owner, id, patch)`.
    pub fn update_project(
        &self,
        owner: &str,
        project_id: &str,
        patch: &Value,
    ) -> Result<Option<Value>, StorageError> {
        let Some(existing) = self.get_project(owner, project_id, true)? else {
            return Ok(None);
        };
        let owner = owner_slice(owner);
        let now = self.now_iso()?;

        let old = |key: &str| existing.get(key).cloned().unwrap_or(Value::Null);
        let name = match patch.get("name") {
            Some(value) => {
                let sliced = js_slice(js_to_string(value).trim(), 80);
                if sliced.is_empty() {
                    old("name")
                } else {
                    Value::from(sliced)
                }
            }
            None => old("name"),
        };
        let description = match patch.get("description") {
            Some(value) => Value::from(js_slice(js_to_string(value).trim(), 400)),
            None => old("description"),
        };
        let system_instructions = match patch.get("system_instructions") {
            Some(value) => Value::from(js_slice(&js_to_string(value), 12_000)),
            None => old("system_instructions"),
        };
        let default_model = match patch.get("default_model") {
            Some(value) => Value::from(js_slice(js_to_string(value).trim(), 120)),
            None => old("default_model"),
        };
        let default_agent_role = match patch.get("default_agent_role") {
            Some(value) => {
                let sliced = js_slice(js_to_string(value).trim(), 64);
                if sliced.is_empty() {
                    Value::from("calmon_master")
                } else {
                    Value::from(sliced)
                }
            }
            None => old("default_agent_role"),
        };
        let color = match patch.get("color") {
            Some(value) => {
                let sliced = js_slice(js_to_string(value).trim(), 24);
                if sliced.is_empty() {
                    old("color")
                } else {
                    Value::from(sliced)
                }
            }
            None => old("color"),
        };
        let id = existing
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or(project_id)
            .to_owned();

        let tx = ImmediateTx::begin(&self.conn)?;
        self.conn
            .prepare_cached(
                "UPDATE studio_projects SET name = ?, description = ?, system_instructions = ?, \
                 default_model = ?, default_agent_role = ?, color = ?, updated_at = ? \
                 WHERE id = ? AND owner_user_id = ?",
            )?
            .execute(params![
                text_param(&name),
                text_param(&description),
                text_param(&system_instructions),
                text_param(&default_model),
                text_param(&default_agent_role),
                text_param(&color),
                now,
                id,
                owner
            ])?;
        tx.commit()?;

        let mut updated = existing.as_object().cloned().unwrap_or_default();
        updated.insert("name".to_owned(), name);
        updated.insert("description".to_owned(), description);
        updated.insert("system_instructions".to_owned(), system_instructions);
        updated.insert("default_model".to_owned(), default_model);
        updated.insert("default_agent_role".to_owned(), default_agent_role);
        updated.insert("color".to_owned(), color);
        updated.insert("updated_at".to_owned(), Value::from(now));
        Ok(Some(Value::Object(updated)))
    }

    /// `deleteProject(owner, id)` (desvincula as sessões antes de apagar).
    pub fn delete_project(&self, owner: &str, project_id: &str) -> Result<bool, StorageError> {
        let owner = owner_slice(owner);
        let tx = ImmediateTx::begin(&self.conn)?;
        self.conn
            .prepare_cached(
                "UPDATE chat_sessions SET project_id = NULL WHERE project_id = ? AND user_id = ?",
            )?
            .execute(params![project_id, owner])?;
        let changes = self
            .conn
            .prepare_cached("DELETE FROM studio_projects WHERE id = ? AND owner_user_id = ?")?
            .execute(params![project_id, owner])?;
        tx.commit()?;
        Ok(changes > 0)
    }

    /// `deleteProjectDocument(owner, projectId, docId)`.
    pub fn delete_project_document(
        &self,
        owner: &str,
        project_id: &str,
        doc_id: &str,
    ) -> Result<bool, StorageError> {
        let owner = owner_slice(owner);
        let tx = ImmediateTx::begin(&self.conn)?;
        let changes = self
            .conn
            .prepare_cached(
                "DELETE FROM studio_project_documents WHERE id = ? AND project_id = ? AND owner_user_id = ?",
            )?
            .execute(params![doc_id, project_id, owner])?;
        tx.commit()?;
        Ok(changes > 0)
    }

    // ---------------------------------------------------------------- prompts

    /// `listPrompts(owner)` SEM o seed incidental de `ensureStarterPrompts`.
    ///
    /// O seed é escrita: quando o owner ainda não tem prompts, o handler do
    /// Axum responde 503 e o proxy cai no Express, que mantém o comportamento
    /// original (cria os 3 modelos). Depois do seed, esta leitura é idêntica.
    pub fn list_prompts(&self, owner: &str) -> Result<Value, StorageError> {
        let owner = owner_slice(owner);
        let mut stmt = self.conn.prepare_cached(LIST_PROMPTS_SQL)?;
        let mut rows = stmt.query([&owner])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            out.push(prompt_row(row)?);
        }
        Ok(Value::Array(out))
    }

    /// `COUNT(*)` de prompts do owner (o handler usa para decidir 503).
    pub fn count_prompts(&self, owner: &str) -> Result<i64, StorageError> {
        let owner = owner_slice(owner);
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM prompt_templates WHERE owner_user_id = ?",
            [&owner],
            |row| row.get(0),
        )?)
    }

    /// `listPromptVersions(owner, promptId)`.
    pub fn list_prompt_versions(
        &self,
        owner: &str,
        prompt_id: &str,
    ) -> Result<Value, StorageError> {
        let owner = owner_slice(owner);
        let owned = self
            .conn
            .query_row(
                LIST_PROMPT_VERSIONS_OWNED_SQL,
                params![prompt_id, owner],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        if owned.is_none() {
            return Ok(Value::Array(Vec::new()));
        }
        let mut stmt = self.conn.prepare_cached(LIST_PROMPT_VERSIONS_SQL)?;
        let mut rows = stmt.query([prompt_id])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let mut item = Map::new();
            item.insert("id".to_owned(), Value::from(row.get::<_, String>(0)?));
            item.insert(
                "prompt_id".to_owned(),
                Value::from(row.get::<_, String>(1)?),
            );
            item.insert(
                "version_number".to_owned(),
                Value::from(row.get::<_, Option<i64>>(2)?.unwrap_or(1)),
            );
            item.insert(
                "content".to_owned(),
                Value::from(row.get::<_, Option<String>>(3)?.unwrap_or_default()),
            );
            item.insert("variables".to_owned(), parsed_array(row.get(4)?));
            item.insert(
                "change_note".to_owned(),
                Value::from(row.get::<_, Option<String>>(5)?.unwrap_or_default()),
            );
            item.insert(
                "created_at".to_owned(),
                Value::from(row.get::<_, String>(6)?),
            );
            out.push(Value::Object(item));
        }
        Ok(Value::Array(out))
    }

    /// `createPrompt(owner, input)` (+ versão inicial).
    pub fn create_prompt(&self, owner: &str, input: &Value) -> Result<Value, StorageError> {
        let owner = owner_slice(owner);
        let id = format!("prm_{}", self.random_hex(6)?);
        let now = self.now_iso()?;
        let title = js_slice(
            string_or(input.get("title"), "Prompt sem título").trim(),
            100,
        );
        let category = js_slice(string_or(input.get("category"), "Geral").trim(), 48);
        let description = js_slice(string_or(input.get("description"), "").trim(), 300);
        let content = js_slice(&string_or(input.get("content"), ""), 20_000);
        let variables = extract_prompt_variables(&content);
        let tags = tags_from(input.get("tags"));

        let tx = ImmediateTx::begin(&self.conn)?;
        self.conn
            .prepare_cached(
                "INSERT INTO prompt_templates \
                 (id, owner_user_id, title, category, description, content, variables_json, tags_json, version, usage_count, created_at, updated_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)",
            )?
            .execute(params![
                id,
                owner,
                title,
                category,
                description,
                content,
                json_text(&variables),
                json_text(&tags),
                now,
                now
            ])?;
        self.conn
            .prepare_cached(
                "INSERT INTO prompt_versions (id, prompt_id, version_number, content, variables_json, change_note, created_at) \
                 VALUES (?, ?, 1, ?, ?, ?, ?)",
            )?
            .execute(params![
                format!("prmv_{}", self.random_hex(6)?),
                id,
                content,
                json_text(&variables),
                js_slice(&string_or(input.get("change_note"), "Versão inicial"), 160),
                now
            ])?;
        tx.commit()?;

        let mut prompt = Map::new();
        prompt.insert("id".to_owned(), Value::from(id));
        prompt.insert("owner_user_id".to_owned(), Value::from(owner));
        prompt.insert("title".to_owned(), Value::from(title));
        prompt.insert("category".to_owned(), Value::from(category));
        prompt.insert("description".to_owned(), Value::from(description));
        prompt.insert("content".to_owned(), Value::from(content));
        prompt.insert("variables".to_owned(), variables);
        prompt.insert("tags".to_owned(), tags);
        prompt.insert("version".to_owned(), Value::from(1));
        prompt.insert("usage_count".to_owned(), Value::from(0));
        prompt.insert("created_at".to_owned(), Value::from(now.clone()));
        prompt.insert("updated_at".to_owned(), Value::from(now));
        Ok(Value::Object(prompt))
    }

    /// `updatePrompt(owner, id, patch)` (+ versão quando o conteúdo muda).
    pub fn update_prompt(
        &self,
        owner: &str,
        prompt_id: &str,
        patch: &Value,
    ) -> Result<Option<Value>, StorageError> {
        let owner = owner_slice(owner);
        let row = self
            .conn
            .query_row(
                "SELECT * FROM prompt_templates WHERE id = ? AND owner_user_id = ?",
                params![prompt_id, owner],
                |row| Ok(prompt_row(row)?),
            )
            .optional()?;
        let Some(row) = row else {
            return Ok(None);
        };
        let now = self.now_iso()?;
        let old = |key: &str| row.get(key).cloned().unwrap_or(Value::Null);

        let title = match patch.get("title") {
            Some(value) => {
                let sliced = js_slice(js_to_string(value).trim(), 100);
                if sliced.is_empty() {
                    old("title")
                } else {
                    Value::from(sliced)
                }
            }
            None => old("title"),
        };
        let category = match patch.get("category") {
            Some(value) => {
                let sliced = js_slice(js_to_string(value).trim(), 48);
                if sliced.is_empty() {
                    old("category")
                } else {
                    Value::from(sliced)
                }
            }
            None => old("category"),
        };
        let description = match patch.get("description") {
            Some(value) => Value::from(js_slice(js_to_string(value).trim(), 300)),
            None => old("description"),
        };
        let content = match patch.get("content") {
            Some(value) => Value::from(js_slice(&js_to_string(value), 20_000)),
            None => old("content"),
        };
        let old_content = old("content");
        let content_changed = content != old_content;
        let old_version = old("version").as_f64().unwrap_or(1.0);
        let next_version = if content_changed {
            old_version + 1.0
        } else {
            old_version
        };
        let variables = extract_prompt_variables(content.as_str().unwrap_or(""));
        let tags = match patch.get("tags") {
            Some(Value::Array(items)) => tags_from(Some(&Value::Array(items.clone()))),
            _ => {
                let raw = row.get("tags").cloned().unwrap_or(Value::Array(Vec::new()));
                raw
            }
        };

        let tx = ImmediateTx::begin(&self.conn)?;
        self.conn
            .prepare_cached(
                "UPDATE prompt_templates SET title = ?, category = ?, description = ?, content = ?, \
                 variables_json = ?, tags_json = ?, version = ?, updated_at = ? \
                 WHERE id = ? AND owner_user_id = ?",
            )?
            .execute(params![
                text_param(&title),
                text_param(&category),
                text_param(&description),
                text_param(&content),
                json_text(&variables),
                json_text(&tags),
                next_version,
                now,
                prompt_id,
                owner
            ])?;
        if content_changed {
            self.conn
                .prepare_cached(
                    "INSERT INTO prompt_versions (id, prompt_id, version_number, content, variables_json, change_note, created_at) \
                     VALUES (?, ?, ?, ?, ?, ?, ?)",
                )?
                .execute(params![
                    format!("prmv_{}", self.random_hex(6)?),
                    prompt_id,
                    next_version,
                    text_param(&content),
                    json_text(&variables),
                    js_slice(
                        &match patch.get("change_note") {
                            Some(value) => js_to_string(value),
                            None => format!("Atualização v{}", number_text(next_version)),
                        },
                        160
                    ),
                    now
                ])?;
        }
        tx.commit()?;

        let mut prompt = Map::new();
        prompt.insert("id".to_owned(), old("id"));
        prompt.insert("owner_user_id".to_owned(), Value::from(owner));
        prompt.insert("title".to_owned(), title);
        prompt.insert("category".to_owned(), category);
        prompt.insert("description".to_owned(), description);
        prompt.insert("content".to_owned(), content);
        prompt.insert("variables".to_owned(), variables);
        prompt.insert("tags".to_owned(), tags);
        prompt.insert("version".to_owned(), js_number_json(next_version));
        prompt.insert("usage_count".to_owned(), old("usage_count"));
        prompt.insert("created_at".to_owned(), old("created_at"));
        prompt.insert("updated_at".to_owned(), Value::from(now));
        Ok(Some(Value::Object(prompt)))
    }

    /// `deletePrompt(owner, id)`.
    pub fn delete_prompt(&self, owner: &str, prompt_id: &str) -> Result<bool, StorageError> {
        let owner = owner_slice(owner);
        let tx = ImmediateTx::begin(&self.conn)?;
        let changes = self
            .conn
            .prepare_cached("DELETE FROM prompt_templates WHERE id = ? AND owner_user_id = ?")?
            .execute(params![prompt_id, owner])?;
        tx.commit()?;
        Ok(changes > 0)
    }

    /// `incrementPromptUsage(owner, id)`.
    pub fn increment_prompt_usage(
        &self,
        owner: &str,
        prompt_id: &str,
    ) -> Result<bool, StorageError> {
        let owner = owner_slice(owner);
        let now = self.now_iso()?;
        let tx = ImmediateTx::begin(&self.conn)?;
        let changes = self
            .conn
            .prepare_cached(
                "UPDATE prompt_templates SET usage_count = usage_count + 1, updated_at = ? \
                 WHERE id = ? AND owner_user_id = ?",
            )?
            .execute(params![now, prompt_id, owner])?;
        tx.commit()?;
        Ok(changes > 0)
    }

    // -------------------------------------------------------------- artefatos

    /// `listArtifactVersions(owner, artifactId)`.
    pub fn list_artifact_versions(
        &self,
        owner: &str,
        artifact_id: &str,
    ) -> Result<Value, StorageError> {
        let owner = owner_slice(owner);
        let artifact_id = js_slice(artifact_id, 128);
        let mut stmt = self.conn.prepare_cached(LIST_ARTIFACT_VERSIONS_SQL)?;
        let mut rows = stmt.query(params![artifact_id, owner])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let mut item = Map::new();
            item.insert("id".to_owned(), Value::from(row.get::<_, String>(0)?));
            item.insert(
                "artifact_id".to_owned(),
                Value::from(row.get::<_, String>(1)?),
            );
            item.insert(
                "owner_user_id".to_owned(),
                Value::from(row.get::<_, String>(2)?),
            );
            item.insert(
                "session_id".to_owned(),
                Value::from(row.get::<_, String>(3)?),
            );
            item.insert(
                "version_number".to_owned(),
                Value::from(row.get::<_, i64>(4)?),
            );
            item.insert("title".to_owned(), Value::from(row.get::<_, String>(5)?));
            item.insert("kind".to_owned(), Value::from(row.get::<_, String>(6)?));
            item.insert("language".to_owned(), Value::from(row.get::<_, String>(7)?));
            item.insert("content".to_owned(), Value::from(row.get::<_, String>(8)?));
            item.insert(
                "edit_note".to_owned(),
                Value::from(row.get::<_, String>(9)?),
            );
            item.insert(
                "created_at".to_owned(),
                Value::from(row.get::<_, String>(10)?),
            );
            out.push(Value::Object(item));
        }
        Ok(Value::Array(out))
    }

    /// `saveArtifactVersion(owner, artifactId, input)`.
    pub fn save_artifact_version(
        &self,
        owner: &str,
        artifact_id: &str,
        input: &Value,
    ) -> Result<Value, StorageError> {
        let owner = owner_slice(owner);
        let clean_artifact_id = {
            let raw = if artifact_id.is_empty() {
                format!("art_{}", now_millis())
            } else {
                artifact_id.to_owned()
            };
            js_slice(&raw, 128)
        };
        let version_number: i64 = self.conn.query_row(
            "SELECT COALESCE(MAX(version_number), 0) AS max_ver FROM artifact_versions \
             WHERE artifact_id = ? AND owner_user_id = ?",
            params![clean_artifact_id, owner],
            |row| row.get::<_, i64>(0),
        )? + 1;
        let id = format!("artv_{}", self.random_hex(6)?);
        let now = self.now_iso()?;
        let session_id = js_slice(&string_or(input.get("session_id"), ""), 128);
        let title = js_slice(&string_or(input.get("title"), "Artefato"), 140);
        let kind = js_slice(&string_or(input.get("kind"), "code"), 32);
        let language = js_slice(&string_or(input.get("language"), "text"), 32);
        let content = js_slice(&string_or(input.get("content"), ""), 250_000);
        let edit_note = js_slice(
            &string_or(input.get("edit_note"), &format!("Versão {version_number}")),
            180,
        );

        let tx = ImmediateTx::begin(&self.conn)?;
        self.conn
            .prepare_cached(
                "INSERT INTO artifact_versions \
                 (id, artifact_id, owner_user_id, session_id, version_number, title, kind, language, content, edit_note, created_at) \
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )?
            .execute(params![
                id,
                clean_artifact_id,
                owner,
                session_id,
                version_number,
                title,
                kind,
                language,
                content,
                edit_note,
                now
            ])?;
        tx.commit()?;

        let mut version = Map::new();
        version.insert("id".to_owned(), Value::from(id));
        version.insert("artifact_id".to_owned(), Value::from(clean_artifact_id));
        version.insert("owner_user_id".to_owned(), Value::from(owner));
        version.insert("session_id".to_owned(), Value::from(session_id));
        version.insert("version_number".to_owned(), Value::from(version_number));
        version.insert("title".to_owned(), Value::from(title));
        version.insert("kind".to_owned(), Value::from(kind));
        version.insert("language".to_owned(), Value::from(language));
        version.insert("content".to_owned(), Value::from(content));
        version.insert("edit_note".to_owned(), Value::from(edit_note));
        version.insert("created_at".to_owned(), Value::from(now));
        Ok(Value::Object(version))
    }

    // ------------------------------------------------------------ cotas/ledger

    /// `getUserQuota(owner)`.
    pub fn get_user_quota(&self, owner: &str) -> Result<Value, StorageError> {
        let owner = owner_slice(owner);
        let row = self
            .conn
            .query_row(
                "SELECT * FROM user_quotas WHERE owner_user_id = ?",
                [&owner],
                |row| {
                    Ok((
                        row.get::<_, String>("owner_user_id")?,
                        row.get::<_, Option<i64>>("daily_request_limit")?,
                        row.get::<_, Option<f64>>("monthly_cost_limit_usd")?,
                        row.get::<_, Option<i64>>("max_tokens_per_request")?,
                        row.get::<_, Option<String>>("enforcement_mode")?,
                        row.get::<_, Option<String>>("updated_at")?,
                    ))
                },
            )
            .optional()?;
        let Some((owner_user_id, daily, monthly, max_tokens, enforcement, updated_at)) = row else {
            let mut quota = Map::new();
            quota.insert("owner_user_id".to_owned(), Value::from(owner));
            quota.insert(
                "daily_request_limit".to_owned(),
                Value::from(DEFAULT_DAILY_REQUEST_LIMIT as i64),
            );
            quota.insert(
                "monthly_cost_limit_usd".to_owned(),
                Value::from(DEFAULT_MONTHLY_COST_LIMIT_USD),
            );
            quota.insert(
                "max_tokens_per_request".to_owned(),
                Value::from(DEFAULT_MAX_TOKENS_PER_REQUEST as i64),
            );
            quota.insert("enforcement_mode".to_owned(), Value::from("enforce"));
            quota.insert("updated_at".to_owned(), Value::from(self.now_iso()?));
            return Ok(Value::Object(quota));
        };
        let updated = match updated_at {
            Some(value) if !value.is_empty() => value,
            _ => self.now_iso()?,
        };
        let mut quota = Map::new();
        quota.insert("owner_user_id".to_owned(), Value::from(owner_user_id));
        quota.insert(
            "daily_request_limit".to_owned(),
            js_number_json(number_or(
                daily.unwrap_or(0) as f64,
                DEFAULT_DAILY_REQUEST_LIMIT,
            )),
        );
        quota.insert(
            "monthly_cost_limit_usd".to_owned(),
            js_number_json(number_or(
                monthly.unwrap_or(0.0),
                DEFAULT_MONTHLY_COST_LIMIT_USD,
            )),
        );
        quota.insert(
            "max_tokens_per_request".to_owned(),
            js_number_json(number_or(
                max_tokens.unwrap_or(0) as f64,
                DEFAULT_MAX_TOKENS_PER_REQUEST,
            )),
        );
        quota.insert(
            "enforcement_mode".to_owned(),
            Value::from(if enforcement.as_deref() == Some("warn_only") {
                "warn_only"
            } else {
                "enforce"
            }),
        );
        quota.insert("updated_at".to_owned(), Value::from(updated));
        Ok(Value::Object(quota))
    }

    /// `getUserQuotaUsageSnapshot(owner)`.
    pub fn get_user_quota_usage_snapshot(&self, owner: &str) -> Result<Value, StorageError> {
        let owner = owner_slice(owner);
        let (day_start, month_start): (String, String) = self.conn.query_row(
            "SELECT strftime('%Y-%m-%dT00:00:00.000Z','now'), strftime('%Y-%m-01T00:00:00.000Z','now')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let (reqs_today, toks_today): (i64, i64) = self.conn.query_row(
            "SELECT COUNT(*) AS reqs, COALESCE(SUM(total_tokens), 0) AS toks \
             FROM usage_ledger WHERE owner_user_id = ? AND created_at >= ?",
            params![owner, day_start],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let (reqs_month, cost_month): (i64, f64) = self.conn.query_row(
            "SELECT COUNT(*) AS reqs, COALESCE(SUM(cost_usd), 0) AS cost \
             FROM usage_ledger WHERE owner_user_id = ? AND created_at >= ?",
            params![owner, month_start],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let cost_fixed: f64 = js_to_fixed(cost_month, 6).parse().unwrap_or(0.0);

        let mut usage = Map::new();
        usage.insert("requests_today".to_owned(), Value::from(reqs_today));
        usage.insert("tokens_today".to_owned(), Value::from(toks_today));
        usage.insert("cost_month_usd".to_owned(), js_number_json(cost_fixed));
        usage.insert("requests_month".to_owned(), Value::from(reqs_month));
        Ok(Value::Object(usage))
    }

    /// `checkUserQuota(owner)` → `{quota, usage, evaluation}`.
    pub fn check_user_quota(&self, owner: &str) -> Result<Value, StorageError> {
        let quota = self.get_user_quota(owner)?;
        let usage = self.get_user_quota_usage_snapshot(owner)?;
        let evaluation = evaluate_user_quota_status(&quota, &usage);
        let mut out = Map::new();
        out.insert("quota".to_owned(), quota);
        out.insert("usage".to_owned(), usage);
        out.insert("evaluation".to_owned(), evaluation);
        Ok(Value::Object(out))
    }

    /// `listAllUserQuotas()`.
    pub fn list_all_user_quotas(&self) -> Result<Value, StorageError> {
        let mut stmt = self.conn.prepare_cached(LIST_QUOTA_OWNERS_SQL)?;
        let mut rows = stmt.query([])?;
        let mut owners = Vec::new();
        while let Some(row) = rows.next()? {
            owners.push(row.get::<_, String>(0)?);
        }
        drop(rows);
        drop(stmt);
        let mut out = Vec::new();
        for owner in owners {
            let quota = self.get_user_quota(&owner)?;
            let usage = self.get_user_quota_usage_snapshot(&owner)?;
            let evaluation = evaluate_user_quota_status(&quota, &usage);
            let mut item = quota.as_object().cloned().unwrap_or_default();
            item.insert("usage".to_owned(), usage);
            item.insert("evaluation".to_owned(), evaluation);
            out.push(Value::Object(item));
        }
        Ok(Value::Array(out))
    }

    /// `upsertUserQuota(owner, patch)`.
    pub fn upsert_user_quota(&self, owner: &str, patch: &Value) -> Result<Value, StorageError> {
        let owner = owner_slice(owner);
        let current = self.get_user_quota(&owner)?;
        let clean = sanitize_quota_patch(patch);
        let next = |key: &str, clean_key: &str| -> Value {
            clean
                .get(clean_key)
                .cloned()
                .or_else(|| current.get(key).cloned())
                .unwrap_or(Value::Null)
        };
        let daily = next("daily_request_limit", "daily_request_limit");
        let monthly = next("monthly_cost_limit_usd", "monthly_cost_limit_usd");
        let max_tokens = next("max_tokens_per_request", "max_tokens_per_request");
        let enforcement = next("enforcement_mode", "enforcement_mode");
        let updated_at = self.now_iso()?;

        let tx = ImmediateTx::begin(&self.conn)?;
        self.conn
            .prepare_cached(
                "INSERT INTO user_quotas \
                 (owner_user_id, daily_request_limit, monthly_cost_limit_usd, max_tokens_per_request, enforcement_mode, updated_at) \
                 VALUES (?, ?, ?, ?, ?, ?) \
                 ON CONFLICT(owner_user_id) DO UPDATE SET \
                   daily_request_limit = excluded.daily_request_limit, \
                   monthly_cost_limit_usd = excluded.monthly_cost_limit_usd, \
                   max_tokens_per_request = excluded.max_tokens_per_request, \
                   enforcement_mode = excluded.enforcement_mode, \
                   updated_at = excluded.updated_at",
            )?
            .execute(params![
                owner,
                daily.as_i64().unwrap_or(250),
                monthly.as_f64().unwrap_or(25.0),
                max_tokens.as_i64().unwrap_or(32_000),
                enforcement.as_str().unwrap_or("enforce"),
                updated_at
            ])?;
        tx.commit()?;

        let mut quota = Map::new();
        quota.insert("owner_user_id".to_owned(), Value::from(owner));
        quota.insert("daily_request_limit".to_owned(), daily);
        quota.insert("monthly_cost_limit_usd".to_owned(), monthly);
        quota.insert("max_tokens_per_request".to_owned(), max_tokens);
        quota.insert("enforcement_mode".to_owned(), enforcement);
        quota.insert("updated_at".to_owned(), Value::from(updated_at));
        Ok(Value::Object(quota))
    }

    // ------------------------------------------------------------ preferências

    /// `listStudioPreferences(owner)`.
    pub fn list_studio_preferences(&self, owner: &str) -> Result<Value, StorageError> {
        let owner = owner_slice(owner);
        let mut stmt = self.conn.prepare_cached(LIST_PREFERENCES_SQL)?;
        let mut rows = stmt.query([&owner])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let mut item = Map::new();
            item.insert(
                "module_id".to_owned(),
                Value::from(row.get::<_, String>(0)?),
            );
            item.insert(
                "open_count".to_owned(),
                Value::from(row.get::<_, Option<i64>>(1)?.unwrap_or(0)),
            );
            item.insert(
                "is_favorite".to_owned(),
                Value::Bool(row.get::<_, Option<i64>>(2)?.unwrap_or(0) != 0),
            );
            item.insert(
                "last_opened_at".to_owned(),
                Value::from(row.get::<_, String>(3)?),
            );
            out.push(Value::Object(item));
        }
        Ok(Value::Array(out))
    }

    /// `recordStudioModuleVisit(owner, moduleId)`.
    pub fn record_studio_module_visit(
        &self,
        owner: &str,
        module_id: &str,
    ) -> Result<Value, StorageError> {
        let owner = owner_slice(owner);
        let clean_mod = js_slice(module_id.trim(), 64);
        let now = self.now_iso()?;
        if !clean_mod.is_empty() {
            let tx = ImmediateTx::begin(&self.conn)?;
            self.conn
                .prepare_cached(
                    "INSERT INTO studio_module_usage (owner_user_id, module_id, open_count, is_favorite, last_opened_at) \
                     VALUES (?, ?, 1, 0, ?) \
                     ON CONFLICT(owner_user_id, module_id) DO UPDATE SET \
                       open_count = studio_module_usage.open_count + 1, \
                       last_opened_at = excluded.last_opened_at",
                )?
                .execute(params![owner, clean_mod, now])?;
            tx.commit()?;
            let row = self
                .conn
                .query_row(
                    "SELECT module_id, open_count, is_favorite, last_opened_at FROM studio_module_usage \
                     WHERE owner_user_id = ? AND module_id = ?",
                    params![owner, clean_mod],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, Option<i64>>(1)?,
                            row.get::<_, Option<i64>>(2)?,
                            row.get::<_, Option<String>>(3)?,
                        ))
                    },
                )
                .optional()?;
            if let Some((module_id, open_count, is_favorite, last_opened_at)) = row {
                let mut pref = Map::new();
                pref.insert("module_id".to_owned(), Value::from(module_id));
                pref.insert(
                    "open_count".to_owned(),
                    Value::from(open_count.unwrap_or(1)),
                );
                pref.insert(
                    "is_favorite".to_owned(),
                    Value::Bool(is_favorite.unwrap_or(0) != 0),
                );
                pref.insert(
                    "last_opened_at".to_owned(),
                    Value::from(last_opened_at.unwrap_or_else(|| now.clone())),
                );
                return Ok(Value::Object(pref));
            }
        }
        let mut pref = Map::new();
        pref.insert("module_id".to_owned(), Value::from(clean_mod));
        pref.insert("open_count".to_owned(), Value::from(1));
        pref.insert("is_favorite".to_owned(), Value::Bool(false));
        pref.insert("last_opened_at".to_owned(), Value::from(now));
        Ok(Value::Object(pref))
    }

    /// `toggleStudioModuleFavorite(owner, moduleId, explicitValue?)`.
    pub fn toggle_studio_module_favorite(
        &self,
        owner: &str,
        module_id: &str,
        explicit_value: Option<bool>,
    ) -> Result<Value, StorageError> {
        let owner = owner_slice(owner);
        let clean_mod = js_slice(module_id.trim(), 64);
        let now = self.now_iso()?;
        if !clean_mod.is_empty() {
            let existing = self
                .conn
                .query_row(
                    "SELECT open_count, is_favorite FROM studio_module_usage \
                     WHERE owner_user_id = ? AND module_id = ?",
                    params![owner, clean_mod],
                    |row| Ok((row.get::<_, Option<i64>>(0)?, row.get::<_, Option<i64>>(1)?)),
                )
                .optional()?;
            let next_fav: i64 = match explicit_value {
                Some(value) => i64::from(value),
                None => {
                    let current = existing.and_then(|(_, favorite)| favorite).unwrap_or(0);
                    i64::from(current == 0)
                }
            };
            let open_count = existing.and_then(|(count, _)| count).unwrap_or(0);
            let tx = ImmediateTx::begin(&self.conn)?;
            self.conn
                .prepare_cached(
                    "INSERT INTO studio_module_usage (owner_user_id, module_id, open_count, is_favorite, last_opened_at) \
                     VALUES (?, ?, ?, ?, ?) \
                     ON CONFLICT(owner_user_id, module_id) DO UPDATE SET is_favorite = excluded.is_favorite",
                )?
                .execute(params![owner, clean_mod, open_count, next_fav, now])?;
            tx.commit()?;
            let mut pref = Map::new();
            pref.insert("module_id".to_owned(), Value::from(clean_mod));
            pref.insert("open_count".to_owned(), Value::from(open_count));
            pref.insert("is_favorite".to_owned(), Value::Bool(next_fav != 0));
            pref.insert("last_opened_at".to_owned(), Value::from(now));
            return Ok(Value::Object(pref));
        }
        let mut pref = Map::new();
        pref.insert("module_id".to_owned(), Value::from(clean_mod));
        pref.insert("open_count".to_owned(), Value::from(0));
        pref.insert(
            "is_favorite".to_owned(),
            Value::Bool(explicit_value.unwrap_or(false)),
        );
        pref.insert("last_opened_at".to_owned(), Value::from(now));
        Ok(Value::Object(pref))
    }
}

// ---------------------------------------------------------------------------
// Funções puras portadas (teamQuotas, chatStudioLogic, pgvectorSchema).
// ---------------------------------------------------------------------------

/// `inspectPostgresReadiness(env)` de `pgvectorSchema.ts:137-152`.
pub fn postgres_readiness() -> Value {
    let has_url = std::env::var("DATABASE_URL")
        .map(|value| !value.trim().is_empty())
        .unwrap_or(false)
        || std::env::var("PGHOST")
            .map(|value| !value.trim().is_empty())
            .unwrap_or(false);
    let brain_engine = std::env::var("BRAIN_DB_ENGINE").unwrap_or_default();
    let active_engine = if has_url && brain_engine == "postgres" {
        "postgresql_pgvector"
    } else {
        "sqlite_wal"
    };
    let recommendation = if has_url {
        "Conexão PostgreSQL detectada no ambiente. Aplique o script SQL pgvector para ativar busca vetorial HNSW em escala multi-equipe."
    } else {
        "Operando em SQLite WAL local-first (ideal para uso individual e equipes pequenas). Defina DATABASE_URL e aplique o schema pgvector quando quiser escalar para múltiplos servidores."
    };
    let mut out = Map::new();
    out.insert("configured".to_owned(), Value::Bool(has_url));
    out.insert("active_engine".to_owned(), Value::from(active_engine));
    out.insert(
        "schema_version".to_owned(),
        Value::from(PGVECTOR_SCHEMA_VERSION),
    );
    out.insert("tables_defined".to_owned(), Value::from(9));
    out.insert("pg_driver_installed".to_owned(), Value::Bool(true));
    out.insert("recommendation".to_owned(), Value::from(recommendation));
    Value::Object(out)
}

/// `extractPromptVariables(template)` de `chatStudioLogic.ts:342-355`.
pub fn extract_prompt_variables(template: &str) -> Value {
    // Regex do Node: /\{\{\s*([a-zA-Z0-9_À-ÿ.-]{1,48})\s*\}\}/g
    let chars: Vec<char> = template.chars().collect();
    let mut seen: Vec<String> = Vec::new();
    let mut index = 0;
    while index + 1 < chars.len() {
        if chars[index] != '{' || chars[index + 1] != '{' {
            index += 1;
            continue;
        }
        let mut cursor = index + 2;
        while cursor < chars.len() && chars[cursor].is_whitespace() {
            cursor += 1;
        }
        let start = cursor;
        while cursor < chars.len() && is_prompt_var_char(chars[cursor]) && cursor - start < 48 {
            cursor += 1;
        }
        if cursor == start {
            index += 2;
            continue;
        }
        let name: String = chars[start..cursor].iter().collect();
        let mut after = cursor;
        while after < chars.len() && chars[after].is_whitespace() {
            after += 1;
        }
        if after + 1 < chars.len() && chars[after] == '}' && chars[after + 1] == '}' {
            let trimmed = name.trim().to_owned();
            if !trimmed.is_empty() && !seen.contains(&trimmed) {
                seen.push(trimmed);
            }
            index = after + 2;
        } else {
            index += 2;
        }
    }
    Value::Array(seen.into_iter().map(Value::from).collect())
}

/// `[a-zA-Z0-9_À-ÿ.-]` do regex do Node.
fn is_prompt_var_char(character: char) -> bool {
    character.is_ascii_alphanumeric()
        || character == '_'
        || character == '.'
        || character == '-'
        || ('\u{00c0}'..='\u{00ff}').contains(&character)
}

/// `evaluateUserQuotaStatus(quota, usage)` de `teamQuotas.ts:75-111`.
pub fn evaluate_user_quota_status(quota: &Value, usage: &Value) -> Value {
    let daily_limit =
        number_prop(quota, "daily_request_limit", DEFAULT_DAILY_REQUEST_LIMIT).max(1.0);
    let monthly_budget = number_prop(
        quota,
        "monthly_cost_limit_usd",
        DEFAULT_MONTHLY_COST_LIMIT_USD,
    )
    .max(0.01);
    let req_today = number_prop(usage, "requests_today", 0.0).max(0.0);
    let cost_month = number_prop(usage, "cost_month_usd", 0.0).max(0.0);

    let requests_percent: f64 = js_to_fixed((req_today / daily_limit) * 100.0, 1)
        .parse()
        .unwrap_or(0.0);
    let cost_percent: f64 = js_to_fixed((cost_month / monthly_budget) * 100.0, 1)
        .parse()
        .unwrap_or(0.0);
    let requests_remaining = (daily_limit - req_today).max(0.0);
    let cost_remaining_usd: f64 = js_to_fixed((monthly_budget - cost_month).max(0.0), 4)
        .parse()
        .unwrap_or(0.0);

    let daily_exceeded = req_today >= daily_limit;
    let budget_exceeded = cost_month >= monthly_budget;

    let reason = if daily_exceeded {
        Some(format!(
            "Cota diária atingida ({}/{} requisições hoje). Ajuste o limite em Uso & Custos ou aguarde a renovação diária.",
            number_text(req_today),
            number_text(daily_limit)
        ))
    } else if budget_exceeded {
        Some(format!(
            "Orçamento mensal de IA atingido (US$ {} / US$ {}). Use modelos locais (Ollama) ou ajuste seu limite em Uso & Custos.",
            js_to_fixed(cost_month, 2),
            js_to_fixed(monthly_budget, 2)
        ))
    } else {
        None
    };
    let enforcement = quota
        .get("enforcement_mode")
        .and_then(Value::as_str)
        .unwrap_or("enforce");
    let allowed = enforcement == "warn_only" || (!daily_exceeded && !budget_exceeded);
    let warning =
        daily_exceeded || budget_exceeded || requests_percent >= 80.0 || cost_percent >= 80.0;

    let mut out = Map::new();
    out.insert("allowed".to_owned(), Value::Bool(allowed));
    out.insert("warning".to_owned(), Value::Bool(warning));
    out.insert(
        "reason".to_owned(),
        reason.map(Value::from).unwrap_or(Value::Null),
    );
    out.insert(
        "requests_remaining".to_owned(),
        js_number_json(requests_remaining),
    );
    out.insert(
        "cost_remaining_usd".to_owned(),
        js_number_json(cost_remaining_usd),
    );
    out.insert(
        "requests_percent".to_owned(),
        js_number_json(requests_percent),
    );
    out.insert("cost_percent".to_owned(), js_number_json(cost_percent));
    Value::Object(out)
}

/// `sanitizeQuotaPatch(input)` de `teamQuotas.ts:39-73`.
pub fn sanitize_quota_patch(input: &Value) -> Map<String, Value> {
    let mut out = Map::new();
    let Some(object) = input.as_object() else {
        return out;
    };
    if let Some(value) = object.get("daily_request_limit") {
        let val = js_number(value);
        if val.is_finite() {
            out.insert(
                "daily_request_limit".to_owned(),
                Value::from(val.max(1.0).min(100_000.0).round() as i64),
            );
        }
    }
    if let Some(value) = object.get("monthly_cost_limit_usd") {
        let val = js_number(value);
        if val.is_finite() {
            let fixed: f64 = js_to_fixed(val.max(0.1).min(100_000.0), 2)
                .parse()
                .unwrap_or(0.0);
            out.insert("monthly_cost_limit_usd".to_owned(), Value::from(fixed));
        }
    }
    if let Some(value) = object.get("max_tokens_per_request") {
        let val = js_number(value);
        if val.is_finite() {
            out.insert(
                "max_tokens_per_request".to_owned(),
                Value::from(val.max(512.0).min(500_000.0).round() as i64),
            );
        }
    }
    if let Some(value) = object.get("enforcement_mode") {
        if value == "enforce" || value == "warn_only" {
            out.insert("enforcement_mode".to_owned(), value.clone());
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Helpers internos.
// ---------------------------------------------------------------------------

/// `String(ownerUserId || 'admin').slice(0, 64)`.
fn owner_slice(owner: &str) -> String {
    let value = if owner.is_empty() { "admin" } else { owner };
    js_slice(value, 64)
}

/// `String(value)` do JS (null → "null", ao contrário de [`js_string`]).
fn js_to_string(value: &Value) -> String {
    match value {
        Value::Null => "null".to_owned(),
        other => js_string(other),
    }
}

/// `String(value || fallback)`.
fn string_or(value: Option<&Value>, fallback: &str) -> String {
    match value {
        Some(value) if js_truthy(value) => js_string(value),
        _ => fallback.to_owned(),
    }
}

/// Parâmetro textual de um [`Value`] já convertido (`String(...)`).
fn text_param(value: &Value) -> &str {
    value.as_str().unwrap_or("")
}

/// `Number(value || fallback)` (0 e NaN caem no fallback, como o `||` do JS).
fn number_or(value: f64, fallback: f64) -> f64 {
    if value == 0.0 || value.is_nan() {
        fallback
    } else {
        value
    }
}

/// `Math.max(1, Number(quota.x || DEFAULT))` do avaliador.
fn number_prop(value: &Value, key: &str, fallback: f64) -> f64 {
    let parsed = value.get(key).map(js_number).unwrap_or(0.0);
    number_or(parsed, fallback)
}

/// `String(number)` do JS para números racionais simples (ex.: `3`, `250`).
fn number_text(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 9.007_199_254_740_992e15 {
        format!("{}", value as i64)
    } else {
        format!("{value}")
    }
}

fn non_empty_or(value: Option<String>, fallback: &str) -> String {
    match value {
        Some(value) if !value.is_empty() => value,
        _ => fallback.to_owned(),
    }
}

/// `safeJsonParse(raw || '[]', [])`: o valor parseado é devolvido como veio
/// (array, objeto, número...) e só o JSON inválido cai no fallback `[]`.
fn parsed_array(raw: Option<String>) -> Value {
    match raw {
        Some(text) if !text.is_empty() => {
            serde_json::from_str::<Value>(&text).unwrap_or_else(|_| Value::Array(Vec::new()))
        }
        _ => Value::Array(Vec::new()),
    }
}

fn json_text(value: &Value) -> String {
    serde_json::to_string(value).unwrap_or_else(|_| "[]".to_owned())
}

/// `tags.map(t => String(t).trim().slice(0,32)).filter(Boolean).slice(0,8)`.
fn tags_from(value: Option<&Value>) -> Value {
    let Some(Value::Array(items)) = value else {
        return Value::Array(Vec::new());
    };
    let tags: Vec<Value> = items
        .iter()
        .map(|item| js_slice(js_to_string(item).trim(), 32))
        .filter(|tag| !tag.is_empty())
        .take(8)
        .map(Value::from)
        .collect();
    Value::Array(tags)
}

/// `row` de `prompt_templates` no formato do modelo do Node.
fn prompt_row(row: &rusqlite::Row<'_>) -> Result<Value, rusqlite::Error> {
    let mut item = Map::new();
    item.insert("id".to_owned(), Value::from(row.get::<_, String>("id")?));
    item.insert(
        "owner_user_id".to_owned(),
        Value::from(row.get::<_, String>("owner_user_id")?),
    );
    item.insert(
        "title".to_owned(),
        Value::from(row.get::<_, String>("title")?),
    );
    item.insert(
        "category".to_owned(),
        Value::from(non_empty_or(
            row.get::<_, Option<String>>("category")?,
            "Geral",
        )),
    );
    item.insert(
        "description".to_owned(),
        Value::from(
            row.get::<_, Option<String>>("description")?
                .unwrap_or_default(),
        ),
    );
    item.insert(
        "content".to_owned(),
        Value::from(row.get::<_, Option<String>>("content")?.unwrap_or_default()),
    );
    item.insert(
        "variables".to_owned(),
        parsed_array(row.get::<_, Option<String>>("variables_json")?),
    );
    item.insert(
        "tags".to_owned(),
        parsed_array(row.get::<_, Option<String>>("tags_json")?),
    );
    item.insert(
        "version".to_owned(),
        Value::from(row.get::<_, Option<i64>>("version")?.unwrap_or(1)),
    );
    item.insert(
        "usage_count".to_owned(),
        Value::from(row.get::<_, Option<i64>>("usage_count")?.unwrap_or(0)),
    );
    item.insert(
        "created_at".to_owned(),
        Value::from(row.get::<_, String>("created_at")?),
    );
    item.insert(
        "updated_at".to_owned(),
        Value::from(row.get::<_, String>("updated_at")?),
    );
    Ok(Value::Object(item))
}

/// `listProjects` → item do modelo.
fn project_summary(row: &rusqlite::Row<'_>) -> Result<Value, rusqlite::Error> {
    let mut project = Map::new();
    project.insert("id".to_owned(), Value::from(row.get::<_, String>("id")?));
    project.insert(
        "owner_user_id".to_owned(),
        Value::from(row.get::<_, String>("owner_user_id")?),
    );
    project.insert(
        "name".to_owned(),
        Value::from(row.get::<_, String>("name")?),
    );
    project.insert(
        "description".to_owned(),
        Value::from(
            row.get::<_, Option<String>>("description")?
                .unwrap_or_default(),
        ),
    );
    project.insert(
        "system_instructions".to_owned(),
        Value::from(
            row.get::<_, Option<String>>("system_instructions")?
                .unwrap_or_default(),
        ),
    );
    project.insert(
        "default_model".to_owned(),
        Value::from(
            row.get::<_, Option<String>>("default_model")?
                .unwrap_or_default(),
        ),
    );
    project.insert(
        "default_agent_role".to_owned(),
        Value::from(non_empty_or(
            row.get::<_, Option<String>>("default_agent_role")?,
            "calmon_master",
        )),
    );
    project.insert(
        "color".to_owned(),
        Value::from(non_empty_or(
            row.get::<_, Option<String>>("color")?,
            "#3b82f6",
        )),
    );
    project.insert(
        "document_count".to_owned(),
        Value::from(row.get::<_, Option<i64>>("document_count")?.unwrap_or(0)),
    );
    project.insert(
        "created_at".to_owned(),
        Value::from(row.get::<_, String>("created_at")?),
    );
    project.insert(
        "updated_at".to_owned(),
        Value::from(row.get::<_, String>("updated_at")?),
    );
    Ok(Value::Object(project))
}

fn now_millis() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{
        evaluate_user_quota_status, extract_prompt_variables, postgres_readiness,
        sanitize_quota_patch,
    };

    #[test]
    fn extrai_variaveis_unicas_na_ordem_de_aparicao() {
        assert_eq!(
            extract_prompt_variables("Olá {{nome}}, {{ nome }} e {{outra-var}} {{ação}}"),
            json!(["nome", "outra-var", "ação"])
        );
        assert_eq!(extract_prompt_variables("sem variáveis"), json!([]));
        assert_eq!(extract_prompt_variables("{{ }} {{a}}"), json!(["a"]));
    }

    #[test]
    fn sanitiza_patch_de_cota_como_o_node() {
        let clean = sanitize_quota_patch(&json!({
            "daily_request_limit": "0",
            "monthly_cost_limit_usd": 999_999,
            "max_tokens_per_request": 1,
            "enforcement_mode": "warn_only"
        }));
        assert_eq!(clean["daily_request_limit"], json!(1));
        assert_eq!(clean["monthly_cost_limit_usd"], json!(100_000.0));
        assert_eq!(clean["max_tokens_per_request"], json!(512));
        assert_eq!(clean["enforcement_mode"], json!("warn_only"));

        let ignored =
            sanitize_quota_patch(&json!({ "enforcement_mode": "x", "daily_request_limit": null }));
        assert_eq!(ignored["daily_request_limit"], json!(1));
        assert!(!ignored.contains_key("enforcement_mode"));
    }

    #[test]
    fn avalia_cota_como_o_node() {
        let evaluation = evaluate_user_quota_status(
            &json!({ "daily_request_limit": 10, "monthly_cost_limit_usd": 5, "enforcement_mode": "enforce" }),
            &json!({ "requests_today": 8, "cost_month_usd": 1.5 }),
        );
        assert_eq!(evaluation["allowed"], json!(true));
        assert_eq!(evaluation["warning"], json!(true));
        assert_eq!(evaluation["reason"], json!(null));
        assert_eq!(evaluation["requests_percent"], json!(80));
        assert_eq!(evaluation["cost_percent"], json!(30));
        assert_eq!(evaluation["requests_remaining"], json!(2));
        assert_eq!(evaluation["cost_remaining_usd"], json!(3.5));

        let exceeded = evaluate_user_quota_status(
            &json!({ "daily_request_limit": 10, "monthly_cost_limit_usd": 5, "enforcement_mode": "enforce" }),
            &json!({ "requests_today": 10, "cost_month_usd": 5 }),
        );
        assert_eq!(exceeded["allowed"], json!(false));
        assert!(exceeded["reason"]
            .as_str()
            .unwrap()
            .starts_with("Cota diária atingida (10/10"));

        let warn_only = evaluate_user_quota_status(
            &json!({ "daily_request_limit": 10, "monthly_cost_limit_usd": 5, "enforcement_mode": "warn_only" }),
            &json!({ "requests_today": 10, "cost_month_usd": 5 }),
        );
        assert_eq!(warn_only["allowed"], json!(true));
    }

    #[test]
    fn prontidao_postgres_le_apenas_o_ambiente() {
        let readiness = postgres_readiness();
        assert_eq!(readiness["schema_version"], json!("2.3.0-pgvector"));
        assert_eq!(readiness["tables_defined"], json!(9));
        assert!(readiness["active_engine"].is_string());
    }
}
